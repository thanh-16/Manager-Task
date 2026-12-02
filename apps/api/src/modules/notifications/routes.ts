import { and, asc, count, desc, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { ListNotificationsQuerySchema, MarkNotificationReadSchema } from '@teamdesk/shared';
import { notifications, users } from '../../db/schema.js';
import { AppError, assertUuid } from '../../lib/errors.js';
import { getAuth, requireAuth } from '../../middleware/auth.js';
import type { AppDeps, AppEnv } from '../../types.js';
import {
  broadcastNotifications,
  buildVisibleNotificationWhere,
  formatNotificationDto,
  generateDueSoonNotifications,
  parseOptionalJsonBody,
  parseQueryWithSchema
} from '../collaboration/service.js';

export function createNotificationsRouter(deps: AppDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  // GET /api/v1/notifications?unreadOnly=&type=&limit=&offset=
  router.get('/notifications', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const query = parseQueryWithSchema(c, ListNotificationsQuerySchema);

    const createdDueSoon = await generateDueSoonNotifications(deps.db, auth);
    if (createdDueSoon.length > 0) {
      broadcastNotifications(deps.realtime, createdDueSoon);
    }

    const baseVisible = buildVisibleNotificationWhere(auth);
    const listConditions = [baseVisible];
    if (query.unreadOnly) {
      listConditions.push(eq(notifications.isRead, false));
    }
    if (query.type) {
      listConditions.push(eq(notifications.type, query.type));
    }
    const listWhere = and(...listConditions)!;
    const unreadWhere = and(baseVisible, eq(notifications.isRead, false))!;

    const [totalRows, unreadRows, rows] = await Promise.all([
      deps.db.select({ total: count() }).from(notifications).where(listWhere),
      deps.db.select({ unreadCount: count() }).from(notifications).where(unreadWhere),
      deps.db
        .select({
          id: notifications.id,
          workspaceId: notifications.workspaceId,
          recipientUserId: notifications.recipientUserId,
          actorUserId: notifications.actorUserId,
          actorDisplayName: users.displayName,
          actorEmail: users.email,
          type: notifications.type,
          title: notifications.title,
          body: notifications.body,
          pageId: notifications.pageId,
          databaseId: notifications.databaseId,
          itemId: notifications.itemId,
          commentId: notifications.commentId,
          isRead: notifications.isRead,
          readAt: notifications.readAt,
          createdAt: notifications.createdAt
        })
        .from(notifications)
        .leftJoin(users, eq(users.id, notifications.actorUserId))
        .where(listWhere)
        .orderBy(desc(notifications.createdAt), desc(notifications.id))
        .limit(query.limit)
        .offset(query.offset)
    ]);

    const total = Number(totalRows[0]?.total ?? 0);
    const unreadCount = Number(unreadRows[0]?.unreadCount ?? 0);

    return c.json({
      notifications: rows.map(formatNotificationDto),
      unreadCount,
      total,
      limit: query.limit,
      offset: query.offset,
      hasMore: query.offset + rows.length < total
    });
  });

  // GET /api/v1/notifications/unread-count
  router.get('/notifications/unread-count', requireAuth(deps), async (c) => {
    const auth = getAuth(c);

    const createdDueSoon = await generateDueSoonNotifications(deps.db, auth);
    if (createdDueSoon.length > 0) {
      broadcastNotifications(deps.realtime, createdDueSoon);
    }

    const unreadWhere = and(buildVisibleNotificationWhere(auth), eq(notifications.isRead, false))!;
    const rows = await deps.db.select({ unreadCount: count() }).from(notifications).where(unreadWhere);
    const unreadCount = Number(rows[0]?.unreadCount ?? 0);

    return c.json({ unreadCount });
  });

  // PATCH /api/v1/notifications/:id/read
  router.patch('/notifications/:id/read', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const notificationId = assertUuid(c.req.param('id'), 'id');
    const body = await parseOptionalJsonBody(c, MarkNotificationReadSchema, { isRead: true });
    const now = new Date();

    const visibleWhere = and(eq(notifications.id, notificationId), buildVisibleNotificationWhere(auth))!;

    const updated = await deps.db
      .update(notifications)
      .set({
        isRead: body.isRead,
        readAt: body.isRead ? now : null
      })
      .where(visibleWhere)
      .returning();

    const row = updated[0];
    if (!row) {
      throw new AppError({
        status: 404,
        title: 'Notification Not Found',
        detail: 'Notification does not exist or is no longer accessible.',
        errorCode: 'NOTIFICATION_NOT_FOUND'
      });
    }

    let actorDisplayName: string | null = null;
    let actorEmail: string | null = null;
    if (row.actorUserId) {
      const actorRows = await deps.db
        .select({ displayName: users.displayName, email: users.email })
        .from(users)
        .where(eq(users.id, row.actorUserId))
        .limit(1);
      actorDisplayName = actorRows[0]?.displayName ?? null;
      actorEmail = actorRows[0]?.email ?? null;
    }

    return c.json({
      notification: formatNotificationDto({
        ...row,
        actorDisplayName,
        actorEmail
      })
    });
  });

  // POST /api/v1/notifications/read-all
  router.post('/notifications/read-all', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const now = new Date();

    const updatedCount = await deps.db.transaction(async (tx) => {
      const unreadWhere = and(buildVisibleNotificationWhere(auth), eq(notifications.isRead, false))!;
      const lockedRows = await tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(unreadWhere)
        .orderBy(asc(notifications.id))
        .for('update');

      if (lockedRows.length === 0) return 0;

      const ids = lockedRows.map((r) => r.id);
      const updated = await tx
        .update(notifications)
        .set({ isRead: true, readAt: now })
        .where(inArray(notifications.id, ids))
        .returning({ id: notifications.id });

      return updated.length;
    });

    return c.json({ updatedCount });
  });

  return router;
}
