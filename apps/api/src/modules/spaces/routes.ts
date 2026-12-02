import crypto from 'node:crypto';
import { and, asc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { Hono } from 'hono';
import { CreateSpaceSchema, UpdateSpaceSchema, type WorkspaceRole } from '@teamdesk/shared';
import {
  comments,
  databaseItems,
  databaseProperties,
  databaseViews,
  pages,
  spaceMembers,
  spaces,
  taskDatabases,
  users,
  workspaceMembers
} from '../../db/schema.js';
import { AppError, assertUuid, parseJsonBody } from '../../lib/errors.js';
import { generateTailPositionWithRebalance } from '../../lib/fractionalRebalance.js';
import { resolvePrivateSpaceAudience, type BroadcastScope } from '../../lib/realtimeBus.js';
import { getAuth, requireAuth, requireRole } from '../../middleware/auth.js';
import { extractClientId } from '../../middleware/errorHandler.js';
import type { AppDeps, AppEnv } from '../../types.js';
import { lockNotificationsForCascadeDelete } from '../collaboration/service.js';

type DbLike = Pick<AppDeps['db'], 'select'>;

export class RetrySpaceLockError extends Error {
  constructor() {
    super('Target database spaceId changed concurrently during lock acquisition.');
    this.name = 'RetrySpaceLockError';
  }
}

export async function runDbTransactionWithSpaceRetry<T>(
  db: AppDeps['db'],
  work: Parameters<AppDeps['db']['transaction']>[0] extends (tx: infer Tx) => unknown ? (tx: Tx) => Promise<T> : never,
  maxAttempts = 4
): Promise<T> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await db.transaction(work);
    } catch (err) {
      if (err instanceof RetrySpaceLockError) {
        continue;
      }
      throw err;
    }
  }
  throw new AppError({
    status: 409,
    title: 'Concurrent Modification',
    detail: 'Database space changed concurrently. Please retry.',
    errorCode: 'CONCURRENT_MODIFICATION'
  });
}

export function canAccessSpace(isPrivate: boolean, role: WorkspaceRole, isSpaceMember: boolean): boolean {
  return !isPrivate || role === 'admin' || isSpaceMember;
}

export function canAccessSpaceFilter(userId: string, role: WorkspaceRole): SQL | undefined {
  if (role === 'admin') {
    return undefined;
  }
  return or(
    eq(spaces.isPrivate, false),
    sql`EXISTS (SELECT 1 FROM space_members sm WHERE sm.space_id = ${spaces.id} AND sm.user_id = ${userId})`
  );
}

