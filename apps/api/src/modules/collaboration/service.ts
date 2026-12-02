import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import type { Context } from 'hono';
import type { z } from 'zod';
import {
  addDaysDateOnly,
  formatDateOnlyVi,
  getTodayDateOnlyUtc7,
  sanitizeTipTapDoc,
  type ActivityEntityType,
  type ActivityLogDto,
  type NotificationActorDto,
  type NotificationDto,
  type NotificationType,
  type PageVersionDetailDto,
  type PageVersionSnapshotReason,
  type PageVersionSummaryDto,
  type WorkspaceRole
} from '@teamdesk/shared';
import {
  activityLogs,
  databaseItems,
  notifications,
  pages,
  spaceMembers,
  spaces,
  taskDatabases,
  users,
  workspaceMembers
} from '../../db/schema.js';
import { AppError, formatZodErrors } from '../../lib/errors.js';
import type { RealtimePublisher } from '../../lib/realtimeBus.js';
import type { AppDeps, AuthContext } from '../../types.js';
import { RetrySpaceLockError, canAccessSpaceFilter, runDbTransactionWithSpaceRetry } from '../spaces/routes.js';

export type CollaborationDb = Pick<AppDeps['db'], 'select' | 'insert' | 'update' | 'execute'>;

export interface AccessibleWorkspaceMember {
  userId: string;
  displayName: string;
  email: string;
  role: string;
}

export interface ActivityLogInsertInput {
  workspaceId: string;
  actorUserId: string | null;
  entityType: ActivityEntityType;
  pageId?: string | null;
  databaseId?: string | null;
  itemId?: string | null;
  action: string;
  summary: string;
  detailsJson?: Record<string, unknown>;
  createdAt?: Date;
}

export interface NotificationInsertInput {
  workspaceId: string;
  recipientUserId: string;
  actorUserId: string | null;
  type: NotificationType;
  title: string;
  body: string;
  pageId?: string | null;
  databaseId?: string | null;
  itemId?: string | null;
  commentId?: string | null;
  dedupeKey?: string | null;
  createdAt?: Date;
}

export interface InsertedNotificationRow {
  id: string;
  workspaceId: string;
  recipientUserId: string;
  actorUserId: string | null;
  type: NotificationType;
  title: string;
  pageId: string | null;
  databaseId: string | null;
  itemId: string | null;
  commentId: string | null;
}

export const COMPLETED_STATUS_KEYS = new Set([
  'done',
  'completed',
  'complete',
  'closed',
  'cancelled',
  'canceled',
  'hoan_thanh'
]);

export interface LockedLinkedTask {
  itemId: string;
  databaseId: string;
}

export interface LockedAccessiblePageResult {
  page: typeof pages.$inferSelect;
  space: typeof spaces.$inferSelect;
  linkedTask: LockedLinkedTask | null;
}

/**
 * Acquires row locks in strict global deadlock-prevention DAG order for active pages
 * that may be 1-to-1 backing pages of a database task item:
 *   Level 6 (`spaces` ORDER BY id ASC FOR SHARE)
 *   -> Level 7 (`task_databases` ORDER BY id ASC FOR SHARE, if linked)
 *   -> Level 9 (`database_items` ORDER BY id ASC FOR SHARE, if linked)
 *   -> Level 10 (`pages` ORDER BY id ASC FOR UPDATE / FOR SHARE)
 *
 * Must be executed inside `runDbTransactionWithSpaceRetry`.
 * Re-verifies `spaceId` and `databaseId` after locking so concurrent cross-space moves
 * trigger `RetrySpaceLockError`, preventing reverse-DAG FK deadlocks (`40P01`) and
 * cross-space privacy TOCTOU windows.
 */
