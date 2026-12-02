import { and, asc, count, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { CreateCommentSchema, ResolveCommentSchema, UpdateCommentSchema } from '@teamdesk/shared';
import { comments, databaseItems, pages, spaceMembers, spaces, users } from '../../db/schema.js';
import { AppError, assertUuid, parseJsonBody } from '../../lib/errors.js';
import { resolveSpaceBroadcastScope, type BroadcastScope } from '../../lib/realtimeBus.js';
import { getAuth, requireAuth, requireRole } from '../../middleware/auth.js';
import { extractClientId } from '../../middleware/errorHandler.js';
import type { AppDeps, AppEnv, AuthContext } from '../../types.js';
import {
  broadcastNotifications,
  detectMentionedUserIdsInText,
  insertActivityLogs,
  insertNotifications,
  loadSpaceAccessibleMembers,
  lockAccessiblePageWithLinkedTask,
  lockNotificationsForCascadeDelete,
  truncateText,
  type LockedLinkedTask,
  type NotificationInsertInput
} from '../collaboration/service.js';
import { RetrySpaceLockError, canAccessSpace, runDbTransactionWithSpaceRetry } from '../spaces/routes.js';

type LinkedTaskMeta = LockedLinkedTask;
const MAX_COMMENT_THREAD_CTE_DEPTH = 128;

export function createCommentsRouter(deps: AppDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  async function loadAccessiblePageForComments(auth: AuthContext, pageId: string) {
    const rows = await deps.db
      .select({
        id: pages.id,
        spaceId: pages.spaceId,
        isPrivate: spaces.isPrivate,
        memberUserId: spaceMembers.userId,
        itemId: databaseItems.id,
        databaseId: databaseItems.databaseId
      })
      .from(pages)
      .innerJoin(spaces, eq(spaces.id, pages.spaceId))
      .leftJoin(spaceMembers, and(eq(spaceMembers.spaceId, spaces.id), eq(spaceMembers.userId, auth.userId)))
      .leftJoin(databaseItems, and(eq(databaseItems.pageId, pages.id), isNull(databaseItems.deletedAt)))
      .where(and(eq(pages.id, pageId), eq(pages.workspaceId, auth.workspaceId), isNull(pages.deletedAt)))
      .limit(1);

    const row = rows[0];
    if (!row) {
      throw new AppError({
        status: 404,
        title: 'Page Not Found',
        detail: 'Page not found.',
        errorCode: 'PAGE_NOT_FOUND'
      });
    }

    if (!canAccessSpace(row.isPrivate, auth.role, Boolean(row.memberUserId))) {
      throw new AppError({
        status: 403,
        title: 'Private Space Access Denied',
        detail: 'You do not have access to comments in this private space.',
        errorCode: 'SPACE_FORBIDDEN'
      });
    }

    const linkedTask: LinkedTaskMeta | null =
      row.itemId && row.databaseId ? { itemId: row.itemId, databaseId: row.databaseId } : null;

    return { pageId: row.id, spaceId: row.spaceId, linkedTask };
  }

  async function loadAccessibleComment(auth: AuthContext, commentId: string) {
    const rows = await deps.db
      .select({
        id: comments.id,
        pageId: comments.pageId,
        parentCommentId: comments.parentCommentId,
        spaceId: pages.spaceId,
        authorId: comments.authorId,
        isPrivate: spaces.isPrivate,
        memberUserId: spaceMembers.userId,
        itemId: databaseItems.id,
        databaseId: databaseItems.databaseId,
        authorDisplayName: users.displayName,
        authorEmail: users.email
      })
      .from(comments)
      .innerJoin(pages, eq(pages.id, comments.pageId))
      .innerJoin(spaces, eq(spaces.id, pages.spaceId))
      .innerJoin(users, eq(users.id, comments.authorId))
      .leftJoin(spaceMembers, and(eq(spaceMembers.spaceId, spaces.id), eq(spaceMembers.userId, auth.userId)))
      .leftJoin(databaseItems, and(eq(databaseItems.pageId, pages.id), isNull(databaseItems.deletedAt)))
      .where(and(eq(comments.id, commentId), eq(pages.workspaceId, auth.workspaceId), isNull(pages.deletedAt)))
      .limit(1);

    const row = rows[0];
    if (!row) {
      throw new AppError({
        status: 404,
        title: 'Comment Not Found',
        detail: 'Comment not found.',
        errorCode: 'COMMENT_NOT_FOUND'
      });
    }

    if (!canAccessSpace(row.isPrivate, auth.role, Boolean(row.memberUserId))) {
      throw new AppError({
        status: 403,
        title: 'Private Space Access Denied',
        detail: 'You do not have access to comments in this private space.',
        errorCode: 'SPACE_FORBIDDEN'
      });
    }

    const linkedTask: LinkedTaskMeta | null =
      row.itemId && row.databaseId ? { itemId: row.itemId, databaseId: row.databaseId } : null;

    return {
      id: row.id,
      pageId: row.pageId,
      parentCommentId: row.parentCommentId,
      spaceId: row.spaceId,
      authorId: row.authorId,
      author: {
        id: row.authorId,
        displayName: row.authorDisplayName,
        email: row.authorEmail
      },
      linkedTask
    };
  }

  function emitCommentEvent(
    type: 'comment:created' | 'comment:updated',
    auth: AuthContext,
    pageId: string,
    commentId: string,
    linkedTask: LinkedTaskMeta | null,
    scope: BroadcastScope,
    clientId: string | null
  ) {
    deps.realtime.broadcastPage(
      pageId,
      {
        type,
        workspaceId: auth.workspaceId,
        pageId,
        commentId,
        actorId: auth.userId,
        source: 'user',
        clientId
      },
      scope
    );

    if (linkedTask) {
      deps.realtime.broadcastWorkspace(
        auth.workspaceId,
        {
          type: 'item:upserted',
          workspaceId: auth.workspaceId,
          databaseId: linkedTask.databaseId,
          itemId: linkedTask.itemId,
          actorId: auth.userId,
          source: 'user',
          clientId
        },
        scope
      );
    }
  }

  // GET /api/v1/pages/:pageId/comments?limit=50&offset=0
  router.get('/pages/:pageId/comments', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const pageId = assertUuid(c.req.param('pageId'), 'pageId');

    const rawLimit = Number(c.req.query('limit') || 50);
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.trunc(rawLimit))) : 50;
    const rawOffset = Number(c.req.query('offset') || 0);
    const offset = Number.isFinite(rawOffset) ? Math.min(100_000, Math.max(0, Math.trunc(rawOffset))) : 0;

    await loadAccessiblePageForComments(auth, pageId);

    const [countRows, rows] = await Promise.all([
      deps.db.select({ total: count() }).from(comments).where(eq(comments.pageId, pageId)),
      deps.db
        .select({
          id: comments.id,
          pageId: comments.pageId,
          parentCommentId: comments.parentCommentId,
          body: comments.body,
          isResolved: comments.isResolved,
          anchorId: comments.anchorId,
          anchorText: comments.anchorText,
          anchorFrom: comments.anchorFrom,
          anchorTo: comments.anchorTo,
          createdAt: comments.createdAt,
          updatedAt: comments.updatedAt,
          authorId: users.id,
          authorName: users.displayName,
          authorEmail: users.email
        })
        .from(comments)
        .innerJoin(users, eq(users.id, comments.authorId))
        .where(eq(comments.pageId, pageId))
        .orderBy(asc(comments.createdAt), asc(comments.id))
        .limit(limit)
        .offset(offset)
    ]);

    const total = Number(countRows[0]?.total ?? 0);

    return c.json({
      items: rows.map((r) => ({
        id: r.id,
        pageId: r.pageId,
        parentCommentId: r.parentCommentId,
        body: r.body,
        isResolved: r.isResolved,
        anchorId: r.anchorId,
        anchorText: r.anchorText,
        anchorFrom: r.anchorFrom,
        anchorTo: r.anchorTo,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        author: {
          id: r.authorId,
          displayName: r.authorName,
          email: r.authorEmail
        }
      })),
      total,
      limit,
      offset,
      hasMore: offset + rows.length < total
    });
  });

  // POST /api/v1/pages/:pageId/comments
  router.post('/pages/:pageId/comments', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const pageId = assertUuid(c.req.param('pageId'), 'pageId');
    const body = await parseJsonBody(c, CreateCommentSchema);
    const clientId = extractClientId(c);

    const outcome = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      // Level 6 (spaces FOR SHARE) -> Level 7 (task_databases FOR SHARE) -> Level 9 (database_items FOR SHARE) -> Level 10 (pages FOR SHARE)
      const { page, space, linkedTask } = await lockAccessiblePageWithLinkedTask(tx, {
        workspaceId: auth.workspaceId,
        pageId,
        userId: auth.userId,
        role: auth.role,
        pageLockMode: 'share',
        forbiddenDetail: 'You do not have access to comments in this private space.'
      });

      if (body.parentCommentId) {
        const parent = await tx
          .select({
            id: comments.id,
            authorId: comments.authorId,
            parentCommentId: comments.parentCommentId
          })
          .from(comments)
          .where(and(eq(comments.id, body.parentCommentId), eq(comments.pageId, pageId)))
          .for('share')
          .limit(1);
        if (!parent[0]) {
          throw new AppError({
            status: 404,
            title: 'Parent Comment Not Found',
            detail: 'Parent comment does not belong to this page.',
            errorCode: 'PARENT_COMMENT_NOT_FOUND'
          });
        }
      }

      let inserted;
      try {
        inserted = await tx
          .insert(comments)
          .values({
            pageId,
            parentCommentId: body.parentCommentId ?? null,
            authorId: auth.userId,
            body: body.body,
            anchorId: body.anchorId ?? null,
            anchorText: body.anchorText ?? null,
            anchorFrom: body.anchorFrom ?? null,
            anchorTo: body.anchorTo ?? null
          })
          .returning();
      } catch (err) {
        const pgCode =
          (err as { code?: string; cause?: { code?: string } })?.code ||
          (err as { cause?: { code?: string } })?.cause?.code;
        if (pgCode === '23503') {
          throw new AppError({
            status: 404,
            title: 'Parent Comment Not Found',
            detail: 'Parent comment or page no longer exists.',
            errorCode: 'PARENT_COMMENT_NOT_FOUND'
          });
        }
        throw err;
      }

      const createdComment = inserted[0]!;

      // Level 13: Record comment activity log
      const bodyPreview = truncateText(body.body, 160);
      await insertActivityLogs(tx, [
        {
          workspaceId: auth.workspaceId,
          actorUserId: auth.userId,
          entityType: 'comment',
          pageId,
          databaseId: linkedTask?.databaseId ?? null,
          itemId: linkedTask?.itemId ?? null,
          action: 'comment_created',
          summary: body.parentCommentId
            ? `${auth.displayName} đã trả lời bình luận trên "${truncateText(page.title, 80)}"`
            : `${auth.displayName} đã bình luận trên "${truncateText(page.title, 80)}"`,
          detailsJson: {
            commentId: createdComment.id,
            parentCommentId: createdComment.parentCommentId,
            anchorId: createdComment.anchorId,
            bodyPreview
          }
        }
      ]);

      // Level 14: Detect @mentions & thread reply participants strictly among active space-accessible members.
      // Load ALL space-accessible members including auth.userId so longest-prefix matching suppresses self-mentions
      // with overlapping prefixes (e.g., author "An Nguyen" writing "@An Nguyen" does not falsely notify "An").
      const accessibleMembers = await loadSpaceAccessibleMembers(tx, {
        workspaceId: auth.workspaceId,
        spaceId: page.spaceId,
        isPrivate: space.isPrivate
      });
      const replyAccessibleUserIdSet = new Set(
        accessibleMembers.map((m) => m.userId).filter((uid) => uid !== auth.userId)
      );

      const mentionedUserIds = detectMentionedUserIdsInText(body.body, accessibleMembers, {
        excludeUserId: auth.userId
      });
      const mentionedSet = new Set(mentionedUserIds);

      const notificationsToInsert: NotificationInsertInput[] = [];
      for (const recipientUserId of mentionedUserIds) {
        notificationsToInsert.push({
          workspaceId: auth.workspaceId,
          recipientUserId,
          actorUserId: auth.userId,
          type: 'mention',
          title: `${auth.displayName} đã nhắc đến bạn trong "${truncateText(page.title, 180)}"`,
          body: bodyPreview,
          pageId,
          databaseId: linkedTask?.databaseId ?? null,
          itemId: linkedTask?.itemId ?? null,
          commentId: createdComment.id,
          dedupeKey: `mention:comment:${createdComment.id}`
        });
      }

      if (body.parentCommentId && replyAccessibleUserIdSet.size > 0) {
        const participantRes = await tx.execute(sql`
          WITH RECURSIVE ancestors AS (
            SELECT id, parent_comment_id, author_id, ARRAY[id] AS path
            FROM comments
            WHERE id = ${body.parentCommentId} AND page_id = ${pageId}
            UNION ALL
            SELECT c.id, c.parent_comment_id, c.author_id, a.path || c.id
            FROM comments c
            INNER JOIN ancestors a ON c.id = a.parent_comment_id
            WHERE c.page_id = ${pageId}
              AND NOT (c.id = ANY(a.path))
              AND array_length(a.path, 1) < ${MAX_COMMENT_THREAD_CTE_DEPTH}
          ),
          root_node AS (
            SELECT id FROM ancestors WHERE parent_comment_id IS NULL LIMIT 1
          ),
          thread AS (
            SELECT id, author_id, ARRAY[id] AS path
            FROM comments
            WHERE id = COALESCE((SELECT id FROM root_node), ${body.parentCommentId}) AND page_id = ${pageId}
            UNION ALL
            SELECT c.id, c.author_id, t.path || c.id
            FROM comments c
            INNER JOIN thread t ON c.parent_comment_id = t.id
            WHERE c.page_id = ${pageId}
              AND c.id <> ${createdComment.id}
              AND NOT (c.id = ANY(t.path))
              AND array_length(t.path, 1) < ${MAX_COMMENT_THREAD_CTE_DEPTH}
          )
          SELECT DISTINCT author_id FROM thread LIMIT 500
        `);

        const replyRecipients = (participantRes.rows as Array<{ author_id: string }>)
          .map((r) => r.author_id)
          .filter((uid) => replyAccessibleUserIdSet.has(uid) && !mentionedSet.has(uid));

        for (const recipientUserId of replyRecipients) {
          notificationsToInsert.push({
            workspaceId: auth.workspaceId,
            recipientUserId,
            actorUserId: auth.userId,
            type: 'comment_reply',
            title: `${auth.displayName} đã trả lời bình luận trên "${truncateText(page.title, 180)}"`,
            body: bodyPreview,
            pageId,
            databaseId: linkedTask?.databaseId ?? null,
            itemId: linkedTask?.itemId ?? null,
            commentId: createdComment.id,
            dedupeKey: `comment_reply:${createdComment.id}`
          });
        }
      }

      const createdNotifications = await insertNotifications(tx, notificationsToInsert);

      return { comment: createdComment, spaceId: page.spaceId, linkedTask, createdNotifications };
    });

    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, outcome.spaceId);
    emitCommentEvent('comment:created', auth, pageId, outcome.comment.id, outcome.linkedTask, scope, clientId);
    broadcastNotifications(deps.realtime, outcome.createdNotifications);

    return c.json(
      {
        comment: {
          ...outcome.comment,
          author: {
            id: auth.userId,
            displayName: auth.displayName,
            email: auth.email
          }
        }
      },
      201
    );
  });

  // PATCH /api/v1/comments/:commentId (Author or Admin edit)
  router.patch('/comments/:commentId', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const commentId = assertUuid(c.req.param('commentId'), 'commentId');
    const body = await parseJsonBody(c, UpdateCommentSchema);
    const clientId = extractClientId(c);

    const existing = await loadAccessibleComment(auth, commentId);
    if (existing.authorId !== auth.userId && auth.role !== 'admin') {
      throw new AppError({
        status: 403,
        title: 'Forbidden',
        detail: 'Only the comment author or a workspace admin can edit this comment.',
        errorCode: 'FORBIDDEN'
      });
    }

    const updated = await deps.db
      .update(comments)
      .set({ body: body.body, updatedAt: new Date() })
      .where(eq(comments.id, commentId))
      .returning();

    if (!updated[0]) {
      throw new AppError({
        status: 404,
        title: 'Comment Not Found',
        detail: 'Comment not found.',
        errorCode: 'COMMENT_NOT_FOUND'
      });
    }

    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, existing.spaceId);
    emitCommentEvent('comment:updated', auth, existing.pageId, commentId, existing.linkedTask, scope, clientId);

    return c.json({
      comment: {
        ...updated[0],
        author: existing.author
      }
    });
  });

  // DELETE /api/v1/comments/:commentId (Author or Admin hard delete with DAG-locked cascade on replies & notifications)
  router.delete('/comments/:commentId', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const commentId = assertUuid(c.req.param('commentId'), 'commentId');
    const clientId = extractClientId(c);

    const outcome = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      const peekRows = await tx
        .select({
          id: comments.id,
          pageId: comments.pageId,
          authorId: comments.authorId
        })
        .from(comments)
        .where(eq(comments.id, commentId))
        .limit(1);

      const peek = peekRows[0];
      if (!peek) {
        throw new AppError({
          status: 404,
          title: 'Comment Not Found',
          detail: 'Comment not found.',
          errorCode: 'COMMENT_NOT_FOUND'
        });
      }

      // Level 6 (spaces FOR SHARE) -> Level 7/9 (linked task FOR SHARE) -> Level 10 (pages FOR SHARE)
      const { space, linkedTask } = await lockAccessiblePageWithLinkedTask(tx, {
        workspaceId: auth.workspaceId,
        pageId: peek.pageId,
        userId: auth.userId,
        role: auth.role,
        pageLockMode: 'share',
        notFoundErrorCode: 'COMMENT_NOT_FOUND',
        notFoundTitle: 'Comment Not Found',
        notFoundDetail: 'Comment not found.',
        forbiddenDetail: 'You do not have access to comments in this private space.'
      });

      if (peek.authorId !== auth.userId && auth.role !== 'admin') {
        throw new AppError({
          status: 403,
          title: 'Forbidden',
          detail: 'Only the comment author or a workspace admin can delete this comment.',
          errorCode: 'FORBIDDEN'
        });
      }

      // Level 11: Discover full comment subtree (depth-capped) and lock ORDER BY id ASC FOR UPDATE
      const subtreeRes = await tx.execute(sql`
        WITH RECURSIVE thread AS (
          SELECT id, ARRAY[id] AS path
          FROM comments
          WHERE id = ${commentId} AND page_id = ${peek.pageId}
          UNION ALL
          SELECT c.id, t.path || c.id
          FROM comments c
          INNER JOIN thread t ON c.parent_comment_id = t.id
          WHERE c.page_id = ${peek.pageId}
            AND NOT (c.id = ANY(t.path))
            AND array_length(t.path, 1) < ${MAX_COMMENT_THREAD_CTE_DEPTH}
        )
        SELECT id, MAX(array_length(path, 1))::int AS depth
        FROM thread
        GROUP BY id
      `);

      const subtreeRows = subtreeRes.rows as Array<{ id: string; depth: number }>;
      const subtreeIds = subtreeRows.map((r) => r.id).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const maxDepth = subtreeRows.reduce((acc, r) => Math.max(acc, Number(r.depth) || 1), 0);

      if (subtreeIds.length === 0) {
        throw new AppError({
          status: 404,
          title: 'Comment Not Found',
          detail: 'Comment not found.',
          errorCode: 'COMMENT_NOT_FOUND'
        });
      }

      const lockedComments = await tx
        .select({ id: comments.id, authorId: comments.authorId })
        .from(comments)
        .where(inArray(comments.id, subtreeIds))
        .orderBy(asc(comments.id))
        .for('update');

      const lockedTarget = lockedComments.find((r) => r.id === commentId);
      if (!lockedTarget) {
        throw new AppError({
          status: 404,
          title: 'Comment Not Found',
          detail: 'Comment not found.',
          errorCode: 'COMMENT_NOT_FOUND'
        });
      }
      if (lockedTarget.authorId !== auth.userId && auth.role !== 'admin') {
        throw new AppError({
          status: 403,
          title: 'Forbidden',
          detail: 'Only the comment author or a workspace admin can delete this comment.',
          errorCode: 'FORBIDDEN'
        });
      }

      const lockedSubtreeIds = lockedComments.map((r) => r.id);
      if (maxDepth < MAX_COMMENT_THREAD_CTE_DEPTH) {
        const concurrentChild = await tx
          .select({ id: comments.id })
          .from(comments)
          .where(
            and(
              eq(comments.pageId, peek.pageId),
              inArray(comments.parentCommentId, lockedSubtreeIds),
              notInArray(comments.id, lockedSubtreeIds)
            )
          )
          .limit(1);
        if (concurrentChild[0]) {
          throw new RetrySpaceLockError();
        }
      }

      // Level 14: Pre-lock cascading notifications ORDER BY id ASC FOR UPDATE before ON DELETE CASCADE
      await lockNotificationsForCascadeDelete(tx, {
        workspaceId: auth.workspaceId,
        commentIds: lockedSubtreeIds
      });

      const deleted = await tx.delete(comments).where(eq(comments.id, commentId)).returning({ id: comments.id });
      if (!deleted[0]) {
        throw new AppError({
          status: 404,
          title: 'Comment Not Found',
          detail: 'Comment not found.',
          errorCode: 'COMMENT_NOT_FOUND'
        });
      }

      return { pageId: peek.pageId, spaceId: space.id, linkedTask };
    });

    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, outcome.spaceId);
    emitCommentEvent('comment:updated', auth, outcome.pageId, commentId, outcome.linkedTask, scope, clientId);

    return c.json({ ok: true, id: commentId });
  });

  // PATCH /api/v1/comments/:commentId/resolve (TOCTOU-safe, DAG lock-ordered cascade to descendant replies)
  router.patch('/comments/:commentId/resolve', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const commentId = assertUuid(c.req.param('commentId'), 'commentId');
    const body = await parseJsonBody(c, ResolveCommentSchema);
    const clientId = extractClientId(c);
    const now = new Date();

    const outcome = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      const peekRows = await tx
        .select({
          id: comments.id,
          pageId: comments.pageId,
          authorId: comments.authorId,
          authorDisplayName: users.displayName,
          authorEmail: users.email
        })
        .from(comments)
        .innerJoin(users, eq(users.id, comments.authorId))
        .where(eq(comments.id, commentId))
        .limit(1);

      const peek = peekRows[0];
      if (!peek) {
        throw new AppError({
          status: 404,
          title: 'Comment Not Found',
          detail: 'Comment not found.',
          errorCode: 'COMMENT_NOT_FOUND'
        });
      }

      // Level 6 (spaces FOR SHARE) -> Level 7/9 (linked task FOR SHARE) -> Level 10 (pages FOR SHARE)
      const { page, space, linkedTask } = await lockAccessiblePageWithLinkedTask(tx, {
        workspaceId: auth.workspaceId,
        pageId: peek.pageId,
        userId: auth.userId,
        role: auth.role,
        pageLockMode: 'share',
        notFoundErrorCode: 'COMMENT_NOT_FOUND',
        notFoundTitle: 'Comment Not Found',
        notFoundDetail: 'Comment not found.',
        forbiddenDetail: 'You do not have access to comments in this private space.'
      });

      // Resolve target & descendants (only cascading when target is a root comment), then lock ALL affected rows in ORDER BY id ASC FOR UPDATE
      const threadIdRes = await tx.execute(sql`
        WITH RECURSIVE thread AS (
          SELECT id, parent_comment_id, ARRAY[id] AS path
          FROM comments
          WHERE id = ${commentId} AND page_id = ${peek.pageId}
          UNION ALL
          SELECT c.id, c.parent_comment_id, t.path || c.id
          FROM comments c
          INNER JOIN thread t ON c.parent_comment_id = t.id
          WHERE c.page_id = ${peek.pageId}
            AND (t.parent_comment_id IS NULL OR t.id <> ${commentId})
            AND NOT (c.id = ANY(t.path))
            AND array_length(t.path, 1) < ${MAX_COMMENT_THREAD_CTE_DEPTH}
        )
        SELECT DISTINCT id FROM thread
      `);

      const threadIds = (threadIdRes.rows as Array<{ id: string }>)
        .map((r) => r.id)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

      if (threadIds.length === 0) {
        throw new AppError({
          status: 404,
          title: 'Comment Not Found',
          detail: 'Comment not found.',
          errorCode: 'COMMENT_NOT_FOUND'
        });
      }

      // Acquire row locks in ascending ID order matching DELETE /spaces/:spaceId
      await tx
        .select({ id: comments.id })
        .from(comments)
        .where(inArray(comments.id, threadIds))
        .orderBy(asc(comments.id))
        .for('update');

      const updatedRows = await tx
        .update(comments)
        .set({ isResolved: body.isResolved, updatedAt: now })
        .where(inArray(comments.id, threadIds))
        .returning();

      const target = updatedRows.find((r) => r.id === commentId);
      if (!target) {
        throw new AppError({
          status: 404,
          title: 'Comment Not Found',
          detail: 'Comment not found.',
          errorCode: 'COMMENT_NOT_FOUND'
        });
      }

      await insertActivityLogs(tx, [
        {
          workspaceId: auth.workspaceId,
          actorUserId: auth.userId,
          entityType: 'comment',
          pageId: peek.pageId,
          databaseId: linkedTask?.databaseId ?? null,
          itemId: linkedTask?.itemId ?? null,
          action: body.isResolved ? 'comment_resolved' : 'comment_reopened',
          summary: body.isResolved
            ? `${auth.displayName} đã giải quyết bình luận trên "${truncateText(page.title, 80)}"`
            : `${auth.displayName} đã mở lại bình luận trên "${truncateText(page.title, 80)}"`,
          detailsJson: {
            commentId,
            isResolved: body.isResolved,
            affectedCount: updatedRows.length
          },
          createdAt: now
        }
      ]);

      return {
        comment: target,
        pageId: peek.pageId,
        spaceId: space.id,
        linkedTask,
        author: {
          id: peek.authorId,
          displayName: peek.authorDisplayName,
          email: peek.authorEmail
        }
      };
    });

    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, outcome.spaceId);
    emitCommentEvent('comment:updated', auth, outcome.pageId, commentId, outcome.linkedTask, scope, clientId);

    return c.json({
      comment: {
        ...outcome.comment,
        author: outcome.author
      }
    });
  });

  return router;
}
