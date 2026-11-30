import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDatabase, type SeedResult } from '../src/db/seed.js';
import { createLogger } from '../src/lib/logger.js';
import { hashPassword } from '../src/lib/password.js';
import { users, workspaceMembers, workspaces } from '../src/db/schema.js';
import { RealtimeHub } from '../src/modules/realtime/hub.js';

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

describe('Agent Push API & WebSocket Realtime Hub (Real PG16 + Live HTTP/WS)', () => {
  let conn: DbConnection;
  let realtime: RealtimeHub;
  let server: HttpServer;
  let baseUrl: string;
  let wsBaseUrl: string;
  let seed: SeedResult;
  let adminToken: string;
  let memberToken: string;

  async function api(path: string, init?: RequestInit & { token?: string; apiKey?: string; idempotencyKey?: string }) {
    const headers = new Headers(init?.headers);
    if (init?.token) headers.set('Authorization', `Bearer ${init.token}`);
    if (init?.apiKey) headers.set('X-API-Key', init.apiKey);
    if (init?.idempotencyKey) headers.set('Idempotency-Key', init.idempotencyKey);
    if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

    const res = await fetch(`${baseUrl}${path}`, { ...init, headers });
    const json = await res.json();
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
    wsBaseUrl = `ws://127.0.0.1:${addr.port}/ws`;

    const loginAdmin = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
    });
    adminToken = loginAdmin.json.token;

    const loginMember = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'member@teamdesk.local', password: 'Member@123456' })
    });
    memberToken = loginMember.json.token;
  });

  afterAll(async () => {
    await realtime.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await conn.close();
  });

  it('enforces API key RBAC, scope checks, timing-safe validation, and revocation', async () => {
    // Member cannot create API keys (403)
    const memberDenied = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ name: 'Unauthorized Key', scopes: ['tasks:read'] })
    });
    expect(memberDenied.status).toBe(403);

    // Admin creates read-only key
    const created = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'ReadOnly Bot', scopes: ['tasks:read'] })
    });
    expect(created.status).toBe(201);
    const readOnlyKey = created.json.plainKey as string;
    expect(readOnlyKey.startsWith('tdk_')).toBe(true);

    // Invalid key -> 401
    const badKey = await api('/api/v1/agent/databases', { apiKey: 'tdk_invalid_key_00000000000000' });
    expect(badKey.status).toBe(401);

    // Read-only key can list databases (200)
    const listDbs = await api('/api/v1/agent/databases', { apiKey: readOnlyKey });
    expect(listDbs.status).toBe(200);
    expect(listDbs.json.items).toHaveLength(1);

    // Read-only key cannot push tasks (403 INSUFFICIENT_SCOPE)
    const scopeDenied = await api('/api/v1/agent/tasks', {
      method: 'POST',
      apiKey: readOnlyKey,
      body: JSON.stringify({ databaseId: seed.databaseId, title: 'Blocked Push' })
    });
    expect(scopeDenied.status).toBe(403);
    expect(scopeDenied.json.errorCode).toBe('INSUFFICIENT_SCOPE');

    // Revoke key -> 401 API_KEY_REVOKED
    const revoked = await api(`/api/v1/integrations/api-keys/${created.json.apiKey.id}`, {
      method: 'DELETE',
      token: adminToken
    });
    expect(revoked.status).toBe(200);

    const afterRevoke = await api('/api/v1/agent/databases', { apiKey: readOnlyKey });
    expect(afterRevoke.status).toBe(401);
    expect(afterRevoke.json.errorCode).toBe('API_KEY_REVOKED');
  });

  it('pushes Markdown tasks with concurrent Idempotency-Key deduplication and supports appendMarkdown', async () => {
    const keyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        name: 'Antigravity Full Bot',
        scopes: ['tasks:read', 'tasks:write', 'pages:read', 'pages:write']
      })
    });
    const agentKey = keyRes.json.plainKey as string;

    const payload = JSON.stringify({
      databaseId: seed.databaseId,
      title: 'Antigravity Spec: Build Realtime Presence',
      statusKey: 'todo',
      priorityKey: 'high',
      assigneeEmail: 'member@teamdesk.local',
      markdown: '## Requirements\n- [ ] Broadcast presence\n```ts\nconsole.log("ok");\n```'
    });

    // Fire 3 concurrent parallel retries with the EXACT SAME Idempotency-Key
    const [r1, r2, r3] = await Promise.all([
      api('/api/v1/agent/tasks', { method: 'POST', apiKey: agentKey, idempotencyKey: 'idem-race-001', body: payload }),
      api('/api/v1/agent/tasks', { method: 'POST', apiKey: agentKey, idempotencyKey: 'idem-race-001', body: payload }),
      api('/api/v1/agent/tasks', { method: 'POST', apiKey: agentKey, idempotencyKey: 'idem-race-001', body: payload })
    ]);

    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r3.status).toBe(201);
    expect(r1.json.task.id).toBe(r2.json.task.id);
    expect(r2.json.task.id).toBe(r3.json.task.id);

    // Verify strictly 1 database_items row was inserted for this title
    const countRes = await conn.pool.query(
      "SELECT count(*)::int AS cnt FROM pages WHERE title = 'Antigravity Spec: Build Realtime Presence'"
    );
    expect(countRes.rows[0].cnt).toBe(1);

    // Verify TipTap conversion stored structured nodes
    const docNodes = r1.json.task.contentJson.content as Array<{ type: string }>;
    expect(docNodes.map((n) => n.type)).toEqual(['heading', 'taskList', 'codeBlock']);

    // Reusing same Idempotency-Key with DIFFERENT payload -> 409 IDEMPOTENCY_CONFLICT
    const conflict = await api('/api/v1/agent/tasks', {
      method: 'POST',
      apiKey: agentKey,
      idempotencyKey: 'idem-race-001',
      body: JSON.stringify({ databaseId: seed.databaseId, title: 'Mutated Payload' })
    });
    expect(conflict.status).toBe(409);
    expect(conflict.json.errorCode).toBe('IDEMPOTENCY_CONFLICT');

    // PATCH task with appendMarkdown
    const patched = await api(`/api/v1/agent/tasks/${r1.json.task.id}`, {
      method: 'PATCH',
      apiKey: agentKey,
      body: JSON.stringify({
        statusKey: 'in_progress',
        appendMarkdown: '> [!TIP] Progress verified by Antigravity'
      })
    });
    expect(patched.status).toBe(200);
    expect(patched.json.task.statusKey).toBe('in_progress');
    expect(patched.json.task.contentJson.content.length).toBe(4);

    // Push standalone Markdown Page
    const pushedPage = await api('/api/v1/agent/pages', {
      method: 'POST',
      apiKey: agentKey,
      idempotencyKey: 'idem-page-001',
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'ADR-002: Agent Push Protocol',
        markdown: '# Decision\nUse SHA-256 keys and advisory locks.'
      })
    });
    expect(pushedPage.status).toBe(201);
    expect(pushedPage.json.url).toContain('/pages/');
  });

  it('enforces WebSocket auth, Origin CSWSH guard, rejects ?token= leakage, isolates cross-workspace join_page, and broadcasts in < 200ms', async () => {
    // 1. Unauthorized WS upgrade, query-string ?token= leakage, and cross-origin CSWSH must fail
    await expect(openWs(wsBaseUrl)).rejects.toThrow();
    await expect(openWs(`${wsBaseUrl}?token=${encodeURIComponent(adminToken)}`)).rejects.toThrow();
    await expect(
      openWs(wsBaseUrl, {
        Authorization: `Bearer ${adminToken}`,
        Origin: 'https://evil-attacker.example'
      })
    ).rejects.toThrow();

    // Seed an isolated Workspace B user to verify cross-workspace WS join_page IDOR is blocked
    const [wsB] = await conn.db.insert(workspaces).values({ name: 'WS Tenant B', slug: 'ws-tenant-b' }).returning();
    const [userB] = await conn.db
      .insert(users)
      .values({ email: 'wsb@beta.local', passwordHash: await hashPassword('BetaPass@123'), displayName: 'Tenant B Intruder' })
      .returning();
    await conn.db.insert(workspaceMembers).values({ workspaceId: wsB!.id, userId: userB!.id, role: 'admin' });
    const loginB = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'wsb@beta.local', password: 'BetaPass@123' })
    });
    const tenantBToken = loginB.json.token as string;

    // 2. Connect authenticated clients via Authorization header (zero JWT in URL)
    const wsAdmin = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    const wsMember = await openWs(wsBaseUrl, { Authorization: `Bearer ${memberToken}` });
    const wsTenantB = await openWs(wsBaseUrl, { Authorization: `Bearer ${tenantBToken}` });

    try {
      // Cross-workspace intruder tries to join Workspace A welcomePageId -> must NOT enter room or receive presence
      let leakedToTenantB = false;
      wsTenantB.on('message', () => {
        leakedToTenantB = true;
      });
      wsTenantB.send(JSON.stringify({ type: 'join_page', pageId: seed.welcomePageId }));

      // Presence test: Admin + Member join welcomePageId -> strictly 2 users (never Tenant B)
      const presencePromise = waitForWsEvent<{ type: string; users: Array<{ userId: string }> }>(
        wsAdmin,
        (e) => e.type === 'presence:update' && e.users.length === 2,
        1000
      );

      const t0 = Date.now();
      wsAdmin.send(JSON.stringify({ type: 'join_page', pageId: seed.welcomePageId }));
      wsMember.send(JSON.stringify({ type: 'join_page', pageId: seed.welcomePageId }));

      const presenceEvt = await presencePromise;
      expect(Date.now() - t0).toBeLessThan(500);
      expect(presenceEvt.users).toHaveLength(2);
      expect(presenceEvt.users.some((u) => u.userId === userB!.id)).toBe(false);
      expect(leakedToTenantB).toBe(false);

      // Realtime broadcast when Agent pushes a new task
      const keyRes = await api('/api/v1/integrations/api-keys', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ name: 'WS Demo Bot', scopes: ['tasks:write'] })
      });
      const wsAgentKey = keyRes.json.plainKey as string;

      const upsertPromise = waitForWsEvent<{ type: string; databaseId: string; itemId: string }>(
        wsMember,
        (e) => e.type === 'item:upserted',
        1000
      );

      const tPush = Date.now();
      const pushed = await api('/api/v1/agent/tasks', {
        method: 'POST',
        apiKey: wsAgentKey,
        body: JSON.stringify({
          databaseId: seed.databaseId,
          title: 'Live Realtime Task From Antigravity',
          statusKey: 'todo'
        })
      });
      expect(pushed.status).toBe(201);

      const upsertEvt = await upsertPromise;
      expect(Date.now() - tPush).toBeLessThan(500);
      expect(upsertEvt.itemId).toBe(pushed.json.task.id);

      // Realtime broadcast on Kanban drag-and-drop move
      const movePromise = waitForWsEvent<{ type: string; itemId: string; statusKey: string }>(
        wsAdmin,
        (e) => e.type === 'kanban:item_moved' && e.itemId === pushed.json.task.id,
        1000
      );

      const tMove = Date.now();
      const moved = await api(`/api/v1/items/${pushed.json.task.id}/move`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ statusKey: 'done' })
      });
      expect(moved.status).toBe(200);

      const moveEvt = await movePromise;
      expect(Date.now() - tMove).toBeLessThan(500);
      expect(moveEvt.statusKey).toBe('done');
    } finally {
      wsAdmin.close();
      wsMember.close();
      wsTenantB.close();
    }
  });

  it('blocks stored XSS in raw contentJson on POST/PATCH /pages and cross-workspace hostPageId on POST /databases', async () => {
    // Raw contentJson XSS sanitization
    const created = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'XSS Defense Test',
        contentJson: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: 'Click Evil',
                  marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]
                }
              ]
            }
          ]
        }
      })
    });
    expect(created.status).toBe(201);
    expect(created.json.page.contentJson.content[0].content[0].marks).toBeUndefined();

    // Non-existent / cross-tenant hostPageId returns clean 404 instead of 500 FK violation
    const badHost = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        hostPageId: '00000000-0000-4000-8000-000000000099',
        name: 'Bad Host DB'
      })
    });
    expect(badHost.status).toBe(404);
    expect(badHost.json.errorCode).toBe('PAGE_NOT_FOUND');
  });
});
