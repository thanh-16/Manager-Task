import { asc, sql, type SQL } from 'drizzle-orm';
import {
  DatabaseViewFiltersQuerySchema,
  DatabaseViewSortsQuerySchema,
  type DatabasePropertyType,
  type DatabaseViewFilter,
  type DatabaseViewSort
} from '@teamdesk/shared';
import { databaseItems, pages, users } from '../../db/schema.js';
import { DEFAULT_PRIORITY_OPTIONS, DEFAULT_STATUS_OPTIONS } from '../../db/seed.js';
import { AppError, formatZodErrors } from '../../lib/errors.js';

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const ISO_DATE_PREFIX_REGEX = /^(?!0000)\d{4}-\d{2}-\d{2}(?:[T\s].*)?$/;
export const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
export const STRICT_UTC_CURSOR_TIMESTAMP_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?Z$/;

const MAX_FILTERS_QUERY_BYTES = 32_768;
const MAX_SORTS_QUERY_BYTES = 8_192;
const MAX_CURSOR_BYTES = 8_192;
const MAX_CURSOR_POS_CHARS = 256;
const MAX_CURSOR_TEXT_VAL_CHARS = 1_024;

interface OptionConfig {
  options?: Array<{ key: string; label: string; color: string }>;
}

export interface DatabasePropertyRecord {
  id: string;
  key: string;
  type: string;
  configJson: unknown;
  isSystem: boolean;
}

export interface PropertyResolutionContext {
  customPropByKey: Map<string, DatabasePropertyRecord>;
  statusOptionKeys: string[];
  priorityOptionKeys: string[];
}

export type SortTermKind = 'position' | 'text' | 'rank' | 'number' | 'boolean' | 'timestamp' | 'uuid';

export interface ResolvedSortTerm {
  canonicalKey: string;
  direction: 'asc' | 'desc';
  kind: SortTermKind;
  nullable: boolean;
  expr: SQL;
  cursorSelectExpr: SQL;
}

export interface MultiSortCursorPayload {
  v: 2;
  sig: string;
  vals: Array<string | number | boolean | null>;
  pos?: string;
  id: string;
}

type CorePropertyKey =
  | 'title'
  | 'status'
  | 'priority'
  | 'assignee'
  | 'start_date'
  | 'due_date'
  | 'created_at'
  | 'updated_at'
  | 'position';

const CORE_PROPERTY_ALIASES = new Map<string, CorePropertyKey>([
  ['title', 'title'],
  ['status', 'status'],
  ['statusKey', 'status'],
  ['priority', 'priority'],
  ['priorityKey', 'priority'],
  ['assignee', 'assignee'],
  ['assigneeId', 'assignee'],
  ['start_date', 'start_date'],
  ['startDate', 'start_date'],
  ['due_date', 'due_date'],
  ['dueDate', 'due_date'],
  ['created_at', 'created_at'],
  ['createdAt', 'created_at'],
  ['updated_at', 'updated_at'],
  ['updatedAt', 'updated_at'],
  ['position', 'position']
]);

export function isValidStrictUtcCursorTimestamp(value: string): boolean {
  const match = STRICT_UTC_CURSOR_TIMESTAMP_REGEX.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  if (hour > 23 || minute > 59 || second > 59) {
    return false;
  }

  const parsedMs = Date.parse(value);
  if (Number.isNaN(parsedMs)) {
    return false;
  }

  const calendarCheck = new Date(0);
  calendarCheck.setUTCFullYear(year, month - 1, day);
  calendarCheck.setUTCHours(hour, minute, second, 0);
  return (
    !Number.isNaN(calendarCheck.getTime()) &&
    calendarCheck.getUTCFullYear() === year &&
    calendarCheck.getUTCMonth() === month - 1 &&
    calendarCheck.getUTCDate() === day &&
    calendarCheck.getUTCHours() === hour &&
    calendarCheck.getUTCMinutes() === minute &&
    calendarCheck.getUTCSeconds() === second
  );
}

export function isValidCustomDateInput(trimmed: string): Date | null {
  if (!ISO_DATE_PREFIX_REGEX.test(trimmed)) return null;
  const prefixMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (!prefixMatch) return null;
  const year = Number(prefixMatch[1]);
  const month = Number(prefixMatch[2]);
  const day = Number(prefixMatch[3]);
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const calendarCheck = new Date(0);
  calendarCheck.setUTCFullYear(year, month - 1, day);
  calendarCheck.setUTCHours(0, 0, 0, 0);
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    return null;
  }
  const parsedMs = Date.parse(trimmed);
  if (Number.isNaN(parsedMs)) return null;
  const parsedDate = new Date(parsedMs);
  const utcYear = parsedDate.getUTCFullYear();
  if (Number.isNaN(utcYear) || utcYear < 1 || utcYear > 9999) {
    return null;
  }
  return parsedDate;
}

