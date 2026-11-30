import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDatabase, type SeedResult } from '../src/db/seed.js';
import { createLogger } from '../src/lib/logger.js';
import { noopRealtimePublisher } from '../src/lib/realtimeBus.js';
import type { Hono } from 'hono';
import type { AppEnv } from '../src/types.js';

describe('Core REST API Integration Suite (Real PostgreSQL 16)', () => {
  let conn: DbConnection;
  let app: Hono<AppEnv>;
  let seed: SeedResult;
  let adminToken: string;
  let memberToken: string;
  let viewerToken: string;

  async function req(path: string, init?: RequestInit & { token?: string }) {
    const headers = new Headers(init?.headers);
    if (init?.token) {
      headers.set('Authorization', `Bearer ${init.token}`);
    }
    if (init?.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const res = await app.request(path, { ...init, headers });
    const json = await res.json();
    return { status: res.status, headers: res.headers, json };
  }

  beforeAll(async () => {
    process.env.VITEST = 'true';
    const config = loadConfig();
    await runMigrations(config.testDatabaseUrl);
    conn = createDbConnection(config.testDatabaseUrl);

    // Reset test database cleanly before seeding
    await conn.pool.query(
      'TRUNCATE TABLE agent_idempotency_records, agent_api_keys, comments, database_item_values, database_items, database_views, database_properties, task_databases, pages, space_members, spaces, workspace_members, workspaces, users CASCADE;'
    );
    seed = await seedDatabase(conn.db);

    app = createApp({
      config: { ...config, databaseUrl: config.testDatabaseUrl },
      db: conn.db,
      pool: conn.pool,
      logger: createLogger(true),
      realtime: noopRealtimePublisher
    });

    const loginAdmin = await req('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
    });
    expect(loginAdmin.status).toBe(200);
    adminToken = loginAdmin.json.token;

    const loginMember = await req('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'member@teamdesk.local', password: 'Member@123456' })
    });
    expect(loginMember.status).toBe(200);
    memberToken = loginMember.json.token;

    const loginViewer = await req('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'viewer@teamdesk.local', password: 'Viewer@123456' })
    });
    expect(loginViewer.status).toBe(200);
    viewerToken = loginViewer.json.token;
  });

  afterAll(async () => {
    await conn.close();
  });

  it('returns healthy status from /health and valid OpenAPI 3.1 from /openapi.json', async () => {
    const health = await req('/health');
    expect(health.status).toBe(200);
    expect(health.json.db).toBe('connected');

    const spec = await req('/openapi.json');
    expect(spec.status).toBe(200);
    expect(spec.json.openapi).toBe('3.1.0');
    expect(spec.json.paths['/api/v1/agent/tasks']).toBeDefined();
  });

  it('rejects bad credentials (401 RFC 7807) and enforces admin-only member management', async () => {
    const badLogin = await req('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'WrongPassword!' })
    });
    expect(badLogin.status).toBe(401);
    expect(badLogin.json.errorCode).toBe('INVALID_CREDENTIALS');
    expect(typeof badLogin.json.traceId).toBe('string');

    // Member cannot create users (403)
    const memberCreate = await req('/api/v1/members', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ email: 'new@teamdesk.local', password: 'NewUser@123', displayName: 'New User', role: 'member' })
    });
    expect(memberCreate.status).toBe(403);
    expect(memberCreate.json.errorCode).toBe('FORBIDDEN');

    // Admin cannot demote the last admin (409)
    const demoteLastAdmin = await req(`/api/v1/members/${seed.adminUserId}/role`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ role: 'member' })
    });
    expect(demoteLastAdmin.status).toBe(409);
    expect(demoteLastAdmin.json.errorCode).toBe('LAST_ADMIN_REQUIRED');
  });

  it('enforces Viewer read-only RBAC across pages, databases, and comments', async () => {
    const treeRes = await req(`/api/v1/spaces/${seed.spaceId}/tree`, { token: viewerToken });
    expect(treeRes.status).toBe(200);
    // Task backing pages must NOT clutter the sidebar page tree
    expect(treeRes.json.pages).toHaveLength(1);
    expect(treeRes.json.databases).toHaveLength(1);

    const createPage = await req('/api/v1/pages', {
      method: 'POST',
      token: viewerToken,
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'Unauthorized Page' })
    });
    expect(createPage.status).toBe(403);

    const createTask = await req(`/api/v1/databases/${seed.databaseId}/items`, {
      method: 'POST',
      token: viewerToken,
      body: JSON.stringify({ title: 'Unauthorized Task' })
    });
    expect(createTask.status).toBe(403);
  });

  it('supports hierarchical pages, anti-cycle move guard, lock immutability, optimistic concurrency 409, and trash/restore', async () => {
    // 1. Create parent & child page
    const p1 = await req('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'Architecture Specs',
        markdown: '# ADR 001\nUse PostgreSQL 16 with **3NF** schema.'
      })
    });
    expect(p1.status).toBe(201);
    const parentId = p1.json.page.id as string;

    const p2 = await req('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        parentPageId: parentId,
        title: 'Database Indexing Notes'
      })
    });
    expect(p2.status).toBe(201);
    const childId = p2.json.page.id as string;

    // 2. Cycle prevention: cannot move parent under its own child OR under itself
    const selfCycle = await req(`/api/v1/pages/${parentId}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ parentPageId: parentId })
    });
    expect(selfCycle.status).toBe(400);
    expect(selfCycle.json.errorCode).toBe('CYCLE_DETECTED');

    const descendantCycle = await req(`/api/v1/pages/${parentId}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ parentPageId: childId })
    });
    expect(descendantCycle.status).toBe(400);
    expect(descendantCycle.json.errorCode).toBe('CYCLE_DETECTED');

    // 3. Optimistic concurrency (rowVersion)
    const patchOk = await req(`/api/v1/pages/${parentId}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({ title: 'Architecture Specs v2', rowVersion: 1 })
    });
    expect(patchOk.status).toBe(200);
    expect(patchOk.json.page.rowVersion).toBe(2);

    const stalePatch = await req(`/api/v1/pages/${parentId}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({ title: 'Stale Overwrite', rowVersion: 1 })
    });
    expect(stalePatch.status).toBe(409);
    expect(stalePatch.json.errorCode).toBe('VERSION_CONFLICT');
    expect(stalePatch.json.currentRowVersion).toBe(2);

    // 4. Immutability Lock (is_locked -> 403 on PATCH / DELETE / MOVE)
    const lockRes = await req(`/api/v1/pages/${parentId}/lock`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ isLocked: true })
    });
    expect(lockRes.status).toBe(200);
    expect(lockRes.json.page.isLocked).toBe(true);

    const lockedEdit = await req(`/api/v1/pages/${parentId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ title: 'Bypass Attempt', rowVersion: 2 })
    });
    expect(lockedEdit.status).toBe(403);
    expect(lockedEdit.json.errorCode).toBe('PAGE_LOCKED');

    const lockedDelete = await req(`/api/v1/pages/${parentId}`, {
      method: 'DELETE',
      token: adminToken
    });
    expect(lockedDelete.status).toBe(403);

    // Unlock -> Soft Delete -> Trash -> Restore -> Permanent Delete RBAC
    await req(`/api/v1/pages/${parentId}/lock`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ isLocked: false })
    });
    const softDel = await req(`/api/v1/pages/${childId}`, { method: 'DELETE', token: memberToken });
    expect(softDel.status).toBe(200);

    const trash = await req('/api/v1/trash', { token: memberToken });
    expect(trash.status).toBe(200);
    expect(trash.json.items.some((t: { id: string }) => t.id === childId)).toBe(true);

    // Member cannot permanently delete (403)
    const memberPerm = await req(`/api/v1/pages/${childId}/permanent`, { method: 'DELETE', token: memberToken });
    expect(memberPerm.status).toBe(403);

    // Restore works cleanly
    const restored = await req(`/api/v1/pages/${childId}/restore`, { method: 'POST', token: memberToken });
    expect(restored.status).toBe(200);
    expect(restored.json.page.deletedAt).toBeNull();
  });

  it('manages Task Databases (1-to-1 item/page, Kanban Fractional Indexing, validation, filter/sort, and comments)', async () => {
    // Reject invalid statusKey (422)
    const badStatus = await req(`/api/v1/databases/${seed.databaseId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'Bad Status Task', statusKey: 'non_existent_column' })
    });
    expect(badStatus.status).toBe(422);
    expect(badStatus.json.errorCode).toBe('INVALID_STATUS_KEY');

    // Create 2 tasks in 'todo'
    const t1 = await req(`/api/v1/databases/${seed.databaseId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        title: 'Implement Kanban Drag & Drop',
        statusKey: 'todo',
        priorityKey: 'urgent',
        assigneeId: seed.memberUserId,
        markdown: '## Checklist\n- [ ] Wire `@dnd-kit`\n- [ ] Emit WebSocket event'
      })
    });
    expect(t1.status).toBe(201);

    const t2 = await req(`/api/v1/databases/${seed.databaseId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        title: 'Write Side-Peek Comments UI',
        statusKey: 'todo',
        priorityKey: 'high'
      })
    });
    expect(t2.status).toBe(201);

    // Move t2 to 'in_progress'
    const moved = await req(`/api/v1/items/${t2.json.item.id}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ statusKey: 'in_progress' })
    });
    expect(moved.status).toBe(200);
    expect(moved.json.item.statusKey).toBe('in_progress');

    // Filter database by priority=urgent
    const filtered = await req(`/api/v1/databases/${seed.databaseId}?priority=urgent&sortBy=title&sortDir=asc`, {
      token: viewerToken
    });
    expect(filtered.status).toBe(200);
    expect(filtered.json.items).toHaveLength(1);
    expect(filtered.json.items[0].id).toBe(t1.json.item.id);

    // Side-Peek detail + Comment + Resolve
    const detail = await req(`/api/v1/databases/${seed.databaseId}/items/${t1.json.item.id}`, { token: memberToken });
    expect(detail.status).toBe(200);
    expect(detail.json.item.contentJson.type).toBe('doc');

    const comment = await req(`/api/v1/pages/${detail.json.item.pageId}/comments`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ body: 'Đã kiểm tra xong thứ tự cột!' })
    });
    expect(comment.status).toBe(201);

    const resolved = await req(`/api/v1/comments/${comment.json.comment.id}/resolve`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ isResolved: true })
    });
    expect(resolved.status).toBe(200);
    expect(resolved.json.comment.isResolved).toBe(true);
  });

  it('executes PostgreSQL tsvector Full-Text Search across both standalone Pages and Tasks safely', async () => {
    const searchTask = await req('/api/v1/search?q=Kanban', { token: viewerToken });
    expect(searchTask.status).toBe(200);
    expect(searchTask.json.items.length).toBeGreaterThan(0);
    expect(searchTask.json.items.some((i: { kind: string }) => i.kind === 'task')).toBe(true);

    // Empty query returns recent items cleanly
    const recent = await req('/api/v1/search?q=', { token: viewerToken });
    expect(recent.status).toBe(200);
    expect(recent.json.items.length).toBeGreaterThan(0);

    // SQL injection / special tsquery punctuation stays safely parameterized
    const hostile = await req(`/api/v1/search?q=${encodeURIComponent("'; DROP TABLE pages; -- (&&)")}`, {
      token: viewerToken
    });
    expect(hostile.status).toBe(200);
    expect(Array.isArray(hostile.json.items)).toBe(true);
  });
});
