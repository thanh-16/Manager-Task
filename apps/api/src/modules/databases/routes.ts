import { and, asc, count, desc, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { type ZodError } from 'zod';
import {
  BulkDeleteItemsSchema,
  BulkUpdateItemsSchema,
  CreateDatabaseItemSchema,
  CreateDatabaseSchema,
  CreatePropertySchema,
  CreateViewSchema,
  DatabaseViewFiltersQuerySchema,
  DatabaseViewSortsQuerySchema,
  ListActivityQuerySchema,
  MoveDatabaseItemSchema,
  UpdateDatabaseItemSchema,
  UpdateDatabaseSchema,
  UpdatePropertySchema,
  UpdateViewSchema,
  compareFractionalKeys,
  extractPlainTextFromTipTap,
  generateKeyBetween,
  generateNKeysBetween,
  isKeyNearLimit,
  isSafeLinkUrl,
  markdownToTipTapDoc,
  sanitizeTipTapDoc,
  type CustomPropertyValue,
  type CustomValuesMap,
  type DatabasePropertyConfig,
  type DatabasePropertyType,
  type DatabaseViewConfig,
  type DatabaseViewFilter,
  type DatabaseViewSort,
  type TipTapDoc
} from '@teamdesk/shared';
import {
  activityLogs,
  comments,
  databaseItemValues,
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
import { DEFAULT_PRIORITY_OPTIONS, DEFAULT_STATUS_OPTIONS } from '../../db/seed.js';
import { AppError, assertUuid, formatZodErrors, parseJsonBody } from '../../lib/errors.js';
import {
  generateBetweenPositionWithRebalance,
  generateNTailPositionsWithRebalance,
  generateTailPositionWithRebalance
} from '../../lib/fractionalRebalance.js';
import { resolveSpaceBroadcastScope } from '../../lib/realtimeBus.js';
import { getAuth, requireAuth, requireRole } from '../../middleware/auth.js';
import { extractClientId } from '../../middleware/errorHandler.js';
import type { AppDeps, AppEnv, AuthContext } from '../../types.js';
import {
  broadcastNotifications,
  formatActivityLogDto,
  insertActivityLogs,
  insertNotifications,
  isUserSpaceAccessible,
  lockNotificationsForCascadeDelete,
  parseQueryWithSchema,
  toIsoString,
  truncateText,
  type ActivityLogInsertInput,
  type NotificationInsertInput
} from '../collaboration/service.js';
import {
  RetrySpaceLockError,
  assertSpaceAccess,
  canAccessSpace,
  canAccessSpaceFilter,
  runDbTransactionWithSpaceRetry
} from '../spaces/routes.js';
import {
  UUID_REGEX,
  buildFilterConditions,
  buildMultiSortCursorCondition,
  buildMultiSortOrderBy,
  createPropertyResolutionContext,
  decodeAndValidateMultiSortCursor,
  encodeMultiSortCursor,
  isValidCustomDateInput,
  isValidStrictUtcCursorTimestamp,
  parseFiltersQueryParam,
  parseSortsQueryParam,
  resolveMultiSorts,
  type MultiSortCursorPayload,
  type ResolvedSortTerm
} from './viewQueryEngine.js';

export { RetrySpaceLockError, runDbTransactionWithSpaceRetry };

type DbLike = Pick<AppDeps['db'], 'select'>;

function jsonValuesEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

interface OptionConfig {
  options?: Array<{ key: string; label: string; color: string }>;
}

export function parseValidIsoTimestamp(
  value: string | null | undefined,
  fieldName: string
): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;

  const match = /^(\d{4})-(\d{2})-(\d{2})T/.exec(value);
  if (!match) {
    throw new AppError({
      status: 422,
      title: 'Validation Failed',
      detail: `${fieldName} must be a valid ISO-8601 timestamp with UTC year between 0001 and 9999.`,
      errorCode: 'VALIDATION_ERROR',
      errors: { [fieldName]: [`${fieldName} must be a valid ISO-8601 timestamp between years 0001 and 9999.`] }
    });
  }

  const year = Number(match[1]);
  if (year < 1 || year > 9999) {
    throw new AppError({
      status: 422,
      title: 'Validation Failed',
      detail: `${fieldName} must be a valid ISO-8601 timestamp with UTC year between 0001 and 9999.`,
      errorCode: 'VALIDATION_ERROR',
      errors: { [fieldName]: [`${fieldName} must have a UTC year between 0001 and 9999.`] }
    });
  }

  const parsedMs = Date.parse(value);
  if (Number.isNaN(parsedMs)) {
    throw new AppError({
      status: 422,
      title: 'Validation Failed',
      detail: `${fieldName} must be a valid ISO-8601 timestamp with UTC year between 0001 and 9999.`,
      errorCode: 'VALIDATION_ERROR',
      errors: { [fieldName]: [`${fieldName} is not a valid timestamp.`] }
    });
  }

  const parsedDate = new Date(parsedMs);
  const utcYear = parsedDate.getUTCFullYear();
  if (Number.isNaN(utcYear) || utcYear < 1 || utcYear > 9999) {
    throw new AppError({
      status: 422,
      title: 'Validation Failed',
      detail: `${fieldName} must be a valid ISO-8601 timestamp with UTC year between 0001 and 9999.`,
      errorCode: 'VALIDATION_ERROR',
      errors: { [fieldName]: [`${fieldName} must have a UTC year between 0001 and 9999.`] }
    });
  }

  return parsedDate;
}

export function parseValidDueDate(value: string | null | undefined): Date | null | undefined {
  return parseValidIsoTimestamp(value, 'dueDate');
}

export function assertValidDateOrder(startDate: Date | null, dueDate: Date | null): void {
  if (startDate && dueDate && startDate.getTime() > dueDate.getTime()) {
    throw new AppError({
      status: 422,
      title: 'Validation Failed',
      detail: 'dueDate must be on or after startDate.',
      errorCode: 'VALIDATION_ERROR',
      errors: { dueDate: ['dueDate must be on or after startDate.'] }
    });
  }
}

const OPTION_PROPERTY_TYPES = new Set<DatabasePropertyType>(['status', 'select', 'multi_select']);

type SortByField = 'position' | 'title' | 'startDate' | 'dueDate' | 'updatedAt' | 'priority';
type SortDir = 'asc' | 'desc';
const ALLOWED_SORT_BY_FIELDS = new Set<SortByField>(['position', 'title', 'startDate', 'dueDate', 'updatedAt', 'priority']);

async function parseItemBodyWithProtoGuard<T>(
  c: Context,
  parser: { safeParse: (input: unknown) => { success: true; data: T } | { success: false; error: ZodError } }
): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new AppError({
      status: 400,
      title: 'Invalid JSON Body',
      detail: 'Request body must be valid JSON.',
      errorCode: 'INVALID_JSON'
    });
  }

  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    const rawCustomValues = (raw as Record<string, unknown>).customValues;
    if (
      rawCustomValues !== null &&
      typeof rawCustomValues === 'object' &&
      !Array.isArray(rawCustomValues) &&
      Object.getOwnPropertyNames(rawCustomValues).includes('__proto__')
    ) {
      throw new AppError({
        status: 422,
        title: 'Unknown Custom Property',
        detail: "Custom property '__proto__' does not exist in this database.",
        errorCode: 'UNKNOWN_CUSTOM_PROPERTY'
      });
    }
  }

  const result = parser.safeParse(raw);
  if (!result.success) {
    throw new AppError({
      status: 422,
      title: 'Validation Failed',
      detail: 'One or more request fields failed validation.',
      errorCode: 'VALIDATION_ERROR',
      errors: formatZodErrors(result.error)
    });
  }
  return result.data;
}

interface DatabaseCursorPayload {
  v: 1;
  sortBy: SortByField;
  sortDir: SortDir;
  val: string | null;
  id: string;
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

function slugifyPropertyKey(name: string): string {
  const ascii = name
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const base = /^[a-z]/.test(ascii) ? ascii : `prop_${ascii || 'field'}`;
  return base.slice(0, 56).replace(/_+$/g, '') || 'prop_field';
}

function validateAndNormalizePropertyConfig(
  type: DatabasePropertyType,
  configJson: DatabasePropertyConfig | undefined,
  options?: { requireNonEmptyOptions?: boolean }
): DatabasePropertyConfig {
  if (!configJson) {
    if (options?.requireNonEmptyOptions) {
      throw new AppError({
        status: 422,
        title: 'Invalid Property Configuration',
        detail: 'System status and priority properties require at least one option.',
        errorCode: 'INVALID_PROPERTY_CONFIG'
      });
    }
    return {};
  }

  if (!OPTION_PROPERTY_TYPES.has(type)) {
    if (configJson.options !== undefined && configJson.options.length > 0) {
      throw new AppError({
        status: 422,
        title: 'Invalid Property Configuration',
        detail: `Property type '${type}' does not accept select options.`,
        errorCode: 'INVALID_PROPERTY_CONFIG'
      });
    }
    const rest = { ...configJson };
    delete rest.options;
    return rest;
  }

  if (configJson.options === undefined) {
    if (options?.requireNonEmptyOptions) {
      throw new AppError({
        status: 422,
        title: 'Invalid Property Configuration',
        detail: 'Options array is required and must contain at least one option.',
        errorCode: 'INVALID_PROPERTY_CONFIG'
      });
    }
    return configJson;
  }

  if (options?.requireNonEmptyOptions && configJson.options.length === 0) {
    throw new AppError({
      status: 422,
      title: 'Invalid Property Configuration',
      detail: 'At least one option is required.',
      errorCode: 'INVALID_PROPERTY_CONFIG'
    });
  }

  const seenKeys = new Set<string>();
  for (const opt of configJson.options) {
    if (seenKeys.has(opt.key)) {
      throw new AppError({
        status: 422,
        title: 'Duplicate Option Key',
        detail: `Duplicate option key '${opt.key}' in property configuration.`,
        errorCode: 'DUPLICATE_OPTION_KEY'
      });
    }
    seenKeys.add(opt.key);
  }

  return configJson;
}

export async function validateItemStatusAndPriority(
  db: DbLike,
  databaseId: string,
  statusKey?: string,
  priorityKey?: string,
  options?: { lockForShare?: boolean }
): Promise<void> {
  if (statusKey === undefined && priorityKey === undefined) return;
  const baseQuery = db
    .select({ key: databaseProperties.key, configJson: databaseProperties.configJson })
    .from(databaseProperties)
    .where(and(eq(databaseProperties.databaseId, databaseId), inArray(databaseProperties.key, ['status', 'priority'])))
    .orderBy(asc(databaseProperties.id));
  const props = options?.lockForShare ? await baseQuery.for('share') : await baseQuery;

  if (statusKey !== undefined) {
    const statusProp = props.find((p) => p.key === 'status');
    const options = (statusProp?.configJson as OptionConfig | undefined)?.options ?? DEFAULT_STATUS_OPTIONS;
    if (!options.some((o) => o.key === statusKey)) {
      throw new AppError({
        status: 422,
        title: 'Invalid Status Key',
        detail: `Status '${statusKey}' is not defined in this database schema.`,
        errorCode: 'INVALID_STATUS_KEY'
      });
    }
  }

  if (priorityKey !== undefined) {
    const prioProp = props.find((p) => p.key === 'priority');
    const options = (prioProp?.configJson as OptionConfig | undefined)?.options ?? DEFAULT_PRIORITY_OPTIONS;
    if (!options.some((o) => o.key === priorityKey)) {
      throw new AppError({
        status: 422,
        title: 'Invalid Priority Key',
        detail: `Priority '${priorityKey}' is not defined in this database schema.`,
        errorCode: 'INVALID_PRIORITY_KEY'
      });
    }
  }
}

async function validateAssigneeInWorkspace(db: DbLike, workspaceId: string, assigneeId: string | null | undefined) {
  if (!assigneeId) return;
  const member = await db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.userId, assigneeId),
        eq(workspaceMembers.isActive, true),
        eq(users.isActive, true)
      )
    )
    .limit(1);
  if (!member[0]) {
    throw new AppError({
      status: 422,
      title: 'Invalid Assignee',
      detail: 'Assigned user is not an active member of this workspace.',
      errorCode: 'INVALID_ASSIGNEE'
    });
  }
}

interface PreparedItemValueRow {
  propertyId: string;
  key: string;
  normalizedValue: CustomPropertyValue | null;
  valueText: string | null;
  valueNumber: number | null;
  valueBool: boolean | null;
  valueDate: Date | null;
  valueJson: unknown;
}

async function validateAndPrepareCustomValues(
  db: DbLike,
  params: {
    workspaceId: string;
    databaseId: string;
    customValues?: CustomValuesMap;
    lockForShare?: boolean;
  }
): Promise<{
  toDeletePropIds: string[];
  toUpsert: PreparedItemValueRow[];
}> {
  if (!params.customValues) {
    return { toDeletePropIds: [], toUpsert: [] };
  }

  const entries = Object.entries(params.customValues);
  if (entries.length === 0) {
    return { toDeletePropIds: [], toUpsert: [] };
  }

  const propsQuery = db
    .select()
    .from(databaseProperties)
    .where(eq(databaseProperties.databaseId, params.databaseId))
    .orderBy(asc(databaseProperties.id));
  const props = params.lockForShare ? await propsQuery.for('share') : await propsQuery;

  const propByKey = new Map(props.map((p) => [p.key, p]));

  const candidatePersonIds: string[] = [];
  for (const [key, val] of entries) {
    const prop = propByKey.get(key);
    if (prop && !prop.isSystem && prop.type === 'person' && typeof val === 'string' && val.trim() !== '') {
      if (!UUID_REGEX.test(val)) {
        throw new AppError({
          status: 422,
          title: 'Invalid Custom Value',
          detail: `Property '${key}' must be a valid user UUID.`,
          errorCode: 'INVALID_CUSTOM_VALUE'
        });
      }
      candidatePersonIds.push(val);
    }
  }

  const activePersonSet = new Set<string>();
  if (candidatePersonIds.length > 0) {
    const uniqueIds = [...new Set(candidatePersonIds)];
    const activeMembers = await db
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(
        and(
          eq(workspaceMembers.workspaceId, params.workspaceId),
          inArray(workspaceMembers.userId, uniqueIds),
          eq(workspaceMembers.isActive, true),
          eq(users.isActive, true)
        )
      );
    for (const m of activeMembers) {
      activePersonSet.add(m.userId);
    }
  }

  const toDeletePropIds: string[] = [];
  const toUpsert: PreparedItemValueRow[] = [];

  for (const [key, rawVal] of entries) {
    const prop = propByKey.get(key);
    if (!prop) {
      throw new AppError({
        status: 422,
        title: 'Unknown Custom Property',
        detail: `Custom property '${key}' does not exist in this database.`,
        errorCode: 'UNKNOWN_CUSTOM_PROPERTY'
      });
    }
    if (prop.isSystem) {
      throw new AppError({
        status: 422,
        title: 'System Property Not Allowed',
        detail: `System property '${key}' must be updated via top-level task fields.`,
        errorCode: 'SYSTEM_PROPERTY_IN_CUSTOM_VALUES'
      });
    }

    if (rawVal === null) {
      toDeletePropIds.push(prop.id);
      continue;
    }

    const propOptions = ((prop.configJson as OptionConfig | undefined)?.options ?? []).map((o) => o.key);
    const propType = prop.type as DatabasePropertyType;

    switch (propType) {
      case 'text': {
        if (typeof rawVal !== 'string') {
          throw new AppError({
            status: 422,
            title: 'Invalid Custom Value',
            detail: `Property '${key}' expects a string value.`,
            errorCode: 'INVALID_CUSTOM_VALUE'
          });
        }
        if (rawVal === '') {
          toDeletePropIds.push(prop.id);
        } else {
          toUpsert.push({
            propertyId: prop.id,
            key,
            normalizedValue: rawVal,
            valueText: rawVal,
            valueNumber: null,
            valueBool: null,
            valueDate: null,
            valueJson: null
          });
        }
        break;
      }
      case 'url': {
        if (typeof rawVal !== 'string') {
          throw new AppError({
            status: 422,
            title: 'Invalid Custom Value',
            detail: `Property '${key}' expects a URL string.`,
            errorCode: 'INVALID_CUSTOM_VALUE'
          });
        }
        const trimmed = rawVal.trim();
        if (trimmed === '') {
          toDeletePropIds.push(prop.id);
        } else {
          if (!isSafeLinkUrl(trimmed)) {
            throw new AppError({
              status: 422,
              title: 'Invalid Custom Value',
              detail: `Property '${key}' must be a safe http/https/mailto URL.`,
              errorCode: 'INVALID_CUSTOM_VALUE'
            });
          }
          toUpsert.push({
            propertyId: prop.id,
            key,
            normalizedValue: trimmed,
            valueText: trimmed,
            valueNumber: null,
            valueBool: null,
            valueDate: null,
            valueJson: null
          });
        }
        break;
      }
      case 'number': {
        if (typeof rawVal !== 'number' || !Number.isFinite(rawVal)) {
          throw new AppError({
            status: 422,
            title: 'Invalid Custom Value',
            detail: `Property '${key}' expects a finite number.`,
            errorCode: 'INVALID_CUSTOM_VALUE'
          });
        }
        toUpsert.push({
          propertyId: prop.id,
          key,
          normalizedValue: rawVal,
          valueText: null,
          valueNumber: rawVal,
          valueBool: null,
          valueDate: null,
          valueJson: null
        });
        break;
      }
      case 'checkbox': {
        if (typeof rawVal !== 'boolean') {
          throw new AppError({
            status: 422,
            title: 'Invalid Custom Value',
            detail: `Property '${key}' expects a boolean value.`,
            errorCode: 'INVALID_CUSTOM_VALUE'
          });
        }
        toUpsert.push({
          propertyId: prop.id,
          key,
          normalizedValue: rawVal,
          valueText: null,
          valueNumber: null,
          valueBool: rawVal,
          valueDate: null,
          valueJson: null
        });
        break;
      }
      case 'date': {
        if (typeof rawVal !== 'string') {
          throw new AppError({
            status: 422,
            title: 'Invalid Custom Value',
            detail: `Property '${key}' expects an ISO date string.`,
            errorCode: 'INVALID_CUSTOM_VALUE'
          });
        }
        const trimmed = rawVal.trim();
        if (trimmed === '') {
          toDeletePropIds.push(prop.id);
        } else {
          const parsedDate = isValidCustomDateInput(trimmed);
          if (!parsedDate) {
            throw new AppError({
              status: 422,
              title: 'Invalid Custom Value',
              detail: `Property '${key}' must be a valid ISO date string (years 0001-9999).`,
              errorCode: 'INVALID_CUSTOM_VALUE'
            });
          }
          toUpsert.push({
            propertyId: prop.id,
            key,
            normalizedValue: parsedDate.toISOString(),
            valueText: null,
            valueNumber: null,
            valueBool: null,
            valueDate: parsedDate,
            valueJson: null
          });
        }
        break;
      }
      case 'select':
      case 'status': {
        if (typeof rawVal !== 'string') {
          throw new AppError({
            status: 422,
            title: 'Invalid Custom Value',
            detail: `Property '${key}' expects an option key string.`,
            errorCode: 'INVALID_CUSTOM_VALUE'
          });
        }
        if (rawVal === '') {
          toDeletePropIds.push(prop.id);
        } else {
          if (!propOptions.includes(rawVal)) {
            throw new AppError({
              status: 422,
              title: 'Invalid Custom Value',
              detail: `Option '${rawVal}' is not valid for property '${key}'.`,
              errorCode: 'INVALID_CUSTOM_VALUE'
            });
          }
          toUpsert.push({
            propertyId: prop.id,
            key,
            normalizedValue: rawVal,
            valueText: rawVal,
            valueNumber: null,
            valueBool: null,
            valueDate: null,
            valueJson: null
          });
        }
        break;
      }
      case 'multi_select': {
        if (!Array.isArray(rawVal) || !rawVal.every((v) => typeof v === 'string')) {
          throw new AppError({
            status: 422,
            title: 'Invalid Custom Value',
            detail: `Property '${key}' expects an array of option keys.`,
            errorCode: 'INVALID_CUSTOM_VALUE'
          });
        }
        const deduped = [...new Set(rawVal)];
        if (deduped.length === 0) {
          toDeletePropIds.push(prop.id);
        } else {
          for (const optKey of deduped) {
            if (!propOptions.includes(optKey)) {
              throw new AppError({
                status: 422,
                title: 'Invalid Custom Value',
                detail: `Option '${optKey}' is not valid for property '${key}'.`,
                errorCode: 'INVALID_CUSTOM_VALUE'
              });
            }
          }
          toUpsert.push({
            propertyId: prop.id,
            key,
            normalizedValue: deduped,
            valueText: null,
            valueNumber: null,
            valueBool: null,
            valueDate: null,
            valueJson: deduped
          });
        }
        break;
      }
      case 'person': {
        if (typeof rawVal !== 'string') {
          throw new AppError({
            status: 422,
            title: 'Invalid Custom Value',
            detail: `Property '${key}' expects a user UUID string.`,
            errorCode: 'INVALID_CUSTOM_VALUE'
          });
        }
        const trimmed = rawVal.trim();
        if (trimmed === '') {
          toDeletePropIds.push(prop.id);
        } else {
          if (!activePersonSet.has(trimmed)) {
            throw new AppError({
              status: 422,
              title: 'Invalid Custom Value',
              detail: `User '${trimmed}' is not an active member of this workspace.`,
              errorCode: 'INVALID_CUSTOM_VALUE'
            });
          }
          toUpsert.push({
            propertyId: prop.id,
            key,
            normalizedValue: trimmed,
            valueText: trimmed,
            valueNumber: null,
            valueBool: null,
            valueDate: null,
            valueJson: null
          });
        }
        break;
      }
    }
  }

  return { toDeletePropIds, toUpsert };
}

