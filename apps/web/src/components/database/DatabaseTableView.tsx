import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Calculator,
  Check,
  Edit3,
  ExternalLink,
  EyeOff,
  Filter,
  Lock,
  MessageSquare,
  Plus,
  Trash2,
  User,
  X
} from 'lucide-react';
import {
  BULK_ITEM_MAX_BATCH,
  extractDateOnlyInput,
  formatDateOnlyVi,
  getTodayDateOnlyUtc7,
  type CustomPropertyValue,
  type DatabaseColumnCalculation,
  type DatabaseViewSort
} from '@teamdesk/shared';
import type {
  DatabaseItemSummaryDto,
  DatabasePropertyDto,
  MemberDto,
  SelectOptionDto
} from '../../lib/api';
import { Badge, getInitials } from '../Badge';
import {
  AnchoredPopover,
  PersonPopover,
  SelectOptionPopover,
  isSafeHttpUrl
} from '../PropertyPickers';
import {
  CORE_PROPERTY_LABELS,
  TABLE_COL_WIDTH_MAX,
  TABLE_COL_WIDTH_MIN,
  clampColumnWidth,
  computeColumnCalculation,
  getAvailableCalculationsForColumn,
  getCalculationLabel,
  getDefaultColumnWidth,
  normalizeCorePropertyKey,
  type TableColumnCalcKind
} from './viewUtils';

function extractCustomValuesMap(
  customValues: Record<string, CustomPropertyValue> | undefined,
  properties: DatabasePropertyDto[]
): Record<string, CustomPropertyValue> {
  const result: Record<string, CustomPropertyValue> = {};
  if (!customValues) return result;
  for (const prop of properties) {
    if (!prop.isSystem && prop.key in customValues) {
      result[prop.key] = customValues[prop.key]!;
    }
  }
  return result;
}

function TableCustomInputCell({
  item,
  prop,
  initialStr,
  rowDisabled,
  onCommit,
  onValidationError
}: {
  item: DatabaseItemSummaryDto;
  prop: DatabasePropertyDto;
  initialStr: string;
  rowDisabled: boolean;
  onCommit: (nextVal: CustomPropertyValue) => Promise<unknown> | void;
  onValidationError: (msg: string) => void;
}) {
  const [draft, setDraft] = useState(initialStr);
  const [editing, setEditing] = useState(false);
  const isFocusedRef = useRef(false);
  const isDirtyRef = useRef(false);
  const latestInitialRef = useRef(initialStr);
  latestInitialRef.current = initialStr;
  const lastSyncedInitialRef = useRef(initialStr);
  const pendingCommitStrRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (initialStr !== lastSyncedInitialRef.current) {
      lastSyncedInitialRef.current = initialStr;
      pendingCommitStrRef.current = null;
    }
    if (!editing && !isFocusedRef.current && !isDirtyRef.current && pendingCommitStrRef.current === null) {
      setDraft(initialStr);
    }
  }, [initialStr, editing]);

  if (!editing) {
    const showSafeUrl = prop.type === 'url' && isSafeHttpUrl(draft);
    return (
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          aria-label={`${prop.name} cho ${item.title}`}
          data-value={draft}
          disabled={rowDisabled}
          onClick={() => {
            if (rowDisabled) return;
            isFocusedRef.current = true;
            setEditing(true);
          }}
          className={`min-h-[28px] max-w-full truncate rounded px-1.5 py-1 text-left text-xs transition-colors hover:bg-surface-hover focus:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50 ${
            draft ? 'text-ink' : 'text-muted'
          } ${prop.type === 'number' ? 'tabular-nums' : ''}`}
        >
          {draft || '—'}
        </button>
        {showSafeUrl && (
          <a
            href={draft}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Mở liên kết ${prop.name}`}
            title={draft}
            onClick={(e) => e.stopPropagation()}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-accent transition-colors hover:bg-surface-hover"
          >
            <ExternalLink className="h-3 w-3" strokeWidth={1.6} />
          </a>
        )}
      </div>
    );
  }

  return (
    <input
      autoFocus
      type={prop.type === 'url' ? 'url' : 'text'}
      inputMode={prop.type === 'number' ? 'decimal' : undefined}
      aria-label={`${prop.name} cho ${item.title}`}
      disabled={rowDisabled}
      value={draft}
      onFocus={() => {
        isFocusedRef.current = true;
      }}
      onChange={(e) => {
        isDirtyRef.current = true;
        pendingCommitStrRef.current = null;
        setDraft(e.target.value);
      }}
      onBlur={() => {
        isFocusedRef.current = false;
        setEditing(false);
        const raw = draft.trim();
        const isEquivalentNumeric =
          prop.type === 'number' &&
          raw !== '' &&
          initialStr !== '' &&
          Number.isFinite(Number(raw)) &&
          Number.isFinite(Number(initialStr)) &&
          Number(raw) === Number(initialStr);
        if (raw === initialStr || isEquivalentNumeric) {
          isDirtyRef.current = false;
          pendingCommitStrRef.current = null;
          setDraft(initialStr);
          return;
        }
        let nextVal: CustomPropertyValue;
        if (prop.type === 'number') {
          if (!raw) {
            nextVal = null;
          } else {
            const num = Number(raw);
            if (!Number.isFinite(num)) {
              isDirtyRef.current = false;
              setDraft(latestInitialRef.current);
              onValidationError(`Giá trị "${prop.name}" phải là số hợp lệ.`);
              return;
            }
            nextVal = num;
          }
        } else if (prop.type === 'url') {
          if (!raw) {
            nextVal = null;
          } else if (!isSafeHttpUrl(raw)) {
            isDirtyRef.current = false;
            setDraft(latestInitialRef.current);
            onValidationError(`URL "${prop.name}" không hợp lệ. Chỉ chấp nhận http:// hoặc https://.`);
            return;
          } else {
            nextVal = raw;
          }
        } else {
          nextVal = raw || null;
        }
        const canonicalStr =
          nextVal === null ? '' : typeof nextVal === 'number' ? String(nextVal) : raw;
        isDirtyRef.current = false;
        pendingCommitStrRef.current = raw;
        setDraft(raw);
        Promise.resolve(onCommit(nextVal)).then(
          () => {
            if (
              pendingCommitStrRef.current === raw &&
              latestInitialRef.current === canonicalStr
            ) {
              pendingCommitStrRef.current = null;
              if (mountedRef.current && !isFocusedRef.current && !isDirtyRef.current) {
                setDraft(latestInitialRef.current);
              }
            }
          },
          () => {
            pendingCommitStrRef.current = null;
            if (mountedRef.current && !isFocusedRef.current && !isDirtyRef.current) {
              setDraft(latestInitialRef.current);
            }
          }
        );
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          (e.target as HTMLInputElement).blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          isDirtyRef.current = false;
          isFocusedRef.current = false;
          pendingCommitStrRef.current = null;
          setDraft(latestInitialRef.current);
          setEditing(false);
        }
      }}
      className="w-full min-w-[72px] rounded bg-bg px-2 py-1 text-xs text-ink ring-1 ring-accent focus:outline-none disabled:opacity-50"
    />
  );
}

