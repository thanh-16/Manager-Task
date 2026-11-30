import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import type { RealtimeEvent, WorkspaceRole } from '@teamdesk/shared';
import type { Database } from '../../db/client.js';
import { pages, spaceMembers, spaces, taskDatabases, users, workspaceMembers } from '../../db/schema.js';
import { verifyAccessToken } from '../../lib/jwt.js';
import type { AppLogger } from '../../lib/logger.js';
import {
  resolvePrivateSpaceAudience,
  resolveSpaceBroadcastScope,
  type BroadcastScope,
  type RealtimePublisher
} from '../../lib/realtimeBus.js';
import { AUTH_COOKIE_NAME } from '../../middleware/auth.js';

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
}

const WsClientFrameSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping') }),
  z.object({ type: z.literal('join_page'), pageId: z.string().uuid() }),
  z.object({ type: z.literal('leave_page'), pageId: z.string().uuid() })
]);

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

const MAX_ROOMS_PER_SOCKET = 20;
const MAX_SOCKETS_PER_USER = 15;
const MAX_TOTAL_SOCKETS = 500;
const WS_MAX_PAYLOAD_BYTES = 64 * 1024;
const WS_MAX_BUFFERED_BYTES = 1_048_576; // 1 MiB backpressure threshold
const WS_BUCKET_MAX_TOKENS = 20;
const WS_BUCKET_REFILL_PER_SEC = 10;

export class RealtimeHub implements RealtimePublisher {
  private readonly wss: WebSocketServer;
  private readonly clients = new Map<WebSocket, ClientMeta>();
  private readonly rooms = new Map<string, Set<WebSocket>>();
  private readonly allowedOrigins: Set<string>;
  private readonly pendingByUser = new Map<string, number>();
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