async function applyPreparedCustomValues(
  tx: AppDeps['db'],
  itemId: string,
  prepared: { toDeletePropIds: string[]; toUpsert: PreparedItemValueRow[] }
): Promise<void> {
  if (prepared.toDeletePropIds.length > 0) {
    await tx
      .delete(databaseItemValues)
      .where(
        and(
          eq(databaseItemValues.itemId, itemId),
          inArray(databaseItemValues.propertyId, prepared.toDeletePropIds)
        )
      );
  }

  if (prepared.toUpsert.length > 0) {
    const now = new Date();
    await tx
      .insert(databaseItemValues)
      .values(
        prepared.toUpsert.map((row) => ({
          itemId,
          propertyId: row.propertyId,
          valueText: row.valueText,
          valueNumber: row.valueNumber,
          valueBool: row.valueBool,
          valueDate: row.valueDate,
          valueJson: row.valueJson,
          updatedAt: now
        }))
      )
      .onConflictDoUpdate({
        target: [databaseItemValues.itemId, databaseItemValues.propertyId],
        set: {
          valueText: sql`excluded.value_text`,
          valueNumber: sql`excluded.value_number`,
          valueBool: sql`excluded.value_bool`,
          valueDate: sql`excluded.value_date`,
          valueJson: sql`excluded.value_json`,
          updatedAt: sql`excluded.updated_at`
        }
      });
  }
}

async function applyPreparedCustomValuesBatch(
  tx: AppDeps['db'],
  itemIds: string[],
  prepared: { toDeletePropIds: string[]; toUpsert: PreparedItemValueRow[] },
  now: Date
): Promise<void> {
  if (itemIds.length === 0) return;

  if (prepared.toDeletePropIds.length > 0) {
    await tx
      .delete(databaseItemValues)
      .where(
        and(
          inArray(databaseItemValues.itemId, itemIds),
          inArray(databaseItemValues.propertyId, prepared.toDeletePropIds)
        )
      );
  }

  if (prepared.toUpsert.length > 0) {
    const allRows = itemIds.flatMap((itemId) =>
      prepared.toUpsert.map((row) => ({
        itemId,
        propertyId: row.propertyId,
        valueText: row.valueText,
        valueNumber: row.valueNumber,
        valueBool: row.valueBool,
        valueDate: row.valueDate,
        valueJson: row.valueJson,
        updatedAt: now
      }))
    );

    const CHUNK_SIZE = 500;
    for (let i = 0; i < allRows.length; i += CHUNK_SIZE) {
      await tx
        .insert(databaseItemValues)
        .values(allRows.slice(i, i + CHUNK_SIZE))
        .onConflictDoUpdate({
          target: [databaseItemValues.itemId, databaseItemValues.propertyId],
          set: {
            valueText: sql`excluded.value_text`,
            valueNumber: sql`excluded.value_number`,
            valueBool: sql`excluded.value_bool`,
            valueDate: sql`excluded.value_date`,
            valueJson: sql`excluded.value_json`,
            updatedAt: sql`excluded.updated_at`
          }
        });
    }
  }
}

export async function loadCustomValuesForItems(db: DbLike, itemIds: string[]): Promise<Map<string, CustomValuesMap>> {
  const result = new Map<string, CustomValuesMap>();
  if (itemIds.length === 0) return result;

  const rows = await db
    .select({
      itemId: databaseItemValues.itemId,
      key: databaseProperties.key,
      type: databaseProperties.type,
      valueText: databaseItemValues.valueText,
      valueNumber: databaseItemValues.valueNumber,
      valueBool: databaseItemValues.valueBool,
      valueDate: databaseItemValues.valueDate,
      valueJson: databaseItemValues.valueJson
    })
    .from(databaseItemValues)
    .innerJoin(databaseProperties, eq(databaseProperties.id, databaseItemValues.propertyId))
    .where(inArray(databaseItemValues.itemId, itemIds));

  for (const row of rows) {
    let val: CustomPropertyValue | null = null;
    switch (row.type as DatabasePropertyType) {
      case 'number':
        val = row.valueNumber !== null ? row.valueNumber : null;
        break;
      case 'checkbox':
        val = row.valueBool !== null ? row.valueBool : null;
        break;
      case 'date':
        val = row.valueDate ? row.valueDate.toISOString() : null;
        break;
      case 'multi_select':
        val = Array.isArray(row.valueJson) ? (row.valueJson as string[]) : null;
        break;
      default:
        val = row.valueText !== null ? row.valueText : null;
        break;
    }

    if (val !== null) {
      let map = result.get(row.itemId);
      if (!map) {
        map = {};
        result.set(row.itemId, map);
      }
      Object.defineProperty(map, row.key, {
        value: val,
        enumerable: true,
        writable: true,
        configurable: true
      });
    }
  }

  return result;
}

