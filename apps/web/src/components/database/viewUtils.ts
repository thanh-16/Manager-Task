import {
  DatabaseColumnCalculationSchema,
  addDaysDateOnly,
  canonicalJsonStringify,
  getIsoWeekBoundsDateOnly,
  getTodayDateOnlyUtc7,
  type CreateDatabaseItemRequest,
  type DatabaseColumnCalculation,
  type DatabasePropertyType,
  type DatabaseViewConfig,
  type DatabaseViewFilter,
  type DatabaseViewSort,
  type DatabaseViewType,
  type UpdateDatabaseItemRequest
} from '@teamdesk/shared';
import type {
  DatabaseItemSummaryDto,
  DatabasePropertyDto,
  DatabaseViewDto,
  MemberDto,
  SelectOptionDto
} from '../../lib/api';
import { getInitials } from '../Badge';

export type DatabaseViewFilterOperator = DatabaseViewFilter['operator'];

export const EMPTY_GROUP_KEY = '__empty__';
export const TABLE_COL_WIDTH_MIN = 60;
export const TABLE_COL_WIDTH_MAX = 1200;
export const MAX_VIEW_CONFIG_RECORD_ENTRIES = 60;
export const MAX_VISIBLE_PROPERTY_KEYS = 50;
export const MAX_VIEW_FILTER_RULES = 20;
const MAX_FILTER_SCALAR_STRING_LEN = 500;
const MAX_FILTER_ARRAY_ITEM_STRING_LEN = 100;
const MAX_FILTER_ARRAY_ITEMS = 50;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_PREFIX_REGEX = /^(?!0000)\d{4}-\d{2}-\d{2}(?:[T\s].*)?$/;
const SAFE_PROP_KEY_REGEX = /^[a-zA-Z][a-zA-Z0-9_]*$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_COLUMN_CALCULATIONS = new Set<string>(DatabaseColumnCalculationSchema.options);

export const ALL_VIEW_LAYOUTS: Array<{ type: DatabaseViewType; label: string; description: string }> = [
  { type: 'board', label: 'Kanban Board', description: 'Kéo thả công việc theo cột nhóm' },
  { type: 'table', label: 'Bảng chi tiết', description: 'Bảng dữ liệu chỉnh sửa trực tiếp, chọn hàng loạt & tính toán' },
  { type: 'list', label: 'Danh sách', description: 'Danh sách gọn gàng hỗ trợ gom nhóm' },
  { type: 'timeline', label: 'Timeline', description: 'Lộ trình thời gian theo ngày bắt đầu và hạn chót' },
  { type: 'calendar', label: 'Lịch', description: 'Xem công việc theo lịch tháng/tuần' },
  { type: 'gallery', label: 'Thư viện', description: 'Hiển thị công việc dạng lưới thẻ trực quan' }
];

export const CORE_PROPERTY_LABELS: Record<string, string> = {
  title: 'Tên công việc',
  status: 'Trạng thái',
  priority: 'Độ ưu tiên',
  assignee: 'Người phụ trách',
  start_date: 'Ngày bắt đầu',
  due_date: 'Hạn hoàn thành',
  created_at: 'Ngày tạo',
  updated_at: 'Cập nhật lúc'
};

const LEGACY_CORE_KEY_ALIASES: Record<string, string> = {
  statusKey: 'status',
  priorityKey: 'priority',
  assigneeId: 'assignee',
  startDate: 'start_date',
  dueDate: 'due_date',
  createdAt: 'created_at',
  updatedAt: 'updated_at'
};

export function normalizeCorePropertyKey(key: string): string {
  const trimmed = key.trim();
  return LEGACY_CORE_KEY_ALIASES[trimmed] ?? trimmed;
}

export function isSafePropertyKey(key: string): boolean {
  return (
    key.length >= 1 &&
    key.length <= 64 &&
    SAFE_PROP_KEY_REGEX.test(key) &&
    !FORBIDDEN_KEYS.has(key)
  );
}

export function clampColumnWidth(width: number): number {
  if (!Number.isFinite(width)) return 160;
  return Math.round(Math.max(TABLE_COL_WIDTH_MIN, Math.min(TABLE_COL_WIDTH_MAX, width)));
}

const DEFAULT_COLUMN_WIDTHS: Record<string, number> = {
  title: 240,
  status: 140,
  priority: 128,
  assignee: 168,
  start_date: 136,
  due_date: 136
};

export function getDefaultColumnWidth(colKey: string, propType?: DatabasePropertyType): number {
  if (DEFAULT_COLUMN_WIDTHS[colKey] !== undefined) return DEFAULT_COLUMN_WIDTHS[colKey]!;
  if (propType === 'number') return 120;
  if (propType === 'checkbox') return 108;
  if (propType === 'date') return 136;
  return 160;
}

export interface PropertyDescriptor {
  key: string;
  label: string;
  type: DatabasePropertyType | 'title' | 'datetime';
  isSystem: boolean;
  isCore: boolean;
  propertyId?: string;
  options?: SelectOptionDto[];
  property?: DatabasePropertyDto;
}

/**
 * Returns the toggleable properties allowed in `visiblePropertyKeys`
 * (everything valid on backend EXCEPT `'title'` which is always visible).
 */
