import http, { type Server as HttpServer } from 'node:http';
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
import {
  comments,
  databaseItems,
  pages,
  taskDatabases,
  users,
  workspaceMembers,
  workspaces
} from '../src/db/schema.js';
import { seedDatabase, type SeedResult } from '../src/db/seed.js';
import { createLogger } from '../src/lib/logger.js';
import { hashPassword } from '../src/lib/password.js';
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
        // Ignore non-JSON frames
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

describe('P0 & P1 Backend Remediation & Security Regression Suite (Real PG16 + Live HTTP/WS)', () => {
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

  async function api(
    path: string,
    init?: RequestInit & { token?: string; apiKey?: string; idempotencyKey?: string; clientId?: string }
  ) {
    const headers = new Headers(init?.headers);
    if (init?.token) headers.set('Authorization', `Bearer ${init.token}`);
    if (init?.apiKey) headers.set('X-API-Key', init.apiKey);
    if (init?.idempotencyKey) headers.set('Idempotency-Key', init.idempotencyKey);
    if (init?.clientId) headers.set('X-Client-Id', init.clientId);
    if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

    const res = await fetch(`${baseUrl}${path}`, { ...init, headers });
    const text = await res.text();
    const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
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
  });

  afterAll(async () => {
    await realtime.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await conn.close();
  });

  it('Bug #1: eliminates fractional position collisions across PATCH item/agent status changes, subpage root restore, and auto-rebalances near 128-char limits', async () => {
    // Part A: Status change via PATCH /databases/:id/items/:itemId & PATCH /agent/tasks/:taskId avoids 'V' collisions
    const dbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Bug1 Position Board' })
    });
    expect(dbRes.status).toBe(201);
    const dbId = (dbRes.json.database as { id: string }).id;

    const todoTask = (
      await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: 'Task Todo Initial', statusKey: 'todo' })
      })
    ).json.item as { id: string; position: string; rowVersion: number };

    const inProgTask = (
      await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: 'Task InProgress Initial', statusKey: 'in_progress' })
      })
    ).json.item as { id: string; position: string; rowVersion: number };

    expect(todoTask.position).toBe('V');
    expect(inProgTask.position).toBe('V');

    // Change statusKey todo -> in_progress via PATCH /databases/:id/items/:itemId
    const patchedStatus = await api(`/api/v1/databases/${dbId}/items/${todoTask.id}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({ statusKey: 'in_progress', rowVersion: todoTask.rowVersion })
    });
    expect(patchedStatus.status).toBe(200);
    const posAfterPatch = (patchedStatus.json.item as { position: string }).position;
    expect(posAfterPatch).not.toBe(inProgTask.position);
    expect(compareFractionalKeys(inProgTask.position, posAfterPatch)).toBeLessThan(0);

    // Subsequent POST /items/:id/move must succeed cleanly with 200 (NO 400 INVALID_MOVE_BOUNDS)
    const moveRes = await api(`/api/v1/items/${todoTask.id}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ statusKey: 'in_progress', afterItemId: inProgTask.id })
    });
    expect(moveRes.status).toBe(200);
    const movedPos = (moveRes.json.item as { position: string }).position;
    expect(compareFractionalKeys(movedPos, inProgTask.position)).toBeLessThan(0);

    // Same collision-free guarantee via PATCH /agent/tasks/:taskId
    const keyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Bug1 Agent Key', scopes: ['tasks:read', 'tasks:write'] })
    });
    expect(keyRes.status).toBe(201);
    const agentKey = keyRes.json.plainKey as string;

    const reviewTask = (
      await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: 'Task Review Initial', statusKey: 'review' })
      })
    ).json.item as { id: string; position: string };
    const doneTask = (
      await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: 'Task Done Initial', statusKey: 'done' })
      })
    ).json.item as { id: string; position: string };
    expect(reviewTask.position).toBe('V');
    expect(doneTask.position).toBe('V');

    const agentPatch = await api(`/api/v1/agent/tasks/${reviewTask.id}`, {
      method: 'PATCH',
      apiKey: agentKey,
      body: JSON.stringify({ statusKey: 'done' })
    });
    expect(agentPatch.status).toBe(200);
    const agentMovedPos = (agentPatch.json.task as { position: string }).position;
    expect(agentMovedPos).not.toBe(doneTask.position);
    expect(compareFractionalKeys(doneTask.position, agentMovedPos)).toBeLessThan(0);

    const moveAfterAgent = await api(`/api/v1/items/${reviewTask.id}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ statusKey: 'done', afterItemId: doneTask.id })
    });
    expect(moveAfterAgent.status).toBe(200);
    expect(compareFractionalKeys((moveAfterAgent.json.item as { position: string }).position, doneTask.position)).toBeLessThan(0);

    // Part B: Restoring a soft-deleted subpage to root avoids colliding with active root 'V'
    const restoreSpaceRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Bug1 Restore Space' })
    });
    expect(restoreSpaceRes.status).toBe(201);
    const restoreSpaceId = (restoreSpaceRes.json.space as { id: string }).id;

    const rootA = (
      await api('/api/v1/pages', {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ spaceId: restoreSpaceId, title: 'Root Alpha' })
      })
    ).json.page as { id: string; position: string };
    const parentB = (
      await api('/api/v1/pages', {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ spaceId: restoreSpaceId, title: 'Parent Beta' })
      })
    ).json.page as { id: string; position: string };
    const subpageC = (
      await api('/api/v1/pages', {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ spaceId: restoreSpaceId, parentPageId: parentB.id, title: 'Subpage Gamma' })
      })
    ).json.page as { id: string; position: string };

    expect(rootA.position).toBe('V');
    expect(subpageC.position).toBe('V');

    // Delete parentB (cascades soft-delete to subpageC), then restore subpageC to root
    expect((await api(`/api/v1/pages/${parentB.id}`, { method: 'DELETE', token: memberToken })).status).toBe(200);
    const restoredC = await api(`/api/v1/pages/${subpageC.id}/restore`, { method: 'POST', token: memberToken });
    expect(restoredC.status).toBe(200);
    const restoredPage = restoredC.json.page as { id: string; parentPageId: string | null; position: string };
    expect(restoredPage.parentPageId).toBeNull();
    expect(restoredPage.position).not.toBe(rootA.position);
    expect(compareFractionalKeys(rootA.position, restoredPage.position)).toBeLessThan(0);

    const reorderRestored = await api(`/api/v1/pages/${subpageC.id}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ parentPageId: null, afterPageId: rootA.id })
    });
    expect(reorderRestored.status).toBe(200);
    expect(compareFractionalKeys((reorderRestored.json.page as { position: string }).position, rootA.position)).toBeLessThan(0);

    // Part C: Auto-rebalance when siblings are near the 128-char VARCHAR limit (>= 120 chars)
    const b1 = (
      await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: 'Backlog Extreme 1', statusKey: 'backlog' })
      })
    ).json.item as { id: string };
    const b2 = (
      await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: 'Backlog Extreme 2', statusKey: 'backlog' })
      })
    ).json.item as { id: string };

    await conn.db.update(databaseItems).set({ position: 'z'.repeat(121) }).where(eq(databaseItems.id, b1.id));
    await conn.db.update(databaseItems).set({ position: 'z'.repeat(126) }).where(eq(databaseItems.id, b2.id));

    const b3Res = await api(`/api/v1/databases/${dbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'Backlog Extreme 3', statusKey: 'backlog' })
    });
    expect(b3Res.status).toBe(201);
    const b3 = b3Res.json.item as { id: string };

    const backlogRows = await api(`/api/v1/databases/${dbId}?status=backlog&sortBy=position&sortDir=asc`, {
      token: memberToken
    });
    expect(backlogRows.status).toBe(200);
    const orderedBacklog = backlogRows.json.items as Array<{ id: string; position: string }>;
    expect(orderedBacklog.map((i) => i.id)).toEqual([b1.id, b2.id, b3.id]);
    for (let i = 0; i < orderedBacklog.length; i++) {
      expect(orderedBacklog[i]!.position.length).toBeLessThan(32);
      if (i > 0) {
        expect(compareFractionalKeys(orderedBacklog[i - 1]!.position, orderedBacklog[i]!.position)).toBeLessThan(0);
      }
    }

    // Also test auto-rebalance on POST /pages when sibling page position is >= 120 chars
    const rebalSpace = (
      await api('/api/v1/spaces', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ name: 'Bug1 Page Rebalance Space' })
      })
    ).json.space as { id: string };

    const rp1 = (
      await api('/api/v1/pages', {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ spaceId: rebalSpace.id, title: 'Rebal Page 1' })
      })
    ).json.page as { id: string };
    const rp2 = (
      await api('/api/v1/pages', {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ spaceId: rebalSpace.id, title: 'Rebal Page 2' })
      })
    ).json.page as { id: string };

    await conn.db.update(pages).set({ position: 'z'.repeat(122) }).where(eq(pages.id, rp1.id));
    await conn.db.update(pages).set({ position: 'z'.repeat(127) }).where(eq(pages.id, rp2.id));

    const rp3Res = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: rebalSpace.id, title: 'Rebal Page 3' })
    });
    expect(rp3Res.status).toBe(201);
    const rp3 = rp3Res.json.page as { id: string };

    const treeAfterRebal = await api(`/api/v1/spaces/${rebalSpace.id}/tree`, { token: memberToken });
    expect(treeAfterRebal.status).toBe(200);
    const orderedPages = treeAfterRebal.json.pages as Array<{ id: string; position: string }>;
    expect(orderedPages.map((p) => p.id)).toEqual([rp1.id, rp2.id, rp3.id]);
    for (let i = 0; i < orderedPages.length; i++) {
      expect(orderedPages[i]!.position.length).toBeLessThan(32);
      if (i > 0) {
        expect(compareFractionalKeys(orderedPages[i - 1]!.position, orderedPages[i]!.position)).toBeLessThan(0);
      }
    }

    // Also test between-rebalance on POST /items/:id/move when neighbor keys approach 128 chars
    await conn.db.update(databaseItems).set({ position: `a${'z'.repeat(124)}` }).where(eq(databaseItems.id, b1.id));
    await conn.db.update(databaseItems).set({ position: 'b' }).where(eq(databaseItems.id, b2.id));
    const moveBetweenRebal = await api(`/api/v1/items/${b3.id}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ statusKey: 'backlog', beforeItemId: b1.id, afterItemId: b2.id })
    });
    expect(moveBetweenRebal.status).toBe(200);
    const rebalancedAfterMove = (
      await api(`/api/v1/databases/${dbId}?status=backlog&sortBy=position&sortDir=asc`, { token: memberToken })
    ).json.items as Array<{ id: string; position: string }>;
    expect(rebalancedAfterMove.map((i) => i.id)).toEqual([b1.id, b3.id, b2.id]);
    expect(compareFractionalKeys(rebalancedAfterMove[0]!.position, rebalancedAfterMove[1]!.position)).toBeLessThan(0);
    expect(compareFractionalKeys(rebalancedAfterMove[1]!.position, rebalancedAfterMove[2]!.position)).toBeLessThan(0);
  });

  it('Bug #2: supports Task Databases in Trash (GET /trash), restore with fresh positions, and admin-only permanent delete', async () => {
    const dbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Trash Lifecycle DB', description: 'Restore & purge test' })
    });
    expect(dbRes.status).toBe(201);
    const dbId = (dbRes.json.database as { id: string }).id;

    const t1 = (
      await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: 'Trash Task 1', statusKey: 'todo' })
      })
    ).json.item as { id: string; pageId: string };
    const t2 = (
      await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: 'Trash Task 2', statusKey: 'todo' })
      })
    ).json.item as { id: string; pageId: string };
    const t3 = (
      await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: 'Trash Task 3', statusKey: 'in_progress' })
      })
    ).json.item as { id: string; pageId: string };

    // Active DB cannot be permanently deleted (404 TRASH_ITEM_NOT_FOUND)
    const activePermDel = await api(`/api/v1/databases/${dbId}/permanent`, { method: 'DELETE', token: adminToken });
    expect(activePermDel.status).toBe(404);
    expect(activePermDel.json.errorCode).toBe('TRASH_ITEM_NOT_FOUND');

    // Soft-delete database -> appears in GET /trash databases[]
    const softDel = await api(`/api/v1/databases/${dbId}`, { method: 'DELETE', token: memberToken });
    expect(softDel.status).toBe(200);

    const trashRes = await api('/api/v1/trash', { token: memberToken });
    expect(trashRes.status).toBe(200);
    const trashedDbs = trashRes.json.databases as Array<{ id: string; name: string }>;
    expect(trashedDbs.some((d) => d.id === dbId && d.name === 'Trash Lifecycle DB')).toBe(true);

    // Restore database -> 200, restoredItemCount === 3, items active with distinct positions
    const restoreRes = await api(`/api/v1/databases/${dbId}/restore`, { method: 'POST', token: memberToken });
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.json.restoredItemCount).toBe(3);
    expect((restoreRes.json.database as { deletedAt: string | null }).deletedAt).toBeNull();

    const restoredDbView = await api(`/api/v1/databases/${dbId}`, { token: memberToken });
    expect(restoredDbView.status).toBe(200);
    const restoredItems = restoredDbView.json.items as Array<{ id: string; statusKey: string; position: string }>;
    expect(restoredItems).toHaveLength(3);
    const todoPositions = restoredItems.filter((i) => i.statusKey === 'todo').map((i) => i.position);
    expect(new Set(todoPositions).size).toBe(2);
    expect(compareFractionalKeys(todoPositions[0]!, todoPositions[1]!)).toBeLessThan(0);

    // Soft-delete again -> Member forbidden from permanent delete (403), Admin permanently deletes DB + backing pages
    expect((await api(`/api/v1/databases/${dbId}`, { method: 'DELETE', token: memberToken })).status).toBe(200);

    const memberPerm = await api(`/api/v1/databases/${dbId}/permanent`, { method: 'DELETE', token: memberToken });
    expect(memberPerm.status).toBe(403);
    expect(memberPerm.json.errorCode).toBe('FORBIDDEN');

    const adminPerm = await api(`/api/v1/databases/${dbId}/permanent`, { method: 'DELETE', token: adminToken });
    expect(adminPerm.status).toBe(200);
    expect(adminPerm.json.ok).toBe(true);

    // Verify PostgreSQL rows (DB, items, and backing pages) are permanently gone
    expect(await conn.db.select().from(taskDatabases).where(eq(taskDatabases.id, dbId))).toHaveLength(0);
    expect(await conn.db.select().from(databaseItems).where(eq(databaseItems.databaseId, dbId))).toHaveLength(0);
    for (const backingPageId of [t1.pageId, t2.pageId, t3.pageId]) {
      expect(await conn.db.select().from(pages).where(eq(pages.id, backingPageId))).toHaveLength(0);
    }
  });

  it('Bug #4: cascades root comment resolve/reopen to nested replies and keeps openCommentCount synchronized', async () => {
    const taskRes = await api(`/api/v1/databases/${seed.databaseId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'Bug4 Cascade Resolve Task' })
    });
    expect(taskRes.status).toBe(201);
    const task = taskRes.json.item as { id: string; pageId: string };

    const rootComment = (
      await api(`/api/v1/pages/${task.pageId}/comments`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ body: 'Root thread comment' })
      })
    ).json.comment as { id: string };

    const reply1 = (
      await api(`/api/v1/pages/${task.pageId}/comments`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ body: 'First level reply', parentCommentId: rootComment.id })
      })
    ).json.comment as { id: string };

    const reply2 = (
      await api(`/api/v1/pages/${task.pageId}/comments`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ body: 'Nested second level reply', parentCommentId: reply1.id })
      })
    ).json.comment as { id: string };

    const getOpenCount = async () => {
      const res = await api(`/api/v1/databases/${seed.databaseId}?limit=200`, { token: memberToken });
      const row = (res.json.items as Array<{ id: string; openCommentCount: number }>).find((i) => i.id === task.id);
      return row?.openCommentCount;
    };

    expect(await getOpenCount()).toBe(3);

    // Resolve root -> cascades to reply1 & reply2, openCommentCount drops to 0
    const resolveRoot = await api(`/api/v1/comments/${rootComment.id}/resolve`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({ isResolved: true })
    });
    expect(resolveRoot.status).toBe(200);
    expect((resolveRoot.json.comment as { isResolved: boolean }).isResolved).toBe(true);

    const dbCommentsResolved = await conn.db.select().from(comments).where(eq(comments.pageId, task.pageId));
    expect(dbCommentsResolved).toHaveLength(3);
    expect(dbCommentsResolved.every((c) => c.isResolved === true)).toBe(true);
    expect(await getOpenCount()).toBe(0);

    // Reopen root -> cascades reopen to reply1 & reply2, openCommentCount returns to 3
    const reopenRoot = await api(`/api/v1/comments/${rootComment.id}/resolve`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ isResolved: false })
    });
    expect(reopenRoot.status).toBe(200);

    const dbCommentsReopened = await conn.db.select().from(comments).where(eq(comments.pageId, task.pageId));
    expect(dbCommentsReopened.every((c) => c.isResolved === false)).toBe(true);
    expect(await getOpenCount()).toBe(3);

    // Resolving a leaf reply affects only that reply (root & parent stay open)
    expect(
      (
        await api(`/api/v1/comments/${reply2.id}/resolve`, {
          method: 'PATCH',
          token: memberToken,
          body: JSON.stringify({ isResolved: true })
        })
      ).status
    ).toBe(200);
    expect(await getOpenCount()).toBe(2);
  });

  it('Bug #5: defaults sortBy=updatedAt to desc, sorts priority by option order (+ cursor pagination), and validates view filters/sorts/groupByPropertyId with 422', async () => {
    const dbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Bug5 Sort & View Validation DB' })
    });
    expect(dbRes.status).toBe(201);
    const dbId = (dbRes.json.database as { id: string }).id;
    const props = dbRes.json.properties as Array<{ id: string; key: string; type: string }>;
    const dueDateProp = props.find((p) => p.key === 'due_date')!;
    const priorityProp = props.find((p) => p.key === 'priority')!;

    const createTask = async (title: string, priorityKey: string) => {
      const res = await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title, priorityKey })
      });
      expect(res.status).toBe(201);
      return res.json.item as { id: string; priorityKey: string };
    };

    const tUrgent = await createTask('Task Urgent', 'urgent');
    const tLow = await createTask('Task Low', 'low');
    const tHigh = await createTask('Task High', 'high');
    const tMedium = await createTask('Task Medium', 'medium');

    // Set deterministic distinct updatedAt timestamps (tLow newest, tUrgent oldest)
    await conn.db.update(databaseItems).set({ updatedAt: new Date('2026-01-01T10:00:00.000Z') }).where(eq(databaseItems.id, tUrgent.id));
    await conn.db.update(databaseItems).set({ updatedAt: new Date('2026-01-02T10:00:00.000Z') }).where(eq(databaseItems.id, tHigh.id));
    await conn.db.update(databaseItems).set({ updatedAt: new Date('2026-01-03T10:00:00.000Z') }).where(eq(databaseItems.id, tMedium.id));
    await conn.db.update(databaseItems).set({ updatedAt: new Date('2026-01-04T10:00:00.000Z') }).where(eq(databaseItems.id, tLow.id));

    // 1. sortBy=updatedAt WITHOUT sortDir defaults to desc (newest first)
    const defaultUpdatedRes = await api(`/api/v1/databases/${dbId}?sortBy=updatedAt`, { token: viewerToken });
    expect(defaultUpdatedRes.status).toBe(200);
    expect((defaultUpdatedRes.json.items as Array<{ id: string }>).map((i) => i.id)).toEqual([
      tLow.id,
      tMedium.id,
      tHigh.id,
      tUrgent.id
    ]);

    // 2. sortBy=priority&sortDir=asc follows option order (low -> medium -> high -> urgent), NOT alphabetical
    const prioAsc = await api(`/api/v1/databases/${dbId}?sortBy=priority&sortDir=asc`, { token: viewerToken });
    expect(prioAsc.status).toBe(200);
    expect((prioAsc.json.items as Array<{ priorityKey: string }>).map((i) => i.priorityKey)).toEqual([
      'low',
      'medium',
      'high',
      'urgent'
    ]);

    const prioDesc = await api(`/api/v1/databases/${dbId}?sortBy=priority&sortDir=desc`, { token: viewerToken });
    expect(prioDesc.status).toBe(200);
    expect((prioDesc.json.items as Array<{ priorityKey: string }>).map((i) => i.priorityKey)).toEqual([
      'urgent',
      'high',
      'medium',
      'low'
    ]);

    // Cursor pagination under semantic priority sort
    const prioPage1 = await api(`/api/v1/databases/${dbId}?sortBy=priority&sortDir=asc&limit=2`, { token: viewerToken });
    expect(prioPage1.status).toBe(200);
    expect((prioPage1.json.items as Array<{ priorityKey: string }>).map((i) => i.priorityKey)).toEqual(['low', 'medium']);
    expect(prioPage1.json.hasMore).toBe(true);
    const nextCursor = prioPage1.json.nextCursor as string;
    expect(typeof nextCursor).toBe('string');

    const prioPage2 = await api(
      `/api/v1/databases/${dbId}?sortBy=priority&sortDir=asc&limit=2&cursor=${encodeURIComponent(nextCursor)}`,
      { token: viewerToken }
    );
    expect(prioPage2.status).toBe(200);
    expect((prioPage2.json.items as Array<{ priorityKey: string }>).map((i) => i.priorityKey)).toEqual(['high', 'urgent']);
    expect(prioPage2.json.hasMore).toBe(false);

    // 3. POST /databases/:id/views rejects invalid propertyKey in filtersJson/sortsJson/visiblePropertyKeys or non-select groupByPropertyId -> 422
    const badFilterView = await api(`/api/v1/databases/${dbId}/views`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        name: 'Bad Filter View',
        type: 'table',
        filtersJson: [{ propertyKey: 'ghost_property', operator: 'eq', value: 'x' }]
      })
    });
    expect(badFilterView.status).toBe(422);
    expect(badFilterView.json.errorCode).toBe('INVALID_VIEW_CONFIG');

    const badSortView = await api(`/api/v1/databases/${dbId}/views`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        name: 'Bad Sort View',
        type: 'list',
        sortsJson: [{ propertyKey: 'nonexistent_sort_key', direction: 'desc' }]
      })
    });
    expect(badSortView.status).toBe(422);
    expect(badSortView.json.errorCode).toBe('INVALID_VIEW_CONFIG');

    const badVisibleView = await api(`/api/v1/databases/${dbId}/views`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        name: 'Bad Visible View',
        type: 'table',
        visiblePropertyKeys: ['status', 'unknown_col']
      })
    });
    expect(badVisibleView.status).toBe(422);
    expect(badVisibleView.json.errorCode).toBe('INVALID_VIEW_CONFIG');

    const badGroupByView = await api(`/api/v1/databases/${dbId}/views`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        name: 'Non-Select GroupBy Board',
        type: 'board',
        groupByPropertyId: dueDateProp.id
      })
    });
    expect(badGroupByView.status).toBe(422);
    expect(badGroupByView.json.errorCode).toBe('INVALID_VIEW_CONFIG');

    // Valid select groupByPropertyId + valid filter/sort succeeds 201
    const goodView = await api(`/api/v1/databases/${dbId}/views`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        name: 'Priority Board',
        type: 'board',
        groupByPropertyId: priorityProp.id,
        filtersJson: [{ propertyKey: 'status', operator: 'neq', value: 'done' }],
        sortsJson: [{ propertyKey: 'priority', direction: 'desc' }],
        visiblePropertyKeys: ['status', 'priority']
      })
    });
    expect(goodView.status).toBe(201);
  });

  it('Bug #6: returns 409 OPTION_IN_USE when removing options used by custom select/multi_select properties including items in Trash', async () => {
    const dbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Bug6 Option Guard DB' })
    });
    expect(dbRes.status).toBe(201);
    const dbId = (dbRes.json.database as { id: string }).id;

    const selectPropRes = await api(`/api/v1/databases/${dbId}/properties`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        key: 'env_stage',
        name: 'Environment',
        type: 'select',
        configJson: {
          options: [
            { key: 'dev', label: 'Dev', color: 'blue' },
            { key: 'staging', label: 'Staging', color: 'amber' },
            { key: 'qa_unused', label: 'Unused', color: 'slate' }
          ]
        }
      })
    });
    expect(selectPropRes.status).toBe(201);
    const selectPropId = (selectPropRes.json.property as { id: string }).id;

    const multiPropRes = await api(`/api/v1/databases/${dbId}/properties`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        key: 'work_tags',
        name: 'Work Tags',
        type: 'multi_select',
        configJson: {
          options: [
            { key: 'backend', label: 'Backend', color: 'purple' },
            { key: 'security', label: 'Security', color: 'rose' },
            { key: 'unused_tag', label: 'Unused Tag', color: 'slate' }
          ]
        }
      })
    });
    expect(multiPropRes.status).toBe(201);
    const multiPropId = (multiPropRes.json.property as { id: string }).id;

    // Active task uses 'dev' & ['backend']
    const activeTaskRes = await api(`/api/v1/databases/${dbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        title: 'Active Tagged Task',
        customValues: { env_stage: 'dev', work_tags: ['backend'] }
      })
    });
    expect(activeTaskRes.status).toBe(201);

    // Trashed task uses 'staging' & ['security']
    const trashedTaskRes = await api(`/api/v1/databases/${dbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        title: 'Trashed Tagged Task',
        customValues: { env_stage: 'staging', work_tags: ['security'] }
      })
    });
    expect(trashedTaskRes.status).toBe(201);
    const trashedTaskId = (trashedTaskRes.json.item as { id: string }).id;
    expect((await api(`/api/v1/databases/${dbId}/items/${trashedTaskId}`, { method: 'DELETE', token: memberToken })).status).toBe(200);

    // Attempt to remove active select option 'dev' -> 409 OPTION_IN_USE
    const dropActiveSelect = await api(`/api/v1/databases/${dbId}/properties/${selectPropId}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({
        configJson: {
          options: [
            { key: 'staging', label: 'Staging', color: 'amber' },
            { key: 'qa_unused', label: 'Unused', color: 'slate' }
          ]
        }
      })
    });
    expect(dropActiveSelect.status).toBe(409);
    expect(dropActiveSelect.json.errorCode).toBe('OPTION_IN_USE');

    // Attempt to remove trashed-only select option 'staging' -> 409 OPTION_IN_USE
    const dropTrashedSelect = await api(`/api/v1/databases/${dbId}/properties/${selectPropId}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({
        configJson: {
          options: [
            { key: 'dev', label: 'Dev', color: 'blue' },
            { key: 'qa_unused', label: 'Unused', color: 'slate' }
          ]
        }
      })
    });
    expect(dropTrashedSelect.status).toBe(409);
    expect(dropTrashedSelect.json.errorCode).toBe('OPTION_IN_USE');

    // Attempt to remove active multi_select option 'backend' -> 409 OPTION_IN_USE
    const dropActiveMulti = await api(`/api/v1/databases/${dbId}/properties/${multiPropId}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({
        configJson: {
          options: [
            { key: 'security', label: 'Security', color: 'rose' },
            { key: 'unused_tag', label: 'Unused Tag', color: 'slate' }
          ]
        }
      })
    });
    expect(dropActiveMulti.status).toBe(409);
    expect(dropActiveMulti.json.errorCode).toBe('OPTION_IN_USE');

    // Attempt to remove trashed-only multi_select option 'security' -> 409 OPTION_IN_USE
    const dropTrashedMulti = await api(`/api/v1/databases/${dbId}/properties/${multiPropId}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({
        configJson: {
          options: [
            { key: 'backend', label: 'Backend', color: 'purple' },
            { key: 'unused_tag', label: 'Unused Tag', color: 'slate' }
          ]
        }
      })
    });
    expect(dropTrashedMulti.status).toBe(409);
    expect(dropTrashedMulti.json.errorCode).toBe('OPTION_IN_USE');

    // Removing truly unused options succeeds 200
    const dropUnusedSelect = await api(`/api/v1/databases/${dbId}/properties/${selectPropId}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({
        configJson: {
          options: [
            { key: 'dev', label: 'Dev', color: 'blue' },
            { key: 'staging', label: 'Staging', color: 'amber' }
          ]
        }
      })
    });
    expect(dropUnusedSelect.status).toBe(200);
  });

  it('Bug #7: blocks cross-space page move with 403 PAGE_LOCKED when any active descendant page or hosted DB task is locked (zero rows moved)', async () => {
    const srcSpace = (
      await api('/api/v1/spaces', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ name: 'Bug7 Source Space' })
      })
    ).json.space as { id: string };
    const dstSpace = (
      await api('/api/v1/spaces', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ name: 'Bug7 Target Space' })
      })
    ).json.space as { id: string };

    // Case A: locked descendant subpage
    const parent = (
      await api('/api/v1/pages', {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ spaceId: srcSpace.id, title: 'Bug7 Parent Page' })
      })
    ).json.page as { id: string };
    const child = (
      await api('/api/v1/pages', {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ spaceId: srcSpace.id, parentPageId: parent.id, title: 'Bug7 Locked Child' })
      })
    ).json.page as { id: string };

    expect(
      (await api(`/api/v1/pages/${child.id}/lock`, { method: 'POST', token: memberToken, body: JSON.stringify({ isLocked: true }) })).status
    ).toBe(200);

    const blockedChildMove = await api(`/api/v1/pages/${parent.id}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: dstSpace.id, parentPageId: null })
    });
    expect(blockedChildMove.status).toBe(403);
    expect(blockedChildMove.json.errorCode).toBe('PAGE_LOCKED');

    // Verify zero rows moved in PostgreSQL
    expect((await conn.db.select({ spaceId: pages.spaceId }).from(pages).where(eq(pages.id, parent.id)))[0]?.spaceId).toBe(srcSpace.id);
    expect((await conn.db.select({ spaceId: pages.spaceId }).from(pages).where(eq(pages.id, child.id)))[0]?.spaceId).toBe(srcSpace.id);

    // Case B: unlocked subpage, but locked task inside a hosted DB on parent
    expect(
      (await api(`/api/v1/pages/${child.id}/lock`, { method: 'POST', token: memberToken, body: JSON.stringify({ isLocked: false }) })).status
    ).toBe(200);

    const hostedDb = (
      await api('/api/v1/databases', {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ spaceId: srcSpace.id, hostPageId: parent.id, name: 'Bug7 Hosted DB' })
      })
    ).json.database as { id: string };
    const hostedTask = (
      await api(`/api/v1/databases/${hostedDb.id}/items`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ title: 'Bug7 Locked Hosted Task' })
      })
    ).json.item as { id: string; pageId: string };

    expect(
      (
        await api(`/api/v1/pages/${hostedTask.pageId}/lock`, {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ isLocked: true })
        })
      ).status
    ).toBe(200);

    const blockedHostedMove = await api(`/api/v1/pages/${parent.id}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: dstSpace.id, parentPageId: null })
    });
    expect(blockedHostedMove.status).toBe(403);
    expect(blockedHostedMove.json.errorCode).toBe('PAGE_LOCKED');

    expect((await conn.db.select({ spaceId: pages.spaceId }).from(pages).where(eq(pages.id, parent.id)))[0]?.spaceId).toBe(srcSpace.id);
    expect((await conn.db.select({ spaceId: taskDatabases.spaceId }).from(taskDatabases).where(eq(taskDatabases.id, hostedDb.id)))[0]?.spaceId).toBe(
      srcSpace.id
    );
    expect((await conn.db.select({ spaceId: pages.spaceId }).from(pages).where(eq(pages.id, hostedTask.pageId)))[0]?.spaceId).toBe(
      srcSpace.id
    );

    // Unlock hosted task -> cross-space move succeeds atomically
    expect(
      (
        await api(`/api/v1/pages/${hostedTask.pageId}/lock`, {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ isLocked: false })
        })
      ).status
    ).toBe(200);
    const okMove = await api(`/api/v1/pages/${parent.id}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: dstSpace.id, parentPageId: null })
    });
    expect(okMove.status).toBe(200);
    expect((await conn.db.select({ spaceId: taskDatabases.spaceId }).from(taskDatabases).where(eq(taskDatabases.id, hostedDb.id)))[0]?.spaceId).toBe(
      dstSpace.id
    );
    expect((await conn.db.select({ spaceId: pages.spaceId }).from(pages).where(eq(pages.id, hostedTask.pageId)))[0]?.spaceId).toBe(
      dstSpace.id
    );
  });

  it('Bug #8: supports unaccented Vietnamese DB ?q= search, short 2-char multi-token AND search, and task_databases.description matching', async () => {
    const dbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        name: 'Bảng Hạ Tầng',
        description: 'Theo dõi triển khai cụm Kubernetes nội bộ và quan trắc Prometheus'
      })
    });
    expect(dbRes.status).toBe(201);
    const dbId = (dbRes.json.database as { id: string }).id;

    await api(`/api/v1/databases/${dbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'Thiết kế kiến trúc dữ liệu' })
    });
    await api(`/api/v1/databases/${dbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'Đặc tả bảo mật API' })
    });
    await api(`/api/v1/databases/${dbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'Triển khai CI pipeline' })
    });

    // Unaccented DB ?q= matches Vietnamese diacritics & đ/Đ
    const q1 = await api(`/api/v1/databases/${dbId}?q=${encodeURIComponent('thiet ke')}`, { token: viewerToken });
    expect(q1.status).toBe(200);
    expect((q1.json.items as Array<{ title: string }>).map((i) => i.title)).toEqual(['Thiết kế kiến trúc dữ liệu']);

    const q2 = await api(`/api/v1/databases/${dbId}?q=${encodeURIComponent('dac ta')}`, { token: viewerToken });
    expect(q2.status).toBe(200);
    expect((q2.json.items as Array<{ title: string }>).map((i) => i.title)).toEqual(['Đặc tả bảo mật API']);

    // Global search multi-token AND for short 2-char tokens ('UI UX'), including non-exact lexemes ('UIKit' / 'UXFlow')
    // that cannot match whole-word tsvector and MUST rely on the >= 2-char multi-token ILIKE AND clause
    const bothPage = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'Chuẩn hóa giao diện UIKit và tối ưu hành trình UXFlow'
      })
    });
    expect(bothPage.status).toBe(201);
    const uiOnlyPage = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'Danh sách thành phần UIKit tĩnh'
      })
    });
    expect(uiOnlyPage.status).toBe(201);

    const uiUxSearch = await api(`/api/v1/search?q=${encodeURIComponent('UI UX')}`, { token: viewerToken });
    expect(uiUxSearch.status).toBe(200);
    const uiUxIds = (uiUxSearch.json.items as Array<{ pageId: string | null }>).map((i) => i.pageId);
    expect(uiUxIds).toContain((bothPage.json.page as { id: string }).id);
    expect(uiUxIds).not.toContain((uiOnlyPage.json.page as { id: string }).id);

    // Global search matches task_databases.description (unaccented)
    const descSearch = await api(`/api/v1/search?q=${encodeURIComponent('kubernetes noi bo')}`, { token: viewerToken });
    expect(descSearch.status).toBe(200);
    const matchedDb = (descSearch.json.items as Array<{ kind: string; databaseId: string | null }>).find(
      (i) => i.kind === 'database' && i.databaseId === dbId
    );
    expect(matchedDb).toBeDefined();
  });

  it('Bug #9: returns avatarUrl on GET /auth/me, customValues + databaseProperties on GET /pages/:id, CORS exposeHeaders, and enforces max nesting depth 32', async () => {
    // 1. GET /auth/me includes avatarUrl
    await conn.db
      .update(users)
      .set({ avatarUrl: 'https://cdn.teamdesk.local/avatars/member-01.png' })
      .where(eq(users.id, seed.memberUserId));
    try {
      const meMember = await api('/api/v1/auth/me', { token: memberToken });
      expect(meMember.status).toBe(200);
      expect((meMember.json.user as { avatarUrl: string | null }).avatarUrl).toBe(
        'https://cdn.teamdesk.local/avatars/member-01.png'
      );

      const meAdmin = await api('/api/v1/auth/me', { token: adminToken });
      expect(meAdmin.status).toBe(200);
      expect('avatarUrl' in (meAdmin.json.user as Record<string, unknown>)).toBe(true);
      expect((meAdmin.json.user as { avatarUrl: string | null }).avatarUrl).toBeNull();
    } finally {
      await conn.db.update(users).set({ avatarUrl: null }).where(eq(users.id, seed.memberUserId));
    }

    // 2. GET /pages/:id on a task page includes databaseItem.customValues & databaseProperties
    const dbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Bug9 SidePeek Custom DB' })
    });
    const dbId = (dbRes.json.database as { id: string }).id;
    await api(`/api/v1/databases/${dbId}/properties`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ key: 'story_points', name: 'Story Points', type: 'number' })
    });
    const taskRes = await api(`/api/v1/databases/${dbId}/items`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ title: 'SidePeek Custom Task', customValues: { story_points: 13 } })
    });
    expect(taskRes.status).toBe(201);
    const taskPageId = (taskRes.json.item as { pageId: string }).pageId;

    const pageDetailRes = await api(`/api/v1/pages/${taskPageId}`, { token: memberToken });
    expect(pageDetailRes.status).toBe(200);
    const dbItem = pageDetailRes.json.databaseItem as { customValues: Record<string, unknown> };
    const dbProps = pageDetailRes.json.databaseProperties as Array<{ key: string }>;
    expect(dbItem.customValues).toEqual({ story_points: 13 });
    expect(dbProps.map((p) => p.key)).toEqual(expect.arrayContaining(['status', 'priority', 'assignee', 'due_date', 'story_points']));

    // Standalone page returns null databaseItem and empty databaseProperties
    const standaloneRes = await api(`/api/v1/pages/${seed.welcomePageId}`, { token: memberToken });
    expect(standaloneRes.status).toBe(200);
    expect(standaloneRes.json.databaseItem).toBeNull();
    expect(standaloneRes.json.databaseProperties).toEqual([]);

    // 3. CORS exposeHeaders includes Retry-After & X-Idempotency-Replayed, allowHeaders includes X-Client-Id
    const corsRes = await fetch(`${baseUrl}/health`, {
      method: 'GET',
      headers: { Origin: 'http://localhost:5173' }
    });
    expect(corsRes.status).toBe(200);
    const exposeHeaders = (corsRes.headers.get('access-control-expose-headers') || '').toLowerCase();
    expect(exposeHeaders).toContain('x-trace-id');
    expect(exposeHeaders).toContain('retry-after');
    expect(exposeHeaders).toContain('x-idempotency-replayed');

    const preflightRes = await fetch(`${baseUrl}/api/v1/pages`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:5173',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'X-Client-Id, Idempotency-Key'
      }
    });
    expect(preflightRes.status).toBe(204);
    const allowHeaders = (preflightRes.headers.get('access-control-allow-headers') || '').toLowerCase();
    expect(allowHeaders).toContain('x-client-id');

    // 4. Max page nesting depth 32 enforced on POST /pages, POST /agent/pages, and POST /pages/:id/move
    const depthSpace = (
      await api('/api/v1/spaces', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ name: 'Bug9 Depth32 Space' })
      })
    ).json.space as { id: string };

    // Seed levels 1..31 directly, then verify level 32 succeeds and level 33 fails with 422 MAX_PAGE_DEPTH_EXCEEDED
    let prevParentId: string | null = null;
    let level31Id = '';
    for (let depth = 1; depth <= 31; depth++) {
      const [inserted] = await conn.db
        .insert(pages)
        .values({
          workspaceId: seed.workspaceId,
          spaceId: depthSpace.id,
          parentPageId: prevParentId,
          title: `Depth ${depth}`,
          position: 'V',
          createdById: seed.adminUserId,
          updatedById: seed.adminUserId
        })
        .returning({ id: pages.id });
      prevParentId = inserted!.id;
      if (depth === 31) level31Id = inserted!.id;
    }

    const level32Res = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: depthSpace.id, parentPageId: level31Id, title: 'Depth 32 OK' })
    });
    expect(level32Res.status).toBe(201);
    const level32Id = (level32Res.json.page as { id: string }).id;

    const level33PageRes = await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: depthSpace.id, parentPageId: level32Id, title: 'Depth 33 Blocked' })
    });
    expect(level33PageRes.status).toBe(422);
    expect(level33PageRes.json.errorCode).toBe('MAX_PAGE_DEPTH_EXCEEDED');

    const agentDepthKey = (
      await api('/api/v1/integrations/api-keys', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ name: 'Depth32 Agent Key', scopes: ['pages:write'] })
      })
    ).json.plainKey as string;

    const level33AgentRes = await api('/api/v1/agent/pages', {
      method: 'POST',
      apiKey: agentDepthKey,
      body: JSON.stringify({ spaceId: depthSpace.id, parentPageId: level32Id, title: 'Agent Depth 33 Blocked' })
    });
    expect(level33AgentRes.status).toBe(422);
    expect(level33AgentRes.json.errorCode).toBe('MAX_PAGE_DEPTH_EXCEEDED');

    // Moving a 2-level subtree under depth 31 (total 33 > 32) -> 422 MAX_PAGE_DEPTH_EXCEEDED
    const moveSubRoot = (
      await api('/api/v1/pages', {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ spaceId: depthSpace.id, title: 'Move Subtree Root' })
      })
    ).json.page as { id: string };
    await api('/api/v1/pages', {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ spaceId: depthSpace.id, parentPageId: moveSubRoot.id, title: 'Move Subtree Leaf' })
    });
    const moveTooDeep = await api(`/api/v1/pages/${moveSubRoot.id}/move`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ parentPageId: level31Id })
    });
    expect(moveTooDeep.status).toBe(422);
    expect(moveTooDeep.json.errorCode).toBe('MAX_PAGE_DEPTH_EXCEEDED');
  });

  it('Security & RBAC: enforces space privacy admin-only PATCH, Agent key creator demotion/deactivation fail-closed, inactive user POST /members 409, admin reset-password, pagination, and password rate-limit', async () => {
    // 1. PATCH /spaces/:id: Member cannot toggle isPrivate or edit memberUserIds (403), Admin succeeds (200)
    const secSpace = (
      await api('/api/v1/spaces', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ name: 'RBAC Space Target', isPrivate: false })
      })
    ).json.space as { id: string };

    const memberTogglePrivacy = await api(`/api/v1/spaces/${secSpace.id}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({ isPrivate: true })
    });
    expect(memberTogglePrivacy.status).toBe(403);
    expect(memberTogglePrivacy.json.errorCode).toBe('FORBIDDEN');

    const memberEditMembers = await api(`/api/v1/spaces/${secSpace.id}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({ memberUserIds: [seed.memberUserId] })
    });
    expect(memberEditMembers.status).toBe(403);
    expect(memberEditMembers.json.errorCode).toBe('FORBIDDEN');

    // Member CAN still rename a public space
    const memberRename = await api(`/api/v1/spaces/${secSpace.id}`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({ name: 'RBAC Space Renamed' })
    });
    expect(memberRename.status).toBe(200);

    // Admin toggles privacy and sets memberUserIds cleanly
    const adminPrivacy = await api(`/api/v1/spaces/${secSpace.id}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ isPrivate: true, memberUserIds: [seed.adminUserId, seed.memberUserId] })
    });
    expect(adminPrivacy.status).toBe(200);
    expect((adminPrivacy.json.space as { isPrivate: boolean }).isPrivate).toBe(true);

    // 2. Agent API key creator demoted to viewer -> 403 API_KEY_CREATOR_FORBIDDEN on public writes; deactivated -> 401 API_KEY_CREATOR_INACTIVE on public reads/writes
    const secondAdminRes = await api('/api/v1/members', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        email: 'second-admin@teamdesk.local',
        password: 'SecondAdmin@123',
        displayName: 'Second Admin',
        role: 'admin'
      })
    });
    expect(secondAdminRes.status).toBe(201);
    const secondAdminId = (secondAdminRes.json.member as { userId: string }).userId;
    const secondAdminToken = (
      await api('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'second-admin@teamdesk.local', password: 'SecondAdmin@123' })
      })
    ).json.token as string;

    const creatorKey = (
      await api('/api/v1/integrations/api-keys', {
        method: 'POST',
        token: secondAdminToken,
        body: JSON.stringify({
          name: 'Creator RBAC Test Key',
          scopes: ['pages:read', 'pages:write', 'tasks:read', 'tasks:write', 'comments:write']
        })
      })
    ).json.plainKey as string;

    // Demote secondAdmin -> viewer
    expect(
      (
        await api(`/api/v1/members/${secondAdminId}`, {
          method: 'PATCH',
          token: adminToken,
          body: JSON.stringify({ role: 'viewer' })
        })
      ).status
    ).toBe(200);

    // Public read still succeeds, public writes fail closed with 403 API_KEY_CREATOR_FORBIDDEN
    expect((await api('/api/v1/agent/spaces', { apiKey: creatorKey })).status).toBe(200);
    const demotedTaskWrite = await api('/api/v1/agent/tasks', {
      method: 'POST',
      apiKey: creatorKey,
      body: JSON.stringify({ databaseId: seed.databaseId, title: 'Blocked Demoted Task' })
    });
    expect(demotedTaskWrite.status).toBe(403);
    expect(demotedTaskWrite.json.errorCode).toBe('API_KEY_CREATOR_FORBIDDEN');

    const demotedPageWrite = await api('/api/v1/agent/pages', {
      method: 'POST',
      apiKey: creatorKey,
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'Blocked Demoted Page' })
    });
    expect(demotedPageWrite.status).toBe(403);
    expect(demotedPageWrite.json.errorCode).toBe('API_KEY_CREATOR_FORBIDDEN');

    const demotedCommentWrite = await api(`/api/v1/agent/pages/${seed.welcomePageId}/comments`, {
      method: 'POST',
      apiKey: creatorKey,
      body: JSON.stringify({ body: 'Blocked Demoted Comment' })
    });
    expect(demotedCommentWrite.status).toBe(403);
    expect(demotedCommentWrite.json.errorCode).toBe('API_KEY_CREATOR_FORBIDDEN');

    // Deactivate workspace membership -> 401 API_KEY_CREATOR_INACTIVE on public endpoints
    expect(
      (
        await api(`/api/v1/members/${secondAdminId}`, {
          method: 'PATCH',
          token: adminToken,
          body: JSON.stringify({ isActive: false })
        })
      ).status
    ).toBe(200);
    const inactiveMemberRead = await api('/api/v1/agent/spaces', { apiKey: creatorKey });
    expect(inactiveMemberRead.status).toBe(401);
    expect(inactiveMemberRead.json.errorCode).toBe('API_KEY_CREATOR_INACTIVE');

    // Reactivate membership, then deactivate global users.isActive -> 401 API_KEY_CREATOR_INACTIVE
    await conn.db
      .update(workspaceMembers)
      .set({ isActive: true, role: 'admin' })
      .where(eq(workspaceMembers.userId, secondAdminId));
    await conn.db.update(users).set({ isActive: false }).where(eq(users.id, secondAdminId));
    const globalInactiveRead = await api('/api/v1/agent/databases', { apiKey: creatorKey });
    expect(globalInactiveRead.status).toBe(401);
    expect(globalInactiveRead.json.errorCode).toBe('API_KEY_CREATOR_INACTIVE');

    // 3. POST /members rejects adding a globally inactive user with 409 USER_INACTIVE
    const [ghostUser] = await conn.db
      .insert(users)
      .values({
        email: 'globally-disabled@teamdesk.local',
        passwordHash: await hashPassword('Disabled@123456'),
        displayName: 'Globally Disabled User',
        isActive: false
      })
      .returning();

    const addInactiveRes = await api('/api/v1/members', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ email: ghostUser!.email, role: 'member' })
    });
    expect(addInactiveRes.status).toBe(409);
    expect(addInactiveRes.json.errorCode).toBe('USER_INACTIVE');

    // 4. Admin POST /members/:userId/reset-password bumps tokenVersion, sets Cache-Control: no-store, revokes JWT & WS
    const resetTargetRes = await api('/api/v1/members', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        email: 'reset-target@teamdesk.local',
        password: 'InitialPass@123',
        displayName: 'Reset Target Member',
        role: 'member'
      })
    });
    expect(resetTargetRes.status).toBe(201);
    const resetUserId = (resetTargetRes.json.member as { userId: string }).userId;
    const oldUserToken = (
      await api('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'reset-target@teamdesk.local', password: 'InitialPass@123' })
      })
    ).json.token as string;

    // Member forbidden from resetting passwords
    const memberResetDenied = await api(`/api/v1/members/${resetUserId}/reset-password`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ newPassword: 'HijackPass@123' })
    });
    expect(memberResetDenied.status).toBe(403);

    const wsOldSession = await openWs(wsBaseUrl, { Authorization: `Bearer ${oldUserToken}` });
    const wsClosedPromise = new Promise<number>((resolve) => {
      wsOldSession.once('close', (code) => resolve(code));
    });

    const resetOk = await api(`/api/v1/members/${resetUserId}/reset-password`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ newPassword: 'AdminResetPass@2026' })
    });
    expect(resetOk.status).toBe(200);
    expect(resetOk.headers.get('cache-control')).toContain('no-store');
    expect(await wsClosedPromise).toBe(1008);

    // Old JWT is immediately revoked (401 SESSION_REVOKED), old password fails, new password succeeds
    const oldJwtRes = await api('/api/v1/auth/me', { token: oldUserToken });
    expect(oldJwtRes.status).toBe(401);
    expect(oldJwtRes.json.errorCode).toBe('SESSION_REVOKED');

    const oldPassLogin = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'reset-target@teamdesk.local', password: 'InitialPass@123' })
    });
    expect(oldPassLogin.status).toBe(401);

    const newPassLogin = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'reset-target@teamdesk.local', password: 'AdminResetPass@2026' })
    });
    expect(newPassLogin.status).toBe(200);
    const rotatedUserToken = newPassLogin.json.token as string;

    // 5. GET /members & GET /integrations/api-keys pagination (limit, offset, total, hasMore, includeRevoked=false)
    const membersPage1 = await api('/api/v1/members?limit=2&offset=0&includeInactive=false', { token: adminToken });
    expect(membersPage1.status).toBe(200);
    expect((membersPage1.json.items as unknown[]).length).toBe(2);
    expect(membersPage1.json.limit).toBe(2);
    expect(membersPage1.json.offset).toBe(0);
    expect(membersPage1.json.hasMore).toBe(true);
    expect((membersPage1.json.total as number) >= 4).toBe(true);
    expect((membersPage1.json.items as Array<{ isActive: boolean }>).every((m) => m.isActive)).toBe(true);

    const k1Res = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Paginated Active Key', scopes: ['tasks:read'] })
    });
    const k2Res = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Paginated Revoked Key', scopes: ['tasks:read'] })
    });
    const revokedKeyId = (k2Res.json.apiKey as { id: string }).id;
    expect((await api(`/api/v1/integrations/api-keys/${revokedKeyId}`, { method: 'DELETE', token: adminToken })).status).toBe(200);

    const keysAll = await api('/api/v1/integrations/api-keys?limit=1&offset=0&includeRevoked=true', { token: adminToken });
    expect(keysAll.status).toBe(200);
    expect((keysAll.json.items as unknown[]).length).toBe(1);
    expect(keysAll.json.hasMore).toBe(true);

    const keysActiveOnly = await api('/api/v1/integrations/api-keys?limit=50&offset=0&includeRevoked=false', {
      token: adminToken
    });
    expect(keysActiveOnly.status).toBe(200);
    const activeItems = keysActiveOnly.json.items as Array<{ id: string; revokedAt: string | null }>;
    expect(activeItems.every((k) => k.revokedAt === null)).toBe(true);
    expect(activeItems.some((k) => k.id === revokedKeyId)).toBe(false);
    expect(activeItems.some((k) => k.id === (k1Res.json.apiKey as { id: string }).id)).toBe(true);
    expect((keysActiveOnly.json.total as number)).toBeLessThan(keysAll.json.total as number);

    // 6. PATCH /auth/password returns Cache-Control: no-store and enforces rate limit (429 + Retry-After)
    const changeOk = await api('/api/v1/auth/password', {
      method: 'PATCH',
      token: rotatedUserToken,
      body: JSON.stringify({ currentPassword: 'AdminResetPass@2026', newPassword: 'UserChanged@2026' })
    });
    expect(changeOk.status).toBe(200);
    expect(changeOk.headers.get('cache-control')).toContain('no-store');
    const latestUserToken = changeOk.json.token as string;
    expect(latestUserToken).toBeTruthy();

    // Exhaust remaining 9 attempts in the 10-attempt window with wrong currentPassword -> 11th must return 429 + Retry-After
    for (let i = 0; i < 9; i++) {
      const failRes = await api('/api/v1/auth/password', {
        method: 'PATCH',
        token: latestUserToken,
        body: JSON.stringify({ currentPassword: 'WrongPassword!', newPassword: 'AttemptPass@2026' })
      });
      expect(failRes.status).toBe(401);
    }

    const rateLimitedRes = await api('/api/v1/auth/password', {
      method: 'PATCH',
      token: latestUserToken,
      body: JSON.stringify({ currentPassword: 'UserChanged@2026', newPassword: 'BlockedByRateLimit@2026' })
    });
    expect(rateLimitedRes.status).toBe(429);
    expect(rateLimitedRes.json.errorCode).toBe('RATE_LIMITED');
    expect(Number(rateLimitedRes.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  });

  it('Security: loadConfig() fails closed in production on placeholder/weak JWT_SECRET or COOKIE_SECURE=false', () => {
    const saved = {
      NODE_ENV: process.env.NODE_ENV,
      VITEST: process.env.VITEST,
      DATABASE_URL: process.env.DATABASE_URL,
      TEST_DATABASE_URL: process.env.TEST_DATABASE_URL,
      JWT_SECRET: process.env.JWT_SECRET,
      COOKIE_SECURE: process.env.COOKIE_SECURE,
      ALLOW_INSECURE_COOKIES: process.env.ALLOW_INSECURE_COOKIES,
      ENABLE_OPENAPI: process.env.ENABLE_OPENAPI
    };

    try {
      process.env.NODE_ENV = 'production';
      delete process.env.VITEST;
      process.env.DATABASE_URL = 'postgresql://teamdesk:strong@db:5432/teamdesk';
      delete process.env.ALLOW_INSECURE_COOKIES;
      delete process.env.ENABLE_OPENAPI;

      // Placeholder secret in production -> throw
      process.env.JWT_SECRET = 'change_me_super_secret_jwt_value_0123456789';
      process.env.COOKIE_SECURE = 'true';
      expect(() => loadConfig()).toThrow(/weak or placeholder/i);

      // Low-entropy secret in production -> throw
      process.env.JWT_SECRET = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      expect(() => loadConfig()).toThrow(/weak or placeholder/i);

      // Strong secret but COOKIE_SECURE=false without ALLOW_INSECURE_COOKIES -> throw
      process.env.JWT_SECRET = 'X9k#mP2$vL8@qR5!nT7&wZ4*cB6^yH1%fJ3';
      process.env.COOKIE_SECURE = 'false';
      expect(() => loadConfig()).toThrow(/COOKIE_SECURE=true/i);

      // Strong secret + COOKIE_SECURE=true -> succeeds with OpenAPI disabled by default
      process.env.COOKIE_SECURE = 'true';
      const prodCfg = loadConfig();
      expect(prodCfg.cookieSecure).toBe(true);
      expect(prodCfg.enableOpenApi).toBe(false);

      // Explicit ALLOW_INSECURE_COOKIES=true override allows COOKIE_SECURE=false
      process.env.COOKIE_SECURE = 'false';
      process.env.ALLOW_INSECURE_COOKIES = 'true';
      expect(loadConfig().cookieSecure).toBe(false);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('Realtime WS: propagates source ("user" vs "agent") and sanitized X-Client-Id across Kanban, Page, and Comment events', async () => {
    const keyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        name: 'WS Source Attribution Bot',
        scopes: ['pages:read', 'pages:write', 'tasks:read', 'tasks:write', 'comments:write']
      })
    });
    expect(keyRes.status).toBe(201);
    const agentKey = keyRes.json.plainKey as string;

    const wsAdmin = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    try {
      // 1. User POST item with X-Client-Id -> item:upserted has source='user', clientId='tab-client-01'
      const userCreateEvtP = waitForWsEvent<{
        type: string;
        itemId: string;
        source?: string;
        clientId?: string | null;
        actorId?: string | null;
      }>(wsAdmin, (e) => e.type === 'item:upserted' && e.clientId === 'tab-client-01');

      const createdTaskRes = await api(`/api/v1/databases/${seed.databaseId}/items`, {
        method: 'POST',
        token: memberToken,
        clientId: 'tab-client-01',
        body: JSON.stringify({ title: 'WS Source User Task', statusKey: 'todo' })
      });
      expect(createdTaskRes.status).toBe(201);
      const task = createdTaskRes.json.item as { id: string; pageId: string };
      const userCreateEvt = await userCreateEvtP;
      expect(userCreateEvt.itemId).toBe(task.id);
      expect(userCreateEvt.source).toBe('user');
      expect(userCreateEvt.clientId).toBe('tab-client-01');
      expect(userCreateEvt.actorId).toBe(seed.memberUserId);

      // Join task page room to observe page:updated & comment:created
      wsAdmin.send(JSON.stringify({ type: 'join_page', pageId: task.pageId }));
      await waitForWsEvent(wsAdmin, (e) => e.type === 'presence:update');

      // 2. User move item with valid X-Client-Id -> kanban:item_moved has source='user', clientId='tab-client-02'
      const userMoveEvtP = waitForWsEvent<{
        type: string;
        itemId: string;
        source?: string;
        clientId?: string | null;
      }>(wsAdmin, (e) => e.type === 'kanban:item_moved' && e.itemId === task.id);

      const movedRes = await api(`/api/v1/items/${task.id}/move`, {
        method: 'POST',
        token: memberToken,
        clientId: 'tab-client-02',
        body: JSON.stringify({ statusKey: 'in_progress' })
      });
      expect(movedRes.status).toBe(200);
      const userMoveEvt = await userMoveEvtP;
      expect(userMoveEvt.source).toBe('user');
      expect(userMoveEvt.clientId).toBe('tab-client-02');

      // 3. User PATCH page with unsafe X-Client-Id -> sanitized to clientId=null while source='user'
      const unsafePageEvtP = waitForWsEvent<{
        type: string;
        pageId: string;
        source?: string;
        clientId?: string | null;
      }>(wsAdmin, (e) => e.type === 'page:updated' && e.pageId === task.pageId);

      const pagePatchRes = await api(`/api/v1/pages/${task.pageId}`, {
        method: 'PATCH',
        token: memberToken,
        clientId: 'invalid<script>id',
        body: JSON.stringify({ title: 'WS Source User Task v2', rowVersion: 1 })
      });
      expect(pagePatchRes.status).toBe(200);
      const unsafePageEvt = await unsafePageEvtP;
      expect(unsafePageEvt.source).toBe('user');
      expect(unsafePageEvt.clientId).toBeNull();

      // 4. Agent PATCH task -> item:upserted & page:updated have source='agent', clientId=null
      const agentItemEvtP = waitForWsEvent<{
        type: string;
        itemId: string;
        source?: string;
        clientId?: string | null;
      }>(wsAdmin, (e) => e.type === 'item:upserted' && e.itemId === task.id && e.source === 'agent');
      const agentPageEvtP = waitForWsEvent<{
        type: string;
        pageId: string;
        source?: string;
        clientId?: string | null;
      }>(wsAdmin, (e) => e.type === 'page:updated' && e.pageId === task.pageId && e.source === 'agent');

      const agentPatchRes = await api(`/api/v1/agent/tasks/${task.id}`, {
        method: 'PATCH',
        apiKey: agentKey,
        body: JSON.stringify({ statusKey: 'review', appendMarkdown: 'Verified by Antigravity' })
      });
      expect(agentPatchRes.status).toBe(200);
      const [agentItemEvt, agentPageEvt] = await Promise.all([agentItemEvtP, agentPageEvtP]);
      expect(agentItemEvt.source).toBe('agent');
      expect(agentItemEvt.clientId).toBeNull();
      expect(agentPageEvt.source).toBe('agent');
      expect(agentPageEvt.clientId).toBeNull();

      // 5. Agent comment -> comment:created has source='agent', clientId=null; User comment -> source='user', clientId='tab-comment-01'
      const agentCommentEvtP = waitForWsEvent<{
        type: string;
        pageId: string;
        source?: string;
        clientId?: string | null;
      }>(wsAdmin, (e) => e.type === 'comment:created' && e.pageId === task.pageId && e.source === 'agent');

      expect(
        (
          await api(`/api/v1/agent/pages/${task.pageId}/comments`, {
            method: 'POST',
            apiKey: agentKey,
            body: JSON.stringify({ body: 'Agent comment check' })
          })
        ).status
      ).toBe(201);
      const agentCommentEvt = await agentCommentEvtP;
      expect(agentCommentEvt.source).toBe('agent');
      expect(agentCommentEvt.clientId).toBeNull();

      const userCommentEvtP = waitForWsEvent<{
        type: string;
        pageId: string;
        source?: string;
        clientId?: string | null;
      }>(wsAdmin, (e) => e.type === 'comment:created' && e.pageId === task.pageId && e.source === 'user');

      expect(
        (
          await api(`/api/v1/pages/${task.pageId}/comments`, {
            method: 'POST',
            token: memberToken,
            clientId: 'tab-comment-01',
            body: JSON.stringify({ body: 'User comment check' })
          })
        ).status
      ).toBe(201);
      const userCommentEvt = await userCommentEvtP;
      expect(userCommentEvt.source).toBe('user');
      expect(userCommentEvt.clientId).toBe('tab-comment-01');
    } finally {
      wsAdmin.close();
    }
  });

  it('Red-Team Blocker #1: blocks cross-workspace account takeover & inactive member password resets', async () => {
    const uid = Math.random().toString(36).slice(2, 8);
    // 1. Create a user belonging to the default workspace AND a second workspace
    const multiEmail = `multi-ws-${uid}@teamdesk.local`;
    const createMulti = await api('/api/v1/members', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        email: multiEmail,
        displayName: `Multi WS ${uid}`,
        password: 'OriginalPassword@1',
        role: 'member'
      })
    });
    expect(createMulti.status).toBe(201);
    const multiUserId = (createMulti.json.member as { userId: string }).userId;

    const [wsB] = await conn.db
      .insert(workspaces)
      .values({ name: `Second WS ${uid}`, slug: `second-ws-${uid}` })
      .returning({ id: workspaces.id });
    await conn.db.insert(workspaceMembers).values({
      workspaceId: wsB!.id,
      userId: multiUserId,
      role: 'admin',
      isActive: true
    });

    const resetMultiRes = await api(`/api/v1/members/${multiUserId}/reset-password`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ newPassword: 'AttackerPassword@9' })
    });
    expect(resetMultiRes.status).toBe(403);
    expect(resetMultiRes.json.errorCode).toBe('MULTI_WORKSPACE_PASSWORD_RESET_FORBIDDEN');

    // Original password still works
    const stillValidLogin = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: multiEmail, password: 'OriginalPassword@1' })
    });
    expect(stillValidLogin.status).toBe(200);

    // 2. Single-workspace ex-member (workspaceMembers.isActive = false) cannot be password-reset
    const exEmail = `ex-member-${uid}@teamdesk.local`;
    const createEx = await api('/api/v1/members', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        email: exEmail,
        displayName: `Ex Member ${uid}`,
        password: 'ExPassword@1',
        role: 'member'
      })
    });
    expect(createEx.status).toBe(201);
    const exUserId = (createEx.json.member as { userId: string }).userId;

    expect(
      (
        await api(`/api/v1/members/${exUserId}`, {
          method: 'PATCH',
          token: adminToken,
          body: JSON.stringify({ isActive: false })
        })
      ).status
    ).toBe(200);

    const resetExRes = await api(`/api/v1/members/${exUserId}/reset-password`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ newPassword: 'HijackExPassword@9' })
    });
    expect(resetExRes.status).toBe(403);
    expect(resetExRes.json.errorCode).toBe('MEMBER_INACTIVE');
  });

  it('Red-Team Blocker #3: malformed WS upgrade handshakes never leak pendingTotal/pendingByUser slots', async () => {
    const addr = server.address() as AddressInfo;
    const sendBadUpgrade = () =>
      new Promise<number>((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1',
          port: addr.port,
          path: '/ws',
          method: 'GET',
          headers: {
            Connection: 'Upgrade',
            Upgrade: 'websocket',
            Authorization: `Bearer ${adminToken}`,
            'Sec-WebSocket-Version': '99'
            // Intentionally omit Sec-WebSocket-Key so ws.handleUpgrade aborts with 400 without calling cb
          }
        });
        req.on('response', (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on('upgrade', (_res, sock) => {
          sock.destroy();
          resolve(101);
        });
        req.on('error', reject);
        req.end();
      });

    // Fire 20 malformed upgrades (> MAX_SOCKETS_PER_USER = 15)
    for (let i = 0; i < 20; i++) {
      const code = await sendBadUpgrade();
      expect(code).toBe(400);
    }

    // Subsequent valid WS upgrade for the exact same user MUST succeed (no 429 pending-counter leak)
    const ws = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    try {
      expect(ws.readyState).toBe(WebSocket.OPEN);
    } finally {
      ws.close();
    }
  });

  it('Red-Team Blocker #4: concurrent cross-column PATCH statusKey with near-limit rebalance produces zero 40P01 deadlocks', async () => {
    const dbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Cross-Col Rebalance Race DB' })
    });
    expect(dbRes.status).toBe(201);
    const dbId = (dbRes.json.database as { id: string }).id;

    const createTask = async (title: string, statusKey: string) => {
      const r = await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ title, statusKey })
      });
      expect(r.status).toBe(201);
      return r.json.item as { id: string; rowVersion: number };
    };

    const anchorTodo = await createTask('Anchor Todo', 'todo');
    const anchorDone = await createTask('Anchor Done', 'done');
    const itemA = await createTask('Racer A', 'todo');
    const itemB = await createTask('Racer B', 'done');

    let verA = itemA.rowVersion;
    let verB = itemB.rowVersion;
    let statusA = 'todo';
    let statusB = 'done';

    for (let round = 0; round < 10; round++) {
      // Force both columns near VARCHAR(128) rebalance limit on every round
      const nearLimitKey = `${'z'.repeat(118)}V`;
      await conn.db.update(databaseItems).set({ position: nearLimitKey }).where(eq(databaseItems.id, anchorTodo.id));
      await conn.db.update(databaseItems).set({ position: nearLimitKey }).where(eq(databaseItems.id, anchorDone.id));

      const nextA = statusA === 'todo' ? 'done' : 'todo';
      const nextB = statusB === 'done' ? 'todo' : 'done';

      const [resA, resB] = await Promise.all([
        api(`/api/v1/databases/${dbId}/items/${itemA.id}`, {
          method: 'PATCH',
          token: adminToken,
          body: JSON.stringify({ statusKey: nextA, rowVersion: verA })
        }),
        api(`/api/v1/databases/${dbId}/items/${itemB.id}`, {
          method: 'PATCH',
          token: memberToken,
          body: JSON.stringify({ statusKey: nextB, rowVersion: verB })
        })
      ]);

      expect(resA.status).toBe(200);
      expect(resB.status).toBe(200);
      const dataA = resA.json.item as { rowVersion: number; statusKey: string };
      const dataB = resB.json.item as { rowVersion: number; statusKey: string };
      verA = dataA.rowVersion;
      verB = dataB.rowVersion;
      statusA = dataA.statusKey;
      statusB = dataB.statusKey;
    }

    const finalDb = (await api(`/api/v1/databases/${dbId}`, { token: adminToken })).json;
    const byCol = new Map<string, string[]>();
    for (const it of finalDb.items as Array<{ statusKey: string; position: string }>) {
      const list = byCol.get(it.statusKey) ?? [];
      list.push(it.position);
      byCol.set(it.statusKey, list);
    }
    for (const positions of byCol.values()) {
      expect(new Set(positions).size).toBe(positions.length);
    }
  });
});
