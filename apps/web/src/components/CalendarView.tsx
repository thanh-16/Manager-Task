import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent
} from '@dnd-kit/core';
import {
  CalendarDays,
  CalendarPlus,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Lock,
  Plus,
  X
} from 'lucide-react';
import {
  addDaysDateOnly,
  extractDateOnlyInput,
  formatDateOnlyVi,
  getIsoWeekBoundsDateOnly,
  getTodayDateOnlyUtc7,
  normalizeDateOnlyToIso,
  type DatabaseViewCalendarMode
} from '@teamdesk/shared';
import type {
  DatabaseItemSummaryDto,
  DatabasePropertyDto,
  MemberDto,
  SelectOptionDto
} from '../lib/api';
import { AnchoredPopover } from './PropertyPickers';
import { PropertyValueChip } from './database/PropertyValueChip';

export interface CalendarReschedulePatch {
  startDate?: string | null;
  dueDate?: string | null;
}

export interface CalendarViewProps {
  items: DatabaseItemSummaryDto[];
  properties: DatabasePropertyDto[];
  statusOptions: SelectOptionDto[];
  priorityOptions: SelectOptionDto[];
  members: MemberDto[];
  visiblePropertyKeys: string[];
  canWrite: boolean;
  calendarMode?: DatabaseViewCalendarMode;
  onChangeCalendarMode?: (mode: DatabaseViewCalendarMode) => void;
  onSelectItem: (itemId: string) => void;
  onRescheduleItem?: (
    item: DatabaseItemSummaryDto,
    patch: CalendarReschedulePatch
  ) => Promise<unknown> | void;
  onQuickCreateOnDate?: (title: string, dateIso: string) => Promise<unknown> | void;
}

const MS_PER_DAY = 86_400_000;

const WEEKDAY_HEADERS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'] as const;

const PILL_STYLES: Record<SelectOptionDto['color'], string> = {
  slate:
    'bg-[var(--timeline-slate-bg)] border-[var(--timeline-slate-border)] text-[var(--timeline-slate-text)] hover:border-[var(--timeline-slate-border-hover)]',
  blue:
    'bg-[var(--timeline-blue-bg)] border-[var(--timeline-blue-border)] text-[var(--timeline-blue-text)] hover:border-[var(--timeline-blue-border-hover)]',
  amber:
    'bg-[var(--timeline-amber-bg)] border-[var(--timeline-amber-border)] text-[var(--timeline-amber-text)] hover:border-[var(--timeline-amber-border-hover)]',
  purple:
    'bg-[var(--timeline-purple-bg)] border-[var(--timeline-purple-border)] text-[var(--timeline-purple-text)] hover:border-[var(--timeline-purple-border-hover)]',
  emerald:
    'bg-[var(--timeline-emerald-bg)] border-[var(--timeline-emerald-border)] text-[var(--timeline-emerald-text)] hover:border-[var(--timeline-emerald-border-hover)]',
  rose:
    'bg-[var(--timeline-rose-bg)] border-[var(--timeline-rose-border)] text-[var(--timeline-rose-text)] hover:border-[var(--timeline-rose-border-hover)]'
};

const DOT_STYLES: Record<SelectOptionDto['color'], string> = {
  slate: 'bg-[var(--kanban-slate-dot)]',
  blue: 'bg-[var(--kanban-blue-dot)]',
  amber: 'bg-[var(--kanban-amber-dot)]',
  purple: 'bg-[var(--kanban-purple-dot)]',
  emerald: 'bg-[var(--kanban-emerald-dot)]',
  rose: 'bg-[var(--kanban-rose-dot)]'
};

function ymdToDayIndex(ymd: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return Math.floor(Date.UTC(year, month - 1, day) / MS_PER_DAY);
}

function parseYmdParts(ymd: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return { year: 2026, month: 1, day: 1 };
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3])
  };
}

