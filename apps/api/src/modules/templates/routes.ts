import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  ApplyTemplateSchema,
  BUILTIN_TEMPLATES,
  CreateTemplateSchema,
  TemplateKindSchema,
  extractPlainTextFromTipTap,
  getBuiltinTemplateById,
  markdownToTipTapDoc,
  sanitizeTipTapDoc,
  type TemplateCategory,
  type TemplateKind,
  type TipTapDoc,
  type WorkspaceTemplateDto
} from '@teamdesk/shared';
import {
  databaseItems,
  databaseProperties,
  pages,
  spaceMembers,
  spaces,
  taskDatabases,
  templates
} from '../../db/schema.js';
import { DEFAULT_PRIORITY_OPTIONS, DEFAULT_STATUS_OPTIONS } from '../../db/seed.js';
import { AppError, assertUuid, parseJsonBody } from '../../lib/errors.js';
import { generateTailPositionWithRebalance } from '../../lib/fractionalRebalance.js';
import { stripPageYdoc } from '../../lib/pageSerializer.js';
import { resolveSpaceBroadcastScope } from '../../lib/realtimeBus.js';
import { getAuth, requireAuth, requireRole } from '../../middleware/auth.js';
import { extractClientId } from '../../middleware/errorHandler.js';
import type { AppDeps, AppEnv } from '../../types.js';
import { assertValidDateOrder, parseValidDueDate, parseValidIsoTimestamp } from '../databases/routes.js';
import { RetrySpaceLockError, assertSpaceAccess, runDbTransactionWithSpaceRetry } from '../spaces/routes.js';

const MAX_PAGE_NESTING_DEPTH = 32;
const MAX_CYCLE_TRAVERSAL_DEPTH = 256;
const MAX_CUSTOM_TEMPLATES_PER_WORKSPACE = 200;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type DbLike = Pick<AppDeps['db'], 'select'>;

interface OptionConfig {
  options?: Array<{ key: string; label: string; color: string }>;
}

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

export function mapTemplateRowToDto(row: typeof templates.$inferSelect): WorkspaceTemplateDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    kind: row.kind as TemplateKind,
    category: row.category as TemplateCategory,
    name: row.name,
    description: row.description,
    icon: row.icon,
    defaultTitle: row.defaultTitle,
    markdown: row.markdown,
    defaultStatusKey: row.defaultStatusKey,
    defaultPriorityKey: row.defaultPriorityKey,
    isSystem: false,
    createdById: row.createdById,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  };
}

export function parseTemplateKindFilter(rawKind: string | undefined): TemplateKind | undefined {
  if (rawKind === undefined) return undefined;
  const trimmed = rawKind.trim();
  if (trimmed === '') return undefined;
  const parsed = TemplateKindSchema.safeParse(trimmed);
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      title: 'Invalid Template Kind',
      detail: "Query parameter 'kind' must be 'page' or 'task'.",
      errorCode: 'INVALID_QUERY'
    });
  }
  return parsed.data;
}

export async function listWorkspaceTemplates(
  db: DbLike,
  workspaceId: string,
  kind?: TemplateKind
): Promise<WorkspaceTemplateDto[]> {
  const builtIns = kind ? BUILTIN_TEMPLATES.filter((tpl) => tpl.kind === kind) : [...BUILTIN_TEMPLATES];
  const conditions = [eq(templates.workspaceId, workspaceId)];
  if (kind) {
    conditions.push(eq(templates.kind, kind));
  }

  const customRows = await db
    .select()
    .from(templates)
    .where(and(...conditions))
    .orderBy(desc(templates.createdAt), asc(templates.id))
    .limit(MAX_CUSTOM_TEMPLATES_PER_WORKSPACE);

  return [...builtIns, ...customRows.map(mapTemplateRowToDto)];
}