function escapeIlikePattern(val: string): string {
  return `%${val.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

function hasNullByte(val: unknown): boolean {
  if (typeof val === 'string') return val.includes('\u0000');
  if (Array.isArray(val)) return val.some((el) => typeof el === 'string' && el.includes('\u0000'));
  return false;
}

function invalidFiltersError(detail: string, errors?: Record<string, string[]>): AppError {
  return new AppError({
    status: 400,
    title: 'Invalid Filters',
    detail,
    errorCode: 'INVALID_FILTERS',
    ...(errors ? { errors } : {})
  });
}

function invalidSortsError(detail: string, errors?: Record<string, string[]>): AppError {
  return new AppError({
    status: 400,
    title: 'Invalid Sorts',
    detail,
    errorCode: 'INVALID_SORTS',
    ...(errors ? { errors } : {})
  });
}

function invalidCursorError(detail: string): AppError {
  return new AppError({
    status: 400,
    title: 'Invalid Cursor',
    detail,
    errorCode: 'INVALID_CURSOR'
  });
}

function extractOptionKeys(configJson: unknown, fallback?: Array<{ key: string }>): string[] {
  const opts = (configJson as OptionConfig | undefined)?.options;
  if (Array.isArray(opts) && opts.length > 0) {
    return opts.map((o) => o.key);
  }
  return fallback ? fallback.map((o) => o.key) : [];
}

export function createPropertyResolutionContext(
  properties: DatabasePropertyRecord[]
): PropertyResolutionContext {
  const customPropByKey = new Map<string, DatabasePropertyRecord>();
  let statusProp: DatabasePropertyRecord | undefined;
  let priorityProp: DatabasePropertyRecord | undefined;

  for (const prop of properties) {
    if (prop.key === 'status' && prop.isSystem) {
      statusProp = prop;
    } else if (prop.key === 'priority' && prop.isSystem) {
      priorityProp = prop;
    }
    if (!prop.isSystem) {
      customPropByKey.set(prop.key, prop);
    }
  }

  return {
    customPropByKey,
    statusOptionKeys: extractOptionKeys(statusProp?.configJson, DEFAULT_STATUS_OPTIONS),
    priorityOptionKeys: extractOptionKeys(priorityProp?.configJson, DEFAULT_PRIORITY_OPTIONS)
  };
}

export function parseFiltersQueryParam(raw: string): DatabaseViewFilter[] {
  if (Buffer.byteLength(raw, 'utf8') > MAX_FILTERS_QUERY_BYTES) {
    throw invalidFiltersError('filters query parameter exceeds maximum allowed size.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw invalidFiltersError('filters query parameter must be valid JSON.');
  }

  const validated = DatabaseViewFiltersQuerySchema.safeParse(parsed);
  if (!validated.success) {
    throw invalidFiltersError('filters query parameter failed validation.', formatZodErrors(validated.error));
  }

  for (const f of validated.data) {
    if (hasNullByte(f.propertyKey) || hasNullByte(f.value)) {
      throw invalidFiltersError('filters query parameter contains forbidden NUL byte characters.');
    }
  }

  return validated.data;
}

export function parseSortsQueryParam(raw: string): DatabaseViewSort[] {
  if (Buffer.byteLength(raw, 'utf8') > MAX_SORTS_QUERY_BYTES) {
    throw invalidSortsError('sorts query parameter exceeds maximum allowed size.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw invalidSortsError('sorts query parameter must be valid JSON.');
  }

  const validated = DatabaseViewSortsQuerySchema.safeParse(parsed);
  if (!validated.success) {
    throw invalidSortsError('sorts query parameter failed validation.', formatZodErrors(validated.error));
  }

  for (const s of validated.data) {
    if (hasNullByte(s.propertyKey)) {
      throw invalidSortsError('sorts query parameter contains forbidden NUL byte characters.');
    }
  }

  return validated.data;
}

export function buildOptionRankSql(colExpr: SQL, optionKeys: string[]): SQL {
  if (optionKeys.length === 0) {
    return sql`0`;
  }
  const whenClauses = optionKeys.map(
    (key, idx) => sql`WHEN ${colExpr} = ${key} THEN ${sql.raw(String(idx))}`
  );
  return sql`CASE ${sql.join(whenClauses, sql` `)} ELSE ${sql.raw(String(optionKeys.length))} END`;
}

function buildStrictOptionRankSql(colExpr: SQL, optionKeys: string[]): SQL {
  const whenClauses = optionKeys.map(
    (key, idx) => sql`WHEN ${colExpr} = ${key} THEN ${sql.raw(String(idx))}`
  );
  return sql`CASE ${sql.join(whenClauses, sql` `)} ELSE NULL END`;
}

type DateFilterSpec =
  | { kind: 'day'; dayStart: string; nextDayStart: string | null }
  | { kind: 'instant'; iso: string };

function parseDateFilterSpec(raw: unknown): DateFilterSpec | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\u0000')) return null;

  const dateOnlyMatch = DATE_ONLY_REGEX.exec(trimmed);
  if (dateOnlyMatch) {
    const valid = isValidCustomDateInput(trimmed);
    if (!valid) return null;
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    const startDate = new Date(0);
    startDate.setUTCFullYear(year, month - 1, day);
    startDate.setUTCHours(0, 0, 0, 0);
    const nextDate = new Date(0);
    nextDate.setUTCFullYear(year, month - 1, day + 1);
    nextDate.setUTCHours(0, 0, 0, 0);
    return {
      kind: 'day',
      dayStart: startDate.toISOString(),
      nextDayStart: nextDate.getUTCFullYear() > 9999 ? null : nextDate.toISOString()
    };
  }

  const parsed = isValidCustomDateInput(trimmed);
  if (!parsed) return null;
  return { kind: 'instant', iso: parsed.toISOString() };
}

function parseFiniteNumberValue(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseBooleanFilterValue(raw: unknown): boolean | null {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return null;
}

function requireStringValue(raw: unknown, operator: string, propertyKey: string): string {
  if (typeof raw !== 'string') {
    throw invalidFiltersError(`Filter '${operator}' on '${propertyKey}' requires a string value.`);
  }
  if (raw.includes('\u0000')) {
    throw invalidFiltersError(`Filter value on '${propertyKey}' contains forbidden NUL characters.`);
  }
  return raw;
}

function requireStringArray(raw: unknown, operator: string, propertyKey: string): string[] {
  if (!Array.isArray(raw)) {
    throw invalidFiltersError(`Filter '${operator}' on '${propertyKey}' requires an array value.`);
  }
  const out: string[] = [];
  for (const el of raw) {
    if (typeof el !== 'string' || el.includes('\u0000')) {
      throw invalidFiltersError(`Filter '${operator}' on '${propertyKey}' requires an array of strings.`);
    }
    out.push(el);
  }
  return out;
}

function buildDateEqPred(colExpr: SQL, spec: DateFilterSpec): SQL {
  if (spec.kind === 'day') {
    if (spec.nextDayStart === null) {
      return sql`${colExpr} >= ${spec.dayStart}::timestamptz`;
    }
    return sql`(${colExpr} >= ${spec.dayStart}::timestamptz AND ${colExpr} < ${spec.nextDayStart}::timestamptz)`;
  }
  return sql`${colExpr} = ${spec.iso}::timestamptz`;
}

function buildDateGtPred(colExpr: SQL, spec: DateFilterSpec): SQL {
  if (spec.kind === 'day') {
    if (spec.nextDayStart === null) {
      return sql`FALSE`;
    }
    return sql`${colExpr} >= ${spec.nextDayStart}::timestamptz`;
  }
  return sql`${colExpr} > ${spec.iso}::timestamptz`;
}

function buildDateLtPred(colExpr: SQL, spec: DateFilterSpec): SQL {
  if (spec.kind === 'day') {
    return sql`${colExpr} < ${spec.dayStart}::timestamptz`;
  }
  return sql`${colExpr} < ${spec.iso}::timestamptz`;
}

function buildCoreTextFilter(colExpr: SQL, filter: DatabaseViewFilter): SQL {
  const { operator, value, propertyKey } = filter;
  if (operator === 'is_empty') {
    return sql`(${colExpr} IS NULL OR ${colExpr} = '')`;
  }
  if (operator === 'is_not_empty') {
    return sql`(${colExpr} IS NOT NULL AND ${colExpr} <> '')`;
  }
  if (value === undefined) {
    throw invalidFiltersError(`Filter '${operator}' on '${propertyKey}' requires a value.`);
  }

  switch (operator) {
    case 'eq': {
      const v = requireStringValue(value, operator, propertyKey);
      if (v === '') return sql`(${colExpr} IS NULL OR ${colExpr} = '')`;
      return sql`${colExpr} = ${v}`;
    }
    case 'neq': {
      const v = requireStringValue(value, operator, propertyKey);
      if (v === '') return sql`(${colExpr} IS NOT NULL AND ${colExpr} <> '')`;
      return sql`(${colExpr} IS NULL OR ${colExpr} <> ${v})`;
    }
    case 'contains': {
      const v = requireStringValue(value, operator, propertyKey);
      if (v === '') return sql`TRUE`;
      return sql`${colExpr} ILIKE ${escapeIlikePattern(v)} ESCAPE '\\'`;
    }
    case 'in': {
      const arr = requireStringArray(value, operator, propertyKey);
      if (arr.length === 0) return sql`FALSE`;
      return sql`${colExpr} IN (${sql.join(arr.map((s) => sql`${s}`), sql`, `)})`;
    }
    case 'gt': {
      const v = requireStringValue(value, operator, propertyKey);
      return sql`${colExpr} > ${v}`;
    }
    case 'lt': {
      const v = requireStringValue(value, operator, propertyKey);
      return sql`${colExpr} < ${v}`;
    }
  }
}

function buildCoreOptionFilter(colExpr: SQL, optionKeys: string[], filter: DatabaseViewFilter): SQL {
  const { operator, value, propertyKey } = filter;
  if (operator === 'gt' || operator === 'lt') {
    if (value === undefined) {
      throw invalidFiltersError(`Filter '${operator}' on '${propertyKey}' requires a value.`);
    }
    const v = requireStringValue(value, operator, propertyKey);
    const idx = optionKeys.indexOf(v);
    if (idx >= 0) {
      const rankExpr = buildStrictOptionRankSql(colExpr, optionKeys);
      return operator === 'gt'
        ? sql`(${rankExpr}) > ${sql.raw(String(idx))}`
        : sql`(${rankExpr}) < ${sql.raw(String(idx))}`;
    }
    return operator === 'gt' ? sql`${colExpr} > ${v}` : sql`${colExpr} < ${v}`;
  }
  return buildCoreTextFilter(colExpr, filter);
}

function buildCoreAssigneeFilter(filter: DatabaseViewFilter): SQL {
  const { operator, value, propertyKey } = filter;
  if (operator === 'is_empty') {
    return sql`${databaseItems.assigneeId} IS NULL`;
  }
  if (operator === 'is_not_empty') {
    return sql`${databaseItems.assigneeId} IS NOT NULL`;
  }
  if (operator === 'gt' || operator === 'lt') {
    throw invalidFiltersError(`Operator '${operator}' is not supported for person property '${propertyKey}'.`);
  }
  if (value === undefined) {
    throw invalidFiltersError(`Filter '${operator}' on '${propertyKey}' requires a value.`);
  }

  switch (operator) {
    case 'eq': {
      const v = requireStringValue(value, operator, propertyKey).trim();
      if (!UUID_REGEX.test(v)) {
        throw invalidFiltersError(`Filter 'eq' on '${propertyKey}' requires a valid user UUID.`);
      }
      return sql`${databaseItems.assigneeId} = ${v}::uuid`;
    }
    case 'neq': {
      const v = requireStringValue(value, operator, propertyKey).trim();
      if (!UUID_REGEX.test(v)) {
        throw invalidFiltersError(`Filter 'neq' on '${propertyKey}' requires a valid user UUID.`);
      }
      return sql`(${databaseItems.assigneeId} IS NULL OR ${databaseItems.assigneeId} <> ${v}::uuid)`;
    }
    case 'contains': {
      const v = requireStringValue(value, operator, propertyKey);
      if (v === '') return sql`TRUE`;
      const pat = escapeIlikePattern(v);
      return sql`EXISTS (SELECT 1 FROM users u WHERE u.id = ${databaseItems.assigneeId} AND (u.display_name ILIKE ${pat} ESCAPE '\\' OR u.email ILIKE ${pat} ESCAPE '\\'))`;
    }
    case 'in': {
      const arr = requireStringArray(value, operator, propertyKey);
      if (arr.length === 0) return sql`FALSE`;
      const uuids = arr.map((s) => s.trim());
      if (uuids.some((u) => !UUID_REGEX.test(u))) {
        throw invalidFiltersError(`Filter 'in' on '${propertyKey}' requires an array of valid user UUIDs.`);
      }
      return sql`${databaseItems.assigneeId} IN (${sql.join(uuids.map((u) => sql`${u}::uuid`), sql`, `)})`;
    }
  }
}

function buildCoreDateFilter(colExpr: SQL, filter: DatabaseViewFilter): SQL {
  const { operator, value, propertyKey } = filter;
  if (operator === 'is_empty') {
    return sql`${colExpr} IS NULL`;
  }
  if (operator === 'is_not_empty') {
    return sql`${colExpr} IS NOT NULL`;
  }
  if (operator === 'contains') {
    throw invalidFiltersError(`Operator 'contains' is not supported for date property '${propertyKey}'.`);
  }
  if (value === undefined) {
    throw invalidFiltersError(`Filter '${operator}' on '${propertyKey}' requires a value.`);
  }

  switch (operator) {
    case 'eq': {
      const spec = parseDateFilterSpec(value);
      if (!spec) {
        throw invalidFiltersError(`Filter 'eq' on '${propertyKey}' requires a valid ISO date or timestamp.`);
      }
      return buildDateEqPred(colExpr, spec);
    }
    case 'neq': {
      const spec = parseDateFilterSpec(value);
      if (!spec) {
        throw invalidFiltersError(`Filter 'neq' on '${propertyKey}' requires a valid ISO date or timestamp.`);
      }
      if (spec.kind === 'day') {
        if (spec.nextDayStart === null) {
          return sql`(${colExpr} IS NULL OR ${colExpr} < ${spec.dayStart}::timestamptz)`;
        }
        return sql`(${colExpr} IS NULL OR ${colExpr} < ${spec.dayStart}::timestamptz OR ${colExpr} >= ${spec.nextDayStart}::timestamptz)`;
      }
      return sql`(${colExpr} IS NULL OR ${colExpr} <> ${spec.iso}::timestamptz)`;
    }
    case 'in': {
      if (!Array.isArray(value)) {
        throw invalidFiltersError(`Filter 'in' on '${propertyKey}' requires an array of ISO dates or timestamps.`);
      }
      if (value.length === 0) return sql`FALSE`;
      const specs: DateFilterSpec[] = [];
      for (const el of value) {
        const spec = parseDateFilterSpec(el);
        if (!spec) {
          throw invalidFiltersError(`Filter 'in' on '${propertyKey}' contains an invalid date value.`);
        }
        specs.push(spec);
      }
      return sql`(${sql.join(specs.map((s) => buildDateEqPred(colExpr, s)), sql` OR `)})`;
    }
    case 'gt': {
      const spec = parseDateFilterSpec(value);
      if (!spec) {
        throw invalidFiltersError(`Filter 'gt' on '${propertyKey}' requires a valid ISO date or timestamp.`);
      }
      return buildDateGtPred(colExpr, spec);
    }
    case 'lt': {
      const spec = parseDateFilterSpec(value);
      if (!spec) {
        throw invalidFiltersError(`Filter 'lt' on '${propertyKey}' requires a valid ISO date or timestamp.`);
      }
      return buildDateLtPred(colExpr, spec);
    }
  }
}

function divExists(propId: string, predicate: SQL): SQL {
  return sql`EXISTS (SELECT 1 FROM database_item_values div WHERE div.item_id = ${databaseItems.id} AND div.property_id = ${propId}::uuid AND ${predicate})`;
}

function divNotExists(propId: string, predicate: SQL): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM database_item_values div WHERE div.item_id = ${databaseItems.id} AND div.property_id = ${propId}::uuid AND ${predicate})`;
}