export function getToggleableProperties(
  properties: DatabasePropertyDto[],
  statusOptions: SelectOptionDto[],
  priorityOptions: SelectOptionDto[]
): PropertyDescriptor[] {
  const propByKey = new Map(properties.map((p) => [p.key, p]));
  const result: PropertyDescriptor[] = [];
  const seen = new Set<string>();

  const coreOrder: Array<{
    key: string;
    label: string;
    type: DatabasePropertyType;
    alwaysAllowed?: boolean;
    options?: SelectOptionDto[];
  }> = [
    { key: 'status', label: CORE_PROPERTY_LABELS.status!, type: 'status', options: statusOptions },
    { key: 'priority', label: CORE_PROPERTY_LABELS.priority!, type: 'select', options: priorityOptions },
    { key: 'assignee', label: CORE_PROPERTY_LABELS.assignee!, type: 'person' },
    { key: 'start_date', label: CORE_PROPERTY_LABELS.start_date!, type: 'date', alwaysAllowed: true },
    { key: 'due_date', label: CORE_PROPERTY_LABELS.due_date!, type: 'date' }
  ];

  for (const core of coreOrder) {
    const dbProp = propByKey.get(core.key);
    seen.add(core.key);
    result.push({
      key: core.key,
      label: dbProp?.name || core.label,
      type: core.type,
      isSystem: true,
      isCore: true,
      propertyId: dbProp?.id,
      options:
        core.key === 'status'
          ? statusOptions
          : core.key === 'priority'
            ? priorityOptions
            : dbProp?.configJson?.options,
      property: dbProp
    });
  }

  for (const prop of properties) {
    if (prop.isSystem || seen.has(prop.key)) continue;
    seen.add(prop.key);
    result.push({
      key: prop.key,
      label: prop.name,
      type: prop.type,
      isSystem: false,
      isCore: false,
      propertyId: prop.id,
      options: prop.configJson?.options,
      property: prop
    });
  }

  return result;
}

/**
 * Resolves the ordered list of visible non-title property keys for rendering across
 * Table, Kanban, List, Timeline, and InlineDatabaseView.
 *
 * Rules:
 * - `visiblePropertyKeys` empty `[]` or undefined -> defaults to `defaultKeys` (or all toggleable properties).
 * - `visiblePropertyKeys: ['title']` -> explicit all-hidden sentinel -> returns `[]` (only Title rendered).
 * - Preserves exact configured order, removes duplicates, strips `'title'` and deleted/unknown keys.
 */
export function resolveVisiblePropertyKeys(
  rawKeys: string[] | null | undefined,
  properties: DatabasePropertyDto[],
  options?: { defaultKeys?: string[] }
): string[] {
  const customKeys = properties.filter((p) => !p.isSystem).map((p) => p.key);
  const validToggleableKeys: string[] = [
    'status',
    'priority',
    'assignee',
    'start_date',
    'due_date'
  ];
  for (const k of customKeys) {
    if (!validToggleableKeys.includes(k)) validToggleableKeys.push(k);
  }
  const validSet = new Set(validToggleableKeys);

  const list = Array.isArray(rawKeys) ? rawKeys : [];
  if (list.length === 0) {
    if (options?.defaultKeys) {
      return options.defaultKeys.filter((k) => validSet.has(k));
    }
    return validToggleableKeys;
  }

  const normalized = list.map(normalizeCorePropertyKey);
  const out: string[] = [];
  const seen = new Set<string>();
  let sawTitleSentinel = false;
  for (const key of normalized) {
    if (key === 'title') {
      sawTitleSentinel = true;
      continue;
    }
    if (validSet.has(key) && !seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }

  if (out.length === 0 && !sawTitleSentinel) {
    // All stored keys were stale/deleted -> fall back gracefully to default
    return options?.defaultKeys
      ? options.defaultKeys.filter((k) => validSet.has(k))
      : validToggleableKeys;
  }

  return out;
}

/**
 * Sanitizes a user-edited list of visible toggleable keys for API persistence.
 * If the user explicitly hides every toggleable property, persists `['title']`
 * (valid per backend whitelist `routes.ts:2629`, distinct from empty `[]` default).
 */
export function serializeVisiblePropertyKeys(
  visibleNonTitleKeys: string[],
  properties: DatabasePropertyDto[]
): string[] {
  const validSet = new Set<string>([
    ...properties.map((p) => p.key),
    'title',
    'status',
    'priority',
    'assignee',
    'start_date',
    'due_date'
  ]);

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const raw of visibleNonTitleKeys) {
    if (deduped.length >= MAX_VISIBLE_PROPERTY_KEYS) break;
    const k = normalizeCorePropertyKey(raw);
    if (k === 'title' || !validSet.has(k) || seen.has(k)) continue;
    seen.add(k);
    deduped.push(k);
  }
  if (deduped.length === 0) {
    return ['title'];
  }
  return deduped;
}

/**
 * All filterable & sortable properties (core + custom).
 */
export function getQueryProperties(
  properties: DatabasePropertyDto[],
  statusOptions: SelectOptionDto[],
  priorityOptions: SelectOptionDto[]
): PropertyDescriptor[] {
  const propByKey = new Map(properties.map((p) => [p.key, p]));
  const result: PropertyDescriptor[] = [
    { key: 'title', label: CORE_PROPERTY_LABELS.title!, type: 'title', isSystem: true, isCore: true },
    {
      key: 'status',
      label: propByKey.get('status')?.name || CORE_PROPERTY_LABELS.status!,
      type: 'status',
      isSystem: true,
      isCore: true,
      propertyId: propByKey.get('status')?.id,
      options: statusOptions,
      property: propByKey.get('status')
    },
    {
      key: 'priority',
      label: propByKey.get('priority')?.name || CORE_PROPERTY_LABELS.priority!,
      type: 'select',
      isSystem: true,
      isCore: true,
      propertyId: propByKey.get('priority')?.id,
      options: priorityOptions,
      property: propByKey.get('priority')
    },
    {
      key: 'assignee',
      label: propByKey.get('assignee')?.name || CORE_PROPERTY_LABELS.assignee!,
      type: 'person',
      isSystem: true,
      isCore: true,
      propertyId: propByKey.get('assignee')?.id,
      property: propByKey.get('assignee')
    },
    {
      key: 'start_date',
      label: CORE_PROPERTY_LABELS.start_date!,
      type: 'date',
      isSystem: true,
      isCore: true
    },
    {
      key: 'due_date',
      label: propByKey.get('due_date')?.name || CORE_PROPERTY_LABELS.due_date!,
      type: 'date',
      isSystem: true,
      isCore: true,
      propertyId: propByKey.get('due_date')?.id,
      property: propByKey.get('due_date')
    },
    {
      key: 'created_at',
      label: CORE_PROPERTY_LABELS.created_at!,
      type: 'datetime',
      isSystem: true,
      isCore: true
    },
    {
      key: 'updated_at',
      label: CORE_PROPERTY_LABELS.updated_at!,
      type: 'datetime',
      isSystem: true,
      isCore: true
    }
  ];

  const seen = new Set(result.map((r) => r.key));
  for (const prop of properties) {
    if (prop.isSystem || seen.has(prop.key)) continue;
    seen.add(prop.key);
    result.push({
      key: prop.key,
      label: prop.name,
      type: prop.type,
      isSystem: false,
      isCore: false,
      propertyId: prop.id,
      options: prop.configJson?.options,
      property: prop
    });
  }

  return result;
}