export async function lockAccessiblePageWithLinkedTask(
  tx: Pick<AppDeps['db'], 'select'>,
  params: {
    workspaceId: string;
    pageId: string;
    userId: string;
    role: WorkspaceRole;
    pageLockMode: 'update' | 'share';
    notFoundErrorCode?: string;
    notFoundTitle?: string;
    notFoundDetail?: string;
    forbiddenDetail?: string;
  }
): Promise<LockedAccessiblePageResult> {
  const createNotFoundError = () =>
    new AppError({
      status: 404,
      title: params.notFoundTitle ?? 'Page Not Found',
      detail: params.notFoundDetail ?? 'Page does not exist or has been moved to trash.',
      errorCode: params.notFoundErrorCode ?? 'PAGE_NOT_FOUND'
    });

  // 1. Unlocked discovery of active page and any active linked task + parent database
  const discoveredPageRows = await tx
    .select({ id: pages.id, spaceId: pages.spaceId, deletedAt: pages.deletedAt })
    .from(pages)
    .where(and(eq(pages.id, params.pageId), eq(pages.workspaceId, params.workspaceId), isNull(pages.deletedAt)))
    .limit(1);

  const discoveredPage = discoveredPageRows[0];
  if (!discoveredPage || discoveredPage.deletedAt !== null) {
    throw createNotFoundError();
  }

  const discoveredLinkedRows = await tx
    .select({
      itemId: databaseItems.id,
      databaseId: databaseItems.databaseId,
      dbSpaceId: taskDatabases.spaceId
    })
    .from(databaseItems)
    .innerJoin(taskDatabases, eq(taskDatabases.id, databaseItems.databaseId))
    .where(
      and(
        eq(databaseItems.pageId, params.pageId),
        eq(taskDatabases.workspaceId, params.workspaceId),
        isNull(databaseItems.deletedAt),
        isNull(taskDatabases.deletedAt)
      )
    )
    .limit(1);

  const discoveredLinked = discoveredLinkedRows[0] ?? null;

  // 2. Level 6 (spaces): lock distinct involved spaces in ORDER BY id ASC FOR SHARE
  const spaceIds = [
    ...new Set([discoveredPage.spaceId, ...(discoveredLinked ? [discoveredLinked.dbSpaceId] : [])])
  ].sort();

  const lockedSpaces = await tx
    .select()
    .from(spaces)
    .where(and(inArray(spaces.id, spaceIds), eq(spaces.workspaceId, params.workspaceId)))
    .orderBy(asc(spaces.id))
    .for('share');

  const pageSpace = lockedSpaces.find((s) => s.id === discoveredPage.spaceId);
  if (!pageSpace) {
    throw createNotFoundError();
  }

  if (pageSpace.isPrivate && params.role !== 'admin') {
    const membership = await tx
      .select({ userId: spaceMembers.userId })
      .from(spaceMembers)
      .where(and(eq(spaceMembers.spaceId, pageSpace.id), eq(spaceMembers.userId, params.userId)))
      .limit(1);

    if (!membership[0]) {
      throw new AppError({
        status: 403,
        title: 'Private Space Access Denied',
        detail: params.forbiddenDetail ?? 'You do not have access to this private space.',
        errorCode: 'SPACE_FORBIDDEN'
      });
    }
  }

  // 3. Level 7 (task_databases) & 4. Level 9 (database_items): lock FOR SHARE in DAG order
  let linkedTask: LockedLinkedTask | null = null;
  if (discoveredLinked) {
    const lockedDbRows = await tx
      .select({
        id: taskDatabases.id,
        spaceId: taskDatabases.spaceId,
        deletedAt: taskDatabases.deletedAt
      })
      .from(taskDatabases)
      .where(and(eq(taskDatabases.id, discoveredLinked.databaseId), eq(taskDatabases.workspaceId, params.workspaceId)))
      .orderBy(asc(taskDatabases.id))
      .for('share')
      .limit(1);

    const lockedDb = lockedDbRows[0];
    if (lockedDb) {
      if (lockedDb.spaceId !== discoveredLinked.dbSpaceId) {
        throw new RetrySpaceLockError();
      }
      if (lockedDb.deletedAt === null) {
        const lockedItemRows = await tx
          .select({
            id: databaseItems.id,
            databaseId: databaseItems.databaseId,
            pageId: databaseItems.pageId,
            deletedAt: databaseItems.deletedAt
          })
          .from(databaseItems)
          .where(eq(databaseItems.id, discoveredLinked.itemId))
          .orderBy(asc(databaseItems.id))
          .for('share')
          .limit(1);

        const lockedItem = lockedItemRows[0];
        if (lockedItem) {
          if (lockedItem.databaseId !== discoveredLinked.databaseId) {
            throw new RetrySpaceLockError();
          }
          if (lockedItem.deletedAt === null && lockedItem.pageId === params.pageId) {
            linkedTask = { itemId: lockedItem.id, databaseId: lockedItem.databaseId };
          }
        }
      }
    }
  }

  // 5. Level 10 (pages): lock pages(pageId) FOR UPDATE or FOR SHARE and verify spaceId
  const lockedPageRows = await tx
    .select()
    .from(pages)
    .where(and(eq(pages.id, params.pageId), eq(pages.workspaceId, params.workspaceId), isNull(pages.deletedAt)))
    .orderBy(asc(pages.id))
    .for(params.pageLockMode)
    .limit(1);

  const lockedPage = lockedPageRows[0];
  if (!lockedPage) {
    throw createNotFoundError();
  }
  if (lockedPage.spaceId !== discoveredPage.spaceId) {
    throw new RetrySpaceLockError();
  }

  return { page: lockedPage, space: pageSpace, linkedTask };
}

/**
 * Level 14 pre-lock before hard-delete ON DELETE CASCADE operations on spaces, pages,
 * task_databases, or comments. Acquires `ORDER BY id ASC FOR UPDATE` on all matching
 * notifications rows so cascading deletes never AB-BA deadlock with `POST /notifications/read-all`.
 */
export async function lockNotificationsForCascadeDelete(
  tx: Pick<AppDeps['db'], 'select'>,
  params: {
    workspaceId: string;
    pageIds?: string[];
    databaseIds?: string[];
    itemIds?: string[];
    commentIds?: string[];
  }
): Promise<string[]> {
  const orConditions: SQL[] = [];
  if (params.pageIds && params.pageIds.length > 0) {
    orConditions.push(inArray(notifications.pageId, params.pageIds));
  }
  if (params.databaseIds && params.databaseIds.length > 0) {
    orConditions.push(inArray(notifications.databaseId, params.databaseIds));
  }
  if (params.itemIds && params.itemIds.length > 0) {
    orConditions.push(inArray(notifications.itemId, params.itemIds));
  }
  if (params.commentIds && params.commentIds.length > 0) {
    orConditions.push(inArray(notifications.commentId, params.commentIds));
  }
  if (orConditions.length === 0) return [];

  const targetMatch = orConditions.length === 1 ? orConditions[0]! : or(...orConditions)!;
  const rows = await tx
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(eq(notifications.workspaceId, params.workspaceId), targetMatch))
    .orderBy(asc(notifications.id))
    .for('update');

  return rows.map((r) => r.id);
}

export function truncateText(value: string, maxLen: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLen) return trimmed;
  if (maxLen <= 1) return trimmed.slice(0, maxLen);
  return `${trimmed.slice(0, maxLen - 1).trimEnd()}…`;
}

export function toIsoString(value: Date | string | null | undefined): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  return value;
}

export function formatActor(
  id: string | null | undefined,
  displayName: string | null | undefined,
  email: string | null | undefined
): NotificationActorDto | null {
  if (!id) return null;
  return {
    id,
    displayName: displayName ?? '',
    email: email ?? ''
  };
}

export function parseQueryWithSchema<T>(c: Context, schema: z.ZodType<T>): T {
  const rawQuery = c.req.query();
  const parsed = schema.safeParse(rawQuery);
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      title: 'Invalid Query Parameters',
      detail: 'One or more query parameters are invalid.',
      errorCode: 'INVALID_QUERY_PARAM',
      errors: formatZodErrors(parsed.error)
    });
  }
  return parsed.data;
}

