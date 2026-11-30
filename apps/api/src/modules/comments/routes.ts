import { and, asc, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { CreateCommentSchema, ResolveCommentSchema, UpdateCommentSchema } from '@teamdesk/shared';
import { comments, databaseItems, pages, spaceMembers, spaces, users } from '../../db/schema.js';
import { AppError, assertUuid, parseJsonBody } from '../../lib/errors.js';
import { resolveSpaceBroadcastScope, type BroadcastScope } from '../../lib/realtimeBus.js';
import { getAuth, requireAuth, requireRole } from '../../middleware/auth.js';
import { extractClientId } from '../../middleware/errorHandler.js';
import type { AppDeps, AppEnv, AuthContext } from '../../types.js';
import { assertPageAccess, canAccessSpace, runDbTransactionWithSpaceRetry } from '../spaces/routes.js';

interface LinkedTaskMeta {
  itemId: string;
  databaseId: string;
}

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
      const { page } = await assertPageAccess(tx, {
        workspaceId: auth.workspaceId,
        pageId,
        userId: auth.userId,
        role: auth.role,
        forShareSpace: true
      });

      const lockedPageRows = await tx
        .select({ id: pages.id })
        .from(pages)
        .where(and(eq(pages.id, pageId), eq(pages.workspaceId, auth.workspaceId), isNull(pages.deletedAt)))
        .orderBy(asc(pages.id))
        .for('share')
        .limit(1);

      if (!lockedPageRows[0]) {
        throw new AppError({
          status: 404,
          title: 'Page Not Found',
          detail: 'Page not found.',
          errorCode: 'PAGE_NOT_FOUND'
        });
      }

      if (body.parentCommentId) {
        const parent = await tx
          .select({ id: comments.id })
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
            body: body.body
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

      const linkedRows = await tx
        .select({ itemId: databaseItems.id, databaseId: databaseItems.databaseId })
        .from(databaseItems)
        .where(and(eq(databaseItems.pageId, pageId), isNull(databaseItems.deletedAt)))
        .limit(1);

      const linkedTask: LinkedTaskMeta | null = linkedRows[0] ?? null;
      return { comment: inserted[0]!, spaceId: page.spaceId, linkedTask };
    });

    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, outcome.spaceId);
    emitCommentEvent('comment:created', auth, pageId, outcome.comment.id, outcome.linkedTask, scope, clientId);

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

  // DELETE /api/v1/comments/:commentId (Author or Admin hard delete with cascade on replies)
  router.delete('/comments/:commentId', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const commentId = assertUuid(c.req.param('commentId'), 'commentId');
    const clientId = extractClientId(c);

    const existing = await loadAccessibleComment(auth, commentId);
    if (existing.authorId !== auth.userId && auth.role !== 'admin') {
      throw new AppError({
        status: 403,
        title: 'Forbidden',
        detail: 'Only the comment author or a workspace admin can delete this comment.',
        errorCode: 'FORBIDDEN'
      });
    }

    const deleted = await deps.db.delete(comments).where(eq(comments.id, commentId)).returning({ id: comments.id });
    if (!deleted[0]) {
      throw new AppError({
        status: 404,
        title: 'Comment Not Found',
        detail: 'Comment not found.',
        errorCode: 'COMMENT_NOT_FOUND'
      });
    }

    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, existing.spaceId);
    emitCommentEvent('comment:updated', auth, existing.pageId, commentId, existing.linkedTask, scope, clientId);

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

      // Level 6 -> Level 10: lock space FOR SHARE and verify page is active & accessible inside transaction
      const { space } = await assertPageAccess(tx, {
        workspaceId: auth.workspaceId,
        pageId: peek.pageId,
        userId: auth.userId,
        role: auth.role,
        forShareSpace: true,
        notFoundErrorCode: 'COMMENT_NOT_FOUND',
        notFoundTitle: 'Comment Not Found',
        notFoundDetail: 'Comment not found.'
      });

      await tx
        .select({ id: pages.id })
        .from(pages)
        .where(and(eq(pages.id, peek.pageId), eq(pages.workspaceId, auth.workspaceId), isNull(pages.deletedAt)))
        .for('share')
        .limit(1);

      const linkedTaskRows = await tx
        .select({ itemId: databaseItems.id, databaseId: databaseItems.databaseId })
        .from(databaseItems)
        .where(and(eq(databaseItems.pageId, peek.pageId), isNull(databaseItems.deletedAt)))
        .limit(1);

      const linkedTask: LinkedTaskMeta | null = linkedTaskRows[0]
        ? { itemId: linkedTaskRows[0].itemId, databaseId: linkedTaskRows[0].databaseId }
        : null;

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