export const OPERATOR_LABELS: Record<DatabaseViewFilterOperator, string> = {
  eq: 'Bằng',
  neq: 'Khác',
  contains: 'Chứa',
  in: 'Thuộc danh sách',
  is_empty: 'Trống',
  is_not_empty: 'Không trống',
  gt: 'Lớn hơn / Sau',
  lt: 'Nhỏ hơn / Trước'
};

export function getOperatorsForPropertyType(
  type: PropertyDescriptor['type']
): DatabaseViewFilterOperator[] {
  switch (type) {
    case 'title':
    case 'text':
    case 'url':
      return ['contains', 'eq', 'neq', 'in', 'is_empty', 'is_not_empty', 'gt', 'lt'];
    case 'status':
    case 'select':
      return ['eq', 'neq', 'in', 'contains', 'is_empty', 'is_not_empty', 'gt', 'lt'];
    case 'person':
      return ['eq', 'neq', 'in', 'contains', 'is_empty', 'is_not_empty'];
    case 'date':
    case 'datetime':
      return ['eq', 'neq', 'gt', 'lt', 'in', 'is_empty', 'is_not_empty'];
    case 'number':
      return ['eq', 'neq', 'gt', 'lt', 'in', 'is_empty', 'is_not_empty'];
    case 'multi_select':
      return ['contains', 'in', 'eq', 'neq', 'is_empty', 'is_not_empty'];
    case 'checkbox':
      return ['eq', 'neq', 'in', 'is_empty', 'is_not_empty'];
    default:
      return ['eq', 'neq', 'contains', 'is_empty', 'is_not_empty'];
  }
}

export function getDefaultOperatorForPropertyType(
  type: PropertyDescriptor['type']
): DatabaseViewFilterOperator {
  if (type === 'title' || type === 'text' || type === 'url') return 'contains';
  if (type === 'multi_select') return 'contains';
  return 'eq';
}

export function getDefaultValueForFilter(
  prop: PropertyDescriptor,
  operator: DatabaseViewFilterOperator
): DatabaseViewFilter['value'] {
  if (operator === 'is_empty' || operator === 'is_not_empty') return undefined;
  if (operator === 'in') return [];
  if (prop.type === 'checkbox') return true;
  return '';
}

function sanitizeFilterString(raw: string, maxLen: number): string {
  return raw.replace(/\u0000/g, '').trim().slice(0, maxLen);
}

function isValidFilterDateValue(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > MAX_FILTER_SCALAR_STRING_LEN || trimmed.includes('\u0000')) {
    return false;
  }
  if (!ISO_DATE_PREFIX_REGEX.test(trimmed)) return false;
  const prefixMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (!prefixMatch) return false;
  const year = Number(prefixMatch[1]);
  const month = Number(prefixMatch[2]);
  const day = Number(prefixMatch[3]);
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const calendarCheck = new Date(0);
  calendarCheck.setUTCFullYear(year, month - 1, day);
  calendarCheck.setUTCHours(0, 0, 0, 0);
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    return false;
  }
  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) return false;
  const parsedDate = new Date(parsedMs);
  const utcYear = parsedDate.getUTCFullYear();
  return Number.isFinite(utcYear) && utcYear >= 1 && utcYear <= 9999;
}

/**
 * Validates and normalizes a single filter rule against the backend `viewQueryEngine.ts` strict rules.
 * Returns `null` if the rule is an incomplete draft or invalid so it is never sent to API.
 */