export async function parseOptionalJsonBody<T>(c: Context, schema: z.ZodType<T>, defaultValue: T): Promise<T> {
  const rawText = await c.req.text();
  if (!rawText || rawText.trim().length === 0) {
    return defaultValue;
  }
  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(rawText);
  } catch {
    throw new AppError({
      status: 400,
      title: 'Malformed JSON Body',
      detail: 'Request body must be valid JSON.',
      errorCode: 'INVALID_JSON'
    });
  }
  const result = schema.safeParse(parsedRaw);
  if (!result.success) {
    throw new AppError({
      status: 422,
      title: 'Validation Failed',
      detail: 'Request payload did not pass validation.',
      errorCode: 'VALIDATION_ERROR',
      errors: formatZodErrors(result.error)
    });
  }
  return result.data;
}

const NON_ASCII_RE = /[^\x00-\x7f]/;

export function foldVietnamese(input: string): string {
  if (!NON_ASCII_RE.test(input)) {
    return input.toLowerCase();
  }
  return input
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function isAsciiLowerAlphaNum(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
}

function isPreAtBlockingChar(code: number): boolean {
  // /[a-z0-9._%+@-]/
  return (
    isAsciiLowerAlphaNum(code) ||
    code === 46 || // '.'
    code === 95 || // '_'
    code === 37 || // '%'
    code === 43 || // '+'
    code === 64 || // '@'
    code === 45 // '-'
  );
}

function isPostTokenBlockingChar(code: number): boolean {
  // '@' || /[a-z0-9_]/
  return isAsciiLowerAlphaNum(code) || code === 95 || code === 64;
}

function isPlusImmediateBlockingChar(code: number): boolean {
  // /[a-z0-9@._%-]/
  return isPreAtBlockingChar(code) && code !== 43;
}

function isPlusEmailTailChar(code: number): boolean {
  // /[a-z0-9._%+-]/
  return isPreAtBlockingChar(code) && code !== 64;
}

interface MentionTrieNode {
  edge: string;
  children?: Map<string, MentionTrieNode>;
  userIds?: string[];
  hasAt?: boolean;
}

function insertMentionToken(root: MentionTrieNode, token: string, userId: string): void {
  const tokenLen = token.length;
  const tokenHasAt = token.includes('@');
  let node = root;
  let offset = 0;

  while (offset < tokenLen) {
    const firstChar = token[offset]!;
    const children = node.children;
    if (!children) {
      node.children = new Map([
        [firstChar, { edge: token.slice(offset), userIds: [userId], hasAt: tokenHasAt }]
      ]);
      return;
    }

    const child = children.get(firstChar);
    if (!child) {
      children.set(firstChar, { edge: token.slice(offset), userIds: [userId], hasAt: tokenHasAt });
      return;
    }

    const edge = child.edge;
    const edgeLen = edge.length;
    const maxCommon = edgeLen < tokenLen - offset ? edgeLen : tokenLen - offset;
    let common = 1;
    while (common < maxCommon && edge.charCodeAt(common) === token.charCodeAt(offset + common)) {
      common++;
    }

    if (common === edgeLen) {
      node = child;
      offset += common;
    } else {
      const existingRemainder: MentionTrieNode = {
        edge: edge.slice(common),
        children: child.children,
        userIds: child.userIds,
        hasAt: child.hasAt
      };
      child.edge = edge.slice(0, common);
      child.children = new Map([[existingRemainder.edge[0]!, existingRemainder]]);
      child.userIds = undefined;
      child.hasAt = undefined;

      offset += common;
      if (offset === tokenLen) {
        child.userIds = [userId];
        child.hasAt = tokenHasAt;
        return;
      }

      const newLeaf: MentionTrieNode = {
        edge: token.slice(offset),
        userIds: [userId],
        hasAt: tokenHasAt
      };
      child.children.set(newLeaf.edge[0]!, newLeaf);
      return;
    }
  }

  if (!node.userIds) {
    node.userIds = [userId];
  } else {
    node.userIds.push(userId);
  }
  if (tokenHasAt) {
    node.hasAt = true;
  }
}

/**
 * Detects @mentioned workspace members in free-form comment text.
 * - Pre-@ boundary blocks false matches inside email addresses like `foo@member.com` and double-`@` (`@@member`).
 * - Uses a compact Radix Prefix Trie with lossless 2-char pre-filtering and O(N)-total memoized plus-tail
 *   detection to eliminate O(N*M) and O(N^2) CPU DoS on same-initial workspaces and `@`/`+`-dense text.
 * - Runs longest-prefix matching across ALL space-accessible members first, then filters `options.excludeUserId`
 *   so self-mentions with overlapping prefixes (e.g., author `An Nguyen` writing `@An Nguyen`) never fall back to `An`.
 * - Post-token boundary rejects continuing identifier/domain/plus-addressed-email tokens
 *   (`@member.com`, `@member2`, `@member@evil.com`, `@member+tag@evil.com`) while allowing punctuation
 *   (`@member.`, `@member,`, `@Minh Anh!`, `(@member)`).
 */
export function detectMentionedUserIdsInText(
  text: string,
  members: AccessibleWorkspaceMember[],
  options?: { excludeUserId?: string }
): string[] {
  if (!text || !text.includes('@') || members.length === 0) return [];

  const foldedBody = foldVietnamese(text);
  const bodyLen = foldedBody.length;

  // 1. Collect valid `@` start indices and needed 2-char prefixes in O(N).
  //    Every candidate token has minLen >= 2, so `@` with < 2 trailing chars cannot match.
  const validAtIndices: number[] = [];
  const neededFirst2 = new Set<string>();
  for (let i = foldedBody.indexOf('@'); i !== -1; i = foldedBody.indexOf('@', i + 1)) {
    if (i + 2 >= bodyLen) break;
    // Pre-@ boundary: reject email/handle prefix characters (`foo@member.com`) and double-`@` (`@@member`)
    if (i > 0 && isPreAtBlockingChar(foldedBody.charCodeAt(i - 1))) {
      continue;
    }
    validAtIndices.push(i);
    neededFirst2.add(foldedBody.slice(i + 1, i + 3));
  }
  if (validAtIndices.length === 0) return [];

  // 2. Build compact Radix Prefix Trie containing only candidates matching a needed 2-char prefix.
  const root: MentionTrieNode = { edge: '' };
  for (const member of members) {
    const seenForMember: string[] = [];
    const addCandidate = (raw: string | undefined, minLen: number) => {
      if (!raw) return;
      const folded = foldVietnamese(raw.trim());
      if (
        folded.length < minLen ||
        !neededFirst2.has(folded.slice(0, 2)) ||
        seenForMember.includes(folded)
      ) {
        return;
      }
      seenForMember.push(folded);
      insertMentionToken(root, folded, member.userId);
    };

    addCandidate(member.email, 3);
    addCandidate(member.displayName, 2);
    const baseName = member.displayName.replace(/\s*\([^)]*\)\s*$/, '').trim();
    if (baseName && baseName !== member.displayName.trim()) {
      addCandidate(baseName, 2);
    }
    const localPart = member.email.split('@')[0]?.trim();
    if (localPart) {
      addCandidate(localPart, 2);
    }
  }

  if (!root.children) return [];

  // 3. Lazy O(N)-total memoized plus-tail `@` detector across ALL afterIdx values in foldedBody.
  //    0 = unknown, 1 = false, 2 = true. Each index transitions from 0 at most once (<= 2N work total).
  let plusEndsWithAtCache: Uint8Array | null = null;
  const hasEmailAtAfterPlusMemo = (plusIdx: number): boolean => {
    if (!plusEndsWithAtCache) {
      plusEndsWithAtCache = new Uint8Array(bodyLen);
    }
    const cached = plusEndsWithAtCache[plusIdx]!;
    if (cached !== 0) {
      return cached === 2;
    }
    let k = plusIdx + 1;
    while (k < bodyLen && isPlusEmailTailChar(foldedBody.charCodeAt(k))) {
      const existing = plusEndsWithAtCache[k]!;
      if (existing !== 0) {
        for (let j = plusIdx; j < k; j++) {
          plusEndsWithAtCache[j] = existing;
        }
        return existing === 2;
      }
      k++;
    }
    const endsWithAt = k < bodyLen && foldedBody.charCodeAt(k) === 64;
    const tag = endsWithAt ? 2 : 1;
    for (let j = plusIdx; j < k; j++) {
      plusEndsWithAtCache[j] = tag;
    }
    return endsWithAt;
  };

  // 4. Walk Radix Prefix Trie at each valid `@` index (does NOT skip `i`, preserving exact behavior on
  //    overlapping `@` inside tokens). Track longest valid-boundary terminal `bestNode`, then flatten once.
  const matchedNodes = new Set<MentionTrieNode>();
  for (let idx = 0; idx < validAtIndices.length; idx++) {
    const atPos = validAtIndices[idx]!;
    let node: MentionTrieNode = root;
    let pos = atPos + 1;
    let bestNode: MentionTrieNode | null = null;

    while (pos < bodyLen) {
      const child = node.children?.get(foldedBody[pos]!);
      if (!child) break;
      const edge = child.edge;
      const edgeLen = edge.length;
      if (pos + edgeLen > bodyLen) break;

      let edgeMatches = true;
      for (let k = 1; k < edgeLen; k++) {
        if (foldedBody.charCodeAt(pos + k) !== edge.charCodeAt(k)) {
          edgeMatches = false;
          break;
        }
      }
      if (!edgeMatches) break;

      pos += edgeLen;
      node = child;
      if (!node.userIds) continue;

      if (pos < bodyLen) {
        const nextCode = foldedBody.charCodeAt(pos);
        if (isPostTokenBlockingChar(nextCode)) {
          continue;
        }
        if (nextCode === 46 || nextCode === 45) {
          // Allow sentence punctuation (`@member.`), reject domain/slug continuation (`@member.com`, `@member-2`)
          if (pos + 1 < bodyLen && isAsciiLowerAlphaNum(foldedBody.charCodeAt(pos + 1))) {
            continue;
          }
        }
        if (nextCode === 43 && !node.hasAt) {
          // Reject plus-addressed email/tag continuations like `@member+tag@evil.com`, `@member++@evil.com`, `@member+1`
          if (
            (pos + 1 < bodyLen && isPlusImmediateBlockingChar(foldedBody.charCodeAt(pos + 1))) ||
            hasEmailAtAfterPlusMemo(pos)
          ) {
            continue;
          }
        }
      }
      bestNode = node;
    }

    if (bestNode) {
      matchedNodes.add(bestNode);
    }
  }

  const matched = new Set<string>();
  for (const node of matchedNodes) {
    for (const userId of node.userIds!) {
      matched.add(userId);
    }
  }

  if (options?.excludeUserId) {
    matched.delete(options.excludeUserId);
  }

  return Array.from(matched);
}

