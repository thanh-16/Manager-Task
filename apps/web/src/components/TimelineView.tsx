import React, { useMemo, useState } from 'react';
import {
  CalendarPlus,
  CalendarRange,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Lock
} from 'lucide-react';
import {
  extractDateOnlyInput,
  formatDateOnlyVi,
  normalizeDateOnlyToIso
} from '@teamdesk/shared';
import type { DatabaseItemSummaryDto, SelectOptionDto } from '../lib/api';
import { getInitials } from './Badge';

export type TimelineZoom = 'week' | 'month' | 'quarter';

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
}

const MS_PER_DAY = 86_400_000;

const ZOOM_CONFIG: Record<TimelineZoom, { label: string; days: number; colWidth: number }> = {
  week: { label: 'Tuần', days: 14, colWidth: 52 },
  month: { label: 'Tháng', days: 30, colWidth: 36 },
  quarter: { label: 'Quý', days: 60, colWidth: 24 }
};

const BAR_STYLES: Record<SelectOptionDto['color'], string> = {
  slate: 'bg-[#f1efe9] border-[#d5d2c8] text-[#2f2d28] hover:border-[#b8b6af]',
  blue: 'bg-[#e8f2fc] border-[#bdd9f5] text-[#175ea8] hover:border-[#2383e2]',
  amber: 'bg-[#faf1df] border-[#e7cda0] text-[#8a4d0e] hover:border-[#b26713]',
  purple: 'bg-[#f3eefc] border-[#d4c4f0] text-[#5e349c] hover:border-[#7c53c2]',
  emerald: 'bg-[#e8f5ee] border-[#bae0cb] text-[#15663d] hover:border-[#1b7f4d]',
  rose: 'bg-[#fceeed] border-[#f0c5c0] text-[#a92f25] hover:border-[#d9483b]'
};

const DOT_STYLES: Record<SelectOptionDto['color'], string> = {
  slate: 'bg-[#8c8980]',
  blue: 'bg-[#2383e2]',
  amber: 'bg-[#d08722]',
  purple: 'bg-[#7c53c2]',
  emerald: 'bg-[#1b7f4d]',
  rose: 'bg-[#d9483b]'
};

const WEEKDAY_LABELS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'] as const;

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

function getLocalTodayDayIndex(): number {
  const now = new Date();
  return Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / MS_PER_DAY);
}

