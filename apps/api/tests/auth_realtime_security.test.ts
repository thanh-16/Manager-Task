import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { agentApiKeys, pages, spaceMembers, spaces, users, workspaceMembers, workspaces } from '../src/db/schema.js';
import { seedDatabase, type SeedResult } from '../src/db/seed.js';
import { createLogger } from '../src/lib/logger.js';
import { generateApiKeySecret, hashPassword } from '../src/lib/password.js';
import { noopRealtimePublisher } from '../src/lib/realtimeBus.js';
import { RealtimeHub } from '../src/modules/realtime/hub.js';

function openWs(url: string, headers?: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, headers ? { headers } : undefined);
    ws.once('open', () => resolve(ws));
    ws.once('error', (err) => reject(err));
  });
}

function waitForClose(ws: WebSocket, timeoutMs = 2000): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for WS close after ${timeoutMs}ms`)), timeoutMs);
    ws.once('close', (code, reason) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString('utf8') });
    });
  });
}

function waitForWsEvent<T extends { type: string }>(
  ws: WebSocket,
  predicate: (evt: T) => boolean,
  timeoutMs = 1500
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for WS event`));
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

describe('M1 Auth, Security Middleware, PG16 Migration 0002 & Realtime Hardening', () => {
  let conn: DbConnection;
  let realtime: RealtimeHub;
  let server: HttpServer;
  let baseUrl: string;
  let wsBaseUrl: string;
  let seed: SeedResult;
  let jwtSecret: string;
  let baseConfig: ReturnType<typeof loadConfig>;

  async function api(
    targetApp: ReturnType<typeof createApp>,
    path: string,
    init?: RequestInit & { token?: string; cookie?: string; apiKey?: string }
  ) {
    const headers = new Headers(init?.headers);
    if (init?.token) headers.set('Authorization', `Bearer ${init.token}`);
    if (init?.cookie) headers.set('Cookie', init.cookie);
    if (init?.apiKey) headers.set('X-API-Key', init.apiKey);
    if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    const res = await targetApp.request(path, { ...init, headers });
    const json = (await res.json()) as Record<string, unknown>;
    return { status: res.status, headers: res.headers, json };
  }

  beforeAll(async () => {
    process.env.VITEST = 'true';
    baseConfig = loadConfig();
    jwtSecret = baseConfig.jwtSecret;
    await runMigrations(baseConfig.testDatabaseUrl);
    conn = createDbConnection(baseConfig.testDatabaseUrl);

    await conn.pool.query(
      'TRUNCATE TABLE agent_idempotency_records, agent_api_keys, comments, database_item_values, database_items, database_views, database_properties, task_databases, pages, space_members, spaces, workspace_members, workspaces, users CASCADE;'
    );
    seed = await seedDatabase(conn.db);

    const logger = createLogger(true);
    realtime = new RealtimeHub({
      jwtSecret,
      db: conn.db,
      logger,
      allowedOrigins: ['http://localhost:5173']
    });

    const liveApp = createApp({
      config: { ...baseConfig, databaseUrl: baseConfig.testDatabaseUrl },
      db: conn.db,
      pool: conn.pool,
      logger,
      realtime
    });

    await new Promise<void>((resolve) => {
      server = serve({ fetch: liveApp.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve()) as unknown as HttpServer;
      realtime.attach(server);
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsBaseUrl = `ws://127.0.0.1:${addr.port}/ws`;
  });

  afterAll(async () => {
    await realtime.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await conn.close();
  });

  it('verifies PG16 0002 migration artifacts: immutable_unaccent, extensions, space_members, token_version, expires_at', async () => {
    const extRes = await conn.pool.query(
      "SELECT extname FROM pg_extension WHERE extname IN ('pg_trgm', 'unaccent') ORDER BY extname"
    );
    expect(extRes.rows.map((r) => r.extname)).toEqual(['pg_trgm', 'unaccent']);

    const client = await conn.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL search_path = ''");
      const unaccentRes = await client.query("SELECT public.immutable_unaccent('Kế hoạch Q4 — Đặt lịch Đặng') AS val");
      expect(unaccentRes.rows[0].val).toBe('Ke hoach Q4 - Dat lich Dang');
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    const idxRes = await conn.pool.query(
      `SELECT indexname FROM pg_indexes WHERE indexname IN (
        'ix_pages_title_unaccent_trgm',
        'ix_pages_plain_text_unaccent_trgm',
        'ix_task_databases_name_unaccent_trgm',
        'ix_agent_idempotency_records_expires_at',
        'ix_space_members_user_id',
        'ix_workspace_members_ws_active'
      ) ORDER BY indexname`
    );
    expect(idxRes.rows).toHaveLength(6);

    const colRes = await conn.pool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'workspace_members' AND column_name = 'is_active'`
    );
    expect(colRes.rows).toHaveLength(1);
  });

  it('[CRIT-01] enforces composite (ip, email) + per-IP login rate limit without cross-IP lockout and respects trustProxy', async () => {
    const logger = createLogger(true);
    const trustedApp = createApp({
      config: {
        ...baseConfig,
        databaseUrl: baseConfig.testDatabaseUrl,
        trustProxy: true,
        loginMaxPerIpEmail: 3,
        loginMaxPerIp: 5
      },
      db: conn.db,
      pool: conn.pool,
      logger,
      realtime: noopRealtimePublisher
    });

    // 3 failed logins from IP A -> 4th hits 429 RATE_LIMITED with Retry-After
    for (let i = 0; i < 3; i++) {
      const fail = await api(trustedApp, '/api/v1/auth/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': '198.51.100.10' },
        body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'WrongPassword!' })
      });
      expect(fail.status).toBe(401);
    }

    const blockedIpA = await api(trustedApp, '/api/v1/auth/login', {
      method: 'POST',
      headers: { 'X-Forwarded-For': '198.51.100.10' },
      body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
    });
    expect(blockedIpA.status).toBe(429);
    expect(blockedIpA.json.errorCode).toBe('RATE_LIMITED');
    expect(Number(blockedIpA.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);

    // Same account from IP B still logs in cleanly (zero cross-IP DoS!)
    const okIpB = await api(trustedApp, '/api/v1/auth/login', {
      method: 'POST',
      headers: { 'X-Forwarded-For': '198.51.100.20' },
      body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
    });
    expect(okIpB.status).toBe(200);

    // Per-IP spray across distinct emails from IP C hits IP ceiling (5), and valid login does NOT reset IP ceiling
    const okIpC = await api(trustedApp, '/api/v1/auth/login', {
      method: 'POST',
      headers: { 'X-Forwarded-For': '198.51.100.30' },
      body: JSON.stringify({ email: 'member@teamdesk.local', password: 'Member@123456' })
    });
    expect(okIpC.status).toBe(200);

    for (let i = 0; i < 5; i++) {
      const spray = await api(trustedApp, '/api/v1/auth/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': '198.51.100.30' },
        body: JSON.stringify({ email: `spray${i}@teamdesk.local`, password: 'WrongPassword!' })
      });
      expect(spray.status).toBe(401);
    }

    // Valid login after hitting IP ceiling is STILL blocked with 429
    const sprayBlocked = await api(trustedApp, '/api/v1/auth/login', {
      method: 'POST',
      headers: { 'X-Forwarded-For': '198.51.100.30' },
      body: JSON.stringify({ email: 'member@teamdesk.local', password: 'Member@123456' })
    });
    expect(sprayBlocked.status).toBe(429);

    // trustProxy: false ignores spoofed X-Forwarded-For headers
    const untrustedApp = createApp({
      config: {
        ...baseConfig,
        databaseUrl: baseConfig.testDatabaseUrl,
        trustProxy: false,
        loginMaxPerIpEmail: 2,
        loginMaxPerIp: 10
      },
      db: conn.db,
      pool: conn.pool,
      logger,
      realtime: noopRealtimePublisher
    });
    for (let i = 0; i < 2; i++) {
      const f = await api(untrustedApp, '/api/v1/auth/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': `203.0.113.${i + 1}` },
        body: JSON.stringify({ email: 'viewer@teamdesk.local', password: 'WrongPassword!' })
      });
      expect(f.status).toBe(401);
    }
    const spoofed = await api(untrustedApp, '/api/v1/auth/login', {
      method: 'POST',
      headers: { 'X-Forwarded-For': '203.0.113.99' },
      body: JSON.stringify({ email: 'viewer@teamdesk.local', password: 'Viewer@123456' })
    });
    expect(spoofed.status).toBe(429);

    // trustProxy: true rejects non-IP hex strings like 'deadbeef' and prefers rightmost XFF hop / X-Real-IP
    for (let i = 0; i < 3; i++) {
      const f = await api(trustedApp, '/api/v1/auth/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': `deadbeef, 198.51.100.40` },
        body: JSON.stringify({ email: 'viewer@teamdesk.local', password: 'WrongPassword!' })
      });
      expect(f.status).toBe(401);
    }
    const spoofedLeftXffBlocked = await api(trustedApp, '/api/v1/auth/login', {
      method: 'POST',
      headers: { 'X-Forwarded-For': '203.0.113.77, 198.51.100.40' },
      body: JSON.stringify({ email: 'viewer@teamdesk.local', password: 'Viewer@123456' })
    });
    expect(spoofedLeftXffBlocked.status).toBe(429);
  });

  it('[MAJ-07] handles multi-workspace determinism, workspace switch, logout/password tokenVersion revocation, profile, workspace update & member guards', async () => {
    const app = createApp({
      config: { ...baseConfig, databaseUrl: baseConfig.testDatabaseUrl },
      db: conn.db,
      pool: conn.pool,
      logger: createLogger(true),
      realtime: noopRealtimePublisher
    });

    // Create a second workspace + add existing member@teamdesk.local via workspace B admin
    const [wsB] = await conn.db.insert(workspaces).values({ name: 'Beta Studio', slug: 'beta-studio' }).returning();
    const [wsBAdmin] = await conn.db
      .insert(users)
      .values({ email: 'beta-admin@beta.local', passwordHash: await hashPassword('BetaPass@123'), displayName: 'Beta Admin' })
      .returning();
    await conn.db.insert(workspaceMembers).values({ workspaceId: wsB!.id, userId: wsBAdmin!.id, role: 'admin' });

    const betaLogin = await api(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'beta-admin@beta.local', password: 'BetaPass@123' })
    });
    expect(betaLogin.status).toBe(200);
    const betaAdminToken = betaLogin.json.token as string;

    // POST /members adds existing user (member@teamdesk.local) to Workspace B without password
    const addExisting = await api(app, '/api/v1/members', {
      method: 'POST',
      token: betaAdminToken,
      body: JSON.stringify({ email: 'member@teamdesk.local', role: 'admin' })
    });
    expect(addExisting.status).toBe(201);
    expect(addExisting.json.existingUserAdded).toBe(true);

    // Duplicate add in same workspace -> 409 EMAIL_ALREADY_EXISTS
    const dupAdd = await api(app, '/api/v1/members', {
      method: 'POST',
      token: betaAdminToken,
      body: JSON.stringify({ email: 'member@teamdesk.local', role: 'viewer' })
    });
    expect(dupAdd.status).toBe(409);
    expect(dupAdd.json.errorCode).toBe('EMAIL_ALREADY_EXISTS');

    // New user without password -> 422 VALIDATION_ERROR
    const missingPass = await api(app, '/api/v1/members', {
      method: 'POST',
      token: betaAdminToken,
      body: JSON.stringify({ email: 'brandnew@beta.local', role: 'member' })
    });
    expect(missingPass.status).toBe(422);

    // Deterministic primary login (ORDER BY joined_at ASC -> TeamDesk HQ)
    const memberPrimary = await api(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'member@teamdesk.local', password: 'Member@123456' })
    });
    expect(memberPrimary.status).toBe(200);
    expect((memberPrimary.json.workspace as { slug: string }).slug).toBe('teamdesk-hq');

    // Explicit workspaceSlug login -> Beta Studio
    const memberBeta = await api(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'member@teamdesk.local', password: 'Member@123456', workspaceSlug: 'beta-studio' })
    });
    expect(memberBeta.status).toBe(200);
    expect((memberBeta.json.workspace as { slug: string }).slug).toBe('beta-studio');

    // Invalid workspaceSlug -> 404 WORKSPACE_NOT_FOUND
    const badSlug = await api(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'member@teamdesk.local', password: 'Member@123456', workspaceSlug: 'non-existent' })
    });
    expect(badSlug.status).toBe(404);
    expect(badSlug.json.errorCode).toBe('WORKSPACE_NOT_FOUND');

    // GET /auth/workspaces & POST /auth/switch-workspace
    const memberToken = memberPrimary.json.token as string;
    const listWs = await api(app, '/api/v1/auth/workspaces', { token: memberToken });
    expect(listWs.status).toBe(200);
    expect((listWs.json.items as unknown[]).length).toBe(2);

    const switched = await api(app, '/api/v1/auth/switch-workspace', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ workspaceSlug: 'beta-studio' })
    });
    expect(switched.status).toBe(200);
    expect((switched.json.workspace as { slug: string }).slug).toBe('beta-studio');
    expect(switched.json.role).toBe('admin');

    // PATCH /auth/me & PATCH /workspace
    const patchMe = await api(app, '/api/v1/auth/me', {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({ displayName: 'Minh Anh Updated' })
    });
    expect(patchMe.status).toBe(200);
    expect((patchMe.json.user as { displayName: string }).displayName).toBe('Minh Anh Updated');

    const memberPatchWs = await api(app, '/api/v1/workspace', {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({ name: 'Should Fail' })
    });
    expect(memberPatchWs.status).toBe(403);

    const adminPatchWs = await api(app, '/api/v1/workspace', {
      method: 'PATCH',
      token: betaAdminToken,
      body: JSON.stringify({ name: 'Beta Studio Renamed' })
    });
    expect(adminPatchWs.status).toBe(200);
    expect((adminPatchWs.json.workspace as { name: string }).name).toBe('Beta Studio Renamed');

    // POST /auth/logout revokes previous JWT via token_version increment
    const logoutRes = await api(app, '/api/v1/auth/logout', { method: 'POST', token: memberToken });
    expect(logoutRes.status).toBe(200);

    const meAfterLogout = await api(app, '/api/v1/auth/me', { token: memberToken });
    expect(meAfterLogout.status).toBe(401);
    expect(meAfterLogout.json.errorCode).toBe('SESSION_REVOKED');

    const sessionAfterLogout = await api(app, '/api/v1/auth/session', { token: memberToken });
    expect(sessionAfterLogout.status).toBe(200);
    expect(sessionAfterLogout.json.authenticated).toBe(false);

    // Re-login and test stale-token logout replay protection + PATCH /auth/password
    const relogin = await api(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'member@teamdesk.local', password: 'Member@123456' })
    });
    const oldToken2 = relogin.json.token as string;

    // Replaying revoked memberToken (tokenVersion=1) against POST /auth/logout must NOT revoke oldToken2 (tokenVersion=2)
    const staleLogoutReplay = await api(app, '/api/v1/auth/logout', { method: 'POST', token: memberToken });
    expect(staleLogoutReplay.status).toBe(200);
    expect((await api(app, '/api/v1/auth/me', { token: oldToken2 })).status).toBe(200);

    const wrongCurPass = await api(app, '/api/v1/auth/password', {
      method: 'PATCH',
      token: oldToken2,
      body: JSON.stringify({ currentPassword: 'WrongPassword', newPassword: 'NewMember@123' })
    });
    expect(wrongCurPass.status).toBe(401);

    const changedPass = await api(app, '/api/v1/auth/password', {
      method: 'PATCH',
      token: oldToken2,
      body: JSON.stringify({ currentPassword: 'Member@123456', newPassword: 'NewMember@123' })
    });
    expect(changedPass.status).toBe(200);
    const freshToken = changedPass.json.token as string;

    // Old token revoked, fresh token works
    expect((await api(app, '/api/v1/auth/me', { token: oldToken2 })).status).toBe(401);
    expect((await api(app, '/api/v1/auth/me', { token: freshToken })).status).toBe(200);

    // Restore member password so subsequent tests using seed password remain valid
    await api(app, '/api/v1/auth/password', {
      method: 'PATCH',
      token: freshToken,
      body: JSON.stringify({ currentPassword: 'NewMember@123', newPassword: 'Member@123456' })
    });

    // PATCH /members/:userId: self-deactivation -> 409, last-admin -> 409, deactivate member -> 401
    const hqAdminLogin = await api(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
    });
    const hqAdminToken = hqAdminLogin.json.token as string;

    const selfDeactivate = await api(app, `/api/v1/members/${seed.adminUserId}`, {
      method: 'PATCH',
      token: hqAdminToken,
      body: JSON.stringify({ isActive: false })
    });
    expect(selfDeactivate.status).toBe(409);
    expect(selfDeactivate.json.errorCode).toBe('SELF_DEACTIVATION_FORBIDDEN');

    const lastAdminDemote = await api(app, `/api/v1/members/${seed.adminUserId}`, {
      method: 'PATCH',
      token: hqAdminToken,
      body: JSON.stringify({ role: 'member' })
    });
    expect(lastAdminDemote.status).toBe(409);
    expect(lastAdminDemote.json.errorCode).toBe('LAST_ADMIN_REQUIRED');

    // Deactivate viewer -> immediately revokes viewer's token
    const viewerLogin = await api(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'viewer@teamdesk.local', password: 'Viewer@123456' })
    });
    const viewerToken = viewerLogin.json.token as string;

    const deactivateViewer = await api(app, `/api/v1/members/${seed.viewerUserId}`, {
      method: 'PATCH',
      token: hqAdminToken,
      body: JSON.stringify({ isActive: false })
    });
    expect(deactivateViewer.status).toBe(200);
    expect((deactivateViewer.json.member as { isActive: boolean }).isActive).toBe(false);
    expect((await api(app, '/api/v1/auth/me', { token: viewerToken })).status).toBe(401);

    // Re-activate viewer
    const reactivateViewer = await api(app, `/api/v1/members/${seed.viewerUserId}`, {
      method: 'PATCH',
      token: hqAdminToken,
      body: JSON.stringify({ isActive: true })
    });
    expect(reactivateViewer.status).toBe(200);
  });

  it('[MAJ-07] [MIN-04] [MAJ-11] [MIN-02] enforces CSRF Origin guard, 2 MiB bodyLimit, agent last_used_at throttle & OpenAPI route sync', async () => {
    const app = createApp({
      config: { ...baseConfig, databaseUrl: baseConfig.testDatabaseUrl },
      db: conn.db,
      pool: conn.pool,
      logger: createLogger(true),
      realtime: noopRealtimePublisher
    });

    const loginRes = await api(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
    });
    const token = loginRes.json.token as string;
    const cookieHeader = `teamdesk_token=${token}`;

    // CSRF Guard checks on cookie-authenticated mutations
    const evilOrigin = await api(app, '/api/v1/auth/me', {
      method: 'PATCH',
      cookie: cookieHeader,
      headers: { Origin: 'https://evil.example' },
      body: JSON.stringify({ displayName: 'CSRF Attack' })
    });
    expect(evilOrigin.status).toBe(403);
    expect(evilOrigin.json.errorCode).toBe('CSRF_FORBIDDEN');

    const nullOrigin = await api(app, '/api/v1/auth/me', {
      method: 'PATCH',
      cookie: cookieHeader,
      headers: { Origin: 'null' },
      body: JSON.stringify({ displayName: 'CSRF Attack' })
    });
    expect(nullOrigin.status).toBe(403);

    const crossSiteFetch = await api(app, '/api/v1/auth/me', {
      method: 'PATCH',
      cookie: cookieHeader,
      headers: { 'Sec-Fetch-Site': 'cross-site' },
      body: JSON.stringify({ displayName: 'CSRF Attack' })
    });
    expect(crossSiteFetch.status).toBe(403);

    const evilReferer = await api(app, '/api/v1/auth/me', {
      method: 'PATCH',
      cookie: cookieHeader,
      headers: { Referer: 'https://evil.example/form.html' },
      body: JSON.stringify({ displayName: 'CSRF Attack' })
    });
    expect(evilReferer.status).toBe(403);

    const allowedOrigin = await api(app, '/api/v1/auth/me', {
      method: 'PATCH',
      cookie: cookieHeader,
      headers: { Origin: 'http://localhost:5173' },
      body: JSON.stringify({ displayName: 'Quang Thanh (Admin)' })
    });
    expect(allowedOrigin.status).toBe(200);

    // X-API-Key header on non-agent cookie route must NOT bypass CSRF guard; empty Bearer must NOT bypass CSRF guard
    const smuggledApiKeyCsrf = await api(app, '/api/v1/auth/me', {
      method: 'PATCH',
      cookie: cookieHeader,
      apiKey: 'dummy-smuggle',
      headers: { Origin: 'https://evil.example' },
      body: JSON.stringify({ displayName: 'CSRF Smuggle' })
    });
    expect(smuggledApiKeyCsrf.status).toBe(403);
    expect(smuggledApiKeyCsrf.json.errorCode).toBe('CSRF_FORBIDDEN');

    const emptyBearerCsrf = await api(app, '/api/v1/auth/me', {
      method: 'PATCH',
      cookie: cookieHeader,
      headers: { Authorization: 'Bearer   ', Origin: 'https://evil.example' },
      body: JSON.stringify({ displayName: 'CSRF Empty Bearer' })
    });
    expect(emptyBearerCsrf.status).toBe(403);
    expect(emptyBearerCsrf.json.errorCode).toBe('CSRF_FORBIDDEN');

    // 2 MiB bodyLimit -> 413 RFC 7807 ProblemDetails with traceId
    const oversizedPayload = JSON.stringify({ displayName: 'A'.repeat(2 * 1024 * 1024 + 1024) });
    const tooLarge = await api(app, '/api/v1/auth/me', {
      method: 'PATCH',
      token,
      body: oversizedPayload
    });
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.json.errorCode).toBe('PAYLOAD_TOO_LARGE');
    expect(typeof tooLarge.json.traceId).toBe('string');

    // agentAuth 60s last_used_at throttle
    const secret = generateApiKeySecret();
    const [keyRow] = await conn.db
      .insert(agentApiKeys)
      .values({
        workspaceId: seed.workspaceId,
        name: 'Throttle Bot',
        keyPrefix: secret.keyPrefix,
        keyHash: secret.keyHash,
        scopes: ['tasks:read'],
        createdById: seed.adminUserId
      })
      .returning({ id: agentApiKeys.id });

    const r1 = await api(app, '/api/v1/agent/databases', { apiKey: secret.rawKey });
    expect(r1.status).toBe(200);
    const [afterFirst] = await conn.db
      .select({ lastUsedAt: agentApiKeys.lastUsedAt })
      .from(agentApiKeys)
      .where(eq(agentApiKeys.id, keyRow!.id))
      .limit(1);
    expect(afterFirst?.lastUsedAt).not.toBeNull();

    await new Promise((r) => setTimeout(r, 50));
    const r2 = await api(app, '/api/v1/agent/databases', { apiKey: secret.rawKey });
    expect(r2.status).toBe(200);
    const [afterSecond] = await conn.db
      .select({ lastUsedAt: agentApiKeys.lastUsedAt })
      .from(agentApiKeys)
      .where(eq(agentApiKeys.id, keyRow!.id))
      .limit(1);
    expect(afterSecond?.lastUsedAt?.getTime()).toBe(afterFirst?.lastUsedAt?.getTime());

    // OpenAPI route synchronization check against app.routes
    const specRes = await api(app, '/openapi.json');
    expect(specRes.status).toBe(200);
    const specServers = specRes.json.servers as Array<{ url: string }>;
    expect(specServers.some((s) => s.url === 'http://127.0.0.1:4000')).toBe(true);
    const specPaths = specRes.json.paths as Record<string, Record<string, { requestBody?: unknown; parameters?: Array<{ name: string; in: string }> }>>;
    for (const route of app.routes) {
      if (route.path.includes('*') || route.path === '/openapi.json') continue;
      if (route.method === 'ALL') continue;
      const openApiPath = route.path.replace(/:([a-zA-Z0-9_]+)/g, '{$1}');
      expect(specPaths[openApiPath], `Missing OpenAPI path ${openApiPath}`).toBeDefined();
      expect(
        specPaths[openApiPath]![route.method.toLowerCase()],
        `Missing OpenAPI method ${route.method} ${openApiPath}`
      ).toBeDefined();
    }
    const requiredRequestBodyOps: Array<[string, string]> = [
      ['/api/v1/pages', 'post'],
      ['/api/v1/pages/{pageId}', 'patch'],
      ['/api/v1/pages/{pageId}/move', 'post'],
      ['/api/v1/pages/{pageId}/lock', 'post'],
      ['/api/v1/databases', 'post'],
      ['/api/v1/databases/{databaseId}/items', 'post'],
      ['/api/v1/databases/{databaseId}/items/{itemId}', 'patch'],
      ['/api/v1/items/{itemId}/move', 'post'],
      ['/api/v1/pages/{pageId}/comments', 'post'],
      ['/api/v1/comments/{commentId}/resolve', 'patch'],
      ['/api/v1/agent/tasks', 'post'],
      ['/api/v1/agent/tasks/{taskId}', 'patch'],
      ['/api/v1/agent/pages', 'post']
    ];
    for (const [opPath, method] of requiredRequestBodyOps) {
      expect(specPaths[opPath]?.[method]?.requestBody, `Missing requestBody on ${method.toUpperCase()} ${opPath}`).toBeDefined();
    }
    const dbGetParams = specPaths['/api/v1/databases/{databaseId}']?.get?.parameters ?? [];
    expect(dbGetParams.some((p) => p.name === 'statusKey' && p.in === 'query')).toBe(true);
    expect(dbGetParams.some((p) => p.name === 'priorityKey' && p.in === 'query')).toBe(true);
    const idempotentAgentOps: Array<[string, string]> = [
      ['/api/v1/agent/tasks', 'post'],
      ['/api/v1/agent/tasks/{taskId}', 'patch'],
      ['/api/v1/agent/pages', 'post'],
      ['/api/v1/agent/pages/{pageId}', 'patch'],
      ['/api/v1/agent/pages/{pageId}/comments', 'post']
    ];
    for (const [opPath, method] of idempotentAgentOps) {
      const params = specPaths[opPath]?.[method]?.parameters ?? [];
      expect(
        params.some((p) => p.name === 'Idempotency-Key' && p.in === 'header'),
        `Missing Idempotency-Key header param on ${method.toUpperCase()} ${opPath}`
      ).toBe(true);
    }
  });

  it('[CRIT-02] enforces WS maxPayload (512 KiB), token-bucket flood close (1008), tokenVersion upgrade revocation, and private space join_page isolation', async () => {
    const loginAdmin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
    });
    const adminJson = (await loginAdmin.json()) as { token: string };
    const adminToken = adminJson.token;

    const loginMember = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'member@teamdesk.local', password: 'Member@123456' })
    });
    const memberJson = (await loginMember.json()) as { token: string };
    const memberToken = memberJson.token;

    // 1a. Valid mid-sized Yjs WS frame (128 KiB < 512 KiB) is accepted without 1009 close
    const wsMid = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    wsMid.send(
      JSON.stringify({
        type: 'yjs:update',
        pageId: seed.pageId,
        update: 'AAAA'.repeat(32 * 1024)
      })
    );
    const midPong = waitForWsEvent(wsMid, (msg) => msg.type === 'pong');
    wsMid.send(JSON.stringify({ type: 'ping' }));
    const pongMsg = await midPong;
    expect(pongMsg.type).toBe('pong');
    expect(wsMid.readyState).toBe(WebSocket.OPEN);
    wsMid.close();

    // 1b. Oversized Yjs WS frame (> 512 KiB) closes with 1009 without crashing hub
    const wsOversized = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    const oversizedClose = waitForClose(wsOversized);
    wsOversized.send(
      JSON.stringify({
        type: 'yjs:update',
        pageId: seed.pageId,
        update: 'AAAA'.repeat(130 * 1024)
      })
    );
    const closed1009 = await oversizedClose;
    expect(closed1009.code).toBe(1009);

    // 1c. Oversized non-Yjs control frame (> 64 KiB) closes with 1009
    const wsOversizedCtrl = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    const oversizedCtrlClose = waitForClose(wsOversizedCtrl);
    wsOversizedCtrl.send(JSON.stringify({ type: 'ping', pad: 'x'.repeat(70 * 1024) }));
    const closedCtrl1009 = await oversizedCtrlClose;
    expect(closedCtrl1009.code).toBe(1009);

    // 2. Per-socket token-bucket flood (> 20 burst frames) closes with 1008
    const wsFlood = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    const floodClose = waitForClose(wsFlood);
    for (let i = 0; i < 25; i++) {
      if (wsFlood.readyState === WebSocket.OPEN) {
        wsFlood.send(JSON.stringify({ type: 'ping' }));
      }
    }
    const closed1008 = await floodClose;
    expect(closed1008.code).toBe(1008);

    // 3. Private space (spaces.is_private = true) blocks non-member join_page and allows space_members member
    const [privSpace] = await conn.db
      .insert(spaces)
      .values({
        workspaceId: seed.workspaceId,
        name: 'Private Security Space',
        slug: 'private-sec',
        icon: 'lock',
        isPrivate: true,
        position: 'Z'
      })
      .returning();
    const [privPage] = await conn.db
      .insert(pages)
      .values({
        workspaceId: seed.workspaceId,
        spaceId: privSpace!.id,
        title: 'Secret Spec',
        position: 'V',
        createdById: seed.adminUserId,
        updatedById: seed.adminUserId
      })
      .returning();

    const wsMember = await openWs(wsBaseUrl, { Authorization: `Bearer ${memberToken}` });
    try {
      // Malformed JSON and invalid UUID are ignored cleanly without closing socket
      wsMember.send('{broken-json');
      wsMember.send(JSON.stringify({ type: 'join_page', pageId: 'not-a-uuid' }));

      let memberGotPrivatePresence = false;
      wsMember.on('message', (raw) => {
        try {
          const parsed = JSON.parse(raw.toString('utf8')) as { type: string; roomId?: string };
          if (parsed.type === 'presence:update' && parsed.roomId === `page:${privPage!.id}`) {
            memberGotPrivatePresence = true;
          }
        } catch {
          // ignore
        }
      });

      // Member is NOT in space_members -> join_page on private space must be ignored
      wsMember.send(JSON.stringify({ type: 'join_page', pageId: privPage!.id }));
      await new Promise((r) => setTimeout(r, 150));
      expect(memberGotPrivatePresence).toBe(false);

      // Add member to space_members -> join_page succeeds
      await conn.db.insert(spaceMembers).values({
        spaceId: privSpace!.id,
        userId: seed.memberUserId,
        addedByUserId: seed.adminUserId
      });
      const joinedPromise = waitForWsEvent<{ type: string; roomId: string; users: Array<{ userId: string }> }>(
        wsMember,
        (e) => e.type === 'presence:update' && e.roomId === `page:${privPage!.id}`
      );
      wsMember.send(JSON.stringify({ type: 'join_page', pageId: privPage!.id }));
      const joinedEvt = await joinedPromise;
      expect(joinedEvt.users.some((u) => u.userId === seed.memberUserId)).toBe(true);
    } finally {
      wsMember.close();
    }

    // 4. Revoked token (after logout) rejected at WS upgrade (401)
    await fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${memberToken}` }
    });
    await expect(openWs(wsBaseUrl, { Authorization: `Bearer ${memberToken}` })).rejects.toThrow();

    // 5. Malformed percent-encoded cookie triggers 401 (not 500) and explicit empty Origin triggers 403
    const malformedCookieStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(wsBaseUrl, { headers: { Cookie: 'teamdesk_token=%ZZ' } });
      ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      ws.once('open', () => {
        ws.close();
        reject(new Error('Expected WS upgrade rejection'));
      });
      ws.once('error', (err) => reject(err));
    });
    expect(malformedCookieStatus).toBe(401);

    const emptyOriginStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(wsBaseUrl, {
        headers: { Authorization: `Bearer ${adminToken}`, Origin: '' }
      });
      ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      ws.once('open', () => {
        ws.close();
        reject(new Error('Expected WS upgrade rejection'));
      });
      ws.once('error', (err) => reject(err));
    });
    expect(emptyOriginStatus).toBe(403);
  });

  it('[T2-03-04][T3-06] isolates private space WS broadcasts (tree:changed, item:upserted, kanban:item_moved, page:updated) and evicts unauthorized page:<id> sockets on membership change', async () => {
    const login = async (email: string, password: string) => {
      const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password })
      });
      const body = (await res.json()) as { token: string };
      expect(res.status).toBe(200);
      return body.token;
    };

    const adminToken = await login('admin@teamdesk.local', 'Admin@123456');
    const memberToken = await login('member@teamdesk.local', 'Member@123456');
    const viewerToken = await login('viewer@teamdesk.local', 'Viewer@123456');

    const authedJson = async (path: string, method: string, token: string, payload?: unknown) => {
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        body: payload !== undefined ? JSON.stringify(payload) : undefined
      });
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    };

    // Create private space with admin + member (excluding viewer)
    const createSpaceRes = await authedJson('/api/v1/spaces', 'POST', adminToken, {
      name: 'WS Isolation Vault',
      isPrivate: true,
      memberUserIds: [seed.adminUserId, seed.memberUserId]
    });
    expect(createSpaceRes.status).toBe(201);
    const privSpaceId = (createSpaceRes.json.space as { id: string }).id;

    const createPageRes = await authedJson('/api/v1/pages', 'POST', adminToken, {
      spaceId: privSpaceId,
      title: 'Private WS Doc'
    });
    expect(createPageRes.status).toBe(201);
    const privPage = createPageRes.json.page as { id: string; rowVersion: number };

    const createDbRes = await authedJson('/api/v1/databases', 'POST', adminToken, {
      spaceId: privSpaceId,
      name: 'Private WS Board'
    });
    expect(createDbRes.status).toBe(201);
    const privDbId = (createDbRes.json.database as { id: string }).id;

    const wsAdmin = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    const wsMember = await openWs(wsBaseUrl, { Authorization: `Bearer ${memberToken}` });
    const wsViewer = await openWs(wsBaseUrl, { Authorization: `Bearer ${viewerToken}` });

    const viewerEvents: Array<Record<string, unknown>> = [];
    const memberEvents: Array<Record<string, unknown>> = [];
    const adminEvents: Array<Record<string, unknown>> = [];

    wsViewer.on('message', (raw) => {
      viewerEvents.push(JSON.parse(raw.toString('utf8')) as Record<string, unknown>);
    });
    wsMember.on('message', (raw) => {
      memberEvents.push(JSON.parse(raw.toString('utf8')) as Record<string, unknown>);
    });
    wsAdmin.on('message', (raw) => {
      adminEvents.push(JSON.parse(raw.toString('utf8')) as Record<string, unknown>);
    });

    try {
      // Admin & Member join private page room; viewer is blocked
      const adminJoinedP = waitForWsEvent<{ type: string; roomId: string }>(
        wsAdmin,
        (e) => e.type === 'presence:update' && e.roomId === `page:${privPage.id}`
      );
      const memberJoinedP = waitForWsEvent<{ type: string; roomId: string }>(
        wsMember,
        (e) => e.type === 'presence:update' && e.roomId === `page:${privPage.id}`
      );
      wsAdmin.send(JSON.stringify({ type: 'join_page', pageId: privPage.id }));
      wsMember.send(JSON.stringify({ type: 'join_page', pageId: privPage.id }));
      wsViewer.send(JSON.stringify({ type: 'join_page', pageId: privPage.id }));
      await Promise.all([adminJoinedP, memberJoinedP]);

      // 1. Update page title -> tree:changed + page:updated
      const memberTreeP = waitForWsEvent<{ type: string; spaceId?: string }>(
        wsMember,
        (e) => e.type === 'tree:changed' && e.spaceId === privSpaceId
      );
      const memberPageP = waitForWsEvent<{ type: string; pageId?: string }>(
        wsMember,
        (e) => e.type === 'page:updated' && e.pageId === privPage.id
      );
      const patchPageRes = await authedJson(`/api/v1/pages/${privPage.id}`, 'PATCH', adminToken, {
        title: 'Private WS Doc v2',
        rowVersion: privPage.rowVersion
      });
      expect(patchPageRes.status).toBe(200);
      const nextPageVersion = (patchPageRes.json.page as { rowVersion: number }).rowVersion;
      await Promise.all([memberTreeP, memberPageP]);

      // 2. Create item in private DB -> item:upserted
      const memberItemP = waitForWsEvent<{ type: string; databaseId?: string }>(
        wsMember,
        (e) => e.type === 'item:upserted' && e.databaseId === privDbId
      );
      const createItemRes = await authedJson(`/api/v1/databases/${privDbId}/items`, 'POST', adminToken, {
        title: 'Secret WS Task',
        statusKey: 'todo'
      });
      expect(createItemRes.status).toBe(201);
      const privItem = createItemRes.json.item as { id: string; rowVersion: number };
      await memberItemP;

      // 3. Move item in private DB -> kanban:item_moved
      const memberMoveP = waitForWsEvent<{ type: string; databaseId?: string; itemId?: string }>(
        wsMember,
        (e) => e.type === 'kanban:item_moved' && e.databaseId === privDbId && e.itemId === privItem.id
      );
      const moveRes = await authedJson(`/api/v1/items/${privItem.id}/move`, 'POST', adminToken, {
        statusKey: 'in_progress',
        rowVersion: privItem.rowVersion
      });
      expect(moveRes.status).toBe(200);
      await memberMoveP;

      // Barrier ping on wsViewer -> zero leaked private frames
      const viewerPongP = waitForWsEvent<{ type: string }>(wsViewer, (e) => e.type === 'pong');
      wsViewer.send(JSON.stringify({ type: 'ping' }));
      await viewerPongP;

      const viewerLeaks = viewerEvents.filter(
        (ev) =>
          ev.spaceId === privSpaceId ||
          ev.pageId === privPage.id ||
          ev.databaseId === privDbId ||
          ev.roomId === `page:${privPage.id}`
      );
      expect(viewerLeaks).toEqual([]);

      // 4. Remove member from private space -> evicts wsMember from page:<id> and stops future broadcasts
      const removeTreeP = waitForWsEvent<{ type: string; spaceId?: string }>(
        wsMember,
        (e) => e.type === 'tree:changed' && e.spaceId === privSpaceId
      );
      const removeRes = await authedJson(`/api/v1/spaces/${privSpaceId}`, 'PATCH', adminToken, {
        memberUserIds: [seed.adminUserId]
      });
      expect(removeRes.status).toBe(200);
      await removeTreeP;

      memberEvents.length = 0;
      adminEvents.length = 0;

      const adminPageP = waitForWsEvent<{ type: string; pageId?: string }>(
        wsAdmin,
        (e) => e.type === 'page:updated' && e.pageId === privPage.id
      );
      const adminTreeP = waitForWsEvent<{ type: string; spaceId?: string }>(
        wsAdmin,
        (e) => e.type === 'tree:changed' && e.spaceId === privSpaceId
      );
      const patchAfterEvict = await authedJson(`/api/v1/pages/${privPage.id}`, 'PATCH', adminToken, {
        title: 'Private WS Doc v3',
        rowVersion: nextPageVersion
      });
      expect(patchAfterEvict.status).toBe(200);
      await Promise.all([adminPageP, adminTreeP]);

      // Defensive fallback test: broadcastWorkspace without explicit scope still isolates private space
      adminEvents.length = 0;
      const fallbackAdminP = waitForWsEvent<{ type: string; spaceId?: string }>(
        wsAdmin,
        (e) => e.type === 'tree:changed' && e.spaceId === privSpaceId
      );
      realtime.broadcastWorkspace(seed.workspaceId, {
        type: 'tree:changed',
        workspaceId: seed.workspaceId,
        spaceId: privSpaceId
      });
      await fallbackAdminP;

      const memberPongP = waitForWsEvent<{ type: string }>(wsMember, (e) => e.type === 'pong');
      wsMember.send(JSON.stringify({ type: 'ping' }));
      await memberPongP;
      const memberPostRemovalLeaks = memberEvents.filter(
        (ev) => ev.spaceId === privSpaceId || ev.pageId === privPage.id || ev.databaseId === privDbId
      );
      expect(memberPostRemovalLeaks).toEqual([]);
    } finally {
      wsAdmin.close();
      wsMember.close();
      wsViewer.close();
      await authedJson(`/api/v1/spaces/${privSpaceId}`, 'DELETE', adminToken);
    }
  });

  it('[T3-14] revokes and closes already-connected WS sockets with 1008 Session revoked on POST /auth/logout and 1008 Session rotated on PATCH /auth/password, while ignoring stale logout replay', async () => {
    const loginMember = async (password: string) => {
      const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'member@teamdesk.local', password })
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { token: string };
      return body.token;
    };

    const token1 = await loginMember('Member@123456');
    const ws1 = await openWs(wsBaseUrl, { Authorization: `Bearer ${token1}` });
    const ws1CloseP = waitForClose(ws1);

    const logoutRes = await fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token1}` }
    });
    expect(logoutRes.status).toBe(200);

    const closed1 = await ws1CloseP;
    expect(closed1.code).toBe(1008);
    expect(closed1.reason).toBe('Session revoked');

    // Re-login to obtain tokenVersion+1 and open ws2
    const token2 = await loginMember('Member@123456');
    const ws2 = await openWs(wsBaseUrl, { Authorization: `Bearer ${token2}` });
    let ws3: WebSocket | null = null;
    let latestToken = token2;

    try {
      // Stale logout replay with revoked token1 must NOT close active ws2
      const staleLogout = await fetch(`${baseUrl}/api/v1/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token1}` }
      });
      expect(staleLogout.status).toBe(200);
      const pongPromise = waitForWsEvent<{ type: string }>(ws2, (e) => e.type === 'pong');
      ws2.send(JSON.stringify({ type: 'ping' }));
      const pong = await pongPromise;
      expect(pong.type).toBe('pong');

      // PATCH /auth/password increments token_version and immediately closes existing ws2 with 1008
      const ws2CloseP = waitForClose(ws2);
      const passRes = await fetch(`${baseUrl}/api/v1/auth/password`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token2}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          currentPassword: 'Member@123456',
          newPassword: 'RotatedMember@123'
        })
      });
      expect(passRes.status).toBe(200);
      const passJson = (await passRes.json()) as { ok: boolean; token: string };
      latestToken = passJson.token;

      const closed2 = await ws2CloseP;
      expect(closed2.code).toBe(1008);
      expect(closed2.reason).toBe('Session rotated');

      // New token opens a fresh WS socket cleanly
      ws3 = await openWs(wsBaseUrl, { Authorization: `Bearer ${latestToken}` });
      const ws3PongP = waitForWsEvent<{ type: string }>(ws3, (e) => e.type === 'pong');
      ws3.send(JSON.stringify({ type: 'ping' }));
      expect((await ws3PongP).type).toBe('pong');
    } finally {
      ws3?.close();
      await fetch(`${baseUrl}/api/v1/auth/password`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${latestToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          currentPassword: 'RotatedMember@123',
          newPassword: 'Member@123456'
        })
      });
    }
  });

  it('rejects PATCH /api/v1/auth/password with 401 SESSION_REVOKED when concurrent POST /auth/logout commits mid-request and evicts WS with 1008', async () => {
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'member@teamdesk.local', password: 'Member@123456' })
    });
    expect(loginRes.status).toBe(200);
    const { token } = (await loginRes.json()) as { token: string };

    const ws = await openWs(wsBaseUrl, { Authorization: `Bearer ${token}` });
    const wsCloseP = waitForClose(ws);

    const passPromise = fetch(`${baseUrl}/api/v1/auth/password`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        currentPassword: 'Member@123456',
        newPassword: 'RacePassword@123'
      })
    });

    await new Promise((r) => setTimeout(r, 5));
    const logoutPromise = fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });

    const [passRes, logoutRes] = await Promise.all([passPromise, logoutPromise]);
    expect(logoutRes.status).toBe(200);
    expect(passRes.status).toBe(401);
    const passJson = (await passRes.json()) as { errorCode?: string; token?: string };
    expect(passJson.errorCode).toBe('SESSION_REVOKED');
    expect(passJson.token).toBeUndefined();

    const closed = await wsCloseP;
    expect(closed.code).toBe(1008);
    expect(closed.reason).toBe('Session revoked');

    const meRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    expect(meRes.status).toBe(401);

    const verifyOldPass = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'member@teamdesk.local', password: 'Member@123456' })
    });
    expect(verifyOldPass.status).toBe(200);
  });

  it('[GAP-1][GAP-5] isolates per-workspace deactivation & WS eviction from other workspaces while syncUserAccess({ disconnect: true }) disconnects all workspaces', async () => {
    const adminLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
    });
    expect(adminLogin.status).toBe(200);
    const { token: adminToken } = (await adminLogin.json()) as { token: string };

    const createMemberRes = await fetch(`${baseUrl}/api/v1/members`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        email: 'multiws-deact@teamdesk.local',
        displayName: 'MultiWS Deact',
        password: 'DeactUser@1234',
        role: 'member'
      })
    });
    expect(createMemberRes.status).toBe(201);
    const createdMember = ((await createMemberRes.json()) as { member: { userId: string } }).member;
    const targetUserId = createdMember.userId;

    const insertedWs = await conn.db
      .insert(workspaces)
      .values({
        name: 'Secondary Deact Workspace',
        slug: `secondary-deact-${Date.now()}`
      })
      .returning({ id: workspaces.id });
    const ws2Id = insertedWs[0]!.id;

    let sockWs1: WebSocket | null = null;
    let sockWs2: WebSocket | null = null;

    try {
      await conn.db.insert(workspaceMembers).values({
        workspaceId: ws2Id,
        userId: targetUserId,
        role: 'member'
      });

      const userLoginWs1 = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'multiws-deact@teamdesk.local', password: 'DeactUser@1234' })
      });
      expect(userLoginWs1.status).toBe(200);
      const tokWs1 = ((await userLoginWs1.json()) as { token: string }).token;

      const switchWs2 = await fetch(`${baseUrl}/api/v1/auth/switch-workspace`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokWs1}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ workspaceId: ws2Id })
      });
      expect(switchWs2.status).toBe(200);
      const tokWs2 = ((await switchWs2.json()) as { token: string }).token;

      sockWs1 = await openWs(wsBaseUrl, { Authorization: `Bearer ${tokWs1}` });
      sockWs2 = await openWs(wsBaseUrl, { Authorization: `Bearer ${tokWs2}` });

      const closeWs1P = waitForClose(sockWs1);

      // Deactivate in Workspace 1 -> closes ONLY sockWs1, leaves sockWs2 OPEN
      const deactRes = await fetch(`${baseUrl}/api/v1/members/${targetUserId}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ isActive: false })
      });
      expect(deactRes.status).toBe(200);

      const closed1 = await closeWs1P;
      expect(closed1).toEqual({ code: 1008, reason: 'Account deactivated' });

      // sockWs2 remains open & responsive, and tokWs2 HTTP session still works
      const ws2PongP = waitForWsEvent<{ type: string }>(sockWs2, (e) => e.type === 'pong');
      sockWs2.send(JSON.stringify({ type: 'ping' }));
      expect((await ws2PongP).type).toBe('pong');

      const ws2Me = await fetch(`${baseUrl}/api/v1/auth/me`, {
        headers: { Authorization: `Bearer ${tokWs2}` }
      });
      expect(ws2Me.status).toBe(200);

      // GAP-5: explicit syncUserAccess(ws1, userId, { disconnect: true }) closes sockets across ALL workspaces (including sockWs2)
      const closeWs2P = waitForClose(sockWs2);
      await realtime.syncUserAccess(seed.workspaceId, targetUserId, { disconnect: true });
      const closed2 = await closeWs2P;
      expect(closed2).toEqual({ code: 1008, reason: 'Account deactivated' });
    } finally {
      sockWs1?.close();
      sockWs2?.close();
      await conn.db.delete(workspaceMembers).where(eq(workspaceMembers.userId, targetUserId));
      await conn.db.delete(workspaces).where(eq(workspaces.id, ws2Id));
      await conn.db.delete(users).where(eq(users.id, targetUserId));
    }
  });

  it('[GAP-1] prevents cross-workspace account deactivation and LAST_ADMIN_REQUIRED bypass when Workspace B admin adds & deactivates Workspace A sole active admin', async () => {
    const wsASoleAdminLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
    });
    expect(wsASoleAdminLogin.status).toBe(200);
    const adminAToken = ((await wsASoleAdminLogin.json()) as { token: string }).token;

    const evilSlug = `evil-tenant-${Date.now()}`;
    const [wsEvil] = await conn.db
      .insert(workspaces)
      .values({ name: 'Evil Tenant B', slug: evilSlug })
      .returning();
    const [evilAdmin] = await conn.db
      .insert(users)
      .values({
        email: `evil-admin-${Date.now()}@evil.local`,
        passwordHash: await hashPassword('EvilAdmin@1234'),
        displayName: 'Evil Admin'
      })
      .returning();

    let sockWsA: WebSocket | null = null;
    try {
      await conn.db.insert(workspaceMembers).values({
        workspaceId: wsEvil!.id,
        userId: evilAdmin!.id,
        role: 'admin'
      });

      const evilLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: evilAdmin!.email, password: 'EvilAdmin@1234' })
      });
      expect(evilLogin.status).toBe(200);
      const evilToken = ((await evilLogin.json()) as { token: string }).token;

      // Admin A opens WS in Workspace A
      sockWsA = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminAToken}` });

      // Evil Workspace B admin adds Workspace A's sole active admin
      const addAdminA = await fetch(`${baseUrl}/api/v1/members`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${evilToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@teamdesk.local', role: 'viewer' })
      });
      expect(addAdminA.status).toBe(201);

      // Admin A switches to Workspace B to get a Workspace B token before deactivation
      const switchToEvil = await fetch(`${baseUrl}/api/v1/auth/switch-workspace`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminAToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceSlug: evilSlug })
      });
      expect(switchToEvil.status).toBe(200);
      const adminAInEvilToken = ((await switchToEvil.json()) as { token: string }).token;

      // Evil Workspace B admin deactivates Admin A inside Workspace B
      const deactInEvil = await fetch(`${baseUrl}/api/v1/members/${seed.adminUserId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${evilToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: false })
      });
      expect(deactInEvil.status).toBe(200);
      expect(((await deactInEvil.json()) as { member: { isActive: boolean } }).member.isActive).toBe(false);

      // 1. Workspace A session, WS socket, and primary login remain 100% intact (200 OK)!
      const wsAMe = await fetch(`${baseUrl}/api/v1/auth/me`, {
        headers: { Authorization: `Bearer ${adminAToken}` }
      });
      expect(wsAMe.status).toBe(200);

      const wsAPongP = waitForWsEvent<{ type: string }>(sockWsA, (e) => e.type === 'pong');
      sockWsA.send(JSON.stringify({ type: 'ping' }));
      expect((await wsAPongP).type).toBe('pong');

      const loginDefault = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
      });
      expect(loginDefault.status).toBe(200);
      expect(((await loginDefault.json()) as { workspace: { id: string } }).workspace.id).toBe(seed.workspaceId);

      // 2. Workspace B access for Admin A is completely blocked
      const evilMe = await fetch(`${baseUrl}/api/v1/auth/me`, {
        headers: { Authorization: `Bearer ${adminAInEvilToken}` }
      });
      expect(evilMe.status).toBe(401);

      const loginEvilSlug = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456', workspaceSlug: evilSlug })
      });
      expect(loginEvilSlug.status).toBe(403);
      expect(((await loginEvilSlug.json()) as { errorCode: string }).errorCode).toBe('ACCOUNT_DEACTIVATED');

      const switchDenied = await fetch(`${baseUrl}/api/v1/auth/switch-workspace`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminAToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceSlug: evilSlug })
      });
      expect(switchDenied.status).toBe(403);
      expect(((await switchDenied.json()) as { errorCode: string }).errorCode).toBe('ACCOUNT_DEACTIVATED');

      // 3. Re-adding inactive member in Workspace B reactivates membership cleanly
      const reAdd = await fetch(`${baseUrl}/api/v1/members`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${evilToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@teamdesk.local', role: 'member' })
      });
      expect(reAdd.status).toBe(201);
      expect(((await reAdd.json()) as { member: { isActive: boolean; role: string } }).member).toMatchObject({
        isActive: true,
        role: 'member'
      });
    } finally {
      sockWsA?.close();
      await conn.db.delete(workspaceMembers).where(eq(workspaceMembers.workspaceId, wsEvil!.id));
      await conn.db.delete(workspaces).where(eq(workspaces.id, wsEvil!.id));
      await conn.db.delete(users).where(eq(users.id, evilAdmin!.id));
    }
  });

  it('[GAP-4] prunes page:<id> room and leaks zero events when broadcastPage without scope targets a soft-deleted public page', async () => {
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
    });
    expect(loginRes.status).toBe(200);
    const { token } = (await loginRes.json()) as { token: string };

    const [pubPage] = await conn.db
      .insert(pages)
      .values({
        workspaceId: seed.workspaceId,
        spaceId: seed.spaceId,
        title: 'GAP-4 Public Delete Broadcast Test',
        position: 'z9',
        createdById: seed.adminUserId,
        updatedById: seed.adminUserId
      })
      .returning();

    const ws = await openWs(wsBaseUrl, { Authorization: `Bearer ${token}` });
    const receivedPageEvents: Array<Record<string, unknown>> = [];
    ws.on('message', (raw) => {
      try {
        const evt = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
        if (evt.type === 'page:updated' && evt.pageId === pubPage!.id) {
          receivedPageEvents.push(evt);
        }
      } catch {
        // ignore
      }
    });

    try {
      const joinedP = waitForWsEvent<{ type: string; roomId: string }>(
        ws,
        (e) => e.type === 'presence:update' && e.roomId === `page:${pubPage!.id}`
      );
      ws.send(JSON.stringify({ type: 'join_page', pageId: pubPage!.id }));
      await joinedP;

      // Soft-delete the public page in DB
      await conn.db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, pubPage!.id));

      // Omitted-scope broadcastPage -> resolveAndBroadcastPage must detect deletedAt and prune page:<id>
      realtime.broadcastPage(pubPage!.id, {
        type: 'page:updated',
        pageId: pubPage!.id,
        rowVersion: 2,
        actorId: seed.adminUserId
      });

      await new Promise((r) => setTimeout(r, 120));
      const pong1 = waitForWsEvent<{ type: string }>(ws, (e) => e.type === 'pong');
      ws.send(JSON.stringify({ type: 'ping' }));
      await pong1;

      expect(receivedPageEvents).toEqual([]);

      // Even an explicit public-scope broadcast afterwards must deliver 0 events because socket was pruned from page:<id>
      realtime.broadcastPage(
        pubPage!.id,
        {
          type: 'page:updated',
          pageId: pubPage!.id,
          rowVersion: 3,
          actorId: seed.adminUserId
        },
        { spaceId: seed.spaceId, isPrivate: false }
      );
      const pong2 = waitForWsEvent<{ type: string }>(ws, (e) => e.type === 'pong');
      ws.send(JSON.stringify({ type: 'ping' }));
      await pong2;

      expect(receivedPageEvents).toEqual([]);
    } finally {
      ws.close();
      await conn.db.delete(pages).where(eq(pages.id, pubPage!.id));
    }
  });

  it('[M6-T5 R2-1] GET /spaces/:spaceId/tree filters deactivated members so PATCH /spaces/:spaceId round-trip succeeds with 200', async () => {
    const app = createApp({
      config: { ...baseConfig, databaseUrl: baseConfig.testDatabaseUrl },
      db: conn.db,
      pool: conn.pool,
      logger: createLogger(true),
      realtime: noopRealtimePublisher
    });

    const adminLogin = await api(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
    });
    expect(adminLogin.status).toBe(200);
    const adminToken = adminLogin.json.token as string;

    const createSpace = await api(app, '/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        name: 'Roundtrip Private Space',
        isPrivate: true,
        memberUserIds: [seed.memberUserId]
      })
    });
    expect(createSpace.status).toBe(201);
    const spaceId = (createSpace.json.space as { id: string }).id;

    try {
      const deactivateMember = await api(app, `/api/v1/members/${seed.memberUserId}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({ isActive: false })
      });
      expect(deactivateMember.status).toBe(200);

      // Explicitly passing deactivated memberUserId still fails 422 INVALID_SPACE_MEMBER (validation not weakened)
      const explicitInvalid = await api(app, `/api/v1/spaces/${spaceId}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({
          name: 'Should Fail',
          memberUserIds: [seed.adminUserId, seed.memberUserId]
        })
      });
      expect(explicitInvalid.status).toBe(422);
      expect(explicitInvalid.json.errorCode).toBe('INVALID_SPACE_MEMBER');

      // GET /spaces/:spaceId/tree omits workspace-deactivated member, so round-trip succeeds with 200
      const treeRes = await api(app, `/api/v1/spaces/${spaceId}/tree`, { token: adminToken });
      expect(treeRes.status).toBe(200);
      const memberUserIds = treeRes.json.memberUserIds as string[];
      expect(memberUserIds).not.toContain(seed.memberUserId);
      expect(memberUserIds).toContain(seed.adminUserId);

      const roundtripPatch = await api(app, `/api/v1/spaces/${spaceId}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({
          name: 'Roundtrip Private Space Renamed',
          memberUserIds
        })
      });
      expect(roundtripPatch.status).toBe(200);
      expect((roundtripPatch.json.space as { name: string }).name).toBe('Roundtrip Private Space Renamed');
    } finally {
      await api(app, `/api/v1/members/${seed.memberUserId}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({ isActive: true })
      });
      await api(app, `/api/v1/spaces/${spaceId}`, { method: 'DELETE', token: adminToken });
    }
  });

  it('[M6-T5 R2-2] concurrent POST /members reactivation returns exactly one 201 and three 409 EMAIL_ALREADY_EXISTS', async () => {
    const app = createApp({
      config: { ...baseConfig, databaseUrl: baseConfig.testDatabaseUrl },
      db: conn.db,
      pool: conn.pool,
      logger: createLogger(true),
      realtime: noopRealtimePublisher
    });

    const adminLogin = await api(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
    });
    expect(adminLogin.status).toBe(200);
    const adminToken = adminLogin.json.token as string;

    const createMember = await api(app, '/api/v1/members', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        email: 'concurrent-reactivate@teamdesk.local',
        password: 'Password@123',
        displayName: 'Concurrent Reactivate',
        role: 'viewer'
      })
    });
    expect(createMember.status).toBe(201);
    const createdUserId = (createMember.json.member as { userId: string }).userId;

    try {
      const deactivateRes = await api(app, `/api/v1/members/${createdUserId}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({ isActive: false })
      });
      expect(deactivateRes.status).toBe(200);

      const results = await Promise.all(
        ['member', 'admin', 'member', 'viewer'].map((role) =>
          api(app, '/api/v1/members', {
            method: 'POST',
            token: adminToken,
            body: JSON.stringify({
              email: 'concurrent-reactivate@teamdesk.local',
              role
            })
          })
        )
      );

      const statuses = results.map((r) => r.status).sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409, 409, 409]);
      for (const r of results.filter((x) => x.status === 409)) {
        expect(r.json.errorCode).toBe('EMAIL_ALREADY_EXISTS');
      }
    } finally {
      await conn.db.delete(workspaceMembers).where(eq(workspaceMembers.userId, createdUserId));
      await conn.db.delete(users).where(eq(users.id, createdUserId));
    }
  });
});