export async function loadSpaceAccessibleMembers(
  db: Pick<AppDeps['db'], 'select'>,
  params: {
    workspaceId: string;
    spaceId: string;
    isPrivate: boolean;
    excludeUserId?: string;
  }
): Promise<AccessibleWorkspaceMember[]> {
  const conditions: SQL[] = [
    eq(workspaceMembers.workspaceId, params.workspaceId),
    eq(workspaceMembers.isActive, true),
    eq(users.isActive, true)
  ];

  if (params.excludeUserId) {
    conditions.push(ne(users.id, params.excludeUserId));
  }

  if (params.isPrivate) {
    conditions.push(
      or(
        eq(workspaceMembers.role, 'admin'),
        sql`EXISTS (SELECT 1 FROM space_members sm WHERE sm.space_id = ${params.spaceId} AND sm.user_id = ${users.id})`
      )!
    );
  }

  return db
    .select({
      userId: users.id,
      displayName: users.displayName,
      email: users.email,
      role: workspaceMembers.role
    })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(...conditions));
}

export async function filterSpaceAccessibleUserIds(
  db: Pick<AppDeps['db'], 'select'>,
  params: {
    workspaceId: string;
    spaceId: string;
    isPrivate: boolean;
    candidateUserIds: string[];
    excludeUserId?: string;
  }
): Promise<string[]> {
  const uniqueIds = [...new Set(params.candidateUserIds)].filter((id) => id !== params.excludeUserId);
  if (uniqueIds.length === 0) return [];

  const conditions: SQL[] = [
    eq(workspaceMembers.workspaceId, params.workspaceId),
    eq(workspaceMembers.isActive, true),
    eq(users.isActive, true),
    inArray(users.id, uniqueIds)
  ];

  if (params.isPrivate) {
    conditions.push(
      or(
        eq(workspaceMembers.role, 'admin'),
        sql`EXISTS (SELECT 1 FROM space_members sm WHERE sm.space_id = ${params.spaceId} AND sm.user_id = ${users.id})`
      )!
    );
  }

  const rows = await db
    .select({ userId: users.id })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(...conditions));

  return rows.map((r) => r.userId);
}