function encodeCursor(
  row: {
    id: string;
    position: string;
    title: string;
    startDateCursor: string | null;
    dueDateCursor: string | null;
    updatedAtCursor: string;
    priorityKey: string;
  },
  sortBy: SortByField,
  sortDir: SortDir
): string {
  let val: string | null;
  switch (sortBy) {
    case 'title':
      val = row.title;
      break;
    case 'startDate':
      val = row.startDateCursor;
      break;
    case 'dueDate':
      val = row.dueDateCursor;
      break;
    case 'updatedAt':
      val = row.updatedAtCursor;
      break;
    case 'priority':
      val = row.priorityKey;
      break;
    default:
      val = row.position;
      break;
  }

  const payload: DatabaseCursorPayload = {
    v: 1,
    sortBy,
    sortDir,
    val,
    id: row.id
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeAndValidateCursor(
  rawCursor: string,
  expectedSortBy: SortByField,
  expectedSortDir: SortDir
): DatabaseCursorPayload {
  if (Buffer.byteLength(rawCursor, 'utf8') > 8_192) {
    throw new AppError({
      status: 400,
      title: 'Invalid Cursor',
      detail: 'Pagination cursor exceeds maximum allowed size.',
      errorCode: 'INVALID_CURSOR'
    });
  }

  let parsed: unknown;
  try {
    const decoded = Buffer.from(rawCursor, 'base64url').toString('utf8');
    parsed = JSON.parse(decoded);
  } catch {
    throw new AppError({
      status: 400,
      title: 'Invalid Cursor',
      detail: 'Pagination cursor is malformed.',
      errorCode: 'INVALID_CURSOR'
    });
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AppError({
      status: 400,
      title: 'Invalid Cursor',
      detail: 'Pagination cursor has an invalid structure.',
      errorCode: 'INVALID_CURSOR'
    });
  }

  const obj = parsed as Record<string, unknown>;
  if (
    obj.v !== 1 ||
    obj.sortBy !== expectedSortBy ||
    obj.sortDir !== expectedSortDir ||
    typeof obj.id !== 'string' ||
    !UUID_REGEX.test(obj.id)
  ) {
    throw new AppError({
      status: 400,
      title: 'Invalid Cursor',
      detail: 'Pagination cursor does not match the active sort parameters.',
      errorCode: 'INVALID_CURSOR'
    });
  }

  if (typeof obj.val === 'string' && obj.val.includes('\u0000')) {
    throw new AppError({
      status: 400,
      title: 'Invalid Cursor',
      detail: 'Pagination cursor contains invalid characters.',
      errorCode: 'INVALID_CURSOR'
    });
  }

  if (expectedSortBy === 'dueDate' || expectedSortBy === 'startDate') {
    if (obj.val !== null && (typeof obj.val !== 'string' || !isValidStrictUtcCursorTimestamp(obj.val))) {
      throw new AppError({
        status: 400,
        title: 'Invalid Cursor',
        detail: 'Pagination cursor date value is invalid.',
        errorCode: 'INVALID_CURSOR'
      });
    }
  } else if (expectedSortBy === 'updatedAt') {
    if (typeof obj.val !== 'string' || !isValidStrictUtcCursorTimestamp(obj.val)) {
      throw new AppError({
        status: 400,
        title: 'Invalid Cursor',
        detail: 'Pagination cursor timestamp value is invalid.',
        errorCode: 'INVALID_CURSOR'
      });
    }
  } else if (typeof obj.val !== 'string') {
    throw new AppError({
      status: 400,
      title: 'Invalid Cursor',
      detail: 'Pagination cursor value is invalid.',
      errorCode: 'INVALID_CURSOR'
    });
  }

  return obj as unknown as DatabaseCursorPayload;
}

function buildPriorityRankSql(optionKeys: string[]): SQL {
  const keys = optionKeys.length > 0 ? optionKeys : DEFAULT_PRIORITY_OPTIONS.map((o) => o.key);
  const whenClauses = keys.map((key, idx) => sql`WHEN ${databaseItems.priorityKey} = ${key} THEN ${sql.raw(String(idx))}`);
  return sql`CASE ${sql.join(whenClauses, sql` `)} ELSE ${sql.raw(String(keys.length))} END`;
}

function buildCursorCondition(cursor: DatabaseCursorPayload, priorityOptionKeys?: string[]): SQL {
  const isDesc = cursor.sortDir === 'desc';

  switch (cursor.sortBy) {
    case 'title': {
      const val = cursor.val as string;
      return isDesc
        ? sql`(${pages.title} < ${val} OR (${pages.title} = ${val} AND ${databaseItems.id} < ${cursor.id}))`
        : sql`(${pages.title} > ${val} OR (${pages.title} = ${val} AND ${databaseItems.id} > ${cursor.id}))`;
    }
    case 'priority': {
      const val = cursor.val as string;
      const keys =
        priorityOptionKeys && priorityOptionKeys.length > 0
          ? priorityOptionKeys
          : DEFAULT_PRIORITY_OPTIONS.map((o) => o.key);
      const rankExpr = buildPriorityRankSql(keys);
      const idx = keys.indexOf(val);
      const cursorRank = sql.raw(String(idx >= 0 ? idx : keys.length));
      return isDesc
        ? sql`((${rankExpr}) < ${cursorRank} OR ((${rankExpr}) = ${cursorRank} AND ${databaseItems.id} < ${cursor.id}))`
        : sql`((${rankExpr}) > ${cursorRank} OR ((${rankExpr}) = ${cursorRank} AND ${databaseItems.id} > ${cursor.id}))`;
    }
    case 'updatedAt': {
      const iso = cursor.val as string;
      return isDesc
        ? sql`(${databaseItems.updatedAt} < ${iso}::timestamptz OR (${databaseItems.updatedAt} = ${iso}::timestamptz AND ${databaseItems.id} < ${cursor.id}))`
        : sql`(${databaseItems.updatedAt} > ${iso}::timestamptz OR (${databaseItems.updatedAt} = ${iso}::timestamptz AND ${databaseItems.id} > ${cursor.id}))`;
    }
    case 'startDate': {
      if (cursor.val === null) {
        return isDesc
          ? sql`(${databaseItems.startDate} IS NULL AND ${databaseItems.id} < ${cursor.id})`
          : sql`(${databaseItems.startDate} IS NULL AND ${databaseItems.id} > ${cursor.id})`;
      }
      const iso = cursor.val as string;
      return isDesc
        ? sql`(${databaseItems.startDate} < ${iso}::timestamptz OR (${databaseItems.startDate} = ${iso}::timestamptz AND ${databaseItems.id} < ${cursor.id}) OR ${databaseItems.startDate} IS NULL)`
        : sql`(${databaseItems.startDate} > ${iso}::timestamptz OR (${databaseItems.startDate} = ${iso}::timestamptz AND ${databaseItems.id} > ${cursor.id}) OR ${databaseItems.startDate} IS NULL)`;
    }
    case 'dueDate': {
      if (cursor.val === null) {
        return isDesc
          ? sql`(${databaseItems.dueDate} IS NULL AND ${databaseItems.id} < ${cursor.id})`
          : sql`(${databaseItems.dueDate} IS NULL AND ${databaseItems.id} > ${cursor.id})`;
      }
      const iso = cursor.val as string;
      return isDesc
        ? sql`(${databaseItems.dueDate} < ${iso}::timestamptz OR (${databaseItems.dueDate} = ${iso}::timestamptz AND ${databaseItems.id} < ${cursor.id}) OR ${databaseItems.dueDate} IS NULL)`
        : sql`(${databaseItems.dueDate} > ${iso}::timestamptz OR (${databaseItems.dueDate} = ${iso}::timestamptz AND ${databaseItems.id} > ${cursor.id}) OR ${databaseItems.dueDate} IS NULL)`;
    }
    default: {
      const val = cursor.val as string;
      return isDesc
        ? sql`(${databaseItems.position} COLLATE "C" < ${val} OR (${databaseItems.position} COLLATE "C" = ${val} AND ${databaseItems.id} < ${cursor.id}))`
        : sql`(${databaseItems.position} COLLATE "C" > ${val} OR (${databaseItems.position} COLLATE "C" = ${val} AND ${databaseItems.id} > ${cursor.id}))`;
    }
  }
}

export function createDatabasesRouter(deps: AppDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  async function requireAccessibleDatabase(
    db: DbLike,
    auth: AuthContext,
    databaseId: string,
    options?: { forUpdate?: boolean; forShare?: boolean }
  ) {
    if (options?.forUpdate || options?.forShare) {
      // Unlocked lookup to resolve parent spaceId, then lock spaces FOR SHARE BEFORE task_databases
      // so all concurrent writers obey: spaces -> task_databases -> database_properties -> database_items -> pages
      const initialRows = await db
        .select({ spaceId: taskDatabases.spaceId })
        .from(taskDatabases)
        .where(
          and(
            eq(taskDatabases.id, databaseId),
            eq(taskDatabases.workspaceId, auth.workspaceId),
            isNull(taskDatabases.deletedAt)
          )
        )
        .limit(1);

      const expectedSpaceId = initialRows[0]?.spaceId;
      if (!expectedSpaceId) {
        throw new AppError({
          status: 404,
          title: 'Database Not Found',
          detail: 'Task database does not exist in this workspace.',
          errorCode: 'DATABASE_NOT_FOUND'
        });
      }

      const spaceRows = await db
        .select({ id: spaces.id, isPrivate: spaces.isPrivate })
        .from(spaces)
        .where(and(eq(spaces.id, expectedSpaceId), eq(spaces.workspaceId, auth.workspaceId)))
        .for('share')
        .limit(1);

      const lockedSpace = spaceRows[0];
      if (!lockedSpace) {
        throw new AppError({
          status: 404,
          title: 'Database Not Found',
          detail: 'Task database does not exist in this workspace.',
          errorCode: 'DATABASE_NOT_FOUND'
        });
      }

      const lockStrength = options.forUpdate ? 'update' : 'share';
      const rows = await db
        .select()
        .from(taskDatabases)
        .where(
          and(
            eq(taskDatabases.id, databaseId),
            eq(taskDatabases.workspaceId, auth.workspaceId),
            isNull(taskDatabases.deletedAt)
          )
        )
        .for(lockStrength)
        .limit(1);

      const database = rows[0];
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
        const membership = await db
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

      return database;
    }

    const rows = await db
      .select({
        database: taskDatabases,
        isPrivate: spaces.isPrivate,
        memberUserId: spaceMembers.userId
      })
      .from(taskDatabases)
      .innerJoin(spaces, eq(spaces.id, taskDatabases.spaceId))
      .leftJoin(spaceMembers, and(eq(spaceMembers.spaceId, spaces.id), eq(spaceMembers.userId, auth.userId)))
      .where(
        and(
          eq(taskDatabases.id, databaseId),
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
        detail: 'Task database does not exist in this workspace.',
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

    return row.database;
  }

  async function validateHostPageInSpace(
    tx: DbLike,
    params: { workspaceId: string; spaceId: string; hostPageId: string }
  ) {
    const hostRows = await tx
      .select({ id: pages.id })
      .from(pages)
      .where(
        and(
          eq(pages.id, params.hostPageId),
          eq(pages.workspaceId, params.workspaceId),
          eq(pages.spaceId, params.spaceId),
          isNull(pages.deletedAt)
        )
      )
      .for('update')
      .limit(1);

    if (!hostRows[0]) {
      throw new AppError({
        status: 404,
        title: 'Host Page Not Found',
        detail: 'hostPageId does not exist in the target space.',
        errorCode: 'PAGE_NOT_FOUND'
      });
    }

    const taskRef = await tx
      .select({ id: databaseItems.id })
      .from(databaseItems)
      .where(eq(databaseItems.pageId, params.hostPageId))
      .limit(1);

    if (taskRef[0]) {
      throw new AppError({
        status: 422,
        title: 'Invalid Host Page',
        detail: 'Task database item pages cannot host another database.',
        errorCode: 'TASK_PAGE_NOT_HOSTABLE'
      });
    }
  }

  async function loadFormattedItemSummary(db: DbLike, databaseId: string, itemId: string) {
    const rows = await db
      .select({
        id: databaseItems.id,
        databaseId: databaseItems.databaseId,
        pageId: databaseItems.pageId,
        title: pages.title,
        icon: pages.icon,
        isLocked: pages.isLocked,
        pageRowVersion: pages.rowVersion,
        statusKey: databaseItems.statusKey,
        priorityKey: databaseItems.priorityKey,
        assigneeId: databaseItems.assigneeId,
        assigneeName: users.displayName,
        assigneeEmail: users.email,
        startDate: databaseItems.startDate,
        startDateCursor: sql<string | null>`CASE WHEN ${databaseItems.startDate} IS NULL THEN NULL ELSE to_char(${databaseItems.startDate} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END`,
        dueDate: databaseItems.dueDate,
        dueDateCursor: sql<string | null>`CASE WHEN ${databaseItems.dueDate} IS NULL THEN NULL ELSE to_char(${databaseItems.dueDate} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END`,
        position: databaseItems.position,
        rowVersion: databaseItems.rowVersion,
        createdAt: databaseItems.createdAt,
        updatedAt: databaseItems.updatedAt,
        updatedAtCursor: sql<string>`to_char(${databaseItems.updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
      })
      .from(databaseItems)
      .innerJoin(pages, eq(pages.id, databaseItems.pageId))
      .leftJoin(users, eq(users.id, databaseItems.assigneeId))
      .where(
        and(
          eq(databaseItems.id, itemId),
          eq(databaseItems.databaseId, databaseId),
          isNull(databaseItems.deletedAt),
          isNull(pages.deletedAt)
        )
      )
      .limit(1);

    const item = rows[0];
    if (!item) return null;

    const [openCounts, customMap] = await Promise.all([
      db
        .select({ cnt: sql<number>`count(*)::int` })
        .from(comments)
        .where(and(eq(comments.pageId, item.pageId), eq(comments.isResolved, false))),
      loadCustomValuesForItems(db, [item.id])
    ]);

    return {
      id: item.id,
      databaseId: item.databaseId,
      pageId: item.pageId,
      title: item.title,
      icon: item.icon,
      isLocked: item.isLocked,
      pageRowVersion: item.pageRowVersion,
      statusKey: item.statusKey,
      priorityKey: item.priorityKey,
      assigneeId: item.assigneeId,
      assignee: item.assigneeId
        ? { id: item.assigneeId, displayName: item.assigneeName ?? '', email: item.assigneeEmail ?? '' }
        : null,
      startDate: item.startDate ? item.startDate.toISOString() : null,
      dueDate: item.dueDate,
      position: item.position,
      rowVersion: item.rowVersion,
      openCommentCount: openCounts[0]?.cnt ?? 0,
      customValues: customMap.get(item.id) ?? {},
      createdAt: item.createdAt,
      updatedAt: item.updatedAt
    };
  }

  // GET /api/v1/databases
  router.get('/databases', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const accessFilter = canAccessSpaceFilter(auth.userId, auth.role);
    const items = await deps.db
      .select({
        id: taskDatabases.id,
        workspaceId: taskDatabases.workspaceId,
        spaceId: taskDatabases.spaceId,
        hostPageId: taskDatabases.hostPageId,
        name: taskDatabases.name,
        icon: taskDatabases.icon,
        description: taskDatabases.description,
        position: taskDatabases.position,
        createdAt: taskDatabases.createdAt,
        updatedAt: taskDatabases.updatedAt
      })
      .from(taskDatabases)
      .innerJoin(spaces, eq(spaces.id, taskDatabases.spaceId))
      .where(
        accessFilter
          ? and(eq(taskDatabases.workspaceId, auth.workspaceId), isNull(taskDatabases.deletedAt), accessFilter)
          : and(eq(taskDatabases.workspaceId, auth.workspaceId), isNull(taskDatabases.deletedAt))
      )
      .orderBy(sql`${taskDatabases.position} COLLATE "C" ASC`);

    return c.json({ items });
  });

  // POST /api/v1/databases
  router.post('/databases', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const body = await parseJsonBody(c, CreateDatabaseSchema);

    const created = await deps.db.transaction(async (tx) => {
      if (body.hostPageId) {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`page-tree:${auth.workspaceId}`}, 0))`
        );
      }
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`space-dbs:${body.spaceId}`}, 0))`);

      await assertSpaceAccess(tx, {
        workspaceId: auth.workspaceId,
        spaceId: body.spaceId,
        userId: auth.userId,
        role: auth.role,
        forShare: true
      });

      if (body.hostPageId) {
        await validateHostPageInSpace(tx, {
          workspaceId: auth.workspaceId,
          spaceId: body.spaceId,
          hostPageId: body.hostPageId
        });
      }

      const lastDb = await tx
        .select({ position: taskDatabases.position })
        .from(taskDatabases)
        .where(and(eq(taskDatabases.spaceId, body.spaceId), isNull(taskDatabases.deletedAt)))
        .orderBy(sql`${taskDatabases.position} COLLATE "C" DESC`)
        .limit(1);

      const position = await generateTailPositionWithRebalance({
        tx,
        table: 'task_databases',
        lastPosition: lastDb[0]?.position ?? null,
        loadOrderedSiblings: () =>
          tx
            .select({ id: taskDatabases.id })
            .from(taskDatabases)
            .where(and(eq(taskDatabases.spaceId, body.spaceId), isNull(taskDatabases.deletedAt)))
            .orderBy(sql`${taskDatabases.position} COLLATE "C" ASC`, asc(taskDatabases.id))
      });

      const insertedDb = await tx
        .insert(taskDatabases)
        .values({
          workspaceId: auth.workspaceId,
          spaceId: body.spaceId,
          hostPageId: body.hostPageId ?? null,
          name: body.name,
          icon: body.icon,
          description: body.description,
          position,
          createdById: auth.userId
        })
        .returning();

      const database = insertedDb[0]!;
      const propKeys = generateNKeysBetween(null, null, 4);
      const insertedProps = await tx
        .insert(databaseProperties)
        .values([
          {
            databaseId: database.id,
            key: 'status',
            name: 'Trạng thái',
            type: 'status',
            configJson: { options: DEFAULT_STATUS_OPTIONS },
            position: propKeys[0]!,
            isSystem: true
          },
          {
            databaseId: database.id,
            key: 'priority',
            name: 'Độ ưu tiên',
            type: 'select',
            configJson: { options: DEFAULT_PRIORITY_OPTIONS },
            position: propKeys[1]!,
            isSystem: true
          },
          {
            databaseId: database.id,
            key: 'assignee',
            name: 'Người phụ trách',
            type: 'person',
            configJson: {},
            position: propKeys[2]!,
            isSystem: true
          },
          {
            databaseId: database.id,
            key: 'due_date',
            name: 'Hạn hoàn thành',
            type: 'date',
            configJson: {},
            position: propKeys[3]!,
            isSystem: true
          }
        ])
        .returning();

      const statusPropId = insertedProps.find((p) => p.key === 'status')?.id ?? null;
      const viewKeys = generateNKeysBetween(null, null, 3);
      const insertedViews = await tx
        .insert(databaseViews)
        .values([
          {
            databaseId: database.id,
            name: 'Kanban Board',
            type: 'board',
            groupByPropertyId: statusPropId,
            visiblePropertyKeys: ['status', 'priority', 'assignee', 'due_date'],
            position: viewKeys[0]!
          },
          {
            databaseId: database.id,
            name: 'Bảng chi tiết',
            type: 'table',
            groupByPropertyId: null,
            visiblePropertyKeys: ['status', 'priority', 'assignee', 'due_date'],
            position: viewKeys[1]!
          },
          {
            databaseId: database.id,
            name: 'Danh sách gọn',
            type: 'list',
            groupByPropertyId: null,
            visiblePropertyKeys: ['status', 'priority', 'assignee'],
            position: viewKeys[2]!
          }
        ])
        .returning();

      return { database, properties: insertedProps, views: insertedViews };
    });

    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, body.spaceId);
    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'tree:changed',
        workspaceId: auth.workspaceId,
        spaceId: body.spaceId
      },
      scope
    );

    return c.json(created, 201);
  });

  // PATCH /api/v1/databases/:databaseId
  router.patch('/databases/:databaseId', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const databaseId = assertUuid(c.req.param('databaseId'), 'databaseId');
    const body = await parseJsonBody(c, UpdateDatabaseSchema);

    const updated = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      if (body.hostPageId !== undefined && body.hostPageId !== null) {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`page-tree:${auth.workspaceId}`}, 0))`
        );
      }

      const existing = await requireAccessibleDatabase(tx, auth, databaseId, { forUpdate: true });

      if (body.hostPageId !== undefined && body.hostPageId !== null) {
        await validateHostPageInSpace(tx, {
          workspaceId: auth.workspaceId,
          spaceId: existing.spaceId,
          hostPageId: body.hostPageId
        });
      }

      const patchSet: Record<string, unknown> = { updatedAt: new Date() };
      if (body.name !== undefined) patchSet.name = body.name;
      if (body.icon !== undefined) patchSet.icon = body.icon;
      if (body.description !== undefined) patchSet.description = body.description;
      if (body.hostPageId !== undefined) patchSet.hostPageId = body.hostPageId;

      const rows = await tx
        .update(taskDatabases)
        .set(patchSet)
        .where(and(eq(taskDatabases.id, databaseId), eq(taskDatabases.workspaceId, auth.workspaceId), isNull(taskDatabases.deletedAt)))
        .returning();

      return rows[0]!;
    });

    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, updated.spaceId);
    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'tree:changed',
        workspaceId: auth.workspaceId,
        spaceId: updated.spaceId
      },
      scope
    );

    return c.json({ database: updated });
  });

  // DELETE /api/v1/databases/:databaseId (Lock-checked atomic soft delete)
  router.delete('/databases/:databaseId', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const databaseId = assertUuid(c.req.param('databaseId'), 'databaseId');

    const result = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`page-tree:${auth.workspaceId}`}, 0))`
      );

      const existing = await requireAccessibleDatabase(tx, auth, databaseId, { forUpdate: true });

      const lockedItems = await tx
        .select({
          id: databaseItems.id,
          pageId: databaseItems.pageId
        })
        .from(databaseItems)
        .where(and(eq(databaseItems.databaseId, databaseId), isNull(databaseItems.deletedAt)))
        .orderBy(asc(databaseItems.id))
        .for('update');

      const candidatePageIds = [...new Set(lockedItems.map((i) => i.pageId))];
      const lockedPages =
        candidatePageIds.length > 0
          ? await tx
              .select({ id: pages.id, isLocked: pages.isLocked })
              .from(pages)
              .where(
                and(
                  inArray(pages.id, candidatePageIds),
                  eq(pages.workspaceId, auth.workspaceId),
                  isNull(pages.deletedAt)
                )
              )
              .orderBy(asc(pages.id))
              .for('update')
          : [];
      const activePageMap = new Map(lockedPages.map((p) => [p.id, p]));
      const activeItems = lockedItems
        .filter((item) => activePageMap.has(item.pageId))
        .map((item) => ({
          id: item.id,
          pageId: item.pageId,
          isLocked: activePageMap.get(item.pageId)!.isLocked
        }));

      if (activeItems.some((item) => item.isLocked)) {
        throw new AppError({
          status: 403,
          title: 'Task Locked',
          detail: 'Unlock all locked tasks in this database before moving it to trash.',
          errorCode: 'PAGE_LOCKED'
        });
      }

      const now = new Date();
      await tx
        .update(taskDatabases)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(taskDatabases.id, databaseId),
            eq(taskDatabases.workspaceId, auth.workspaceId),
            isNull(taskDatabases.deletedAt)
          )
        );

      const itemIds = activeItems.map((i) => i.id);
      const pageIds = activeItems.map((i) => i.pageId);

      if (itemIds.length > 0) {
        await tx
          .update(databaseItems)
          .set({ deletedAt: now, updatedAt: now })
          .where(and(inArray(databaseItems.id, itemIds), isNull(databaseItems.deletedAt)));

        await tx
          .update(pages)
          .set({ deletedAt: now, updatedById: auth.userId, updatedAt: now })
          .where(
            and(
              inArray(pages.id, pageIds),
              eq(pages.workspaceId, auth.workspaceId),
              eq(pages.isLocked, false),
              isNull(pages.deletedAt)
            )
          );
      }

      return {
        spaceId: existing.spaceId,
        deletedItemIds: itemIds,
        deletedPageIds: pageIds,
        deletedAt: now.toISOString()
      };
    });

    deps.realtime.evictSpaceUnauthorized?.(result.spaceId, [], result.deletedPageIds);

    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, result.spaceId);
    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'tree:changed',
        workspaceId: auth.workspaceId,
        spaceId: result.spaceId
      },
      scope
    );

    const clientId = extractClientId(c);
    for (const itemId of result.deletedItemIds) {
      deps.realtime.broadcastWorkspace(
        auth.workspaceId,
        {
          type: 'item:deleted',
          workspaceId: auth.workspaceId,
          databaseId,
          itemId,
          actorId: auth.userId,
          source: 'user',
          clientId
        },
        scope
      );
    }

    return c.json({ ok: true, id: databaseId, deletedAt: result.deletedAt });
  });

  // POST /api/v1/databases/:databaseId/restore (Restore soft-deleted task database & its trashed items/pages)
  router.post('/databases/:databaseId/restore', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const databaseId = assertUuid(c.req.param('databaseId'), 'databaseId');

    const now = new Date();
    const outcome = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      // Level 1: Advisory lock serialized with page/db trash & tree mutations
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`page-tree:${auth.workspaceId}`}, 0))`);

      // Unlocked discovery of trashed DB
      const discoveredRows = await tx
        .select({ id: taskDatabases.id, spaceId: taskDatabases.spaceId })
        .from(taskDatabases)
        .where(
          and(
            eq(taskDatabases.id, databaseId),
            eq(taskDatabases.workspaceId, auth.workspaceId),
            isNotNull(taskDatabases.deletedAt)
          )
        )
        .limit(1);

      const discovered = discoveredRows[0];
      if (!discovered) {
        throw new AppError({
          status: 404,
          title: 'Trash Item Not Found',
          detail: 'Task database was not found in trash.',
          errorCode: 'DATABASE_NOT_FOUND'
        });
      }

      // Level 2: Serialize database positions in space
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`space-dbs:${discovered.spaceId}`}, 0))`);

      // Level 3: Acquire sorted kanban-col advisory locks for trashed items before table row locks
      const discoveredStatuses = await tx
        .selectDistinct({ statusKey: databaseItems.statusKey })
        .from(databaseItems)
        .where(and(eq(databaseItems.databaseId, databaseId), isNotNull(databaseItems.deletedAt)));
      const lockedStatuses = discoveredStatuses.map((s) => s.statusKey).sort();
      const lockedStatusSet = new Set(lockedStatuses);
      for (const statusKey of lockedStatuses) {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`kanban-col:${databaseId}:${statusKey}`}, 0))`
        );
      }

      // Level 6: Lock space FOR SHARE and verify access
      await assertSpaceAccess(tx, {
        workspaceId: auth.workspaceId,
        spaceId: discovered.spaceId,
        userId: auth.userId,
        role: auth.role,
        forShare: true
      });

      // Level 7: Lock task_databases row FOR UPDATE
      const lockedDbRows = await tx
        .select()
        .from(taskDatabases)
        .where(
          and(
            eq(taskDatabases.id, databaseId),
            eq(taskDatabases.workspaceId, auth.workspaceId),
            isNotNull(taskDatabases.deletedAt)
          )
        )
        .for('update')
        .limit(1);

      const existing = lockedDbRows[0];
      if (!existing) {
        throw new AppError({
          status: 404,
          title: 'Trash Item Not Found',
          detail: 'Task database was not found in trash.',
          errorCode: 'DATABASE_NOT_FOUND'
        });
      }
      if (existing.spaceId !== discovered.spaceId) {
        throw new RetrySpaceLockError();
      }

      // Level 9: Lock soft-deleted database_items ORDER BY id ASC FOR UPDATE
      const trashedItems = await tx
        .select({
          id: databaseItems.id,
          pageId: databaseItems.pageId,
          statusKey: databaseItems.statusKey,
          position: databaseItems.position
        })
        .from(databaseItems)
        .where(and(eq(databaseItems.databaseId, databaseId), isNotNull(databaseItems.deletedAt)))
        .orderBy(asc(databaseItems.id))
        .for('update');

      for (const item of trashedItems) {
        if (!lockedStatusSet.has(item.statusKey)) {
          throw new RetrySpaceLockError();
        }
      }

      // Level 10: Lock linked task pages ORDER BY id ASC FOR UPDATE
      const linkedPageIds = [...new Set(trashedItems.map((i) => i.pageId))].sort();
      const lockedPages =
        linkedPageIds.length > 0
          ? await tx
              .select({ id: pages.id, deletedAt: pages.deletedAt })
              .from(pages)
              .where(and(inArray(pages.id, linkedPageIds), eq(pages.workspaceId, auth.workspaceId)))
              .orderBy(asc(pages.id))
              .for('update')
          : [];
      const existingPageIdSet = new Set(lockedPages.map((p) => p.id));

      // Clear hostPageId if the host page no longer exists, is in another space, or is still in trash
      let nextHostPageId = existing.hostPageId;
      if (nextHostPageId) {
        const hostRows = await tx
          .select({ id: pages.id, spaceId: pages.spaceId, deletedAt: pages.deletedAt })
          .from(pages)
          .where(and(eq(pages.id, nextHostPageId), eq(pages.workspaceId, auth.workspaceId)))
          .limit(1);
        if (!hostRows[0] || hostRows[0].deletedAt !== null || hostRows[0].spaceId !== existing.spaceId) {
          nextHostPageId = null;
        }
      }

      // Recompute collision-free tail position for the restored DB in its space
      const lastActiveDb = await tx
        .select({ position: taskDatabases.position })
        .from(taskDatabases)
        .where(
          and(
            eq(taskDatabases.spaceId, existing.spaceId),
            isNull(taskDatabases.deletedAt),
            ne(taskDatabases.id, databaseId)
          )
        )
        .orderBy(sql`${taskDatabases.position} COLLATE "C" DESC`)
        .limit(1);

      const nextDbPosition = await generateTailPositionWithRebalance({
        tx,
        table: 'task_databases',
        lastPosition: lastActiveDb[0]?.position ?? null,
        loadOrderedSiblings: () =>
          tx
            .select({ id: taskDatabases.id })
            .from(taskDatabases)
            .where(
              and(
                eq(taskDatabases.spaceId, existing.spaceId),
                isNull(taskDatabases.deletedAt),
                ne(taskDatabases.id, databaseId)
              )
            )
            .orderBy(sql`${taskDatabases.position} COLLATE "C" ASC`, asc(taskDatabases.id))
      });

      const restoredDbRows = await tx
        .update(taskDatabases)
        .set({
          deletedAt: null,
          hostPageId: nextHostPageId,
          position: nextDbPosition,
          updatedAt: now
        })
        .where(and(eq(taskDatabases.id, databaseId), eq(taskDatabases.workspaceId, auth.workspaceId)))
        .returning();

      // Group restorable items by statusKey preserving previous relative order
      const restorableItems = trashedItems
        .filter((i) => existingPageIdSet.has(i.pageId))
        .sort((a, b) => compareFractionalKeys(a.position, b.position) || a.id.localeCompare(b.id));

      const itemsByStatus = new Map<string, typeof restorableItems>();
      for (const item of restorableItems) {
        let group = itemsByStatus.get(item.statusKey);
        if (!group) {
          group = [];
          itemsByStatus.set(item.statusKey, group);
        }
        group.push(item);
      }

      let restoredItemCount = 0;
      for (const [statusKey, group] of itemsByStatus.entries()) {
        const lastActiveInCol = await tx
          .select({ position: databaseItems.position })
          .from(databaseItems)
          .innerJoin(pages, eq(pages.id, databaseItems.pageId))
          .where(
            and(
              eq(databaseItems.databaseId, databaseId),
              eq(databaseItems.statusKey, statusKey),
              isNull(databaseItems.deletedAt),
              isNull(pages.deletedAt)
            )
          )
          .orderBy(sql`${databaseItems.position} COLLATE "C" DESC`)
          .limit(1);

        const freshPositions = await generateNTailPositionsWithRebalance({
          tx,
          table: 'database_items',
          lastPosition: lastActiveInCol[0]?.position ?? null,
          count: group.length,
          loadOrderedSiblings: () =>
            tx
              .select({ id: databaseItems.id })
              .from(databaseItems)
              .innerJoin(pages, eq(pages.id, databaseItems.pageId))
              .where(
                and(
                  eq(databaseItems.databaseId, databaseId),
                  eq(databaseItems.statusKey, statusKey),
                  isNull(databaseItems.deletedAt),
                  isNull(pages.deletedAt)
                )
              )
              .orderBy(sql`${databaseItems.position} COLLATE "C" ASC`, asc(databaseItems.id))
        });

        for (let i = 0; i < group.length; i++) {
          const item = group[i]!;
          const freshPos = freshPositions[i]!;
          await tx
            .update(databaseItems)
            .set({ deletedAt: null, position: freshPos, updatedAt: now })
            .where(eq(databaseItems.id, item.id));
          await tx
            .update(pages)
            .set({
              deletedAt: null,
              parentPageId: null,
              position: freshPos,
              updatedById: auth.userId,
              updatedAt: now
            })
            .where(and(eq(pages.id, item.pageId), eq(pages.workspaceId, auth.workspaceId)));
          restoredItemCount += 1;
        }
      }

      return { database: restoredDbRows[0]!, restoredItemCount };
    });

    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, outcome.database.spaceId);
    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'tree:changed',
        workspaceId: auth.workspaceId,
        spaceId: outcome.database.spaceId
      },
      scope
    );

    return c.json({ database: outcome.database, restoredItemCount: outcome.restoredItemCount });
  });

  // DELETE /api/v1/databases/:databaseId/permanent (Admin only — permanently delete a soft-deleted task database)
  router.delete('/databases/:databaseId/permanent', requireAuth(deps), requireRole('admin'), async (c) => {
    const auth = getAuth(c);
    const databaseId = assertUuid(c.req.param('databaseId'), 'databaseId');

    const outcome = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      // Level 1: Advisory lock serialized with trash/restore/move/delete
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`page-tree:${auth.workspaceId}`}, 0))`);

      const discoveredRows = await tx
        .select({ id: taskDatabases.id, spaceId: taskDatabases.spaceId })
        .from(taskDatabases)
        .where(
          and(
            eq(taskDatabases.id, databaseId),
            eq(taskDatabases.workspaceId, auth.workspaceId),
            isNotNull(taskDatabases.deletedAt)
          )
        )
        .limit(1);

      const discovered = discoveredRows[0];
      if (!discovered) {
        throw new AppError({
          status: 404,
          title: 'Trash Item Not Found',
          detail: 'Only databases currently in trash can be permanently deleted.',
          errorCode: 'TRASH_ITEM_NOT_FOUND'
        });
      }

      // Level 6: Lock space FOR SHARE
      await assertSpaceAccess(tx, {
        workspaceId: auth.workspaceId,
        spaceId: discovered.spaceId,
        userId: auth.userId,
        role: auth.role,
        forShare: true
      });

      // Level 7: Lock task_databases row FOR UPDATE
      const lockedDbRows = await tx
        .select({ id: taskDatabases.id, spaceId: taskDatabases.spaceId, deletedAt: taskDatabases.deletedAt })
        .from(taskDatabases)
        .where(
          and(
            eq(taskDatabases.id, databaseId),
            eq(taskDatabases.workspaceId, auth.workspaceId),
            isNotNull(taskDatabases.deletedAt)
          )
        )
        .orderBy(asc(taskDatabases.id))
        .for('update')
        .limit(1);

      const existing = lockedDbRows[0];
      if (!existing) {
        throw new AppError({
          status: 404,
          title: 'Trash Item Not Found',
          detail: 'Only databases currently in trash can be permanently deleted.',
          errorCode: 'TRASH_ITEM_NOT_FOUND'
        });
      }
      if (existing.spaceId !== discovered.spaceId) {
        throw new RetrySpaceLockError();
      }

      // Level 8: Lock database_properties & database_views ORDER BY id ASC FOR UPDATE
      await tx
        .select({ id: databaseProperties.id })
        .from(databaseProperties)
        .where(eq(databaseProperties.databaseId, databaseId))
        .orderBy(asc(databaseProperties.id))
        .for('update');

      await tx
        .select({ id: databaseViews.id })
        .from(databaseViews)
        .where(eq(databaseViews.databaseId, databaseId))
        .orderBy(asc(databaseViews.id))
        .for('update');

      // Level 9: Lock database_items ORDER BY id ASC FOR UPDATE
      const lockedItems = await tx
        .select({ id: databaseItems.id, pageId: databaseItems.pageId })
        .from(databaseItems)
        .where(eq(databaseItems.databaseId, databaseId))
        .orderBy(asc(databaseItems.id))
        .for('update');

      // Level 10: Lock linked task pages ORDER BY id ASC FOR UPDATE
      const linkedPageIds = [...new Set(lockedItems.map((i) => i.pageId))].sort();
      const lockedPages =
        linkedPageIds.length > 0
          ? await tx
              .select({ id: pages.id, isLocked: pages.isLocked })
              .from(pages)
              .where(and(inArray(pages.id, linkedPageIds), eq(pages.workspaceId, auth.workspaceId)))
              .orderBy(asc(pages.id))
              .for('update')
          : [];

      if (lockedPages.some((p) => p.isLocked)) {
        throw new AppError({
          status: 403,
          title: 'Page Locked',
          detail: 'Unlock all locked tasks in this database before permanently deleting it.',
          errorCode: 'PAGE_LOCKED'
        });
      }

      // Level 11: Lock comments on linked task pages ORDER BY id ASC FOR UPDATE
      let lockedCommentIds: string[] = [];
      if (linkedPageIds.length > 0) {
        const lockedComments = await tx
          .select({ id: comments.id })
          .from(comments)
          .where(inArray(comments.pageId, linkedPageIds))
          .orderBy(asc(comments.id))
          .for('update');
        lockedCommentIds = lockedComments.map((c) => c.id);
      }

      // Level 14: Pre-lock cascading notifications ORDER BY id ASC FOR UPDATE before ON DELETE CASCADE
      await lockNotificationsForCascadeDelete(tx, {
        workspaceId: auth.workspaceId,
        databaseIds: [databaseId],
        itemIds: lockedItems.map((i) => i.id),
        pageIds: linkedPageIds,
        commentIds: lockedCommentIds
      });

      await tx
        .delete(taskDatabases)
        .where(and(eq(taskDatabases.id, databaseId), eq(taskDatabases.workspaceId, auth.workspaceId)));

      if (linkedPageIds.length > 0) {
        await tx
          .delete(pages)
          .where(and(inArray(pages.id, linkedPageIds), eq(pages.workspaceId, auth.workspaceId)));
      }

      return { spaceId: existing.spaceId, deletedPageIds: linkedPageIds };
    });

    if (outcome.deletedPageIds.length > 0) {
      deps.realtime.evictYjsPages?.(outcome.deletedPageIds);
    }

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

    return c.json({ ok: true, id: databaseId });
  });

  // POST /api/v1/databases/:databaseId/properties
  router.post('/databases/:databaseId/properties', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const databaseId = assertUuid(c.req.param('databaseId'), 'databaseId');
    const body = await parseJsonBody(c, CreatePropertySchema);
    const normalizedConfig = validateAndNormalizePropertyConfig(body.type, body.configJson);

    const created = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`db-props:${databaseId}`}, 0))`);
      const database = await requireAccessibleDatabase(tx, auth, databaseId, { forShare: true });

      const existingProps = await tx
        .select({
          key: databaseProperties.key,
          position: databaseProperties.position
        })
        .from(databaseProperties)
        .where(eq(databaseProperties.databaseId, databaseId))
        .orderBy(sql`${databaseProperties.position} COLLATE "C" DESC`);

      const existingKeys = new Set(existingProps.map((p) => p.key));
      let key = body.key;
      if (key) {
        if (existingKeys.has(key)) {
          throw new AppError({
            status: 409,
            title: 'Property Key Exists',
            detail: `A property with key '${key}' already exists in this database.`,
            errorCode: 'PROPERTY_KEY_EXISTS'
          });
        }
      } else {
        const base = slugifyPropertyKey(body.name);
        key = base;
        let counter = 2;
        while (existingKeys.has(key)) {
          const suffix = `_${counter}`;
          key = `${base.slice(0, 64 - suffix.length)}${suffix}`;
          counter += 1;
        }
      }

      const position = await generateTailPositionWithRebalance({
        tx,
        table: 'database_properties',
        lastPosition: existingProps[0]?.position ?? null,
        loadOrderedSiblings: () =>
          tx
            .select({ id: databaseProperties.id })
            .from(databaseProperties)
            .where(eq(databaseProperties.databaseId, databaseId))
            .orderBy(sql`${databaseProperties.position} COLLATE "C" ASC`, asc(databaseProperties.id))
      });
      const inserted = await tx
        .insert(databaseProperties)
        .values({
          databaseId,
          key,
          name: body.name,
          type: body.type,
          configJson: normalizedConfig,
          position,
          isSystem: false
        })
        .returning();

      return { property: inserted[0]!, spaceId: database.spaceId };
    });

    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, created.spaceId);
    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'tree:changed',
        workspaceId: auth.workspaceId,
        spaceId: created.spaceId
      },
      scope
    );

    return c.json({ property: created.property }, 201);
  });

  // PATCH /api/v1/databases/:databaseId/properties/:propertyId
  router.patch(
    '/databases/:databaseId/properties/:propertyId',
    requireAuth(deps),
    requireRole('admin', 'member'),
    async (c) => {
      const auth = getAuth(c);
      const databaseId = assertUuid(c.req.param('databaseId'), 'databaseId');
      const propertyId = assertUuid(c.req.param('propertyId'), 'propertyId');

      let rawBody: unknown;
      try {
        rawBody = await c.req.json();
      } catch {
        throw new AppError({
          status: 400,
          title: 'Invalid JSON Body',
          detail: 'Request body must be valid JSON.',
          errorCode: 'INVALID_JSON'
        });
      }

      const rawRecord =
        rawBody !== null && typeof rawBody === 'object' && !Array.isArray(rawBody)
          ? (rawBody as Record<string, unknown>)
          : null;

      const updated = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`db-props:${databaseId}`}, 0))`);
        const database = await requireAccessibleDatabase(tx, auth, databaseId, { forShare: true });

        const propRows = await tx
          .select()
          .from(databaseProperties)
          .where(and(eq(databaseProperties.id, propertyId), eq(databaseProperties.databaseId, databaseId)))
          .for('update')
          .limit(1);

        const existing = propRows[0];
        if (!existing) {
          throw new AppError({
            status: 404,
            title: 'Property Not Found',
            detail: 'Database property does not exist.',
            errorCode: 'PROPERTY_NOT_FOUND'
          });
        }

        if (rawRecord) {
          if (
            (rawRecord.key !== undefined && rawRecord.key !== existing.key) ||
            (rawRecord.type !== undefined && rawRecord.type !== existing.type)
          ) {
            throw new AppError({
              status: 422,
              title: 'Immutable Property Field',
              detail: 'Property key and type cannot be modified after creation.',
              errorCode: 'IMMUTABLE_PROPERTY_FIELD'
            });
          }
        }

        const parsed = UpdatePropertySchema.safeParse(rawBody);
        if (!parsed.success) {
          throw new AppError({
            status: 422,
            title: 'Validation Failed',
            detail: 'One or more property update fields failed validation.',
            errorCode: 'VALIDATION_ERROR',
            errors: formatZodErrors(parsed.error)
          });
        }
        const body = parsed.data;

        if (existing.isSystem) {
          if (body.name !== undefined && body.name !== existing.name) {
            throw new AppError({
              status: 403,
              title: 'System Property Protected',
              detail: 'System properties cannot be renamed.',
              errorCode: 'SYSTEM_PROPERTY_PROTECTED'
            });
          }

          let nextConfig: DatabasePropertyConfig | undefined;
          if (body.configJson !== undefined) {
            if (existing.key !== 'status' && existing.key !== 'priority') {
              throw new AppError({
                status: 422,
                title: 'Invalid Property Configuration',
                detail: `System property '${existing.key}' does not support configuration options.`,
                errorCode: 'INVALID_PROPERTY_CONFIG'
              });
            }

            nextConfig = validateAndNormalizePropertyConfig(existing.type as DatabasePropertyType, body.configJson, {
              requireNonEmptyOptions: true
            });

            const nextOptionKeys = new Set((nextConfig.options ?? []).map((o) => o.key));
            if (existing.key === 'status') {
              const usedStatuses = await tx
                .selectDistinct({ key: databaseItems.statusKey })
                .from(databaseItems)
                .where(eq(databaseItems.databaseId, databaseId));
              const orphaned = usedStatuses.find((row) => !nextOptionKeys.has(row.key));
              if (orphaned) {
                throw new AppError({
                  status: 409,
                  title: 'Option In Use',
                  detail: `Cannot remove status option '${orphaned.key}' while tasks (including items in trash) still use it.`,
                  errorCode: 'OPTION_IN_USE'
                });
              }
            } else if (existing.key === 'priority') {
              const usedPriorities = await tx
                .selectDistinct({ key: databaseItems.priorityKey })
                .from(databaseItems)
                .where(eq(databaseItems.databaseId, databaseId));
              const orphaned = usedPriorities.find((row) => !nextOptionKeys.has(row.key));
              if (orphaned) {
                throw new AppError({
                  status: 409,
                  title: 'Option In Use',
                  detail: `Cannot remove priority option '${orphaned.key}' while tasks (including items in trash) still use it.`,
                  errorCode: 'OPTION_IN_USE'
                });
              }
            }
          }

          const patchSet: Record<string, unknown> = { updatedAt: new Date() };
          if (nextConfig !== undefined) patchSet.configJson = nextConfig;
          const rows = await tx
            .update(databaseProperties)
            .set(patchSet)
            .where(and(eq(databaseProperties.id, propertyId), eq(databaseProperties.databaseId, databaseId)))
            .returning();

          return { property: rows[0]!, spaceId: database.spaceId };
        }

        const patchSet: Record<string, unknown> = { updatedAt: new Date() };
        if (body.name !== undefined) patchSet.name = body.name;
        if (body.configJson !== undefined) {
          const nextConfig = validateAndNormalizePropertyConfig(
            existing.type as DatabasePropertyType,
            body.configJson
          );

          if (OPTION_PROPERTY_TYPES.has(existing.type as DatabasePropertyType) && body.configJson.options !== undefined) {
            const nextOptionKeys = new Set((nextConfig.options ?? []).map((o) => o.key));

            if (existing.type === 'select' || existing.type === 'status') {
              const usedRows = await tx
                .selectDistinct({
                  textVal: databaseItemValues.valueText,
                  jsonStrVal: sql<string | null>`CASE WHEN jsonb_typeof(${databaseItemValues.valueJson}) = 'string' THEN ${databaseItemValues.valueJson} #>> '{}' ELSE NULL END`
                })
                .from(databaseItemValues)
                .innerJoin(databaseItems, eq(databaseItems.id, databaseItemValues.itemId))
                .where(
                  and(
                    eq(databaseItemValues.propertyId, propertyId),
                    eq(databaseItems.databaseId, databaseId)
                  )
                );

              for (const row of usedRows) {
                const candidateKey = row.textVal ?? row.jsonStrVal;
                if (candidateKey && !nextOptionKeys.has(candidateKey)) {
                  throw new AppError({
                    status: 409,
                    title: 'Option In Use',
                    detail: `Cannot remove option '${candidateKey}' on property '${existing.key}' while tasks (including items in trash) still use it.`,
                    errorCode: 'OPTION_IN_USE'
                  });
                }
              }
            } else if (existing.type === 'multi_select') {
              const usedMulti = await tx.execute(sql`
                SELECT DISTINCT elem.key AS key
                FROM database_item_values div
                INNER JOIN database_items di ON di.id = div.item_id
                CROSS JOIN LATERAL jsonb_array_elements_text(
                  CASE WHEN jsonb_typeof(div.value_json) = 'array' THEN div.value_json ELSE '[]'::jsonb END
                ) AS elem(key)
                WHERE div.property_id = ${propertyId}
                  AND di.database_id = ${databaseId}
              `);
              const usedKeys = (usedMulti.rows as Array<{ key: string }>).map((r) => r.key);
              const orphaned = usedKeys.find((k) => !nextOptionKeys.has(k));
              if (orphaned) {
                throw new AppError({
                  status: 409,
                  title: 'Option In Use',
                  detail: `Cannot remove option '${orphaned}' on property '${existing.key}' while tasks (including items in trash) still use it.`,
                  errorCode: 'OPTION_IN_USE'
                });
              }
            }
          }

          patchSet.configJson = nextConfig;
        }

        const rows = await tx
          .update(databaseProperties)
          .set(patchSet)
          .where(and(eq(databaseProperties.id, propertyId), eq(databaseProperties.databaseId, databaseId)))
          .returning();

        return { property: rows[0]!, spaceId: database.spaceId };
      });

      const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, updated.spaceId);
      deps.realtime.broadcastWorkspace(
        auth.workspaceId,
        {
          type: 'tree:changed',
          workspaceId: auth.workspaceId,
          spaceId: updated.spaceId
        },
        scope
      );

      return c.json({ property: updated.property });
    }
  );

  // DELETE /api/v1/databases/:databaseId/properties/:propertyId
  router.delete(
    '/databases/:databaseId/properties/:propertyId',
    requireAuth(deps),
    requireRole('admin', 'member'),
    async (c) => {
      const auth = getAuth(c);
      const databaseId = assertUuid(c.req.param('databaseId'), 'databaseId');
      const propertyId = assertUuid(c.req.param('propertyId'), 'propertyId');

      const result = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`db-props:${databaseId}`}, 0))`);
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`db-views:${databaseId}`}, 0))`);
        const database = await requireAccessibleDatabase(tx, auth, databaseId, { forShare: true });

        const propRows = await tx
          .select()
          .from(databaseProperties)
          .where(and(eq(databaseProperties.id, propertyId), eq(databaseProperties.databaseId, databaseId)))
          .for('update')
          .limit(1);

        const existing = propRows[0];
        if (!existing) {
          throw new AppError({
            status: 404,
            title: 'Property Not Found',
            detail: 'Database property does not exist.',
            errorCode: 'PROPERTY_NOT_FOUND'
          });
        }

        if (existing.isSystem) {
          throw new AppError({
            status: 403,
            title: 'System Property Protected',
            detail: 'System properties cannot be deleted.',
            errorCode: 'SYSTEM_PROPERTY_PROTECTED'
          });
        }

        await tx
          .delete(databaseProperties)
          .where(and(eq(databaseProperties.id, propertyId), eq(databaseProperties.databaseId, databaseId)));

        const views = await tx
          .select()
          .from(databaseViews)
          .where(eq(databaseViews.databaseId, databaseId))
          .orderBy(asc(databaseViews.id))
          .for('update');

        const now = new Date();
        for (const view of views) {
          const filters = Array.isArray(view.filtersJson) ? (view.filtersJson as DatabaseViewFilter[]) : [];
          const sorts = Array.isArray(view.sortsJson) ? (view.sortsJson as DatabaseViewSort[]) : [];
          const visible = Array.isArray(view.visiblePropertyKeys) ? (view.visiblePropertyKeys as string[]) : [];
          const rawConfig =
            view.configJson && typeof view.configJson === 'object' && !Array.isArray(view.configJson)
              ? (view.configJson as DatabaseViewConfig)
              : {};

          const nextFilters = filters.filter((f) => f.propertyKey !== existing.key);
          const nextSorts = sorts.filter((s) => s.propertyKey !== existing.key);
          const nextVisible = visible.filter((k) => k !== existing.key);
          let configChanged = false;
          const nextConfig: DatabaseViewConfig = { ...rawConfig };
          if (rawConfig.columnWidths && Object.prototype.hasOwnProperty.call(rawConfig.columnWidths, existing.key)) {
            const { [existing.key]: _removed, ...restWidths } = rawConfig.columnWidths;
            nextConfig.columnWidths = restWidths;
            configChanged = true;
          }
          if (
            rawConfig.columnCalculations &&
            Object.prototype.hasOwnProperty.call(rawConfig.columnCalculations, existing.key)
          ) {
            const { [existing.key]: _removed, ...restCalcs } = rawConfig.columnCalculations;
            nextConfig.columnCalculations = restCalcs;
            configChanged = true;
          }

          if (
            nextFilters.length !== filters.length ||
            nextSorts.length !== sorts.length ||
            nextVisible.length !== visible.length ||
            configChanged
          ) {
            await tx
              .update(databaseViews)
              .set({
                filtersJson: nextFilters,
                sortsJson: nextSorts,
                visiblePropertyKeys: nextVisible,
                configJson: nextConfig,
                updatedAt: now
              })
              .where(eq(databaseViews.id, view.id));
          }
        }

        return { spaceId: database.spaceId };
      });

      const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, result.spaceId);
      deps.realtime.broadcastWorkspace(
        auth.workspaceId,
        {
          type: 'tree:changed',
          workspaceId: auth.workspaceId,
          spaceId: result.spaceId
        },
        scope
      );

      return c.json({ ok: true, id: propertyId });
    }
  );

  async function validateViewConfiguration(
    tx: DbLike,
    databaseId: string,
    config: {
      groupByPropertyId?: string | null;
      filtersJson?: DatabaseViewFilter[];
      sortsJson?: DatabaseViewSort[];
      visiblePropertyKeys?: string[];
    }
  ): Promise<void> {
    const props = await tx
      .select({
        id: databaseProperties.id,
        key: databaseProperties.key,
        type: databaseProperties.type
      })
      .from(databaseProperties)
      .where(eq(databaseProperties.databaseId, databaseId))
      .orderBy(asc(databaseProperties.id))
      .for('share');

    if (config.groupByPropertyId !== undefined && config.groupByPropertyId !== null) {
      const groupProp = props.find((p) => p.id === config.groupByPropertyId);
      if (!groupProp) {
        throw new AppError({
          status: 422,
          title: 'Invalid Group-By Property',
          detail: 'groupByPropertyId must belong to this database.',
          errorCode: 'INVALID_GROUP_BY_PROPERTY'
        });
      }
      if (groupProp.type !== 'status' && groupProp.type !== 'select' && groupProp.type !== 'person') {
        throw new AppError({
          status: 422,
          title: 'Invalid View Configuration',
          detail: "groupByPropertyId must reference a 'status', 'select', or 'person' property.",
          errorCode: 'INVALID_VIEW_CONFIG'
        });
      }
    }

    const propKeys = new Set(props.map((p) => p.key));
    const validFilterKeys = new Set([
      ...propKeys,
      'title',
      'status',
      'statusKey',
      'priority',
      'priorityKey',
      'assignee',
      'assigneeId',
      'start_date',
      'startDate',
      'due_date',
      'dueDate',
      'updated_at',
      'updatedAt',
      'created_at',
      'createdAt'
    ]);
    const validSortKeys = new Set([
      ...validFilterKeys,
      'position'
    ]);
    const validVisibleKeys = new Set([...propKeys, 'title', 'start_date']);

    if (config.filtersJson) {
      for (const filter of config.filtersJson) {
        if (!validFilterKeys.has(filter.propertyKey)) {
          throw new AppError({
            status: 422,
            title: 'Invalid View Configuration',
            detail: `Filter references unknown property key '${filter.propertyKey}'.`,
            errorCode: 'INVALID_VIEW_CONFIG'
          });
        }
      }
    }

    if (config.sortsJson) {
      for (const sort of config.sortsJson) {
        if (!validSortKeys.has(sort.propertyKey)) {
          throw new AppError({
            status: 422,
            title: 'Invalid View Configuration',
            detail: `Sort references unknown property key '${sort.propertyKey}'.`,
            errorCode: 'INVALID_VIEW_CONFIG'
          });
        }
      }
    }

    if (config.visiblePropertyKeys) {
      for (const key of config.visiblePropertyKeys) {
        if (!validVisibleKeys.has(key)) {
          throw new AppError({
            status: 422,
            title: 'Invalid View Configuration',
            detail: `visiblePropertyKeys contains unknown property key '${key}'.`,
            errorCode: 'INVALID_VIEW_CONFIG'
          });
        }
      }
    }
  }

  // POST /api/v1/databases/:databaseId/views
  router.post('/databases/:databaseId/views', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const databaseId = assertUuid(c.req.param('databaseId'), 'databaseId');
    const body = await parseJsonBody(c, CreateViewSchema);

    const created = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`db-views:${databaseId}`}, 0))`);
      const database = await requireAccessibleDatabase(tx, auth, databaseId, { forShare: true });

      await validateViewConfiguration(tx, databaseId, {
        groupByPropertyId: body.groupByPropertyId,
        filtersJson: body.filtersJson,
        sortsJson: body.sortsJson,
        visiblePropertyKeys: body.visiblePropertyKeys
      });

      const lastView = await tx
        .select({ position: databaseViews.position })
        .from(databaseViews)
        .where(eq(databaseViews.databaseId, databaseId))
        .orderBy(sql`${databaseViews.position} COLLATE "C" DESC`)
        .limit(1);

      const position = await generateTailPositionWithRebalance({
        tx,
        table: 'database_views',
        lastPosition: lastView[0]?.position ?? null,
        loadOrderedSiblings: () =>
          tx
            .select({ id: databaseViews.id })
            .from(databaseViews)
            .where(eq(databaseViews.databaseId, databaseId))
            .orderBy(sql`${databaseViews.position} COLLATE "C" ASC`, asc(databaseViews.id))
      });
      const inserted = await tx
        .insert(databaseViews)
        .values({
          databaseId,
          name: body.name,
          type: body.type,
          groupByPropertyId: body.groupByPropertyId ?? null,
          filtersJson: body.filtersJson,
          sortsJson: body.sortsJson,
          visiblePropertyKeys: body.visiblePropertyKeys,
          configJson: body.configJson ?? {},
          position
        })
        .returning();

      return { view: inserted[0]!, spaceId: database.spaceId };
    });

    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, created.spaceId);
    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'tree:changed',
        workspaceId: auth.workspaceId,
        spaceId: created.spaceId
      },
      scope
    );

    return c.json({ view: created.view }, 201);
  });

  // PATCH /api/v1/databases/:databaseId/views/:viewId
  router.patch('/databases/:databaseId/views/:viewId', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const databaseId = assertUuid(c.req.param('databaseId'), 'databaseId');
    const viewId = assertUuid(c.req.param('viewId'), 'viewId');
    const body = await parseJsonBody(c, UpdateViewSchema);

    const updated = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`db-views:${databaseId}`}, 0))`);
      const database = await requireAccessibleDatabase(tx, auth, databaseId, { forShare: true });

      // Lock database_properties FOR SHARE before database_views FOR UPDATE to preserve lock DAG with DELETE /properties
      if (
        body.groupByPropertyId !== undefined ||
        body.filtersJson !== undefined ||
        body.sortsJson !== undefined ||
        body.visiblePropertyKeys !== undefined
      ) {
        await validateViewConfiguration(tx, databaseId, {
          groupByPropertyId: body.groupByPropertyId,
          filtersJson: body.filtersJson,
          sortsJson: body.sortsJson,
          visiblePropertyKeys: body.visiblePropertyKeys
        });
      }

      const existingRows = await tx
        .select()
        .from(databaseViews)
        .where(and(eq(databaseViews.id, viewId), eq(databaseViews.databaseId, databaseId)))
        .for('update')
        .limit(1);

      if (!existingRows[0]) {
        throw new AppError({
          status: 404,
          title: 'View Not Found',
          detail: 'Database view does not exist.',
          errorCode: 'VIEW_NOT_FOUND'
        });
      }

      const patchSet: Record<string, unknown> = { updatedAt: new Date() };
      if (body.name !== undefined) patchSet.name = body.name;
      if (body.type !== undefined) patchSet.type = body.type;
      if (body.groupByPropertyId !== undefined) patchSet.groupByPropertyId = body.groupByPropertyId;
      if (body.filtersJson !== undefined) patchSet.filtersJson = body.filtersJson;
      if (body.sortsJson !== undefined) patchSet.sortsJson = body.sortsJson;
      if (body.visiblePropertyKeys !== undefined) patchSet.visiblePropertyKeys = body.visiblePropertyKeys;
      if (body.configJson !== undefined) patchSet.configJson = body.configJson;

      const rows = await tx
        .update(databaseViews)
        .set(patchSet)
        .where(and(eq(databaseViews.id, viewId), eq(databaseViews.databaseId, databaseId)))
        .returning();

      return { view: rows[0]!, spaceId: database.spaceId };
    });

    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, updated.spaceId);
    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'tree:changed',
        workspaceId: auth.workspaceId,
        spaceId: updated.spaceId
      },
      scope
    );

    return c.json({ view: updated.view });
  });

  // DELETE /api/v1/databases/:databaseId/views/:viewId
  router.delete('/databases/:databaseId/views/:viewId', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const databaseId = assertUuid(c.req.param('databaseId'), 'databaseId');
    const viewId = assertUuid(c.req.param('viewId'), 'viewId');

    const result = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`db-views:${databaseId}`}, 0))`);
      const database = await requireAccessibleDatabase(tx, auth, databaseId, { forShare: true });

      const views = await tx
        .select({ id: databaseViews.id })
        .from(databaseViews)
        .where(eq(databaseViews.databaseId, databaseId))
        .orderBy(asc(databaseViews.id))
        .for('update');

      if (!views.some((v) => v.id === viewId)) {
        throw new AppError({
          status: 404,
          title: 'View Not Found',
          detail: 'Database view does not exist.',
          errorCode: 'VIEW_NOT_FOUND'
        });
      }

      if (views.length <= 1) {
        throw new AppError({
          status: 422,
          title: 'Cannot Delete Last View',
          detail: 'A database must keep at least one view.',
          errorCode: 'LAST_VIEW_REQUIRED'
        });
      }

      await tx
        .delete(databaseViews)
        .where(and(eq(databaseViews.id, viewId), eq(databaseViews.databaseId, databaseId)));

      return { spaceId: database.spaceId };
    });

    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, result.spaceId);
    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'tree:changed',
        workspaceId: auth.workspaceId,
        spaceId: result.spaceId
      },
      scope
    );

    return c.json({ ok: true, id: viewId });
  });

  // GET /api/v1/databases/:databaseId (View Engine: 8-op Core/Custom Filters + Multi-Sort + Keyset Cursor + Legacy Compat)
  router.get('/databases/:databaseId', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const databaseId = assertUuid(c.req.param('databaseId'), 'databaseId');
    const database = await requireAccessibleDatabase(deps.db, auth, databaseId);

    const [properties, views] = await Promise.all([
      deps.db
        .select()
        .from(databaseProperties)
        .where(eq(databaseProperties.databaseId, databaseId))
        .orderBy(sql`${databaseProperties.position} COLLATE "C" ASC`),
      deps.db
        .select()
        .from(databaseViews)
        .where(eq(databaseViews.databaseId, databaseId))
        .orderBy(sql`${databaseViews.position} COLLATE "C" ASC`)
    ]);

    const rawViewId = c.req.query('viewId')?.trim();
    let activeView: (typeof views)[number] | undefined;
    if (rawViewId !== undefined && rawViewId !== '') {
      const validatedViewId = assertUuid(rawViewId, 'viewId');
      activeView = views.find((v) => v.id === validatedViewId);
      if (!activeView) {
        throw new AppError({
          status: 404,
          title: 'View Not Found',
          detail: 'Database view does not exist in this database.',
          errorCode: 'VIEW_NOT_FOUND'
        });
      }
    }

    for (const [paramName, rawVal] of [
      ['status', c.req.query('status')],
      ['statusKey', c.req.query('statusKey')],
      ['priority', c.req.query('priority')],
      ['priorityKey', c.req.query('priorityKey')],
      ['q', c.req.query('q')]
    ] as const) {
      if (rawVal !== undefined && rawVal.includes('\u0000')) {
        throw new AppError({
          status: 400,
          title: 'Invalid Query Parameter',
          detail: `Parameter '${paramName}' must not contain NUL bytes.`,
          errorCode: 'INVALID_QUERY_PARAM'
        });
      }
    }

    const statusFilter = c.req.query('status')?.trim() || c.req.query('statusKey')?.trim();
    const priorityFilter = c.req.query('priority')?.trim() || c.req.query('priorityKey')?.trim();
    const assigneeFilter = c.req.query('assigneeId')?.trim();
    const qFilter = c.req.query('q')?.trim();

    const rawSortByParam = c.req.query('sortBy');
    let sortBy: SortByField = 'position';
    if (rawSortByParam !== undefined) {
      const trimmedSortBy = rawSortByParam.trim();
      if (!ALLOWED_SORT_BY_FIELDS.has(trimmedSortBy as SortByField)) {
        throw new AppError({
          status: 400,
          title: 'Invalid Sort Field',
          detail: "sortBy must be one of 'position', 'title', 'updatedAt', 'startDate', 'dueDate', or 'priority'.",
          errorCode: 'INVALID_SORT_BY'
        });
      }
      sortBy = trimmedSortBy as SortByField;
    }

    const rawSortDirParam = c.req.query('sortDir');
    let sortDir: SortDir = sortBy === 'updatedAt' ? 'desc' : 'asc';
    if (rawSortDirParam !== undefined) {
      const trimmedSortDir = rawSortDirParam.trim();
      if (trimmedSortDir !== 'asc' && trimmedSortDir !== 'desc') {
        throw new AppError({
          status: 400,
          title: 'Invalid Sort Direction',
          detail: "sortDir must be 'asc' or 'desc'.",
          errorCode: 'INVALID_SORT_DIR'
        });
      }
      sortDir = trimmedSortDir;
    }

    const rawLimit = c.req.query('limit')?.trim();
    let limit = 50;
    if (rawLimit !== undefined && rawLimit !== '') {
      if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1) {
        throw new AppError({
          status: 400,
          title: 'Invalid Pagination Limit',
          detail: 'limit must be a positive integer between 1 and 200.',
          errorCode: 'INVALID_PAGINATION'
        });
      }
      limit = Math.min(200, Number(rawLimit));
    }

    const rawOffset = c.req.query('offset')?.trim();
    let offset = 0;
    if (rawOffset !== undefined && rawOffset !== '') {
      if (!/^\d+$/.test(rawOffset)) {
        throw new AppError({
          status: 400,
          title: 'Invalid Pagination Offset',
          detail: 'offset must be a non-negative integer.',
          errorCode: 'INVALID_PAGINATION'
        });
      }
      offset = Math.min(100_000, Math.max(0, Number(rawOffset)));
    }

    const propCtx = createPropertyResolutionContext(properties);

    // Explicit ?filters=... overrides saved view's filtersJson; omitted falls back to activeView.filtersJson
    const rawFiltersParam = c.req.query('filters');
    let viewFilterConditions: SQL[] = [];
    if (rawFiltersParam !== undefined) {
      const parsedFilters = parseFiltersQueryParam(rawFiltersParam);
      viewFilterConditions = buildFilterConditions(parsedFilters, propCtx, { strict: true });
    } else if (activeView && Array.isArray(activeView.filtersJson) && activeView.filtersJson.length > 0) {
      const parsedSavedFilters = DatabaseViewFiltersQuerySchema.safeParse(activeView.filtersJson);
      if (parsedSavedFilters.success) {
        viewFilterConditions = buildFilterConditions(parsedSavedFilters.data, propCtx, { strict: false });
      }
    }

    // Explicit ?sorts=... overrides saved view sorts; explicit ?sortBy/?sortDir overrides saved view sorts
    const rawSortsParam = c.req.query('sorts');
    let resolvedMultiSorts: ResolvedSortTerm[] = [];
    if (rawSortsParam !== undefined) {
      const parsedSorts = parseSortsQueryParam(rawSortsParam);
      resolvedMultiSorts = resolveMultiSorts(parsedSorts, propCtx, { strict: true });
    } else if (rawSortByParam === undefined && rawSortDirParam === undefined) {
      if (activeView && Array.isArray(activeView.sortsJson) && activeView.sortsJson.length > 0) {
        const parsedSavedSorts = DatabaseViewSortsQuerySchema.safeParse(activeView.sortsJson);
        if (parsedSavedSorts.success) {
          resolvedMultiSorts = resolveMultiSorts(parsedSavedSorts.data, propCtx, { strict: false });
        }
      }
    }

    const isMultiSort = resolvedMultiSorts.length > 0;

    const rawCursor = c.req.query('cursor')?.trim();
    let decodedLegacyCursor: DatabaseCursorPayload | null = null;
    let decodedMultiCursor: MultiSortCursorPayload | null = null;
    if (rawCursor) {
      if (isMultiSort) {
        decodedMultiCursor = decodeAndValidateMultiSortCursor(rawCursor, resolvedMultiSorts);
      } else {
        decodedLegacyCursor = decodeAndValidateCursor(rawCursor, sortBy, sortDir);
      }
    }
    const hasActiveCursor = decodedLegacyCursor !== null || decodedMultiCursor !== null;

    const priorityOptionKeys = propCtx.priorityOptionKeys;

    const baseConditions: SQL[] = [
      eq(databaseItems.databaseId, databaseId),
      isNull(databaseItems.deletedAt),
      isNull(pages.deletedAt)
    ];

    if (statusFilter) baseConditions.push(eq(databaseItems.statusKey, statusFilter));
    if (priorityFilter) baseConditions.push(eq(databaseItems.priorityKey, priorityFilter));
    if (assigneeFilter) {
      assertUuid(assigneeFilter, 'assigneeId');
      baseConditions.push(eq(databaseItems.assigneeId, assigneeFilter));
    }
    if (qFilter) {
      const normRes = await deps.pool.query<{ unaccented: string }>('SELECT public.immutable_unaccent($1) AS unaccented', [
        qFilter
      ]);
      const unaccentQ = (normRes.rows[0]?.unaccented ?? qFilter).trim() || qFilter;
      const escapedQ = unaccentQ.replace(/[\\%_]/g, (ch) => `\\${ch}`);
      const pattern = `%${escapedQ}%`;
      baseConditions.push(
        sql`(public.immutable_unaccent(${pages.title}) ILIKE ${pattern} ESCAPE '\\' OR public.immutable_unaccent(${pages.plainText}) ILIKE ${pattern} ESCAPE '\\')`
      );
    }
    if (viewFilterConditions.length > 0) {
      baseConditions.push(...viewFilterConditions);
    }

    const queryConditions: SQL[] = [...baseConditions];
    if (decodedMultiCursor) {
      queryConditions.push(buildMultiSortCursorCondition(decodedMultiCursor, resolvedMultiSorts));
    } else if (decodedLegacyCursor) {
      queryConditions.push(buildCursorCondition(decodedLegacyCursor, priorityOptionKeys));
    }

    const orderByClauses: SQL[] = isMultiSort
      ? buildMultiSortOrderBy(resolvedMultiSorts)
      : (() => {
          const primaryOrder = (() => {
            switch (sortBy) {
              case 'title':
                return sortDir === 'desc' ? desc(pages.title) : asc(pages.title);
              case 'startDate':
                return sortDir === 'desc'
                  ? sql`${databaseItems.startDate} DESC NULLS LAST`
                  : sql`${databaseItems.startDate} ASC NULLS LAST`;
              case 'dueDate':
                return sortDir === 'desc'
                  ? sql`${databaseItems.dueDate} DESC NULLS LAST`
                  : sql`${databaseItems.dueDate} ASC NULLS LAST`;
              case 'updatedAt':
                return sortDir === 'desc' ? desc(databaseItems.updatedAt) : asc(databaseItems.updatedAt);
              case 'priority': {
                const rankExpr = buildPriorityRankSql(priorityOptionKeys);
                return sortDir === 'desc' ? sql`(${rankExpr}) DESC` : sql`(${rankExpr}) ASC`;
              }
              default:
                return sortDir === 'desc'
                  ? sql`${databaseItems.position} COLLATE "C" DESC`
                  : sql`${databaseItems.position} COLLATE "C" ASC`;
            }
          })();
          const tieBreakerOrder = sortDir === 'desc' ? desc(databaseItems.id) : asc(databaseItems.id);
          return [primaryOrder, tieBreakerOrder];
        })();

    const itemsQuery = deps.db
      .select({
        id: databaseItems.id,
        databaseId: databaseItems.databaseId,
        pageId: databaseItems.pageId,
        title: pages.title,
        icon: pages.icon,
        isLocked: pages.isLocked,
        pageRowVersion: pages.rowVersion,
        statusKey: databaseItems.statusKey,
        priorityKey: databaseItems.priorityKey,
        assigneeId: databaseItems.assigneeId,
        assigneeName: users.displayName,
        assigneeEmail: users.email,
        startDate: databaseItems.startDate,
        startDateCursor: sql<string | null>`CASE WHEN ${databaseItems.startDate} IS NULL THEN NULL ELSE to_char(${databaseItems.startDate} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END`,
        dueDate: databaseItems.dueDate,
        dueDateCursor: sql<string | null>`CASE WHEN ${databaseItems.dueDate} IS NULL THEN NULL ELSE to_char(${databaseItems.dueDate} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END`,
        position: databaseItems.position,
        rowVersion: databaseItems.rowVersion,
        createdAt: databaseItems.createdAt,
        updatedAt: databaseItems.updatedAt,
        updatedAtCursor: sql<string>`to_char(${databaseItems.updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        sortCursorValues: isMultiSort
          ? sql<Array<string | number | boolean | null> | null>`jsonb_build_array(${sql.join(
              resolvedMultiSorts.map((s) => s.cursorSelectExpr),
              sql`, `
            )})`
          : sql<Array<string | number | boolean | null> | null>`NULL`
      })
      .from(databaseItems)
      .innerJoin(pages, eq(pages.id, databaseItems.pageId))
      .leftJoin(users, eq(users.id, databaseItems.assigneeId))
      .where(and(...queryConditions))
      .orderBy(...orderByClauses)
      .limit(limit + 1);

    const [totalRows, rawItems] = await Promise.all([
      deps.db
        .select({ total: sql<number>`count(*)::int` })
        .from(databaseItems)
        .innerJoin(pages, eq(pages.id, databaseItems.pageId))
        .where(and(...baseConditions)),
      hasActiveCursor ? itemsQuery : itemsQuery.offset(offset)
    ]);

    const total = totalRows[0]?.total ?? 0;
    const hasMore = rawItems.length > limit;
    const pageItems = hasMore ? rawItems.slice(0, limit) : rawItems;
    const nextCursor =
      hasMore && pageItems.length > 0
        ? isMultiSort
          ? encodeMultiSortCursor(pageItems[pageItems.length - 1]!, resolvedMultiSorts)
          : encodeCursor(pageItems[pageItems.length - 1]!, sortBy, sortDir)
        : null;

    const pageIds = pageItems.map((i) => i.pageId);
    const itemIds = pageItems.map((i) => i.id);
    const commentCountsMap = new Map<string, number>();
    let customValuesMap = new Map<string, CustomValuesMap>();

    if (pageIds.length > 0) {
      const [counts, loadedCustomValues] = await Promise.all([
        deps.db
          .select({
            pageId: comments.pageId,
            cnt: sql<number>`count(*)::int`
          })
          .from(comments)
          .where(and(inArray(comments.pageId, pageIds), eq(comments.isResolved, false)))
          .groupBy(comments.pageId),
        loadCustomValuesForItems(deps.db, itemIds)
      ]);
      for (const row of counts) {
        commentCountsMap.set(row.pageId, row.cnt);
      }
      customValuesMap = loadedCustomValues;
    }

    const items = pageItems.map((item) => ({
      id: item.id,
      databaseId: item.databaseId,
      pageId: item.pageId,
      title: item.title,
      icon: item.icon,
      isLocked: item.isLocked,
      pageRowVersion: item.pageRowVersion,
      statusKey: item.statusKey,
      priorityKey: item.priorityKey,
      assigneeId: item.assigneeId,
      assignee: item.assigneeId
        ? { id: item.assigneeId, displayName: item.assigneeName ?? '', email: item.assigneeEmail ?? '' }
        : null,
      startDate: item.startDate ? item.startDate.toISOString() : null,
      dueDate: item.dueDate,
      position: item.position,
      rowVersion: item.rowVersion,
      openCommentCount: commentCountsMap.get(item.pageId) ?? 0,
      customValues: customValuesMap.get(item.id) ?? {},
      createdAt: item.createdAt,
      updatedAt: item.updatedAt
    }));

    return c.json({
      database,
      properties,
      views,
      items,
      total,
      limit,
      offset: hasActiveCursor ? 0 : offset,
      nextCursor,
      hasMore
    });
  });

  // POST /api/v1/databases/:databaseId/items (1-to-1 Transaction: pages + database_items + custom values)
  router.post('/databases/:databaseId/items', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const databaseId = assertUuid(c.req.param('databaseId'), 'databaseId');
    const body = await parseItemBodyWithProtoGuard(c, CreateDatabaseItemSchema);
    const parsedStartDate = parseValidIsoTimestamp(body.startDate, 'startDate');
    const parsedDueDate = parseValidDueDate(body.dueDate);
    assertValidDateOrder(parsedStartDate ?? null, parsedDueDate ?? null);

    const doc = body.markdown
      ? safeMarkdownToTipTapDoc(body.markdown)
      : { type: 'doc', content: [{ type: 'paragraph' }] };
    const plainText = extractPlainTextFromTipTap(doc);

    const created = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`kanban-col:${databaseId}:${body.statusKey}`}, 0))`
      );

      const database = await requireAccessibleDatabase(tx, auth, databaseId, { forShare: true });
      await validateItemStatusAndPriority(tx, databaseId, body.statusKey, body.priorityKey, { lockForShare: true });
      await validateAssigneeInWorkspace(tx, auth.workspaceId, body.assigneeId);
      const preparedCustom = await validateAndPrepareCustomValues(tx, {
        workspaceId: auth.workspaceId,
        databaseId,
        customValues: body.customValues,
        lockForShare: true
      });

      const lastInStatus = await tx
        .select({ position: databaseItems.position })
        .from(databaseItems)
        .innerJoin(pages, eq(pages.id, databaseItems.pageId))
        .where(
          and(
            eq(databaseItems.databaseId, databaseId),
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
                eq(databaseItems.databaseId, databaseId),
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
          workspaceId: auth.workspaceId,
          spaceId: database.spaceId,
          title: body.title,
          icon: 'check-square',
          position,
          contentJson: doc,
          plainText,
          createdById: auth.userId,
          updatedById: auth.userId
        })
        .returning();

      const page = insertedPage[0]!;
      const insertedItem = await tx
        .insert(databaseItems)
        .values({
          databaseId,
          pageId: page.id,
          statusKey: body.statusKey,
          priorityKey: body.priorityKey,
          assigneeId: body.assigneeId ?? null,
          startDate: parsedStartDate ?? null,
          dueDate: parsedDueDate ?? null,
          position
        })
        .returning();

      const item = insertedItem[0]!;
      await applyPreparedCustomValues(tx as unknown as AppDeps['db'], item.id, preparedCustom);
      const summary = await loadFormattedItemSummary(tx, databaseId, item.id);

      await insertActivityLogs(tx, [
        {
          workspaceId: auth.workspaceId,
          actorUserId: auth.userId,
          entityType: 'database_item',
          pageId: page.id,
          databaseId,
          itemId: item.id,
          action: 'task_created',
          summary: `${auth.displayName} đã tạo công việc "${truncateText(page.title, 90)}"`,
          detailsJson: {
            title: page.title,
            statusKey: item.statusKey,
            priorityKey: item.priorityKey,
            assigneeId: item.assigneeId,
            startDate: toIsoString(item.startDate),
            dueDate: toIsoString(item.dueDate)
          }
        }
      ]);

      let createdNotifications: Awaited<ReturnType<typeof insertNotifications>> = [];
      if (item.assigneeId && item.assigneeId !== auth.userId) {
        const assigneeCanAccess = await isUserSpaceAccessible(tx, {
          workspaceId: auth.workspaceId,
          spaceId: database.spaceId,
          userId: item.assigneeId
        });
        if (assigneeCanAccess) {
          createdNotifications = await insertNotifications(tx, [
            {
              workspaceId: auth.workspaceId,
              recipientUserId: item.assigneeId,
              actorUserId: auth.userId,
              type: 'task_assigned',
              title: `${auth.displayName} đã giao công việc "${truncateText(page.title, 180)}" cho bạn`,
              body: `Trong ${truncateText(database.name, 80)} (${item.statusKey})`,
              pageId: page.id,
              databaseId,
              itemId: item.id,
              dedupeKey: `task_assigned:${item.id}:v${item.rowVersion}:${item.assigneeId}`
            }
          ]);
        }
      }

      return {
        itemId: item.id,
        spaceId: database.spaceId,
        summary: summary!,
        contentJson: page.contentJson,
        createdNotifications
      };
    });

    const clientId = extractClientId(c);
    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, created.spaceId);
    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'item:upserted',
        workspaceId: auth.workspaceId,
        databaseId,
        itemId: created.itemId,
        actorId: auth.userId,
        source: 'user',
        clientId
      },
      scope
    );
    broadcastNotifications(deps.realtime, created.createdNotifications);

    return c.json(
      {
        item: {
          ...created.summary,
          contentJson: created.contentJson
        }
      },
      201
    );
  });

  // POST /api/v1/databases/:databaseId/items/bulk-update (Atomic DAG-Safe Batch Update Skipping Locked Pages)
  router.post(
    '/databases/:databaseId/items/bulk-update',
    requireAuth(deps),
    requireRole('admin', 'member'),
    async (c) => {
      const auth = getAuth(c);
      const databaseId = assertUuid(c.req.param('databaseId'), 'databaseId');
      const body = await parseItemBodyWithProtoGuard(c, BulkUpdateItemsSchema);
      const parsedStartDate = parseValidIsoTimestamp(body.startDate, 'startDate');
      const parsedDueDate = parseValidDueDate(body.dueDate);
      assertValidDateOrder(parsedStartDate ?? null, parsedDueDate ?? null);

      const uniqueItemIds = [...new Set(body.itemIds)];
      const uniqueItemIdSet = new Set(uniqueItemIds);
      const now = new Date();
      const clientId = extractClientId(c);
      let lockTargetColForRebalance = false;

      const result = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
        // Level 3: Sorted kanban-col advisory locks when statusKey is supplied
        let lockedStatusSet: string[] | null = null;
        if (body.statusKey !== undefined) {
          const peekRows = await tx
            .select({ statusKey: databaseItems.statusKey })
            .from(databaseItems)
            .where(
              and(
                inArray(databaseItems.id, uniqueItemIds),
                eq(databaseItems.databaseId, databaseId),
                isNull(databaseItems.deletedAt)
              )
            );
          const colKeys = [...new Set([...peekRows.map((r) => r.statusKey), body.statusKey])].sort();
          lockedStatusSet = colKeys;
          for (const colKey of colKeys) {
            await tx.execute(
              sql`SELECT pg_advisory_xact_lock(hashtextextended(${`kanban-col:${databaseId}:${colKey}`}, 0))`
            );
          }
        }

        // Levels 6-7: spaces FOR SHARE -> task_databases FOR SHARE
        const database = await requireAccessibleDatabase(tx, auth, databaseId, { forShare: true });

        // Level 8: database_properties FOR SHARE + deterministic validation before touching items
        if (body.statusKey !== undefined || body.priorityKey !== undefined || body.customValues !== undefined) {
          await tx
            .select({ id: databaseProperties.id })
            .from(databaseProperties)
            .where(eq(databaseProperties.databaseId, databaseId))
            .orderBy(asc(databaseProperties.id))
            .for('share');
        }
        await validateItemStatusAndPriority(tx, databaseId, body.statusKey, body.priorityKey, { lockForShare: false });
        await validateAssigneeInWorkspace(tx, auth.workspaceId, body.assigneeId);
        const preparedCustom = await validateAndPrepareCustomValues(tx, {
          workspaceId: auth.workspaceId,
          databaseId,
          customValues: body.customValues,
          lockForShare: false
        });

        // Pre-check target column tail position before Level 9 lock to avoid AB-BA deadlocks if rebalance is required
        if (body.statusKey !== undefined && !lockTargetColForRebalance) {
          const peekTail = await tx
            .select({ position: databaseItems.position })
            .from(databaseItems)
            .innerJoin(pages, eq(pages.id, databaseItems.pageId))
            .where(
              and(
                eq(databaseItems.databaseId, databaseId),
                eq(databaseItems.statusKey, body.statusKey),
                isNull(databaseItems.deletedAt),
                isNull(pages.deletedAt)
              )
            )
            .orderBy(sql`${databaseItems.position} COLLATE "C" DESC`)
            .limit(1);
          if (isKeyNearLimit(peekTail[0]?.position ?? null)) {
            lockTargetColForRebalance = true;
          }
        }

        // Level 9: Lock database_items strictly in ORDER BY id ASC FOR UPDATE
        const lockedItemRows =
          body.statusKey !== undefined && lockTargetColForRebalance
            ? await tx
                .select({
                  id: databaseItems.id,
                  pageId: databaseItems.pageId,
                  statusKey: databaseItems.statusKey,
                  priorityKey: databaseItems.priorityKey,
                  assigneeId: databaseItems.assigneeId,
                  position: databaseItems.position,
                  startDate: databaseItems.startDate,
                  dueDate: databaseItems.dueDate,
                  rowVersion: databaseItems.rowVersion
                })
                .from(databaseItems)
                .where(
                  and(
                    eq(databaseItems.databaseId, databaseId),
                    isNull(databaseItems.deletedAt),
                    or(inArray(databaseItems.id, uniqueItemIds), eq(databaseItems.statusKey, body.statusKey))
                  )
                )
                .orderBy(asc(databaseItems.id))
                .for('update')
            : await tx
                .select({
                  id: databaseItems.id,
                  pageId: databaseItems.pageId,
                  statusKey: databaseItems.statusKey,
                  priorityKey: databaseItems.priorityKey,
                  assigneeId: databaseItems.assigneeId,
                  position: databaseItems.position,
                  startDate: databaseItems.startDate,
                  dueDate: databaseItems.dueDate,
                  rowVersion: databaseItems.rowVersion
                })
                .from(databaseItems)
                .where(
                  and(
                    inArray(databaseItems.id, uniqueItemIds),
                    eq(databaseItems.databaseId, databaseId),
                    isNull(databaseItems.deletedAt)
                  )
                )
                .orderBy(asc(databaseItems.id))
                .for('update');

        const lockedItems = lockedItemRows.filter((row) => uniqueItemIdSet.has(row.id));

        // Retry if any target item changed status concurrently before Level 3 advisory locks took effect
        if (lockedStatusSet !== null && lockedItems.some((item) => !lockedStatusSet!.includes(item.statusKey))) {
          throw new RetrySpaceLockError();
        }

        const candidatePageIds = [...new Set(lockedItems.map((i) => i.pageId))];
        if (candidatePageIds.length === 0) {
          return {
            spaceId: database.spaceId,
            updatedIds: [] as string[],
            skippedLockedIds: [] as string[],
            createdNotifications: [] as Awaited<ReturnType<typeof insertNotifications>>
          };
        }

        // Unlocked pages peek + Level 9 tail position computation STRICTLY BEFORE Level 10 pages FOR UPDATE
        const peekPages = await tx
          .select({ id: pages.id, isLocked: pages.isLocked })
          .from(pages)
          .where(
            and(
              inArray(pages.id, candidatePageIds),
              eq(pages.workspaceId, auth.workspaceId),
              isNull(pages.deletedAt)
            )
          );
        const peekPageMap = new Map(peekPages.map((p) => [p.id, p]));
        const peekUnlockedItems = lockedItems.filter((item) => {
          const p = peekPageMap.get(item.pageId);
          return p !== undefined && !p.isLocked;
        });

        for (const item of peekUnlockedItems) {
          const nextStartDate = body.startDate !== undefined ? (parsedStartDate ?? null) : item.startDate;
          const nextDueDate = body.dueDate !== undefined ? (parsedDueDate ?? null) : item.dueDate;
          assertValidDateOrder(nextStartDate, nextDueDate);
        }

        const newPositionByItemId = new Map<string, string>();
        if (body.statusKey !== undefined) {
          const itemsChangingStatus = peekUnlockedItems
            .filter((item) => item.statusKey !== body.statusKey)
            .sort((a, b) => compareFractionalKeys(a.position, b.position) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

          if (itemsChangingStatus.length > 0) {
            const movingIds = itemsChangingStatus.map((item) => item.id);
            const lastInTargetCol = await tx
              .select({ position: databaseItems.position })
              .from(databaseItems)
              .innerJoin(pages, eq(pages.id, databaseItems.pageId))
              .where(
                and(
                  eq(databaseItems.databaseId, databaseId),
                  eq(databaseItems.statusKey, body.statusKey),
                  isNull(databaseItems.deletedAt),
                  isNull(pages.deletedAt),
                  notInArray(databaseItems.id, movingIds)
                )
              )
              .orderBy(sql`${databaseItems.position} COLLATE "C" DESC`)
              .limit(1);

            const lastPos = lastInTargetCol[0]?.position ?? null;
            let generatedPositions: string[] | null = null;

            if (!isKeyNearLimit(lastPos)) {
              try {
                const candidateList: string[] = [];
                let cursorPos: string | null = lastPos;
                let nearLimit = false;
                for (let i = 0; i < itemsChangingStatus.length; i++) {
                  cursorPos = generateKeyBetween(cursorPos, null);
                  if (isKeyNearLimit(cursorPos)) {
                    nearLimit = true;
                    break;
                  }
                  candidateList.push(cursorPos);
                }
                if (!nearLimit) {
                  generatedPositions = candidateList;
                }
              } catch (err) {
                if (!(err instanceof RangeError)) {
                  throw err;
                }
              }
            }

            if (generatedPositions === null) {
              if (!lockTargetColForRebalance) {
                lockTargetColForRebalance = true;
                throw new RetrySpaceLockError();
              }
              generatedPositions = await generateNTailPositionsWithRebalance({
                tx,
                table: 'database_items',
                lastPosition: lastPos,
                count: itemsChangingStatus.length,
                loadOrderedSiblings: () =>
                  tx
                    .select({ id: databaseItems.id })
                    .from(databaseItems)
                    .innerJoin(pages, eq(pages.id, databaseItems.pageId))
                    .where(
                      and(
                        eq(databaseItems.databaseId, databaseId),
                        eq(databaseItems.statusKey, body.statusKey!),
                        isNull(databaseItems.deletedAt),
                        isNull(pages.deletedAt),
                        notInArray(databaseItems.id, movingIds)
                      )
                    )
                    .orderBy(sql`${databaseItems.position} COLLATE "C" ASC`, asc(databaseItems.id))
              });
            }

            for (let i = 0; i < itemsChangingStatus.length; i++) {
              newPositionByItemId.set(itemsChangingStatus[i]!.id, generatedPositions[i]!);
            }
          }
        }

        // Level 10: Lock candidate pages strictly in ORDER BY id ASC FOR UPDATE
        const lockedPages = await tx
          .select({ id: pages.id, title: pages.title, isLocked: pages.isLocked })
          .from(pages)
          .where(
            and(
              inArray(pages.id, candidatePageIds),
              eq(pages.workspaceId, auth.workspaceId),
              isNull(pages.deletedAt)
            )
          )
          .orderBy(asc(pages.id))
          .for('update');

        const lockedPageMap = new Map(lockedPages.map((p) => [p.id, p]));
        const lockedItemById = new Map(lockedItems.map((i) => [i.id, i]));
        const unlockedItems: typeof lockedItems = [];
        const skippedLockedIds: string[] = [];

        for (const id of uniqueItemIds) {
          const item = lockedItemById.get(id);
          if (!item) continue;
          const page = lockedPageMap.get(item.pageId);
          if (!page) continue;
          if (page.isLocked) {
            skippedLockedIds.push(item.id);
          } else {
            unlockedItems.push(item);
          }
        }

        // Guard against concurrent page unlock between peek and Level 10 FOR UPDATE when statusKey changed
        if (
          body.statusKey !== undefined &&
          unlockedItems.some((item) => item.statusKey !== body.statusKey && !newPositionByItemId.has(item.id))
        ) {
          throw new RetrySpaceLockError();
        }

        // Authoritative merged startDate <= dueDate check on every unlocked item (rolls back atomically on failure)
        for (const item of unlockedItems) {
          const nextStartDate = body.startDate !== undefined ? (parsedStartDate ?? null) : item.startDate;
          const nextDueDate = body.dueDate !== undefined ? (parsedDueDate ?? null) : item.dueDate;
          assertValidDateOrder(nextStartDate, nextDueDate);
        }

        const updatedIds = unlockedItems.map((i) => i.id);
        if (updatedIds.length > 0) {
          const commonPatch: Record<string, unknown> = {
            rowVersion: sql`${databaseItems.rowVersion} + 1`,
            updatedAt: now
          };
          if (body.statusKey !== undefined) commonPatch.statusKey = body.statusKey;
          if (body.priorityKey !== undefined) commonPatch.priorityKey = body.priorityKey;
          if (body.assigneeId !== undefined) commonPatch.assigneeId = body.assigneeId;
          if (body.startDate !== undefined) commonPatch.startDate = parsedStartDate ?? null;
          if (body.dueDate !== undefined) commonPatch.dueDate = parsedDueDate ?? null;

          await tx
            .update(databaseItems)
            .set(commonPatch)
            .where(
              and(
                inArray(databaseItems.id, updatedIds),
                eq(databaseItems.databaseId, databaseId),
                isNull(databaseItems.deletedAt)
              )
            );

          if (body.statusKey !== undefined) {
            const posUpdates = unlockedItems
              .filter((item) => newPositionByItemId.has(item.id))
              .map((item) => ({ id: item.id, position: newPositionByItemId.get(item.id)! }));

            if (posUpdates.length > 0) {
              const valueRows = posUpdates.map((u) => sql`(${u.id}::uuid, ${u.position}::varchar)`);
              await tx.execute(sql`
                UPDATE database_items AS t
                SET position = v.pos
                FROM (VALUES ${sql.join(valueRows, sql`, `)}) AS v(id, pos)
                WHERE t.id = v.id
                  AND t.database_id = ${databaseId}::uuid
                  AND t.deleted_at IS NULL
              `);
            }
          }

          const beforeCustomMap =
            body.customValues !== undefined ? await loadCustomValuesForItems(tx, updatedIds) : null;

          await applyPreparedCustomValuesBatch(tx as unknown as AppDeps['db'], updatedIds, preparedCustom, now);

          const afterCustomMap =
            body.customValues !== undefined ? await loadCustomValuesForItems(tx, updatedIds) : null;

          const activityEntries: ActivityLogInsertInput[] = [];
          for (const item of unlockedItems) {
            const fields: string[] = [];
            const changes: Record<string, { from: unknown; to: unknown }> = {};

            if (body.statusKey !== undefined && item.statusKey !== body.statusKey) {
              fields.push('statusKey');
              changes.statusKey = { from: item.statusKey, to: body.statusKey };
            }
            if (body.priorityKey !== undefined && item.priorityKey !== body.priorityKey) {
              fields.push('priorityKey');
              changes.priorityKey = { from: item.priorityKey, to: body.priorityKey };
            }
            if (body.assigneeId !== undefined && item.assigneeId !== body.assigneeId) {
              fields.push('assigneeId');
              changes.assigneeId = { from: item.assigneeId, to: body.assigneeId };
            }
            if (body.startDate !== undefined) {
              const fromIso = toIsoString(item.startDate);
              const toIso = toIsoString(parsedStartDate ?? null);
              if (fromIso !== toIso) {
                fields.push('startDate');
                changes.startDate = { from: fromIso, to: toIso };
              }
            }
            if (body.dueDate !== undefined) {
              const fromIso = toIsoString(item.dueDate);
              const toIso = toIsoString(parsedDueDate ?? null);
              if (fromIso !== toIso) {
                fields.push('dueDate');
                changes.dueDate = { from: fromIso, to: toIso };
              }
            }
            if (body.customValues !== undefined && beforeCustomMap && afterCustomMap) {
              const beforeVals = beforeCustomMap.get(item.id) ?? {};
              const afterVals = afterCustomMap.get(item.id) ?? {};
              const customFrom: Record<string, unknown> = {};
              const customTo: Record<string, unknown> = {};
              for (const key of Object.keys(body.customValues)) {
                if (!jsonValuesEqual(beforeVals[key], afterVals[key])) {
                  customFrom[key] = beforeVals[key] ?? null;
                  customTo[key] = afterVals[key] ?? null;
                }
              }
              if (Object.keys(customTo).length > 0) {
                fields.push('customValues');
                changes.customValues = { from: customFrom, to: customTo };
              }
            }

            if (fields.length > 0) {
              const pageTitle = lockedPageMap.get(item.pageId)?.title ?? 'Untitled';
              activityEntries.push({
                workspaceId: auth.workspaceId,
                actorUserId: auth.userId,
                entityType: 'database_item',
                pageId: item.pageId,
                databaseId,
                itemId: item.id,
                action: 'task_updated',
                summary: `${auth.displayName} đã cập nhật hàng loạt công việc "${truncateText(pageTitle, 80)}"`,
                detailsJson: { bulk: true, fields, changes },
                createdAt: now
              });
            }
          }
          await insertActivityLogs(tx, activityEntries);

          let createdNotifications: Awaited<ReturnType<typeof insertNotifications>> = [];
          if (body.assigneeId !== undefined && body.assigneeId !== null && body.assigneeId !== auth.userId) {
            const assigneeCanAccess = await isUserSpaceAccessible(tx, {
              workspaceId: auth.workspaceId,
              spaceId: database.spaceId,
              userId: body.assigneeId
            });
            if (assigneeCanAccess) {
              const notifyInputs: NotificationInsertInput[] = unlockedItems
                .filter((item) => item.assigneeId !== body.assigneeId)
                .map((item) => {
                  const pageTitle = lockedPageMap.get(item.pageId)?.title ?? 'Untitled';
                  return {
                    workspaceId: auth.workspaceId,
                    recipientUserId: body.assigneeId!,
                    actorUserId: auth.userId,
                    type: 'task_assigned',
                    title: `${auth.displayName} đã giao công việc "${truncateText(pageTitle, 180)}" cho bạn`,
                    body: `Trong ${truncateText(database.name, 80)}`,
                    pageId: item.pageId,
                    databaseId,
                    itemId: item.id,
                    dedupeKey: `task_assigned:${item.id}:v${item.rowVersion + 1}:${body.assigneeId}`,
                    createdAt: now
                  };
                });
              createdNotifications = await insertNotifications(tx, notifyInputs);
            }
          }

          return { spaceId: database.spaceId, updatedIds, skippedLockedIds, createdNotifications };
        }

        return {
          spaceId: database.spaceId,
          updatedIds,
          skippedLockedIds,
          createdNotifications: [] as Awaited<ReturnType<typeof insertNotifications>>
        };
      });

      if (result.updatedIds.length > 0) {
        const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, result.spaceId);
        deps.realtime.broadcastWorkspace(
          auth.workspaceId,
          {
            type: 'database:changed',
            workspaceId: auth.workspaceId,
            spaceId: result.spaceId,
            databaseId,
            action: 'bulk_update',
            itemIds: result.updatedIds,
            actorId: auth.userId,
            source: 'user',
            clientId
          },
          scope
        );
      }
      broadcastNotifications(deps.realtime, result.createdNotifications);

      return c.json({
        updatedIds: result.updatedIds,
        skippedLockedIds: result.skippedLockedIds
      });
    }
  );

  // POST /api/v1/databases/:databaseId/items/bulk-delete (Atomic DAG-Safe Batch Soft-Delete Skipping Locked Pages)
  router.post(
    '/databases/:databaseId/items/bulk-delete',
    requireAuth(deps),
    requireRole('admin', 'member'),
    async (c) => {
      const auth = getAuth(c);
      const databaseId = assertUuid(c.req.param('databaseId'), 'databaseId');
      const body = await parseJsonBody(c, BulkDeleteItemsSchema);
      const uniqueItemIds = [...new Set(body.itemIds)];
      const now = new Date();
      const clientId = extractClientId(c);

      const result = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
        // Levels 6-7: spaces FOR SHARE -> task_databases FOR SHARE
        const database = await requireAccessibleDatabase(tx, auth, databaseId, { forShare: true });

        // Level 9: Lock database_items strictly in ORDER BY id ASC FOR UPDATE
        const lockedItems = await tx
          .select({ id: databaseItems.id, pageId: databaseItems.pageId })
          .from(databaseItems)
          .where(
            and(
              inArray(databaseItems.id, uniqueItemIds),
              eq(databaseItems.databaseId, databaseId),
              isNull(databaseItems.deletedAt)
            )
          )
          .orderBy(asc(databaseItems.id))
          .for('update');

        const candidatePageIds = [...new Set(lockedItems.map((i) => i.pageId))];
        if (candidatePageIds.length === 0) {
          return {
            spaceId: database.spaceId,
            deletedIds: [] as string[],
            deletedPageIds: [] as string[],
            skippedLockedIds: [] as string[]
          };
        }

        // Level 10: Lock backing pages strictly in ORDER BY id ASC FOR UPDATE
        const lockedPages = await tx
          .select({ id: pages.id, title: pages.title, isLocked: pages.isLocked })
          .from(pages)
          .where(
            and(
              inArray(pages.id, candidatePageIds),
              eq(pages.workspaceId, auth.workspaceId),
              isNull(pages.deletedAt)
            )
          )
          .orderBy(asc(pages.id))
          .for('update');

        const lockedPageMap = new Map(lockedPages.map((p) => [p.id, p]));
        const lockedItemById = new Map(lockedItems.map((i) => [i.id, i]));
        const deletedIds: string[] = [];
        const deletedPageIds: string[] = [];
        const skippedLockedIds: string[] = [];
        const deletedItemsForActivity: Array<{ itemId: string; pageId: string; title: string }> = [];

        for (const id of uniqueItemIds) {
          const item = lockedItemById.get(id);
          if (!item) continue;
          const page = lockedPageMap.get(item.pageId);
          if (!page) continue;
          if (page.isLocked) {
            skippedLockedIds.push(item.id);
          } else {
            deletedIds.push(item.id);
            deletedPageIds.push(item.pageId);
            deletedItemsForActivity.push({ itemId: item.id, pageId: item.pageId, title: page.title });
          }
        }

        if (deletedIds.length > 0) {
          await tx
            .update(databaseItems)
            .set({ deletedAt: now, updatedAt: now })
            .where(
              and(
                inArray(databaseItems.id, deletedIds),
                eq(databaseItems.databaseId, databaseId),
                isNull(databaseItems.deletedAt)
              )
            );

          await tx
            .update(pages)
            .set({ deletedAt: now, updatedById: auth.userId, updatedAt: now })
            .where(
              and(
                inArray(pages.id, deletedPageIds),
                eq(pages.workspaceId, auth.workspaceId),
                eq(pages.isLocked, false),
                isNull(pages.deletedAt)
              )
            );

          await insertActivityLogs(
            tx,
            deletedItemsForActivity.map((entry) => ({
              workspaceId: auth.workspaceId,
              actorUserId: auth.userId,
              entityType: 'database_item',
              pageId: entry.pageId,
              databaseId,
              itemId: entry.itemId,
              action: 'task_deleted',
              summary: `${auth.displayName} đã xóa công việc "${truncateText(entry.title, 90)}"`,
              detailsJson: { bulk: true, title: entry.title },
              createdAt: now
            }))
          );
        }

        return {
          spaceId: database.spaceId,
          deletedIds,
          deletedPageIds,
          skippedLockedIds
        };
      });

      if (result.deletedIds.length > 0) {
        deps.realtime.evictSpaceUnauthorized?.(result.spaceId, [], result.deletedPageIds);
        const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, result.spaceId);
        deps.realtime.broadcastWorkspace(
          auth.workspaceId,
          {
            type: 'database:changed',
            workspaceId: auth.workspaceId,
            spaceId: result.spaceId,
            databaseId,
            action: 'bulk_delete',
            itemIds: result.deletedIds,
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
            spaceId: result.spaceId
          },
          scope
        );
      }

      return c.json({
        deletedIds: result.deletedIds,
        skippedLockedIds: result.skippedLockedIds
      });
    }
  );

  // GET /api/v1/databases/:databaseId/items/:itemId (Side-Peek Full Payload)
  router.get('/databases/:databaseId/items/:itemId', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const databaseId = assertUuid(c.req.param('databaseId'), 'databaseId');
    const itemId = assertUuid(c.req.param('itemId'), 'itemId');
    await requireAccessibleDatabase(deps.db, auth, databaseId);

    const rows = await deps.db
      .select({
        id: databaseItems.id,
        databaseId: databaseItems.databaseId,
        pageId: databaseItems.pageId,
        statusKey: databaseItems.statusKey,
        priorityKey: databaseItems.priorityKey,
        assigneeId: databaseItems.assigneeId,
        startDate: databaseItems.startDate,
        dueDate: databaseItems.dueDate,
        position: databaseItems.position,
        rowVersion: databaseItems.rowVersion,
        createdAt: databaseItems.createdAt,
        updatedAt: databaseItems.updatedAt,
        title: pages.title,
        icon: pages.icon,
        contentJson: pages.contentJson,
        isLocked: pages.isLocked,
        pageRowVersion: pages.rowVersion,
        assigneeName: users.displayName,
        assigneeEmail: users.email
      })
      .from(databaseItems)
      .innerJoin(pages, eq(pages.id, databaseItems.pageId))
      .leftJoin(users, eq(users.id, databaseItems.assigneeId))
      .where(
        and(
          eq(databaseItems.id, itemId),
          eq(databaseItems.databaseId, databaseId),
          isNull(databaseItems.deletedAt),
          isNull(pages.deletedAt)
        )
      )
      .limit(1);

    const item = rows[0];
    if (!item) {
      throw new AppError({
        status: 404,
        title: 'Task Not Found',
        detail: 'Task item was not found.',
        errorCode: 'ITEM_NOT_FOUND'
      });
    }

    const [openCounts, customMap] = await Promise.all([
      deps.db
        .select({ cnt: sql<number>`count(*)::int` })
        .from(comments)
        .where(and(eq(comments.pageId, item.pageId), eq(comments.isResolved, false))),
      loadCustomValuesForItems(deps.db, [item.id])
    ]);

    return c.json({
      item: {
        id: item.id,
        databaseId: item.databaseId,
        pageId: item.pageId,
        title: item.title,
        icon: item.icon,
        isLocked: item.isLocked,
        pageRowVersion: item.pageRowVersion,
        statusKey: item.statusKey,
        priorityKey: item.priorityKey,
        assigneeId: item.assigneeId,
        assignee: item.assigneeId
          ? { id: item.assigneeId, displayName: item.assigneeName ?? '', email: item.assigneeEmail ?? '' }
          : null,
        startDate: item.startDate ? item.startDate.toISOString() : null,
        dueDate: item.dueDate,
        position: item.position,
        rowVersion: item.rowVersion,
        openCommentCount: openCounts[0]?.cnt ?? 0,
        customValues: customMap.get(item.id) ?? {},
        contentJson: item.contentJson,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt
      }
    });
  });

  // PATCH /api/v1/databases/:databaseId/items/:itemId
  router.patch('/databases/:databaseId/items/:itemId', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const databaseId = assertUuid(c.req.param('databaseId'), 'databaseId');
    const itemId = assertUuid(c.req.param('itemId'), 'itemId');
    const body = await parseItemBodyWithProtoGuard(c, UpdateDatabaseItemSchema);
    const parsedStartDate = parseValidIsoTimestamp(body.startDate, 'startDate');
    const parsedDueDate = parseValidDueDate(body.dueDate);
    assertValidDateOrder(parsedStartDate ?? null, parsedDueDate ?? null);

    const now = new Date();
    const clientId = extractClientId(c);

    const updatedItem = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      // Level 3: Acquire sorted [sourceStatus, targetStatus] advisory locks BEFORE any table row locks when statusKey is supplied
      let lockedStatusSet: string[] | null = null;
      if (body.statusKey !== undefined) {
        const peekRows = await tx
          .select({ statusKey: databaseItems.statusKey })
          .from(databaseItems)
          .where(and(eq(databaseItems.id, itemId), eq(databaseItems.databaseId, databaseId), isNull(databaseItems.deletedAt)))
          .limit(1);

        const sourceStatus = peekRows[0]?.statusKey;
        const colKeys = sourceStatus
          ? [...new Set([sourceStatus, body.statusKey])].sort()
          : [body.statusKey];
        lockedStatusSet = colKeys;
        for (const colKey of colKeys) {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtextextended(${`kanban-col:${databaseId}:${colKey}`}, 0))`
          );
        }
      }

      const database = await requireAccessibleDatabase(tx, auth, databaseId, { forShare: true });

      // Level 8: Lock database_properties FOR SHARE before database_items FOR UPDATE to strictly preserve lock DAG
      if (body.statusKey !== undefined || body.priorityKey !== undefined || body.customValues !== undefined) {
        await tx
          .select({ id: databaseProperties.id })
          .from(databaseProperties)
          .where(eq(databaseProperties.databaseId, databaseId))
          .orderBy(asc(databaseProperties.id))
          .for('share');
      }

      // Level 9: Lock database_items row FOR UPDATE
      const lockedItemRows = await tx
        .select({
          id: databaseItems.id,
          pageId: databaseItems.pageId,
          statusKey: databaseItems.statusKey,
          priorityKey: databaseItems.priorityKey,
          assigneeId: databaseItems.assigneeId,
          startDate: databaseItems.startDate,
          dueDate: databaseItems.dueDate,
          rowVersion: databaseItems.rowVersion
        })
        .from(databaseItems)
        .where(and(eq(databaseItems.id, itemId), eq(databaseItems.databaseId, databaseId), isNull(databaseItems.deletedAt)))
        .orderBy(asc(databaseItems.id))
        .for('update')
        .limit(1);

      const lockedItem = lockedItemRows[0];
      if (!lockedItem) {
        throw new AppError({
          status: 404,
          title: 'Task Not Found',
          detail: 'Task item was not found.',
          errorCode: 'ITEM_NOT_FOUND'
        });
      }

      // Retry if statusKey moved concurrently before our sorted column advisory locks took effect
      if (lockedStatusSet !== null && !lockedStatusSet.includes(lockedItem.statusKey)) {
        throw new RetrySpaceLockError();
      }

      if (lockedItem.rowVersion !== body.rowVersion) {
        throw new AppError({
          status: 409,
          title: 'Version Conflict',
          detail: `Task was modified concurrently (expected v${body.rowVersion}, current v${lockedItem.rowVersion}).`,
          errorCode: 'VERSION_CONFLICT',
          meta: { currentRowVersion: lockedItem.rowVersion }
        });
      }

      // Enforce effective startDate <= dueDate against locked existing row BEFORE any rebalance or UPDATE
      const nextStartDate = body.startDate !== undefined ? (parsedStartDate ?? null) : lockedItem.startDate;
      const nextDueDate = body.dueDate !== undefined ? (parsedDueDate ?? null) : lockedItem.dueDate;
      assertValidDateOrder(nextStartDate, nextDueDate);

      // Fast pre-check of page lock status (re-verified under Level 10 FOR UPDATE below) so locked pages never trigger rebalance writes
      const peekPageRows = await tx
        .select({ id: pages.id, isLocked: pages.isLocked })
        .from(pages)
        .where(and(eq(pages.id, lockedItem.pageId), eq(pages.workspaceId, auth.workspaceId), isNull(pages.deletedAt)))
        .limit(1);

      if (!peekPageRows[0]) {
        throw new AppError({
          status: 404,
          title: 'Task Not Found',
          detail: 'Task item was not found.',
          errorCode: 'ITEM_NOT_FOUND'
        });
      }
      if (peekPageRows[0].isLocked) {
        throw new AppError({
          status: 403,
          title: 'Task Locked',
          detail: 'Unlock this task page before editing its properties.',
          errorCode: 'PAGE_LOCKED'
        });
      }

      await validateItemStatusAndPriority(tx, databaseId, body.statusKey, body.priorityKey, { lockForShare: false });
      await validateAssigneeInWorkspace(tx, auth.workspaceId, body.assigneeId);
      const preparedCustom = await validateAndPrepareCustomValues(tx, {
        workspaceId: auth.workspaceId,
        databaseId,
        customValues: body.customValues,
        lockForShare: false
      });

      // Compute & (if needed) rebalance target column positions at Level 9 STRICTLY BEFORE locking Level 10 pages FOR UPDATE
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
                eq(databaseItems.databaseId, databaseId),
                eq(databaseItems.statusKey, body.statusKey),
                isNull(databaseItems.deletedAt),
                isNull(pages.deletedAt),
                ne(databaseItems.id, itemId)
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
                    eq(databaseItems.databaseId, databaseId),
                    eq(databaseItems.statusKey, body.statusKey!),
                    isNull(databaseItems.deletedAt),
                    isNull(pages.deletedAt),
                    ne(databaseItems.id, itemId)
                  )
                )
                .orderBy(sql`${databaseItems.position} COLLATE "C" ASC`, asc(databaseItems.id))
          });
        }
      }
      if (body.priorityKey !== undefined) itemPatch.priorityKey = body.priorityKey;
      if (body.assigneeId !== undefined) itemPatch.assigneeId = body.assigneeId;
      if (body.startDate !== undefined) itemPatch.startDate = parsedStartDate ?? null;
      if (body.dueDate !== undefined) itemPatch.dueDate = parsedDueDate ?? null;

      // Level 10: Lock backing page FOR UPDATE AFTER all Level 9 database_items locks/rebalance complete
      const lockedPageRows = await tx
        .select({ id: pages.id, title: pages.title, isLocked: pages.isLocked })
        .from(pages)
        .where(and(eq(pages.id, lockedItem.pageId), eq(pages.workspaceId, auth.workspaceId), isNull(pages.deletedAt)))
        .orderBy(asc(pages.id))
        .for('update')
        .limit(1);

      const lockedPage = lockedPageRows[0];
      if (!lockedPage) {
        throw new AppError({
          status: 404,
          title: 'Task Not Found',
          detail: 'Task item was not found.',
          errorCode: 'ITEM_NOT_FOUND'
        });
      }
      if (lockedPage.isLocked) {
        throw new AppError({
          status: 403,
          title: 'Task Locked',
          detail: 'Unlock this task page before editing its properties.',
          errorCode: 'PAGE_LOCKED'
        });
      }

      const current = {
        id: lockedItem.id,
        pageId: lockedItem.pageId,
        statusKey: lockedItem.statusKey,
        rowVersion: lockedItem.rowVersion,
        isLocked: lockedPage.isLocked
      };

      const beforeCustomValues =
        body.customValues !== undefined ? ((await loadCustomValuesForItems(tx, [itemId])).get(itemId) ?? {}) : null;

      await tx
        .update(databaseItems)
        .set(itemPatch)
        .where(
          and(
            eq(databaseItems.id, itemId),
            eq(databaseItems.databaseId, databaseId),
            eq(databaseItems.rowVersion, body.rowVersion),
            isNull(databaseItems.deletedAt)
          )
        );

      let updatedPageRowVersion: number | null = null;
      if (body.title !== undefined) {
        const updatedPage = await tx
          .update(pages)
          .set({
            title: body.title,
            rowVersion: sql`${pages.rowVersion} + 1`,
            updatedById: auth.userId,
            updatedAt: now
          })
          .where(eq(pages.id, current.pageId))
          .returning({ rowVersion: pages.rowVersion });
        updatedPageRowVersion = updatedPage[0]?.rowVersion ?? null;
      }

      await applyPreparedCustomValues(tx as unknown as AppDeps['db'], itemId, preparedCustom);
      const afterCustomValues =
        body.customValues !== undefined ? ((await loadCustomValuesForItems(tx, [itemId])).get(itemId) ?? {}) : null;

      const fields: string[] = [];
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      if (body.title !== undefined && body.title !== lockedPage.title) {
        fields.push('title');
        changes.title = { from: lockedPage.title, to: body.title };
      }
      if (body.statusKey !== undefined && body.statusKey !== lockedItem.statusKey) {
        fields.push('statusKey');
        changes.statusKey = { from: lockedItem.statusKey, to: body.statusKey };
      }
      if (body.priorityKey !== undefined && body.priorityKey !== lockedItem.priorityKey) {
        fields.push('priorityKey');
        changes.priorityKey = { from: lockedItem.priorityKey, to: body.priorityKey };
      }
      if (body.assigneeId !== undefined && body.assigneeId !== lockedItem.assigneeId) {
        fields.push('assigneeId');
        changes.assigneeId = { from: lockedItem.assigneeId, to: body.assigneeId };
      }
      if (body.startDate !== undefined) {
        const fromIso = toIsoString(lockedItem.startDate);
        const toIso = toIsoString(parsedStartDate ?? null);
        if (fromIso !== toIso) {
          fields.push('startDate');
          changes.startDate = { from: fromIso, to: toIso };
        }
      }
      if (body.dueDate !== undefined) {
        const fromIso = toIsoString(lockedItem.dueDate);
        const toIso = toIsoString(parsedDueDate ?? null);
        if (fromIso !== toIso) {
          fields.push('dueDate');
          changes.dueDate = { from: fromIso, to: toIso };
        }
      }
      if (body.customValues !== undefined && beforeCustomValues && afterCustomValues) {
        const customFrom: Record<string, unknown> = {};
        const customTo: Record<string, unknown> = {};
        for (const key of Object.keys(body.customValues)) {
          if (!jsonValuesEqual(beforeCustomValues[key], afterCustomValues[key])) {
            customFrom[key] = beforeCustomValues[key] ?? null;
            customTo[key] = afterCustomValues[key] ?? null;
          }
        }
        if (Object.keys(customTo).length > 0) {
          fields.push('customValues');
          changes.customValues = { from: customFrom, to: customTo };
        }
      }

      const effectiveTitle = body.title ?? lockedPage.title;
      if (fields.length > 0) {
        await insertActivityLogs(tx, [
          {
            workspaceId: auth.workspaceId,
            actorUserId: auth.userId,
            entityType: 'database_item',
            pageId: current.pageId,
            databaseId,
            itemId,
            action: 'task_updated',
            summary: `${auth.displayName} đã cập nhật công việc "${truncateText(effectiveTitle, 90)}"`,
            detailsJson: { fields, changes },
            createdAt: now
          }
        ]);
      }

      let createdNotifications: Awaited<ReturnType<typeof insertNotifications>> = [];
      if (
        body.assigneeId !== undefined &&
        body.assigneeId !== null &&
        body.assigneeId !== lockedItem.assigneeId &&
        body.assigneeId !== auth.userId
      ) {
        const assigneeCanAccess = await isUserSpaceAccessible(tx, {
          workspaceId: auth.workspaceId,
          spaceId: database.spaceId,
          userId: body.assigneeId
        });
        if (assigneeCanAccess) {
          createdNotifications = await insertNotifications(tx, [
            {
              workspaceId: auth.workspaceId,
              recipientUserId: body.assigneeId,
              actorUserId: auth.userId,
              type: 'task_assigned',
              title: `${auth.displayName} đã giao công việc "${truncateText(effectiveTitle, 180)}" cho bạn`,
              body: `Trong ${truncateText(database.name, 80)}`,
              pageId: current.pageId,
              databaseId,
              itemId,
              dedupeKey: `task_assigned:${itemId}:v${lockedItem.rowVersion + 1}:${body.assigneeId}`,
              createdAt: now
            }
          ]);
        }
      }

      const summary = await loadFormattedItemSummary(tx, databaseId, itemId);

      return {
        item: summary!,
        spaceId: database.spaceId,
        pageId: current.pageId,
        updatedPageRowVersion,
        createdNotifications
      };
    });

    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, updatedItem.spaceId);
    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'item:upserted',
        workspaceId: auth.workspaceId,
        databaseId,
        itemId,
        actorId: auth.userId,
        source: 'user',
        clientId
      },
      scope
    );
    if (updatedItem.updatedPageRowVersion !== null) {
      deps.realtime.broadcastPage(
        updatedItem.pageId,
        {
          type: 'page:updated',
          workspaceId: auth.workspaceId,
          pageId: updatedItem.pageId,
          rowVersion: updatedItem.updatedPageRowVersion,
          actorId: auth.userId,
          source: 'user',
          clientId
        },
        scope
      );
    }
    broadcastNotifications(deps.realtime, updatedItem.createdNotifications);

    return c.json({ item: updatedItem.item });
  });

  // DELETE /api/v1/databases/:databaseId/items/:itemId (Atomic Lock-Checked Soft Delete)
  router.delete('/databases/:databaseId/items/:itemId', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const databaseId = assertUuid(c.req.param('databaseId'), 'databaseId');
    const itemId = assertUuid(c.req.param('itemId'), 'itemId');

    const now = new Date();
    const deleted = await runDbTransactionWithSpaceRetry(deps.db, async (tx) => {
      const database = await requireAccessibleDatabase(tx, auth, databaseId, { forShare: true });

      const lockedItemRows = await tx
        .select({ id: databaseItems.id, pageId: databaseItems.pageId })
        .from(databaseItems)
        .where(and(eq(databaseItems.id, itemId), eq(databaseItems.databaseId, databaseId), isNull(databaseItems.deletedAt)))
        .orderBy(asc(databaseItems.id))
        .for('update')
        .limit(1);

      const lockedItem = lockedItemRows[0];
      if (!lockedItem) {
        throw new AppError({
          status: 404,
          title: 'Task Not Found',
          detail: 'Task item does not exist.',
          errorCode: 'ITEM_NOT_FOUND'
        });
      }

      const lockedPageRows = await tx
        .select({ id: pages.id, title: pages.title, isLocked: pages.isLocked })
        .from(pages)
        .where(and(eq(pages.id, lockedItem.pageId), eq(pages.workspaceId, auth.workspaceId), isNull(pages.deletedAt)))
        .orderBy(asc(pages.id))
        .for('update')
        .limit(1);

      const lockedPage = lockedPageRows[0];
      if (!lockedPage) {
        throw new AppError({
          status: 404,
          title: 'Task Not Found',
          detail: 'Task item does not exist.',
          errorCode: 'ITEM_NOT_FOUND'
        });
      }

      const existing = { id: lockedItem.id, pageId: lockedItem.pageId, isLocked: lockedPage.isLocked };
      if (existing.isLocked) {
        throw new AppError({
          status: 403,
          title: 'Task Locked',
          detail: 'Unlock this task before deleting it.',
          errorCode: 'PAGE_LOCKED'
        });
      }

      await tx.update(databaseItems).set({ deletedAt: now, updatedAt: now }).where(eq(databaseItems.id, itemId));
      await tx
        .update(pages)
        .set({ deletedAt: now, updatedById: auth.userId, updatedAt: now })
        .where(eq(pages.id, existing.pageId));

      await insertActivityLogs(tx, [
        {
          workspaceId: auth.workspaceId,
          actorUserId: auth.userId,
          entityType: 'database_item',
          pageId: existing.pageId,
          databaseId,
          itemId,
          action: 'task_deleted',
          summary: `${auth.displayName} đã xóa công việc "${truncateText(lockedPage.title, 90)}"`,
          detailsJson: { title: lockedPage.title },
          createdAt: now
        }
      ]);

      return { spaceId: database.spaceId, pageId: existing.pageId };
    });

    const clientId = extractClientId(c);
    deps.realtime.evictSpaceUnauthorized?.(deleted.spaceId, [], [deleted.pageId]);
    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, deleted.spaceId);
    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'item:deleted',
        workspaceId: auth.workspaceId,
        databaseId,
        itemId,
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
        spaceId: deleted.spaceId
      },
      scope
    );

    return c.json({ ok: true, id: itemId });
  });

  // POST /api/v1/items/:itemId/move (Transactional Kanban Drag & Drop — O(1) Fractional Indexing + DAG Lock Order)
  router.post('/items/:itemId/move', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = getAuth(c);
    const itemId = assertUuid(c.req.param('itemId'), 'itemId');
    const body = await parseJsonBody(c, MoveDatabaseItemSchema);

    const initialRows = await deps.db
      .select({
        databaseId: databaseItems.databaseId,
        statusKey: databaseItems.statusKey,
        spaceId: taskDatabases.spaceId,
        isPrivate: spaces.isPrivate,
        memberUserId: spaceMembers.userId
      })
      .from(databaseItems)
      .innerJoin(taskDatabases, eq(taskDatabases.id, databaseItems.databaseId))
      .innerJoin(pages, eq(pages.id, databaseItems.pageId))
      .innerJoin(spaces, eq(spaces.id, taskDatabases.spaceId))
      .leftJoin(spaceMembers, and(eq(spaceMembers.spaceId, spaces.id), eq(spaceMembers.userId, auth.userId)))
      .where(
        and(
          eq(databaseItems.id, itemId),
          eq(taskDatabases.workspaceId, auth.workspaceId),
          isNull(databaseItems.deletedAt),
          isNull(taskDatabases.deletedAt),
          isNull(pages.deletedAt)
        )
      )
      .limit(1);

    const initial = initialRows[0];
    if (!initial) {
      throw new AppError({
        status: 404,
        title: 'Task Not Found',
        detail: 'Task item was not found.',
        errorCode: 'ITEM_NOT_FOUND'
      });
    }
    if (!canAccessSpace(initial.isPrivate, auth.role, Boolean(initial.memberUserId))) {
      throw new AppError({
        status: 403,
        title: 'Private Space Access Denied',
        detail: 'You do not have access to this private space.',
        errorCode: 'SPACE_FORBIDDEN'
      });
    }

    let expectedSourceStatus = initial.statusKey;
    let finalMoveResult: {
      databaseId: string;
      spaceId: string;
      moved: NonNullable<Awaited<ReturnType<typeof loadFormattedItemSummary>>>;
    } | null = null;

    for (let attempt = 0; attempt < 5; attempt++) {
      let txOutcome:
        | { retry: true; nextStatusKey: string }
        | {
            retry: false;
            databaseId: string;
            spaceId: string;
            moved: NonNullable<Awaited<ReturnType<typeof loadFormattedItemSummary>>>;
          };
      try {
        txOutcome = await deps.db.transaction(async (tx) => {
          // Level 3: Sorted kanban-col advisory locks BEFORE any table row locks
          const lockKeys = [...new Set([expectedSourceStatus, body.statusKey])].sort();
          for (const colStatus of lockKeys) {
            const colLockKey = `kanban-col:${initial.databaseId}:${colStatus}`;
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${colLockKey}, 0))`);
          }

          // Levels 6-7: Lock spaces FOR SHARE -> task_databases FOR SHARE + verify space access
          const database = await requireAccessibleDatabase(tx, auth, initial.databaseId, { forShare: true });

        // Level 8: Lock status property row FOR SHARE before database_items FOR UPDATE
        await tx
          .select({ id: databaseProperties.id })
          .from(databaseProperties)
          .where(and(eq(databaseProperties.databaseId, initial.databaseId), eq(databaseProperties.key, 'status')))
          .orderBy(asc(databaseProperties.id))
          .for('share');

        // Levels 9-10: Lock database_items ORDER BY id ASC FOR UPDATE -> pages ORDER BY id ASC FOR UPDATE
        const foundItems = await tx
          .select({
            id: databaseItems.id,
            databaseId: databaseItems.databaseId,
            pageId: databaseItems.pageId,
            statusKey: databaseItems.statusKey,
            rowVersion: databaseItems.rowVersion
          })
          .from(databaseItems)
          .where(
            and(
              eq(databaseItems.id, itemId),
              eq(databaseItems.databaseId, initial.databaseId),
              isNull(databaseItems.deletedAt)
            )
          )
          .orderBy(asc(databaseItems.id))
          .for('update')
          .limit(1);

        const foundItem = foundItems[0];
        if (!foundItem) {
          throw new AppError({
            status: 404,
            title: 'Task Not Found',
            detail: 'Task item was not found.',
            errorCode: 'ITEM_NOT_FOUND'
          });
        }

        const foundPages = await tx
          .select({ id: pages.id, title: pages.title, isLocked: pages.isLocked })
          .from(pages)
          .where(and(eq(pages.id, foundItem.pageId), eq(pages.workspaceId, auth.workspaceId), isNull(pages.deletedAt)))
          .orderBy(asc(pages.id))
          .for('update')
          .limit(1);

        const foundPage = foundPages[0];
        if (!foundPage) {
          throw new AppError({
            status: 404,
            title: 'Task Not Found',
            detail: 'Task item was not found.',
            errorCode: 'ITEM_NOT_FOUND'
          });
        }

        const current = {
          id: foundItem.id,
          databaseId: foundItem.databaseId,
          statusKey: foundItem.statusKey,
          isLocked: foundPage.isLocked,
          rowVersion: foundItem.rowVersion
        };

        if (current.isLocked) {
          throw new AppError({
            status: 403,
            title: 'Task Locked',
            detail: 'Cannot move a locked task.',
            errorCode: 'PAGE_LOCKED'
          });
        }
        if (body.rowVersion !== undefined && current.rowVersion !== body.rowVersion) {
          throw new AppError({
            status: 409,
            title: 'Version Conflict',
            detail: `Task was modified concurrently (expected v${body.rowVersion}, current v${current.rowVersion}).`,
            errorCode: 'VERSION_CONFLICT',
            meta: { currentRowVersion: current.rowVersion }
          });
        }

        if (current.statusKey !== expectedSourceStatus) {
          return { retry: true as const, nextStatusKey: current.statusKey };
        }

        await validateItemStatusAndPriority(tx, current.databaseId, body.statusKey, undefined, { lockForShare: false });

        if (
          body.beforeItemId === itemId ||
          body.afterItemId === itemId ||
          (body.beforeItemId && body.afterItemId && body.beforeItemId === body.afterItemId)
        ) {
          throw new AppError({
            status: 400,
            title: 'Invalid Move Bounds',
            detail: 'beforeItemId and afterItemId must reference distinct neighbor items.',
            errorCode: 'INVALID_MOVE_BOUNDS'
          });
        }

        let lowerPos: string | null = null;
        let upperPos: string | null = null;

        if (body.beforeItemId) {
          const before = await tx
            .select({ position: databaseItems.position })
            .from(databaseItems)
            .innerJoin(pages, eq(pages.id, databaseItems.pageId))
            .where(
              and(
                eq(databaseItems.id, body.beforeItemId),
                eq(databaseItems.databaseId, current.databaseId),
                eq(databaseItems.statusKey, body.statusKey),
                isNull(databaseItems.deletedAt),
                isNull(pages.deletedAt)
              )
            )
            .limit(1);
          if (!before[0]) {
            throw new AppError({
              status: 404,
              title: 'Neighbor Not Found',
              detail: 'beforeItemId not found in target status column.',
              errorCode: 'NEIGHBOR_NOT_FOUND'
            });
          }
          lowerPos = before[0].position;
        }

        if (body.afterItemId) {
          const after = await tx
            .select({ position: databaseItems.position })
            .from(databaseItems)
            .innerJoin(pages, eq(pages.id, databaseItems.pageId))
            .where(
              and(
                eq(databaseItems.id, body.afterItemId),
                eq(databaseItems.databaseId, current.databaseId),
                eq(databaseItems.statusKey, body.statusKey),
                isNull(databaseItems.deletedAt),
                isNull(pages.deletedAt)
              )
            )
            .limit(1);
          if (!after[0]) {
            throw new AppError({
              status: 404,
              title: 'Neighbor Not Found',
              detail: 'afterItemId not found in target status column.',
              errorCode: 'NEIGHBOR_NOT_FOUND'
            });
          }
          upperPos = after[0].position;
        }

        if (lowerPos !== null && upperPos !== null) {
          if (compareFractionalKeys(lowerPos, upperPos) >= 0) {
            throw new AppError({
              status: 400,
              title: 'Invalid Move Bounds',
              detail: 'beforeItemId position must precede afterItemId position.',
              errorCode: 'INVALID_MOVE_BOUNDS'
            });
          }
          const immediateNext = await tx
            .select({ position: databaseItems.position })
            .from(databaseItems)
            .innerJoin(pages, eq(pages.id, databaseItems.pageId))
            .where(
              and(
                eq(databaseItems.databaseId, current.databaseId),
                eq(databaseItems.statusKey, body.statusKey),
                isNull(databaseItems.deletedAt),
                isNull(pages.deletedAt),
                ne(databaseItems.id, itemId),
                sql`${databaseItems.position} COLLATE "C" > ${lowerPos}`
              )
            )
            .orderBy(sql`${databaseItems.position} COLLATE "C" ASC`)
            .limit(1);
          const nextPos = immediateNext[0]?.position ?? null;
          if (nextPos !== null && compareFractionalKeys(nextPos, upperPos) < 0) {
            upperPos = nextPos;
          }
        } else if (lowerPos !== null && upperPos === null) {
          const nextRow = await tx
            .select({ position: databaseItems.position })
            .from(databaseItems)
            .innerJoin(pages, eq(pages.id, databaseItems.pageId))
            .where(
              and(
                eq(databaseItems.databaseId, current.databaseId),
                eq(databaseItems.statusKey, body.statusKey),
                isNull(databaseItems.deletedAt),
                isNull(pages.deletedAt),
                ne(databaseItems.id, itemId),
                sql`${databaseItems.position} COLLATE "C" > ${lowerPos}`
              )
            )
            .orderBy(sql`${databaseItems.position} COLLATE "C" ASC`)
            .limit(1);
          upperPos = nextRow[0]?.position ?? null;
        } else if (lowerPos === null && upperPos !== null) {
          const prevRow = await tx
            .select({ position: databaseItems.position })
            .from(databaseItems)
            .innerJoin(pages, eq(pages.id, databaseItems.pageId))
            .where(
              and(
                eq(databaseItems.databaseId, current.databaseId),
                eq(databaseItems.statusKey, body.statusKey),
                isNull(databaseItems.deletedAt),
                isNull(pages.deletedAt),
                ne(databaseItems.id, itemId),
                sql`${databaseItems.position} COLLATE "C" < ${upperPos}`
              )
            )
            .orderBy(sql`${databaseItems.position} COLLATE "C" DESC`)
            .limit(1);
          lowerPos = prevRow[0]?.position ?? null;
        } else if (lowerPos === null && upperPos === null) {
          const tail = await tx
            .select({ position: databaseItems.position })
            .from(databaseItems)
            .innerJoin(pages, eq(pages.id, databaseItems.pageId))
            .where(
              and(
                eq(databaseItems.databaseId, current.databaseId),
                eq(databaseItems.statusKey, body.statusKey),
                isNull(databaseItems.deletedAt),
                isNull(pages.deletedAt),
                ne(databaseItems.id, itemId)
              )
            )
            .orderBy(sql`${databaseItems.position} COLLATE "C" DESC`)
            .limit(1);
          lowerPos = tail[0]?.position ?? null;
        }

        let nextPosition: string;
        try {
          nextPosition = await generateBetweenPositionWithRebalance({
            tx,
            table: 'database_items',
            lowerPos,
            upperPos,
            beforeId: body.beforeItemId ?? null,
            afterId: body.afterItemId ?? null,
            loadOrderedSiblings: () =>
              tx
                .select({ id: databaseItems.id })
                .from(databaseItems)
                .innerJoin(pages, eq(pages.id, databaseItems.pageId))
                .where(
                  and(
                    eq(databaseItems.databaseId, current.databaseId),
                    eq(databaseItems.statusKey, body.statusKey),
                    isNull(databaseItems.deletedAt),
                    isNull(pages.deletedAt),
                    ne(databaseItems.id, itemId)
                  )
                )
                .orderBy(sql`${databaseItems.position} COLLATE "C" ASC`, asc(databaseItems.id))
          });
        } catch (err) {
          throw new AppError({
            status: 400,
            title: 'Invalid Move Bounds',
            detail: err instanceof Error ? err.message : 'Invalid neighbor positions for Kanban move.',
            errorCode: 'INVALID_MOVE_BOUNDS'
          });
        }

        await tx
          .update(databaseItems)
          .set({
            statusKey: body.statusKey,
            position: nextPosition,
            rowVersion: sql`${databaseItems.rowVersion} + 1`,
            updatedAt: new Date()
          })
          .where(and(eq(databaseItems.id, itemId), isNull(databaseItems.deletedAt)));

        if (foundItem.statusKey !== body.statusKey) {
          await insertActivityLogs(tx, [
            {
              workspaceId: auth.workspaceId,
              actorUserId: auth.userId,
              entityType: 'database_item',
              pageId: foundItem.pageId,
              databaseId: current.databaseId,
              itemId,
              action: 'task_moved',
              summary: `${auth.displayName} đã chuyển "${truncateText(foundPage.title, 80)}" sang ${body.statusKey}`,
              detailsJson: {
                fields: ['statusKey'],
                changes: { statusKey: { from: foundItem.statusKey, to: body.statusKey } }
              }
            }
          ]);
        }

        const summary = await loadFormattedItemSummary(tx, current.databaseId, itemId);
        return { retry: false as const, databaseId: current.databaseId, spaceId: database.spaceId, moved: summary! };
        });
      } catch (err) {
        if (err instanceof RetrySpaceLockError) {
          continue;
        }
        throw err;
      }

      if (txOutcome.retry) {
        expectedSourceStatus = txOutcome.nextStatusKey;
        continue;
      }

      finalMoveResult = { databaseId: txOutcome.databaseId, spaceId: txOutcome.spaceId, moved: txOutcome.moved };
      break;
    }

    if (!finalMoveResult) {
      throw new AppError({
        status: 409,
        title: 'Concurrent Modification',
        detail: 'Task changed concurrently during move. Please retry.',
        errorCode: 'CONCURRENT_MODIFICATION'
      });
    }

    const clientId = extractClientId(c);
    const result = finalMoveResult;
    const scope = await resolveSpaceBroadcastScope(deps.db, auth.workspaceId, result.spaceId);
    deps.realtime.broadcastWorkspace(
      auth.workspaceId,
      {
        type: 'kanban:item_moved',
        workspaceId: auth.workspaceId,
        databaseId: result.databaseId,
        itemId: result.moved.id,
        statusKey: result.moved.statusKey,
        position: result.moved.position,
        actorId: auth.userId,
        source: 'user',
        clientId
      },
      scope
    );

    return c.json({ item: result.moved });
  });

  // GET /api/v1/databases/:databaseId/items/:itemId/activity?limit=50&offset=0
  router.get('/databases/:databaseId/items/:itemId/activity', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const databaseId = assertUuid(c.req.param('databaseId'), 'databaseId');
    const itemId = assertUuid(c.req.param('itemId'), 'itemId');
    const query = parseQueryWithSchema(c, ListActivityQuerySchema);

    await requireAccessibleDatabase(deps.db, auth, databaseId);

    const itemRows = await deps.db
      .select({ id: databaseItems.id, pageId: databaseItems.pageId })
      .from(databaseItems)
      .innerJoin(pages, eq(pages.id, databaseItems.pageId))
      .where(
        and(
          eq(databaseItems.id, itemId),
          eq(databaseItems.databaseId, databaseId),
          isNull(databaseItems.deletedAt),
          isNull(pages.deletedAt)
        )
      )
      .limit(1);

    const item = itemRows[0];
    if (!item) {
      throw new AppError({
        status: 404,
        title: 'Task Not Found',
        detail: 'Task item was not found.',
        errorCode: 'ITEM_NOT_FOUND'
      });
    }

    const whereCond = and(
      eq(activityLogs.workspaceId, auth.workspaceId),
      or(eq(activityLogs.itemId, itemId), eq(activityLogs.pageId, item.pageId))!
    )!;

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

  return router;
}
