import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import {
  WS_MAX_PAYLOAD_BYTES,
  YjsAwarenessMessageSchema,
  YjsLeaveMessageSchema,
  YjsSyncRequestMessageSchema,
  YjsUpdateMessageSchema,
  type RealtimeEvent,
  type WorkspaceRole
} from '@teamdesk/shared';
import type { Database } from '../../db/client.js';
import { pages, spaceMembers, spaces, taskDatabases, users, workspaceMembers } from '../../db/schema.js';
import { verifyAccessToken } from '../../lib/jwt.js';
import type { AppLogger } from '../../lib/logger.js';
import {
  resolvePrivateSpaceAudience,
  resolveSpaceBroadcastScope,
  type BroadcastScope,
  type RealtimePublisher,
  type YjsResetCommitOptions,
  type YjsResetGuard
} from '../../lib/realtimeBus.js';
import { AUTH_COOKIE_NAME } from '../../middleware/auth.js';
import { YjsRoomManager } from './yjsManager.js';

interface ClientMeta {
  userId: string;
  displayName: string;
  workspaceId: string;
  role: WorkspaceRole;
  tokenVersion: number;
  expiresAtMs: number | null;
  rooms: Set<string>;
  isAlive: boolean;
  tokens: number;
  lastRefillAt: number;
  yjsTokens: number;
  yjsLastRefillAt: number;
  messageQueue: Promise<void>;
}

const WsClientFrameSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping') }),
  z.object({ type: z.literal('join_page'), pageId: z.string().uuid() }),
  z.object({ type: z.literal('leave_page'), pageId: z.string().uuid() }),
  YjsSyncRequestMessageSchema,
  YjsUpdateMessageSchema,
  YjsAwarenessMessageSchema,
  YjsLeaveMessageSchema
]);
type WsClientFrame = z.infer<typeof WsClientFrameSchema>;

type PageAccessResult =
  | {
      ok: true;
      id: string;
      spaceId: string;
      isPrivate: boolean;
      isLocked: boolean;
      rowVersion: number;
      role: WorkspaceRole;
    }
  | {
      ok: false;
      deactivated: boolean;
    };