export async function isUserSpaceAccessible(
  db: Pick<AppDeps['db'], 'select'>,
  params: {
    workspaceId: string;
    spaceId: string;
    userId: string;
  }
): Promise<boolean> {
  const spaceRows = await db
    .select({ isPrivate: spaces.isPrivate })
    .from(spaces)
    .where(and(eq(spaces.id, params.spaceId), eq(spaces.workspaceId, params.workspaceId)))
    .limit(1);

  const space = spaceRows[0];
  if (!space) return false;

  const accessible = await filterSpaceAccessibleUserIds(db, {
    workspaceId: params.workspaceId,
    spaceId: params.spaceId,
    isPrivate: space.isPrivate,
    candidateUserIds: [params.userId]
  });

  return accessible.length > 0;
}

export async function insertActivityLogs(
  db: Pick<AppDeps['db'], 'insert'>,
  entries: ActivityLogInsertInput[]
): Promise<void> {
  if (entries.length === 0) return;
  await db.insert(activityLogs).values(
    entries.map((entry) => ({
      workspaceId: entry.workspaceId,
      actorUserId: entry.actorUserId,
      entityType: entry.entityType,
      pageId: entry.pageId ?? null,
      databaseId: entry.databaseId ?? null,
      itemId: entry.itemId ?? null,
      action: entry.action,
      summary: truncateText(entry.summary, 1000),
      detailsJson: entry.detailsJson ?? {},
      ...(entry.createdAt ? { createdAt: entry.createdAt } : {})
    }))
  );
}

export async function insertNotifications(
  db: Pick<AppDeps['db'], 'insert'>,
  entries: NotificationInsertInput[]
): Promise<InsertedNotificationRow[]> {
  if (entries.length === 0) return [];

  const rows = await db
    .insert(notifications)
    .values(
      entries.map((entry) => ({
        workspaceId: entry.workspaceId,
        recipientUserId: entry.recipientUserId,
        actorUserId: entry.actorUserId,
        type: entry.type,
        title: truncateText(entry.title, 300),
        body: entry.body,
        pageId: entry.pageId ?? null,
        databaseId: entry.databaseId ?? null,
        itemId: entry.itemId ?? null,
        commentId: entry.commentId ?? null,
        dedupeKey: entry.dedupeKey ? entry.dedupeKey.slice(0, 200) : null,
        ...(entry.createdAt ? { createdAt: entry.createdAt } : {})
      }))
    )
    .onConflictDoNothing({
      target: [notifications.recipientUserId, notifications.dedupeKey],
      where: isNotNull(notifications.dedupeKey)
    })
    .returning({
      id: notifications.id,
      workspaceId: notifications.workspaceId,
      recipientUserId: notifications.recipientUserId,
      actorUserId: notifications.actorUserId,
      type: notifications.type,
      title: notifications.title,
      pageId: notifications.pageId,
      databaseId: notifications.databaseId,
      itemId: notifications.itemId,
      commentId: notifications.commentId
    });

  return rows.map((r) => ({
    ...r,
    type: r.type as NotificationType
  }));
}

export function broadcastNotifications(
  realtime: RealtimePublisher,
  created: InsertedNotificationRow[]
): void {
  for (const n of created) {
    realtime.broadcastWorkspace(
      n.workspaceId,
      {
        type: 'notification:created',
        workspaceId: n.workspaceId,
        recipientUserId: n.recipientUserId,
        notificationId: n.id,
        notificationType: n.type,
        title: n.title,
        pageId: n.pageId,
        databaseId: n.databaseId,
        itemId: n.itemId,
        commentId: n.commentId,
        actorId: n.actorUserId
      },
      { isPrivate: true, allowedUserIds: [n.recipientUserId] }
    );
  }
}

/**
 * Post-creation visibility filter enforced across all notification endpoints
 * (GET /notifications, GET /unread-count, PATCH /:id/read, POST /read-all).
 * Guarantees soft-deleted pages/databases/items or revoked private-space access
 * immediately hide affected notifications without mutating historical state.
 */
export function buildVisibleNotificationWhere(auth: AuthContext): SQL {
  const spacePredicate =
    auth.role === 'admin'
      ? sql``
      : sql`AND (s.is_private = false OR EXISTS (SELECT 1 FROM space_members sm WHERE sm.space_id = s.id AND sm.user_id = ${auth.userId}))`;

  return and(
    eq(notifications.workspaceId, auth.workspaceId),
    eq(notifications.recipientUserId, auth.userId),
    sql`(
      ${notifications.pageId} IS NULL
      OR EXISTS (
        SELECT 1
        FROM pages p
        INNER JOIN spaces s ON s.id = p.space_id
        WHERE p.id = ${notifications.pageId}
          AND p.workspace_id = ${auth.workspaceId}
          AND p.deleted_at IS NULL
          ${spacePredicate}
      )
    )`,
    sql`(
      ${notifications.databaseId} IS NULL
      OR EXISTS (
        SELECT 1
        FROM task_databases td
        INNER JOIN spaces s ON s.id = td.space_id
        WHERE td.id = ${notifications.databaseId}
          AND td.workspace_id = ${auth.workspaceId}
          AND td.deleted_at IS NULL
          ${spacePredicate}
      )
    )`,
    sql`(
      ${notifications.itemId} IS NULL
      OR EXISTS (
        SELECT 1
        FROM database_items di
        INNER JOIN pages p ON p.id = di.page_id
        INNER JOIN task_databases td ON td.id = di.database_id
        INNER JOIN spaces s ON s.id = td.space_id
        WHERE di.id = ${notifications.itemId}
          AND td.workspace_id = ${auth.workspaceId}
          AND di.deleted_at IS NULL
          AND p.deleted_at IS NULL
          AND td.deleted_at IS NULL
          ${spacePredicate}
      )
    )`
  )!;
}