export function sanitizeSingleFilter(
  rule: DatabaseViewFilter,
  queryPropsMap: ReadonlyMap<string, PropertyDescriptor>
): DatabaseViewFilter | null {
  const key = normalizeCorePropertyKey(rule.propertyKey);
  if (!key || key === 'position') return null;
  const desc = queryPropsMap.get(key);
  if (!desc) return null;

  const allowedOps = getOperatorsForPropertyType(desc.type);
  if (!allowedOps.includes(rule.operator)) return null;

  if (rule.operator === 'is_empty' || rule.operator === 'is_not_empty') {
    return { propertyKey: key, operator: rule.operator };
  }

  const val = rule.value;

  if (rule.operator === 'in') {
    if (!Array.isArray(val) || val.length === 0) return null;
    if (desc.type === 'number') {
      const nums = val
        .map((v) =>
          typeof v === 'number'
            ? v
            : typeof v === 'string' && v.replace(/\u0000/g, '').trim() !== ''
              ? Number(v.replace(/\u0000/g, '').trim())
              : NaN
        )
        .filter((n) => Number.isFinite(n))
        .slice(0, MAX_FILTER_ARRAY_ITEMS);
      return nums.length > 0 ? { propertyKey: key, operator: 'in', value: nums } : null;
    }
    if (desc.type === 'checkbox') {
      const bools = val
        .filter((v): v is boolean => typeof v === 'boolean')
        .slice(0, MAX_FILTER_ARRAY_ITEMS);
      return bools.length > 0 ? { propertyKey: key, operator: 'in', value: bools } : null;
    }
    if (desc.type === 'person') {
      const ids = val
        .map((v) => (typeof v === 'string' ? sanitizeFilterString(v, MAX_FILTER_ARRAY_ITEM_STRING_LEN) : ''))
        .filter((s) => UUID_REGEX.test(s))
        .slice(0, MAX_FILTER_ARRAY_ITEMS);
      return ids.length > 0 ? { propertyKey: key, operator: 'in', value: ids } : null;
    }
    if (desc.type === 'date' || desc.type === 'datetime') {
      const dates = val
        .filter(isValidFilterDateValue)
        .map((s) => s.trim())
        .filter((s) => s.length <= MAX_FILTER_ARRAY_ITEM_STRING_LEN)
        .slice(0, MAX_FILTER_ARRAY_ITEMS);
      return dates.length > 0 ? { propertyKey: key, operator: 'in', value: dates } : null;
    }
    const strs = val
      .map((v) => (typeof v === 'string' ? sanitizeFilterString(v, MAX_FILTER_ARRAY_ITEM_STRING_LEN) : ''))
      .filter((s) => s.length > 0)
      .slice(0, MAX_FILTER_ARRAY_ITEMS);
    return strs.length > 0 ? { propertyKey: key, operator: 'in', value: strs } : null;
  }

  // Scalar operators (eq, neq, contains, gt, lt)
  if (desc.type === 'person') {
    if (rule.operator === 'contains') {
      if (typeof val === 'string') {
        const cleaned = sanitizeFilterString(val, MAX_FILTER_SCALAR_STRING_LEN);
        if (cleaned.length > 0) {
          return { propertyKey: key, operator: 'contains', value: cleaned };
        }
      }
      return null;
    }
    if (typeof val === 'string') {
      const cleaned = sanitizeFilterString(val, MAX_FILTER_SCALAR_STRING_LEN);
      if (UUID_REGEX.test(cleaned)) {
        return { propertyKey: key, operator: rule.operator, value: cleaned };
      }
    }
    return null;
  }

  if (desc.type === 'date' || desc.type === 'datetime') {
    if (isValidFilterDateValue(val)) {
      return { propertyKey: key, operator: rule.operator, value: val.trim() };
    }
    return null;
  }

  if (desc.type === 'number') {
    const num =
      typeof val === 'number'
        ? val
        : typeof val === 'string' && val.replace(/\u0000/g, '').trim() !== ''
          ? Number(val.replace(/\u0000/g, '').trim())
          : NaN;
    if (Number.isFinite(num)) {
      return { propertyKey: key, operator: rule.operator, value: num };
    }
    return null;
  }

  if (desc.type === 'checkbox') {
    if (typeof val === 'boolean') {
      return { propertyKey: key, operator: rule.operator, value: val };
    }
    return null;
  }

  if (desc.type === 'multi_select') {
    if (Array.isArray(val)) {
      const strs = val
        .map((v) => (typeof v === 'string' ? sanitizeFilterString(v, MAX_FILTER_ARRAY_ITEM_STRING_LEN) : ''))
        .filter((s) => s.length > 0)
        .slice(0, MAX_FILTER_ARRAY_ITEMS);
      return strs.length > 0 ? { propertyKey: key, operator: rule.operator, value: strs } : null;
    }
    if (typeof val === 'string') {
      const cleaned = sanitizeFilterString(val, MAX_FILTER_SCALAR_STRING_LEN);
      if (cleaned.length > 0) {
        return { propertyKey: key, operator: rule.operator, value: cleaned };
      }
    }
    return null;
  }

  if (typeof val === 'string') {
    const cleaned = sanitizeFilterString(val, MAX_FILTER_SCALAR_STRING_LEN);
    if (cleaned.length > 0) {
      return { propertyKey: key, operator: rule.operator, value: cleaned };
    }
  }

  return null;
}

export function sanitizeCompleteFilters(
  draftFilters: DatabaseViewFilter[],
  properties: DatabasePropertyDto[],
  statusOptions: SelectOptionDto[],
  priorityOptions: SelectOptionDto[]
): DatabaseViewFilter[] {
  const queryProps = getQueryProperties(properties, statusOptions, priorityOptions);
  const propMap = new Map(queryProps.map((p) => [p.key, p]));
  const out: DatabaseViewFilter[] = [];
  for (const rule of draftFilters) {
    if (out.length >= MAX_VIEW_FILTER_RULES) break;
    const clean = sanitizeSingleFilter(rule, propMap);
    if (clean) out.push(clean);
  }
  return out;
}

