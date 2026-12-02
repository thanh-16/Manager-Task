import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { and, eq } from 'drizzle-orm';
import * as encoding from 'lib0/encoding';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { pages, spaces, workspaceMembers } from '../src/db/schema.js';
import { seedDatabase, type SeedResult } from '../src/db/seed.js';
import { createLogger } from '../src/lib/logger.js';
import { RealtimeHub } from '../src/modules/realtime/hub.js';
import { YjsRoomManager } from '../src/modules/realtime/yjsManager.js';

function openWs(url: string, headers?: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, headers ? { headers } : undefined);
    ws.once('open', () => resolve(ws));
    ws.once('error', (err) => reject(err));
  });
}

function waitForClose(ws: WebSocket, timeoutMs = 2500): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for WS close after ${timeoutMs}ms`)), timeoutMs);
    ws.once('close', (code, reason) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString('utf8') });
    });
  });
}

function waitForWsEvent<T extends Record<string, unknown>>(
  ws: WebSocket,
  predicate: (evt: T) => boolean,
  timeoutMs = 2500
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

async function barrierPing(ws: WebSocket): Promise<void> {
  const p = waitForWsEvent(ws, (m) => m.type === 'pong', 2000);
  ws.send(JSON.stringify({ type: 'ping' }));
  await p;
}

function toB64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

function fromB64(b64: string): Uint8Array {
  const buf = Buffer.from(b64, 'base64');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

async function waitForDbCondition(
  check: () => Promise<boolean>,
  timeoutMs = 4000,
  intervalMs = 80
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

describe('M4b Realtime Co-Editing (Yjs CRDT pages.ydoc, Awareness, RBAC & Coexistence — Real PG16 + Live HTTP/WS)', () => {
  let conn: DbConnection;
  let realtime: RealtimeHub;
  let server: HttpServer;
  let baseUrl: string;
  let wsBaseUrl: string;
  let seed: SeedResult;
  let adminToken: string;
  let memberToken: string;
  let viewerToken: string;
  let agentKeyPlain: string;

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

  async function createTestPage(title: string, spaceId = seed.spaceId, token = adminToken): Promise<{ id: string; rowVersion: number }> {
    const res = await api('/api/v1/pages', {
      method: 'POST',
      token,
      body: JSON.stringify({
        spaceId,
        title,
        markdown: 'Initial body paragraph.'
      })
    });
    expect(res.status).toBe(201);
    const page = res.json.page as { id: string; rowVersion: number };
    expect('ydoc' in page).toBe(false);
    return page;
  }

  beforeAll(async () => {
    process.env.VITEST = 'true';
    const config = loadConfig();
    await runMigrations(config.testDatabaseUrl);
    conn = createDbConnection(config.testDatabaseUrl);

    await conn.pool.query(
      'TRUNCATE TABLE notifications, activity_logs, page_versions, uploads, user_favorites, agent_idempotency_records, agent_api_keys, comments, database_item_values, database_items, database_views, database_properties, task_databases, pages, space_members, spaces, workspace_members, workspaces, users CASCADE;'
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

    const login = async (email: string, password: string) => {
      const res = await api('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password })
      });
      expect(res.status).toBe(200);
      return res.json.token as string;
    };

    adminToken = await login('admin@teamdesk.local', 'Admin@123456');
    memberToken = await login('member@teamdesk.local', 'Member@123456');
    viewerToken = await login('viewer@teamdesk.local', 'Viewer@123456');

    const keyRes = await api('/api/v1/integrations/api-keys', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        name: 'M4b Yjs Test Agent',
        scopes: ['pages:read', 'pages:write', 'tasks:read', 'tasks:write']
      })
    });
    expect(keyRes.status).toBe(201);
    agentKeyPlain = keyRes.json.plainKey as string;
  });

  afterAll(async () => {
    await realtime.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await conn.close();
  });

  it('1. coordinates deterministic cold-start single-seeder election, merges concurrent Yjs updates, persists pages.ydoc without bumping rowVersion, and syncs new joiners', async () => {
    const page = await createTestPage('Co-Edit Cold Start');
    const wsA = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    const wsB = await openWs(wsBaseUrl, { Authorization: `Bearer ${memberToken}` });

    try {
      const syncAPromise = waitForWsEvent(wsA, (m) => m.type === 'yjs:sync_state' && m.pageId === page.id);
      const syncBPromise = waitForWsEvent(wsB, (m) => m.type === 'yjs:sync_state' && m.pageId === page.id);

      wsA.send(JSON.stringify({ type: 'yjs:sync_request', pageId: page.id }));
      wsB.send(JSON.stringify({ type: 'yjs:sync_request', pageId: page.id }));

      const [syncA, syncB] = await Promise.all([syncAPromise, syncBPromise]);
      expect(syncA.epoch).toBe(1);
      expect(syncB.epoch).toBe(1);
      expect(syncA.isSeeded).toBe(false);
      expect(syncB.isSeeded).toBe(false);
      expect(syncA.canWrite).toBe(true);
      expect(syncB.canWrite).toBe(true);

      // Strictly ONE client is elected seeder
      const seeders = [syncA.shouldSeed, syncB.shouldSeed].filter(Boolean);
      expect(seeders).toHaveLength(1);

      const seederWs = syncA.shouldSeed ? wsA : wsB;
      const peerWs = syncA.shouldSeed ? wsB : wsA;

      // Non-seeder rogue isSeed:true frame MUST be dropped (prevents double-seeding)
      const rogueDoc = new Y.Doc();
      rogueDoc.getText('body').insert(0, 'ROGUE_DUPLICATE');
      const rogueUpdate = Y.encodeStateAsUpdate(rogueDoc);
      const leakedRogue: unknown[] = [];
      const rogueListener = (raw: WebSocket.RawData) => {
        const msg = JSON.parse(raw.toString('utf8')) as { type: string };
        if (msg.type === 'yjs:update') leakedRogue.push(msg);
      };
      seederWs.on('message', rogueListener);
      peerWs.send(
        JSON.stringify({
          type: 'yjs:update',
          pageId: page.id,
          update: toB64(rogueUpdate),
          epoch: 1,
          isSeed: true
        })
      );
      await barrierPing(peerWs);
      await barrierPing(seederWs);
      seederWs.off('message', rogueListener);
      expect(leakedRogue).toHaveLength(0);
      rogueDoc.destroy();

      // Elected seeder seeds the document cleanly
      const docSeeder = new Y.Doc();
      const docPeer = new Y.Doc();
      Y.applyUpdate(docSeeder, fromB64(syncA.update as string));
      Y.applyUpdate(docPeer, fromB64(syncB.update as string));

      docSeeder.getText('body').insert(0, 'Hello ');
      const seedUpdate = Y.encodeStateAsUpdate(docSeeder);
      const peerSeedRecv = waitForWsEvent(peerWs, (m) => m.type === 'yjs:update' && m.pageId === page.id);
      seederWs.send(
        JSON.stringify({
          type: 'yjs:update',
          pageId: page.id,
          update: toB64(seedUpdate),
          epoch: 1,
          isSeed: true
        })
      );
      const recvSeed = await peerSeedRecv;
      Y.applyUpdate(docPeer, fromB64(recvSeed.update as string));
      expect(docPeer.getText('body').toString()).toBe('Hello ');

      // Concurrent edits from both peers merge cleanly via CRDT
      const svBeforeA = Y.encodeStateVector(docSeeder);
      const svBeforeB = Y.encodeStateVector(docPeer);
      docSeeder.getText('body').insert(6, 'Alice ');
      docPeer.getText('body').insert(6, 'Bob');

      const diffA = Y.encodeStateAsUpdate(docSeeder, svBeforeA);
      const diffB = Y.encodeStateAsUpdate(docPeer, svBeforeB);

      const pPeerGetsA = waitForWsEvent(peerWs, (m) => m.type === 'yjs:update' && m.pageId === page.id);
      const pSeederGetsB = waitForWsEvent(seederWs, (m) => m.type === 'yjs:update' && m.pageId === page.id);

      seederWs.send(JSON.stringify({ type: 'yjs:update', pageId: page.id, update: toB64(diffA), epoch: 1 }));
      peerWs.send(JSON.stringify({ type: 'yjs:update', pageId: page.id, update: toB64(diffB), epoch: 1 }));

      const [gotA, gotB] = await Promise.all([pPeerGetsA, pSeederGetsB]);
      Y.applyUpdate(docPeer, fromB64(gotA.update as string));
      Y.applyUpdate(docSeeder, fromB64(gotB.update as string));

      const converged = docSeeder.getText('body').toString();
      expect(docPeer.getText('body').toString()).toBe(converged);
      expect(converged).toContain('Hello ');
      expect(converged).toContain('Alice');
      expect(converged).toContain('Bob');
      expect(converged).not.toContain('ROGUE_DUPLICATE');

      // Wait for debounced flush to persist pages.ydoc in PG16 without bumping row_version
      const persisted = await waitForDbCondition(async () => {
        const rows = await conn.db
          .select({ ydoc: pages.ydoc, rowVersion: pages.rowVersion })
          .from(pages)
          .where(eq(pages.id, page.id))
          .limit(1);
        return Boolean(rows[0]?.ydoc && rows[0].ydoc.byteLength > 0);
      });
      expect(persisted).toBe(true);

      const dbRow = (
        await conn.db
          .select({ ydoc: pages.ydoc, rowVersion: pages.rowVersion })
          .from(pages)
          .where(eq(pages.id, page.id))
          .limit(1)
      )[0]!;
      expect(dbRow.rowVersion).toBe(page.rowVersion);

      // Verify persisted BYTEA bytes decode to exact converged text
      const docFromDb = new Y.Doc();
      Y.applyUpdate(docFromDb, new Uint8Array(dbRow.ydoc!));
      expect(docFromDb.getText('body').toString()).toBe(converged);

      // 3rd client joining receives full persisted Yjs state with isSeeded: true, shouldSeed: false
      const wsC = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
      try {
        const syncCPromise = waitForWsEvent(wsC, (m) => m.type === 'yjs:sync_state' && m.pageId === page.id);
        wsC.send(JSON.stringify({ type: 'yjs:sync_request', pageId: page.id }));
        const syncC = await syncCPromise;
        expect(syncC.isSeeded).toBe(true);
        expect(syncC.shouldSeed).toBe(false);
        const docC = new Y.Doc();
        Y.applyUpdate(docC, fromB64(syncC.update as string));
        expect(docC.getText('body').toString()).toBe(converged);
        docC.destroy();
      } finally {
        wsC.close();
      }

      // 2. Verify REST and Agent JSON page responses strictly strip pages.ydoc
      const getRes = await api(`/api/v1/pages/${page.id}`, { token: adminToken });
      expect(getRes.status).toBe(200);
      expect('ydoc' in (getRes.json.page as Record<string, unknown>)).toBe(false);

      const metaPatchRes = await api(`/api/v1/pages/${page.id}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({ title: 'Co-Edit Cold Start Renamed', rowVersion: page.rowVersion })
      });
      expect(metaPatchRes.status).toBe(200);
      expect('ydoc' in (metaPatchRes.json.page as Record<string, unknown>)).toBe(false);

      const dupRes = await api(`/api/v1/pages/${page.id}/duplicate`, { method: 'POST', token: adminToken });
      expect(dupRes.status).toBe(201);
      expect('ydoc' in (dupRes.json.page as Record<string, unknown>)).toBe(false);

      const agentGetRes = await api(`/api/v1/agent/pages/${page.id}`, { apiKey: agentKeyPlain });
      expect(agentGetRes.status).toBe(200);
      expect('ydoc' in (agentGetRes.json.page as Record<string, unknown>)).toBe(false);

      docSeeder.destroy();
      docPeer.destroy();
      docFromDb.destroy();
    } finally {
      wsA.close();
      wsB.close();
    }
  });

  it('2. relays awareness cursors, blocks clientID spoofing, sends awareness snapshot to late joiners, and immediately clears ghost cursors on abrupt disconnect', async () => {
    const page = await createTestPage('Awareness Room');
    const wsA = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    const wsB = await openWs(wsBaseUrl, { Authorization: `Bearer ${memberToken}` });

    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const awA = new Awareness(docA);
    const awB = new Awareness(docB);

    try {
      const pSyncA = waitForWsEvent(wsA, (m) => m.type === 'yjs:sync_state' && m.pageId === page.id);
      const pSyncB = waitForWsEvent(wsB, (m) => m.type === 'yjs:sync_state' && m.pageId === page.id);
      wsA.send(JSON.stringify({ type: 'yjs:sync_request', pageId: page.id }));
      wsB.send(JSON.stringify({ type: 'yjs:sync_request', pageId: page.id }));
      await Promise.all([pSyncA, pSyncB]);

      // Admin sends awareness cursor state
      awA.setLocalState({ user: { name: 'Admin', color: '#2383e2' }, cursor: { anchor: 1, head: 1 } });
      const awUpdateA = encodeAwarenessUpdate(awA, [docA.clientID]);

      const pMemberGetsAw = waitForWsEvent(wsB, (m) => m.type === 'yjs:awareness' && m.pageId === page.id);
      wsA.send(JSON.stringify({ type: 'yjs:awareness', pageId: page.id, update: toB64(awUpdateA), epoch: 1 }));
      const gotAw = await pMemberGetsAw;
      applyAwarenessUpdate(awB, fromB64(gotAw.update as string), 'remote');
      expect(awB.getStates().get(docA.clientID)).toMatchObject({
        user: { name: 'Admin', color: '#2383e2' }
      });

      // Member attempts to spoof Admin's numeric clientID -> strictly rejected
      const spoofDoc = new Y.Doc();
      // Force spoofed clientID matching docA.clientID
      Object.defineProperty(spoofDoc, 'clientID', { value: docA.clientID });
      const spoofAw = new Awareness(spoofDoc);
      spoofAw.setLocalState({ user: { name: 'HACKER', color: '#000000' } });
      // Bump clock above awA's clock
      spoofAw.setLocalState({ user: { name: 'HACKER', color: '#000000' }, ts: 2 });
      const spoofUpdate = encodeAwarenessUpdate(spoofAw, [docA.clientID]);

      const spoofReceivedOnAdmin: unknown[] = [];
      const onAdminMsg = (raw: WebSocket.RawData) => {
        const parsed = JSON.parse(raw.toString('utf8')) as { type: string };
        if (parsed.type === 'yjs:awareness') spoofReceivedOnAdmin.push(parsed);
      };
      wsA.on('message', onAdminMsg);
      wsB.send(JSON.stringify({ type: 'yjs:awareness', pageId: page.id, update: toB64(spoofUpdate), epoch: 1 }));
      await barrierPing(wsB);
      await barrierPing(wsA);
      wsA.off('message', onAdminMsg);
      expect(spoofReceivedOnAdmin).toHaveLength(0);
      spoofAw.destroy();
      spoofDoc.destroy();

      // Late joiner immediately receives Admin's active awareness snapshot inside yjs:sync_state
      const wsLate = await openWs(wsBaseUrl, { Authorization: `Bearer ${viewerToken}` });
      try {
        const pLateSync = waitForWsEvent(wsLate, (m) => m.type === 'yjs:sync_state' && m.pageId === page.id);
        wsLate.send(JSON.stringify({ type: 'yjs:sync_request', pageId: page.id }));
        const lateSync = await pLateSync;
        expect(typeof lateSync.awarenessUpdate).toBe('string');
        const lateDoc = new Y.Doc();
        const lateAw = new Awareness(lateDoc);
        applyAwarenessUpdate(lateAw, fromB64(lateSync.awarenessUpdate as string), 'remote');
        expect(lateAw.getStates().get(docA.clientID)).toMatchObject({
          user: { name: 'Admin', color: '#2383e2' }
        });
        lateAw.destroy();
        lateDoc.destroy();
      } finally {
        wsLate.close();
      }

      // Abrupt disconnect of Admin immediately broadcasts awareness removal to Member (zero ghost cursors)
      const pRemoval = waitForWsEvent(wsB, (m) => m.type === 'yjs:awareness' && m.pageId === page.id);
      wsA.terminate();
      const removalEvt = await pRemoval;
      applyAwarenessUpdate(awB, fromB64(removalEvt.update as string), 'remote');
      expect(awB.getStates().has(docA.clientID)).toBe(false);
    } finally {
      awA.destroy();
      awB.destroy();
      docA.destroy();
      docB.destroy();
      wsA.terminate();
      wsB.close();
    }
  });

  it('3. enforces Viewer read-only RBAC, Page Lock write blocking, and Private Space isolation + live revocation eviction', async () => {
    const page = await createTestPage('RBAC & Lock Page');
    const wsMember = await openWs(wsBaseUrl, { Authorization: `Bearer ${memberToken}` });
    const wsViewer = await openWs(wsBaseUrl, { Authorization: `Bearer ${viewerToken}` });

    try {
      const pSyncM = waitForWsEvent(wsMember, (m) => m.type === 'yjs:sync_state' && m.pageId === page.id);
      const pSyncV = waitForWsEvent(wsViewer, (m) => m.type === 'yjs:sync_state' && m.pageId === page.id);
      wsMember.send(JSON.stringify({ type: 'yjs:sync_request', pageId: page.id }));
      wsViewer.send(JSON.stringify({ type: 'yjs:sync_request', pageId: page.id }));
      const [syncM, syncV] = await Promise.all([pSyncM, pSyncV]);

      expect(syncM.canWrite).toBe(true);
      expect(syncV.canWrite).toBe(false);
      expect(syncV.shouldSeed).toBe(false);

      // Viewer attempts to push yjs:update -> strictly blocked
      const viewerDoc = new Y.Doc();
      viewerDoc.getText('body').insert(0, 'VIEWER_HACK');
      const leakedToMember: unknown[] = [];
      const memberListener = (raw: WebSocket.RawData) => {
        const msg = JSON.parse(raw.toString('utf8')) as { type: string };
        if (msg.type === 'yjs:update') leakedToMember.push(msg);
      };
      wsMember.on('message', memberListener);
      wsViewer.send(
        JSON.stringify({
          type: 'yjs:update',
          pageId: page.id,
          update: toB64(Y.encodeStateAsUpdate(viewerDoc)),
          epoch: 1
        })
      );
      await barrierPing(wsViewer);
      await barrierPing(wsMember);
      wsMember.off('message', memberListener);
      expect(leakedToMember).toHaveLength(0);
      viewerDoc.destroy();

      // Member writes legitimately -> Viewer receives read-only stream
      const memberDoc = new Y.Doc();
      memberDoc.getText('body').insert(0, 'Valid Member Edit');
      const pViewerGetsUpdate = waitForWsEvent(wsViewer, (m) => m.type === 'yjs:update' && m.pageId === page.id);
      wsMember.send(
        JSON.stringify({
          type: 'yjs:update',
          pageId: page.id,
          update: toB64(Y.encodeStateAsUpdate(memberDoc)),
          epoch: 1
        })
      );
      const viewerRecv = await pViewerGetsUpdate;
      const viewerCheckDoc = new Y.Doc();
      Y.applyUpdate(viewerCheckDoc, fromB64(viewerRecv.update as string));
      expect(viewerCheckDoc.getText('body').toString()).toBe('Valid Member Edit');
      viewerCheckDoc.destroy();

      // Lock page -> Member yjs:update is strictly blocked
      const lockRes = await api(`/api/v1/pages/${page.id}/lock`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ isLocked: true })
      });
      expect(lockRes.status).toBe(200);
      expect('ydoc' in (lockRes.json.page as Record<string, unknown>)).toBe(false);

      const svLocked = Y.encodeStateVector(memberDoc);
      memberDoc.getText('body').insert(0, 'LOCKED_WRITE ');
      const lockedDiff = Y.encodeStateAsUpdate(memberDoc, svLocked);

      const leakedWhileLocked: unknown[] = [];
      const viewerLockListener = (raw: WebSocket.RawData) => {
        const msg = JSON.parse(raw.toString('utf8')) as { type: string };
        if (msg.type === 'yjs:update') leakedWhileLocked.push(msg);
      };
      wsViewer.on('message', viewerLockListener);
      wsMember.send(
        JSON.stringify({
          type: 'yjs:update',
          pageId: page.id,
          update: toB64(lockedDiff),
          epoch: 1
        })
      );
      await barrierPing(wsMember);
      await barrierPing(wsViewer);
      wsViewer.off('message', viewerLockListener);
      expect(leakedWhileLocked).toHaveLength(0);
      memberDoc.destroy();
    } finally {
      wsMember.close();
      wsViewer.close();
    }

    // Private space isolation & live eviction on membership revocation
    const [privSpace] = await conn.db
      .insert(spaces)
      .values({
        workspaceId: seed.workspaceId,
        name: 'M4b Private Yjs Space',
        slug: 'm4b-private-yjs',
        icon: 'lock',
        isPrivate: true,
        position: 'z'
      })
      .returning();
    const privPage = await createTestPage('Private Yjs Doc', privSpace!.id, adminToken);

    const wsAdminPriv = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    const wsMemberPriv = await openWs(wsBaseUrl, { Authorization: `Bearer ${memberToken}` });

    try {
      // Non-member denied yjs:sync_request on private space page
      const deniedEvents: unknown[] = [];
      const denyListener = (raw: WebSocket.RawData) => {
        const msg = JSON.parse(raw.toString('utf8')) as { type: string };
        if (msg.type === 'yjs:sync_state') deniedEvents.push(msg);
      };
      wsMemberPriv.on('message', denyListener);
      wsMemberPriv.send(JSON.stringify({ type: 'yjs:sync_request', pageId: privPage.id }));
      await barrierPing(wsMemberPriv);
      wsMemberPriv.off('message', denyListener);
      expect(deniedEvents).toHaveLength(0);

      // Grant Member access -> joins, syncs, publishes awareness
      const grantRes = await api(`/api/v1/spaces/${privSpace!.id}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({ isPrivate: true, memberUserIds: [seed.memberUserId] })
      });
      expect(grantRes.status).toBe(200);

      const pAdminSync = waitForWsEvent(wsAdminPriv, (m) => m.type === 'yjs:sync_state' && m.pageId === privPage.id);
      const pMemberSync = waitForWsEvent(wsMemberPriv, (m) => m.type === 'yjs:sync_state' && m.pageId === privPage.id);
      wsAdminPriv.send(JSON.stringify({ type: 'yjs:sync_request', pageId: privPage.id }));
      wsMemberPriv.send(JSON.stringify({ type: 'yjs:sync_request', pageId: privPage.id }));
      await Promise.all([pAdminSync, pMemberSync]);

      const mDoc = new Y.Doc();
      const mAw = new Awareness(mDoc);
      mAw.setLocalState({ user: { name: 'Member', color: '#1b7f4d' } });
      const pAdminAw = waitForWsEvent(wsAdminPriv, (m) => m.type === 'yjs:awareness' && m.pageId === privPage.id);
      wsMemberPriv.send(
        JSON.stringify({
          type: 'yjs:awareness',
          pageId: privPage.id,
          update: toB64(encodeAwarenessUpdate(mAw, [mDoc.clientID])),
          epoch: 1
        })
      );
      await pAdminAw;

      // Revoke Member -> immediately evicted + awareness cursor removed on Admin!
      const pAdminRemoval = waitForWsEvent(wsAdminPriv, (m) => m.type === 'yjs:awareness' && m.pageId === privPage.id);
      const revokeRes = await api(`/api/v1/spaces/${privSpace!.id}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({ isPrivate: true, memberUserIds: [] })
      });
      expect(revokeRes.status).toBe(200);
      await pAdminRemoval;

      // Post-revocation yjs:update from Member is dropped
      mDoc.getText('body').insert(0, 'REVOKED_LEAK');
      const leakedAfterRevoke: unknown[] = [];
      const adminPostRevokeListener = (raw: WebSocket.RawData) => {
        const msg = JSON.parse(raw.toString('utf8')) as { type: string };
        if (msg.type === 'yjs:update') leakedAfterRevoke.push(msg);
      };
      wsAdminPriv.on('message', adminPostRevokeListener);
      wsMemberPriv.send(
        JSON.stringify({
          type: 'yjs:update',
          pageId: privPage.id,
          update: toB64(Y.encodeStateAsUpdate(mDoc)),
          epoch: 1
        })
      );
      await barrierPing(wsMemberPriv);
      await barrierPing(wsAdminPriv);
      wsAdminPriv.off('message', adminPostRevokeListener);
      expect(leakedAfterRevoke).toHaveLength(0);

      mAw.destroy();
      mDoc.destroy();
    } finally {
      wsAdminPriv.close();
      wsMemberPriv.close();
    }
  });

  it('4. rejects stale epochs, survives malformed base64 / corrupted binary updates & corrupted DB ydoc, and isolates Yjs vs control rate-limit buckets', async () => {
    const page = await createTestPage('Resilience & Rate Limit Page');

    // Write corrupted binary bytes directly to pages.ydoc in PG16 to verify recovery
    await conn.db
      .update(pages)
      .set({ ydoc: Buffer.from([0xff, 0xfe, 0xfd, 0xfc, 0x01, 0x02]) })
      .where(eq(pages.id, page.id));

    const wsA = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    const wsB = await openWs(wsBaseUrl, { Authorization: `Bearer ${memberToken}` });

    try {
      const pSyncA = waitForWsEvent(wsA, (m) => m.type === 'yjs:sync_state' && m.pageId === page.id);
      wsA.send(JSON.stringify({ type: 'yjs:sync_request', pageId: page.id }));
      const syncA = await pSyncA;
      // Gracefully recovered from corrupted DB ydoc
      expect(syncA.isSeeded).toBe(false);
      expect(syncA.shouldSeed).toBe(true);
      expect(syncA.epoch).toBe(1);

      const pSyncB = waitForWsEvent(wsB, (m) => m.type === 'yjs:sync_state' && m.pageId === page.id);
      wsB.send(JSON.stringify({ type: 'yjs:sync_request', pageId: page.id }));
      await pSyncB;

      // Send malformed base64, invalid Yjs binary, and invalid awareness -> hub stays healthy and socket stays open
      wsA.send(JSON.stringify({ type: 'yjs:update', pageId: page.id, update: 'not valid base64!!!', epoch: 1 }));
      wsA.send(
        JSON.stringify({
          type: 'yjs:update',
          pageId: page.id,
          update: Buffer.from([0xff, 0xfe, 0xfd, 0xfc]).toString('base64'),
          epoch: 1
        })
      );
      wsA.send(
        JSON.stringify({
          type: 'yjs:awareness',
          pageId: page.id,
          update: Buffer.from([0xff, 0xfe, 0xfd]).toString('base64'),
          epoch: 1
        })
      );
      await barrierPing(wsA);
      expect(wsA.readyState).toBe(WebSocket.OPEN);

      // Dedicated Yjs rate-limit bucket allows 50 rapid valid typing updates without 1008 close
      const docA = new Y.Doc();
      let prevSv = Y.encodeStateVector(docA);
      let receivedCount = 0;
      const allReceived = new Promise<void>((resolve) => {
        const onMsg = (raw: WebSocket.RawData) => {
          const parsed = JSON.parse(raw.toString('utf8')) as { type: string; pageId?: string };
          if (parsed.type === 'yjs:update' && parsed.pageId === page.id) {
            receivedCount += 1;
            if (receivedCount >= 50) {
              wsB.off('message', onMsg);
              resolve();
            }
          }
        };
        wsB.on('message', onMsg);
      });

      for (let i = 0; i < 50; i += 1) {
        docA.getText('body').insert(i, 'a');
        const diff = Y.encodeStateAsUpdate(docA, prevSv);
        prevSv = Y.encodeStateVector(docA);
        wsA.send(JSON.stringify({ type: 'yjs:update', pageId: page.id, update: toB64(diff), epoch: 1 }));
      }
      await allReceived;
      expect(wsA.readyState).toBe(WebSocket.OPEN);
      expect(receivedCount).toBe(50);

      // Control-frame flood (> 20 burst pings) on a fresh socket STILL closes with 1008
      const wsFlood = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
      const floodClosed = waitForClose(wsFlood);
      for (let i = 0; i < 25; i += 1) {
        if (wsFlood.readyState === WebSocket.OPEN) {
          wsFlood.send(JSON.stringify({ type: 'ping' }));
        }
      }
      expect((await floodClosed).code).toBe(1008);

      // Trigger REST content reset -> epoch advances 1 -> 2; pre-reset epoch:1 update MUST be dropped
      const pReset = waitForWsEvent(wsA, (m) => m.type === 'yjs:reset' && m.pageId === page.id);
      const restPatch = await api(`/api/v1/pages/${page.id}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({
          contentJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'REST Authoritative' }] }] },
          rowVersion: page.rowVersion
        })
      });
      expect(restPatch.status).toBe(200);
      const resetEvt = await pReset;
      expect(resetEvt.epoch).toBe(2);
      expect(resetEvt.reason).toBe('rest_update');

      // Resync wsB at epoch 2, while wsA sends a stale epoch:1 update -> dropped!
      const pSyncB2 = waitForWsEvent(wsB, (m) => m.type === 'yjs:sync_state' && m.pageId === page.id && m.epoch === 2);
      wsB.send(JSON.stringify({ type: 'yjs:sync_request', pageId: page.id }));
      await pSyncB2;

      const staleLeaks: unknown[] = [];
      const staleListener = (raw: WebSocket.RawData) => {
        const msg = JSON.parse(raw.toString('utf8')) as { type: string };
        if (msg.type === 'yjs:update') staleLeaks.push(msg);
      };
      wsB.on('message', staleListener);
      docA.getText('body').insert(0, 'STALE_ZOMBIE');
      wsA.send(
        JSON.stringify({
          type: 'yjs:update',
          pageId: page.id,
          update: toB64(Y.encodeStateAsUpdate(docA)),
          epoch: 1
        })
      );
      await barrierPing(wsA);
      await barrierPing(wsB);
      wsB.off('message', staleListener);
      expect(staleLeaks).toHaveLength(0);
      docA.destroy();
    } finally {
      wsA.close();
      wsB.close();
    }
  });

  it('5. supports conflict-free yjsSnapshot persistence with anti-spoofing, preserves ydoc on metadata-only PATCH, and broadcasts yjs:reset on REST, Version Restore, and Agent page/task updates', async () => {
    const page = await createTestPage('Coexistence Matrix Page');
    let currentRowVersion = page.rowVersion;

    const wsAdmin = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    try {
      // Sync & seed room at epoch 1
      const pSync1 = waitForWsEvent(wsAdmin, (m) => m.type === 'yjs:sync_state' && m.pageId === page.id);
      wsAdmin.send(JSON.stringify({ type: 'yjs:sync_request', pageId: page.id }));
      const sync1 = await pSync1;
      expect(sync1.epoch).toBe(1);

      const yDoc = new Y.Doc();
      yDoc.getText('body').insert(0, 'Seeded Live Content');
      wsAdmin.send(
        JSON.stringify({
          type: 'yjs:update',
          pageId: page.id,
          update: toB64(Y.encodeStateAsUpdate(yDoc)),
          epoch: 1,
          isSeed: true
        })
      );
      await barrierPing(wsAdmin);

      // Wait for ydoc to persist
      const persisted1 = await waitForDbCondition(async () => {
        const r = await conn.db.select({ ydoc: pages.ydoc }).from(pages).where(eq(pages.id, page.id)).limit(1);
        return Boolean(r[0]?.ydoc && r[0].ydoc.byteLength > 0);
      });
      expect(persisted1).toBe(true);

      // 5a. Metadata-only PATCH (title) MUST NOT clear ydoc or emit yjs:reset
      const unexpectedResets: unknown[] = [];
      const onResetCheck = (raw: WebSocket.RawData) => {
        const msg = JSON.parse(raw.toString('utf8')) as { type: string };
        if (msg.type === 'yjs:reset') unexpectedResets.push(msg);
      };
      wsAdmin.on('message', onResetCheck);

      const titleRes = await api(`/api/v1/pages/${page.id}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({ title: 'Renamed Without Reset', rowVersion: currentRowVersion })
      });
      expect(titleRes.status).toBe(200);
      currentRowVersion = (titleRes.json.page as { rowVersion: number }).rowVersion;
      await barrierPing(wsAdmin);
      expect(unexpectedResets).toHaveLength(0);

      const afterTitleRow = (await conn.db.select({ ydoc: pages.ydoc }).from(pages).where(eq(pages.id, page.id)).limit(1))[0]!;
      expect(afterTitleRow.ydoc).not.toBeNull();

      // 5b. Spoofed yjsSnapshot from Member NOT subscribed to room -> 409 VERSION_CONFLICT
      const snapshotDoc = {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Converged Yjs Snapshot' }] }]
      };
      const spoofRes = await api(`/api/v1/pages/${page.id}`, {
        method: 'PATCH',
        token: memberToken,
        body: JSON.stringify({
          contentJson: snapshotDoc,
          rowVersion: currentRowVersion,
          yjsSnapshot: true,
          yjsEpoch: 1
        })
      });
      expect(spoofRes.status).toBe(409);
      expect(spoofRes.json.currentRowVersion).toBe(currentRowVersion);

      // 5c. Stale yjsEpoch from active Admin -> 409 VERSION_CONFLICT
      const staleEpochRes = await api(`/api/v1/pages/${page.id}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({
          contentJson: snapshotDoc,
          rowVersion: currentRowVersion,
          yjsSnapshot: true,
          yjsEpoch: 99
        })
      });
      expect(staleEpochRes.status).toBe(409);

      // 5d. Valid active Admin yjsSnapshot -> 200, persists contentJson & plainText WITHOUT clearing ydoc or emitting yjs:reset!
      const snapRes = await api(`/api/v1/pages/${page.id}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({
          contentJson: snapshotDoc,
          rowVersion: 1, // Deliberately stale rowVersion — conflict-free for active Yjs epoch!
          yjsSnapshot: true,
          yjsEpoch: 1
        })
      });
      expect(snapRes.status).toBe(200);
      const snapPage = snapRes.json.page as { rowVersion: number; plainText: string };
      expect(snapPage.rowVersion).toBe(currentRowVersion + 1);
      expect(snapPage.plainText).toContain('Converged Yjs Snapshot');
      expect('ydoc' in snapPage).toBe(false);
      currentRowVersion = snapPage.rowVersion;

      // Identical second snapshot fast-paths 200 without bumping rowVersion
      const noopSnapRes = await api(`/api/v1/pages/${page.id}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({
          contentJson: snapshotDoc,
          rowVersion: currentRowVersion,
          yjsSnapshot: true,
          yjsEpoch: 1
        })
      });
      expect(noopSnapRes.status).toBe(200);
      expect((noopSnapRes.json.page as { rowVersion: number }).rowVersion).toBe(currentRowVersion);

      await barrierPing(wsAdmin);
      wsAdmin.off('message', onResetCheck);
      expect(unexpectedResets).toHaveLength(0);
      const afterSnapRow = (await conn.db.select({ ydoc: pages.ydoc }).from(pages).where(eq(pages.id, page.id)).limit(1))[0]!;
      expect(afterSnapRow.ydoc).not.toBeNull();

      // 5e. Manual version snapshot + version restore -> clears ydoc=NULL & emits yjs:reset(version_restore, epoch: 2)
      const manualVerRes = await api(`/api/v1/pages/${page.id}/versions`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({})
      });
      expect(manualVerRes.status).toBe(201);
      const versionId = (manualVerRes.json.version as { id: string }).id;

      const pRestoreReset = waitForWsEvent(wsAdmin, (m) => m.type === 'yjs:reset' && m.pageId === page.id);
      const restoreRes = await api(`/api/v1/pages/${page.id}/versions/${versionId}/restore`, {
        method: 'POST',
        token: adminToken
      });
      expect(restoreRes.status).toBe(200);
      expect('ydoc' in (restoreRes.json.page as Record<string, unknown>)).toBe(false);
      const restoreResetEvt = await pRestoreReset;
      expect(restoreResetEvt.reason).toBe('version_restore');
      expect(restoreResetEvt.epoch).toBe(2);

      const afterRestoreRow = (await conn.db.select({ ydoc: pages.ydoc }).from(pages).where(eq(pages.id, page.id)).limit(1))[0]!;
      expect(afterRestoreRow.ydoc).toBeNull();

      // Re-sync & seed at epoch 2, then test Agent PATCH /agent/pages/:id + Idempotency-Key replay!
      const pSync2 = waitForWsEvent(wsAdmin, (m) => m.type === 'yjs:sync_state' && m.pageId === page.id && m.epoch === 2);
      wsAdmin.send(JSON.stringify({ type: 'yjs:sync_request', pageId: page.id }));
      await pSync2;

      const pAgentReset = waitForWsEvent(wsAdmin, (m) => m.type === 'yjs:reset' && m.pageId === page.id);
      const idemKey = `m4b-agent-page-${Date.now()}`;
      const agentPatchRes = await api(`/api/v1/agent/pages/${page.id}`, {
        method: 'PATCH',
        apiKey: agentKeyPlain,
        idempotencyKey: idemKey,
        body: JSON.stringify({ appendMarkdown: '\n\nAgent appended section.' })
      });
      expect(agentPatchRes.status).toBe(200);
      expect('ydoc' in (agentPatchRes.json.page as Record<string, unknown>)).toBe(false);
      const agentResetEvt = await pAgentReset;
      expect(agentResetEvt.reason).toBe('agent_update');
      expect(agentResetEvt.epoch).toBe(3);

      // Replaying the same Idempotency-Key MUST NOT emit a second yjs:reset
      const replayResets: unknown[] = [];
      const onReplayCheck = (raw: WebSocket.RawData) => {
        const msg = JSON.parse(raw.toString('utf8')) as { type: string };
        if (msg.type === 'yjs:reset') replayResets.push(msg);
      };
      wsAdmin.on('message', onReplayCheck);
      const replayRes = await api(`/api/v1/agent/pages/${page.id}`, {
        method: 'PATCH',
        apiKey: agentKeyPlain,
        idempotencyKey: idemKey,
        body: JSON.stringify({ appendMarkdown: '\n\nAgent appended section.' })
      });
      expect(replayRes.status).toBe(200);
      expect(replayRes.headers.get('X-Idempotency-Replayed')).toBe('true');
      await barrierPing(wsAdmin);
      wsAdmin.off('message', onReplayCheck);
      expect(replayResets).toHaveLength(0);

      // 5f. Agent PATCH /agent/tasks/:taskId (replaceMarkdown) also resets the backing task page Yjs room!
      const createTaskRes = await api('/api/v1/agent/tasks', {
        method: 'POST',
        apiKey: agentKeyPlain,
        body: JSON.stringify({
          databaseId: seed.databaseId,
          title: 'Yjs Task Reset Target',
          markdown: 'Initial task spec'
        })
      });
      expect(createTaskRes.status).toBe(201);
      const taskObj = createTaskRes.json.task as { id: string; pageId: string };

      const pTaskSync = waitForWsEvent(wsAdmin, (m) => m.type === 'yjs:sync_state' && m.pageId === taskObj.pageId);
      wsAdmin.send(JSON.stringify({ type: 'yjs:sync_request', pageId: taskObj.pageId }));
      await pTaskSync;

      const pTaskReset = waitForWsEvent(wsAdmin, (m) => m.type === 'yjs:reset' && m.pageId === taskObj.pageId);
      const taskPatchRes = await api(`/api/v1/agent/tasks/${taskObj.id}`, {
        method: 'PATCH',
        apiKey: agentKeyPlain,
        body: JSON.stringify({ replaceMarkdown: 'Replaced by Agent!' })
      });
      expect(taskPatchRes.status).toBe(200);
      const taskResetEvt = await pTaskReset;
      expect(taskResetEvt.reason).toBe('agent_update');
      expect(taskResetEvt.epoch).toBe(2);

      yDoc.destroy();
    } finally {
      wsAdmin.close();
    }
  });

  it('6. [BE-1] re-nulls pages.ydoc BEFORE broadcasting yjs:reset even when an overlapping flushRoom finishes between TX commit and resetGuard.commit()', async () => {
    const pageId = '11111111-1111-4111-8111-111111111191';
    const workspaceId = seed.workspaceId;
    const logger = createLogger(true);

    let dbRow: { ydoc: Buffer | null; isLocked: boolean; rowVersion: number } = {
      ydoc: null,
      isLocked: false,
      rowVersion: 1
    };

    let releaseStalledFlush: (() => void) | null = null;
    let stallNextNonNullUpdate = false;

    const mockDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ ...dbRow }]
          })
        })
      }),
      update: () => ({
        set: (values: { ydoc?: Buffer | null }) => ({
          where: async () => {
            if (values.ydoc && stallNextNonNullUpdate) {
              stallNextNonNullUpdate = false;
              await new Promise<void>((resolve) => {
                releaseStalledFlush = resolve;
              });
            }
            if ('ydoc' in values) {
              dbRow = { ...dbRow, ydoc: values.ydoc ?? null };
            }
          }
        })
      })
    };

    let ydocAtResetBroadcast: Buffer | null | 'not_called' = 'not_called';
    const mgr = new YjsRoomManager(
      mockDb as unknown as DbConnection['db'],
      logger,
      {
        sendDirect: () => undefined,
        broadcastPageReset: () => {
          ydocAtResetBroadcast = dbRow.ydoc;
        },
        broadcastAwarenessRemoval: () => undefined
      },
      { flushDebounceMs: 10_000, idleEvictMs: 30 }
    );

    try {
      const fakeWs = { readyState: WebSocket.OPEN } as unknown as WebSocket;
      const sync1 = await mgr.handleSyncRequest(fakeWs, {
        pageId,
        workspaceId,
        userId: seed.adminUserId,
        role: 'admin',
        rowVersion: 1,
        isLocked: false
      });
      expect(sync1?.shouldSeed).toBe(true);

      const zombieDoc = new Y.Doc();
      zombieDoc.getText('body').insert(0, 'PRE_RESET_ZOMBIE_CONTENT');
      const applied = mgr.applyClientUpdate(fakeWs, {
        pageId,
        role: 'admin',
        isLocked: false,
        updateBase64: toB64(Y.encodeStateAsUpdate(zombieDoc)),
        epoch: 1,
        isSeed: true
      });
      expect(applied.applied).toBe(true);
      zombieDoc.destroy();

      // Start an in-flight flushRoom stalled in PG (simulating row-lock contention)
      const roomRef = (mgr as unknown as { rooms: Map<string, { isPersisting: boolean }> }).rooms.get(pageId)!;
      stallNextNonNullUpdate = true;
      const flushPromise = mgr.flushRoom(roomRef as never);
      await new Promise((r) => setTimeout(r, 10));
      expect(roomRef.isPersisting).toBe(true);
      expect(releaseStalledFlush).not.toBeNull();

      // Mutation TX begins reset, writes ydoc = NULL, and commits (releasing row lock)
      const guard = mgr.beginReset(pageId);
      dbRow = { ...dbRow, ydoc: null, rowVersion: 2 };

      // Stalled flush unblocks and overwrites DB BEFORE resetGuard.commit() runs (e.g. during resolveSpaceBroadcastScope)
      releaseStalledFlush!();
      await flushPromise;
      expect(roomRef.isPersisting).toBe(false);
      expect(dbRow.ydoc).not.toBeNull();

      // commit() MUST detect the overlapping flush via persistSeq, re-null DB BEFORE broadcastPageReset!
      await guard.commit({
        workspaceId,
        rowVersion: 2,
        reason: 'rest_update',
        actorId: seed.adminUserId
      });
      expect(ydocAtResetBroadcast).toBeNull();
      expect(dbRow.ydoc).toBeNull();

      // Evict room and reopen -> must NOT resurrect pre-reset zombie content!
      mgr.detachSocket(fakeWs, pageId, { revokeGrace: true });
      await new Promise((r) => setTimeout(r, 80));

      const freshWs = { readyState: WebSocket.OPEN } as unknown as WebSocket;
      const sync2 = await mgr.handleSyncRequest(freshWs, {
        pageId,
        workspaceId,
        userId: seed.adminUserId,
        role: 'admin',
        rowVersion: 2,
        isLocked: false
      });
      expect(sync2?.isSeeded).toBe(false);
      expect(sync2?.shouldSeed).toBe(true);
      const checkDoc = new Y.Doc();
      Y.applyUpdate(checkDoc, fromB64(sync2!.update));
      expect(checkDoc.getText('body').toString()).toBe('');
      checkDoc.destroy();
    } finally {
      await mgr.close();
    }
  });

  it('7. [BE-2] rejects non-seeder yjs:update (even without isSeed:true) while room is unseeded, preserving legitimate seeder content', async () => {
    const page = await createTestPage('BE2 Cold-Start Seeder Protection');
    const wsA = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    const wsB = await openWs(wsBaseUrl, { Authorization: `Bearer ${memberToken}` });

    try {
      const pSyncA = waitForWsEvent(wsA, (m) => m.type === 'yjs:sync_state' && m.pageId === page.id);
      const pSyncB = waitForWsEvent(wsB, (m) => m.type === 'yjs:sync_state' && m.pageId === page.id);
      wsA.send(JSON.stringify({ type: 'yjs:sync_request', pageId: page.id }));
      wsB.send(JSON.stringify({ type: 'yjs:sync_request', pageId: page.id }));
      const [syncA, syncB] = await Promise.all([pSyncA, pSyncB]);

      const seederWs = syncA.shouldSeed ? wsA : wsB;
      const nonSeederWs = syncA.shouldSeed ? wsB : wsA;

      // Non-seeder sends yjs:update with isSeed omitted AND with isSeed:false -> both MUST be dropped!
      const hijackDoc = new Y.Doc();
      hijackDoc.getText('body').insert(0, 'PREMATURE_NON_SEEDER_HIJACK');
      const hijackBytes = toB64(Y.encodeStateAsUpdate(hijackDoc));
      hijackDoc.destroy();

      const leakedToSeeder: unknown[] = [];
      const onSeederMsg = (raw: WebSocket.RawData) => {
        const parsed = JSON.parse(raw.toString('utf8')) as { type: string };
        if (parsed.type === 'yjs:update') leakedToSeeder.push(parsed);
      };
      seederWs.on('message', onSeederMsg);

      nonSeederWs.send(JSON.stringify({ type: 'yjs:update', pageId: page.id, update: hijackBytes, epoch: 1 }));
      nonSeederWs.send(
        JSON.stringify({ type: 'yjs:update', pageId: page.id, update: hijackBytes, epoch: 1, isSeed: false })
      );
      await barrierPing(nonSeederWs);
      await barrierPing(seederWs);
      seederWs.off('message', onSeederMsg);
      expect(leakedToSeeder).toHaveLength(0);

      // Legitimate elected seeder seeds existing DB content -> MUST succeed and broadcast to nonSeederWs!
      const legitDoc = new Y.Doc();
      legitDoc.getText('body').insert(0, 'EXISTING_DB_CONTENT_PRESERVED');
      const pPeerGetsSeed = waitForWsEvent(nonSeederWs, (m) => m.type === 'yjs:update' && m.pageId === page.id);
      seederWs.send(
        JSON.stringify({
          type: 'yjs:update',
          pageId: page.id,
          update: toB64(Y.encodeStateAsUpdate(legitDoc)),
          epoch: 1,
          isSeed: true
        })
      );
      const seedRecv = await pPeerGetsSeed;
      const peerCheckDoc = new Y.Doc();
      Y.applyUpdate(peerCheckDoc, fromB64(seedRecv.update as string));
      expect(peerCheckDoc.getText('body').toString()).toBe('EXISTING_DB_CONTENT_PRESERVED');
      expect(peerCheckDoc.getText('body').toString()).not.toContain('PREMATURE_NON_SEEDER_HIJACK');
      legitDoc.destroy();
      peerCheckDoc.destroy();
    } finally {
      wsA.close();
      wsB.close();
    }
  });

  it('8. [BE-3] blocks stale-clock awareness cap bypass & ghost cursors and rejects unowned removals without meta leak or clock poisoning', async () => {
    const pageId = '11111111-1111-4111-8111-111111111193';
    const workspaceId = seed.workspaceId;
    const logger = createLogger(true);

    const encodeRawAwareness = (clientId: number, clock: number, state: Record<string, unknown> | null): string => {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 1);
      encoding.writeVarUint(enc, clientId);
      encoding.writeVarUint(enc, clock);
      encoding.writeVarString(enc, JSON.stringify(state));
      return toB64(encoding.toUint8Array(enc));
    };

    const mockDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ ydoc: null, isLocked: false, rowVersion: 1 }]
          })
        })
      }),
      update: () => ({ set: () => ({ where: async () => undefined }) })
    };

    const removalBroadcasts: unknown[] = [];
    const mgr = new YjsRoomManager(
      mockDb as unknown as DbConnection['db'],
      logger,
      {
        sendDirect: () => undefined,
        broadcastPageReset: () => undefined,
        broadcastAwarenessRemoval: (_pid, evt) => removalBroadcasts.push(evt)
      },
      { idleEvictMs: 5000 }
    );

    try {
      const wsA = { readyState: WebSocket.OPEN } as unknown as WebSocket;
      const wsB = { readyState: WebSocket.OPEN } as unknown as WebSocket;
      await mgr.handleSyncRequest(wsA, {
        pageId,
        workspaceId,
        userId: seed.adminUserId,
        role: 'admin',
        rowVersion: 1,
        isLocked: false
      });
      await mgr.handleSyncRequest(wsB, {
        pageId,
        workspaceId,
        userId: seed.memberUserId,
        role: 'member',
        rowVersion: 1,
        isLocked: false
      });

      const roomRef = (
        mgr as unknown as { rooms: Map<string, { awareness: Awareness }> }
      ).rooms.get(pageId)!;

      // Register 8 live cursors at clock=5, then attempt stale-clock removal (clock=1) for all 8
      for (let i = 0; i < 8; i += 1) {
        const cid = 5000 + i;
        expect(
          mgr.applyClientAwareness(wsA, {
            pageId,
            updateBase64: encodeRawAwareness(cid, 5, { user: { name: `C${i}` } }),
            epoch: 1
          }).applied
        ).toBe(true);
        // Stale-clock removal leaves cursor live in awareness.states, so it MUST stay counted toward cap
        expect(
          mgr.applyClientAwareness(wsA, {
            pageId,
            updateBase64: encodeRawAwareness(cid, 1, null),
            epoch: 1
          }).applied
        ).toBe(true);
        expect(roomRef.awareness.states.has(cid)).toBe(true);
      }

      // 9th cursor MUST be rejected (no cap bypass!)
      const ninth = mgr.applyClientAwareness(wsA, {
        pageId,
        updateBase64: encodeRawAwareness(5008, 5, { user: { name: 'Bypass' } }),
        epoch: 1
      });
      expect(ninth).toEqual({ applied: false, reason: 'too_many_awareness_clients' });

      // Detaching wsA MUST clean up ALL 8 cursors and broadcast removal (zero ghost cursors!)
      mgr.detachSocket(wsA, pageId);
      expect(removalBroadcasts.length).toBeGreaterThanOrEqual(1);
      for (let i = 0; i < 8; i += 1) {
        expect(roomRef.awareness.states.has(5000 + i)).toBe(false);
      }

      // Unowned high-clock removal MUST be rejected BEFORE applyAwarenessUpdate (zero meta leak & zero clock poisoning!)
      const metaSizeBefore = roomRef.awareness.meta.size;
      const unownedRemoval = mgr.applyClientAwareness(wsB, {
        pageId,
        updateBase64: encodeRawAwareness(77000, 9999999, null),
        epoch: 1
      });
      expect(unownedRemoval).toEqual({ applied: false, reason: 'unowned_awareness_client_id' });
      expect(roomRef.awareness.meta.size).toBe(metaSizeBefore);
      expect(roomRef.awareness.meta.has(77000)).toBe(false);

      // Legitimate client using clientId 77000 at clock=1 succeeds cleanly!
      const legitAfter = mgr.applyClientAwareness(wsB, {
        pageId,
        updateBase64: encodeRawAwareness(77000, 1, { user: { name: 'LegitVictim' } }),
        epoch: 1
      });
      expect(legitAfter.applied).toBe(true);
      expect(roomRef.awareness.states.get(77000)).toMatchObject({ user: { name: 'LegitVictim' } });
    } finally {
      await mgr.close();
    }
  });

  it('9. [BE-4] unrefs Awareness._checkInterval, evicts abandoned rooms on early close or DB load error, and guards handleSyncRequest against concurrent reset/lock', async () => {
    const logger = createLogger(true);
    const workspaceId = seed.workspaceId;

    let failSelect = false;
    let releaseSelect: (() => void) | null = null;
    const mockDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              await new Promise<void>((resolve) => {
                releaseSelect = resolve;
              });
              if (failSelect) {
                throw new Error('simulated_db_error');
              }
              return [{ ydoc: null, isLocked: false, rowVersion: 1 }];
            }
          })
        })
      }),
      update: () => ({ set: () => ({ where: async () => undefined }) })
    };

    const mgr = new YjsRoomManager(
      mockDb as unknown as DbConnection['db'],
      logger,
      {
        sendDirect: () => undefined,
        broadcastPageReset: () => undefined,
        broadcastAwarenessRemoval: () => undefined
      },
      { idleEvictMs: 30 }
    );

    try {
      const roomsMap = (
        mgr as unknown as {
          rooms: Map<string, { awareness: Awareness; lastRowVersion: number; isLocked: boolean }>;
        }
      ).rooms;

      // 9a. Early socket close during stalled loadRoomFromDb -> room evicted & _checkInterval unref'd
      const pageEarlyClose = '11111111-1111-4111-8111-111111111194';
      const closingWs = { readyState: WebSocket.OPEN } as { readyState: number };
      const pEarly = mgr.handleSyncRequest(closingWs as unknown as WebSocket, {
        pageId: pageEarlyClose,
        workspaceId,
        userId: seed.adminUserId,
        role: 'admin',
        rowVersion: 1,
        isLocked: false
      });

      const earlyRoom = roomsMap.get(pageEarlyClose)!;
      const checkInterval = (earlyRoom.awareness as unknown as { _checkInterval?: NodeJS.Timeout })._checkInterval;
      expect(checkInterval?.hasRef?.()).toBe(false);

      closingWs.readyState = WebSocket.CLOSED;
      releaseSelect!();
      expect(await pEarly).toBeNull();

      await new Promise((r) => setTimeout(r, 80));
      expect(roomsMap.has(pageEarlyClose)).toBe(false);

      // 9b. DB load rejection -> room evicted cleanly (no memory/timer leak)
      const pageDbErr = '11111111-1111-4111-8111-111111111195';
      failSelect = true;
      const openWs1 = { readyState: WebSocket.OPEN } as unknown as WebSocket;
      const pErr = mgr.handleSyncRequest(openWs1, {
        pageId: pageDbErr,
        workspaceId,
        userId: seed.adminUserId,
        role: 'admin',
        rowVersion: 1,
        isLocked: false
      });
      releaseSelect!();
      expect(await pErr).toBeNull();
      await new Promise((r) => setTimeout(r, 80));
      expect(roomsMap.has(pageDbErr)).toBe(false);

      // 9c. Concurrent resetRoom during stalled handleSyncRequest -> returns null & preserves higher rowVersion
      const pageRace = '11111111-1111-4111-8111-111111111196';
      failSelect = false;
      const pRace = mgr.handleSyncRequest(openWs1, {
        pageId: pageRace,
        workspaceId,
        userId: seed.adminUserId,
        role: 'admin',
        rowVersion: 1,
        isLocked: false
      });
      await mgr.resetRoom(pageRace, {
        workspaceId,
        rowVersion: 5,
        reason: 'version_restore',
        actorId: seed.adminUserId
      });
      releaseSelect!();
      expect(await pRace).toBeNull();
      expect(roomsMap.get(pageRace)?.lastRowVersion).toBe(5);

      // 9d. Concurrent notifyPageLocked(true) during stalled handleSyncRequest -> isLocked NOT clobbered by stale false
      const pageLockRace = '11111111-1111-4111-8111-111111111197';
      const pLockRace = mgr.handleSyncRequest(openWs1, {
        pageId: pageLockRace,
        workspaceId,
        userId: seed.adminUserId,
        role: 'admin',
        rowVersion: 1,
        isLocked: false
      });
      mgr.notifyPageLocked(pageLockRace, true);
      releaseSelect!();
      const lockSync = await pLockRace;
      expect(lockSync?.isLocked).toBe(true);
      expect(lockSync?.canWrite).toBe(false);

      // 9e. RealtimeHub detaches socket from yjsManager if evicted from page room during handleSyncRequest await
      const hubMgr = (
        realtime as unknown as {
          yjsManager: YjsRoomManager & {
            rooms: Map<string, { subscribers: Map<WebSocket, unknown>; seedingClientWs: WebSocket | null }>;
          };
          clients: Map<WebSocket, { rooms: Set<string>; userId: string; workspaceId: string; role: 'admin' | 'member' | 'viewer' }>;
          dispatchClientMessage: (ws: WebSocket, msg: Record<string, unknown>) => Promise<void>;
        }
      );
      const evictedPage = await createTestPage('BE4 Hub Evict During Sync');
      const wsEvict = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
      try {
        await barrierPing(wsEvict);
        const origHandleSync = hubMgr.yjsManager.handleSyncRequest.bind(hubMgr.yjsManager);
        let releaseHubSync: (() => void) | null = null;
        let syncStartedResolve: (() => void) | null = null;
        const syncStarted = new Promise<void>((r) => {
          syncStartedResolve = r;
        });

        hubMgr.yjsManager.handleSyncRequest = async (wsArg, paramsArg) => {
          const res = await origHandleSync(wsArg, paramsArg);
          syncStartedResolve?.();
          await new Promise<void>((r) => {
            releaseHubSync = r;
          });
          return res;
        };

        try {
          wsEvict.send(JSON.stringify({ type: 'yjs:sync_request', pageId: evictedPage.id }));
          await syncStarted;
          // Simulate room eviction (e.g. prunePageRoom) occurring while handleSyncRequest is suspended
          for (const [sock, meta] of hubMgr.clients.entries()) {
            if (meta.rooms.has(`page:${evictedPage.id}`)) {
              meta.rooms.delete(`page:${evictedPage.id}`);
              void sock;
            }
          }
          releaseHubSync!();
          await barrierPing(wsEvict);
          const roomAfter = hubMgr.yjsManager.rooms.get(evictedPage.id);
          expect(roomAfter?.subscribers.size ?? 0).toBe(0);
          expect(roomAfter?.seedingClientWs ?? null).toBeNull();
        } finally {
          hubMgr.yjsManager.handleSyncRequest = origHandleSync;
        }
      } finally {
        wsEvict.close();
      }
    } finally {
      await mgr.close();
    }
  });

  it('10. [BE-5] revokes isActiveYjsEditor grace immediately on syncUserAccess private-space eviction, revokeUserTokenVersion, and detached demotion to viewer', async () => {
    // 10a. Private-space eviction via syncUserAccess revokes isActiveYjsEditor immediately
    const [privSpace] = await conn.db
      .insert(spaces)
      .values({
        workspaceId: seed.workspaceId,
        name: 'BE5 Grace Private Space',
        slug: `be5-grace-priv-${Date.now()}`,
        icon: 'lock',
        isPrivate: true,
        position: 'z9'
      })
      .returning();

    const grantRes = await api(`/api/v1/spaces/${privSpace!.id}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ isPrivate: true, memberUserIds: [seed.memberUserId] })
    });
    expect(grantRes.status).toBe(200);

    const privPage = await createTestPage('BE5 Private Grace Doc', privSpace!.id, adminToken);
    const wsMember = await openWs(wsBaseUrl, { Authorization: `Bearer ${memberToken}` });

    try {
      const pSync = waitForWsEvent(wsMember, (m) => m.type === 'yjs:sync_state' && m.pageId === privPage.id);
      wsMember.send(JSON.stringify({ type: 'yjs:sync_request', pageId: privPage.id }));
      const syncMsg = await pSync;
      const seedDoc = new Y.Doc();
      seedDoc.getText('body').insert(0, 'Private seed');
      wsMember.send(
        JSON.stringify({
          type: 'yjs:update',
          pageId: privPage.id,
          update: toB64(Y.encodeStateAsUpdate(seedDoc)),
          epoch: syncMsg.epoch,
          isSeed: true
        })
      );
      seedDoc.destroy();
      await barrierPing(wsMember);

      expect(realtime.isActiveYjsEditor(privPage.id, seed.memberUserId, seed.workspaceId, 1)).toBe(true);

      // Remove member from private space in DB & invoke syncUserAccess -> MUST immediately revoke grace!
      const revokeRes = await api(`/api/v1/spaces/${privSpace!.id}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({ isPrivate: true, memberUserIds: [] })
      });
      expect(revokeRes.status).toBe(200);
      await realtime.syncUserAccess(seed.workspaceId, seed.memberUserId);
      expect(realtime.isActiveYjsEditor(privPage.id, seed.memberUserId, seed.workspaceId, 1)).toBe(false);
    } finally {
      wsMember.close();
    }

    // 10b. revokeUserTokenVersion revokes isActiveYjsEditor immediately (no 5s grace window)
    const pubPage = await createTestPage('BE5 Token & Demotion Doc');
    const wsMember2 = await openWs(wsBaseUrl, { Authorization: `Bearer ${memberToken}` });
    try {
      const pSync = waitForWsEvent(wsMember2, (m) => m.type === 'yjs:sync_state' && m.pageId === pubPage.id);
      wsMember2.send(JSON.stringify({ type: 'yjs:sync_request', pageId: pubPage.id }));
      await pSync;

      const seedDoc = new Y.Doc();
      seedDoc.getText('body').insert(0, 'Public seed');
      wsMember2.send(
        JSON.stringify({
          type: 'yjs:update',
          pageId: pubPage.id,
          update: toB64(Y.encodeStateAsUpdate(seedDoc)),
          epoch: 1,
          isSeed: true
        })
      );
      seedDoc.destroy();
      await barrierPing(wsMember2);

      expect(realtime.isActiveYjsEditor(pubPage.id, seed.memberUserId, seed.workspaceId, 1)).toBe(true);

      const closedP = waitForClose(wsMember2);
      realtime.revokeUserTokenVersion(seed.memberUserId, 999);
      await closedP;
      expect(realtime.isActiveYjsEditor(pubPage.id, seed.memberUserId, seed.workspaceId, 1)).toBe(false);
    } finally {
      wsMember2.close();
    }

    // 10c. Graceful detach (creates 5s grace) followed by role demotion to 'viewer' via syncUserAccess (with 0 sockets!) revokes grace!
    const wsMember3 = await openWs(wsBaseUrl, { Authorization: `Bearer ${memberToken}` });
    try {
      const pSync = waitForWsEvent(wsMember3, (m) => m.type === 'yjs:sync_state' && m.pageId === pubPage.id);
      wsMember3.send(JSON.stringify({ type: 'yjs:sync_request', pageId: pubPage.id }));
      await pSync;
      expect(realtime.isActiveYjsEditor(pubPage.id, seed.memberUserId, seed.workspaceId, 1)).toBe(true);

      // Graceful close puts member into 5s detached grace window
      const closedGraceP = waitForClose(wsMember3);
      wsMember3.close();
      await closedGraceP;
      expect(realtime.isActiveYjsEditor(pubPage.id, seed.memberUserId, seed.workspaceId, 1)).toBe(true);

      // Demote member to viewer in DB and call syncUserAccess while member has 0 open sockets
      await conn.db
        .update(workspaceMembers)
        .set({ role: 'viewer' })
        .where(
          and(
            eq(workspaceMembers.workspaceId, seed.workspaceId),
            eq(workspaceMembers.userId, seed.memberUserId)
          )
        );
      try {
        await realtime.syncUserAccess(seed.workspaceId, seed.memberUserId);
        expect(realtime.isActiveYjsEditor(pubPage.id, seed.memberUserId, seed.workspaceId, 1)).toBe(false);
      } finally {
        // Restore member role for any subsequent suite isolation
        await conn.db
          .update(workspaceMembers)
          .set({ role: 'member' })
          .where(
            and(
              eq(workspaceMembers.workspaceId, seed.workspaceId),
              eq(workspaceMembers.userId, seed.memberUserId)
            )
          );
      }
    } finally {
      wsMember3.close();
    }
  });

  it('11. [R2-B1] keeps pendingResets elevated across await reNullTask, blocks early nextEpoch sync/seed, and re-nulls DB even when evictIdleRoom overlaps stalled flush', async () => {
    const logger = createLogger(true);
    const workspaceId = seed.workspaceId;

    // 11a. evictIdleRoom overlaps commitReset while epoch-1 flush is stalled on DB
    {
      const pageId = '11111111-1111-4111-8111-111111111201';
      const dbRow: { ydoc: Buffer | null; isLocked: boolean; rowVersion: number } = {
        ydoc: null,
        isLocked: false,
        rowVersion: 1
      };
      let releaseStalledFlush: (() => void) | null = null;
      let stallNextNonNullWrite = true;

      const mockDb = {
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [{ ...dbRow }]
            })
          })
        }),
        update: () => ({
          set: (vals: { ydoc?: Buffer | null }) => ({
            where: async () => {
              if (vals.ydoc instanceof Buffer && stallNextNonNullWrite) {
                stallNextNonNullWrite = false;
                await new Promise<void>((resolve) => {
                  releaseStalledFlush = resolve;
                });
              }
              if ('ydoc' in vals) {
                dbRow.ydoc = vals.ydoc ?? null;
              }
            }
          })
        })
      };

      let ydocAtBroadcast: Buffer | null | undefined;
      const mgr = new YjsRoomManager(
        mockDb as unknown as DbConnection['db'],
        logger,
        {
          sendDirect: () => undefined,
          broadcastPageReset: () => {
            ydocAtBroadcast = dbRow.ydoc;
          },
          broadcastAwarenessRemoval: () => undefined
        },
        { flushDebounceMs: 5000, idleEvictMs: 25 }
      );

      try {
        const ws1 = { readyState: WebSocket.OPEN } as unknown as WebSocket;
        await mgr.handleSyncRequest(ws1, {
          pageId,
          workspaceId,
          userId: seed.adminUserId,
          role: 'admin',
          rowVersion: 1,
          isLocked: false
        });

        const zombieDoc = new Y.Doc();
        zombieDoc.getText('body').insert(0, 'IDLE_EVICT_ZOMBIE');
        expect(
          mgr.applyClientUpdate(ws1, {
            pageId,
            role: 'admin',
            isLocked: false,
            updateBase64: toB64(Y.encodeStateAsUpdate(zombieDoc)),
            epoch: 1,
            isSeed: true
          }).applied
        ).toBe(true);
        zombieDoc.destroy();

        const roomRef = (mgr as unknown as { rooms: Map<string, { destroyed: boolean; pendingResets: number }> }).rooms.get(pageId)!;
        const stalledFlushP = mgr.flushRoom(roomRef as never);
        // Wait until stalled flush enters DB write
        await new Promise((r) => setTimeout(r, 15));
        expect(releaseStalledFlush).not.toBeNull();

        // Last socket detaches and idleTimer triggers evictIdleRoom which awaits room.persistChain
        mgr.detachSocket(ws1, pageId, { revokeGrace: true });
        await new Promise((r) => setTimeout(r, 45));

        const guard = mgr.beginReset(pageId);
        // Simulate committing TX nulling pages.ydoc
        dbRow.ydoc = null;
        dbRow.rowVersion = 2;
        const commitP = guard.commit({
          workspaceId,
          rowVersion: 2,
          reason: 'rest_update',
          actorId: seed.adminUserId
        });

        // Release stalled epoch-1 flush (writes stale IDLE_EVICT_ZOMBIE bytes to dbRow.ydoc)
        releaseStalledFlush!();
        await Promise.all([stalledFlushP, commitP]);

        // MUST have re-nulled pages.ydoc BEFORE broadcastPageReset!
        expect(ydocAtBroadcast).toBeNull();
        expect(dbRow.ydoc).toBeNull();

        // Wait for idle eviction after pendingResets drops to 0 -> room must not leak and reopen must NOT resurrect zombie!
        await new Promise((r) => setTimeout(r, 70));
        expect((mgr as unknown as { rooms: Map<string, unknown> }).rooms.has(pageId)).toBe(false);

        const wsFresh = { readyState: WebSocket.OPEN } as unknown as WebSocket;
        const reopenSync = await mgr.handleSyncRequest(wsFresh, {
          pageId,
          workspaceId,
          userId: seed.adminUserId,
          role: 'admin',
          rowVersion: 2,
          isLocked: false
        });
        expect(reopenSync?.isSeeded).toBe(false);
        expect(reopenSync?.shouldSeed).toBe(true);
        const checkDoc = new Y.Doc();
        Y.applyUpdate(checkDoc, fromB64(reopenSync!.update));
        expect(checkDoc.getText('body').toString()).toBe('');
        checkDoc.destroy();
      } finally {
        await mgr.close();
      }
    }

    // 11b. New client syncing during await reNullTask is blocked by room.loadPromise until pages.ydoc = NULL commits
    {
      const pageId = '11111111-1111-4111-8111-111111111202';
      const dbRow: { ydoc: Buffer | null; isLocked: boolean; rowVersion: number } = {
        ydoc: null,
        isLocked: false,
        rowVersion: 1
      };
      let releaseStalledFlush: (() => void) | null = null;
      let stallNextNonNullWrite = true;

      const mockDb = {
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [{ ...dbRow }]
            })
          })
        }),
        update: () => ({
          set: (vals: { ydoc?: Buffer | null }) => ({
            where: async () => {
              if (vals.ydoc instanceof Buffer && stallNextNonNullWrite) {
                stallNextNonNullWrite = false;
                await new Promise<void>((resolve) => {
                  releaseStalledFlush = resolve;
                });
              }
              if ('ydoc' in vals) {
                dbRow.ydoc = vals.ydoc ?? null;
              }
            }
          })
        })
      };

      let ydocAtBroadcast: Buffer | null | undefined;
      const mgr = new YjsRoomManager(
        mockDb as unknown as DbConnection['db'],
        logger,
        {
          sendDirect: () => undefined,
          broadcastPageReset: () => {
            ydocAtBroadcast = dbRow.ydoc;
          },
          broadcastAwarenessRemoval: () => undefined
        },
        { flushDebounceMs: 5000, idleEvictMs: 30 }
      );

      try {
        const wsA = { readyState: WebSocket.OPEN } as unknown as WebSocket;
        const wsB = { readyState: WebSocket.OPEN } as unknown as WebSocket;
        await mgr.handleSyncRequest(wsA, {
          pageId,
          workspaceId,
          userId: seed.adminUserId,
          role: 'admin',
          rowVersion: 1,
          isLocked: false
        });

        const oldDoc = new Y.Doc();
        oldDoc.getText('body').insert(0, 'OLD_EPOCH1_CONTENT');
        mgr.applyClientUpdate(wsA, {
          pageId,
          role: 'admin',
          isLocked: false,
          updateBase64: toB64(Y.encodeStateAsUpdate(oldDoc)),
          epoch: 1,
          isSeed: true
        });
        oldDoc.destroy();

        const roomRef = (mgr as unknown as { rooms: Map<string, { seeded: boolean; pendingResets: number }> }).rooms.get(pageId)!;
        const stalledFlushP = mgr.flushRoom(roomRef as never);
        await new Promise((r) => setTimeout(r, 15));

        const guard = mgr.beginReset(pageId);
        dbRow.ydoc = null;
        dbRow.rowVersion = 2;
        const commitP = guard.commit({
          workspaceId,
          rowVersion: 2,
          reason: 'version_restore',
          actorId: seed.adminUserId
        });

        // Client B tries to sync & seed nextEpoch WHILE reNullTask is awaiting the stalled epoch-1 flush
        let syncBResolved = false;
        const syncBP = mgr
          .handleSyncRequest(wsB, {
            pageId,
            workspaceId,
            userId: seed.memberUserId,
            role: 'member',
            rowVersion: 2,
            isLocked: false
          })
          .then((res) => {
            syncBResolved = true;
            return res;
          });

        await new Promise((r) => setTimeout(r, 25));
        expect(syncBResolved).toBe(false);
        expect(roomRef.seeded).toBe(false);
        expect(roomRef.pendingResets).toBeGreaterThanOrEqual(1);

        // Unblock stalled epoch-1 flush -> reNullTask re-nulls DB -> broadcastPageReset fires -> wsB sync completes
        releaseStalledFlush!();
        await Promise.all([stalledFlushP, commitP]);
        const syncB = await syncBP;

        expect(ydocAtBroadcast).toBeNull();
        expect(dbRow.ydoc).toBeNull();
        expect(roomRef.pendingResets).toBe(0);
        expect(syncB?.epoch).toBe(2);
        expect(syncB?.isSeeded).toBe(false);
        expect(syncB?.shouldSeed).toBe(true);
      } finally {
        await mgr.close();
      }
    }
  });

  it('12. [R2-B2] prevents cold/warm lock clobber via monotonic lockVersionByPageId and reconciles mid-load viewer demotion in RealtimeHub', async () => {
    const logger = createLogger(true);
    const workspaceId = seed.workspaceId;

    // 12a. Cold-load DB row.isLocked=true must NOT be clobbered by stale params.isLocked=false
    {
      const pageId = '11111111-1111-4111-8111-111111111203';
      const mockDb = {
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [{ ydoc: null, isLocked: true, rowVersion: 2 }]
            })
          })
        }),
        update: () => ({ set: () => ({ where: async () => undefined }) })
      };

      const mgr = new YjsRoomManager(mockDb as unknown as DbConnection['db'], logger, {
        sendDirect: () => undefined,
        broadcastPageReset: () => undefined,
        broadcastAwarenessRemoval: () => undefined
      });
      try {
        const ws1 = { readyState: WebSocket.OPEN } as unknown as WebSocket;
        const sync1 = await mgr.handleSyncRequest(ws1, {
          pageId,
          workspaceId,
          userId: seed.adminUserId,
          role: 'admin',
          rowVersion: 1,
          isLocked: false
        });
        expect(sync1?.isLocked).toBe(true);
        expect(sync1?.canWrite).toBe(false);
        expect(sync1?.shouldSeed).toBe(false);
      } finally {
        await mgr.close();
      }
    }

    // 12b. Warm-room notifyPageLocked(true) vs in-flight yjs:sync_request & yjs:update carrying pre-lock expectedLockVersion
    {
      const pageId = '11111111-1111-4111-8111-111111111204';
      const mockDb = {
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [{ ydoc: null, isLocked: false, rowVersion: 1 }]
            })
          })
        }),
        update: () => ({ set: () => ({ where: async () => undefined }) })
      };

      const mgr = new YjsRoomManager(mockDb as unknown as DbConnection['db'], logger, {
        sendDirect: () => undefined,
        broadcastPageReset: () => undefined,
        broadcastAwarenessRemoval: () => undefined
      });
      try {
        const ws1 = { readyState: WebSocket.OPEN } as unknown as WebSocket;
        const ws2 = { readyState: WebSocket.OPEN } as unknown as WebSocket;
        await mgr.handleSyncRequest(ws1, {
          pageId,
          workspaceId,
          userId: seed.adminUserId,
          role: 'admin',
          rowVersion: 1,
          isLocked: false
        });

        const baseDoc = new Y.Doc();
        baseDoc.getText('body').insert(0, 'BASE_LOCKED_CONTENT');
        expect(
          mgr.applyClientUpdate(ws1, {
            pageId,
            role: 'admin',
            isLocked: false,
            updateBase64: toB64(Y.encodeStateAsUpdate(baseDoc)),
            epoch: 1,
            isSeed: true
          }).applied
        ).toBe(true);

        const lockVerBeforeLock = mgr.getLockVersion(pageId);
        mgr.notifyPageLocked(pageId, true);
        expect(mgr.getLockVersion(pageId)).toBeGreaterThan(lockVerBeforeLock);

        // Stale pre-lock handleSyncRequest must NOT flip room.isLocked back to false
        const staleSync = await mgr.handleSyncRequest(ws2, {
          pageId,
          workspaceId,
          userId: seed.memberUserId,
          role: 'member',
          rowVersion: 1,
          isLocked: false,
          expectedLockVersion: lockVerBeforeLock
        });
        expect(staleSync?.isLocked).toBe(true);
        expect(staleSync?.canWrite).toBe(false);
        expect(staleSync?.shouldSeed).toBe(false);
        expect(mgr.isActiveYjsEditor(pageId, seed.adminUserId, workspaceId, 1)).toBe(false);

        // Stale pre-lock applyClientUpdate must NOT flip room.isLocked or mutate room.doc
        const illegalDoc = new Y.Doc();
        Y.applyUpdate(illegalDoc, Y.encodeStateAsUpdate(baseDoc));
        illegalDoc.getText('body').insert(illegalDoc.getText('body').length, '_ILLEGAL_POST_LOCK');
        const illegalUpdate = mgr.applyClientUpdate(ws1, {
          pageId,
          role: 'admin',
          isLocked: false,
          expectedLockVersion: lockVerBeforeLock,
          updateBase64: toB64(Y.encodeStateAsUpdate(illegalDoc, Y.encodeStateVector(baseDoc))),
          epoch: 1
        });
        expect(illegalUpdate).toEqual({ applied: false, reason: 'page_locked' });
        expect(mgr.isActiveYjsEditor(pageId, seed.adminUserId, workspaceId, 1)).toBe(false);
        const roomDoc = (mgr as unknown as { rooms: Map<string, { doc: Y.Doc }> }).rooms.get(pageId)!.doc;
        expect(roomDoc.getText('body').toString()).toBe('BASE_LOCKED_CONTENT');
        baseDoc.destroy();
        illegalDoc.destroy();
      } finally {
        await mgr.close();
      }
    }

    // 12c. Live RealtimeHub: syncUserAccess demoting member -> viewer during handleSyncRequest await
    {
      const page = await createTestPage('R2-B2 Mid-Load Demotion Doc');
      const wsMember = await openWs(wsBaseUrl, { Authorization: `Bearer ${memberToken}` });
      const wsAdmin = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });

      const hubInternal = realtime as unknown as {
        yjsManager: YjsRoomManager & {
          rooms: Map<string, { seedingClientWs: WebSocket | null; subscribers: Map<WebSocket, { role: string }> }>;
        };
      };
      const origHandleSync = hubInternal.yjsManager.handleSyncRequest.bind(hubInternal.yjsManager);

      try {
        await barrierPing(wsMember);
        await barrierPing(wsAdmin);

        let releaseMemberSync: (() => void) | null = null;
        let memberSyncPausedResolve: (() => void) | null = null;
        const memberSyncPaused = new Promise<void>((r) => {
          memberSyncPausedResolve = r;
        });

        hubInternal.yjsManager.handleSyncRequest = async (wsArg, paramsArg) => {
          const res = await origHandleSync(wsArg, paramsArg);
          if (paramsArg.userId === seed.memberUserId && paramsArg.pageId === page.id) {
            memberSyncPausedResolve?.();
            await new Promise<void>((r) => {
              releaseMemberSync = r;
            });
          }
          return res;
        };

        const pMemberSync = waitForWsEvent(
          wsMember,
          (m) => m.type === 'yjs:sync_state' && m.pageId === page.id
        );
        wsMember.send(JSON.stringify({ type: 'yjs:sync_request', pageId: page.id }));
        await memberSyncPaused;

        // Demote member to viewer in PG16 & invoke syncUserAccess WHILE handleSyncRequest is suspended
        await conn.db
          .update(workspaceMembers)
          .set({ role: 'viewer' })
          .where(
            and(
              eq(workspaceMembers.workspaceId, seed.workspaceId),
              eq(workspaceMembers.userId, seed.memberUserId)
            )
          );
        await realtime.syncUserAccess(seed.workspaceId, seed.memberUserId);

        releaseMemberSync!();
        const memberSyncEvt = await pMemberSync;
        expect(memberSyncEvt.canWrite).toBe(false);
        expect(memberSyncEvt.shouldSeed).toBe(false);

        const room = hubInternal.yjsManager.rooms.get(page.id)!;
        expect(room.seedingClientWs).toBeNull();
        expect(realtime.isActiveYjsEditor(page.id, seed.memberUserId, seed.workspaceId, 1)).toBe(false);

        // Admin syncs and seeds the room -> demoted member must STILL have isActiveYjsEditor === false!
        const pAdminSync = waitForWsEvent(
          wsAdmin,
          (m) => m.type === 'yjs:sync_state' && m.pageId === page.id
        );
        wsAdmin.send(JSON.stringify({ type: 'yjs:sync_request', pageId: page.id }));
        const adminSyncEvt = await pAdminSync;
        expect(adminSyncEvt.shouldSeed).toBe(true);

        const seedDoc = new Y.Doc();
        seedDoc.getText('body').insert(0, 'Admin seeded after demotion');
        wsAdmin.send(
          JSON.stringify({
            type: 'yjs:update',
            pageId: page.id,
            update: toB64(Y.encodeStateAsUpdate(seedDoc)),
            epoch: adminSyncEvt.epoch,
            isSeed: true
          })
        );
        seedDoc.destroy();
        await barrierPing(wsAdmin);

        expect(realtime.isActiveYjsEditor(page.id, seed.adminUserId, seed.workspaceId, 1)).toBe(true);
        expect(realtime.isActiveYjsEditor(page.id, seed.memberUserId, seed.workspaceId, 1)).toBe(false);
      } finally {
        hubInternal.yjsManager.handleSyncRequest = origHandleSync;
        await conn.db
          .update(workspaceMembers)
          .set({ role: 'member' })
          .where(
            and(
              eq(workspaceMembers.workspaceId, seed.workspaceId),
              eq(workspaceMembers.userId, seed.memberUserId)
            )
          );
        wsMember.close();
        wsAdmin.close();
      }
    }
  });

  it('13. [R2-2 Backend] notifyPageLocked pushes lightweight yjs:sync_state to all active subscribers on lock & unlock (seeded & unseeded, zero duplicate seeder frames)', async () => {
    const logger = createLogger(true);
    const workspaceId = seed.workspaceId;

    const sentByWs = new Map<WebSocket, Array<Record<string, unknown>>>();
    const recordSend = (ws: WebSocket, evt: Record<string, unknown>) => {
      const list = sentByWs.get(ws) ?? [];
      list.push(evt);
      sentByWs.set(ws, list);
    };

    let mockRowLocked = false;
    const mockDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ ydoc: null, isLocked: mockRowLocked, rowVersion: 1 }]
          })
        })
      }),
      update: () => ({ set: () => ({ where: async () => undefined }) })
    };

    const mgr = new YjsRoomManager(mockDb as unknown as DbConnection['db'], logger, {
      sendDirect: (ws, evt) => recordSend(ws, evt as unknown as Record<string, unknown>),
      broadcastPageReset: () => undefined,
      broadcastAwarenessRemoval: () => undefined
    });

    try {
      // 13a. Seeded room: lock (false -> true) & unlock (true -> false) push exactly 1 yjs:sync_state per subscriber
      const seededPageId = '11111111-1111-4111-8111-111111111205';
      const wsAdmin = { readyState: WebSocket.OPEN } as unknown as WebSocket;
      const wsMember = { readyState: WebSocket.OPEN } as unknown as WebSocket;
      const wsViewer = { readyState: WebSocket.OPEN } as unknown as WebSocket;

      await mgr.handleSyncRequest(wsAdmin, {
        pageId: seededPageId,
        workspaceId,
        userId: seed.adminUserId,
        role: 'admin',
        rowVersion: 1,
        isLocked: false
      });
      await mgr.handleSyncRequest(wsMember, {
        pageId: seededPageId,
        workspaceId,
        userId: seed.memberUserId,
        role: 'member',
        rowVersion: 1,
        isLocked: false
      });
      await mgr.handleSyncRequest(wsViewer, {
        pageId: seededPageId,
        workspaceId,
        userId: seed.viewerUserId,
        role: 'viewer',
        rowVersion: 1,
        isLocked: false
      });

      const d = new Y.Doc();
      d.getText('body').insert(0, 'Seeded lock test');
      mgr.applyClientUpdate(wsAdmin, {
        pageId: seededPageId,
        role: 'admin',
        isLocked: false,
        updateBase64: toB64(Y.encodeStateAsUpdate(d)),
        epoch: 1,
        isSeed: true
      });
      d.destroy();

      sentByWs.clear();
      mgr.notifyPageLocked(seededPageId, true);

      for (const sock of [wsAdmin, wsMember, wsViewer]) {
        const msgs = sentByWs.get(sock) ?? [];
        expect(msgs).toHaveLength(1);
        expect(msgs[0]).toMatchObject({
          type: 'yjs:sync_state',
          pageId: seededPageId,
          epoch: 1,
          isLocked: true,
          isSeeded: true,
          canWrite: false,
          shouldSeed: false
        });
        expect(fromB64(msgs[0]!.update as string).byteLength).toBe(2);
      }

      sentByWs.clear();
      mgr.notifyPageLocked(seededPageId, false);

      expect(sentByWs.get(wsAdmin)).toHaveLength(1);
      expect(sentByWs.get(wsAdmin)![0]).toMatchObject({
        type: 'yjs:sync_state',
        isLocked: false,
        isSeeded: true,
        canWrite: true,
        shouldSeed: false
      });
      expect(sentByWs.get(wsMember)).toHaveLength(1);
      expect(sentByWs.get(wsMember)![0]).toMatchObject({
        type: 'yjs:sync_state',
        isLocked: false,
        isSeeded: true,
        canWrite: true,
        shouldSeed: false
      });
      expect(sentByWs.get(wsViewer)).toHaveLength(1);
      expect(sentByWs.get(wsViewer)![0]).toMatchObject({
        type: 'yjs:sync_state',
        isLocked: false,
        isSeeded: true,
        canWrite: false,
        shouldSeed: false
      });

      // 13b. Unseeded locked room unlocked -> elects seeder BEFORE broadcast so seeder receives EXACTLY 1 frame (zero duplicates!)
      const unseededPageId = '11111111-1111-4111-8111-111111111206';
      mockRowLocked = true;
      const wsE1 = { readyState: WebSocket.OPEN } as unknown as WebSocket;
      const wsE2 = { readyState: WebSocket.OPEN } as unknown as WebSocket;
      const wsV = { readyState: WebSocket.OPEN } as unknown as WebSocket;

      await mgr.handleSyncRequest(wsE1, {
        pageId: unseededPageId,
        workspaceId,
        userId: seed.adminUserId,
        role: 'admin',
        rowVersion: 1,
        isLocked: true
      });
      await mgr.handleSyncRequest(wsE2, {
        pageId: unseededPageId,
        workspaceId,
        userId: seed.memberUserId,
        role: 'member',
        rowVersion: 1,
        isLocked: true
      });
      await mgr.handleSyncRequest(wsV, {
        pageId: unseededPageId,
        workspaceId,
        userId: seed.viewerUserId,
        role: 'viewer',
        rowVersion: 1,
        isLocked: true
      });

      sentByWs.clear();
      mgr.notifyPageLocked(unseededPageId, false);

      expect(sentByWs.get(wsE1)).toHaveLength(1);
      expect(sentByWs.get(wsE1)![0]).toMatchObject({
        type: 'yjs:sync_state',
        isLocked: false,
        isSeeded: false,
        canWrite: true,
        shouldSeed: true
      });
      expect(sentByWs.get(wsE2)).toHaveLength(1);
      expect(sentByWs.get(wsE2)![0]).toMatchObject({
        type: 'yjs:sync_state',
        isLocked: false,
        isSeeded: false,
        canWrite: true,
        shouldSeed: false
      });
      expect(sentByWs.get(wsV)).toHaveLength(1);
      expect(sentByWs.get(wsV)![0]).toMatchObject({
        type: 'yjs:sync_state',
        isLocked: false,
        isSeeded: false,
        canWrite: false,
        shouldSeed: false
      });
    } finally {
      await mgr.close();
    }
  });
});