export function getDueSoonWindowUtc(now: Date = new Date()): {
  todayYmd: string;
  windowEndYmd: string;
  startUtc: Date;
  endUtc: Date;
} {
  const todayYmd = getTodayDateOnlyUtc7(now);
  const windowEndYmd = addDaysDateOnly(todayYmd, 2);
  const startUtc = new Date(`${addDaysDateOnly(todayYmd, -1)}T17:00:00.000Z`);
  const endUtc = new Date(`${windowEndYmd}T17:00:00.000Z`);
  return { todayYmd, windowEndYmd, startUtc, endUtc };
}

/**
 * Idempotently generates UTC+7 `due_soon` notifications for active incomplete tasks
 * assigned to `auth.userId` in accessible spaces due today through +2 calendar days in UTC+7.
 *
 * Concurrency & performance guarantees:
 * 1. Fast unlocked candidate discovery + fast-path `dedupe_key` pre-filter returns `[]` with
 *    zero transactions and zero row locks whenever all due-soon alerts already exist.
 * 2. When one or more `due_soon` notifications are missing, executes inside
 *    `runDbTransactionWithSpaceRetry` locking in strict global DAG order:
 *      Level 6 (`spaces` ORDER BY id ASC FOR SHARE)
 *      -> Level 7 (`task_databases` ORDER BY id ASC FOR SHARE)
 *      -> Level 9 (`database_items` ORDER BY id ASC FOR SHARE)
 *      -> Level 10 (`pages` ORDER BY id ASC FOR SHARE)
 *      -> Level 14 (`notifications` INSERT sorted by `dedupeKey` ASC + ON CONFLICT DO NOTHING)
 *    preventing reverse-DAG FK deadlocks (`40P01`), speculative unique-index deadlocks,
 *    and unlocked hard-delete FK crashes (`23503`).
 */