interface TableColumnSpec {
  key: string;
  label: string;
  calcKind: TableColumnCalcKind;
  customProp?: DatabasePropertyDto;
  canHide: boolean;
}

export interface DatabaseTableViewProps {
  databaseId: string;
  items: DatabaseItemSummaryDto[];
  properties: DatabasePropertyDto[];
  statusOptions: SelectOptionDto[];
  priorityOptions: SelectOptionDto[];
  members: MemberDto[];
  visiblePropertyKeys: string[];
  sorts: DatabaseViewSort[];
  columnWidths: Record<string, number>;
  columnCalculations: Record<string, DatabaseColumnCalculation>;
  canWrite: boolean;
  pendingItemIds: ReadonlySet<string>;
  activeTableCell: { itemId: string; colKey: string; anchorEl: HTMLElement } | null;
  onToggleCellPopover: (itemId: string, colKey: string, anchorEl: HTMLElement) => void;
  editingTitleItemId: string | null;
  editingTitleDraft: string;
  onStartEditTitle: (item: DatabaseItemSummaryDto) => void;
  onChangeTitleDraft: (next: string) => void;
  onCommitInlineTitle: (item: DatabaseItemSummaryDto) => void;
  onCancelInlineTitle: () => void;
  onCommitCustomValue: (
    item: DatabaseItemSummaryDto,
    prop: DatabasePropertyDto,
    nextVal: CustomPropertyValue
  ) => Promise<unknown> | void;
  onValidationError: (msg: string) => void;
  onSelectItem: (itemId: string) => void;
  onOpenAddProperty: () => void;
  tableAddingRow: boolean;
  tableNewTitle: string;
  onStartTableInlineCreate: () => void;
  onChangeTableNewTitle: (val: string) => void;
  onCommitTableInlineCreate: () => Promise<void> | void;
  onCancelTableInlineCreate: () => void;
  // F29 callbacks
  onChangeColumnWidth: (colKey: string, widthPx: number) => void;
  onResetColumnWidth: (colKey: string) => void;
  onChangeColumnCalculation: (colKey: string, mode: DatabaseColumnCalculation) => void;
  onSortColumn: (colKey: string, direction: 'asc' | 'desc') => void;
  onHideColumn: (colKey: string) => void;
  onRenameProperty: (propertyId: string, nextName: string) => Promise<unknown> | void;
  onRequestDeleteProperty: (prop: DatabasePropertyDto) => void;
  selectedRowIds: ReadonlySet<string>;
  onChangeSelectedRowIds: (next: Set<string>) => void;
  onBulkUpdateStatus: (itemIds: string[], statusKey: string) => void;
  onBulkUpdatePriority: (itemIds: string[], priorityKey: string) => void;
  onBulkUpdateAssignee: (itemIds: string[], assigneeId: string | null) => void;
  onRequestBulkDelete: (itemIds: string[]) => void;
  isBulkPending?: boolean;
}