function buildCustomPropertyFilter(prop: DatabasePropertyRecord, filter: DatabaseViewFilter): SQL {
  const { operator, value, propertyKey } = filter;
  const propType = prop.type as DatabasePropertyType | 'email';

  switch (propType) {
    case 'text':
    case 'url':
    case 'email':
    case 'select':
    case 'status': {
      const isEmptySql = divNotExists(prop.id, sql`(div.value_text IS NOT NULL AND div.value_text <> '')`);
      const isNotEmptySql = divExists(prop.id, sql`(div.value_text IS NOT NULL AND div.value_text <> '')`);
      if (operator === 'is_empty') return isEmptySql;
      if (operator === 'is_not_empty') return isNotEmptySql;
      if (value === undefined) {
        throw invalidFiltersError(`Filter '${operator}' on '${propertyKey}' requires a value.`);
      }

      switch (operator) {
        case 'eq': {
          const v = requireStringValue(value, operator, propertyKey);
          if (v === '') return isEmptySql;
          return divExists(prop.id, sql`div.value_text = ${v}`);
        }
        case 'neq': {
          const v = requireStringValue(value, operator, propertyKey);
          if (v === '') return isNotEmptySql;
          return divNotExists(prop.id, sql`div.value_text = ${v}`);
        }
        case 'contains': {
          const v = requireStringValue(value, operator, propertyKey);
          if (v === '') return sql`TRUE`;
          return divExists(prop.id, sql`div.value_text ILIKE ${escapeIlikePattern(v)} ESCAPE '\\'`);
        }
        case 'in': {
          const arr = requireStringArray(value, operator, propertyKey);
          if (arr.length === 0) return sql`FALSE`;
          const hasEmpty = arr.includes('');
          const nonEmpty = arr.filter((s) => s !== '');
          if (hasEmpty && nonEmpty.length === 0) return isEmptySql;
          const nonEmptySql = divExists(
            prop.id,
            sql`div.value_text IN (${sql.join(nonEmpty.map((s) => sql`${s}`), sql`, `)})`
          );
          return hasEmpty ? sql`(${isEmptySql} OR ${nonEmptySql})` : nonEmptySql;
        }
        case 'gt':
        case 'lt': {
          const v = requireStringValue(value, operator, propertyKey);
          if (propType === 'select' || propType === 'status') {
            const optionKeys = extractOptionKeys(prop.configJson);
            const idx = optionKeys.indexOf(v);
            if (idx >= 0) {
              const rankExpr = buildStrictOptionRankSql(sql.raw('div.value_text'), optionKeys);
              return divExists(
                prop.id,
                operator === 'gt'
                  ? sql`(${rankExpr}) > ${sql.raw(String(idx))}`
                  : sql`(${rankExpr}) < ${sql.raw(String(idx))}`
              );
            }
          }
          return divExists(
            prop.id,
            operator === 'gt' ? sql`div.value_text > ${v}` : sql`div.value_text < ${v}`
          );
        }
      }
    }

    case 'multi_select': {
      const isEmptySql = divNotExists(
        prop.id,
        sql`(div.value_json IS NOT NULL AND jsonb_typeof(div.value_json) = 'array' AND jsonb_array_length(div.value_json) > 0)`
      );
      const isNotEmptySql = divExists(
        prop.id,
        sql`(div.value_json IS NOT NULL AND jsonb_typeof(div.value_json) = 'array' AND jsonb_array_length(div.value_json) > 0)`
      );
      if (operator === 'is_empty') return isEmptySql;
      if (operator === 'is_not_empty') return isNotEmptySql;
      if (operator === 'gt' || operator === 'lt') {
        throw invalidFiltersError(`Operator '${operator}' is not supported for multi_select property '${propertyKey}'.`);
      }
      if (value === undefined) {
        throw invalidFiltersError(`Filter '${operator}' on '${propertyKey}' requires a value.`);
      }

      const buildEqSql = (): SQL => {
        if (typeof value === 'string') {
          if (value.includes('\u0000')) {
            throw invalidFiltersError(`Filter value on '${propertyKey}' contains forbidden NUL characters.`);
          }
          if (value === '') return isEmptySql;
          return divExists(
            prop.id,
            sql`(jsonb_typeof(div.value_json) = 'array' AND div.value_json @> ${JSON.stringify([value])}::jsonb)`
          );
        }
        if (Array.isArray(value)) {
          const arr = requireStringArray(value, operator, propertyKey);
          const deduped = [...new Set(arr)];
          if (deduped.length === 0) return isEmptySql;
          return divExists(
            prop.id,
            sql`(jsonb_typeof(div.value_json) = 'array' AND jsonb_array_length(div.value_json) = ${sql.raw(String(deduped.length))} AND div.value_json @> ${JSON.stringify(deduped)}::jsonb)`
          );
        }
        throw invalidFiltersError(
          `Filter '${operator}' on multi_select property '${propertyKey}' requires a string or string array.`
        );
      };

      switch (operator) {
        case 'eq':
          return buildEqSql();
        case 'neq':
          return sql`NOT (${buildEqSql()})`;
        case 'contains': {
          const v = requireStringValue(value, operator, propertyKey);
          if (v === '') return sql`TRUE`;
          return divExists(
            prop.id,
            sql`(jsonb_typeof(div.value_json) = 'array' AND div.value_json @> ${JSON.stringify([v])}::jsonb)`
          );
        }
        case 'in': {
          const arr = requireStringArray(value, operator, propertyKey);
          if (arr.length === 0) return sql`FALSE`;
          return divExists(
            prop.id,
            sql`(jsonb_typeof(div.value_json) = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(div.value_json) AS elem(k) WHERE elem.k IN (${sql.join(arr.map((s) => sql`${s}`), sql`, `)})))`
          );
        }
      }
    }

    case 'number': {
      if (operator === 'is_empty') {
        return divNotExists(prop.id, sql`div.value_number IS NOT NULL`);
      }
      if (operator === 'is_not_empty') {
        return divExists(prop.id, sql`div.value_number IS NOT NULL`);
      }
      if (operator === 'contains') {
        throw invalidFiltersError(`Operator 'contains' is not supported for number property '${propertyKey}'.`);
      }
      if (value === undefined) {
        throw invalidFiltersError(`Filter '${operator}' on '${propertyKey}' requires a value.`);
      }

      switch (operator) {
        case 'eq': {
          const n = parseFiniteNumberValue(value);
          if (n === null) {
            throw invalidFiltersError(`Filter 'eq' on number property '${propertyKey}' requires a finite number.`);
          }
          return divExists(prop.id, sql`div.value_number = ${n}::double precision`);
        }
        case 'neq': {
          const n = parseFiniteNumberValue(value);
          if (n === null) {
            throw invalidFiltersError(`Filter 'neq' on number property '${propertyKey}' requires a finite number.`);
          }
          return divNotExists(prop.id, sql`div.value_number = ${n}::double precision`);
        }
        case 'in': {
          if (!Array.isArray(value)) {
            throw invalidFiltersError(`Filter 'in' on number property '${propertyKey}' requires an array of numbers.`);
          }
          if (value.length === 0) return sql`FALSE`;
          const nums: number[] = [];
          for (const el of value) {
            const n = parseFiniteNumberValue(el);
            if (n === null) {
              throw invalidFiltersError(`Filter 'in' on number property '${propertyKey}' contains a non-numeric value.`);
            }
            nums.push(n);
          }
          return divExists(
            prop.id,
            sql`div.value_number IN (${sql.join(nums.map((n) => sql`${n}::double precision`), sql`, `)})`
          );
        }
        case 'gt': {
          const n = parseFiniteNumberValue(value);
          if (n === null) {
            throw invalidFiltersError(`Filter 'gt' on number property '${propertyKey}' requires a finite number.`);
          }
          return divExists(prop.id, sql`div.value_number > ${n}::double precision`);
        }
        case 'lt': {
          const n = parseFiniteNumberValue(value);
          if (n === null) {
            throw invalidFiltersError(`Filter 'lt' on number property '${propertyKey}' requires a finite number.`);
          }
          return divExists(prop.id, sql`div.value_number < ${n}::double precision`);
        }
      }
    }

    case 'checkbox': {
      if (operator === 'is_empty') {
        return divNotExists(prop.id, sql`div.value_bool IS NOT NULL`);
      }
      if (operator === 'is_not_empty') {
        return divExists(prop.id, sql`div.value_bool IS NOT NULL`);
      }
      if (operator === 'contains' || operator === 'gt' || operator === 'lt') {
        throw invalidFiltersError(`Operator '${operator}' is not supported for checkbox property '${propertyKey}'.`);
      }
      if (value === undefined) {
        throw invalidFiltersError(`Filter '${operator}' on '${propertyKey}' requires a value.`);
      }

      const eqTrue = divExists(prop.id, sql`div.value_bool = true`);
      const eqFalse = divNotExists(prop.id, sql`div.value_bool = true`);

      switch (operator) {
        case 'eq': {
          const b = parseBooleanFilterValue(value);
          if (b === null) {
            throw invalidFiltersError(`Filter 'eq' on checkbox property '${propertyKey}' requires a boolean.`);
          }
          return b ? eqTrue : eqFalse;
        }
        case 'neq': {
          const b = parseBooleanFilterValue(value);
          if (b === null) {
            throw invalidFiltersError(`Filter 'neq' on checkbox property '${propertyKey}' requires a boolean.`);
          }
          return b ? eqFalse : eqTrue;
        }
        case 'in': {
          if (!Array.isArray(value)) {
            throw invalidFiltersError(`Filter 'in' on checkbox property '${propertyKey}' requires an array of booleans.`);
          }
          if (value.length === 0) return sql`FALSE`;
          const set = new Set<boolean>();
          for (const el of value) {
            const b = parseBooleanFilterValue(el);
            if (b === null) {
              throw invalidFiltersError(`Filter 'in' on checkbox property '${propertyKey}' contains a non-boolean value.`);
            }
            set.add(b);
          }
          if (set.has(true) && set.has(false)) return sql`TRUE`;
          return set.has(true) ? eqTrue : eqFalse;
        }
      }
    }

    case 'date': {
      if (operator === 'is_empty') {
        return divNotExists(prop.id, sql`div.value_date IS NOT NULL`);
      }
      if (operator === 'is_not_empty') {
        return divExists(prop.id, sql`div.value_date IS NOT NULL`);
      }
      if (operator === 'contains') {
        throw invalidFiltersError(`Operator 'contains' is not supported for date property '${propertyKey}'.`);
      }
      if (value === undefined) {
        throw invalidFiltersError(`Filter '${operator}' on '${propertyKey}' requires a value.`);
      }

      const col = sql.raw('div.value_date');
      switch (operator) {
        case 'eq': {
          const spec = parseDateFilterSpec(value);
          if (!spec) {
            throw invalidFiltersError(`Filter 'eq' on date property '${propertyKey}' requires a valid ISO date or timestamp.`);
          }
          return divExists(prop.id, buildDateEqPred(col, spec));
        }
        case 'neq': {
          const spec = parseDateFilterSpec(value);
          if (!spec) {
            throw invalidFiltersError(`Filter 'neq' on date property '${propertyKey}' requires a valid ISO date or timestamp.`);
          }
          return divNotExists(prop.id, buildDateEqPred(col, spec));
        }
        case 'in': {
          if (!Array.isArray(value)) {
            throw invalidFiltersError(`Filter 'in' on date property '${propertyKey}' requires an array of dates.`);
          }
          if (value.length === 0) return sql`FALSE`;
          const specs: DateFilterSpec[] = [];
          for (const el of value) {
            const spec = parseDateFilterSpec(el);
            if (!spec) {
              throw invalidFiltersError(`Filter 'in' on date property '${propertyKey}' contains an invalid date.`);
            }
            specs.push(spec);
          }
          return divExists(prop.id, sql`(${sql.join(specs.map((s) => buildDateEqPred(col, s)), sql` OR `)})`);
        }
        case 'gt': {
          const spec = parseDateFilterSpec(value);
          if (!spec) {
            throw invalidFiltersError(`Filter 'gt' on date property '${propertyKey}' requires a valid ISO date or timestamp.`);
          }
          if (spec.kind === 'day' && spec.nextDayStart === null) {
            return sql`FALSE`;
          }
          return divExists(prop.id, buildDateGtPred(col, spec));
        }
        case 'lt': {
          const spec = parseDateFilterSpec(value);
          if (!spec) {
            throw invalidFiltersError(`Filter 'lt' on date property '${propertyKey}' requires a valid ISO date or timestamp.`);
          }
          return divExists(prop.id, buildDateLtPred(col, spec));
        }
      }
    }

    case 'person': {
      if (operator === 'is_empty') {
        return divNotExists(prop.id, sql`(div.value_text IS NOT NULL AND div.value_text <> '')`);
      }
      if (operator === 'is_not_empty') {
        return divExists(prop.id, sql`(div.value_text IS NOT NULL AND div.value_text <> '')`);
      }
      if (operator === 'gt' || operator === 'lt') {
        throw invalidFiltersError(`Operator '${operator}' is not supported for person property '${propertyKey}'.`);
      }
      if (value === undefined) {
        throw invalidFiltersError(`Filter '${operator}' on '${propertyKey}' requires a value.`);
      }

      switch (operator) {
        case 'eq': {
          const v = requireStringValue(value, operator, propertyKey).trim().toLowerCase();
          if (!UUID_REGEX.test(v)) {
            throw invalidFiltersError(`Filter 'eq' on person property '${propertyKey}' requires a valid user UUID.`);
          }
          return divExists(prop.id, sql`div.value_text = ${v}`);
        }
        case 'neq': {
          const v = requireStringValue(value, operator, propertyKey).trim().toLowerCase();
          if (!UUID_REGEX.test(v)) {
            throw invalidFiltersError(`Filter 'neq' on person property '${propertyKey}' requires a valid user UUID.`);
          }
          return divNotExists(prop.id, sql`div.value_text = ${v}`);
        }
        case 'contains': {
          const v = requireStringValue(value, operator, propertyKey);
          if (v === '') return sql`TRUE`;
          const pat = escapeIlikePattern(v);
          return sql`EXISTS (SELECT 1 FROM database_item_values div INNER JOIN users u ON u.id::text = div.value_text WHERE div.item_id = ${databaseItems.id} AND div.property_id = ${prop.id}::uuid AND (u.display_name ILIKE ${pat} ESCAPE '\\' OR u.email ILIKE ${pat} ESCAPE '\\'))`;
        }
        case 'in': {
          const arr = requireStringArray(value, operator, propertyKey);
          if (arr.length === 0) return sql`FALSE`;
          const uuids = arr.map((s) => s.trim().toLowerCase());
          if (uuids.some((u) => !UUID_REGEX.test(u))) {
            throw invalidFiltersError(`Filter 'in' on person property '${propertyKey}' requires valid user UUIDs.`);
          }
          return divExists(
            prop.id,
            sql`div.value_text IN (${sql.join(uuids.map((u) => sql`${u}`), sql`, `)})`
          );
        }
      }
    }

    default:
      throw invalidFiltersError(`Unsupported property type '${prop.type}' on '${propertyKey}'.`);
  }
}