function getDayMeta(dayIndex: number) {
  const dt = new Date(dayIndex * MS_PER_DAY);
  const dow = dt.getUTCDay();
  return {
    dayIndex,
    day: dt.getUTCDate(),
    month: dt.getUTCMonth() + 1,
    year: dt.getUTCFullYear(),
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

interface ScheduledEntry {
  item: DatabaseItemSummaryDto;
  startIdx: number;
  endIdx: number;
  isMilestone: boolean;
  rangeLabel: string;
}

export function TimelineView({
  items,
  statusOptions,
  priorityOptions,
  canWrite,
  onSelectItem,
  onScheduleItem
}: TimelineViewProps) {
  const todayIdx = useMemo(() => getLocalTodayDayIndex(), []);
  const [zoom, setZoom] = useState<TimelineZoom>('month');
  const [windowStartIdx, setWindowStartIdx] = useState<number>(() => todayIdx - 5);
  const [unscheduledOpen, setUnscheduledOpen] = useState(true);
  const [schedulingIds, setSchedulingIds] = useState<Set<string>>(() => new Set());
  const [scheduleError, setScheduleError] = useState<string | null>(null);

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

      const startText = formatDateOnlyVi(dayIndexToYmd(startIdx));
      const endText = formatDateOnlyVi(dayIndexToYmd(endIdx));
      const rangeLabel = startIdx === endIdx ? startText : `${startText} → ${endText}`;

      sched.push({ item, startIdx, endIdx, isMilestone, rangeLabel });
    }

    sched.sort((a, b) => a.startIdx - b.startIdx || a.endIdx - b.endIdx);
    return { scheduled: sched, unscheduled: unsched };
  }, [items]);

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

  async function handleQuickSchedule(item: DatabaseItemSummaryDto) {
    if (!onScheduleItem || schedulingIds.has(item.id)) return;
    const startIso = normalizeDateOnlyToIso(dayIndexToYmd(todayIdx));
    const dueIso = normalizeDateOnlyToIso(dayIndexToYmd(todayIdx + 2));
    if (!startIso || !dueIso) return;

    setScheduleError(null);
    setSchedulingIds((prev) => {
      const next = new Set(prev);
      next.add(item.id);
      return next;
    });
    try {
      await onScheduleItem(item, startIso, dueIso);
    } catch (err) {
      setScheduleError(err instanceof Error ? err.message : 'Không thể đặt lịch cho task này.');
    } finally {
      setSchedulingIds((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
    }
  }

  return (
    <div className="space-y-4">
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
      <div className="overflow-x-auto rounded-lg border border-line bg-bg">
        <div style={{ minWidth: `${256 + totalGridWidth}px` }}>
          {/* Month Header Row */}
          <div className="flex border-b border-line bg-surface">
            <div className="sticky left-0 z-20 flex w-[220px] sm:w-[256px] shrink-0 items-center border-r border-line bg-surface px-4 py-2 text-xs font-medium text-muted">
              Công việc
            </div>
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
            <div className="sticky left-0 z-20 flex w-[220px] sm:w-[256px] shrink-0 items-center justify-between border-r border-line bg-surface px-4 py-1.5 text-[11px] text-muted">
              <span>Tiêu đề &amp; trạng thái</span>
              <span className="tabular-nums">{scheduled.length} mục</span>
            </div>
            <div className="relative flex" style={{ width: `${totalGridWidth}px` }}>
              {dayColumns.map((col) => {
                const isToday = col.dayIndex === todayIdx;
                return (
                  <div
                    key={col.dayIndex}
                    style={{ width: `${colWidth}px` }}
                    className={`flex shrink-0 flex-col items-center justify-center border-r border-line/60 py-1 text-[11px] tabular-nums last:border-r-0 ${
                      isToday
                        ? 'bg-[#fceeed]/70 font-semibold text-[#d9483b]'
                        : col.isWeekend
                          ? 'bg-[#f4f3ef] text-muted'
                          : 'text-muted'
                    }`}
                  >
                    {zoom !== 'quarter' && (
                      <span className="text-[10px] opacity-80">{col.weekday}</span>
                    )}
                    <span
                      className={
                        isToday
                          ? 'inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#d9483b] text-[11px] font-semibold text-white'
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

          {/* Scheduled Task Rows */}
          {scheduled.length === 0 ? (
            <div className="px-6 py-10 text-center text-sm text-muted">
              Chưa có công việc nào được đặt ngày bắt đầu hoặc hạn hoàn thành.
              {unscheduled.length > 0 && ' Chọn "Đặt lịch 3 ngày" ở danh sách bên dưới để đưa lên Timeline.'}
            </div>
          ) : (
            <div className="relative divide-y divide-line/80">
              {scheduled.map((entry) => {
                const { item, startIdx, endIdx, rangeLabel } = entry;
                const statusOpt = statusMap.get(item.statusKey);
                const priorityOpt = priorityMap.get(item.priorityKey);
                const statusColor = statusOpt?.color ?? 'slate';
                const priorityColor = priorityOpt?.color ?? 'slate';

                const isBeforeWindow = endIdx < windowStartIdx;
                const isAfterWindow = startIdx > windowEndIdx;
                const isVisible = !isBeforeWindow && !isAfterWindow;

                const clampedStart = Math.max(startIdx, windowStartIdx);
                const clampedEnd = Math.min(endIdx, windowEndIdx);
                const leftPx = (clampedStart - windowStartIdx) * colWidth + 3;
                const spanDays = Math.max(1, clampedEnd - clampedStart + 1);
                const widthPx = Math.max(colWidth - 6, spanDays * colWidth - 6);

                return (
                  <div key={item.id} className="flex min-h-[44px] items-stretch hover:bg-surface/40">
                    {/* Sticky Left Label */}
                    <div className="sticky left-0 z-10 flex w-[220px] sm:w-[256px] shrink-0 items-center justify-between gap-2 border-r border-line bg-bg px-4 py-2">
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

                    {/* Timeline Track */}
                    <div
                      className="relative flex items-center"
                      style={{ width: `${totalGridWidth}px` }}
                    >
                      {/* Background day grid cells */}
                      <div className="pointer-events-none absolute inset-0 flex">
                        {dayColumns.map((col) => (
                          <div
                            key={col.dayIndex}
                            style={{ width: `${colWidth}px` }}
                            className={`h-full shrink-0 border-r border-line/40 last:border-r-0 ${
                              col.isWeekend ? 'bg-[#f7f7f5]/75' : ''
                            }`}
                          />
                        ))}
                      </div>

                      {/* Vertical Today Marker */}
                      {showTodayMarker && (
                        <div
                          aria-hidden="true"
                          style={{ left: `${todayOffset * colWidth + colWidth / 2}px` }}
                          className="pointer-events-none absolute bottom-0 top-0 z-10 w-[2px] -translate-x-1/2 bg-[#e05d4f]/80"
                        />
                      )}

                      {/* Gantt Bar or Out-of-Range Jump Pill */}
                      {isVisible ? (
                        <button
                          type="button"
                          data-testid={`timeline-bar-${item.id}`}
                          onClick={() => onSelectItem(item.id)}
                          title={`${item.title} • ${rangeLabel}`}
                          style={{ left: `${leftPx}px`, width: `${widthPx}px` }}
                          className={`relative z-20 flex h-8 items-center justify-between gap-1.5 overflow-hidden rounded-md border px-2 text-left text-xs font-medium shadow-[0_1px_2px_rgba(47,45,40,0.05)] transition-colors transition-shadow hover:shadow-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${BAR_STYLES[statusColor]}`}
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span
                              aria-hidden="true"
                              className={`h-2 w-2 shrink-0 rounded-full ${DOT_STYLES[statusColor]}`}
                            />
                            <span className="truncate">{item.title}</span>
                          </span>
                          <span className="flex shrink-0 items-center gap-1">
                            {priorityOpt && (
                              <span
                                title={`Ưu tiên: ${priorityOpt.label}`}
                                className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_STYLES[priorityColor]}`}
                              />
                            )}
                            {item.assignee && (
                              <span
                                title={item.assignee.displayName}
                                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-bg/90 text-[9px] font-semibold text-ink border border-line"
                              >
                                {getInitials(item.assignee.displayName)}
                              </span>
                            )}
                          </span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setWindowStartIdx(startIdx - 2)}
                          title={`Nhảy tới ${rangeLabel}`}
                          className={`relative z-20 mx-3 inline-flex items-center gap-1 rounded border border-line bg-surface px-2 py-1 text-[11px] font-medium text-muted transition-colors hover:border-border-ui hover:text-ink tabular-nums ${
                            isAfterWindow ? 'ml-auto' : ''
                          }`}
                        >
                          {isBeforeWindow && <ChevronLeft className="h-3 w-3" strokeWidth={1.6} />}
                          <span>{rangeLabel}</span>
                          {isAfterWindow && <ChevronRight className="h-3 w-3" strokeWidth={1.6} />}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              {/* Global Today marker sentinel for clean testability & top cap */}
              {showTodayMarker && (
                <div
                  data-testid="timeline-today-marker"
                  aria-hidden="true"
                  style={{ left: `${256 + todayOffset * colWidth + colWidth / 2}px` }}
                  className="pointer-events-none absolute top-0 z-20 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#e05d4f] hidden sm:block"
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

                    <div className="flex shrink-0 items-center gap-2">
                      {statusOpt && (
                        <span className="text-xs text-muted">{statusOpt.label}</span>
                      )}
                      {canWrite && !item.isLocked && onScheduleItem && (
                        <button
                          type="button"
                          disabled={isScheduling}
                          onClick={() => void handleQuickSchedule(item)}
                          className="inline-flex min-h-[32px] sm:min-h-0 items-center gap-1.5 rounded-md border border-line bg-bg px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:border-accent hover:bg-accent-soft hover:text-accent disabled:opacity-50"
                        >
                          <CalendarPlus className="h-3.5 w-3.5" strokeWidth={1.6} />
                          <span>{isScheduling ? 'Đang đặt lịch...' : 'Đặt lịch 3 ngày'}</span>
                        </button>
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
