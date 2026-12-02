import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignLeft,
  Calendar,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  CircleDot,
  ExternalLink,
  Flag,
  Hash,
  Link2,
  Plus,
  Tag,
  Tags,
  User,
  X
} from 'lucide-react';
import {
  extractDateOnlyInput,
  formatDateOnlyVi,
  type CustomPropertyValue,
  type CustomValuesMap,
  type UpdateDatabaseItemRequest
} from '@teamdesk/shared';
import type { DatabasePropertyDto, MemberDto, SelectOptionDto } from '../lib/api';
import { Badge, getInitials } from './Badge';
import {
  DatePopover,
  MultiSelectPopover,
  PersonPopover,
  SelectOptionPopover,
  getLocalDateYmd,
  isSafeHttpUrl
} from './PropertyPickers';

export const DEFAULT_STATUS_OPTIONS: SelectOptionDto[] = [
  { key: 'backlog', label: 'Backlog', color: 'slate' },
  { key: 'todo', label: 'Todo', color: 'blue' },
  { key: 'in_progress', label: 'In Progress', color: 'amber' },
  { key: 'review', label: 'In Review', color: 'purple' },
  { key: 'done', label: 'Done', color: 'emerald' }
];

export const DEFAULT_PRIORITY_OPTIONS: SelectOptionDto[] = [
  { key: 'low', label: 'Low', color: 'slate' },
  { key: 'medium', label: 'Medium', color: 'blue' },
  { key: 'high', label: 'High', color: 'amber' },
  { key: 'urgent', label: 'Urgent', color: 'rose' }
];

export type PropertyItemPatch = Omit<UpdateDatabaseItemRequest, 'rowVersion'>;

export interface PropertiesListItemValues {
  statusKey: string;
  priorityKey: string;
  assigneeId: string | null;
  startDate?: string | null;
  dueDate: string | null;
  customValues: CustomValuesMap;
}

export interface PropertiesListProps {
  values: PropertiesListItemValues;
  statusOptions: SelectOptionDto[];
  priorityOptions: SelectOptionDto[];
  members: MemberDto[];
  properties: DatabasePropertyDto[];
  isReadOnly: boolean;
  disabled?: boolean;
  customDrafts: Record<string, string>;
  onCustomDraftChange: (prop: DatabasePropertyDto, rawValue: string) => void;
  onCustomDraftDiscard?: (propKey: string, normalizedValue: string) => void;
  onPatchCore: (patch: PropertyItemPatch) => void;
  onCommitCustom: (prop: DatabasePropertyDto, nextValue: CustomPropertyValue) => void;
  onValidationError?: (message: string | null) => void;
  onAddProperty?: () => void;
  onPopoverOpenChange?: (isOpen: boolean) => void;
  ariaLabel?: string;
  className?: string;
}

type OpenPopoverState =
  | { key: string; anchorEl: HTMLElement }
  | null;

function renderCustomPropertyIcon(type: DatabasePropertyDto['type']) {
  const cls = 'h-3.5 w-3.5 shrink-0';
  switch (type) {
    case 'status':
    case 'select':
      return <Tag className={cls} strokeWidth={1.6} />;
    case 'multi_select':
      return <Tags className={cls} strokeWidth={1.6} />;
    case 'person':
      return <User className={cls} strokeWidth={1.6} />;
    case 'date':
      return <Calendar className={cls} strokeWidth={1.6} />;
    case 'number':
      return <Hash className={cls} strokeWidth={1.6} />;
    case 'checkbox':
      return <CheckSquare className={cls} strokeWidth={1.6} />;
    case 'url':
      return <Link2 className={cls} strokeWidth={1.6} />;
    case 'text':
    default:
      return <AlignLeft className={cls} strokeWidth={1.6} />;
  }
}

