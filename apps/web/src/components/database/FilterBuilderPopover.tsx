import React from 'react';
import { Calendar, Filter, Plus, Trash2, X } from 'lucide-react';
import type { DatabaseViewFilter } from '@teamdesk/shared';
import type { DatabasePropertyDto, MemberDto, SelectOptionDto } from '../../lib/api';
import { AnchoredPopover } from '../PropertyPickers';
import {
  MAX_VIEW_FILTER_RULES,
  OPERATOR_LABELS,
  canApplyDatePreset,
  getDefaultOperatorForPropertyType,
  getDefaultValueForFilter,
  getOperatorsForPropertyType,
  getQueryProperties,
  isDatePresetActive,
  normalizeCorePropertyKey,
  toggleDatePresetFilter,
  type DatabaseViewFilterOperator,
  type PropertyDescriptor,
  type QuickDatePreset
} from './viewUtils';

export interface FilterBuilderPopoverProps {
  anchorEl: HTMLElement | null;
  filters: DatabaseViewFilter[];
  properties: DatabasePropertyDto[];
  statusOptions: SelectOptionDto[];
  priorityOptions: SelectOptionDto[];
  members: MemberDto[];
  onChangeFilters: (nextFilters: DatabaseViewFilter[]) => void;
  onClearFilters: () => void;
  onClose: () => void;
}

const DATE_PRESETS: Array<{ key: QuickDatePreset; label: string }> = [
  { key: 'today', label: 'Hôm nay' },
  { key: 'overdue', label: 'Quá hạn' },
  { key: 'this_week', label: 'Tuần này' }
];

function parseCommaListValue(
  raw: string,
  propType: PropertyDescriptor['type']
): string[] | number[] {
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (propType === 'number') {
    return parts
      .map((s) => {
        const n = Number(s);
        return Number.isFinite(n) ? (Object.is(n, -0) ? 0 : n) : NaN;
      })
      .filter(Number.isFinite);
  }
  return parts;
}

function CommaListFilterInput({
  index,
  propKey,
  propType,
  selectedList,
  onChangeValue
}: {
  index: number;
  propKey: string;
  propType: PropertyDescriptor['type'];
  selectedList: Array<string | number | boolean>;
  onChangeValue: (val: DatabaseViewFilter['value']) => void;
}) {
  const externalText = selectedList.map(String).join(', ');
  const identity = `${propKey}:${propType}`;
  const [rawDraft, setRawDraft] = React.useState(externalText);
  const isFocusedRef = React.useRef(false);
  const lastIdentityRef = React.useRef(identity);
  const lastEmittedCanonicalRef = React.useRef(externalText);
  const lastExternalTextRef = React.useRef(externalText);
  const hasPendingExternalSyncRef = React.useRef(false);

  React.useEffect(() => {
    if (identity !== lastIdentityRef.current) {
      lastIdentityRef.current = identity;
      lastEmittedCanonicalRef.current = externalText;
      lastExternalTextRef.current = externalText;
      hasPendingExternalSyncRef.current = false;
      setRawDraft(externalText);
      return;
    }
    if (externalText !== lastExternalTextRef.current) {
      lastExternalTextRef.current = externalText;
      if (externalText !== lastEmittedCanonicalRef.current) {
        if (!isFocusedRef.current) {
          lastEmittedCanonicalRef.current = externalText;
          hasPendingExternalSyncRef.current = false;
          setRawDraft(externalText);
        } else {
          hasPendingExternalSyncRef.current = true;
        }
      } else {
        hasPendingExternalSyncRef.current = false;
      }
    }
  }, [externalText, identity]);

  return (
    <input
      type="text"
      aria-label={`Danh sách giá trị lọc ${index + 1}`}
      placeholder={
        propType === 'number'
          ? 'VD: 1, 2, 5'
          : propType === 'date' || propType === 'datetime'
            ? 'YYYY-MM-DD, ...'
            : 'Nhập cách nhau bằng dấu phẩy'
      }
      value={rawDraft}
      onFocus={() => {
        isFocusedRef.current = true;
      }}
      onChange={(e) => {
        const nextRaw = e.target.value;
        hasPendingExternalSyncRef.current = false;
        setRawDraft(nextRaw);
        const parsed = parseCommaListValue(nextRaw, propType);
        lastEmittedCanonicalRef.current = parsed.map(String).join(', ');
        onChangeValue(parsed);
      }}
      onBlur={() => {
        isFocusedRef.current = false;
        if (hasPendingExternalSyncRef.current) {
          hasPendingExternalSyncRef.current = false;
          lastEmittedCanonicalRef.current = externalText;
          setRawDraft(externalText);
          return;
        }
        const canonical = parseCommaListValue(rawDraft, propType).map(String).join(', ');
        lastEmittedCanonicalRef.current = canonical;
        setRawDraft(canonical);
      }}
      className="min-w-[120px] flex-1 rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent"
    />
  );
}

