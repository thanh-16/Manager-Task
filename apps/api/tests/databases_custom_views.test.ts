import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { and, eq, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { compareFractionalKeys, generateNKeysBetween } from '@teamdesk/shared';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDatabase, type SeedResult } from '../src/db/seed.js';
import {
  databaseItemValues,
  databaseItems,
  databaseViews,
  pages,
  taskDatabases,
  users,
  workspaceMembers,
  workspaces
} from '../src/db/schema.js';
import { AppError } from '../src/lib/errors.js';
import { createLogger } from '../src/lib/logger.js';
import { hashPassword } from '../src/lib/password.js';
import { runIdempotentAgentTx } from '../src/modules/agent/routes.js';
import { RetrySpaceLockError, runDbTransactionWithSpaceRetry } from '../src/modules/databases/routes.js';
import { RealtimeHub } from '../src/modules/realtime/hub.js';
import type { AppEnv } from '../src/types.js';

function waitForWsEvent<T extends { type: string }>(
  ws: WebSocket,
  predicate: (evt: T) => boolean,
  timeoutMs = 2500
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
        // ignore non-JSON frames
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

describe('M3 Task Databases, Properties, Views, Custom Values & Concurrency Suite (Real PG16 + Live HTTP/WS)', () => {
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
  let tenantBUserId: string;
  let inactiveUserId: string;

  async function api(path: string, init?: RequestInit & { token?: string }) {
    const headers = new Headers(init?.headers);
    if (init?.token) headers.set('Authorization', `Bearer ${init.token}`);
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

    // Seed isolated Tenant B for cross-workspace 404 vs private-space 403 verification
    const [wsB] = await conn.db.insert(workspaces).values({ name: 'M3 Tenant B', slug: 'm3-tenant-b' }).returning();
    const [userB] = await conn.db
      .insert(users)
      .values({
        email: 'm3tenantb@beta.local',
        passwordHash: await hashPassword('BetaPass@123'),
        displayName: 'Tenant B Admin'
      })
      .returning();
    tenantBUserId = userB!.id;
    await conn.db.insert(workspaceMembers).values({ workspaceId: wsB!.id, userId: tenantBUserId, role: 'admin' });
    tenantBToken = (
      await api('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'm3tenantb@beta.local', password: 'BetaPass@123' })
      })
    ).json.token as string;

    // Seed an inactive user inside Workspace A for assignee / person validation
    const [inactiveUser] = await conn.db
      .insert(users)
      .values({
        email: 'inactive-m3@teamdesk.local',
        passwordHash: await hashPassword('Inactive@123'),
        displayName: 'Deactivated Member',
        isActive: false
      })
      .returning();
    inactiveUserId = inactiveUser!.id;
    await conn.db
      .insert(workspaceMembers)
      .values({ workspaceId: seed.workspaceId, userId: inactiveUserId, role: 'member' });
  });

  afterAll(async () => {
    await realtime.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await conn.close();
  });

  it('enforces private-space access (403 SPACE_FORBIDDEN vs 404 cross-tenant) and hostPageId guards across all DB routes', async () => {
    // Create private space accessible only to admin initially
    const privSpaceRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Secret Engineering', icon: 'lock', isPrivate: true })
    });
    expect(privSpaceRes.status).toBe(201);
    const privSpaceId = (privSpaceRes.json.space as { id: string }).id;

    // Non-member cannot create database in private space
    const deniedCreateDb = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: privSpaceId, name: 'Blocked DB' })
    });
    expect(deniedCreateDb.status).toBe(403);
    expect(deniedCreateDb.json.errorCode).toBe('SPACE_FORBIDDEN');

    // Admin creates host page and database in private space
    const privHostPage = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: privSpaceId, title: 'Private Host Doc' })
    });
    expect(privHostPage.status).toBe(201);
    const privHostPageId = (privHostPage.json.page as { id: string }).id;

    const privDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: privSpaceId, hostPageId: privHostPageId, name: 'Private Roadmap' })
    });
    expect(privDbRes.status).toBe(201);
    const privDbId = (privDbRes.json.database as { id: string }).id;
    const privPropId = ((privDbRes.json.properties as Array<{ id: string }>)[0]!).id;
    const privViewId = ((privDbRes.json.views as Array<{ id: string }>)[0]!).id;

    const privItemRes = await api(`/api/v1/databases/${privDbId}/items`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ title: 'Secret Task' })
    });
    expect(privItemRes.status).toBe(201);
    const privItemId = (privItemRes.json.item as { id: string }).id;
    const privItemPageId = (privItemRes.json.item as { pageId: string }).pageId;

    // GET /databases hides private DB from non-member, exposes to admin with hostPageId
    const memberDbList = await api('/api/v1/databases', { token: memberToken });
    expect(memberDbList.status).toBe(200);
    expect((memberDbList.json.items as Array<{ id: string }>).some((d) => d.id === privDbId)).toBe(false);

    const adminDbList = await api('/api/v1/databases', { token: adminToken });
    expect(adminDbList.status).toBe(200);
    const listedPriv = (adminDbList.json.items as Array<{ id: string; hostPageId: string | null }>).find(
      (d) => d.id === privDbId
    );
    expect(listedPriv?.hostPageId).toBe(privHostPageId);

    // Every endpoint returns 403 SPACE_FORBIDDEN for same-workspace non-member
    const forbiddenChecks = await Promise.all([
      api(`/api/v1/databases/${privDbId}`, { token: memberToken }),
      api(`/api/v1/databases/${privDbId}`, {
        method: 'PATCH',
        token: memberToken,
        body: JSON.stringify({ name: 'Hijack' })
      }),
      api(`/api/v1/databases/${privDbId}`, { method: 'DELETE', token: memberToken }),
      api(`/api/v1/databases/${privDbId}/properties`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ name: 'P', type: 'text' })
      }),
      api(`/api/v1/databases/${privDbId}/properties/${privPropId}`, {
        method: 'PATCH',
        token: memberToken,
        body: JSON.stringify({ name: 'P2' })
      }),
      api(`/api/v1/databases/${privDbId}/properties/${privPropId}`, { method: 'DELETE', token: memberToken }),
      api(`/api/v1/databases/${privDbId}/views`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ name: 'V', type: 'table' })
      }),
      api(`/api/v1/databases/${privDbId}/views/${privViewId}`, {
        method: 'PATCH',
        token: memberToken,
        body: JSON.stringify({ name: 'V2' })
      }),
      api(`/api/v1/databases/${privDbId}/views/${privViewId}`, { method: 'DELETE', token: memberToken }),
      api(`/api/v1/databases/${privDbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: 'Intrude' })
      }),
      api(`/api/v1/databases/${privDbId}/items/${privItemId}`, { token: memberToken }),
      api(`/api/v1/databases/${privDbId}/items/${privItemId}`, {
        method: 'PATCH',
        token: memberToken,
        body: JSON.stringify({ title: 'Intrude', rowVersion: 1 })
      }),
      api(`/api/v1/databases/${privDbId}/items/${privItemId}`, { method: 'DELETE', token: memberToken }),
      api(`/api/v1/items/${privItemId}/move`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ statusKey: 'done' })
      })
    ]);

    for (const resp of forbiddenChecks) {
      expect(resp.status).toBe(403);
      expect(resp.json.errorCode).toBe('SPACE_FORBIDDEN');
    }

    // Cross-workspace Tenant B receives 404 (not 403!) across DB/property/view/item/move routes
    const crossTenant404s = await Promise.all([
      api(`/api/v1/databases/${privDbId}`, { token: tenantBToken }),
      api(`/api/v1/databases/${privDbId}`, {
        method: 'PATCH',
        token: tenantBToken,
        body: JSON.stringify({ name: 'Cross' })
      }),
      api(`/api/v1/databases/${privDbId}`, { method: 'DELETE', token: tenantBToken }),
      api(`/api/v1/databases/${privDbId}/properties`, {
        method: 'POST',
        token: tenantBToken,
        body: JSON.stringify({ name: 'P', type: 'text' })
      }),
      api(`/api/v1/databases/${privDbId}/views`, {
        method: 'POST',
        token: tenantBToken,
        body: JSON.stringify({ name: 'V', type: 'table' })
      }),
      api(`/api/v1/items/${privItemId}/move`, {
        method: 'POST',
        token: tenantBToken,
        body: JSON.stringify({ statusKey: 'done' })
      })
    ]);
    for (const resp of crossTenant404s) {
      expect(resp.status).toBe(404);
    }

    // Host page guard: task-backing page cannot be hostPageId on POST or PATCH
    const taskHostAttempt = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: privSpaceId, hostPageId: privItemPageId, name: 'Nested Task DB' })
    });
    expect(taskHostAttempt.status).toBe(422);
    expect(taskHostAttempt.json.errorCode).toBe('TASK_PAGE_NOT_HOSTABLE');

    const patchTaskHost = await api(`/api/v1/databases/${privDbId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ hostPageId: privItemPageId })
    });
    expect(patchTaskHost.status).toBe(422);
    expect(patchTaskHost.json.errorCode).toBe('TASK_PAGE_NOT_HOSTABLE');

    // Cross-space hostPageId -> 404 PAGE_NOT_FOUND
    const crossSpaceHost = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, hostPageId: privHostPageId, name: 'Wrong Space Host' })
    });
    expect(crossSpaceHost.status).toBe(404);
    expect(crossSpaceHost.json.errorCode).toBe('PAGE_NOT_FOUND');

    // Add member to private space -> now allowed to read
    const addMemberRes = await api(`/api/v1/spaces/${privSpaceId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ memberUserIds: [seed.memberUserId] })
    });
    expect(addMemberRes.status).toBe(200);
    expect((await api(`/api/v1/databases/${privDbId}`, { token: memberToken })).status).toBe(200);
  });

  it('supports PATCH /databases/:id and atomic lock-checked DELETE /databases/:id cascade + WS events + Trash restore guard', async () => {
    const hostPage = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'DB Host Page' })
    });
    const hostPageId = (hostPage.json.page as { id: string }).id;

    const dbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Release Tracker', icon: 'rocket', description: 'Initial' })
    });
    expect(dbRes.status).toBe(201);
    const dbId = (dbRes.json.database as { id: string }).id;

    // Viewer cannot PATCH or DELETE
    expect(
      (
        await api(`/api/v1/databases/${dbId}`, {
          method: 'PATCH',
          token: viewerToken,
          body: JSON.stringify({ name: 'Viewer Edit' })
        })
      ).status
    ).toBe(403);
    expect((await api(`/api/v1/databases/${dbId}`, { method: 'DELETE', token: viewerToken })).status).toBe(403);

    const ws = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    try {
      // PATCH /databases/:id attaches hostPageId + updates metadata + emits tree:changed
      const treeEvtP = waitForWsEvent<{ type: string; spaceId: string }>(
        ws,
        (e) => e.type === 'tree:changed' && e.spaceId === seed.spaceId
      );
      const patched = await api(`/api/v1/databases/${dbId}`, {
        method: 'PATCH',
        token: memberToken,
        body: JSON.stringify({
          name: 'Release Tracker v2',
          icon: 'target',
          description: 'Updated description',
          hostPageId
        })
      });
      expect(patched.status).toBe(200);
      const patchedDb = patched.json.database as {
        name: string;
        icon: string;
        description: string;
        hostPageId: string | null;
      };
      expect(patchedDb.name).toBe('Release Tracker v2');
      expect(patchedDb.icon).toBe('target');
      expect(patchedDb.description).toBe('Updated description');
      expect(patchedDb.hostPageId).toBe(hostPageId);
      await treeEvtP;

      // Detach hostPageId with null
      const detached = await api(`/api/v1/databases/${dbId}`, {
        method: 'PATCH',
        token: memberToken,
        body: JSON.stringify({ hostPageId: null })
      });
      expect(detached.status).toBe(200);
      expect((detached.json.database as { hostPageId: string | null }).hostPageId).toBeNull();

      // Create 3 tasks: task1 active, task2 locked, task3 pre-trashed
      const t1 = await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: 'Active Task 1' })
      });
      const t2 = await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: 'Locked Task 2' })
      });
      const t3 = await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: 'Pre-Trashed Task 3' })
      });
      const t1Id = (t1.json.item as { id: string }).id;
      const t1PageId = (t1.json.item as { pageId: string }).pageId;
      const t2Id = (t2.json.item as { id: string }).id;
      const t2PageId = (t2.json.item as { pageId: string }).pageId;
      const t3Id = (t3.json.item as { id: string }).id;

      // Pre-trash task 3 and record its deletedAt
      const delT3 = await api(`/api/v1/databases/${dbId}/items/${t3Id}`, { method: 'DELETE', token: memberToken });
      expect(delT3.status).toBe(200);
      const [t3BeforeDbDel] = await conn.db
        .select({ deletedAt: databaseItems.deletedAt })
        .from(databaseItems)
        .where(eq(databaseItems.id, t3Id))
        .limit(1);
      expect(t3BeforeDbDel?.deletedAt).not.toBeNull();

      // Lock task 2 backing page
      const lockT2 = await api(`/api/v1/pages/${t2PageId}/lock`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ isLocked: true })
      });
      expect(lockT2.status).toBe(200);

      // DELETE /databases/:id blocked by locked task -> zero partial soft deletes
      const blockedDel = await api(`/api/v1/databases/${dbId}`, { method: 'DELETE', token: memberToken });
      expect(blockedDel.status).toBe(403);
      expect(blockedDel.json.errorCode).toBe('PAGE_LOCKED');

      const [dbStillActive] = await conn.db
        .select({ deletedAt: taskDatabases.deletedAt })
        .from(taskDatabases)
        .where(eq(taskDatabases.id, dbId));
      const [t1StillActive] = await conn.db
        .select({ deletedAt: databaseItems.deletedAt })
        .from(databaseItems)
        .where(eq(databaseItems.id, t1Id));
      expect(dbStillActive?.deletedAt).toBeNull();
      expect(t1StillActive?.deletedAt).toBeNull();

      // Unlock task 2, then delete database -> cascades DB + t1 + t2 (preserving t3 deletedAt)
      await api(`/api/v1/pages/${t2PageId}/lock`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ isLocked: false })
      });

      const treeAfterDelP = waitForWsEvent<{ type: string; spaceId: string }>(
        ws,
        (e) => e.type === 'tree:changed' && e.spaceId === seed.spaceId
      );
      const item1DelP = waitForWsEvent<{ type: string; itemId: string; actorId?: string }>(
        ws,
        (e) => e.type === 'item:deleted' && e.itemId === t1Id
      );
      const item2DelP = waitForWsEvent<{ type: string; itemId: string; actorId?: string }>(
        ws,
        (e) => e.type === 'item:deleted' && e.itemId === t2Id
      );

      const deletedDbRes = await api(`/api/v1/databases/${dbId}`, { method: 'DELETE', token: memberToken });
      expect(deletedDbRes.status).toBe(200);
      expect(deletedDbRes.json.ok).toBe(true);
      expect(deletedDbRes.json.id).toBe(dbId);

      const [, evt1, evt2] = await Promise.all([treeAfterDelP, item1DelP, item2DelP]);
      expect(evt1.actorId).toBe(seed.memberUserId);
      expect(evt2.actorId).toBe(seed.memberUserId);

      // Verify pre-trashed t3 deletedAt unchanged
      const [t3AfterDbDel] = await conn.db
        .select({ deletedAt: databaseItems.deletedAt })
        .from(databaseItems)
        .where(eq(databaseItems.id, t3Id));
      expect(t3AfterDbDel?.deletedAt?.getTime()).toBe(t3BeforeDbDel?.deletedAt?.getTime());

      // Verify DB hidden from GET /databases and GET /search, and task restore blocked by 409 PARENT_DATABASE_IN_TRASH
      expect((await api(`/api/v1/databases/${dbId}`, { token: adminToken })).status).toBe(404);
      const searchRes = await api('/api/v1/search?q=Release%20Tracker%20v2', { token: adminToken });
      expect((searchRes.json.items as Array<{ database_id?: string }>).some((h) => h.database_id === dbId)).toBe(false);

      const restoreTask = await api(`/api/v1/pages/${t1PageId}/restore`, { method: 'POST', token: adminToken });
      expect(restoreTask.status).toBe(409);
      expect(restoreTask.json.errorCode).toBe('PARENT_DATABASE_IN_TRASH');
    } finally {
      ws.close();
    }
  });

  it('implements Properties CRUD, system property guards, all customValues types, clearing, Markdown depth guard & batch projection', async () => {
    const dbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Custom Fields DB' })
    });
    expect(dbRes.status).toBe(201);
    const dbId = (dbRes.json.database as { id: string }).id;
    const systemProps = dbRes.json.properties as Array<{ id: string; key: string; isSystem: boolean }>;
    const statusProp = systemProps.find((p) => p.key === 'status')!;
    const assigneeProp = systemProps.find((p) => p.key === 'assignee')!;

    // Auto-generated Vietnamese slug key & collision suffixing + explicit duplicate 409
    const autoProp1 = await api(`/api/v1/databases/${dbId}/properties`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ name: 'Điểm độ phức tạp', type: 'number' })
    });
    expect(autoProp1.status).toBe(201);
    expect((autoProp1.json.property as { key: string }).key).toBe('diem_do_phuc_tap');

    const autoProp2 = await api(`/api/v1/databases/${dbId}/properties`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ name: 'Điểm độ phức tạp', type: 'number' })
    });
    expect(autoProp2.status).toBe(201);
    expect((autoProp2.json.property as { key: string }).key).toBe('diem_do_phuc_tap_2');

    const dupKey = await api(`/api/v1/databases/${dbId}/properties`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ key: 'diem_do_phuc_tap', name: 'Dup', type: 'text' })
    });
    expect(dupKey.status).toBe(409);
    expect(dupKey.json.errorCode).toBe('PROPERTY_KEY_EXISTS');

    // Duplicate option key rejected -> 422 DUPLICATE_OPTION_KEY
    const dupOpt = await api(`/api/v1/databases/${dbId}/properties`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        key: 'bad_opts',
        name: 'Bad Opts',
        type: 'select',
        configJson: {
          options: [
            { key: 'a', label: 'A', color: 'blue' },
            { key: 'a', label: 'A2', color: 'rose' }
          ]
        }
      })
    });
    expect(dupOpt.status).toBe(422);
    expect(dupOpt.json.errorCode).toBe('DUPLICATE_OPTION_KEY');

    // Concurrent property creations produce unique COLLATE "C" positions
    const concurrentProps = await Promise.all(
      [1, 2, 3, 4].map((n) =>
        api(`/api/v1/databases/${dbId}/properties`, {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ name: `Batch Field ${n}`, type: 'text' })
        })
      )
    );
    for (const res of concurrentProps) expect(res.status).toBe(201);
    const propPositions = new Set(concurrentProps.map((r) => (r.json.property as { position: string }).position));
    expect(propPositions.size).toBe(4);

    // Create remaining custom types: checkbox, url, date, select, multi_select, person
    const [chkP, urlP, dateP, selP, mselP, personP, textP] = await Promise.all([
      api(`/api/v1/databases/${dbId}/properties`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ key: 'is_billable', name: 'Billable', type: 'checkbox' })
      }),
      api(`/api/v1/databases/${dbId}/properties`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ key: 'pr_link', name: 'PR Link', type: 'url' })
      }),
      api(`/api/v1/databases/${dbId}/properties`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ key: 'target_date', name: 'Target Date', type: 'date' })
      }),
      api(`/api/v1/databases/${dbId}/properties`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({
          key: 'sprint',
          name: 'Sprint',
          type: 'select',
          configJson: {
            options: [
              { key: 's1', label: 'Sprint 1', color: 'blue' },
              { key: 's2', label: 'Sprint 2', color: 'emerald' }
            ]
          }
        })
      }),
      api(`/api/v1/databases/${dbId}/properties`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({
          key: 'tags',
          name: 'Tags',
          type: 'multi_select',
          configJson: {
            options: [
              { key: 'fe', label: 'Frontend', color: 'purple' },
              { key: 'be', label: 'Backend', color: 'amber' }
            ]
          }
        })
      }),
      api(`/api/v1/databases/${dbId}/properties`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ key: 'reviewer', name: 'Reviewer', type: 'person' })
      }),
      api(`/api/v1/databases/${dbId}/properties`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ key: 'notes', name: 'Notes', type: 'text' })
      })
    ]);
    for (const r of [chkP, urlP, dateP, selP, mselP, personP, textP]) expect(r.status).toBe(201);
    const notesPropId = (textP.json.property as { id: string }).id;
    const sprintPropId = (selP.json.property as { id: string }).id;

    // PATCH property guards: immutable key/type -> 422, system rename/delete -> 403, invalid system assignee options -> 422
    const immutableKey = await api(`/api/v1/databases/${dbId}/properties/${notesPropId}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({ key: 'hacked_key', name: 'Notes 2' })
    });
    expect(immutableKey.status).toBe(422);
    expect(immutableKey.json.errorCode).toBe('IMMUTABLE_PROPERTY_FIELD');

    const immutableType = await api(`/api/v1/databases/${dbId}/properties/${notesPropId}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({ type: 'number', name: 'Notes 2' })
    });
    expect(immutableType.status).toBe(422);
    expect(immutableType.json.errorCode).toBe('IMMUTABLE_PROPERTY_FIELD');

    const renameSystem = await api(`/api/v1/databases/${dbId}/properties/${statusProp.id}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({ name: 'Renamed Status' })
    });
    expect(renameSystem.status).toBe(403);
    expect(renameSystem.json.errorCode).toBe('SYSTEM_PROPERTY_PROTECTED');

    const deleteSystem = await api(`/api/v1/databases/${dbId}/properties/${statusProp.id}`, {
      method: 'DELETE',
      token: memberToken
    });
    expect(deleteSystem.status).toBe(403);
    expect(deleteSystem.json.errorCode).toBe('SYSTEM_PROPERTY_PROTECTED');

    const badAssigneeConfig = await api(`/api/v1/databases/${dbId}/properties/${assigneeProp.id}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({ configJson: { options: [{ key: 'x', label: 'X', color: 'slate' }] } })
    });
    expect(badAssigneeConfig.status).toBe(422);
    expect(badAssigneeConfig.json.errorCode).toBe('INVALID_PROPERTY_CONFIG');

    // Deeply nested markdown -> 422 MARKDOWN_TOO_DEEP (instead of 500 RangeError)
    const deepMdItem = await api(`/api/v1/databases/${dbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'Too Deep', markdown: `${'> '.repeat(15000)}boom` })
    });
    expect(deepMdItem.status).toBe(422);
    expect(deepMdItem.json.errorCode).toBe('MARKDOWN_TOO_DEEP');

    // Inactive user rejected as assigneeId and custom person
    const inactiveAssignee = await api(`/api/v1/databases/${dbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'Inactive Assignee', assigneeId: inactiveUserId })
    });
    expect(inactiveAssignee.status).toBe(422);
    expect(inactiveAssignee.json.errorCode).toBe('INVALID_ASSIGNEE');

    const inactivePerson = await api(`/api/v1/databases/${dbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'Inactive Reviewer', customValues: { reviewer: inactiveUserId } })
    });
    expect(inactivePerson.status).toBe(422);
    expect(inactivePerson.json.errorCode).toBe('INVALID_CUSTOM_VALUE');

    // Unsafe URL, unknown key, system key in customValues -> 422
    expect(
      (
        await api(`/api/v1/databases/${dbId}/items`, {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ title: 'XSS URL', customValues: { pr_link: 'javascript:alert(1)' } })
        })
      ).status
    ).toBe(422);
    expect(
      (
        await api(`/api/v1/databases/${dbId}/items`, {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ title: 'Unknown Prop', customValues: { nope: 'x' } })
        })
      ).json.errorCode
    ).toBe('UNKNOWN_CUSTOM_PROPERTY');
    expect(
      (
        await api(`/api/v1/databases/${dbId}/items`, {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ title: 'System In Custom', customValues: { status: 'todo' } })
        })
      ).json.errorCode
    ).toBe('SYSTEM_PROPERTY_IN_CUSTOM_VALUES');

    // Create task with ALL custom property types including falsy 0 and false
    const createdItem = await api(`/api/v1/databases/${dbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        title: 'Task With All Custom Props',
        statusKey: 'in_progress',
        priorityKey: 'high',
        customValues: {
          diem_do_phuc_tap: 0,
          is_billable: false,
          pr_link: 'https://github.com/teamdesk/pr/42',
          target_date: '2026-12-01T00:00:00.000Z',
          sprint: 's1',
          tags: ['fe', 'be', 'fe'],
          reviewer: seed.adminUserId,
          notes: 'Ready for QA'
        }
      })
    });
    expect(createdItem.status).toBe(201);
    const itemId = (createdItem.json.item as { id: string }).id;

    // Status option removal blocked while active task uses 'in_progress' -> 409 OPTION_IN_USE
    const removeUsedStatus = await api(`/api/v1/databases/${dbId}/properties/${statusProp.id}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({
        configJson: {
          options: [
            { key: 'todo', label: 'Todo', color: 'slate' },
            { key: 'done', label: 'Done', color: 'emerald' }
          ]
        }
      })
    });
    expect(removeUsedStatus.status).toBe(409);
    expect(removeUsedStatus.json.errorCode).toBe('OPTION_IN_USE');

    // Verify CustomValuesMap shape (NOT array) on BOTH GET /databases/:id and GET /databases/:id/items/:itemId, preserving 0 & false
    const dbPayload = await api(`/api/v1/databases/${dbId}`, { token: viewerToken });
    expect(dbPayload.status).toBe(200);
    const listItem = (dbPayload.json.items as Array<{ id: string; customValues: Record<string, unknown> }>).find(
      (i) => i.id === itemId
    )!;
    expect(listItem.customValues).toEqual({
      diem_do_phuc_tap: 0,
      is_billable: false,
      pr_link: 'https://github.com/teamdesk/pr/42',
      target_date: '2026-12-01T00:00:00.000Z',
      sprint: 's1',
      tags: ['fe', 'be'],
      reviewer: seed.adminUserId,
      notes: 'Ready for QA'
    });

    const itemDetail = await api(`/api/v1/databases/${dbId}/items/${itemId}`, { token: viewerToken });
    expect(itemDetail.status).toBe(200);
    const detailCustom = (itemDetail.json.item as { customValues: Record<string, unknown> }).customValues;
    expect(Array.isArray(detailCustom)).toBe(false);
    expect(detailCustom.diem_do_phuc_tap).toBe(0);
    expect(detailCustom.is_billable).toBe(false);
    expect(detailCustom.tags).toEqual(['fe', 'be']);

    // PATCH item: update number/checkbox, clear notes via null and tags via []
    const patchedItem = await api(`/api/v1/databases/${dbId}/items/${itemId}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({
        rowVersion: 1,
        customValues: {
          diem_do_phuc_tap: 13.5,
          is_billable: true,
          notes: null,
          tags: []
        }
      })
    });
    expect(patchedItem.status).toBe(200);
    const patchedCustom = (patchedItem.json.item as { customValues: Record<string, unknown> }).customValues;
    expect(patchedCustom.diem_do_phuc_tap).toBe(13.5);
    expect(patchedCustom.is_billable).toBe(true);
    expect(patchedCustom.notes).toBeUndefined();
    expect(patchedCustom.tags).toBeUndefined();

    // Verify cleared rows were genuinely deleted in database_item_values
    const notesRow = await conn.db
      .select()
      .from(databaseItemValues)
      .where(and(eq(databaseItemValues.itemId, itemId), eq(databaseItemValues.propertyId, notesPropId)));
    expect(notesRow).toHaveLength(0);

    // Create a view referencing sprint property, then delete sprint property -> cascades values & prunes view metadata
    const viewWithSprint = await api(`/api/v1/databases/${dbId}/views`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        name: 'Sprint Board',
        type: 'board',
        groupByPropertyId: sprintPropId,
        filtersJson: [{ propertyKey: 'sprint', operator: 'eq', value: 's1' }],
        sortsJson: [{ propertyKey: 'sprint', direction: 'asc' }],
        visiblePropertyKeys: ['status', 'sprint']
      })
    });
    expect(viewWithSprint.status).toBe(201);
    const sprintViewId = (viewWithSprint.json.view as { id: string }).id;

    const delSprint = await api(`/api/v1/databases/${dbId}/properties/${sprintPropId}`, {
      method: 'DELETE',
      token: memberToken
    });
    expect(delSprint.status).toBe(200);

    const [prunedView] = await conn.db.select().from(databaseViews).where(eq(databaseViews.id, sprintViewId));
    expect(prunedView?.groupByPropertyId).toBeNull();
    expect(prunedView?.filtersJson).toEqual([]);
    expect(prunedView?.sortsJson).toEqual([]);
    expect(prunedView?.visiblePropertyKeys).toEqual(['status']);
  });

  it('implements Views CRUD (groupBy validation, last-view guard, concurrent creates) and offset/cursor pagination', async () => {
    const dbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Views & Pagination DB' })
    });
    expect(dbRes.status).toBe(201);
    const dbId = (dbRes.json.database as { id: string }).id;
    const initialViews = dbRes.json.views as Array<{ id: string }>;
    expect(initialViews).toHaveLength(3);

    // Cross-DB groupByPropertyId rejected -> 422 INVALID_GROUP_BY_PROPERTY
    const otherDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Other DB' })
    });
    const otherPropId = ((otherDbRes.json.properties as Array<{ id: string }>)[0]!).id;

    const badGroupBy = await api(`/api/v1/databases/${dbId}/views`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ name: 'Foreign Group', type: 'board', groupByPropertyId: otherPropId })
    });
    expect(badGroupBy.status).toBe(422);
    expect(badGroupBy.json.errorCode).toBe('INVALID_GROUP_BY_PROPERTY');

    // Create & update view with built-in camelCase sort keys ('title', 'updatedAt', 'dueDate')
    const createdView = await api(`/api/v1/databases/${dbId}/views`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        name: 'Sprint Table',
        type: 'table',
        filtersJson: [{ propertyKey: 'status', operator: 'eq', value: 'todo' }],
        sortsJson: [{ propertyKey: 'dueDate', direction: 'asc' }],
        visiblePropertyKeys: ['status', 'priority', 'due_date']
      })
    });
    expect(createdView.status).toBe(201);
    const viewId = (createdView.json.view as { id: string }).id;

    const updatedView = await api(`/api/v1/databases/${dbId}/views/${viewId}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({
        name: 'Sprint Table Sorted',
        sortsJson: [{ propertyKey: 'updatedAt', direction: 'desc' }]
      })
    });
    expect(updatedView.status).toBe(200);
    expect((updatedView.json.view as { name: string }).name).toBe('Sprint Table Sorted');

    // Delete 3 of 4 views -> last remaining view cannot be deleted (422 LAST_VIEW_REQUIRED)
    for (const v of initialViews) {
      const del = await api(`/api/v1/databases/${dbId}/views/${v.id}`, { method: 'DELETE', token: memberToken });
      expect(del.status).toBe(200);
    }
    const delLast = await api(`/api/v1/databases/${dbId}/views/${viewId}`, { method: 'DELETE', token: memberToken });
    expect(delLast.status).toBe(422);
    expect(delLast.json.errorCode).toBe('LAST_VIEW_REQUIRED');

    // Create 7 items and walk cursor pagination & offset pagination
    const createdIds: string[] = [];
    for (let i = 1; i <= 7; i++) {
      const itemRes = await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({
          title: `Paginated Task ${i}`,
          statusKey: 'todo',
          priorityKey: i % 2 === 0 ? 'high' : 'low',
          dueDate: i <= 4 ? `2026-12-0${i}T10:00:00.000Z` : null
        })
      });
      expect(itemRes.status).toBe(201);
      createdIds.push((itemRes.json.item as { id: string }).id);
    }

    // Walk all 7 items via cursor (limit=3) -> 3 + 3 + 1 disjoint union
    const page1 = await api(`/api/v1/databases/${dbId}?limit=3`, { token: viewerToken });
    expect(page1.status).toBe(200);
    expect(page1.json.total).toBe(7);
    expect(page1.json.limit).toBe(3);
    expect(page1.json.hasMore).toBe(true);
    expect(typeof page1.json.nextCursor).toBe('string');

    const page2 = await api(
      `/api/v1/databases/${dbId}?limit=3&cursor=${encodeURIComponent(page1.json.nextCursor as string)}`,
      { token: viewerToken }
    );
    expect(page2.status).toBe(200);
    expect((page2.json.items as unknown[]).length).toBe(3);
    expect(page2.json.hasMore).toBe(true);

    const page3 = await api(
      `/api/v1/databases/${dbId}?limit=3&cursor=${encodeURIComponent(page2.json.nextCursor as string)}`,
      { token: viewerToken }
    );
    expect(page3.status).toBe(200);
    expect((page3.json.items as unknown[]).length).toBe(1);
    expect(page3.json.hasMore).toBe(false);
    expect(page3.json.nextCursor).toBeNull();

    const walkedIds = [
      ...(page1.json.items as Array<{ id: string }>),
      ...(page2.json.items as Array<{ id: string }>),
      ...(page3.json.items as Array<{ id: string }>)
    ].map((i) => i.id);
    expect(new Set(walkedIds).size).toBe(7);
    expect(walkedIds).toEqual(createdIds);

    // Nullable dueDate cursor pagination (NULLS LAST)
    const dueP1 = await api(`/api/v1/databases/${dbId}?sortBy=dueDate&sortDir=asc&limit=3`, { token: viewerToken });
    const dueP2 = await api(
      `/api/v1/databases/${dbId}?sortBy=dueDate&sortDir=asc&limit=3&cursor=${encodeURIComponent(dueP1.json.nextCursor as string)}`,
      { token: viewerToken }
    );
    const dueP3 = await api(
      `/api/v1/databases/${dbId}?sortBy=dueDate&sortDir=asc&limit=3&cursor=${encodeURIComponent(dueP2.json.nextCursor as string)}`,
      { token: viewerToken }
    );
    const dueWalked = [
      ...(dueP1.json.items as Array<{ id: string }>),
      ...(dueP2.json.items as Array<{ id: string }>),
      ...(dueP3.json.items as Array<{ id: string }>)
    ].map((i) => i.id);
    expect(new Set(dueWalked).size).toBe(7);

    // Mismatched sortBy with cursor -> 400 INVALID_CURSOR
    const badCursor = await api(
      `/api/v1/databases/${dbId}?sortBy=title&cursor=${encodeURIComponent(page1.json.nextCursor as string)}`,
      { token: viewerToken }
    );
    expect(badCursor.status).toBe(400);
    expect(badCursor.json.errorCode).toBe('INVALID_CURSOR');

    // Offset pagination
    const offsetRes = await api(`/api/v1/databases/${dbId}?limit=3&offset=3`, { token: viewerToken });
    expect(offsetRes.status).toBe(200);
    expect(offsetRes.json.offset).toBe(3);
    expect((offsetRes.json.items as Array<{ id: string }>).map((i) => i.id)).toEqual(
      (page2.json.items as Array<{ id: string }>).map((i) => i.id)
    );
  });

  it('[MAJ-02] guarantees concurrent fractional indexing uniqueness, single-bound Kanban moves, and deadlock-free concurrency', async () => {
    // 1. Concurrent POST /databases in same space
    const concurrentDbs = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((n) =>
        api('/api/v1/databases', {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ spaceId: seed.spaceId, name: `Concurrent DB ${n}` })
        })
      )
    );
    for (const r of concurrentDbs) expect(r.status).toBe(201);
    const dbPositions = new Set(concurrentDbs.map((r) => (r.json.database as { position: string }).position));
    expect(dbPositions.size).toBe(6);

    const dbId = (concurrentDbs[0]!.json.database as { id: string }).id;

    // 2. Concurrent POST /databases/:id/items in same statusKey -> 8 unique positions
    const concurrentItems = await Promise.all(
      [1, 2, 3, 4, 5, 6, 7, 8].map((n) =>
        api(`/api/v1/databases/${dbId}/items`, {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ title: `Concurrent Task ${n}`, statusKey: 'todo' })
        })
      )
    );
    for (const r of concurrentItems) expect(r.status).toBe(201);
    const itemPositions = new Set(concurrentItems.map((r) => (r.json.item as { position: string }).position));
    expect(itemPositions.size).toBe(8);

    // 3. Single-bound moves on ordered [A, B, C, D]
    const moveDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Single-Bound Move DB' })
    });
    const moveDbId = (moveDbRes.json.database as { id: string }).id;

    const itemIds: string[] = [];
    for (const label of ['A', 'B', 'C', 'D']) {
      const r = await api(`/api/v1/databases/${moveDbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: label, statusKey: 'todo' })
      });
      itemIds.push((r.json.item as { id: string }).id);
    }
    const [idA, idB, idC, idD] = itemIds as [string, string, string, string];

    // Move D with beforeItemId: A ONLY -> order becomes [A, D, B, C]
    const moveD = await api(`/api/v1/items/${idD}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ statusKey: 'todo', beforeItemId: idA })
    });
    expect(moveD.status).toBe(200);

    const afterMove1 = await api(`/api/v1/databases/${moveDbId}?status=todo`, { token: viewerToken });
    expect((afterMove1.json.items as Array<{ id: string }>).map((i) => i.id)).toEqual([idA, idD, idB, idC]);

    // Move A with afterItemId: C ONLY -> order becomes [D, B, A, C]
    const moveA = await api(`/api/v1/items/${idA}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ statusKey: 'todo', afterItemId: idC })
    });
    expect(moveA.status).toBe(200);

    const afterMove2 = await api(`/api/v1/databases/${moveDbId}?status=todo`, { token: viewerToken });
    expect((afterMove2.json.items as Array<{ id: string }>).map((i) => i.id)).toEqual([idD, idB, idA, idC]);

    // Self-bound -> 400 INVALID_MOVE_BOUNDS
    const selfMove = await api(`/api/v1/items/${idA}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ statusKey: 'todo', beforeItemId: idA })
    });
    expect(selfMove.status).toBe(400);
    expect(selfMove.json.errorCode).toBe('INVALID_MOVE_BOUNDS');

    // Stale rowVersion -> 409 VERSION_CONFLICT
    const staleMove = await api(`/api/v1/items/${idA}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ statusKey: 'in_progress', rowVersion: 1 })
    });
    expect(staleMove.status).toBe(409);
    expect(staleMove.json.errorCode).toBe('VERSION_CONFLICT');

    // Cross-column move emits WS kanban:item_moved with actorId
    const ws = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    try {
      const moveEvtP = waitForWsEvent<{ type: string; itemId: string; statusKey: string; actorId?: string }>(
        ws,
        (e) => e.type === 'kanban:item_moved' && e.itemId === idA && e.statusKey === 'in_progress'
      );
      const crossMove = await api(`/api/v1/items/${idA}/move`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ statusKey: 'in_progress' })
      });
      expect(crossMove.status).toBe(200);
      const moveEvt = await moveEvtP;
      expect(moveEvt.actorId).toBe(seed.memberUserId);

      // Concurrent bidirectional moves + item creates -> zero deadlocks & unique positions
      const raceOps = await Promise.all([
        api(`/api/v1/items/${idB}/move`, {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ statusKey: 'in_progress' })
        }),
        api(`/api/v1/items/${idA}/move`, {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({ statusKey: 'todo' })
        }),
        api(`/api/v1/items/${idC}/move`, {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ statusKey: 'in_progress' })
        }),
        api(`/api/v1/databases/${moveDbId}/items`, {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({ title: 'Race Task 1', statusKey: 'in_progress' })
        }),
        api(`/api/v1/databases/${moveDbId}/items`, {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ title: 'Race Task 2', statusKey: 'todo' })
        })
      ]);
      for (const r of raceOps) {
        expect([200, 201]).toContain(r.status);
      }

      // Soft-deleted neighbor -> 404 NEIGHBOR_NOT_FOUND, DELETE emits item:deleted + tree:changed
      const treeOnDelP = waitForWsEvent<{ type: string; spaceId: string }>(
        ws,
        (e) => e.type === 'tree:changed' && e.spaceId === seed.spaceId
      );
      const itemDelEvtP = waitForWsEvent<{ type: string; itemId: string; actorId?: string }>(
        ws,
        (e) => e.type === 'item:deleted' && e.itemId === idD
      );
      const delD = await api(`/api/v1/databases/${moveDbId}/items/${idD}`, {
        method: 'DELETE',
        token: memberToken
      });
      expect(delD.status).toBe(200);
      const [, delEvt] = await Promise.all([treeOnDelP, itemDelEvtP]);
      expect(delEvt.actorId).toBe(seed.memberUserId);

      const deletedNeighborMove = await api(`/api/v1/items/${idA}/move`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ statusKey: 'todo', beforeItemId: idD })
      });
      expect(deletedNeighborMove.status).toBe(404);
      expect(deletedNeighborMove.json.errorCode).toBe('NEIGHBOR_NOT_FOUND');
    } finally {
      ws.close();
    }
  });

  it('paginates updatedAt and dueDate losslessly at microsecond precision and rejects forged cursors / invalid sort params', async () => {
    const dbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Microsecond Cursor DB' })
    });
    expect(dbRes.status).toBe(201);
    const dbId = (dbRes.json.database as { id: string }).id;

    // Create 10 items via POST /items (PostgreSQL DEFAULT now() assigns microsecond-precision updated_at)
    const createdIds: string[] = [];
    for (let i = 1; i <= 10; i++) {
      const r = await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: `Micro Task ${i}`, statusKey: 'todo' })
      });
      expect(r.status).toBe(201);
      createdIds.push((r.json.item as { id: string }).id);
    }

    async function walkAllCursor(queryBase: string): Promise<string[]> {
      const collected: string[] = [];
      let cursor: string | null = null;
      let steps = 0;
      while (steps < 25) {
        steps += 1;
        const url = cursor ? `${queryBase}&cursor=${encodeURIComponent(cursor)}` : queryBase;
        const res = await api(url, { token: viewerToken });
        expect(res.status).toBe(200);
        const batch = res.json.items as Array<{ id: string }>;
        for (const item of batch) collected.push(item.id);
        if (!res.json.hasMore) {
          expect(res.json.nextCursor).toBeNull();
          break;
        }
        expect(typeof res.json.nextCursor).toBe('string');
        cursor = res.json.nextCursor as string;
      }
      expect(steps).toBeLessThan(25);
      return collected;
    }

    // sortBy=updatedAt asc limit=1 and limit=2 -> 10/10 disjoint union, 0 loops, 0 dups
    const asc1 = await walkAllCursor(`/api/v1/databases/${dbId}?sortBy=updatedAt&sortDir=asc&limit=1`);
    expect(asc1).toHaveLength(10);
    expect(new Set(asc1).size).toBe(10);
    expect(asc1).toEqual(createdIds);

    const asc2 = await walkAllCursor(`/api/v1/databases/${dbId}?sortBy=updatedAt&sortDir=asc&limit=2`);
    expect(asc2).toHaveLength(10);
    expect(new Set(asc2).size).toBe(10);
    expect(asc2).toEqual(createdIds);

    // Same-millisecond microsecond-distinct updatedAt & dueDate rows (desc & asc)
    const microDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Sub-ms Precision DB' })
    });
    const microDbId = (microDbRes.json.database as { id: string }).id;
    const microIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await api(`/api/v1/databases/${microDbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: `SubMs ${i}`, statusKey: 'todo' })
      });
      expect(r.status).toBe(201);
      microIds.push((r.json.item as { id: string }).id);
    }

    const subMsTimestamps = [
      '2026-11-24T12:00:00.512100Z',
      '2026-11-24T12:00:00.512300Z',
      '2026-11-24T12:00:00.512700Z',
      '2026-11-24T12:00:00.512900Z',
      '2026-11-24T12:00:00.512950Z'
    ];
    for (let i = 0; i < 5; i++) {
      const ts = subMsTimestamps[i]!;
      const due = i < 4 ? ts : null;
      await conn.pool.query(
        'UPDATE database_items SET updated_at = $1::timestamptz, due_date = $2::timestamptz WHERE id = $3',
        [ts, due, microIds[i]]
      );
    }

    const subMsUpdatedAsc = await walkAllCursor(`/api/v1/databases/${microDbId}?sortBy=updatedAt&sortDir=asc&limit=1`);
    expect(subMsUpdatedAsc).toEqual(microIds);

    const subMsUpdatedDesc = await walkAllCursor(`/api/v1/databases/${microDbId}?sortBy=updatedAt&sortDir=desc&limit=1`);
    expect(subMsUpdatedDesc).toEqual([...microIds].reverse());

    const subMsDueAsc = await walkAllCursor(`/api/v1/databases/${microDbId}?sortBy=dueDate&sortDir=asc&limit=1`);
    expect(subMsDueAsc).toEqual([microIds[0], microIds[1], microIds[2], microIds[3], microIds[4]]);

    const subMsDueDesc = await walkAllCursor(`/api/v1/databases/${microDbId}?sortBy=dueDate&sortDir=desc&limit=1`);
    expect(subMsDueDesc).toEqual([microIds[3], microIds[2], microIds[1], microIds[0], microIds[4]]);

    // Forged / malformed cursors -> 400 INVALID_CURSOR (never 500)
    const makeCursor = (payload: Record<string, unknown>) =>
      Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sampleId = microIds[0]!;

    const badCursorCases: Array<{ query: string; payload: Record<string, unknown> }> = [
      { query: 'sortBy=title&sortDir=asc', payload: { v: 1, sortBy: 'title', sortDir: 'asc', val: 'bad\u0000title', id: sampleId } },
      { query: 'sortBy=position&sortDir=asc', payload: { v: 1, sortBy: 'position', sortDir: 'asc', val: 'V\u0000W', id: sampleId } },
      { query: 'sortBy=updatedAt&sortDir=asc', payload: { v: 1, sortBy: 'updatedAt', sortDir: 'asc', val: '-010000-01-01T00:00:00.000Z', id: sampleId } },
      { query: 'sortBy=updatedAt&sortDir=asc', payload: { v: 1, sortBy: 'updatedAt', sortDir: 'asc', val: '0000-01-01T00:00:00.000Z', id: sampleId } },
      { query: 'sortBy=dueDate&sortDir=asc', payload: { v: 1, sortBy: 'dueDate', sortDir: 'asc', val: '+275760-09-13T00:00:00.000Z', id: sampleId } },
      { query: 'sortBy=dueDate&sortDir=asc', payload: { v: 1, sortBy: 'dueDate', sortDir: 'asc', val: '2026-02-30T00:00:00.000Z', id: sampleId } }
    ];

    for (const tc of badCursorCases) {
      const res = await api(`/api/v1/databases/${microDbId}?${tc.query}&cursor=${encodeURIComponent(makeCursor(tc.payload))}`, {
        token: viewerToken
      });
      expect(res.status).toBe(400);
      expect(res.json.errorCode).toBe('INVALID_CURSOR');
    }

    // Invalid sortBy and sortDir -> 400
    const badSortBy = await api(`/api/v1/databases/${microDbId}?sortBy=bogusField`, { token: viewerToken });
    expect(badSortBy.status).toBe(400);
    expect(badSortBy.json.errorCode).toBe('INVALID_SORT_BY');

    const badSortDir = await api(`/api/v1/databases/${microDbId}?sortBy=position&sortDir=sideways`, { token: viewerToken });
    expect(badSortDir.status).toBe(400);
    expect(badSortDir.json.errorCode).toBe('INVALID_SORT_DIR');
  });

  it('guards custom date year 0000, __proto__ customValues keys, stale both-bound moves, limit=200/offset, and MVCC/Agent concurrency', async () => {
    // 1. Custom date year 0000 & __proto__ customValues rejection
    const dbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Hardening & Bounds DB' })
    });
    expect(dbRes.status).toBe(201);
    const dbId = (dbRes.json.database as { id: string }).id;
    const statusProp = (dbRes.json.properties as Array<{ id: string; key: string }>).find((p) => p.key === 'status')!;

    const datePropRes = await api(`/api/v1/databases/${dbId}/properties`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ key: 'deadline', name: 'Deadline', type: 'date' })
    });
    expect(datePropRes.status).toBe(201);

    const zeroYearCreate = await api(`/api/v1/databases/${dbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'Zero Year', customValues: { deadline: '0000-01-01' } })
    });
    expect(zeroYearCreate.status).toBe(422);
    expect(zeroYearCreate.json.errorCode).toBe('INVALID_CUSTOM_VALUE');

    const rolloverDateCreate = await api(`/api/v1/databases/${dbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'Feb 30', customValues: { deadline: '2026-02-30' } })
    });
    expect(rolloverDateCreate.status).toBe(422);
    expect(rolloverDateCreate.json.errorCode).toBe('INVALID_CUSTOM_VALUE');

    const protoCreate = await api(`/api/v1/databases/${dbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: '{"title":"Proto Create","customValues":{"__proto__":"evil"}}'
    });
    expect(protoCreate.status).toBe(422);
    expect(protoCreate.json.errorCode).toBe('UNKNOWN_CUSTOM_PROPERTY');

    // 2. Stale non-adjacent both-bound POST /items/:id/move clamps upperPos -> zero duplicate positions
    const cards: Array<{ id: string; position: string }> = [];
    for (const label of ['cA', 'cM', 'cB', 'cD']) {
      const r = await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: label, statusKey: 'todo' })
      });
      expect(r.status).toBe(201);
      cards.push(r.json.item as { id: string; position: string });
    }
    const [cA, cM, cB, cD] = cards as [
      { id: string; position: string },
      { id: string; position: string },
      { id: string; position: string },
      { id: string; position: string }
    ];

    const protoPatch = await api(`/api/v1/databases/${dbId}/items/${cA.id}`, {
      method: 'PATCH',
      token: memberToken,
      body: '{"rowVersion":1,"customValues":{"__proto__":[]}}'
    });
    expect(protoPatch.status).toBe(422);
    expect(protoPatch.json.errorCode).toBe('UNKNOWN_CUSTOM_PROPERTY');

    // Move cD using stale bounds beforeItemId=cA, afterItemId=cB even though cM is between them
    const bothBoundMove = await api(`/api/v1/items/${cD.id}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ statusKey: 'todo', beforeItemId: cA.id, afterItemId: cB.id })
    });
    expect(bothBoundMove.status).toBe(200);
    const cDNewPos = (bothBoundMove.json.item as { position: string }).position;
    expect(compareFractionalKeys(cA.position, cDNewPos)).toBeLessThan(0);
    expect(compareFractionalKeys(cDNewPos, cM.position)).toBeLessThan(0);
    expect(compareFractionalKeys(cM.position, cB.position)).toBeLessThan(0);

    const activePositions = await conn.db
      .select({ position: databaseItems.position })
      .from(databaseItems)
      .where(and(eq(databaseItems.databaseId, dbId), eq(databaseItems.statusKey, 'todo'), isNull(databaseItems.deletedAt)));
    expect(new Set(activePositions.map((r) => r.position)).size).toBe(4);

    // 3. MVCC Serialization: concurrent PATCH /properties (remove 'review') vs POST /items (statusKey: 'review')
    for (let round = 0; round < 5; round++) {
      const mvccDb = await api('/api/v1/databases', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ spaceId: seed.spaceId, name: `MVCC DB ${round}` })
      });
      const mvccDbId = (mvccDb.json.database as { id: string }).id;
      const mvccStatusProp = (mvccDb.json.properties as Array<{ id: string; key: string }>).find((p) => p.key === 'status')!;

      const [patchOptRes, createReviewRes] = await Promise.all([
        api(`/api/v1/databases/${mvccDbId}/properties/${mvccStatusProp.id}`, {
          method: 'PATCH',
          token: adminToken,
          body: JSON.stringify({
            configJson: {
              options: [
                { key: 'todo', label: 'Todo', color: 'slate' },
                { key: 'done', label: 'Done', color: 'emerald' }
              ]
            }
          })
        }),
        api(`/api/v1/databases/${mvccDbId}/items`, {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ title: `Review Race ${round}`, statusKey: 'review' })
        })
      ]);

      expect([200, 409]).toContain(patchOptRes.status);
      expect([201, 422]).toContain(createReviewRes.status);
      // Either PATCH won (200) -> POST rejected (422), OR POST won (201) -> PATCH rejected (409 OPTION_IN_USE)
      expect(patchOptRes.status === 200 && createReviewRes.status === 201).toBe(false);
      if (patchOptRes.status === 409) {
        expect(patchOptRes.json.errorCode).toBe('OPTION_IN_USE');
      }
      if (createReviewRes.status === 422) {
        expect(createReviewRes.json.errorCode).toBe('INVALID_STATUS_KEY');
      }
    }

    // 4. limit=200 / offset pagination edge case (> 200 items)
    const bigDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Big Pagination DB' })
    });
    const bigDbId = (bigDbRes.json.database as { id: string }).id;
    const bulkPositions = generateNKeysBetween(null, null, 200);
    const bulkPages = await conn.db
      .insert(pages)
      .values(
        bulkPositions.map((pos, idx) => ({
          workspaceId: seed.workspaceId,
          spaceId: seed.spaceId,
          title: `Bulk ${idx + 1}`,
          icon: 'check-square',
          position: pos,
          contentJson: { type: 'doc', content: [{ type: 'paragraph' }] },
          plainText: '',
          createdById: seed.memberUserId,
          updatedById: seed.memberUserId
        }))
      )
      .returning({ id: pages.id });
    await conn.db.insert(databaseItems).values(
      bulkPages.map((pg, idx) => ({
        databaseId: bigDbId,
        pageId: pg.id,
        statusKey: 'todo',
        priorityKey: 'medium',
        position: bulkPositions[idx]!
      }))
    );
    for (const extra of [201, 202]) {
      const r = await api(`/api/v1/databases/${bigDbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: `Bulk ${extra}`, statusKey: 'todo' })
      });
      expect(r.status).toBe(201);
    }

    const bigPage1 = await api(`/api/v1/databases/${bigDbId}?limit=200`, { token: viewerToken });
    expect(bigPage1.status).toBe(200);
    expect(bigPage1.json.total).toBe(202);
    expect((bigPage1.json.items as unknown[]).length).toBe(200);
    expect(bigPage1.json.hasMore).toBe(true);
    expect(typeof bigPage1.json.nextCursor).toBe('string');

    const bigPage2Cursor = await api(
      `/api/v1/databases/${bigDbId}?limit=200&cursor=${encodeURIComponent(bigPage1.json.nextCursor as string)}`,
      { token: viewerToken }
    );
    expect(bigPage2Cursor.status).toBe(200);
    expect((bigPage2Cursor.json.items as unknown[]).length).toBe(2);
    expect(bigPage2Cursor.json.hasMore).toBe(false);

    const bigPage2Offset = await api(`/api/v1/databases/${bigDbId}?limit=200&offset=200`, { token: viewerToken });
    expect(bigPage2Offset.status).toBe(200);
    expect(bigPage2Offset.json.offset).toBe(200);
    expect((bigPage2Offset.json.items as Array<{ id: string }>).map((i) => i.id)).toEqual(
      (bigPage2Cursor.json.items as Array<{ id: string }>).map((i) => i.id)
    );

    // 5. Cross-module Agent concurrency: 1E-DEADLOCK, 1A-TOCTOU, 1C-AGENT-ORPHAN
    const keyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'M3 Concurrency Agent', scopes: ['tasks:read', 'tasks:write'] })
    });
    expect(keyRes.status).toBe(201);
    const agentKey = keyRes.json.plainKey as string;

    // 5a. 1E-DEADLOCK: DELETE /databases/:id vs concurrent PATCH /agent/tasks/:taskId -> zero 500s
    for (let round = 0; round < 6; round++) {
      const dRes = await api('/api/v1/databases', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ spaceId: seed.spaceId, name: `Deadlock Check DB ${round}` })
      });
      const dId = (dRes.json.database as { id: string }).id;
      const tRes = await api(`/api/v1/databases/${dId}/items`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ title: `Deadlock Task ${round}` })
      });
      const tId = (tRes.json.item as { id: string }).id;

      const race = await Promise.all([
        api(`/api/v1/databases/${dId}`, { method: 'DELETE', token: adminToken }),
        ...Array.from({ length: 4 }, (_, k) =>
          api(`/api/v1/agent/tasks/${tId}`, {
            method: 'PATCH',
            headers: { 'X-API-Key': agentKey },
            body: JSON.stringify({ statusKey: k % 2 === 0 ? 'in_progress' : 'done' })
          })
        )
      ]);
      for (const r of race) {
        expect(r.status).not.toBe(500);
        expect([200, 404]).toContain(r.status);
      }
    }

    // 5b. 1A-TOCTOU & 1C-AGENT-ORPHAN: POST /agent/tasks vs POST /pages/:hostPageId/move and DELETE /databases/:id
    const secondSpaceRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Agent Move Target Space', isPrivate: true })
    });
    expect(secondSpaceRes.status).toBe(201);
    const secondSpaceId = (secondSpaceRes.json.space as { id: string }).id;

    for (let round = 0; round < 6; round++) {
      const hostRes = await api('/api/v1/pages', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ spaceId: seed.spaceId, title: `Host Move ${round}` })
      });
      const hostId = (hostRes.json.page as { id: string }).id;
      const dRes = await api('/api/v1/databases', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ spaceId: seed.spaceId, hostPageId: hostId, name: `TOCTOU DB ${round}` })
      });
      const dId = (dRes.json.database as { id: string }).id;

      const moveRace = await Promise.all([
        api(`/api/v1/pages/${hostId}/move`, {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({ spaceId: secondSpaceId, parentPageId: null })
        }),
        ...Array.from({ length: 4 }, (_, k) =>
          api('/api/v1/agent/tasks', {
            method: 'POST',
            headers: { 'X-API-Key': agentKey },
            body: JSON.stringify({ databaseId: dId, title: `Agent Race ${round}-${k}` })
          })
        )
      ]);
      for (const r of moveRace) {
        expect(r.status).not.toBe(500);
      }

      const mismatchRes = await conn.pool.query(
        `SELECT count(*)::int AS cnt
         FROM database_items di
         INNER JOIN task_databases td ON td.id = di.database_id
         INNER JOIN pages p ON p.id = di.page_id
         WHERE di.database_id = $1 AND p.space_id <> td.space_id`,
        [dId]
      );
      expect((mismatchRes.rows[0] as { cnt: number }).cnt).toBe(0);

      // Now race DELETE /databases/:id vs POST /agent/tasks -> zero active orphans in deleted DB
      const delRace = await Promise.all([
        api(`/api/v1/databases/${dId}`, { method: 'DELETE', token: adminToken }),
        ...Array.from({ length: 4 }, (_, k) =>
          api('/api/v1/agent/tasks', {
            method: 'POST',
            headers: { 'X-API-Key': agentKey },
            body: JSON.stringify({ databaseId: dId, title: `Orphan Race ${round}-${k}` })
          })
        )
      ]);
      for (const r of delRace) {
        expect(r.status).not.toBe(500);
        expect([200, 201, 404]).toContain(r.status);
      }

      const orphanRes = await conn.pool.query(
        `SELECT count(*)::int AS cnt
         FROM database_items di
         INNER JOIN task_databases td ON td.id = di.database_id
         WHERE di.database_id = $1 AND td.deleted_at IS NOT NULL AND di.deleted_at IS NULL`,
        [dId]
      );
      expect((orphanRes.rows[0] as { cnt: number }).cnt).toBe(0);
    }

    // Keep unused statusProp variable referenced cleanly if needed
    expect(statusProp.key).toBe('status');
  });

  it('prevents DELETE-SPACE-DEADLOCK under 20 rounds of concurrent writers, rejects year-0000 dueDate (422), rejects limit=0 (400), and walks priority cursor', async () => {
    // 1. Agent key with tasks:read + tasks:write
    const keyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'M3 Iter3 Regression Agent', scopes: ['tasks:read', 'tasks:write'] })
    });
    expect(keyRes.status).toBe(201);
    const agentKey = keyRes.json.plainKey as string;

    // 2. Top-level dueDate year 0000 -> 422 VALIDATION_ERROR on all 4 task write endpoints (and custom date on PATCH)
    const valDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'DueDate & Priority Pagination DB' })
    });
    expect(valDbRes.status).toBe(201);
    const valDbId = (valDbRes.json.database as { id: string }).id;

    const customDateProp = await api(`/api/v1/databases/${valDbId}/properties`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ key: 'eta_date', name: 'ETA Date', type: 'date' })
    });
    expect(customDateProp.status).toBe(201);

    const baseTaskRes = await api(`/api/v1/databases/${valDbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'Baseline Task', priorityKey: 'medium' })
    });
    expect(baseTaskRes.status).toBe(201);
    const baseTaskId = (baseTaskRes.json.item as { id: string }).id;

    const [postZero1, postZero2, patchZero1, patchZero2, agentPostZero, agentPatchZero, patchCustomDateZero] =
      await Promise.all([
        api(`/api/v1/databases/${valDbId}/items`, {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ title: 'Zero Year 1', dueDate: '0000-01-01T00:00:00Z' })
        }),
        api(`/api/v1/databases/${valDbId}/items`, {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ title: 'Zero Year 2', dueDate: '0000-12-31T23:59:59Z' })
        }),
        api(`/api/v1/databases/${valDbId}/items/${baseTaskId}`, {
          method: 'PATCH',
          token: memberToken,
          body: JSON.stringify({ rowVersion: 1, dueDate: '0000-01-01T00:00:00Z' })
        }),
        api(`/api/v1/databases/${valDbId}/items/${baseTaskId}`, {
          method: 'PATCH',
          token: memberToken,
          body: JSON.stringify({ rowVersion: 1, dueDate: '0000-12-31T23:59:59Z' })
        }),
        api('/api/v1/agent/tasks', {
          method: 'POST',
          headers: { 'X-API-Key': agentKey },
          body: JSON.stringify({ databaseId: valDbId, title: 'Agent Zero', dueDate: '0000-01-01T00:00:00Z' })
        }),
        api(`/api/v1/agent/tasks/${baseTaskId}`, {
          method: 'PATCH',
          headers: { 'X-API-Key': agentKey },
          body: JSON.stringify({ dueDate: '0000-12-31T23:59:59Z' })
        }),
        api(`/api/v1/databases/${valDbId}/items/${baseTaskId}`, {
          method: 'PATCH',
          token: memberToken,
          body: JSON.stringify({ rowVersion: 1, customValues: { eta_date: '0000-01-01' } })
        })
      ]);

    expect(postZero1.status).toBe(422);
    expect(postZero1.json.errorCode).toBe('VALIDATION_ERROR');
    expect(postZero2.status).toBe(422);
    expect(postZero2.json.errorCode).toBe('VALIDATION_ERROR');
    expect(patchZero1.status).toBe(422);
    expect(patchZero1.json.errorCode).toBe('VALIDATION_ERROR');
    expect(patchZero2.status).toBe(422);
    expect(patchZero2.json.errorCode).toBe('VALIDATION_ERROR');
    expect(agentPostZero.status).toBe(422);
    expect(agentPostZero.json.errorCode).toBe('VALIDATION_ERROR');
    expect(agentPatchZero.status).toBe(422);
    expect(agentPatchZero.json.errorCode).toBe('VALIDATION_ERROR');
    expect(patchCustomDateZero.status).toBe(422);
    expect(patchCustomDateZero.json.errorCode).toBe('INVALID_CUSTOM_VALUE');

    // Valid UTC year boundaries (0001 and 9999) succeed
    const validMinYear = await api(`/api/v1/databases/${valDbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'Min Year', priorityKey: 'low', dueDate: '0001-01-01T00:00:00Z' })
    });
    expect(validMinYear.status).toBe(201);

    const validMaxYear = await api('/api/v1/agent/tasks', {
      method: 'POST',
      headers: { 'X-API-Key': agentKey },
      body: JSON.stringify({
        databaseId: valDbId,
        title: 'Max Year',
        priorityKey: 'urgent',
        dueDate: '9999-12-31T23:59:59Z'
      })
    });
    expect(validMaxYear.status).toBe(201);

    // 3. limit=0 -> 400 INVALID_PAGINATION
    const limitZeroRes = await api(`/api/v1/databases/${valDbId}?limit=0`, { token: viewerToken });
    expect(limitZeroRes.status).toBe(400);
    expect(limitZeroRes.json.errorCode).toBe('INVALID_PAGINATION');

    // 4. sortBy=priority cursor pagination walk (asc & desc, limit=1)
    const prioExtra = await api(`/api/v1/databases/${valDbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'Prio High', priorityKey: 'high' })
    });
    expect(prioExtra.status).toBe(201);

    async function walkPriorityCursor(sortDir: 'asc' | 'desc'): Promise<string[]> {
      const ids: string[] = [];
      let cursor: string | null = null;
      let steps = 0;
      while (steps < 10) {
        steps += 1;
        const url = cursor
          ? `/api/v1/databases/${valDbId}?sortBy=priority&sortDir=${sortDir}&limit=1&cursor=${encodeURIComponent(cursor)}`
          : `/api/v1/databases/${valDbId}?sortBy=priority&sortDir=${sortDir}&limit=1`;
        const res = await api(url, { token: viewerToken });
        expect(res.status).toBe(200);
        for (const item of res.json.items as Array<{ id: string }>) {
          ids.push(item.id);
        }
        if (!res.json.hasMore) {
          expect(res.json.nextCursor).toBeNull();
          break;
        }
        cursor = res.json.nextCursor as string;
      }
      expect(steps).toBeLessThan(10);
      return ids;
    }

    const prioAsc = await walkPriorityCursor('asc');
    const prioDesc = await walkPriorityCursor('desc');
    expect(prioAsc).toHaveLength(4);
    expect(new Set(prioAsc).size).toBe(4);
    expect(prioDesc).toEqual([...prioAsc].reverse());

    // 5. DELETE-SPACE-DEADLOCK: 20 rounds of concurrent DELETE /spaces/:spaceId vs POST /items, POST /items/:id/move, POST /agent/tasks
    for (let round = 0; round < 20; round++) {
      const spRes = await api('/api/v1/spaces', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ name: `Deadlock Space ${round}` })
      });
      expect(spRes.status).toBe(201);
      const spId = (spRes.json.space as { id: string }).id;

      const dbRes = await api('/api/v1/databases', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ spaceId: spId, name: `Deadlock DB ${round}` })
      });
      expect(dbRes.status).toBe(201);
      const dId = (dbRes.json.database as { id: string }).id;

      const seedItems: string[] = [];
      for (let k = 0; k < 3; k++) {
        const t = await api(`/api/v1/databases/${dId}/items`, {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({ title: `Seed Move ${round}-${k}`, statusKey: 'todo' })
        });
        expect(t.status).toBe(201);
        seedItems.push((t.json.item as { id: string }).id);
      }

      const race = await Promise.all([
        api(`/api/v1/spaces/${spId}`, { method: 'DELETE', token: adminToken }),
        ...Array.from({ length: 3 }, (_, k) =>
          api(`/api/v1/databases/${dId}/items`, {
            method: 'POST',
            token: adminToken,
            body: JSON.stringify({ title: `Concurrent Item ${round}-${k}`, statusKey: 'todo' })
          })
        ),
        ...seedItems.map((itId) =>
          api(`/api/v1/items/${itId}/move`, {
            method: 'POST',
            token: adminToken,
            body: JSON.stringify({ statusKey: 'in_progress' })
          })
        ),
        ...Array.from({ length: 2 }, (_, k) =>
          api('/api/v1/agent/tasks', {
            method: 'POST',
            headers: { 'X-API-Key': agentKey },
            body: JSON.stringify({ databaseId: dId, title: `Agent Race ${round}-${k}` })
          })
        )
      ]);

      expect(race[0]!.status).toBe(200);
      for (const r of race) {
        expect(r.status).not.toBe(500);
        expect([200, 201, 404]).toContain(r.status);
      }

      const [leftoverItems, leftoverPages, leftoverDbs] = await Promise.all([
        conn.pool.query('SELECT count(*)::int AS cnt FROM database_items WHERE database_id = $1', [dId]),
        conn.pool.query('SELECT count(*)::int AS cnt FROM pages WHERE space_id = $1', [spId]),
        conn.pool.query('SELECT count(*)::int AS cnt FROM task_databases WHERE space_id = $1', [spId])
      ]);
      expect((leftoverItems.rows[0] as { cnt: number }).cnt).toBe(0);
      expect((leftoverPages.rows[0] as { cnt: number }).cnt).toBe(0);
      expect((leftoverDbs.rows[0] as { cnt: number }).cnt).toBe(0);
    }
  });

  it('Block A: prevents DELETE-TASK-PAGE-DEADLOCK across 20 rounds each of concurrent item writers & deletes while preserving lock/privacy guards', async () => {
    const keyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'M3 Iter4 Block A Agent', scopes: ['tasks:read', 'tasks:write'] })
    });
    expect(keyRes.status).toBe(201);
    const agentKey = keyRes.json.plainKey as string;

    const dbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Task Page Deadlock Regression DB' })
    });
    expect(dbRes.status).toBe(201);
    const deadlockDbId = (dbRes.json.database as { id: string }).id;

    // Verify lock guard (403 PAGE_LOCKED) and private space guard (403 SPACE_FORBIDDEN) on DELETE /pages/:taskPageId
    const lockedTaskRes = await api(`/api/v1/databases/${deadlockDbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'Locked Task Page' })
    });
    expect(lockedTaskRes.status).toBe(201);
    const lockedTaskPageId = (lockedTaskRes.json.item as { pageId: string }).pageId;
    expect(
      (
        await api(`/api/v1/pages/${lockedTaskPageId}/lock`, {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({ isLocked: true })
        })
      ).status
    ).toBe(200);
    const deleteLockedTask = await api(`/api/v1/pages/${lockedTaskPageId}`, { method: 'DELETE', token: memberToken });
    expect(deleteLockedTask.status).toBe(403);
    expect(deleteLockedTask.json.errorCode).toBe('PAGE_LOCKED');

    const privSpaceRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Private Deadlock Guard Space', isPrivate: true })
    });
    expect(privSpaceRes.status).toBe(201);
    const privSpaceId = (privSpaceRes.json.space as { id: string }).id;
    const privDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: privSpaceId, name: 'Priv DB' })
    });
    expect(privDbRes.status).toBe(201);
    const privDbId = (privDbRes.json.database as { id: string }).id;
    const privItemRes = await api(`/api/v1/databases/${privDbId}/items`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ title: 'Priv Task' })
    });
    expect(privItemRes.status).toBe(201);
    const privTaskPageId = (privItemRes.json.item as { pageId: string }).pageId;
    const forbiddenDel = await api(`/api/v1/pages/${privTaskPageId}`, { method: 'DELETE', token: memberToken });
    expect(forbiddenDel.status).toBe(403);
    expect(forbiddenDel.json.errorCode).toBe('SPACE_FORBIDDEN');

    // Matrix A1: 20 rounds of DELETE /pages/:taskPageId vs PATCH /items, POST /items/:id/move, PATCH /agent/tasks/:id
    for (let round = 0; round < 20; round++) {
      const itemRes = await api(`/api/v1/databases/${deadlockDbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: `A1 Task ${round}`, statusKey: 'todo' })
      });
      expect(itemRes.status).toBe(201);
      const itemId = (itemRes.json.item as { id: string }).id;
      const taskPageId = (itemRes.json.item as { pageId: string }).pageId;

      const [delRes, patchRes, moveRes, agentRes] = await Promise.all([
        api(`/api/v1/pages/${taskPageId}`, { method: 'DELETE', token: memberToken }),
        api(`/api/v1/databases/${deadlockDbId}/items/${itemId}`, {
          method: 'PATCH',
          token: memberToken,
          body: JSON.stringify({ rowVersion: 1, title: `Patch Race ${round}`, priorityKey: 'high' })
        }),
        api(`/api/v1/items/${itemId}/move`, {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ statusKey: 'in_progress' })
        }),
        api(`/api/v1/agent/tasks/${itemId}`, {
          method: 'PATCH',
          headers: { 'X-API-Key': agentKey },
          body: JSON.stringify({ statusKey: 'done' })
        })
      ]);

      expect(delRes.status).toBe(200);
      expect([200, 404, 409]).toContain(patchRes.status);
      expect([200, 404]).toContain(moveRes.status);
      expect([200, 404]).toContain(agentRes.status);
      for (const r of [delRes, patchRes, moveRes, agentRes]) {
        expect(r.status).not.toBe(500);
        expect(r.json.errorCode).not.toBe('INTERNAL_SERVER_ERROR');
      }

      const [pageRows, itemRows] = await Promise.all([
        conn.db.select({ deletedAt: pages.deletedAt }).from(pages).where(eq(pages.id, taskPageId)),
        conn.db.select({ deletedAt: databaseItems.deletedAt }).from(databaseItems).where(eq(databaseItems.id, itemId))
      ]);
      expect(pageRows[0]?.deletedAt).not.toBeNull();
      expect(itemRows[0]?.deletedAt).not.toBeNull();
      expect(pageRows[0]!.deletedAt!.getTime()).toBe(itemRows[0]!.deletedAt!.getTime());
    }

    // Matrix A2: 20 rounds of DELETE /pages/:taskPageId vs DELETE /databases/:dbId/items/:itemId
    for (let round = 0; round < 20; round++) {
      const itemRes = await api(`/api/v1/databases/${deadlockDbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: `A2 Task ${round}`, statusKey: 'todo' })
      });
      expect(itemRes.status).toBe(201);
      const itemId = (itemRes.json.item as { id: string }).id;
      const taskPageId = (itemRes.json.item as { pageId: string }).pageId;

      const responses = await Promise.all([
        api(`/api/v1/pages/${taskPageId}`, { method: 'DELETE', token: memberToken }),
        api(`/api/v1/databases/${deadlockDbId}/items/${itemId}`, { method: 'DELETE', token: memberToken })
      ]);

      for (const r of responses) {
        expect(r.status).not.toBe(500);
      }
      expect(responses.filter((r) => r.status === 200)).toHaveLength(1);
      expect(responses.filter((r) => r.status === 404)).toHaveLength(1);

      const [pageRows, itemRows] = await Promise.all([
        conn.db.select({ deletedAt: pages.deletedAt }).from(pages).where(eq(pages.id, taskPageId)),
        conn.db.select({ deletedAt: databaseItems.deletedAt }).from(databaseItems).where(eq(databaseItems.id, itemId))
      ]);
      expect(pageRows[0]?.deletedAt).not.toBeNull();
      expect(itemRows[0]?.deletedAt).not.toBeNull();
      expect(pageRows[0]!.deletedAt!.getTime()).toBe(itemRows[0]!.deletedAt!.getTime());
    }
  });

  it('Block B: prevents deadlocks & dangling FK rows when racing DELETE /pages/:id/permanent and DELETE /trash against restore & task writers (20 rounds)', async () => {
    const keyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'M3 Iter4 Block B Agent', scopes: ['tasks:read', 'tasks:write'] })
    });
    expect(keyRes.status).toBe(201);
    const agentKey = keyRes.json.plainKey as string;

    const spaceRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Trash Race Space' })
    });
    expect(spaceRes.status).toBe(201);
    const trashRaceSpaceId = (spaceRes.json.space as { id: string }).id;

    const dbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: trashRaceSpaceId, name: 'Trash Race DB' })
    });
    expect(dbRes.status).toBe(201);
    const trashDbId = (dbRes.json.database as { id: string }).id;

    const propRes = await api(`/api/v1/databases/${trashDbId}/properties`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ key: 'note_prop', name: 'Note', type: 'text' })
    });
    expect(propRes.status).toBe(201);

    // Matrix B1: 20 rounds of permanent delete + empty trash vs restore + item writers on task item with customValues + comment
    for (let round = 0; round < 20; round++) {
      const itemRes = await api(`/api/v1/databases/${trashDbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({
          title: `Trash Race Task ${round}`,
          statusKey: 'todo',
          customValues: { note_prop: 'keep-no-dangle' }
        })
      });
      expect(itemRes.status).toBe(201);
      const itemId = (itemRes.json.item as { id: string }).id;
      const taskPageId = (itemRes.json.item as { pageId: string }).pageId;

      const commentRes = await api(`/api/v1/pages/${taskPageId}/comments`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ body: `Comment ${round}` })
      });
      expect(commentRes.status).toBe(201);

      expect((await api(`/api/v1/pages/${taskPageId}`, { method: 'DELETE', token: adminToken })).status).toBe(200);

      // Extra trashed standalone page so DELETE /trash always performs multi-row work
      const extraPageRes = await api('/api/v1/pages', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ spaceId: trashRaceSpaceId, title: `Extra Trash ${round}` })
      });
      expect(extraPageRes.status).toBe(201);
      const extraPageId = (extraPageRes.json.page as { id: string }).id;
      expect((await api(`/api/v1/pages/${extraPageId}`, { method: 'DELETE', token: adminToken })).status).toBe(200);

      const [permRes, emptyRes, restoreRes, patchRes, moveRes, agentRes] = await Promise.all([
        api(`/api/v1/pages/${taskPageId}/permanent`, { method: 'DELETE', token: adminToken }),
        api(`/api/v1/trash?spaceId=${trashRaceSpaceId}`, { method: 'DELETE', token: adminToken }),
        api(`/api/v1/pages/${taskPageId}/restore`, { method: 'POST', token: adminToken }),
        api(`/api/v1/databases/${trashDbId}/items/${itemId}`, {
          method: 'PATCH',
          token: memberToken,
          body: JSON.stringify({ rowVersion: 1, title: `After Restore ${round}` })
        }),
        api(`/api/v1/items/${itemId}/move`, {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ statusKey: 'in_progress' })
        }),
        api(`/api/v1/agent/tasks/${itemId}`, {
          method: 'PATCH',
          headers: { 'X-API-Key': agentKey },
          body: JSON.stringify({ statusKey: 'done' })
        })
      ]);

      expect([200, 404]).toContain(permRes.status);
      expect(emptyRes.status).toBe(200);
      expect([200, 404]).toContain(restoreRes.status);
      expect([200, 404, 409]).toContain(patchRes.status);
      expect([200, 404]).toContain(moveRes.status);
      expect([200, 404]).toContain(agentRes.status);
      for (const r of [permRes, emptyRes, restoreRes, patchRes, moveRes, agentRes]) {
        expect(r.status).not.toBe(500);
      }

      const [dangleItems, dangleValues, dangleComments, pageRow, itemRow] = await Promise.all([
        conn.pool.query(
          'SELECT count(*)::int AS cnt FROM database_items di LEFT JOIN pages p ON p.id = di.page_id WHERE di.id = $1 AND p.id IS NULL',
          [itemId]
        ),
        conn.pool.query(
          'SELECT count(*)::int AS cnt FROM database_item_values div LEFT JOIN database_items di ON di.id = div.item_id WHERE div.item_id = $1 AND di.id IS NULL',
          [itemId]
        ),
        conn.pool.query(
          'SELECT count(*)::int AS cnt FROM comments c LEFT JOIN pages p ON p.id = c.page_id WHERE c.page_id = $1 AND p.id IS NULL',
          [taskPageId]
        ),
        conn.db.select({ deletedAt: pages.deletedAt }).from(pages).where(eq(pages.id, taskPageId)),
        conn.db.select({ deletedAt: databaseItems.deletedAt }).from(databaseItems).where(eq(databaseItems.id, itemId))
      ]);

      expect((dangleItems.rows[0] as { cnt: number }).cnt).toBe(0);
      expect((dangleValues.rows[0] as { cnt: number }).cnt).toBe(0);
      expect((dangleComments.rows[0] as { cnt: number }).cnt).toBe(0);
      expect(pageRow.length).toBe(itemRow.length);
      if (pageRow.length === 1) {
        expect(pageRow[0]!.deletedAt).toBeNull();
        expect(itemRow[0]!.deletedAt).toBeNull();
      }
    }

    // Matrix B2: 20 rounds of parent -> child -> grandchild trashed subtree permanent vs trash vs restore
    for (let round = 0; round < 20; round++) {
      const pParentRes = await api('/api/v1/pages', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ spaceId: trashRaceSpaceId, title: `Parent ${round}` })
      });
      const pParent = (pParentRes.json.page as { id: string }).id;
      const pChildRes = await api('/api/v1/pages', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ spaceId: trashRaceSpaceId, parentPageId: pParent, title: `Child ${round}` })
      });
      const pChild = (pChildRes.json.page as { id: string }).id;
      const pGrandRes = await api('/api/v1/pages', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ spaceId: trashRaceSpaceId, parentPageId: pChild, title: `Grand ${round}` })
      });
      const pGrand = (pGrandRes.json.page as { id: string }).id;
      expect(pGrand).toBeTruthy();

      expect((await api(`/api/v1/pages/${pParent}`, { method: 'DELETE', token: adminToken })).status).toBe(200);

      const race = await Promise.all([
        api(`/api/v1/pages/${pParent}/permanent`, { method: 'DELETE', token: adminToken }),
        api(`/api/v1/pages/${pChild}/permanent`, { method: 'DELETE', token: adminToken }),
        api(`/api/v1/trash?spaceId=${trashRaceSpaceId}`, { method: 'DELETE', token: adminToken }),
        api(`/api/v1/pages/${pChild}/restore`, { method: 'POST', token: adminToken })
      ]);

      for (const r of race) {
        expect(r.status).not.toBe(500);
        expect([200, 404]).toContain(r.status);
      }

      const dangleParents = await conn.pool.query(
        `SELECT count(*)::int AS cnt
         FROM pages c
         LEFT JOIN pages p ON p.id = c.parent_page_id
         WHERE c.space_id = $1 AND c.parent_page_id IS NOT NULL AND p.id IS NULL`,
        [trashRaceSpaceId]
      );
      expect((dangleParents.rows[0] as { cnt: number }).cnt).toBe(0);
    }
  });

  it('Block C: returns 409 CONCURRENT_MODIFICATION (never 500) when RetrySpaceLockError retries exhaust in all 3 loops', async () => {
    // C1: runDbTransactionWithSpaceRetry direct + mounted HTTP route
    let c1Attempts = 0;
    let c1Caught: unknown;
    try {
      await runDbTransactionWithSpaceRetry(conn.db, async () => {
        c1Attempts += 1;
        throw new RetrySpaceLockError();
      });
    } catch (err) {
      c1Caught = err;
    }
    expect(c1Attempts).toBe(4);
    expect(c1Caught).toBeInstanceOf(AppError);
    expect((c1Caught as AppError).status).toBe(409);
    expect((c1Caught as AppError).errorCode).toBe('CONCURRENT_MODIFICATION');

    const probeRouter = new Hono<AppEnv>();
    probeRouter.post('/probe-space-retry', async (c) => {
      await runDbTransactionWithSpaceRetry(conn.db, async () => {
        throw new RetrySpaceLockError();
      });
      return c.json({ ok: true });
    });
    const c1App = createApp(
      {
        config: { ...loadConfig(), databaseUrl: loadConfig().testDatabaseUrl },
        db: conn.db,
        pool: conn.pool,
        logger: createLogger(true),
        realtime
      },
      { extraV1Routers: [probeRouter] }
    );
    const c1HttpRes = await c1App.request('/api/v1/probe-space-retry', { method: 'POST' });
    expect(c1HttpRes.status).toBe(409);
    expect(c1HttpRes.headers.get('content-type')).toContain('application/problem+json');
    const c1HttpJson = (await c1HttpRes.json()) as Record<string, unknown>;
    expect(c1HttpJson.errorCode).toBe('CONCURRENT_MODIFICATION');

    // C2: runIdempotentAgentTx direct (4 attempts -> 409 CONCURRENT_MODIFICATION, 0 leaked idempotency records)
    const keyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'M3 Iter4 Block C Agent', scopes: ['tasks:write'] })
    });
    expect(keyRes.status).toBe(201);
    const apiKeyId = (keyRes.json.apiKey as { id: string }).id;
    const idemKey = 'retry-exhaust-agent-001';

    let c2Attempts = 0;
    let c2Caught: unknown;
    try {
      await runIdempotentAgentTx({
        db: conn.db,
        key: {
          apiKeyId,
          workspaceId: seed.workspaceId,
          createdById: seed.adminUserId,
          scopes: ['tasks:write']
        },
        idempotencyKey: idemKey,
        requestHash: 'a'.repeat(64),
        statusCode: 200,
        work: async () => {
          c2Attempts += 1;
          throw new RetrySpaceLockError();
        }
      });
    } catch (err) {
      c2Caught = err;
    }
    expect(c2Attempts).toBe(4);
    expect(c2Caught).toBeInstanceOf(AppError);
    expect((c2Caught as AppError).status).toBe(409);
    expect((c2Caught as AppError).errorCode).toBe('CONCURRENT_MODIFICATION');

    const leakedIdem = await conn.pool.query(
      'SELECT count(*)::int AS cnt FROM agent_idempotency_records WHERE idempotency_key = $1',
      [idemKey]
    );
    expect((leakedIdem.rows[0] as { cnt: number }).cnt).toBe(0);

    // C3: POST /api/v1/items/:itemId/move HTTP route exhaustion (5 attempts -> 409 CONCURRENT_MODIFICATION)
    const spaceARes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'C3 Space A' })
    });
    const spaceBRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'C3 Space B' })
    });
    expect(spaceARes.status).toBe(201);
    expect(spaceBRes.status).toBe(201);
    const spaceAId = (spaceARes.json.space as { id: string }).id;
    const spaceBId = (spaceBRes.json.space as { id: string }).id;

    const c3DbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: spaceAId, name: 'C3 Move Exhaust DB' })
    });
    expect(c3DbRes.status).toBe(201);
    const c3DbId = (c3DbRes.json.database as { id: string }).id;

    const c3ItemRes = await api(`/api/v1/databases/${c3DbId}/items`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ title: 'C3 Move Exhaust Task', statusKey: 'todo' })
    });
    expect(c3ItemRes.status).toBe(201);
    const c3ItemId = (c3ItemRes.json.item as { id: string }).id;

    let moveTxAttempts = 0;
    let currentFlipSpace = spaceAId;

    const dbProxy = new Proxy(conn.db, {
      get(target, prop, receiver) {
        if (prop === 'transaction') {
          return async (work: (tx: unknown) => Promise<unknown>) => {
            moveTxAttempts += 1;
            return target.transaction(async (realTx) => {
              let txSelectCount = 0;
              const proxiedTx = new Proxy(realTx, {
                get(txTarget, txProp, txReceiver) {
                  if (txProp === 'select') {
                    return (...selectArgs: unknown[]) => {
                      txSelectCount += 1;
                      const builder = (txTarget.select as (...a: unknown[]) => unknown)(...selectArgs);
                      if (txSelectCount !== 1) {
                        return builder;
                      }
                      const wrapBuilder = (b: object): object =>
                        new Proxy(b, {
                          get(bTarget, bProp) {
                            const orig = Reflect.get(bTarget, bProp, bTarget);
                            if (typeof orig !== 'function') return orig;
                            if (bProp === 'limit') {
                              return async (...limitArgs: unknown[]) => {
                                const rows = await orig.apply(bTarget, limitArgs);
                                currentFlipSpace = currentFlipSpace === spaceAId ? spaceBId : spaceAId;
                                await conn.pool.query(
                                  'UPDATE task_databases SET space_id = $1 WHERE id = $2',
                                  [currentFlipSpace, c3DbId]
                                );
                                return rows;
                              };
                            }
                            return (...args: unknown[]) => {
                              const next = orig.apply(bTarget, args);
                              return next && typeof next === 'object' ? wrapBuilder(next) : next;
                            };
                          }
                        });
                      return wrapBuilder(builder as object);
                    };
                  }
                  const val = Reflect.get(txTarget, txProp, txReceiver);
                  return typeof val === 'function' ? val.bind(txTarget) : val;
                }
              });
              return work(proxiedTx);
            });
          };
        }
        const val = Reflect.get(target, prop, receiver);
        return typeof val === 'function' ? val.bind(target) : val;
      }
    });

    const c3App = createApp({
      config: { ...loadConfig(), databaseUrl: loadConfig().testDatabaseUrl },
      db: dbProxy,
      pool: conn.pool,
      logger: createLogger(true),
      realtime
    });

    try {
      const c3Res = await c3App.request(`/api/v1/items/${c3ItemId}/move`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ statusKey: 'in_progress' })
      });
      expect(moveTxAttempts).toBe(5);
      expect(c3Res.status).toBe(409);
      const c3Json = (await c3Res.json()) as Record<string, unknown>;
      expect(c3Json.errorCode).toBe('CONCURRENT_MODIFICATION');
    } finally {
      await conn.pool.query('UPDATE task_databases SET space_id = $1 WHERE id = $2', [spaceAId, c3DbId]);
    }
  });
});