function formatYmdParts(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function shiftMonthFirstDay(anchorYmd: string, deltaMonths: number): string {
  const { year, month } = parseYmdParts(anchorYmd);
  const dt = new Date(Date.UTC(year, month - 1 + deltaMonths, 1));
  return formatYmdParts(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 1);
}

function getMonthGridDays(anchorYmd: string): Array<{ ymd: string; day: number; inMonth: boolean; isWeekend: boolean }> {
  const { year, month } = parseYmdParts(anchorYmd);
  const firstOfMonth = formatYmdParts(year, month, 1);
  const lastDate = new Date(Date.UTC(year, month, 0));
  const lastOfMonth = formatYmdParts(
    lastDate.getUTCFullYear(),
    lastDate.getUTCMonth() + 1,
    lastDate.getUTCDate()
  );
  const gridStart = getIsoWeekBoundsDateOnly(firstOfMonth).weekStart;
  const gridEnd = getIsoWeekBoundsDateOnly(lastOfMonth).weekEnd;

  const days: Array<{ ymd: string; day: number; inMonth: boolean; isWeekend: boolean }> = [];
  let cursor = gridStart;
  for (let i = 0; i < 42; i += 1) {
    const parts = parseYmdParts(cursor);
    const dt = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
    const dow = dt.getUTCDay();
    days.push({
      ymd: cursor,
      day: parts.day,
      inMonth: parts.year === year && parts.month === month,
      isWeekend: dow === 0 || dow === 6
    });
    if (cursor >= gridEnd) break;
    cursor = addDaysDateOnly(cursor, 1);
  }
  return days;
}

function getWeekGridDays(anchorYmd: string): Array<{ ymd: string; day: number; inMonth: boolean; isWeekend: boolean }> {
  const { weekStart } = getIsoWeekBoundsDateOnly(anchorYmd);
  const days: Array<{ ymd: string; day: number; inMonth: boolean; isWeekend: boolean }> = [];
  let cursor = weekStart;
  for (let i = 0; i < 7; i += 1) {
    const parts = parseYmdParts(cursor);
    const dt = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
    const dow = dt.getUTCDay();
    days.push({
      ymd: cursor,
      day: parts.day,
      inMonth: true,
      isWeekend: dow === 0 || dow === 6
    });
    cursor = addDaysDateOnly(cursor, 1);
  }
  return days;
}

/**
 * Pure reschedule math guaranteeing `startDate <= dueDate` and exact duration shift
 * whenever both `startDate` and `dueDate` are present.
 */
export function computeCalendarReschedulePatch(
  item: Pick<DatabaseItemSummaryDto, 'startDate' | 'dueDate'>,
  targetYmd: string
): CalendarReschedulePatch | null {
  const targetIso = normalizeDateOnlyToIso(targetYmd);
  if (!targetIso) return null;

  const origStart = extractDateOnlyInput(item.startDate);
  const origDue = extractDateOnlyInput(item.dueDate);

  if (origStart && origDue) {
    if (targetYmd === origDue) return null;
    const origDueIdx = ymdToDayIndex(origDue);
    const targetIdx = ymdToDayIndex(targetYmd);
    if (origDueIdx === null || targetIdx === null) return null;
    const deltaDays = targetIdx - origDueIdx;
    const shiftedStart = addDaysDateOnly(origStart, deltaDays);
    const safeStart = shiftedStart <= targetYmd ? shiftedStart : targetYmd;
    const safeStartIso = normalizeDateOnlyToIso(safeStart);
    if (!safeStartIso) return null;
    return {
      startDate: safeStartIso,
      dueDate: targetIso
    };
  }

  if (origDue) {
    if (targetYmd === origDue) return null;
    return { dueDate: targetIso };
  }

  if (origStart) {
    if (targetYmd === origStart) return null;
    return { startDate: targetIso };
  }

  // Unscheduled item dropped onto a date cell -> schedule on that exact date
  return {
    startDate: targetIso,
    dueDate: targetIso
  };
}

const calendarCollisionDetection: CollisionDetection = (args) => {
  const pointerHits = pointerWithin(args);
  if (pointerHits.length > 0) {
    return pointerHits;
  }
  return closestCenter(args);
};

interface DraggableCalendarPillProps {
  item: DatabaseItemSummaryDto;
  statusColor: SelectOptionDto['color'];
  properties: DatabasePropertyDto[];
  statusOptions: SelectOptionDto[];
  priorityOptions: SelectOptionDto[];
  members: MemberDto[];
  chipKeys: string[];
  canDrag: boolean;
  wasRecentlyDragged: () => boolean;
  onSelectItem: (itemId: string) => void;
  compact?: boolean;
}

function DraggableCalendarPill({
  item,
  statusColor,
  properties,
  statusOptions,
  priorityOptions,
  members,
  chipKeys,
  canDrag,
  wasRecentlyDragged,
  onSelectItem,
  compact = false
}: DraggableCalendarPillProps) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `cal-item:${item.id}`,
    disabled: !canDrag
  });

  const startVi = formatDateOnlyVi(item.startDate);
  const dueVi = formatDateOnlyVi(item.dueDate);
  const rangeHint =
    startVi && dueVi && startVi !== dueVi
      ? ` • ${startVi} → ${dueVi}`
      : dueVi
        ? ` • ${dueVi}`
        : startVi
          ? ` • ${startVi}`
          : '';

  return (
    <button
      ref={setNodeRef}
      type="button"
      data-testid={`calendar-item-${item.id}`}
      title={`${item.title}${rangeHint}`}
      onClick={(e) => {
        e.stopPropagation();
        if (isDragging || wasRecentlyDragged()) return;
        onSelectItem(item.id);
      }}
      {...(canDrag ? attributes : {})}
      {...(canDrag ? listeners : {})}
      className={`group flex w-full min-w-0 flex-col gap-1 rounded-md border px-2 py-1 text-left text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
        PILL_STYLES[statusColor]
      } ${canDrag ? 'cursor-grab active:cursor-grabbing touch-none' : 'cursor-pointer'} ${
        isDragging ? 'opacity-40' : ''
      }`}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <span
          aria-hidden="true"
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_STYLES[statusColor]}`}
        />
        <span className="min-w-0 flex-1 truncate">{item.title}</span>
        {item.isLocked && (
          <Lock
            className="h-3 w-3 shrink-0 text-warning"
            strokeWidth={1.6}
            aria-label="Task bị khóa"
          />
        )}
      </span>
      {!compact && chipKeys.length > 0 && (
        <span className="flex flex-wrap items-center gap-1">
          {chipKeys.map((key) => (
            <PropertyValueChip
              key={key}
              item={item}
              propertyKey={key}
              properties={properties}
              statusOptions={statusOptions}
              priorityOptions={priorityOptions}
              members={members}
              compact
            />
          ))}
        </span>
      )}
    </button>
  );
}

interface DroppableCalendarCellProps {
  ymd: string;
  day: number;
  inMonth: boolean;
  isToday: boolean;
  isWeekend: boolean;
  isWeekMode: boolean;
  isDragActive: boolean;
  canQuickCreate: boolean;
  dayItems: DatabaseItemSummaryDto[];
  statusMap: ReadonlyMap<string, SelectOptionDto>;
  properties: DatabasePropertyDto[];
  statusOptions: SelectOptionDto[];
  priorityOptions: SelectOptionDto[];
  members: MemberDto[];
  chipKeys: string[];
  canReschedule: boolean;
  wasRecentlyDragged: () => boolean;
  onSelectItem: (itemId: string) => void;
  onOpenQuickCreate: (ymd: string, anchorEl: HTMLElement) => void;
}

function DroppableCalendarCell({
  ymd,
  day,
  inMonth,
  isToday,
  isWeekend,
  isWeekMode,
  isDragActive,
  canQuickCreate,
  dayItems,
  statusMap,
  properties,
  statusOptions,
  priorityOptions,
  members,
  chipKeys,
  canReschedule,
  wasRecentlyDragged,
  onSelectItem,
  onOpenQuickCreate
}: DroppableCalendarCellProps) {
  const cellRef = useRef<HTMLDivElement | null>(null);
  const { setNodeRef, isOver } = useDroppable({
    id: `cal-day:${ymd}`
  });

  const combinedRef = useCallback(
    (el: HTMLDivElement | null) => {
      cellRef.current = el;
      setNodeRef(el);
    },
    [setNodeRef]
  );

  return (
    <div
      ref={combinedRef}
      data-testid={`calendar-day-${ymd}`}
      data-date={ymd}
      onClick={(e) => {
        if (!canQuickCreate || isDragActive || wasRecentlyDragged()) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('button')) return;
        if (cellRef.current) {
          onOpenQuickCreate(ymd, cellRef.current);
        }
      }}
      className={`group/day flex min-w-0 flex-col border-b border-r border-line p-1.5 transition-colors [&:nth-child(7n)]:border-r-0 ${
        isWeekMode ? 'min-h-[220px]' : 'min-h-[108px]'
      } ${
        isOver && isDragActive
          ? 'bg-accent-soft/40 ring-2 ring-inset ring-accent'
          : isToday
            ? 'bg-[var(--timeline-today-bg)]'
            : !inMonth
              ? 'bg-surface/60 text-muted'
              : isWeekend
                ? 'bg-[var(--timeline-weekend-bg-soft)]'
                : 'bg-bg'
      } ${canQuickCreate ? 'cursor-pointer' : ''}`}
    >
      <div className="mb-1 flex items-center justify-between gap-1">
        <span
          className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs tabular-nums ${
            isToday
              ? 'bg-danger font-semibold text-white'
              : inMonth
                ? 'font-medium text-ink'
                : 'text-muted opacity-75'
          }`}
        >
          {day}
        </span>

        {canQuickCreate && (
          <button
            type="button"
            data-testid={`calendar-add-${ymd}`}
            aria-label={`Tạo công việc ngày ${formatDateOnlyVi(ymd)}`}
            title={`Tạo công việc ngày ${formatDateOnlyVi(ymd)}`}
            onClick={(e) => {
              e.stopPropagation();
              onOpenQuickCreate(ymd, e.currentTarget);
            }}
            className="inline-flex h-6 w-6 items-center justify-center rounded text-muted opacity-100 sm:opacity-0 transition-opacity hover:bg-surface-hover hover:text-accent group-hover/day:opacity-100 focus:opacity-100"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {dayItems.map((item) => {
          const statusColor = statusMap.get(item.statusKey)?.color ?? 'slate';
          return (
            <DraggableCalendarPill
              key={item.id}
              item={item}
              statusColor={statusColor}
              properties={properties}
              statusOptions={statusOptions}
              priorityOptions={priorityOptions}
              members={members}
              chipKeys={chipKeys}
              canDrag={canReschedule && !item.isLocked}
              wasRecentlyDragged={wasRecentlyDragged}
              onSelectItem={onSelectItem}
              compact={!isWeekMode}
            />
          );
        })}
      </div>
    </div>
  );
}