export async function generateDueSoonNotifications(
  db: AppDeps['db'],
  auth: AuthContext,
  now: Date = new Date()
): Promise<InsertedNotificationRow[]> {
  const { todayYmd, windowEndYmd, startUtc, endUtc } = getDueSoonWindowUtc(now);
  const completedStatusList = Array.from(COMPLETED_STATUS_KEYS);
  const accessFilter = canAccessSpaceFilter(auth.userId, auth.role);
  const baseConditions: SQL[] = [
    eq(taskDatabases.workspaceId, auth.workspaceId),
    eq(pages.workspaceId, auth.workspaceId),
    eq(databaseItems.assigneeId, auth.userId),
    isNull(databaseItems.deletedAt),
    isNull(pages.deletedAt),
    isNull(taskDatabases.deletedAt),
    isNotNull(databaseItems.dueDate),
    gte(databaseItems.dueDate, startUtc),
    lt(databaseItems.dueDate, endUtc),
    sql`LOWER(${databaseItems.statusKey}) NOT IN (${sql.join(
      completedStatusList.map((k) => sql`${k}`),
      sql`, `
    )})`
  ];
  if (accessFilter) {
    baseConditions.push(accessFilter);
  }

  // Step 1: Fast unlocked candidate discovery
  const candidateRows = await db
    .select({
      itemId: databaseItems.id,
      dueDate: databaseItems.dueDate
    })
    .from(databaseItems)
    .innerJoin(pages, eq(pages.id, databaseItems.pageId))
    .innerJoin(taskDatabases, eq(taskDatabases.id, databaseItems.databaseId))
    .innerJoin(spaces, eq(spaces.id, taskDatabases.spaceId))
    .where(and(...baseConditions));

  const candidates: Array<{ itemId: string; dedupeKey: string }> = [];
  for (const row of candidateRows) {
    if (!row.dueDate) continue;
    const dueYmd = getTodayDateOnlyUtc7(row.dueDate);
    if (dueYmd < todayYmd || dueYmd > windowEndYmd) continue;
    candidates.push({
      itemId: row.itemId,
      dedupeKey: `due_soon:${row.itemId}:${dueYmd}`
    });
  }

  if (candidates.length === 0) {
    return [];
  }

  // Step 2: Fast-path unlocked dedupe check (zero row locks when all due_soon alerts already exist)
  const candidateKeys = [...new Set(candidates.map((c) => c.dedupeKey))];
  const existingRows = await db
    .select({ dedupeKey: notifications.dedupeKey })
    .from(notifications)
    .where(
      and(
        eq(notifications.workspaceId, auth.workspaceId),
        eq(notifications.recipientUserId, auth.userId),
        isNotNull(notifications.dedupeKey),
        inArray(notifications.dedupeKey, candidateKeys)
      )
    );

  const existingKeySet = new Set(
    existingRows.map((r) => r.dedupeKey).filter((k): k is string => k !== null)
  );

  const missingItemIds = [
    ...new Set(candidates.filter((c) => !existingKeySet.has(c.dedupeKey)).map((c) => c.itemId))
  ].sort();

  if (missingItemIds.length === 0) {
    return [];
  }

  // Step 3: Monotonic DAG-locked transaction for missing notifications
  return runDbTransactionWithSpaceRetry(db, async (tx) => {
    // 3a. Fresh unlocked discovery inside tx so RetrySpaceLockError retries see updated spaceId/databaseId/pageId
    const discovered = await tx
      .select({
        itemId: databaseItems.id,
        databaseId: databaseItems.databaseId,
        pageId: databaseItems.pageId,
        dbSpaceId: taskDatabases.spaceId,
        pageSpaceId: pages.spaceId
      })
      .from(databaseItems)
      .innerJoin(pages, eq(pages.id, databaseItems.pageId))
      .innerJoin(taskDatabases, eq(taskDatabases.id, databaseItems.databaseId))
      .innerJoin(spaces, eq(spaces.id, taskDatabases.spaceId))
      .where(and(inArray(databaseItems.id, missingItemIds), ...baseConditions));

    if (discovered.length === 0) {
      return [];
    }

    // 3b. Level 6 (spaces): lock distinct involved spaces (both dbSpaceId and pageSpaceId) ORDER BY id ASC FOR SHARE
    const discoveredSpaceIds = [
      ...new Set(discovered.flatMap((d) => [d.dbSpaceId, d.pageSpaceId]))
    ].sort();
    if (discoveredSpaceIds.length === 0) {
      return [];
    }

    const lockedSpaces = await tx
      .select({
        id: spaces.id,
        isPrivate: spaces.isPrivate
      })
      .from(spaces)
      .where(and(inArray(spaces.id, discoveredSpaceIds), eq(spaces.workspaceId, auth.workspaceId)))
      .orderBy(asc(spaces.id))
      .for('share');

    const lockedSpaceIdSet = new Set(lockedSpaces.map((s) => s.id));
    if (lockedSpaceIdSet.size === 0) {
      return [];
    }

    const privateSpaceIds = lockedSpaces.filter((s) => s.isPrivate).map((s) => s.id);
    let memberSpaceIds = new Set<string>();
    if (auth.role !== 'admin' && privateSpaceIds.length > 0) {
      const membershipRows = await tx
        .select({ spaceId: spaceMembers.spaceId })
        .from(spaceMembers)
        .where(and(inArray(spaceMembers.spaceId, privateSpaceIds), eq(spaceMembers.userId, auth.userId)));
      memberSpaceIds = new Set(membershipRows.map((r) => r.spaceId));
    }

    const accessibleSpaceIdSet = new Set<string>();
    for (const space of lockedSpaces) {
      if (!space.isPrivate || auth.role === 'admin' || memberSpaceIds.has(space.id)) {
        accessibleSpaceIdSet.add(space.id);
      }
    }

    // 3c. Level 7 (task_databases): lock discovered DBs ORDER BY id ASC FOR SHARE
    const discoveredDbIds = [...new Set(discovered.map((d) => d.databaseId))].sort();
    const discoveredDbIdSet = new Set(discoveredDbIds);
    if (discoveredDbIds.length === 0) {
      return [];
    }

    const lockedDbs = await tx
      .select({
        id: taskDatabases.id,
        spaceId: taskDatabases.spaceId,
        name: taskDatabases.name,
        deletedAt: taskDatabases.deletedAt
      })
      .from(taskDatabases)
      .where(and(inArray(taskDatabases.id, discoveredDbIds), eq(taskDatabases.workspaceId, auth.workspaceId)))
      .orderBy(asc(taskDatabases.id))
      .for('share');

    const activeDbMap = new Map<string, { id: string; spaceId: string; name: string }>();
    for (const lockedDb of lockedDbs) {
      if (!lockedSpaceIdSet.has(lockedDb.spaceId)) {
        throw new RetrySpaceLockError();
      }
      if (lockedDb.deletedAt === null && accessibleSpaceIdSet.has(lockedDb.spaceId)) {
        activeDbMap.set(lockedDb.id, {
          id: lockedDb.id,
          spaceId: lockedDb.spaceId,
          name: lockedDb.name
        });
      }
    }

    if (activeDbMap.size === 0) {
      return [];
    }

    // 3d. Level 9 (database_items): lock discovered items ORDER BY id ASC FOR SHARE
    const discoveredItemIds = [...new Set(discovered.map((d) => d.itemId))].sort();
    const discoveredPageIdSet = new Set(discovered.map((d) => d.pageId));
    if (discoveredItemIds.length === 0) {
      return [];
    }

    const lockedItems = await tx
      .select({
        id: databaseItems.id,
        databaseId: databaseItems.databaseId,
        pageId: databaseItems.pageId,
        statusKey: databaseItems.statusKey,
        assigneeId: databaseItems.assigneeId,
        dueDate: databaseItems.dueDate,
        deletedAt: databaseItems.deletedAt
      })
      .from(databaseItems)
      .where(inArray(databaseItems.id, discoveredItemIds))
      .orderBy(asc(databaseItems.id))
      .for('share');

    const eligibleItems: Array<{
      id: string;
      databaseId: string;
      pageId: string;
      dueYmd: string;
      databaseName: string;
    }> = [];

    for (const lockedItem of lockedItems) {
      if (!discoveredDbIdSet.has(lockedItem.databaseId)) {
        throw new RetrySpaceLockError();
      }
      if (!discoveredPageIdSet.has(lockedItem.pageId)) {
        throw new RetrySpaceLockError();
      }
      if (lockedItem.deletedAt !== null) continue;
      if (lockedItem.assigneeId !== auth.userId) continue;
      if (COMPLETED_STATUS_KEYS.has(lockedItem.statusKey.toLowerCase())) continue;
      if (!lockedItem.dueDate) continue;

      const dueMs = lockedItem.dueDate.getTime();
      if (dueMs < startUtc.getTime() || dueMs >= endUtc.getTime()) continue;
      const dueYmd = getTodayDateOnlyUtc7(lockedItem.dueDate);
      if (dueYmd < todayYmd || dueYmd > windowEndYmd) continue;

      const lockedDb = activeDbMap.get(lockedItem.databaseId);
      if (!lockedDb) continue;

      eligibleItems.push({
        id: lockedItem.id,
        databaseId: lockedItem.databaseId,
        pageId: lockedItem.pageId,
        dueYmd,
        databaseName: lockedDb.name
      });
    }

    if (eligibleItems.length === 0) {
      return [];
    }

    // 3e. Level 10 (pages): lock verified linked pages ORDER BY id ASC FOR SHARE
    const verifiedPageIds = [...new Set(eligibleItems.map((i) => i.pageId))].sort();
    if (verifiedPageIds.length === 0) {
      return [];
    }

    const lockedPages = await tx
      .select({
        id: pages.id,
        spaceId: pages.spaceId,
        title: pages.title,
        deletedAt: pages.deletedAt
      })
      .from(pages)
      .where(and(inArray(pages.id, verifiedPageIds), eq(pages.workspaceId, auth.workspaceId)))
      .orderBy(asc(pages.id))
      .for('share');

    const activePageMap = new Map<string, { id: string; title: string }>();
    for (const lockedPage of lockedPages) {
      if (!lockedSpaceIdSet.has(lockedPage.spaceId)) {
        throw new RetrySpaceLockError();
      }
      if (lockedPage.deletedAt === null && accessibleSpaceIdSet.has(lockedPage.spaceId)) {
        activePageMap.set(lockedPage.id, {
          id: lockedPage.id,
          title: lockedPage.title
        });
      }
    }

    // 3f. Level 14 (notifications): build verified rows sorted strictly by dedupeKey ASC
    const verifiedToInsert: NotificationInsertInput[] = [];
    for (const item of eligibleItems) {
      const lockedPage = activePageMap.get(item.pageId);
      if (!lockedPage) continue;
      const formattedDate = formatDateOnlyVi(item.dueYmd) || item.dueYmd;
      verifiedToInsert.push({
        workspaceId: auth.workspaceId,
        recipientUserId: auth.userId,
        actorUserId: null,
        type: 'due_soon',
        title: `Sắp đến hạn: ${truncateText(lockedPage.title, 220)}`,
        body: `Công việc "${truncateText(lockedPage.title, 180)}" trong ${truncateText(item.databaseName, 80)} đến hạn ngày ${formattedDate}.`,
        pageId: lockedPage.id,
        databaseId: item.databaseId,
        itemId: item.id,
        commentId: null,
        dedupeKey: `due_soon:${item.id}:${item.dueYmd}`
      });
    }

    if (verifiedToInsert.length === 0) {
      return [];
    }

    verifiedToInsert.sort((a, b) => {
      const ka = a.dedupeKey ?? '';
      const kb = b.dedupeKey ?? '';
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });

    return insertNotifications(tx, verifiedToInsert);
  });
}

