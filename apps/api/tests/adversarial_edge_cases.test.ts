import { eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import {
  agentApiKeys,
  comments,
  databaseItems,
  pages,
  spaces,
  users,
  workspaceMembers,
  workspaces
} from '../src/db/schema.js';
import { seedDatabase, type SeedResult } from '../src/db/seed.js';
import { createLogger } from '../src/lib/logger.js';
import { generateApiKeySecret, hashPassword } from '../src/lib/password.js';
import { noopRealtimePublisher } from '../src/lib/realtimeBus.js';
import type { AppEnv } from '../src/types.js';

interface JsonResponse {
  status: number;
  headers: Headers;
  json: Record<string, unknown>;
}

describe('Adversarial Edge Cases & Security Isolation Suite (Real PostgreSQL 16)', () => {
  let conn: DbConnection;
  let app: Hono<AppEnv>;
  let seed: SeedResult;
  let adminTokenA: string;
  let memberTokenA: string;
  let agentKeyA: string;

  // Tenant B fixtures for Cross-Workspace IDOR testing
  let workspaceBId: string;
  let spaceBId: string;
  let adminUserBId: string;
  let adminTokenB: string;
  let agentKeyB: string;

  async function req(
    path: string,
    init?: Omit<RequestInit, 'body'> & {
      body?: string;
      token?: string;
      apiKey?: string;
      idempotencyKey?: string;
    }
  ): Promise<JsonResponse> {
    const headers = new Headers(init?.headers);
    if (init?.token) {
      headers.set('Authorization', `Bearer ${init.token}`);
    }
    if (init?.apiKey) {
      headers.set('X-API-Key', init.apiKey);
    }
    if (init?.idempotencyKey !== undefined) {
      headers.set('Idempotency-Key', init.idempotencyKey);
    }
    if (init?.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const res = await app.request(path, {
      method: init?.method,
      headers,
      body: init?.body
    });
    const json = (await res.json()) as Record<string, unknown>;
    return { status: res.status, headers: res.headers, json };
  }

  function expectRfc7807Problem(res: JsonResponse, expectedStatus: number, expectedErrorCode: string): void {
    expect(res.status).toBe(expectedStatus);
    expect(res.headers.get('content-type') ?? '').toContain('application/problem+json');
    expect(res.json.type).toBe('about:blank');
    expect(res.json.status).toBe(expectedStatus);
    expect(res.json.errorCode).toBe(expectedErrorCode);
    expect(typeof res.json.title).toBe('string');
    expect((res.json.title as string).length).toBeGreaterThan(0);
    expect(typeof res.json.detail).toBe('string');
    expect((res.json.detail as string).length).toBeGreaterThan(0);
    expect(typeof res.json.traceId).toBe('string');
    expect((res.json.traceId as string).length).toBeGreaterThan(0);
    expect(res.headers.get('x-trace-id')).toBe(res.json.traceId);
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

    // Insert Workspace B + Admin User B + Space B directly into PostgreSQL
    const [wsB] = await conn.db
      .insert(workspaces)
      .values({ name: 'Tenant Beta Workspace', slug: 'tenant-beta-hq' })
      .returning({ id: workspaces.id });
    workspaceBId = wsB!.id;

    const betaPasswordHash = await hashPassword('BetaAdmin@123456');
    const [userB] = await conn.db
      .insert(users)
      .values({
        email: 'admin@beta.local',
        passwordHash: betaPasswordHash,
        displayName: 'Beta Admin'
      })
      .returning({ id: users.id });
    adminUserBId = userB!.id;

    await conn.db.insert(workspaceMembers).values({
      workspaceId: workspaceBId,
      userId: adminUserBId,
      role: 'admin'
    });

    const [spB] = await conn.db
      .insert(spaces)
      .values({
        workspaceId: workspaceBId,
        name: 'Beta Engineering',
        slug: 'beta-engineering',
        icon: 'folder',
        isPrivate: false,
        position: 'V'
      })
      .returning({ id: spaces.id });
    spaceBId = spB!.id;

    app = createApp({
      config: { ...config, databaseUrl: config.testDatabaseUrl },
      db: conn.db,
      pool: conn.pool,
      logger: createLogger(true),
      realtime: noopRealtimePublisher
    });

    const loginAdminA = await req('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
    });
    expect(loginAdminA.status).toBe(200);
    adminTokenA = loginAdminA.json.token as string;

    const loginMemberA = await req('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'member@teamdesk.local', password: 'Member@123456' })
    });
    expect(loginMemberA.status).toBe(200);
    memberTokenA = loginMemberA.json.token as string;

    const loginAdminB = await req('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@beta.local', password: 'BetaAdmin@123456' })
    });
    expect(loginAdminB.status).toBe(200);
    expect((loginAdminB.json.workspace as { id: string }).id).toBe(workspaceBId);
    expect(loginAdminB.json.role).toBe('admin');
    adminTokenB = loginAdminB.json.token as string;

    const createKeyA = await req('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminTokenA,
      body: JSON.stringify({
        name: 'Workspace A Full Agent Key',
        scopes: ['tasks:read', 'tasks:write', 'pages:read', 'pages:write']
      })
    });
    expect(createKeyA.status).toBe(201);
    agentKeyA = createKeyA.json.plainKey as string;

    const createKeyB = await req('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminTokenB,
      body: JSON.stringify({
        name: 'Workspace B Full Agent Key',
        scopes: ['tasks:read', 'tasks:write', 'pages:read', 'pages:write']
      })
    });
    expect(createKeyB.status).toBe(201);
    agentKeyB = createKeyB.json.plainKey as string;
  });

  afterAll(async () => {
    await conn.close();
  });

  it('enforces strict Cross-Workspace IDOR isolation (404 across pages, spaces, databases, items, comments, members, and API keys)', async () => {
    // Create dedicated Workspace A resources
    const createdPage = await req('/api/v1/pages', {
      method: 'POST',
      token: adminTokenA,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'Confidential Workspace A Roadmap',
        markdown: 'Secret Alpha Spec'
      })
    });
    expect(createdPage.status).toBe(201);
    const wsAPageId = (createdPage.json.page as { id: string }).id;

    const createdItem = await req(`/api/v1/databases/${seed.databaseId}/items`, {
      method: 'POST',
      token: adminTokenA,
      body: JSON.stringify({
        title: 'Confidential Workspace A Task',
        statusKey: 'todo',
        priorityKey: 'high'
      })
    });
    expect(createdItem.status).toBe(201);
    const wsAItemId = (createdItem.json.item as { id: string }).id;

    const createdComment = await req(`/api/v1/pages/${wsAPageId}/comments`, {
      method: 'POST',
      token: adminTokenA,
      body: JSON.stringify({ body: 'Internal Workspace A review comment' })
    });
    expect(createdComment.status).toBe(201);
    const wsACommentId = (createdComment.json.comment as { id: string }).id;

    const createdTargetKey = await req('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminTokenA,
      body: JSON.stringify({ name: 'Target Key To Protect', scopes: ['tasks:read'] })
    });
    expect(createdTargetKey.status).toBe(201);
    const wsAKeyId = (createdTargetKey.json.apiKey as { id: string }).id;

    // 1. Pages IDOR checks (GET / PATCH / DELETE / LOCK / MOVE / CREATE in foreign space)
    expectRfc7807Problem(await req(`/api/v1/pages/${wsAPageId}`, { token: adminTokenB }), 404, 'PAGE_NOT_FOUND');

    expectRfc7807Problem(
      await req(`/api/v1/pages/${wsAPageId}`, {
        method: 'PATCH',
        token: adminTokenB,
        body: JSON.stringify({ title: 'IDOR Overwrite', rowVersion: 1 })
      }),
      404,
      'PAGE_NOT_FOUND'
    );

    expectRfc7807Problem(
      await req(`/api/v1/pages/${wsAPageId}`, { method: 'DELETE', token: adminTokenB }),
      404,
      'PAGE_NOT_FOUND'
    );

    expectRfc7807Problem(
      await req(`/api/v1/pages/${wsAPageId}/lock`, {
        method: 'POST',
        token: adminTokenB,
        body: JSON.stringify({ isLocked: true })
      }),
      404,
      'PAGE_NOT_FOUND'
    );

    expectRfc7807Problem(
      await req(`/api/v1/pages/${wsAPageId}/move`, {
        method: 'POST',
        token: adminTokenB,
        body: JSON.stringify({ parentPageId: null })
      }),
      404,
      'PAGE_NOT_FOUND'
    );

    expectRfc7807Problem(
      await req('/api/v1/pages', {
        method: 'POST',
        token: adminTokenB,
        body: JSON.stringify({ spaceId: seed.spaceId, title: 'Foreign Space Injection' })
      }),
      404,
      'SPACE_NOT_FOUND'
    );

    // 2. Space tree IDOR check
    expectRfc7807Problem(
      await req(`/api/v1/spaces/${seed.spaceId}/tree`, { token: adminTokenB }),
      404,
      'SPACE_NOT_FOUND'
    );

    // 3. Databases & Items IDOR checks
    expectRfc7807Problem(
      await req(`/api/v1/databases/${seed.databaseId}`, { token: adminTokenB }),
      404,
      'DATABASE_NOT_FOUND'
    );

    expectRfc7807Problem(
      await req('/api/v1/databases', {
        method: 'POST',
        token: adminTokenB,
        body: JSON.stringify({ spaceId: seed.spaceId, name: 'Foreign Space DB' })
      }),
      404,
      'SPACE_NOT_FOUND'
    );

    expectRfc7807Problem(
      await req(`/api/v1/databases/${seed.databaseId}/items`, {
        method: 'POST',
        token: adminTokenB,
        body: JSON.stringify({ title: 'Cross-Tenant Task Injection' })
      }),
      404,
      'DATABASE_NOT_FOUND'
    );

    expectRfc7807Problem(
      await req(`/api/v1/databases/${seed.databaseId}/items/${wsAItemId}`, { token: adminTokenB }),
      404,
      'DATABASE_NOT_FOUND'
    );

    expectRfc7807Problem(
      await req(`/api/v1/databases/${seed.databaseId}/items/${wsAItemId}`, {
        method: 'PATCH',
        token: adminTokenB,
        body: JSON.stringify({ title: 'Cross-Tenant Task Edit', rowVersion: 1 })
      }),
      404,
      'DATABASE_NOT_FOUND'
    );

    expectRfc7807Problem(
      await req(`/api/v1/databases/${seed.databaseId}/items/${wsAItemId}`, {
        method: 'DELETE',
        token: adminTokenB
      }),
      404,
      'DATABASE_NOT_FOUND'
    );

    expectRfc7807Problem(
      await req(`/api/v1/items/${wsAItemId}/move`, {
        method: 'POST',
        token: adminTokenB,
        body: JSON.stringify({ statusKey: 'done' })
      }),
      404,
      'ITEM_NOT_FOUND'
    );

    // 4. Comments IDOR checks (GET / POST / RESOLVE)
    expectRfc7807Problem(
      await req(`/api/v1/pages/${wsAPageId}/comments`, { token: adminTokenB }),
      404,
      'PAGE_NOT_FOUND'
    );

    expectRfc7807Problem(
      await req(`/api/v1/pages/${wsAPageId}/comments`, {
        method: 'POST',
        token: adminTokenB,
        body: JSON.stringify({ body: 'Unauthorized Cross-Tenant Comment' })
      }),
      404,
      'PAGE_NOT_FOUND'
    );

    expectRfc7807Problem(
      await req(`/api/v1/comments/${wsACommentId}/resolve`, {
        method: 'PATCH',
        token: adminTokenB,
        body: JSON.stringify({ isResolved: true })
      }),
      404,
      'COMMENT_NOT_FOUND'
    );

    // 5. API Key revocation & Member role update IDOR checks
    expectRfc7807Problem(
      await req(`/api/v1/integrations/api-keys/${wsAKeyId}`, {
        method: 'DELETE',
        token: adminTokenB
      }),
      404,
      'API_KEY_NOT_FOUND'
    );

    expectRfc7807Problem(
      await req(`/api/v1/members/${seed.memberUserId}/role`, {
        method: 'PATCH',
        token: adminTokenB,
        body: JSON.stringify({ role: 'admin' })
      }),
      404,
      'MEMBER_NOT_FOUND'
    );

    // 6. Collection & Search isolation (Workspace B sees zero Workspace A data)
    const wsBDbs = await req('/api/v1/databases', { token: adminTokenB });
    expect(wsBDbs.status).toBe(200);
    expect(wsBDbs.json.items).toEqual([]);

    const wsBSearch = await req('/api/v1/search?q=Confidential', { token: adminTokenB });
    expect(wsBSearch.status).toBe(200);
    expect(wsBSearch.json.items).toEqual([]);

    // 7. Agent API key cross-workspace isolation
    expectRfc7807Problem(
      await req('/api/v1/agent/tasks', {
        method: 'POST',
        apiKey: agentKeyB,
        body: JSON.stringify({ databaseId: seed.databaseId, title: 'Agent Cross-Tenant Push' })
      }),
      404,
      'DATABASE_NOT_FOUND'
    );

    expectRfc7807Problem(
      await req(`/api/v1/agent/tasks/${wsAItemId}`, {
        method: 'PATCH',
        apiKey: agentKeyB,
        body: JSON.stringify({ statusKey: 'done' })
      }),
      404,
      'ITEM_NOT_FOUND'
    );

    expectRfc7807Problem(
      await req('/api/v1/agent/pages', {
        method: 'POST',
        apiKey: agentKeyB,
        body: JSON.stringify({ spaceId: seed.spaceId, title: 'Agent Cross-Tenant Page' })
      }),
      404,
      'SPACE_NOT_FOUND'
    );

    // 8. Verify PostgreSQL persistence remained untouched for Workspace A
    const [persistedPage] = await conn.db.select().from(pages).where(eq(pages.id, wsAPageId)).limit(1);
    expect(persistedPage?.title).toBe('Confidential Workspace A Roadmap');
    expect(persistedPage?.isLocked).toBe(false);
    expect(persistedPage?.deletedAt).toBeNull();

    const [persistedComment] = await conn.db.select().from(comments).where(eq(comments.id, wsACommentId)).limit(1);
    expect(persistedComment?.isResolved).toBe(false);

    const [persistedKey] = await conn.db.select().from(agentApiKeys).where(eq(agentApiKeys.id, wsAKeyId)).limit(1);
    expect(persistedKey?.revokedAt).toBeNull();
  });

  it('rejects cross-workspace parentPageId injection on POST /api/v1/agent/pages', async () => {
    const res = await req('/api/v1/agent/pages', {
      method: 'POST',
      apiKey: agentKeyB,
      body: JSON.stringify({
        spaceId: spaceBId,
        parentPageId: seed.welcomePageId, // Belongs to Workspace A!
        title: 'Cross-Tenant Orphan Link Attempt',
        markdown: 'Should be rejected with 404 PARENT_PAGE_NOT_FOUND'
      })
    });
    expectRfc7807Problem(res, 404, 'PARENT_PAGE_NOT_FOUND');
  });

  it('resolves true parallel optimistic concurrency race on PATCH /api/v1/pages/:id with strictly one 200 (v2) and one 409 (VERSION_CONFLICT)', async () => {
    const created = await req('/api/v1/pages', {
      method: 'POST',
      token: memberTokenA,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'Concurrency Target Page v1',
        markdown: 'Initial baseline content'
      })
    });
    expect(created.status).toBe(201);
    const pageId = (created.json.page as { id: string }).id;
    expect((created.json.page as { rowVersion: number }).rowVersion).toBe(1);

    // Fire 2 truly simultaneous PATCH requests with identical rowVersion: 1
    const [res1, res2] = await Promise.all([
      req(`/api/v1/pages/${pageId}`, {
        method: 'PATCH',
        token: adminTokenA,
        body: JSON.stringify({ title: 'Concurrent Update Alpha', rowVersion: 1 })
      }),
      req(`/api/v1/pages/${pageId}`, {
        method: 'PATCH',
        token: memberTokenA,
        body: JSON.stringify({ title: 'Concurrent Update Beta', rowVersion: 1 })
      })
    ]);

    const responses = [res1, res2];
    const winners = responses.filter((r) => r.status === 200);
    const conflicts = responses.filter((r) => r.status === 409);

    expect(winners).toHaveLength(1);
    expect(conflicts).toHaveLength(1);

    const winner = winners[0]!;
    const conflict = conflicts[0]!;

    expect((winner.json.page as { rowVersion: number }).rowVersion).toBe(2);
    expectRfc7807Problem(conflict, 409, 'VERSION_CONFLICT');
    expect(conflict.json.currentRowVersion).toBe(2);

    // Verify real PostgreSQL row matches winner exactly (v2, zero lost updates)
    const [dbPage] = await conn.db.select().from(pages).where(eq(pages.id, pageId)).limit(1);
    expect(dbPage?.rowVersion).toBe(2);
    expect(dbPage?.title).toBe((winner.json.page as { title: string }).title);
  });

  it('enforces Immutability Lock (403 PAGE_LOCKED) across all Task & Page mutation surfaces', async () => {
    const created = await req(`/api/v1/databases/${seed.databaseId}/items`, {
      method: 'POST',
      token: memberTokenA,
      body: JSON.stringify({
        title: 'Locked Compliance Task',
        statusKey: 'todo',
        priorityKey: 'high',
        markdown: 'Original approved specification'
      })
    });
    expect(created.status).toBe(201);
    const item = created.json.item as { id: string; pageId: string; rowVersion: number };

    // Lock the task's backing page
    const locked = await req(`/api/v1/pages/${item.pageId}/lock`, {
      method: 'POST',
      token: adminTokenA,
      body: JSON.stringify({ isLocked: true })
    });
    expect(locked.status).toBe(200);
    expect((locked.json.page as { isLocked: boolean }).isLocked).toBe(true);

    // (a) PATCH /api/v1/databases/:dbId/items/:itemId -> 403 PAGE_LOCKED (even as Admin)
    expectRfc7807Problem(
      await req(`/api/v1/databases/${seed.databaseId}/items/${item.id}`, {
        method: 'PATCH',
        token: adminTokenA,
        body: JSON.stringify({ title: 'Tampered Title', statusKey: 'done', rowVersion: item.rowVersion })
      }),
      403,
      'PAGE_LOCKED'
    );

    // (b) POST /api/v1/items/:itemId/move -> 403 PAGE_LOCKED
    expectRfc7807Problem(
      await req(`/api/v1/items/${item.id}/move`, {
        method: 'POST',
        token: adminTokenA,
        body: JSON.stringify({ statusKey: 'in_progress' })
      }),
      403,
      'PAGE_LOCKED'
    );

    // (c) DELETE /api/v1/databases/:dbId/items/:itemId -> 403 PAGE_LOCKED
    expectRfc7807Problem(
      await req(`/api/v1/databases/${seed.databaseId}/items/${item.id}`, {
        method: 'DELETE',
        token: adminTokenA
      }),
      403,
      'PAGE_LOCKED'
    );

    // (d) PATCH /api/v1/agent/tasks/:taskId -> 403 PAGE_LOCKED
    expectRfc7807Problem(
      await req(`/api/v1/agent/tasks/${item.id}`, {
        method: 'PATCH',
        apiKey: agentKeyA,
        body: JSON.stringify({ statusKey: 'done', appendMarkdown: '\nUnauthorized Agent Append' })
      }),
      403,
      'PAGE_LOCKED'
    );

    // (e) Backing page direct mutations also blocked -> 403 PAGE_LOCKED
    expectRfc7807Problem(
      await req(`/api/v1/pages/${item.pageId}`, {
        method: 'PATCH',
        token: adminTokenA,
        body: JSON.stringify({ title: 'Backing Page Bypass', rowVersion: 1 })
      }),
      403,
      'PAGE_LOCKED'
    );

    expectRfc7807Problem(
      await req(`/api/v1/pages/${item.pageId}/move`, {
        method: 'POST',
        token: adminTokenA,
        body: JSON.stringify({ parentPageId: null })
      }),
      403,
      'PAGE_LOCKED'
    );

    expectRfc7807Problem(
      await req(`/api/v1/pages/${item.pageId}`, {
        method: 'DELETE',
        token: adminTokenA
      }),
      403,
      'PAGE_LOCKED'
    );

    // Verify PostgreSQL state is 100% preserved
    const [dbItem] = await conn.db.select().from(databaseItems).where(eq(databaseItems.id, item.id)).limit(1);
    const [dbPage] = await conn.db.select().from(pages).where(eq(pages.id, item.pageId)).limit(1);
    expect(dbItem?.statusKey).toBe('todo');
    expect(dbItem?.rowVersion).toBe(1);
    expect(dbItem?.deletedAt).toBeNull();
    expect(dbPage?.title).toBe('Locked Compliance Task');
    expect(dbPage?.isLocked).toBe(true);
    expect(dbPage?.deletedAt).toBeNull();

    // Unlock and verify mutation resumes cleanly
    const unlocked = await req(`/api/v1/pages/${item.pageId}/lock`, {
      method: 'POST',
      token: adminTokenA,
      body: JSON.stringify({ isLocked: false })
    });
    expect(unlocked.status).toBe(200);

    const agentPatched = await req(`/api/v1/agent/tasks/${item.id}`, {
      method: 'PATCH',
      apiKey: agentKeyA,
      body: JSON.stringify({ statusKey: 'in_progress' })
    });
    expect(agentPatched.status).toBe(200);
    expect((agentPatched.json.task as { statusKey: string }).statusKey).toBe('in_progress');
  });

  it('enforces Agent API security & boundary inputs (expired keys, oversized Idempotency-Key, invalid assigneeEmail, malformed UUIDs & invalid JSON)', async () => {
    // 1. Expired agent_api_keys (expires_at in the past) -> 401 API_KEY_EXPIRED
    const expiredSecret = generateApiKeySecret();
    const [insertedExpired] = await conn.db
      .insert(agentApiKeys)
      .values({
        workspaceId: seed.workspaceId,
        name: 'Expired Bot Key',
        keyPrefix: expiredSecret.keyPrefix,
        keyHash: expiredSecret.keyHash,
        scopes: ['tasks:read', 'tasks:write', 'pages:read', 'pages:write'],
        createdById: seed.adminUserId,
        expiresAt: new Date(Date.now() - 5 * 60 * 1000)
      })
      .returning({ id: agentApiKeys.id });

    expectRfc7807Problem(
      await req('/api/v1/agent/databases', { apiKey: expiredSecret.rawKey }),
      401,
      'API_KEY_EXPIRED'
    );
    expectRfc7807Problem(
      await req('/api/v1/agent/tasks', {
        method: 'POST',
        apiKey: expiredSecret.rawKey,
        body: JSON.stringify({ databaseId: seed.databaseId, title: 'Expired Push' })
      }),
      401,
      'API_KEY_EXPIRED'
    );

    // Ensure expired key did NOT update lastUsedAt
    const [expiredRow] = await conn.db
      .select({ lastUsedAt: agentApiKeys.lastUsedAt })
      .from(agentApiKeys)
      .where(eq(agentApiKeys.id, insertedExpired!.id))
      .limit(1);
    expect(expiredRow?.lastUsedAt).toBeNull();

    // 2. Oversized Idempotency-Key (> 128 chars) -> 400 INVALID_IDEMPOTENCY_KEY
    const oversizedKey = 'k'.repeat(129);
    expectRfc7807Problem(
      await req('/api/v1/agent/tasks', {
        method: 'POST',
        apiKey: agentKeyA,
        idempotencyKey: oversizedKey,
        body: JSON.stringify({ databaseId: seed.databaseId, title: 'Oversized Idem Task' })
      }),
      400,
      'INVALID_IDEMPOTENCY_KEY'
    );

    // Boundary check: exact 128-char Idempotency-Key succeeds and replays cleanly
    const exactMaxKey = 'm'.repeat(128);
    const maxKeyPayload = JSON.stringify({ databaseId: seed.databaseId, title: 'Boundary 128 Idem Task' });
    const maxKeyFirst = await req('/api/v1/agent/tasks', {
      method: 'POST',
      apiKey: agentKeyA,
      idempotencyKey: exactMaxKey,
      body: maxKeyPayload
    });
    expect(maxKeyFirst.status).toBe(201);
    const createdTaskId = (maxKeyFirst.json.task as { id: string }).id;

    const maxKeyReplay = await req('/api/v1/agent/tasks', {
      method: 'POST',
      apiKey: agentKeyA,
      idempotencyKey: exactMaxKey,
      body: maxKeyPayload
    });
    expect(maxKeyReplay.status).toBe(201);
    expect(maxKeyReplay.headers.get('x-idempotency-replayed')).toBe('true');
    expect((maxKeyReplay.json.task as { id: string }).id).toBe(createdTaskId);

    // 3. Invalid assigneeEmail -> 422 INVALID_ASSIGNEE (unknown email & foreign workspace email)
    expectRfc7807Problem(
      await req('/api/v1/agent/tasks', {
        method: 'POST',
        apiKey: agentKeyA,
        body: JSON.stringify({
          databaseId: seed.databaseId,
          title: 'Unknown Assignee Task',
          assigneeEmail: 'does-not-exist@teamdesk.local'
        })
      }),
      422,
      'INVALID_ASSIGNEE'
    );

    expectRfc7807Problem(
      await req('/api/v1/agent/tasks', {
        method: 'POST',
        apiKey: agentKeyA,
        body: JSON.stringify({
          databaseId: seed.databaseId,
          title: 'Foreign Workspace Assignee Task',
          assigneeEmail: 'admin@beta.local'
        })
      }),
      422,
      'INVALID_ASSIGNEE'
    );

    expectRfc7807Problem(
      await req(`/api/v1/agent/tasks/${createdTaskId}`, {
        method: 'PATCH',
        apiKey: agentKeyA,
        body: JSON.stringify({ assigneeEmail: 'ghost@external.example' })
      }),
      422,
      'INVALID_ASSIGNEE'
    );

    expectRfc7807Problem(
      await req(`/api/v1/databases/${seed.databaseId}/items`, {
        method: 'POST',
        token: adminTokenA,
        body: JSON.stringify({
          title: 'Foreign Assignee UUID Task',
          assigneeId: adminUserBId
        })
      }),
      422,
      'INVALID_ASSIGNEE'
    );

    // 4. Malformed UUID route & query params -> RFC 7807 400 INVALID_UUID with traceId
    expectRfc7807Problem(await req('/api/v1/pages/not-a-valid-uuid', { token: adminTokenA }), 400, 'INVALID_UUID');
    expectRfc7807Problem(
      await req('/api/v1/spaces/12345-invalid/tree', { token: adminTokenA }),
      400,
      'INVALID_UUID'
    );
    expectRfc7807Problem(await req('/api/v1/databases/bad-uuid', { token: adminTokenA }), 400, 'INVALID_UUID');
    expectRfc7807Problem(
      await req(`/api/v1/databases/${seed.databaseId}?assigneeId=not-a-uuid`, { token: adminTokenA }),
      400,
      'INVALID_UUID'
    );
    expectRfc7807Problem(
      await req('/api/v1/agent/tasks/not-a-uuid', {
        method: 'PATCH',
        apiKey: agentKeyA,
        body: JSON.stringify({ statusKey: 'done' })
      }),
      400,
      'INVALID_UUID'
    );
    expectRfc7807Problem(
      await req('/api/v1/agent/tasks?databaseId=not-a-uuid', { apiKey: agentKeyA }),
      400,
      'INVALID_UUID'
    );

    // 5. Invalid JSON bodies -> RFC 7807 400 INVALID_JSON with traceId
    expectRfc7807Problem(
      await req('/api/v1/pages', {
        method: 'POST',
        token: adminTokenA,
        body: '{"spaceId": "broken-json'
      }),
      400,
      'INVALID_JSON'
    );
    expectRfc7807Problem(
      await req('/api/v1/agent/tasks', {
        method: 'POST',
        apiKey: agentKeyA,
        body: '{{{invalid-json'
      }),
      400,
      'INVALID_JSON'
    );
    expectRfc7807Problem(
      await req(`/api/v1/agent/tasks/${createdTaskId}`, {
        method: 'PATCH',
        apiKey: agentKeyA,
        body: '{"statusKey": }'
      }),
      400,
      'INVALID_JSON'
    );
    expectRfc7807Problem(
      await req('/api/v1/agent/pages', {
        method: 'POST',
        apiKey: agentKeyA,
        body: '[broken'
      }),
      400,
      'INVALID_JSON'
    );
  });

  it('rejects oversized Idempotency-Key (> 128 chars) on POST /api/v1/agent/pages with 400 INVALID_IDEMPOTENCY_KEY', async () => {
    const res = await req('/api/v1/agent/pages', {
      method: 'POST',
      apiKey: agentKeyA,
      idempotencyKey: 'p'.repeat(129),
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'Oversized Idem Page' })
    });
    expectRfc7807Problem(res, 400, 'INVALID_IDEMPOTENCY_KEY');
  });

  it('detaches restored child cleanly when parent remains deleted and rejects inverted/equal move bounds with 400 INVALID_MOVE_BOUNDS', async () => {
    // Part A: Tree Restore Edge Case (parent + child soft-deleted -> restore child while parent still deleted)
    const parentRes = await req('/api/v1/pages', {
      method: 'POST',
      token: memberTokenA,
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'Trash Parent Folder' })
    });
    expect(parentRes.status).toBe(201);
    const parentId = (parentRes.json.page as { id: string }).id;

    const childRes = await req('/api/v1/pages', {
      method: 'POST',
      token: memberTokenA,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        parentPageId: parentId,
        title: 'Orphaned Child To Restore'
      })
    });
    expect(childRes.status).toBe(201);
    const childId = (childRes.json.page as { id: string }).id;
    expect((childRes.json.page as { parentPageId: string | null }).parentPageId).toBe(parentId);

    // Soft-delete parent -> [MAJ-01] cascades soft-delete to child subtree atomically
    const delParent = await req(`/api/v1/pages/${parentId}`, { method: 'DELETE', token: memberTokenA });
    expect(delParent.status).toBe(200);
    const delChildAgain = await req(`/api/v1/pages/${childId}`, { method: 'DELETE', token: memberTokenA });
    expect(delChildAgain.status).toBe(404);

    // Restore child while parent is still in trash
    const restoreChild = await req(`/api/v1/pages/${childId}/restore`, {
      method: 'POST',
      token: memberTokenA
    });
    expect(restoreChild.status).toBe(200);
    expect((restoreChild.json.page as { deletedAt: string | null }).deletedAt).toBeNull();
    expect((restoreChild.json.page as { parentPageId: string | null }).parentPageId).toBeNull();

    // Verify real PostgreSQL persistence & visible root tree placement
    const [restoredRow] = await conn.db.select().from(pages).where(eq(pages.id, childId)).limit(1);
    expect(restoredRow?.deletedAt).toBeNull();
    expect(restoredRow?.parentPageId).toBeNull();

    const treeRes = await req(`/api/v1/spaces/${seed.spaceId}/tree`, { token: memberTokenA });
    expect(treeRes.status).toBe(200);
    const treePages = treeRes.json.pages as Array<{ id: string; parentPageId: string | null }>;
    const restoredTreeNode = treePages.find((p) => p.id === childId);
    expect(restoredTreeNode).toBeDefined();
    expect(restoredTreeNode?.parentPageId).toBeNull();
    expect(treePages.some((p) => p.id === parentId)).toBe(false);

    const detailRes = await req(`/api/v1/pages/${childId}`, { token: memberTokenA });
    expect(detailRes.status).toBe(200);
    expect(detailRes.json.breadcrumbs).toEqual([]);

    // Part B: Malformed Move Bounds on Kanban items (inverted & equal bounds -> 400 INVALID_MOVE_BOUNDS)
    const itemA = await req(`/api/v1/databases/${seed.databaseId}/items`, {
      method: 'POST',
      token: memberTokenA,
      body: JSON.stringify({ title: 'Bound Item A', statusKey: 'backlog' })
    });
    const itemB = await req(`/api/v1/databases/${seed.databaseId}/items`, {
      method: 'POST',
      token: memberTokenA,
      body: JSON.stringify({ title: 'Bound Item B', statusKey: 'backlog' })
    });
    const itemC = await req(`/api/v1/databases/${seed.databaseId}/items`, {
      method: 'POST',
      token: memberTokenA,
      body: JSON.stringify({ title: 'Bound Item C', statusKey: 'backlog' })
    });
    expect(itemA.status).toBe(201);
    expect(itemB.status).toBe(201);
    expect(itemC.status).toBe(201);

    const a = itemA.json.item as { id: string; position: string };
    const b = itemB.json.item as { id: string; position: string; rowVersion: number };
    const c = itemC.json.item as { id: string; position: string };
    expect(a.position < b.position).toBe(true);
    expect(b.position < c.position).toBe(true);

    // Inverted bounds: beforeItemId (C) has GREATER position than afterItemId (A)
    expectRfc7807Problem(
      await req(`/api/v1/items/${b.id}/move`, {
        method: 'POST',
        token: memberTokenA,
        body: JSON.stringify({
          statusKey: 'backlog',
          beforeItemId: c.id,
          afterItemId: a.id
        })
      }),
      400,
      'INVALID_MOVE_BOUNDS'
    );

    // Equal bounds: beforeItemId === afterItemId
    expectRfc7807Problem(
      await req(`/api/v1/items/${b.id}/move`, {
        method: 'POST',
        token: memberTokenA,
        body: JSON.stringify({
          statusKey: 'backlog',
          beforeItemId: a.id,
          afterItemId: a.id
        })
      }),
      400,
      'INVALID_MOVE_BOUNDS'
    );

    // Verify item B remained uncorrupted in PostgreSQL
    const [dbItemB] = await conn.db.select().from(databaseItems).where(eq(databaseItems.id, b.id)).limit(1);
    expect(dbItemB?.position).toBe(b.position);
    expect(dbItemB?.rowVersion).toBe(b.rowVersion);

    // Also verify inverted sibling bounds on POST /api/v1/pages/:id/move -> 400 INVALID_MOVE_BOUNDS
    const page1 = await req('/api/v1/pages', {
      method: 'POST',
      token: memberTokenA,
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'Sibling Page 1' })
    });
    const page2 = await req('/api/v1/pages', {
      method: 'POST',
      token: memberTokenA,
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'Sibling Page 2' })
    });
    const page3 = await req('/api/v1/pages', {
      method: 'POST',
      token: memberTokenA,
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'Sibling Page 3' })
    });
    expect(page1.status).toBe(201);
    expect(page2.status).toBe(201);
    expect(page3.status).toBe(201);

    const p1Id = (page1.json.page as { id: string }).id;
    const p2Id = (page2.json.page as { id: string }).id;
    const p3Id = (page3.json.page as { id: string }).id;

    expectRfc7807Problem(
      await req(`/api/v1/pages/${p2Id}/move`, {
        method: 'POST',
        token: memberTokenA,
        body: JSON.stringify({
          parentPageId: null,
          beforePageId: p3Id,
          afterPageId: p1Id
        })
      }),
      400,
      'INVALID_MOVE_BOUNDS'
    );
  });

  it('handles Markdown fenced code blocks with attributed info strings and backtick-containing fence lines without event-loop DoS', async () => {
    const pageRes = await req('/api/v1/pages', {
      method: 'POST',
      token: memberTokenA,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'Fenced Info String Regression Page',
        markdown: '```ts title="example"\nconst x = 1;\n```\n\n```js ```'
      })
    });
    expect(pageRes.status).toBe(201);
    const pageContent = ((pageRes.json.page as { contentJson: { content: Array<{ type: string; attrs?: { language?: string } }> } }).contentJson).content;
    expect(pageContent[0]?.type).toBe('codeBlock');
    expect(pageContent[0]?.attrs?.language).toBe('ts');
    expect(pageContent[1]?.type).toBe('paragraph');

    const agentTaskRes = await req('/api/v1/agent/tasks', {
      method: 'POST',
      apiKey: agentKeyA,
      body: JSON.stringify({
        databaseId: seed.databaseId,
        title: 'Agent Fenced Info String Task',
        markdown: '```python foo\nprint(1)\n```\n\n- item\n\n  ```ts foo\n  x\n  ```'
      })
    });
    expect(agentTaskRes.status).toBe(201);
    const taskPageId = (agentTaskRes.json.task as { pageId: string }).pageId;
    const taskPageRes = await req(`/api/v1/pages/${taskPageId}`, { token: memberTokenA });
    expect(taskPageRes.status).toBe(200);
    const taskContent = ((taskPageRes.json.page as { contentJson: { content: Array<{ type: string; attrs?: { language?: string } }> } }).contentJson).content;
    expect(taskContent[0]?.type).toBe('codeBlock');
    expect(taskContent[0]?.attrs?.language).toBe('python');
    expect(taskContent[1]?.type).toBe('bulletList');
  });

  it('persists 150k-180k pathological unclosed markdown payloads on POST /api/v1/pages in linear time without event-loop DoS', async () => {
    const underscorePayload = '_a '.repeat(60_000); // 180,000 chars (<= 200,000 schema cap)
    const t0 = performance.now();
    const res1 = await req('/api/v1/pages', {
      method: 'POST',
      token: memberTokenA,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'Linear Underscore 180k Page',
        markdown: underscorePayload
      })
    });
    const elapsed1 = performance.now() - t0;
    expect(res1.status).toBe(201);
    expect(elapsed1).toBeLessThan(2000);
    const page1 = res1.json.page as { plainText: string; contentJson: { content: Array<{ type: string }> } };
    expect(page1.contentJson.content[0]?.type).toBe('paragraph');
    expect(page1.plainText.length).toBeGreaterThanOrEqual(179_990);

    const bracketsPayload = '['.repeat(150_000);
    const t1 = performance.now();
    const res2 = await req('/api/v1/pages', {
      method: 'POST',
      token: memberTokenA,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'Linear Brackets 150k Page',
        markdown: bracketsPayload
      })
    });
    const elapsed2 = performance.now() - t1;
    expect(res2.status).toBe(201);
    expect(elapsed2).toBeLessThan(2000);
    const page2 = res2.json.page as { plainText: string; contentJson: { content: Array<{ type: string }> } };
    expect(page2.contentJson.content[0]?.type).toBe('paragraph');
    expect(page2.plainText).toHaveLength(150_000);
  });
});
