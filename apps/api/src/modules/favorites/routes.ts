import { and, desc, eq, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  AddFavoriteSchema,
  FavoriteTargetTypeSchema,
  type FavoriteItemDto
} from '@teamdesk/shared';
import {
  databaseItems,
  pages,
  spaceMembers,
  spaces,
  taskDatabases,
  userFavorites
} from '../../db/schema.js';
import { AppError, assertUuid, parseJsonBody } from '../../lib/errors.js';
import { getAuth, requireAuth } from '../../middleware/auth.js';
import type { AppDeps, AppEnv } from '../../types.js';
import { assertPageAccess, canAccessSpace, canAccessSpaceFilter } from '../spaces/routes.js';

export function createFavoritesRouter(deps: AppDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  // GET /api/v1/favorites — active favorites in spaces accessible by the authenticated user
  router.get('/favorites', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const accessFilter = canAccessSpaceFilter(auth.userId, auth.role);

    const [pageRows, dbRows] = await Promise.all([
      deps.db
        .select({
          targetId: userFavorites.targetId,
          createdAt: userFavorites.createdAt,
          title: pages.title,
          icon: pages.icon,
          spaceId: pages.spaceId,
          databaseId: databaseItems.databaseId
        })
        .from(userFavorites)
        .innerJoin(
          pages,
          and(
            eq(pages.id, userFavorites.targetId),
            eq(pages.workspaceId, auth.workspaceId),
            isNull(pages.deletedAt)
          )
        )
        .innerJoin(
          spaces,
          and(eq(spaces.id, pages.spaceId), eq(spaces.workspaceId, auth.workspaceId))
        )
        .leftJoin(
          databaseItems,
          and(eq(databaseItems.pageId, pages.id), isNull(databaseItems.deletedAt))
        )
        .where(
          and(
            eq(userFavorites.workspaceId, auth.workspaceId),
            eq(userFavorites.userId, auth.userId),
            eq(userFavorites.targetType, 'page'),
            ...(accessFilter ? [accessFilter] : [])
          )
        )
        .orderBy(desc(userFavorites.createdAt)),

      deps.db
        .select({
          targetId: userFavorites.targetId,
          createdAt: userFavorites.createdAt,
          title: taskDatabases.name,
          icon: taskDatabases.icon,
          spaceId: taskDatabases.spaceId
        })
        .from(userFavorites)
        .innerJoin(
          taskDatabases,
          and(
            eq(taskDatabases.id, userFavorites.targetId),
            eq(taskDatabases.workspaceId, auth.workspaceId),
            isNull(taskDatabases.deletedAt)
          )
        )
        .innerJoin(
          spaces,
          and(eq(spaces.id, taskDatabases.spaceId), eq(spaces.workspaceId, auth.workspaceId))
        )
        .where(
          and(
            eq(userFavorites.workspaceId, auth.workspaceId),
            eq(userFavorites.userId, auth.userId),
            eq(userFavorites.targetType, 'database'),
            ...(accessFilter ? [accessFilter] : [])
          )
        )
        .orderBy(desc(userFavorites.createdAt))
    ]);

    const items: Array<{ sortTime: number; dto: FavoriteItemDto }> = [];

    for (const row of pageRows) {
      items.push({
        sortTime: row.createdAt.getTime(),
        dto: {
          targetType: 'page',
          targetId: row.targetId,
          title: row.title,
          icon: row.icon,
          spaceId: row.spaceId,
          databaseId: row.databaseId ?? null,
          createdAt: row.createdAt.toISOString()
        }
      });
    }

    for (const row of dbRows) {
      items.push({
        sortTime: row.createdAt.getTime(),
        dto: {
          targetType: 'database',
          targetId: row.targetId,
          title: row.title,
          icon: row.icon,
          spaceId: row.spaceId,
          databaseId: row.targetId,
          createdAt: row.createdAt.toISOString()
        }
      });
    }

    items.sort((a, b) => {
      if (b.sortTime !== a.sortTime) return b.sortTime - a.sortTime;
      return a.dto.targetId.localeCompare(b.dto.targetId);
    });

    return c.json({ favorites: items.map((item) => item.dto) });
  });

  // POST /api/v1/favorites — idempotently star an accessible, non-deleted page or database
  router.post('/favorites', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const body = await parseJsonBody(c, AddFavoriteSchema);

    let title: string;
    let icon: string | null;
    let spaceId: string;
    let databaseId: string | null = null;

    if (body.targetType === 'page') {
      const { page } = await assertPageAccess(deps.db, {
        workspaceId: auth.workspaceId,
        pageId: body.targetId,
        userId: auth.userId,
        role: auth.role
      });
      title = page.title;
      icon = page.icon;
      spaceId = page.spaceId;

      const linkedItemRows = await deps.db
        .select({ databaseId: databaseItems.databaseId })
        .from(databaseItems)
        .where(and(eq(databaseItems.pageId, page.id), isNull(databaseItems.deletedAt)))
        .limit(1);
      databaseId = linkedItemRows[0]?.databaseId ?? null;
    } else {
      const rows = await deps.db
        .select({
          database: taskDatabases,
          isPrivate: spaces.isPrivate,
          memberUserId: spaceMembers.userId
        })
        .from(taskDatabases)
        .innerJoin(
          spaces,
          and(eq(spaces.id, taskDatabases.spaceId), eq(spaces.workspaceId, auth.workspaceId))
        )
        .leftJoin(
          spaceMembers,
          and(eq(spaceMembers.spaceId, spaces.id), eq(spaceMembers.userId, auth.userId))
        )
        .where(
          and(
            eq(taskDatabases.id, body.targetId),
            eq(taskDatabases.workspaceId, auth.workspaceId),
            isNull(taskDatabases.deletedAt)
          )
        )
        .limit(1);

      const row = rows[0];
      if (!row) {
        throw new AppError({
          status: 404,
          title: 'Database Not Found',
          detail: 'Task database does not exist or has been moved to trash.',
          errorCode: 'DATABASE_NOT_FOUND'
        });
      }
      if (!canAccessSpace(row.isPrivate, auth.role, Boolean(row.memberUserId))) {
        throw new AppError({
          status: 403,
          title: 'Private Space Access Denied',
          detail: 'You do not have access to this private space.',
          errorCode: 'SPACE_FORBIDDEN'
        });
      }

      title = row.database.name;
      icon = row.database.icon;
      spaceId = row.database.spaceId;
      databaseId = row.database.id;
    }

    await deps.db
      .insert(userFavorites)
      .values({
        userId: auth.userId,
        workspaceId: auth.workspaceId,
        targetType: body.targetType,
        targetId: body.targetId
      })
      .onConflictDoNothing();

    const savedRows = await deps.db
      .select({ createdAt: userFavorites.createdAt })
      .from(userFavorites)
      .where(
        and(
          eq(userFavorites.userId, auth.userId),
          eq(userFavorites.workspaceId, auth.workspaceId),
          eq(userFavorites.targetType, body.targetType),
          eq(userFavorites.targetId, body.targetId)
        )
      )
      .limit(1);

    const createdAt = savedRows[0]?.createdAt ?? new Date();
    const favorite: FavoriteItemDto = {
      targetType: body.targetType,
      targetId: body.targetId,
      title,
      icon,
      spaceId,
      databaseId,
      createdAt: createdAt.toISOString()
    };

    return c.json({ favorite }, 200);
  });

  // DELETE /api/v1/favorites/:targetType/:targetId — idempotently unstar a page or database
  router.delete('/favorites/:targetType/:targetId', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const parsedType = FavoriteTargetTypeSchema.safeParse(c.req.param('targetType'));
    if (!parsedType.success) {
      throw new AppError({
        status: 400,
        title: 'Invalid Target Type',
        detail: "targetType must be either 'page' or 'database'.",
        errorCode: 'INVALID_TARGET_TYPE'
      });
    }
    const targetId = assertUuid(c.req.param('targetId'), 'targetId');

    await deps.db
      .delete(userFavorites)
      .where(
        and(
          eq(userFavorites.userId, auth.userId),
          eq(userFavorites.workspaceId, auth.workspaceId),
          eq(userFavorites.targetType, parsedType.data),
          eq(userFavorites.targetId, targetId)
        )
      );

    return c.json({ removed: true });
  });

  return router;
}