export function CalendarView({
  items,
  properties,
  statusOptions,
  priorityOptions,
  members,
  visiblePropertyKeys,
  canWrite,
  calendarMode,
  onChangeCalendarMode,
  onSelectItem,
  onRescheduleItem,
  onQuickCreateOnDate
}: CalendarViewProps) {
  const todayYmd = useMemo(() => getTodayDateOnlyUtc7(), []);
  const [anchorYmd, setAnchorYmd] = useState<string>(todayYmd);
  const [uncontrolledMode, setUncontrolledMode] = useState<DatabaseViewCalendarMode>('month');
  const [unscheduledOpen, setUnscheduledOpen] = useState(true);
  const [activeDragItemId, setActiveDragItemId] = useState<string | null>(null);
  const [calendarError, setCalendarError] = useState<string | null>(null);
  const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set());
  const pendingIdsRef = useRef<Set<string>>(new Set());
  const lastDragEndAtRef = useRef<number>(0);

  const [quickCreateState, setQuickCreateState] = useState<{
    ymd: string;
    anchorEl: HTMLElement;
  } | null>(null);
  const [quickCreateTitle, setQuickCreateTitle] = useState('');
  const [quickCreatePending, setQuickCreatePending] = useState(false);
  const quickCreatePendingRef = useRef(false);

  const mode = calendarMode ?? uncontrolledMode;
  const isWeekMode = mode === 'week';

  const statusMap = useMemo(() => new Map(statusOptions.map((o) => [o.key, o])), [statusOptions]);
  const itemById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);

  // Display up to 2 compact non-date visible property chips on calendar pills
  const pillChipKeys = useMemo(
    () =>
      visiblePropertyKeys
        .filter((k) => k !== 'due_date' && k !== 'start_date')
        .slice(0, 2),
    [visiblePropertyKeys]
  );

  const { itemsByDay, unscheduled } = useMemo(() => {
    const map = new Map<string, DatabaseItemSummaryDto[]>();
    const unsched: DatabaseItemSummaryDto[] = [];
    for (const item of items) {
      const displayYmd = extractDateOnlyInput(item.dueDate) || extractDateOnlyInput(item.startDate);
      if (!displayYmd) {
        unsched.push(item);
        continue;
      }
      const list = map.get(displayYmd);
      if (list) {
        list.push(item);
      } else {
        map.set(displayYmd, [item]);
      }
    }
    return { itemsByDay: map, unscheduled: unsched };
  }, [items]);

  const gridDays = useMemo(
    () => (isWeekMode ? getWeekGridDays(anchorYmd) : getMonthGridDays(anchorYmd)),
    [anchorYmd, isWeekMode]
  );

  const headingLabel = useMemo(() => {
    if (isWeekMode) {
      const { weekStart, weekEnd } = getIsoWeekBoundsDateOnly(anchorYmd);
      return `${formatDateOnlyVi(weekStart)} – ${formatDateOnlyVi(weekEnd)}`;
    }
    const { year, month } = parseYmdParts(anchorYmd);
    return `Tháng ${month}, ${year}`;
  }, [anchorYmd, isWeekMode]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor)
  );

  const wasRecentlyDragged = useCallback(
    () => Date.now() - lastDragEndAtRef.current < 150,
    []
  );

  const handleChangeMode = (nextMode: DatabaseViewCalendarMode) => {
    if (calendarMode === undefined) {
      setUncontrolledMode(nextMode);
    }
    onChangeCalendarMode?.(nextMode);
  };

  const handleNavigate = (direction: -1 | 1) => {
    setAnchorYmd((prev) =>
      isWeekMode ? addDaysDateOnly(prev, direction * 7) : shiftMonthFirstDay(prev, direction)
    );
  };

  const handleJumpToday = () => {
    setAnchorYmd(todayYmd);
  };

  const commitReschedule = useCallback(
    async (item: DatabaseItemSummaryDto, patch: CalendarReschedulePatch) => {
      if (!canWrite || item.isLocked || !onRescheduleItem || pendingIdsRef.current.has(item.id)) {
        return;
      }
      setCalendarError(null);
      pendingIdsRef.current.add(item.id);
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.add(item.id);
        return next;
      });
      try {
        await onRescheduleItem(item, patch);
      } catch (err) {
        setCalendarError(
          err instanceof Error ? err.message : 'Không thể đổi lịch cho công việc này.'
        );
      } finally {
        pendingIdsRef.current.delete(item.id);
        setPendingIds((prev) => {
          const next = new Set(prev);
          next.delete(item.id);
          return next;
        });
      }
    },
    [canWrite, onRescheduleItem]
  );

  const handleDragStart = (event: DragStartEvent) => {
    if (!canWrite || !onRescheduleItem) return;
    const rawId = String(event.active.id);
    if (!rawId.startsWith('cal-item:')) return;
    const itemId = rawId.slice('cal-item:'.length);
    const item = itemById.get(itemId);
    if (!item || item.isLocked) return;
    if (!quickCreatePendingRef.current) {
      setQuickCreateState(null);
    }
    setActiveDragItemId(itemId);
  };

  const handleDragCancel = () => {
    setActiveDragItemId(null);
    lastDragEndAtRef.current = Date.now();
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveDragItemId(null);
    lastDragEndAtRef.current = Date.now();

    if (!canWrite || !onRescheduleItem) return;
    const activeRaw = String(event.active.id);
    const overRaw = event.over ? String(event.over.id) : null;
    if (!activeRaw.startsWith('cal-item:') || !overRaw || !overRaw.startsWith('cal-day:')) {
      return;
    }

    const itemId = activeRaw.slice('cal-item:'.length);
    const targetYmd = overRaw.slice('cal-day:'.length);
    const item = itemById.get(itemId);
    if (!item || item.isLocked || pendingIdsRef.current.has(item.id)) {
      return;
    }

    const patch = computeCalendarReschedulePatch(item, targetYmd);
    if (!patch) return;
    void commitReschedule(item, patch);
  };

  const handleOpenQuickCreate = useCallback(
    (ymd: string, anchorEl: HTMLElement) => {
      if (!canWrite || !onQuickCreateOnDate || quickCreatePendingRef.current) return;
      setCalendarError(null);
      setQuickCreateTitle('');
      setQuickCreateState({ ymd, anchorEl });
    },
    [canWrite, onQuickCreateOnDate]
  );

  const handleQuickCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !canWrite ||
      !onQuickCreateOnDate ||
      !quickCreateState ||
      quickCreatePendingRef.current ||
      quickCreatePending
    ) {
      return;
    }
    const trimmed = quickCreateTitle.trim();
    if (!trimmed) return;
    const dateIso = normalizeDateOnlyToIso(quickCreateState.ymd);
    if (!dateIso) return;

    quickCreatePendingRef.current = true;
    setQuickCreatePending(true);
    setCalendarError(null);
    try {
      await onQuickCreateOnDate(trimmed, dateIso);
      setQuickCreateTitle('');
      setQuickCreateState(null);
    } catch (err) {
      setCalendarError(
        err instanceof Error ? err.message : 'Không thể tạo công việc mới vào ngày này.'
      );
    } finally {
      quickCreatePendingRef.current = false;
      setQuickCreatePending(false);
    }
  };

  const activeDragItem = activeDragItemId ? (itemById.get(activeDragItemId) ?? null) : null;
  const activeDragColor = activeDragItem
    ? (statusMap.get(activeDragItem.statusKey)?.color ?? 'slate')
    : 'slate';
  const canReschedule = canWrite && Boolean(onRescheduleItem);
  const canQuickCreate = canWrite && Boolean(onQuickCreateOnDate);
  const scheduledCount = items.length - unscheduled.length;

  return (
    <div data-testid="calendar-view" className="min-w-0 max-w-full space-y-4">
      {calendarError && (
        <div
          role="alert"
          className="rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-2 text-xs font-medium text-danger"
        >
          {calendarError}
        </div>
      )}

      {/* Calendar Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center gap-2 text-sm font-semibold text-ink">
            <CalendarDays className="h-4 w-4 text-muted" strokeWidth={1.6} aria-hidden="true" />
            <span data-testid="calendar-heading" className="tabular-nums">
              {headingLabel}
            </span>
          </div>
          <span className="rounded border border-line bg-bg px-2 py-0.5 text-xs font-medium text-muted tabular-nums">
            Đã lên lịch: {scheduledCount} / {items.length}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Điều hướng lịch"
            className="inline-flex items-center rounded-md border border-line bg-bg p-0.5"
          >
            <button
              type="button"
              onClick={() => handleNavigate(-1)}
              aria-label="Trước"
              className="inline-flex min-h-[32px] sm:min-h-0 items-center gap-1 rounded px-2 py-1 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.6} aria-hidden="true" />
              <span>Trước</span>
            </button>
            <button
              type="button"
              onClick={handleJumpToday}
              className="min-h-[32px] sm:min-h-0 rounded px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:bg-surface-hover"
            >
              Hôm nay
            </button>
            <button
              type="button"
              onClick={() => handleNavigate(1)}
              aria-label="Sau"
              className="inline-flex min-h-[32px] sm:min-h-0 items-center gap-1 rounded px-2 py-1 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <span>Sau</span>
              <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.6} aria-hidden="true" />
            </button>
          </div>

          <div
            role="group"
            aria-label="Chế độ lịch"
            className="inline-flex items-center rounded-md border border-line bg-bg p-0.5"
          >
            <button
              type="button"
              data-testid="calendar-mode-month"
              aria-pressed={mode === 'month'}
              onClick={() => handleChangeMode('month')}
              className={`min-h-[32px] sm:min-h-0 rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                mode === 'month'
                  ? 'bg-accent-soft text-accent'
                  : 'text-muted hover:bg-surface-hover hover:text-ink'
              }`}
            >
              Tháng
            </button>
            <button
              type="button"
              data-testid="calendar-mode-week"
              aria-pressed={mode === 'week'}
              onClick={() => handleChangeMode('week')}
              className={`min-h-[32px] sm:min-h-0 rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                mode === 'week'
                  ? 'bg-accent-soft text-accent'
                  : 'text-muted hover:bg-surface-hover hover:text-ink'
              }`}
            >
              Tuần
            </button>
          </div>
        </div>
      </div>

      <DndContext
        sensors={sensors}
        collisionDetection={calendarCollisionDetection}
        onDragStart={handleDragStart}
        onDragCancel={handleDragCancel}
        onDragEnd={handleDragEnd}
      >
        {/* Responsive 7-Column Calendar Grid */}
        <div className="max-w-full overflow-x-auto rounded-xl border border-line bg-bg">
          <div className="min-w-[640px]">
            {/* Weekday Header */}
            <div className="grid grid-cols-7 border-b border-line bg-surface">
              {WEEKDAY_HEADERS.map((label, idx) => (
                <div
                  key={label}
                  className={`border-r border-line px-2 py-2 text-center text-xs font-semibold last:border-r-0 ${
                    idx >= 5 ? 'text-muted' : 'text-ink'
                  }`}
                >
                  {label}
                </div>
              ))}
            </div>

            {/* Day Cells */}
            <div className="grid grid-cols-7">
              {gridDays.map((cell) => (
                <DroppableCalendarCell
                  key={cell.ymd}
                  ymd={cell.ymd}
                  day={cell.day}
                  inMonth={cell.inMonth}
                  isToday={cell.ymd === todayYmd}
                  isWeekend={cell.isWeekend}
                  isWeekMode={isWeekMode}
                  isDragActive={Boolean(activeDragItemId)}
                  canQuickCreate={canQuickCreate}
                  dayItems={itemsByDay.get(cell.ymd) ?? []}
                  statusMap={statusMap}
                  properties={properties}
                  statusOptions={statusOptions}
                  priorityOptions={priorityOptions}
                  members={members}
                  chipKeys={pillChipKeys}
                  canReschedule={canReschedule}
                  wasRecentlyDragged={wasRecentlyDragged}
                  onSelectItem={onSelectItem}
                  onOpenQuickCreate={handleOpenQuickCreate}
                />
              ))}
            </div>
          </div>
        </div>

        {/* Collapsible Unscheduled Tasks Section (items draggable onto any calendar day!) */}
        <section
          aria-label="Công việc chưa đặt lịch"
          className="overflow-hidden rounded-xl border border-line bg-bg"
        >
          <button
            type="button"
            aria-expanded={unscheduledOpen}
            onClick={() => setUnscheduledOpen((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 bg-surface px-4 py-2.5 text-left text-xs font-medium text-ink transition-colors hover:bg-surface-hover"
          >
            <span className="inline-flex items-center gap-2">
              {unscheduledOpen ? (
                <ChevronDown className="h-3.5 w-3.5 text-muted" strokeWidth={1.6} aria-hidden="true" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-muted" strokeWidth={1.6} aria-hidden="true" />
              )}
              <span>Chưa đặt lịch</span>
              <span className="rounded border border-line bg-bg px-1.5 py-0.5 text-[11px] text-muted tabular-nums">
                {unscheduled.length}
              </span>
            </span>
            <span className="text-[11px] text-muted">
              {canReschedule
                ? 'Kéo thả vào ngày trên lịch hoặc bấm "Đặt hôm nay"'
                : 'Các công việc chưa có ngày bắt đầu hoặc hạn hoàn thành'}
            </span>
          </button>

          {unscheduledOpen && (
            <div className="divide-y divide-line">
              {unscheduled.length === 0 ? (
                <div className="px-4 py-4 text-xs text-muted">
                  Tất cả công việc trong khung lọc hiện tại đều đã có lịch trình.
                </div>
              ) : (
                unscheduled.map((item) => {
                  const statusColor = statusMap.get(item.statusKey)?.color ?? 'slate';
                  const isPending = pendingIds.has(item.id);
                  return (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 transition-colors hover:bg-surface/60"
                    >
                      <div className="min-w-[180px] max-w-full flex-1">
                        <DraggableCalendarPill
                          item={item}
                          statusColor={statusColor}
                          properties={properties}
                          statusOptions={statusOptions}
                          priorityOptions={priorityOptions}
                          members={members}
                          chipKeys={pillChipKeys}
                          canDrag={canReschedule && !item.isLocked}
                          wasRecentlyDragged={wasRecentlyDragged}
                          onSelectItem={onSelectItem}
                          compact
                        />
                      </div>

                      {canReschedule && !item.isLocked && (
                        <button
                          type="button"
                          data-testid={`calendar-schedule-today-${item.id}`}
                          disabled={isPending}
                          onClick={() => {
                            const todayIso = normalizeDateOnlyToIso(todayYmd);
                            if (!todayIso) return;
                            void commitReschedule(item, {
                              startDate: todayIso,
                              dueDate: todayIso
                            });
                          }}
                          className="inline-flex min-h-[30px] sm:min-h-0 shrink-0 items-center gap-1.5 rounded-md border border-line bg-bg px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:border-accent hover:bg-accent-soft hover:text-accent disabled:opacity-50"
                        >
                          <CalendarPlus className="h-3.5 w-3.5" strokeWidth={1.6} aria-hidden="true" />
                          <span>{isPending ? 'Đang đặt...' : 'Đặt hôm nay'}</span>
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </section>

        <DragOverlay dropAnimation={null}>
          {activeDragItem ? (
            <div
              className={`pointer-events-none flex max-w-[220px] items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium shadow-lg ${PILL_STYLES[activeDragColor]}`}
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_STYLES[activeDragColor]}`}
              />
              <span className="truncate">{activeDragItem.title}</span>
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      {/* Click-Day Quick Create Popover */}
      {canQuickCreate && quickCreateState && (
        <AnchoredPopover
          anchorEl={quickCreateState.anchorEl}
          onClose={() => {
            if (!quickCreatePendingRef.current && !quickCreatePending) {
              setQuickCreateState(null);
            }
          }}
          width={260}
          align="left"
          className="p-2.5"
        >
          <form
            data-testid="calendar-quick-create-form"
            onSubmit={(e) => void handleQuickCreateSubmit(e)}
            className="space-y-2 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-ink tabular-nums">
                Tạo việc ngày {formatDateOnlyVi(quickCreateState.ymd)}
              </span>
              <button
                type="button"
                aria-label="Đóng tạo nhanh"
                disabled={quickCreatePending}
                onClick={() => {
                  if (!quickCreatePendingRef.current && !quickCreatePending) {
                    setQuickCreateState(null);
                  }
                }}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-surface-hover hover:text-ink disabled:opacity-50"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
            <input
              autoFocus
              type="text"
              aria-label="Tiêu đề công việc mới"
              placeholder="Nhập tiêu đề công việc..."
              value={quickCreateTitle}
              onChange={(e) => setQuickCreateTitle(e.target.value)}
              className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent"
            />
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                disabled={quickCreatePending}
                onClick={() => {
                  if (!quickCreatePendingRef.current && !quickCreatePending) {
                    setQuickCreateState(null);
                  }
                }}
                className="rounded-md border border-line bg-bg px-2.5 py-1 text-xs font-medium text-muted hover:bg-surface-hover hover:text-ink disabled:opacity-50"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={!quickCreateTitle.trim() || quickCreatePending}
                className="rounded-md bg-accent px-2.5 py-1 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {quickCreatePending ? 'Đang thêm...' : 'Thêm'}
              </button>
            </div>
          </form>
        </AnchoredPopover>
      )}
    </div>
  );
}