export function buildFilterConditions(
  filters: DatabaseViewFilter[],
  ctx: PropertyResolutionContext,
  options: { strict: boolean }
): SQL[] {
  const conditions: SQL[] = [];

  for (const filter of filters) {
    try {
      const coreKey = CORE_PROPERTY_ALIASES.get(filter.propertyKey);
      if (coreKey) {
        switch (coreKey) {
          case 'title':
            conditions.push(buildCoreTextFilter(sql`${pages.title}`, filter));
            continue;
          case 'status':
            conditions.push(buildCoreOptionFilter(sql`${databaseItems.statusKey}`, ctx.statusOptionKeys, filter));
            continue;
          case 'priority':
            conditions.push(buildCoreOptionFilter(sql`${databaseItems.priorityKey}`, ctx.priorityOptionKeys, filter));
            continue;
          case 'assignee':
            conditions.push(buildCoreAssigneeFilter(filter));
            continue;
          case 'start_date':
            conditions.push(buildCoreDateFilter(sql`${databaseItems.startDate}`, filter));
            continue;
          case 'due_date':
            conditions.push(buildCoreDateFilter(sql`${databaseItems.dueDate}`, filter));
            continue;
          case 'created_at':
            conditions.push(buildCoreDateFilter(sql`${databaseItems.createdAt}`, filter));
            continue;
          case 'updated_at':
            conditions.push(buildCoreDateFilter(sql`${databaseItems.updatedAt}`, filter));
            continue;
          case 'position':
            throw invalidFiltersError("Property 'position' is sort-only and cannot be filtered.");
        }
      }

      const customProp = ctx.customPropByKey.get(filter.propertyKey);
      if (!customProp) {
        throw invalidFiltersError(`Filter references unknown property key '${filter.propertyKey}'.`);
      }

      conditions.push(buildCustomPropertyFilter(customProp, filter));
    } catch (err) {
      if (options.strict) {
        throw err;
      }
      // Saved view filters with deleted/stale keys or legacy shapes are skipped gracefully
    }
  }

  return conditions;
}