function parseCookieHeader(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  const parts = header.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(eqIdx + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function decodeRawWsData(raw: WebSocket.RawData): string {
  if (typeof raw === 'string') return raw;
  if (Buffer.isBuffer(raw)) return raw.toString('utf8');
  if (Array.isArray(raw)) return Buffer.concat(raw).toString('utf8');
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString('utf8');
  if (ArrayBuffer.isView(raw)) {
    const view = raw as ArrayBufferView;
    return Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString('utf8');
  }
  return '';
}

function getRawWsByteLength(raw: WebSocket.RawData): number {
  if (typeof raw === 'string') return Buffer.byteLength(raw, 'utf8');
  if (Buffer.isBuffer(raw)) return raw.byteLength;
  if (Array.isArray(raw)) return raw.reduce((sum, buf) => sum + buf.byteLength, 0);
  if (raw instanceof ArrayBuffer) return raw.byteLength;
  if (ArrayBuffer.isView(raw)) {
    const view = raw as ArrayBufferView;
    return view.byteLength;
  }
  return 0;
}

const MAX_ROOMS_PER_SOCKET = 20;
const MAX_SOCKETS_PER_USER = 15;
const MAX_TOTAL_SOCKETS = 500;
const WS_CONTROL_MAX_PAYLOAD_BYTES = 64 * 1024;
const WS_MAX_BUFFERED_BYTES = 1_048_576; // 1 MiB backpressure threshold
const WS_BUCKET_MAX_TOKENS = 20;
const WS_BUCKET_REFILL_PER_SEC = 10;
const WS_YJS_BUCKET_MAX_TOKENS = 120;
const WS_YJS_BUCKET_REFILL_PER_SEC = 60;

export class RealtimeHub implements RealtimePublisher {
  private readonly wss: WebSocketServer;
  private readonly clients = new Map<WebSocket, ClientMeta>();
  private readonly rooms = new Map<string, Set<WebSocket>>();
  private readonly allowedOrigins: Set<string>;
  private readonly pendingByUser = new Map<string, number>();
  private readonly yjsManager: YjsRoomManager;
  private pendingTotal = 0;
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly deps: {
      jwtSecret: string;
      db: Database;
      logger: AppLogger;
      allowedOrigins?: string[];
    }
  ) {
    this.allowedOrigins = new Set((deps.allowedOrigins ?? []).map((o) => o.trim()).filter(Boolean));
    this.wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD_BYTES });
    this.wss.on('connection', (ws: WebSocket, meta: ClientMeta) => this.handleConnection(ws, meta));

    this.yjsManager = new YjsRoomManager(deps.db, deps.logger, {
      sendDirect: (ws, event) => this.sendDirect(ws, event),
      broadcastPageReset: (pageId, event, scope) => this.broadcastPage(pageId, event, scope),
      broadcastAwarenessRemoval: (pageId, event, excludeSocket) => {
        this.sendToRoom(`page:${pageId}`, event, undefined, excludeSocket);
      }
    });

    this.heartbeatTimer = setInterval(() => {
      const now = Date.now();
      for (const [ws, meta] of [...this.clients.entries()]) {
        if (meta.expiresAtMs !== null && now >= meta.expiresAtMs) {
          this.cleanupClient(ws, { revokeGrace: true });
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close(1008, 'Session expired');
          }
          continue;
        }
        if (!meta.isAlive) {
          this.cleanupClient(ws);
          ws.terminate();
          continue;
        }
        meta.isAlive = false;
        try {
          ws.ping();
        } catch {
          this.cleanupClient(ws);
          ws.terminate();
        }
      }
    }, 30_000);
    this.heartbeatTimer.unref();
  }

  private countUserSockets(userId: string): number {
    let total = this.pendingByUser.get(userId) ?? 0;
    for (const meta of this.clients.values()) {
      if (meta.userId === userId) total += 1;
    }
    return total;
  }

  public attach(server: HttpServer): void {
    server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      void this.handleUpgrade(request, socket, head);
    });
  }

  private isOriginAllowed(origin: string | undefined, hostHeader: string | undefined): boolean {
    if (origin === undefined) return true; // Non-browser WS clients (Node/CLI) do not send Origin
    if (!origin || origin === 'null') return false;
    if (this.allowedOrigins.has(origin)) return true;
    if (hostHeader && (origin === `http://${hostHeader}` || origin === `https://${hostHeader}`)) {
      return true;
    }
    return false;
  }

  private async handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    try {
      const url = new URL(request.url || '/', 'http://localhost');
      if (url.pathname !== '/ws') {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }

      // CSWSH protection: validate Origin header against allowedOrigins / same-host
      if (!this.isOriginAllowed(request.headers.origin, request.headers.host)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      // Reject JWT via URL query string to prevent access-log / proxy leakage; accept Authorization header or HttpOnly cookie only
      const authHeader = request.headers.authorization;
      const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
      const cookieToken = parseCookieHeader(request.headers.cookie, AUTH_COOKIE_NAME);
      const token = bearerToken || cookieToken;

      if (!token) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      const claims = await verifyAccessToken(token, this.deps.jwtSecret);
      if (!claims) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      if (this.clients.size + this.pendingTotal >= MAX_TOTAL_SOCKETS) {
        socket.write('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 5\r\n\r\n');
        socket.destroy();
        return;
      }

      const memberRows = await this.deps.db
        .select({
          userId: users.id,
          displayName: users.displayName,
          role: workspaceMembers.role,
          userIsActive: users.isActive,
          memberIsActive: workspaceMembers.isActive,
          tokenVersion: users.tokenVersion
        })
        .from(workspaceMembers)
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(and(eq(workspaceMembers.workspaceId, claims.workspaceId), eq(workspaceMembers.userId, claims.sub)))
        .limit(1);

      if (
        !memberRows[0] ||
        !memberRows[0].userIsActive ||
        !memberRows[0].memberIsActive ||
        memberRows[0].tokenVersion !== claims.tokenVersion
      ) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      const userId = memberRows[0].userId;
      if (
        this.clients.size + this.pendingTotal >= MAX_TOTAL_SOCKETS ||
        this.countUserSockets(userId) >= MAX_SOCKETS_PER_USER
      ) {
        socket.write('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 5\r\n\r\n');
        socket.destroy();
        return;
      }

      const now = Date.now();
      const meta: ClientMeta = {
        userId,
        displayName: memberRows[0].displayName,
        workspaceId: claims.workspaceId,
        role: memberRows[0].role as WorkspaceRole,
        tokenVersion: memberRows[0].tokenVersion,
        expiresAtMs: claims.exp !== undefined ? claims.exp * 1000 : null,
        rooms: new Set<string>(),
        isAlive: true,
        tokens: WS_BUCKET_MAX_TOKENS,
        lastRefillAt: now,
        yjsTokens: WS_YJS_BUCKET_MAX_TOKENS,
        yjsLastRefillAt: now,
        messageQueue: Promise.resolve()
      };

      this.pendingTotal += 1;
      this.pendingByUser.set(userId, (this.pendingByUser.get(userId) ?? 0) + 1);
      let releasedPending = false;
      const releasePending = () => {
        if (releasedPending) return;
        releasedPending = true;
        socket.off('close', releasePending);
        socket.off('error', releasePending);
        this.pendingTotal = Math.max(0, this.pendingTotal - 1);
        const cur = (this.pendingByUser.get(userId) ?? 1) - 1;
        if (cur <= 0) this.pendingByUser.delete(userId);
        else this.pendingByUser.set(userId, cur);
      };

      if (socket.destroyed) {
        releasePending();
        return;
      }
      // Guarantee release even if ws.handleUpgrade aborts malformed handshakes (400) without throwing or firing callback
      socket.once('close', releasePending);
      socket.once('error', releasePending);

      try {
        this.wss.handleUpgrade(request, socket, head, (ws) => {
          releasePending();
          this.wss.emit('connection', ws, meta);
        });
      } catch (upgradeErr) {
        releasePending();
        throw upgradeErr;
      }
    } catch (err) {
      this.deps.logger.error({ err }, 'ws_upgrade_failed');
      socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
      socket.destroy();
    }
  }

  private handleConnection(ws: WebSocket, meta: ClientMeta): void {
    this.clients.set(ws, meta);
    const wsRoom = `workspace:${meta.workspaceId}`;
    this.joinRoom(ws, wsRoom);

    ws.on('pong', () => {
      const m = this.clients.get(ws);
      if (m) m.isAlive = true;
    });

    ws.on('message', (raw) => {
      this.handleIncomingRawMessage(ws, raw);
    });

    ws.on('close', () => this.cleanupClient(ws));
    ws.on('error', () => this.cleanupClient(ws));
  }

  private refillBuckets(meta: ClientMeta): void {
    const now = Date.now();
    const controlElapsedSec = Math.max(0, (now - meta.lastRefillAt) / 1000);
    meta.tokens = Math.min(WS_BUCKET_MAX_TOKENS, meta.tokens + controlElapsedSec * WS_BUCKET_REFILL_PER_SEC);
    meta.lastRefillAt = now;

    const yjsElapsedSec = Math.max(0, (now - meta.yjsLastRefillAt) / 1000);
    meta.yjsTokens = Math.min(
      WS_YJS_BUCKET_MAX_TOKENS,
      meta.yjsTokens + yjsElapsedSec * WS_YJS_BUCKET_REFILL_PER_SEC
    );
    meta.yjsLastRefillAt = now;
  }

  private closeRateLimited(ws: WebSocket): void {
    this.cleanupClient(ws);
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close(1008, 'Rate limit exceeded');
    }
  }

  private closeMessageTooBig(ws: WebSocket): void {
    this.cleanupClient(ws);
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close(1009, 'Message too big');
    }
  }

  private handleIncomingRawMessage(ws: WebSocket, raw: WebSocket.RawData): void {
    const meta = this.clients.get(ws);
    if (!meta) return;

    this.refillBuckets(meta);

    // Pre-parse DoS guard: if both control and Yjs buckets are exhausted, close immediately before JSON.parse
    if (meta.tokens < 1 && meta.yjsTokens < 1) {
      this.closeRateLimited(ws);
      return;
    }

    const rawByteLength = getRawWsByteLength(raw);

    let parsedJson: unknown;
    try {
      const rawText = decodeRawWsData(raw);
      parsedJson = JSON.parse(rawText) as unknown;
    } catch {
      if (rawByteLength > WS_CONTROL_MAX_PAYLOAD_BYTES) {
        this.closeMessageTooBig(ws);
        return;
      }
      if (meta.tokens < 1) {
        this.closeRateLimited(ws);
        return;
      }
      meta.tokens -= 1;
      return;
    }

    const msgType =
      parsedJson !== null && typeof parsedJson === 'object'
        ? (parsedJson as { type?: unknown }).type
        : undefined;
    const isYjsPayloadFrame =
      msgType === 'yjs:update' || msgType === 'yjs:awareness' || msgType === 'yjs:sync_request';

    // Keep non-Yjs control frames strictly bounded to 64 KiB while allowing up to 512 KiB for Yjs frames
    if (!isYjsPayloadFrame && rawByteLength > WS_CONTROL_MAX_PAYLOAD_BYTES) {
      this.closeMessageTooBig(ws);
      return;
    }

    const isHighFreqYjs = msgType === 'yjs:update' || msgType === 'yjs:awareness';

    if (isHighFreqYjs) {
      if (meta.yjsTokens < 1) {
        this.closeRateLimited(ws);
        return;
      }
      meta.yjsTokens -= 1;
    } else {
      if (meta.tokens < 1) {
        this.closeRateLimited(ws);
        return;
      }
      meta.tokens -= 1;
    }

    const frame = WsClientFrameSchema.safeParse(parsedJson);
    if (!frame.success) {
      // Prevent malformed-frame flood from abusing the larger Yjs bucket
      if (isHighFreqYjs) {
        if (meta.tokens < 1) {
          this.closeRateLimited(ws);
          return;
        }
        meta.tokens -= 1;
      }
      return;
    }

    const msg = frame.data;
    // Strict per-socket FIFO async queue so pipelined join_page -> yjs:sync_request -> yjs:update never race
    meta.messageQueue = meta.messageQueue
      .then(() => this.dispatchClientMessage(ws, msg))
      .catch(() => {
        // Ignore unexpected frame dispatch failures without crashing server
      });
  }

  private async checkPageAccess(ws: WebSocket, meta: ClientMeta, pageId: string): Promise<PageAccessResult> {
    const rows = await this.deps.db
      .select({
        id: pages.id,
        spaceId: pages.spaceId,
        isPrivate: spaces.isPrivate,
        isLocked: pages.isLocked,
        rowVersion: pages.rowVersion,
        deletedAt: pages.deletedAt,
        memberUserId: spaceMembers.userId,
        workspaceRole: workspaceMembers.role,
        userIsActive: users.isActive,
        memberIsActive: workspaceMembers.isActive
      })
      .from(pages)
      .innerJoin(spaces, eq(spaces.id, pages.spaceId))
      .innerJoin(
        workspaceMembers,
        and(eq(workspaceMembers.workspaceId, pages.workspaceId), eq(workspaceMembers.userId, meta.userId))
      )
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .leftJoin(
        spaceMembers,
        and(eq(spaceMembers.spaceId, spaces.id), eq(spaceMembers.userId, meta.userId))
      )
      .where(and(eq(pages.id, pageId), eq(pages.workspaceId, meta.workspaceId)))
      .limit(1);

    const row = rows[0];
    if (!row) {
      return { ok: false, deactivated: false };
    }
    if (!row.userIsActive || !row.memberIsActive) {
      return { ok: false, deactivated: true };
    }

    const role = row.workspaceRole as WorkspaceRole;
    if (meta.role !== role) {
      meta.role = role;
      this.yjsManager.updateSubscriberRole(ws, role, {
        workspaceId: meta.workspaceId,
        userId: meta.userId
      });
    }

    if (row.deletedAt !== null) {
      return { ok: false, deactivated: false };
    }
    if (row.isPrivate && role !== 'admin' && !row.memberUserId) {
      return { ok: false, deactivated: false };
    }

    return {
      ok: true,
      id: row.id,
      spaceId: row.spaceId,
      isPrivate: Boolean(row.isPrivate),
      isLocked: Boolean(row.isLocked),
      rowVersion: row.rowVersion,
      role
    };
  }

  private handleAccessDeniedForPage(ws: WebSocket, meta: ClientMeta, pageId: string, deactivated: boolean): void {
    if (deactivated) {
      this.cleanupClient(ws, { revokeGrace: true });
      this.yjsManager.revokeUserGrace(meta.workspaceId, meta.userId);
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(1008, 'Account deactivated');
      }
      return;
    }
    const roomId = `page:${pageId}`;
    this.yjsManager.detachSocket(ws, pageId, { revokeGrace: true });
    this.yjsManager.revokeUserGrace(meta.workspaceId, meta.userId, pageId);
    if (meta.rooms.has(roomId)) {
      this.removeSocketFromRoomOnly(ws, roomId);
      this.emitPresence(roomId);
    }
  }

  private async dispatchClientMessage(ws: WebSocket, msg: WsClientFrame): Promise<void> {
    const meta = this.clients.get(ws);
    if (!meta || ws.readyState !== WebSocket.OPEN) return;

    if (msg.type === 'ping') {
      this.sendRawString(ws, JSON.stringify({ type: 'pong' }), 'ping');
      return;
    }

    if (msg.type === 'join_page') {
      const roomId = `page:${msg.pageId}`;
      if (!meta.rooms.has(roomId) && meta.rooms.size >= MAX_ROOMS_PER_SOCKET) return;

      const access = await this.checkPageAccess(ws, meta, msg.pageId);
      if (!access.ok) {
        if (access.deactivated) {
          this.handleAccessDeniedForPage(ws, meta, msg.pageId, true);
        }
        return;
      }
      if (ws.readyState !== WebSocket.OPEN || !this.clients.has(ws)) return;
      if (!meta.rooms.has(roomId) && meta.rooms.size >= MAX_ROOMS_PER_SOCKET) return;

      this.joinRoom(ws, roomId);
      this.emitPresence(roomId);
      return;
    }

    if (msg.type === 'leave_page') {
      const roomId = `page:${msg.pageId}`;
      this.yjsManager.detachSocket(ws, msg.pageId);
      if (!meta.rooms.has(roomId)) return;
      this.leaveRoom(ws, roomId);
      this.emitPresence(roomId);
      return;
    }

    if (msg.type === 'yjs:leave') {
      this.yjsManager.detachSocket(ws, msg.pageId);
      return;
    }

    if (msg.type === 'yjs:sync_request') {
      const roomId = `page:${msg.pageId}`;
      const lockVersionBeforeAccess = this.yjsManager.getLockVersion(msg.pageId);
      const access = await this.checkPageAccess(ws, meta, msg.pageId);
      if (!access.ok) {
        this.handleAccessDeniedForPage(ws, meta, msg.pageId, access.deactivated);
        return;
      }
      if (ws.readyState !== WebSocket.OPEN || !this.clients.has(ws)) return;

      if (!meta.rooms.has(roomId)) {
        if (meta.rooms.size >= MAX_ROOMS_PER_SOCKET) return;
        this.joinRoom(ws, roomId);
        this.emitPresence(roomId);
      }

      const syncState = await this.yjsManager.handleSyncRequest(ws, {
        pageId: msg.pageId,
        workspaceId: meta.workspaceId,
        userId: meta.userId,
        role: access.role,
        rowVersion: access.rowVersion,
        isLocked: access.isLocked,
        expectedLockVersion: lockVersionBeforeAccess,
        stateVectorBase64: msg.stateVector
      });

      if (syncState) {
        if (ws.readyState === WebSocket.OPEN && this.clients.has(ws) && meta.rooms.has(roomId)) {
          let outgoingSyncState = syncState;
          if (meta.role !== access.role) {
            this.yjsManager.updateSubscriberRole(ws, meta.role, {
              workspaceId: meta.workspaceId,
              userId: meta.userId
            });
            if (meta.role === 'viewer') {
              outgoingSyncState = {
                ...syncState,
                canWrite: false,
                shouldSeed: false
              };
            }
          }
          this.sendDirect(ws, outgoingSyncState);
        } else {
          this.yjsManager.detachSocket(ws, msg.pageId, { revokeGrace: true });
        }
      }
      return;
    }

    if (msg.type === 'yjs:update') {
      const roomId = `page:${msg.pageId}`;
      if (!meta.rooms.has(roomId)) return;

      const lockVersionBeforeAccess = this.yjsManager.getLockVersion(msg.pageId);
      const access = await this.checkPageAccess(ws, meta, msg.pageId);
      if (!access.ok) {
        this.handleAccessDeniedForPage(ws, meta, msg.pageId, access.deactivated);
        return;
      }
      if (ws.readyState !== WebSocket.OPEN || !this.clients.has(ws) || !meta.rooms.has(roomId)) return;

      // Strict RBAC & lock enforcement
      if (access.role === 'viewer' || access.isLocked) {
        return;
      }

      const applied = this.yjsManager.applyClientUpdate(ws, {
        pageId: msg.pageId,
        role: access.role,
        isLocked: access.isLocked,
        expectedLockVersion: lockVersionBeforeAccess,
        updateBase64: msg.update,
        epoch: msg.epoch,
        isSeed: msg.isSeed
      });
      if (!applied.applied) return;

      const outEvent: RealtimeEvent = {
        type: 'yjs:update',
        pageId: msg.pageId,
        update: msg.update,
        epoch: applied.epoch,
        actorId: meta.userId,
        clientId: msg.clientId ?? null
      };

      if (access.isPrivate) {
        const allowedUserIds = await resolvePrivateSpaceAudience(this.deps.db, meta.workspaceId, access.spaceId);
        const allowedSet = new Set(allowedUserIds);
        this.prunePageRoom(msg.pageId, allowedSet);
        this.sendToRoom(roomId, outEvent, allowedSet, ws);
      } else {
        this.sendToRoom(roomId, outEvent, undefined, ws);
      }
      return;
    }

    if (msg.type === 'yjs:awareness') {
      const roomId = `page:${msg.pageId}`;
      if (!meta.rooms.has(roomId)) return;

      const access = await this.checkPageAccess(ws, meta, msg.pageId);
      if (!access.ok) {
        this.handleAccessDeniedForPage(ws, meta, msg.pageId, access.deactivated);
        return;
      }
      if (ws.readyState !== WebSocket.OPEN || !this.clients.has(ws) || !meta.rooms.has(roomId)) return;

      const applied = this.yjsManager.applyClientAwareness(ws, {
        pageId: msg.pageId,
        updateBase64: msg.update,
        epoch: msg.epoch
      });
      if (!applied.applied) return;

      const outEvent: RealtimeEvent = {
        type: 'yjs:awareness',
        pageId: msg.pageId,
        update: applied.updateBase64,
        epoch: applied.epoch,
        actorId: meta.userId,
        clientId: msg.clientId ?? null
      };

      if (access.isPrivate) {
        const allowedUserIds = await resolvePrivateSpaceAudience(this.deps.db, meta.workspaceId, access.spaceId);
        const allowedSet = new Set(allowedUserIds);
        this.prunePageRoom(msg.pageId, allowedSet);
        this.sendToRoom(roomId, outEvent, allowedSet, ws);
      } else {
        this.sendToRoom(roomId, outEvent, undefined, ws);
      }
    }
  }

  private joinRoom(ws: WebSocket, roomId: string): void {
    const meta = this.clients.get(ws);
    if (!meta) return;
    meta.rooms.add(roomId);
    let set = this.rooms.get(roomId);
    if (!set) {
      set = new Set<WebSocket>();
      this.rooms.set(roomId, set);
    }
    set.add(ws);
  }

  private removeSocketFromRoomOnly(ws: WebSocket, roomId: string): void {
    const meta = this.clients.get(ws);
    if (meta) meta.rooms.delete(roomId);
    const set = this.rooms.get(roomId);
    if (set) {
      set.delete(ws);
      if (set.size === 0) this.rooms.delete(roomId);
    }
  }

  private leaveRoom(ws: WebSocket, roomId: string): void {
    this.removeSocketFromRoomOnly(ws, roomId);
    if (roomId.startsWith('page:')) {
      this.yjsManager.detachSocket(ws, roomId.slice(5));
    }
  }

  private cleanupClient(ws: WebSocket, opts?: { revokeGrace?: boolean }): void {
    const meta = this.clients.get(ws);
    if (!meta) return;
    const pageRooms = [...meta.rooms].filter((r) => r.startsWith('page:'));
    for (const roomId of meta.rooms) {
      const set = this.rooms.get(roomId);
      if (set) {
        set.delete(ws);
        if (set.size === 0) this.rooms.delete(roomId);
      }
    }
    this.clients.delete(ws);
    for (const roomId of pageRooms) {
      this.yjsManager.detachSocket(ws, roomId.slice(5), opts);
      this.emitPresence(roomId);
    }
    if (opts?.revokeGrace) {
      this.yjsManager.revokeUserGrace(meta.workspaceId, meta.userId);
    }
  }

  private emitPresence(roomId: string): void {
    const sockets = this.rooms.get(roomId);
    const uniqueUsers = new Map<string, string>();
    if (sockets) {
      for (const ws of sockets) {
        const meta = this.clients.get(ws);
        if (meta) uniqueUsers.set(meta.userId, meta.displayName);
      }
    }
    const event: RealtimeEvent = {
      type: 'presence:update',
      roomId,
      users: [...uniqueUsers.entries()].map(([userId, displayName]) => ({ userId, displayName }))
    };
    this.sendToRoom(roomId, event);
  }

  private sendRawString(ws: WebSocket, serialized: string, context: string): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > WS_MAX_BUFFERED_BYTES) {
      this.deps.logger.warn({ context, bufferedAmount: ws.bufferedAmount }, 'ws_slow_consumer_evicted');
      this.cleanupClient(ws);
      ws.terminate();
      return;
    }
    try {
      ws.send(serialized);
    } catch (err) {
      this.deps.logger.warn(
        { context, err: err instanceof Error ? err.message : String(err) },
        'ws_send_failed'
      );
      this.cleanupClient(ws);
      ws.terminate();
    }
  }

  private sendDirect(ws: WebSocket, event: RealtimeEvent): void {
    this.sendRawString(ws, JSON.stringify(event), event.type);
  }

  private sendToRoom(
    roomId: string,
    event: RealtimeEvent,
    allowedUserIds?: Set<string>,
    excludeSocket?: WebSocket
  ): void {
    const sockets = this.rooms.get(roomId);
    if (!sockets || sockets.size === 0) return;
    const serialized = JSON.stringify(event);
    for (const ws of [...sockets]) {
      if (excludeSocket && ws === excludeSocket) continue;
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (allowedUserIds !== undefined) {
        const meta = this.clients.get(ws);
        if (!meta || !allowedUserIds.has(meta.userId)) continue;
      }
      this.sendRawString(ws, serialized, roomId);
    }
  }

  private prunePageRoom(pageId: string, allowedUserIds: Set<string>): void {
    this.yjsManager.revokePageGraceExcept(pageId, allowedUserIds);
    const roomId = `page:${pageId}`;
    const sockets = this.rooms.get(roomId);
    if (!sockets || sockets.size === 0) return;
    const toEvict: WebSocket[] = [];
    for (const ws of sockets) {
      const meta = this.clients.get(ws);
      if (!meta || !allowedUserIds.has(meta.userId)) {
        toEvict.push(ws);
      }
    }
    if (toEvict.length === 0) return;
    // Remove all evicted sockets from the room FIRST so no awareness removal frame leaks to another evicted socket
    for (const ws of toEvict) {
      this.removeSocketFromRoomOnly(ws, roomId);
    }
    for (const ws of toEvict) {
      this.yjsManager.detachSocket(ws, pageId, { revokeGrace: true });
    }
    this.emitPresence(roomId);
  }

  private async resolveEventSpaceId(
    workspaceId: string,
    event: RealtimeEvent,
    scope?: BroadcastScope
  ): Promise<string | null> {
    if (scope?.spaceId) return scope.spaceId;
    if ('spaceId' in event && typeof event.spaceId === 'string') {
      return event.spaceId;
    }
    if ('databaseId' in event && typeof event.databaseId === 'string') {
      const rows = await this.deps.db
        .select({ spaceId: taskDatabases.spaceId })
        .from(taskDatabases)
        .where(and(eq(taskDatabases.id, event.databaseId), eq(taskDatabases.workspaceId, workspaceId)))
        .limit(1);
      return rows[0]?.spaceId ?? null;
    }
    if ('pageId' in event && typeof event.pageId === 'string') {
      const rows = await this.deps.db
        .select({ spaceId: pages.spaceId })
        .from(pages)
        .where(and(eq(pages.id, event.pageId), eq(pages.workspaceId, workspaceId)))
        .limit(1);
      return rows[0]?.spaceId ?? null;
    }
    return null;
  }

  private async resolveAndBroadcastWorkspace(
    workspaceId: string,
    event: RealtimeEvent,
    scope?: BroadcastScope
  ): Promise<void> {
    if (event.type === 'notification:created') {
      this.sendToRoom(`workspace:${workspaceId}`, event, new Set([event.recipientUserId]));
      return;
    }
    try {
      const spaceId = await this.resolveEventSpaceId(workspaceId, event, scope);
      if (!spaceId) return;
      const resolvedScope =
        scope?.isPrivate === true && scope.allowedUserIds === undefined
          ? {
              spaceId,
              isPrivate: true,
              allowedUserIds: await resolvePrivateSpaceAudience(this.deps.db, workspaceId, spaceId)
            }
          : await resolveSpaceBroadcastScope(this.deps.db, workspaceId, spaceId);
      this.broadcastWorkspace(workspaceId, event, resolvedScope);
    } catch (err) {
      this.deps.logger.error({ err, workspaceId, eventType: event.type }, 'ws_fallback_workspace_broadcast_failed');
    }
  }

  private async resolveAndBroadcastPage(
    pageId: string,
    event: RealtimeEvent,
    scope?: BroadcastScope
  ): Promise<void> {
    if (event.type === 'notification:created') {
      this.sendToRoom(`page:${pageId}`, event, new Set([event.recipientUserId]));
      return;
    }
    try {
      const pageRows = await this.deps.db
        .select({ workspaceId: pages.workspaceId, spaceId: pages.spaceId })
        .from(pages)
        .where(and(eq(pages.id, pageId), isNull(pages.deletedAt)))
        .limit(1);
      const row = pageRows[0];
      if (!row) {
        this.prunePageRoom(pageId, new Set());
        return;
      }
      const resolvedScope =
        scope?.isPrivate === true && scope.allowedUserIds === undefined
          ? {
              spaceId: row.spaceId,
              isPrivate: true,
              allowedUserIds: await resolvePrivateSpaceAudience(this.deps.db, row.workspaceId, row.spaceId)
            }
          : await resolveSpaceBroadcastScope(this.deps.db, row.workspaceId, row.spaceId);
      this.broadcastPage(pageId, event, resolvedScope);
    } catch (err) {
      this.deps.logger.error({ err, pageId, eventType: event.type }, 'ws_fallback_page_broadcast_failed');
    }
  }

  private async evictSpaceRoomsFromDb(spaceId: string, allowedSet: Set<string>): Promise<void> {
    const activePageIdSet = new Set<string>();
    for (const roomId of this.rooms.keys()) {
      if (roomId.startsWith('page:')) {
        activePageIdSet.add(roomId.slice(5));
      }
    }
    for (const pid of this.yjsManager.getActivePageIds()) {
      activePageIdSet.add(pid);
    }
    const activePageIds = [...activePageIdSet];
    if (activePageIds.length === 0) return;

    const spacePages = await this.deps.db
      .select({ id: pages.id })
      .from(pages)
      .where(and(eq(pages.spaceId, spaceId), inArray(pages.id, activePageIds)));

    for (const p of spacePages) {
      this.prunePageRoom(p.id, allowedSet);
    }
    if (allowedSet.size === 0 && spacePages.length > 0) {
      this.yjsManager.destroyRooms(spacePages.map((p) => p.id));
    }
  }

  public broadcastWorkspace(workspaceId: string, event: RealtimeEvent, scope?: BroadcastScope): void {
    if (event.type === 'notification:created') {
      this.sendToRoom(`workspace:${workspaceId}`, event, new Set([event.recipientUserId]));
      return;
    }
    if (scope?.allowedUserIds !== undefined) {
      this.sendToRoom(`workspace:${workspaceId}`, event, new Set(scope.allowedUserIds));
      return;
    }
    if (scope?.isPrivate === false) {
      this.sendToRoom(`workspace:${workspaceId}`, event);
      return;
    }
    void this.resolveAndBroadcastWorkspace(workspaceId, event, scope);
  }

  public broadcastPage(pageId: string, event: RealtimeEvent, scope?: BroadcastScope): void {
    if (event.type === 'notification:created') {
      this.sendToRoom(`page:${pageId}`, event, new Set([event.recipientUserId]));
      return;
    }
    if (scope?.isPrivate === false) {
      this.sendToRoom(`page:${pageId}`, event);
      return;
    }
    if (scope?.isPrivate === true && scope.allowedUserIds !== undefined) {
      const allowedSet = new Set(scope.allowedUserIds);
      this.prunePageRoom(pageId, allowedSet);
      this.sendToRoom(`page:${pageId}`, event, allowedSet);
      return;
    }
    void this.resolveAndBroadcastPage(pageId, event, scope);
  }

  public evictSpaceUnauthorized(spaceId: string, allowedUserIds: string[], pageIds?: string[]): void {
    const allowedSet = new Set(allowedUserIds);
    if (pageIds !== undefined) {
      for (const pageId of pageIds) {
        this.prunePageRoom(pageId, allowedSet);
      }
      if (allowedUserIds.length === 0 && pageIds.length > 0) {
        this.yjsManager.destroyRooms(pageIds);
      }
      return;
    }
    void this.evictSpaceRoomsFromDb(spaceId, allowedSet);
  }

  public beginYjsReset(pageId: string): YjsResetGuard {
    return this.yjsManager.beginReset(pageId);
  }

  public async resetYjsRoom(pageId: string, opts: YjsResetCommitOptions): Promise<void> {
    await this.yjsManager.resetRoom(pageId, opts);
  }

  public isActiveYjsEditor(pageId: string, userId: string, workspaceId: string, epoch: number): boolean {
    return this.yjsManager.isActiveYjsEditor(pageId, userId, workspaceId, epoch);
  }

  public notifyYjsPageLocked(pageId: string, isLocked: boolean): void {
    this.yjsManager.notifyPageLocked(pageId, isLocked);
  }

  public evictYjsPages(pageIds: string[]): void {
    this.yjsManager.destroyRooms(pageIds);
  }

  private disconnectUserSockets(userId: string, workspaceId?: string): void {
    const toClose: WebSocket[] = [];
    for (const [ws, meta] of this.clients.entries()) {
      if (meta.userId === userId && (workspaceId === undefined || meta.workspaceId === workspaceId)) {
        toClose.push(ws);
      }
    }
    for (const ws of toClose) {
      this.cleanupClient(ws, { revokeGrace: true });
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(1008, 'Account deactivated');
      }
    }
    // Revoke any active Yjs detached-snapshot grace window even if no sockets are currently open
    this.yjsManager.revokeUserGrace(workspaceId, userId);
  }

  public async syncUserAccess(
    workspaceId: string,
    userId: string,
    options?: { disconnect?: boolean; disconnectWorkspaceOnly?: boolean }
  ): Promise<void> {
    if (options?.disconnectWorkspaceOnly) {
      this.disconnectUserSockets(userId, workspaceId);
      return;
    }

    if (options?.disconnect) {
      this.disconnectUserSockets(userId);
      return;
    }

    const wsRoom = this.rooms.get(`workspace:${workspaceId}`);
    const userSockets: WebSocket[] = [];
    if (wsRoom) {
      for (const ws of wsRoom) {
        const meta = this.clients.get(ws);
        if (meta && meta.userId === userId) {
          userSockets.push(ws);
        }
      }
    }
    const gracePageIds = this.yjsManager.getUserGracePageIds(workspaceId, userId);
    if (userSockets.length === 0 && gracePageIds.length === 0) return;

    const pageIdSet = new Set<string>(gracePageIds);
    for (const ws of userSockets) {
      const meta = this.clients.get(ws);
      if (!meta) continue;
      for (const roomId of meta.rooms) {
        if (roomId.startsWith('page:')) {
          pageIdSet.add(roomId.slice(5));
        }
      }
    }

    const memberRows = await this.deps.db
      .select({
        role: workspaceMembers.role,
        userIsActive: users.isActive,
        memberIsActive: workspaceMembers.isActive
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
      .limit(1);

    const member = memberRows[0];
    if (!member) {
      this.disconnectUserSockets(userId, workspaceId);
      return;
    }
    if (!member.userIsActive) {
      this.disconnectUserSockets(userId);
      return;
    }
    if (!member.memberIsActive) {
      this.disconnectUserSockets(userId, workspaceId);
      return;
    }

    const nextRole = member.role as WorkspaceRole;
    if (nextRole === 'viewer') {
      this.yjsManager.revokeUserGrace(workspaceId, userId);
    }
    for (const ws of userSockets) {
      const meta = this.clients.get(ws);
      if (meta) {
        meta.role = nextRole;
        this.yjsManager.updateSubscriberRole(ws, nextRole, { workspaceId, userId });
      }
    }

    if (pageIdSet.size === 0) return;

    const pageRows = await this.deps.db
      .select({
        id: pages.id,
        deletedAt: pages.deletedAt,
        isPrivate: spaces.isPrivate,
        memberUserId: spaceMembers.userId
      })
      .from(pages)
      .innerJoin(spaces, eq(spaces.id, pages.spaceId))
      .leftJoin(spaceMembers, and(eq(spaceMembers.spaceId, spaces.id), eq(spaceMembers.userId, userId)))
      .where(and(eq(pages.workspaceId, workspaceId), inArray(pages.id, [...pageIdSet])));

    const pageAccessMap = new Map(pageRows.map((p) => [p.id, p]));
    const evictedRooms = new Set<string>();

    for (const pageId of pageIdSet) {
      const row = pageAccessMap.get(pageId);
      const allowed =
        Boolean(row) &&
        row!.deletedAt === null &&
        (!row!.isPrivate || nextRole === 'admin' || Boolean(row!.memberUserId));
      if (!allowed) {
        this.yjsManager.revokeUserGrace(workspaceId, userId, pageId);
        const roomId = `page:${pageId}`;
        for (const ws of userSockets) {
          const meta = this.clients.get(ws);
          if (meta?.rooms.has(roomId)) {
            this.removeSocketFromRoomOnly(ws, roomId);
            this.yjsManager.detachSocket(ws, pageId, { revokeGrace: true });
            evictedRooms.add(roomId);
          }
        }
      }
    }

    for (const roomId of evictedRooms) {
      this.emitPresence(roomId);
    }
  }

  public revokeUserTokenVersion(userId: string, minTokenVersion: number, reason = 'Session revoked'): void {
    const toClose: WebSocket[] = [];
    for (const [ws, meta] of this.clients.entries()) {
      if (meta.userId === userId && meta.tokenVersion < minTokenVersion) {
        toClose.push(ws);
      }
    }
    for (const ws of toClose) {
      this.cleanupClient(ws, { revokeGrace: true });
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(1008, reason);
      }
    }
    this.yjsManager.revokeUserGrace(undefined, userId);
  }

  public async close(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const ws of this.clients.keys()) {
      ws.terminate();
    }
    this.clients.clear();
    this.rooms.clear();
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
    await this.yjsManager.close();
  }
}
