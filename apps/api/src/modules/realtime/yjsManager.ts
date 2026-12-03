import { and, eq, isNull } from 'drizzle-orm';
import * as decoding from 'lib0/decoding';
import { WebSocket } from 'ws';
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates
} from 'y-protocols/awareness';
import * as Y from 'yjs';
import {
  YJS_AWARENESS_MAX_BYTES,
  YJS_STATE_VECTOR_MAX_BYTES,
  YJS_UPDATE_MAX_BYTES,
  type WorkspaceRole,
  type YjsAwarenessMessage,
  type YjsResetMessage,
  type YjsSyncStateMessage
} from '@teamdesk/shared';
import type { Database } from '../../db/client.js';
import { pages } from '../../db/schema.js';
import type { AppLogger } from '../../lib/logger.js';
import type { BroadcastScope, YjsResetCommitOptions, YjsResetGuard } from '../../lib/realtimeBus.js';

const DEFAULT_FLUSH_DEBOUNCE_MS = 1500;
const DEFAULT_IDLE_EVICT_MS = 30_000;
const DEFAULT_SEED_FAILOVER_MS = 5_000;
const DETACHED_SNAPSHOT_GRACE_MS = 5_000;
const MAX_YDOC_PERSIST_BYTES = 2 * 1024 * 1024; // 2 MiB persisted ydoc cap
const MAX_AWARENESS_CLIENTS_PER_SOCKET = 8;

export interface YjsRoomManagerCallbacks {
  sendDirect: (ws: WebSocket, event: YjsSyncStateMessage | YjsAwarenessMessage | YjsResetMessage) => void;
  broadcastPageReset: (pageId: string, event: YjsResetMessage, scope?: BroadcastScope) => void;
  broadcastAwarenessRemoval: (pageId: string, event: YjsAwarenessMessage, excludeSocket?: WebSocket) => void;
}

export interface YjsRoomManagerOptions {
  flushDebounceMs?: number;
  idleEvictMs?: number;
  seedFailoverMs?: number;
}

interface YjsSubscriber {
  ws: WebSocket;
  userId: string;
  workspaceId: string;
  role: WorkspaceRole;
  syncedEpoch: number;
  awarenessClientIds: Set<number>;
}

interface YjsRoom {
  pageId: string;
  workspaceId: string;
  doc: Y.Doc;
  awareness: Awareness;
  epoch: number;
  seeded: boolean;
  seedingClientWs: WebSocket | null;
  seedTimeout: NodeJS.Timeout | null;
  subscribers: Map<WebSocket, YjsSubscriber>;
  dirty: boolean;
  flushTimer: NodeJS.Timeout | null;
  idleTimer: NodeJS.Timeout | null;
  pendingResets: number;
  persistChain: Promise<void>;
  isPersisting: boolean;
  loadPromise: Promise<void> | null;
  isLocked: boolean;
  lockVersion: number;
  destroyed: boolean;
  lastRowVersion: number;
  approxBytes: number;
  recentEditors: Map<string, { epoch: number; detachedAtMs: number }>;
}

function createRoomAwareness(doc: Y.Doc): Awareness {
  const awareness = new Awareness(doc);
  // Prevent the server itself from advertising a phantom local cursor state
  awareness.setLocalState(null);
  // Unref internal 3s Awareness check interval so active rooms never pin Node process exit
  (awareness as unknown as { _checkInterval?: NodeJS.Timeout })._checkInterval?.unref?.();
  return awareness;
}

function destroyDocAndAwareness(doc: Y.Doc, awareness: Awareness): void {
  try {
    awareness.destroy();
  } catch {
    // Ignore teardown errors
  }
  try {
    doc.destroy();
  } catch {
    // Ignore teardown errors
  }
}