export function resolveMultiSorts(
  sorts: DatabaseViewSort[],
  ctx: PropertyResolutionContext,
  options: { strict: boolean }
): ResolvedSortTerm[] {
  const resolved: ResolvedSortTerm[] = [];
  const seenKeys = new Set<string>();

  for (const sort of sorts) {
    const direction = sort.direction === 'desc' ? 'desc' : 'asc';
    const coreKey = CORE_PROPERTY_ALIASES.get(sort.propertyKey);

    if (coreKey) {
      if (seenKeys.has(coreKey)) continue;
      seenKeys.add(coreKey);

      switch (coreKey) {
        case 'position':
          resolved.push({
            canonicalKey: 'position',
            direction,
            kind: 'position',
            nullable: false,
            expr: sql`${databaseItems.position} COLLATE "C"`,
            cursorSelectExpr: sql`${databaseItems.position}`
          });
          continue;
        case 'title':
          resolved.push({
            canonicalKey: 'title',
            direction,
            kind: 'text',
            nullable: false,
            expr: sql`${pages.title}`,
            cursorSelectExpr: sql`${pages.title}`
          });
          continue;
        case 'status': {
          const expr = buildOptionRankSql(sql`${databaseItems.statusKey}`, ctx.statusOptionKeys);
          resolved.push({
            canonicalKey: 'status',
            direction,
            kind: 'rank',
            nullable: false,
            expr,
            cursorSelectExpr: expr
          });
          continue;
        }
        case 'priority': {
          const expr = buildOptionRankSql(sql`${databaseItems.priorityKey}`, ctx.priorityOptionKeys);
          resolved.push({
            canonicalKey: 'priority',
            direction,
            kind: 'rank',
            nullable: false,
            expr,
            cursorSelectExpr: expr
          });
          continue;
        }
        case 'assignee':
          resolved.push({
            canonicalKey: 'assignee',
            direction,
            kind: 'text',
            nullable: true,
            expr: sql`${users.displayName}`,
            cursorSelectExpr: sql`${users.displayName}`
          });
          continue;
        case 'start_date':
          resolved.push({
            canonicalKey: 'start_date',
            direction,
            kind: 'timestamp',
            nullable: true,
            expr: sql`${databaseItems.startDate}`,
            cursorSelectExpr: sql`CASE WHEN ${databaseItems.startDate} IS NULL THEN NULL ELSE to_char(${databaseItems.startDate} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END`
          });
          continue;
        case 'due_date':
          resolved.push({
            canonicalKey: 'due_date',
            direction,
            kind: 'timestamp',
            nullable: true,
            expr: sql`${databaseItems.dueDate}`,
            cursorSelectExpr: sql`CASE WHEN ${databaseItems.dueDate} IS NULL THEN NULL ELSE to_char(${databaseItems.dueDate} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END`
          });
          continue;
        case 'created_at':
          resolved.push({
            canonicalKey: 'created_at',
            direction,
            kind: 'timestamp',
            nullable: false,
            expr: sql`${databaseItems.createdAt}`,
            cursorSelectExpr: sql`to_char(${databaseItems.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
          });
          continue;
        case 'updated_at':
          resolved.push({
            canonicalKey: 'updated_at',
            direction,
            kind: 'timestamp',
            nullable: false,
            expr: sql`${databaseItems.updatedAt}`,
            cursorSelectExpr: sql`to_char(${databaseItems.updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
          });
          continue;
      }
    }

    const customProp = ctx.customPropByKey.get(sort.propertyKey);
    if (!customProp) {
      if (options.strict) {
        throw invalidSortsError(`Sort references unknown property key '${sort.propertyKey}'.`);
      }
      continue;
    }

    const canonicalKey = `custom:${customProp.key}`;
    if (seenKeys.has(canonicalKey)) continue;
    seenKeys.add(canonicalKey);

    const propType = customProp.type as DatabasePropertyType | 'email';
    switch (propType) {
      case 'text':
      case 'url':
      case 'email': {
        const expr = sql`(SELECT NULLIF(div.value_text, '') FROM database_item_values div WHERE div.item_id = ${databaseItems.id} AND div.property_id = ${customProp.id}::uuid)`;
        resolved.push({
          canonicalKey,
          direction,
          kind: 'text',
          nullable: true,
          expr,
          cursorSelectExpr: expr
        });
        break;
      }
      case 'number': {
        const expr = sql`(SELECT div.value_number FROM database_item_values div WHERE div.item_id = ${databaseItems.id} AND div.property_id = ${customProp.id}::uuid)`;
        resolved.push({
          canonicalKey,
          direction,
          kind: 'number',
          nullable: true,
          expr,
          cursorSelectExpr: expr
        });
        break;
      }
      case 'checkbox': {
        const expr = sql`COALESCE((SELECT div.value_bool FROM database_item_values div WHERE div.item_id = ${databaseItems.id} AND div.property_id = ${customProp.id}::uuid), false)`;
        resolved.push({
          canonicalKey,
          direction,
          kind: 'boolean',
          nullable: false,
          expr,
          cursorSelectExpr: expr
        });
        break;
      }
      case 'date': {
        const expr = sql`(SELECT div.value_date FROM database_item_values div WHERE div.item_id = ${databaseItems.id} AND div.property_id = ${customProp.id}::uuid)`;
        const cursorSelectExpr = sql`(SELECT CASE WHEN div.value_date IS NULL THEN NULL ELSE to_char(div.value_date AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END FROM database_item_values div WHERE div.item_id = ${databaseItems.id} AND div.property_id = ${customProp.id}::uuid)`;
        resolved.push({
          canonicalKey,
          direction,
          kind: 'timestamp',
          nullable: true,
          expr,
          cursorSelectExpr
        });
        break;
      }
      case 'select':
      case 'status': {
        const optionKeys = extractOptionKeys(customProp.configJson);
        if (optionKeys.length > 0) {
          const rankCase = buildOptionRankSql(sql.raw('div.value_text'), optionKeys);
          const expr = sql`(SELECT ${rankCase} FROM database_item_values div WHERE div.item_id = ${databaseItems.id} AND div.property_id = ${customProp.id}::uuid AND div.value_text IS NOT NULL AND div.value_text <> '')`;
          resolved.push({
            canonicalKey,
            direction,
            kind: 'rank',
            nullable: true,
            expr,
            cursorSelectExpr: expr
          });
        } else {
          const expr = sql`(SELECT NULLIF(div.value_text, '') FROM database_item_values div WHERE div.item_id = ${databaseItems.id} AND div.property_id = ${customProp.id}::uuid)`;
          resolved.push({
            canonicalKey,
            direction,
            kind: 'text',
            nullable: true,
            expr,
            cursorSelectExpr: expr
          });
        }
        break;
      }
      case 'multi_select': {
        const expr = sql`(SELECT div.value_json ->> 0 FROM database_item_values div WHERE div.item_id = ${databaseItems.id} AND div.property_id = ${customProp.id}::uuid AND jsonb_typeof(div.value_json) = 'array')`;
        resolved.push({
          canonicalKey,
          direction,
          kind: 'text',
          nullable: true,
          expr,
          cursorSelectExpr: expr
        });
        break;
      }
      case 'person': {
        const expr = sql`(SELECT u.display_name FROM database_item_values div INNER JOIN users u ON u.id::text = div.value_text WHERE div.item_id = ${databaseItems.id} AND div.property_id = ${customProp.id}::uuid LIMIT 1)`;
        resolved.push({
          canonicalKey,
          direction,
          kind: 'text',
          nullable: true,
          expr,
          cursorSelectExpr: expr
        });
        break;
      }
    }
  }

  return resolved;
}

export function buildMultiSortOrderBy(resolvedSorts: ResolvedSortTerm[]): SQL[] {
  const orderBy: SQL[] = [];
  for (const s of resolvedSorts) {
    if (s.kind === 'position') {
      orderBy.push(s.direction === 'desc' ? sql`(${s.expr}) DESC` : sql`(${s.expr}) ASC`);
    } else if (s.nullable) {
      orderBy.push(
        s.direction === 'desc' ? sql`(${s.expr}) DESC NULLS LAST` : sql`(${s.expr}) ASC NULLS LAST`
      );
    } else {
      orderBy.push(s.direction === 'desc' ? sql`(${s.expr}) DESC` : sql`(${s.expr}) ASC`);
    }
  }

  if (!resolvedSorts.some((s) => s.canonicalKey === 'position')) {
    orderBy.push(sql`${databaseItems.position} COLLATE "C" ASC`);
  }
  orderBy.push(asc(databaseItems.id));
  return orderBy;
}

export function computeMultiSortSignature(resolvedSorts: ResolvedSortTerm[]): string {
  return resolvedSorts.map((s) => `${s.canonicalKey}:${s.direction}`).join(',');
}

export function encodeMultiSortCursor(
  row: { id: string; position: string; sortCursorValues: Array<string | number | boolean | null> | null },
  resolvedSorts: ResolvedSortTerm[]
): string {
  const rawVals = row.sortCursorValues;
  const vals = Array.isArray(rawVals)
    ? rawVals
    : typeof rawVals === 'string'
      ? (JSON.parse(rawVals) as Array<string | number | boolean | null>)
      : [];
  const hasPos = resolvedSorts.some((s) => s.canonicalKey === 'position');
  const payload: MultiSortCursorPayload = {
    v: 2,
    sig: computeMultiSortSignature(resolvedSorts),
    vals,
    ...(hasPos ? {} : { pos: row.position }),
    id: row.id
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function decodeAndValidateMultiSortCursor(
  rawCursor: string,
  resolvedSorts: ResolvedSortTerm[]
): MultiSortCursorPayload {
  if (Buffer.byteLength(rawCursor, 'utf8') > MAX_CURSOR_BYTES) {
    throw invalidCursorError('Pagination cursor exceeds maximum allowed size.');
  }

  let parsed: unknown;
  try {
    const decoded = Buffer.from(rawCursor, 'base64url').toString('utf8');
    parsed = JSON.parse(decoded);
  } catch {
    throw invalidCursorError('Pagination cursor is malformed.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw invalidCursorError('Pagination cursor has an invalid structure.');
  }

  const obj = parsed as Record<string, unknown>;
  const expectedSig = computeMultiSortSignature(resolvedSorts);
  const hasPos = resolvedSorts.some((s) => s.canonicalKey === 'position');

  if (
    obj.v !== 2 ||
    obj.sig !== expectedSig ||
    !Array.isArray(obj.vals) ||
    obj.vals.length !== resolvedSorts.length ||
    typeof obj.id !== 'string' ||
    !UUID_REGEX.test(obj.id)
  ) {
    throw invalidCursorError('Pagination cursor does not match the active sort parameters.');
  }

  if (!hasPos) {
    if (
      typeof obj.pos !== 'string' ||
      obj.pos.length === 0 ||
      obj.pos.length > MAX_CURSOR_POS_CHARS ||
      obj.pos.includes('\u0000')
    ) {
      throw invalidCursorError('Pagination cursor position tie-breaker is invalid.');
    }
  } else if (obj.pos !== undefined) {
    throw invalidCursorError('Pagination cursor contains unexpected position field.');
  }

  for (let i = 0; i < resolvedSorts.length; i++) {
    const term = resolvedSorts[i]!;
    const val = obj.vals[i];

    if (val === null) {
      if (!term.nullable) {
        throw invalidCursorError('Pagination cursor contains null for non-nullable sort column.');
      }
      continue;
    }

    switch (term.kind) {
      case 'timestamp':
        if (typeof val !== 'string' || !isValidStrictUtcCursorTimestamp(val)) {
          throw invalidCursorError('Pagination cursor timestamp value is invalid.');
        }
        break;
      case 'number':
        if (typeof val !== 'number' || !Number.isFinite(val)) {
          throw invalidCursorError('Pagination cursor numeric value is invalid.');
        }
        break;
      case 'rank':
        if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 0 || val > 10_000) {
          throw invalidCursorError('Pagination cursor rank value is invalid.');
        }
        break;
      case 'boolean':
        if (typeof val !== 'boolean') {
          throw invalidCursorError('Pagination cursor boolean value is invalid.');
        }
        break;
      case 'text':
      case 'position':
        if (
          typeof val !== 'string' ||
          val.length > MAX_CURSOR_TEXT_VAL_CHARS ||
          val.includes('\u0000')
        ) {
          throw invalidCursorError('Pagination cursor text value is invalid.');
        }
        break;
      case 'uuid':
        if (typeof val !== 'string' || !UUID_REGEX.test(val)) {
          throw invalidCursorError('Pagination cursor UUID value is invalid.');
        }
        break;
    }
  }

  return obj as unknown as MultiSortCursorPayload;
}

function typedCursorVal(term: ResolvedSortTerm, val: string | number | boolean): SQL {
  switch (term.kind) {
    case 'timestamp':
      return sql`${val as string}::timestamptz`;
    case 'number':
      return sql`${val as number}::double precision`;
    case 'rank':
      return sql`${val as number}::integer`;
    case 'boolean':
      return sql`${val as boolean}::boolean`;
    case 'uuid':
      return sql`${val as string}::uuid`;
    default:
      return sql`${val as string}`;
  }
}

export function buildMultiSortCursorCondition(
  cursor: MultiSortCursorPayload,
  resolvedSorts: ResolvedSortTerm[]
): SQL {
  const hasPos = resolvedSorts.some((s) => s.canonicalKey === 'position');

  const cols: ResolvedSortTerm[] = [
    ...resolvedSorts,
    ...(hasPos
      ? []
      : [
          {
            canonicalKey: 'position',
            direction: 'asc' as const,
            kind: 'position' as const,
            nullable: false,
            expr: sql`${databaseItems.position} COLLATE "C"`,
            cursorSelectExpr: sql`${databaseItems.position}`
          }
        ]),
    {
      canonicalKey: 'id',
      direction: 'asc' as const,
      kind: 'uuid' as const,
      nullable: false,
      expr: sql`${databaseItems.id}`,
      cursorSelectExpr: sql`${databaseItems.id}`
    }
  ];

  const cVals: Array<string | number | boolean | null> = [
    ...cursor.vals,
    ...(hasPos ? [] : [cursor.pos!]),
    cursor.id
  ];

  const branches: SQL[] = [];
  const eqPrefix: SQL[] = [];

  for (let i = 0; i < cols.length; i++) {
    const col = cols[i]!;
    const val = cVals[i]!;

    // Build "strictly after cursor at column i" predicate (under NULLS LAST)
    if (val !== null) {
      const op = col.direction === 'desc' ? '<' : '>';
      const tv = typedCursorVal(col, val);
      const afterPred = col.nullable
        ? sql`((${col.expr}) ${sql.raw(op)} ${tv} OR (${col.expr}) IS NULL)`
        : sql`(${col.expr}) ${sql.raw(op)} ${tv}`;

      if (eqPrefix.length === 0) {
        branches.push(afterPred);
      } else {
        branches.push(sql`(${sql.join([...eqPrefix, afterPred], sql` AND `)})`);
      }
    }

    // Advance equality prefix for subsequent columns
    const eqPred =
      val === null
        ? sql`(${col.expr}) IS NULL`
        : sql`(${col.expr}) = ${typedCursorVal(col, val)}`;
    eqPrefix.push(eqPred);
  }

  if (branches.length === 0) {
    return sql`FALSE`;
  }
  return sql`(${sql.join(branches, sql` OR `)})`;
}
