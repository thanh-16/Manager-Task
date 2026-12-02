import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarPlus,
  CalendarRange,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Lock,
  PanelLeftClose,
  PanelLeftOpen,
  X
} from 'lucide-react';
import {
  addDaysDateOnly,
  extractDateOnlyInput,
  formatDateOnlyVi,
  getTodayDateOnlyUtc7,
  normalizeDateOnlyToIso
} from '@teamdesk/shared';
import type {
  DatabaseItemSummaryDto,
  DatabasePropertyDto,
  MemberDto,
  SelectOptionDto
} from '../lib/api';
import { getInitials } from './Badge';
import { PropertyValueChip } from './database/PropertyValueChip';

export type TimelineZoom = 'week' | 'month' | 'quarter';
export type TimelineDragMode = 'move' | 'resize-start' | 'resize-end';

export interface TimelineViewProps {
  items: DatabaseItemSummaryDto[];
  statusOptions: SelectOptionDto[];
  priorityOptions: SelectOptionDto[];
  canWrite: boolean;
  onSelectItem: (itemId: string) => void;
  onScheduleItem?: (
    item: DatabaseItemSummaryDto,
    startDateIso: string,
    dueDateIso: string
  ) => Promise<unknown> | void;
  properties?: DatabasePropertyDto[];
  members?: MemberDto[];
  visiblePropertyKeys?: string[];
  showTable?: boolean;
  onToggleShowTable?: (next: boolean) => void;
}

const MS_PER_DAY = 86_400_000;

const ZOOM_CONFIG: Record<TimelineZoom, { label: string; days: number; colWidth: number }> = {
  week: { label: 'Tuần', days: 14, colWidth: 52 },
  month: { label: 'Tháng', days: 30, colWidth: 36 },
  quarter: { label: 'Quý', days: 60, colWidth: 24 }
};