function decodeBase64Bytes(b64: string, maxBytes: number): Uint8Array | null {
  try {
    const buf = Buffer.from(b64, 'base64');
    if (buf.byteLength === 0 || buf.byteLength > maxBytes) {
      return null;
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } catch {
    return null;
  }
}

function encodeBytesBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

function parseAwarenessEntries(
  bytes: Uint8Array
): Array<{ clientId: number; isRemoval: boolean }> | null {
  try {
    const decoder = decoding.createDecoder(bytes);
    const len = decoding.readVarUint(decoder);
    if (!Number.isInteger(len) || len <= 0 || len > 32) {
      return null;
    }
    const entries: Array<{ clientId: number; isRemoval: boolean }> = [];
    for (let i = 0; i < len; i++) {
      const clientId = decoding.readVarUint(decoder);
      decoding.readVarUint(decoder); // clock
      const rawState = decoding.readVarString(decoder);
      const parsed = JSON.parse(rawState) as unknown;
      if (parsed !== null && (typeof parsed !== 'object' || Array.isArray(parsed))) {
        return null;
      }
      entries.push({ clientId, isRemoval: parsed === null });
    }
    if (decoding.hasContent(decoder)) {
      return null;
    }
    return entries;
  } catch {
    return null;
  }
}

export class YjsRoomManager {
  private readonly rooms = new Map<string, YjsRoom>();
  private readonly lastEpochByPageId = new Map<string, number>();
  private readonly persistSeqByPageId = new Map<string, number>();
  private readonly lockVersionByPageId = new Map<string, number>();
  private readonly pendingReNullByPageId = new Map<string, Promise<void>>();
  private readonly lastIdentityByWs = new WeakMap<WebSocket, { workspaceId: string; userId: string }>();
  private readonly flushDebounceMs: number;
  private readonly idleEvictMs: number;
  private readonly seedFailoverMs: number;
  private closing = false;

  constructor(
    private readonly db: Database,
    private readonly logger: AppLogger,
    private readonly callbacks: YjsRoomManagerCallbacks,
    options?: YjsRoomManagerOptions
  ) {
    this.flushDebounceMs = options?.flushDebounceMs ?? DEFAULT_FLUSH_DEBOUNCE_MS;
    this.idleEvictMs = options?.idleEvictMs ?? DEFAULT_IDLE_EVICT_MS;
    this.seedFailoverMs = options?.seedFailoverMs ?? DEFAULT_SEED_FAILOVER_MS;
  }

  public getLockVersion(pageId: string): number {
    return this.lockVersionByPageId.get(pageId) ?? 0;
  }

  private bumpLockVersion(pageId: string, room?: YjsRoom): number {
    const next = (this.lockVersionByPageId.get(pageId) ?? 0) + 1;
    this.lockVersionByPageId.set(pageId, next);
    const target = room ?? this.rooms.get(pageId);
    if (target && !target.destroyed) {
      target.lockVersion = next;
    }
    return next;
  }

  private getOrCreateRoom(
    pageId: string,
    workspaceId: string,
    isLocked: boolean,
    rowVersion: number
  ): YjsRoom {
    const existing = this.rooms.get(pageId);
    if (existing && !existing.destroyed) {
      if (existing.idleTimer) {
        clearTimeout(existing.idleTimer);
        existing.idleTimer = null;
      }
      existing.lastRowVersion = Math.max(1, existing.lastRowVersion, rowVersion);
      return existing;
    }

    const epoch = Math.max(1, this.lastEpochByPageId.get(pageId) ?? 1);
    this.lastEpochByPageId.set(pageId, epoch);

    const doc = new Y.Doc();
    const awareness = createRoomAwareness(doc);
    const room: YjsRoom = {
      pageId,
      workspaceId,
      doc,
      awareness,
      epoch,
      seeded: false,
      seedingClientWs: null,
      seedTimeout: null,
      subscribers: new Map(),
      dirty: false,
      flushTimer: null,
      idleTimer: null,
      pendingResets: 0,
      persistChain: Promise.resolve(),
      isPersisting: false,
      loadPromise: null,
      isLocked,
      lockVersion: this.getLockVersion(pageId),
      destroyed: false,
      lastRowVersion: Math.max(1, rowVersion),
      approxBytes: 0,
      recentEditors: new Map()
    };
    this.rooms.set(pageId, room);
    return room;
  }

  private async loadRoomFromDb(room: YjsRoom, capturedEpoch: number): Promise<void> {
    const lockVersionAtLoadStart = room.lockVersion;
    try {
      const pendingReNull = this.pendingReNullByPageId.get(room.pageId);
      if (pendingReNull) {
        await pendingReNull;
        if (room.destroyed || room.epoch !== capturedEpoch) {
          return;
        }
      }

      const rows = await this.db
        .select({
          ydoc: pages.ydoc,
          isLocked: pages.isLocked,
          rowVersion: pages.rowVersion
        })
        .from(pages)
        .where(
          and(
            eq(pages.id, room.pageId),
            eq(pages.workspaceId, room.workspaceId),
            isNull(pages.deletedAt)
          )
        )
        .limit(1);

      if (room.destroyed || room.epoch !== capturedEpoch) {
        return;
      }

      const row = rows[0];
      if (!row) {
        return;
      }

      if (room.lockVersion === lockVersionAtLoadStart) {
        room.isLocked = Boolean(row.isLocked);
        this.bumpLockVersion(room.pageId, room);
      }
      room.lastRowVersion = Math.max(1, room.lastRowVersion, row.rowVersion);

      if (row.ydoc && row.ydoc.byteLength > 0) {
        const bytes = new Uint8Array(row.ydoc.buffer, row.ydoc.byteOffset, row.ydoc.byteLength);
        try {
          Y.decodeUpdate(bytes);
          Y.applyUpdate(room.doc, bytes, 'db-load');
          room.seeded = true;
          room.approxBytes = bytes.byteLength;
        } catch (err) {
          this.logger.warn(
            { pageId: room.pageId, err: err instanceof Error ? err.message : String(err) },
            'yjs_corrupted_db_ydoc_reset'
          );
          const oldDoc = room.doc;
          const oldAwareness = room.awareness;
          const freshDoc = new Y.Doc();
          const freshAwareness = createRoomAwareness(freshDoc);
          room.doc = freshDoc;
          room.awareness = freshAwareness;
          room.seeded = false;
          room.approxBytes = 0;
          destroyDocAndAwareness(oldDoc, oldAwareness);
        }
      }
    } catch (err) {
      this.logger.error(
        { pageId: room.pageId, err: err instanceof Error ? err.message : String(err) },
        'yjs_db_load_failed'
      );
      if (room.epoch === capturedEpoch && !room.destroyed) {
        room.loadPromise = null;
      }
      throw err;
    }
  }

  private assignSeeder(room: YjsRoom, ws: WebSocket): void {
    if (room.seedTimeout) {
      clearTimeout(room.seedTimeout);
      room.seedTimeout = null;
    }
    room.seedingClientWs = ws;
    const capturedEpoch = room.epoch;
    room.seedTimeout = setTimeout(() => {
      room.seedTimeout = null;
      if (room.destroyed || room.seeded || room.epoch !== capturedEpoch) return;
      if (room.seedingClientWs === ws) {
        room.seedingClientWs = null;
        this.electNextSeeder(room, ws);
      }
    }, this.seedFailoverMs);
    room.seedTimeout.unref();
  }

  private buildSyncStateMessage(
    room: YjsRoom,
    params: {
      rowVersion: number;
      canWrite: boolean;
      shouldSeed: boolean;
      stateVectorBase64?: string;
    }
  ): YjsSyncStateMessage {
    let updateBytes: Uint8Array;
    if (params.stateVectorBase64) {
      const svBytes = decodeBase64Bytes(params.stateVectorBase64, YJS_STATE_VECTOR_MAX_BYTES);
      if (svBytes) {
        try {
          updateBytes = Y.encodeStateAsUpdate(room.doc, svBytes);
        } catch {
          updateBytes = Y.encodeStateAsUpdate(room.doc);
        }
      } else {
        updateBytes = Y.encodeStateAsUpdate(room.doc);
      }
    } else {
      updateBytes = Y.encodeStateAsUpdate(room.doc);
    }

    const svBytes = Y.encodeStateVector(room.doc);
    const activeClientIds = [...room.awareness.states.keys()].filter(
      (id) => id !== room.awareness.clientID && room.awareness.meta.has(id)
    );

    let awarenessUpdate: string | undefined;
    if (activeClientIds.length > 0) {
      try {
        const awBytes = encodeAwarenessUpdate(room.awareness, activeClientIds);
        if (awBytes.byteLength > 0 && awBytes.byteLength <= YJS_AWARENESS_MAX_BYTES) {
          awarenessUpdate = encodeBytesBase64(awBytes);
        }
      } catch {
        // Ignore awareness encode errors
      }
    }

    return {
      type: 'yjs:sync_state',
      pageId: room.pageId,
      update: encodeBytesBase64(updateBytes),
      stateVector: encodeBytesBase64(svBytes),
      ...(awarenessUpdate ? { awarenessUpdate } : {}),
      rowVersion: Math.max(1, params.rowVersion),
      epoch: room.epoch,
      isSeeded: room.seeded,
      shouldSeed: params.shouldSeed,
      canWrite: params.canWrite,
      isLocked: room.isLocked
    };
  }

  private electNextSeeder(room: YjsRoom, excludeWs?: WebSocket, options?: { silent?: boolean }): void {
    if (room.destroyed || room.seeded || room.isLocked || room.seedingClientWs !== null) {
      return;
    }
    for (const sub of room.subscribers.values()) {
      if (sub.ws === excludeWs) continue;
      if (sub.role === 'viewer') continue;
      if (sub.syncedEpoch !== room.epoch) continue;
      if (sub.ws.readyState !== WebSocket.OPEN) continue;

      this.assignSeeder(room, sub.ws);
      if (!options?.silent) {
        const syncMsg = this.buildSyncStateMessage(room, {
          rowVersion: room.lastRowVersion,
          canWrite: true,
          shouldSeed: true
        });
        this.callbacks.sendDirect(sub.ws, syncMsg);
      }
      return;
    }
  }

  public async handleSyncRequest(
    ws: WebSocket,
    params: {
      pageId: string;
      workspaceId: string;
      userId: string;
      role: WorkspaceRole;
      rowVersion: number;
      isLocked: boolean;
      expectedLockVersion?: number;
      stateVectorBase64?: string;
    }
  ): Promise<YjsSyncStateMessage | null> {
    if (this.closing) return null;

    const room = this.getOrCreateRoom(
      params.pageId,
      params.workspaceId,
      params.isLocked,
      params.rowVersion
    );

    const epochBeforeLoad = room.epoch;
    const lockVersionBeforeLoad = room.lockVersion;

    if (!room.loadPromise) {
      const capturedEpoch = room.epoch;
      room.loadPromise = this.loadRoomFromDb(room, capturedEpoch);
    }

    const scheduleEvictIfAbandoned = () => {
      if (!room.destroyed && room.subscribers.size === 0 && !this.closing) {
        this.scheduleIdleEvict(room);
      }
    };

    try {
      await room.loadPromise;
    } catch {
      scheduleEvictIfAbandoned();
      return null;
    }

    if (this.closing || ws.readyState !== WebSocket.OPEN) {
      scheduleEvictIfAbandoned();
      return null;
    }

    const activeRoom = this.rooms.get(params.pageId);
    if (!activeRoom || activeRoom !== room || room.destroyed || room.epoch !== epochBeforeLoad) {
      scheduleEvictIfAbandoned();
      return null;
    }

    // Re-sync live lock/rowVersion metadata without clobbering concurrent notifyPageLocked,
    // authoritative DB loadRoomFromDb lock reads, or regressing rowVersion
    const expectedLockVersion = params.expectedLockVersion ?? lockVersionBeforeLoad;
    if (room.lockVersion === expectedLockVersion) {
      room.isLocked = params.isLocked;
    }
    room.lastRowVersion = Math.max(1, room.lastRowVersion, params.rowVersion);

    this.lastIdentityByWs.set(ws, {
      workspaceId: params.workspaceId,
      userId: params.userId
    });

    const existingSub = room.subscribers.get(ws);
    const sub: YjsSubscriber = existingSub ?? {
      ws,
      userId: params.userId,
      workspaceId: params.workspaceId,
      role: params.role,
      syncedEpoch: room.epoch,
      awarenessClientIds: new Set<number>()
    };
    sub.role = params.role;
    sub.syncedEpoch = room.epoch;
    room.subscribers.set(ws, sub);

    const canWrite = params.role !== 'viewer' && !room.isLocked;
    let shouldSeed = false;

    if (!room.seeded && canWrite) {
      const currentSeeder = room.seedingClientWs;
      const seederAlive =
        currentSeeder !== null &&
        room.subscribers.has(currentSeeder) &&
        currentSeeder.readyState === WebSocket.OPEN;
      if (!seederAlive || currentSeeder === ws) {
        this.assignSeeder(room, ws);
        shouldSeed = true;
      }
    }

    return this.buildSyncStateMessage(room, {
      rowVersion: room.lastRowVersion,
      canWrite,
      shouldSeed,
      stateVectorBase64: params.stateVectorBase64
    });
  }

  public applyClientUpdate(
    ws: WebSocket,
    params: {
      pageId: string;
      role: WorkspaceRole;
      isLocked: boolean;
      expectedLockVersion?: number;
      updateBase64: string;
      epoch?: number;
      isSeed?: boolean;
    }
  ): { applied: true; epoch: number } | { applied: false; reason: string } {
    if (this.closing) return { applied: false, reason: 'closing' };

    const room = this.rooms.get(params.pageId);
    if (!room || room.destroyed) {
      return { applied: false, reason: 'no_room' };
    }

    const sub = room.subscribers.get(ws);
    if (!sub) {
      return { applied: false, reason: 'not_subscribed' };
    }

    sub.role = params.role;
    if (params.expectedLockVersion === undefined || room.lockVersion === params.expectedLockVersion) {
      room.isLocked = params.isLocked;
    }

    if (params.role === 'viewer') {
      return { applied: false, reason: 'viewer_readonly' };
    }
    if (params.isLocked || room.isLocked) {
      return { applied: false, reason: 'page_locked' };
    }
    if (sub.syncedEpoch !== room.epoch) {
      return { applied: false, reason: 'stale_epoch' };
    }
    if (params.epoch !== undefined && params.epoch !== room.epoch) {
      return { applied: false, reason: 'stale_epoch' };
    }
    if (!room.seeded) {
      if (room.seedingClientWs !== ws) {
        return {
          applied: false,
          reason: params.isSeed === true ? 'duplicate_seed' : 'awaiting_seed'
        };
      }
    } else if (params.isSeed === true) {
      return { applied: false, reason: 'duplicate_seed' };
    }

    const updateBytes = decodeBase64Bytes(params.updateBase64, YJS_UPDATE_MAX_BYTES);
    if (!updateBytes) {
      return { applied: false, reason: 'invalid_base64' };
    }

    if (room.approxBytes + updateBytes.byteLength > MAX_YDOC_PERSIST_BYTES) {
      const exactSize = Y.encodeStateAsUpdate(room.doc).byteLength;
      room.approxBytes = exactSize;
      if (exactSize + updateBytes.byteLength > MAX_YDOC_PERSIST_BYTES) {
        this.logger.warn(
          { pageId: params.pageId, exactSize, incomingBytes: updateBytes.byteLength },
          'yjs_doc_size_cap_rejected'
        );
        return { applied: false, reason: 'doc_too_large' };
      }
    }

    // Pre-validate binary update structure without mutating room.doc
    try {
      Y.decodeUpdate(updateBytes);
      Y.applyUpdate(room.doc, updateBytes, ws);
    } catch (err) {
      this.logger.warn(
        { pageId: params.pageId, err: err instanceof Error ? err.message : String(err) },
        'yjs_malformed_update_dropped'
      );
      return { applied: false, reason: 'malformed_update' };
    }

    room.approxBytes += updateBytes.byteLength;
    room.seeded = true;
    room.seedingClientWs = null;
    if (room.seedTimeout) {
      clearTimeout(room.seedTimeout);
      room.seedTimeout = null;
    }
    room.dirty = true;
    this.scheduleFlush(room);

    return { applied: true, epoch: room.epoch };
  }

  public applyClientAwareness(
    ws: WebSocket,
    params: {
      pageId: string;
      updateBase64: string;
      epoch?: number;
    }
  ): { applied: true; epoch: number; updateBase64: string } | { applied: false; reason: string } {
    if (this.closing) return { applied: false, reason: 'closing' };

    const room = this.rooms.get(params.pageId);
    if (!room || room.destroyed) {
      return { applied: false, reason: 'no_room' };
    }

    const sub = room.subscribers.get(ws);
    if (!sub) {
      return { applied: false, reason: 'not_subscribed' };
    }

    if (sub.syncedEpoch !== room.epoch) {
      return { applied: false, reason: 'stale_epoch' };
    }
    if (params.epoch !== undefined && params.epoch !== room.epoch) {
      return { applied: false, reason: 'stale_epoch' };
    }

    const bytes = decodeBase64Bytes(params.updateBase64, YJS_AWARENESS_MAX_BYTES);
    if (!bytes) {
      return { applied: false, reason: 'invalid_base64' };
    }

    const entries = parseAwarenessEntries(bytes);
    if (!entries) {
      return { applied: false, reason: 'malformed_awareness' };
    }

    // Ownership anti-spoofing: reject any attempt to overwrite server clientID, another socket's clientID,
    // or remove an unowned clientID (prevents unbounded awareness.meta growth & pre-emptive clock poisoning).
    const newClientIds = new Set<number>();
    for (const entry of entries) {
      if (entry.clientId === room.awareness.clientID) {
        return { applied: false, reason: 'spoofed_server_client_id' };
      }
      for (const [otherWs, otherSub] of room.subscribers.entries()) {
        if (otherWs !== ws && otherSub.awarenessClientIds.has(entry.clientId)) {
          return { applied: false, reason: 'spoofed_peer_client_id' };
        }
      }
      if (entry.isRemoval) {
        if (!sub.awarenessClientIds.has(entry.clientId)) {
          return { applied: false, reason: 'unowned_awareness_client_id' };
        }
      } else if (!sub.awarenessClientIds.has(entry.clientId)) {
        newClientIds.add(entry.clientId);
      }
    }

    if (sub.awarenessClientIds.size + newClientIds.size > MAX_AWARENESS_CLIENTS_PER_SOCKET) {
      return { applied: false, reason: 'too_many_awareness_clients' };
    }

    try {
      applyAwarenessUpdate(room.awareness, bytes, ws);
    } catch {
      return { applied: false, reason: 'apply_awareness_failed' };
    }

    // Reconcile ownership strictly against live room.awareness.states so stale-clock removals
    // cannot drop ownership while keeping a live cursor in awareness.states (prevents cap bypass & ghost cursors).
    for (const entry of entries) {
      if (room.awareness.states.has(entry.clientId)) {
        sub.awarenessClientIds.add(entry.clientId);
      } else {
        sub.awarenessClientIds.delete(entry.clientId);
      }
    }

    return { applied: true, epoch: room.epoch, updateBase64: params.updateBase64 };
  }

  public detachSocket(ws: WebSocket, pageId: string, options?: { revokeGrace?: boolean }): void {
    const room = this.rooms.get(pageId);
    if (!room || room.destroyed) return;

    const sub = room.subscribers.get(ws);
    if (!sub) return;
    room.subscribers.delete(ws);

    const editorKey = `${sub.workspaceId}:${sub.userId}`;
    if (options?.revokeGrace) {
      room.recentEditors.delete(editorKey);
    } else if (
      sub.role !== 'viewer' &&
      sub.syncedEpoch === room.epoch &&
      room.seeded &&
      !room.isLocked &&
      room.pendingResets === 0
    ) {
      room.recentEditors.set(editorKey, { epoch: room.epoch, detachedAtMs: Date.now() });
    }

    // Immediately remove any active awareness cursors owned by this socket and notify remaining peers
    const activeIds = [...sub.awarenessClientIds].filter(
      (id) => room.awareness.states.has(id) && room.awareness.meta.has(id)
    );
    sub.awarenessClientIds.clear();

    if (activeIds.length > 0) {
      for (const id of activeIds) {
        const meta = room.awareness.meta.get(id);
        if (meta) {
          room.awareness.meta.set(id, { clock: meta.clock + 1, lastUpdated: meta.lastUpdated });
        }
      }
      removeAwarenessStates(room.awareness, activeIds, null);
      if (room.subscribers.size > 0 && !this.closing) {
        try {
          const removalBytes = encodeAwarenessUpdate(room.awareness, activeIds);
          if (removalBytes.byteLength > 0 && removalBytes.byteLength <= YJS_AWARENESS_MAX_BYTES) {
            this.callbacks.broadcastAwarenessRemoval(
              pageId,
              {
                type: 'yjs:awareness',
                pageId,
                update: encodeBytesBase64(removalBytes),
                epoch: room.epoch,
                actorId: sub.userId,
                clientId: null
              },
              ws
            );
          }
        } catch {
          // Ignore encode error on teardown
        }
      }
    }

    // Re-elect seeder if departing socket was elected seeder before seeding completed
    if (room.seedingClientWs === ws) {
      room.seedingClientWs = null;
      if (room.seedTimeout) {
        clearTimeout(room.seedTimeout);
        room.seedTimeout = null;
      }
      if (!room.seeded && !this.closing) {
        this.electNextSeeder(room);
      }
    }

    if (room.subscribers.size === 0 && !this.closing) {
      this.scheduleIdleEvict(room);
    }
  }

  public revokeUserGrace(workspaceId: string | undefined, userId: string, pageId?: string): void {
    if (pageId !== undefined) {
      const room = this.rooms.get(pageId);
      if (!room || room.destroyed) return;
      if (workspaceId !== undefined && room.workspaceId !== workspaceId) return;
      room.recentEditors.delete(`${room.workspaceId}:${userId}`);
      return;
    }
    for (const room of this.rooms.values()) {
      if (room.destroyed) continue;
      if (workspaceId !== undefined && room.workspaceId !== workspaceId) continue;
      room.recentEditors.delete(`${room.workspaceId}:${userId}`);
    }
  }

  public revokePageGraceExcept(pageId: string, allowedUserIds: Set<string>): void {
    const room = this.rooms.get(pageId);
    if (!room || room.destroyed) return;
    for (const key of [...room.recentEditors.keys()]) {
      const sepIdx = key.indexOf(':');
      const uid = sepIdx >= 0 ? key.slice(sepIdx + 1) : key;
      if (!allowedUserIds.has(uid)) {
        room.recentEditors.delete(key);
      }
    }
  }

  public getUserGracePageIds(workspaceId: string, userId: string): string[] {
    const editorKey = `${workspaceId}:${userId}`;
    const result: string[] = [];
    for (const room of this.rooms.values()) {
      if (room.destroyed || room.workspaceId !== workspaceId) continue;
      if (room.recentEditors.has(editorKey)) {
        result.push(room.pageId);
      }
    }
    return result;
  }

  public getActivePageIds(): string[] {
    const result: string[] = [];
    for (const room of this.rooms.values()) {
      if (!room.destroyed) {
        result.push(room.pageId);
      }
    }
    return result;
  }

  public updateSubscriberRole(
    ws: WebSocket,
    role: WorkspaceRole,
    identity?: { workspaceId: string; userId: string }
  ): void {
    let resolvedWorkspaceId = identity?.workspaceId;
    let resolvedUserId = identity?.userId;
    for (const room of this.rooms.values()) {
      if (room.destroyed) continue;
      const sub = room.subscribers.get(ws);
      if (!sub) continue;
      resolvedWorkspaceId ??= sub.workspaceId;
      resolvedUserId ??= sub.userId;
      sub.role = role;
      if (role === 'viewer') {
        room.recentEditors.delete(`${sub.workspaceId}:${sub.userId}`);
        if (room.seedingClientWs === ws) {
          room.seedingClientWs = null;
          if (room.seedTimeout) {
            clearTimeout(room.seedTimeout);
            room.seedTimeout = null;
          }
          if (!room.seeded) {
            this.electNextSeeder(room, ws);
          }
        }
      }
    }
    if (role === 'viewer') {
      if (resolvedUserId) {
        this.revokeUserGrace(resolvedWorkspaceId, resolvedUserId);
      } else {
        const lastIdentity = this.lastIdentityByWs.get(ws);
        if (lastIdentity) {
          this.revokeUserGrace(lastIdentity.workspaceId, lastIdentity.userId);
        }
      }
    }
  }

  private scheduleFlush(room: YjsRoom): void {
    if (this.closing || room.destroyed || room.pendingResets > 0 || room.isLocked) {
      return;
    }
    if (room.flushTimer) {
      clearTimeout(room.flushTimer);
    }
    room.flushTimer = setTimeout(() => {
      room.flushTimer = null;
      void this.flushRoom(room);
    }, this.flushDebounceMs);
    room.flushTimer.unref();
  }

  public flushRoom(room: YjsRoom): Promise<void> {
    if (room.flushTimer) {
      clearTimeout(room.flushTimer);
      room.flushTimer = null;
    }
    if (!room.dirty || room.destroyed || room.pendingResets > 0 || room.isLocked) {
      return room.persistChain;
    }

    const capturedEpoch = room.epoch;
    const stateUpdate = Y.encodeStateAsUpdate(room.doc);
    room.approxBytes = stateUpdate.byteLength;
    if (stateUpdate.byteLength > MAX_YDOC_PERSIST_BYTES) {
      this.logger.warn(
        { pageId: room.pageId, bytes: stateUpdate.byteLength },
        'yjs_ydoc_persist_cap_exceeded'
      );
      room.dirty = false;
      return room.persistChain;
    }

    const stateBuf = Buffer.from(
      stateUpdate.buffer,
      stateUpdate.byteOffset,
      stateUpdate.byteLength
    );
    room.dirty = false;

    const task = room.persistChain.then(async () => {
      if (room.destroyed || room.epoch !== capturedEpoch || room.pendingResets > 0 || room.isLocked) {
        return;
      }
      room.isPersisting = true;
      this.persistSeqByPageId.set(room.pageId, (this.persistSeqByPageId.get(room.pageId) ?? 0) + 1);
      try {
        await this.db
          .update(pages)
          .set({ ydoc: stateBuf })
          .where(
            and(
              eq(pages.id, room.pageId),
              eq(pages.workspaceId, room.workspaceId),
              isNull(pages.deletedAt),
              eq(pages.isLocked, false)
            )
          );
      } catch (err) {
        this.logger.error(
          { pageId: room.pageId, err: err instanceof Error ? err.message : String(err) },
          'yjs_ydoc_flush_failed'
        );
        if (!room.destroyed && room.epoch === capturedEpoch) {
          room.dirty = true;
        }
      } finally {
        room.isPersisting = false;
        this.persistSeqByPageId.set(room.pageId, (this.persistSeqByPageId.get(room.pageId) ?? 0) + 1);
      }
    });

    room.persistChain = task.catch(() => undefined);
    return task;
  }

  private scheduleIdleEvict(room: YjsRoom): void {
    if (this.closing || room.destroyed) return;
    if (room.idleTimer) {
      clearTimeout(room.idleTimer);
    }
    room.idleTimer = setTimeout(() => {
      room.idleTimer = null;
      void this.evictIdleRoom(room);
    }, this.idleEvictMs);
    room.idleTimer.unref();
  }

  private async evictIdleRoom(room: YjsRoom): Promise<void> {
    if (room.destroyed || room.subscribers.size > 0) return;

    if (room.dirty && !room.isLocked && room.pendingResets === 0) {
      await this.flushRoom(room);
    }
    await room.persistChain;

    if (room.destroyed || room.subscribers.size > 0 || room.pendingResets > 0) {
      return;
    }

    if (room.flushTimer) {
      clearTimeout(room.flushTimer);
      room.flushTimer = null;
    }
    if (room.seedTimeout) {
      clearTimeout(room.seedTimeout);
      room.seedTimeout = null;
    }
    if (room.idleTimer) {
      clearTimeout(room.idleTimer);
      room.idleTimer = null;
    }

    room.destroyed = true;
    this.lastEpochByPageId.set(room.pageId, room.epoch);
    destroyDocAndAwareness(room.doc, room.awareness);
    if (this.rooms.get(room.pageId) === room) {
      this.rooms.delete(room.pageId);
    }
  }

  public beginReset(pageId: string): YjsResetGuard {
    const room = this.rooms.get(pageId);
    const hadPersistingAtBegin = Boolean(room && !room.destroyed && room.isPersisting);
    const persistSeqAtBegin = this.persistSeqByPageId.get(pageId) ?? 0;
    if (room && !room.destroyed) {
      room.pendingResets += 1;
      if (room.flushTimer) {
        clearTimeout(room.flushTimer);
        room.flushTimer = null;
      }
    }

    let settled = false;

    return {
      abort: () => {
        if (settled) return;
        settled = true;
        if (room && !room.destroyed) {
          room.pendingResets = Math.max(0, room.pendingResets - 1);
          if (room.pendingResets === 0) {
            if (room.dirty && !room.isLocked) {
              this.scheduleFlush(room);
            }
            if (room.subscribers.size === 0 && !this.closing) {
              this.scheduleIdleEvict(room);
            }
          }
        }
      },
      commit: async (opts: YjsResetCommitOptions) => {
        if (settled) return;
        settled = true;
        await this.commitReset(pageId, room, opts, {
          hadPersistingAtBegin,
          persistSeqAtBegin
        });
      }
    };
  }

  public async resetRoom(pageId: string, opts: YjsResetCommitOptions): Promise<void> {
    const guard = this.beginReset(pageId);
    await guard.commit(opts);
  }

  private async commitReset(
    pageId: string,
    capturedRoom: YjsRoom | undefined,
    opts: YjsResetCommitOptions,
    resetMeta: { hadPersistingAtBegin: boolean; persistSeqAtBegin: number }
  ): Promise<void> {
    const currentRoom = this.rooms.get(pageId);
    const room = currentRoom && !currentRoom.destroyed ? currentRoom : capturedRoom;

    const heldCapturedRoom = capturedRoom && !capturedRoom.destroyed ? capturedRoom : null;
    let heldCurrentRoom: YjsRoom | null = null;
    if (room && !room.destroyed && room !== heldCapturedRoom) {
      room.pendingResets += 1;
      heldCurrentRoom = room;
    }

    const baseEpoch = Math.max(
      room?.epoch ?? 0,
      this.lastEpochByPageId.get(pageId) ?? 1
    );
    const nextEpoch = baseEpoch + 1;
    this.lastEpochByPageId.set(pageId, nextEpoch);

    const hadOverlappingFlush =
      resetMeta.hadPersistingAtBegin ||
      Boolean(capturedRoom && capturedRoom.isPersisting) ||
      Boolean(room && room.isPersisting) ||
      (this.persistSeqByPageId.get(pageId) ?? 0) !== resetMeta.persistSeqAtBegin;

    let trackedReNull: Promise<void> | null = null;

    try {
      if (room && !room.destroyed) {
        room.epoch = nextEpoch;
        if (room.flushTimer) {
          clearTimeout(room.flushTimer);
          room.flushTimer = null;
        }
        if (room.seedTimeout) {
          clearTimeout(room.seedTimeout);
          room.seedTimeout = null;
        }
        if (room.idleTimer) {
          clearTimeout(room.idleTimer);
          room.idleTimer = null;
        }
        room.dirty = false;
        room.seeded = false;
        room.seedingClientWs = null;
        room.lastRowVersion = Math.max(1, opts.rowVersion);
        room.approxBytes = 0;

        const oldDoc = room.doc;
        const oldAwareness = room.awareness;
        const newDoc = new Y.Doc();
        const newAwareness = createRoomAwareness(newDoc);
        room.doc = newDoc;
        room.awareness = newAwareness;
        if (!hadOverlappingFlush) {
          // DB ydoc was just cleared to NULL inside the committing transaction with no overlapping flush
          room.loadPromise = Promise.resolve();
        }
        destroyDocAndAwareness(oldDoc, oldAwareness);

        // Invalidate all existing subscribers so in-flight pre-reset frames are rejected
        room.recentEditors.clear();
        for (const sub of room.subscribers.values()) {
          sub.syncedEpoch = 0;
          sub.awarenessClientIds.clear();
        }
      }

      // Double-armored race protection: if any debounced DB write overlapped with the reset window
      // (still in-flight OR completed between TX commit and guard.commit), wait for persistChain
      // and re-null pages.ydoc BEFORE releasing pendingResets, unblocking loadPromise, or broadcasting yjs:reset.
      if (hadOverlappingFlush) {
        const waitChains: Promise<void>[] = [];
        const priorReNull = this.pendingReNullByPageId.get(pageId);
        if (priorReNull) waitChains.push(priorReNull);
        if (capturedRoom) waitChains.push(capturedRoom.persistChain);
        if (room && room !== capturedRoom) waitChains.push(room.persistChain);

        const reNullTask = Promise.allSettled(waitChains).then(async () => {
          if ((this.lastEpochByPageId.get(pageId) ?? nextEpoch) !== nextEpoch) {
            return;
          }
          const latestRoom = this.rooms.get(pageId);
          if (
            latestRoom &&
            !latestRoom.destroyed &&
            (latestRoom.epoch !== nextEpoch || latestRoom.seeded)
          ) {
            return;
          }
          try {
            await this.db
              .update(pages)
              .set({ ydoc: null })
              .where(
                and(
                  eq(pages.id, pageId),
                  eq(pages.workspaceId, opts.workspaceId),
                  isNull(pages.deletedAt)
                )
              );
          } catch (err) {
            this.logger.warn(
              { pageId, err: err instanceof Error ? err.message : String(err) },
              'yjs_post_reset_renull_failed'
            );
          }
        });

        const reNullDone = reNullTask.catch(() => undefined);
        trackedReNull = reNullDone;
        this.pendingReNullByPageId.set(pageId, reNullDone);

        if (room && !room.destroyed) {
          room.loadPromise = reNullDone;
          room.persistChain = reNullDone;
        }
        await reNullTask;
      }
    } finally {
      if (trackedReNull && this.pendingReNullByPageId.get(pageId) === trackedReNull) {
        this.pendingReNullByPageId.delete(pageId);
      }
      if (heldCapturedRoom) {
        heldCapturedRoom.pendingResets = Math.max(0, heldCapturedRoom.pendingResets - 1);
      }
      if (heldCurrentRoom) {
        heldCurrentRoom.pendingResets = Math.max(0, heldCurrentRoom.pendingResets - 1);
      }
      if (
        heldCapturedRoom &&
        !heldCapturedRoom.destroyed &&
        heldCapturedRoom.subscribers.size === 0 &&
        heldCapturedRoom.pendingResets === 0 &&
        !this.closing
      ) {
        this.scheduleIdleEvict(heldCapturedRoom);
      }
      if (
        room &&
        room !== heldCapturedRoom &&
        !room.destroyed &&
        room.subscribers.size === 0 &&
        room.pendingResets === 0 &&
        !this.closing
      ) {
        this.scheduleIdleEvict(room);
      }
    }

    const resetEvent: YjsResetMessage = {
      type: 'yjs:reset',
      workspaceId: opts.workspaceId,
      pageId,
      rowVersion: Math.max(1, opts.rowVersion),
      epoch: nextEpoch,
      reason: opts.reason,
      actorId: opts.actorId ?? null
    };
    this.callbacks.broadcastPageReset(pageId, resetEvent, opts.scope);
  }

  public isActiveYjsEditor(
    pageId: string,
    userId: string,
    workspaceId: string,
    epoch: number
  ): boolean {
    if (this.closing) return false;
    const room = this.rooms.get(pageId);
    if (
      !room ||
      room.destroyed ||
      room.workspaceId !== workspaceId ||
      room.pendingResets > 0 ||
      room.epoch !== epoch ||
      !room.seeded ||
      room.isLocked
    ) {
      return false;
    }

    for (const sub of room.subscribers.values()) {
      // CLOSING counts as still attached: the peer's close frame has been received/echoed but the server-side
      // 'close' event (cleanupClient -> detachSocket, which opens the detached grace window) only fires once the
      // TCP socket is fully torn down. Without this, a gracefully departing editor falls into a gap where it is
      // neither live nor in grace. Revocation paths (token revoke, demotion, eviction, lock, reset) detach or
      // invalidate the subscriber synchronously, so a CLOSING socket never retains revoked rights.
      if (
        sub.userId === userId &&
        sub.workspaceId === workspaceId &&
        sub.syncedEpoch === room.epoch &&
        sub.role !== 'viewer' &&
        (sub.ws.readyState === WebSocket.OPEN || sub.ws.readyState === WebSocket.CLOSING)
      ) {
        return true;
      }
    }

    const graceKey = `${workspaceId}:${userId}`;
    const recent = room.recentEditors.get(graceKey);
    if (recent) {
      if (recent.epoch === room.epoch && Date.now() - recent.detachedAtMs <= DETACHED_SNAPSHOT_GRACE_MS) {
        return true;
      }
      room.recentEditors.delete(graceKey);
    }

    return false;
  }

  public notifyPageLocked(pageId: string, isLocked: boolean): void {
    const room = this.rooms.get(pageId);
    const activeRoom = room && !room.destroyed ? room : undefined;
    this.bumpLockVersion(pageId, activeRoom);
    if (!activeRoom) return;

    const prevLocked = activeRoom.isLocked;
    activeRoom.isLocked = isLocked;
    if (isLocked) {
      activeRoom.recentEditors.clear();
      if (activeRoom.flushTimer) {
        clearTimeout(activeRoom.flushTimer);
        activeRoom.flushTimer = null;
      }
      if (activeRoom.seedTimeout) {
        clearTimeout(activeRoom.seedTimeout);
        activeRoom.seedTimeout = null;
      }
      activeRoom.seedingClientWs = null;
    } else if (!activeRoom.seeded && activeRoom.seedingClientWs === null) {
      // Elect seeder before the per-subscriber broadcast loop when lock state changed
      // so the elected seeder receives exactly one yjs:sync_state (with shouldSeed: true).
      this.electNextSeeder(activeRoom, undefined, { silent: prevLocked !== isLocked });
    }

    if (prevLocked !== isLocked && !this.closing && activeRoom.subscribers.size > 0) {
      const emptyUpdate = encodeBytesBase64(new Uint8Array([0, 0]));
      const stateVector = encodeBytesBase64(Y.encodeStateVector(activeRoom.doc));
      const rowVersion = Math.max(1, activeRoom.lastRowVersion);

      for (const sub of activeRoom.subscribers.values()) {
        if (sub.syncedEpoch !== activeRoom.epoch) continue;
        if (sub.ws.readyState !== WebSocket.OPEN) continue;

        const canWrite = sub.role !== 'viewer' && !isLocked;
        const shouldSeed = !activeRoom.seeded && !isLocked && activeRoom.seedingClientWs === sub.ws;
        this.callbacks.sendDirect(sub.ws, {
          type: 'yjs:sync_state',
          pageId: activeRoom.pageId,
          update: emptyUpdate,
          stateVector,
          rowVersion,
          epoch: activeRoom.epoch,
          isSeeded: activeRoom.seeded,
          shouldSeed,
          canWrite,
          isLocked
        });
      }
    }
  }

  public destroyRooms(pageIds: string[]): void {
    for (const pageId of pageIds) {
      const room = this.rooms.get(pageId);
      if (!room) continue;
      if (room.flushTimer) {
        clearTimeout(room.flushTimer);
        room.flushTimer = null;
      }
      if (room.idleTimer) {
        clearTimeout(room.idleTimer);
        room.idleTimer = null;
      }
      if (room.seedTimeout) {
        clearTimeout(room.seedTimeout);
        room.seedTimeout = null;
      }
      room.dirty = false;
      room.destroyed = true;
      room.subscribers.clear();
      this.lastEpochByPageId.set(pageId, room.epoch + 1);
      destroyDocAndAwareness(room.doc, room.awareness);
      this.rooms.delete(pageId);
    }
  }

  public async flushAll(): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const room of this.rooms.values()) {
      if (room.destroyed) continue;
      if (room.dirty && !room.isLocked && room.pendingResets === 0) {
        tasks.push(this.flushRoom(room));
      } else {
        tasks.push(room.persistChain);
      }
    }
    await Promise.allSettled(tasks);
  }

  public async close(): Promise<void> {
    this.closing = true;
    for (const room of this.rooms.values()) {
      if (room.flushTimer) {
        clearTimeout(room.flushTimer);
        room.flushTimer = null;
      }
      if (room.idleTimer) {
        clearTimeout(room.idleTimer);
        room.idleTimer = null;
      }
      if (room.seedTimeout) {
        clearTimeout(room.seedTimeout);
        room.seedTimeout = null;
      }
    }

    await this.flushAll();

    for (const room of this.rooms.values()) {
      room.destroyed = true;
      room.subscribers.clear();
      destroyDocAndAwareness(room.doc, room.awareness);
    }
    this.rooms.clear();
  }
}