export function PropertiesList({
  values,
  statusOptions,
  priorityOptions,
  members,
  properties,
  isReadOnly,
  disabled = false,
  customDrafts,
  onCustomDraftChange,
  onCustomDraftDiscard,
  onPatchCore,
  onCommitCustom,
  onValidationError,
  onAddProperty,
  onPopoverOpenChange,
  ariaLabel = 'Thuộc tính công việc',
  className = ''
}: PropertiesListProps) {
  const [openPopover, setOpenPopover] = useState<OpenPopoverState>(null);
  const [hideEmpty, setHideEmpty] = useState(false);
  const [dateError, setDateError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const onPopoverOpenChangeRef = useRef(onPopoverOpenChange);
  onPopoverOpenChangeRef.current = onPopoverOpenChange;

  const effectiveStatusOptions = statusOptions.length > 0 ? statusOptions : DEFAULT_STATUS_OPTIONS;
  const effectivePriorityOptions =
    priorityOptions.length > 0 ? priorityOptions : DEFAULT_PRIORITY_OPTIONS;

  const customProps = useMemo(() => properties.filter((p) => !p.isSystem), [properties]);
  const memberMap = useMemo(() => new Map(members.map((m) => [m.userId, m])), [members]);

  const effectiveDisabled = isReadOnly || disabled;

  useEffect(() => {
    if (isReadOnly) {
      setOpenPopover(null);
    }
  }, [isReadOnly]);

  useEffect(() => {
    onPopoverOpenChangeRef.current?.(openPopover !== null);
  }, [openPopover]);

  useEffect(() => {
    return () => {
      onPopoverOpenChangeRef.current?.(false);
    };
  }, []);

  const togglePopover = (key: string, el: HTMLElement) => {
    if (effectiveDisabled) return;
    setOpenPopover((prev) => (prev?.key === key ? null : { key, anchorEl: el }));
  };

  const closePopover = () => setOpenPopover(null);

  const isCoreEmpty = (coreKey: 'assignee' | 'startDate' | 'dueDate'): boolean => {
    if (coreKey === 'assignee') return !values.assigneeId;
    if (coreKey === 'startDate') return !values.startDate;
    return !values.dueDate;
  };

  const isCustomEmpty = (prop: DatabasePropertyDto): boolean => {
    const val = values.customValues[prop.key];
    if (prop.type === 'text' || prop.type === 'url') {
      const draft = (customDrafts[prop.key] ?? '').trim();
      const valStr = val === null || val === undefined ? '' : String(val).trim();
      return draft === '' && valStr === '';
    }
    if (prop.type === 'number') {
      const draft = (customDrafts[prop.key] ?? '').trim();
      return draft === '' && (val === null || val === undefined);
    }
    if (prop.type === 'multi_select') {
      return !Array.isArray(val) || val.length === 0;
    }
    if (prop.type === 'checkbox') {
      return !val;
    }
    return val === null || val === undefined || val === '';
  };

  const emptyRowCount = useMemo(() => {
    let count = 0;
    if (isCoreEmpty('assignee')) count += 1;
    if (isCoreEmpty('startDate')) count += 1;
    if (isCoreEmpty('dueDate')) count += 1;
    for (const prop of customProps) {
      if (isCustomEmpty(prop)) count += 1;
    }
    return count;
  }, [values, customProps, customDrafts]);

  const shouldShowCore = (coreKey: 'assignee' | 'startDate' | 'dueDate'): boolean => {
    if (!hideEmpty) return true;
    if (openPopover?.key === `core:${coreKey}`) return true;
    if ((coreKey === 'startDate' || coreKey === 'dueDate') && dateError) return true;
    return !isCoreEmpty(coreKey);
  };

  const shouldShowCustom = (prop: DatabasePropertyDto): boolean => {
    if (!hideEmpty) return true;
    if (openPopover?.key === `custom:${prop.key}`) return true;
    if (fieldErrors[prop.key]) return true;
    return !isCustomEmpty(prop);
  };

  const currentStatusOpt = effectiveStatusOptions.find((o) => o.key === values.statusKey);
  const currentPriorityOpt = effectivePriorityOptions.find((o) => o.key === values.priorityKey);
  const currentAssignee = values.assigneeId ? memberMap.get(values.assigneeId) : undefined;

  const startDisplay = formatDateOnlyVi(values.startDate);
  const dueDisplay = formatDateOnlyVi(values.dueDate);
  const dueYmd = extractDateOnlyInput(values.dueDate);
  const isOverdue = Boolean(dueYmd && values.statusKey !== 'done' && dueYmd < getLocalDateYmd(0));

  const triggerBaseClass = `flex min-h-[36px] sm:min-h-[30px] w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left text-sm transition-colors ${
    isReadOnly
      ? 'cursor-default'
      : 'cursor-pointer hover:bg-surface-hover focus:bg-surface-hover focus:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-60'
  }`;

  const activeCustomProp =
    openPopover?.key.startsWith('custom:')
      ? customProps.find((p) => `custom:${p.key}` === openPopover.key)
      : undefined;

  const activeValidationMessages = Object.values(fieldErrors);

  return (
    <section
      aria-label={ariaLabel}
      className={`space-y-0.5 border-b border-line pb-4 text-sm ${className}`}
    >
      {/* Core: Status (always visible) */}
      <div className="flex flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-2">
        <div className="flex w-full sm:w-40 shrink-0 items-center gap-2 rounded-md px-2 py-1 text-xs font-medium text-muted select-none">
          <CircleDot className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
          <span className="truncate">Trạng thái</span>
        </div>
        <div className="min-w-0 flex-1">
          <button
            type="button"
            aria-label="Trạng thái"
            aria-haspopup="listbox"
            aria-expanded={openPopover?.key === 'core:status'}
            data-value={values.statusKey}
            disabled={effectiveDisabled}
            onClick={(e) => togglePopover('core:status', e.currentTarget)}
            className={triggerBaseClass}
          >
            <Badge color={currentStatusOpt?.color ?? 'slate'}>
              {currentStatusOpt?.label ?? values.statusKey}
            </Badge>
          </button>
        </div>
      </div>

      {/* Core: Priority (always visible) */}
      <div className="flex flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-2">
        <div className="flex w-full sm:w-40 shrink-0 items-center gap-2 rounded-md px-2 py-1 text-xs font-medium text-muted select-none">
          <Flag className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
          <span className="truncate">Độ ưu tiên</span>
        </div>
        <div className="min-w-0 flex-1">
          <button
            type="button"
            aria-label="Độ ưu tiên"
            aria-haspopup="listbox"
            aria-expanded={openPopover?.key === 'core:priority'}
            data-value={values.priorityKey}
            disabled={effectiveDisabled}
            onClick={(e) => togglePopover('core:priority', e.currentTarget)}
            className={triggerBaseClass}
          >
            <Badge color={currentPriorityOpt?.color ?? 'slate'}>
              {currentPriorityOpt?.label ?? values.priorityKey}
            </Badge>
          </button>
        </div>
      </div>

      {/* Core: Assignee */}
      {shouldShowCore('assignee') && (
        <div className="flex flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-2">
          <div className="flex w-full sm:w-40 shrink-0 items-center gap-2 rounded-md px-2 py-1 text-xs font-medium text-muted select-none">
            <User className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
            <span className="truncate">Người phụ trách</span>
          </div>
          <div className="min-w-0 flex-1">
            <button
              type="button"
              aria-label="Người phụ trách"
              aria-haspopup="listbox"
              aria-expanded={openPopover?.key === 'core:assignee'}
              data-value={values.assigneeId ?? ''}
              disabled={effectiveDisabled}
              onClick={(e) => togglePopover('core:assignee', e.currentTarget)}
              className={triggerBaseClass}
            >
              {currentAssignee ? (
                <span className="inline-flex min-w-0 items-center gap-2 text-ink">
                  <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[10px] font-semibold text-accent">
                    {getInitials(currentAssignee.displayName)}
                  </span>
                  <span className="truncate text-sm">{currentAssignee.displayName}</span>
                </span>
              ) : (
                <span className="text-xs text-[var(--color-placeholder)]">Chưa gán</span>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Core: Start Date */}
      {shouldShowCore('startDate') && (
        <div className="flex flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-2">
          <div className="flex w-full sm:w-40 shrink-0 items-center gap-2 rounded-md px-2 py-1 text-xs font-medium text-muted select-none">
            <Calendar className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
            <span className="truncate">Ngày bắt đầu</span>
          </div>
          <div className="min-w-0 flex-1">
            <button
              type="button"
              aria-label="Ngày bắt đầu"
              aria-expanded={openPopover?.key === 'core:startDate'}
              data-value={extractDateOnlyInput(values.startDate)}
              disabled={effectiveDisabled}
              onClick={(e) => togglePopover('core:startDate', e.currentTarget)}
              className={triggerBaseClass}
            >
              {startDisplay ? (
                <span className="tabular-nums text-ink">{startDisplay}</span>
              ) : (
                <span className="text-xs text-[var(--color-placeholder)]">Trống</span>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Core: Due Date */}
      {shouldShowCore('dueDate') && (
        <div className="flex flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-2">
          <div className="flex w-full sm:w-40 shrink-0 items-center gap-2 rounded-md px-2 py-1 text-xs font-medium text-muted select-none">
            <Calendar className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
            <span className="truncate">Hạn hoàn thành</span>
          </div>
          <div className="min-w-0 flex-1">
            <button
              type="button"
              aria-label="Hạn hoàn thành"
              aria-expanded={openPopover?.key === 'core:dueDate'}
              data-value={extractDateOnlyInput(values.dueDate)}
              disabled={effectiveDisabled}
              onClick={(e) => togglePopover('core:dueDate', e.currentTarget)}
              className={triggerBaseClass}
            >
              {dueDisplay ? (
                <span className={`tabular-nums ${isOverdue ? 'font-medium text-danger' : 'text-ink'}`}>
                  {dueDisplay}
                </span>
              ) : (
                <span className="text-xs text-[var(--color-placeholder)]">Trống</span>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Custom Properties */}
      {customProps.map((prop) => {
        if (!shouldShowCustom(prop)) return null;
        const val = values.customValues[prop.key];

        return (
          <div key={prop.id} className="flex flex-col gap-0.5 sm:flex-row sm:items-start sm:gap-2">
            <div className="flex w-full sm:w-40 shrink-0 items-center gap-2 rounded-md px-2 py-1.5 text-xs font-medium text-muted select-none">
              {renderCustomPropertyIcon(prop.type)}
              <span className="truncate">{prop.name}</span>
            </div>

            <div className="min-w-0 flex-1">
              {prop.type === 'checkbox' ? (
                <div className="flex min-h-[36px] sm:min-h-[30px] items-center px-2">
                  <input
                    type="checkbox"
                    aria-label={prop.name}
                    disabled={effectiveDisabled}
                    checked={Boolean(val)}
                    onChange={(e) => onCommitCustom(prop, e.target.checked)}
                    className="h-4 w-4 accent-accent cursor-pointer disabled:cursor-default disabled:opacity-60"
                  />
                </div>
              ) : prop.type === 'select' || prop.type === 'status' ? (
                (() => {
                  const opts = prop.configJson.options ?? [];
                  const matched = typeof val === 'string' ? opts.find((o) => o.key === val) : undefined;
                  return (
                    <button
                      type="button"
                      aria-label={prop.name}
                      aria-haspopup="listbox"
                      aria-expanded={openPopover?.key === `custom:${prop.key}`}
                      data-value={typeof val === 'string' ? val : ''}
                      disabled={effectiveDisabled}
                      onClick={(e) => togglePopover(`custom:${prop.key}`, e.currentTarget)}
                      className={triggerBaseClass}
                    >
                      {matched ? (
                        <Badge color={matched.color}>{matched.label}</Badge>
                      ) : typeof val === 'string' && val ? (
                        <Badge color="slate">{val}</Badge>
                      ) : (
                        <span className="text-xs text-[var(--color-placeholder)]">Trống</span>
                      )}
                    </button>
                  );
                })()
              ) : prop.type === 'multi_select' ? (
                (() => {
                  const opts = prop.configJson.options ?? [];
                  const selected = Array.isArray(val) ? val : [];
                  return (
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        aria-label={prop.name}
                        aria-haspopup="listbox"
                        aria-expanded={openPopover?.key === `custom:${prop.key}`}
                        data-value={selected.join(',')}
                        disabled={effectiveDisabled}
                        onClick={(e) => togglePopover(`custom:${prop.key}`, e.currentTarget)}
                        className={`${triggerBaseClass} flex-wrap`}
                      >
                        {selected.length === 0 ? (
                          <span className="text-xs text-[var(--color-placeholder)]">Trống</span>
                        ) : (
                          selected.map((k) => {
                            const opt = opts.find((o) => o.key === k);
                            return (
                              <Badge key={k} color={opt?.color ?? 'slate'}>
                                <span>{opt?.label ?? k}</span>
                                {!effectiveDisabled && (
                                  <span
                                    role="button"
                                    tabIndex={-1}
                                    aria-label={`Bỏ chọn ${opt?.label ?? k}`}
                                    onClick={(ev) => {
                                      ev.stopPropagation();
                                      onCommitCustom(
                                        prop,
                                        selected.filter((itemKey) => itemKey !== k)
                                      );
                                    }}
                                    className="ml-0.5 inline-flex items-center rounded hover:opacity-75"
                                  >
                                    <X className="h-2.5 w-2.5" />
                                  </span>
                                )}
                              </Badge>
                            );
                          })
                        )}
                      </button>
                    </div>
                  );
                })()
              ) : prop.type === 'person' ? (
                (() => {
                  const person = typeof val === 'string' ? memberMap.get(val) : undefined;
                  return (
                    <button
                      type="button"
                      aria-label={prop.name}
                      aria-haspopup="listbox"
                      aria-expanded={openPopover?.key === `custom:${prop.key}`}
                      data-value={typeof val === 'string' ? val : ''}
                      disabled={effectiveDisabled}
                      onClick={(e) => togglePopover(`custom:${prop.key}`, e.currentTarget)}
                      className={triggerBaseClass}
                    >
                      {person ? (
                        <span className="inline-flex min-w-0 items-center gap-2 text-ink">
                          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[10px] font-semibold text-accent">
                            {getInitials(person.displayName)}
                          </span>
                          <span className="truncate text-sm">{person.displayName}</span>
                        </span>
                      ) : (
                        <span className="text-xs text-[var(--color-placeholder)]">Chưa gán</span>
                      )}
                    </button>
                  );
                })()
              ) : prop.type === 'date' ? (
                (() => {
                  const formatted = typeof val === 'string' ? formatDateOnlyVi(val) : '';
                  return (
                    <button
                      type="button"
                      aria-label={prop.name}
                      aria-expanded={openPopover?.key === `custom:${prop.key}`}
                      data-value={typeof val === 'string' ? extractDateOnlyInput(val) : ''}
                      disabled={effectiveDisabled}
                      onClick={(e) => togglePopover(`custom:${prop.key}`, e.currentTarget)}
                      className={triggerBaseClass}
                    >
                      {formatted ? (
                        <span className="tabular-nums text-ink">{formatted}</span>
                      ) : (
                        <span className="text-xs text-[var(--color-placeholder)]">Trống</span>
                      )}
                    </button>
                  );
                })()
              ) : (
                /* Flat borderless inline input for text, number, url */
                (() => {
                  const draft = customDrafts[prop.key] ?? '';
                  const savedStr = val === null || val === undefined ? '' : String(val);
                  const urlCandidate = draft.trim() || savedStr.trim();
                  const showSafeLink = prop.type === 'url' && isSafeHttpUrl(urlCandidate);

                  const commitInlineTextLike = () => {
                    if (effectiveDisabled) return;
                    const trimmed = draft.trim();
                    const prevStr = val === null || val === undefined ? '' : String(val);
                    const isEquivalentNumeric =
                      prop.type === 'number' &&
                      trimmed !== '' &&
                      prevStr !== '' &&
                      Number.isFinite(Number(trimmed)) &&
                      Number.isFinite(Number(prevStr)) &&
                      Number(trimmed) === Number(prevStr);

                    if (trimmed === prevStr || isEquivalentNumeric) {
                      setFieldErrors((prev) => {
                        if (!(prop.key in prev)) return prev;
                        const next = { ...prev };
                        delete next[prop.key];
                        return next;
                      });
                      onValidationError?.(null);
                      onCustomDraftDiscard?.(prop.key, prevStr);
                      return;
                    }

                    if (prop.type === 'number') {
                      if (!trimmed) {
                        setFieldErrors((prev) => {
                          if (!(prop.key in prev)) return prev;
                          const next = { ...prev };
                          delete next[prop.key];
                          return next;
                        });
                        onValidationError?.(null);
                        onCommitCustom(prop, null);
                      } else {
                        const num = Number(trimmed);
                        if (!Number.isFinite(num)) {
                          const msg = `Giá trị "${prop.name}" phải là số hợp lệ.`;
                          setFieldErrors((prev) => ({ ...prev, [prop.key]: msg }));
                          onValidationError?.(msg);
                          return;
                        }
                        setFieldErrors((prev) => {
                          if (!(prop.key in prev)) return prev;
                          const next = { ...prev };
                          delete next[prop.key];
                          return next;
                        });
                        onValidationError?.(null);
                        onCommitCustom(prop, num);
                      }
                      return;
                    }

                    if (prop.type === 'url') {
                      if (!trimmed) {
                        setFieldErrors((prev) => {
                          if (!(prop.key in prev)) return prev;
                          const next = { ...prev };
                          delete next[prop.key];
                          return next;
                        });
                        onValidationError?.(null);
                        onCommitCustom(prop, null);
                        return;
                      }
                      if (!isSafeHttpUrl(trimmed)) {
                        const msg = `URL "${prop.name}" không hợp lệ. Chỉ chấp nhận http:// hoặc https://.`;
                        setFieldErrors((prev) => ({ ...prev, [prop.key]: msg }));
                        onValidationError?.(msg);
                        return;
                      }
                      setFieldErrors((prev) => {
                        if (!(prop.key in prev)) return prev;
                        const next = { ...prev };
                        delete next[prop.key];
                        return next;
                      });
                      onValidationError?.(null);
                      onCommitCustom(prop, trimmed);
                      return;
                    }

                    // text
                    setFieldErrors((prev) => {
                      if (!(prop.key in prev)) return prev;
                      const next = { ...prev };
                      delete next[prop.key];
                      return next;
                    });
                    onValidationError?.(null);
                    onCommitCustom(prop, trimmed || null);
                  };

                  return (
                    <div className="flex min-w-0 items-center gap-1">
                      <input
                        type={prop.type === 'url' ? 'url' : 'text'}
                        inputMode={prop.type === 'number' ? 'decimal' : undefined}
                        aria-label={prop.name}
                        disabled={effectiveDisabled}
                        value={draft}
                        placeholder={prop.type === 'url' ? 'https://...' : 'Trống'}
                        onChange={(e) => {
                          if (fieldErrors[prop.key]) {
                            setFieldErrors((prev) => {
                              const next = { ...prev };
                              delete next[prop.key];
                              return next;
                            });
                          }
                          onCustomDraftChange(prop, e.target.value);
                        }}
                        onBlur={commitInlineTextLike}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            (e.target as HTMLInputElement).blur();
                          }
                        }}
                        className={`min-h-[36px] sm:min-h-[30px] w-full min-w-0 rounded-md border-0 bg-transparent px-2 py-1 text-sm text-ink placeholder:text-xs placeholder:text-[var(--color-placeholder)] transition-colors focus:bg-bg focus:outline-none focus:ring-1 focus:ring-accent disabled:cursor-default disabled:opacity-75 ${
                          isReadOnly ? '' : 'hover:bg-surface-hover'
                        } ${prop.type === 'number' ? 'tabular-nums' : ''}`}
                      />
                      {showSafeLink && (
                        <a
                          href={urlCandidate}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Mở liên kết ${prop.name}`}
                          title={urlCandidate}
                          className="inline-flex h-9 w-9 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-md text-accent transition-colors hover:bg-surface-hover"
                        >
                          <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.6} />
                        </a>
                      )}
                    </div>
                  );
                })()
              )}
            </div>
          </div>
        );
      })}

      {/* Inline Validation Alerts (date range / number / URL) */}
      {dateError && (
        <p role="alert" className="px-2 pt-1 text-xs font-medium text-danger">
          {dateError}
        </p>
      )}
      {activeValidationMessages.map((msg) => (
        <p key={msg} role="alert" className="px-2 pt-1 text-xs font-medium text-danger">
          {msg}
        </p>
      ))}

      {/* Footer Actions: Hide/Show Empty & + Add Property */}
      {(emptyRowCount > 0 || (!isReadOnly && onAddProperty)) && (
        <div className="flex flex-wrap items-center gap-2 pt-2">
          {emptyRowCount > 0 && (
            <button
              type="button"
              aria-expanded={!hideEmpty}
              onClick={() => setHideEmpty((prev) => !prev)}
              className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              {hideEmpty ? (
                <>
                  <ChevronDown className="h-3.5 w-3.5" />
                  <span>Hiện {emptyRowCount} thuộc tính trống</span>
                </>
              ) : (
                <>
                  <ChevronUp className="h-3.5 w-3.5" />
                  <span>Ẩn thuộc tính trống</span>
                </>
              )}
            </button>
          )}

          {!isReadOnly && onAddProperty && (
            <button
              type="button"
              onClick={onAddProperty}
              className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Thêm thuộc tính</span>
            </button>
          )}
        </div>
      )}

      {/* Shared Portal Popovers */}
      {openPopover?.key === 'core:status' && (
        <SelectOptionPopover
          anchorEl={openPopover.anchorEl}
          options={effectiveStatusOptions}
          value={values.statusKey}
          allowClear={false}
          ariaLabel="Chọn trạng thái"
          onSelect={(key) => {
            if (key) onPatchCore({ statusKey: key });
          }}
          onClose={closePopover}
        />
      )}

      {openPopover?.key === 'core:priority' && (
        <SelectOptionPopover
          anchorEl={openPopover.anchorEl}
          options={effectivePriorityOptions}
          value={values.priorityKey}
          allowClear={false}
          ariaLabel="Chọn độ ưu tiên"
          onSelect={(key) => {
            if (key) onPatchCore({ priorityKey: key });
          }}
          onClose={closePopover}
        />
      )}

      {openPopover?.key === 'core:assignee' && (
        <PersonPopover
          anchorEl={openPopover.anchorEl}
          members={members}
          value={values.assigneeId}
          ariaLabel="Chọn người phụ trách"
          onSelect={(userId) => onPatchCore({ assigneeId: userId })}
          onClose={closePopover}
        />
      )}

      {openPopover?.key === 'core:startDate' && (
        <DatePopover
          anchorEl={openPopover.anchorEl}
          value={values.startDate ?? null}
          ariaLabel="Chọn ngày bắt đầu"
          onChange={(nextStart) => {
            if (nextStart && values.dueDate && Date.parse(nextStart) > Date.parse(values.dueDate)) {
              setDateError('Ngày bắt đầu không thể sau hạn hoàn thành.');
              return false;
            }
            setDateError(null);
            onPatchCore({ startDate: nextStart });
            return true;
          }}
          onClose={closePopover}
        />
      )}

      {openPopover?.key === 'core:dueDate' && (
        <DatePopover
          anchorEl={openPopover.anchorEl}
          value={values.dueDate}
          ariaLabel="Chọn hạn hoàn thành"
          onChange={(nextDue) => {
            if (nextDue && values.startDate && Date.parse(values.startDate) > Date.parse(nextDue)) {
              setDateError('Hạn hoàn thành phải từ ngày bắt đầu trở đi.');
              return false;
            }
            setDateError(null);
            onPatchCore({ dueDate: nextDue });
            return true;
          }}
          onClose={closePopover}
        />
      )}

      {activeCustomProp && (activeCustomProp.type === 'select' || activeCustomProp.type === 'status') && (
        <SelectOptionPopover
          anchorEl={openPopover!.anchorEl}
          options={activeCustomProp.configJson.options ?? []}
          value={
            typeof values.customValues[activeCustomProp.key] === 'string'
              ? (values.customValues[activeCustomProp.key] as string)
              : null
          }
          allowClear={true}
          ariaLabel={`Chọn ${activeCustomProp.name}`}
          onSelect={(key) => onCommitCustom(activeCustomProp, key)}
          onClose={closePopover}
        />
      )}

      {activeCustomProp && activeCustomProp.type === 'multi_select' && (
        <MultiSelectPopover
          anchorEl={openPopover!.anchorEl}
          options={activeCustomProp.configJson.options ?? []}
          values={
            Array.isArray(values.customValues[activeCustomProp.key])
              ? (values.customValues[activeCustomProp.key] as string[])
              : []
          }
          ariaLabel={`Chọn ${activeCustomProp.name}`}
          disabled={effectiveDisabled}
          onToggle={(key) => {
            if (effectiveDisabled) return;
            const current = Array.isArray(values.customValues[activeCustomProp.key])
              ? (values.customValues[activeCustomProp.key] as string[])
              : [];
            const next = current.includes(key)
              ? current.filter((k) => k !== key)
              : [...current, key];
            onCommitCustom(activeCustomProp, next);
          }}
          onClose={closePopover}
        />
      )}

      {activeCustomProp && activeCustomProp.type === 'person' && (
        <PersonPopover
          anchorEl={openPopover!.anchorEl}
          members={members}
          value={
            typeof values.customValues[activeCustomProp.key] === 'string'
              ? (values.customValues[activeCustomProp.key] as string)
              : null
          }
          ariaLabel={`Chọn ${activeCustomProp.name}`}
          onSelect={(userId) => onCommitCustom(activeCustomProp, userId)}
          onClose={closePopover}
        />
      )}

      {activeCustomProp && activeCustomProp.type === 'date' && (
        <DatePopover
          anchorEl={openPopover!.anchorEl}
          value={
            typeof values.customValues[activeCustomProp.key] === 'string'
              ? (values.customValues[activeCustomProp.key] as string)
              : null
          }
          ariaLabel={`Chọn ${activeCustomProp.name}`}
          onChange={(nextIso) => {
            onCommitCustom(activeCustomProp, nextIso);
            return true;
          }}
          onClose={closePopover}
        />
      )}
    </section>
  );
}