export function DatabaseTableView({
  databaseId,
  items,
  properties,
  statusOptions,
  priorityOptions,
  members,
  visiblePropertyKeys,
  sorts,
  columnWidths,
  columnCalculations,
  canWrite,
  pendingItemIds,
  activeTableCell,
  onToggleCellPopover,
  editingTitleItemId,
  editingTitleDraft,
  onStartEditTitle,
  onChangeTitleDraft,
  onCommitInlineTitle,
  onCancelInlineTitle,
  onCommitCustomValue,
  onValidationError,
  onSelectItem,
  onOpenAddProperty,
  tableAddingRow,
  tableNewTitle,
  onStartTableInlineCreate,
  onChangeTableNewTitle,
  onCommitTableInlineCreate,
  onCancelTableInlineCreate,
  onChangeColumnWidth,
  onResetColumnWidth,
  onChangeColumnCalculation,
  onSortColumn,
  onHideColumn,
  onRenameProperty,
  onRequestDeleteProperty,
  selectedRowIds,
  onChangeSelectedRowIds,
  onBulkUpdateStatus,
  onBulkUpdatePriority,
  onBulkUpdateAssignee,
  onRequestBulkDelete,
  isBulkPending = false
}: DatabaseTableViewProps) {
  const statusMap = useMemo(() => new Map(statusOptions.map((o) => [o.key, o])), [statusOptions]);
  const priorityMap = useMemo(() => new Map(priorityOptions.map((o) => [o.key, o])), [priorityOptions]);
  const memberMap = useMemo(() => new Map(members.map((m) => [m.userId, m])), [members]);
  const propByKey = useMemo(() => new Map(properties.map((p) => [p.key, p])), [properties]);

  const sortMap = useMemo(() => {
    const map = new Map<string, 'asc' | 'desc'>();
    for (const s of sorts) {
      map.set(normalizeCorePropertyKey(s.propertyKey), s.direction);
    }
    return map;
  }, [sorts]);

  // Build ordered column definitions: Title always first, then visiblePropertyKeys in exact order
  const columns = useMemo<TableColumnSpec[]>(() => {
    const list: TableColumnSpec[] = [
      {
        key: 'title',
        label: CORE_PROPERTY_LABELS.title!,
        calcKind: 'title',
        canHide: false
      }
    ];

    for (const key of visiblePropertyKeys) {
      if (key === 'title') continue;
      if (key === 'status') {
        list.push({
          key: 'status',
          label: propByKey.get('status')?.name || CORE_PROPERTY_LABELS.status!,
          calcKind: 'status',
          canHide: true
        });
      } else if (key === 'priority') {
        list.push({
          key: 'priority',
          label: propByKey.get('priority')?.name || CORE_PROPERTY_LABELS.priority!,
          calcKind: 'priority',
          canHide: true
        });
      } else if (key === 'assignee') {
        list.push({
          key: 'assignee',
          label: propByKey.get('assignee')?.name || CORE_PROPERTY_LABELS.assignee!,
          calcKind: 'assignee',
          canHide: true
        });
      } else if (key === 'start_date') {
        list.push({
          key: 'start_date',
          label: CORE_PROPERTY_LABELS.start_date!,
          calcKind: 'date',
          canHide: true
        });
      } else if (key === 'due_date') {
        list.push({
          key: 'due_date',
          label: propByKey.get('due_date')?.name || CORE_PROPERTY_LABELS.due_date!,
          calcKind: 'date',
          canHide: true
        });
      } else {
        const customProp = propByKey.get(key);
        if (customProp && !customProp.isSystem) {
          list.push({
            key: customProp.key,
            label: customProp.name,
            calcKind: customProp.type === 'status' ? 'select' : customProp.type,
            customProp,
            canHide: true
          });
        }
      }
    }

    return list;
  }, [visiblePropertyKeys, propByKey]);

  // Column resize pointer lifecycle with guaranteed cleanup on pointerup/cancel/unmount
  const colResizeCleanupRef = useRef<(() => void) | null>(null);
  const justResizedColRef = useRef(false);

  useEffect(() => {
    return () => {
      colResizeCleanupRef.current?.();
      colResizeCleanupRef.current = null;
    };
  }, [databaseId]);

  const startColumnResize = (
    e: React.PointerEvent<HTMLDivElement>,
    colKey: string,
    startWidth: number
  ) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    colResizeCleanupRef.current?.();

    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const startX = e.clientX;

    const handlePointerMove = (ev: PointerEvent) => {
      const next = clampColumnWidth(startWidth + (ev.clientX - startX));
      onChangeColumnWidth(colKey, next);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerEnd);
      window.removeEventListener('pointercancel', handlePointerEnd);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      if (colResizeCleanupRef.current === cleanup) {
        colResizeCleanupRef.current = null;
      }
    };

    const handlePointerEnd = () => {
      cleanup();
      justResizedColRef.current = true;
      window.setTimeout(() => {
        justResizedColRef.current = false;
      }, 0);
    };

    colResizeCleanupRef.current = cleanup;
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerEnd);
    window.addEventListener('pointercancel', handlePointerEnd);
  };

  // Column header click menu state
  const [openHeaderMenu, setOpenHeaderMenu] = useState<{
    col: TableColumnSpec;
    anchorEl: HTMLElement;
  } | null>(null);
  const [renamePropDraft, setRenamePropDraft] = useState('');

  // Calculate menu state
  const [openCalcMenu, setOpenCalcMenu] = useState<{
    col: TableColumnSpec;
    anchorEl: HTMLElement;
  } | null>(null);

  // Batch bar popover state
  const [batchPopover, setBatchPopover] = useState<{
    kind: 'status' | 'priority' | 'assignee';
    anchorEl: HTMLElement;
  } | null>(null);

  // Close all table popovers when switching databases so no popover anchors to an unmounted node
  useEffect(() => {
    setOpenHeaderMenu(null);
    setOpenCalcMenu(null);
    setBatchPopover(null);
  }, [databaseId]);

  // Close batch bar popover whenever write permissions are lost or selection is cleared
  useEffect(() => {
    if (!canWrite || selectedRowIds.size === 0) {
      setBatchPopover(null);
    }
  }, [canWrite, selectedRowIds.size]);

  // Close column header/calc popovers if their column is hidden or deleted
  useEffect(() => {
    const colKeys = new Set(columns.map((c) => c.key));
    setOpenHeaderMenu((prev) => (prev && !colKeys.has(prev.col.key) ? null : prev));
    setOpenCalcMenu((prev) => (prev && !colKeys.has(prev.col.key) ? null : prev));
  }, [columns]);

  // Header Select-All checkbox indeterminate sync
  const headerCheckboxRef = useRef<HTMLInputElement | null>(null);
  const allVisibleSelected = items.length > 0 && items.every((i) => selectedRowIds.has(i.id));
  const someVisibleSelected =
    items.some((i) => selectedRowIds.has(i.id)) && !allVisibleSelected;

  useEffect(() => {
    if (headerCheckboxRef.current) {
      headerCheckboxRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  const handleToggleSelectAll = () => {
    if (!canWrite) return;
    if (allVisibleSelected) {
      onChangeSelectedRowIds(new Set());
    } else {
      onChangeSelectedRowIds(new Set(items.slice(0, BULK_ITEM_MAX_BATCH).map((i) => i.id)));
    }
  };

  const handleToggleRowSelect = (itemId: string) => {
    if (!canWrite) return;
    const next = new Set(selectedRowIds);
    if (next.has(itemId)) {
      next.delete(itemId);
    } else if (next.size < BULK_ITEM_MAX_BATCH) {
      next.add(itemId);
    }
    onChangeSelectedRowIds(next);
  };

  const resolvedWidths = useMemo(() => {
    const map: Record<string, number> = {};
    for (const col of columns) {
      const stored = columnWidths[col.key];
      map[col.key] =
        typeof stored === 'number' && Number.isFinite(stored)
          ? clampColumnWidth(stored)
          : getDefaultColumnWidth(col.key, col.customProp?.type);
    }
    return map;
  }, [columns, columnWidths]);

  const totalWidthPx = useMemo(() => {
    let sum = (canWrite ? 40 : 0) + 96 + (canWrite ? 44 : 0);
    for (const col of columns) {
      sum += resolvedWidths[col.key] ?? 160;
    }
    return sum;
  }, [columns, resolvedWidths, canWrite]);

  const totalColSpan = (canWrite ? 1 : 0) + columns.length + 1 + (canWrite ? 1 : 0);
  const todayUtc7 = getTodayDateOnlyUtc7();
  const selectedIdsArray = useMemo(() => Array.from(selectedRowIds), [selectedRowIds]);

  return (
    <div className="min-w-0 max-w-full">
      <div className="w-full max-w-full overflow-x-auto rounded-xl border border-line bg-bg">
        <table
          className="table-fixed border-collapse text-left text-sm"
          style={{ width: `${totalWidthPx}px`, minWidth: '100%' }}
        >
          <colgroup>
            {canWrite && <col style={{ width: '40px' }} />}
            {columns.map((col) => (
              <col key={col.key} style={{ width: `${resolvedWidths[col.key]}px` }} />
            ))}
            <col style={{ width: '96px' }} />
            {canWrite && <col style={{ width: '44px' }} />}
          </colgroup>

          <thead>
            <tr className="border-b border-line bg-surface text-xs font-medium text-muted">
              {canWrite && (
                <th className="w-10 px-2.5 py-2.5 text-center">
                  <input
                    ref={headerCheckboxRef}
                    type="checkbox"
                    aria-label="Chọn tất cả công việc hiển thị"
                    checked={allVisibleSelected}
                    disabled={items.length === 0}
                    onChange={handleToggleSelectAll}
                    className="h-4 w-4 cursor-pointer accent-accent disabled:opacity-40"
                  />
                </th>
              )}

              {columns.map((col) => {
                const colWidth = resolvedWidths[col.key] ?? 160;
                const activeSortDir = sortMap.get(col.key);
                const isMenuOpen = openHeaderMenu?.col.key === col.key;

                return (
                  <th
                    key={col.key}
                    data-col-key={col.key}
                    className="relative overflow-hidden px-3 py-2.5 select-none"
                  >
                    <button
                      type="button"
                      aria-haspopup="dialog"
                      aria-expanded={isMenuOpen}
                      aria-label={`Tùy chọn cột ${col.label}`}
                      onClick={(e) => {
                        if (justResizedColRef.current) return;
                        if (openHeaderMenu?.col.key === col.key) {
                          setOpenHeaderMenu(null);
                        } else {
                          setRenamePropDraft(col.customProp?.name ?? col.label);
                          setOpenHeaderMenu({ col, anchorEl: e.currentTarget });
                        }
                      }}
                      className="flex w-full min-w-0 items-center gap-1 rounded px-1 py-0.5 text-left font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink"
                    >
                      <span className="truncate">{col.label}</span>
                      {activeSortDir === 'asc' && (
                        <ArrowUp className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
                      )}
                      {activeSortDir === 'desc' && (
                        <ArrowDown className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
                      )}
                    </button>

                    {/* Column Width Drag-Resize Handle */}
                    <div
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={`Thay đổi độ rộng cột ${col.label}`}
                      aria-valuemin={TABLE_COL_WIDTH_MIN}
                      aria-valuemax={TABLE_COL_WIDTH_MAX}
                      aria-valuenow={colWidth}
                      tabIndex={0}
                      onClick={(e) => e.stopPropagation()}
                      onPointerDown={(e) => startColumnResize(e, col.key, colWidth)}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        onResetColumnWidth(col.key);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'ArrowLeft') {
                          e.preventDefault();
                          e.stopPropagation();
                          onChangeColumnWidth(col.key, clampColumnWidth(colWidth - 16));
                        } else if (e.key === 'ArrowRight') {
                          e.preventDefault();
                          e.stopPropagation();
                          onChangeColumnWidth(col.key, clampColumnWidth(colWidth + 16));
                        }
                      }}
                      className="absolute inset-y-0 right-0 z-10 w-2 cursor-col-resize select-none touch-none hover:bg-accent/40 active:bg-accent focus:bg-accent/50 focus:outline-none"
                    />
                  </th>
                );
              })}

              <th className="px-3 py-2.5 text-right">Thảo luận</th>
              {canWrite && (
                <th className="w-11 px-2 py-2.5 text-center">
                  <button
                    type="button"
                    aria-label="Thêm cột thuộc tính"
                    title="Thêm thuộc tính mới"
                    onClick={onOpenAddProperty}
                    className="inline-flex h-9 w-9 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-hover hover:text-ink sm:h-7 sm:w-7"
                  >
                    <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                  </button>
                </th>
              )}
            </tr>
          </thead>

          <tbody className="divide-y divide-line">
            {items.length === 0 ? (
              <tr>
                <td colSpan={totalColSpan} className="px-4 py-10 text-center text-sm text-muted">
                  <Filter className="mx-auto mb-2 h-5 w-5 opacity-50" />
                  Không có task nào phù hợp bộ lọc hiện tại.
                </td>
              </tr>
            ) : (
              items.map((item) => {
                const st = statusMap.get(item.statusKey);
                const pr = priorityMap.get(item.priorityKey);
                const isRowPending = pendingItemIds.has(item.id);
                const rowDisabled = item.isLocked || isRowPending;
                const customMap = extractCustomValuesMap(item.customValues, properties);
                const dueYmd = extractDateOnlyInput(item.dueDate);
                const isOverdue = Boolean(dueYmd && item.statusKey !== 'done' && dueYmd < todayUtc7);
                const isSelected = canWrite && selectedRowIds.has(item.id);

                const openCell = (colKey: string, el: HTMLElement) => {
                  if (rowDisabled || !canWrite) return;
                  onToggleCellPopover(item.id, colKey, el);
                };

                return (
                  <tr
                    key={item.id}
                    className={`group/row transition-colors hover:bg-surface/80 ${
                      isSelected ? 'bg-accent-soft/40' : ''
                    }`}
                  >
                    {canWrite && (
                      <td className="w-10 px-2.5 py-2.5 text-center">
                        <input
                          type="checkbox"
                          aria-label={`Chọn công việc ${item.title}`}
                          checked={isSelected}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => handleToggleRowSelect(item.id)}
                          className="h-4 w-4 cursor-pointer accent-accent"
                        />
                      </td>
                    )}

                    {columns.map((col) => {
                      if (col.key === 'title') {
                        return (
                          <td key="title" className="overflow-hidden px-3 py-2.5">
                            {editingTitleItemId === item.id ? (
                              <input
                                autoFocus
                                type="text"
                                aria-label={`Nhập tiêu đề cho ${item.title}`}
                                value={editingTitleDraft}
                                onChange={(e) => onChangeTitleDraft(e.target.value)}
                                onBlur={() => onCommitInlineTitle(item)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    onCommitInlineTitle(item);
                                  } else if (e.key === 'Escape') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    onCancelInlineTitle();
                                  }
                                }}
                                className="w-full rounded bg-bg px-2 py-1 text-sm font-medium text-ink ring-1 ring-accent focus:outline-none"
                              />
                            ) : (
                              <div className="flex min-w-0 items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => onSelectItem(item.id)}
                                  onDoubleClick={() => {
                                    if (canWrite && !rowDisabled) {
                                      onStartEditTitle(item);
                                    }
                                  }}
                                  className="flex min-w-0 items-center gap-2 text-left font-medium text-ink hover:text-accent"
                                >
                                  <span className="truncate">{item.title}</span>
                                  {item.isLocked && <Lock className="h-3.5 w-3.5 shrink-0 text-warning" />}
                                </button>
                                {canWrite && !rowDisabled && (
                                  <button
                                    type="button"
                                    aria-label={`Sửa tiêu đề cho ${item.title}`}
                                    onClick={() => onStartEditTitle(item)}
                                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded text-muted opacity-100 transition-opacity transition-colors hover:bg-surface-hover hover:text-ink sm:h-7 sm:w-7 sm:opacity-0 sm:group-hover/row:opacity-100 sm:focus-visible:opacity-100"
                                  >
                                    <Edit3 className="h-3 w-3" />
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                        );
                      }

                      if (col.key === 'status') {
                        return (
                          <td key="status" className="overflow-hidden px-3 py-2.5">
                            {canWrite && !item.isLocked ? (
                              <button
                                type="button"
                                aria-label={`Đổi trạng thái cho ${item.title}`}
                                aria-haspopup="listbox"
                                aria-expanded={
                                  activeTableCell?.itemId === item.id &&
                                  activeTableCell?.colKey === 'status'
                                }
                                data-value={item.statusKey}
                                disabled={rowDisabled}
                                onClick={(e) => openCell('status', e.currentTarget)}
                                className="inline-flex min-h-[28px] max-w-full items-center rounded px-1 py-0.5 transition-colors hover:bg-surface-hover focus:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
                              >
                                <Badge color={st?.color ?? 'slate'}>{st?.label ?? item.statusKey}</Badge>
                              </button>
                            ) : (
                              <Badge color={st?.color ?? 'slate'}>{st?.label ?? item.statusKey}</Badge>
                            )}
                          </td>
                        );
                      }

                      if (col.key === 'priority') {
                        return (
                          <td key="priority" className="overflow-hidden px-3 py-2.5">
                            {canWrite && !item.isLocked ? (
                              <button
                                type="button"
                                aria-label={`Đổi ưu tiên cho ${item.title}`}
                                aria-haspopup="listbox"
                                aria-expanded={
                                  activeTableCell?.itemId === item.id &&
                                  activeTableCell?.colKey === 'priority'
                                }
                                data-value={item.priorityKey}
                                disabled={rowDisabled}
                                onClick={(e) => openCell('priority', e.currentTarget)}
                                className="inline-flex min-h-[28px] max-w-full items-center rounded px-1 py-0.5 transition-colors hover:bg-surface-hover focus:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
                              >
                                <Badge color={pr?.color ?? 'slate'}>{pr?.label ?? item.priorityKey}</Badge>
                              </button>
                            ) : (
                              <Badge color={pr?.color ?? 'slate'}>{pr?.label ?? item.priorityKey}</Badge>
                            )}
                          </td>
                        );
                      }

                      if (col.key === 'assignee') {
                        return (
                          <td key="assignee" className="overflow-hidden px-3 py-2.5 text-xs text-ink">
                            {canWrite && !item.isLocked ? (
                              <button
                                type="button"
                                aria-label={`Đổi người phụ trách cho ${item.title}`}
                                aria-haspopup="listbox"
                                aria-expanded={
                                  activeTableCell?.itemId === item.id &&
                                  activeTableCell?.colKey === 'assignee'
                                }
                                data-value={item.assigneeId ?? ''}
                                disabled={rowDisabled}
                                onClick={(e) => openCell('assignee', e.currentTarget)}
                                className="inline-flex min-h-[28px] max-w-full items-center gap-1.5 rounded px-1.5 py-0.5 text-left transition-colors hover:bg-surface-hover focus:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
                              >
                                {item.assignee ? (
                                  <>
                                    <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[10px] font-semibold text-accent">
                                      {getInitials(item.assignee.displayName)}
                                    </span>
                                    <span className="truncate">{item.assignee.displayName}</span>
                                  </>
                                ) : (
                                  <span className="text-muted">—</span>
                                )}
                              </button>
                            ) : item.assignee ? (
                              <span className="inline-flex max-w-full items-center gap-1.5">
                                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[10px] font-semibold text-accent">
                                  {getInitials(item.assignee.displayName)}
                                </span>
                                <span className="truncate">{item.assignee.displayName}</span>
                              </span>
                            ) : (
                              <span className="text-muted">—</span>
                            )}
                          </td>
                        );
                      }

                      if (col.key === 'start_date') {
                        return (
                          <td key="start_date" className="overflow-hidden px-3 py-2.5 text-xs text-muted tabular-nums">
                            {canWrite && !item.isLocked ? (
                              <button
                                type="button"
                                aria-label={`Đổi ngày bắt đầu cho ${item.title}`}
                                aria-expanded={
                                  activeTableCell?.itemId === item.id &&
                                  activeTableCell?.colKey === 'startDate'
                                }
                                data-value={extractDateOnlyInput(item.startDate)}
                                disabled={rowDisabled}
                                onClick={(e) => openCell('startDate', e.currentTarget)}
                                className="inline-flex min-h-[28px] items-center rounded px-1.5 py-0.5 text-xs tabular-nums transition-colors hover:bg-surface-hover focus:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
                              >
                                {item.startDate ? (
                                  <span className="text-ink">{formatDateOnlyVi(item.startDate)}</span>
                                ) : (
                                  <span className="text-muted">—</span>
                                )}
                              </button>
                            ) : item.startDate ? (
                              formatDateOnlyVi(item.startDate)
                            ) : (
                              '—'
                            )}
                          </td>
                        );
                      }

                      if (col.key === 'due_date') {
                        return (
                          <td key="due_date" className="overflow-hidden px-3 py-2.5 text-xs text-muted tabular-nums">
                            {canWrite && !item.isLocked ? (
                              <button
                                type="button"
                                aria-label={`Đổi hạn hoàn thành cho ${item.title}`}
                                aria-expanded={
                                  activeTableCell?.itemId === item.id &&
                                  activeTableCell?.colKey === 'dueDate'
                                }
                                data-value={extractDateOnlyInput(item.dueDate)}
                                disabled={rowDisabled}
                                onClick={(e) => openCell('dueDate', e.currentTarget)}
                                className="inline-flex min-h-[28px] items-center rounded px-1.5 py-0.5 text-xs tabular-nums transition-colors hover:bg-surface-hover focus:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
                              >
                                {item.dueDate ? (
                                  <span className={isOverdue ? 'font-medium text-danger' : 'text-ink'}>
                                    {formatDateOnlyVi(item.dueDate)}
                                  </span>
                                ) : (
                                  <span className="text-muted">—</span>
                                )}
                              </button>
                            ) : item.dueDate ? (
                              formatDateOnlyVi(item.dueDate)
                            ) : (
                              '—'
                            )}
                          </td>
                        );
                      }

                      // Custom property cell
                      const prop = col.customProp!;
                      const val = customMap[prop.key];

                      if (!canWrite || item.isLocked) {
                        if (prop.type === 'checkbox') {
                          return (
                            <td key={prop.id} className="overflow-hidden px-3 py-2.5 text-xs text-muted">
                              {val ? 'Có' : 'Không'}
                            </td>
                          );
                        }
                        if (prop.type === 'person') {
                          const person = typeof val === 'string' ? memberMap.get(val) : undefined;
                          return (
                            <td key={prop.id} className="overflow-hidden px-3 py-2.5 text-xs text-ink">
                              {person ? (
                                <span className="inline-flex max-w-full items-center gap-1.5">
                                  <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[10px] font-semibold text-accent">
                                    {getInitials(person.displayName)}
                                  </span>
                                  <span className="truncate">{person.displayName}</span>
                                </span>
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </td>
                          );
                        }
                        if (prop.type === 'select' || prop.type === 'status') {
                          const opts = prop.configJson.options ?? [];
                          const matched = typeof val === 'string' ? opts.find((o) => o.key === val) : undefined;
                          return (
                            <td key={prop.id} className="overflow-hidden px-3 py-2.5 text-xs">
                              {matched ? (
                                <Badge color={matched.color}>{matched.label}</Badge>
                              ) : typeof val === 'string' && val ? (
                                <Badge color="slate">{val}</Badge>
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </td>
                          );
                        }
                        if (prop.type === 'multi_select') {
                          const opts = prop.configJson.options ?? [];
                          const selectedKeys = Array.isArray(val) ? val : [];
                          return (
                            <td key={prop.id} className="overflow-hidden px-3 py-2.5 text-xs">
                              {selectedKeys.length === 0 ? (
                                <span className="text-muted">—</span>
                              ) : (
                                <div className="flex flex-wrap gap-1">
                                  {selectedKeys.map((k) => {
                                    const opt = opts.find((o) => o.key === k);
                                    return (
                                      <Badge key={k} color={opt?.color ?? 'slate'}>
                                        {opt?.label ?? k}
                                      </Badge>
                                    );
                                  })}
                                </div>
                              )}
                            </td>
                          );
                        }
                        if (prop.type === 'date') {
                          const formatted = typeof val === 'string' ? formatDateOnlyVi(val) : '';
                          return (
                            <td key={prop.id} className="overflow-hidden px-3 py-2.5 text-xs text-muted">
                              {formatted || '—'}
                            </td>
                          );
                        }
                        if (prop.type === 'url' && typeof val === 'string' && val && isSafeHttpUrl(val)) {
                          return (
                            <td key={prop.id} className="overflow-hidden px-3 py-2.5 text-xs">
                              <a
                                href={val}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="block truncate text-accent underline hover:opacity-80"
                              >
                                {val}
                              </a>
                            </td>
                          );
                        }
                        const display =
                          val !== null && val !== undefined && val !== '' ? String(val) : '—';
                        return (
                          <td key={prop.id} className="overflow-hidden truncate px-3 py-2.5 text-xs text-muted">
                            {display}
                          </td>
                        );
                      }

                      if (prop.type === 'checkbox') {
                        return (
                          <td key={prop.id} className="overflow-hidden px-3 py-2.5">
                            <input
                              type="checkbox"
                              aria-label={`${prop.name} cho ${item.title}`}
                              disabled={rowDisabled}
                              checked={Boolean(val)}
                              onChange={(e) => {
                                void Promise.resolve(
                                  onCommitCustomValue(item, prop, e.target.checked)
                                ).catch(() => undefined);
                              }}
                              className="h-4 w-4 cursor-pointer accent-accent disabled:opacity-50"
                            />
                          </td>
                        );
                      }

                      if (prop.type === 'select' || prop.type === 'status') {
                        const opts = prop.configJson.options ?? [];
                        const matched = typeof val === 'string' ? opts.find((o) => o.key === val) : undefined;
                        return (
                          <td key={prop.id} className="overflow-hidden px-3 py-2.5">
                            <button
                              type="button"
                              aria-label={`${prop.name} cho ${item.title}`}
                              aria-haspopup="listbox"
                              aria-expanded={
                                activeTableCell?.itemId === item.id &&
                                activeTableCell?.colKey === `custom:${prop.key}`
                              }
                              data-value={typeof val === 'string' ? val : ''}
                              disabled={rowDisabled}
                              onClick={(e) => openCell(`custom:${prop.key}`, e.currentTarget)}
                              className="inline-flex min-h-[28px] max-w-full items-center rounded px-1 py-0.5 text-xs transition-colors hover:bg-surface-hover focus:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
                            >
                              {matched ? (
                                <Badge color={matched.color}>{matched.label}</Badge>
                              ) : typeof val === 'string' && val ? (
                                <Badge color="slate">{val}</Badge>
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </button>
                          </td>
                        );
                      }

                      if (prop.type === 'multi_select') {
                        const opts = prop.configJson.options ?? [];
                        const selected = Array.isArray(val) ? val : [];
                        return (
                          <td key={prop.id} className="overflow-hidden px-3 py-2.5">
                            <button
                              type="button"
                              aria-label={`${prop.name} cho ${item.title}`}
                              aria-haspopup="listbox"
                              aria-expanded={
                                activeTableCell?.itemId === item.id &&
                                activeTableCell?.colKey === `custom:${prop.key}`
                              }
                              data-value={selected.join(',')}
                              disabled={rowDisabled}
                              onClick={(e) => openCell(`custom:${prop.key}`, e.currentTarget)}
                              className="inline-flex min-h-[28px] max-w-full flex-wrap items-center gap-1 rounded px-1 py-0.5 text-xs transition-colors hover:bg-surface-hover focus:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
                            >
                              {selected.length === 0 ? (
                                <span className="text-muted">—</span>
                              ) : (
                                selected.map((k) => {
                                  const opt = opts.find((o) => o.key === k);
                                  return (
                                    <Badge key={k} color={opt?.color ?? 'slate'}>
                                      {opt?.label ?? k}
                                    </Badge>
                                  );
                                })
                              )}
                            </button>
                          </td>
                        );
                      }

                      if (prop.type === 'person') {
                        const person = typeof val === 'string' ? memberMap.get(val) : undefined;
                        return (
                          <td key={prop.id} className="overflow-hidden px-3 py-2.5">
                            <button
                              type="button"
                              aria-label={`${prop.name} cho ${item.title}`}
                              aria-haspopup="listbox"
                              aria-expanded={
                                activeTableCell?.itemId === item.id &&
                                activeTableCell?.colKey === `custom:${prop.key}`
                              }
                              data-value={typeof val === 'string' ? val : ''}
                              disabled={rowDisabled}
                              onClick={(e) => openCell(`custom:${prop.key}`, e.currentTarget)}
                              className="inline-flex min-h-[28px] max-w-full items-center gap-1.5 rounded px-1.5 py-0.5 text-xs text-ink transition-colors hover:bg-surface-hover focus:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
                            >
                              {person ? (
                                <>
                                  <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[10px] font-semibold text-accent">
                                    {getInitials(person.displayName)}
                                  </span>
                                  <span className="truncate">{person.displayName}</span>
                                </>
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </button>
                          </td>
                        );
                      }

                      if (prop.type === 'date') {
                        const formatted = typeof val === 'string' ? formatDateOnlyVi(val) : '';
                        return (
                          <td key={prop.id} className="overflow-hidden px-3 py-2.5">
                            <button
                              type="button"
                              aria-label={`${prop.name} cho ${item.title}`}
                              aria-expanded={
                                activeTableCell?.itemId === item.id &&
                                activeTableCell?.colKey === `custom:${prop.key}`
                              }
                              data-value={typeof val === 'string' ? extractDateOnlyInput(val) : ''}
                              disabled={rowDisabled}
                              onClick={(e) => openCell(`custom:${prop.key}`, e.currentTarget)}
                              className="inline-flex min-h-[28px] items-center rounded px-1.5 py-0.5 text-xs tabular-nums transition-colors hover:bg-surface-hover focus:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
                            >
                              {formatted ? (
                                <span className="text-ink">{formatted}</span>
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </button>
                          </td>
                        );
                      }

                      const initialStr = val === null || val === undefined ? '' : String(val);
                      return (
                        <td key={prop.id} className="overflow-hidden px-3 py-2.5">
                          <TableCustomInputCell
                            key={`${item.id}-${prop.key}`}
                            item={item}
                            prop={prop}
                            initialStr={initialStr}
                            rowDisabled={rowDisabled}
                            onCommit={(nextVal) => onCommitCustomValue(item, prop, nextVal)}
                            onValidationError={onValidationError}
                          />
                        </td>
                      );
                    })}

                    <td className="px-3 py-2.5 text-right text-xs text-muted">
                      <span className="inline-flex items-center gap-1">
                        <MessageSquare className="h-3.5 w-3.5" />
                        {item.openCommentCount}
                      </span>
                    </td>

                    {canWrite && <td className="w-11 px-2 py-2.5" />}
                  </tr>
                );
              })
            )}
          </tbody>

          {/* Single <tfoot> holding BOTH + Tạo mới (canWrite) AND Calculate Footer Row (F29) */}
          <tfoot className="border-t border-line">
            {canWrite && (
              <tr>
                <td colSpan={totalColSpan} className="px-3 py-2">
                  {tableAddingRow ? (
                    <input
                      autoFocus
                      type="text"
                      aria-label="Tiêu đề công việc mới"
                      value={tableNewTitle}
                      onChange={(e) => onChangeTableNewTitle(e.target.value)}
                      onBlur={() => void onCommitTableInlineCreate()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void onCommitTableInlineCreate();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          e.stopPropagation();
                          onCancelTableInlineCreate();
                        }
                      }}
                      placeholder="Nhập tên công việc rồi nhấn Enter..."
                      className="w-full max-w-md rounded bg-bg px-2.5 py-1.5 text-sm text-ink ring-1 ring-accent placeholder:text-[var(--color-placeholder)] focus:outline-none"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={onStartTableInlineCreate}
                      className="flex min-h-[36px] w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink sm:min-h-0"
                    >
                      <span>+ Tạo mới</span>
                    </button>
                  )}
                </td>
              </tr>
            )}

            {/* F29 Calculate Footer Row */}
            <tr
              data-testid="table-calculate-row"
              className="border-t border-line bg-surface/50 text-xs text-muted"
            >
              {canWrite && <td className="w-10 px-2 py-2" />}
              {columns.map((col) => {
                const mode = columnCalculations[col.key] ?? 'none';
                const computed = computeColumnCalculation(items, col.key, col.calcKind, mode);
                const isCalcOpen = openCalcMenu?.col.key === col.key;

                return (
                  <td key={col.key} className="overflow-hidden px-3 py-1.5">
                    <button
                      type="button"
                      aria-haspopup="dialog"
                      aria-expanded={isCalcOpen}
                      aria-label={`Tính toán cột ${col.label}`}
                      data-testid={`table-calc-cell-${col.key}`}
                      onClick={(e) => {
                        const target = e.currentTarget;
                        setOpenCalcMenu((prev) =>
                          prev?.col.key === col.key ? null : { col, anchorEl: target }
                        );
                      }}
                      className="flex min-h-[28px] w-full min-w-0 items-center gap-1 rounded px-1.5 py-1 text-left transition-colors hover:bg-surface-hover hover:text-ink"
                    >
                      {computed ? (
                        <span className="truncate tabular-nums">
                          <span className="text-muted">{computed.prefix}: </span>
                          <span className="font-semibold text-ink">{computed.formattedValue}</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 truncate text-[11px] text-muted/80">
                          <Calculator className="h-3 w-3 shrink-0 opacity-70" aria-hidden="true" />
                          <span className="truncate">Tính toán</span>
                        </span>
                      )}
                    </button>
                  </td>
                );
              })}
              <td className="px-3 py-2" />
              {canWrite && <td className="w-11 px-2 py-2" />}
            </tr>
          </tfoot>
        </table>
      </div>

      {/* F29 Sticky Batch Actions Bar (Non-Viewer only when >=1 row selected) */}
      {canWrite && selectedRowIds.size > 0 && (
        <div
          role="region"
          aria-label="Thao tác hàng loạt"
          data-testid="table-batch-bar"
          className="pointer-events-none sticky bottom-3 z-30 mt-3 flex justify-center px-2"
        >
          <div className="pointer-events-auto flex max-w-[calc(100vw-2rem)] flex-wrap items-center gap-1.5 rounded-xl border border-line bg-bg px-3 py-2 text-xs text-ink shadow-xl">
            <span className="mr-1 font-semibold text-ink tabular-nums">
              Đã chọn {selectedRowIds.size} mục
            </span>

            <button
              type="button"
              disabled={isBulkPending}
              onClick={(e) => {
                const target = e.currentTarget;
                setBatchPopover((prev) =>
                  prev?.kind === 'status' ? null : { kind: 'status', anchorEl: target }
                );
              }}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1 font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
            >
              <span>Đổi trạng thái</span>
            </button>

            <button
              type="button"
              disabled={isBulkPending}
              onClick={(e) => {
                const target = e.currentTarget;
                setBatchPopover((prev) =>
                  prev?.kind === 'priority' ? null : { kind: 'priority', anchorEl: target }
                );
              }}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1 font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
            >
              <span>Đổi độ ưu tiên</span>
            </button>

            <button
              type="button"
              disabled={isBulkPending}
              onClick={(e) => {
                const target = e.currentTarget;
                setBatchPopover((prev) =>
                  prev?.kind === 'assignee' ? null : { kind: 'assignee', anchorEl: target }
                );
              }}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1 font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
            >
              <User className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
              <span>Đổi người phụ trách</span>
            </button>

            <button
              type="button"
              disabled={isBulkPending}
              onClick={() => {
                setBatchPopover(null);
                onRequestBulkDelete(selectedIdsArray);
              }}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-danger/30 bg-danger-soft px-2.5 py-1 font-medium text-danger hover:opacity-90 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Xóa hàng loạt</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setBatchPopover(null);
                onChangeSelectedRowIds(new Set());
              }}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-lg px-2 py-1 text-muted hover:bg-surface-hover hover:text-ink"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Bỏ chọn</span>
            </button>
          </div>
        </div>
      )}

      {/* Column Header Click Menu Popover */}
      {openHeaderMenu && (
        <AnchoredPopover
          anchorEl={openHeaderMenu.anchorEl}
          onClose={() => setOpenHeaderMenu(null)}
          width={236}
          maxHeight={340}
          className="p-2"
        >
          <div
            role="dialog"
            aria-label={`Menu cột ${openHeaderMenu.col.label}`}
            data-testid="column-header-menu"
            className="space-y-1.5 text-xs text-ink"
          >
            {canWrite && openHeaderMenu.col.customProp && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const customProp = openHeaderMenu.col.customProp;
                  if (!customProp) return;
                  const trimmed = renamePropDraft.trim();
                  if (!trimmed || trimmed === customProp.name) return;
                  void Promise.resolve()
                    .then(() => onRenameProperty(customProp.id, trimmed))
                    .then(
                      () => setOpenHeaderMenu(null),
                      () => undefined
                    );
                }}
                className="flex items-center gap-1 border-b border-line pb-2"
              >
                <input
                  type="text"
                  aria-label="Đổi tên thuộc tính"
                  value={renamePropDraft}
                  maxLength={80}
                  onChange={(e) => setRenamePropDraft(e.target.value)}
                  className="min-w-0 flex-1 rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent"
                />
                <button
                  type="submit"
                  disabled={
                    !renamePropDraft.trim() ||
                    renamePropDraft.trim() === openHeaderMenu.col.customProp.name
                  }
                  className="rounded-md bg-accent px-2 py-1 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-40"
                >
                  Lưu
                </button>
              </form>
            )}

            <button
              type="button"
              onClick={() => {
                onSortColumn(openHeaderMenu.col.key, 'asc');
                setOpenHeaderMenu(null);
              }}
              className="flex min-h-[32px] w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-ink hover:bg-surface-hover"
            >
              <ArrowUp className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
              <span>Sắp xếp tăng dần (A → Z)</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onSortColumn(openHeaderMenu.col.key, 'desc');
                setOpenHeaderMenu(null);
              }}
              className="flex min-h-[32px] w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-ink hover:bg-surface-hover"
            >
              <ArrowDown className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
              <span>Sắp xếp giảm dần (Z → A)</span>
            </button>

            {openHeaderMenu.col.canHide && (
              <button
                type="button"
                onClick={() => {
                  onHideColumn(openHeaderMenu.col.key);
                  setOpenHeaderMenu(null);
                }}
                className="flex min-h-[32px] w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-ink hover:bg-surface-hover"
              >
                <EyeOff className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                <span>Ẩn khỏi chế độ xem</span>
              </button>
            )}

            {canWrite && openHeaderMenu.col.customProp && (
              <div className="border-t border-line pt-1">
                <button
                  type="button"
                  onClick={() => {
                    const prop = openHeaderMenu.col.customProp!;
                    setOpenHeaderMenu(null);
                    onRequestDeleteProperty(prop);
                  }}
                  className="flex min-h-[32px] w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-danger hover:bg-danger-soft"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Xóa thuộc tính</span>
                </button>
              </div>
            )}
          </div>
        </AnchoredPopover>
      )}

      {/* Calculate Footer Menu Popover */}
      {openCalcMenu && (
        <AnchoredPopover
          anchorEl={openCalcMenu.anchorEl}
          onClose={() => setOpenCalcMenu(null)}
          width={216}
          maxHeight={340}
          className="p-1.5"
        >
          <div
            role="listbox"
            aria-label={`Chọn phép tính cho ${openCalcMenu.col.label}`}
            data-testid="calculate-mode-popover"
            className="space-y-0.5 text-xs text-ink"
          >
            {getAvailableCalculationsForColumn(openCalcMenu.col.calcKind).map((mode) => {
              const active = (columnCalculations[openCalcMenu.col.key] ?? 'none') === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-calc-mode={mode}
                  onClick={() => {
                    onChangeColumnCalculation(openCalcMenu.col.key, mode);
                    setOpenCalcMenu(null);
                  }}
                  className={`flex min-h-[32px] w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                    active
                      ? 'bg-accent-soft font-medium text-accent'
                      : 'text-ink hover:bg-surface-hover'
                  }`}
                >
                  <span>{getCalculationLabel(mode, openCalcMenu.col.calcKind)}</span>
                  {active && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </AnchoredPopover>
      )}

      {/* Batch Action Pickers */}
      {canWrite && selectedRowIds.size > 0 && batchPopover?.kind === 'status' && (
        <SelectOptionPopover
          anchorEl={batchPopover.anchorEl}
          options={statusOptions}
          value={null}
          ariaLabel="Đổi trạng thái hàng loạt"
          onSelect={(key) => {
            if (key) onBulkUpdateStatus(selectedIdsArray, key);
            setBatchPopover(null);
          }}
          onClose={() => setBatchPopover(null)}
        />
      )}

      {canWrite && selectedRowIds.size > 0 && batchPopover?.kind === 'priority' && (
        <SelectOptionPopover
          anchorEl={batchPopover.anchorEl}
          options={priorityOptions}
          value={null}
          ariaLabel="Đổi độ ưu tiên hàng loạt"
          onSelect={(key) => {
            if (key) onBulkUpdatePriority(selectedIdsArray, key);
            setBatchPopover(null);
          }}
          onClose={() => setBatchPopover(null)}
        />
      )}

      {canWrite && selectedRowIds.size > 0 && batchPopover?.kind === 'assignee' && (
        <PersonPopover
          anchorEl={batchPopover.anchorEl}
          members={members}
          value={null}
          ariaLabel="Đổi người phụ trách hàng loạt"
          onSelect={(userId) => {
            onBulkUpdateAssignee(selectedIdsArray, userId);
            setBatchPopover(null);
          }}
          onClose={() => setBatchPopover(null)}
        />
      )}
    </div>
  );
}
