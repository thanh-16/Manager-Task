import fs from 'node:fs';
import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BUILTIN_TEMPLATES, TEAMDESK_MCP_TOOLS } from '@teamdesk/shared';
import { createApp } from '../src/app.js';
import { loadConfig, type AppConfig } from '../src/config.js';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { databaseItems, templates, users, workspaceMembers, workspaces } from '../src/db/schema.js';
import { seedDatabase, type SeedResult } from '../src/db/seed.js';
import { createLogger } from '../src/lib/logger.js';
import { hashPassword } from '../src/lib/password.js';
import { noopRealtimePublisher } from '../src/lib/realtimeBus.js';
import { RealtimeHub } from '../src/modules/realtime/hub.js';

describe('Templates, Timeline & Remote Streamable HTTP MCP Suite (Real PG16)', () => {
  let config: AppConfig;
  let conn: DbConnection;
  let realtime: RealtimeHub;
  let server: HttpServer;
  let baseUrl: string;
  let seed: SeedResult;
  let adminToken: string;
  let adminCookie: string;
  let memberToken: string;
  let member2Token: string;
  let viewerToken: string;
  let tenantBToken: string;
  let tempStaticRoot: string;
  let tempStaticDir: string;

  async function api(
    reqPath: string,
    init?: RequestInit & { token?: string; apiKey?: string; idempotencyKey?: string; cookie?: string }
  ) {
    const headers = new Headers(init?.headers);
    if (init?.token) headers.set('Authorization', `Bearer ${init.token}`);
    if (init?.apiKey) headers.set('X-API-Key', init.apiKey);
    if (init?.idempotencyKey) headers.set('Idempotency-Key', init.idempotencyKey);
    if (init?.cookie) headers.set('Cookie', init.cookie);
    if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

    const res = await fetch(`${baseUrl}${reqPath}`, { ...init, headers });
    const text = await res.text();
    let json: Record<string, unknown> | unknown[] | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown> | unknown[]) : null;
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

    // Prepare a real temp staticWebDir to prove /mcp is NEVER intercepted by SPA fallback
    tempStaticRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teamdesk-mcp-spa-'));
    tempStaticDir = path.join(tempStaticRoot, 'dist');
    fs.mkdirSync(tempStaticDir, { recursive: true });
    fs.writeFileSync(
      path.join(tempStaticDir, 'index.html'),
      '<!doctype html><html><body><div id="root">SPA</div></body></html>',
      'utf8'
    );

    const logger = createLogger(true);
    realtime = new RealtimeHub({
      jwtSecret: config.jwtSecret,
      db: conn.db,
      logger,
      allowedOrigins: ['http://localhost:5173']
    });

    const app = createApp({
      config: { ...config, databaseUrl: config.testDatabaseUrl, staticWebDir: tempStaticDir },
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

    // Login default seeded users
    const loginAdmin = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
    });
    expect(loginAdmin.status).toBe(200);
    adminToken = loginAdmin.json.token as string;
    const setCookie = loginAdmin.headers.get('set-cookie') || '';
    adminCookie = setCookie.split(';')[0] || '';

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

    // Create a second non-admin member in the same workspace to verify template delete RBAC
    const createdMember2 = await api('/api/v1/members', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        email: 'member2@teamdesk.local',
        password: 'Member2@123456',
        displayName: 'Second Member',
        role: 'member'
      })
    });
    expect(createdMember2.status).toBe(201);
    const loginMember2 = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'member2@teamdesk.local', password: 'Member2@123456' })
    });
    member2Token = loginMember2.json.token as string;

    // Seed isolated Tenant B for cross-workspace template isolation check
    const [wsB] = await conn.db.insert(workspaces).values({ name: 'Tenant B', slug: 'tenant-b-tpl' }).returning();
    const [userB] = await conn.db
      .insert(users)
      .values({
        email: 'admin@tenantb.local',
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
        email: 'admin@tenantb.local',
        password: 'TenantB@123456',
        workspaceSlug: 'tenant-b-tpl'
      })
    });
    expect(loginTenantB.status).toBe(200);
    tenantBToken = loginTenantB.json.token as string;
  });

  afterAll(async () => {
    await realtime.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await conn.close();
    fs.rmSync(tempStaticRoot, { recursive: true, force: true });
  });

  it('applies migration 0005 cleanly (start_date, date-order CHECK, timeline view CHECK, templates 3NF table)', async () => {
    const colRes = await conn.pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'database_items' AND column_name = 'start_date'`
    );
    expect(colRes.rows).toHaveLength(1);

    const constraintsRes = await conn.pool.query<{ conname: string; def: string }>(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname IN ('chk_database_items_date_order', 'chk_database_views_type')`
    );
    const conNames = constraintsRes.rows.map((r) => r.conname);
    expect(conNames).toContain('chk_database_items_date_order');
    expect(conNames).toContain('chk_database_views_type');
    const viewsCheckDef = constraintsRes.rows.find((r) => r.conname === 'chk_database_views_type')?.def ?? '';
    expect(viewsCheckDef).toContain('timeline');

    const tplChecksRes = await conn.pool.query<{ conname: string; def: string }>(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'templates'::regclass AND contype = 'c'`
    );
    expect(tplChecksRes.rows.some((r) => r.def.includes('kind') && r.def.includes('page') && r.def.includes('task'))).toBe(
      true
    );
    expect(
      tplChecksRes.rows.some((r) => r.def.includes('category') && r.def.includes('engineering') && r.def.includes('general'))
    ).toBe(true);

    const idxRes = await conn.pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE indexname IN ('ix_database_items_db_dates', 'ix_templates_workspace_kind', 'ix_templates_created_by_id')`
    );
    expect(idxRes.rows.map((r) => r.indexname)).toEqual(
      expect.arrayContaining(['ix_database_items_db_dates', 'ix_templates_workspace_kind', 'ix_templates_created_by_id'])
    );
  });

  it('supports Timeline startDate CRUD, partial PATCH date-order validation, timeline views, and GET /pages/:pageId', async () => {
    // 1. Default views on newly created database MUST stay 3 (Board/Table/List)
    const createdDb = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        name: 'Timeline Roadmap DB'
      })
    });
    expect(createdDb.status).toBe(201);
    const dbId = (createdDb.json.database as { id: string }).id;
    const initialViews = createdDb.json.views as Array<{ id: string; type: string }>;
    expect(initialViews).toHaveLength(3);

    // 2. Create a Timeline view cleanly with no groupByPropertyId
    const createdTimelineView = await api(`/api/v1/databases/${dbId}/views`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        name: 'Lộ trình Gantt',
        type: 'timeline',
        groupByPropertyId: null
      })
    });
    expect(createdTimelineView.status).toBe(201);
    expect((createdTimelineView.json.view as { type: string }).type).toBe('timeline');

    // 3. Switch an existing view to 'timeline' via PATCH
    const listView = initialViews.find((v) => v.type === 'list')!;
    const switchedView = await api(`/api/v1/databases/${dbId}/views/${listView.id}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({
        type: 'timeline',
        sortsJson: [{ propertyKey: 'startDate', direction: 'asc' }]
      })
    });
    expect(switchedView.status).toBe(200);
    expect((switchedView.json.view as { type: string }).type).toBe('timeline');

    // 4. Reject creating item with startDate > dueDate (422)
    const badCreate = await api(`/api/v1/databases/${dbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        title: 'Invalid Date Range Task',
        startDate: '2026-06-15T00:00:00.000Z',
        dueDate: '2026-06-10T00:00:00.000Z'
      })
    });
    expect(badCreate.status).toBe(422);
    expect(badCreate.json.errorCode).toBe('VALIDATION_ERROR');

    // 5. Create item with valid startDate <= dueDate
    const startIso = '2026-06-01T00:00:00.000Z';
    const dueIso = '2026-06-14T00:00:00.000Z';
    const createdItem = await api(`/api/v1/databases/${dbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        title: 'Milestone 1: Timeline Engine',
        startDate: startIso,
        dueDate: dueIso
      })
    });
    expect(createdItem.status).toBe(201);
    const item = createdItem.json.item as {
      id: string;
      pageId: string;
      startDate: string | null;
      dueDate: string | null;
      rowVersion: number;
    };
    expect(item.startDate).toBe(startIso);
    expect(item.dueDate).toBe(dueIso);

    // Verify DB persistence directly in PG16
    const dbRow = await conn.db.select().from(databaseItems).where(eq(databaseItems.id, item.id)).limit(1);
    expect(dbRow[0]?.startDate?.toISOString()).toBe(startIso);

    // 6. GET /databases/:databaseId projects startDate
    const dbPayload = await api(`/api/v1/databases/${dbId}`, { token: memberToken });
    expect(dbPayload.status).toBe(200);
    const listedItems = dbPayload.json.items as Array<{ id: string; startDate: string | null }>;
    expect(listedItems.find((i) => i.id === item.id)?.startDate).toBe(startIso);

    // 7. GET /databases/:databaseId/items/:itemId projects startDate
    const itemDetail = await api(`/api/v1/databases/${dbId}/items/${item.id}`, { token: memberToken });
    expect(itemDetail.status).toBe(200);
    expect((itemDetail.json.item as { startDate: string | null }).startDate).toBe(startIso);

    // 8. GET /pages/:pageId projects databaseItem.startDate
    const pageDetail = await api(`/api/v1/pages/${item.pageId}`, { token: memberToken });
    expect(pageDetail.status).toBe(200);
    expect((pageDetail.json.databaseItem as { startDate: string | null }).startDate).toBe(startIso);

    // 9. Partial PATCH moving dueDate BEFORE existing locked startDate -> 422 VALIDATION_ERROR (not 500!)
    const badPartialDue = await api(`/api/v1/databases/${dbId}/items/${item.id}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({
        dueDate: '2026-05-20T00:00:00.000Z',
        rowVersion: item.rowVersion
      })
    });
    expect(badPartialDue.status).toBe(422);
    expect(badPartialDue.json.errorCode).toBe('VALIDATION_ERROR');

    // 10. Partial PATCH moving startDate AFTER existing locked dueDate -> 422 VALIDATION_ERROR
    const badPartialStart = await api(`/api/v1/databases/${dbId}/items/${item.id}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({
        startDate: '2026-06-25T00:00:00.000Z',
        rowVersion: item.rowVersion
      })
    });
    expect(badPartialStart.status).toBe(422);
    expect(badPartialStart.json.errorCode).toBe('VALIDATION_ERROR');

    // 11. Valid partial PATCH updating startDate equal to dueDate succeeds
    const validPatch = await api(`/api/v1/databases/${dbId}/items/${item.id}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({
        startDate: dueIso,
        rowVersion: item.rowVersion
      })
    });
    expect(validPatch.status).toBe(200);
    expect((validPatch.json.item as { startDate: string | null; rowVersion: number }).startDate).toBe(dueIso);
    const nextVersion = (validPatch.json.item as { rowVersion: number }).rowVersion;

    // 12. Clearing startDate to null succeeds
    const clearStart = await api(`/api/v1/databases/${dbId}/items/${item.id}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({
        startDate: null,
        rowVersion: nextVersion
      })
    });
    expect(clearStart.status).toBe(200);
    expect((clearStart.json.item as { startDate: string | null }).startDate).toBeNull();
  });

  it('supports Agent REST startDate on GET/POST/PATCH /api/v1/agent/tasks and enforces date order', async () => {
    const keyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        name: 'Timeline Agent Key',
        scopes: ['tasks:read', 'tasks:write']
      })
    });
    expect(keyRes.status).toBe(201);
    const apiKey = keyRes.json.plainKey as string;

    // Reject startDate > dueDate on create
    const badCreate = await api('/api/v1/agent/tasks', {
      method: 'POST',
      apiKey,
      body: JSON.stringify({
        databaseId: seed.databaseId,
        title: 'Bad Agent Range',
        startDate: '2026-07-10T00:00:00.000Z',
        dueDate: '2026-07-01T00:00:00.000Z'
      })
    });
    expect(badCreate.status).toBe(422);

    // Valid create with startDate + dueDate
    const created = await api('/api/v1/agent/tasks', {
      method: 'POST',
      apiKey,
      body: JSON.stringify({
        databaseId: seed.databaseId,
        title: 'Agent Scheduled Task',
        priorityKey: 'urgent',
        startDate: '2026-07-01T00:00:00.000Z',
        dueDate: '2026-07-10T00:00:00.000Z',
        markdown: '## Plan\n- Ship Timeline'
      })
    });
    expect(created.status).toBe(201);
    const task = created.json.task as { id: string; startDate: string | null; dueDate: string | null };
    expect(task.startDate).toBe('2026-07-01T00:00:00.000Z');

    // GET /agent/tasks returns startDate and filters by priority & q
    const listed = await api('/api/v1/agent/tasks?priority=urgent&q=Scheduled', { apiKey });
    expect(listed.status).toBe(200);
    const listedItems = listed.json.items as Array<{ id: string; startDate: string | null }>;
    expect(listedItems.some((t) => t.id === task.id && t.startDate === '2026-07-01T00:00:00.000Z')).toBe(true);

    // Partial PATCH violating startDate > existing dueDate -> 422
    const badPatch = await api(`/api/v1/agent/tasks/${task.id}`, {
      method: 'PATCH',
      apiKey,
      body: JSON.stringify({
        startDate: '2026-07-15T00:00:00.000Z'
      })
    });
    expect(badPatch.status).toBe(422);
    expect(badPatch.json.errorCode).toBe('VALIDATION_ERROR');

    // Valid PATCH updating startDate
    const goodPatch = await api(`/api/v1/agent/tasks/${task.id}`, {
      method: 'PATCH',
      apiKey,
      body: JSON.stringify({
        startDate: '2026-07-03T00:00:00.000Z'
      })
    });
    expect(goodPatch.status).toBe(200);
    expect((goodPatch.json.task as { startDate: string | null }).startDate).toBe('2026-07-03T00:00:00.000Z');
  });

  it('implements Templates CRUD, RBAC, private space guards, apply Page/Task, and GET /agent/templates', async () => {
    // 1. GET /templates returns 6 built-ins initially (Viewer allowed)
    const initialList = await api('/api/v1/templates', { token: viewerToken });
    expect(initialList.status).toBe(200);
    expect(initialList.json.items as unknown[]).toHaveLength(BUILTIN_TEMPLATES.length);

    const pageOnly = await api('/api/v1/templates?kind=page', { token: viewerToken });
    expect(pageOnly.status).toBe(200);
    expect((pageOnly.json.items as Array<{ kind: string }>).every((t) => t.kind === 'page')).toBe(true);

    const badKind = await api('/api/v1/templates?kind=invalid', { token: viewerToken });
    expect(badKind.status).toBe(400);

    // 2. Viewer cannot create template (403)
    const viewerCreate = await api('/api/v1/templates', {
      method: 'POST',
      token: viewerToken,
      body: JSON.stringify({
        kind: 'page',
        name: 'Viewer Denied Template',
        defaultTitle: 'Nope',
        markdown: '# Denied'
      })
    });
    expect(viewerCreate.status).toBe(403);

    // 3. Member creates custom page template & custom task template
    const customPageTplRes = await api('/api/v1/templates', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        kind: 'page',
        category: 'operations',
        name: 'Runbook triển khai',
        description: 'Checklist phát hành production',
        icon: 'rocket',
        defaultTitle: 'Runbook — Release',
        markdown: '# Release Checklist\n- [ ] Verify migrations\n- [ ] Smoke test /health'
      })
    });
    expect(customPageTplRes.status).toBe(201);
    const customPageTpl = customPageTplRes.json.template as { id: string; isSystem: boolean };
    expect(customPageTpl.isSystem).toBe(false);

    const customTaskTplRes = await api('/api/v1/templates', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        kind: 'task',
        category: 'engineering',
        name: 'Security Audit Task',
        defaultTitle: '[Sec] Audit',
        markdown: '## Threat Model\n- Check IDOR',
        defaultStatusKey: 'nonexistent_status_fallback',
        defaultPriorityKey: 'urgent'
      })
    });
    expect(customTaskTplRes.status).toBe(201);
    const customTaskTpl = customTaskTplRes.json.template as { id: string };

    // Verify persisted in PG16
    const dbTemplates = await conn.db.select().from(templates).where(eq(templates.workspaceId, seed.workspaceId));
    expect(dbTemplates).toHaveLength(2);

    // 4. DELETE built-in template -> 403 SYSTEM_TEMPLATE_IMMUTABLE
    const delBuiltin = await api('/api/v1/templates/builtin-sprint-spec', {
      method: 'DELETE',
      token: adminToken
    });
    expect(delBuiltin.status).toBe(403);
    expect(delBuiltin.json.errorCode).toBe('SYSTEM_TEMPLATE_IMMUTABLE');

    // 5. DELETE custom template RBAC: other non-admin member -> 403; cross-tenant -> 404
    const delByOtherMember = await api(`/api/v1/templates/${customPageTpl.id}`, {
      method: 'DELETE',
      token: member2Token
    });
    expect(delByOtherMember.status).toBe(403);
    expect(delByOtherMember.json.errorCode).toBe('FORBIDDEN');

    const delByTenantB = await api(`/api/v1/templates/${customPageTpl.id}`, {
      method: 'DELETE',
      token: tenantBToken
    });
    expect(delByTenantB.status).toBe(404);

    // 6. Apply built-in page template into public space
    const applyPageRes = await api('/api/v1/templates/builtin-sprint-spec/apply', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'Sprint 14 Spec — Timeline & MCP'
      })
    });
    expect(applyPageRes.status).toBe(201);
    expect(applyPageRes.json.kind).toBe('page');
    const appliedPage = applyPageRes.json.page as { id: string; title: string; plainText: string };
    expect(appliedPage.title).toBe('Sprint 14 Spec — Timeline & MCP');
    expect(appliedPage.plainText).toContain('Đặc tả tính năng');

    // Missing spaceId for page template -> 422
    const applyPageNoSpace = await api('/api/v1/templates/builtin-sprint-spec/apply', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({})
    });
    expect(applyPageNoSpace.status).toBe(422);

    // Private space guard on apply page template
    const privSpaceRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Private Executive', isPrivate: true })
    });
    expect(privSpaceRes.status).toBe(201);
    const privSpaceId = (privSpaceRes.json.space as { id: string }).id;

    const privApplyDenied = await api('/api/v1/templates/builtin-meeting-notes/apply', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: privSpaceId })
    });
    expect(privApplyDenied.status).toBe(403);
    expect(privApplyDenied.json.errorCode).toBe('SPACE_FORBIDDEN');

    // 7. Apply built-in task template with startDate & dueDate
    const applyBugRes = await api('/api/v1/templates/builtin-bug-report/apply', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        databaseId: seed.databaseId,
        title: '[Bug] Timeline bar overflow',
        startDate: '2026-08-01T00:00:00.000Z',
        dueDate: '2026-08-05T00:00:00.000Z'
      })
    });
    expect(applyBugRes.status).toBe(201);
    expect(applyBugRes.json.kind).toBe('task');
    const bugItem = applyBugRes.json.item as {
      id: string;
      statusKey: string;
      priorityKey: string;
      startDate: string | null;
      dueDate: string | null;
    };
    const bugPage = applyBugRes.json.page as { plainText: string };
    expect(bugItem.statusKey).toBe('todo');
    expect(bugItem.priorityKey).toBe('high');
    expect(bugItem.startDate).toBe('2026-08-01T00:00:00.000Z');
    expect(bugItem.dueDate).toBe('2026-08-05T00:00:00.000Z');
    expect(bugPage.plainText).toContain('Mô tả lỗi');

    // 8. Apply custom task template whose defaultStatusKey is absent in target DB -> cleanly falls back to first DB option
    const applyFallbackRes = await api(`/api/v1/templates/${customTaskTpl.id}/apply`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        databaseId: seed.databaseId
      })
    });
    expect(applyFallbackRes.status).toBe(201);
    const fallbackItem = applyFallbackRes.json.item as { statusKey: string; priorityKey: string };
    expect(fallbackItem.statusKey).toBe('backlog');
    expect(fallbackItem.priorityKey).toBe('urgent');

    // 9. GET /api/v1/agent/templates scope enforcement
    const commentOnlyKeyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Comments Only', scopes: ['comments:write'] })
    });
    const pagesReadKeyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Pages Read', scopes: ['pages:read'] })
    });
    const tasksReadKeyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Tasks Read', scopes: ['tasks:read'] })
    });

    const deniedAgentTpl = await api('/api/v1/agent/templates', { apiKey: commentOnlyKeyRes.json.plainKey as string });
    expect(deniedAgentTpl.status).toBe(403);
    expect(deniedAgentTpl.json.errorCode).toBe('INSUFFICIENT_SCOPE');

    const okPagesKey = await api('/api/v1/agent/templates?kind=page', {
      apiKey: pagesReadKeyRes.json.plainKey as string
    });
    expect(okPagesKey.status).toBe(200);
    expect((okPagesKey.json.items as Array<{ id: string }>).some((t) => t.id === customPageTpl.id)).toBe(true);

    const okTasksKey = await api('/api/v1/agent/templates?kind=task', {
      apiKey: tasksReadKeyRes.json.plainKey as string
    });
    expect(okTasksKey.status).toBe(200);
    expect((okTasksKey.json.items as Array<{ id: string }>).some((t) => t.id === customTaskTpl.id)).toBe(true);

    // 10. Creator deletes own template, Admin deletes member's other template
    const creatorDelete = await api(`/api/v1/templates/${customPageTpl.id}`, {
      method: 'DELETE',
      token: memberToken
    });
    expect(creatorDelete.status).toBe(200);

    const adminDelete = await api(`/api/v1/templates/${customTaskTpl.id}`, {
      method: 'DELETE',
      token: adminToken
    });
    expect(adminDelete.status).toBe(200);
  });

  it('serves Remote Streamable HTTP /mcp with strict API-key auth, JSON-RPC 2.0, all 11 tools, idempotency, and SPA isolation', async () => {
    // 1. GET /mcp returns 405 with Allow: POST, DELETE (NEVER SPA index.html even though staticWebDir is enabled!)
    const getMcp = await api('/mcp', { method: 'GET' });
    expect(getMcp.status).toBe(405);
    expect(getMcp.headers.get('allow')).toBe('POST, DELETE');
    expect(getMcp.headers.get('content-type')).toContain('application/problem+json');
    expect(getMcp.text).not.toContain('<html');

    // 2. Security: reject unauthenticated, cookie-only, and user Bearer JWT
    const unauth = await api('/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
    });
    expect(unauth.status).toBe(401);

    const cookieOnly = await api('/mcp', {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
    });
    expect(cookieOnly.status).toBe(401);

    const jwtBearer = await api('/mcp', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
    });
    expect(jwtBearer.status).toBe(401);

    // 3. Create full-scope & read-only API keys
    const fullKeyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        name: 'Remote MCP Full Bot',
        scopes: ['pages:read', 'pages:write', 'tasks:read', 'tasks:write', 'comments:write']
      })
    });
    expect(fullKeyRes.status).toBe(201);
    const fullKey = fullKeyRes.json.plainKey as string;

    const readOnlyKeyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        name: 'Remote MCP ReadOnly Bot',
        scopes: ['tasks:read']
      })
    });
    const readOnlyKey = readOnlyKeyRes.json.plainKey as string;

    // 4. initialize with X-API-Key & Authorization: Bearer tdk_...
    const initRes = await api('/mcp', {
      method: 'POST',
      apiKey: fullKey,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'init-1',
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', clientInfo: { name: 'vitest', version: '1.0' } }
      })
    });
    expect(initRes.status).toBe(200);
    const initResult = initRes.json.result as {
      protocolVersion: string;
      capabilities: { tools: { listChanged: boolean } };
      serverInfo: { name: string; version: string };
    };
    expect(initResult.protocolVersion).toBe('2025-06-18');
    expect(initResult.capabilities.tools.listChanged).toBe(false);
    expect(initResult.serverInfo.name).toBe('teamdesk-mcp');

    // Bearer tdk_... auth works identically
    const pingBearer = await api('/mcp', {
      method: 'POST',
      token: fullKey,
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' })
    });
    expect(pingBearer.status).toBe(200);
    expect(pingBearer.json.result).toEqual({});

    // 5. notifications/initialized -> 202 empty body
    const notifRes = await api('/mcp', {
      method: 'POST',
      apiKey: fullKey,
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })
    });
    expect(notifRes.status).toBe(202);
    expect(notifRes.text).toBe('');

    // 6. tools/list returns all 11 tools
    const listToolsRes = await api('/mcp', {
      method: 'POST',
      apiKey: fullKey,
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
    });
    expect(listToolsRes.status).toBe(200);
    const listedTools = (listToolsRes.json.result as { tools: Array<{ name: string }> }).tools;
    expect(listedTools).toHaveLength(TEAMDESK_MCP_TOOLS.length);
    expect(listedTools).toHaveLength(11);

    async function callTool(name: string, args: Record<string, unknown>, key = fullKey) {
      const res = await api('/mcp', {
        method: 'POST',
        apiKey: key,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: `call-${name}`,
          method: 'tools/call',
          params: { name, arguments: args }
        })
      });
      expect(res.status).toBe(200);
      const result = res.json.result as { content: Array<{ type: string; text: string }>; isError: boolean };
      const data = JSON.parse(result.content[0]!.text) as Record<string, unknown>;
      return { isError: result.isError, data };
    }

    // 7. Discovery tools: spaces, databases, templates
    const spacesCall = await callTool('teamdesk_list_spaces', {});
    expect(spacesCall.isError).toBe(false);
    expect((spacesCall.data.items as unknown[]).length).toBeGreaterThanOrEqual(1);

    const dbsCall = await callTool('teamdesk_list_databases', {});
    expect(dbsCall.isError).toBe(false);
    expect((dbsCall.data.items as unknown[]).length).toBeGreaterThanOrEqual(1);

    const templatesCall = await callTool('teamdesk_list_templates', { kind: 'page' });
    expect(templatesCall.isError).toBe(false);
    expect((templatesCall.data.items as Array<{ kind: string }>).every((t) => t.kind === 'page')).toBe(true);

    // 8. teamdesk_create_task with startDate + dueDate + idempotencyKey replay deduplication
    const idemKey = 'mcp-idem-task-001';
    const createTask1 = await callTool('teamdesk_create_task', {
      databaseId: seed.databaseId,
      title: 'MCP Created Timeline Task',
      statusKey: 'todo',
      priorityKey: 'high',
      startDate: '2026-09-01T00:00:00.000Z',
      dueDate: '2026-09-12T00:00:00.000Z',
      markdown: '## MCP Spec\n- Created over Streamable HTTP',
      idempotencyKey: idemKey
    });
    expect(createTask1.isError).toBe(false);
    const createdTask1 = createTask1.data.task as { id: string; pageId: string; startDate: string };
    expect(createdTask1.startDate).toBe('2026-09-01T00:00:00.000Z');

    // Replay with same idempotencyKey returns identical task ID (no duplicate row)
    const createTaskReplay = await callTool('teamdesk_create_task', {
      databaseId: seed.databaseId,
      title: 'MCP Created Timeline Task',
      statusKey: 'todo',
      priorityKey: 'high',
      startDate: '2026-09-01T00:00:00.000Z',
      dueDate: '2026-09-12T00:00:00.000Z',
      markdown: '## MCP Spec\n- Created over Streamable HTTP',
      idempotencyKey: idemKey
    });
    expect(createTaskReplay.isError).toBe(false);
    expect((createTaskReplay.data.task as { id: string }).id).toBe(createdTask1.id);

    // 9. teamdesk_update_task & teamdesk_list_tasks
    const updateTaskCall = await callTool('teamdesk_update_task', {
      taskId: createdTask1.id,
      statusKey: 'in_progress',
      startDate: '2026-09-02T00:00:00.000Z',
      appendMarkdown: '\n- Started implementation'
    });
    expect(updateTaskCall.isError).toBe(false);
    expect((updateTaskCall.data.task as { statusKey: string; startDate: string }).statusKey).toBe('in_progress');
    expect((updateTaskCall.data.task as { startDate: string }).startDate).toBe('2026-09-02T00:00:00.000Z');

    const listTasksCall = await callTool('teamdesk_list_tasks', {
      databaseId: seed.databaseId,
      status: 'in_progress',
      priority: 'high',
      q: 'MCP Created'
    });
    expect(listTasksCall.isError).toBe(false);
    expect((listTasksCall.data.items as Array<{ id: string }>).some((t) => t.id === createdTask1.id)).toBe(true);

    // 10. teamdesk_create_page, teamdesk_get_page, teamdesk_update_page, teamdesk_list_pages, teamdesk_add_comment
    const createPageCall = await callTool('teamdesk_create_page', {
      spaceId: seed.spaceId,
      title: 'MCP Architecture Doc',
      icon: 'layers',
      markdown: '# Remote MCP\nStateless JSON-RPC 2.0'
    });
    expect(createPageCall.isError).toBe(false);
    const createdPage = createPageCall.data.page as { id: string };

    const getPageCall = await callTool('teamdesk_get_page', { pageId: createdPage.id });
    expect(getPageCall.isError).toBe(false);
    expect((getPageCall.data.page as { markdown: string }).markdown).toContain('Remote MCP');

    const updatePageCall = await callTool('teamdesk_update_page', {
      pageId: createdPage.id,
      appendMarkdown: '\n## Verified\nAll tests green.'
    });
    expect(updatePageCall.isError).toBe(false);

    const listPagesCall = await callTool('teamdesk_list_pages', {
      spaceId: seed.spaceId,
      q: 'Architecture'
    });
    expect(listPagesCall.isError).toBe(false);
    expect((listPagesCall.data.items as Array<{ id: string }>).some((p) => p.id === createdPage.id)).toBe(true);

    const addCommentCall = await callTool('teamdesk_add_comment', {
      pageId: createdPage.id,
      body: 'Reviewed by Remote MCP automated test.'
    });
    expect(addCommentCall.isError).toBe(false);
    expect((addCommentCall.data.comment as { body: string }).body).toBe('Reviewed by Remote MCP automated test.');

    // 11. Insufficient scope returns isError: true
    const scopeErrorCall = await callTool(
      'teamdesk_create_task',
      { databaseId: seed.databaseId, title: 'Blocked Write' },
      readOnlyKey
    );
    expect(scopeErrorCall.isError).toBe(true);
    expect(scopeErrorCall.data.errorCode).toBe('INSUFFICIENT_SCOPE');

    // 12. Invalid tool arguments returns isError: true
    const invalidArgsCall = await callTool('teamdesk_create_task', {
      databaseId: 'not-a-uuid',
      title: 'Bad Args'
    });
    expect(invalidArgsCall.isError).toBe(true);
    expect(invalidArgsCall.data.errorCode).toBe('VALIDATION_ERROR');

    // 13. Unknown tool returns JSON-RPC error -32602
    const unknownToolRes = await api('/mcp', {
      method: 'POST',
      apiKey: fullKey,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'unk-tool',
        method: 'tools/call',
        params: { name: 'teamdesk_does_not_exist', arguments: {} }
      })
    });
    expect(unknownToolRes.status).toBe(200);
    expect((unknownToolRes.json.error as { code: number }).code).toBe(-32602);

    // 14. Unknown method returns JSON-RPC error -32601
    const unknownMethodRes = await api('/mcp', {
      method: 'POST',
      apiKey: fullKey,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'unk-method',
        method: 'resources/read'
      })
    });
    expect(unknownMethodRes.status).toBe(200);
    expect((unknownMethodRes.json.error as { code: number }).code).toBe(-32601);

    // 15. Malformed JSON -> 400 with -32700; batch > 10 -> 400 with -32600
    const malformedRes = await api('/mcp', {
      method: 'POST',
      apiKey: fullKey,
      body: '{"jsonrpc":"2.0", broken'
    });
    expect(malformedRes.status).toBe(400);
    expect((malformedRes.json.error as { code: number }).code).toBe(-32700);

    const oversizedBatch = Array.from({ length: 11 }, (_, idx) => ({
      jsonrpc: '2.0',
      id: idx + 1,
      method: 'ping'
    }));
    const batchRes = await api('/mcp', {
      method: 'POST',
      apiKey: fullKey,
      body: JSON.stringify(oversizedBatch)
    });
    expect(batchRes.status).toBe(400);
    expect((batchRes.json.error as { code: number }).code).toBe(-32600);

    // 16. DELETE /mcp returns 204 with valid API key
    const delMcp = await api('/mcp', { method: 'DELETE', apiKey: fullKey });
    expect(delMcp.status).toBe(204);
    expect(delMcp.text).toBe('');

    // 17. OpenAPI spec documents timeline, templates, agent templates, and /mcp
    const openApiRes = await api('/openapi.json');
    expect(openApiRes.status).toBe(200);
    const paths = openApiRes.json.paths as Record<string, unknown>;
    expect(paths['/api/v1/templates']).toBeDefined();
    expect(paths['/api/v1/templates/{templateId}']).toBeDefined();
    expect(paths['/api/v1/templates/{templateId}/apply']).toBeDefined();
    expect(paths['/api/v1/agent/templates']).toBeDefined();
    expect(paths['/mcp']).toBeDefined();
  });

  it('shares a unified per-key rate-limiter bucket across REST /api/v1/agent/* and Remote /mcp', async () => {
    const keyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'RateLimit Shared Key', scopes: ['pages:read'] })
    });
    expect(keyRes.status).toBe(201);
    const sharedKey = keyRes.json.plainKey as string;

    const limitedApp = createApp({
      config: { ...config, databaseUrl: config.testDatabaseUrl, agentMaxPerMinute: 3 },
      db: conn.db,
      pool: conn.pool,
      logger: createLogger(true),
      realtime: noopRealtimePublisher
    });

    // Hit 1 & 2 via REST /api/v1/agent/spaces
    const r1 = await limitedApp.request('http://127.0.0.1/api/v1/agent/spaces', {
      headers: { 'X-API-Key': sharedKey }
    });
    const r2 = await limitedApp.request('http://127.0.0.1/api/v1/agent/spaces', {
      headers: { 'X-API-Key': sharedKey }
    });
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);

    // Hit 3 via Remote /mcp tools/call -> succeeds (count reaches 3)
    const r3 = await limitedApp.request('http://127.0.0.1/mcp', {
      method: 'POST',
      headers: { 'X-API-Key': sharedKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'teamdesk_list_spaces', arguments: {} }
      })
    });
    expect(r3.status).toBe(200);
    const j3 = (await r3.json()) as { result: { isError: boolean } };
    expect(j3.result.isError).toBe(false);

    // Hit 4 via Remote /mcp tools/call -> rejected at entry gate with HTTP 429 RATE_LIMITED + Retry-After
    const r4 = await limitedApp.request('http://127.0.0.1/mcp', {
      method: 'POST',
      headers: { 'X-API-Key': sharedKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'teamdesk_list_spaces', arguments: {} }
      })
    });
    expect(r4.status).toBe(429);
    expect(Number(r4.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    const j4 = (await r4.json()) as { errorCode: string };
    expect(j4.errorCode).toBe('RATE_LIMITED');

    // Hit 5 via ping / tools/list / invalid Zod / DELETE /mcp are ALSO blocked by unified rate limit (zero bypass!)
    const rPing = await limitedApp.request('http://127.0.0.1/mcp', {
      method: 'POST',
      headers: { 'X-API-Key': sharedKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' })
    });
    expect(rPing.status).toBe(429);

    const rDel = await limitedApp.request('http://127.0.0.1/mcp', {
      method: 'DELETE',
      headers: { 'X-API-Key': sharedKey }
    });
    expect(rDel.status).toBe(429);

    // Separate key verifies batch weight accounting (3-item batch consumes 3 tokens; 4th request gets 429)
    const batchKeyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'RateLimit Batch Key', scopes: ['pages:read'] })
    });
    expect(batchKeyRes.status).toBe(201);
    const batchKey = batchKeyRes.json.plainKey as string;

    const batchRes = await limitedApp.request('http://127.0.0.1/mcp', {
      method: 'POST',
      headers: { 'X-API-Key': batchKey, 'Content-Type': 'application/json' },
      body: JSON.stringify([
        { jsonrpc: '2.0', id: 'b1', method: 'ping' },
        { jsonrpc: '2.0', id: 'b2', method: 'tools/list' },
        { jsonrpc: '2.0', id: 'b3', method: 'tools/call', params: { name: 'teamdesk_list_spaces', arguments: {} } }
      ])
    });
    expect(batchRes.status).toBe(200);
    const batchJson = (await batchRes.json()) as Array<{ id: string }>;
    expect(batchJson).toHaveLength(3);

    const afterBatch = await limitedApp.request('http://127.0.0.1/mcp', {
      method: 'POST',
      headers: { 'X-API-Key': batchKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'b4', method: 'ping' })
    });
    expect(afterBatch.status).toBe(429);
  });

  it('supports GET /databases/:id?sortBy=startDate with cursor pagination, rejects year-0000 startDate, and blocks private-space task template apply', async () => {
    // 1. Year-0000 startDate rejected 422
    const badYearRes = await api(`/api/v1/databases/${seed.databaseId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        title: 'Year Zero Task',
        startDate: '0000-01-01T00:00:00.000Z'
      })
    });
    expect(badYearRes.status).toBe(422);

    // 2. Seed 3 tasks with distinct startDates + 1 null startDate and verify sortBy=startDate&sortDir=asc + cursor walk
    const dbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Timeline Sort Board' })
    });
    expect(dbRes.status).toBe(201);
    const sortDbId = (dbRes.json.database as { id: string }).id;

    await api(`/api/v1/databases/${sortDbId}/items`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ title: 'Task C', startDate: '2026-09-10T00:00:00.000Z', dueDate: '2026-09-12T00:00:00.000Z' })
    });
    await api(`/api/v1/databases/${sortDbId}/items`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ title: 'Task A', startDate: '2026-09-01T00:00:00.000Z', dueDate: '2026-09-03T00:00:00.000Z' })
    });
    await api(`/api/v1/databases/${sortDbId}/items`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ title: 'Task Null Start' })
    });
    await api(`/api/v1/databases/${sortDbId}/items`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ title: 'Task B', startDate: '2026-09-05T00:00:00.000Z', dueDate: '2026-09-08T00:00:00.000Z' })
    });

    const page1 = await api(`/api/v1/databases/${sortDbId}?sortBy=startDate&sortDir=asc&limit=2`, {
      token: adminToken
    });
    expect(page1.status).toBe(200);
    const p1Items = page1.json.items as Array<{ title: string }>;
    expect(p1Items.map((i) => i.title)).toEqual(['Task A', 'Task B']);
    expect(page1.json.hasMore).toBe(true);
    expect(typeof page1.json.nextCursor).toBe('string');

    const page2 = await api(
      `/api/v1/databases/${sortDbId}?sortBy=startDate&sortDir=asc&limit=2&cursor=${encodeURIComponent(page1.json.nextCursor as string)}`,
      { token: adminToken }
    );
    expect(page2.status).toBe(200);
    const p2Items = page2.json.items as Array<{ title: string }>;
    expect(p2Items.map((i) => i.title)).toEqual(['Task C', 'Task Null Start']);
    expect(page2.json.hasMore).toBe(false);

    // 3. Private-space 403 SPACE_FORBIDDEN on task template apply
    const privSpace = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Private Ops Space', isPrivate: true })
    });
    const privSpaceId = (privSpace.json.space as { id: string }).id;
    const privDb = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: privSpaceId, name: 'Private Ops Board' })
    });
    const privDbId = (privDb.json.database as { id: string }).id;

    const privTaskApply = await api('/api/v1/templates/builtin-bug-report/apply', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ databaseId: privDbId })
    });
    expect(privTaskApply.status).toBe(403);
    expect(privTaskApply.json.errorCode).toBe('SPACE_FORBIDDEN');
  });
});