export function createTemplatesRouter(deps: AppDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  // GET /api/v1/templates
  router.get('/templates', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const kind = parseTemplateKindFilter(c.req.query('kind'));
    const items = await listWorkspaceTemplates(deps.db, auth.workspaceId, kind);
    return c.json({ items });
  });

  // POST /api/v1/templates
  router.post('/templates', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const body = await parseJsonBody(c, CreateTemplateSchema);
    // Validate markdown nesting safety upfront so templates cannot store pathological payloads
    safeMarkdownToTipTapDoc(body.markdown);

    const createdRow = await deps.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`templates_quota:${auth.workspaceId}`}))`);
      const countRows = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(templates)
        .where(eq(templates.workspaceId, auth.workspaceId));
      if ((countRows[0]?.total ?? 0) >= MAX_CUSTOM_TEMPLATES_PER_WORKSPACE) {
        throw new AppError({
          status: 409,
          title: 'Template Limit Reached',
          detail: `Workspace cannot exceed ${MAX_CUSTOM_TEMPLATES_PER_WORKSPACE} custom templates.`,
          errorCode: 'TEMPLATE_LIMIT_REACHED'
        });
      }

      const inserted = await tx
        .insert(templates)
        .values({
          workspaceId: auth.workspaceId,
          kind: body.kind,
          category: body.category,
          name: body.name,
          description: body.description,
          icon: body.icon,
          defaultTitle: body.defaultTitle,
          markdown: body.markdown,
          defaultStatusKey: body.kind === 'task' ? (body.defaultStatusKey ?? null) : null,
          defaultPriorityKey: body.kind === 'task' ? (body.defaultPriorityKey ?? null) : null,
          createdById: auth.userId
        })
        .returning();

      return inserted[0]!;
    });

    return c.json({ template: mapTemplateRowToDto(createdRow) }, 201);
  });

  // DELETE /api/v1/templates/:templateId
  router.delete('/templates/:templateId', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const templateId = c.req.param('templateId');

    if (getBuiltinTemplateById(templateId)) {
      throw new AppError({
        status: 403,
        title: 'System Template Immutable',
        detail: 'Built-in system templates cannot be deleted.',
        errorCode: 'SYSTEM_TEMPLATE_IMMUTABLE'
      });
    }

    assertUuid(templateId, 'templateId');

    const rows = await deps.db
      .select()
      .from(templates)
      .where(and(eq(templates.id, templateId), eq(templates.workspaceId, auth.workspaceId)))
      .limit(1);

    const existing = rows[0];
    if (!existing) {
      throw new AppError({
        status: 404,
        title: 'Template Not Found',
        detail: 'Template does not exist in your workspace.',
        errorCode: 'TEMPLATE_NOT_FOUND'
      });
    }

    if (auth.role !== 'admin' && existing.createdById !== auth.userId) {
      throw new AppError({
        status: 403,
        title: 'Forbidden',
        detail: 'Only workspace admins or the template creator can delete this template.',
        errorCode: 'FORBIDDEN'
      });
    }

    await deps.db
      .delete(templates)
      .where(and(eq(templates.id, templateId), eq(templates.workspaceId, auth.workspaceId)));

    return c.json({ ok: true, id: templateId });
  });

  // POST /api/v1/templates/:templateId/apply
  router.post('/templates/:templateId/apply', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const templateId = c.req.param('templateId');
    const body = await parseJsonBody(c, ApplyTemplateSchema);

    let resolvedTemplate = getBuiltinTemplateById(templateId);
    if (!resolvedTemplate) {
      if (!UUID_REGEX.test(templateId)) {
        throw new AppError({
          status: 404,
          title: 'Template Not Found',
          detail: 'Template does not exist in your workspace.',
          errorCode: 'TEMPLATE_NOT_FOUND'
        });
      }
      const rows = await deps.db
        .select()
        .from(templates)
        .where(and(eq(templates.id, templateId), eq(templates.workspaceId, auth.workspaceId)))
        .limit(1);
      if (!rows[0]) {
        throw new AppError({
          status: 404,
          title: 'Template Not Found',
          detail: 'Template does not exist in your workspace.',
          errorCode: 'TEMPLATE_NOT_FOUND'
        });
      }
      resolvedTemplate = mapTemplateRowToDto(rows[0]);
    }

    const contentJson = safeMarkdownToTipTapDoc(resolvedTemplate.markdown);
    const plainText = extractPlainTextFromTipTap(contentJson);
    const resolvedTitle = body.title ?? resolvedTemplate.defaultTitle;

    if (resolvedTemplate.kind === 'page') {
      if (!body.spaceId) {
        throw new AppError({
          status: 422,
          title: 'Validation Failed',
          detail: 'spaceId is required when applying a page template.',
          errorCode: 'VALIDATION_ERROR',
          errors: { spaceId: ['spaceId is required when applying a page template.'] }
        });
      }

      const targetSpaceId = body.spaceId;
      const parentPageId = body.parentPageId ?? null;

      await assertSpaceAccess(deps.db, {
        workspaceId: auth.workspaceId,
        spaceId: targetSpaceId,
        userId: auth.userId,
        role: auth.role
      });

      const createdPage = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`page-tree:${auth.workspaceId}`}, 0))`);

        await assertSpaceAccess(tx, {
          workspaceId: auth.workspaceId,
          spaceId: targetSpaceId,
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

          if (!parentRows[0] || parentRows[0].deletedAt || parentRows[0].spaceId !== targetSpaceId) {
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
              eq(pages.spaceId, targetSpaceId),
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
                  eq(pages.spaceId, targetSpaceId),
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
            spaceId: targetSpaceId,
            parentPageId,
            title: resolvedTitle,
            icon: resolvedTemplate.icon || 'file-text',
            position,
            contentJson,
            plainText,
            createdById: auth.userId,
            updatedById: auth.userId
          })
          .returning();

        return inserted[0]!;
      });

      const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, createdPage.spaceId);
      deps.realtime.broadcastWorkspace(
        auth.workspaceId,
        {
          type: 'tree:changed',
          workspaceId: auth.workspaceId,
          spaceId: createdPage.spaceId
        },
        scope
      );

      return c.json({ kind: 'page' as const, page: stripPageYdoc(createdPage) }, 201);
    }

    // kind === 'task'
    if (!body.databaseId) {
      throw new AppError({
        status: 422,
        title: 'Validation Failed',
        detail: 'databaseId is required when applying a task template.',
        errorCode: 'VALIDATION_ERROR',
        errors: { databaseId: ['databaseId is required when applying a task template.'] }
      });
    }

    const targetDatabaseId = body.databaseId;
    const parsedStartDate = parseValidIsoTimestamp(body.startDate, 'startDate');
    const parsedDueDate = parseValidDueDate(body.dueDate);
    assertValidDateOrder(parsedStartDate ?? null, parsedDueDate ?? null);

    const createdTask = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      // Unlocked peek of target DB status options so we acquire the exact Level 3 kanban-col lock first
      const peekProps = await tx
        .select({ key: databaseProperties.key, configJson: databaseProperties.configJson })
        .from(databaseProperties)
        .where(
          and(eq(databaseProperties.databaseId, targetDatabaseId), inArray(databaseProperties.key, ['status', 'priority']))
        );

      const peekStatusOptions =
        (peekProps.find((p) => p.key === 'status')?.configJson as OptionConfig | undefined)?.options ??
        DEFAULT_STATUS_OPTIONS;
      const candidateStatusKey =
        body.statusKey !== undefined
          ? body.statusKey
          : resolvedTemplate.defaultStatusKey &&
              peekStatusOptions.some((o) => o.key === resolvedTemplate.defaultStatusKey)
            ? resolvedTemplate.defaultStatusKey
            : (peekStatusOptions[0]?.key ?? 'todo');

      // Level 3: Kanban column advisory lock before table row locks
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`kanban-col:${targetDatabaseId}:${candidateStatusKey}`}, 0))`
      );

      // Unlocked lookup of database spaceId -> Level 6 (spaces FOR SHARE) -> Level 7 (task_databases FOR SHARE)
      const initialDbRows = await tx
        .select({ spaceId: taskDatabases.spaceId })
        .from(taskDatabases)
        .where(
          and(
            eq(taskDatabases.id, targetDatabaseId),
            eq(taskDatabases.workspaceId, auth.workspaceId),
            isNull(taskDatabases.deletedAt)
          )
        )
        .limit(1);

      const expectedSpaceId = initialDbRows[0]?.spaceId;
      if (!expectedSpaceId) {
        throw new AppError({
          status: 404,
          title: 'Database Not Found',
          detail: 'Task database does not exist in this workspace.',
          errorCode: 'DATABASE_NOT_FOUND'
        });
      }

      const lockedSpaceRows = await tx
        .select({ id: spaces.id, isPrivate: spaces.isPrivate })
        .from(spaces)
        .where(and(eq(spaces.id, expectedSpaceId), eq(spaces.workspaceId, auth.workspaceId)))
        .for('share')
        .limit(1);

      const lockedSpace = lockedSpaceRows[0];
      if (!lockedSpace) {
        throw new AppError({
          status: 404,
          title: 'Database Not Found',
          detail: 'Task database does not exist in this workspace.',
          errorCode: 'DATABASE_NOT_FOUND'
        });
      }

      const dbRows = await tx
        .select()
        .from(taskDatabases)
        .where(
          and(
            eq(taskDatabases.id, targetDatabaseId),
            eq(taskDatabases.workspaceId, auth.workspaceId),
            isNull(taskDatabases.deletedAt)
          )
        )
        .for('share')
        .limit(1);

      const database = dbRows[0];
      if (!database) {
        throw new AppError({
          status: 404,
          title: 'Database Not Found',
          detail: 'Task database does not exist in this workspace.',
          errorCode: 'DATABASE_NOT_FOUND'
        });
      }
      if (database.spaceId !== expectedSpaceId) {
        throw new RetrySpaceLockError();
      }

      if (lockedSpace.isPrivate && auth.role !== 'admin') {
        const membership = await tx
          .select({ userId: spaceMembers.userId })
          .from(spaceMembers)
          .where(and(eq(spaceMembers.spaceId, lockedSpace.id), eq(spaceMembers.userId, auth.userId)))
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

      // Level 8: Lock database_properties FOR SHARE
      const lockedProps = await tx
        .select({ key: databaseProperties.key, configJson: databaseProperties.configJson })
        .from(databaseProperties)
        .where(
          and(eq(databaseProperties.databaseId, targetDatabaseId), inArray(databaseProperties.key, ['status', 'priority']))
        )
        .orderBy(asc(databaseProperties.id))
        .for('share');

      const statusOptions =
        (lockedProps.find((p) => p.key === 'status')?.configJson as OptionConfig | undefined)?.options ??
        DEFAULT_STATUS_OPTIONS;
      const priorityOptions =
        (lockedProps.find((p) => p.key === 'priority')?.configJson as OptionConfig | undefined)?.options ??
        DEFAULT_PRIORITY_OPTIONS;

      let finalStatusKey: string;
      if (body.statusKey !== undefined) {
        if (!statusOptions.some((o) => o.key === body.statusKey)) {
          throw new AppError({
            status: 422,
            title: 'Invalid Status Key',
            detail: `Status '${body.statusKey}' is not defined in this database schema.`,
            errorCode: 'INVALID_STATUS_KEY'
          });
        }
        finalStatusKey = body.statusKey;
      } else if (
        resolvedTemplate.defaultStatusKey &&
        statusOptions.some((o) => o.key === resolvedTemplate.defaultStatusKey)
      ) {
        finalStatusKey = resolvedTemplate.defaultStatusKey;
      } else {
        finalStatusKey = statusOptions[0]?.key ?? 'todo';
      }

      if (finalStatusKey !== candidateStatusKey) {
        throw new RetrySpaceLockError();
      }

      let finalPriorityKey: string;
      if (body.priorityKey !== undefined) {
        if (!priorityOptions.some((o) => o.key === body.priorityKey)) {
          throw new AppError({
            status: 422,
            title: 'Invalid Priority Key',
            detail: `Priority '${body.priorityKey}' is not defined in this database schema.`,
            errorCode: 'INVALID_PRIORITY_KEY'
          });
        }
        finalPriorityKey = body.priorityKey;
      } else if (
        resolvedTemplate.defaultPriorityKey &&
        priorityOptions.some((o) => o.key === resolvedTemplate.defaultPriorityKey)
      ) {
        finalPriorityKey = resolvedTemplate.defaultPriorityKey;
      } else {
        finalPriorityKey = priorityOptions[0]?.key ?? 'medium';
      }

      const lastInStatus = await tx
        .select({ position: databaseItems.position })
        .from(databaseItems)
        .innerJoin(pages, eq(pages.id, databaseItems.pageId))
        .where(
          and(
            eq(databaseItems.databaseId, targetDatabaseId),
            eq(databaseItems.statusKey, finalStatusKey),
            isNull(databaseItems.deletedAt),
            isNull(pages.deletedAt)
          )
        )
        .orderBy(sql`${databaseItems.position} COLLATE "C" DESC`)
        .limit(1);

      const position = await generateTailPositionWithRebalance({
        tx,
        table: 'database_items',
        lastPosition: lastInStatus[0]?.position ?? null,
        loadOrderedSiblings: () =>
          tx
            .select({ id: databaseItems.id })
            .from(databaseItems)
            .innerJoin(pages, eq(pages.id, databaseItems.pageId))
            .where(
              and(
                eq(databaseItems.databaseId, targetDatabaseId),
                eq(databaseItems.statusKey, finalStatusKey),
                isNull(databaseItems.deletedAt),
                isNull(pages.deletedAt)
              )
            )
            .orderBy(sql`${databaseItems.position} COLLATE "C" ASC`, asc(databaseItems.id))
      });

      const insertedPage = await tx
        .insert(pages)
        .values({
          workspaceId: auth.workspaceId,
          spaceId: database.spaceId,
          title: resolvedTitle,
          icon: resolvedTemplate.icon || 'check-square',
          position,
          contentJson,
          plainText,
          createdById: auth.userId,
          updatedById: auth.userId
        })
        .returning();

      const page = insertedPage[0]!;
      const insertedItem = await tx
        .insert(databaseItems)
        .values({
          databaseId: targetDatabaseId,
          pageId: page.id,
          statusKey: finalStatusKey,
          priorityKey: finalPriorityKey,
          assigneeId: null,
          startDate: parsedStartDate ?? null,
          dueDate: parsedDueDate ?? null,
          position
        })
        .returning();

      const item = insertedItem[0]!;

      return {
        spaceId: database.spaceId,
        page,
        item: {
          id: item.id,
          databaseId: item.databaseId,
          pageId: page.id,
          title: page.title,
          icon: page.icon,
          isLocked: page.isLocked,
          pageRowVersion: page.rowVersion,
          statusKey: item.statusKey,
          priorityKey: item.priorityKey,
          assigneeId: item.assigneeId,
          assignee: null,
          startDate: item.startDate ? item.startDate.toISOString() : null,
          dueDate: item.dueDate ? item.dueDate.toISOString() : null,
          position: item.position,
          rowVersion: item.rowVersion,
          openCommentCount: 0,
          customValues: {},
          createdAt: item.createdAt.toISOString(),
          updatedAt: item.updatedAt.toISOString()
        }
      };
    });

    const clientId = extractClientId(c);
    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, createdTask.spaceId);
    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'item:upserted',
        workspaceId: auth.workspaceId,
        databaseId: targetDatabaseId,
        itemId: createdTask.item.id,
        actorId: auth.userId,
        source: 'user',
        clientId
      },
      scope
    );

    return c.json({ kind: 'task' as const, item: createdTask.item, page: stripPageYdoc(createdTask.page) }, 201);
  });

  return router;
}