export function formatNotificationDto(row: {
  id: string;
  workspaceId: string;
  recipientUserId: string;
  actorUserId: string | null;
  actorDisplayName?: string | null;
  actorEmail?: string | null;
  type: string;
  title: string;
  body: string;
  pageId: string | null;
  databaseId: string | null;
  itemId: string | null;
  commentId: string | null;
  isRead: boolean;
  readAt: Date | string | null;
  createdAt: Date | string;
}): NotificationDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    recipientUserId: row.recipientUserId,
    actorUserId: row.actorUserId,
    actor: formatActor(row.actorUserId, row.actorDisplayName, row.actorEmail),
    type: row.type as NotificationType,
    title: row.title,
    body: row.body,
    pageId: row.pageId,
    databaseId: row.databaseId,
    itemId: row.itemId,
    commentId: row.commentId,
    isRead: row.isRead,
    readAt: toIsoString(row.readAt),
    createdAt: toIsoString(row.createdAt) ?? new Date().toISOString()
  };
}

export function formatActivityLogDto(row: {
  id: string;
  workspaceId: string;
  actorUserId: string | null;
  actorDisplayName?: string | null;
  actorEmail?: string | null;
  entityType: string;
  pageId: string | null;
  databaseId: string | null;
  itemId: string | null;
  action: string;
  summary: string;
  detailsJson: Record<string, unknown> | unknown;
  createdAt: Date | string;
}): ActivityLogDto {
  const details =
    row.detailsJson && typeof row.detailsJson === 'object' && !Array.isArray(row.detailsJson)
      ? (row.detailsJson as Record<string, unknown>)
      : {};
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    actorUserId: row.actorUserId,
    actor: formatActor(row.actorUserId, row.actorDisplayName, row.actorEmail),
    entityType: row.entityType as ActivityEntityType,
    pageId: row.pageId,
    databaseId: row.databaseId,
    itemId: row.itemId,
    action: row.action,
    summary: row.summary,
    detailsJson: details,
    createdAt: toIsoString(row.createdAt) ?? new Date().toISOString()
  };
}

export function formatPageVersionSummaryDto(row: {
  id: string;
  workspaceId: string;
  pageId: string;
  versionNumber: number;
  title: string;
  snapshotReason: string;
  createdById: string | null;
  createdByDisplayName?: string | null;
  createdByEmail?: string | null;
  createdAt: Date | string;
}): PageVersionSummaryDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    pageId: row.pageId,
    versionNumber: row.versionNumber,
    title: row.title,
    snapshotReason: row.snapshotReason as PageVersionSnapshotReason,
    createdById: row.createdById,
    createdBy: formatActor(row.createdById, row.createdByDisplayName, row.createdByEmail),
    createdAt: toIsoString(row.createdAt) ?? new Date().toISOString()
  };
}

export function formatPageVersionDetailDto(row: {
  id: string;
  workspaceId: string;
  pageId: string;
  versionNumber: number;
  title: string;
  contentJson: unknown;
  contentMarkdown: string;
  snapshotReason: string;
  createdById: string | null;
  createdByDisplayName?: string | null;
  createdByEmail?: string | null;
  createdAt: Date | string;
}): PageVersionDetailDto {
  return {
    ...formatPageVersionSummaryDto(row),
    contentJson: sanitizeTipTapDoc(row.contentJson) as unknown as PageVersionDetailDto['contentJson'],
    contentMarkdown: row.contentMarkdown
  };
}