    this.heartbeatTimer = setInterval(() => {
      const now = Date.now();
      for (const [ws, meta] of [...this.clients.entries()]) {
        if (meta.expiresAtMs !== null && now >= meta.expiresAtMs) {
          this.cleanupClient(ws);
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
        lastRefillAt: Date.now()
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
      void this.handleClientMessage(ws, raw);
    });

    ws.on('close', () => this.cleanupClient(ws));
    ws.on('error', () => this.cleanupClient(ws));
  }

  private consumeSocketToken(meta: ClientMeta): boolean {
    const now = Date.now();
    const elapsedSec = Math.max(0, (now - meta.lastRefillAt) / 1000);
    meta.tokens = Math.min(WS_BUCKET_MAX_TOKENS, meta.tokens + elapsedSec * WS_BUCKET_REFILL_PER_SEC);
    meta.lastRefillAt = now;
    if (meta.tokens < 1) {
      return false;
    }
    meta.tokens -= 1;
    return true;
  }

  private async handleClientMessage(ws: WebSocket, raw: WebSocket.RawData): Promise<void> {
    try {
      const meta = this.clients.get(ws);
      if (!meta) return;

      // Per-socket token-bucket rate limiter enforced BEFORE JSON.parse or DB queries
      if (!this.consumeSocketToken(meta)) {
        this.cleanupClient(ws);
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close(1008, 'Rate limit exceeded');
        }
        return;
      }

      const rawText = decodeRawWsData(raw);
      const parsedJson = JSON.parse(rawText) as unknown;
      const frame = WsClientFrameSchema.safeParse(parsedJson);
      if (!frame.success) return;

      const msg = frame.data;
      if (msg.type === 'ping') {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'pong' }));
        }
        return;
      }

      if (msg.type === 'join_page') {
        if (meta.rooms.size >= MAX_ROOMS_PER_SOCKET) return;

        // Enforce strict tenant isolation + live RBAC + private space membership check
        const ownedPage = await this.deps.db
          .select({
            id: pages.id,
            isPrivate: spaces.isPrivate,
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
          .where(
            and(
              eq(pages.id, msg.pageId),
              eq(pages.workspaceId, meta.workspaceId),
              isNull(pages.deletedAt)
            )
          )
          .limit(1);

        const row = ownedPage[0];
        if (!row || !row.userIsActive || !row.memberIsActive) return;
        meta.role = row.workspaceRole as WorkspaceRole;
        if (row.isPrivate && row.workspaceRole !== 'admin' && !row.memberUserId) return;
        if (ws.readyState !== WebSocket.OPEN || !this.clients.has(ws)) return;
        if (meta.rooms.size >= MAX_ROOMS_PER_SOCKET) return;

        const roomId = `page:${msg.pageId}`;
        this.joinRoom(ws, roomId);
        this.emitPresence(roomId);
        return;
      }

      if (msg.type === 'leave_page') {
        const roomId = `page:${msg.pageId}`;
        if (!meta.rooms.has(roomId)) return;
        this.leaveRoom(ws, roomId);
        this.emitPresence(roomId);
      }
    } catch {
      // Ignore malformed frames without crashing server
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

  private leaveRoom(ws: WebSocket, roomId: string): void {
    const meta = this.clients.get(ws);
    if (meta) meta.rooms.delete(roomId);
    const set = this.rooms.get(roomId);
    if (set) {
      set.delete(ws);
      if (set.size === 0) this.rooms.delete(roomId);
    }
  }

  private cleanupClient(ws: WebSocket): void {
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
      this.emitPresence(roomId);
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

  private sendToRoom(roomId: string, event: RealtimeEvent, allowedUserIds?: Set<string>): void {
    const sockets = this.rooms.get(roomId);
    if (!sockets || sockets.size === 0) return;
    const serialized = JSON.stringify(event);
    for (const ws of [...sockets]) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (allowedUserIds !== undefined) {
        const meta = this.clients.get(ws);
        if (!meta || !allowedUserIds.has(meta.userId)) continue;
      }
      if (ws.bufferedAmount > WS_MAX_BUFFERED_BYTES) {
        this.deps.logger.warn({ roomId, bufferedAmount: ws.bufferedAmount }, 'ws_slow_consumer_evicted');
        this.cleanupClient(ws);
        ws.terminate();
        continue;
      }
      try {
        ws.send(serialized);
      } catch (err) {
        this.deps.logger.warn(
          { roomId, err: err instanceof Error ? err.message : String(err) },
          'ws_send_failed'
        );
        this.cleanupClient(ws);
        ws.terminate();
      }
    }
  }

  private prunePageRoom(pageId: string, allowedUserIds: Set<string>): void {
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
    for (const ws of toEvict) {
      this.leaveRoom(ws, roomId);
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
    const activePageIds: string[] = [];
    for (const roomId of this.rooms.keys()) {
      if (roomId.startsWith('page:')) {
        activePageIds.push(roomId.slice(5));
      }
    }
    if (activePageIds.length === 0) return;

    const spacePages = await this.deps.db
      .select({ id: pages.id })
      .from(pages)
      .where(and(eq(pages.spaceId, spaceId), inArray(pages.id, activePageIds)));

    for (const p of spacePages) {
      this.prunePageRoom(p.id, allowedSet);
    }
  }

  public broadcastWorkspace(workspaceId: string, event: RealtimeEvent, scope?: BroadcastScope): void {
    if (scope?.isPrivate === false) {
      this.sendToRoom(`workspace:${workspaceId}`, event);
      return;
    }
    if (scope?.isPrivate === true && scope.allowedUserIds !== undefined) {
      this.sendToRoom(`workspace:${workspaceId}`, event, new Set(scope.allowedUserIds));
      return;
    }
    void this.resolveAndBroadcastWorkspace(workspaceId, event, scope);
  }

  public broadcastPage(pageId: string, event: RealtimeEvent, scope?: BroadcastScope): void {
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
      return;
    }
    void this.evictSpaceRoomsFromDb(spaceId, allowedSet);
  }

  private disconnectUserSockets(userId: string, workspaceId?: string): void {
    const toClose: WebSocket[] = [];
    for (const [ws, meta] of this.clients.entries()) {
      if (meta.userId === userId && (workspaceId === undefined || meta.workspaceId === workspaceId)) {
        toClose.push(ws);
      }
    }
    for (const ws of toClose) {
      this.cleanupClient(ws);
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(1008, 'Account deactivated');
      }
    }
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
    if (!wsRoom || wsRoom.size === 0) return;

    const userSockets: WebSocket[] = [];
    for (const ws of wsRoom) {
      const meta = this.clients.get(ws);
      if (meta && meta.userId === userId) {
        userSockets.push(ws);
      }
    }
    if (userSockets.length === 0) return;

    const pageIdSet = new Set<string>();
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
    for (const ws of userSockets) {
      const meta = this.clients.get(ws);
      if (meta) meta.role = nextRole;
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
        const roomId = `page:${pageId}`;
        for (const ws of userSockets) {
          const meta = this.clients.get(ws);
          if (meta?.rooms.has(roomId)) {
            this.leaveRoom(ws, roomId);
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
      this.cleanupClient(ws);
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(1008, reason);
      }
    }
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
  }
}
