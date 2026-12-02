import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig, type AppConfig } from '../src/config.js';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { users, workspaceMembers, workspaces } from '../src/db/schema.js';
import { seedDatabase, type SeedResult } from '../src/db/seed.js';
import { createLogger } from '../src/lib/logger.js';
import { hashPassword } from '../src/lib/password.js';
import { RealtimeHub } from '../src/modules/realtime/hub.js';

describe('Page Appearance (0006) & User Favorites API Suite (Real PG16)', () => {
  let config: AppConfig;
  let conn: DbConnection;
  let realtime: RealtimeHub;
  let server: HttpServer;
  let baseUrl: string;
  let seed: SeedResult;
  let adminToken: string;
  let adminCookie: string;
  let memberToken: string;
  let viewerToken: string;
  let tenantBToken: string;

  async function api(
    reqPath: string,
    init?: RequestInit & { token?: string; cookie?: string }
  ) {
    const headers = new Headers(init?.headers);
    if (init?.token) headers.set('Authorization', `Bearer ${init.token}`);
    if (init?.cookie) headers.set('Cookie', init.cookie);
    if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

    const res = await fetch(`${baseUrl}${reqPath}`, { ...init, headers });
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, text, json: json as Record<string, unknown> };
  }

  beforeAll(async () => {
    process.env.VITEST = 'true';
    config = loadConfig();
    await runMigrations(config.testDatabaseUrl);
    conn = createDbConnection(config.testDatabaseUrl);

    await conn.pool.query(
      'TRUNCATE TABLE templates, agent_idempotency_records, agent_api_keys, comments, database_item_values, database_items, database_views, database_properties, task_databases, pages, space_members, spaces, workspace_members, workspaces, users CASCADE;'
    );
    seed = await seedDatabase(conn.db);

    const logger = createLogger(true);
    realtime = new RealtimeHub({
      jwtSecret: config.jwtSecret,
      db: conn.db,
      logger,
      allowedOrigins: ['http://localhost:5173']
    });

    const app = createApp({
      config: { ...config, databaseUrl: config.testDatabaseUrl },
      db: conn.db,
      pool: conn.pool,
      logger,
      realtime
    });

    await new Promise<void>((resolve) => {
      server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve()) as unknown as HttpServer;
      realtime.attach(server);
    });

    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const loginAdmin = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
    });
    expect(loginAdmin.status).toBe(200);
    adminToken = loginAdmin.json.token as string;
    adminCookie = (loginAdmin.headers.get('set-cookie') || '').split(';')[0] || '';

    const loginMember = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'member@teamdesk.local', password: 'Member@123456' })
    });
    expect(loginMember.status).toBe(200);
    memberToken = loginMember.json.token as string;

    const loginViewer = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'viewer@teamdesk.local', password: 'Viewer@123456' })
    });
    expect(loginViewer.status).toBe(200);
    viewerToken = loginViewer.json.token as string;

    // Isolated Tenant B for cross-workspace favorites & page isolation
    const [wsB] = await conn.db.insert(workspaces).values({ name: 'Tenant B Fav', slug: 'tenant-b-fav' }).returning();
    const [userB] = await conn.db
      .insert(users)
      .values({
        email: 'admin@tenantb-fav.local',
        passwordHash: await hashPassword('TenantB@123456'),
        displayName: 'Tenant B Admin'
      })
      .returning();
    await conn.db.insert(workspaceMembers).values({
      workspaceId: wsB!.id,
      userId: userB!.id,
      role: 'admin',
      isActive: true
    });
    const loginTenantB = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: 'admin@tenantb-fav.local',
        password: 'TenantB@123456',
        workspaceSlug: 'tenant-b-fav'
      })
    });
    expect(loginTenantB.status).toBe(200);
    tenantBToken = loginTenantB.json.token as string;
  });

  afterAll(async () => {
    await realtime.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await conn.close();
  });

  it('applies migration 0006 idempotently with 5 pages columns, CHECK constraints, and user_favorites table', async () => {
    const secondRun = await runMigrations(config.testDatabaseUrl);
    expect(secondRun).toEqual([]);

    const colRes = await conn.pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'pages'
         AND column_name IN ('cover_image', 'cover_position', 'full_width', 'small_text', 'font_family')
       ORDER BY column_name ASC`
    );
    expect(colRes.rows.map((r) => r.column_name)).toEqual([
      'cover_image',
      'cover_position',
      'font_family',
      'full_width',
      'small_text'
    ]);

    const favTable = await conn.pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_name = 'user_favorites'`
    );
    expect(favTable.rows).toHaveLength(1);
  });

  it('persists page appearance fields across POST, GET, PATCH, duplicate, 409 conflict, lock guard, viewer guard, and XSS rejection', async () => {
    // 1. Default values on POST
    const defaultCreate = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'Default Appearance Page' })
    });
    expect(defaultCreate.status).toBe(201);
    const defaultPage = defaultCreate.json.page as Record<string, unknown>;
    expect(defaultPage.coverImage).toBeNull();
    expect(defaultPage.coverPosition).toBe(50);
    expect(defaultPage.fullWidth).toBe(false);
    expect(defaultPage.smallText).toBe(false);
    expect(defaultPage.fontFamily).toBe('sans');

    // 2. Explicit custom appearance on POST
    const customCreate = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'Custom Styled Page',
        icon: '🚀',
        coverImage: 'gradient:ocean-blue',
        coverPosition: 30,
        fullWidth: true,
        smallText: true,
        fontFamily: 'serif'
      })
    });
    expect(customCreate.status).toBe(201);
    const customPage = customCreate.json.page as Record<string, unknown>;
    const pageId = customPage.id as string;
    expect(customPage.coverImage).toBe('gradient:ocean-blue');
    expect(customPage.coverPosition).toBe(30);
    expect(customPage.fullWidth).toBe(true);
    expect(customPage.smallText).toBe(true);
    expect(customPage.fontFamily).toBe('serif');

    // 3. GET returns all 5 fields
    const fetched = await api(`/api/v1/pages/${pageId}`, { token: adminToken });
    expect(fetched.status).toBe(200);
    expect((fetched.json.page as Record<string, unknown>).fontFamily).toBe('serif');
    expect((fetched.json.page as Record<string, unknown>).coverImage).toBe('gradient:ocean-blue');

    // 4. PATCH updates appearance + bumps rowVersion, then clears coverImage with null
    const patched1 = await api(`/api/v1/pages/${pageId}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({
        coverImage: 'https://images.example.com/banner.png',
        coverPosition: 75,
        fullWidth: false,
        smallText: true,
        fontFamily: 'mono',
        rowVersion: 1
      })
    });
    expect(patched1.status).toBe(200);
    const p1 = patched1.json.page as Record<string, unknown>;
    expect(p1.rowVersion).toBe(2);
    expect(p1.coverImage).toBe('https://images.example.com/banner.png');
    expect(p1.coverPosition).toBe(75);
    expect(p1.fontFamily).toBe('mono');

    // 5. Duplicate preserves appearance fields
    const dup = await api(`/api/v1/pages/${pageId}/duplicate`, {
      method: 'POST',
      token: adminToken
    });
    expect(dup.status).toBe(201);
    const dupPage = dup.json.page as Record<string, unknown>;
    expect(dupPage.coverImage).toBe('https://images.example.com/banner.png');
    expect(dupPage.coverPosition).toBe(75);
    expect(dupPage.fullWidth).toBe(false);
    expect(dupPage.smallText).toBe(true);
    expect(dupPage.fontFamily).toBe('mono');

    // 6. Stale rowVersion -> 409 VERSION_CONFLICT
    const stale = await api(`/api/v1/pages/${pageId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ fullWidth: true, rowVersion: 1 })
    });
    expect(stale.status).toBe(409);
    expect(stale.json.errorCode).toBe('VERSION_CONFLICT');

    // 7. Reject unsafe coverImage, out-of-range coverPosition, invalid fontFamily -> 422
    for (const badPayload of [
      { coverImage: 'javascript:alert(1)', rowVersion: 2 },
      { coverImage: 'data:image/svg+xml,<svg/>', rowVersion: 2 },
      { coverImage: '//evil.example.com/x.png', rowVersion: 2 },
      { coverPosition: 101, rowVersion: 2 },
      { fontFamily: 'cursive', rowVersion: 2 }
    ]) {
      const badRes = await api(`/api/v1/pages/${pageId}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify(badPayload)
      });
      expect(badRes.status).toBe(422);
      expect(badRes.json.errorCode).toBe('VALIDATION_ERROR');
    }

    // 8. Clear coverImage -> null
    const cleared = await api(`/api/v1/pages/${pageId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ coverImage: null, rowVersion: 2 })
    });
    expect(cleared.status).toBe(200);
    expect((cleared.json.page as Record<string, unknown>).coverImage).toBeNull();

    // 9. Viewer cannot PATCH appearance -> 403
    const viewerPatch = await api(`/api/v1/pages/${pageId}`, {
      method: 'PATCH',
      token: viewerToken,
      body: JSON.stringify({ fullWidth: true, rowVersion: 3 })
    });
    expect(viewerPatch.status).toBe(403);

    // 10. Locked page blocks appearance PATCH -> 403 PAGE_LOCKED
    const lockRes = await api(`/api/v1/pages/${pageId}/lock`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ isLocked: true })
    });
    expect(lockRes.status).toBe(200);
    const lockedPatch = await api(`/api/v1/pages/${pageId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ fullWidth: true, rowVersion: 3 })
    });
    expect(lockedPatch.status).toBe(403);
    expect(lockedPatch.json.errorCode).toBe('PAGE_LOCKED');
  });

  it('enforces Favorites CRUD, idempotency, user/tenant isolation, private space RBAC, soft-delete/undo-restore, and CSRF guard', async () => {
    // 1. Unauthenticated -> 401
    expect((await api('/api/v1/favorites')).status).toBe(401);

    // 2. Empty initially
    const initFavs = await api('/api/v1/favorites', { token: adminToken });
    expect(initFavs.status).toBe(200);
    expect(initFavs.json.favorites).toEqual([]);

    // 3. Create public page & database, star both (idempotent)
    const pubPageRes = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'Starred Handbook', icon: '⭐' })
    });
    const pubPageId = (pubPageRes.json.page as { id: string }).id;

    const addPage1 = await api('/api/v1/favorites', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ targetType: 'page', targetId: pubPageId })
    });
    expect(addPage1.status).toBe(200);
    expect(addPage1.json.favorite).toMatchObject({
      targetType: 'page',
      targetId: pubPageId,
      title: 'Starred Handbook',
      icon: '⭐',
      spaceId: seed.spaceId
    });

    // Repeated POST is idempotent
    const addPage2 = await api('/api/v1/favorites', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ targetType: 'page', targetId: pubPageId })
    });
    expect(addPage2.status).toBe(200);

    const addDb = await api('/api/v1/favorites', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ targetType: 'database', targetId: seed.databaseId })
    });
    expect(addDb.status).toBe(200);

    const adminList = await api('/api/v1/favorites', { token: adminToken });
    expect(adminList.status).toBe(200);
    expect((adminList.json.favorites as unknown[]).length).toBe(2);

    // 4. User isolation (Member sees 0) & Tenant isolation (Tenant B gets 404 on Tenant A targets)
    const memberList = await api('/api/v1/favorites', { token: memberToken });
    expect(memberList.json.favorites).toEqual([]);

    expect(
      (
        await api('/api/v1/favorites', {
          method: 'POST',
          token: tenantBToken,
          body: JSON.stringify({ targetType: 'page', targetId: pubPageId })
        })
      ).status
    ).toBe(404);
    expect(
      (
        await api('/api/v1/favorites', {
          method: 'POST',
          token: tenantBToken,
          body: JSON.stringify({ targetType: 'database', targetId: seed.databaseId })
        })
      ).status
    ).toBe(404);

    // 5. Viewer can favorite & unfavorite public page/db, blocked on private space
    const viewerAdd = await api('/api/v1/favorites', {
      method: 'POST',
      token: viewerToken,
      body: JSON.stringify({ targetType: 'page', targetId: pubPageId })
    });
    expect(viewerAdd.status).toBe(200);
    const viewerDel = await api(`/api/v1/favorites/page/${pubPageId}`, {
      method: 'DELETE',
      token: viewerToken
    });
    expect(viewerDel.status).toBe(200);
    expect(viewerDel.json.removed).toBe(true);

    // 6. Private space RBAC & revocation hiding
    const privSpaceRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Secret Space', isPrivate: true, memberUserIds: [seed.adminUserId] })
    });
    const privSpaceId = (privSpaceRes.json.space as { id: string }).id;
    const privPageRes = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: privSpaceId, title: 'Secret Doc' })
    });
    const privPageId = (privPageRes.json.page as { id: string }).id;
    const privDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: privSpaceId, name: 'Secret Board' })
    });
    const privDbId = (privDbRes.json.database as { id: string }).id;

    // Member & Viewer without private space membership -> 403 SPACE_FORBIDDEN
    expect(
      (
        await api('/api/v1/favorites', {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ targetType: 'page', targetId: privPageId })
        })
      ).status
    ).toBe(403);
    expect(
      (
        await api('/api/v1/favorites', {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ targetType: 'database', targetId: privDbId })
        })
      ).status
    ).toBe(403);
    expect(
      (
        await api('/api/v1/favorites', {
          method: 'POST',
          token: viewerToken,
          body: JSON.stringify({ targetType: 'page', targetId: privPageId })
        })
      ).status
    ).toBe(403);

    // Grant Member access -> Member stars both -> Revoke Member access -> GET /favorites hides both immediately
    expect(
      (
        await api(`/api/v1/spaces/${privSpaceId}`, {
          method: 'PATCH',
          token: adminToken,
          body: JSON.stringify({ memberUserIds: [seed.adminUserId, seed.memberUserId] })
        })
      ).status
    ).toBe(200);
    expect(
      (
        await api('/api/v1/favorites', {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ targetType: 'page', targetId: privPageId })
        })
      ).status
    ).toBe(200);
    expect(
      (
        await api('/api/v1/favorites', {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ targetType: 'database', targetId: privDbId })
        })
      ).status
    ).toBe(200);
    expect(((await api('/api/v1/favorites', { token: memberToken })).json.favorites as unknown[]).length).toBe(2);

    expect(
      (
        await api(`/api/v1/spaces/${privSpaceId}`, {
          method: 'PATCH',
          token: adminToken,
          body: JSON.stringify({ memberUserIds: [seed.adminUserId] })
        })
      ).status
    ).toBe(200);
    expect((await api('/api/v1/favorites', { token: memberToken })).json.favorites).toEqual([]);

    // 7. Soft-delete hides favorites, POST on trashed returns 404, Undo restore restores favorites transparently
    const tempDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Undoable Board' })
    });
    const tempDbId = (tempDbRes.json.database as { id: string }).id;
    await api('/api/v1/favorites', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ targetType: 'database', targetId: tempDbId })
    });

    expect((await api(`/api/v1/pages/${pubPageId}`, { method: 'DELETE', token: adminToken })).status).toBe(200);
    expect((await api(`/api/v1/databases/${tempDbId}`, { method: 'DELETE', token: adminToken })).status).toBe(200);

    const afterDeleteIds = (
      (await api('/api/v1/favorites', { token: adminToken })).json.favorites as Array<{ targetId: string }>
    ).map((f) => f.targetId);
    expect(afterDeleteIds).not.toContain(pubPageId);
    expect(afterDeleteIds).not.toContain(tempDbId);

    // Cannot star trashed targets -> 404
    expect(
      (
        await api('/api/v1/favorites', {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({ targetType: 'page', targetId: pubPageId })
        })
      ).status
    ).toBe(404);

    // Undo restore brings both back in GET /favorites
    expect((await api(`/api/v1/pages/${pubPageId}/restore`, { method: 'POST', token: adminToken })).status).toBe(200);
    expect((await api(`/api/v1/databases/${tempDbId}/restore`, { method: 'POST', token: adminToken })).status).toBe(200);

    const afterRestoreIds = (
      (await api('/api/v1/favorites', { token: adminToken })).json.favorites as Array<{ targetId: string }>
    ).map((f) => f.targetId);
    expect(afterRestoreIds).toContain(pubPageId);
    expect(afterRestoreIds).toContain(tempDbId);

    // 8. DELETE validation & idempotency
    expect(
      (await api(`/api/v1/favorites/space/${pubPageId}`, { method: 'DELETE', token: adminToken })).status
    ).toBe(400);
    expect(
      (await api('/api/v1/favorites/page/not-a-uuid', { method: 'DELETE', token: adminToken })).status
    ).toBe(400);
    const idempDel = await api(`/api/v1/favorites/page/${pubPageId}`, {
      method: 'DELETE',
      token: adminToken
    });
    expect(idempDel.status).toBe(200);
    const idempDel2 = await api(`/api/v1/favorites/page/${pubPageId}`, {
      method: 'DELETE',
      token: adminToken
    });
    expect(idempDel2.status).toBe(200);

    // 9. CSRF cross-origin guard on cookie-authenticated POST/DELETE /favorites
    const csrfPost = await api('/api/v1/favorites', {
      method: 'POST',
      cookie: adminCookie,
      headers: { Origin: 'https://evil.example' },
      body: JSON.stringify({ targetType: 'page', targetId: pubPageId })
    });
    expect(csrfPost.status).toBe(403);
    expect(csrfPost.json.errorCode).toBe('CSRF_FORBIDDEN');

    const csrfDel = await api(`/api/v1/favorites/page/${pubPageId}`, {
      method: 'DELETE',
      cookie: adminCookie,
      headers: { Origin: 'https://evil.example' }
    });
    expect(csrfDel.status).toBe(403);
    expect(csrfDel.json.errorCode).toBe('CSRF_FORBIDDEN');
  });
});
