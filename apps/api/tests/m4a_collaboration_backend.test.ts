import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { addDaysDateOnly, getTodayDateOnlyUtc7, normalizeDateOnlyToIso } from '@teamdesk/shared';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { pageVersions, pages, spaces, users, workspaceMembers, workspaces } from '../src/db/schema.js';
import { seedDatabase, type SeedResult } from '../src/db/seed.js';
import { createLogger } from '../src/lib/logger.js';
import { hashPassword } from '../src/lib/password.js';
import {
  COMPLETED_STATUS_KEYS,
  detectMentionedUserIdsInText,
  foldVietnamese
} from '../src/modules/collaboration/service.js';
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

function expectNoWsEvent<T extends { type: string }>(
  ws: WebSocket,
  predicate: (evt: T) => boolean,
  windowMs = 400
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onMessage = (raw: WebSocket.RawData) => {
      try {
        const parsed = JSON.parse(raw.toString('utf8')) as T;
        if (predicate(parsed)) {
          clearTimeout(timer);
          ws.off('message', onMessage);
          reject(new Error(`Unexpected WebSocket event received: ${JSON.stringify(parsed)}`));
        }
      } catch {
        // ignore
      }
    };

    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      resolve();
    }, windowMs);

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

describe('M4a Collaboration Backend Suite (Migration 0009, Anchored Comments, Notifications, Activity Logs, Page Versions)', () => {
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
  let vnMemberUserId: string;
  let vnMemberToken: string;
  let tenantBToken: string;
  let tenantBWorkspaceId: string;
  const openSockets: WebSocket[] = [];

  async function api(path: string, init?: RequestInit & { token?: string; rawBody?: boolean }) {
    const headers = new Headers(init?.headers);
    if (init?.token) headers.set('Authorization', `Bearer ${init.token}`);
    if (init?.body && !init.rawBody && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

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
      'TRUNCATE TABLE page_versions, activity_logs, notifications, uploads, user_favorites, templates, agent_idempotency_records, agent_api_keys, comments, database_item_values, database_items, database_views, database_properties, task_databases, pages, space_members, spaces, workspace_members, workspaces, users CASCADE;'
    );
    seed = await seedDatabase(conn.db);

    // Create an additional Vietnamese-named member in Workspace A for diacritic @mention testing
    const vnPassHash = await hashPassword('Member@123456');
    const vnUserRows = await conn.db
      .insert(users)
      .values({
        email: 'nguyenvananh@teamdesk.local',
        passwordHash: vnPassHash,
        displayName: 'Nguyễn Văn Ánh'
      })
      .returning();
    vnMemberUserId = vnUserRows[0]!.id;
    await conn.db.insert(workspaceMembers).values({
      workspaceId: seed.workspaceId,
      userId: vnMemberUserId,
      role: 'member',
      isActive: true
    });

    // Create isolated Tenant B workspace & admin user for cross-workspace isolation tests
    const tenantBWsRows = await conn.db
      .insert(workspaces)
      .values({ name: 'Tenant B Corp', slug: 'tenant-b-m4a' })
      .returning();
    tenantBWorkspaceId = tenantBWsRows[0]!.id;
    await conn.db.insert(spaces).values({
      workspaceId: tenantBWorkspaceId,
      name: 'General',
      slug: 'general',
      icon: 'folder',
      isPrivate: false,
      position: 'a0'
    });
    const tenantBPassHash = await hashPassword('TenantB@123456');
    const tenantBUserRows = await conn.db
      .insert(users)
      .values({
        email: 'admin@tenantb.local',
        passwordHash: tenantBPassHash,
        displayName: 'Tenant B Admin'
      })
      .returning();
    await conn.db.insert(workspaceMembers).values({
      workspaceId: tenantBWorkspaceId,
      userId: tenantBUserRows[0]!.id,
      role: 'admin',
      isActive: true
    });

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

    const loginAdmin = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
    });
    expect(loginAdmin.status).toBe(200);
    adminToken = String(loginAdmin.json.token);

    const loginMember = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'member@teamdesk.local', password: 'Member@123456' })
    });
    expect(loginMember.status).toBe(200);
    memberToken = String(loginMember.json.token);

    const loginViewer = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'viewer@teamdesk.local', password: 'Viewer@123456' })
    });
    expect(loginViewer.status).toBe(200);
    viewerToken = String(loginViewer.json.token);

    const loginVnMember = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'nguyenvananh@teamdesk.local', password: 'Member@123456' })
    });
    expect(loginVnMember.status).toBe(200);
    vnMemberToken = String(loginVnMember.json.token);

    const loginTenantB = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@tenantb.local', password: 'TenantB@123456', workspaceSlug: 'tenant-b-m4a' })
    });
    expect(loginTenantB.status).toBe(200);
    tenantBToken = String(loginTenantB.json.token);
  });

  afterAll(async () => {
    for (const ws of openSockets) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    await realtime.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await conn.close();
  });

  it('persists anchored comment metadata across POST/GET/PATCH/resolve and rejects incoherent anchor payloads', async () => {
    const pageRes = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'Anchored Comments Doc' })
    });
    expect(pageRes.status).toBe(201);
    const pageId = (pageRes.json.page as { id: string }).id;

    // Validation rejections
    const badRange = await api(`/api/v1/pages/${pageId}/comments`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ body: 'Invalid range', anchorId: 'anc_1', anchorFrom: 20, anchorTo: 10 })
    });
    expect(badRange.status).toBe(422);

    const missingAnchorId = await api(`/api/v1/pages/${pageId}/comments`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ body: 'Missing anchorId', anchorText: 'some text' })
    });
    expect(missingAnchorId.status).toBe(422);

    const badAnchorId = await api(`/api/v1/pages/${pageId}/comments`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ body: 'Bad id', anchorId: '<script>' })
    });
    expect(badAnchorId.status).toBe(422);

    // Valid anchored comment
    const createRes = await api(`/api/v1/pages/${pageId}/comments`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        body: 'Review this clause please',
        anchorId: 'anc_clause_1',
        anchorText: 'SLA target is 99.9%',
        anchorFrom: 12,
        anchorTo: 31
      })
    });
    expect(createRes.status).toBe(201);
    const created = createRes.json.comment as Record<string, unknown>;
    expect(created.anchorId).toBe('anc_clause_1');
    expect(created.anchorText).toBe('SLA target is 99.9%');
    expect(created.anchorFrom).toBe(12);
    expect(created.anchorTo).toBe(31);

    // GET returns all anchor columns
    const listRes = await api(`/api/v1/pages/${pageId}/comments`, { token: viewerToken });
    expect(listRes.status).toBe(200);
    const listed = (listRes.json.items as Array<Record<string, unknown>>)[0]!;
    expect(listed.anchorId).toBe('anc_clause_1');
    expect(listed.anchorText).toBe('SLA target is 99.9%');
    expect(listed.anchorFrom).toBe(12);
    expect(listed.anchorTo).toBe(31);

    // PATCH body preserves anchor columns
    const editRes = await api(`/api/v1/comments/${created.id}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ body: 'Updated clause review' })
    });
    expect(editRes.status).toBe(200);
    expect((editRes.json.comment as Record<string, unknown>).anchorId).toBe('anc_clause_1');

    // PATCH resolve preserves anchor columns & records activity
    const resolveRes = await api(`/api/v1/comments/${created.id}/resolve`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({ isResolved: true })
    });
    expect(resolveRes.status).toBe(200);
    expect((resolveRes.json.comment as Record<string, unknown>).isResolved).toBe(true);
    expect((resolveRes.json.comment as Record<string, unknown>).anchorId).toBe('anc_clause_1');

    const reopenRes = await api(`/api/v1/comments/${created.id}/resolve`, {
      method: 'PATCH',
      token: memberToken,
      body: JSON.stringify({ isResolved: false })
    });
    expect(reopenRes.status).toBe(200);

    const actRes = await api(`/api/v1/pages/${pageId}/activity`, { token: viewerToken });
    expect(actRes.status).toBe(200);
    const actions = (actRes.json.activities as Array<{ action: string }>).map((a) => a.action);
    expect(actions).toContain('comment_created');
    expect(actions).toContain('comment_resolved');
    expect(actions).toContain('comment_reopened');
  });

  it('delivers comment @mentions (Vietnamese + email + local-part, no email false-positive, no self-notify) & comment_reply with strict recipient-only WS scoping and private-space isolation', async () => {
    const adminWs = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    const memberWs = await openWs(wsBaseUrl, { Authorization: `Bearer ${memberToken}` });
    const viewerWs = await openWs(wsBaseUrl, { Authorization: `Bearer ${viewerToken}` });
    const vnWs = await openWs(wsBaseUrl, { Authorization: `Bearer ${vnMemberToken}` });
    const tenantBWs = await openWs(wsBaseUrl, { Authorization: `Bearer ${tenantBToken}` });
    openSockets.push(adminWs, memberWs, viewerWs, vnWs, tenantBWs);

    const pageRes = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'Discussion Thread Doc' })
    });
    const pageId = (pageRes.json.page as { id: string }).id;

    // 1. Non-false-positive email-in-text + self-mention (@admin) -> ZERO notifications
    const noMatchP1 = expectNoWsEvent(memberWs, (e) => e.type === 'notification:created');
    const noMatchP2 = expectNoWsEvent(adminWs, (e) => e.type === 'notification:created');
    const cNoMatch = await api(`/api/v1/pages/${pageId}/comments`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ body: 'Please contact foo@member.com and @admin for info.' })
    });
    expect(cNoMatch.status).toBe(201);
    await Promise.all([noMatchP1, noMatchP2]);

    // 2. Mention Vietnamese name (unaccented) + local-part (@member.) -> ONLY member & vnMember receive WS event; viewer, admin, tenantB do NOT!
    const memberNotifPromise = waitForWsEvent<{ type: string; recipientUserId: string; notificationType: string }>(
      memberWs,
      (e) => e.type === 'notification:created'
    );
    const vnNotifPromise = waitForWsEvent<{ type: string; recipientUserId: string; notificationType: string }>(
      vnWs,
      (e) => e.type === 'notification:created'
    );
    const viewerNoNotif = expectNoWsEvent(viewerWs, (e) => e.type === 'notification:created');
    const adminNoNotif = expectNoWsEvent(adminWs, (e) => e.type === 'notification:created');
    const tenantBNoNotif = expectNoWsEvent(tenantBWs, (e) => e.type === 'notification:created');

    const rootCommentRes = await api(`/api/v1/pages/${pageId}/comments`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        body: 'Xin chào @Nguyen Van Anh và @member. Vui lòng xem tài liệu này!'
      })
    });
    expect(rootCommentRes.status).toBe(201);
    const rootCommentId = (rootCommentRes.json.comment as { id: string }).id;

    const [memberEvt, vnEvt] = await Promise.all([
      memberNotifPromise,
      vnNotifPromise,
      viewerNoNotif,
      adminNoNotif,
      tenantBNoNotif
    ]);
    expect(memberEvt.recipientUserId).toBe(seed.memberUserId);
    expect(memberEvt.notificationType).toBe('mention');
    expect(vnEvt.recipientUserId).toBe(vnMemberUserId);
    expect(vnEvt.notificationType).toBe('mention');

    // 3. Threaded reply by Member that ALSO @mentions Admin -> Admin gets 1 'mention' (NOT duplicate comment_reply!)
    const adminMentionPromise = waitForWsEvent<{ type: string; notificationType: string; commentId: string }>(
      adminWs,
      (e) => e.type === 'notification:created'
    );
    const reply1Res = await api(`/api/v1/pages/${pageId}/comments`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({
        parentCommentId: rootCommentId,
        body: 'Đã nhận @admin@teamdesk.local, mình sẽ xử lý ngay.'
      })
    });
    expect(reply1Res.status).toBe(201);
    const reply1Id = (reply1Res.json.comment as { id: string }).id;
    const adminEvt = await adminMentionPromise;
    expect(adminEvt.notificationType).toBe('mention');
    expect(adminEvt.commentId).toBe(reply1Id);

    // Check Admin DB notifications for reply1Id -> strictly 1 row (deduped!)
    const adminNotifsRes = await api('/api/v1/notifications', { token: adminToken });
    const adminReply1Notifs = (adminNotifsRes.json.notifications as Array<{ commentId: string | null; type: string }>).filter(
      (n) => n.commentId === reply1Id
    );
    expect(adminReply1Notifs).toHaveLength(1);
    expect(adminReply1Notifs[0]!.type).toBe('mention');

    // 4. Reply by vnMember without @mentions -> notifies both Admin (root author) and Member (thread participant) with 'comment_reply', NOT self!
    const adminReplyPromise = waitForWsEvent<{ type: string; notificationType: string; commentId: string }>(
      adminWs,
      (e) => e.type === 'notification:created'
    );
    const memberReplyPromise = waitForWsEvent<{ type: string; notificationType: string; commentId: string }>(
      memberWs,
      (e) => e.type === 'notification:created'
    );
    const vnNoSelf = expectNoWsEvent(vnWs, (e) => e.type === 'notification:created');

    const reply2Res = await api(`/api/v1/pages/${pageId}/comments`, {
      method: 'POST',
      token: vnMemberToken,
      body: JSON.stringify({
        parentCommentId: reply1Id,
        body: 'Mình cũng đã kiểm tra xong phần này.'
      })
    });
    expect(reply2Res.status).toBe(201);
    const [aRep, mRep] = await Promise.all([adminReplyPromise, memberReplyPromise, vnNoSelf]);
    expect(aRep.notificationType).toBe('comment_reply');
    expect(mRep.notificationType).toBe('comment_reply');

    // 5. Private space isolation: Admin creates private space WITHOUT Member -> @member comment MUST NOT notify Member!
    const privSpaceRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Secret Exec Space', isPrivate: true, memberUserIds: [] })
    });
    expect(privSpaceRes.status).toBe(201);
    const privSpaceId = (privSpaceRes.json.space as { id: string }).id;

    const privPageRes = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: privSpaceId, title: 'Top Secret Roadmap' })
    });
    const privPageId = (privPageRes.json.page as { id: string }).id;

    const memberNoLeak = expectNoWsEvent(memberWs, (e) => e.type === 'notification:created');
    const secretCommentRes = await api(`/api/v1/pages/${privPageId}/comments`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ body: 'Do not leak to @member or @viewer@teamdesk.local!' })
    });
    expect(secretCommentRes.status).toBe(201);
    await memberNoLeak;

    const memberAfterSecret = await api('/api/v1/notifications', { token: memberToken });
    const leaked = (memberAfterSecret.json.notifications as Array<{ pageId: string | null }>).filter(
      (n) => n.pageId === privPageId
    );
    expect(leaked).toHaveLength(0);
  });

  it('enforces Notifications API lifecycle, Viewer access, cross-user/workspace isolation, post-creation soft-delete & private-space revocation filtering, task_assigned, page TipTap mention diffing, and idempotent UTC+7 due_soon', async () => {
    // 1. Page TipTap @mention diffing: POST mentions Viewer, PATCH keeps Viewer and adds Member
    const mentionPageRes = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'Mention Diff Page',
        contentJson: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: 'CC ' },
                { type: 'mention', attrs: { id: seed.viewerUserId, label: 'Khanh Linh (Viewer)', mentionType: 'user' } },
                { type: 'mention', attrs: { id: seed.adminUserId, label: 'Self', mentionType: 'user' } }
              ]
            }
          ]
        }
      })
    });
    expect(mentionPageRes.status).toBe(201);
    const mentionPage = mentionPageRes.json.page as { id: string; rowVersion: number };

    // Viewer can read & mark-read own notification (empty body defaults to isRead: true)
    const viewerList1 = await api('/api/v1/notifications?unreadOnly=true&type=mention', { token: viewerToken });
    expect(viewerList1.status).toBe(200);
    const viewerMentionNotifs = (viewerList1.json.notifications as Array<{ id: string; pageId: string | null; isRead: boolean }>).filter(
      (n) => n.pageId === mentionPage.id
    );
    expect(viewerMentionNotifs).toHaveLength(1);
    const viewerNotifId = viewerMentionNotifs[0]!.id;

    // Cross-user & cross-workspace 404 isolation
    const memberStealRes = await api(`/api/v1/notifications/${viewerNotifId}/read`, {
      method: 'PATCH',
      token: memberToken
    });
    expect(memberStealRes.status).toBe(404);
    const tenantBStealRes = await api(`/api/v1/notifications/${viewerNotifId}/read`, {
      method: 'PATCH',
      token: tenantBToken
    });
    expect(tenantBStealRes.status).toBe(404);

    // Viewer marks read with empty body, then marks unread, then read-all
    const markReadEmpty = await api(`/api/v1/notifications/${viewerNotifId}/read`, {
      method: 'PATCH',
      token: viewerToken
    });
    expect(markReadEmpty.status).toBe(200);
    expect((markReadEmpty.json.notification as { isRead: boolean; readAt: string | null }).isRead).toBe(true);
    expect((markReadEmpty.json.notification as { readAt: string | null }).readAt).not.toBeNull();

    const markUnread = await api(`/api/v1/notifications/${viewerNotifId}/read`, {
      method: 'PATCH',
      token: viewerToken,
      body: JSON.stringify({ isRead: false })
    });
    expect(markUnread.status).toBe(200);
    expect((markUnread.json.notification as { isRead: boolean; readAt: string | null }).isRead).toBe(false);
    expect((markUnread.json.notification as { readAt: string | null }).readAt).toBeNull();

    const readAllViewer = await api('/api/v1/notifications/read-all', {
      method: 'POST',
      token: viewerToken
    });
    expect(readAllViewer.status).toBe(200);
    expect(Number(readAllViewer.json.updatedCount)).toBeGreaterThanOrEqual(1);

    const viewerUnreadAfter = await api('/api/v1/notifications/unread-count', { token: viewerToken });
    expect(viewerUnreadAfter.status).toBe(200);
    expect(viewerUnreadAfter.json.unreadCount).toBe(0);

    // PATCH page keeping Viewer mention & adding Member mention -> ONLY Member notified (Viewer still 0 unread!)
    const patchMentionRes = await api(`/api/v1/pages/${mentionPage.id}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({
        rowVersion: mentionPage.rowVersion,
        contentJson: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'mention', attrs: { id: seed.viewerUserId, label: 'Khanh Linh (Viewer)', mentionType: 'user' } },
                { type: 'mention', attrs: { id: seed.memberUserId, label: 'Minh Anh (Member)', mentionType: 'user' } }
              ]
            }
          ]
        }
      })
    });
    expect(patchMentionRes.status).toBe(200);

    const viewerUnreadStillZero = await api('/api/v1/notifications/unread-count', { token: viewerToken });
    expect(viewerUnreadStillZero.json.unreadCount).toBe(0);

    const memberNotifsForPage = await api('/api/v1/notifications?type=mention', { token: memberToken });
    const matchedMemberPageNotif = (
      memberNotifsForPage.json.notifications as Array<{ id: string; pageId: string | null }>
    ).find((n) => n.pageId === mentionPage.id);
    expect(matchedMemberPageNotif).toBeDefined();

    // Soft-deleting the page hides the notification immediately across GET, unread-count, and PATCH /:id/read (404)
    const delMentionPage = await api(`/api/v1/pages/${mentionPage.id}`, {
      method: 'DELETE',
      token: adminToken
    });
    expect(delMentionPage.status).toBe(200);

    const memberAfterDelete = await api('/api/v1/notifications?type=mention', { token: memberToken });
    expect(
      (memberAfterDelete.json.notifications as Array<{ id: string }>).some((n) => n.id === matchedMemberPageNotif!.id)
    ).toBe(false);
    const patchDeletedNotif = await api(`/api/v1/notifications/${matchedMemberPageNotif!.id}/read`, {
      method: 'PATCH',
      token: memberToken
    });
    expect(patchDeletedNotif.status).toBe(404);

    // 2. Private-space revocation hides prior notifications
    const revSpaceRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Revocable Private Space', isPrivate: true, memberUserIds: [seed.memberUserId] })
    });
    const revSpaceId = (revSpaceRes.json.space as { id: string }).id;
    const revPageRes = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        spaceId: revSpaceId,
        title: 'Revocable Secret Doc',
        contentJson: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'mention', attrs: { id: seed.memberUserId, label: 'Member', mentionType: 'user' } }]
            }
          ]
        }
      })
    });
    const revPageId = (revPageRes.json.page as { id: string }).id;

    const beforeRevoke = await api('/api/v1/notifications', { token: memberToken });
    const revNotif = (beforeRevoke.json.notifications as Array<{ id: string; pageId: string | null }>).find(
      (n) => n.pageId === revPageId
    );
    expect(revNotif).toBeDefined();

    // Admin removes Member from private space -> notification immediately disappears & PATCH returns 404
    const revokeRes = await api(`/api/v1/spaces/${revSpaceId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ memberUserIds: [] })
    });
    expect(revokeRes.status).toBe(200);

    const afterRevoke = await api('/api/v1/notifications', { token: memberToken });
    expect((afterRevoke.json.notifications as Array<{ id: string }>).some((n) => n.id === revNotif!.id)).toBe(false);
    const patchRevokedNotif = await api(`/api/v1/notifications/${revNotif!.id}/read`, {
      method: 'PATCH',
      token: memberToken
    });
    expect(patchRevokedNotif.status).toBe(404);

    // 3. task_assigned on create, single update, bulk-update (skipping self, unchanged, locked, and private-space non-members)
    const privDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: revSpaceId, name: 'Private Exec Tasks' })
    });
    expect(privDbRes.status).toBe(201);
    const privDbId = (privDbRes.json.database as { id: string }).id;

    // Assign task in private space to Member (no longer in revSpaceId) -> ZERO notification!
    const privTaskRes = await api(`/api/v1/databases/${privDbId}/items`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ title: 'Secret Task', assigneeId: seed.memberUserId })
    });
    expect(privTaskRes.status).toBe(201);
    const privItemId = (privTaskRes.json.item as { id: string }).id;
    const memberPrivTaskNotifs = await api('/api/v1/notifications?type=task_assigned', { token: memberToken });
    expect(
      (memberPrivTaskNotifs.json.notifications as Array<{ itemId: string | null }>).some((n) => n.itemId === privItemId)
    ).toBe(false);

    // Public database task create/update/bulk-update
    const t1Res = await api(`/api/v1/databases/${seed.databaseId}/items`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ title: 'Public Task One', assigneeId: seed.memberUserId })
    });
    expect(t1Res.status).toBe(201);
    const t1 = t1Res.json.item as { id: string; pageId: string; rowVersion: number };

    // Self-assigned task -> no notification for Admin
    const tSelfRes = await api(`/api/v1/databases/${seed.databaseId}/items`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ title: 'Self Task', assigneeId: seed.adminUserId })
    });
    const tSelfId = (tSelfRes.json.item as { id: string }).id;
    const adminAssignedNotifs = await api('/api/v1/notifications?type=task_assigned', { token: adminToken });
    expect(
      (adminAssignedNotifs.json.notifications as Array<{ itemId: string | null }>).some((n) => n.itemId === tSelfId)
    ).toBe(false);

    // PATCH t1 with unchanged assigneeId -> no second notification; PATCH reassigning to vnMember -> notifies vnMember
    const t1NoReassign = await api(`/api/v1/databases/${seed.databaseId}/items/${t1.id}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ rowVersion: t1.rowVersion, priorityKey: 'high', assigneeId: seed.memberUserId })
    });
    expect(t1NoReassign.status).toBe(200);
    const t1RowVer2 = (t1NoReassign.json.item as { rowVersion: number }).rowVersion;

    const memberT1Notifs = await api('/api/v1/notifications?type=task_assigned', { token: memberToken });
    expect(
      (memberT1Notifs.json.notifications as Array<{ itemId: string | null }>).filter((n) => n.itemId === t1.id)
    ).toHaveLength(1);

    const t1Reassign = await api(`/api/v1/databases/${seed.databaseId}/items/${t1.id}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ rowVersion: t1RowVer2, assigneeId: vnMemberUserId })
    });
    expect(t1Reassign.status).toBe(200);
    const vnAssignedNotifs = await api('/api/v1/notifications?type=task_assigned', { token: vnMemberToken });
    expect(
      (vnAssignedNotifs.json.notifications as Array<{ itemId: string | null }>).some((n) => n.itemId === t1.id)
    ).toBe(true);

    // Bulk update with 1 unlocked item + 1 locked item -> notifies ONLY unlocked item
    const tLockedRes = await api(`/api/v1/databases/${seed.databaseId}/items`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ title: 'Locked Bulk Task' })
    });
    const tLocked = tLockedRes.json.item as { id: string; pageId: string };
    await api(`/api/v1/pages/${tLocked.pageId}/lock`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ isLocked: true })
    });

    const tUnlockedRes = await api(`/api/v1/databases/${seed.databaseId}/items`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ title: 'Unlocked Bulk Task' })
    });
    const tUnlocked = tUnlockedRes.json.item as { id: string };

    const bulkRes = await api(`/api/v1/databases/${seed.databaseId}/items/bulk-update`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ itemIds: [tLocked.id, tUnlocked.id], assigneeId: vnMemberUserId })
    });
    expect(bulkRes.status).toBe(200);
    expect(bulkRes.json.updatedIds).toEqual([tUnlocked.id]);
    expect(bulkRes.json.skippedLockedIds).toEqual([tLocked.id]);

    const vnBulkNotifs = await api('/api/v1/notifications?type=task_assigned', { token: vnMemberToken });
    const vnItemIds = (vnBulkNotifs.json.notifications as Array<{ itemId: string | null }>).map((n) => n.itemId);
    expect(vnItemIds).toContain(tUnlocked.id);
    expect(vnItemIds).not.toContain(tLocked.id);

    // 4. Idempotent UTC+7 due_soon generation
    const todayYmd = getTodayDateOnlyUtc7(new Date());
    const dueCases = [
      { title: 'Due Yesterday', ymd: addDaysDateOnly(todayYmd, -1), statusKey: 'todo', expectDueSoon: false },
      { title: 'Due Today', ymd: todayYmd, statusKey: 'in_progress', expectDueSoon: true },
      { title: 'Due Tomorrow', ymd: addDaysDateOnly(todayYmd, 1), statusKey: 'todo', expectDueSoon: true },
      { title: 'Due Plus 2d', ymd: addDaysDateOnly(todayYmd, 2), statusKey: 'review', expectDueSoon: true },
      { title: 'Due Plus 3d', ymd: addDaysDateOnly(todayYmd, 3), statusKey: 'todo', expectDueSoon: false },
      { title: 'Due Today Done', ymd: todayYmd, statusKey: 'done', expectDueSoon: false }
    ];

    const createdDueIds = new Map<string, string>();
    for (const tc of dueCases) {
      const dueIso = normalizeDateOnlyToIso(tc.ymd)!;
      const res = await api(`/api/v1/databases/${seed.databaseId}/items`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          title: tc.title,
          statusKey: tc.statusKey,
          assigneeId: seed.viewerUserId,
          dueDate: dueIso
        })
      });
      expect(res.status).toBe(201);
      createdDueIds.set(tc.title, (res.json.item as { id: string }).id);
    }

    const dueList1 = await api('/api/v1/notifications?type=due_soon', { token: viewerToken });
    expect(dueList1.status).toBe(200);
    const dueNotifs1 = dueList1.json.notifications as Array<{ id: string; itemId: string | null; isRead: boolean }>;
    expect(dueNotifs1).toHaveLength(3);
    const dueItemIds = new Set(dueNotifs1.map((n) => n.itemId));
    expect(dueItemIds.has(createdDueIds.get('Due Today')!)).toBe(true);
    expect(dueItemIds.has(createdDueIds.get('Due Tomorrow')!)).toBe(true);
    expect(dueItemIds.has(createdDueIds.get('Due Plus 2d')!)).toBe(true);
    expect(dueItemIds.has(createdDueIds.get('Due Yesterday')!)).toBe(false);
    expect(dueItemIds.has(createdDueIds.get('Due Plus 3d')!)).toBe(false);
    expect(dueItemIds.has(createdDueIds.get('Due Today Done')!)).toBe(false);

    // Mark one due_soon notification read, then call GET /notifications & GET /unread-count again -> stays read & no duplicates!
    const dismissedId = dueNotifs1[0]!.id;
    const markDueRead = await api(`/api/v1/notifications/${dismissedId}/read`, {
      method: 'PATCH',
      token: viewerToken
    });
    expect(markDueRead.status).toBe(200);

    const dueList2 = await api('/api/v1/notifications?type=due_soon', { token: viewerToken });
    expect(dueList2.status).toBe(200);
    const dueNotifs2 = dueList2.json.notifications as Array<{ id: string; isRead: boolean }>;
    expect(dueNotifs2).toHaveLength(3);
    expect(dueNotifs2.find((n) => n.id === dismissedId)?.isRead).toBe(true);

    const unreadDueCheck = await api('/api/v1/notifications/unread-count', { token: viewerToken });
    expect(unreadDueCheck.status).toBe(200);
    // 2 remaining unread due_soon + task_assigned notifications from creating those 6 tasks for viewer
    const dueUnreadCount = dueNotifs2.filter((n) => !n.isRead).length;
    expect(dueUnreadCount).toBe(2);
  });

  it('records comprehensive Activity Logs across page, database item, and comment lifecycles with combined 1-to-1 task/page timelines and RBAC/private-space enforcement', async () => {
    // Add custom text property so we can verify customValues diff logging
    const propRes = await api(`/api/v1/databases/${seed.databaseId}/properties`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Sprint Tag', type: 'text' })
    });
    expect(propRes.status).toBe(201);
    const propKey = (propRes.json.property as { key: string }).key;

    // 1. Task item lifecycle (create -> update with customValues -> move -> comment -> page edit -> lock/unlock)
    const itemRes = await api(`/api/v1/databases/${seed.databaseId}/items`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ title: 'Audit Trail Task', statusKey: 'todo', priorityKey: 'low' })
    });
    expect(itemRes.status).toBe(201);
    const item = itemRes.json.item as { id: string; pageId: string; rowVersion: number };

    const updItemRes = await api(`/api/v1/databases/${seed.databaseId}/items/${item.id}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({
        rowVersion: item.rowVersion,
        title: 'Audit Trail Task Renamed',
        priorityKey: 'urgent',
        customValues: { [propKey]: 'v4-collab' }
      })
    });
    expect(updItemRes.status).toBe(200);
    const nextItemRowVer = (updItemRes.json.item as { rowVersion: number }).rowVersion;

    const moveRes = await api(`/api/v1/items/${item.id}/move`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ statusKey: 'in_progress', rowVersion: nextItemRowVer })
    });
    expect(moveRes.status).toBe(200);

    const taskCommentRes = await api(`/api/v1/pages/${item.pageId}/comments`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ body: 'Task timeline comment' })
    });
    expect(taskCommentRes.status).toBe(201);

    const getTaskPage = await api(`/api/v1/pages/${item.pageId}`, { token: adminToken });
    const pageRowVer = (getTaskPage.json.page as { rowVersion: number }).rowVersion;
    const editTaskPage = await api(`/api/v1/pages/${item.pageId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({
        rowVersion: pageRowVer,
        contentJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Spec details' }] }] }
      })
    });
    expect(editTaskPage.status).toBe(200);

    // No-op page PATCH should NOT log a duplicate page_updated activity
    const pageRowVer2 = (editTaskPage.json.page as { rowVersion: number }).rowVersion;
    const noopPatch = await api(`/api/v1/pages/${item.pageId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ rowVersion: pageRowVer2, title: 'Audit Trail Task Renamed' })
    });
    expect(noopPatch.status).toBe(200);

    // Both GET /databases/:dbId/items/:itemId/activity and GET /pages/:pageId/activity return combined activity
    const itemActRes = await api(`/api/v1/databases/${seed.databaseId}/items/${item.id}/activity`, {
      token: viewerToken
    });
    expect(itemActRes.status).toBe(200);
    const itemActivities = itemActRes.json.activities as Array<{
      action: string;
      detailsJson: Record<string, unknown>;
    }>;
    const itemActions = itemActivities.map((a) => a.action);
    expect(itemActions).toContain('task_created');
    expect(itemActions).toContain('task_updated');
    expect(itemActions).toContain('task_moved');
    expect(itemActions).toContain('comment_created');
    expect(itemActions).toContain('page_updated');
    // Verify no-op suppression: only 1 page_updated entry, and no raw contentJson dump
    const pageUpdatedEntries = itemActivities.filter((a) => a.action === 'page_updated');
    expect(pageUpdatedEntries).toHaveLength(1);
    expect(pageUpdatedEntries[0]!.detailsJson.contentChanged).toBe(true);
    expect(pageUpdatedEntries[0]!.detailsJson).not.toHaveProperty('contentJson');

    // Verify task_updated contains field & symmetrical customValues { from, to } diffs
    const taskUpd = itemActivities.find((a) => a.action === 'task_updated')!;
    expect(taskUpd.detailsJson.fields).toEqual(expect.arrayContaining(['title', 'priorityKey', 'customValues']));
    const changesMap = taskUpd.detailsJson.changes as Record<string, { from: unknown; to: unknown }>;
    expect(changesMap.customValues).toEqual({
      from: { [propKey]: null },
      to: { [propKey]: 'v4-collab' }
    });

    const pageActRes = await api(`/api/v1/pages/${item.pageId}/activity`, { token: viewerToken });
    expect(pageActRes.status).toBe(200);
    expect((pageActRes.json.activities as unknown[]).length).toBe(itemActivities.length);

    // 2. Page delete + restore + lock + unlock activity
    const docRes = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'Lifecycle Page' })
    });
    const docId = (docRes.json.page as { id: string }).id;
    await api(`/api/v1/pages/${docId}/lock`, { method: 'POST', token: adminToken, body: JSON.stringify({ isLocked: true }) });
    await api(`/api/v1/pages/${docId}/lock`, { method: 'POST', token: adminToken, body: JSON.stringify({ isLocked: false }) });
    await api(`/api/v1/pages/${docId}`, { method: 'DELETE', token: adminToken });
    await api(`/api/v1/pages/${docId}/restore`, { method: 'POST', token: adminToken });

    const docActRes = await api(`/api/v1/pages/${docId}/activity`, { token: adminToken });
    expect(docActRes.status).toBe(200);
    const docActions = (docActRes.json.activities as Array<{ action: string }>).map((a) => a.action);
    expect(docActions).toEqual(
      expect.arrayContaining(['page_created', 'page_locked', 'page_unlocked', 'page_deleted', 'page_restored'])
    );

    // 3. Private-space 403 & cross-workspace 404 isolation
    const privSpace = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Private Activity Space', isPrivate: true, memberUserIds: [] })
    });
    const privSpaceId = (privSpace.json.space as { id: string }).id;
    const privPage = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: privSpaceId, title: 'Private Activity Page' })
    });
    const privPageId = (privPage.json.page as { id: string }).id;

    expect((await api(`/api/v1/pages/${privPageId}/activity`, { token: memberToken })).status).toBe(403);
    expect((await api(`/api/v1/pages/${privPageId}/activity`, { token: tenantBToken })).status).toBe(404);
    expect((await api(`/api/v1/databases/${seed.databaseId}/items/${item.id}/activity`, { token: tenantBToken })).status).toBe(
      404
    );
  });

  it('implements Page Version History (throttled auto snapshots, manual snapshots, concurrent race safety, atomic pre_restore restore clearing ydoc, RBAC/lock/precedence guards, and WS broadcast)', async () => {
    const pageRes = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'Versioned Spec v0',
        contentJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Initial draft' }] }] }
      })
    });
    expect(pageRes.status).toBe(201);
    let currentPage = pageRes.json.page as { id: string; rowVersion: number };
    const pageId = currentPage.id;

    // 1. Appearance-only PATCH does NOT create an auto snapshot
    const appearRes = await api(`/api/v1/pages/${pageId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ rowVersion: currentPage.rowVersion, fullWidth: true, fontFamily: 'serif' })
    });
    expect(appearRes.status).toBe(200);
    currentPage = appearRes.json.page as { id: string; rowVersion: number };
    const versionsAfterAppear = await api(`/api/v1/pages/${pageId}/versions`, { token: viewerToken });
    expect(versionsAfterAppear.status).toBe(200);
    expect(versionsAfterAppear.json.versions).toHaveLength(0);

    // 2. First meaningful content PATCH creates auto snapshot v1
    const edit1Res = await api(`/api/v1/pages/${pageId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({
        rowVersion: currentPage.rowVersion,
        title: 'Versioned Spec v1',
        contentJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body version 1' }] }] }
      })
    });
    expect(edit1Res.status).toBe(200);
    currentPage = edit1Res.json.page as { id: string; rowVersion: number };

    const vList1 = await api(`/api/v1/pages/${pageId}/versions`, { token: viewerToken });
    expect(vList1.status).toBe(200);
    expect(vList1.json.versions).toHaveLength(1);
    const v1Summary = (vList1.json.versions as Array<{ id: string; versionNumber: number; snapshotReason: string }>)[0]!;
    expect(v1Summary.versionNumber).toBe(1);
    expect(v1Summary.snapshotReason).toBe('auto');

    // 3. Immediate second meaningful PATCH (< 5m) is throttled -> still 1 version
    const edit2Res = await api(`/api/v1/pages/${pageId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({
        rowVersion: currentPage.rowVersion,
        contentJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body throttled' }] }] }
      })
    });
    expect(edit2Res.status).toBe(200);
    currentPage = edit2Res.json.page as { id: string; rowVersion: number };
    expect((await api(`/api/v1/pages/${pageId}/versions`, { token: adminToken })).json.versions).toHaveLength(1);

    // 4. Backdate v1 created_at by 6 minutes -> next meaningful PATCH creates auto snapshot v2
    await conn.db
      .update(pageVersions)
      .set({ createdAt: new Date(Date.now() - 6 * 60 * 1000) })
      .where(eq(pageVersions.id, v1Summary.id));

    const edit3Res = await api(`/api/v1/pages/${pageId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({
        rowVersion: currentPage.rowVersion,
        title: 'Versioned Spec v2',
        contentJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body version 2' }] }] }
      })
    });
    expect(edit3Res.status).toBe(200);
    currentPage = edit3Res.json.page as { id: string; rowVersion: number };

    const vList2 = await api(`/api/v1/pages/${pageId}/versions`, { token: viewerToken });
    const versions2 = vList2.json.versions as Array<{ id: string; versionNumber: number; snapshotReason: string }>;
    expect(versions2).toHaveLength(2);
    expect(versions2[0]!.versionNumber).toBe(2);
    expect(versions2[1]!.versionNumber).toBe(1);

    // 5. GET single version detail returns full contentJson & contentMarkdown
    const v1DetailRes = await api(`/api/v1/pages/${pageId}/versions/${v1Summary.id}`, { token: viewerToken });
    expect(v1DetailRes.status).toBe(200);
    const v1Detail = v1DetailRes.json.version as { title: string; contentMarkdown: string; contentJson: unknown };
    expect(v1Detail.title).toBe('Versioned Spec v1');
    expect(v1Detail.contentMarkdown).toBe('Body version 1');

    // 6. RBAC & Lock checks + PATCH error precedence (403 PAGE_LOCKED before 409 VERSION_CONFLICT!)
    expect((await api(`/api/v1/pages/${pageId}/versions`, { method: 'POST', token: viewerToken })).status).toBe(403);
    expect(
      (await api(`/api/v1/pages/${pageId}/versions/${v1Summary.id}/restore`, { method: 'POST', token: viewerToken })).status
    ).toBe(403);

    await api(`/api/v1/pages/${pageId}/lock`, { method: 'POST', token: adminToken, body: JSON.stringify({ isLocked: true }) });
    // Locked page with STALE rowVersion MUST return 403 PAGE_LOCKED (NOT 409 VERSION_CONFLICT!)
    const lockedStalePatch = await api(`/api/v1/pages/${pageId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ rowVersion: 1, title: 'Should fail locked first' })
    });
    expect(lockedStalePatch.status).toBe(403);
    expect(lockedStalePatch.json.errorCode).toBe('PAGE_LOCKED');

    const lockedManualVer = await api(`/api/v1/pages/${pageId}/versions`, { method: 'POST', token: adminToken });
    expect(lockedManualVer.status).toBe(403);
    expect(lockedManualVer.json.errorCode).toBe('PAGE_LOCKED');

    const lockedRestore = await api(`/api/v1/pages/${pageId}/versions/${v1Summary.id}/restore`, {
      method: 'POST',
      token: adminToken
    });
    expect(lockedRestore.status).toBe(403);
    expect(lockedRestore.json.errorCode).toBe('PAGE_LOCKED');

    await api(`/api/v1/pages/${pageId}/lock`, { method: 'POST', token: adminToken, body: JSON.stringify({ isLocked: false }) });

    // Unlocked page with stale rowVersion returns 409 VERSION_CONFLICT + currentRowVersion
    const stalePatch = await api(`/api/v1/pages/${pageId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ rowVersion: 1, title: 'Stale write' })
    });
    expect(stalePatch.status).toBe(409);
    expect(stalePatch.json.errorCode).toBe('VERSION_CONFLICT');
    expect(stalePatch.json.currentRowVersion).toBe(currentPage.rowVersion);

    // 7. Concurrent manual POST /versions race test -> 6 simultaneous calls produce distinct sequential version numbers
    const concurrentResults = await Promise.all(
      Array.from({ length: 6 }, () => api(`/api/v1/pages/${pageId}/versions`, { method: 'POST', token: memberToken }))
    );
    for (const r of concurrentResults) {
      expect(r.status).toBe(201);
      expect((r.json.version as { snapshotReason: string }).snapshotReason).toBe('manual');
    }
    const verNums = concurrentResults
      .map((r) => (r.json.version as { versionNumber: number }).versionNumber)
      .sort((a, b) => a - b);
    expect(verNums).toEqual([3, 4, 5, 6, 7, 8]);

    // 8. Restore to v1: seed non-null ydoc, join page WS room, verify pre_restore snapshot, ydoc=NULL, rowVersion bumped, activity logged, WS page:updated broadcast
    await conn.db
      .update(pages)
      .set({ ydoc: Buffer.from([1, 2, 3, 4]) })
      .where(eq(pages.id, pageId));

    const watcherWs = await openWs(wsBaseUrl, { Authorization: `Bearer ${memberToken}` });
    openSockets.push(watcherWs);
    watcherWs.send(JSON.stringify({ type: 'join_page', pageId }));
    await waitForWsEvent(watcherWs, (e) => e.type === 'presence:update');

    const pageUpdatedPromise = waitForWsEvent<{ type: string; pageId: string; rowVersion: number }>(
      watcherWs,
      (e) => e.type === 'page:updated' && e.pageId === pageId
    );

    const restoreRes = await api(`/api/v1/pages/${pageId}/versions/${v1Summary.id}/restore`, {
      method: 'POST',
      token: adminToken
    });
    expect(restoreRes.status).toBe(200);
    const restoredPage = restoreRes.json.page as { title: string; plainText: string; rowVersion: number };
    const preRestoreVersion = restoreRes.json.preRestoreVersion as { versionNumber: number; snapshotReason: string; title: string };
    const restoredFromVersion = restoreRes.json.restoredFromVersion as { id: string; versionNumber: number };

    expect(restoredPage.title).toBe('Versioned Spec v1');
    expect(restoredPage.plainText).toBe('Body version 1');
    expect(restoredPage.rowVersion).toBe(currentPage.rowVersion + 1);
    expect(preRestoreVersion.snapshotReason).toBe('pre_restore');
    expect(preRestoreVersion.versionNumber).toBe(9);
    expect(preRestoreVersion.title).toBe('Versioned Spec v2');
    expect(restoredFromVersion.id).toBe(v1Summary.id);

    const wsEvt = await pageUpdatedPromise;
    expect(wsEvt.rowVersion).toBe(restoredPage.rowVersion);

    // Confirm pages.ydoc was cleared to NULL in PostgreSQL
    const dbPageRows = await conn.db.select({ ydoc: pages.ydoc }).from(pages).where(eq(pages.id, pageId)).limit(1);
    expect(dbPageRows[0]?.ydoc).toBeNull();

    // Confirm page_version_created & page_version_restored recorded in activity logs
    const versionActs = await api(`/api/v1/pages/${pageId}/activity`, { token: adminToken });
    const vActionList = (versionActs.json.activities as Array<{ action: string }>).map((a) => a.action);
    expect(vActionList).toContain('page_version_created');
    expect(vActionList).toContain('page_version_restored');

    // Cross-workspace 404, cross-page versionId 404, invalid client snapshotReason 422, and private space 403
    expect(
      (
        await api(`/api/v1/pages/${pageId}/versions`, {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({ snapshotReason: 'pre_restore' })
        })
      ).status
    ).toBe(422);

    const otherPageRes = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'Other Page For Cross-Version Check' })
    });
    const otherPageId = (otherPageRes.json.page as { id: string }).id;
    expect((await api(`/api/v1/pages/${otherPageId}/versions/${v1Summary.id}`, { token: adminToken })).status).toBe(404);
    expect(
      (await api(`/api/v1/pages/${otherPageId}/versions/${v1Summary.id}/restore`, { method: 'POST', token: adminToken }))
        .status
    ).toBe(404);

    const privVerSpace = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Private Versions Space', isPrivate: true, memberUserIds: [] })
    });
    const privVerPage = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: (privVerSpace.json.space as { id: string }).id, title: 'Private Versioned Doc' })
    });
    const privVerPageId = (privVerPage.json.page as { id: string }).id;
    const privSnapRes = await api(`/api/v1/pages/${privVerPageId}/versions`, { method: 'POST', token: adminToken });
    expect(privSnapRes.status).toBe(201);
    const privSnapId = (privSnapRes.json.version as { id: string }).id;

    expect((await api(`/api/v1/pages/${privVerPageId}/versions`, { token: memberToken })).status).toBe(403);
    expect((await api(`/api/v1/pages/${privVerPageId}/versions/${privSnapId}`, { token: memberToken })).status).toBe(403);
    expect((await api(`/api/v1/pages/${privVerPageId}/versions`, { method: 'POST', token: memberToken })).status).toBe(403);
    expect(
      (await api(`/api/v1/pages/${privVerPageId}/versions/${privSnapId}/restore`, { method: 'POST', token: memberToken }))
        .status
    ).toBe(403);

    expect((await api(`/api/v1/pages/${pageId}/versions`, { token: tenantBToken })).status).toBe(404);
    expect((await api(`/api/v1/pages/${pageId}/versions/${v1Summary.id}`, { token: tenantBToken })).status).toBe(404);
    expect(
      (await api(`/api/v1/pages/${pageId}/versions/${v1Summary.id}/restore`, { method: 'POST', token: tenantBToken })).status
    ).toBe(404);
  });

  it('publishes complete OpenAPI 3.1 paths and anchored comment properties for all M4a endpoints', async () => {
    const specRes = await api('/openapi.json');
    expect(specRes.status).toBe(200);
    const paths = specRes.json.paths as Record<string, Record<string, unknown>>;

    const expectedPaths: Array<[string, string]> = [
      ['/api/v1/notifications', 'get'],
      ['/api/v1/notifications/unread-count', 'get'],
      ['/api/v1/notifications/{id}/read', 'patch'],
      ['/api/v1/notifications/read-all', 'post'],
      ['/api/v1/pages/{pageId}/activity', 'get'],
      ['/api/v1/databases/{databaseId}/items/{itemId}/activity', 'get'],
      ['/api/v1/pages/{pageId}/versions', 'get'],
      ['/api/v1/pages/{pageId}/versions', 'post'],
      ['/api/v1/pages/{pageId}/versions/{versionId}', 'get'],
      ['/api/v1/pages/{pageId}/versions/{versionId}/restore', 'post']
    ];

    for (const [p, method] of expectedPaths) {
      expect(paths[p], `Missing OpenAPI path ${p}`).toBeDefined();
      expect(paths[p]![method], `Missing OpenAPI method ${method.toUpperCase()} ${p}`).toBeDefined();
    }

    const commentPost = paths['/api/v1/pages/{pageId}/comments']!.post as {
      requestBody: { content: { 'application/json': { schema: { properties: Record<string, unknown> } } } };
    };
    const props = commentPost.requestBody.content['application/json'].schema.properties;
    expect(props.anchorId).toBeDefined();
    expect(props.anchorText).toBeDefined();
    expect(props.anchorFrom).toBeDefined();
    expect(props.anchorTo).toBeDefined();
  });

  it('suppresses false-positive contentChanged on real PG16 jsonb key reordering and sanitizes version detail reads', async () => {
    const richDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Read ' },
            {
              type: 'text',
              text: 'TeamDesk Spec',
              marks: [
                {
                  type: 'link',
                  attrs: { href: 'https://example.com/spec', target: '_blank', rel: 'noopener noreferrer' }
                },
                {
                  type: 'commentAnchor',
                  attrs: { anchorId: 'anc_pg_jsonb_1' }
                }
              ]
            }
          ]
        }
      ]
    };

    const createdRes = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'PG16 JSONB Canonical Diff Page',
        contentJson: richDoc
      })
    });
    expect(createdRes.status).toBe(201);
    const pageId = (createdRes.json.page as { id: string }).id;

    // Read back page.contentJson from real PostgreSQL 16 (jsonb reorders keys by length then lex)
    const getRes = await api(`/api/v1/pages/${pageId}`, { token: adminToken });
    expect(getRes.status).toBe(200);
    const pgPage = getRes.json.page as { rowVersion: number; contentJson: unknown };

    // 1. Pure no-op PATCH sending back identical PG16 contentJson -> zero auto versions, zero page_updated logs
    const noopContentPatch = await api(`/api/v1/pages/${pageId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({
        rowVersion: pgPage.rowVersion,
        contentJson: pgPage.contentJson
      })
    });
    expect(noopContentPatch.status).toBe(200);
    const rowVerAfterNoop = (noopContentPatch.json.page as { rowVersion: number }).rowVersion;

    const versionsAfterNoop = await api(`/api/v1/pages/${pageId}/versions`, { token: adminToken });
    expect(versionsAfterNoop.status).toBe(200);
    expect(versionsAfterNoop.json.versions).toHaveLength(0);

    const actsAfterNoop = await api(`/api/v1/pages/${pageId}/activity`, { token: adminToken });
    expect(actsAfterNoop.status).toBe(200);
    const pageUpdatedAfterNoop = (actsAfterNoop.json.activities as Array<{ action: string }>).filter(
      (a) => a.action === 'page_updated'
    );
    expect(pageUpdatedAfterNoop).toHaveLength(0);

    // 2. Appearance-only PATCH alongside identical PG16 contentJson -> zero auto versions, activity has ONLY fullWidth (no contentChanged)
    const appearWithContentPatch = await api(`/api/v1/pages/${pageId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({
        rowVersion: rowVerAfterNoop,
        fullWidth: true,
        contentJson: pgPage.contentJson
      })
    });
    expect(appearWithContentPatch.status).toBe(200);

    const versionsAfterAppear = await api(`/api/v1/pages/${pageId}/versions`, { token: adminToken });
    expect(versionsAfterAppear.status).toBe(200);
    expect(versionsAfterAppear.json.versions).toHaveLength(0);

    const actsAfterAppear = await api(`/api/v1/pages/${pageId}/activity`, { token: adminToken });
    const pageUpdatedAfterAppear = (
      actsAfterAppear.json.activities as Array<{ action: string; detailsJson: Record<string, unknown> }>
    ).filter((a) => a.action === 'page_updated');
    expect(pageUpdatedAfterAppear).toHaveLength(1);
    expect(pageUpdatedAfterAppear[0]!.detailsJson.fields).toEqual(['fullWidth']);
    expect(pageUpdatedAfterAppear[0]!.detailsJson.contentChanged).toBeUndefined();

    // 3. Defense-in-depth read sanitization on GET /pages/:pageId/versions/:versionId
    const seededUnsafe = await conn.db
      .insert(pageVersions)
      .values({
        workspaceId: seed.workspaceId,
        pageId,
        versionNumber: 1,
        title: 'Seeded Unsanitized Snapshot',
        contentJson: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: 'Click',
                  marks: [
                    { type: 'link', attrs: { href: 'javascript:alert(1)' } },
                    { type: 'commentAnchor', attrs: { anchorId: 'constructor' } },
                    { type: 'commentAnchor', attrs: { anchorId: 'anc_ok_read' } }
                  ]
                }
              ]
            }
          ]
        },
        contentMarkdown: 'Click',
        snapshotReason: 'manual',
        createdById: seed.adminUserId
      })
      .returning({ id: pageVersions.id });

    const verDetailRes = await api(`/api/v1/pages/${pageId}/versions/${seededUnsafe[0]!.id}`, { token: viewerToken });
    expect(verDetailRes.status).toBe(200);
    const detailDoc = (verDetailRes.json.version as { contentJson: { content: Array<{ content?: Array<{ marks?: unknown[] }> }> } })
      .contentJson;
    expect(detailDoc.content[0]?.content?.[0]?.marks).toEqual([
      { type: 'commentAnchor', attrs: { anchorId: 'anc_ok_read' } }
    ]);
  });

  it('handles max-depth TipTap/Markdown pages and >128-depth legacy DB rows cleanly in PATCH /pages/:pageId without HTTP 500', async () => {
    // Case 1: Depth-30 Markdown with link (canonical JSON depth 68)
    const createDeep30 = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'Deep Markdown Page',
        markdown: `${'> '.repeat(30)}[deep](https://example.com)`
      })
    });
    expect(createDeep30.status).toBe(201);
    const deep30PageId = (createDeep30.json.page as { id: string }).id;

    const getDeep30 = await api(`/api/v1/pages/${deep30PageId}`, { token: adminToken });
    expect(getDeep30.status).toBe(200);
    const deep30Page = getDeep30.json.page as { rowVersion: number; contentJson: unknown };

    // No-op PATCH with identical PG16 contentJson -> 200 (zero 500), zero auto snapshots, zero page_updated activity
    const noopDeepPatch = await api(`/api/v1/pages/${deep30PageId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({
        rowVersion: deep30Page.rowVersion,
        contentJson: deep30Page.contentJson
      })
    });
    expect(noopDeepPatch.status).toBe(200);
    const deep30RowVer2 = (noopDeepPatch.json.page as { rowVersion: number }).rowVersion;

    const deepVersionsAfterNoop = await api(`/api/v1/pages/${deep30PageId}/versions`, { token: adminToken });
    expect(deepVersionsAfterNoop.status).toBe(200);
    expect(deepVersionsAfterNoop.json.versions).toHaveLength(0);

    const deepActsAfterNoop = await api(`/api/v1/pages/${deep30PageId}/activity`, { token: adminToken });
    expect(deepActsAfterNoop.status).toBe(200);
    expect(
      (deepActsAfterNoop.json.activities as Array<{ action: string }>).filter((a) => a.action === 'page_updated')
    ).toHaveLength(0);

    // Real edit with 15 nested bulletList/listItem pairs + commentAnchor mark (canonical JSON depth 68)
    let nestedList15: Record<string, unknown> = {
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: 'Deep anchored list item',
          marks: [{ type: 'commentAnchor', attrs: { anchorId: 'anc_deep_list_1' } }]
        }
      ]
    };
    for (let i = 0; i < 15; i++) {
      nestedList15 = {
        type: 'bulletList',
        content: [{ type: 'listItem', content: [nestedList15] }]
      };
    }

    const editDeepPatch = await api(`/api/v1/pages/${deep30PageId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({
        rowVersion: deep30RowVer2,
        contentJson: { type: 'doc', content: [nestedList15] }
      })
    });
    expect(editDeepPatch.status).toBe(200);

    const deepActsAfterEdit = await api(`/api/v1/pages/${deep30PageId}/activity`, { token: adminToken });
    const deepUpdatedActs = (
      deepActsAfterEdit.json.activities as Array<{ action: string; detailsJson: Record<string, unknown> }>
    ).filter((a) => a.action === 'page_updated');
    expect(deepUpdatedActs).toHaveLength(1);
    expect(deepUpdatedActs[0]!.detailsJson.contentChanged).toBe(true);

    const deepVersionsAfterEdit = await api(`/api/v1/pages/${deep30PageId}/versions`, { token: adminToken });
    expect(deepVersionsAfterEdit.status).toBe(200);
    const deepVersions = deepVersionsAfterEdit.json.versions as Array<{ snapshotReason: string }>;
    expect(deepVersions).toHaveLength(1);
    expect(deepVersions[0]!.snapshotReason).toBe('auto');

    // Case 2: Depth-31 Markdown page recovery to empty paragraph (proves zero permanent page bricking)
    const createDeep31 = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        spaceId: seed.spaceId,
        title: 'Deep Clipped Markdown Page',
        markdown: `${'> '.repeat(31)}hello`
      })
    });
    expect(createDeep31.status).toBe(201);
    const deep31Page = createDeep31.json.page as { id: string; rowVersion: number };

    const recoverDeep31 = await api(`/api/v1/pages/${deep31Page.id}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({
        rowVersion: deep31Page.rowVersion,
        contentJson: { type: 'doc', content: [{ type: 'paragraph' }] }
      })
    });
    expect(recoverDeep31.status).toBe(200);

    // Case 3: Legacy/corrupted >128-depth direct-DB content_json row recovers cleanly via PATCH
    const createLegacyRes = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'Legacy Deep DB Page' })
    });
    expect(createLegacyRes.status).toBe(201);
    const legacyPage = createLegacyRes.json.page as { id: string; rowVersion: number };

    let deepLegacyNode: Record<string, unknown> = {
      type: 'paragraph',
      content: [{ type: 'text', text: 'Legacy deep leaf' }]
    };
    for (let i = 0; i < 140; i++) {
      deepLegacyNode = { type: 'blockquote', content: [deepLegacyNode] };
    }
    await conn.db
      .update(pages)
      .set({ contentJson: { type: 'doc', content: [deepLegacyNode] } })
      .where(eq(pages.id, legacyPage.id));

    const recoverLegacyRes = await api(`/api/v1/pages/${legacyPage.id}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({
        rowVersion: legacyPage.rowVersion,
        contentJson: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Recovered' }] }]
        }
      })
    });
    expect(recoverLegacyRes.status).toBe(200);
    expect((recoverLegacyRes.json.page as { plainText: string }).plainText).toBe('Recovered');
  });

  it('prevents overlapping self-mention fallback, rejects INT32 overflow & prototype anchorIds, and enforces parser/query hardening', async () => {
    // 1. Seed two overlapping-name members: "An Nguyen" and "An"
    const passHash = await hashPassword('Member@123456');
    const [anNguyenUser] = await conn.db
      .insert(users)
      .values({ email: 'an.nguyen@teamdesk.local', passwordHash: passHash, displayName: 'An Nguyen' })
      .returning();
    const [anShortUser] = await conn.db
      .insert(users)
      .values({ email: 'an.short@teamdesk.local', passwordHash: passHash, displayName: 'An' })
      .returning();
    await conn.db.insert(workspaceMembers).values([
      { workspaceId: seed.workspaceId, userId: anNguyenUser!.id, role: 'member', isActive: true },
      { workspaceId: seed.workspaceId, userId: anShortUser!.id, role: 'member', isActive: true }
    ]);

    const loginAnNguyen = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'an.nguyen@teamdesk.local', password: 'Member@123456' })
    });
    expect(loginAnNguyen.status).toBe(200);
    const anNguyenToken = String(loginAnNguyen.json.token);

    const loginAnShort = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'an.short@teamdesk.local', password: 'Member@123456' })
    });
    expect(loginAnShort.status).toBe(200);
    const anShortToken = String(loginAnShort.json.token);

    const pageRes = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'Overlapping Self Mention Page' })
    });
    const pageId = (pageRes.json.page as { id: string }).id;

    // Author "An Nguyen" writes "@An Nguyen will handle this" -> ZERO notifications to "An"!
    const selfMentionRes = await api(`/api/v1/pages/${pageId}/comments`, {
      method: 'POST',
      token: anNguyenToken,
      body: JSON.stringify({ body: '@An Nguyen will handle this' })
    });
    expect(selfMentionRes.status).toBe(201);

    const anShortNotifsBefore = await api('/api/v1/notifications?type=mention', { token: anShortToken });
    expect(anShortNotifsBefore.status).toBe(200);
    expect(anShortNotifsBefore.json.notifications).toHaveLength(0);

    const anNguyenSelfNotifs = await api('/api/v1/notifications?type=mention', { token: anNguyenToken });
    expect(anNguyenSelfNotifs.json.notifications).toHaveLength(0);

    // Author "An Nguyen" explicitly mentions "@An please review" -> "An" receives exactly 1 mention notification!
    const otherMentionRes = await api(`/api/v1/pages/${pageId}/comments`, {
      method: 'POST',
      token: anNguyenToken,
      body: JSON.stringify({ body: '@An please review this section' })
    });
    expect(otherMentionRes.status).toBe(201);

    const anShortNotifsAfter = await api('/api/v1/notifications?type=mention', { token: anShortToken });
    expect(anShortNotifsAfter.status).toBe(200);
    expect(anShortNotifsAfter.json.notifications).toHaveLength(1);

    // 2. INT32 overflow on anchorFrom/anchorTo returns 422 VALIDATION_ERROR (never 500 PG 22003)
    const int32OverflowRes = await api(`/api/v1/pages/${pageId}/comments`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        body: 'Out of int32 range',
        anchorId: 'anc_int32_over',
        anchorFrom: 2_147_483_648,
        anchorTo: 2_147_483_649
      })
    });
    expect(int32OverflowRes.status).toBe(422);
    expect(int32OverflowRes.json.errorCode).toBe('VALIDATION_ERROR');

    // 3. Complete Object.prototype anchorIds rejected with 422 VALIDATION_ERROR; safe substring succeeds with 201
    const allForbiddenProtoAnchors = [
      ...new Set([...Object.getOwnPropertyNames(Object.prototype), 'prototype'])
    ];
    for (const badAnchor of allForbiddenProtoAnchors) {
      const protoRes = await api(`/api/v1/pages/${pageId}/comments`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ body: 'Proto probe', anchorId: badAnchor })
      });
      expect(protoRes.status, `anchorId=${badAnchor}`).toBe(422);
      expect(protoRes.json.errorCode).toBe('VALIDATION_ERROR');
    }

    const validSubstringAnchorRes = await api(`/api/v1/pages/${pageId}/comments`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ body: 'Valid substring anchor', anchorId: 'anc_isPrototypeOf_1' })
    });
    expect(validSubstringAnchorRes.status).toBe(201);

    // 3b. OpenAPI 3.1 parity check: anchorFrom and anchorTo declare INT32 maximum = 2147483647
    const openApiRes = await api('/openapi.json');
    expect(openApiRes.status).toBe(200);
    const commentPostProps = (
      openApiRes.json as {
        paths: Record<
          string,
          {
            post: {
              requestBody: {
                content: {
                  'application/json': {
                    schema: { properties: Record<string, { minimum?: number; maximum?: number }> };
                  };
                };
              };
            };
          }
        >;
      }
    ).paths['/api/v1/pages/{pageId}/comments']!.post.requestBody.content['application/json'].schema.properties;
    expect(commentPostProps.anchorFrom?.maximum).toBe(2_147_483_647);
    expect(commentPostProps.anchorTo?.maximum).toBe(2_147_483_647);

    // 4. Strict query integer validation rejects empty, whitespace, hex, and scientific strings with 400
    expect((await api('/api/v1/notifications?offset=', { token: adminToken })).status).toBe(400);
    expect((await api('/api/v1/notifications?limit=0x10', { token: adminToken })).status).toBe(400);
    expect((await api(`/api/v1/pages/${pageId}/activity?limit=1e2`, { token: adminToken })).status).toBe(400);
    expect((await api(`/api/v1/pages/${pageId}/versions?offset=%20%20`, { token: adminToken })).status).toBe(400);

    // 5. Direct parser hardening: O(1) first-char bucketing (zero CPU DoS), plus-addressed email, double-@, NFD fullwidth ＠
    const syntheticMembers = Array.from({ length: 500 }, (_, idx) => ({
      userId: `u-${idx}`,
      displayName: `Member User ${idx}`,
      email: `member${idx}@teamdesk.local`,
      role: 'member'
    }));
    const t0 = performance.now();
    expect(detectMentionedUserIdsInText('@'.repeat(5000), syntheticMembers)).toEqual([]);
    expect(detectMentionedUserIdsInText('@ '.repeat(2500), syntheticMembers)).toEqual([]);
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(100);

    const sampleMembers = [
      { userId: 'u-member', displayName: 'Member One', email: 'member@teamdesk.local', role: 'member' }
    ];
    expect(detectMentionedUserIdsInText('Check @member+tag@evil.com please', sampleMembers)).toEqual([]);
    expect(detectMentionedUserIdsInText('Check @@member please', sampleMembers)).toEqual([]);
    expect(detectMentionedUserIdsInText('Contact a@b.com or ＠member', sampleMembers)).toEqual([]);
    expect(foldVietnamese('Nguyễn Văn Đại')).toBe('nguyen van dai');
    expect(foldVietnamese('＠member')).toBe('＠member');

    // 6. Unified COMPLETED_STATUS_KEYS includes 'hoan_thanh' and excludes it from due_soon notifications
    expect(COMPLETED_STATUS_KEYS.has('hoan_thanh')).toBe(true);
    const vnDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Vietnamese Status DB' })
    });
    expect(vnDbRes.status).toBe(201);
    const vnDbId = (vnDbRes.json.database as { id: string }).id;
    const vnDbDetail = await api(`/api/v1/databases/${vnDbId}`, { token: adminToken });
    const statusProp = (
      vnDbDetail.json.properties as Array<{
        id: string;
        key: string;
        configJson: { options?: Array<{ key: string; label: string; color: string }> };
      }>
    ).find((p) => p.key === 'status')!;
    const addStatusRes = await api(`/api/v1/databases/${vnDbId}/properties/${statusProp.id}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({
        configJson: {
          options: [
            ...(statusProp.configJson.options ?? []),
            { key: 'hoan_thanh', label: 'Hoàn thành', color: 'emerald' }
          ]
        }
      })
    });
    expect(addStatusRes.status).toBe(200);

    const todayYmd = getTodayDateOnlyUtc7(new Date());
    const hoanThanhItem = await api(`/api/v1/databases/${vnDbId}/items`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        title: 'Task Hoan Thanh Today',
        statusKey: 'hoan_thanh',
        assigneeId: anShortUser!.id,
        dueDate: normalizeDateOnlyToIso(todayYmd)!
      })
    });
    expect(hoanThanhItem.status).toBe(201);
    const activeDueItem = await api(`/api/v1/databases/${vnDbId}/items`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        title: 'Task Active Due Today',
        statusKey: 'todo',
        assigneeId: anShortUser!.id,
        dueDate: normalizeDateOnlyToIso(todayYmd)!
      })
    });
    expect(activeDueItem.status).toBe(201);
    const activeDueItemId = (activeDueItem.json.item as { id: string }).id;

    const anShortDueSoon = await api('/api/v1/notifications?type=due_soon', { token: anShortToken });
    expect(anShortDueSoon.status).toBe(200);
    const dueItems = anShortDueSoon.json.notifications as Array<{ itemId: string | null }>;
    expect(dueItems).toHaveLength(1);
    expect(dueItems[0]!.itemId).toBe(activeDueItemId);
  });

  it('maintains deadlock-free concurrency (zero 500/40P01) racing task item updates against backing page edits, comments, lock, and version snapshots', async () => {
    const itemRes = await api(`/api/v1/databases/${seed.databaseId}/items`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ title: 'Deadlock Stress Task', statusKey: 'todo', priorityKey: 'medium' })
    });
    expect(itemRes.status).toBe(201);
    const taskItem = itemRes.json.item as { id: string; pageId: string };

    // Verify transactional POST /pages/:pageId/lock logs page_locked / page_unlocked linked to both databaseId & itemId
    const lockRes = await api(`/api/v1/pages/${taskItem.pageId}/lock`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ isLocked: true })
    });
    expect(lockRes.status).toBe(200);
    const unlockRes = await api(`/api/v1/pages/${taskItem.pageId}/lock`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ isLocked: false })
    });
    expect(unlockRes.status).toBe(200);
    const lockActRes = await api(`/api/v1/databases/${seed.databaseId}/items/${taskItem.id}/activity`, {
      token: adminToken
    });
    const lockActions = (lockActRes.json.activities as Array<{ action: string; itemId: string | null }>).filter(
      (a) => a.action === 'page_locked' || a.action === 'page_unlocked'
    );
    expect(lockActions).toHaveLength(2);
    expect(lockActions.every((a) => a.itemId === taskItem.id)).toBe(true);

    const raceCommentRes = await api(`/api/v1/pages/${taskItem.pageId}/comments`, {
      method: 'POST',
      token: memberToken,
      body: JSON.stringify({ body: 'Race resolve target comment' })
    });
    expect(raceCommentRes.status).toBe(201);
    const raceCommentId = (raceCommentRes.json.comment as { id: string }).id;

    // Race PATCH /databases/:dbId/items/:itemId against PATCH /pages/:pageId, POST /pages/:pageId/comments,
    // PATCH /comments/:commentId/resolve, and POST /pages/:pageId/versions on the SAME task across 10 rounds -> zero 500/40P01!
    const priorities = ['low', 'medium', 'high', 'urgent'] as const;
    let successfulTaskPatches = 0;
    let successfulPagePatches = 0;
    let successfulComments = 0;

    for (let round = 0; round < 10; round++) {
      const [latestPageRes, latestItemRes] = await Promise.all([
        api(`/api/v1/pages/${taskItem.pageId}`, { token: adminToken }),
        api(`/api/v1/databases/${seed.databaseId}/items/${taskItem.id}`, { token: adminToken })
      ]);
      const pageRowVersion = (latestPageRes.json.page as { rowVersion: number }).rowVersion;
      const itemRowVersion = (latestItemRes.json.item as { rowVersion: number }).rowVersion;

      const results = await Promise.all([
        api(`/api/v1/databases/${seed.databaseId}/items/${taskItem.id}`, {
          method: 'PATCH',
          token: adminToken,
          body: JSON.stringify({
            rowVersion: itemRowVersion,
            priorityKey: priorities[round % priorities.length]
          })
        }),
        api(`/api/v1/pages/${taskItem.pageId}`, {
          method: 'PATCH',
          token: memberToken,
          body: JSON.stringify({
            rowVersion: pageRowVersion,
            contentJson: {
              type: 'doc',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: `Concurrent body round ${round}` }] }]
            }
          })
        }),
        api(`/api/v1/pages/${taskItem.pageId}/comments`, {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ body: `Concurrent comment round ${round} @admin` })
        }),
        api(`/api/v1/comments/${raceCommentId}/resolve`, {
          method: 'PATCH',
          token: adminToken,
          body: JSON.stringify({ isResolved: round % 2 === 0 })
        }),
        api(`/api/v1/pages/${taskItem.pageId}/versions`, {
          method: 'POST',
          token: adminToken
        })
      ]);

      for (const r of results) {
        expect(r.status, `Unexpected 5xx/deadlock in round ${round}: ${JSON.stringify(r.json)}`).toBeLessThan(500);
        expect([200, 201]).toContain(r.status);
      }
      if (results[0]!.status === 200) successfulTaskPatches += 1;
      if (results[1]!.status === 200) successfulPagePatches += 1;
      if (results[2]!.status === 201) successfulComments += 1;
    }

    expect(successfulTaskPatches).toBe(10);
    expect(successfulPagePatches).toBe(10);
    expect(successfulComments).toBe(10);
  });

  it('maintains deadlock-free Level 14 cascade deletes racing DELETE /comments/:commentId and DELETE /spaces/:spaceId against POST /notifications/read-all', async () => {
    // 1. Race DELETE /comments/:commentId (with replies + multiple unread notifications) against POST /notifications/read-all
    const commentPageRes = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, title: 'Cascade Comment Delete Race Page' })
    });
    const commentPageId = (commentPageRes.json.page as { id: string }).id;

    for (let round = 0; round < 5; round++) {
      const rootRes = await api(`/api/v1/pages/${commentPageId}/comments`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ body: `Root ${round} @admin` })
      });
      expect(rootRes.status).toBe(201);
      const rootId = (rootRes.json.comment as { id: string }).id;

      const reply1 = await api(`/api/v1/pages/${commentPageId}/comments`, {
        method: 'POST',
        token: vnMemberToken,
        body: JSON.stringify({ body: `Reply 1 round ${round} @admin`, parentCommentId: rootId })
      });
      expect(reply1.status).toBe(201);
      const reply2 = await api(`/api/v1/pages/${commentPageId}/comments`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ body: `Reply 2 round ${round} @admin`, parentCommentId: rootId })
      });
      expect(reply2.status).toBe(201);

      const [delRes, readAllRes] = await Promise.all([
        api(`/api/v1/comments/${rootId}`, { method: 'DELETE', token: adminToken }),
        api('/api/v1/notifications/read-all', { method: 'POST', token: adminToken })
      ]);
      expect(delRes.status).toBe(200);
      expect(readAllRes.status).toBe(200);
    }

    // 2. Race DELETE /spaces/:spaceId (with pages + comments + multiple unread notifications) against POST /notifications/read-all
    for (let round = 0; round < 3; round++) {
      const spRes = await api('/api/v1/spaces', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ name: `Cascade Race Space ${round}`, isPrivate: false })
      });
      expect(spRes.status).toBe(201);
      const spId = (spRes.json.space as { id: string }).id;

      const pRes = await api('/api/v1/pages', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ spaceId: spId, title: `Cascade Page ${round}` })
      });
      const pId = (pRes.json.page as { id: string }).id;

      for (let c = 0; c < 3; c++) {
        const cRes = await api(`/api/v1/pages/${pId}/comments`, {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ body: `Space cascade notif ${round}-${c} @admin` })
        });
        expect(cRes.status).toBe(201);
      }

      const [delSpaceRes, readAllSpaceRes] = await Promise.all([
        api(`/api/v1/spaces/${spId}`, { method: 'DELETE', token: adminToken }),
        api('/api/v1/notifications/read-all', { method: 'POST', token: adminToken })
      ]);
      expect(delSpaceRes.status).toBe(200);
      expect(readAllSpaceRes.status).toBe(200);
    }
  });

  it('enforces O(N) Radix Prefix Trie mention parsing under adversarial same-initial, plus-chain, and prefix-chain inputs while preserving all boundary invariants', () => {
    // 1. Adversarial complexity benchmarks (must complete well under CI-safe 100ms bound per case)
    const vn2000 = Array.from({ length: 2000 }, (_, i) => ({
      userId: `vn-${i}`,
      displayName: `Nguyễn Văn Thành ${i}`,
      email: `nguyen.van.thanh.${i}@teamdesk.local`,
      role: 'member'
    }));
    let start = performance.now();
    expect(detectMentionedUserIdsInText('@n '.repeat(1666), vn2000)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(100);

    start = performance.now();
    expect(detectMentionedUserIdsInText('@nguyen '.repeat(625), vn2000)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(100);

    const member1000 = Array.from({ length: 1000 }, (_, i) => ({
      userId: `m-${i}`,
      displayName: `Member ${i}`,
      email: `member${i}@teamdesk.local`,
      role: 'member'
    }));
    start = performance.now();
    expect(detectMentionedUserIdsInText('@m '.repeat(1666), member1000)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(100);

    start = performance.now();
    expect(detectMentionedUserIdsInText('(@m)'.repeat(1250), member1000)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(100);

    const dupAb500 = Array.from({ length: 500 }, (_, i) => ({
      userId: `ab-${i}`,
      displayName: 'ab',
      email: `ab${i}@teamdesk.local`,
      role: 'member'
    }));
    start = performance.now();
    expect(detectMentionedUserIdsInText(`@ab++${'a'.repeat(4990)}`, dupAb500)).toHaveLength(500);
    expect(performance.now() - start).toBeLessThan(100);

    start = performance.now();
    expect(detectMentionedUserIdsInText(`@ab++${'a'.repeat(4980)}@evil.com`, dupAb500)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(100);

    start = performance.now();
    expect(detectMentionedUserIdsInText('@ab '.repeat(1250), dupAb500)).toHaveLength(500);
    expect(performance.now() - start).toBeLessThan(100);

    const singleA500 = Array.from({ length: 500 }, (_, i) => ({
      userId: `a-${i}`,
      displayName: 'a',
      email: `a${i}@teamdesk.local`,
      role: 'member'
    }));
    start = performance.now();
    expect(detectMentionedUserIdsInText('@a+'.repeat(1666), singleA500)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(100);

    start = performance.now();
    expect(detectMentionedUserIdsInText(`@a+${'a'.repeat(4990)}`, singleA500)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(100);

    const prefixChain500 = Array.from({ length: 500 }, (_, i) => ({
      userId: `c-${i}`,
      displayName: 'a'.repeat(i + 1),
      email: `chain${i}@teamdesk.local`,
      role: 'member'
    }));
    start = performance.now();
    expect(detectMentionedUserIdsInText(`@${'a'.repeat(4999)}`, prefixChain500)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(100);

    start = performance.now();
    expect(detectMentionedUserIdsInText(`@${'a'.repeat(500)} `, prefixChain500)).toEqual(['c-499']);
    expect(performance.now() - start).toBeLessThan(100);

    const plusChain500 = Array.from({ length: 500 }, (_, i) => ({
      userId: `p-${i}`,
      displayName: `a${'+'.repeat(i + 1)}`,
      email: `plus${i}@teamdesk.local`,
      role: 'member'
    }));
    start = performance.now();
    expect(detectMentionedUserIdsInText(`@a${'+'.repeat(4998)}`, plusChain500)).toEqual(['p-499']);
    expect(performance.now() - start).toBeLessThan(100);

    start = performance.now();
    expect(detectMentionedUserIdsInText(`@a${'+'.repeat(4997)}@`, plusChain500)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(100);

    // 2. Radix Trie semantic & boundary edge-case invariants
    const overlappingMembers = [
      { userId: 'u-an', displayName: 'An', email: 'an.short@teamdesk.local', role: 'member' },
      { userId: 'u-author', displayName: 'An Nguyen', email: 'an.author@teamdesk.local', role: 'member' },
      { userId: 'u-colleague', displayName: 'An Nguyen', email: 'an.colleague@teamdesk.local', role: 'member' }
    ];
    // Longest-valid-prefix fallback when deeper branch mismatches or fails post-token boundary
    expect(detectMentionedUserIdsInText('@An xyz', overlappingMembers)).toEqual(['u-an']);
    expect(detectMentionedUserIdsInText('@An Nguyen2', overlappingMembers)).toEqual(['u-an']);
    // Duplicate identical names with excludeUserId: excludes author, retains colleague, does NOT fall back to u-an
    expect(detectMentionedUserIdsInText('@An Nguyen check', overlappingMembers, { excludeUserId: 'u-author' })).toEqual([
      'u-colleague'
    ]);

    // Edge-split hasAt isolation: email inserted first ("alice@example.com"), then split at "alice"
    const aliceMembers = [
      { userId: 'u-alice', displayName: 'Alice', email: 'alice@example.com', role: 'member' }
    ];
    expect(detectMentionedUserIdsInText('@alice+1', aliceMembers)).toEqual([]);
    expect(detectMentionedUserIdsInText('@alice++@evil.com', aliceMembers)).toEqual([]);
    expect(detectMentionedUserIdsInText('@alice++ ', aliceMembers)).toEqual(['u-alice']);
    expect(detectMentionedUserIdsInText('@alice@example.com', aliceMembers)).toEqual(['u-alice']);

    // Pre-@, post-token, Vietnamese diacritics (NFC/NFD), fullwidth ＠, Hangul NFD expansion, emoji
    const boundaryMembers = [
      { userId: 'u-member', displayName: 'Member', email: 'member@teamdesk.local', role: 'member' },
      { userId: 'u-admin', displayName: 'Admin', email: 'admin@teamdesk.local', role: 'admin' },
      { userId: 'u-duc', displayName: 'Đức Anh', email: 'duc.anh@teamdesk.local', role: 'member' },
      { userId: 'u-nfd', displayName: 'Ánh NFD', email: 'anh.nfd@teamdesk.local', role: 'member' },
      { userId: 'u-hangul', displayName: '한', email: 'han@teamdesk.local', role: 'member' }
    ];
    expect(detectMentionedUserIdsInText('Đ@member', boundaryMembers)).toEqual([]);
    expect(detectMentionedUserIdsInText('@memberđẹp', boundaryMembers)).toEqual([]);
    expect(detectMentionedUserIdsInText('@member.com', boundaryMembers)).toEqual([]);
    expect(detectMentionedUserIdsInText('@member-2', boundaryMembers)).toEqual([]);
    expect(detectMentionedUserIdsInText('@member_bot', boundaryMembers)).toEqual([]);
    expect(detectMentionedUserIdsInText('(@member), @admin!', boundaryMembers).sort()).toEqual([
      'u-admin',
      'u-member'
    ]);
    expect(detectMentionedUserIdsInText('Ping @Đức Anh and @Duc Anh', boundaryMembers)).toEqual(['u-duc']);
    expect(detectMentionedUserIdsInText('Ping @A\u0301nh NFD please', boundaryMembers)).toEqual(['u-nfd']);
    expect(detectMentionedUserIdsInText('＠member', boundaryMembers)).toEqual([]);
    expect(detectMentionedUserIdsInText('Ping @한!', boundaryMembers)).toEqual(['u-hangul']);
  });

  it('maintains deadlock-free and FK-safe concurrency (zero 500/40P01/23503) racing due_soon notification reads against task updates, bulk updates, moves, hard-deletes, cross-space moves, and verifies zero-lock fast-path', async () => {
    const passHash = await hashPassword('Member@123456');
    const [dueRaceUser] = await conn.db
      .insert(users)
      .values({ email: 'due_race_user@teamdesk.local', passwordHash: passHash, displayName: 'Due Race User' })
      .returning();
    const dueRaceUserId = dueRaceUser!.id;
    await conn.db.insert(workspaceMembers).values({
      workspaceId: seed.workspaceId,
      userId: dueRaceUserId,
      role: 'member',
      isActive: true
    });

    const dueRaceLogin = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'due_race_user@teamdesk.local', password: 'Member@123456' })
    });
    expect(dueRaceLogin.status).toBe(200);
    const dueRaceToken = String(dueRaceLogin.json.token);

    const todayYmd = getTodayDateOnlyUtc7(new Date());
    const tomorrowYmd = addDaysDateOnly(todayYmd, 1);
    const plus2Ymd = addDaysDateOnly(todayYmd, 2);

    const createDueTask = async (dbId: string, title: string, ymd: string) => {
      const res = await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          title,
          statusKey: 'todo',
          assigneeId: dueRaceUserId,
          dueDate: normalizeDateOnlyToIso(ymd)!
        })
      });
      expect(res.status).toBe(201);
      return res.json.item as { id: string; pageId: string; rowVersion: number };
    };

    const raceDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'Due Soon Race DB' })
    });
    expect(raceDbRes.status).toBe(201);
    const dueRaceDbId = (raceDbRes.json.database as { id: string }).id;

    // Scenario A: Multi-task GET /notifications & /unread-count vs PATCH /items/:id, bulk-update, move (6 rounds)
    let persistedSampleItemId = '';
    for (let round = 0; round < 6; round++) {
      const t0 = await createDueTask(dueRaceDbId, `Race T0 r${round}`, todayYmd);
      const t1 = await createDueTask(dueRaceDbId, `Race T1 r${round}`, tomorrowYmd);
      const t2 = await createDueTask(dueRaceDbId, `Race T2 r${round}`, plus2Ymd);
      const t3 = await createDueTask(dueRaceDbId, `Race T3 r${round}`, todayYmd);
      if (round === 0) persistedSampleItemId = t0.id;

      const responses = await Promise.all([
        api('/api/v1/notifications?type=due_soon', { token: dueRaceToken }),
        api('/api/v1/notifications/unread-count', { token: dueRaceToken }),
        api('/api/v1/notifications?type=due_soon', { token: dueRaceToken }),
        api(`/api/v1/databases/${dueRaceDbId}/items/${t0.id}`, {
          method: 'PATCH',
          token: adminToken,
          body: JSON.stringify({ rowVersion: t0.rowVersion, title: `Race Rename T0 r${round}`, priorityKey: 'high' })
        }),
        api(`/api/v1/databases/${dueRaceDbId}/items/${t1.id}`, {
          method: 'PATCH',
          token: adminToken,
          body: JSON.stringify({ rowVersion: t1.rowVersion, title: `Race Rename T1 r${round}`, priorityKey: 'urgent' })
        }),
        api(`/api/v1/databases/${dueRaceDbId}/items/bulk-update`, {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({ itemIds: [t2.id, t3.id], priorityKey: 'high' })
        }),
        api(`/api/v1/items/${t3.id}/move`, {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({ statusKey: 'in_progress' })
        })
      ]);

      for (const res of responses) {
        expect(res.status).toBeLessThan(500);
        expect(res.status).toBe(200);
      }

      const listRes = await api('/api/v1/notifications?type=due_soon&limit=100', { token: dueRaceToken });
      expect(listRes.status).toBe(200);
      expect(listRes.json.total).toBe((round + 1) * 4);

      const dupRes = await conn.pool.query(
        `SELECT dedupe_key, COUNT(*)::int AS cnt
         FROM notifications
         WHERE recipient_user_id = $1 AND type = 'due_soon'
         GROUP BY dedupe_key
         HAVING COUNT(*) > 1`,
        [dueRaceUserId]
      );
      expect(dupRes.rows).toHaveLength(0);
    }

    // Scenario B1: DELETE /spaces/:spaceId on active space vs due_soon reads (4 rounds)
    for (let round = 0; round < 4; round++) {
      const spRes = await api('/api/v1/spaces', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ name: `Due HardDel Space ${round}`, isPrivate: false })
      });
      expect(spRes.status).toBe(201);
      const spId = (spRes.json.space as { id: string }).id;

      const dbRes = await api('/api/v1/databases', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ spaceId: spId, name: `Due HardDel DB ${round}` })
      });
      expect(dbRes.status).toBe(201);
      const dbId = (dbRes.json.database as { id: string }).id;

      await createDueTask(dbId, `SpDel T0 r${round}`, todayYmd);
      await createDueTask(dbId, `SpDel T1 r${round}`, tomorrowYmd);
      await createDueTask(dbId, `SpDel T2 r${round}`, plus2Ymd);

      const [r1, r2, delSp] = await Promise.all([
        api('/api/v1/notifications?type=due_soon', { token: dueRaceToken }),
        api('/api/v1/notifications/unread-count', { token: dueRaceToken }),
        api(`/api/v1/spaces/${spId}`, { method: 'DELETE', token: adminToken })
      ]);
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(delSp.status).toBe(200);

      const orphanCount = await conn.pool.query(
        `SELECT COUNT(*)::int AS cnt FROM notifications WHERE database_id = $1`,
        [dbId]
      );
      expect(orphanCount.rows[0]?.cnt).toBe(0);
    }

    // Scenario B2: Chained soft-delete + permanent DELETE /databases/:dbId/permanent vs due_soon reads (3 rounds)
    for (let round = 0; round < 3; round++) {
      const dbRes = await api('/api/v1/databases', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ spaceId: seed.spaceId, name: `Due PermDel DB ${round}` })
      });
      expect(dbRes.status).toBe(201);
      const dbId = (dbRes.json.database as { id: string }).id;

      await createDueTask(dbId, `DbPerm T0 r${round}`, todayYmd);
      await createDueTask(dbId, `DbPerm T1 r${round}`, tomorrowYmd);
      await createDueTask(dbId, `DbPerm T2 r${round}`, plus2Ymd);

      const [r1, r2, permChain] = await Promise.all([
        api('/api/v1/notifications?type=due_soon', { token: dueRaceToken }),
        api('/api/v1/notifications/unread-count', { token: dueRaceToken }),
        (async () => {
          const softDel = await api(`/api/v1/databases/${dbId}`, { method: 'DELETE', token: adminToken });
          expect(softDel.status).toBe(200);
          return api(`/api/v1/databases/${dbId}/permanent`, { method: 'DELETE', token: adminToken });
        })()
      ]);
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(permChain.status).toBe(200);

      const orphanCount = await conn.pool.query(
        `SELECT COUNT(*)::int AS cnt FROM notifications WHERE database_id = $1`,
        [dbId]
      );
      expect(orphanCount.rows[0]?.cnt).toBe(0);
    }

    // Scenario B3: Chained soft-delete + permanent DELETE /pages/:pageId/permanent vs due_soon reads (3 rounds)
    for (let round = 0; round < 3; round++) {
      const dbRes = await api('/api/v1/databases', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ spaceId: seed.spaceId, name: `Due PagePerm DB ${round}` })
      });
      expect(dbRes.status).toBe(201);
      const dbId = (dbRes.json.database as { id: string }).id;

      const itemDel = await createDueTask(dbId, `PagePerm Del r${round}`, todayYmd);
      const itemKeep = await createDueTask(dbId, `PagePerm Keep r${round}`, tomorrowYmd);

      const [r1, r2, permChain] = await Promise.all([
        api('/api/v1/notifications?type=due_soon', { token: dueRaceToken }),
        api('/api/v1/notifications/unread-count', { token: dueRaceToken }),
        (async () => {
          const softDel = await api(`/api/v1/databases/${dbId}/items/${itemDel.id}`, {
            method: 'DELETE',
            token: adminToken
          });
          expect(softDel.status).toBe(200);
          return api(`/api/v1/pages/${itemDel.pageId}/permanent`, { method: 'DELETE', token: adminToken });
        })()
      ]);
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(permChain.status).toBe(200);

      const delPageCount = await conn.pool.query(
        `SELECT COUNT(*)::int AS cnt FROM notifications WHERE page_id = $1`,
        [itemDel.pageId]
      );
      expect(delPageCount.rows[0]?.cnt).toBe(0);

      const followUp = await api('/api/v1/notifications?type=due_soon', { token: dueRaceToken });
      expect(followUp.status).toBe(200);
      const keepCount = await conn.pool.query(
        `SELECT COUNT(*)::int AS cnt FROM notifications WHERE item_id = $1 AND type = 'due_soon'`,
        [itemKeep.id]
      );
      expect(keepCount.rows[0]?.cnt).toBe(1);
    }

    // Scenario C1: Cross-space move of host page (RetrySpaceLockError retry path) vs due_soon read
    const spaceARes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Due Move Space A', isPrivate: false })
    });
    const spaceBRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Due Move Space B', isPrivate: false })
    });
    const spaceAId = (spaceARes.json.space as { id: string }).id;
    const spaceBId = (spaceBRes.json.space as { id: string }).id;

    const hostPageRes = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: spaceAId, title: 'Due Move Host Page' })
    });
    expect(hostPageRes.status).toBe(201);
    const hostPageId = (hostPageRes.json.page as { id: string }).id;

    const hostedDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: spaceAId, hostPageId, name: 'Due Move Hosted DB' })
    });
    expect(hostedDbRes.status).toBe(201);
    const hostedDbId = (hostedDbRes.json.database as { id: string }).id;

    await createDueTask(hostedDbId, 'Cross Space Task 1', todayYmd);
    await createDueTask(hostedDbId, 'Cross Space Task 2', tomorrowYmd);

    const [moveRes, moveNotifRes] = await Promise.all([
      api(`/api/v1/pages/${hostPageId}/move`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ spaceId: spaceBId, parentPageId: null })
      }),
      api('/api/v1/notifications?type=due_soon', { token: dueRaceToken })
    ]);
    expect(moveRes.status).toBe(200);
    expect(moveNotifRes.status).toBe(200);

    // Scenario C2: Private-space revocation vs due_soon read
    const spacePRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Due Revoke Private Space', isPrivate: true, memberUserIds: [dueRaceUserId] })
    });
    expect(spacePRes.status).toBe(201);
    const spacePId = (spacePRes.json.space as { id: string }).id;

    const privDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: spacePId, name: 'Due Revoke Private DB' })
    });
    expect(privDbRes.status).toBe(201);
    const privDbId = (privDbRes.json.database as { id: string }).id;
    const privTask = await createDueTask(privDbId, 'Private Revoke Task', todayYmd);

    const [revokeRes, revokeNotifRes] = await Promise.all([
      api(`/api/v1/spaces/${spacePId}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({ memberUserIds: [] })
      }),
      api('/api/v1/notifications?type=due_soon', { token: dueRaceToken })
    ]);
    expect(revokeRes.status).toBe(200);
    expect(revokeNotifRes.status).toBe(200);

    const afterRevokeList = await api('/api/v1/notifications?type=due_soon&limit=100', { token: dueRaceToken });
    expect(afterRevokeList.status).toBe(200);
    expect(
      (afterRevokeList.json.notifications as Array<{ itemId: string | null }>).some(
        (n) => n.itemId === privTask.id
      )
    ).toBe(false);

    // Scenario D: Empirical fast-path zero-row-lock verification on real PG16
    // Ensure all current due_soon rows are already generated before locking t0 FOR UPDATE
    const warmUp = await api('/api/v1/notifications?type=due_soon', { token: dueRaceToken });
    expect(warmUp.status).toBe(200);

    const lockClient = await conn.pool.connect();
    try {
      await lockClient.query('BEGIN');
      await lockClient.query('SELECT id FROM database_items WHERE id = $1 FOR UPDATE', [persistedSampleItemId]);

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 2000);
      try {
        const [fastList, fastUnread] = await Promise.all([
          api('/api/v1/notifications?type=due_soon', { token: dueRaceToken, signal: controller.signal }),
          api('/api/v1/notifications/unread-count', { token: dueRaceToken, signal: controller.signal })
        ]);
        expect(fastList.status).toBe(200);
        expect(fastUnread.status).toBe(200);
      } finally {
        clearTimeout(timeout);
      }
    } finally {
      await lockClient.query('ROLLBACK').catch(() => {});
      lockClient.release();
    }
  });
});
