import { and, asc, count, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  CreatePageSchema,
  CreatePageVersionSchema,
  ListActivityQuerySchema,
  ListPageVersionsQuerySchema,
  LockPageSchema,
  MovePageSchema,
  UpdatePageSchema,
  canonicalJsonStringify,
  compareFractionalKeys,
  extractPlainTextFromTipTap,
  extractUserMentionIdsFromTipTap,
  markdownToTipTapDoc,
  sanitizeTipTapDoc,
  tipTapDocToMarkdown,
  type TipTapDoc
} from '@teamdesk/shared';
import {
  activityLogs,
  comments,
  databaseItems,
  databaseProperties,
  databaseViews,
  pageVersions,
  pages,
  spaceMembers,
  spaces,
  taskDatabases,
  users
} from '../../db/schema.js';
import { AppError, assertUuid, parseJsonBody } from '../../lib/errors.js';
import {
  generateBetweenPositionWithRebalance,
  generateTailPositionWithRebalance
} from '../../lib/fractionalRebalance.js';
import { stripPageYdoc } from '../../lib/pageSerializer.js';
import { resolveSpaceBroadcastScope, type BroadcastScope } from '../../lib/realtimeBus.js';
import { getAuth, requireAuth, requireRole } from '../../middleware/auth.js';
import { extractClientId } from '../../middleware/errorHandler.js';
import type { AppDeps, AppEnv } from '../../types.js';
import {
  broadcastNotifications,
  filterSpaceAccessibleUserIds,
  formatActivityLogDto,
  formatPageVersionDetailDto,
  formatPageVersionSummaryDto,
  insertActivityLogs,
  insertNotifications,
  lockAccessiblePageWithLinkedTask,
  lockNotificationsForCascadeDelete,
  parseOptionalJsonBody,
  parseQueryWithSchema,
  truncateText
} from '../collaboration/service.js';
import { loadCustomValuesForItems } from '../databases/routes.js';
import {
  RetrySpaceLockError,
  assertPageAccess,
  assertSpaceAccess,
  canAccessSpaceFilter,
  runDbTransactionWithSpaceRetry
} from '../spaces/routes.js';

const MAX_PAGE_NESTING_DEPTH = 32;
const MAX_CYCLE_TRAVERSAL_DEPTH = 256;
const AUTO_SNAPSHOT_THROTTLE_MS = 5 * 60 * 1000;

function safeMarkdownToTipTapDoc(markdown: string): TipTapDoc {
  try {
    return sanitizeTipTapDoc(markdownToTipTapDoc(markdown));
  } catch (err) {
    if (err instanceof RangeError) {
      throw new AppError({
        status: 422,
        title: 'Markdown Too Deep',
        detail: 'Markdown nesting depth exceeds the maximum allowed limit.',
        errorCode: 'MARKDOWN_TOO_DEEP'
      });
    }
    throw err;
  }
}