export async function assertSpaceAccess(
  db: DbLike,
  params: { workspaceId: string; spaceId: string; userId: string; role: WorkspaceRole; forShare?: boolean }
) {
  const baseQuery = db
    .select()
    .from(spaces)
    .where(and(eq(spaces.id, params.spaceId), eq(spaces.workspaceId, params.workspaceId)));
  const rows = await (params.forShare ? baseQuery.for('share') : baseQuery).limit(1);

  const space = rows[0];
  if (!space) {
    throw new AppError({
      status: 404,
      title: 'Space Not Found',
      detail: 'Space does not exist in your workspace.',
      errorCode: 'SPACE_NOT_FOUND'
    });
  }

  if (space.isPrivate && params.role !== 'admin') {
    const membership = await db
      .select({ userId: spaceMembers.userId })
      .from(spaceMembers)
      .where(and(eq(spaceMembers.spaceId, space.id), eq(spaceMembers.userId, params.userId)))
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

  return space;
}

export async function assertPageAccess(
  db: DbLike,
  params: {
    workspaceId: string;
    pageId: string;
    userId: string;
    role: WorkspaceRole;
    allowDeleted?: boolean;
    deletedOnly?: boolean;
    forUpdate?: boolean;
    forShareSpace?: boolean;
    notFoundErrorCode?: string;
    notFoundTitle?: string;
    notFoundDetail?: string;
  }
) {
  const whereConditions = [eq(pages.id, params.pageId), eq(pages.workspaceId, params.workspaceId)];
  if (params.deletedOnly) {
    whereConditions.push(isNotNull(pages.deletedAt));
  } else if (!params.allowDeleted) {
    whereConditions.push(isNull(pages.deletedAt));
  }

  if (params.forUpdate || params.forShareSpace) {
    const initialRows = await db
      .select({ id: pages.id, spaceId: pages.spaceId })
      .from(pages)
      .where(and(...whereConditions))
      .limit(1);

    const expectedSpaceId = initialRows[0]?.spaceId;
    if (!expectedSpaceId) {
      throw new AppError({
        status: 404,
        title: params.notFoundTitle ?? 'Page Not Found',
        detail: params.notFoundDetail ?? 'Page does not exist or has been moved to trash.',
        errorCode: params.notFoundErrorCode ?? 'PAGE_NOT_FOUND'
      });
    }

    const space = await assertSpaceAccess(db, {
      workspaceId: params.workspaceId,
      spaceId: expectedSpaceId,
      userId: params.userId,
      role: params.role,
      forShare: true
    });

    const basePageQuery = db
      .select()
      .from(pages)
      .where(and(...whereConditions));
    const pageRows = await (params.forUpdate ? basePageQuery.orderBy(asc(pages.id)).for('update') : basePageQuery).limit(1);

    const page = pageRows[0];
    if (!page) {
      throw new AppError({
        status: 404,
        title: params.notFoundTitle ?? 'Page Not Found',
        detail: params.notFoundDetail ?? 'Page does not exist or has been moved to trash.',
        errorCode: params.notFoundErrorCode ?? 'PAGE_NOT_FOUND'
      });
    }

    if (page.spaceId !== expectedSpaceId) {
      throw new RetrySpaceLockError();
    }

    return { page, space };
  }

  const rows = await db
    .select({
      page: pages,
      space: spaces,
      memberUserId: spaceMembers.userId
    })
    .from(pages)
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .leftJoin(spaceMembers, and(eq(spaceMembers.spaceId, spaces.id), eq(spaceMembers.userId, params.userId)))
    .where(and(...whereConditions))
    .limit(1);

  const row = rows[0];
  if (!row) {
    throw new AppError({
      status: 404,
      title: params.notFoundTitle ?? 'Page Not Found',
      detail: params.notFoundDetail ?? 'Page does not exist or has been moved to trash.',
      errorCode: params.notFoundErrorCode ?? 'PAGE_NOT_FOUND'
    });
  }

  if (!canAccessSpace(row.space.isPrivate, params.role, Boolean(row.memberUserId))) {
    throw new AppError({
      status: 403,
      title: 'Private Space Access Denied',
      detail: 'You do not have access to this private space.',
      errorCode: 'SPACE_FORBIDDEN'
    });
  }

  return { page: row.page, space: row.space };
}

function slugifySpaceName(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return base || 'space';
}

async function validateSpaceMemberUserIds(db: DbLike, workspaceId: string, userIds: string[]): Promise<string[]> {
  const deduped = [...new Set(userIds)];
  if (deduped.length === 0) return [];

  const members = await db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        inArray(workspaceMembers.userId, deduped),
        eq(workspaceMembers.isActive, true),
        eq(users.isActive, true)
      )
    );

  if (members.length !== deduped.length) {
    throw new AppError({
      status: 422,
      title: 'Invalid Space Member',
      detail: 'One or more memberUserIds do not belong to this workspace.',
      errorCode: 'INVALID_SPACE_MEMBER'
    });
  }

  return deduped;
}

