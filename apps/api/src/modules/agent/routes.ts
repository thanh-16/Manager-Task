import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { type ZodTypeAny, type z } from 'zod';
import {
  AgentCreateCommentSchema,
  AgentPushPageSchema,
  AgentPushTaskSchema,
  AgentUpdatePageSchema,
  AgentUpdateTaskSchema,
  canonicalJsonSha256Hex,
  extractPlainTextFromTipTap,
  markdownToTipTapDoc,
  sanitizeTipTapDoc,
  tipTapDocToMarkdown,
  type TipTapDoc,
  type TipTapNode
} from '@teamdesk/shared';
import {
  agentIdempotencyRecords,
  comments,
  databaseItems,
  databaseProperties,
  pages,
  spaces,
  taskDatabases,
  users,
  workspaceMembers
} from '../../db/schema.js';
import { AppError, assertUuid, formatZodErrors } from '../../lib/errors.js';
import { AgentRateLimiter, type TrustedMcpDispatchMap } from '../../lib/agentRateLimit.js';
import { generateTailPositionWithRebalance } from '../../lib/fractionalRebalance.js';
import { stripPageYdoc } from '../../lib/pageSerializer.js';
import { resolveSpaceBroadcastScope, type YjsResetGuard } from '../../lib/realtimeBus.js';
import { getAgentKey, requireAgentKey, requireAgentScope } from '../../middleware/agentAuth.js';
import { createGlobalErrorHandler } from '../../middleware/errorHandler.js';
import {
  RetrySpaceLockError,
  assertValidDateOrder,
  parseValidDueDate,
  parseValidIsoTimestamp,
  validateItemStatusAndPriority
} from '../databases/routes.js';
import { listWorkspaceTemplates, parseTemplateKindFilter } from '../templates/routes.js';
import type { AgentKeyContext, AppDeps, AppEnv } from '../../types.js';

type DbTx = Parameters<Parameters<AppDeps['db']['transaction']>[0]>[0];

const MAX_APPENDED_DOC_BYTES = 1_048_576; // 1 MiB cap on resulting TipTap JSON document
const MAX_PAGE_NESTING_DEPTH = 32;

function parseIdempotencyHeader(c: Context): string {
  const idempotencyKey = (c.req.header('idempotency-key') || '').trim();
  if (idempotencyKey.length > 128) {
    throw new AppError({
      status: 400,
      title: 'Invalid Idempotency-Key',
      detail: 'Idempotency-Key header cannot exceed 128 characters.',
      errorCode: 'INVALID_IDEMPOTENCY_KEY'
    });
  }
  return idempotencyKey;
}

async function parseAgentJson<S extends ZodTypeAny>(
  c: Context,
  schema: S,
  validationDetail: string
): Promise<{ parsedRaw: unknown; data: z.infer<S> }> {
  const rawText = await c.req.text();
  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(rawText);
  } catch {
    throw new AppError({
      status: 400,
      title: 'Invalid JSON Body',
      detail: 'Request body must be valid JSON.',
      errorCode: 'INVALID_JSON'
    });
  }

  const parsed = schema.safeParse(parsedRaw);
  if (!parsed.success) {
    throw new AppError({
      status: 422,
      title: 'Validation Failed',
      detail: validationDetail,
      errorCode: 'VALIDATION_ERROR',
      errors: formatZodErrors(parsed.error)
    });
  }

  return { parsedRaw, data: parsed.data };
}

async function computeAgentRequestHash(
  method: string,
  pathPattern: string,
  params: Record<string, string>,
  parsedBody: unknown
): Promise<string> {
  try {
    return await canonicalJsonSha256Hex({
      method,
      pathPattern,
      params,
      body: parsedBody
    });
  } catch (err) {
    if (err instanceof RangeError) {
      throw new AppError({
        status: 422,
        title: 'Payload Too Deep',
        detail: 'Request JSON payload exceeds the maximum nesting depth of 64.',
        errorCode: 'PAYLOAD_TOO_DEEP'
      });
    }
    throw err;
  }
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

function isEmptyParagraphNode(node: TipTapNode | undefined): boolean {
  if (!node || node.type !== 'paragraph') return false;
  if (!Array.isArray(node.content) || node.content.length === 0) return true;
  return node.content.every((c) => c.type === 'text' && (!c.text || c.text.length === 0));
}

function mergeAndSanitizeAppendMarkdown(currentDoc: TipTapDoc, appendMarkdown: string): TipTapDoc {
  const currentNodes = Array.isArray(currentDoc.content) ? currentDoc.content : [];
  const strippedCurrent =
    currentNodes.length === 1 && isEmptyParagraphNode(currentNodes[0]) ? [] : currentNodes;

  if (!appendMarkdown.trim()) {
    return sanitizeTipTapDoc({
      type: 'doc',
      content: strippedCurrent.length > 0 ? strippedCurrent : currentNodes
    });
  }

  const appendedDoc = safeMarkdownToTipTapDoc(appendMarkdown);
  const merged = sanitizeTipTapDoc({
    type: 'doc',
    content: [...strippedCurrent, ...(appendedDoc.content || [])]
  });

  if (Buffer.byteLength(JSON.stringify(merged), 'utf8') > MAX_APPENDED_DOC_BYTES) {
    throw new AppError({
      status: 413,
      title: 'Payload Too Large',
      detail: 'Appending this content would exceed the 1 MiB maximum document size limit.',
      errorCode: 'PAYLOAD_TOO_LARGE'
    });
  }

  return merged;
}

/**
 * Enforces strict private-space & active-creator access for Agent API keys:
 * - Both public and private spaces require key.createdById to be an active user and active workspace member.
 * - Private spaces (is_private = true) additionally require explicit membership in space_members(space_id, user_id).
 */
function accessibleAgentSpaceFilter(key: AgentKeyContext) {
  return and(
    eq(spaces.workspaceId, key.workspaceId),
    sql`EXISTS (
      SELECT 1
      FROM workspace_members wm
      INNER JOIN users u
        ON u.id = wm.user_id
      WHERE wm.workspace_id = ${spaces.workspaceId}
        AND wm.user_id = ${key.createdById}
        AND wm.is_active = true
        AND u.is_active = true
    )`,
    sql`(
      ${spaces.isPrivate} = false
      OR EXISTS (
        SELECT 1
        FROM space_members sm
        WHERE sm.space_id = ${spaces.id}
          AND sm.user_id = ${key.createdById}
      )
    )`
  );
}

export async function runIdempotentAgentTx<TPayload extends Record<string, unknown>>(params: {
  db: AppDeps['db'];
  key: AgentKeyContext;
  idempotencyKey: string;
  requestHash: string;
  statusCode: ContentfulStatusCode;
  work: (tx: DbTx) => Promise<{ payload: TPayload; afterCommit?: () => void | Promise<void> }>;
}): Promise<{
  replayed: boolean;
  statusCode: ContentfulStatusCode;
  payload: Record<string, unknown>;
  afterCommit: (() => void | Promise<void>) | null;
}> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await params.db.transaction(async (tx) => {
        if (params.idempotencyKey) {
          const lockKey = `${params.key.apiKeyId}:${params.idempotencyKey}`;
          await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);

          // Remove expired record for this key and perform bounded cleanup of expired TTL entries
          await tx
            .delete(agentIdempotencyRecords)
            .where(
              and(
                eq(agentIdempotencyRecords.apiKeyId, params.key.apiKeyId),
                eq(agentIdempotencyRecords.idempotencyKey, params.idempotencyKey),
                sql`${agentIdempotencyRecords.expiresAt} <= NOW()`
              )
            );
          await tx.execute(sql`
            DELETE FROM agent_idempotency_records
            WHERE id IN (
              SELECT id FROM agent_idempotency_records
              WHERE expires_at <= NOW()
              ORDER BY id ASC
              LIMIT 50
              FOR UPDATE SKIP LOCKED
            )
          `);

          const existingIdem = await tx
            .select()
            .from(agentIdempotencyRecords)
            .where(
              and(
                eq(agentIdempotencyRecords.apiKeyId, params.key.apiKeyId),
                eq(agentIdempotencyRecords.idempotencyKey, params.idempotencyKey),
                sql`${agentIdempotencyRecords.expiresAt} > NOW()`
              )
            )
            .limit(1);

          if (existingIdem[0]) {
            if (existingIdem[0].requestHash !== params.requestHash) {
              throw new AppError({
                status: 409,
                title: 'Idempotency Conflict',
                detail: 'This Idempotency-Key was already used with a different request payload.',
                errorCode: 'IDEMPOTENCY_CONFLICT'
              });
            }
            return {
              replayed: true,
              statusCode: existingIdem[0].statusCode as ContentfulStatusCode,
              payload: existingIdem[0].responseJson as Record<string, unknown>,
              afterCommit: null
            };
          }
        }

        const result = await params.work(tx);

        if (params.idempotencyKey) {
          const inserted = await tx
            .insert(agentIdempotencyRecords)
            .values({
              apiKeyId: params.key.apiKeyId,
              idempotencyKey: params.idempotencyKey,
              requestHash: params.requestHash,
              statusCode: params.statusCode,
              responseJson: result.payload,
              expiresAt: sql`NOW() + INTERVAL '7 days'`
            })
            .onConflictDoNothing()
            .returning({ id: agentIdempotencyRecords.id });

          if (!inserted[0]) {
            const conflictRows = await tx
              .select()
              .from(agentIdempotencyRecords)
              .where(
                and(
                  eq(agentIdempotencyRecords.apiKeyId, params.key.apiKeyId),
                  eq(agentIdempotencyRecords.idempotencyKey, params.idempotencyKey),
                  sql`${agentIdempotencyRecords.expiresAt} > NOW()`
                )
              )
              .limit(1);

            if (!conflictRows[0] || conflictRows[0].requestHash !== params.requestHash) {
              throw new AppError({
                status: 409,
                title: 'Idempotency Conflict',
                detail: 'This Idempotency-Key was already used with a different request payload.',
                errorCode: 'IDEMPOTENCY_CONFLICT'
              });
            }
            return {
              replayed: true,
              statusCode: conflictRows[0].statusCode as ContentfulStatusCode,
              payload: conflictRows[0].responseJson as Record<string, unknown>,
              afterCommit: null
            };
          }
        }

        return {
          replayed: false,
          statusCode: params.statusCode,
          payload: result.payload,
          afterCommit: result.afterCommit ?? null
        };
      });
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
    detail: 'Target database space changed concurrently. Please retry.',
    errorCode: 'CONCURRENT_MODIFICATION'
  });
}