export function sanitizeSorts(
  sorts: DatabaseViewSort[],
  properties: DatabasePropertyDto[],
  statusOptions: SelectOptionDto[],
  priorityOptions: SelectOptionDto[]
): DatabaseViewSort[] {
  const queryProps = getQueryProperties(properties, statusOptions, priorityOptions);
  const validKeys = new Set(queryProps.map((p) => p.key));
  const out: DatabaseViewSort[] = [];
  const seen = new Set<string>();
  for (const s of sorts) {
    if (out.length >= 10) break;
    const key = normalizeCorePropertyKey(s.propertyKey);
    if (!validKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({ propertyKey: key, direction: s.direction === 'desc' ? 'desc' : 'asc' });
  }
  return out;
}

// ---- Quick Date Presets (UTC+7) ----

export type QuickDatePreset = 'today' | 'overdue' | 'this_week';

export function buildDatePresetRules(preset: QuickDatePreset, now: Date = new Date()): DatabaseViewFilter[] {
  const today = getTodayDateOnlyUtc7(now);
  if (preset === 'today') {
    return [{ propertyKey: 'due_date', operator: 'eq', value: today }];
  }
  if (preset === 'overdue') {
    return [{ propertyKey: 'due_date', operator: 'lt', value: today }];
  }
  const { weekStart, weekEnd } = getIsoWeekBoundsDateOnly(today);
  return [
    { propertyKey: 'due_date', operator: 'gt', value: addDaysDateOnly(weekStart, -1) },
    { propertyKey: 'due_date', operator: 'lt', value: addDaysDateOnly(weekEnd, 1) }
  ];
}

function sameFilterRule(a: DatabaseViewFilter, b: DatabaseViewFilter): boolean {
  return (
    normalizeCorePropertyKey(a.propertyKey) === normalizeCorePropertyKey(b.propertyKey) &&
    a.operator === b.operator &&
    canonicalJsonStringify(a.value ?? null) === canonicalJsonStringify(b.value ?? null)
  );
}

export function isDatePresetActive(
  filters: DatabaseViewFilter[],
  preset: QuickDatePreset,
  now: Date = new Date()
): boolean {
  const targetRules = buildDatePresetRules(preset, now);
  return targetRules.every((tr) => filters.some((f) => sameFilterRule(f, tr)));
}

export function canApplyDatePreset(
  filters: DatabaseViewFilter[],
  preset: QuickDatePreset,
  now: Date = new Date()
): boolean {
  if (isDatePresetActive(filters, preset, now)) {
    return true;
  }
  const allPresetRules = [
    ...buildDatePresetRules('today', now),
    ...buildDatePresetRules('overdue', now),
    ...buildDatePresetRules('this_week', now)
  ];
  const stripped = filters.filter((f) => !allPresetRules.some((pr) => sameFilterRule(f, pr)));
  const nextRules = buildDatePresetRules(preset, now);
  return stripped.length + nextRules.length <= MAX_VIEW_FILTER_RULES;
}

export function toggleDatePresetFilter(
  filters: DatabaseViewFilter[],
  preset: QuickDatePreset,
  now: Date = new Date()
): DatabaseViewFilter[] {
  const allPresetRules = [
    ...buildDatePresetRules('today', now),
    ...buildDatePresetRules('overdue', now),
    ...buildDatePresetRules('this_week', now)
  ];
  const currentlyActive = isDatePresetActive(filters, preset, now);
  const stripped = filters.filter((f) => !allPresetRules.some((pr) => sameFilterRule(f, pr)));
  if (currentlyActive) {
    return stripped;
  }
  const nextRules = buildDatePresetRules(preset, now);
  if (stripped.length + nextRules.length > MAX_VIEW_FILTER_RULES) {
    return filters;
  }
  return [...stripped, ...nextRules];
}

// ---- View Config & Dirty State ----

export function sanitizeViewConfig(
  raw: DatabaseViewConfig | null | undefined,
  validPropertyKeys?: ReadonlySet<string>
): DatabaseViewConfig {
  const cfg = raw ?? {};
  const out: DatabaseViewConfig = {};

  if (cfg.columnWidths && typeof cfg.columnWidths === 'object' && !Array.isArray(cfg.columnWidths)) {
    const cleanedWidths: Record<string, number> = {};
    let widthCount = 0;
    for (const [k, v] of Object.entries(cfg.columnWidths)) {
      if (widthCount >= MAX_VIEW_CONFIG_RECORD_ENTRIES) break;
      if (!isSafePropertyKey(k)) continue;
      if (validPropertyKeys && !validPropertyKeys.has(k)) continue;
      if (typeof v === 'number' && Number.isFinite(v)) {
        cleanedWidths[k] = clampColumnWidth(v);
        widthCount += 1;
      }
    }
    if (widthCount > 0) {
      out.columnWidths = cleanedWidths;
    }
  }

  if (
    cfg.columnCalculations &&
    typeof cfg.columnCalculations === 'object' &&
    !Array.isArray(cfg.columnCalculations)
  ) {
    const cleanedCalcs: Record<string, DatabaseColumnCalculation> = {};
    let calcCount = 0;
    for (const [k, v] of Object.entries(cfg.columnCalculations)) {
      if (calcCount >= MAX_VIEW_CONFIG_RECORD_ENTRIES) break;
      if (!isSafePropertyKey(k)) continue;
      if (validPropertyKeys && !validPropertyKeys.has(k)) continue;
      if (typeof v === 'string' && VALID_COLUMN_CALCULATIONS.has(v) && v !== 'none') {
        cleanedCalcs[k] = v as DatabaseColumnCalculation;
        calcCount += 1;
      }
    }
    if (calcCount > 0) {
      out.columnCalculations = cleanedCalcs;
    }
  }

  if (Array.isArray(cfg.collapsedGroups)) {
    const deduped = Array.from(
      new Set(
        cfg.collapsedGroups
          .map((g) => (typeof g === 'string' ? g.trim() : ''))
          .filter((g) => g.length >= 1 && g.length <= 64)
      )
    )
      .sort()
      .slice(0, 100);
    if (deduped.length > 0) {
      out.collapsedGroups = deduped;
    }
  }

  if (cfg.hideEmptyGroups === true) {
    out.hideEmptyGroups = true;
  }

  // Preserve valid M3c configJson fields untouched
  if (cfg.calendarMode === 'month' || cfg.calendarMode === 'week') {
    out.calendarMode = cfg.calendarMode;
  }
  if (cfg.galleryCover === 'none' || cfg.galleryCover === 'content' || cfg.galleryCover === 'cover') {
    out.galleryCover = cfg.galleryCover;
  }
  if (typeof cfg.timelineShowTable === 'boolean') {
    out.timelineShowTable = cfg.timelineShowTable;
  }

  return out;
}

export interface LocalViewState {
  type: DatabaseViewType;
  groupByPropertyId: string | null;
  filtersJson: DatabaseViewFilter[];
  sortsJson: DatabaseViewSort[];
  visiblePropertyKeys: string[];
  configJson: DatabaseViewConfig;
}

export function normalizeViewSnapshot(
  state: LocalViewState,
  properties: DatabasePropertyDto[],
  statusOptions: SelectOptionDto[],
  priorityOptions: SelectOptionDto[]
): LocalViewState {
  const validConfigKeys = new Set<string>([
    'title',
    'status',
    'priority',
    'assignee',
    'start_date',
    'due_date',
    ...properties.map((p) => p.key)
  ]);

  const statusProp = properties.find((p) => p.isSystem && p.key === 'status') ?? null;
  // On Board views, null groupByPropertyId is semantically equivalent to the system status property
  const normalizedGroupBy =
    state.type === 'board' && state.groupByPropertyId === null && statusProp
      ? statusProp.id
      : state.groupByPropertyId ?? null;

  // Normalize visiblePropertyKeys to canonical resolved set (or ['title'] sentinel), capped at 50
  const resolvedVisible = resolveVisiblePropertyKeys(state.visiblePropertyKeys, properties);
  const normalizedVisible =
    resolvedVisible.length === 0 ? ['title'] : resolvedVisible.slice(0, MAX_VISIBLE_PROPERTY_KEYS);

  const normalizedConfig = sanitizeViewConfig(state.configJson, validConfigKeys);
  if (normalizedConfig.timelineShowTable === true) {
    delete normalizedConfig.timelineShowTable;
  }
  if (normalizedConfig.calendarMode === 'month') {
    delete normalizedConfig.calendarMode;
  }
  if (normalizedConfig.galleryCover === 'cover') {
    delete normalizedConfig.galleryCover;
  }

  return {
    type: state.type,
    groupByPropertyId: normalizedGroupBy,
    filtersJson: sanitizeCompleteFilters(state.filtersJson, properties, statusOptions, priorityOptions),
    sortsJson: sanitizeSorts(state.sortsJson, properties, statusOptions, priorityOptions),
    visiblePropertyKeys: normalizedVisible,
    configJson: normalizedConfig
  };
}

export function isViewStateDirty(
  local: LocalViewState,
  savedView: DatabaseViewDto | null | undefined,
  properties: DatabasePropertyDto[],
  statusOptions: SelectOptionDto[],
  priorityOptions: SelectOptionDto[]
): boolean {
  if (!savedView) return false;
  const savedSnapshot = normalizeViewSnapshot(
    {
      type: savedView.type,
      groupByPropertyId: savedView.groupByPropertyId ?? null,
      filtersJson: Array.isArray(savedView.filtersJson) ? savedView.filtersJson : [],
      sortsJson: Array.isArray(savedView.sortsJson) ? savedView.sortsJson : [],
      visiblePropertyKeys: Array.isArray(savedView.visiblePropertyKeys)
        ? savedView.visiblePropertyKeys
        : [],
      configJson: savedView.configJson ?? {}
    },
    properties,
    statusOptions,
    priorityOptions
  );
  const localSnapshot = normalizeViewSnapshot(local, properties, statusOptions, priorityOptions);
  return canonicalJsonStringify(localSnapshot) !== canonicalJsonStringify(savedSnapshot);
}

// ---- Dynamic Group By (F28) ----

export type GroupByKind = 'status' | 'priority' | 'assignee' | 'custom_select' | 'custom_person';

export interface GroupBucketDescriptor {
  key: string;
  label: string;
  color: SelectOptionDto['color'];
  isEmptyBucket: boolean;
  patchValue: string | null;
  avatarInitials?: string;
}

export interface ActiveGroupByDescriptor {
  propertyId: string | null;
  propertyKey: string;
  propertyName: string;
  kind: GroupByKind;
  buckets: GroupBucketDescriptor[];
  isSystemStatus: boolean;
}

export function getGroupableProperties(properties: DatabasePropertyDto[]): DatabasePropertyDto[] {
  return properties.filter(
    (p) => p.type === 'status' || p.type === 'select' || p.type === 'person'
  );
}

export function resolveActiveGroupBy(params: {
  viewType: DatabaseViewType;
  groupByPropertyId: string | null;
  properties: DatabasePropertyDto[];
  statusOptions: SelectOptionDto[];
  priorityOptions: SelectOptionDto[];
  members: MemberDto[];
  items: DatabaseItemSummaryDto[];
}): ActiveGroupByDescriptor | null {
  const { viewType, groupByPropertyId, properties, statusOptions, priorityOptions, members, items } = params;

  const groupable = getGroupableProperties(properties);
  const statusProp = properties.find((p) => p.isSystem && p.key === 'status') ?? null;
  let targetProp: DatabasePropertyDto | null = null;

  if (groupByPropertyId) {
    targetProp = groupable.find((p) => p.id === groupByPropertyId) ?? null;
  }

  // List view allows ungrouped (`null`); Board view always falls back to system status
  if (!targetProp) {
    if (viewType !== 'board') return null;
    targetProp = statusProp;
  }

  // Fallback synthetic status descriptor when mock omits system status property row
  if (!targetProp || (targetProp.isSystem && targetProp.key === 'status')) {
    return {
      propertyId: targetProp?.id ?? null,
      propertyKey: 'status',
      propertyName: targetProp?.name || 'Trạng thái',
      kind: 'status',
      isSystemStatus: true,
      buckets: statusOptions.map((o) => ({
        key: o.key,
        label: o.label,
        color: o.color,
        isEmptyBucket: false,
        patchValue: o.key
      }))
    };
  }

  if (targetProp.isSystem && targetProp.key === 'priority') {
    const knownKeys = new Set(priorityOptions.map((o) => o.key));
    const buckets: GroupBucketDescriptor[] = priorityOptions.map((o) => ({
      key: o.key,
      label: o.label,
      color: o.color,
      isEmptyBucket: false,
      patchValue: o.key
    }));
    const hasUnknown = items.some((it) => !it.priorityKey || !knownKeys.has(it.priorityKey));
    if (hasUnknown) {
      buckets.push({
        key: EMPTY_GROUP_KEY,
        label: 'Không có',
        color: 'slate',
        isEmptyBucket: true,
        patchValue: null
      });
    }
    return {
      propertyId: targetProp.id,
      propertyKey: 'priority',
      propertyName: targetProp.name || 'Độ ưu tiên',
      kind: 'priority',
      isSystemStatus: false,
      buckets
    };
  }

  if (targetProp.type === 'person') {
    const isSystemAssignee = targetProp.isSystem && targetProp.key === 'assignee';
    const memberMap = new Map(members.map((m) => [m.userId, m]));
    const buckets: GroupBucketDescriptor[] = members.map((m) => ({
      key: m.userId,
      label: m.displayName,
      color: 'blue',
      isEmptyBucket: false,
      patchValue: m.userId,
      avatarInitials: getInitials(m.displayName)
    }));
    const seen = new Set(members.map((m) => m.userId));

    // Synthesize buckets for any assigned/custom person ID not currently in `members`
    for (const item of items) {
      const uid = isSystemAssignee
        ? item.assigneeId
        : typeof item.customValues?.[targetProp.key] === 'string'
          ? (item.customValues[targetProp.key] as string)
          : null;
      if (uid && !seen.has(uid)) {
        seen.add(uid);
        const fallbackLabel =
          (isSystemAssignee && item.assignee?.displayName) ||
          memberMap.get(uid)?.displayName ||
          'Thành viên';
        buckets.push({
          key: uid,
          label: fallbackLabel,
          color: 'slate',
          isEmptyBucket: false,
          patchValue: uid,
          avatarInitials: getInitials(fallbackLabel)
        });
      }
    }

    buckets.push({
      key: EMPTY_GROUP_KEY,
      label: 'Chưa phân công',
      color: 'slate',
      isEmptyBucket: true,
      patchValue: null
    });

    return {
      propertyId: targetProp.id,
      propertyKey: targetProp.key,
      propertyName: targetProp.name || (isSystemAssignee ? 'Người phụ trách' : targetProp.key),
      kind: isSystemAssignee ? 'assignee' : 'custom_person',
      isSystemStatus: false,
      buckets
    };
  }

  // Custom select or custom status
  const opts = targetProp.configJson?.options ?? [];
  const buckets: GroupBucketDescriptor[] = opts.map((o) => ({
    key: o.key,
    label: o.label,
    color: o.color,
    isEmptyBucket: false,
    patchValue: o.key
  }));
  buckets.push({
    key: EMPTY_GROUP_KEY,
    label: 'Trống',
    color: 'slate',
    isEmptyBucket: true,
    patchValue: null
  });

  return {
    propertyId: targetProp.id,
    propertyKey: targetProp.key,
    propertyName: targetProp.name,
    kind: 'custom_select',
    isSystemStatus: false,
    buckets
  };
}

export function getItemGroupKey(
  item: DatabaseItemSummaryDto,
  groupBy: ActiveGroupByDescriptor
): string {
  const bucketKeySet = new Set(groupBy.buckets.map((b) => b.key));
  if (groupBy.kind === 'status') {
    if (bucketKeySet.has(item.statusKey)) return item.statusKey;
    return groupBy.buckets[0]?.key ?? item.statusKey;
  }
  if (groupBy.kind === 'priority') {
    if (item.priorityKey && bucketKeySet.has(item.priorityKey)) return item.priorityKey;
    return bucketKeySet.has(EMPTY_GROUP_KEY) ? EMPTY_GROUP_KEY : (groupBy.buckets[0]?.key ?? EMPTY_GROUP_KEY);
  }
  if (groupBy.kind === 'assignee') {
    if (item.assigneeId && bucketKeySet.has(item.assigneeId)) return item.assigneeId;
    return EMPTY_GROUP_KEY;
  }
  const raw = item.customValues?.[groupBy.propertyKey];
  if (typeof raw === 'string' && raw.trim() && bucketKeySet.has(raw.trim())) {
    return raw.trim();
  }
  return EMPTY_GROUP_KEY;
}

export function groupItemsByDescriptor(
  items: DatabaseItemSummaryDto[],
  groupBy: ActiveGroupByDescriptor
): Map<string, DatabaseItemSummaryDto[]> {
  const map = new Map<string, DatabaseItemSummaryDto[]>();
  for (const b of groupBy.buckets) {
    map.set(b.key, []);
  }
  for (const item of items) {
    const key = getItemGroupKey(item, groupBy);
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  }
  return map;
}

export function buildGroupPatchForDrop(
  item: DatabaseItemSummaryDto,
  groupBy: ActiveGroupByDescriptor,
  targetBucket: GroupBucketDescriptor
): UpdateDatabaseItemRequest | null {
  if (groupBy.kind === 'priority') {
    if (!targetBucket.patchValue) return null;
    return { rowVersion: item.rowVersion, priorityKey: targetBucket.patchValue };
  }
  if (groupBy.kind === 'assignee') {
    return { rowVersion: item.rowVersion, assigneeId: targetBucket.patchValue };
  }
  if (groupBy.kind === 'custom_select' || groupBy.kind === 'custom_person') {
    return {
      rowVersion: item.rowVersion,
      customValues: { [groupBy.propertyKey]: targetBucket.patchValue }
    };
  }
  return null;
}

export function buildQuickCreatePayloadForBucket(
  title: string,
  groupBy: ActiveGroupByDescriptor,
  bucket: GroupBucketDescriptor,
  defaultStatusKey: string,
  defaultPriorityKey: string
): CreateDatabaseItemRequest {
  if (groupBy.kind === 'status') {
    return { title, statusKey: bucket.key, priorityKey: defaultPriorityKey };
  }
  if (groupBy.kind === 'priority') {
    return {
      title,
      statusKey: defaultStatusKey,
      priorityKey: bucket.patchValue ?? defaultPriorityKey
    };
  }
  if (groupBy.kind === 'assignee') {
    return {
      title,
      statusKey: defaultStatusKey,
      priorityKey: defaultPriorityKey,
      assigneeId: bucket.patchValue
    };
  }
  return {
    title,
    statusKey: defaultStatusKey,
    priorityKey: defaultPriorityKey,
    ...(bucket.patchValue !== null ? { customValues: { [groupBy.propertyKey]: bucket.patchValue } } : {})
  };
}

// ---- Table Calculate Footer Engine (F29) ----

export type TableColumnCalcKind =
  | 'title'
  | 'status'
  | 'priority'
  | 'assignee'
  | 'date'
  | 'text'
  | 'number'
  | 'checkbox'
  | 'select'
  | 'multi_select'
  | 'person'
  | 'url';

const BASE_CALCULATIONS: DatabaseColumnCalculation[] = [
  'none',
  'count',
  'count_values',
  'count_empty',
  'percent_not_empty',
  'percent_empty'
];

const NUMBER_CALCULATIONS: DatabaseColumnCalculation[] = [
  ...BASE_CALCULATIONS,
  'sum',
  'avg',
  'min',
  'max'
];

export function getAvailableCalculationsForColumn(
  kind: TableColumnCalcKind
): DatabaseColumnCalculation[] {
  return kind === 'number' ? NUMBER_CALCULATIONS : BASE_CALCULATIONS;
}

export function getCalculationLabel(
  mode: DatabaseColumnCalculation,
  kind: TableColumnCalcKind
): string {
  if (kind === 'checkbox') {
    switch (mode) {
      case 'none':
        return 'Không tính';
      case 'count':
        return 'Đếm tất cả';
      case 'count_values':
        return 'Đã đánh dấu';
      case 'count_empty':
        return 'Chưa đánh dấu';
      case 'percent_not_empty':
        return '% đã đánh dấu';
      case 'percent_empty':
        return '% chưa đánh dấu';
      default:
        return 'Không tính';
    }
  }
  switch (mode) {
    case 'none':
      return 'Không tính';
    case 'count':
      return 'Đếm tất cả';
    case 'count_values':
      return 'Đếm có giá trị';
    case 'count_empty':
      return 'Đếm trống';
    case 'percent_not_empty':
      return '% có giá trị';
    case 'percent_empty':
      return '% trống';
    case 'sum':
      return 'Tổng';
    case 'avg':
      return 'Trung bình';
    case 'min':
      return 'Nhỏ nhất';
    case 'max':
      return 'Lớn nhất';
  }
}

export function getCalculationShortPrefix(
  mode: DatabaseColumnCalculation,
  kind: TableColumnCalcKind
): string {
  if (kind === 'checkbox') {
    if (mode === 'count_values') return 'Đã chọn';
    if (mode === 'count_empty') return 'Chưa chọn';
    if (mode === 'percent_not_empty') return 'Đã chọn';
    if (mode === 'percent_empty') return 'Chưa chọn';
  }
  switch (mode) {
    case 'count':
      return 'Đếm';
    case 'count_values':
      return 'Có giá trị';
    case 'count_empty':
      return 'Trống';
    case 'percent_not_empty':
      return 'Có giá trị';
    case 'percent_empty':
      return 'Trống';
    case 'sum':
      return 'Tổng';
    case 'avg':
      return 'TB';
    case 'min':
      return 'Min';
    case 'max':
      return 'Max';
    default:
      return '';
  }
}

function readColumnRawValue(item: DatabaseItemSummaryDto, colKey: string): unknown {
  switch (colKey) {
    case 'title':
      return item.title;
    case 'status':
      return item.statusKey;
    case 'priority':
      return item.priorityKey;
    case 'assignee':
      return item.assigneeId;
    case 'start_date':
      return item.startDate;
    case 'due_date':
      return item.dueDate;
    default:
      return item.customValues?.[colKey];
  }
}

function isColumnValueFilled(val: unknown, kind: TableColumnCalcKind): boolean {
  if (kind === 'checkbox') {
    return val === true;
  }
  if (kind === 'multi_select') {
    return Array.isArray(val) && val.length > 0;
  }
  if (kind === 'number') {
    if (typeof val === 'number') return Number.isFinite(val);
    if (typeof val === 'string' && val.trim() !== '') return Number.isFinite(Number(val));
    return false;
  }
  if (typeof val === 'string') {
    return val.trim().length > 0;
  }
  return val !== null && val !== undefined;
}

function formatCompactNumber(val: number): string {
  if (!Number.isFinite(val)) return '—';
  const rounded = Number(val.toFixed(2));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function formatPercent(val: number): string {
  if (!Number.isFinite(val)) return '0%';
  const rounded = Number(val.toFixed(1));
  return `${Object.is(rounded, -0) ? 0 : rounded}%`;
}

export interface ColumnCalculationResult {
  mode: DatabaseColumnCalculation;
  prefix: string;
  formattedValue: string;
  numericValue: number | null;
}

export function computeColumnCalculation(
  items: DatabaseItemSummaryDto[],
  colKey: string,
  kind: TableColumnCalcKind,
  mode: DatabaseColumnCalculation | undefined
): ColumnCalculationResult | null {
  if (!mode || mode === 'none') return null;

  const total = items.length;
  const prefix = getCalculationShortPrefix(mode, kind);

  if (mode === 'count') {
    return { mode, prefix, formattedValue: String(total), numericValue: total };
  }

  let filledCount = 0;
  const numbers: number[] = [];

  for (const item of items) {
    const raw = readColumnRawValue(item, colKey);
    if (isColumnValueFilled(raw, kind)) {
      filledCount += 1;
      if (kind === 'number') {
        const num = typeof raw === 'number' ? raw : Number(raw);
        if (Number.isFinite(num)) numbers.push(num);
      }
    }
  }

  const emptyCount = total - filledCount;

  if (mode === 'count_values') {
    return { mode, prefix, formattedValue: String(filledCount), numericValue: filledCount };
  }
  if (mode === 'count_empty') {
    return { mode, prefix, formattedValue: String(emptyCount), numericValue: emptyCount };
  }
  if (mode === 'percent_not_empty') {
    const pct = total === 0 ? 0 : (filledCount / total) * 100;
    return { mode, prefix, formattedValue: formatPercent(pct), numericValue: pct };
  }
  if (mode === 'percent_empty') {
    const pct = total === 0 ? 0 : (emptyCount / total) * 100;
    return { mode, prefix, formattedValue: formatPercent(pct), numericValue: pct };
  }

  // Numeric aggregations (sum, avg, min, max)
  if (numbers.length === 0) {
    if (mode === 'sum') {
      return { mode, prefix, formattedValue: '0', numericValue: 0 };
    }
    return { mode, prefix, formattedValue: '—', numericValue: null };
  }

  if (mode === 'sum') {
    let sum = 0;
    for (const n of numbers) sum += n;
    return {
      mode,
      prefix,
      formattedValue: formatCompactNumber(sum),
      numericValue: Number.isFinite(sum) ? sum : null
    };
  }
  if (mode === 'avg') {
    let sum = 0;
    for (const n of numbers) sum += n;
    const avg = sum / numbers.length;
    return {
      mode,
      prefix,
      formattedValue: formatCompactNumber(avg),
      numericValue: Number.isFinite(avg) ? avg : null
    };
  }
  if (mode === 'min') {
    let minVal = numbers[0]!;
    for (let i = 1; i < numbers.length; i++) {
      if (numbers[i]! < minVal) minVal = numbers[i]!;
    }
    return {
      mode,
      prefix,
      formattedValue: formatCompactNumber(minVal),
      numericValue: Number.isFinite(minVal) ? minVal : null
    };
  }
  if (mode === 'max') {
    let maxVal = numbers[0]!;
    for (let i = 1; i < numbers.length; i++) {
      if (numbers[i]! > maxVal) maxVal = numbers[i]!;
    }
    return {
      mode,
      prefix,
      formattedValue: formatCompactNumber(maxVal),
      numericValue: Number.isFinite(maxVal) ? maxVal : null
    };
  }

  return null;
}
