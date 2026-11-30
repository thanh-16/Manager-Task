import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { compareFractionalKeys } from '@teamdesk/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDatabase, type SeedResult } from '../src/db/seed.js';
import {
  agentIdempotencyRecords,
  comments,
  databaseItems,
  pages,
  spaceMembers,
  spaces,
  taskDatabases,
  users,
  workspaceMembers,
  workspaces
} from '../src/db/schema.js';
import { createLogger } from '../src/lib/logger.js';
import { hashPassword } from '../src/lib/password.js';
import { RealtimeHub } from '../src/modules/realtime/hub.js';
import type { AppEnv } from '../src/types.js';

function waitForWsEvent<T extends { type: string }>(
  ws: WebSocket,
  predicate: (evt: T) => boolean,
  timeoutMs = 2000
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for WebSocket event`));
    }, timeoutMs);

    const onMessage = (raw: WebSocket.RawData) => {
      try {
        const parsed = JSON.parse(raw.toString('utf8')) as T;
        if (predicate(parsed)) {
          cleanup();
          resolve(parsed);
        }
      } catch {
        // ignore
      }
    };

    const cleanup = () => {
      clearTimeout(timer);
      ws.off('message', onMessage);
    };

    ws.on('message', onMessage);
  });
}

function openWs(url: string, headers?: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, headers ? { headers } : undefined);
    ws.once('open', () => resolve(ws));
    ws.once('error', (err) => reject(err));
  });
}

describe('M2 Content, Private Spaces, Search, Comments & Agent Push Suite (Real PG16 + Live HTTP/WS)', () => {
  let conn: DbConnection;
  let realtime: RealtimeHub;
  let server: HttpServer;
  let app: Hono<AppEnv>;
  let baseUrl: string;
  let wsBaseUrl: string;
  let seed: SeedResult;
  let adminToken: string;
  let memberToken: string;
  let viewerToken: string;
  let tenantBToken: string;

  async function api(
    path: string,
    init?: RequestInit & { token?: string; apiKey?: string; idempotencyKey?: string }
  ) {
    const headers = new Headers(init?.headers);
    if (init?.token) headers.set('Authorization', `Bearer ${init.token}`);
    if (init?.apiKey) headers.set('X-API-Key', init.apiKey);
    if (init?.idempotencyKey) headers.set('Idempotency-Key', init.idempotencyKey);
    if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

    const res = await fetch(`${baseUrl}${path}`, { ...init, headers });
    const json = (await res.json()) as Record<string, unknown>;
    return { status: res.status, headers: res.headers, json };
  }

  beforeAll(async () => {
    process.env.VITEST = 'true';
    const config = loadConfig();
    await runMigrations(config.testDatabaseUrl);
    conn = createDbConnection(config.testDatabaseUrl);

    await conn.pool.query(
      'TRUNCATE TABLE agent_idempotency_records, agent_api_keys, comments, database_item_values, database_items, database_views, database_properties, task_databases, pages, space_members, spaces, workspace_members, workspaces, users CASCADE;'
    );
    seed = await seedDatabase(conn.db);

    const logger = createLogger(true);
    realtime = new RealtimeHub({
      jwtSecret: config.jwtSecret,
      db: conn.db,
      logger,
      allowedOrigins: ['http://localhost:5173']
    });

    app = createApp({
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
    wsBaseUrl = `ws://127.0.0.1:${addr.port}/ws`;

    adminToken = (
      await api('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
      })
    ).json.token as string;

    memberToken = (
      await api('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'member@teamdesk.local', password: 'Member@123456' })
      })
    ).json.token as string;

    viewerToken = (
      await api('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'viewer@teamdesk.local', password: 'Viewer@123456' })
      })
    ).json.token as string;

    // Seed isolated Tenant B for cross-workspace 404 vs private-space 403 checks
    const [wsB] = await conn.db.insert(workspaces).values({ name: 'Tenant B', slug: 'm2-tenant-b' }).returning();
    const [userB] = await conn.db
      .insert(users)
      .values({
        email: 'tenantb@beta.local',
        passwordHash: await hashPassword('BetaPass@123'),
        displayName: 'Tenant B Admin'
      })
      .returning();
    await conn.db.insert(workspaceMembers).values({ workspaceId: wsB!.id, userId: userB!.id, role: 'admin' });
    tenantBToken = (
      await api('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'tenantb@beta.local', password: 'BetaPass@123' })
      })
    ).json.token as string;
  });

  afterAll(async () => {
    await realtime.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await conn.close();
  });

  it('manages private spaces, space_members RBAC, concurrent space positions, PATCH, and lock-checked DELETE', async () => {
    // Reject foreign workspace user in memberUserIds -> 422 INVALID_SPACE_MEMBER
    const foreignRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        name: 'Bad Member Space',
        isPrivate: true,
        memberUserIds: ['00000000-0000-4000-8000-000000000099']
      })
    });
    expect(foreignRes.status).toBe(422);
    expect(foreignRes.json.errorCode).toBe('INVALID_SPACE_MEMBER');

    // Concurrent POST /spaces produce unique COLLATE "C" positions
    const concurrentSpaces = await Promise.all([
      api('/api/v1/spaces', { method: 'POST', token: adminToken, body: JSON.stringify({ name: 'Concurrent A' }) }),
      api('/api/v1/spaces', { method: 'POST', token: adminToken, body: JSON.stringify({ name: 'Concurrent B' }) }),
      api('/api/v1/spaces', { method: 'POST', token: adminToken, body: JSON.stringify({ name: 'Concurrent C' }) })
    ]);
    for (const r of concurrentSpaces) expect(r.status).toBe(201);
    const concPositions = concurrentSpaces.map((r) => (r.json.space as { position: string }).position);
    expect(new Set(concPositions).size).toBe(3);

    // Create private space including memberUserId (excluding viewer)
    const privRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        name: 'Executive Vault',
        icon: 'lock',
        isPrivate: true,
        memberUserIds: [seed.memberUserId]
      })
    });
    expect(privRes.status).toBe(201);
    const privSpaceId = (privRes.json.space as { id: string; isPrivate: boolean }).id;
    expect((privRes.json.space as { isPrivate: boolean }).isPrivate).toBe(true);

    // Viewer cannot see private space in GET /spaces and gets 403 on tree; Tenant B gets 404
    const viewerList = await api('/api/v1/spaces', { token: viewerToken });
    expect((viewerList.json.items as Array<{ id: string }>).some((s) => s.id === privSpaceId)).toBe(false);

    const viewerTree = await api(`/api/v1/spaces/${privSpaceId}/tree`, { token: viewerToken });
    expect(viewerTree.status).toBe(403);
    expect(viewerTree.json.errorCode).toBe('SPACE_FORBIDDEN');

    const crossTenantTree = await api(`/api/v1/spaces/${privSpaceId}/tree`, { token: tenantBToken });
    expect(crossTenantTree.status).toBe(404);
    expect(crossTenantTree.json.errorCode).toBe('SPACE_NOT_FOUND');

    // Member (added) sees it; Admin sees all workspace spaces
    const memberTree = await api(`/api/v1/spaces/${privSpaceId}/tree`, { token: memberToken });
    expect(memberTree.status).toBe(200);
    expect((memberTree.json.memberUserIds as string[]).sort()).toEqual(
      [seed.adminUserId, seed.memberUserId].sort()
    );

    // Create a page + locked page + database + task inside private space
    const privPageRes = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: privSpaceId, title: 'Confidential Plan', markdown: 'Secret plan' })
    });
    expect(privPageRes.status).toBe(201);
    const privPageId = (privPageRes.json.page as { id: string }).id;

    // Viewer cannot read or edit page in private space -> 403 SPACE_FORBIDDEN
    expect((await api(`/api/v1/pages/${privPageId}`, { token: viewerToken })).status).toBe(403);

    // Lock page -> DELETE /spaces/:spaceId must fail with 403 PAGE_LOCKED
    await api(`/api/v1/pages/${privPageId}/lock`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ isLocked: true })
    });

    const delLockedSpace = await api(`/api/v1/spaces/${privSpaceId}`, { method: 'DELETE', token: adminToken });
    expect(delLockedSpace.status).toBe(403);
    expect(delLockedSpace.json.errorCode).toBe('PAGE_LOCKED');

    // Member cannot DELETE space (403 FORBIDDEN)
    const memberDelSpace = await api(`/api/v1/spaces/${privSpaceId}`, { method: 'DELETE', token: memberToken });
    expect(memberDelSpace.status).toBe(403);

    // PATCH /spaces/:spaceId updates name and removes memberUserId
    const patchedSpace = await api(`/api/v1/spaces/${privSpaceId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ name: 'Executive Vault v2', icon: 'shield', memberUserIds: [seed.adminUserId] })
    });
    expect(patchedSpace.status).toBe(200);
    expect((patchedSpace.json.space as { name: string }).name).toBe('Executive Vault v2');

    // Removed member now gets 403 on tree
    expect((await api(`/api/v1/spaces/${privSpaceId}/tree`, { token: memberToken })).status).toBe(403);

    // Unlock page, create a task in private space, and verify DELETE /spaces/:spaceId emits item:deleted + cascades
    await api(`/api/v1/pages/${privPageId}/lock`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ isLocked: false })
    });
    const privDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: privSpaceId, name: 'Priv DB' })
    });
    expect(privDbRes.status).toBe(201);
    const privDbId = (privDbRes.json.database as { id: string }).id;
    const privTaskRes = await api(`/api/v1/databases/${privDbId}/items`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ title: 'Priv Task' })
    });
    expect(privTaskRes.status).toBe(201);
    const privTaskId = (privTaskRes.json.item as { id: string }).id;

    const wsAdmin = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    try {
      const deletedEvtPromise = waitForWsEvent<{ type: string; itemId: string; databaseId: string }>(
        wsAdmin,
        (e) => e.type === 'item:deleted' && e.itemId === privTaskId
      );
      const delSpace = await api(`/api/v1/spaces/${privSpaceId}`, { method: 'DELETE', token: adminToken });
      expect(delSpace.status).toBe(200);
      const deletedEvt = await deletedEvtPromise;
      expect(deletedEvt.databaseId).toBe(privDbId);
    } finally {
      wsAdmin.close();
    }
  });

  it('supports hostedDatabases, CTE breadcrumbs, duplicate, single-bound move, task move 422, subtree cascade delete, restore DB guard, and empty trash', async () => {
    // 1. Create 4-level hierarchy + hosted database on root
    const p1 = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'Level 1 Root' })
    });
    const p1Id = (p1.json.page as { id: string }).id;

    const p2 = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, parentPageId: p1Id, title: 'Level 2 Child' })
    });
    const p2Id = (p2.json.page as { id: string }).id;

    const p3 = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, parentPageId: p2Id, title: 'Level 3 Grandchild' })
    });
    const p3Id = (p3.json.page as { id: string }).id;

    const hostedDb = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, hostPageId: p1Id, name: 'Hosted Board' })
    });
    expect(hostedDb.status).toBe(201);

    const p3Detail = await api(`/api/v1/pages/${p3Id}`, { token: memberToken });
    expect(p3Detail.status).toBe(200);
    expect((p3Detail.json.breadcrumbs as Array<{ id: string }>).map((b) => b.id)).toEqual([p1Id, p2Id]);

    const p1Detail = await api(`/api/v1/pages/${p1Id}`, { token: memberToken });
    expect(p1Detail.status).toBe(200);
    expect((p1Detail.json.hostedDatabases as Array<{ id: string }>).some((d) => d.id === (hostedDb.json.database as { id: string }).id)).toBe(true);

    // 2. Duplicate page (including >193 char title truncation)
    const longTitle = 'X'.repeat(198);
    const longPageRes = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, parentPageId: p1Id, title: longTitle, markdown: '# Copy Source\nHello' })
    });
    expect(longPageRes.status).toBe(201);
    const longPageId = (longPageRes.json.page as { id: string }).id;

    const dupRes = await api(`/api/v1/pages/${longPageId}/duplicate`, {
      method: 'POST',
      token: memberToken
    });
    expect(dupRes.status).toBe(201);
    const dupPage = dupRes.json.page as { id: string; title: string; parentPageId: string; isLocked: boolean };
    expect(dupPage.title.endsWith(' (Copy)')).toBe(true);
    expect(dupPage.title.length).toBeLessThanOrEqual(200);
    expect(dupPage.parentPageId).toBe(p1Id);
    expect(dupPage.isLocked).toBe(false);

    // 3. Single-bound move (beforePageId only & afterPageId only)
    const s1 = (await api('/api/v1/pages', { method: 'POST', token: memberToken, body: JSON.stringify({ spaceId: seed.spaceId, parentPageId: p1Id, title: 'S1' }) })).json.page as { id: string; position: string };
    const s2 = (await api('/api/v1/pages', { method: 'POST', token: memberToken, body: JSON.stringify({ spaceId: seed.spaceId, parentPageId: p1Id, title: 'S2' }) })).json.page as { id: string; position: string };
    const s3 = (await api('/api/v1/pages', { method: 'POST', token: memberToken, body: JSON.stringify({ spaceId: seed.spaceId, parentPageId: p1Id, title: 'S3' }) })).json.page as { id: string; position: string };

    // Move s3 with ONLY beforePageId: s1 -> must land strictly between s1 and s2!
    const moveBeforeOnly = await api(`/api/v1/pages/${s3.id}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ parentPageId: p1Id, beforePageId: s1.id })
    });
    expect(moveBeforeOnly.status).toBe(200);
    const s3AfterBeforeOnly = (moveBeforeOnly.json.page as { position: string }).position;
    expect(s3AfterBeforeOnly > s1.position && s3AfterBeforeOnly < s2.position).toBe(true);

    // Move s1 with ONLY afterPageId: s2 -> must land strictly between s3AfterBeforeOnly and s2!
    const moveAfterOnly = await api(`/api/v1/pages/${s1.id}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ parentPageId: p1Id, afterPageId: s2.id })
    });
    expect(moveAfterOnly.status).toBe(200);
    const s1AfterOnly = (moveAfterOnly.json.page as { position: string }).position;
    expect(s1AfterOnly > s3AfterBeforeOnly && s1AfterOnly < s2.position).toBe(true);

    // 4. Unlocked task backing page move -> 422 TASK_PAGE_NOT_MOVABLE
    const taskRes = await api(`/api/v1/databases/${seed.databaseId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'Task Page Move Check' })
    });
    const taskItem = taskRes.json.item as { id: string; pageId: string };
    const moveTaskPage = await api(`/api/v1/pages/${taskItem.pageId}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ parentPageId: null })
    });
    expect(moveTaskPage.status).toBe(422);
    expect(moveTaskPage.json.errorCode).toBe('TASK_PAGE_NOT_MOVABLE');

    // 5. [MAJ-01] Subtree cascade soft-delete aborts when descendant (p3) is locked, succeeds when unlocked
    await api(`/api/v1/pages/${p3Id}/lock`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ isLocked: true })
    });
    const blockedCascade = await api(`/api/v1/pages/${p1Id}`, { method: 'DELETE', token: memberToken });
    expect(blockedCascade.status).toBe(403);
    expect(blockedCascade.json.errorCode).toBe('PAGE_LOCKED');

    // Verify p1, p2, p3 are ALL still active in DB
    const activeRows = await conn.db.select({ id: pages.id, deletedAt: pages.deletedAt }).from(pages).where(eq(pages.id, p1Id));
    expect(activeRows[0]?.deletedAt).toBeNull();

    await api(`/api/v1/pages/${p3Id}/lock`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ isLocked: false })
    });
    const cascadeOk = await api(`/api/v1/pages/${p1Id}`, { method: 'DELETE', token: memberToken });
    expect(cascadeOk.status).toBe(200);

    // Both p2 and p3 (and p1's hostedDb) must now be soft-deleted
    const [p2Row] = await conn.db.select({ deletedAt: pages.deletedAt }).from(pages).where(eq(pages.id, p2Id));
    const [p3Row] = await conn.db.select({ deletedAt: pages.deletedAt }).from(pages).where(eq(pages.id, p3Id));
    const hostedDbId = (hostedDb.json.database as { id: string }).id;
    const [hostedDbRow] = await conn.db
      .select({ deletedAt: taskDatabases.deletedAt })
      .from(taskDatabases)
      .where(eq(taskDatabases.id, hostedDbId));
    expect(p2Row?.deletedAt).not.toBeNull();
    expect(p3Row?.deletedAt).not.toBeNull();
    expect(hostedDbRow?.deletedAt).not.toBeNull();

    // 6. Restore task backing page fails with 409 PARENT_DATABASE_IN_TRASH when parent database is soft-deleted
    const orphanDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Orphaned Guard DB' })
    });
    expect(orphanDbRes.status).toBe(201);
    const orphanDbId = (orphanDbRes.json.database as { id: string }).id;
    const hostedTask = await api(`/api/v1/databases/${orphanDbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'Orphaned DB Task' })
    });
    expect(hostedTask.status).toBe(201);
    const hostedTaskPageId = (hostedTask.json.item as { pageId: string }).pageId;
    await api(`/api/v1/pages/${hostedTaskPageId}`, { method: 'DELETE', token: memberToken });
    await conn.db.update(taskDatabases).set({ deletedAt: new Date() }).where(eq(taskDatabases.id, orphanDbId));

    const restoreBlocked = await api(`/api/v1/pages/${hostedTaskPageId}/restore`, {
      method: 'POST',
      token: memberToken
    });
    expect(restoreBlocked.status).toBe(409);
    expect(restoreBlocked.json.errorCode).toBe('PARENT_DATABASE_IN_TRASH');

    // 7. DELETE /api/v1/trash (admin only) empties unlocked trash cleanly
    const memberEmptyTrash = await api('/api/v1/trash', { method: 'DELETE', token: memberToken });
    expect(memberEmptyTrash.status).toBe(403);

    const adminEmptyTrash = await api(`/api/v1/trash?spaceId=${seed.spaceId}`, {
      method: 'DELETE',
      token: adminToken
    });
    expect(adminEmptyTrash.status).toBe(200);
    expect(typeof adminEmptyTrash.json.deletedCount).toBe('number');
    expect((adminEmptyTrash.json.deletedCount as number) >= 3).toBe(true);
  });

  it('supports comment pagination, edit, cascade delete, resolve deleted-page guard, and live WS item:upserted / comment:updated', async () => {
    const taskRes = await api(`/api/v1/databases/${seed.databaseId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'Comment Sync Task' })
    });
    expect(taskRes.status).toBe(201);
    const taskItem = taskRes.json.item as { id: string; pageId: string };

    const wsAdmin = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    wsAdmin.send(JSON.stringify({ type: 'join_page', pageId: taskItem.pageId }));
    await waitForWsEvent(wsAdmin, (e) => e.type === 'presence:update');

    try {
      // Create 3 comments (2 root, 1 reply) and verify item:upserted arrives
      const upsertP = waitForWsEvent<{ type: string; itemId: string; actorId?: string }>(
        wsAdmin,
        (e) => e.type === 'item:upserted' && e.itemId === taskItem.id
      );
      const c1 = await api(`/api/v1/pages/${taskItem.pageId}/comments`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ body: 'Root comment 1' })
      });
      expect(c1.status).toBe(201);
      expect((await upsertP).actorId).toBe(seed.memberUserId);
      const c1Id = (c1.json.comment as { id: string }).id;

      const c2 = await api(`/api/v1/pages/${taskItem.pageId}/comments`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ body: 'Reply to root 1', parentCommentId: c1Id })
      });
      const c2Id = (c2.json.comment as { id: string }).id;

      const c3 = await api(`/api/v1/pages/${taskItem.pageId}/comments`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ body: 'Root comment 2' })
      });
      const c3Id = (c3.json.comment as { id: string }).id;

      // Pagination check: limit=2&offset=1
      const pageSlice = await api(`/api/v1/pages/${taskItem.pageId}/comments?limit=2&offset=1`, {
        token: viewerToken
      });
      expect(pageSlice.status).toBe(200);
      expect(pageSlice.json.total).toBe(3);
      expect(pageSlice.json.hasMore).toBe(false);
      expect((pageSlice.json.items as unknown[]).length).toBe(2);

      // Edit comment: non-author member denied (403), author succeeds and emits comment:updated
      const nonAuthorEdit = await api(`/api/v1/comments/${c2Id}`, {
        method: 'PATCH',
        token: memberToken,
        body: JSON.stringify({ body: 'Hijack attempt' })
      });
      expect(nonAuthorEdit.status).toBe(403);

      const editWsP = waitForWsEvent<{ type: string; commentId: string; actorId?: string }>(
        wsAdmin,
        (e) => e.type === 'comment:updated' && e.commentId === c1Id
      );
      const authorEdit = await api(`/api/v1/comments/${c1Id}`, {
        method: 'PATCH',
        token: memberToken,
        body: JSON.stringify({ body: 'Root comment 1 (edited)' })
      });
      expect(authorEdit.status).toBe(200);
      expect((authorEdit.json.comment as { body: string }).body).toBe('Root comment 1 (edited)');
      expect((await editWsP).actorId).toBe(seed.memberUserId);

      // Resolve emits comment:updated (NEVER comment:created) + item:upserted
      const resolveWsP = waitForWsEvent<{ type: string; commentId: string }>(
        wsAdmin,
        (e) => e.type === 'comment:updated' && e.commentId === c3Id
      );
      const resolveRes = await api(`/api/v1/comments/${c3Id}/resolve`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({ isResolved: true })
      });
      expect(resolveRes.status).toBe(200);
      expect((await resolveWsP).type).toBe('comment:updated');

      // openCommentCount should now be 2 (c1 + c2 open, c3 resolved)
      const dbView1 = await api(`/api/v1/databases/${seed.databaseId}`, { token: memberToken });
      const taskRow1 = (dbView1.json.items as Array<{ id: string; openCommentCount: number }>).find(
        (i) => i.id === taskItem.id
      );
      expect(taskRow1?.openCommentCount).toBe(2);

      // DELETE root c1 cascades to reply c2 -> openCommentCount becomes 0
      const delRes = await api(`/api/v1/comments/${c1Id}`, { method: 'DELETE', token: memberToken });
      expect(delRes.status).toBe(200);
      const remaining = await conn.db.select().from(comments).where(eq(comments.pageId, taskItem.pageId));
      expect(remaining.map((r) => r.id)).toEqual([c3Id]);

      const dbView2 = await api(`/api/v1/databases/${seed.databaseId}`, { token: memberToken });
      const taskRow2 = (dbView2.json.items as Array<{ id: string; openCommentCount: number }>).find(
        (i) => i.id === taskItem.id
      );
      expect(taskRow2?.openCommentCount).toBe(0);

      // Soft-delete task page -> resolve on c3 must return 404 (isNull(pages.deletedAt))
      await api(`/api/v1/pages/${taskItem.pageId}`, { method: 'DELETE', token: adminToken });
      const resolveTrashed = await api(`/api/v1/comments/${c3Id}/resolve`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({ isResolved: false })
      });
      expect(resolveTrashed.status).toBe(404);
    } finally {
      wsAdmin.close();
    }
  });

  it('executes Vietnamese immutable_unaccent + prefix + task_databases search and enforces private-space filtering', async () => {
    // Create public Vietnamese page & private space with secret page + secret database
    const vnPage = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'Kế hoạch triển khai 2026 — Đặng Minh',
        markdown: 'Nội dung về tối ưu hệ thống.'
      })
    });
    expect(vnPage.status).toBe(201);

    const privSpace = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Private Search Vault', isPrivate: true })
    });
    const privSpaceId = (privSpace.json.space as { id: string }).id;

    await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: privSpaceId, title: 'SecretBoardRoadmap Alpha' })
    });
    await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: privSpaceId, name: 'SecretBoardDB Tracker' })
    });

    // Unaccented Vietnamese + đ/Đ + multi-word non-contiguous + prefix
    const vnSearch1 = await api(`/api/v1/search?q=${encodeURIComponent('ke hoach')}`, { token: viewerToken });
    expect(vnSearch1.status).toBe(200);
    expect((vnSearch1.json.items as Array<{ title: string }>).some((i) => i.title.includes('Kế hoạch'))).toBe(true);

    const vnSearchD = await api(`/api/v1/search?q=${encodeURIComponent('dang minh')}`, { token: viewerToken });
    expect((vnSearchD.json.items as Array<{ title: string }>).some((i) => i.title.includes('Đặng Minh'))).toBe(true);

    const vnMultiWord = await api(`/api/v1/search?q=${encodeURIComponent('ke 2026')}`, { token: viewerToken });
    expect((vnMultiWord.json.items as Array<{ title: string }>).some((i) => i.title.includes('2026'))).toBe(true);

    const prefixSearch = await api('/api/v1/search?q=kan', { token: viewerToken });
    expect((prefixSearch.json.items as Array<{ title: string }>).some((i) => i.title.toLowerCase().includes('kanban'))).toBe(true);

    // Task database search hit (kind: 'database')
    const dbSearch = await api('/api/v1/search?q=Sprint', { token: viewerToken });
    expect((dbSearch.json.items as Array<{ kind: string; databaseId: string | null }>).some((i) => i.kind === 'database' && i.databaseId === seed.databaseId)).toBe(true);

    // Private space isolation on BOTH empty q and non-empty q
    const memberEmpty = await api('/api/v1/search?q=&limit=50', { token: memberToken });
    expect((memberEmpty.json.items as Array<{ title: string }>).some((i) => i.title.includes('SecretBoard'))).toBe(false);

    const memberQuery = await api('/api/v1/search?q=SecretBoard', { token: memberToken });
    expect((memberQuery.json.items as unknown[]).length).toBe(0);

    // Admin sees private space pages & databases
    const adminQuery = await api('/api/v1/search?q=SecretBoard', { token: adminToken });
    const adminTitles = (adminQuery.json.items as Array<{ title: string }>).map((i) => i.title);
    expect(adminTitles).toContain('SecretBoardRoadmap Alpha');
    expect(adminTitles).toContain('SecretBoardDB Tracker');
  });

  it('enforces API key expiresInDays, canonical Idempotency-Key + TTL, appendMarkdown + XSS sanitization, Agent pages/comments, and strict private-space enforcement', async () => {
    // 1. Invalid expiresInDays -> 422; valid expiresInDays deduplicates scopes
    expect(
      (
        await api('/api/v1/integrations/api-keys', {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({ name: 'Bad TTL', scopes: ['tasks:read'], expiresInDays: 0 })
        })
      ).status
    ).toBe(422);

    const fullKeyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        name: 'M2 Full Agent',
        scopes: ['pages:read', 'pages:write', 'tasks:read', 'tasks:write', 'comments:write', 'pages:read'],
        expiresInDays: 7
      })
    });
    expect(fullKeyRes.status).toBe(201);
    const fullApiKey = fullKeyRes.json.apiKey as { scopes: string[]; expiresAt: string | null };
    expect(fullApiKey.scopes).toHaveLength(5);
    expect(fullApiKey.expiresAt).not.toBeNull();
    const agentKey = fullKeyRes.json.plainKey as string;

    const readOnlyKeyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Read Only M2', scopes: ['pages:read', 'tasks:read'] })
    });
    const readOnlyKey = readOnlyKeyRes.json.plainKey as string;

    // 2. Canonical JSON idempotency (reordered keys replay cleanly) & different path param conflict
    const taskResA = await api('/api/v1/agent/tasks', {
      method: 'POST',
      apiKey: agentKey,
      idempotencyKey: 'canon-task-001',
      body: `{\n  "title": "Canonical Task", "databaseId": "${seed.databaseId}", "markdown": ""\n}`
    });
    expect(taskResA.status).toBe(201);
    const taskAId = (taskResA.json.task as { id: string }).id;

    const taskResB = await api('/api/v1/agent/tasks', {
      method: 'POST',
      apiKey: agentKey,
      idempotencyKey: 'canon-task-001',
      body: `{"markdown":"","databaseId":"${seed.databaseId}","title":"Canonical Task"}`
    });
    expect(taskResB.status).toBe(201);
    expect(taskResB.headers.get('x-idempotency-replayed')).toBe('true');
    expect((taskResB.json.task as { id: string }).id).toBe(taskAId);

    // Expired idempotency record is replaced cleanly without 409 or replay header
    await conn.db
      .update(agentIdempotencyRecords)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(agentIdempotencyRecords.idempotencyKey, 'canon-task-001'));

    const reusedExpired = await api('/api/v1/agent/tasks', {
      method: 'POST',
      apiKey: agentKey,
      idempotencyKey: 'canon-task-001',
      body: JSON.stringify({ databaseId: seed.databaseId, title: 'Reused After TTL', markdown: '' })
    });
    expect(reusedExpired.status).toBe(201);
    expect(reusedExpired.headers.get('x-idempotency-replayed')).toBeNull();
    const taskBId = (reusedExpired.json.task as { id: string }).id;
    expect(taskBId).not.toBe(taskAId);

    // 3. PATCH /agent/tasks/:taskId: appendMarkdown on empty task strips leading empty paragraph + XSS + Idempotency-Key across taskIds
    const patchTaskBody1 = JSON.stringify({
      appendMarkdown: '## Notes\n- [xss](javascript:alert(1))'
    });
    const patchTaskBody2 = '{\n  "appendMarkdown": "## Notes\\n- [xss](javascript:alert(1))"\n}';

    const patch1 = await api(`/api/v1/agent/tasks/${taskAId}`, {
      method: 'PATCH',
      apiKey: agentKey,
      idempotencyKey: 'patch-task-idem-1',
      body: patchTaskBody1
    });
    expect(patch1.status).toBe(200);
    const nodes = (patch1.json.task as { contentJson: { content: Array<{ type: string; content?: unknown[] }> } }).contentJson
      .content;
    expect(nodes.map((n) => n.type)).toEqual(['heading', 'bulletList']);

    // Verify javascript: link mark was stripped by sanitizeTipTapDoc
    expect(JSON.stringify(nodes)).not.toContain('javascript:');

    const patchReplay = await api(`/api/v1/agent/tasks/${taskAId}`, {
      method: 'PATCH',
      apiKey: agentKey,
      idempotencyKey: 'patch-task-idem-1',
      body: patchTaskBody2
    });
    expect(patchReplay.status).toBe(200);
    expect(patchReplay.headers.get('x-idempotency-replayed')).toBe('true');

    // Reusing same Idempotency-Key on different taskId -> 409 IDEMPOTENCY_CONFLICT
    const patchWrongTask = await api(`/api/v1/agent/tasks/${taskBId}`, {
      method: 'PATCH',
      apiKey: agentKey,
      idempotencyKey: 'patch-task-idem-1',
      body: patchTaskBody1
    });
    expect(patchWrongTask.status).toBe(409);
    expect(patchWrongTask.json.errorCode).toBe('IDEMPOTENCY_CONFLICT');

    // 4. New Agent Pages & Comments endpoints + scope enforcement
    const pushedPage = await api('/api/v1/agent/pages', {
      method: 'POST',
      apiKey: agentKey,
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'Agent Empty Page', markdown: '' })
    });
    expect(pushedPage.status).toBe(201);
    const agentPageId = (pushedPage.json.page as { id: string }).id;

    // GET /agent/pages excludes task backing pages
    const listAgentPages = await api(`/api/v1/agent/pages?spaceId=${seed.spaceId}`, { apiKey: readOnlyKey });
    expect(listAgentPages.status).toBe(200);
    const listedPageIds = (listAgentPages.json.items as Array<{ id: string }>).map((p) => p.id);
    expect(listedPageIds).toContain(agentPageId);
    expect(listedPageIds).not.toContain((taskResA.json.task as { pageId: string }).pageId);

    // Scope checks
    expect(
      (
        await api(`/api/v1/agent/pages/${agentPageId}`, {
          method: 'PATCH',
          apiKey: readOnlyKey,
          body: JSON.stringify({ title: 'Denied' })
        })
      ).status
    ).toBe(403);
    expect(
      (
        await api(`/api/v1/agent/pages/${agentPageId}/comments`, {
          method: 'POST',
          apiKey: readOnlyKey,
          body: JSON.stringify({ body: 'Denied comment' })
        })
      ).status
    ).toBe(403);

    // PATCH /agent/pages/:pageId with appendMarkdown on empty page + GET /agent/pages/:pageId
    const patchedPage = await api(`/api/v1/agent/pages/${agentPageId}`, {
      method: 'PATCH',
      apiKey: agentKey,
      idempotencyKey: 'patch-page-idem-1',
      body: JSON.stringify({ appendMarkdown: '## Spec\n- Item A' })
    });
    expect(patchedPage.status).toBe(200);
    const pageNodes = (patchedPage.json.page as { contentJson: { content: Array<{ type: string }> } }).contentJson.content;
    expect(pageNodes.map((n) => n.type)).toEqual(['heading', 'bulletList']);

    const readAgentPage = await api(`/api/v1/agent/pages/${agentPageId}`, { apiKey: readOnlyKey });
    expect(readAgentPage.status).toBe(200);
    expect((readAgentPage.json.page as { markdown: string }).markdown).toContain('## Spec');

    // POST /agent/pages/:pageId/comments on task backing page emits comment:created & item:upserted
    const taskPageId = (taskResA.json.task as { pageId: string }).pageId;
    const wsMember = await openWs(wsBaseUrl, { Authorization: `Bearer ${memberToken}` });
    wsMember.send(JSON.stringify({ type: 'join_page', pageId: taskPageId }));
    await waitForWsEvent(wsMember, (e) => e.type === 'presence:update');

    try {
      const commentWsP = waitForWsEvent<{ type: string; pageId: string }>(
        wsMember,
        (e) => e.type === 'comment:created' && e.pageId === taskPageId
      );
      const itemWsP = waitForWsEvent<{ type: string; itemId: string }>(
        wsMember,
        (e) => e.type === 'item:upserted' && e.itemId === taskAId
      );
      const agentComment = await api(`/api/v1/agent/pages/${taskPageId}/comments`, {
        method: 'POST',
        apiKey: agentKey,
        idempotencyKey: 'agent-comment-1',
        body: JSON.stringify({ body: 'Automated verification passed.' })
      });
      expect(agentComment.status).toBe(201);
      await Promise.all([commentWsP, itemWsP]);
    } finally {
      wsMember.close();
    }

    // 5. Strict Private Space Enforcement on Agent API (createdById = admin, NOT initially in space_members)
    const [privSpace] = await conn.db
      .insert(spaces)
      .values({
        workspaceId: seed.workspaceId,
        name: 'Agent Private Space',
        slug: 'agent-private-space',
        icon: 'lock',
        isPrivate: true,
        position: 'z'
      })
      .returning();
    await conn.db.insert(spaceMembers).values({
      spaceId: privSpace!.id,
      userId: seed.memberUserId,
      addedByUserId: seed.memberUserId
    });
    const privPage = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: privSpace!.id, title: 'Hidden Agent Page' })
    });
    const privPageId = (privPage.json.page as { id: string }).id;
    const privDb = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: privSpace!.id, name: 'Hidden Agent DB' })
    });
    const privDbId = (privDb.json.database as { id: string }).id;
    const privTask = await api(`/api/v1/databases/${privDbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'Hidden Agent Task' })
    });
    const privTaskId = (privTask.json.item as { id: string }).id;

    // Admin creator NOT in space_members -> hidden from listings & 404 on direct access
    expect(
      ((await api('/api/v1/agent/spaces', { apiKey: agentKey })).json.items as Array<{ id: string }>).some(
        (s) => s.id === privSpace!.id
      )
    ).toBe(false);
    expect(
      ((await api('/api/v1/agent/databases', { apiKey: agentKey })).json.items as Array<{ id: string }>).some(
        (d) => d.id === privDbId
      )
    ).toBe(false);
    expect(
      ((await api('/api/v1/agent/tasks', { apiKey: agentKey })).json.items as Array<{ id: string }>).some(
        (t) => t.id === privTaskId
      )
    ).toBe(false);
    expect(
      ((await api('/api/v1/agent/pages', { apiKey: agentKey })).json.items as Array<{ id: string }>).some(
        (p) => p.id === privPageId
      )
    ).toBe(false);
    expect(
      (
        await api('/api/v1/agent/pages', {
          method: 'POST',
          apiKey: agentKey,
          body: JSON.stringify({ spaceId: privSpace!.id, title: 'Blocked' })
        })
      ).status
    ).toBe(404);
    expect(
      (
        await api('/api/v1/agent/tasks', {
          method: 'POST',
          apiKey: agentKey,
          body: JSON.stringify({ databaseId: privDbId, title: 'Blocked' })
        })
      ).status
    ).toBe(404);
    expect(
      (
        await api(`/api/v1/agent/tasks/${privTaskId}`, {
          method: 'PATCH',
          apiKey: agentKey,
          body: JSON.stringify({ statusKey: 'done' })
        })
      ).status
    ).toBe(404);
    expect((await api(`/api/v1/agent/pages/${privPageId}`, { apiKey: agentKey })).status).toBe(404);
    expect(
      (
        await api(`/api/v1/agent/pages/${privPageId}`, {
          method: 'PATCH',
          apiKey: agentKey,
          body: JSON.stringify({ title: 'Blocked' })
        })
      ).status
    ).toBe(404);
    expect(
      (
        await api(`/api/v1/agent/pages/${privPageId}/comments`, {
          method: 'POST',
          apiKey: agentKey,
          body: JSON.stringify({ body: 'Blocked' })
        })
      ).status
    ).toBe(404);

    // Add admin creator to space_members -> Agent endpoints succeed!
    await conn.db.insert(spaceMembers).values({
      spaceId: privSpace!.id,
      userId: seed.adminUserId,
      addedByUserId: seed.adminUserId
    });
    expect((await api(`/api/v1/agent/pages/${privPageId}`, { apiKey: agentKey })).status).toBe(200);
    expect(
      (
        await api(`/api/v1/agent/tasks/${privTaskId}`, {
          method: 'PATCH',
          apiKey: agentKey,
          body: JSON.stringify({ statusKey: 'in_progress' })
        })
      ).status
    ).toBe(200);

    // Deactivate creator -> fails closed at auth middleware with 401 API_KEY_CREATOR_INACTIVE on BOTH private & public spaces
    await conn.db.update(users).set({ isActive: false }).where(eq(users.id, seed.adminUserId));
    try {
      const deactivatedPrivateRes = await api(`/api/v1/agent/pages/${privPageId}`, { apiKey: agentKey });
      expect(deactivatedPrivateRes.status).toBe(401);
      expect(deactivatedPrivateRes.json.errorCode).toBe('API_KEY_CREATOR_INACTIVE');

      const deactivatedPublicRes = await api('/api/v1/agent/spaces', { apiKey: agentKey });
      expect(deactivatedPublicRes.status).toBe(401);
      expect(deactivatedPublicRes.json.errorCode).toBe('API_KEY_CREATOR_INACTIVE');
    } finally {
      await conn.db.update(users).set({ isActive: true }).where(eq(users.id, seed.adminUserId));
    }
  });

  it('remédiates cross-space host page move DB sync, trashed locked space delete guard, comments offset cap, concurrent agent positions, inactive assignee, and deep payload 422 guards', async () => {
    // 1. Cross-space host page move synchronizes hosted task_databases.space_id, descendant pages.space_id, and task-backing pages.space_id
    const sourceSpaceRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Source Move Public Space', isPrivate: false })
    });
    expect(sourceSpaceRes.status).toBe(201);
    const sourceSpaceId = (sourceSpaceRes.json.space as { id: string }).id;

    const targetSpaceRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Target Move Space', isPrivate: true, memberUserIds: [seed.memberUserId] })
    });
    expect(targetSpaceRes.status).toBe(201);
    const targetSpaceId = (targetSpaceRes.json.space as { id: string }).id;

    const hostRes = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: sourceSpaceId, title: 'Host Page For Move' })
    });
    expect(hostRes.status).toBe(201);
    const hostPageId = (hostRes.json.page as { id: string }).id;

    const childRes = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: sourceSpaceId, parentPageId: hostPageId, title: 'Host Child Page' })
    });
    expect(childRes.status).toBe(201);
    const childPageId = (childRes.json.page as { id: string }).id;

    const hostedDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: sourceSpaceId, hostPageId, name: 'Cross-Space Hosted DB' })
    });
    expect(hostedDbRes.status).toBe(201);
    const hostedDbId = (hostedDbRes.json.database as { id: string }).id;

    const childHostedDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: sourceSpaceId, hostPageId: childPageId, name: 'Child Hosted DB' })
    });
    expect(childHostedDbRes.status).toBe(201);
    const childHostedDbId = (childHostedDbRes.json.database as { id: string }).id;

    const hostTaskRes = await api(`/api/v1/databases/${hostedDbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'SecretHostedTaskAlpha', markdown: 'Hosted task confidential details' })
    });
    expect(hostTaskRes.status).toBe(201);
    const hostTaskPageId = (hostTaskRes.json.item as { pageId: string }).pageId;

    const trashedTaskRes = await api(`/api/v1/databases/${hostedDbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'SecretTrashedTaskGamma', markdown: 'Trashed hosted task' })
    });
    expect(trashedTaskRes.status).toBe(201);
    const trashedTaskPageId = (trashedTaskRes.json.item as { pageId: string }).pageId;
    const trashItemRes = await api(`/api/v1/pages/${trashedTaskPageId}`, {
      method: 'DELETE',
      token: memberToken
    });
    expect(trashItemRes.status).toBe(200);

    const childTaskRes = await api(`/api/v1/databases/${childHostedDbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'SecretChildHostedTaskBeta', markdown: 'Child hosted task confidential details' })
    });
    expect(childTaskRes.status).toBe(201);
    const childTaskPageId = (childTaskRes.json.item as { pageId: string }).pageId;

    const moveRes = await api(`/api/v1/pages/${hostPageId}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: targetSpaceId, parentPageId: null })
    });
    expect(moveRes.status).toBe(200);

    const [movedChild] = await conn.db.select({ spaceId: pages.spaceId }).from(pages).where(eq(pages.id, childPageId));
    const [movedDb] = await conn.db
      .select({ spaceId: taskDatabases.spaceId })
      .from(taskDatabases)
      .where(eq(taskDatabases.id, hostedDbId));
    const [movedChildDb] = await conn.db
      .select({ spaceId: taskDatabases.spaceId })
      .from(taskDatabases)
      .where(eq(taskDatabases.id, childHostedDbId));
    const [movedHostTaskPage] = await conn.db
      .select({ spaceId: pages.spaceId })
      .from(pages)
      .where(eq(pages.id, hostTaskPageId));
    const [movedTrashedTaskPage] = await conn.db
      .select({ spaceId: pages.spaceId })
      .from(pages)
      .where(eq(pages.id, trashedTaskPageId));
    const [movedChildTaskPage] = await conn.db
      .select({ spaceId: pages.spaceId })
      .from(pages)
      .where(eq(pages.id, childTaskPageId));

    expect(movedChild?.spaceId).toBe(targetSpaceId);
    expect(movedDb?.spaceId).toBe(targetSpaceId);
    expect(movedChildDb?.spaceId).toBe(targetSpaceId);
    expect(movedHostTaskPage?.spaceId).toBe(targetSpaceId);
    expect(movedTrashedTaskPage?.spaceId).toBe(targetSpaceId);
    expect(movedChildTaskPage?.spaceId).toBe(targetSpaceId);

    // Authorized member can read moved task pages; unauthorized viewer gets 403 SPACE_FORBIDDEN and 0 search hits
    const memberHostTaskPageRes = await api(`/api/v1/pages/${hostTaskPageId}`, { token: memberToken });
    expect(memberHostTaskPageRes.status).toBe(200);
    const memberChildTaskPageRes = await api(`/api/v1/pages/${childTaskPageId}`, { token: memberToken });
    expect(memberChildTaskPageRes.status).toBe(200);

    const viewerHostTaskPageRes = await api(`/api/v1/pages/${hostTaskPageId}`, { token: viewerToken });
    expect(viewerHostTaskPageRes.status).toBe(403);
    expect(viewerHostTaskPageRes.json.errorCode).toBe('SPACE_FORBIDDEN');
    const viewerChildTaskPageRes = await api(`/api/v1/pages/${childTaskPageId}`, { token: viewerToken });
    expect(viewerChildTaskPageRes.status).toBe(403);
    expect(viewerChildTaskPageRes.json.errorCode).toBe('SPACE_FORBIDDEN');

    const viewerSearchAlpha = await api('/api/v1/search?q=SecretHostedTaskAlpha', { token: viewerToken });
    expect(viewerSearchAlpha.status).toBe(200);
    expect((viewerSearchAlpha.json.items as unknown[]).length).toBe(0);
    const viewerSearchBeta = await api('/api/v1/search?q=SecretChildHostedTaskBeta', { token: viewerToken });
    expect(viewerSearchBeta.status).toBe(200);
    expect((viewerSearchBeta.json.items as unknown[]).length).toBe(0);

    const memberSearchAlpha = await api('/api/v1/search?q=SecretHostedTaskAlpha', { token: memberToken });
    expect(memberSearchAlpha.status).toBe(200);
    expect((memberSearchAlpha.json.items as unknown[]).length).toBeGreaterThanOrEqual(1);

    // Deleting the old source public space leaves moved hosted DBs and all task items (active + trashed) intact
    const delSourceSpaceRes = await api(`/api/v1/spaces/${sourceSpaceId}`, { method: 'DELETE', token: adminToken });
    expect(delSourceSpaceRes.status).toBe(200);

    const [survivingDb] = await conn.db.select({ id: taskDatabases.id }).from(taskDatabases).where(eq(taskDatabases.id, hostedDbId));
    const [survivingChildDb] = await conn.db
      .select({ id: taskDatabases.id })
      .from(taskDatabases)
      .where(eq(taskDatabases.id, childHostedDbId));
    const [survivingHostTask] = await conn.db
      .select({ id: databaseItems.id })
      .from(databaseItems)
      .where(eq(databaseItems.pageId, hostTaskPageId));
    const [survivingTrashedTask] = await conn.db
      .select({ id: databaseItems.id })
      .from(databaseItems)
      .where(eq(databaseItems.pageId, trashedTaskPageId));
    const [survivingChildTask] = await conn.db
      .select({ id: databaseItems.id })
      .from(databaseItems)
      .where(eq(databaseItems.pageId, childTaskPageId));

    expect(survivingDb?.id).toBe(hostedDbId);
    expect(survivingChildDb?.id).toBe(childHostedDbId);
    expect(survivingHostTask?.id).toBeTruthy();
    expect(survivingTrashedTask?.id).toBeTruthy();
    expect(survivingChildTask?.id).toBeTruthy();

    // 2. DELETE /spaces/:spaceId rejects locked page in trash (403 PAGE_LOCKED), succeeds after unlock
    const trashSpaceRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Trash Lock Guard Space' })
    });
    const trashSpaceId = (trashSpaceRes.json.space as { id: string }).id;
    const lockedTrashedPageRes = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: trashSpaceId, title: 'Locked Then Trashed' })
    });
    const lockedTrashedPageId = (lockedTrashedPageRes.json.page as { id: string }).id;
    // Soft-delete then lock (or lock in trash) to simulate locked trashed page
    await api(`/api/v1/pages/${lockedTrashedPageId}`, { method: 'DELETE', token: adminToken });
    await conn.db.update(pages).set({ isLocked: true }).where(eq(pages.id, lockedTrashedPageId));

    const blockedSpaceDel = await api(`/api/v1/spaces/${trashSpaceId}`, { method: 'DELETE', token: adminToken });
    expect(blockedSpaceDel.status).toBe(403);
    expect(blockedSpaceDel.json.errorCode).toBe('PAGE_LOCKED');

    await conn.db.update(pages).set({ isLocked: false }).where(eq(pages.id, lockedTrashedPageId));
    const okSpaceDel = await api(`/api/v1/spaces/${trashSpaceId}`, { method: 'DELETE', token: adminToken });
    expect(okSpaceDel.status).toBe(200);

    // 3. Comments offset upper cap prevents PG bigint/integer overflow
    const hugeOffsetComments = await api(`/api/v1/pages/${hostPageId}/comments?offset=1e20`, { token: memberToken });
    expect(hugeOffsetComments.status).toBe(200);
    expect(hugeOffsetComments.json.offset).toBe(100_000);
    expect(hugeOffsetComments.json.items).toEqual([]);

    // 4. Concurrent POST /agent/tasks & POST /agent/pages produce unique fractional positions
    const keyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        name: 'Concurrency & Depth Key',
        scopes: ['pages:read', 'pages:write', 'tasks:read', 'tasks:write', 'comments:write']
      })
    });
    expect(keyRes.status).toBe(201);
    const agentKey = keyRes.json.plainKey as string;

    const parallelTasks = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        api('/api/v1/agent/tasks', {
          method: 'POST',
          apiKey: agentKey,
          idempotencyKey: `conc-task-${i}`,
          body: JSON.stringify({
            databaseId: seed.databaseId,
            title: `Concurrent Agent Task ${i}`,
            statusKey: 'done',
            markdown: 'Parallel task'
          })
        })
      )
    );
    for (const r of parallelTasks) expect(r.status).toBe(201);
    const taskPositions = parallelTasks.map((r) => (r.json.task as { position: string }).position);
    expect(new Set(taskPositions).size).toBe(6);

    const parallelPages = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        api('/api/v1/agent/pages', {
          method: 'POST',
          apiKey: agentKey,
          idempotencyKey: `conc-page-${i}`,
          body: JSON.stringify({
            spaceId: seed.spaceId,
            title: `Concurrent Agent Page ${i}`,
            markdown: 'Parallel page'
          })
        })
      )
    );
    for (const r of parallelPages) expect(r.status).toBe(201);
    const pagePositions = parallelPages.map((r) => (r.json.page as { position: string }).position);
    expect(new Set(pagePositions).size).toBe(6);

    // 5. >64-level deep JSON nesting & deep blockquote Markdown return clean 422 (never 500)
    let deepObj: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 70; i += 1) {
      deepObj = { nested: deepObj };
    }
    const deepJsonRes = await api('/api/v1/agent/pages', {
      method: 'POST',
      apiKey: agentKey,
      idempotencyKey: 'deep-json-guard',
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'Deep JSON',
        markdown: 'Hello',
        extra: deepObj
      })
    });
    expect(deepJsonRes.status).toBe(422);
    expect(deepJsonRes.json.errorCode).toBe('PAYLOAD_TOO_DEEP');

    const deepBlockquote = `${'> '.repeat(15000)}boom`;
    const deepMdAgentRes = await api('/api/v1/agent/pages', {
      method: 'POST',
      apiKey: agentKey,
      idempotencyKey: 'deep-md-guard',
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'Deep Quote Agent',
        markdown: deepBlockquote
      })
    });
    expect(deepMdAgentRes.status).toBe(422);
    expect(deepMdAgentRes.json.errorCode).toBe('MARKDOWN_TOO_DEEP');

    const deepMdPageRes = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'Deep Quote Page',
        markdown: deepBlockquote
      })
    });
    expect(deepMdPageRes.status).toBe(422);
    expect(deepMdPageRes.json.errorCode).toBe('MARKDOWN_TOO_DEEP');

    // 6. resolveAssigneeByEmail rejects deactivated workspace member
    await conn.db.update(users).set({ isActive: false }).where(eq(users.id, seed.memberUserId));
    try {
      const inactiveAssigneeRes = await api('/api/v1/agent/tasks', {
        method: 'POST',
        apiKey: agentKey,
        idempotencyKey: 'inactive-assignee-check',
        body: JSON.stringify({
          databaseId: seed.databaseId,
          title: 'Inactive Assignee Task',
          assigneeEmail: 'member@teamdesk.local',
          markdown: ''
        })
      });
      expect(inactiveAssigneeRes.status).toBe(422);
      expect(inactiveAssigneeRes.json.errorCode).toBe('INVALID_ASSIGNEE');
    } finally {
      await conn.db.update(users).set({ isActive: true }).where(eq(users.id, seed.memberUserId));
    }
  });

  it('enforces 403 PAGE_LOCKED on DELETE /pages/:hostPageId for locked hosted-DB tasks and cascades atomic soft-delete + WS + search hiding when unlocked', async () => {
    const spaceRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Hosted Delete Guard Space', isPrivate: false })
    });
    expect(spaceRes.status).toBe(201);
    const spaceId = (spaceRes.json.space as { id: string }).id;

    const hostRes = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId, title: 'HostedDeleteRootAlpha' })
    });
    expect(hostRes.status).toBe(201);
    const hostPageId = (hostRes.json.page as { id: string }).id;

    const childRes = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId, parentPageId: hostPageId, title: 'HostedDeleteChildBeta' })
    });
    expect(childRes.status).toBe(201);
    const childPageId = (childRes.json.page as { id: string }).id;

    const hostedDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId, hostPageId, name: 'HostedDeleteDirectDB' })
    });
    expect(hostedDbRes.status).toBe(201);
    const hostedDbId = (hostedDbRes.json.database as { id: string }).id;

    const childHostedDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId, hostPageId: childPageId, name: 'HostedDeleteDescendantDB' })
    });
    expect(childHostedDbRes.status).toBe(201);
    const childHostedDbId = (childHostedDbRes.json.database as { id: string }).id;

    const directTaskRes = await api(`/api/v1/databases/${hostedDbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'HostedDeleteDirectTaskGamma' })
    });
    expect(directTaskRes.status).toBe(201);
    const directTask = directTaskRes.json.item as { id: string; pageId: string };

    const childTaskRes = await api(`/api/v1/databases/${childHostedDbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'HostedDeleteChildTaskDelta' })
    });
    expect(childTaskRes.status).toBe(201);
    const childTask = childTaskRes.json.item as { id: string; pageId: string };

    async function expectAllActive() {
      const [hPage] = await conn.db.select({ deletedAt: pages.deletedAt }).from(pages).where(eq(pages.id, hostPageId));
      const [cPage] = await conn.db.select({ deletedAt: pages.deletedAt }).from(pages).where(eq(pages.id, childPageId));
      const [dTaskPage] = await conn.db
        .select({ deletedAt: pages.deletedAt })
        .from(pages)
        .where(eq(pages.id, directTask.pageId));
      const [cTaskPage] = await conn.db
        .select({ deletedAt: pages.deletedAt })
        .from(pages)
        .where(eq(pages.id, childTask.pageId));
      const [hDb] = await conn.db
        .select({ deletedAt: taskDatabases.deletedAt })
        .from(taskDatabases)
        .where(eq(taskDatabases.id, hostedDbId));
      const [chDb] = await conn.db
        .select({ deletedAt: taskDatabases.deletedAt })
        .from(taskDatabases)
        .where(eq(taskDatabases.id, childHostedDbId));

      expect(hPage?.deletedAt).toBeNull();
      expect(cPage?.deletedAt).toBeNull();
      expect(dTaskPage?.deletedAt).toBeNull();
      expect(cTaskPage?.deletedAt).toBeNull();
      expect(hDb?.deletedAt).toBeNull();
      expect(chDb?.deletedAt).toBeNull();
    }

    // 1. Lock task-backing page in direct hostedDb -> DELETE hostPageId must return 403 PAGE_LOCKED with zero partial soft-delete
    const lockDirectRes = await api(`/api/v1/pages/${directTask.pageId}/lock`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ isLocked: true })
    });
    expect(lockDirectRes.status).toBe(200);

    const blockedDirectDel = await api(`/api/v1/pages/${hostPageId}`, { method: 'DELETE', token: memberToken });
    expect(blockedDirectDel.status).toBe(403);
    expect(blockedDirectDel.json.errorCode).toBe('PAGE_LOCKED');
    await expectAllActive();

    // Unlock direct task, lock task-backing page in descendant childHostedDb -> still 403 PAGE_LOCKED with zero partial soft-delete
    await api(`/api/v1/pages/${directTask.pageId}/lock`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ isLocked: false })
    });
    const lockChildRes = await api(`/api/v1/pages/${childTask.pageId}/lock`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ isLocked: true })
    });
    expect(lockChildRes.status).toBe(200);

    const blockedChildDel = await api(`/api/v1/pages/${hostPageId}`, { method: 'DELETE', token: memberToken });
    expect(blockedChildDel.status).toBe(403);
    expect(blockedChildDel.json.errorCode).toBe('PAGE_LOCKED');
    await expectAllActive();

    // 2. Unlock descendant task -> DELETE hostPageId succeeds, soft-deletes all, emits WS events, hides from search, blocks task restore
    await api(`/api/v1/pages/${childTask.pageId}/lock`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ isLocked: false })
    });

    const wsMember = await openWs(wsBaseUrl, { Authorization: `Bearer ${memberToken}` });
    try {
      const treeChangedP = waitForWsEvent<{ type: string; spaceId: string }>(
        wsMember,
        (e) => e.type === 'tree:changed' && e.spaceId === spaceId
      );
      const directDeletedP = waitForWsEvent<{ type: string; itemId: string; databaseId: string }>(
        wsMember,
        (e) => e.type === 'item:deleted' && e.itemId === directTask.id && e.databaseId === hostedDbId
      );
      const childDeletedP = waitForWsEvent<{ type: string; itemId: string; databaseId: string }>(
        wsMember,
        (e) => e.type === 'item:deleted' && e.itemId === childTask.id && e.databaseId === childHostedDbId
      );

      const delOk = await api(`/api/v1/pages/${hostPageId}`, { method: 'DELETE', token: memberToken });
      expect(delOk.status).toBe(200);

      await Promise.all([treeChangedP, directDeletedP, childDeletedP]);
    } finally {
      wsMember.close();
    }

    const [hPageAfter] = await conn.db.select({ deletedAt: pages.deletedAt }).from(pages).where(eq(pages.id, hostPageId));
    const [cPageAfter] = await conn.db.select({ deletedAt: pages.deletedAt }).from(pages).where(eq(pages.id, childPageId));
    const [dTaskPageAfter] = await conn.db
      .select({ deletedAt: pages.deletedAt })
      .from(pages)
      .where(eq(pages.id, directTask.pageId));
    const [cTaskPageAfter] = await conn.db
      .select({ deletedAt: pages.deletedAt })
      .from(pages)
      .where(eq(pages.id, childTask.pageId));
    const [dItemAfter] = await conn.db
      .select({ deletedAt: databaseItems.deletedAt })
      .from(databaseItems)
      .where(eq(databaseItems.id, directTask.id));
    const [cItemAfter] = await conn.db
      .select({ deletedAt: databaseItems.deletedAt })
      .from(databaseItems)
      .where(eq(databaseItems.id, childTask.id));
    const [hDbAfter] = await conn.db
      .select({ deletedAt: taskDatabases.deletedAt })
      .from(taskDatabases)
      .where(eq(taskDatabases.id, hostedDbId));
    const [chDbAfter] = await conn.db
      .select({ deletedAt: taskDatabases.deletedAt })
      .from(taskDatabases)
      .where(eq(taskDatabases.id, childHostedDbId));

    expect(hPageAfter?.deletedAt).not.toBeNull();
    expect(cPageAfter?.deletedAt).not.toBeNull();
    expect(dTaskPageAfter?.deletedAt).not.toBeNull();
    expect(cTaskPageAfter?.deletedAt).not.toBeNull();
    expect(dItemAfter?.deletedAt).not.toBeNull();
    expect(cItemAfter?.deletedAt).not.toBeNull();
    expect(hDbAfter?.deletedAt).not.toBeNull();
    expect(chDbAfter?.deletedAt).not.toBeNull();

    const searchAfterDelete = await api('/api/v1/search?q=HostedDelete', { token: memberToken });
    expect(searchAfterDelete.status).toBe(200);
    expect(searchAfterDelete.json.items).toEqual([]);

    const restoreDirectTaskBlocked = await api(`/api/v1/pages/${directTask.pageId}/restore`, {
      method: 'POST',
      token: memberToken
    });
    expect(restoreDirectTaskBlocked.status).toBe(409);
    expect(restoreDirectTaskBlocked.json.errorCode).toBe('PARENT_DATABASE_IN_TRASH');

    const restoreChildTaskBlocked = await api(`/api/v1/pages/${childTask.pageId}/restore`, {
      method: 'POST',
      token: memberToken
    });
    expect(restoreChildTaskBlocked.status).toBe(409);
    expect(restoreChildTaskBlocked.json.errorCode).toBe('PARENT_DATABASE_IN_TRASH');
  });

  it('[GAP-2] clamps immediate-next sibling on stale both-bound POST /pages/:pageId/move and rejects reversed bounds with 400', async () => {
    const parentRes = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'Move Bounds Parent' })
    });
    expect(parentRes.status).toBe(201);
    const parentPageId = (parentRes.json.page as { id: string }).id;

    const createChild = async (title: string) => {
      const res = await api('/api/v1/pages', {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ spaceId: seed.spaceId, parentPageId, title })
      });
      expect(res.status).toBe(201);
      return res.json.page as { id: string; position: string };
    };

    const p1 = await createChild('P1');
    const p2 = await createChild('P2');
    const p3 = await createChild('P3');
    const p4 = await createChild('P4');

    const moveP3 = await api(`/api/v1/pages/${p3.id}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ parentPageId, beforePageId: p1.id, afterPageId: p2.id })
    });
    expect(moveP3.status).toBe(200);
    const p3Pos = (moveP3.json.page as { position: string }).position;
    expect(compareFractionalKeys(p1.position, p3Pos)).toBeLessThan(0);
    expect(compareFractionalKeys(p3Pos, p2.position)).toBeLessThan(0);

    // Move P4 with stale bounds [P1, P2] -> must clamp upperPos to P3.position, avoiding duplicate position
    const moveP4 = await api(`/api/v1/pages/${p4.id}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ parentPageId, beforePageId: p1.id, afterPageId: p2.id })
    });
    expect(moveP4.status).toBe(200);
    const p4Pos = (moveP4.json.page as { position: string }).position;
    expect(p4Pos).not.toBe(p3Pos);
    expect(compareFractionalKeys(p1.position, p4Pos)).toBeLessThan(0);
    expect(compareFractionalKeys(p4Pos, p3Pos)).toBeLessThan(0);
    expect(compareFractionalKeys(p3Pos, p2.position)).toBeLessThan(0);

    // Reversed bounds [P2, P1] -> 400 INVALID_MOVE_BOUNDS
    const invalidMove = await api(`/api/v1/pages/${p4.id}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ parentPageId, beforePageId: p2.id, afterPageId: p1.id })
    });
    expect(invalidMove.status).toBe(400);
    expect(invalidMove.json.errorCode).toBe('INVALID_MOVE_BOUNDS');
  });

  it('[M6-T5 R2-3] DELETE /trash counts empty trashed taskDatabases and POST /pages/:id/duplicate preserves emoji surrogate pairs', async () => {
    // 1. Empty trash containing only an empty trashed database -> deletedCount >= 1 (1, not 0)
    await api(`/api/v1/trash?spaceId=${seed.spaceId}`, { method: 'DELETE', token: adminToken });

    const emptyDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Empty Trashed DB' })
    });
    expect(emptyDbRes.status).toBe(201);
    const emptyDbId = (emptyDbRes.json.database as { id: string }).id;

    const delDbRes = await api(`/api/v1/databases/${emptyDbId}`, { method: 'DELETE', token: adminToken });
    expect(delDbRes.status).toBe(200);

    const emptyTrashRes = await api(`/api/v1/trash?spaceId=${seed.spaceId}`, {
      method: 'DELETE',
      token: adminToken
    });
    expect(emptyTrashRes.status).toBe(200);
    expect(emptyTrashRes.json.ok).toBe(true);
    expect(emptyTrashRes.json.deletedCount).toBe(1);

    const remainingDb = await conn.db
      .select({ id: taskDatabases.id })
      .from(taskDatabases)
      .where(eq(taskDatabases.id, emptyDbId));
    expect(remainingDb).toHaveLength(0);

    // 2. Duplicate 100-emoji (200 UTF-16 code unit) page title without splitting surrogate pairs
    const emojiTitle = '😀'.repeat(100);
    const emojiPageRes = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, title: emojiTitle })
    });
    expect(emojiPageRes.status).toBe(201);
    const emojiPageId = (emojiPageRes.json.page as { id: string }).id;

    const dupEmojiRes = await api(`/api/v1/pages/${emojiPageId}/duplicate`, {
      method: 'POST',
      token: memberToken
    });
    expect(dupEmojiRes.status).toBe(201);
    const dupTitle = (dupEmojiRes.json.page as { title: string }).title;
    expect(dupTitle.endsWith(' (Copy)')).toBe(true);
    expect(dupTitle.length).toBeLessThanOrEqual(200);
    expect(dupTitle).not.toContain('\uFFFD');
    expect(dupTitle.isWellFormed()).toBe(true);
  });
});