export function createPagesRouter(deps: AppDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  async function assertNoParentCycle(
    tx: Pick<AppDeps['db'], 'execute'>,
    workspaceId: string,
    movingPageId: string,
    targetParentId: string | null,
    targetSpaceId: string
  ): Promise<number> {
    if (!targetParentId) return 0;
    if (targetParentId === movingPageId) {
      throw new AppError({
        status: 400,
        title: 'Cycle Detected',
        detail: 'A page cannot be moved inside itself.',
        errorCode: 'CYCLE_DETECTED'
      });
    }

    const res = await tx.execute(sql`
      WITH RECURSIVE ancestors AS (
        SELECT id, space_id, parent_page_id, deleted_at, 1 AS depth, ARRAY[id] AS path
        FROM pages
        WHERE id = ${targetParentId} AND workspace_id = ${workspaceId}
        UNION ALL
        SELECT p.id, p.space_id, p.parent_page_id, p.deleted_at, a.depth + 1, a.path || p.id
        FROM pages p
        INNER JOIN ancestors a ON p.id = a.parent_page_id
        WHERE p.workspace_id = ${workspaceId}
          AND a.depth < ${MAX_CYCLE_TRAVERSAL_DEPTH}
          AND NOT (p.id = ANY(a.path))
      )
      SELECT id, space_id, deleted_at, depth
      FROM ancestors
      ORDER BY depth ASC
    `);

    const rows = res.rows as Array<{
      id: string;
      space_id: string;
      deleted_at: string | Date | null;
      depth: number;
    }>;

    if (rows.length === 0) {
      throw new AppError({
        status: 404,
        title: 'Parent Page Not Found',
        detail: 'Target parent page does not exist in the target space or is in trash.',
        errorCode: 'PARENT_PAGE_NOT_FOUND'
      });
    }

    for (const row of rows) {
      if (row.id === movingPageId) {
        throw new AppError({
          status: 400,
          title: 'Cycle Detected',
          detail: 'Cannot move a page inside one of its own descendants.',
          errorCode: 'CYCLE_DETECTED'
        });
      }
      if (row.deleted_at || row.space_id !== targetSpaceId) {
        throw new AppError({
          status: 404,
          title: 'Parent Page Not Found',
          detail: 'Target parent page does not exist in the target space or is in trash.',
          errorCode: 'PARENT_PAGE_NOT_FOUND'
        });
      }
    }

    return rows.length;
  }

  async function getBreadcrumbs(workspaceId: string, startParentId: string | null) {
    if (!startParentId) return [];
    const res = await deps.pool.query<{ id: string; title: string; icon: string | null }>(
      `
      WITH RECURSIVE trail AS (
        SELECT id, title, icon, parent_page_id, 1 AS depth, ARRAY[id] AS path
        FROM pages
        WHERE id = $1 AND workspace_id = $2 AND deleted_at IS NULL
        UNION ALL
        SELECT p.id, p.title, p.icon, p.parent_page_id, t.depth + 1, t.path || p.id
        FROM pages p
        INNER JOIN trail t ON p.id = t.parent_page_id
        WHERE p.workspace_id = $2
          AND p.deleted_at IS NULL
          AND t.depth < 32
          AND NOT (p.id = ANY(t.path))
      )
      SELECT id, title, icon
      FROM trail
      ORDER BY depth DESC
      `,
      [startParentId, workspaceId]
    );
    return res.rows;
  }

  // POST /api/v1/pages
  router.post('/pages', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const body = await parseJsonBody(c, CreatePageSchema);
    await assertSpaceAccess(deps.db, {
      workspaceId: auth.workspaceId,
      spaceId: body.spaceId,
      userId: auth.userId,
      role: auth.role
    });

    const parentPageId = body.parentPageId ?? null;
    const contentJson =
      body.contentJson !== undefined
        ? sanitizeTipTapDoc(body.contentJson)
        : body.markdown !== undefined
          ? safeMarkdownToTipTapDoc(body.markdown)
          : { type: 'doc', content: [{ type: 'paragraph' }] };
    const plainText = extractPlainTextFromTipTap(contentJson);

    const createdOutcome = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      const treeLockKey = `page-tree:${auth.workspaceId}`;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${treeLockKey}, 0))`);

      const space = await assertSpaceAccess(tx, {
        workspaceId: auth.workspaceId,
        spaceId: body.spaceId,
        userId: auth.userId,
        role: auth.role,
        forShare: true
      });

      if (parentPageId) {
        const parentRows = await tx
          .select({
            id: pages.id,
            spaceId: pages.spaceId,
            deletedAt: pages.deletedAt,
            databaseItemId: databaseItems.id
          })
          .from(pages)
          .leftJoin(databaseItems, eq(databaseItems.pageId, pages.id))
          .where(and(eq(pages.id, parentPageId), eq(pages.workspaceId, auth.workspaceId)))
          .limit(1);

        if (!parentRows[0] || parentRows[0].deletedAt || parentRows[0].spaceId !== body.spaceId) {
          throw new AppError({
            status: 404,
            title: 'Invalid Parent Page',
            detail: 'Parent page was not found in the target space.',
            errorCode: 'PARENT_PAGE_NOT_FOUND'
          });
        }
        if (parentRows[0].databaseItemId) {
          throw new AppError({
            status: 422,
            title: 'Invalid Parent Page',
            detail: 'Cannot create a subpage under a task database item page.',
            errorCode: 'TASK_PAGE_NOT_PARENTABLE'
          });
        }

        const depthRes = await tx.execute(sql`
          WITH RECURSIVE ancestors AS (
            SELECT id, parent_page_id, 1 AS depth, ARRAY[id] AS path
            FROM pages
            WHERE id = ${parentPageId} AND workspace_id = ${auth.workspaceId} AND deleted_at IS NULL
            UNION ALL
            SELECT p.id, p.parent_page_id, a.depth + 1, a.path || p.id
            FROM pages p
            INNER JOIN ancestors a ON p.id = a.parent_page_id
            WHERE p.workspace_id = ${auth.workspaceId}
              AND p.deleted_at IS NULL
              AND a.depth < ${MAX_CYCLE_TRAVERSAL_DEPTH}
              AND NOT (p.id = ANY(a.path))
          )
          SELECT COALESCE(MAX(depth), 0)::int AS depth FROM ancestors
        `);
        const parentDepth = Number((depthRes.rows[0] as { depth?: number } | undefined)?.depth ?? 0);
        if (parentDepth >= MAX_PAGE_NESTING_DEPTH) {
          throw new AppError({
            status: 422,
            title: 'Maximum Page Depth Exceeded',
            detail: `Page nesting cannot exceed ${MAX_PAGE_NESTING_DEPTH} levels.`,
            errorCode: 'MAX_PAGE_DEPTH_EXCEEDED'
          });
        }
      }

      const parentCond = parentPageId ? eq(pages.parentPageId, parentPageId) : isNull(pages.parentPageId);
      const lastSibling = await tx
        .select({ position: pages.position })
        .from(pages)
        .where(
          and(
            eq(pages.workspaceId, auth.workspaceId),
            eq(pages.spaceId, body.spaceId),
            parentCond,
            isNull(pages.deletedAt),
            sql`NOT EXISTS (SELECT 1 FROM database_items di WHERE di.page_id = ${pages.id})`
          )
        )
        .orderBy(sql`${pages.position} COLLATE "C" DESC`)
        .limit(1);

      const position = await generateTailPositionWithRebalance({
        tx,
        table: 'pages',
        lastPosition: lastSibling[0]?.position ?? null,
        loadOrderedSiblings: () =>
          tx
            .select({ id: pages.id })
            .from(pages)
            .where(
              and(
                eq(pages.workspaceId, auth.workspaceId),
                eq(pages.spaceId, body.spaceId),
                parentCond,
                isNull(pages.deletedAt),
                sql`NOT EXISTS (SELECT 1 FROM database_items di WHERE di.page_id = ${pages.id})`
              )
            )
            .orderBy(sql`${pages.position} COLLATE "C" ASC`, asc(pages.id))
      });

      const inserted = await tx
        .insert(pages)
        .values({
          workspaceId: auth.workspaceId,
          spaceId: body.spaceId,
          parentPageId,
          title: body.title,
          icon: body.icon ?? 'file-text',
          ...(body.coverImage !== undefined ? { coverImage: body.coverImage } : {}),
          ...(body.coverPosition !== undefined ? { coverPosition: body.coverPosition } : {}),
          ...(body.fullWidth !== undefined ? { fullWidth: body.fullWidth } : {}),
          ...(body.smallText !== undefined ? { smallText: body.smallText } : {}),
          ...(body.fontFamily !== undefined ? { fontFamily: body.fontFamily } : {}),
          position,
          contentJson,
          plainText,
          createdById: auth.userId,
          updatedById: auth.userId
        })
        .returning();

      const createdPage = inserted[0]!;

      await insertActivityLogs(tx, [
        {
          workspaceId: auth.workspaceId,
          actorUserId: auth.userId,
          entityType: 'page',
          pageId: createdPage.id,
          action: 'page_created',
          summary: `${auth.displayName} đã tạo trang "${truncateText(createdPage.title, 100)}"`,
          detailsJson: {
            title: createdPage.title,
            spaceId: createdPage.spaceId,
            parentPageId: createdPage.parentPageId
          }
        }
      ]);

      const mentionedIds = extractUserMentionIdsFromTipTap(contentJson);
      const accessibleMentionIds = await filterSpaceAccessibleUserIds(tx, {
        workspaceId: auth.workspaceId,
        spaceId: space.id,
        isPrivate: space.isPrivate,
        candidateUserIds: mentionedIds,
        excludeUserId: auth.userId
      });
      const createdNotifications = await insertNotifications(
        tx,
        accessibleMentionIds.map((recipientUserId) => ({
          workspaceId: auth.workspaceId,
          recipientUserId,
          actorUserId: auth.userId,
          type: 'mention' as const,
          title: `${auth.displayName} đã nhắc đến bạn trong trang "${truncateText(createdPage.title, 180)}"`,
          body: truncateText(plainText || createdPage.title, 200),
          pageId: createdPage.id,
          dedupeKey: `mention:page:${createdPage.id}:v${createdPage.rowVersion}`
        }))
      );

      return { page: createdPage, createdNotifications };
    });

    const page = createdOutcome.page;
    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, page.spaceId);
    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'tree:changed',
        workspaceId: auth.workspaceId,
        spaceId: page.spaceId
      },
      scope
    );
    broadcastNotifications(deps.realtime, createdOutcome.createdNotifications);

    return c.json({ page: stripPageYdoc(page) }, 201);
  });

  // GET /api/v1/trash
  router.get('/trash', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const accessFilter = canAccessSpaceFilter(auth.userId, auth.role);

    const [rows, dbRows] = await Promise.all([
      deps.db
        .select({
          id: pages.id,
          spaceId: pages.spaceId,
          title: pages.title,
          icon: pages.icon,
          deletedAt: pages.deletedAt,
          updatedAt: pages.updatedAt,
          databaseItemId: databaseItems.id,
          databaseId: databaseItems.databaseId
        })
        .from(pages)
        .innerJoin(spaces, eq(spaces.id, pages.spaceId))
        .leftJoin(databaseItems, eq(databaseItems.pageId, pages.id))
        .where(
          accessFilter
            ? and(eq(pages.workspaceId, auth.workspaceId), isNotNull(pages.deletedAt), accessFilter)
            : and(eq(pages.workspaceId, auth.workspaceId), isNotNull(pages.deletedAt))
        )
        .orderBy(desc(pages.deletedAt))
        .limit(100),
      deps.db
        .select({
          id: taskDatabases.id,
          spaceId: taskDatabases.spaceId,
          hostPageId: taskDatabases.hostPageId,
          name: taskDatabases.name,
          icon: taskDatabases.icon,
          description: taskDatabases.description,
          deletedAt: taskDatabases.deletedAt,
          updatedAt: taskDatabases.updatedAt
        })
        .from(taskDatabases)
        .innerJoin(spaces, eq(spaces.id, taskDatabases.spaceId))
        .where(
          accessFilter
            ? and(eq(taskDatabases.workspaceId, auth.workspaceId), isNotNull(taskDatabases.deletedAt), accessFilter)
            : and(eq(taskDatabases.workspaceId, auth.workspaceId), isNotNull(taskDatabases.deletedAt))
        )
        .orderBy(desc(taskDatabases.deletedAt))
        .limit(100)
    ]);

    return c.json({ items: rows, databases: dbRows });
  });

  // DELETE /api/v1/trash (Admin only — empty trash optionally scoped to a space)
  router.delete('/trash', requireAuth(deps), requireRole('admin'), async (c) => {
    const auth = getAuth(c);
    const spaceIdParam = c.req.query('spaceId')?.trim();
    if (spaceIdParam) {
      assertUuid(spaceIdParam, 'spaceId');
      await assertSpaceAccess(deps.db, {
        workspaceId: auth.workspaceId,
        spaceId: spaceIdParam,
        userId: auth.userId,
        role: auth.role
      });
    }

    const result = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`page-tree:${auth.workspaceId}`}, 0))`);

      const pageConditions = [
        eq(pages.workspaceId, auth.workspaceId),
        isNotNull(pages.deletedAt),
        eq(pages.isLocked, false)
      ];
      if (spaceIdParam) {
        pageConditions.push(eq(pages.spaceId, spaceIdParam));
      }

      const candidatePages = await tx
        .select({ id: pages.id, spaceId: pages.spaceId })
        .from(pages)
        .where(and(...pageConditions));

      const dbConditions = [
        eq(taskDatabases.workspaceId, auth.workspaceId),
        isNotNull(taskDatabases.deletedAt),
        sql`NOT EXISTS (
          SELECT 1 FROM database_items di
          INNER JOIN pages p ON p.id = di.page_id
          WHERE di.database_id = ${taskDatabases.id} AND p.is_locked = true
        )`
      ];
      if (spaceIdParam) {
        dbConditions.push(eq(taskDatabases.spaceId, spaceIdParam));
      }

      const candidateDbs = await tx
        .select({ id: taskDatabases.id, spaceId: taskDatabases.spaceId })
        .from(taskDatabases)
        .where(and(...dbConditions));

      const candidatePageIds = candidatePages.map((p) => p.id);
      const candidateDbIds = candidateDbs.map((d) => d.id);

      const hostedOnTrashedDbs =
        candidatePageIds.length > 0
          ? await tx
              .select({ id: taskDatabases.id, spaceId: taskDatabases.spaceId })
              .from(taskDatabases)
              .where(
                and(
                  eq(taskDatabases.workspaceId, auth.workspaceId),
                  inArray(taskDatabases.hostPageId, candidatePageIds)
                )
              )
          : [];

      const itemDiscoveryFilter =
        candidatePageIds.length > 0 && candidateDbIds.length > 0
          ? or(inArray(databaseItems.pageId, candidatePageIds), inArray(databaseItems.databaseId, candidateDbIds))
          : candidatePageIds.length > 0
            ? inArray(databaseItems.pageId, candidatePageIds)
            : candidateDbIds.length > 0
              ? inArray(databaseItems.databaseId, candidateDbIds)
              : null;

      const linkedItemsMeta = itemDiscoveryFilter
        ? await tx
            .select({
              id: databaseItems.id,
              databaseId: databaseItems.databaseId,
              pageId: databaseItems.pageId,
              spaceId: taskDatabases.spaceId
            })
            .from(databaseItems)
            .innerJoin(taskDatabases, eq(taskDatabases.id, databaseItems.databaseId))
            .where(and(eq(taskDatabases.workspaceId, auth.workspaceId), itemDiscoveryFilter))
        : [];

      const childPages =
        candidatePageIds.length > 0
          ? await tx
              .select({ id: pages.id })
              .from(pages)
              .where(and(eq(pages.workspaceId, auth.workspaceId), inArray(pages.parentPageId, candidatePageIds)))
          : [];

      // Level 6: Lock spaces ORDER BY id ASC FOR SHARE
      const spaceIds = [
        ...new Set([
          ...(spaceIdParam ? [spaceIdParam] : []),
          ...candidatePages.map((p) => p.spaceId),
          ...candidateDbs.map((d) => d.spaceId),
          ...hostedOnTrashedDbs.map((d) => d.spaceId),
          ...linkedItemsMeta.map((i) => i.spaceId)
        ])
      ].sort();

      const lockedSpaces =
        spaceIds.length > 0
          ? await tx
              .select({ id: spaces.id, isPrivate: spaces.isPrivate })
              .from(spaces)
              .where(and(inArray(spaces.id, spaceIds), eq(spaces.workspaceId, auth.workspaceId)))
              .orderBy(asc(spaces.id))
              .for('share')
          : [];

      if (spaceIdParam) {
        const targetSpace = lockedSpaces.find((s) => s.id === spaceIdParam);
        if (!targetSpace) {
          throw new AppError({
            status: 404,
            title: 'Space Not Found',
            detail: 'Space does not exist in your workspace.',
            errorCode: 'SPACE_NOT_FOUND'
          });
        }
        if (targetSpace.isPrivate && auth.role !== 'admin') {
          const membership = await tx
            .select({ userId: spaceMembers.userId })
            .from(spaceMembers)
            .where(and(eq(spaceMembers.spaceId, targetSpace.id), eq(spaceMembers.userId, auth.userId)))
            .limit(1);
          if (!membership[0]) {
            throw new AppError({
              status: 403,
              title: 'Private Space Access Denied',
              detail: 'You do not have access to this private space.',
              errorCode: 'SPACE_FORBIDDEN'
            });
          }
        }
      }

      // Level 7: Lock task_databases ORDER BY id ASC FOR UPDATE
      const expectedDbSpace = new Map<string, string>();
      for (const d of candidateDbs) expectedDbSpace.set(d.id, d.spaceId);
      for (const d of hostedOnTrashedDbs) expectedDbSpace.set(d.id, d.spaceId);
      for (const i of linkedItemsMeta) expectedDbSpace.set(i.databaseId, i.spaceId);

      const allDbIds = [...expectedDbSpace.keys()].sort();
      let lockedDbs: Array<{ id: string; spaceId: string; deletedAt: Date | null }> = [];
      if (allDbIds.length > 0) {
        lockedDbs = await tx
          .select({ id: taskDatabases.id, spaceId: taskDatabases.spaceId, deletedAt: taskDatabases.deletedAt })
          .from(taskDatabases)
          .where(and(inArray(taskDatabases.id, allDbIds), eq(taskDatabases.workspaceId, auth.workspaceId)))
          .orderBy(asc(taskDatabases.id))
          .for('update');
        for (const d of lockedDbs) {
          if (expectedDbSpace.get(d.id) !== d.spaceId) {
            throw new RetrySpaceLockError();
          }
        }
      }

      // Level 8: Lock database_properties and database_views ORDER BY id ASC FOR UPDATE before cascading DB delete
      if (candidateDbIds.length > 0) {
        const sortedCandidateDbIds = [...new Set(candidateDbIds)].sort();
        await tx
          .select({ id: databaseProperties.id })
          .from(databaseProperties)
          .where(inArray(databaseProperties.databaseId, sortedCandidateDbIds))
          .orderBy(asc(databaseProperties.id))
          .for('update');

        await tx
          .select({ id: databaseViews.id })
          .from(databaseViews)
          .where(inArray(databaseViews.databaseId, sortedCandidateDbIds))
          .orderBy(asc(databaseViews.id))
          .for('update');
      }

      // Level 9: Lock database_items ORDER BY id ASC FOR UPDATE
      const lockedItems = itemDiscoveryFilter
        ? await tx
            .select({ id: databaseItems.id, databaseId: databaseItems.databaseId, pageId: databaseItems.pageId })
            .from(databaseItems)
            .where(itemDiscoveryFilter)
            .orderBy(asc(databaseItems.id))
            .for('update')
        : [];

      const candidatePageSet = new Set(candidatePageIds);
      const itemSpaceMap = new Map(linkedItemsMeta.map((i) => [i.id, i.spaceId]));
      const linkedItems = lockedItems
        .filter((i) => candidatePageSet.has(i.pageId))
        .map((i) => ({ id: i.id, databaseId: i.databaseId, pageId: i.pageId, spaceId: itemSpaceMap.get(i.id) }));

      // Level 10: Lock pages ORDER BY id ASC FOR UPDATE
      const expectedPageSpace = new Map(candidatePages.map((p) => [p.id, p.spaceId]));
      const allPageIds = [
        ...new Set([...candidatePageIds, ...childPages.map((p) => p.id), ...lockedItems.map((i) => i.pageId)])
      ].sort();

      const lockedPages =
        allPageIds.length > 0
          ? await tx
              .select({
                id: pages.id,
                spaceId: pages.spaceId,
                deletedAt: pages.deletedAt,
                isLocked: pages.isLocked
              })
              .from(pages)
              .where(and(inArray(pages.id, allPageIds), eq(pages.workspaceId, auth.workspaceId)))
              .orderBy(asc(pages.id))
              .for('update')
          : [];

      for (const p of lockedPages) {
        const exp = expectedPageSpace.get(p.id);
        if (exp !== undefined && exp !== p.spaceId) {
          throw new RetrySpaceLockError();
        }
      }

      const verifiedPageIds = lockedPages
        .filter((p) => candidatePageSet.has(p.id) && p.deletedAt !== null && !p.isLocked)
        .map((p) => p.id);
      const verifiedPageIdSet = new Set(verifiedPageIds);

      const candidateDbSet = new Set(candidateDbIds);
      const lockedPageById = new Map(lockedPages.map((p) => [p.id, p]));
      const dbsWithLockedPage = new Set<string>();
      for (const item of lockedItems) {
        if (lockedPageById.get(item.pageId)?.isLocked) {
          dbsWithLockedPage.add(item.databaseId);
        }
      }
      const verifiedDbIds = lockedDbs
        .filter((d) => candidateDbSet.has(d.id) && d.deletedAt !== null && !dbsWithLockedPage.has(d.id))
        .map((d) => d.id);
      const verifiedDbIdSet = new Set(verifiedDbIds);
      const verifiedItemIds = lockedItems
        .filter((i) => verifiedPageIdSet.has(i.pageId) || verifiedDbIdSet.has(i.databaseId))
        .map((i) => i.id);

      // Level 11: Lock comments ORDER BY id ASC FOR UPDATE before cascading page delete
      let lockedCommentIds: string[] = [];
      if (verifiedPageIds.length > 0) {
        const lockedComments = await tx
          .select({ id: comments.id })
          .from(comments)
          .where(inArray(comments.pageId, verifiedPageIds))
          .orderBy(asc(comments.id))
          .for('update');
        lockedCommentIds = lockedComments.map((c) => c.id);
      }

      // Level 14: Pre-lock cascading notifications ORDER BY id ASC FOR UPDATE before ON DELETE CASCADE
      await lockNotificationsForCascadeDelete(tx, {
        workspaceId: auth.workspaceId,
        pageIds: verifiedPageIds,
        databaseIds: verifiedDbIds,
        itemIds: verifiedItemIds,
        commentIds: lockedCommentIds
      });

      const affectedSpaces = new Set<string>(
        lockedPages.filter((p) => candidatePageSet.has(p.id) && p.deletedAt !== null && !p.isLocked).map((p) => p.spaceId)
      );

      if (verifiedPageIds.length > 0) {
        await tx
          .delete(pages)
          .where(
            and(
              inArray(pages.id, verifiedPageIds),
              eq(pages.workspaceId, auth.workspaceId),
              isNotNull(pages.deletedAt)
            )
          );
      }

      const deletedDbs =
        verifiedDbIds.length > 0
          ? await tx
              .delete(taskDatabases)
              .where(
                and(
                  inArray(taskDatabases.id, verifiedDbIds),
                  eq(taskDatabases.workspaceId, auth.workspaceId),
                  isNotNull(taskDatabases.deletedAt)
                )
              )
              .returning({ spaceId: taskDatabases.spaceId })
          : [];

      for (const dbRow of deletedDbs) {
        affectedSpaces.add(dbRow.spaceId);
      }

      return {
        deletedCount: verifiedPageIds.length + deletedDbs.length,
        affectedSpaceIds: [...affectedSpaces],
        deletedItems: linkedItems.filter((i) => verifiedPageIdSet.has(i.pageId)),
        deletedPageIds: verifiedPageIds
      };
    });

    if (result.deletedPageIds.length > 0) {
      deps.realtime.evictYjsPages?.(result.deletedPageIds);
    }

    const clientId = extractClientId(c);
    const scopeCache = new Map<string, BroadcastScope>();
    const getScope = async (spaceId: string): Promise<BroadcastScope> => {
      let cached = scopeCache.get(spaceId);
      if (!cached) {
        cached = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, spaceId);
        scopeCache.set(spaceId, cached);
      }
      return cached;
    };

    for (const spaceId of result.affectedSpaceIds) {
      const scope = await getScope(spaceId);
      deps.realtime.broadcastWorkspace(
        auth.workspaceId,
        {
          type: 'tree:changed',
          workspaceId: auth.workspaceId,
          spaceId
        },
        scope
      );
    }
    for (const item of result.deletedItems) {
      const scope = item.spaceId ? await getScope(item.spaceId) : undefined;
      deps.realtime.broadcastWorkspace(
        auth.workspaceId,
        {
          type: 'item:deleted',
          workspaceId: auth.workspaceId,
          databaseId: item.databaseId,
          itemId: item.id,
          actorId: auth.userId,
          source: 'user',
          clientId
        },
        scope
      );
    }

    return c.json({ ok: true, deletedCount: result.deletedCount });
  });

  // GET /api/v1/pages/:pageId
  router.get('/pages/:pageId', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const pageId = assertUuid(c.req.param('pageId'), 'pageId');

    const { page } = await assertPageAccess(deps.db, {
      workspaceId: auth.workspaceId,
      pageId,
      userId: auth.userId,
      role: auth.role
    });

    const [breadcrumbs, linkedItem, children, hostedDatabases] = await Promise.all([
      getBreadcrumbs(auth.workspaceId, page.parentPageId),
      deps.db
        .select({
          id: databaseItems.id,
          databaseId: databaseItems.databaseId,
          statusKey: databaseItems.statusKey,
          priorityKey: databaseItems.priorityKey,
          assigneeId: databaseItems.assigneeId,
          startDate: databaseItems.startDate,
          dueDate: databaseItems.dueDate,
          rowVersion: databaseItems.rowVersion
        })
        .from(databaseItems)
        .where(and(eq(databaseItems.pageId, page.id), isNull(databaseItems.deletedAt)))
        .limit(1),
      deps.db
        .select({ id: pages.id, title: pages.title, icon: pages.icon, position: pages.position })
        .from(pages)
        .leftJoin(databaseItems, eq(databaseItems.pageId, pages.id))
        .where(
          and(
            eq(pages.workspaceId, auth.workspaceId),
            eq(pages.parentPageId, page.id),
            isNull(pages.deletedAt),
            isNull(databaseItems.id)
          )
        )
        .orderBy(sql`${pages.position} COLLATE "C" ASC`),
      deps.db
        .select({
          id: taskDatabases.id,
          workspaceId: taskDatabases.workspaceId,
          spaceId: taskDatabases.spaceId,
          hostPageId: taskDatabases.hostPageId,
          name: taskDatabases.name,
          icon: taskDatabases.icon,
          description: taskDatabases.description,
          position: taskDatabases.position
        })
        .from(taskDatabases)
        .where(
          and(
            eq(taskDatabases.workspaceId, auth.workspaceId),
            eq(taskDatabases.hostPageId, page.id),
            isNull(taskDatabases.deletedAt)
          )
        )
        .orderBy(sql`${taskDatabases.position} COLLATE "C" ASC`)
    ]);

    const linked = linkedItem[0] ?? null;
    let databaseItem:
      | (Omit<NonNullable<typeof linked>, 'startDate'> & {
          startDate: string | null;
          customValues: Record<string, unknown>;
        })
      | null = null;
    let dbProps: Array<typeof databaseProperties.$inferSelect> = [];

    if (linked) {
      const [customMap, loadedProps] = await Promise.all([
        loadCustomValuesForItems(deps.db, [linked.id]),
        deps.db
          .select()
          .from(databaseProperties)
          .where(eq(databaseProperties.databaseId, linked.databaseId))
          .orderBy(sql`${databaseProperties.position} COLLATE "C" ASC`)
      ]);
      databaseItem = {
        ...linked,
        startDate: linked.startDate ? linked.startDate.toISOString() : null,
        customValues: customMap.get(linked.id) ?? {}
      };
      dbProps = loadedProps;
    }

    return c.json({
      page: stripPageYdoc(page),
      breadcrumbs,
      children,
      databaseItem,
      databaseProperties: dbProps,
      hostedDatabases
    });
  });

  // POST /api/v1/pages/:pageId/duplicate
  router.post('/pages/:pageId/duplicate', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const pageId = assertUuid(c.req.param('pageId'), 'pageId');

    const duplicated = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`page-tree:${auth.workspaceId}`}, 0))`);

      const { page: source } = await assertPageAccess(tx, {
        workspaceId: auth.workspaceId,
        pageId,
        userId: auth.userId,
        role: auth.role,
        forShareSpace: true
      });

      const linkedItem = await tx
        .select({ id: databaseItems.id })
        .from(databaseItems)
        .where(eq(databaseItems.pageId, source.id))
        .limit(1);

      const isTaskPage = Boolean(linkedItem[0]);
      const targetParentId = isTaskPage ? null : source.parentPageId;
      const parentCond = targetParentId ? eq(pages.parentPageId, targetParentId) : isNull(pages.parentPageId);

      let position: string;
      if (isTaskPage) {
        const tail = await tx
          .select({ position: pages.position })
          .from(pages)
          .where(
            and(
              eq(pages.workspaceId, auth.workspaceId),
              eq(pages.spaceId, source.spaceId),
              parentCond,
              isNull(pages.deletedAt),
              sql`NOT EXISTS (SELECT 1 FROM database_items di WHERE di.page_id = ${pages.id})`
            )
          )
          .orderBy(sql`${pages.position} COLLATE "C" DESC`)
          .limit(1);
        position = await generateTailPositionWithRebalance({
          tx,
          table: 'pages',
          lastPosition: tail[0]?.position ?? null,
          loadOrderedSiblings: () =>
            tx
              .select({ id: pages.id })
              .from(pages)
              .where(
                and(
                  eq(pages.workspaceId, auth.workspaceId),
                  eq(pages.spaceId, source.spaceId),
                  parentCond,
                  isNull(pages.deletedAt),
                  sql`NOT EXISTS (SELECT 1 FROM database_items di WHERE di.page_id = ${pages.id})`
                )
              )
              .orderBy(sql`${pages.position} COLLATE "C" ASC`, asc(pages.id))
        });
      } else {
        const nextSibling = await tx
          .select({ position: pages.position })
          .from(pages)
          .where(
            and(
              eq(pages.workspaceId, auth.workspaceId),
              eq(pages.spaceId, source.spaceId),
              parentCond,
              isNull(pages.deletedAt),
              sql`${pages.id} <> ${source.id}`,
              sql`${pages.position} COLLATE "C" > ${source.position}`,
              sql`NOT EXISTS (SELECT 1 FROM database_items di WHERE di.page_id = ${pages.id})`
            )
          )
          .orderBy(sql`${pages.position} COLLATE "C" ASC`)
          .limit(1);
        position = await generateBetweenPositionWithRebalance({
          tx,
          table: 'pages',
          lowerPos: source.position,
          upperPos: nextSibling[0]?.position ?? null,
          beforeId: source.id,
          loadOrderedSiblings: () =>
            tx
              .select({ id: pages.id })
              .from(pages)
              .where(
                and(
                  eq(pages.workspaceId, auth.workspaceId),
                  eq(pages.spaceId, source.spaceId),
                  parentCond,
                  isNull(pages.deletedAt),
                  sql`NOT EXISTS (SELECT 1 FROM database_items di WHERE di.page_id = ${pages.id})`
                )
              )
              .orderBy(sql`${pages.position} COLLATE "C" ASC`, asc(pages.id))
        });
      }

      const sanitized = sanitizeTipTapDoc(source.contentJson);
      const plainText = extractPlainTextFromTipTap(sanitized);
      let truncatedTitle = '';
      for (const ch of source.title) {
        if (truncatedTitle.length + ch.length > 193) break;
        truncatedTitle += ch;
      }
      const nextTitle = `${truncatedTitle} (Copy)`;

      const inserted = await tx
        .insert(pages)
        .values({
          workspaceId: auth.workspaceId,
          spaceId: source.spaceId,
          parentPageId: targetParentId,
          title: nextTitle,
          icon: source.icon,
          coverImage: source.coverImage,
          coverPosition: source.coverPosition,
          fullWidth: source.fullWidth,
          smallText: source.smallText,
          fontFamily: source.fontFamily,
          position,
          contentJson: sanitized,
          plainText,
          isLocked: false,
          createdById: auth.userId,
          updatedById: auth.userId
        })
        .returning();

      const duplicatedPage = inserted[0]!;
      await insertActivityLogs(tx, [
        {
          workspaceId: auth.workspaceId,
          actorUserId: auth.userId,
          entityType: 'page',
          pageId: duplicatedPage.id,
          action: 'page_created',
          summary: `${auth.displayName} đã nhân bản trang "${truncateText(source.title, 80)}"`,
          detailsJson: {
            duplicatedFromPageId: source.id,
            title: duplicatedPage.title
          }
        }
      ]);

      return duplicatedPage;
    });

    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, duplicated.spaceId);
    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'tree:changed',
        workspaceId: auth.workspaceId,
        spaceId: duplicated.spaceId
      },
      scope
    );

    return c.json({ page: stripPageYdoc(duplicated) }, 201);
  });

  // PATCH /api/v1/pages/:pageId (Atomic Optimistic Concurrency + Lock Check + Yjs Snapshot Coexistence + Auto Snapshot + Mention Diff + Activity)
  router.patch('/pages/:pageId', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const pageId = assertUuid(c.req.param('pageId'), 'pageId');
    const body = await parseJsonBody(c, UpdatePageSchema);
    const clientId = extractClientId(c);

    const sanitizedContent = body.contentJson !== undefined ? sanitizeTipTapDoc(body.contentJson) : undefined;
    const plainText = sanitizedContent !== undefined ? extractPlainTextFromTipTap(sanitizedContent) : undefined;
    const isYjsSnapshot = body.yjsSnapshot === true;
    const shouldResetYjs = !isYjsSnapshot && sanitizedContent !== undefined;
    const now = new Date();

    const resetGuard = shouldResetYjs ? deps.realtime.beginYjsReset?.(pageId) : undefined;
    let outcome: {
      page: typeof pages.$inferSelect;
      skippedNoOp: boolean;
      linkedTask: { itemId: string; databaseId: string } | null;
      createdNotifications: Awaited<ReturnType<typeof insertNotifications>>;
    };

    try {
      outcome = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
        // Level 6 (spaces FOR SHARE) -> Level 7 (task_databases FOR SHARE) -> Level 9 (database_items FOR SHARE) -> Level 10 (pages FOR UPDATE)
        const { page: beforePage, space, linkedTask } = await lockAccessiblePageWithLinkedTask(tx, {
          workspaceId: auth.workspaceId,
          pageId,
          userId: auth.userId,
          role: auth.role,
          pageLockMode: 'update'
        });

        // Preserve exact error precedence: 404 -> 403 SPACE_FORBIDDEN -> 403 PAGE_LOCKED -> 409 VERSION_CONFLICT
        if (beforePage.isLocked) {
          throw new AppError({
            status: 403,
            title: 'Page Locked',
            detail: 'This page is locked for editing. Unlock it before saving changes.',
            errorCode: 'PAGE_LOCKED'
          });
        }

        if (isYjsSnapshot) {
          const activeYjs =
            deps.realtime.isActiveYjsEditor?.(pageId, auth.userId, auth.workspaceId, body.yjsEpoch!) ?? false;
          if (!activeYjs) {
            throw new AppError({
              status: 409,
              title: 'Version Conflict',
              detail: 'Active synced Yjs session at current epoch is required for snapshot persistence.',
              errorCode: 'VERSION_CONFLICT',
              meta: { currentRowVersion: beforePage.rowVersion }
            });
          }

          const contentChanged =
            canonicalJsonStringify(sanitizedContent!, 128) !==
            canonicalJsonStringify(sanitizeTipTapDoc(beforePage.contentJson), 128);
          if (!contentChanged) {
            return {
              page: beforePage,
              skippedNoOp: true,
              linkedTask,
              createdNotifications: []
            };
          }
        } else if (beforePage.rowVersion !== body.rowVersion) {
          throw new AppError({
            status: 409,
            title: 'Version Conflict',
            detail: `Page was modified concurrently (expected v${body.rowVersion}, current v${beforePage.rowVersion}).`,
            errorCode: 'VERSION_CONFLICT',
            meta: { currentRowVersion: beforePage.rowVersion }
          });
        }

        const updateSet: Record<string, unknown> = {
          rowVersion: sql`${pages.rowVersion} + 1`,
          updatedById: auth.userId,
          updatedAt: now
        };
        if (body.title !== undefined) updateSet.title = body.title;
        if (body.icon !== undefined) updateSet.icon = body.icon;
        if (body.coverImage !== undefined) updateSet.coverImage = body.coverImage;
        if (body.coverPosition !== undefined) updateSet.coverPosition = body.coverPosition;
        if (body.fullWidth !== undefined) updateSet.fullWidth = body.fullWidth;
        if (body.smallText !== undefined) updateSet.smallText = body.smallText;
        if (body.fontFamily !== undefined) updateSet.fontFamily = body.fontFamily;
        if (sanitizedContent !== undefined) {
          updateSet.contentJson = sanitizedContent;
          updateSet.plainText = plainText;
          if (!isYjsSnapshot) {
            updateSet.ydoc = null;
          }
        }

        const whereConditions = [
          eq(pages.id, pageId),
          eq(pages.workspaceId, auth.workspaceId),
          eq(pages.isLocked, false),
          isNull(pages.deletedAt)
        ];
        if (!isYjsSnapshot) {
          whereConditions.push(eq(pages.rowVersion, body.rowVersion));
        }

        const updated = await tx
          .update(pages)
          .set(updateSet)
          .where(and(...whereConditions))
          .returning();

        const updatedPage = updated[0];
        if (!updatedPage) {
          throw new AppError({
            status: 409,
            title: 'Version Conflict',
            detail: 'Page was modified concurrently. Please reload and try again.',
            errorCode: 'VERSION_CONFLICT',
            meta: { currentRowVersion: beforePage.rowVersion }
          });
        }

        // Compute diffs for auto-snapshot & activity log (canonical key-order comparison immune to PG jsonb key sorting).
        // sanitizeTipTapDoc max canonical JSON depth is 2 * 32 + 4 = 68; maxDepth=128 guarantees zero RangeError on valid or legacy DB docs.
        const titleChanged = body.title !== undefined && body.title !== beforePage.title;
        const contentChanged =
          sanitizedContent !== undefined &&
          canonicalJsonStringify(sanitizedContent, 128) !==
            canonicalJsonStringify(sanitizeTipTapDoc(beforePage.contentJson), 128);

        const changedFields: string[] = [];
        const changes: Record<string, { from: unknown; to: unknown }> = {};
        const recordScalarChange = (field: string, fromVal: unknown, toVal: unknown) => {
          if (fromVal !== toVal) {
            changedFields.push(field);
            changes[field] = { from: fromVal, to: toVal };
          }
        };

        if (body.title !== undefined) recordScalarChange('title', beforePage.title, updatedPage.title);
        if (body.icon !== undefined) recordScalarChange('icon', beforePage.icon, updatedPage.icon);
        if (body.coverImage !== undefined) recordScalarChange('coverImage', beforePage.coverImage, updatedPage.coverImage);
        if (body.coverPosition !== undefined) {
          recordScalarChange('coverPosition', beforePage.coverPosition, updatedPage.coverPosition);
        }
        if (body.fullWidth !== undefined) recordScalarChange('fullWidth', beforePage.fullWidth, updatedPage.fullWidth);
        if (body.smallText !== undefined) recordScalarChange('smallText', beforePage.smallText, updatedPage.smallText);
        if (body.fontFamily !== undefined) recordScalarChange('fontFamily', beforePage.fontFamily, updatedPage.fontFamily);
        if (contentChanged) {
          changedFields.push('content');
        }

        // Level 12: Throttled 'auto' snapshot under Level 10 pages FOR UPDATE lock
        if (titleChanged || contentChanged) {
          const latestRows = await tx
            .select({
              versionNumber: pageVersions.versionNumber,
              createdAt: pageVersions.createdAt
            })
            .from(pageVersions)
            .where(and(eq(pageVersions.pageId, pageId), eq(pageVersions.workspaceId, auth.workspaceId)))
            .orderBy(desc(pageVersions.versionNumber))
            .limit(1);

          const latest = latestRows[0];
          const shouldSnapshot = !latest || now.getTime() - latest.createdAt.getTime() >= AUTO_SNAPSHOT_THROTTLE_MS;
          if (shouldSnapshot) {
            await tx.insert(pageVersions).values({
              workspaceId: auth.workspaceId,
              pageId: updatedPage.id,
              versionNumber: (latest?.versionNumber ?? 0) + 1,
              title: updatedPage.title,
              contentJson: updatedPage.contentJson,
              contentMarkdown: tipTapDocToMarkdown(updatedPage.contentJson as TipTapDoc),
              snapshotReason: 'auto',
              createdById: auth.userId,
              createdAt: now
            });
          }
        }

        // Level 13: Record page_updated activity only when at least one field changed (no raw contentJson dump)
        if (changedFields.length > 0) {
          await insertActivityLogs(tx, [
            {
              workspaceId: auth.workspaceId,
              actorUserId: auth.userId,
              entityType: 'page',
              pageId: updatedPage.id,
              databaseId: linkedTask?.databaseId ?? null,
              itemId: linkedTask?.itemId ?? null,
              action: 'page_updated',
              summary: `${auth.displayName} đã cập nhật trang "${truncateText(updatedPage.title, 90)}"`,
              detailsJson: {
                fields: changedFields,
                changes,
                ...(contentChanged ? { contentChanged: true } : {})
              },
              createdAt: now
            }
          ]);
        }

        // Level 14: Diff TipTap user @mentions and notify newly added space-accessible members
        let createdNotifications: Awaited<ReturnType<typeof insertNotifications>> = [];
        if (sanitizedContent !== undefined) {
          const beforeMentionIds = new Set(extractUserMentionIdsFromTipTap(beforePage.contentJson));
          const afterMentionIds = extractUserMentionIdsFromTipTap(sanitizedContent);
          const newlyAddedIds = afterMentionIds.filter((id) => !beforeMentionIds.has(id) && id !== auth.userId);
          if (newlyAddedIds.length > 0) {
            const accessibleIds = await filterSpaceAccessibleUserIds(tx, {
              workspaceId: auth.workspaceId,
              spaceId: space.id,
              isPrivate: space.isPrivate,
              candidateUserIds: newlyAddedIds,
              excludeUserId: auth.userId
            });
            createdNotifications = await insertNotifications(
              tx,
              accessibleIds.map((recipientUserId) => ({
                workspaceId: auth.workspaceId,
                recipientUserId,
                actorUserId: auth.userId,
                type: 'mention' as const,
                title: `${auth.displayName} đã nhắc đến bạn trong trang "${truncateText(updatedPage.title, 180)}"`,
                body: truncateText(updatedPage.plainText || updatedPage.title, 200),
                pageId: updatedPage.id,
                databaseId: linkedTask?.databaseId ?? null,
                itemId: linkedTask?.itemId ?? null,
                dedupeKey: `mention:page:${updatedPage.id}:v${updatedPage.rowVersion}`,
                createdAt: now
              }))
            );
          }
        }

        return { page: updatedPage, skippedNoOp: false, linkedTask, createdNotifications };
      });
    } catch (err) {
      resetGuard?.abort();
      throw err;
    }

    const page = outcome.page;
    if (outcome.skippedNoOp) {
      resetGuard?.abort();
      return c.json({ page: stripPageYdoc(page) });
    }

    let scope: Awaited<ReturnType<typeof resolveSpaceBroadcastScope>>;
    try {
      scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, page.spaceId);
      if (resetGuard) {
        await resetGuard.commit({
          workspaceId: auth.workspaceId,
          rowVersion: page.rowVersion,
          reason: 'rest_update',
          actorId: auth.userId,
          scope
        });
      }
    } finally {
      resetGuard?.abort();
    }
    deps.realtime.broadcastPage(
      page.id,
      {
        type: 'page:updated',
        workspaceId: auth.workspaceId,
        pageId: page.id,
        rowVersion: page.rowVersion,
        actorId: auth.userId,
        source: 'user',
        clientId
      },
      scope
    );
    if (body.title !== undefined || body.icon !== undefined) {
      deps.realtime.broadcastWorkspace(
        auth.workspaceId,
        {
          type: 'tree:changed',
          workspaceId: auth.workspaceId,
          spaceId: page.spaceId
        },
        scope
      );

      if (outcome.linkedTask) {
        deps.realtime.broadcastWorkspace(
          auth.workspaceId,
          {
            type: 'item:upserted',
            workspaceId: auth.workspaceId,
            databaseId: outcome.linkedTask.databaseId,
            itemId: outcome.linkedTask.itemId,
            actorId: auth.userId,
            source: 'user',
            clientId
          },
          scope
        );
      }
    }
    broadcastNotifications(deps.realtime, outcome.createdNotifications);

    return c.json({ page: stripPageYdoc(page) });
  });

  // POST /api/v1/pages/:pageId/lock
  router.post('/pages/:pageId/lock', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const pageId = assertUuid(c.req.param('pageId'), 'pageId');
    const body = await parseJsonBody(c, LockPageSchema);
    const clientId = extractClientId(c);
    const now = new Date();

    const outcome = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      // Level 6 (spaces FOR SHARE) -> Level 7 (task_databases FOR SHARE) -> Level 9 (database_items FOR SHARE) -> Level 10 (pages FOR UPDATE)
      const { linkedTask } = await lockAccessiblePageWithLinkedTask(tx, {
        workspaceId: auth.workspaceId,
        pageId,
        userId: auth.userId,
        role: auth.role,
        pageLockMode: 'update'
      });

      const updated = await tx
        .update(pages)
        .set({
          isLocked: body.isLocked,
          updatedById: auth.userId,
          updatedAt: now
        })
        .where(and(eq(pages.id, pageId), eq(pages.workspaceId, auth.workspaceId), isNull(pages.deletedAt)))
        .returning();

      const updatedPage = updated[0];
      if (!updatedPage) {
        throw new AppError({
          status: 404,
          title: 'Page Not Found',
          detail: 'Page does not exist or is in trash.',
          errorCode: 'PAGE_NOT_FOUND'
        });
      }

      await insertActivityLogs(tx, [
        {
          workspaceId: auth.workspaceId,
          actorUserId: auth.userId,
          entityType: 'page',
          pageId,
          databaseId: linkedTask?.databaseId ?? null,
          itemId: linkedTask?.itemId ?? null,
          action: body.isLocked ? 'page_locked' : 'page_unlocked',
          summary: body.isLocked
            ? `${auth.displayName} đã khóa trang "${truncateText(updatedPage.title, 90)}"`
            : `${auth.displayName} đã mở khóa trang "${truncateText(updatedPage.title, 90)}"`,
          detailsJson: { isLocked: body.isLocked },
          createdAt: now
        }
      ]);

      return { page: updatedPage, linkedTask };
    });

    const page = outcome.page;
    deps.realtime.notifyYjsPageLocked?.(pageId, body.isLocked);
    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, page.spaceId);
    deps.realtime.broadcastPage(
      pageId,
      {
        type: 'page:updated',
        workspaceId: auth.workspaceId,
        pageId,
        rowVersion: page.rowVersion,
        actorId: auth.userId,
        source: 'user',
        clientId
      },
      scope
    );
    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'tree:changed',
        workspaceId: auth.workspaceId,
        spaceId: page.spaceId
      },
      scope
    );

    if (outcome.linkedTask) {
      deps.realtime.broadcastWorkspace(
        auth.workspaceId,
        {
          type: 'item:upserted',
          workspaceId: auth.workspaceId,
          databaseId: outcome.linkedTask.databaseId,
          itemId: outcome.linkedTask.itemId,
          actorId: auth.userId,
          source: 'user',
          clientId
        },
        scope
      );
    }

    return c.json({ page: stripPageYdoc(page) });
  });

  // POST /api/v1/pages/:pageId/move (Serialized Tree Transaction + Anti-Cycle + Fractional Indexing)
  router.post('/pages/:pageId/move', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const pageId = assertUuid(c.req.param('pageId'), 'pageId');
    const body = await parseJsonBody(c, MovePageSchema);

    const movedPage = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      // Serialize page-tree structural mutations per workspace to prevent parallel A->B / B->A cycles
      const treeLockKey = `page-tree:${auth.workspaceId}`;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${treeLockKey}, 0))`);

      // Unlocked discovery: target page + (if cross-space) subtree & hosted DBs
      const initialPageRows = await tx
        .select({ id: pages.id, spaceId: pages.spaceId })
        .from(pages)
        .where(and(eq(pages.id, pageId), eq(pages.workspaceId, auth.workspaceId), isNull(pages.deletedAt)))
        .limit(1);

      const initialPage = initialPageRows[0];
      if (!initialPage) {
        throw new AppError({
          status: 404,
          title: 'Page Not Found',
          detail: 'Page does not exist or has been moved to trash.',
          errorCode: 'PAGE_NOT_FOUND'
        });
      }

      const targetSpaceId = body.spaceId ?? initialPage.spaceId;
      const isCrossSpace = targetSpaceId !== initialPage.spaceId;

      let descendantIds: string[] = [];
      let hostedDbs: Array<{ id: string; spaceId: string }> = [];
      let discoveredTaskPageIds: string[] = [];

      if (isCrossSpace) {
        const subtreeRes = await tx.execute(sql`
          WITH RECURSIVE subtree AS (
            SELECT id, ARRAY[id] AS path
            FROM pages
            WHERE id = ${pageId} AND workspace_id = ${auth.workspaceId}
            UNION ALL
            SELECT p.id, s.path || p.id
            FROM pages p
            INNER JOIN subtree s ON p.parent_page_id = s.id
            WHERE p.workspace_id = ${auth.workspaceId}
              AND NOT (p.id = ANY(s.path))
          )
          SELECT id FROM subtree
        `);
        const subtreeIds = (subtreeRes.rows as Array<{ id: string }>).map((r) => r.id);
        descendantIds = subtreeIds.filter((id) => id !== pageId);

        if (subtreeIds.length > 0) {
          hostedDbs = await tx
            .select({ id: taskDatabases.id, spaceId: taskDatabases.spaceId })
            .from(taskDatabases)
            .where(and(eq(taskDatabases.workspaceId, auth.workspaceId), inArray(taskDatabases.hostPageId, subtreeIds)));

          const hostedDbIds = hostedDbs.map((d) => d.id);
          if (hostedDbIds.length > 0) {
            const dbItemPages = await tx
              .select({ pageId: databaseItems.pageId })
              .from(databaseItems)
              .where(inArray(databaseItems.databaseId, hostedDbIds));
            discoveredTaskPageIds = dbItemPages.map((r) => r.pageId);
          }
        }
      }

      // Level 6: Lock all involved spaces ORDER BY id ASC FOR SHARE and verify source & target access
      const spaceIds = [...new Set([initialPage.spaceId, targetSpaceId, ...hostedDbs.map((d) => d.spaceId)])].sort();
      const lockedSpaces = await tx
        .select({ id: spaces.id, isPrivate: spaces.isPrivate })
        .from(spaces)
        .where(and(inArray(spaces.id, spaceIds), eq(spaces.workspaceId, auth.workspaceId)))
        .orderBy(asc(spaces.id))
        .for('share');

      const spaceMap = new Map(lockedSpaces.map((s) => [s.id, s]));
      const sourceSpace = spaceMap.get(initialPage.spaceId);
      if (!sourceSpace) {
        throw new AppError({
          status: 404,
          title: 'Page Not Found',
          detail: 'Page does not exist or has been moved to trash.',
          errorCode: 'PAGE_NOT_FOUND'
        });
      }

      const verifySpaceMembership = async (spaceId: string, isPrivate: boolean) => {
        if (!isPrivate || auth.role === 'admin') return;
        const membership = await tx
          .select({ userId: spaceMembers.userId })
          .from(spaceMembers)
          .where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, auth.userId)))
          .limit(1);
        if (!membership[0]) {
          throw new AppError({
            status: 403,
            title: 'Private Space Access Denied',
            detail: 'You do not have access to this private space.',
            errorCode: 'SPACE_FORBIDDEN'
          });
        }
      };

      await verifySpaceMembership(sourceSpace.id, sourceSpace.isPrivate);

      if (isCrossSpace) {
        const destSpace = spaceMap.get(targetSpaceId);
        if (!destSpace) {
          throw new AppError({
            status: 404,
            title: 'Space Not Found',
            detail: 'Space does not exist in your workspace.',
            errorCode: 'SPACE_NOT_FOUND'
          });
        }
        await verifySpaceMembership(destSpace.id, destSpace.isPrivate);
      }

      // Levels 7 & 9 (cross-space hosted DBs): task_databases ORDER BY id ASC FOR UPDATE -> database_items ORDER BY id ASC FOR SHARE
      const hostedDbIds = [...new Set(hostedDbs.map((d) => d.id))].sort();
      let taskPageIds: string[] = discoveredTaskPageIds;
      if (isCrossSpace && hostedDbIds.length > 0) {
        const expectedDbSpace = new Map(hostedDbs.map((d) => [d.id, d.spaceId]));
        const lockedDbs = await tx
          .select({ id: taskDatabases.id, spaceId: taskDatabases.spaceId })
          .from(taskDatabases)
          .where(and(inArray(taskDatabases.id, hostedDbIds), eq(taskDatabases.workspaceId, auth.workspaceId)))
          .orderBy(asc(taskDatabases.id))
          .for('update');
        for (const d of lockedDbs) {
          if (expectedDbSpace.get(d.id) !== d.spaceId) {
            throw new RetrySpaceLockError();
          }
        }

        const lockedDbItems = await tx
          .select({ pageId: databaseItems.pageId })
          .from(databaseItems)
          .where(inArray(databaseItems.databaseId, hostedDbIds))
          .orderBy(asc(databaseItems.id))
          .for('share');
        taskPageIds = lockedDbItems.map((r) => r.pageId);
      }

      // Level 10: Lock all involved pages ORDER BY id ASC FOR UPDATE
      const allPageIds = [...new Set([pageId, ...descendantIds, ...taskPageIds])].sort();
      const lockedPages = await tx
        .select()
        .from(pages)
        .where(and(inArray(pages.id, allPageIds), eq(pages.workspaceId, auth.workspaceId)))
        .orderBy(asc(pages.id))
        .for('update');

      const current = lockedPages.find((p) => p.id === pageId && p.deletedAt === null);
      if (!current) {
        throw new AppError({
          status: 404,
          title: 'Page Not Found',
          detail: 'Page does not exist or has been moved to trash.',
          errorCode: 'PAGE_NOT_FOUND'
        });
      }
      if (current.spaceId !== initialPage.spaceId) {
        throw new RetrySpaceLockError();
      }

      // Check lock BEFORE task-page check (adversarial_edge_cases.test.ts:596-604)
      if (current.isLocked) {
        throw new AppError({
          status: 403,
          title: 'Page Locked',
          detail: 'Locked pages cannot be moved.',
          errorCode: 'PAGE_LOCKED'
        });
      }

      // Cross-space move must also respect isLocked across ALL active descendants and active linked DB task pages
      if (isCrossSpace) {
        const lockedSubtreeMember = lockedPages.find(
          (p) => p.id !== pageId && p.deletedAt === null && p.isLocked
        );
        if (lockedSubtreeMember) {
          throw new AppError({
            status: 403,
            title: 'Page Locked',
            detail: 'Unlock all locked subpages and hosted database tasks before moving this page to another space.',
            errorCode: 'PAGE_LOCKED'
          });
        }
      }

      // Reject moving task database item backing pages into the sidebar page tree
      const linkedTaskRows = await tx
        .select({ id: databaseItems.id })
        .from(databaseItems)
        .where(eq(databaseItems.pageId, pageId))
        .limit(1);

      if (linkedTaskRows[0]) {
        throw new AppError({
          status: 422,
          title: 'Task Page Not Movable',
          detail: 'Pages backing task database items cannot be moved in the page tree.',
          errorCode: 'TASK_PAGE_NOT_MOVABLE'
        });
      }

      const parentDepth = await assertNoParentCycle(tx, auth.workspaceId, pageId, body.parentPageId, targetSpaceId);

      if (body.parentPageId) {
        const parentTaskLink = await tx
          .select({ id: databaseItems.id })
          .from(databaseItems)
          .where(eq(databaseItems.pageId, body.parentPageId))
          .limit(1);
        if (parentTaskLink[0]) {
          throw new AppError({
            status: 422,
            title: 'Invalid Parent Page',
            detail: 'Cannot move a page under a task database item page.',
            errorCode: 'TASK_PAGE_NOT_PARENTABLE'
          });
        }

        const heightRes = await tx.execute(sql`
          WITH RECURSIVE sub AS (
            SELECT id, 1 AS height, ARRAY[id] AS path
            FROM pages
            WHERE id = ${pageId} AND workspace_id = ${auth.workspaceId} AND deleted_at IS NULL
            UNION ALL
            SELECT p.id, s.height + 1, s.path || p.id
            FROM pages p
            INNER JOIN sub s ON p.parent_page_id = s.id
            WHERE p.workspace_id = ${auth.workspaceId}
              AND p.deleted_at IS NULL
              AND s.height < ${MAX_CYCLE_TRAVERSAL_DEPTH}
              AND NOT (p.id = ANY(s.path))
          )
          SELECT COALESCE(MAX(height), 1)::int AS max_height FROM sub
        `);
        const maxSubtreeHeight = Number((heightRes.rows[0] as { max_height?: number } | undefined)?.max_height ?? 1);
        if (parentDepth + maxSubtreeHeight > MAX_PAGE_NESTING_DEPTH) {
          throw new AppError({
            status: 422,
            title: 'Maximum Page Depth Exceeded',
            detail: `Moving this page would exceed the maximum nesting depth of ${MAX_PAGE_NESTING_DEPTH} levels.`,
            errorCode: 'MAX_PAGE_DEPTH_EXCEEDED'
          });
        }
      }

      const parentCond = body.parentPageId ? eq(pages.parentPageId, body.parentPageId) : isNull(pages.parentPageId);
      const nonTaskCond = sql`NOT EXISTS (SELECT 1 FROM database_items di WHERE di.page_id = ${pages.id})`;
      let lowerPos: string | null = null;
      let upperPos: string | null = null;

      if (body.beforePageId) {
        if (body.beforePageId === pageId) {
          throw new AppError({
            status: 400,
            title: 'Invalid Move Position',
            detail: 'beforePageId cannot equal pageId.',
            errorCode: 'INVALID_MOVE_BOUNDS'
          });
        }
        const beforeRow = await tx
          .select({ position: pages.position })
          .from(pages)
          .where(
            and(
              eq(pages.id, body.beforePageId),
              eq(pages.workspaceId, auth.workspaceId),
              eq(pages.spaceId, targetSpaceId),
              parentCond,
              isNull(pages.deletedAt),
              nonTaskCond
            )
          )
          .limit(1);
        if (!beforeRow[0]) {
          throw new AppError({
            status: 404,
            title: 'Sibling Not Found',
            detail: 'beforePageId not found in target sibling list.',
            errorCode: 'SIBLING_NOT_FOUND'
          });
        }
        lowerPos = beforeRow[0].position;
      }

      if (body.afterPageId) {
        if (body.afterPageId === pageId) {
          throw new AppError({
            status: 400,
            title: 'Invalid Move Position',
            detail: 'afterPageId cannot equal pageId.',
            errorCode: 'INVALID_MOVE_BOUNDS'
          });
        }
        const afterRow = await tx
          .select({ position: pages.position })
          .from(pages)
          .where(
            and(
              eq(pages.id, body.afterPageId),
              eq(pages.workspaceId, auth.workspaceId),
              eq(pages.spaceId, targetSpaceId),
              parentCond,
              isNull(pages.deletedAt),
              nonTaskCond
            )
          )
          .limit(1);
        if (!afterRow[0]) {
          throw new AppError({
            status: 404,
            title: 'Sibling Not Found',
            detail: 'afterPageId not found in target sibling list.',
            errorCode: 'SIBLING_NOT_FOUND'
          });
        }
        upperPos = afterRow[0].position;
      }

      if (lowerPos && upperPos) {
        if (compareFractionalKeys(lowerPos, upperPos) >= 0) {
          throw new AppError({
            status: 400,
            title: 'Invalid Move Bounds',
            detail: 'beforePageId position must precede afterPageId position.',
            errorCode: 'INVALID_MOVE_BOUNDS'
          });
        }
        const immediateNext = await tx
          .select({ position: pages.position })
          .from(pages)
          .where(
            and(
              eq(pages.workspaceId, auth.workspaceId),
              eq(pages.spaceId, targetSpaceId),
              parentCond,
              isNull(pages.deletedAt),
              nonTaskCond,
              sql`${pages.id} <> ${pageId}`,
              sql`${pages.position} COLLATE "C" > ${lowerPos}`
            )
          )
          .orderBy(sql`${pages.position} COLLATE "C" ASC`)
          .limit(1);
        const nextPos = immediateNext[0]?.position ?? null;
        if (nextPos !== null && compareFractionalKeys(nextPos, upperPos) < 0) {
          upperPos = nextPos;
        }
      } else if (lowerPos && !upperPos) {
        const nextRow = await tx
          .select({ position: pages.position })
          .from(pages)
          .where(
            and(
              eq(pages.workspaceId, auth.workspaceId),
              eq(pages.spaceId, targetSpaceId),
              parentCond,
              isNull(pages.deletedAt),
              nonTaskCond,
              sql`${pages.id} <> ${pageId}`,
              sql`${pages.position} COLLATE "C" > ${lowerPos}`
            )
          )
          .orderBy(sql`${pages.position} COLLATE "C" ASC`)
          .limit(1);
        upperPos = nextRow[0]?.position ?? null;
      } else if (!lowerPos && upperPos) {
        const prevRow = await tx
          .select({ position: pages.position })
          .from(pages)
          .where(
            and(
              eq(pages.workspaceId, auth.workspaceId),
              eq(pages.spaceId, targetSpaceId),
              parentCond,
              isNull(pages.deletedAt),
              nonTaskCond,
              sql`${pages.id} <> ${pageId}`,
              sql`${pages.position} COLLATE "C" < ${upperPos}`
            )
          )
          .orderBy(sql`${pages.position} COLLATE "C" DESC`)
          .limit(1);
        lowerPos = prevRow[0]?.position ?? null;
      } else if (!lowerPos && !upperPos) {
        const tail = await tx
          .select({ position: pages.position })
          .from(pages)
          .where(
            and(
              eq(pages.workspaceId, auth.workspaceId),
              eq(pages.spaceId, targetSpaceId),
              parentCond,
              isNull(pages.deletedAt),
              nonTaskCond,
              sql`${pages.id} <> ${pageId}`
            )
          )
          .orderBy(sql`${pages.position} COLLATE "C" DESC`)
          .limit(1);
        lowerPos = tail[0]?.position ?? null;
      }

      let nextPosition: string;
      try {
        nextPosition = await generateBetweenPositionWithRebalance({
          tx,
          table: 'pages',
          lowerPos,
          upperPos,
          beforeId: body.beforePageId ?? null,
          afterId: body.afterPageId ?? null,
          loadOrderedSiblings: () =>
            tx
              .select({ id: pages.id })
              .from(pages)
              .where(
                and(
                  eq(pages.workspaceId, auth.workspaceId),
                  eq(pages.spaceId, targetSpaceId),
                  parentCond,
                  isNull(pages.deletedAt),
                  nonTaskCond,
                  ne(pages.id, pageId)
                )
              )
              .orderBy(sql`${pages.position} COLLATE "C" ASC`, asc(pages.id))
        });
      } catch (err) {
        throw new AppError({
          status: 400,
          title: 'Invalid Move Position',
          detail: err instanceof Error ? err.message : 'Invalid sibling bounds for move.',
          errorCode: 'INVALID_MOVE_BOUNDS'
        });
      }

      const updated = await tx
        .update(pages)
        .set({
          spaceId: targetSpaceId,
          parentPageId: body.parentPageId,
          position: nextPosition,
          updatedById: auth.userId,
          updatedAt: new Date()
        })
        .where(
          and(
            eq(pages.id, pageId),
            eq(pages.workspaceId, auth.workspaceId),
            eq(pages.isLocked, false),
            isNull(pages.deletedAt)
          )
        )
        .returning();

      // Keep descendant subtree space_id and hosted task_databases.space_id synchronized when moving across spaces
      if (isCrossSpace) {
        if (descendantIds.length > 0) {
          await tx
            .update(pages)
            .set({ spaceId: targetSpaceId, updatedAt: new Date() })
            .where(and(inArray(pages.id, descendantIds), eq(pages.workspaceId, auth.workspaceId)));
        }
        if (hostedDbIds.length > 0) {
          await tx
            .update(taskDatabases)
            .set({ spaceId: targetSpaceId, updatedAt: new Date() })
            .where(and(eq(taskDatabases.workspaceId, auth.workspaceId), inArray(taskDatabases.id, hostedDbIds)));
          if (taskPageIds.length > 0) {
            await tx
              .update(pages)
              .set({ spaceId: targetSpaceId, updatedAt: new Date() })
              .where(and(eq(pages.workspaceId, auth.workspaceId), inArray(pages.id, taskPageIds)));
          }
        }
      }

      return {
        page: updated[0]!,
        previousSpaceId: current.spaceId,
        evictPageIds: [pageId, ...descendantIds, ...taskPageIds]
      };
    });

    const targetScope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, movedPage.page.spaceId);
    if (movedPage.previousSpaceId !== movedPage.page.spaceId && targetScope.isPrivate) {
      deps.realtime.evictSpaceUnauthorized?.(
        movedPage.page.spaceId,
        targetScope.allowedUserIds ?? [],
        movedPage.evictPageIds
      );
    }

    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'tree:changed',
        workspaceId: auth.workspaceId,
        spaceId: movedPage.page.spaceId
      },
      targetScope
    );
    if (movedPage.previousSpaceId !== movedPage.page.spaceId) {
      const prevScope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, movedPage.previousSpaceId);
      deps.realtime.broadcastWorkspace(
        auth.workspaceId,
        {
          type: 'tree:changed',
          workspaceId: auth.workspaceId,
          spaceId: movedPage.previousSpaceId
        },
        prevScope
      );
    }

    return c.json({ page: stripPageYdoc(movedPage.page) });
  });

  // DELETE /api/v1/pages/:pageId (Atomic Recursive Subtree + Hosted DB Lock-Checked Soft Delete)
  router.delete('/pages/:pageId', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const pageId = assertUuid(c.req.param('pageId'), 'pageId');

    const now = new Date();
    const deletedMeta = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      // Level 1: Advisory lock
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`page-tree:${auth.workspaceId}`}, 0))`);

      // Unlocked discovery: target page, subtree, hosted DBs, direct linked task items
      const targetRows = await tx
        .select({ id: pages.id, spaceId: pages.spaceId })
        .from(pages)
        .where(and(eq(pages.id, pageId), eq(pages.workspaceId, auth.workspaceId), isNull(pages.deletedAt)))
        .limit(1);

      const targetPage = targetRows[0];
      if (!targetPage) {
        throw new AppError({
          status: 404,
          title: 'Page Not Found',
          detail: 'Page does not exist or is already in trash.',
          errorCode: 'PAGE_NOT_FOUND'
        });
      }

      const subtreeRes = await tx.execute(sql`
        WITH RECURSIVE subtree AS (
          SELECT id, ARRAY[id] AS path
          FROM pages
          WHERE id = ${pageId} AND workspace_id = ${auth.workspaceId} AND deleted_at IS NULL
          UNION ALL
          SELECT p.id, s.path || p.id
          FROM pages p
          INNER JOIN subtree s ON p.parent_page_id = s.id
          WHERE p.workspace_id = ${auth.workspaceId}
            AND p.deleted_at IS NULL
            AND NOT (p.id = ANY(s.path))
        )
        SELECT id FROM subtree
      `);

      const subtreeIds = (subtreeRes.rows as Array<{ id: string }>).map((r) => r.id);

      const hostedDbs =
        subtreeIds.length > 0
          ? await tx
              .select({ id: taskDatabases.id, spaceId: taskDatabases.spaceId })
              .from(taskDatabases)
              .where(
                and(
                  eq(taskDatabases.workspaceId, auth.workspaceId),
                  inArray(taskDatabases.hostPageId, subtreeIds),
                  isNull(taskDatabases.deletedAt)
                )
              )
          : [];

      const directLinkedItems =
        subtreeIds.length > 0
          ? await tx
              .select({
                id: databaseItems.id,
                databaseId: databaseItems.databaseId,
                pageId: databaseItems.pageId,
                spaceId: taskDatabases.spaceId
              })
              .from(databaseItems)
              .innerJoin(taskDatabases, eq(taskDatabases.id, databaseItems.databaseId))
              .where(and(inArray(databaseItems.pageId, subtreeIds), eq(taskDatabases.workspaceId, auth.workspaceId)))
          : [];

      // Level 6: Lock spaces ORDER BY id ASC FOR SHARE and verify access on target space
      const spaceIds = [
        ...new Set([
          targetPage.spaceId,
          ...hostedDbs.map((d) => d.spaceId),
          ...directLinkedItems.map((i) => i.spaceId)
        ])
      ].sort();

      const lockedSpaces = await tx
        .select({ id: spaces.id, isPrivate: spaces.isPrivate })
        .from(spaces)
        .where(and(inArray(spaces.id, spaceIds), eq(spaces.workspaceId, auth.workspaceId)))
        .orderBy(asc(spaces.id))
        .for('share');

      const targetSpace = lockedSpaces.find((s) => s.id === targetPage.spaceId);
      if (!targetSpace) {
        throw new AppError({
          status: 404,
          title: 'Page Not Found',
          detail: 'Page does not exist or is already in trash.',
          errorCode: 'PAGE_NOT_FOUND'
        });
      }
      if (targetSpace.isPrivate && auth.role !== 'admin') {
        const membership = await tx
          .select({ userId: spaceMembers.userId })
          .from(spaceMembers)
          .where(and(eq(spaceMembers.spaceId, targetSpace.id), eq(spaceMembers.userId, auth.userId)))
          .limit(1);
        if (!membership[0]) {
          throw new AppError({
            status: 403,
            title: 'Private Space Access Denied',
            detail: 'You do not have access to this private space.',
            errorCode: 'SPACE_FORBIDDEN'
          });
        }
      }

      // Level 7: Lock task_databases ORDER BY id ASC (FOR UPDATE if hosting, FOR SHARE if only direct linked items)
      const hostedDbIds = hostedDbs.map((d) => d.id);
      const expectedDbSpace = new Map<string, string>();
      for (const d of hostedDbs) expectedDbSpace.set(d.id, d.spaceId);
      for (const i of directLinkedItems) expectedDbSpace.set(i.databaseId, i.spaceId);

      const allDbIds = [...expectedDbSpace.keys()].sort();
      if (allDbIds.length > 0) {
        const dbLockStrength = hostedDbIds.length > 0 ? 'update' : 'share';
        const lockedDbs = await tx
          .select({ id: taskDatabases.id, spaceId: taskDatabases.spaceId })
          .from(taskDatabases)
          .where(and(inArray(taskDatabases.id, allDbIds), eq(taskDatabases.workspaceId, auth.workspaceId)))
          .orderBy(asc(taskDatabases.id))
          .for(dbLockStrength);
        for (const d of lockedDbs) {
          if (expectedDbSpace.get(d.id) !== d.spaceId) {
            throw new RetrySpaceLockError();
          }
        }
      }

      // Level 9: Lock database_items ORDER BY id ASC FOR UPDATE (NO JOIN!)
      const itemCondition =
        hostedDbIds.length > 0
          ? or(
              inArray(databaseItems.pageId, subtreeIds),
              and(inArray(databaseItems.databaseId, hostedDbIds), isNull(databaseItems.deletedAt))
            )
          : subtreeIds.length > 0
            ? inArray(databaseItems.pageId, subtreeIds)
            : null;

      const lockedItems = itemCondition
        ? await tx
            .select({
              id: databaseItems.id,
              databaseId: databaseItems.databaseId,
              pageId: databaseItems.pageId,
              deletedAt: databaseItems.deletedAt
            })
            .from(databaseItems)
            .where(itemCondition)
            .orderBy(asc(databaseItems.id))
            .for('update')
        : [];

      const activeItems = lockedItems.filter((i) => i.deletedAt === null);

      // Level 10: Lock pages ORDER BY id ASC FOR UPDATE (NO JOIN!)
      const allPageIds = [...new Set([...subtreeIds, ...activeItems.map((i) => i.pageId)])].sort();
      const lockedPages =
        allPageIds.length > 0
          ? await tx
              .select({
                id: pages.id,
                spaceId: pages.spaceId,
                title: pages.title,
                isLocked: pages.isLocked,
                deletedAt: pages.deletedAt
              })
              .from(pages)
              .where(and(inArray(pages.id, allPageIds), eq(pages.workspaceId, auth.workspaceId)))
              .orderBy(asc(pages.id))
              .for('update')
          : [];

      const lockedTargetPage = lockedPages.find((p) => p.id === pageId && p.deletedAt === null);
      if (!lockedTargetPage) {
        throw new AppError({
          status: 404,
          title: 'Page Not Found',
          detail: 'Page does not exist or is already in trash.',
          errorCode: 'PAGE_NOT_FOUND'
        });
      }
      if (lockedTargetPage.spaceId !== targetPage.spaceId) {
        throw new RetrySpaceLockError();
      }

      const activeLockedPages = lockedPages.filter((p) => p.deletedAt === null);
      const activePageIdsSet = new Set(activeLockedPages.map((p) => p.id));
      const subtreeSet = new Set(subtreeIds);
      const hostedDbSet = new Set(hostedDbIds);

      const activeHostedItems = activeItems.filter(
        (i) => hostedDbSet.has(i.databaseId) && activePageIdsSet.has(i.pageId)
      );

      if (
        activeLockedPages.some((p) => subtreeSet.has(p.id) && p.isLocked) ||
        activeLockedPages.some((p) => activeHostedItems.some((i) => i.pageId === p.id) && p.isLocked)
      ) {
        throw new AppError({
          status: 403,
          title: 'Page Locked',
          detail: 'Unlock this page, any locked subpages, and any locked tasks in hosted databases before moving to trash.',
          errorCode: 'PAGE_LOCKED'
        });
      }

      if (subtreeIds.length > 0) {
        await tx
          .update(pages)
          .set({ deletedAt: now, updatedById: auth.userId, updatedAt: now })
          .where(
            and(
              inArray(pages.id, subtreeIds),
              eq(pages.workspaceId, auth.workspaceId),
              eq(pages.isLocked, false),
              isNull(pages.deletedAt)
            )
          );
      }

      const directActiveItemIds = activeItems.filter((i) => subtreeSet.has(i.pageId)).map((i) => i.id);
      const directDeletedItems =
        directActiveItemIds.length > 0
          ? await tx
              .update(databaseItems)
              .set({ deletedAt: now, updatedAt: now })
              .where(and(inArray(databaseItems.id, directActiveItemIds), isNull(databaseItems.deletedAt)))
              .returning({ id: databaseItems.id, databaseId: databaseItems.databaseId })
          : [];

      let hostedDeletedItems: Array<{ id: string; databaseId: string }> = [];
      if (hostedDbIds.length > 0) {
        await tx
          .update(taskDatabases)
          .set({ deletedAt: now, updatedAt: now })
          .where(
            and(
              inArray(taskDatabases.id, hostedDbIds),
              eq(taskDatabases.workspaceId, auth.workspaceId),
              isNull(taskDatabases.deletedAt)
            )
          );

        const hostedItemIds = activeHostedItems.map((item) => item.id);
        const hostedTaskPageIds = activeHostedItems.map((item) => item.pageId);

        if (hostedItemIds.length > 0) {
          hostedDeletedItems = await tx
            .update(databaseItems)
            .set({ deletedAt: now, updatedAt: now })
            .where(and(inArray(databaseItems.id, hostedItemIds), isNull(databaseItems.deletedAt)))
            .returning({ id: databaseItems.id, databaseId: databaseItems.databaseId });
        }

        if (hostedTaskPageIds.length > 0) {
          await tx
            .update(pages)
            .set({ deletedAt: now, updatedById: auth.userId, updatedAt: now })
            .where(
              and(
                inArray(pages.id, hostedTaskPageIds),
                eq(pages.workspaceId, auth.workspaceId),
                eq(pages.isLocked, false),
                isNull(pages.deletedAt)
              )
            );
        }
      }

      const directTargetItem = activeItems.find((i) => i.pageId === pageId) ?? null;
      await insertActivityLogs(tx, [
        {
          workspaceId: auth.workspaceId,
          actorUserId: auth.userId,
          entityType: 'page',
          pageId,
          databaseId: directTargetItem?.databaseId ?? null,
          itemId: directTargetItem?.id ?? null,
          action: 'page_deleted',
          summary: `${auth.displayName} đã chuyển trang "${truncateText(lockedTargetPage.title, 90)}" vào thùng rác`,
          detailsJson: {
            title: lockedTargetPage.title,
            subtreeCount: subtreeIds.length
          },
          createdAt: now
        }
      ]);

      const hostedDbSpaceMap = new Map(hostedDbs.map((d) => [d.id, d.spaceId]));
      const deletedItemsMap = new Map<string, { id: string; databaseId: string; spaceId: string }>();
      for (const item of directDeletedItems) {
        deletedItemsMap.set(item.id, { ...item, spaceId: lockedTargetPage.spaceId });
      }
      for (const item of hostedDeletedItems) {
        deletedItemsMap.set(item.id, {
          ...item,
          spaceId: hostedDbSpaceMap.get(item.databaseId) ?? lockedTargetPage.spaceId
        });
      }

      const affectedSpaceIds = [...new Set([lockedTargetPage.spaceId, ...hostedDbs.map((d) => d.spaceId)])];
      const deletedPageIds = [...new Set([...subtreeIds, ...activeHostedItems.map((i) => i.pageId)])];
      return {
        primarySpaceId: lockedTargetPage.spaceId,
        affectedSpaceIds,
        deletedItems: [...deletedItemsMap.values()],
        deletedPageIds
      };
    });

    deps.realtime.evictSpaceUnauthorized?.(deletedMeta.primarySpaceId, [], deletedMeta.deletedPageIds);

    const scopeCache = new Map<string, BroadcastScope>();
    const getScope = async (spaceId: string): Promise<BroadcastScope> => {
      let cached = scopeCache.get(spaceId);
      if (!cached) {
        cached = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, spaceId);
        scopeCache.set(spaceId, cached);
      }
      return cached;
    };

    for (const spaceId of deletedMeta.affectedSpaceIds) {
      const scope = await getScope(spaceId);
      deps.realtime.broadcastWorkspace(
        auth.workspaceId,
        {
          type: 'tree:changed',
          workspaceId: auth.workspaceId,
          spaceId
        },
        scope
      );
    }
    const clientId = extractClientId(c);
    for (const item of deletedMeta.deletedItems) {
      const scope = await getScope(item.spaceId);
      deps.realtime.broadcastWorkspace(
        auth.workspaceId,
        {
          type: 'item:deleted',
          workspaceId: auth.workspaceId,
          databaseId: item.databaseId,
          itemId: item.id,
          actorId: auth.userId,
          source: 'user',
          clientId
        },
        scope
      );
    }

    return c.json({ ok: true, id: pageId, deletedAt: now.toISOString() });
  });

  // POST /api/v1/pages/:pageId/restore
  router.post('/pages/:pageId/restore', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const pageId = assertUuid(c.req.param('pageId'), 'pageId');
    const clientId = extractClientId(c);

    const now = new Date();
    const outcome = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`page-tree:${auth.workspaceId}`}, 0))`);

      // Unlocked discovery
      const discoveredPageRows = await tx
        .select({ id: pages.id, spaceId: pages.spaceId })
        .from(pages)
        .where(and(eq(pages.id, pageId), eq(pages.workspaceId, auth.workspaceId), isNotNull(pages.deletedAt)))
        .limit(1);

      const discoveredPage = discoveredPageRows[0];
      if (!discoveredPage) {
        throw new AppError({
          status: 404,
          title: 'Trash Item Not Found',
          detail: 'Page was not found in trash.',
          errorCode: 'PAGE_NOT_FOUND'
        });
      }

      const linkedItemRows = await tx
        .select({
          id: databaseItems.id,
          databaseId: databaseItems.databaseId,
          statusKey: databaseItems.statusKey,
          dbSpaceId: taskDatabases.spaceId
        })
        .from(databaseItems)
        .innerJoin(taskDatabases, eq(taskDatabases.id, databaseItems.databaseId))
        .where(and(eq(databaseItems.pageId, pageId), eq(taskDatabases.workspaceId, auth.workspaceId)))
        .limit(1);

      const linkedItem = linkedItemRows[0] ?? null;

      // Level 3: Acquire target kanban column advisory lock BEFORE table row locks when restoring a task item
      if (linkedItem) {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`kanban-col:${linkedItem.databaseId}:${linkedItem.statusKey}`}, 0))`
        );
      }

      // Level 6: Lock spaces ORDER BY id ASC FOR SHARE and verify access on page space
      const spaceIds = [...new Set([discoveredPage.spaceId, ...(linkedItem ? [linkedItem.dbSpaceId] : [])])].sort();
      const lockedSpaces = await tx
        .select({ id: spaces.id, isPrivate: spaces.isPrivate })
        .from(spaces)
        .where(and(inArray(spaces.id, spaceIds), eq(spaces.workspaceId, auth.workspaceId)))
        .orderBy(asc(spaces.id))
        .for('share');

      const pageSpace = lockedSpaces.find((s) => s.id === discoveredPage.spaceId);
      if (!pageSpace) {
        throw new AppError({
          status: 404,
          title: 'Trash Item Not Found',
          detail: 'Page was not found in trash.',
          errorCode: 'PAGE_NOT_FOUND'
        });
      }
      if (pageSpace.isPrivate && auth.role !== 'admin') {
        const membership = await tx
          .select({ userId: spaceMembers.userId })
          .from(spaceMembers)
          .where(and(eq(spaceMembers.spaceId, pageSpace.id), eq(spaceMembers.userId, auth.userId)))
          .limit(1);
        if (!membership[0]) {
          throw new AppError({
            status: 403,
            title: 'Private Space Access Denied',
            detail: 'You do not have access to this private space.',
            errorCode: 'SPACE_FORBIDDEN'
          });
        }
      }

      // Level 7 & Level 9: Lock task_databases FOR SHARE -> database_items FOR UPDATE
      let lockedLinkedItem: { id: string; databaseId: string; statusKey: string } | null = null;
      if (linkedItem) {
        const dbRows = await tx
          .select({ id: taskDatabases.id, spaceId: taskDatabases.spaceId, deletedAt: taskDatabases.deletedAt })
          .from(taskDatabases)
          .where(and(eq(taskDatabases.id, linkedItem.databaseId), eq(taskDatabases.workspaceId, auth.workspaceId)))
          .orderBy(asc(taskDatabases.id))
          .for('share')
          .limit(1);

        const parentDb = dbRows[0];
        if (parentDb && parentDb.spaceId !== linkedItem.dbSpaceId) {
          throw new RetrySpaceLockError();
        }
        if (!parentDb || parentDb.deletedAt !== null) {
          throw new AppError({
            status: 409,
            title: 'Parent Database In Trash',
            detail: 'Cannot restore task item while its parent database is deleted or in trash.',
            errorCode: 'PARENT_DATABASE_IN_TRASH'
          });
        }

        const lockedItems = await tx
          .select({
            id: databaseItems.id,
            databaseId: databaseItems.databaseId,
            statusKey: databaseItems.statusKey
          })
          .from(databaseItems)
          .where(eq(databaseItems.pageId, pageId))
          .orderBy(asc(databaseItems.id))
          .for('update');
        lockedLinkedItem = lockedItems[0] ?? null;
        if (lockedLinkedItem && lockedLinkedItem.statusKey !== linkedItem.statusKey) {
          throw new RetrySpaceLockError();
        }
      }

      // Level 10: Lock pages FOR UPDATE
      const existingRows = await tx
        .select()
        .from(pages)
        .where(and(eq(pages.id, pageId), eq(pages.workspaceId, auth.workspaceId), isNotNull(pages.deletedAt)))
        .orderBy(asc(pages.id))
        .for('update')
        .limit(1);

      const existing = existingRows[0];
      if (!existing) {
        throw new AppError({
          status: 404,
          title: 'Trash Item Not Found',
          detail: 'Page was not found in trash.',
          errorCode: 'PAGE_NOT_FOUND'
        });
      }
      if (existing.spaceId !== discoveredPage.spaceId) {
        throw new RetrySpaceLockError();
      }

      let nextParentId = existing.parentPageId;
      if (lockedLinkedItem) {
        nextParentId = null;
      } else if (nextParentId) {
        // If parent is still deleted or in another space, detach to space root so restored page is visible
        const parent = await tx
          .select({ deletedAt: pages.deletedAt, spaceId: pages.spaceId })
          .from(pages)
          .where(and(eq(pages.id, nextParentId), eq(pages.workspaceId, auth.workspaceId)))
          .limit(1);
        if (!parent[0] || parent[0].deletedAt || parent[0].spaceId !== existing.spaceId) {
          nextParentId = null;
        }
      }

      // Recompute a fresh collision-free tail position on restore
      let nextPosition: string;
      if (lockedLinkedItem) {
        const lastInCol = await tx
          .select({ position: databaseItems.position })
          .from(databaseItems)
          .innerJoin(pages, eq(pages.id, databaseItems.pageId))
          .where(
            and(
              eq(databaseItems.databaseId, lockedLinkedItem.databaseId),
              eq(databaseItems.statusKey, lockedLinkedItem.statusKey),
              isNull(databaseItems.deletedAt),
              isNull(pages.deletedAt),
              ne(databaseItems.id, lockedLinkedItem.id)
            )
          )
          .orderBy(sql`${databaseItems.position} COLLATE "C" DESC`)
          .limit(1);

        nextPosition = await generateTailPositionWithRebalance({
          tx,
          table: 'database_items',
          lastPosition: lastInCol[0]?.position ?? null,
          loadOrderedSiblings: () =>
            tx
              .select({ id: databaseItems.id })
              .from(databaseItems)
              .innerJoin(pages, eq(pages.id, databaseItems.pageId))
              .where(
                and(
                  eq(databaseItems.databaseId, lockedLinkedItem!.databaseId),
                  eq(databaseItems.statusKey, lockedLinkedItem!.statusKey),
                  isNull(databaseItems.deletedAt),
                  isNull(pages.deletedAt),
                  ne(databaseItems.id, lockedLinkedItem!.id)
                )
              )
              .orderBy(sql`${databaseItems.position} COLLATE "C" ASC`, asc(databaseItems.id))
        });
      } else {
        const parentCond = nextParentId ? eq(pages.parentPageId, nextParentId) : isNull(pages.parentPageId);
        const lastSibling = await tx
          .select({ position: pages.position })
          .from(pages)
          .where(
            and(
              eq(pages.workspaceId, auth.workspaceId),
              eq(pages.spaceId, existing.spaceId),
              parentCond,
              isNull(pages.deletedAt),
              ne(pages.id, pageId),
              sql`NOT EXISTS (SELECT 1 FROM database_items di WHERE di.page_id = ${pages.id})`
            )
          )
          .orderBy(sql`${pages.position} COLLATE "C" DESC`)
          .limit(1);

        nextPosition = await generateTailPositionWithRebalance({
          tx,
          table: 'pages',
          lastPosition: lastSibling[0]?.position ?? null,
          loadOrderedSiblings: () =>
            tx
              .select({ id: pages.id })
              .from(pages)
              .where(
                and(
                  eq(pages.workspaceId, auth.workspaceId),
                  eq(pages.spaceId, existing.spaceId),
                  parentCond,
                  isNull(pages.deletedAt),
                  ne(pages.id, pageId),
                  sql`NOT EXISTS (SELECT 1 FROM database_items di WHERE di.page_id = ${pages.id})`
                )
              )
              .orderBy(sql`${pages.position} COLLATE "C" ASC`, asc(pages.id))
        });
      }

      const restoredPages = await tx
        .update(pages)
        .set({
          deletedAt: null,
          parentPageId: nextParentId,
          position: nextPosition,
          updatedById: auth.userId,
          updatedAt: now
        })
        .where(and(eq(pages.id, pageId), eq(pages.workspaceId, auth.workspaceId)))
        .returning();

      const restoredItems = lockedLinkedItem
        ? await tx
            .update(databaseItems)
            .set({ deletedAt: null, position: nextPosition, updatedAt: now })
            .where(eq(databaseItems.pageId, pageId))
            .returning({ id: databaseItems.id, databaseId: databaseItems.databaseId })
        : [];

      const restoredPage = restoredPages[0]!;
      const restoredItem = restoredItems[0] ?? null;

      await insertActivityLogs(tx, [
        {
          workspaceId: auth.workspaceId,
          actorUserId: auth.userId,
          entityType: 'page',
          pageId,
          databaseId: restoredItem?.databaseId ?? null,
          itemId: restoredItem?.id ?? null,
          action: 'page_restored',
          summary: `${auth.displayName} đã khôi phục trang "${truncateText(restoredPage.title, 90)}" từ thùng rác`,
          detailsJson: { title: restoredPage.title },
          createdAt: now
        }
      ]);

      return { page: restoredPage, restoredItem };
    });

    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, outcome.page.spaceId);
    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'tree:changed',
        workspaceId: auth.workspaceId,
        spaceId: outcome.page.spaceId
      },
      scope
    );
    if (outcome.restoredItem) {
      deps.realtime.broadcastWorkspace(
        auth.workspaceId,
        {
          type: 'item:upserted',
          workspaceId: auth.workspaceId,
          databaseId: outcome.restoredItem.databaseId,
          itemId: outcome.restoredItem.id,
          actorId: auth.userId,
          source: 'user',
          clientId
        },
        scope
      );
    }

    return c.json({ page: stripPageYdoc(outcome.page) });
  });

  // DELETE /api/v1/pages/:pageId/permanent (Admin only)
  router.delete('/pages/:pageId/permanent', requireAuth(deps), requireRole('admin'), async (c) => {
    const auth = getAuth(c);
    const pageId = assertUuid(c.req.param('pageId'), 'pageId');

    const outcome = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      // Level 1: Advisory lock serialized with trash/restore/move/delete
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`page-tree:${auth.workspaceId}`}, 0))`);

      // Unlocked discovery
      const discoveredPageRows = await tx
        .select({ id: pages.id, spaceId: pages.spaceId })
        .from(pages)
        .where(and(eq(pages.id, pageId), eq(pages.workspaceId, auth.workspaceId), isNotNull(pages.deletedAt)))
        .limit(1);

      const discoveredPage = discoveredPageRows[0];
      if (!discoveredPage) {
        throw new AppError({
          status: 404,
          title: 'Trash Item Not Found',
          detail: 'Only pages currently in trash can be permanently deleted.',
          errorCode: 'TRASH_ITEM_NOT_FOUND'
        });
      }

      const [hostedDbs, linkedItemsMeta, childPages] = await Promise.all([
        tx
          .select({ id: taskDatabases.id, spaceId: taskDatabases.spaceId })
          .from(taskDatabases)
          .where(and(eq(taskDatabases.workspaceId, auth.workspaceId), eq(taskDatabases.hostPageId, pageId))),
        tx
          .select({ id: databaseItems.id, databaseId: databaseItems.databaseId, spaceId: taskDatabases.spaceId })
          .from(databaseItems)
          .innerJoin(taskDatabases, eq(taskDatabases.id, databaseItems.databaseId))
          .where(and(eq(databaseItems.pageId, pageId), eq(taskDatabases.workspaceId, auth.workspaceId))),
        tx
          .select({ id: pages.id })
          .from(pages)
          .where(and(eq(pages.workspaceId, auth.workspaceId), eq(pages.parentPageId, pageId)))
      ]);

      // Level 6: Lock spaces ORDER BY id ASC FOR SHARE and verify access on pageSpace
      const spaceIds = [
        ...new Set([
          discoveredPage.spaceId,
          ...hostedDbs.map((d) => d.spaceId),
          ...linkedItemsMeta.map((i) => i.spaceId)
        ])
      ].sort();

      const lockedSpaces = await tx
        .select({ id: spaces.id, isPrivate: spaces.isPrivate })
        .from(spaces)
        .where(and(inArray(spaces.id, spaceIds), eq(spaces.workspaceId, auth.workspaceId)))
        .orderBy(asc(spaces.id))
        .for('share');

      const pageSpace = lockedSpaces.find((s) => s.id === discoveredPage.spaceId);
      if (!pageSpace) {
        throw new AppError({
          status: 404,
          title: 'Trash Item Not Found',
          detail: 'Only pages currently in trash can be permanently deleted.',
          errorCode: 'TRASH_ITEM_NOT_FOUND'
        });
      }
      if (pageSpace.isPrivate && auth.role !== 'admin') {
        const membership = await tx
          .select({ userId: spaceMembers.userId })
          .from(spaceMembers)
          .where(and(eq(spaceMembers.spaceId, pageSpace.id), eq(spaceMembers.userId, auth.userId)))
          .limit(1);
        if (!membership[0]) {
          throw new AppError({
            status: 403,
            title: 'Private Space Access Denied',
            detail: 'You do not have access to this private space.',
            errorCode: 'SPACE_FORBIDDEN'
          });
        }
      }

      // Level 7: Lock task_databases ORDER BY id ASC
      const expectedDbSpace = new Map<string, string>();
      for (const d of hostedDbs) expectedDbSpace.set(d.id, d.spaceId);
      for (const i of linkedItemsMeta) expectedDbSpace.set(i.databaseId, i.spaceId);

      const allDbIds = [...expectedDbSpace.keys()].sort();
      if (allDbIds.length > 0) {
        const dbLockStrength = hostedDbs.length > 0 ? 'update' : 'share';
        const lockedDbs = await tx
          .select({ id: taskDatabases.id, spaceId: taskDatabases.spaceId })
          .from(taskDatabases)
          .where(and(inArray(taskDatabases.id, allDbIds), eq(taskDatabases.workspaceId, auth.workspaceId)))
          .orderBy(asc(taskDatabases.id))
          .for(dbLockStrength);
        for (const d of lockedDbs) {
          if (expectedDbSpace.get(d.id) !== d.spaceId) {
            throw new RetrySpaceLockError();
          }
        }
      }

      // Level 9: Lock database_items ORDER BY id ASC FOR UPDATE before ON DELETE CASCADE
      const lockedItems = await tx
        .select({ id: databaseItems.id, databaseId: databaseItems.databaseId })
        .from(databaseItems)
        .where(eq(databaseItems.pageId, pageId))
        .orderBy(asc(databaseItems.id))
        .for('update');

      // Level 10: Lock target page + child pages (ON DELETE SET NULL) ORDER BY id ASC FOR UPDATE
      const allPageIds = [...new Set([pageId, ...childPages.map((p) => p.id)])].sort();
      const lockedPages = await tx
        .select({
          id: pages.id,
          spaceId: pages.spaceId,
          isLocked: pages.isLocked,
          deletedAt: pages.deletedAt
        })
        .from(pages)
        .where(and(inArray(pages.id, allPageIds), eq(pages.workspaceId, auth.workspaceId)))
        .orderBy(asc(pages.id))
        .for('update');

      const existing = lockedPages.find((p) => p.id === pageId && p.deletedAt !== null);
      if (!existing) {
        throw new AppError({
          status: 404,
          title: 'Trash Item Not Found',
          detail: 'Only pages currently in trash can be permanently deleted.',
          errorCode: 'TRASH_ITEM_NOT_FOUND'
        });
      }
      if (existing.spaceId !== discoveredPage.spaceId) {
        throw new RetrySpaceLockError();
      }
      if (existing.isLocked) {
        throw new AppError({
          status: 403,
          title: 'Page Locked',
          detail: 'Unlock this page before permanently deleting it.',
          errorCode: 'PAGE_LOCKED'
        });
      }

      // Level 11: Lock comments ORDER BY id ASC FOR UPDATE before ON DELETE CASCADE
      const lockedComments = await tx
        .select({ id: comments.id })
        .from(comments)
        .where(eq(comments.pageId, pageId))
        .orderBy(asc(comments.id))
        .for('update');

      // Level 14: Pre-lock cascading notifications ORDER BY id ASC FOR UPDATE before ON DELETE CASCADE
      await lockNotificationsForCascadeDelete(tx, {
        workspaceId: auth.workspaceId,
        pageIds: [pageId],
        itemIds: lockedItems.map((i) => i.id),
        commentIds: lockedComments.map((c) => c.id)
      });

      const deleted = await tx
        .delete(pages)
        .where(and(eq(pages.id, pageId), eq(pages.workspaceId, auth.workspaceId), isNotNull(pages.deletedAt)))
        .returning({ id: pages.id, spaceId: pages.spaceId });

      if (!deleted[0]) {
        throw new AppError({
          status: 404,
          title: 'Trash Item Not Found',
          detail: 'Only pages currently in trash can be permanently deleted.',
          errorCode: 'TRASH_ITEM_NOT_FOUND'
        });
      }

      return { spaceId: deleted[0].spaceId, linkedItem: lockedItems[0] ?? null };
    });

    deps.realtime.evictYjsPages?.([pageId]);

    const clientId = extractClientId(c);
    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, outcome.spaceId);
    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'tree:changed',
        workspaceId: auth.workspaceId,
        spaceId: outcome.spaceId
      },
      scope
    );
    if (outcome.linkedItem) {
      deps.realtime.broadcastWorkspace(
        auth.workspaceId,
        {
          type: 'item:deleted',
          workspaceId: auth.workspaceId,
          databaseId: outcome.linkedItem.databaseId,
          itemId: outcome.linkedItem.id,
          actorId: auth.userId,
          source: 'user',
          clientId
        },
        scope
      );
    }

    return c.json({ ok: true, id: pageId });
  });

  // GET /api/v1/pages/:pageId/activity?limit=50&offset=0
  router.get('/pages/:pageId/activity', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const pageId = assertUuid(c.req.param('pageId'), 'pageId');
    const query = parseQueryWithSchema(c, ListActivityQuerySchema);

    await assertPageAccess(deps.db, {
      workspaceId: auth.workspaceId,
      pageId,
      userId: auth.userId,
      role: auth.role
    });

    const linkedRows = await deps.db
      .select({ id: databaseItems.id })
      .from(databaseItems)
      .where(and(eq(databaseItems.pageId, pageId), isNull(databaseItems.deletedAt)))
      .limit(1);
    const linkedItemId = linkedRows[0]?.id ?? null;

    const entityCond = linkedItemId
      ? or(eq(activityLogs.pageId, pageId), eq(activityLogs.itemId, linkedItemId))!
      : eq(activityLogs.pageId, pageId);

    const whereCond = and(eq(activityLogs.workspaceId, auth.workspaceId), entityCond)!;

    const [countRows, rows] = await Promise.all([
      deps.db.select({ total: count() }).from(activityLogs).where(whereCond),
      deps.db
        .select({
          id: activityLogs.id,
          workspaceId: activityLogs.workspaceId,
          actorUserId: activityLogs.actorUserId,
          actorDisplayName: users.displayName,
          actorEmail: users.email,
          entityType: activityLogs.entityType,
          pageId: activityLogs.pageId,
          databaseId: activityLogs.databaseId,
          itemId: activityLogs.itemId,
          action: activityLogs.action,
          summary: activityLogs.summary,
          detailsJson: activityLogs.detailsJson,
          createdAt: activityLogs.createdAt
        })
        .from(activityLogs)
        .leftJoin(users, eq(users.id, activityLogs.actorUserId))
        .where(whereCond)
        .orderBy(desc(activityLogs.createdAt), desc(activityLogs.id))
        .limit(query.limit)
        .offset(query.offset)
    ]);

    const total = Number(countRows[0]?.total ?? 0);

    return c.json({
      activities: rows.map(formatActivityLogDto),
      total,
      limit: query.limit,
      offset: query.offset,
      hasMore: query.offset + rows.length < total
    });
  });

  // GET /api/v1/pages/:pageId/versions?limit=50&offset=0
  router.get('/pages/:pageId/versions', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const pageId = assertUuid(c.req.param('pageId'), 'pageId');
    const query = parseQueryWithSchema(c, ListPageVersionsQuerySchema);

    await assertPageAccess(deps.db, {
      workspaceId: auth.workspaceId,
      pageId,
      userId: auth.userId,
      role: auth.role
    });

    const whereCond = and(eq(pageVersions.pageId, pageId), eq(pageVersions.workspaceId, auth.workspaceId))!;

    const [countRows, rows] = await Promise.all([
      deps.db.select({ total: count() }).from(pageVersions).where(whereCond),
      deps.db
        .select({
          id: pageVersions.id,
          workspaceId: pageVersions.workspaceId,
          pageId: pageVersions.pageId,
          versionNumber: pageVersions.versionNumber,
          title: pageVersions.title,
          snapshotReason: pageVersions.snapshotReason,
          createdById: pageVersions.createdById,
          createdByDisplayName: users.displayName,
          createdByEmail: users.email,
          createdAt: pageVersions.createdAt
        })
        .from(pageVersions)
        .leftJoin(users, eq(users.id, pageVersions.createdById))
        .where(whereCond)
        .orderBy(desc(pageVersions.versionNumber), desc(pageVersions.id))
        .limit(query.limit)
        .offset(query.offset)
    ]);

    const total = Number(countRows[0]?.total ?? 0);

    return c.json({
      versions: rows.map(formatPageVersionSummaryDto),
      total,
      limit: query.limit,
      offset: query.offset,
      hasMore: query.offset + rows.length < total
    });
  });

  // GET /api/v1/pages/:pageId/versions/:versionId
  router.get('/pages/:pageId/versions/:versionId', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const pageId = assertUuid(c.req.param('pageId'), 'pageId');
    const versionId = assertUuid(c.req.param('versionId'), 'versionId');

    await assertPageAccess(deps.db, {
      workspaceId: auth.workspaceId,
      pageId,
      userId: auth.userId,
      role: auth.role
    });

    const rows = await deps.db
      .select({
        id: pageVersions.id,
        workspaceId: pageVersions.workspaceId,
        pageId: pageVersions.pageId,
        versionNumber: pageVersions.versionNumber,
        title: pageVersions.title,
        contentJson: pageVersions.contentJson,
        contentMarkdown: pageVersions.contentMarkdown,
        snapshotReason: pageVersions.snapshotReason,
        createdById: pageVersions.createdById,
        createdByDisplayName: users.displayName,
        createdByEmail: users.email,
        createdAt: pageVersions.createdAt
      })
      .from(pageVersions)
      .leftJoin(users, eq(users.id, pageVersions.createdById))
      .where(
        and(
          eq(pageVersions.id, versionId),
          eq(pageVersions.pageId, pageId),
          eq(pageVersions.workspaceId, auth.workspaceId)
        )
      )
      .limit(1);

    const row = rows[0];
    if (!row) {
      throw new AppError({
        status: 404,
        title: 'Version Not Found',
        detail: 'Page version snapshot was not found.',
        errorCode: 'VERSION_NOT_FOUND'
      });
    }

    return c.json({ version: formatPageVersionDetailDto(row) });
  });

  // POST /api/v1/pages/:pageId/versions
  router.post('/pages/:pageId/versions', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const pageId = assertUuid(c.req.param('pageId'), 'pageId');
    const body = await parseOptionalJsonBody(c, CreatePageVersionSchema, { snapshotReason: 'manual' });
    const now = new Date();

    const created = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      // Level 6 (spaces FOR SHARE) -> Level 7 (task_databases FOR SHARE) -> Level 9 (database_items FOR SHARE) -> Level 10 (pages FOR UPDATE)
      const { page, linkedTask } = await lockAccessiblePageWithLinkedTask(tx, {
        workspaceId: auth.workspaceId,
        pageId,
        userId: auth.userId,
        role: auth.role,
        pageLockMode: 'update'
      });

      if (page.isLocked) {
        throw new AppError({
          status: 403,
          title: 'Page Locked',
          detail: 'This page is locked. Unlock it before creating a version snapshot.',
          errorCode: 'PAGE_LOCKED'
        });
      }

      const maxRes = await tx.execute(sql`
        SELECT COALESCE(MAX(version_number), 0)::int AS max_ver
        FROM page_versions
        WHERE page_id = ${pageId}
      `);
      const nextVersionNumber = Number((maxRes.rows[0] as { max_ver?: number } | undefined)?.max_ver ?? 0) + 1;

      const inserted = await tx
        .insert(pageVersions)
        .values({
          workspaceId: auth.workspaceId,
          pageId: page.id,
          versionNumber: nextVersionNumber,
          title: page.title,
          contentJson: page.contentJson,
          contentMarkdown: tipTapDocToMarkdown(page.contentJson as TipTapDoc),
          snapshotReason: body.snapshotReason,
          createdById: auth.userId,
          createdAt: now
        })
        .returning();

      const version = inserted[0]!;

      await insertActivityLogs(tx, [
        {
          workspaceId: auth.workspaceId,
          actorUserId: auth.userId,
          entityType: 'page',
          pageId: page.id,
          databaseId: linkedTask?.databaseId ?? null,
          itemId: linkedTask?.itemId ?? null,
          action: 'page_version_created',
          summary: `${auth.displayName} đã lưu phiên bản v${version.versionNumber} cho "${truncateText(page.title, 80)}"`,
          detailsJson: {
            versionId: version.id,
            versionNumber: version.versionNumber,
            snapshotReason: version.snapshotReason
          },
          createdAt: now
        }
      ]);

      return version;
    });

    return c.json(
      {
        version: formatPageVersionDetailDto({
          ...created,
          createdByDisplayName: auth.displayName,
          createdByEmail: auth.email
        })
      },
      201
    );
  });

  // POST /api/v1/pages/:pageId/versions/:versionId/restore
  router.post('/pages/:pageId/versions/:versionId/restore', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const pageId = assertUuid(c.req.param('pageId'), 'pageId');
    const versionId = assertUuid(c.req.param('versionId'), 'versionId');
    const clientId = extractClientId(c);
    const now = new Date();

    const resetGuard = deps.realtime.beginYjsReset?.(pageId);
    let outcome: {
      page: typeof pages.$inferSelect;
      preRestoreVersion: ReturnType<typeof formatPageVersionSummaryDto>;
      restoredFromVersion: ReturnType<typeof formatPageVersionSummaryDto>;
      titleChanged: boolean;
      linkedTask: { itemId: string; databaseId: string } | null;
    };
    try {
      outcome = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
        // Level 6 (spaces FOR SHARE) -> Level 7 (task_databases FOR SHARE) -> Level 9 (database_items FOR SHARE) -> Level 10 (pages FOR UPDATE)
        const { page, linkedTask } = await lockAccessiblePageWithLinkedTask(tx, {
          workspaceId: auth.workspaceId,
          pageId,
          userId: auth.userId,
          role: auth.role,
          pageLockMode: 'update'
        });

        if (page.isLocked) {
          throw new AppError({
            status: 403,
            title: 'Page Locked',
            detail: 'This page is locked for editing. Unlock it before restoring a version.',
            errorCode: 'PAGE_LOCKED'
          });
        }

        const targetRows = await tx
          .select({
            id: pageVersions.id,
            workspaceId: pageVersions.workspaceId,
            pageId: pageVersions.pageId,
            versionNumber: pageVersions.versionNumber,
            title: pageVersions.title,
            contentJson: pageVersions.contentJson,
            contentMarkdown: pageVersions.contentMarkdown,
            snapshotReason: pageVersions.snapshotReason,
            createdById: pageVersions.createdById,
            createdByDisplayName: users.displayName,
            createdByEmail: users.email,
            createdAt: pageVersions.createdAt
          })
          .from(pageVersions)
          .leftJoin(users, eq(users.id, pageVersions.createdById))
          .where(
            and(
              eq(pageVersions.id, versionId),
              eq(pageVersions.pageId, pageId),
              eq(pageVersions.workspaceId, auth.workspaceId)
            )
          )
          .limit(1);

        const target = targetRows[0];
        if (!target) {
          throw new AppError({
            status: 404,
            title: 'Version Not Found',
            detail: 'Target page version snapshot was not found.',
            errorCode: 'VERSION_NOT_FOUND'
          });
        }

        // Level 12: Atomically insert 'pre_restore' snapshot of current state BEFORE overwriting
        const maxRes = await tx.execute(sql`
          SELECT COALESCE(MAX(version_number), 0)::int AS max_ver
          FROM page_versions
          WHERE page_id = ${pageId}
        `);
        const preRestoreVersionNumber = Number((maxRes.rows[0] as { max_ver?: number } | undefined)?.max_ver ?? 0) + 1;

        const preRestoreInserted = await tx
          .insert(pageVersions)
          .values({
            workspaceId: auth.workspaceId,
            pageId: page.id,
            versionNumber: preRestoreVersionNumber,
            title: page.title,
            contentJson: page.contentJson,
            contentMarkdown: tipTapDocToMarkdown(page.contentJson as TipTapDoc),
            snapshotReason: 'pre_restore',
            createdById: auth.userId,
            createdAt: now
          })
          .returning();
        const preRestoreRow = preRestoreInserted[0]!;

        const sanitizedContent = sanitizeTipTapDoc(target.contentJson);
        const plainText = extractPlainTextFromTipTap(sanitizedContent);

        const updatedPages = await tx
          .update(pages)
          .set({
            title: target.title,
            contentJson: sanitizedContent,
            plainText,
            ydoc: null,
            rowVersion: sql`${pages.rowVersion} + 1`,
            updatedById: auth.userId,
            updatedAt: now
          })
          .where(
            and(
              eq(pages.id, pageId),
              eq(pages.workspaceId, auth.workspaceId),
              eq(pages.isLocked, false),
              isNull(pages.deletedAt)
            )
          )
          .returning();

        const updatedPage = updatedPages[0]!;

        await insertActivityLogs(tx, [
          {
            workspaceId: auth.workspaceId,
            actorUserId: auth.userId,
            entityType: 'page',
            pageId: page.id,
            databaseId: linkedTask?.databaseId ?? null,
            itemId: linkedTask?.itemId ?? null,
            action: 'page_version_restored',
            summary: `${auth.displayName} đã khôi phục trang về phiên bản v${target.versionNumber}`,
            detailsJson: {
              restoredFromVersionId: target.id,
              restoredFromVersionNumber: target.versionNumber,
              preRestoreVersionId: preRestoreRow.id,
              preRestoreVersionNumber: preRestoreRow.versionNumber,
              titleFrom: page.title,
              titleTo: updatedPage.title
            },
            createdAt: now
          }
        ]);

        return {
          page: updatedPage,
          preRestoreVersion: formatPageVersionSummaryDto({
            ...preRestoreRow,
            createdByDisplayName: auth.displayName,
            createdByEmail: auth.email
          }),
          restoredFromVersion: formatPageVersionSummaryDto(target),
          titleChanged: page.title !== updatedPage.title,
          linkedTask
        };
      });
    } catch (err) {
      resetGuard?.abort();
      throw err;
    }

    let scope: Awaited<ReturnType<typeof resolveSpaceBroadcastScope>>;
    try {
      scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, outcome.page.spaceId);
      await resetGuard?.commit({
        workspaceId: auth.workspaceId,
        rowVersion: outcome.page.rowVersion,
        reason: 'version_restore',
        actorId: auth.userId,
        scope
      });
    } finally {
      resetGuard?.abort();
    }
    deps.realtime.broadcastPage(
      outcome.page.id,
      {
        type: 'page:updated',
        workspaceId: auth.workspaceId,
        pageId: outcome.page.id,
        rowVersion: outcome.page.rowVersion,
        actorId: auth.userId,
        source: 'user',
        clientId
      },
      scope
    );
    if (outcome.titleChanged) {
      deps.realtime.broadcastWorkspace(
        auth.workspaceId,
        {
          type: 'tree:changed',
          workspaceId: auth.workspaceId,
          spaceId: outcome.page.spaceId
        },
        scope
      );
    }
    if (outcome.linkedTask) {
      deps.realtime.broadcastWorkspace(
        auth.workspaceId,
        {
          type: 'item:upserted',
          workspaceId: auth.workspaceId,
          databaseId: outcome.linkedTask.databaseId,
          itemId: outcome.linkedTask.itemId,
          actorId: auth.userId,
          source: 'user',
          clientId
        },
        scope
      );
    }

    return c.json({
      page: stripPageYdoc(outcome.page),
      preRestoreVersion: outcome.preRestoreVersion,
      restoredFromVersion: outcome.restoredFromVersion
    });
  });

  return router;
}