export function createSpacesRouter(deps: AppDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  // GET /api/v1/spaces
  router.get('/spaces', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const accessFilter = canAccessSpaceFilter(auth.userId, auth.role);
    const items = await deps.db
      .select({
        id: spaces.id,
        workspaceId: spaces.workspaceId,
        name: spaces.name,
        slug: spaces.slug,
        icon: spaces.icon,
        isPrivate: spaces.isPrivate,
        position: spaces.position,
        createdAt: spaces.createdAt
      })
      .from(spaces)
      .where(accessFilter ? and(eq(spaces.workspaceId, auth.workspaceId), accessFilter) : eq(spaces.workspaceId, auth.workspaceId))
      .orderBy(sql`${spaces.position} COLLATE "C" ASC`);

    return c.json({ items });
  });

  // POST /api/v1/spaces
  router.post('/spaces', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const body = await parseJsonBody(c, CreateSpaceSchema);
    const validatedMembers = body.memberUserIds
      ? await validateSpaceMemberUserIds(deps.db, auth.workspaceId, body.memberUserIds)
      : [];

    const space = await deps.db.transaction(async (tx) => {
      const lockKey = `spaces:${auth.workspaceId}`;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);

      const lastSpace = await tx
        .select({ position: spaces.position })
        .from(spaces)
        .where(eq(spaces.workspaceId, auth.workspaceId))
        .orderBy(sql`${spaces.position} COLLATE "C" DESC`)
        .limit(1);

      const position = await generateTailPositionWithRebalance({
        tx,
        table: 'spaces',
        lastPosition: lastSpace[0]?.position ?? null,
        loadOrderedSiblings: () =>
          tx
            .select({ id: spaces.id })
            .from(spaces)
            .where(eq(spaces.workspaceId, auth.workspaceId))
            .orderBy(sql`${spaces.position} COLLATE "C" ASC`, asc(spaces.id))
      });
      let slug = slugifySpaceName(body.name);

      const existingSlug = await tx
        .select({ id: spaces.id })
        .from(spaces)
        .where(and(eq(spaces.workspaceId, auth.workspaceId), eq(spaces.slug, slug)))
        .limit(1);

      if (existingSlug[0]) {
        slug = `${slug.slice(0, 72)}-${crypto.randomUUID().slice(0, 6)}`;
      }

      const inserted = await tx
        .insert(spaces)
        .values({
          workspaceId: auth.workspaceId,
          name: body.name,
          slug,
          icon: body.icon,
          isPrivate: body.isPrivate,
          position
        })
        .returning();

      const createdSpace = inserted[0]!;
      if (body.isPrivate) {
        const finalMembers = [...new Set([auth.userId, ...validatedMembers])];
        await tx
          .insert(spaceMembers)
          .values(
            finalMembers.map((userId) => ({
              spaceId: createdSpace.id,
              userId,
              addedByUserId: auth.userId
            }))
          )
          .onConflictDoNothing();
      }

      return createdSpace;
    });

    const scope: BroadcastScope = space.isPrivate
      ? {
          spaceId: space.id,
          isPrivate: true,
          allowedUserIds: await resolvePrivateSpaceAudience(deps.db, auth.workspaceId, space.id)
        }
      : { spaceId: space.id, isPrivate: false };

    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'tree:changed',
        workspaceId: auth.workspaceId,
        spaceId: space.id
      },
      scope
    );

    return c.json({ space }, 201);
  });

  // PATCH /api/v1/spaces/:spaceId
  router.patch('/spaces/:spaceId', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const spaceId = assertUuid(c.req.param('spaceId'), 'spaceId');
    const body = await parseJsonBody(c, UpdateSpaceSchema);

    if ((body.isPrivate !== undefined || body.memberUserIds !== undefined) && auth.role !== 'admin') {
      throw new AppError({
        status: 403,
        title: 'Forbidden',
        detail: 'Only workspace admins may modify space privacy or manage space members.',
        errorCode: 'FORBIDDEN'
      });
    }

    const validatedMembers =
      body.memberUserIds !== undefined
        ? await validateSpaceMemberUserIds(deps.db, auth.workspaceId, body.memberUserIds)
        : undefined;

    const updateOutcome = await deps.db.transaction(async (tx) => {
      const lockKey = `spaces:${auth.workspaceId}`;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);

      const existingRows = await tx
        .select()
        .from(spaces)
        .where(and(eq(spaces.id, spaceId), eq(spaces.workspaceId, auth.workspaceId)))
        .for('update')
        .limit(1);

      const existing = existingRows[0];
      if (!existing) {
        throw new AppError({
          status: 404,
          title: 'Space Not Found',
          detail: 'Space does not exist in your workspace.',
          errorCode: 'SPACE_NOT_FOUND'
        });
      }

      if (existing.isPrivate && auth.role !== 'admin') {
        const membership = await tx
          .select({ userId: spaceMembers.userId })
          .from(spaceMembers)
          .where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, auth.userId)))
          .limit(1);

        if (!membership[0]) {
          throw new AppError({
            status: 403,
            title: 'Private Space Access Denied',
            detail: 'You do not have access to modify this private space.',
            errorCode: 'SPACE_FORBIDDEN'
          });
        }
      }

      const prevMemberIds = existing.isPrivate
        ? (
            await tx
              .select({ userId: spaceMembers.userId })
              .from(spaceMembers)
              .where(eq(spaceMembers.spaceId, spaceId))
          ).map((r) => r.userId)
        : [];

      const updateSet: Record<string, unknown> = { updatedAt: new Date() };
      if (body.name !== undefined) updateSet.name = body.name;
      if (body.icon !== undefined) updateSet.icon = body.icon;
      if (body.isPrivate !== undefined) updateSet.isPrivate = body.isPrivate;

      const updatedRows = await tx
        .update(spaces)
        .set(updateSet)
        .where(and(eq(spaces.id, spaceId), eq(spaces.workspaceId, auth.workspaceId)))
        .returning();

      const nextSpace = updatedRows[0]!;

      if (validatedMembers !== undefined) {
        await tx.delete(spaceMembers).where(eq(spaceMembers.spaceId, spaceId));
        if (nextSpace.isPrivate && validatedMembers.length > 0) {
          await tx
            .insert(spaceMembers)
            .values(
              validatedMembers.map((userId) => ({
                spaceId,
                userId,
                addedByUserId: auth.userId
              }))
            )
            .onConflictDoNothing();
        }
      } else if (body.isPrivate === true && !existing.isPrivate) {
        const currentMembers = await tx
          .select({ userId: spaceMembers.userId })
          .from(spaceMembers)
          .where(eq(spaceMembers.spaceId, spaceId))
          .limit(1);
        if (currentMembers.length === 0) {
          await tx
            .insert(spaceMembers)
            .values({
              spaceId,
              userId: auth.userId,
              addedByUserId: auth.userId
            })
            .onConflictDoNothing();
        }
      } else if (body.isPrivate === false && existing.isPrivate) {
        await tx.delete(spaceMembers).where(eq(spaceMembers.spaceId, spaceId));
      }

      const nextAllowedUserIds = nextSpace.isPrivate
        ? await resolvePrivateSpaceAudience(tx, auth.workspaceId, spaceId)
        : [];
      const spacePageIds = nextSpace.isPrivate
        ? (
            await tx
              .select({ id: pages.id })
              .from(pages)
              .where(and(eq(pages.workspaceId, auth.workspaceId), eq(pages.spaceId, spaceId)))
          ).map((p) => p.id)
        : [];

      return {
        space: nextSpace,
        wasPrivate: existing.isPrivate,
        prevMemberIds,
        nextAllowedUserIds,
        spacePageIds
      };
    });

    if (updateOutcome.space.isPrivate) {
      deps.realtime.evictSpaceUnauthorized?.(
        spaceId,
        updateOutcome.nextAllowedUserIds,
        updateOutcome.spacePageIds
      );
    }

    const treeScope: BroadcastScope =
      updateOutcome.wasPrivate && updateOutcome.space.isPrivate
        ? {
            spaceId,
            isPrivate: true,
            allowedUserIds: [...new Set([...updateOutcome.prevMemberIds, ...updateOutcome.nextAllowedUserIds])]
          }
        : { spaceId, isPrivate: false };

    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'tree:changed',
        workspaceId: auth.workspaceId,
        spaceId
      },
      treeScope
    );

    return c.json({ space: updateOutcome.space });
  });

  // DELETE /api/v1/spaces/:spaceId (Admin only, lock-checked safe cascade delete)
  router.delete('/spaces/:spaceId', requireAuth(deps), requireRole('admin'), async (c) => {
    const auth = getAuth(c);
    const spaceId = assertUuid(c.req.param('spaceId'), 'spaceId');

    const deleteOutcome = await deps.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`spaces:${auth.workspaceId}`}, 0))`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`page-tree:${auth.workspaceId}`}, 0))`);

      const existingRows = await tx
        .select({ id: spaces.id, isPrivate: spaces.isPrivate })
        .from(spaces)
        .where(and(eq(spaces.id, spaceId), eq(spaces.workspaceId, auth.workspaceId)))
        .for('update')
        .limit(1);

      const existingSpace = existingRows[0];
      if (!existingSpace) {
        throw new AppError({
          status: 404,
          title: 'Space Not Found',
          detail: 'Space does not exist in your workspace.',
          errorCode: 'SPACE_NOT_FOUND'
        });
      }

      // Lock child rows in strict global DAG order before ON DELETE CASCADE:
      // spaces -> task_databases -> database_properties -> database_views -> database_items -> pages -> comments -> notifications
      const spaceDatabases = await tx
        .select({ id: taskDatabases.id, deletedAt: taskDatabases.deletedAt })
        .from(taskDatabases)
        .where(and(eq(taskDatabases.spaceId, spaceId), eq(taskDatabases.workspaceId, auth.workspaceId)))
        .orderBy(asc(taskDatabases.id))
        .for('update');

      const spaceDatabaseIds = spaceDatabases.map((d) => d.id);
      let activeItems: Array<{ itemId: string; databaseId: string }> = [];
      let allSpaceItemIds: string[] = [];

      if (spaceDatabaseIds.length > 0) {
        await tx
          .select({ id: databaseProperties.id })
          .from(databaseProperties)
          .where(inArray(databaseProperties.databaseId, spaceDatabaseIds))
          .orderBy(asc(databaseProperties.id))
          .for('update');

        await tx
          .select({ id: databaseViews.id })
          .from(databaseViews)
          .where(inArray(databaseViews.databaseId, spaceDatabaseIds))
          .orderBy(asc(databaseViews.id))
          .for('update');

        const lockedItems = await tx
          .select({
            id: databaseItems.id,
            databaseId: databaseItems.databaseId,
            deletedAt: databaseItems.deletedAt
          })
          .from(databaseItems)
          .where(inArray(databaseItems.databaseId, spaceDatabaseIds))
          .orderBy(asc(databaseItems.id))
          .for('update');

        allSpaceItemIds = lockedItems.map((item) => item.id);
        const activeDbIds = new Set(spaceDatabases.filter((d) => d.deletedAt === null).map((d) => d.id));
        activeItems = lockedItems
          .filter((item) => item.deletedAt === null && activeDbIds.has(item.databaseId))
          .map((item) => ({ itemId: item.id, databaseId: item.databaseId }));
      }

      const spacePages = await tx
        .select({ id: pages.id, isLocked: pages.isLocked })
        .from(pages)
        .where(and(eq(pages.workspaceId, auth.workspaceId), eq(pages.spaceId, spaceId)))
        .orderBy(asc(pages.id))
        .for('update');

      const spacePageIds = spacePages.map((p) => p.id);
      let spaceCommentIds: string[] = [];
      if (spacePageIds.length > 0) {
        const lockedComments = await tx
          .select({ id: comments.id })
          .from(comments)
          .where(inArray(comments.pageId, spacePageIds))
          .orderBy(asc(comments.id))
          .for('update');
        spaceCommentIds = lockedComments.map((c) => c.id);
      }

      if (spacePages.some((p) => p.isLocked)) {
        throw new AppError({
          status: 403,
          title: 'Page Locked',
          detail: 'Cannot delete space while it contains locked pages. Unlock all pages first.',
          errorCode: 'PAGE_LOCKED'
        });
      }

      // Level 14: Pre-lock cascading notifications ORDER BY id ASC FOR UPDATE before ON DELETE CASCADE
      await lockNotificationsForCascadeDelete(tx, {
        workspaceId: auth.workspaceId,
        pageIds: spacePageIds,
        databaseIds: spaceDatabaseIds,
        itemIds: allSpaceItemIds,
        commentIds: spaceCommentIds
      });

      const allowedUserIds = existingSpace.isPrivate
        ? await resolvePrivateSpaceAudience(tx, auth.workspaceId, spaceId)
        : [];

      await tx.delete(spaces).where(and(eq(spaces.id, spaceId), eq(spaces.workspaceId, auth.workspaceId)));

      return {
        deletedItems: activeItems,
        isPrivate: existingSpace.isPrivate,
        allowedUserIds,
        pageIds: spacePages.map((p) => p.id)
      };
    });

    deps.realtime.evictSpaceUnauthorized?.(spaceId, [], deleteOutcome.pageIds);

    const deleteScope: BroadcastScope = deleteOutcome.isPrivate
      ? { spaceId, isPrivate: true, allowedUserIds: deleteOutcome.allowedUserIds }
      : { spaceId, isPrivate: false };

    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'tree:changed',
        workspaceId: auth.workspaceId,
        spaceId
      },
      deleteScope
    );
    const clientId = extractClientId(c);
    for (const item of deleteOutcome.deletedItems) {
      deps.realtime.broadcastWorkspace(
        auth.workspaceId,
        {
          type: 'item:deleted',
          workspaceId: auth.workspaceId,
          databaseId: item.databaseId,
          itemId: item.itemId,
          actorId: auth.userId,
          source: 'user',
          clientId
        },
        deleteScope
      );
    }

    return c.json({ ok: true, id: spaceId });
  });

  // GET /api/v1/spaces/:spaceId/tree
  router.get('/spaces/:spaceId/tree', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const spaceId = assertUuid(c.req.param('spaceId'), 'spaceId');

    const space = await assertSpaceAccess(deps.db, {
      workspaceId: auth.workspaceId,
      spaceId,
      userId: auth.userId,
      role: auth.role
    });

    // Fetch standalone workspace pages (excluding pages that are 1-to-1 task item bodies)
    const [spacePages, spaceDatabases, members] = await Promise.all([
      deps.db
        .select({
          id: pages.id,
          spaceId: pages.spaceId,
          parentPageId: pages.parentPageId,
          title: pages.title,
          icon: pages.icon,
          position: pages.position,
          isLocked: pages.isLocked,
          rowVersion: pages.rowVersion,
          updatedAt: pages.updatedAt
        })
        .from(pages)
        .leftJoin(databaseItems, eq(databaseItems.pageId, pages.id))
        .where(
          and(
            eq(pages.workspaceId, auth.workspaceId),
            eq(pages.spaceId, spaceId),
            isNull(pages.deletedAt),
            isNull(databaseItems.id)
          )
        )
        .orderBy(sql`${pages.position} COLLATE "C" ASC`),
      deps.db
        .select({
          id: taskDatabases.id,
          spaceId: taskDatabases.spaceId,
          hostPageId: taskDatabases.hostPageId,
          name: taskDatabases.name,
          icon: taskDatabases.icon,
          description: taskDatabases.description,
          position: taskDatabases.position,
          updatedAt: taskDatabases.updatedAt
        })
        .from(taskDatabases)
        .where(
          and(
            eq(taskDatabases.workspaceId, auth.workspaceId),
            eq(taskDatabases.spaceId, spaceId),
            isNull(taskDatabases.deletedAt)
          )
        )
        .orderBy(sql`${taskDatabases.position} COLLATE "C" ASC`),
      deps.db
        .select({ userId: spaceMembers.userId })
        .from(spaceMembers)
        .innerJoin(workspaceMembers, eq(workspaceMembers.userId, spaceMembers.userId))
        .innerJoin(users, eq(users.id, spaceMembers.userId))
        .where(
          and(
            eq(spaceMembers.spaceId, spaceId),
            eq(workspaceMembers.workspaceId, auth.workspaceId),
            eq(workspaceMembers.isActive, true),
            eq(users.isActive, true)
          )
        )
    ]);

    return c.json({
      space,
      pages: spacePages,
      databases: spaceDatabases,
      memberUserIds: members.map((m) => m.userId)
    });
  });

  return router;
}