const BAR_STYLES: Record<SelectOptionDto['color'], string> = {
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

const WEEKDAY_LABELS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'] as const;

export function computeTimelineDragRange(
  mode: TimelineDragMode,
  origStartIdx: number,
  origEndIdx: number,
  deltaDays: number
): { startIdx: number; endIdx: number } {
  const safeOrigEnd = Math.max(origStartIdx, origEndIdx);
  if (mode === 'move') {
    return {
      startIdx: origStartIdx + deltaDays,
      endIdx: safeOrigEnd + deltaDays
    };
  }
  if (mode === 'resize-start') {
    return {
      startIdx: Math.min(origStartIdx + deltaDays, safeOrigEnd),
      endIdx: safeOrigEnd
    };
  }
  return {
    startIdx: origStartIdx,
    endIdx: Math.max(safeOrigEnd + deltaDays, origStartIdx)
  };
}

function ymdToDayIndex(ymd: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return Math.floor(Date.UTC(year, month - 1, day) / MS_PER_DAY);
}

function dayIndexToYmd(dayIndex: number): string {
  const dt = new Date(dayIndex * MS_PER_DAY);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getDayMeta(dayIndex: number) {
  const dt = new Date(dayIndex * MS_PER_DAY);
  const dow = dt.getUTCDay();
  const year = dt.getUTCFullYear();
  const month = dt.getUTCMonth() + 1;
  const day = dt.getUTCDate();
  return {
    dayIndex,
    ymd: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    day,
    month,
    year,
    weekday: WEEKDAY_LABELS[dow]!,
    isWeekend: dow === 0 || dow === 6
  };
}

function formatRangeShort(startDayIdx: number, endDayIdx: number): string {
  const s = getDayMeta(startDayIdx);
  const e = getDayMeta(endDayIdx);
  const sLabel = `${String(s.day).padStart(2, '0')}/${String(s.month).padStart(2, '0')}`;
  const eLabel = `${String(e.day).padStart(2, '0')}/${String(e.month).padStart(2, '0')}/${e.year}`;
  return s.year === e.year ? `${sLabel} – ${eLabel}` : `${sLabel}/${s.year} – ${eLabel}`;
}

function formatRangeLabel(startIdx: number, endIdx: number): string {
  const startText = formatDateOnlyVi(dayIndexToYmd(startIdx));
  const endText = formatDateOnlyVi(dayIndexToYmd(endIdx));
  return startIdx === endIdx ? startText : `${startText} → ${endText}`;
}

interface ScheduledEntry {
  item: DatabaseItemSummaryDto;
  startIdx: number;
  endIdx: number;
  isMilestone: boolean;
  rangeLabel: string;
}

interface ActiveDragState {
  item: DatabaseItemSummaryDto;
  mode: TimelineDragMode;
  origStartIdx: number;
  origEndIdx: number;
  origStartYmd: string;
  origEndYmd: string;
  previewStartIdx: number;
  previewEndIdx: number;
  startX: number;
  moved: boolean;
}

export function TimelineView({
  items,
  statusOptions,
  priorityOptions,
  canWrite,
  onSelectItem,
  onScheduleItem,
  properties = [],
  members = [],
  visiblePropertyKeys,
  showTable,
  onToggleShowTable
}: TimelineViewProps) {
  const visibleSet = useMemo(
    () => (visiblePropertyKeys ? new Set(visiblePropertyKeys) : null),
    [visiblePropertyKeys]
  );
  const showPriorityOnBar = visibleSet ? visibleSet.has('priority') : true;
  const showAssigneeOnBar = visibleSet ? visibleSet.has('assignee') : true;

  // Strictly UTC+7 today anchor matching shared dateOnly utilities
  const todayIdx = useMemo(() => ymdToDayIndex(getTodayDateOnlyUtc7())!, []);

  const [zoom, setZoom] = useState<TimelineZoom>('month');
  const [windowStartIdx, setWindowStartIdx] = useState<number>(() => todayIdx - 5);
  const [unscheduledOpen, setUnscheduledOpen] = useState(true);
  const [uncontrolledShowTable, setUncontrolledShowTable] = useState(true);
  const [schedulingIds, setSchedulingIds] = useState<Set<string>>(() => new Set());
  const schedulingIdsRef = useRef<Set<string>>(new Set());
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [pickingDateItemId, setPickingDateItemId] = useState<string | null>(null);

  const [activeDrag, setActiveDrag] = useState<ActiveDragState | null>(null);
  const activeDragRef = useRef<ActiveDragState | null>(null);
  const [optimisticRanges, setOptimisticRanges] = useState<
    Record<string, { startIdx: number; endIdx: number }>
  >({});

  const dragCleanupRef = useRef<(() => void) | null>(null);
  const lastDragEndAtRef = useRef<number>(0);
  const justDraggedItemRef = useRef<{ itemId: string; endedAt: number } | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const isTableVisible = showTable !== undefined ? showTable : uncontrolledShowTable;
  const leftColWidth = isTableVisible ? 256 : 0;

  const { days: windowDays, colWidth } = ZOOM_CONFIG[zoom];
  const windowEndIdx = windowStartIdx + windowDays - 1;

  const statusMap = useMemo(() => new Map(statusOptions.map((o) => [o.key, o])), [statusOptions]);
  const priorityMap = useMemo(() => new Map(priorityOptions.map((o) => [o.key, o])), [priorityOptions]);

  const { scheduled, unscheduled } = useMemo(() => {
    const sched: ScheduledEntry[] = [];
    const unsched: DatabaseItemSummaryDto[] = [];

    for (const item of items) {
      const startYmd = extractDateOnlyInput(item.startDate);
      const dueYmd = extractDateOnlyInput(item.dueDate);
      const parsedStart = startYmd ? ymdToDayIndex(startYmd) : null;
      const parsedDue = dueYmd ? ymdToDayIndex(dueYmd) : null;

      if (parsedStart === null && parsedDue === null) {
        unsched.push(item);
        continue;
      }

      const startIdx = parsedStart ?? parsedDue!;
      const rawEnd = parsedDue ?? parsedStart!;
      const endIdx = Math.max(startIdx, rawEnd);
      const isMilestone = parsedStart === null || parsedDue === null || startIdx === endIdx;
      const rangeLabel = formatRangeLabel(startIdx, endIdx);

      sched.push({ item, startIdx, endIdx, isMilestone, rangeLabel });
    }

    sched.sort((a, b) => a.startIdx - b.startIdx || a.endIdx - b.endIdx);
    return { scheduled: sched, unscheduled: unsched };
  }, [items]);

  const pickingItem = useMemo(() => {
    if (!canWrite || !onScheduleItem || !pickingDateItemId) return null;
    return unscheduled.find((i) => i.id === pickingDateItemId && !i.isLocked) ?? null;
  }, [canWrite, onScheduleItem, pickingDateItemId, unscheduled]);

  useEffect(() => {
    if (pickingDateItemId && !pickingItem) {
      setPickingDateItemId(null);
    }
  }, [pickingDateItemId, pickingItem]);

  const dayColumns = useMemo(() => {
    const cols = [];
    for (let i = 0; i < windowDays; i += 1) {
      cols.push(getDayMeta(windowStartIdx + i));
    }
    return cols;
  }, [windowStartIdx, windowDays]);

  const monthGroups = useMemo(() => {
    const groups: Array<{ key: string; label: string; span: number }> = [];
    for (const col of dayColumns) {
      const key = `${col.year}-${col.month}`;
      const last = groups[groups.length - 1];
      if (last && last.key === key) {
        last.span += 1;
      } else {
        groups.push({ key, label: `Tháng ${col.month}, ${col.year}`, span: 1 });
      }
    }
    return groups;
  }, [dayColumns]);

  const todayOffset = todayIdx - windowStartIdx;
  const showTodayMarker = todayOffset >= 0 && todayOffset < windowDays;
  const totalGridWidth = windowDays * colWidth;

  function handleChangeZoom(nextZoom: TimelineZoom) {
    setZoom(nextZoom);
    const nextDays = ZOOM_CONFIG[nextZoom].days;
    const centerLead = Math.max(2, Math.floor(nextDays * 0.2));
    setWindowStartIdx(todayIdx - centerLead);
  }

  function handleShift(direction: -1 | 1) {
    const step = Math.max(7, Math.floor(windowDays / 2));
    setWindowStartIdx((prev) => prev + direction * step);
  }

  function handleJumpToday() {
    const lead = Math.max(2, Math.floor(windowDays * 0.2));
    setWindowStartIdx(todayIdx - lead);
  }

  function handleToggleTable() {
    const next = !isTableVisible;
    if (showTable === undefined) {
      setUncontrolledShowTable(next);
    }
    onToggleShowTable?.(next);
  }

  const commitSchedule = useCallback(
    async (
      item: DatabaseItemSummaryDto,
      startIso: string,
      dueIso: string,
      optimistic?: { startIdx: number; endIdx: number }
    ) => {
      if (!canWrite || item.isLocked || !onScheduleItem || schedulingIdsRef.current.has(item.id)) {
        return;
      }

      setScheduleError(null);
      schedulingIdsRef.current.add(item.id);
      setSchedulingIds((prev) => {
        const next = new Set(prev);
        next.add(item.id);
        return next;
      });
      if (optimistic) {
        setOptimisticRanges((prev) => ({ ...prev, [item.id]: optimistic }));
      }

      try {
        await onScheduleItem(item, startIso, dueIso);
      } catch (err) {
        setScheduleError(err instanceof Error ? err.message : 'Không thể đặt lịch cho task này.');
      } finally {
        schedulingIdsRef.current.delete(item.id);
        setSchedulingIds((prev) => {
          const next = new Set(prev);
          next.delete(item.id);
          return next;
        });
        if (optimistic) {
          setOptimisticRanges((prev) => {
            if (!(item.id in prev)) return prev;
            const next = { ...prev };
            delete next[item.id];
            return next;
          });
        }
      }
    },
    [canWrite, onScheduleItem]
  );

  async function handleQuickSchedule(item: DatabaseItemSummaryDto) {
    if (!canWrite || item.isLocked || !onScheduleItem) return;
    const todayYmd = dayIndexToYmd(todayIdx);
    const startIso = normalizeDateOnlyToIso(todayYmd);
    const dueIso = normalizeDateOnlyToIso(addDaysDateOnly(todayYmd, 2));
    if (!startIso || !dueIso) return;
    await commitSchedule(item, startIso, dueIso);
  }

  async function handleDayCellClick(entry: ScheduledEntry, colDayIdx: number, colYmd: string) {
    if (!canWrite || entry.item.isLocked || !onScheduleItem) return;
    if (Date.now() - lastDragEndAtRef.current < 150) return;

    const span = Math.max(0, entry.endIdx - entry.startIdx);
    const nextDueYmd = addDaysDateOnly(colYmd, span);
    const startIso = normalizeDateOnlyToIso(colYmd);
    const dueIso = normalizeDateOnlyToIso(nextDueYmd);
    if (!startIso || !dueIso) return;
    await commitSchedule(entry.item, startIso, dueIso, {
      startIdx: colDayIdx,
      endIdx: colDayIdx + span
    });
  }

  async function handlePickUnscheduledDate(item: DatabaseItemSummaryDto, colYmd: string) {
    if (!canWrite || item.isLocked || !onScheduleItem) return;
    const iso = normalizeDateOnlyToIso(colYmd);
    if (!iso) return;
    setPickingDateItemId(null);
    await commitSchedule(item, iso, iso);
  }

  function startBarPointerDrag(
    e: React.PointerEvent<HTMLDivElement>,
    entry: ScheduledEntry,
    mode: TimelineDragMode
  ) {
    if (e.button === 0) {
      justDraggedItemRef.current = null;
    }
    if (
      !canWrite ||
      entry.item.isLocked ||
      !onScheduleItem ||
      schedulingIdsRef.current.has(entry.item.id) ||
      e.button !== 0
    ) {
      return;
    }

    if (mode !== 'move') {
      e.preventDefault();
    }
    e.stopPropagation();

    dragCleanupRef.current?.();

    const origStartIdx = entry.startIdx;
    const origEndIdx = entry.endIdx;
    const origStartYmd = dayIndexToYmd(origStartIdx);
    const origEndYmd = dayIndexToYmd(origEndIdx);

    const initialDrag: ActiveDragState = {
      item: entry.item,
      mode,
      origStartIdx,
      origEndIdx,
      origStartYmd,
      origEndYmd,
      previewStartIdx: origStartIdx,
      previewEndIdx: origEndIdx,
      startX: e.clientX,
      moved: false
    };
    activeDragRef.current = initialDrag;
    setActiveDrag(initialDrag);

    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = mode === 'move' ? 'grabbing' : 'ew-resize';

    const handlePointerMove = (ev: PointerEvent) => {
      const current = activeDragRef.current;
      if (!current) return;
      const deltaX = ev.clientX - current.startX;
      const deltaDays = Math.round(deltaX / colWidth);
      const moved = current.moved || Math.abs(deltaX) >= 4 || deltaDays !== 0;
      const nextRange = computeTimelineDragRange(
        current.mode,
        current.origStartIdx,
        current.origEndIdx,
        deltaDays
      );
      if (
        nextRange.startIdx === current.previewStartIdx &&
        nextRange.endIdx === current.previewEndIdx &&
        moved === current.moved
      ) {
        return;
      }
      const updated: ActiveDragState = {
        ...current,
        previewStartIdx: nextRange.startIdx,
        previewEndIdx: nextRange.endIdx,
        moved
      };
      activeDragRef.current = updated;
      setActiveDrag(updated);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerCancel);
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
    };

    const handlePointerCancel = () => {
      cleanup();
      activeDragRef.current = null;
      setActiveDrag(null);
    };

    const handlePointerUp = () => {
      const finalDrag = activeDragRef.current;
      cleanup();
      activeDragRef.current = null;
      setActiveDrag(null);

      if (!finalDrag) return;
      if (finalDrag.moved) {
        const endedAt = Date.now();
        lastDragEndAtRef.current = endedAt;
        justDraggedItemRef.current = { itemId: finalDrag.item.id, endedAt };
      }

      if (
        finalDrag.previewStartIdx !== finalDrag.origStartIdx ||
        finalDrag.previewEndIdx !== finalDrag.origEndIdx
      ) {
        const nextStartYmd = addDaysDateOnly(
          finalDrag.origStartYmd,
          finalDrag.previewStartIdx - finalDrag.origStartIdx
        );
        const nextEndYmd = addDaysDateOnly(
          finalDrag.origEndYmd,
          finalDrag.previewEndIdx - finalDrag.origEndIdx
        );
        const startIso = normalizeDateOnlyToIso(nextStartYmd);
        const dueIso = normalizeDateOnlyToIso(nextEndYmd);
        if (startIso && dueIso) {
          void commitSchedule(finalDrag.item, startIso, dueIso, {
            startIdx: finalDrag.previewStartIdx,
            endIdx: finalDrag.previewEndIdx
          });
        }
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerCancel);
  }

  return (
    <div className="min-w-0 max-w-full space-y-4">
      {scheduleError && (
        <div
          role="alert"
          className="rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-2 text-xs font-medium text-danger"
        >
          {scheduleError}
        </div>
      )}
      {/* Timeline Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center gap-2 text-sm font-medium text-ink">
            <CalendarRange className="h-4 w-4 text-muted" strokeWidth={1.6} />
            <span className="tabular-nums">{formatRangeShort(windowStartIdx, windowEndIdx)}</span>
          </div>
          <span className="rounded border border-line bg-bg px-2 py-0.5 text-xs font-medium text-muted tabular-nums">
            Đã lên lịch: {scheduled.length} / {items.length}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="timeline-toggle-table-btn"
            aria-pressed={isTableVisible}
            aria-label={isTableVisible ? 'Ẩn bảng cột trái' : 'Hiện bảng cột trái'}
            onClick={handleToggleTable}
            className={`inline-flex min-h-[32px] sm:min-h-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
              isTableVisible
                ? 'border-line bg-bg text-ink hover:bg-surface-hover'
                : 'border-accent bg-accent-soft text-accent'
            }`}
          >
            {isTableVisible ? (
              <PanelLeftClose className="h-3.5 w-3.5" strokeWidth={1.6} aria-hidden="true" />
            ) : (
              <PanelLeftOpen className="h-3.5 w-3.5" strokeWidth={1.6} aria-hidden="true" />
            )}
            <span>{isTableVisible ? 'Ẩn bảng' : 'Hiện bảng'}</span>
          </button>

          <div
            role="group"
            aria-label="Điều hướng khung thời gian"
            className="inline-flex items-center rounded-md border border-line bg-bg p-0.5"
          >
            <button
              type="button"
              onClick={() => handleShift(-1)}
              aria-label="Trước"
              className="inline-flex min-h-[32px] sm:min-h-0 items-center gap-1 rounded px-2 py-1 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.6} />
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
              onClick={() => handleShift(1)}
              aria-label="Sau"
              className="inline-flex min-h-[32px] sm:min-h-0 items-center gap-1 rounded px-2 py-1 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <span>Sau</span>
              <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.6} />
            </button>
          </div>

          <div
            role="group"
            aria-label="Mức thu phóng Timeline"
            className="inline-flex items-center rounded-md border border-line bg-bg p-0.5"
          >
            {(['week', 'month', 'quarter'] as const).map((level) => {
              const active = zoom === level;
              return (
                <button
                  key={level}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleChangeZoom(level)}
                  className={`min-h-[32px] sm:min-h-0 rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                    active
                      ? 'bg-accent-soft text-accent'
                      : 'text-muted hover:bg-surface-hover hover:text-ink'
                  }`}
                >
                  {ZOOM_CONFIG[level].label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Main Gantt Grid */}
      <div className="max-w-full overflow-x-auto rounded-lg border border-line bg-bg">
        <div style={{ minWidth: `${leftColWidth + totalGridWidth}px` }}>
          {/* Month Header Row */}
          <div className="flex border-b border-line bg-surface">
            {isTableVisible && (
              <div className="sticky left-0 z-20 flex w-[220px] sm:w-[256px] shrink-0 items-center border-r border-line bg-surface px-4 py-2 text-xs font-medium text-muted">
                Công việc
              </div>
            )}
            <div className="flex" style={{ width: `${totalGridWidth}px` }}>
              {monthGroups.map((g) => (
                <div
                  key={g.key}
                  style={{ width: `${g.span * colWidth}px` }}
                  className="truncate border-r border-line/70 px-2 py-1.5 text-xs font-medium text-ink last:border-r-0 tabular-nums"
                >
                  {g.label}
                </div>
              ))}
            </div>
          </div>

          {/* Day Header Row */}
          <div className="flex border-b border-line bg-surface/60">
            {isTableVisible && (
              <div className="sticky left-0 z-20 flex w-[220px] sm:w-[256px] shrink-0 items-center justify-between border-r border-line bg-surface px-4 py-1.5 text-[11px] text-muted">
                <span>Tiêu đề &amp; trạng thái</span>
                <span className="tabular-nums">{scheduled.length} mục</span>
              </div>
            )}
            <div className="relative flex" style={{ width: `${totalGridWidth}px` }}>
              {dayColumns.map((col) => {
                const isToday = col.dayIndex === todayIdx;
                return (
                  <div
                    key={col.dayIndex}
                    style={{ width: `${colWidth}px` }}
                    className={`flex shrink-0 flex-col items-center justify-center border-r border-line/60 py-1 text-[11px] tabular-nums last:border-r-0 ${
                      isToday
                        ? 'bg-[var(--timeline-today-bg)] font-semibold text-danger'
                        : col.isWeekend
                          ? 'bg-[var(--timeline-weekend-bg)] text-muted'
                          : 'text-muted'
                    }`}
                  >
                    {zoom !== 'quarter' && (
                      <span className="text-[10px] opacity-80">{col.weekday}</span>
                    )}
                    <span
                      className={
                        isToday
                          ? 'inline-flex h-5 w-5 items-center justify-center rounded-full bg-danger text-[11px] font-semibold text-white'
                          : ''
                      }
                    >
                      {col.day}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Scheduled Task Rows + Optional Unscheduled Date-Pick Row */}
          {scheduled.length === 0 && !pickingItem ? (
            <div className="px-6 py-10 text-center text-sm text-muted">
              Chưa có công việc nào được đặt ngày bắt đầu hoặc hạn hoàn thành.
              {unscheduled.length > 0 &&
                ' Chọn "Đặt lịch 3 ngày" hoặc "Chọn ngày" ở danh sách bên dưới để đưa lên Timeline.'}
            </div>
          ) : (
            <div className="relative divide-y divide-line/80">
              {scheduled.map((entry) => {
                const { item } = entry;
                const isDraggingThis = activeDrag?.item.id === item.id;
                const optimistic = optimisticRanges[item.id];
                const effectiveStartIdx = isDraggingThis
                  ? activeDrag.previewStartIdx
                  : (optimistic?.startIdx ?? entry.startIdx);
                const effectiveEndIdx = isDraggingThis
                  ? activeDrag.previewEndIdx
                  : (optimistic?.endIdx ?? entry.endIdx);
                const effectiveRangeLabel = formatRangeLabel(effectiveStartIdx, effectiveEndIdx);

                const statusOpt = statusMap.get(item.statusKey);
                const priorityOpt = priorityMap.get(item.priorityKey);
                const statusColor = statusOpt?.color ?? 'slate';
                const priorityColor = priorityOpt?.color ?? 'slate';

                const isInteractive = canWrite && !item.isLocked && Boolean(onScheduleItem);

                const isBeforeWindow = effectiveEndIdx < windowStartIdx;
                const isAfterWindow = effectiveStartIdx > windowEndIdx;
                const isVisible = !isBeforeWindow && !isAfterWindow;

                const clampedStart = Math.max(effectiveStartIdx, windowStartIdx);
                const clampedEnd = Math.min(effectiveEndIdx, windowEndIdx);
                const leftPx = (clampedStart - windowStartIdx) * colWidth + 3;
                const spanDays = Math.max(1, clampedEnd - clampedStart + 1);
                const widthPx = Math.max(colWidth - 6, spanDays * colWidth - 6);

                return (
                  <div key={item.id} className="flex min-h-[44px] items-stretch hover:bg-surface/40">
                    {/* Sticky Left Label */}
                    {isTableVisible && (
                      <div className="sticky left-0 z-10 flex w-[220px] sm:w-[256px] shrink-0 flex-col justify-center gap-1 border-r border-line bg-bg px-4 py-2">
                        <div className="flex min-w-0 items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => onSelectItem(item.id)}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left text-xs font-medium text-ink transition-colors hover:text-accent focus:outline-none focus-visible:underline"
                          >
                            <span
                              aria-hidden="true"
                              className={`h-2 w-2 shrink-0 rounded-full ${DOT_STYLES[statusColor]}`}
                            />
                            <span className="truncate">{item.title}</span>
                          </button>
                          {item.isLocked && (
                            <Lock
                              className="h-3 w-3 shrink-0 text-warning"
                              strokeWidth={1.6}
                              aria-label="Task bị khóa"
                            />
                          )}
                        </div>
                        {visiblePropertyKeys && visiblePropertyKeys.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1 pl-4">
                            {visiblePropertyKeys.slice(0, 4).map((key) => (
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
                          </div>
                        )}
                      </div>
                    )}

                    {/* Timeline Track */}
                    <div
                      className="relative flex min-h-[44px] items-center"
                      style={{ width: `${totalGridWidth}px` }}
                    >
                      {/* Background day grid cells (clickable when interactive) */}
                      <div className="absolute inset-0 z-0 flex">
                        {dayColumns.map((col) =>
                          isInteractive ? (
                            <button
                              key={col.dayIndex}
                              type="button"
                              data-testid={`timeline-cell-${item.id}-${col.ymd}`}
                              data-date={col.ymd}
                              aria-label={`Đặt lịch ${item.title} vào ngày ${formatDateOnlyVi(col.ymd)}`}
                              title={`Đặt lịch vào ${formatDateOnlyVi(col.ymd)}`}
                              onClick={() => void handleDayCellClick(entry, col.dayIndex, col.ymd)}
                              style={{ width: `${colWidth}px` }}
                              className={`h-full shrink-0 border-r border-line/40 last:border-r-0 transition-colors hover:bg-accent-soft/45 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent ${
                                col.isWeekend ? 'bg-[var(--timeline-weekend-bg-soft)]' : ''
                              }`}
                            />
                          ) : (
                            <div
                              key={col.dayIndex}
                              style={{ width: `${colWidth}px` }}
                              className={`h-full shrink-0 border-r border-line/40 last:border-r-0 ${
                                col.isWeekend ? 'bg-[var(--timeline-weekend-bg-soft)]' : ''
                              }`}
                            />
                          )
                        )}
                      </div>

                      {/* Vertical Today Marker */}
                      {showTodayMarker && (
                        <div
                          aria-hidden="true"
                          style={{ left: `${todayOffset * colWidth + colWidth / 2}px` }}
                          className="pointer-events-none absolute bottom-0 top-0 z-10 w-[2px] -translate-x-1/2 bg-[var(--timeline-now-line)]/80"
                        />
                      )}

                      {/* Gantt Bar or Out-of-Range Jump Pill */}
                      {isVisible ? (
                        <div
                          role="button"
                          tabIndex={0}
                          data-testid={`timeline-bar-${item.id}`}
                          aria-label={`${item.title} • ${effectiveRangeLabel}`}
                          title={`${item.title} • ${effectiveRangeLabel}`}
                          onPointerDown={
                            isInteractive
                              ? (e) => startBarPointerDrag(e, entry, 'move')
                              : undefined
                          }
                          onClick={() => {
                            const recentDrag = justDraggedItemRef.current;
                            if (recentDrag && recentDrag.itemId === item.id) {
                              justDraggedItemRef.current = null;
                              if (Date.now() - recentDrag.endedAt < 150) {
                                return;
                              }
                            }
                            onSelectItem(item.id);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onSelectItem(item.id);
                            }
                          }}
                          style={{ left: `${leftPx}px`, width: `${widthPx}px` }}
                          className={`absolute top-1/2 z-20 flex h-8 -translate-y-1/2 select-none items-center justify-between gap-1.5 overflow-hidden rounded-md border px-2 text-left text-xs font-medium shadow-xs transition-colors transition-shadow hover:shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
                            BAR_STYLES[statusColor]
                          } ${isInteractive ? 'cursor-grab active:cursor-grabbing touch-none' : 'cursor-pointer'} ${
                            isDraggingThis ? 'ring-2 ring-accent/60 shadow-md z-30' : ''
                          }`}
                        >
                          {/* Left resize handle */}
                          {isInteractive && effectiveStartIdx >= windowStartIdx && (
                            <div
                              data-testid={`timeline-resize-start-${item.id}`}
                              aria-label={`Đổi ngày bắt đầu ${item.title}`}
                              title="Kéo để đổi ngày bắt đầu"
                              onPointerDown={(e) => startBarPointerDrag(e, entry, 'resize-start')}
                              onClick={(e) => e.stopPropagation()}
                              className="absolute inset-y-0 left-0 z-30 w-2 cursor-ew-resize touch-none transition-colors hover:bg-accent/35"
                            />
                          )}

                          <span className="flex min-w-0 items-center gap-1.5">
                            <span
                              aria-hidden="true"
                              className={`h-2 w-2 shrink-0 rounded-full ${DOT_STYLES[statusColor]}`}
                            />
                            <span className="truncate">{item.title}</span>
                          </span>
                          <span className="flex shrink-0 items-center gap-1">
                            {isDraggingThis && (
                              <span className="hidden sm:inline rounded bg-bg/85 px-1 py-0.5 text-[10px] font-medium text-ink tabular-nums">
                                {effectiveRangeLabel}
                              </span>
                            )}
                            {showPriorityOnBar && priorityOpt && (
                              <span
                                title={`Ưu tiên: ${priorityOpt.label}`}
                                className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_STYLES[priorityColor]}`}
                              />
                            )}
                            {showAssigneeOnBar && item.assignee && (
                              <span
                                title={item.assignee.displayName}
                                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-line bg-bg/90 text-[9px] font-semibold text-ink"
                              >
                                {getInitials(item.assignee.displayName)}
                              </span>
                            )}
                          </span>

                          {/* Right resize handle */}
                          {isInteractive && effectiveEndIdx <= windowEndIdx && (
                            <div
                              data-testid={`timeline-resize-end-${item.id}`}
                              aria-label={`Đổi hạn hoàn thành ${item.title}`}
                              title="Kéo để đổi hạn hoàn thành"
                              onPointerDown={(e) => startBarPointerDrag(e, entry, 'resize-end')}
                              onClick={(e) => e.stopPropagation()}
                              className="absolute inset-y-0 right-0 z-30 w-2 cursor-ew-resize touch-none transition-colors hover:bg-accent/35"
                            />
                          )}
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setWindowStartIdx(effectiveStartIdx - 2)}
                          title={`Nhảy tới ${effectiveRangeLabel}`}
                          className={`relative z-20 mx-3 inline-flex items-center gap-1 rounded border border-line bg-surface px-2 py-1 text-[11px] font-medium text-muted transition-colors hover:border-border-ui hover:text-ink tabular-nums ${
                            isAfterWindow ? 'ml-auto' : ''
                          }`}
                        >
                          {isBeforeWindow && <ChevronLeft className="h-3 w-3" strokeWidth={1.6} />}
                          <span>{effectiveRangeLabel}</span>
                          {isAfterWindow && <ChevronRight className="h-3 w-3" strokeWidth={1.6} />}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              {/* Interactive Pick-Date Row for Unscheduled Task */}
              {pickingItem && (
                <div
                  data-testid={`timeline-pick-row-${pickingItem.id}`}
                  className="flex min-h-[44px] items-stretch bg-accent-soft/30"
                >
                  {isTableVisible && (
                    <div className="sticky left-0 z-10 flex w-[220px] sm:w-[256px] shrink-0 items-center justify-between gap-2 border-r border-line bg-accent-soft/60 px-4 py-2">
                      <span className="min-w-0 truncate text-xs font-medium text-accent">
                        Chọn ngày: {pickingItem.title}
                      </span>
                      <button
                        type="button"
                        aria-label="Hủy chọn ngày"
                        onClick={() => setPickingDateItemId(null)}
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-accent hover:bg-bg/70"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  )}
                  <div
                    className="relative flex min-h-[44px] items-center"
                    style={{ width: `${totalGridWidth}px` }}
                  >
                    <div className="absolute inset-0 z-0 flex">
                      {dayColumns.map((col) => (
                        <button
                          key={col.dayIndex}
                          type="button"
                          data-testid={`timeline-unsched-cell-${pickingItem.id}-${col.ymd}`}
                          data-date={col.ymd}
                          aria-label={`Đặt lịch ${pickingItem.title} vào ngày ${formatDateOnlyVi(col.ymd)}`}
                          title={`Đặt lịch vào ${formatDateOnlyVi(col.ymd)}`}
                          onClick={() => void handlePickUnscheduledDate(pickingItem, col.ymd)}
                          style={{ width: `${colWidth}px` }}
                          className={`h-full shrink-0 border-r border-line/40 last:border-r-0 transition-colors hover:bg-accent/25 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent ${
                            col.isWeekend ? 'bg-[var(--timeline-weekend-bg-soft)]' : ''
                          }`}
                        />
                      ))}
                    </div>
                    {!isTableVisible && (
                      <div className="pointer-events-none relative z-10 mx-3 flex items-center gap-2 rounded border border-accent/40 bg-bg/90 px-2 py-0.5 text-[11px] font-medium text-accent">
                        <span>Bấm một ô ngày để đặt lịch cho &ldquo;{pickingItem.title}&rdquo;</span>
                        <button
                          type="button"
                          aria-label="Hủy chọn ngày"
                          onClick={() => setPickingDateItemId(null)}
                          className="pointer-events-auto inline-flex h-5 w-5 items-center justify-center rounded hover:bg-accent-soft"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Global Today marker sentinel for clean testability & top cap */}
              {showTodayMarker && (
                <div
                  data-testid="timeline-today-marker"
                  aria-hidden="true"
                  style={{ left: `${leftColWidth + todayOffset * colWidth + colWidth / 2}px` }}
                  className="pointer-events-none absolute top-0 z-20 hidden h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--timeline-now-line)] sm:block"
                />
              )}
            </div>
          )}
        </div>
      </div>

      {/* Collapsible Unscheduled Section */}
      <section
        aria-label="Công việc chưa đặt lịch"
        className="overflow-hidden rounded-lg border border-line bg-bg"
      >
        <button
          type="button"
          aria-expanded={unscheduledOpen}
          onClick={() => setUnscheduledOpen((prev) => !prev)}
          className="flex w-full items-center justify-between gap-2 bg-surface px-4 py-2.5 text-left text-xs font-medium text-ink transition-colors hover:bg-surface-hover"
        >
          <span className="inline-flex items-center gap-2">
            {unscheduledOpen ? (
              <ChevronDown className="h-3.5 w-3.5 text-muted" strokeWidth={1.6} />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 text-muted" strokeWidth={1.6} />
            )}
            <span>Chưa đặt lịch</span>
            <span className="rounded border border-line bg-bg px-1.5 py-0.5 text-[11px] text-muted tabular-nums">
              {unscheduled.length}
            </span>
          </span>
          <span className="text-[11px] text-muted">
            Các task chưa có ngày bắt đầu và hạn hoàn thành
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
                const statusOpt = statusMap.get(item.statusKey);
                const statusColor = statusOpt?.color ?? 'slate';
                const isScheduling = schedulingIds.has(item.id);
                const isPicking = pickingDateItemId === item.id;
                return (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-surface/60"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectItem(item.id)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm font-medium text-ink transition-colors hover:text-accent"
                    >
                      <span
                        aria-hidden="true"
                        className={`h-2 w-2 shrink-0 rounded-full ${DOT_STYLES[statusColor]}`}
                      />
                      <span className="truncate">{item.title}</span>
                      {item.isLocked && (
                        <Lock
                          className="h-3.5 w-3.5 shrink-0 text-warning"
                          strokeWidth={1.6}
                          aria-label="Task bị khóa"
                        />
                      )}
                    </button>

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      {visiblePropertyKeys ? (
                        visiblePropertyKeys.slice(0, 4).map((key) => (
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
                        ))
                      ) : (
                        statusOpt && <span className="text-xs text-muted">{statusOpt.label}</span>
                      )}
                      {canWrite && !item.isLocked && onScheduleItem && (
                        <>
                          <button
                            type="button"
                            data-testid={`timeline-pick-date-${item.id}`}
                            aria-pressed={isPicking}
                            disabled={isScheduling}
                            onClick={() =>
                              setPickingDateItemId((prev) => (prev === item.id ? null : item.id))
                            }
                            className={`inline-flex min-h-[32px] sm:min-h-0 items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                              isPicking
                                ? 'border-accent bg-accent-soft text-accent'
                                : 'border-line bg-bg text-muted hover:border-accent hover:text-accent'
                            }`}
                          >
                            <span>{isPicking ? 'Đang chọn ngày...' : 'Chọn ngày'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={isScheduling}
                            onClick={() => void handleQuickSchedule(item)}
                            className="inline-flex min-h-[32px] sm:min-h-0 items-center gap-1.5 rounded-md border border-line bg-bg px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:border-accent hover:bg-accent-soft hover:text-accent disabled:opacity-50"
                          >
                            <CalendarPlus className="h-3.5 w-3.5" strokeWidth={1.6} />
                            <span>{isScheduling ? 'Đang đặt lịch...' : 'Đặt lịch 3 ngày'}</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </section>
    </div>
  );
}