function FilterValueInput({
  index,
  rule,
  prop,
  members,
  onChangeValue
}: {
  index: number;
  rule: DatabaseViewFilter;
  prop: PropertyDescriptor;
  members: MemberDto[];
  onChangeValue: (val: DatabaseViewFilter['value']) => void;
}) {
  if (rule.operator === 'is_empty' || rule.operator === 'is_not_empty') {
    return null;
  }

  // `in` operator: multi-value selection
  if (rule.operator === 'in') {
    const selectedList = Array.isArray(rule.value) ? rule.value : [];

    if (prop.type === 'status' || prop.type === 'select' || prop.type === 'multi_select') {
      const opts = prop.options ?? [];
      const selectedStrs = new Set(selectedList.map(String));
      return (
        <div
          className="flex flex-wrap gap-1 rounded-md border border-line bg-surface p-1.5"
          aria-label={`Chọn nhiều giá trị cho ${prop.label} (quy tắc ${index + 1})`}
        >
          {opts.length === 0 ? (
            <span className="text-[11px] text-muted">Không có tùy chọn</span>
          ) : (
            opts.map((opt) => {
              const active = selectedStrs.has(opt.key);
              return (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    const next = new Set(selectedStrs);
                    if (active) next.delete(opt.key);
                    else next.add(opt.key);
                    onChangeValue(Array.from(next));
                  }}
                  className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                    active
                      ? 'border-accent bg-accent-soft font-medium text-accent'
                      : 'border-line bg-bg text-ink hover:bg-surface-hover'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })
          )}
        </div>
      );
    }

    if (prop.type === 'person') {
      const selectedIds = new Set(selectedList.map(String));
      return (
        <div
          className="flex flex-wrap gap-1 rounded-md border border-line bg-surface p-1.5"
          aria-label={`Chọn nhiều thành viên cho ${prop.label} (quy tắc ${index + 1})`}
        >
          {members.length === 0 ? (
            <span className="text-[11px] text-muted">Không có thành viên</span>
          ) : (
            members.map((m) => {
              const active = selectedIds.has(m.userId);
              return (
                <button
                  key={m.userId}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    const next = new Set(selectedIds);
                    if (active) next.delete(m.userId);
                    else next.add(m.userId);
                    onChangeValue(Array.from(next));
                  }}
                  className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                    active
                      ? 'border-accent bg-accent-soft font-medium text-accent'
                      : 'border-line bg-bg text-ink hover:bg-surface-hover'
                  }`}
                >
                  {m.displayName}
                </button>
              );
            })
          )}
        </div>
      );
    }

    if (prop.type === 'checkbox') {
      const selectedBools = new Set(selectedList.filter((v): v is boolean => typeof v === 'boolean'));
      return (
        <div className="flex items-center gap-1.5">
          {[
            { val: true, label: 'Đã chọn' },
            { val: false, label: 'Chưa chọn' }
          ].map((opt) => {
            const active = selectedBools.has(opt.val);
            return (
              <button
                key={String(opt.val)}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  const next = new Set(selectedBools);
                  if (active) next.delete(opt.val);
                  else next.add(opt.val);
                  onChangeValue(Array.from(next));
                }}
                className={`rounded-md border px-2 py-1 text-[11px] transition-colors ${
                  active
                    ? 'border-accent bg-accent-soft font-medium text-accent'
                    : 'border-line bg-bg text-ink hover:bg-surface-hover'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      );
    }

    // Fallback comma-separated list for text / number / date / datetime `in`
    return (
      <CommaListFilterInput
        index={index}
        propKey={prop.key}
        propType={prop.type}
        selectedList={selectedList}
        onChangeValue={onChangeValue}
      />
    );
  }

  // Scalar operators
  if (prop.type === 'checkbox') {
    const boolVal = typeof rule.value === 'boolean' ? rule.value : true;
    return (
      <select
        aria-label={`Giá trị lọc ${index + 1}`}
        value={boolVal ? 'true' : 'false'}
        onChange={(e) => onChangeValue(e.target.value === 'true')}
        className="min-w-[110px] flex-1 rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent"
      >
        <option value="true">Đã chọn (Có)</option>
        <option value="false">Chưa chọn (Không)</option>
      </select>
    );
  }

  if (
    (prop.type === 'status' || prop.type === 'select' || prop.type === 'multi_select') &&
    (rule.operator === 'eq' || rule.operator === 'neq' || rule.operator === 'gt' || rule.operator === 'lt' || rule.operator === 'contains')
  ) {
    const opts = prop.options ?? [];
    if (opts.length > 0 && rule.operator !== 'contains') {
      const strVal = typeof rule.value === 'string' ? rule.value : '';
      return (
        <select
          aria-label={`Giá trị lọc ${index + 1}`}
          value={strVal}
          onChange={(e) => onChangeValue(e.target.value)}
          className="min-w-[120px] flex-1 rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent"
        >
          <option value="">Chọn giá trị...</option>
          {opts.map((opt) => (
            <option key={opt.key} value={opt.key}>
              {opt.label}
            </option>
          ))}
        </select>
      );
    }
    if (prop.type === 'multi_select' && opts.length > 0) {
      const strVal = typeof rule.value === 'string' ? rule.value : '';
      return (
        <select
          aria-label={`Giá trị lọc ${index + 1}`}
          value={strVal}
          onChange={(e) => onChangeValue(e.target.value)}
          className="min-w-[120px] flex-1 rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent"
        >
          <option value="">Chọn tùy chọn...</option>
          {opts.map((opt) => (
            <option key={opt.key} value={opt.key}>
              {opt.label}
            </option>
          ))}
        </select>
      );
    }
  }

  if (prop.type === 'person') {
    if (rule.operator === 'contains') {
      return (
        <input
          type="text"
          aria-label={`Giá trị lọc ${index + 1}`}
          placeholder="Tên hoặc email..."
          value={typeof rule.value === 'string' ? rule.value : ''}
          onChange={(e) => onChangeValue(e.target.value)}
          className="min-w-[120px] flex-1 rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent"
        />
      );
    }
    const strVal = typeof rule.value === 'string' ? rule.value : '';
    return (
      <select
        aria-label={`Giá trị lọc ${index + 1}`}
        value={strVal}
        onChange={(e) => onChangeValue(e.target.value)}
        className="min-w-[120px] flex-1 rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent"
      >
        <option value="">Chọn thành viên...</option>
        {members.map((m) => (
          <option key={m.userId} value={m.userId}>
            {m.displayName}
          </option>
        ))}
      </select>
    );
  }

  if (prop.type === 'date' || prop.type === 'datetime') {
    const strVal = typeof rule.value === 'string' ? rule.value : '';
    return (
      <input
        type="date"
        aria-label={`Giá trị lọc ${index + 1}`}
        value={strVal.slice(0, 10)}
        onChange={(e) => onChangeValue(e.target.value)}
        className="min-w-[130px] flex-1 rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent"
      />
    );
  }

  if (prop.type === 'number') {
    const numVal =
      typeof rule.value === 'number' && Number.isFinite(rule.value)
        ? String(rule.value)
        : typeof rule.value === 'string'
          ? rule.value
          : '';
    return (
      <input
        type="number"
        step="any"
        aria-label={`Giá trị lọc ${index + 1}`}
        placeholder="Nhập số..."
        value={numVal}
        onChange={(e) => {
          const raw = e.target.value;
          if (raw.trim() === '') {
            onChangeValue('');
          } else {
            const parsed = Number(raw);
            onChangeValue(Number.isFinite(parsed) ? parsed : raw);
          }
        }}
        className="min-w-[100px] flex-1 rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent tabular-nums"
      />
    );
  }

  return (
    <input
      type="text"
      aria-label={`Giá trị lọc ${index + 1}`}
      placeholder="Nhập giá trị..."
      value={typeof rule.value === 'string' ? rule.value : ''}
      onChange={(e) => onChangeValue(e.target.value)}
      className="min-w-[120px] flex-1 rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent"
    />
  );
}

export function FilterBuilderPopover({
  anchorEl,
  filters,
  properties,
  statusOptions,
  priorityOptions,
  members,
  onChangeFilters,
  onClearFilters,
  onClose
}: FilterBuilderPopoverProps) {
  if (!anchorEl) return null;

  const queryProps = getQueryProperties(properties, statusOptions, priorityOptions);
  const propMap = new Map(queryProps.map((p) => [p.key, p]));

  const handleAddRule = () => {
    if (filters.length >= MAX_VIEW_FILTER_RULES) return;
    const defaultProp = propMap.get('status') ?? queryProps[0];
    if (!defaultProp) return;
    const op = getDefaultOperatorForPropertyType(defaultProp.type);
    const val = getDefaultValueForFilter(defaultProp, op);
    onChangeFilters([
      ...filters,
      val === undefined
        ? { propertyKey: defaultProp.key, operator: op }
        : { propertyKey: defaultProp.key, operator: op, value: val }
    ]);
  };

  const handleUpdateRule = (index: number, nextRule: DatabaseViewFilter) => {
    const next = [...filters];
    next[index] = nextRule;
    onChangeFilters(next);
  };

  const handleRemoveRule = (index: number) => {
    onChangeFilters(filters.filter((_, i) => i !== index));
  };

  return (
    <AnchoredPopover
      anchorEl={anchorEl}
      onClose={onClose}
      width={440}
      maxHeight={460}
      align="right"
      className="p-2.5"
    >
      <div
        role="dialog"
        aria-label="Bộ lọc công việc"
        data-testid="filter-builder-popover"
        className="space-y-2.5 text-xs text-ink"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-semibold text-ink">
            <Filter className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
            <span>Bộ lọc</span>
          </div>
          {filters.length > 0 && (
            <button
              type="button"
              onClick={onClearFilters}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-danger hover:bg-danger-soft"
            >
              <X className="h-3 w-3" aria-hidden="true" />
              <span>Xóa lọc</span>
            </button>
          )}
        </div>

        {/* Quick Date Presets (UTC+7) */}
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-surface/60 p-1.5">
          <span className="inline-flex items-center gap-1 px-1 text-[11px] text-muted">
            <Calendar className="h-3 w-3" aria-hidden="true" />
            <span>Nhanh:</span>
          </span>
          {DATE_PRESETS.map((preset) => {
            const active = isDatePresetActive(filters, preset.key);
            const canApply = canApplyDatePreset(filters, preset.key);
            return (
              <button
                key={preset.key}
                type="button"
                aria-pressed={active}
                disabled={!canApply}
                title={
                  !canApply
                    ? `Không đủ chỗ trống trong giới hạn ${MAX_VIEW_FILTER_RULES} quy tắc lọc`
                    : undefined
                }
                data-testid={`date-preset-${preset.key}`}
                onClick={() => onChangeFilters(toggleDatePresetFilter(filters, preset.key))}
                className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                  active
                    ? 'border-accent bg-accent-soft text-accent'
                    : 'border-line bg-bg text-ink hover:bg-surface-hover'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        {/* Rules list */}
        <div className="max-h-64 space-y-2 overflow-y-auto pr-0.5">
          {filters.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line px-3 py-3 text-center text-muted">
              Chưa có quy tắc lọc nào. Chọn lọc nhanh theo hạn hoặc bấm &ldquo;Thêm bộ lọc&rdquo;.
            </p>
          ) : (
            filters.map((rule, index) => {
              const normKey = normalizeCorePropertyKey(rule.propertyKey);
              const prop = propMap.get(normKey) ?? queryProps[0]!;
              const operators = getOperatorsForPropertyType(prop.type);
              const safeOp: DatabaseViewFilterOperator = operators.includes(rule.operator)
                ? rule.operator
                : operators[0]!;

              return (
                <div
                  key={`${index}-${normKey}`}
                  data-testid={`filter-rule-row-${index}`}
                  className="flex flex-wrap items-center gap-1.5 rounded-lg border border-line bg-bg p-1.5"
                >
                  {/* Property selector */}
                  <select
                    aria-label={`Thuộc tính lọc ${index + 1}`}
                    value={prop.key}
                    onChange={(e) => {
                      const nextProp = propMap.get(e.target.value) ?? queryProps[0]!;
                      const nextOp = getDefaultOperatorForPropertyType(nextProp.type);
                      const nextVal = getDefaultValueForFilter(nextProp, nextOp);
                      handleUpdateRule(
                        index,
                        nextVal === undefined
                          ? { propertyKey: nextProp.key, operator: nextOp }
                          : { propertyKey: nextProp.key, operator: nextOp, value: nextVal }
                      );
                    }}
                    className="min-w-[110px] max-w-[140px] rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent"
                  >
                    {queryProps.map((p) => (
                      <option key={p.key} value={p.key}>
                        {p.label}
                      </option>
                    ))}
                  </select>

                  {/* Operator selector */}
                  <select
                    aria-label={`Toán tử lọc ${index + 1}`}
                    value={safeOp}
                    onChange={(e) => {
                      const nextOp = e.target.value as DatabaseViewFilterOperator;
                      if (nextOp === 'is_empty' || nextOp === 'is_not_empty') {
                        handleUpdateRule(index, { propertyKey: prop.key, operator: nextOp });
                      } else {
                        const prevVal = rule.value;
                        let nextVal: DatabaseViewFilter['value'] = prevVal;
                        if (nextOp === 'in' && !Array.isArray(prevVal)) {
                          nextVal =
                            prevVal !== undefined && prevVal !== '' && prevVal !== null
                              ? [prevVal as never]
                              : [];
                        } else if (nextOp !== 'in' && Array.isArray(prevVal)) {
                          nextVal = prevVal[0] ?? getDefaultValueForFilter(prop, nextOp);
                        } else if (prevVal === undefined) {
                          nextVal = getDefaultValueForFilter(prop, nextOp);
                        }
                        handleUpdateRule(index, {
                          propertyKey: prop.key,
                          operator: nextOp,
                          value: nextVal
                        });
                      }
                    }}
                    className="min-w-[100px] max-w-[130px] rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent"
                  >
                    {operators.map((op) => (
                      <option key={op} value={op}>
                        {OPERATOR_LABELS[op]}
                      </option>
                    ))}
                  </select>

                  {/* Value input */}
                  <FilterValueInput
                    index={index}
                    rule={{ ...rule, operator: safeOp }}
                    prop={prop}
                    members={members}
                    onChangeValue={(nextVal) =>
                      handleUpdateRule(index, {
                        propertyKey: prop.key,
                        operator: safeOp,
                        value: nextVal
                      })
                    }
                  />

                  <button
                    type="button"
                    aria-label={`Xóa quy tắc lọc ${index + 1}`}
                    onClick={() => handleRemoveRule(index)}
                    className="ml-auto inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-danger-soft hover:text-danger"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-line pt-2">
          <button
            type="button"
            disabled={filters.length >= MAX_VIEW_FILTER_RULES}
            onClick={handleAddRule}
            className="inline-flex min-h-[30px] items-center gap-1 rounded-md px-2 py-1 font-medium text-accent hover:bg-accent-soft disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Thêm bộ lọc</span>
          </button>
          <span className="text-[11px] text-muted tabular-nums">
            {filters.length}/{MAX_VIEW_FILTER_RULES}
          </span>
        </div>
      </div>
    </AnchoredPopover>
  );
}