export interface AgentRouterOptions {
  rateLimiter?: AgentRateLimiter;
  trustedMcpDispatches?: TrustedMcpDispatchMap;
}

export function createAgentRouter(deps: AppDeps, options?: AgentRouterOptions): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  router.onError(createGlobalErrorHandler(deps.logger));
  const rateLimiter = options?.rateLimiter ?? new AgentRateLimiter(deps.config.agentMaxPerMinute ?? 120);
  const trustedMcpDispatches = options?.trustedMcpDispatches;
  const authMiddleware = requireAgentKey(deps);

  router.use('/agent/*', async (c, next) => {
    const trusted = trustedMcpDispatches?.get(c.req.raw);
    if (trusted) {
      c.set('agentKey', trusted.key);
      c.set('traceId', trusted.traceId);
      await next();
      return;
    }
    await authMiddleware(c, async () => {
      const key = getAgentKey(c);
      rateLimiter.consume(c, key.apiKeyId, 1);
      await next();
    });
  });

  async function resolveAssigneeByEmail(
    db: Pick<AppDeps['db'], 'select'>,
    workspaceId: string,
    email: string | null | undefined
  ): Promise<string | null> {
    if (!email) return null;
    const rows = await db
      .select({ userId: users.id })
      .from(users)
      .innerJoin(workspaceMembers, eq(workspaceMembers.userId, users.id))
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(users.email, email.toLowerCase()),
          eq(workspaceMembers.isActive, true),
          eq(users.isActive, true)
        )
      )
      .limit(1);
    if (!rows[0]) {
      throw new AppError({
        status: 422,
        title: 'Assignee Not Found',
        detail: `No active workspace member found with email '${email}'.`,
        errorCode: 'INVALID_ASSIGNEE'
      });
    }
    return rows[0].userId;
  }

  // GET /api/v1/agent/databases (Discovery endpoint for Antigravity)
  router.get('/agent/databases', requireAgentScope('tasks:read'), async (c) => {
    const key = getAgentKey(c);
    const dbs = await deps.db
      .select({
        id: taskDatabases.id,
        spaceId: taskDatabases.spaceId,
        name: taskDatabases.name,
        description: taskDatabases.description
      })
      .from(taskDatabases)
      .innerJoin(spaces, eq(spaces.id, taskDatabases.spaceId))
      .where(
        and(
          eq(taskDatabases.workspaceId, key.workspaceId),
          isNull(taskDatabases.deletedAt),
          accessibleAgentSpaceFilter(key)
        )
      )
      .orderBy(sql`${taskDatabases.position} COLLATE "C" ASC`);

    const dbIds = dbs.map((d) => d.id);
    const props =
      dbIds.length > 0
        ? await deps.db
            .select({
              databaseId: databaseProperties.databaseId,
              key: databaseProperties.key,
              configJson: databaseProperties.configJson
            })
            .from(databaseProperties)
            .where(inArray(databaseProperties.databaseId, dbIds))
        : [];

    const items = dbs.map((d) => ({
      ...d,
      statusOptions:
        (props.find((p) => p.databaseId === d.id && p.key === 'status')?.configJson as { options?: unknown[] } | undefined)
          ?.options ?? [],
      priorityOptions:
        (props.find((p) => p.databaseId === d.id && p.key === 'priority')?.configJson as { options?: unknown[] } | undefined)
          ?.options ?? []
    }));

    return c.json({ items });
  });

  // GET /api/v1/agent/spaces
  router.get('/agent/spaces', requireAgentScope('pages:read'), async (c) => {
    const key = getAgentKey(c);
    const items = await deps.db
      .select({ id: spaces.id, name: spaces.name, slug: spaces.slug, isPrivate: spaces.isPrivate })
      .from(spaces)
      .where(accessibleAgentSpaceFilter(key))
      .orderBy(sql`${spaces.position} COLLATE "C" ASC`);

    return c.json({ items });
  });

  // GET /api/v1/agent/templates (Built-in + workspace custom templates discovery; requires pages:read OR tasks:read)
  router.get('/agent/templates', async (c) => {
    const key = getAgentKey(c);
    if (!key.scopes.includes('pages:read') && !key.scopes.includes('tasks:read')) {
      throw new AppError({
        status: 403,
        title: 'Insufficient API Key Scope',
        detail: "This API key requires either 'pages:read' or 'tasks:read' scope.",
        errorCode: 'INSUFFICIENT_SCOPE'
      });
    }
    const kind = parseTemplateKindFilter(c.req.query('kind'));
    const items = await listWorkspaceTemplates(deps.db, key.workspaceId, kind);
    return c.json({ items });
  });

  // GET /api/v1/agent/tasks
  router.get('/agent/tasks', requireAgentScope('tasks:read'), async (c) => {
    const key = getAgentKey(c);
    const databaseId = c.req.query('databaseId')?.trim();
    const status = c.req.query('status')?.trim() || c.req.query('statusKey')?.trim();
    const priority = c.req.query('priority')?.trim() || c.req.query('priorityKey')?.trim();
    const qFilter = c.req.query('q')?.trim();
    const limitRaw = Number(c.req.query('limit') || 50);
    const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.trunc(limitRaw))) : 50;

    const conditions = [
      eq(taskDatabases.workspaceId, key.workspaceId),
      isNull(databaseItems.deletedAt),
      isNull(pages.deletedAt),
      isNull(taskDatabases.deletedAt),
      accessibleAgentSpaceFilter(key)!
    ];
    if (databaseId) {
      assertUuid(databaseId, 'databaseId');
      conditions.push(eq(databaseItems.databaseId, databaseId));
    }
    if (status) {
      conditions.push(eq(databaseItems.statusKey, status));
    }
    if (priority) {
      conditions.push(eq(databaseItems.priorityKey, priority));
    }
    if (qFilter) {
      const normRes = await deps.pool.query<{ unaccented: string }>(
        'SELECT public.immutable_unaccent($1) AS unaccented',
        [qFilter]
      );
      const unaccentQ = (normRes.rows[0]?.unaccented ?? qFilter).trim() || qFilter;
      const escapedQ = unaccentQ.replace(/[\\%_]/g, (ch) => `\\${ch}`);
      const pattern = `%${escapedQ}%`;
      conditions.push(
        sql`(public.immutable_unaccent(${pages.title}) ILIKE ${pattern} ESCAPE '\\' OR public.immutable_unaccent(${pages.plainText}) ILIKE ${pattern} ESCAPE '\\')`
      );
    }

    const rows = await deps.db
      .select({
        id: databaseItems.id,
        databaseId: databaseItems.databaseId,
        pageId: databaseItems.pageId,
        title: pages.title,
        statusKey: databaseItems.statusKey,
        priorityKey: databaseItems.priorityKey,
        startDate: databaseItems.startDate,
        dueDate: databaseItems.dueDate,
        assigneeEmail: users.email,
        assigneeName: users.displayName,
        contentJson: pages.contentJson,
        updatedAt: databaseItems.updatedAt
      })
      .from(databaseItems)
      .innerJoin(taskDatabases, eq(taskDatabases.id, databaseItems.databaseId))
      .innerJoin(spaces, eq(spaces.id, taskDatabases.spaceId))
      .innerJoin(pages, eq(pages.id, databaseItems.pageId))
      .leftJoin(users, eq(users.id, databaseItems.assigneeId))
      .where(and(...conditions))
      .orderBy(sql`${databaseItems.position} COLLATE "C" ASC`)
      .limit(limit);

    return c.json({
      items: rows.map((r) => ({
        id: r.id,
        databaseId: r.databaseId,
        pageId: r.pageId,
        title: r.title,
        statusKey: r.statusKey,
        priorityKey: r.priorityKey,
        startDate: r.startDate ? r.startDate.toISOString() : null,
        dueDate: r.dueDate,
        assigneeEmail: r.assigneeEmail,
        assigneeName: r.assigneeName,
        markdown: tipTapDocToMarkdown(r.contentJson as TipTapDoc),
        url: `/databases/${r.databaseId}?item=${r.id}`,
        updatedAt: r.updatedAt
      }))
    });
  });

  // POST /api/v1/agent/tasks (Idempotent Markdown Task Push + Live Kanban Broadcast)
  router.post('/agent/tasks', requireAgentScope('tasks:write'), async (c) => {
    const key = getAgentKey(c);
    const idempotencyKey = parseIdempotencyHeader(c);
    const { parsedRaw, data: body } = await parseAgentJson(
      c,
      AgentPushTaskSchema,
      'Agent task payload failed validation.'
    );
    const requestHash = await computeAgentRequestHash('POST', '/api/v1/agent/tasks', {}, parsedRaw);
    const parsedStartDate = parseValidIsoTimestamp(body.startDate, 'startDate');
    const parsedDueDate = parseValidDueDate(body.dueDate);
    assertValidDateOrder(parsedStartDate ?? null, parsedDueDate ?? null);

    const doc = safeMarkdownToTipTapDoc(body.markdown);
    const plainText = extractPlainTextFromTipTap(doc);

    const outcome = await runIdempotentAgentTx({
      db: deps.db,
      key,
      idempotencyKey,
      requestHash,
      statusCode: 201,
      work: async (tx) => {
        // Level 3: Acquire column advisory lock before any table row locks
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`kanban-col:${body.databaseId}:${body.statusKey}`}, 0))`
        );

        // Unlocked lookup of spaceId, then Level 6 (spaces FOR SHARE) -> Level 7 (task_databases FOR SHARE)
        const initialDbRows = await tx
          .select({ spaceId: taskDatabases.spaceId })
          .from(taskDatabases)
          .where(
            and(
              eq(taskDatabases.id, body.databaseId),
              eq(taskDatabases.workspaceId, key.workspaceId),
              isNull(taskDatabases.deletedAt)
            )
          )
          .limit(1);

        const expectedSpaceId = initialDbRows[0]?.spaceId;
        if (!expectedSpaceId) {
          throw new AppError({
            status: 404,
            title: 'Database Not Found',
            detail: 'Target database does not exist in this API key workspace.',
            errorCode: 'DATABASE_NOT_FOUND'
          });
        }

        const lockedSpaceRows = await tx
          .select({ id: spaces.id })
          .from(spaces)
          .where(and(eq(spaces.id, expectedSpaceId), eq(spaces.workspaceId, key.workspaceId)))
          .for('share')
          .limit(1);

        if (!lockedSpaceRows[0]) {
          throw new AppError({
            status: 404,
            title: 'Database Not Found',
            detail: 'Target database does not exist in this API key workspace.',
            errorCode: 'DATABASE_NOT_FOUND'
          });
        }

        const dbRows = await tx
          .select({
            id: taskDatabases.id,
            spaceId: taskDatabases.spaceId
          })
          .from(taskDatabases)
          .where(
            and(
              eq(taskDatabases.id, body.databaseId),
              eq(taskDatabases.workspaceId, key.workspaceId),
              isNull(taskDatabases.deletedAt)
            )
          )
          .for('share')
          .limit(1);

        const targetDb = dbRows[0];
        if (!targetDb) {
          throw new AppError({
            status: 404,
            title: 'Database Not Found',
            detail: 'Target database does not exist in this API key workspace.',
            errorCode: 'DATABASE_NOT_FOUND'
          });
        }

        if (targetDb.spaceId !== expectedSpaceId) {
          throw new RetrySpaceLockError();
        }

        const spaceRows = await tx
          .select({ id: spaces.id })
          .from(spaces)
          .where(and(eq(spaces.id, targetDb.spaceId), accessibleAgentSpaceFilter(key)))
          .limit(1);

        if (!spaceRows[0]) {
          throw new AppError({
            status: 404,
            title: 'Database Not Found',
            detail: 'Target database does not exist in this API key workspace.',
            errorCode: 'DATABASE_NOT_FOUND'
          });
        }

        // Level 8: Lock database_properties FOR SHARE inside status/priority validation
        await validateItemStatusAndPriority(tx as unknown as AppDeps['db'], targetDb.id, body.statusKey, body.priorityKey, {
          lockForShare: true
        });
        const assigneeId = await resolveAssigneeByEmail(tx, key.workspaceId, body.assigneeEmail);

        const lastInStatus = await tx
          .select({ position: databaseItems.position })
          .from(databaseItems)
          .innerJoin(pages, eq(pages.id, databaseItems.pageId))
          .where(
            and(
              eq(databaseItems.databaseId, targetDb.id),
              eq(databaseItems.statusKey, body.statusKey),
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
                  eq(databaseItems.databaseId, targetDb.id),
                  eq(databaseItems.statusKey, body.statusKey),
                  isNull(databaseItems.deletedAt),
                  isNull(pages.deletedAt)
                )
              )
              .orderBy(sql`${databaseItems.position} COLLATE "C" ASC`, asc(databaseItems.id))
        });

        const insertedPage = await tx
          .insert(pages)
          .values({
            workspaceId: key.workspaceId,
            spaceId: targetDb.spaceId,
            title: body.title,
            icon: 'check-square',
            position,
            contentJson: doc,
            plainText,
            createdById: key.createdById,
            updatedById: key.createdById
          })
          .returning();

        const page = insertedPage[0]!;
        const insertedItem = await tx
          .insert(databaseItems)
          .values({
            databaseId: targetDb.id,
            pageId: page.id,
            statusKey: body.statusKey,
            priorityKey: body.priorityKey,
            assigneeId,
            startDate: parsedStartDate ?? null,
            dueDate: parsedDueDate ?? null,
            position
          })
          .returning();

        const item = insertedItem[0]!;
        const responsePayload = {
          task: {
            id: item.id,
            databaseId: item.databaseId,
            pageId: page.id,
            title: page.title,
            statusKey: item.statusKey,
            priorityKey: item.priorityKey,
            assigneeId: item.assigneeId,
            startDate: item.startDate ? item.startDate.toISOString() : null,
            dueDate: item.dueDate,
            position: item.position,
            contentJson: page.contentJson,
            createdAt: item.createdAt
          },
          url: `/databases/${item.databaseId}?item=${item.id}`,
          pageUrl: `/pages/${page.id}`
        };

        return {
          payload: responsePayload,
          afterCommit: async () => {
            const scope = await resolveSpaceBroadcastScope(deps.db, key.workspaceId, targetDb.spaceId);
            deps.realtime.broadcastWorkspace(
              key.workspaceId,
              {
                type: 'item:upserted',
                workspaceId: key.workspaceId,
                databaseId: targetDb.id,
                itemId: item.id,
                actorId: key.createdById,
                source: 'agent',
                clientId: null
              },
              scope
            );
          }
        };
      }
    });

    if (outcome.replayed) {
      c.header('X-Idempotency-Replayed', 'true');
      return c.json(outcome.payload, outcome.statusCode);
    }

    await outcome.afterCommit?.();
    return c.json(outcome.payload, outcome.statusCode);
  });

  // PATCH /api/v1/agent/tasks/:taskId (Update status/props or append/replace Markdown spec, with Idempotency-Key)
  router.patch('/agent/tasks/:taskId', requireAgentScope('tasks:write'), async (c) => {
    const key = getAgentKey(c);
    const taskId = assertUuid(c.req.param('taskId'), 'taskId');
    const idempotencyKey = parseIdempotencyHeader(c);
    const { parsedRaw, data: body } = await parseAgentJson(
      c,
      AgentUpdateTaskSchema,
      'Task update payload failed validation.'
    );
    const requestHash = await computeAgentRequestHash('PATCH', '/api/v1/agent/tasks/:taskId', { taskId }, parsedRaw);
    const parsedStartDate = parseValidIsoTimestamp(body.startDate, 'startDate');
    const parsedDueDate = parseValidDueDate(body.dueDate);
    assertValidDateOrder(parsedStartDate ?? null, parsedDueDate ?? null);

    const modifiesContent = body.replaceMarkdown !== undefined || body.appendMarkdown !== undefined;
    let activeResetGuard: YjsResetGuard | undefined;
    let outcome: Awaited<ReturnType<typeof runIdempotentAgentTx>>;
    try {
      outcome = await runIdempotentAgentTx({
        db: deps.db,
        key,
        idempotencyKey,
        requestHash,
        statusCode: 200,
        work: async (tx) => {
          activeResetGuard?.abort();
          activeResetGuard = undefined;
          const now = new Date();
        // Step 1: Unlocked lookup to resolve parent databaseId & spaceId cleanly
        const targetMetaRows = await tx
          .select({
            databaseId: databaseItems.databaseId,
            spaceId: taskDatabases.spaceId,
            statusKey: databaseItems.statusKey
          })
          .from(databaseItems)
          .innerJoin(taskDatabases, eq(taskDatabases.id, databaseItems.databaseId))
          .where(
            and(
              eq(databaseItems.id, taskId),
              eq(taskDatabases.workspaceId, key.workspaceId),
              isNull(databaseItems.deletedAt),
              isNull(taskDatabases.deletedAt)
            )
          )
          .limit(1);

        const targetMeta = targetMetaRows[0];
        if (!targetMeta) {
          throw new AppError({ status: 404, title: 'Task Not Found', detail: 'Task was not found.', errorCode: 'ITEM_NOT_FOUND' });
        }

        // Level 3: Acquire sorted [sourceStatus, targetStatus] advisory locks BEFORE any table row locks when statusKey is supplied
        let lockedStatusSet: string[] | null = null;
        if (body.statusKey !== undefined) {
          const colKeys = [...new Set([targetMeta.statusKey, body.statusKey])].sort();
          lockedStatusSet = colKeys;
          for (const colKey of colKeys) {
            await tx.execute(
              sql`SELECT pg_advisory_xact_lock(hashtextextended(${`kanban-col:${targetMeta.databaseId}:${colKey}`}, 0))`
            );
          }
        }

        // Step 2 (Level 6): Lock spaces FOR SHARE BEFORE task_databases FOR SHARE
        const lockedSpaceRows = await tx
          .select({ id: spaces.id })
          .from(spaces)
          .where(and(eq(spaces.id, targetMeta.spaceId), eq(spaces.workspaceId, key.workspaceId)))
          .for('share')
          .limit(1);

        if (!lockedSpaceRows[0]) {
          throw new AppError({ status: 404, title: 'Task Not Found', detail: 'Task was not found.', errorCode: 'ITEM_NOT_FOUND' });
        }

        // Step 3 (Level 7): Lock task_databases FOR SHARE BEFORE database_items/pages FOR UPDATE
        const lockedDbRows = await tx
          .select({ id: taskDatabases.id, spaceId: taskDatabases.spaceId })
          .from(taskDatabases)
          .where(
            and(
              eq(taskDatabases.id, targetMeta.databaseId),
              eq(taskDatabases.workspaceId, key.workspaceId),
              isNull(taskDatabases.deletedAt)
            )
          )
          .for('share')
          .limit(1);

        const lockedDb = lockedDbRows[0];
        if (!lockedDb) {
          throw new AppError({ status: 404, title: 'Task Not Found', detail: 'Task was not found.', errorCode: 'ITEM_NOT_FOUND' });
        }

        if (lockedDb.spaceId !== targetMeta.spaceId) {
          throw new RetrySpaceLockError();
        }

        const accessibleSpaceRows = await tx
          .select({ id: spaces.id })
          .from(spaces)
          .where(and(eq(spaces.id, lockedDb.spaceId), accessibleAgentSpaceFilter(key)))
          .limit(1);

        if (!accessibleSpaceRows[0]) {
          throw new AppError({ status: 404, title: 'Task Not Found', detail: 'Task was not found.', errorCode: 'ITEM_NOT_FOUND' });
        }

        // Step 3 (Level 8): Lock database_properties FOR SHARE before database_items/pages FOR UPDATE when status/priority changes
        if (body.statusKey !== undefined || body.priorityKey !== undefined) {
          await tx
            .select({ id: databaseProperties.id })
            .from(databaseProperties)
            .where(and(eq(databaseProperties.databaseId, targetMeta.databaseId), inArray(databaseProperties.key, ['status', 'priority'])))
            .orderBy(asc(databaseProperties.id))
            .for('share');
        }

        // Step 4 (Level 9): Lock database_items ORDER BY id ASC FOR UPDATE BEFORE any rebalance or Level 10 pages lock
        const lockedItemRows = await tx
          .select({
            id: databaseItems.id,
            databaseId: databaseItems.databaseId,
            pageId: databaseItems.pageId,
            statusKey: databaseItems.statusKey,
            startDate: databaseItems.startDate,
            dueDate: databaseItems.dueDate
          })
          .from(databaseItems)
          .where(
            and(
              eq(databaseItems.id, taskId),
              eq(databaseItems.databaseId, targetMeta.databaseId),
              isNull(databaseItems.deletedAt)
            )
          )
          .orderBy(asc(databaseItems.id))
          .for('update')
          .limit(1);

        const lockedItem = lockedItemRows[0];
        if (!lockedItem) {
          throw new AppError({ status: 404, title: 'Task Not Found', detail: 'Task was not found.', errorCode: 'ITEM_NOT_FOUND' });
        }

        if (lockedStatusSet !== null && !lockedStatusSet.includes(lockedItem.statusKey)) {
          throw new RetrySpaceLockError();
        }

        // Enforce effective startDate <= dueDate against locked existing DB row before any rebalance or UPDATE
        const nextStartDate = body.startDate !== undefined ? (parsedStartDate ?? null) : lockedItem.startDate;
        const nextDueDate = body.dueDate !== undefined ? (parsedDueDate ?? null) : lockedItem.dueDate;
        assertValidDateOrder(nextStartDate, nextDueDate);

        // Fast pre-check of page lock status before running Level 9 rebalance (re-verified under Level 10 FOR UPDATE below)
        const peekPageRows = await tx
          .select({ id: pages.id, isLocked: pages.isLocked })
          .from(pages)
          .where(and(eq(pages.id, lockedItem.pageId), eq(pages.workspaceId, key.workspaceId), isNull(pages.deletedAt)))
          .limit(1);

        if (!peekPageRows[0]) {
          throw new AppError({ status: 404, title: 'Task Not Found', detail: 'Task was not found.', errorCode: 'ITEM_NOT_FOUND' });
        }
        if (peekPageRows[0].isLocked) {
          throw new AppError({
            status: 403,
            title: 'Task Locked',
            detail: 'Locked tasks cannot be modified by an agent.',
            errorCode: 'PAGE_LOCKED'
          });
        }

        await validateItemStatusAndPriority(
          tx as unknown as AppDeps['db'],
          lockedItem.databaseId,
          body.statusKey,
          body.priorityKey,
          { lockForShare: false }
        );
        const assigneeId =
          body.assigneeEmail !== undefined ? await resolveAssigneeByEmail(tx, key.workspaceId, body.assigneeEmail) : undefined;

        // Compute & (if needed) rebalance target column positions at Level 9 STRICTLY BEFORE Level 10 pages FOR UPDATE
        const itemPatch: Record<string, unknown> = {
          rowVersion: sql`${databaseItems.rowVersion} + 1`,
          updatedAt: now
        };
        if (body.statusKey !== undefined) {
          itemPatch.statusKey = body.statusKey;
          if (body.statusKey !== lockedItem.statusKey) {
            const lastInTargetCol = await tx
              .select({ position: databaseItems.position })
              .from(databaseItems)
              .innerJoin(pages, eq(pages.id, databaseItems.pageId))
              .where(
                and(
                  eq(databaseItems.databaseId, lockedItem.databaseId),
                  eq(databaseItems.statusKey, body.statusKey),
                  isNull(databaseItems.deletedAt),
                  isNull(pages.deletedAt),
                  ne(databaseItems.id, taskId)
                )
              )
              .orderBy(sql`${databaseItems.position} COLLATE "C" DESC`)
              .limit(1);

            itemPatch.position = await generateTailPositionWithRebalance({
              tx,
              table: 'database_items',
              lastPosition: lastInTargetCol[0]?.position ?? null,
              loadOrderedSiblings: () =>
                tx
                  .select({ id: databaseItems.id })
                  .from(databaseItems)
                  .innerJoin(pages, eq(pages.id, databaseItems.pageId))
                  .where(
                    and(
                      eq(databaseItems.databaseId, lockedItem.databaseId),
                      eq(databaseItems.statusKey, body.statusKey!),
                      isNull(databaseItems.deletedAt),
                      isNull(pages.deletedAt),
                      ne(databaseItems.id, taskId)
                    )
                  )
                  .orderBy(sql`${databaseItems.position} COLLATE "C" ASC`, asc(databaseItems.id))
            });
          }
        }
        if (body.priorityKey !== undefined) itemPatch.priorityKey = body.priorityKey;
        if (assigneeId !== undefined) itemPatch.assigneeId = assigneeId;
        if (body.startDate !== undefined) itemPatch.startDate = parsedStartDate ?? null;
        if (body.dueDate !== undefined) itemPatch.dueDate = parsedDueDate ?? null;

        if (modifiesContent) {
          activeResetGuard = deps.realtime.beginYjsReset?.(lockedItem.pageId);
        }

        // Step 5 (Level 10): Lock backing page FOR UPDATE AFTER all Level 9 database_items locks/rebalance complete
        const lockedPageRows = await tx
          .select({
            id: pages.id,
            title: pages.title,
            contentJson: pages.contentJson,
            isLocked: pages.isLocked,
            pageRowVersion: pages.rowVersion
          })
          .from(pages)
          .where(and(eq(pages.id, lockedItem.pageId), eq(pages.workspaceId, key.workspaceId), isNull(pages.deletedAt)))
          .orderBy(asc(pages.id))
          .for('update')
          .limit(1);

        const lockedPage = lockedPageRows[0];
        if (!lockedPage) {
          throw new AppError({ status: 404, title: 'Task Not Found', detail: 'Task was not found.', errorCode: 'ITEM_NOT_FOUND' });
        }

        const existing = {
          id: lockedItem.id,
          databaseId: lockedItem.databaseId,
          pageId: lockedItem.pageId,
          title: lockedPage.title,
          contentJson: lockedPage.contentJson,
          isLocked: lockedPage.isLocked,
          pageRowVersion: lockedPage.pageRowVersion
        };

        if (existing.isLocked) {
          throw new AppError({
            status: 403,
            title: 'Task Locked',
            detail: 'Locked tasks cannot be modified by an agent.',
            errorCode: 'PAGE_LOCKED'
          });
        }

        let nextDoc: TipTapDoc | undefined;
        if (body.replaceMarkdown !== undefined) {
          nextDoc = safeMarkdownToTipTapDoc(body.replaceMarkdown);
        } else if (body.appendMarkdown !== undefined) {
          const currentDoc = (existing.contentJson as TipTapDoc) || { type: 'doc', content: [] };
          nextDoc = mergeAndSanitizeAppendMarkdown(currentDoc, body.appendMarkdown);
        }

        const updatedItem = await tx
          .update(databaseItems)
          .set(itemPatch)
          .where(eq(databaseItems.id, taskId))
          .returning();

        const pageUpdated = body.title !== undefined || nextDoc !== undefined;
        let nextPageVersion = existing.pageRowVersion;
        if (pageUpdated) {
          const pagePatch: Record<string, unknown> = {
            rowVersion: sql`${pages.rowVersion} + 1`,
            updatedById: key.createdById,
            updatedAt: now
          };
          if (body.title !== undefined) pagePatch.title = body.title;
          if (nextDoc !== undefined) {
            pagePatch.contentJson = nextDoc;
            pagePatch.plainText = extractPlainTextFromTipTap(nextDoc);
            pagePatch.ydoc = null;
          }
          const p = await tx.update(pages).set(pagePatch).where(eq(pages.id, existing.pageId)).returning();
          nextPageVersion = p[0]!.rowVersion;
        }

        const updatedRow = updatedItem[0]!;
        const payload = {
          task: {
            ...updatedRow,
            startDate: updatedRow.startDate ? updatedRow.startDate.toISOString() : null,
            pageId: existing.pageId,
            title: body.title ?? existing.title,
            contentJson: nextDoc ?? existing.contentJson
          },
          url: `/databases/${existing.databaseId}?item=${taskId}`
        };

        return {
          payload,
          afterCommit: async () => {
            const scope = await resolveSpaceBroadcastScope(deps.db, key.workspaceId, lockedDb.spaceId);
            if (nextDoc !== undefined) {
              await activeResetGuard?.commit({
                workspaceId: key.workspaceId,
                rowVersion: nextPageVersion,
                reason: 'agent_update',
                actorId: key.createdById,
                scope
              });
            }
            deps.realtime.broadcastWorkspace(
              key.workspaceId,
              {
                type: 'item:upserted',
                workspaceId: key.workspaceId,
                databaseId: existing.databaseId,
                itemId: taskId,
                actorId: key.createdById,
                source: 'agent',
                clientId: null
              },
              scope
            );
            if (pageUpdated) {
              deps.realtime.broadcastPage(
                existing.pageId,
                {
                  type: 'page:updated',
                  workspaceId: key.workspaceId,
                  pageId: existing.pageId,
                  rowVersion: nextPageVersion,
                  actorId: key.createdById,
                  source: 'agent',
                  clientId: null
                },
                scope
              );
            }
          }
        };
      }
      });
    } catch (err) {
      activeResetGuard?.abort();
      throw err;
    }

    if (outcome.replayed) {
      activeResetGuard?.abort();
      c.header('X-Idempotency-Replayed', 'true');
      return c.json(outcome.payload, outcome.statusCode);
    }

    try {
      await outcome.afterCommit?.();
    } finally {
      activeResetGuard?.abort();
    }
    return c.json(outcome.payload, outcome.statusCode);
  });

  // GET /api/v1/agent/pages (List standalone non-task pages in accessible spaces)
  router.get('/agent/pages', requireAgentScope('pages:read'), async (c) => {
    const key = getAgentKey(c);
    const spaceId = c.req.query('spaceId')?.trim();
    const parentPageId = c.req.query('parentPageId')?.trim();
    const qFilter = c.req.query('q')?.trim();
    const limitRaw = Number(c.req.query('limit') || 50);
    const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.trunc(limitRaw))) : 50;

    const conditions = [
      eq(pages.workspaceId, key.workspaceId),
      isNull(pages.deletedAt),
      isNull(databaseItems.id),
      accessibleAgentSpaceFilter(key)!
    ];
    if (spaceId) {
      assertUuid(spaceId, 'spaceId');
      conditions.push(eq(pages.spaceId, spaceId));
    }
    if (parentPageId) {
      assertUuid(parentPageId, 'parentPageId');
      conditions.push(eq(pages.parentPageId, parentPageId));
    }
    if (qFilter) {
      const normRes = await deps.pool.query<{ unaccented: string }>(
        'SELECT public.immutable_unaccent($1) AS unaccented',
        [qFilter]
      );
      const unaccentQ = (normRes.rows[0]?.unaccented ?? qFilter).trim() || qFilter;
      const escapedQ = unaccentQ.replace(/[\\%_]/g, (ch) => `\\${ch}`);
      const pattern = `%${escapedQ}%`;
      conditions.push(
        sql`(public.immutable_unaccent(${pages.title}) ILIKE ${pattern} ESCAPE '\\' OR public.immutable_unaccent(${pages.plainText}) ILIKE ${pattern} ESCAPE '\\')`
      );
    }

    const rows = await deps.db
      .select({
        id: pages.id,
        spaceId: pages.spaceId,
        parentPageId: pages.parentPageId,
        title: pages.title,
        icon: pages.icon,
        position: pages.position,
        isLocked: pages.isLocked,
        rowVersion: pages.rowVersion,
        createdAt: pages.createdAt,
        updatedAt: pages.updatedAt
      })
      .from(pages)
      .innerJoin(spaces, eq(spaces.id, pages.spaceId))
      .leftJoin(databaseItems, eq(databaseItems.pageId, pages.id))
      .where(and(...conditions))
      .orderBy(sql`${pages.position} COLLATE "C" ASC`)
      .limit(limit);

    return c.json({
      items: rows.map((r) => ({
        ...r,
        url: `/pages/${r.id}`
      }))
    });
  });

  // GET /api/v1/agent/pages/:pageId (Read any accessible page with Markdown export)
  router.get('/agent/pages/:pageId', requireAgentScope('pages:read'), async (c) => {
    const key = getAgentKey(c);
    const pageId = assertUuid(c.req.param('pageId'), 'pageId');

    const rows = await deps.db
      .select({ page: pages })
      .from(pages)
      .innerJoin(spaces, eq(spaces.id, pages.spaceId))
      .where(
        and(
          eq(pages.id, pageId),
          eq(pages.workspaceId, key.workspaceId),
          isNull(pages.deletedAt),
          accessibleAgentSpaceFilter(key)
        )
      )
      .limit(1);

    const page = rows[0]?.page;
    if (!page) {
      throw new AppError({
        status: 404,
        title: 'Page Not Found',
        detail: 'Page was not found.',
        errorCode: 'PAGE_NOT_FOUND'
      });
    }

    return c.json({
      page: {
        ...stripPageYdoc(page),
        markdown: tipTapDocToMarkdown(page.contentJson as TipTapDoc)
      },
      url: `/pages/${page.id}`
    });
  });

  // POST /api/v1/agent/pages (Push Markdown Spec / ADR directly into Space)
  router.post('/agent/pages', requireAgentScope('pages:write'), async (c) => {
    const key = getAgentKey(c);
    const idempotencyKey = parseIdempotencyHeader(c);
    const { parsedRaw, data: body } = await parseAgentJson(
      c,
      AgentPushPageSchema,
      'Agent page payload failed validation.'
    );
    const requestHash = await computeAgentRequestHash('POST', '/api/v1/agent/pages', {}, parsedRaw);

    const doc = safeMarkdownToTipTapDoc(body.markdown);
    const plainText = extractPlainTextFromTipTap(doc);

    const outcome = await runIdempotentAgentTx({
      db: deps.db,
      key,
      idempotencyKey,
      requestHash,
      statusCode: 201,
      work: async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`page-tree:${key.workspaceId}`}, 0))`);

        // Level 6: Lock target space FOR SHARE before checking agent access and inserting page
        const lockedSpaceRows = await tx
          .select({ id: spaces.id })
          .from(spaces)
          .where(and(eq(spaces.id, body.spaceId), eq(spaces.workspaceId, key.workspaceId)))
          .for('share')
          .limit(1);

        if (!lockedSpaceRows[0]) {
          throw new AppError({
            status: 404,
            title: 'Space Not Found',
            detail: 'Target space not found.',
            errorCode: 'SPACE_NOT_FOUND'
          });
        }

        const spaceRows = await tx
          .select({ id: spaces.id })
          .from(spaces)
          .where(and(eq(spaces.id, body.spaceId), accessibleAgentSpaceFilter(key)))
          .limit(1);

        if (!spaceRows[0]) {
          throw new AppError({
            status: 404,
            title: 'Space Not Found',
            detail: 'Target space not found.',
            errorCode: 'SPACE_NOT_FOUND'
          });
        }

        if (body.parentPageId) {
          const parentRows = await tx
            .select({
              id: pages.id,
              spaceId: pages.spaceId,
              deletedAt: pages.deletedAt,
              databaseItemId: databaseItems.id
            })
            .from(pages)
            .leftJoin(databaseItems, eq(databaseItems.pageId, pages.id))
            .where(and(eq(pages.id, body.parentPageId), eq(pages.workspaceId, key.workspaceId)))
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
              WHERE id = ${body.parentPageId} AND workspace_id = ${key.workspaceId} AND deleted_at IS NULL
              UNION ALL
              SELECT p.id, p.parent_page_id, a.depth + 1, a.path || p.id
              FROM pages p
              INNER JOIN ancestors a ON p.id = a.parent_page_id
              WHERE p.workspace_id = ${key.workspaceId}
                AND p.deleted_at IS NULL
                AND a.depth < 256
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

        const parentPageId = body.parentPageId ?? null;
        const parentCond = parentPageId ? eq(pages.parentPageId, parentPageId) : isNull(pages.parentPageId);
        const tail = await tx
          .select({ position: pages.position })
          .from(pages)
          .where(
            and(
              eq(pages.workspaceId, key.workspaceId),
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
          lastPosition: tail[0]?.position ?? null,
          loadOrderedSiblings: () =>
            tx
              .select({ id: pages.id })
              .from(pages)
              .where(
                and(
                  eq(pages.workspaceId, key.workspaceId),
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
            workspaceId: key.workspaceId,
            spaceId: body.spaceId,
            parentPageId,
            title: body.title,
            icon: body.icon ?? 'file-text',
            position,
            contentJson: doc,
            plainText,
            createdById: key.createdById,
            updatedById: key.createdById
          })
          .returning();

        const page = inserted[0]!;
        const payload = { page: stripPageYdoc(page), url: `/pages/${page.id}` };

        return {
          payload,
          afterCommit: async () => {
            const scope = await resolveSpaceBroadcastScope(deps.db, key.workspaceId, body.spaceId);
            deps.realtime.broadcastWorkspace(
              key.workspaceId,
              {
                type: 'tree:changed',
                workspaceId: key.workspaceId,
                spaceId: body.spaceId
              },
              scope
            );
          }
        };
      }
    });

    if (outcome.replayed) {
      c.header('X-Idempotency-Replayed', 'true');
      return c.json(outcome.payload, outcome.statusCode);
    }

    await outcome.afterCommit?.();
    return c.json(outcome.payload, outcome.statusCode);
  });

  // PATCH /api/v1/agent/pages/:pageId (Update title/icon or append/replace Markdown, with Idempotency-Key)
  router.patch('/agent/pages/:pageId', requireAgentScope('pages:write'), async (c) => {
    const key = getAgentKey(c);
    const pageId = assertUuid(c.req.param('pageId'), 'pageId');
    const idempotencyKey = parseIdempotencyHeader(c);
    const { parsedRaw, data: body } = await parseAgentJson(
      c,
      AgentUpdatePageSchema,
      'Page update payload failed validation.'
    );
    const requestHash = await computeAgentRequestHash('PATCH', '/api/v1/agent/pages/:pageId', { pageId }, parsedRaw);

    const modifiesContent = body.replaceMarkdown !== undefined || body.appendMarkdown !== undefined;
    const resetGuard = modifiesContent ? deps.realtime.beginYjsReset?.(pageId) : undefined;
    let outcome: Awaited<ReturnType<typeof runIdempotentAgentTx>>;

    try {
      outcome = await runIdempotentAgentTx({
        db: deps.db,
        key,
        idempotencyKey,
        requestHash,
        statusCode: 200,
        work: async (tx) => {
          const now = new Date();
          // Unlocked lookup of page spaceId, then Level 6 (spaces FOR SHARE) -> Level 10 (pages FOR UPDATE)
          const initialPageRows = await tx
            .select({ spaceId: pages.spaceId })
            .from(pages)
            .where(and(eq(pages.id, pageId), eq(pages.workspaceId, key.workspaceId), isNull(pages.deletedAt)))
            .limit(1);

          const expectedSpaceId = initialPageRows[0]?.spaceId;
          if (!expectedSpaceId) {
            throw new AppError({
              status: 404,
              title: 'Page Not Found',
              detail: 'Page was not found.',
              errorCode: 'PAGE_NOT_FOUND'
            });
          }

          const lockedSpaceRows = await tx
            .select({ id: spaces.id })
            .from(spaces)
            .where(and(eq(spaces.id, expectedSpaceId), eq(spaces.workspaceId, key.workspaceId)))
            .for('share')
            .limit(1);

          if (!lockedSpaceRows[0]) {
            throw new AppError({
              status: 404,
              title: 'Page Not Found',
              detail: 'Page was not found.',
              errorCode: 'PAGE_NOT_FOUND'
            });
          }

          const accessibleSpaceRows = await tx
            .select({ id: spaces.id })
            .from(spaces)
            .where(and(eq(spaces.id, expectedSpaceId), accessibleAgentSpaceFilter(key)))
            .limit(1);

          if (!accessibleSpaceRows[0]) {
            throw new AppError({
              status: 404,
              title: 'Page Not Found',
              detail: 'Page was not found.',
              errorCode: 'PAGE_NOT_FOUND'
            });
          }

          const existingRows = await tx
            .select()
            .from(pages)
            .where(and(eq(pages.id, pageId), eq(pages.workspaceId, key.workspaceId), isNull(pages.deletedAt)))
            .orderBy(asc(pages.id))
            .for('update')
            .limit(1);

          const existing = existingRows[0];
          if (!existing) {
            throw new AppError({
              status: 404,
              title: 'Page Not Found',
              detail: 'Page was not found.',
              errorCode: 'PAGE_NOT_FOUND'
            });
          }
          if (existing.spaceId !== expectedSpaceId) {
            throw new RetrySpaceLockError();
          }
          if (existing.isLocked) {
            throw new AppError({
              status: 403,
              title: 'Page Locked',
              detail: 'Locked pages cannot be modified by an agent.',
              errorCode: 'PAGE_LOCKED'
            });
          }

          let nextDoc: TipTapDoc | undefined;
          if (body.replaceMarkdown !== undefined) {
            nextDoc = safeMarkdownToTipTapDoc(body.replaceMarkdown);
          } else if (body.appendMarkdown !== undefined) {
            const currentDoc = (existing.contentJson as TipTapDoc) || { type: 'doc', content: [] };
            nextDoc = mergeAndSanitizeAppendMarkdown(currentDoc, body.appendMarkdown);
          }

          const pagePatch: Record<string, unknown> = {
            rowVersion: sql`${pages.rowVersion} + 1`,
            updatedById: key.createdById,
            updatedAt: now
          };
          if (body.title !== undefined) pagePatch.title = body.title;
          if (body.icon !== undefined) pagePatch.icon = body.icon;
          if (nextDoc !== undefined) {
            pagePatch.contentJson = nextDoc;
            pagePatch.plainText = extractPlainTextFromTipTap(nextDoc);
            pagePatch.ydoc = null;
          }

          const updatedRows = await tx.update(pages).set(pagePatch).where(eq(pages.id, pageId)).returning();
          const updatedPage = updatedRows[0]!;

          const linkedRows = await tx
            .select({ id: databaseItems.id, databaseId: databaseItems.databaseId })
            .from(databaseItems)
            .where(and(eq(databaseItems.pageId, pageId), isNull(databaseItems.deletedAt)))
            .limit(1);
          const linkedTask = linkedRows[0] ?? null;

          return {
            payload: {
              page: stripPageYdoc(updatedPage),
              url: `/pages/${updatedPage.id}`
            },
            afterCommit: async () => {
              const scope = await resolveSpaceBroadcastScope(deps.db, key.workspaceId, updatedPage.spaceId);
              if (nextDoc !== undefined) {
                await resetGuard?.commit({
                  workspaceId: key.workspaceId,
                  rowVersion: updatedPage.rowVersion,
                  reason: 'agent_update',
                  actorId: key.createdById,
                  scope
                });
              }
              deps.realtime.broadcastPage(
                pageId,
                {
                  type: 'page:updated',
                  workspaceId: key.workspaceId,
                  pageId,
                  rowVersion: updatedPage.rowVersion,
                  actorId: key.createdById,
                  source: 'agent',
                  clientId: null
                },
                scope
              );
              if (!linkedTask && (body.title !== undefined || body.icon !== undefined)) {
                deps.realtime.broadcastWorkspace(
                  key.workspaceId,
                  {
                    type: 'tree:changed',
                    workspaceId: key.workspaceId,
                    spaceId: updatedPage.spaceId
                  },
                  scope
                );
              }
              if (linkedTask) {
                deps.realtime.broadcastWorkspace(
                  key.workspaceId,
                  {
                    type: 'item:upserted',
                    workspaceId: key.workspaceId,
                    databaseId: linkedTask.databaseId,
                    itemId: linkedTask.id,
                    actorId: key.createdById,
                    source: 'agent',
                    clientId: null
                  },
                  scope
                );
              }
            }
          };
        }
      });
    } catch (err) {
      resetGuard?.abort();
      throw err;
    }

    if (outcome.replayed) {
      resetGuard?.abort();
      c.header('X-Idempotency-Replayed', 'true');
      return c.json(outcome.payload, outcome.statusCode);
    }

    try {
      await outcome.afterCommit?.();
    } finally {
      resetGuard?.abort();
    }
    return c.json(outcome.payload, outcome.statusCode);
  });

  // POST /api/v1/agent/pages/:pageId/comments (Post comment/reply as Agent)
  router.post('/agent/pages/:pageId/comments', requireAgentScope('comments:write'), async (c) => {
    const key = getAgentKey(c);
    const pageId = assertUuid(c.req.param('pageId'), 'pageId');
    const idempotencyKey = parseIdempotencyHeader(c);
    const { parsedRaw, data: body } = await parseAgentJson(
      c,
      AgentCreateCommentSchema,
      'Comment payload failed validation.'
    );
    const requestHash = await computeAgentRequestHash(
      'POST',
      '/api/v1/agent/pages/:pageId/comments',
      { pageId },
      parsedRaw
    );

    const outcome = await runIdempotentAgentTx({
      db: deps.db,
      key,
      idempotencyKey,
      requestHash,
      statusCode: 201,
      work: async (tx) => {
        // Unlocked lookup of page spaceId, then Level 6 (spaces FOR SHARE) -> Level 10 (pages FOR SHARE)
        const initialPageRows = await tx
          .select({ spaceId: pages.spaceId })
          .from(pages)
          .where(and(eq(pages.id, pageId), eq(pages.workspaceId, key.workspaceId), isNull(pages.deletedAt)))
          .limit(1);

        const expectedSpaceId = initialPageRows[0]?.spaceId;
        if (!expectedSpaceId) {
          throw new AppError({
            status: 404,
            title: 'Page Not Found',
            detail: 'Page was not found.',
            errorCode: 'PAGE_NOT_FOUND'
          });
        }

        const lockedSpaceRows = await tx
          .select({ id: spaces.id })
          .from(spaces)
          .where(and(eq(spaces.id, expectedSpaceId), eq(spaces.workspaceId, key.workspaceId)))
          .for('share')
          .limit(1);

        if (!lockedSpaceRows[0]) {
          throw new AppError({
            status: 404,
            title: 'Page Not Found',
            detail: 'Page was not found.',
            errorCode: 'PAGE_NOT_FOUND'
          });
        }

        const accessibleSpaceRows = await tx
          .select({ id: spaces.id })
          .from(spaces)
          .where(and(eq(spaces.id, expectedSpaceId), accessibleAgentSpaceFilter(key)))
          .limit(1);

        if (!accessibleSpaceRows[0]) {
          throw new AppError({
            status: 404,
            title: 'Page Not Found',
            detail: 'Page was not found.',
            errorCode: 'PAGE_NOT_FOUND'
          });
        }

        const pageRows = await tx
          .select({ id: pages.id, spaceId: pages.spaceId })
          .from(pages)
          .where(and(eq(pages.id, pageId), eq(pages.workspaceId, key.workspaceId), isNull(pages.deletedAt)))
          .orderBy(asc(pages.id))
          .for('share')
          .limit(1);

        const lockedPage = pageRows[0];
        if (!lockedPage) {
          throw new AppError({
            status: 404,
            title: 'Page Not Found',
            detail: 'Page was not found.',
            errorCode: 'PAGE_NOT_FOUND'
          });
        }
        if (lockedPage.spaceId !== expectedSpaceId) {
          throw new RetrySpaceLockError();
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
              authorId: key.createdById,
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

        const comment = inserted[0]!;
        const [authorRows, linkedRows] = await Promise.all([
          tx
            .select({
              id: users.id,
              displayName: users.displayName,
              email: users.email
            })
            .from(users)
            .where(eq(users.id, key.createdById))
            .limit(1),
          tx
            .select({ id: databaseItems.id, databaseId: databaseItems.databaseId })
            .from(databaseItems)
            .where(and(eq(databaseItems.pageId, pageId), isNull(databaseItems.deletedAt)))
            .limit(1)
        ]);

        const author = authorRows[0] ?? {
          id: key.createdById,
          displayName: key.name,
          email: ''
        };
        const linkedTask = linkedRows[0] ?? null;

        return {
          payload: {
            comment: {
              ...comment,
              author
            },
            url: `/pages/${pageId}`
          },
          afterCommit: async () => {
            const scope = await resolveSpaceBroadcastScope(deps.db, key.workspaceId, lockedPage.spaceId);
            deps.realtime.broadcastPage(
              pageId,
              {
                type: 'comment:created',
                workspaceId: key.workspaceId,
                pageId,
                commentId: comment.id,
                actorId: key.createdById,
                source: 'agent',
                clientId: null
              },
              scope
            );
            if (linkedTask) {
              deps.realtime.broadcastWorkspace(
                key.workspaceId,
                {
                  type: 'item:upserted',
                  workspaceId: key.workspaceId,
                  databaseId: linkedTask.databaseId,
                  itemId: linkedTask.id,
                  actorId: key.createdById,
                  source: 'agent',
                  clientId: null
                },
                scope
              );
            }
          }
        };
      }
    });

    if (outcome.replayed) {
      c.header('X-Idempotency-Replayed', 'true');
      return c.json(outcome.payload, outcome.statusCode);
    }

    await outcome.afterCommit?.();
    return c.json(outcome.payload, outcome.statusCode);
  });

  return router;
}
