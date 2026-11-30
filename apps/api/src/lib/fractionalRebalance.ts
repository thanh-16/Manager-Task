import { sql } from 'drizzle-orm';
import {
  generateKeyBetween,
  generateRebalancedKeys,
  isKeyNearLimit
} from '@teamdesk/shared';
import type { Database } from '../db/client.js';

type TxExecutor = Pick<Database, 'execute'>;

export type RebalanceableTable =
  | 'spaces'
  | 'pages'
  | 'task_databases'
  | 'database_properties'
  | 'database_views'
  | 'database_items';

const UPDATE_BATCH_SIZE = 500;

/**
 * Batch-updates fractional `position` values for an ordered list of row IDs in a single table.
 * Caller MUST already hold the appropriate advisory/row lock for the sibling scope.
 */
export async function applyRebalancedPositions(
  tx: TxExecutor,
  table: RebalanceableTable,
  updates: Array<{ id: string; position: string }>
): Promise<void> {
  if (updates.length === 0) return;

  // Always lock and update sibling rows in deterministic ascending ID order to eliminate AB-BA deadlocks
  const sortedUpdates = [...updates].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const tableIdent = sql.raw(table);
  for (let start = 0; start < sortedUpdates.length; start += UPDATE_BATCH_SIZE) {
    const chunk = sortedUpdates.slice(start, start + UPDATE_BATCH_SIZE);
    const idValues = chunk.map((u) => sql`${u.id}::uuid`);
    await tx.execute(sql`
      SELECT id FROM ${tableIdent}
      WHERE id IN (${sql.join(idValues, sql`, `)})
      ORDER BY id ASC
      FOR UPDATE
    `);
    const valueRows = chunk.map((u) => sql`(${u.id}::uuid, ${u.position}::varchar)`);
    await tx.execute(sql`
      UPDATE ${tableIdent} AS t
      SET position = v.pos
      FROM (VALUES ${sql.join(valueRows, sql`, `)}) AS v(id, pos)
      WHERE t.id = v.id
    `);
  }
}

/**
 * Generates a tail fractional position strictly greater than `lastPosition`.
 * Automatically rebalances existing siblings in `COLLATE "C"` order when `lastPosition`
 * approaches VARCHAR(128) length limits or if `generateKeyBetween` throws RangeError.
 */
export async function generateTailPositionWithRebalance(params: {
  tx: TxExecutor;
  table: RebalanceableTable;
  lastPosition: string | null | undefined;
  loadOrderedSiblings: () => Promise<Array<{ id: string }>>;
}): Promise<string> {
  const last = params.lastPosition ?? null;
  if (!isKeyNearLimit(last)) {
    try {
      const candidate = generateKeyBetween(last, null);
      if (!isKeyNearLimit(candidate)) {
        return candidate;
      }
    } catch (err) {
      if (!(err instanceof RangeError)) {
        throw err;
      }
    }
  }

  const siblings = await params.loadOrderedSiblings();
  const keys = generateRebalancedKeys(siblings.length + 1);
  if (siblings.length > 0) {
    await applyRebalancedPositions(
      params.tx,
      params.table,
      siblings.map((row, idx) => ({ id: row.id, position: keys[idx]! }))
    );
  }
  return keys[siblings.length]!;
}

/**
 * Generates `count` fresh collision-free tail positions strictly greater than `lastPosition`,
 * automatically rebalancing existing siblings when near key length limits.
 */
export async function generateNTailPositionsWithRebalance(params: {
  tx: TxExecutor;
  table: RebalanceableTable;
  lastPosition: string | null | undefined;
  count: number;
  loadOrderedSiblings: () => Promise<Array<{ id: string }>>;
}): Promise<string[]> {
  if (params.count <= 0) return [];
  if (params.count === 1) {
    const single = await generateTailPositionWithRebalance(params);
    return [single];
  }

  const last = params.lastPosition ?? null;
  if (!isKeyNearLimit(last)) {
    try {
      const generated: string[] = [];
      let cursor = last;
      let needsRebalance = false;
      for (let i = 0; i < params.count; i++) {
        cursor = generateKeyBetween(cursor, null);
        if (isKeyNearLimit(cursor)) {
          needsRebalance = true;
          break;
        }
        generated.push(cursor);
      }
      if (!needsRebalance) {
        return generated;
      }
    } catch (err) {
      if (!(err instanceof RangeError)) {
        throw err;
      }
    }
  }

  const siblings = await params.loadOrderedSiblings();
  const keys = generateRebalancedKeys(siblings.length + params.count);
  if (siblings.length > 0) {
    await applyRebalancedPositions(
      params.tx,
      params.table,
      siblings.map((row, idx) => ({ id: row.id, position: keys[idx]! }))
    );
  }
  return keys.slice(siblings.length);
}

/**
 * Generates a fractional position between `lowerPos` and `upperPos`.
 * Caller MUST validate `lowerPos < upperPos` (when both are non-null) BEFORE calling this helper.
 * If key length is near the 128-char limit or `generateKeyBetween` throws RangeError due to exhaustion,
 * rebalances all sibling rows cleanly and returns the fresh key for the target slot.
 */
export async function generateBetweenPositionWithRebalance(params: {
  tx: TxExecutor;
  table: RebalanceableTable;
  lowerPos: string | null | undefined;
  upperPos: string | null | undefined;
  beforeId?: string | null;
  afterId?: string | null;
  loadOrderedSiblings: () => Promise<Array<{ id: string }>>;
}): Promise<string> {
  const lower = params.lowerPos ?? null;
  const upper = params.upperPos ?? null;

  if (!isKeyNearLimit(lower) && !isKeyNearLimit(upper)) {
    try {
      const candidate = generateKeyBetween(lower, upper);
      if (!isKeyNearLimit(candidate)) {
        return candidate;
      }
    } catch (err) {
      if (!(err instanceof RangeError)) {
        throw err;
      }
    }
  }

  const siblings = await params.loadOrderedSiblings();
  let insertIndex = siblings.length;
  if (params.beforeId) {
    const idx = siblings.findIndex((s) => s.id === params.beforeId);
    insertIndex = idx >= 0 ? idx + 1 : siblings.length;
  } else if (params.afterId) {
    const idx = siblings.findIndex((s) => s.id === params.afterId);
    insertIndex = idx >= 0 ? idx : 0;
  }

  const keys = generateRebalancedKeys(siblings.length + 1);
  const updates: Array<{ id: string; position: string }> = [];
  for (let i = 0; i < siblings.length; i++) {
    const keyIdx = i < insertIndex ? i : i + 1;
    updates.push({ id: siblings[i]!.id, position: keys[keyIdx]! });
  }
  if (updates.length > 0) {
    await applyRebalancedPositions(params.tx, params.table, updates);
  }
  return keys[insertIndex]!;
}
