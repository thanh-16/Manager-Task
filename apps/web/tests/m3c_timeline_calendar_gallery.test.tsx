import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addDaysDateOnly,
  getTodayDateOnlyUtc7,
  normalizeDateOnlyToIso,
  type DatabaseViewConfig,
  type DatabaseViewFilter
} from '@teamdesk/shared';
import type {
  AuthSession,
  DatabaseItemSummaryDto,
  DatabasePayloadDto,
  DatabasePropertyDto,
  DatabaseViewDto,
  MemberDto,
  SelectOptionDto
} from '../src/lib/api';
import { CalendarView, computeCalendarReschedulePatch } from '../src/components/CalendarView';
import { GalleryView } from '../src/components/GalleryView';
import { InlineDatabaseView } from '../src/components/InlineDatabaseView';
import { TimelineView, computeTimelineDragRange } from '../src/components/TimelineView';
import { ToastViewport } from '../src/components/ToastViewport';
import { FilterBuilderPopover } from '../src/components/database/FilterBuilderPopover';
import {
  MAX_VIEW_FILTER_RULES,
  canApplyDatePreset,
  getQueryProperties,
  isViewStateDirty,
  sanitizeSingleFilter,
  toggleDatePresetFilter
} from '../src/components/database/viewUtils';
import { DatabasePage } from '../src/pages/DatabasePage';
import { useWorkspaceStore } from '../src/store/useWorkspaceStore';

// Capture @dnd-kit DndContext props so CalendarView DnD rescheduling & RBAC guards are tested deterministically
let capturedCalendarDndProps: {
  onDragStart?: (e: { active: { id: string } }) => void;
  onDragEnd?: (e: { active: { id: string }; over: { id: string } | null }) => void;
} | null = null;

vi.mock('@dnd-kit/core', async () => {
  const actual = await vi.importActual<typeof import('@dnd-kit/core')>('@dnd-kit/core');
  return {
    ...actual,
    DndContext: (props: React.ComponentProps<typeof actual.DndContext>) => {
      capturedCalendarDndProps = {
        onDragStart: props.onDragStart as typeof capturedCalendarDndProps extends infer T
          ? T extends { onDragStart?: infer F }
            ? F
            : never
          : never,
        onDragEnd: props.onDragEnd as typeof capturedCalendarDndProps extends infer T
          ? T extends { onDragEnd?: infer F }
            ? F
            : never
          : never
      };
      return <actual.DndContext {...props} />;
    }
  };
});

const ADMIN_SESSION: AuthSession = {
  user: {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'admin@teamdesk.local',
    displayName: 'Quang Thanh',
    avatarUrl: null
  },
  workspace: {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'TeamDesk HQ',
    slug: 'teamdesk-hq'
  },
  role: 'admin'
};

const VIEWER_SESSION: AuthSession = {
  ...ADMIN_SESSION,
  user: {
    id: '33333333-3333-4333-8333-333333333333',
    email: 'viewer@teamdesk.local',
    displayName: 'Minh Viewer',
    avatarUrl: null
  },
  role: 'viewer'
};

const STATUS_OPTIONS: SelectOptionDto[] = [
  { key: 'todo', label: 'Cần làm', color: 'slate' },
  { key: 'in_progress', label: 'Đang làm', color: 'blue' },
  { key: 'done', label: 'Hoàn thành', color: 'emerald' }
];

const PRIORITY_OPTIONS: SelectOptionDto[] = [
  { key: 'low', label: 'Thấp', color: 'slate' },
  { key: 'medium', label: 'Trung bình', color: 'blue' },
  { key: 'high', label: 'Cao', color: 'amber' }
];

const MEMBERS: MemberDto[] = [
  {
    userId: ADMIN_SESSION.user.id,
    displayName: ADMIN_SESSION.user.displayName,
    email: ADMIN_SESSION.user.email,
    avatarUrl: null,
    role: 'admin',
    isActive: true
  },
  {
    userId: VIEWER_SESSION.user.id,
    displayName: VIEWER_SESSION.user.displayName,
    email: VIEWER_SESSION.user.email,
    avatarUrl: null,
    role: 'viewer',
    isActive: true
  }
];

const PROPERTIES: DatabasePropertyDto[] = [
  {
    id: 'prop-status',
    databaseId: 'db-m3c',
    key: 'status',
    name: 'Trạng thái',
    type: 'status',
    configJson: { options: STATUS_OPTIONS },
    position: 'a0',
    isSystem: true
  },
  {
    id: 'prop-priority',
    databaseId: 'db-m3c',
    key: 'priority',
    name: 'Độ ưu tiên',
    type: 'select',
    configJson: { options: PRIORITY_OPTIONS },
    position: 'a1',
    isSystem: true
  },
  {
    id: 'prop-notes',
    databaseId: 'db-m3c',
    key: 'notes',
    name: 'Ghi chú',
    type: 'text',
    configJson: {},
    position: 'a2',
    isSystem: false
  },
  {
    id: 'prop-team',
    databaseId: 'db-m3c',
    key: 'team',
    name: 'Nhóm',
    type: 'select',
    configJson: {
      options: [
        { key: 'fe', label: 'Frontend', color: 'blue' },
        { key: 'be', label: 'Backend', color: 'purple' }
      ]
    },
    position: 'a3',
    isSystem: false
  },
  {
    id: 'prop-reviewer',
    databaseId: 'db-m3c',
    key: 'reviewer',
    name: 'Người duyệt',
    type: 'person',
    configJson: {},
    position: 'a4',
    isSystem: false
  },
  {
    id: 'prop-release',
    databaseId: 'db-m3c',
    key: 'release_date',
    name: 'Ngày phát hành',
    type: 'date',
    configJson: {},
    position: 'a5',
    isSystem: false
  }
];

function utc7Iso(offsetDays = 0): string {
  return normalizeDateOnlyToIso(addDaysDateOnly(getTodayDateOnlyUtc7(), offsetDays))!;
}

function utc7Ymd(offsetDays = 0): string {
  return addDaysDateOnly(getTodayDateOnlyUtc7(), offsetDays);
}

function makeItem(overrides: Partial<DatabaseItemSummaryDto> = {}): DatabaseItemSummaryDto {
  return {
    id: 'item-1',
    databaseId: 'db-m3c',
    pageId: 'pg-item-1',
    title: 'Sample Task',
    icon: null,
    isLocked: false,
    pageRowVersion: 1,
    statusKey: 'in_progress',
    priorityKey: 'high',
    assigneeId: ADMIN_SESSION.user.id,
    assignee: {
      id: ADMIN_SESSION.user.id,
      displayName: ADMIN_SESSION.user.displayName,
      email: ADMIN_SESSION.user.email
    },
    startDate: utc7Iso(0),
    dueDate: utc7Iso(2),
    position: 'a0',
    rowVersion: 1,
    openCommentCount: 0,
    customValues: {},
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false }
    }
  });
}

describe('M3c — F30 Timeline Direct Manipulation, F31 Calendar & Gallery Views, InlineDatabaseView & M3b §4 Polish', () => {
  const originalFetch = globalThis.fetch;
  const originalPointerEvent = globalThis.PointerEvent;

  beforeEach(() => {
    capturedCalendarDndProps = null;
    if (typeof globalThis.PointerEvent === 'undefined') {
      // jsdom does not ship PointerEvent; alias MouseEvent so clientX/button match real browsers
      (globalThis as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent = MouseEvent;
    }
    useWorkspaceStore.setState({
      session: ADMIN_SESSION,
      authChecked: true,
      activeSpaceId: 'sp-1',
      toasts: []
    });
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    if (originalPointerEvent === undefined) {
      delete (globalThis as unknown as { PointerEvent?: typeof MouseEvent }).PointerEvent;
    } else {
      globalThis.PointerEvent = originalPointerEvent;
    }
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. F30 — Timeline Direct Manipulation
  // =========================================================================
  describe('F30 — Timeline Direct Manipulation', () => {
    it('computeTimelineDragRange preserves duration on move and clamps startIdx <= endIdx on resize', () => {
      expect(computeTimelineDragRange('move', 100, 103, 4)).toEqual({ startIdx: 104, endIdx: 107 });
      expect(computeTimelineDragRange('move', 100, 103, -5)).toEqual({ startIdx: 95, endIdx: 98 });
      expect(computeTimelineDragRange('resize-start', 100, 103, 2)).toEqual({ startIdx: 102, endIdx: 103 });
      // Clamps when dragging start past end
      expect(computeTimelineDragRange('resize-start', 100, 103, 10)).toEqual({ startIdx: 103, endIdx: 103 });
      expect(computeTimelineDragRange('resize-end', 100, 103, 5)).toEqual({ startIdx: 100, endIdx: 108 });
      // Clamps when dragging end before start
      expect(computeTimelineDragRange('resize-end', 100, 103, -10)).toEqual({ startIdx: 100, endIdx: 100 });
    });

    it('drags Gantt bar horizontally to shift both dates, suppresses post-drag click, and lets pure click open Side-Peek', async () => {
      const onSelectItem = vi.fn();
      const onScheduleItem = vi.fn().mockResolvedValue(undefined);
      const item = makeItem({
        id: 'it-drag',
        title: 'Build Gantt',
        startDate: utc7Iso(0),
        dueDate: utc7Iso(2)
      });

      render(
        <TimelineView
          items={[item]}
          statusOptions={STATUS_OPTIONS}
          priorityOptions={PRIORITY_OPTIONS}
          canWrite={true}
          onSelectItem={onSelectItem}
          onScheduleItem={onScheduleItem}
        />
      );

      const bar = screen.getByTestId('timeline-bar-it-drag');
      expect(bar.tagName).toBe('DIV');
      expect(bar).toHaveAttribute('role', 'button');
      // Zero nested <button> inside bar
      expect(bar.querySelectorAll('button').length).toBe(0);

      // 1. Pure click opens Side-Peek
      fireEvent.pointerDown(bar, { button: 0, clientX: 200 });
      fireEvent.pointerUp(window, { clientX: 200 });
      fireEvent.click(bar);
      expect(onSelectItem).toHaveBeenCalledTimes(1);
      expect(onSelectItem).toHaveBeenCalledWith('it-drag');
      expect(onScheduleItem).not.toHaveBeenCalled();

      // 2. Horizontal drag +2 days (month zoom colWidth = 36px -> +72px)
      fireEvent.pointerDown(bar, { button: 0, clientX: 200 });
      fireEvent.pointerMove(window, { clientX: 272 });
      fireEvent.pointerUp(window, { clientX: 272 });
      // Synthetic click immediately following drag MUST be suppressed
      fireEvent.click(bar);

      await waitFor(() => {
        expect(onScheduleItem).toHaveBeenCalledWith(item, utc7Iso(2), utc7Iso(4));
      });
      expect(onSelectItem).toHaveBeenCalledTimes(1);
    });

    it('resizes left/right edges clamping startDate <= dueDate, aborts cleanly on pointercancel, and cleans window listeners on unmount', async () => {
      const onSelectItem = vi.fn();
      const onScheduleItem = vi.fn().mockResolvedValue(undefined);
      const item = makeItem({
        id: 'it-resize',
        title: 'Resize Me',
        startDate: utc7Iso(0),
        dueDate: utc7Iso(2)
      });

      const { unmount } = render(
        <TimelineView
          items={[item]}
          statusOptions={STATUS_OPTIONS}
          priorityOptions={PRIORITY_OPTIONS}
          canWrite={true}
          onSelectItem={onSelectItem}
          onScheduleItem={onScheduleItem}
        />
      );

      // Left handle: drag +10 days past dueDate -> clamped to startDate === dueDate (utc7Iso(2))
      const leftHandle = screen.getByTestId('timeline-resize-start-it-resize');
      fireEvent.pointerDown(leftHandle, { button: 0, clientX: 100 });
      fireEvent.pointerMove(window, { clientX: 100 + 36 * 10 });
      fireEvent.pointerUp(window, { clientX: 100 + 36 * 10 });

      await waitFor(() => {
        expect(onScheduleItem).toHaveBeenCalledWith(item, utc7Iso(2), utc7Iso(2));
      });

      // Right handle: drag +3 days -> dueDate shifts +3 while startDate stays
      onScheduleItem.mockClear();
      const rightHandle = screen.getByTestId('timeline-resize-end-it-resize');
      fireEvent.pointerDown(rightHandle, { button: 0, clientX: 300 });
      fireEvent.pointerMove(window, { clientX: 300 + 36 * 3 });
      fireEvent.pointerUp(window, { clientX: 300 + 36 * 3 });

      await waitFor(() => {
        expect(onScheduleItem).toHaveBeenCalledWith(item, utc7Iso(0), utc7Iso(5));
      });

      // pointercancel aborts without committing
      onScheduleItem.mockClear();
      fireEvent.pointerDown(rightHandle, { button: 0, clientX: 300 });
      fireEvent.pointerMove(window, { clientX: 300 + 36 * 4 });
      fireEvent.pointerCancel(window);
      expect(onScheduleItem).not.toHaveBeenCalled();

      // Unmount mid-drag cleans up window listeners and restores body styles
      const removeSpy = vi.spyOn(window, 'removeEventListener');
      fireEvent.pointerDown(rightHandle, { button: 0, clientX: 300 });
      expect(document.body.style.userSelect).toBe('none');
      unmount();
      expect(removeSpy).toHaveBeenCalledWith('pointermove', expect.any(Function));
      expect(removeSpy).toHaveBeenCalledWith('pointerup', expect.any(Function));
      expect(removeSpy).toHaveBeenCalledWith('pointercancel', expect.any(Function));
      expect(document.body.style.userSelect).toBe('');
    });

    it('clicks empty day cell on scheduled row preserving span, schedules unscheduled task via Chọn ngày pick-row, and toggles left table column', async () => {
      const onScheduleItem = vi.fn().mockResolvedValue(undefined);
      const onToggleShowTable = vi.fn();
      const scheduledItem = makeItem({
        id: 'it-sched',
        title: 'Scheduled 3d',
        startDate: utc7Iso(0),
        dueDate: utc7Iso(2) // span = 2 days
      });
      const unschedItem = makeItem({
        id: 'it-unsched',
        title: 'Backlog Item',
        startDate: null,
        dueDate: null
      });

      render(
        <TimelineView
          items={[scheduledItem, unschedItem]}
          statusOptions={STATUS_OPTIONS}
          priorityOptions={PRIORITY_OPTIONS}
          canWrite={true}
          onSelectItem={vi.fn()}
          onScheduleItem={onScheduleItem}
          onToggleShowTable={onToggleShowTable}
        />
      );

      // Click day cell (+4 days from today) on scheduled row -> start = +4, due = +6 (preserves 2-day span)
      const targetYmd = utc7Ymd(4);
      fireEvent.click(screen.getByTestId(`timeline-cell-it-sched-${targetYmd}`));
      await waitFor(() => {
        expect(onScheduleItem).toHaveBeenCalledWith(scheduledItem, utc7Iso(4), utc7Iso(6));
      });

      // Unscheduled "Chọn ngày" opens interactive pick-row and schedules start=due=clickedDate
      onScheduleItem.mockClear();
      fireEvent.click(screen.getByTestId('timeline-pick-date-it-unsched'));
      expect(screen.getByTestId('timeline-pick-row-it-unsched')).toBeInTheDocument();
      const pickYmd = utc7Ymd(3);
      fireEvent.click(screen.getByTestId(`timeline-unsched-cell-it-unsched-${pickYmd}`));
      await waitFor(() => {
        expect(onScheduleItem).toHaveBeenCalledWith(unschedItem, utc7Iso(3), utc7Iso(3));
      });

      // Toggle left column table off -> hides "Công việc" header and shifts today marker left by 256px
      const markerBefore = parseFloat(screen.getByTestId('timeline-today-marker').style.left);
      const toggleBtn = screen.getByTestId('timeline-toggle-table-btn');
      expect(toggleBtn).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(toggleBtn);
      expect(onToggleShowTable).toHaveBeenCalledWith(false);
      expect(toggleBtn).toHaveAttribute('aria-pressed', 'false');
      expect(screen.queryByText('Tiêu đề & trạng thái')).not.toBeInTheDocument();
      const markerAfter = parseFloat(screen.getByTestId('timeline-today-marker').style.left);
      expect(markerBefore - markerAfter).toBe(256);
    });

    it('enforces strict Viewer and locked-item RBAC guards (zero handles, zero interactive cells, zero writes)', () => {
      const onScheduleItem = vi.fn();
      const unlocked = makeItem({ id: 'it-open', title: 'Open Task', isLocked: false });
      const locked = makeItem({ id: 'it-lock', title: 'Locked Task', isLocked: true });
      const unsched = makeItem({ id: 'it-unsched', title: 'Unsched', startDate: null, dueDate: null });

      // 1. Viewer: zero resize handles, zero clickable day cells, zero schedule buttons
      const { rerender } = render(
        <TimelineView
          items={[unlocked, unsched]}
          statusOptions={STATUS_OPTIONS}
          priorityOptions={PRIORITY_OPTIONS}
          canWrite={false}
          onSelectItem={vi.fn()}
          onScheduleItem={onScheduleItem}
        />
      );
      expect(screen.queryByTestId('timeline-resize-start-it-open')).not.toBeInTheDocument();
      expect(screen.queryByTestId('timeline-resize-end-it-open')).not.toBeInTheDocument();
      expect(screen.queryByTestId(`timeline-cell-it-open-${utc7Ymd(0)}`)).not.toBeInTheDocument();
      expect(screen.queryByTestId('timeline-pick-date-it-unsched')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Đặt lịch 3 ngày/i })).not.toBeInTheDocument();

      // Drag attempt on bar as Viewer fires zero writes
      const viewerBar = screen.getByTestId('timeline-bar-it-open');
      fireEvent.pointerDown(viewerBar, { button: 0, clientX: 100 });
      fireEvent.pointerMove(window, { clientX: 250 });
      fireEvent.pointerUp(window, { clientX: 250 });
      expect(onScheduleItem).not.toHaveBeenCalled();

      // 2. Editor with locked item: locked item has zero handles & non-interactive cells
      rerender(
        <TimelineView
          items={[locked]}
          statusOptions={STATUS_OPTIONS}
          priorityOptions={PRIORITY_OPTIONS}
          canWrite={true}
          onSelectItem={vi.fn()}
          onScheduleItem={onScheduleItem}
        />
      );
      expect(screen.queryByTestId('timeline-resize-start-it-lock')).not.toBeInTheDocument();
      expect(screen.queryByTestId('timeline-resize-end-it-lock')).not.toBeInTheDocument();
      expect(screen.queryByTestId(`timeline-cell-it-lock-${utc7Ymd(0)}`)).not.toBeInTheDocument();
      const lockedBar = screen.getByTestId('timeline-bar-it-lock');
      fireEvent.pointerDown(lockedBar, { button: 0, clientX: 100 });
      fireEvent.pointerMove(window, { clientX: 250 });
      fireEvent.pointerUp(window, { clientX: 250 });
      expect(onScheduleItem).not.toHaveBeenCalled();
    });

    it('never traps future pure clicks on a Gantt bar after resize-handle drag or off-bar drag release', async () => {
      const onSelectItem = vi.fn();
      const onScheduleItem = vi.fn().mockResolvedValue(undefined);
      const item = makeItem({
        id: 'it-no-trap',
        title: 'Clickable After Resize',
        startDate: utc7Iso(0),
        dueDate: utc7Iso(2)
      });

      render(
        <TimelineView
          items={[item]}
          statusOptions={STATUS_OPTIONS}
          priorityOptions={PRIORITY_OPTIONS}
          canWrite={true}
          onSelectItem={onSelectItem}
          onScheduleItem={onScheduleItem}
        />
      );

      const bar = screen.getByTestId('timeline-bar-it-no-trap');
      const rightHandle = screen.getByTestId('timeline-resize-end-it-no-trap');

      // 1. Resize right edge (+72px = +2 days); handle click calls stopPropagation() so bar onClick never runs
      fireEvent.pointerDown(rightHandle, { button: 0, clientX: 300 });
      fireEvent.pointerMove(window, { clientX: 372 });
      fireEvent.pointerUp(window, { clientX: 372 });
      fireEvent.click(rightHandle);
      await waitFor(() => {
        expect(onScheduleItem).toHaveBeenCalledTimes(1);
      });

      // Immediate clean click gesture (pointerDown -> pointerUp -> click) MUST open Side-Peek on 1st click
      fireEvent.pointerDown(bar, { button: 0, clientX: 200 });
      fireEvent.pointerUp(window, { clientX: 200 });
      fireEvent.click(bar);
      expect(onSelectItem).toHaveBeenCalledTimes(1);
      expect(onSelectItem).toHaveBeenLastCalledWith('it-no-trap');

      // 2. Off-bar drag release (+108px = +3 days, no click on bar) -> wait >150ms -> bare click MUST open Side-Peek on 1st click
      fireEvent.pointerDown(bar, { button: 0, clientX: 200 });
      fireEvent.pointerMove(window, { clientX: 308 });
      fireEvent.pointerUp(window, { clientX: 308 });
      await waitFor(() => {
        expect(onScheduleItem).toHaveBeenCalledTimes(2);
      });

      await new Promise((r) => setTimeout(r, 170));
      fireEvent.click(bar);
      expect(onSelectItem).toHaveBeenCalledTimes(2);

      // 3. Another off-bar drag release -> immediate clean click gesture (even before 150ms, while commit is in flight) MUST open Side-Peek on 1st click
      fireEvent.pointerDown(bar, { button: 0, clientX: 200 });
      fireEvent.pointerMove(window, { clientX: 272 });
      fireEvent.pointerUp(window, { clientX: 272 });
      fireEvent.pointerDown(bar, { button: 0, clientX: 210 });
      fireEvent.pointerUp(window, { clientX: 210 });
      fireEvent.click(bar);
      expect(onSelectItem).toHaveBeenCalledTimes(3);
      await waitFor(() => {
        expect(onScheduleItem).toHaveBeenCalledTimes(3);
      });
    });
  });

  // =========================================================================
  // 2. F31 — CalendarView & GalleryView
  // =========================================================================
  describe('F31 — CalendarView & GalleryView', () => {
    it('computeCalendarReschedulePatch preserves exact duration, clamps startDate <= dueDate, and detects same-day no-ops', () => {
      // Both dates set: shift +5 days preserves 3-day duration
      expect(
        computeCalendarReschedulePatch(
          { startDate: '2026-05-01T00:00:00.000Z', dueDate: '2026-05-04T00:00:00.000Z' },
          '2026-05-09'
        )
      ).toEqual({
        startDate: '2026-05-06T00:00:00.000Z',
        dueDate: '2026-05-09T00:00:00.000Z'
      });

      // Same dueDate -> null (no-op)
      expect(
        computeCalendarReschedulePatch(
          { startDate: '2026-05-01T00:00:00.000Z', dueDate: '2026-05-04T00:00:00.000Z' },
          '2026-05-04'
        )
      ).toBeNull();

      // Only dueDate set
      expect(
        computeCalendarReschedulePatch(
          { startDate: null, dueDate: '2026-05-04T00:00:00.000Z' },
          '2026-05-10'
        )
      ).toEqual({ dueDate: '2026-05-10T00:00:00.000Z' });

      // Only startDate set
      expect(
        computeCalendarReschedulePatch(
          { startDate: '2026-05-04T00:00:00.000Z', dueDate: null },
          '2026-05-08'
        )
      ).toEqual({ startDate: '2026-05-08T00:00:00.000Z' });

      // Unscheduled item -> sets both startDate & dueDate
      expect(
        computeCalendarReschedulePatch({ startDate: null, dueDate: null }, '2026-05-12')
      ).toEqual({
        startDate: '2026-05-12T00:00:00.000Z',
        dueDate: '2026-05-12T00:00:00.000Z'
      });
    });

    it('renders CalendarView month/week modes, navigates, reschedules via DnD, creates task on day cell, and handles unscheduled + errors', async () => {
      const onChangeMode = vi.fn();
      const onSelectItem = vi.fn();
      const onRescheduleItem = vi.fn().mockResolvedValue(undefined);
      const onQuickCreateOnDate = vi.fn().mockResolvedValue(undefined);

      const today = getTodayDateOnlyUtc7();
      const targetDay = addDaysDateOnly(today, 2);
      const sched = makeItem({
        id: 'cal-1',
        title: 'Launch Beta',
        startDate: utc7Iso(-1),
        dueDate: utc7Iso(0)
      });
      const unsched = makeItem({
        id: 'cal-unsched',
        title: 'Unscheduled Note',
        startDate: null,
        dueDate: null
      });

      render(
        <CalendarView
          items={[sched, unsched]}
          properties={PROPERTIES}
          statusOptions={STATUS_OPTIONS}
          priorityOptions={PRIORITY_OPTIONS}
          members={MEMBERS}
          visiblePropertyKeys={['status', 'priority']}
          canWrite={true}
          onChangeCalendarMode={onChangeMode}
          onSelectItem={onSelectItem}
          onRescheduleItem={onRescheduleItem}
          onQuickCreateOnDate={onQuickCreateOnDate}
        />
      );

      expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
      // Click task pill opens Side-Peek
      fireEvent.click(screen.getByTestId('calendar-item-cal-1'));
      expect(onSelectItem).toHaveBeenCalledWith('cal-1');

      // Switch to Week mode -> 7 day cells rendered
      fireEvent.click(screen.getByTestId('calendar-mode-week'));
      expect(onChangeMode).toHaveBeenCalledWith('week');
      expect(document.querySelectorAll('[data-testid^="calendar-day-"]').length).toBe(7);

      // Navigate Next / Hôm nay
      const initialHeading = screen.getByTestId('calendar-heading').textContent;
      fireEvent.click(screen.getByRole('button', { name: 'Sau' }));
      expect(screen.getByTestId('calendar-heading').textContent).not.toBe(initialHeading);
      fireEvent.click(screen.getByRole('button', { name: 'Hôm nay' }));
      expect(screen.getByTestId('calendar-heading').textContent).toBe(initialHeading);

      // Switch back to Month mode
      fireEvent.click(screen.getByTestId('calendar-mode-month'));
      expect(document.querySelectorAll('[data-testid^="calendar-day-"]').length).toBeGreaterThanOrEqual(28);

      // DnD reschedule cal-1 from today -> targetDay (+2) shifts both startDate & dueDate
      expect(capturedCalendarDndProps?.onDragEnd).toBeDefined();
      act(() => {
        capturedCalendarDndProps!.onDragEnd!({
          active: { id: 'cal-item:cal-1' },
          over: { id: `cal-day:${targetDay}` }
        });
      });
      await waitFor(() => {
        expect(onRescheduleItem).toHaveBeenCalledWith(sched, {
          startDate: utc7Iso(1),
          dueDate: utc7Iso(2)
        });
      });

      // Unscheduled 1-click "Đặt hôm nay"
      onRescheduleItem.mockClear();
      fireEvent.click(screen.getByTestId('calendar-schedule-today-cal-unsched'));
      await waitFor(() => {
        expect(onRescheduleItem).toHaveBeenCalledWith(unsched, {
          startDate: utc7Iso(0),
          dueDate: utc7Iso(0)
        });
      });

      // Click '+' on a day cell -> opens AnchoredPopover quick-create -> submits startDate = dueDate
      fireEvent.click(screen.getByTestId(`calendar-add-${today}`));
      const form = screen.getByTestId('calendar-quick-create-form');
      fireEvent.change(within(form).getByLabelText('Tiêu đề công việc mới'), {
        target: { value: 'Sprint Demo' }
      });
      fireEvent.submit(form);
      await waitFor(() => {
        expect(onQuickCreateOnDate).toHaveBeenCalledWith('Sprint Demo', utc7Iso(0));
      });

      // Error handling when onRescheduleItem rejects -> shows role="alert", no unhandled rejection
      onRescheduleItem.mockRejectedValueOnce(new Error('Xung đột phiên bản lịch'));
      act(() => {
        capturedCalendarDndProps!.onDragEnd!({
          active: { id: 'cal-item:cal-1' },
          over: { id: `cal-day:${targetDay}` }
        });
      });
      expect(await screen.findByRole('alert')).toHaveTextContent('Xung đột phiên bản lịch');
    });

    it('enforces Viewer and locked-item RBAC guards in CalendarView', () => {
      const onRescheduleItem = vi.fn();
      const onQuickCreateOnDate = vi.fn();
      const today = getTodayDateOnlyUtc7();
      const nextDay = addDaysDateOnly(today, 1);
      const locked = makeItem({ id: 'cal-locked', title: 'Locked Event', isLocked: true });

      const { rerender } = render(
        <CalendarView
          items={[makeItem({ id: 'cal-v', title: 'Viewer Event' }), makeItem({ id: 'cal-u', startDate: null, dueDate: null })]}
          properties={PROPERTIES}
          statusOptions={STATUS_OPTIONS}
          priorityOptions={PRIORITY_OPTIONS}
          members={MEMBERS}
          visiblePropertyKeys={['status']}
          canWrite={false}
          onSelectItem={vi.fn()}
          onRescheduleItem={onRescheduleItem}
          onQuickCreateOnDate={onQuickCreateOnDate}
        />
      );

      expect(screen.queryByTestId(`calendar-add-${today}`)).not.toBeInTheDocument();
      expect(screen.queryByTestId('calendar-schedule-today-cal-u')).not.toBeInTheDocument();
      act(() => {
        capturedCalendarDndProps?.onDragEnd?.({
          active: { id: 'cal-item:cal-v' },
          over: { id: `cal-day:${nextDay}` }
        });
      });
      expect(onRescheduleItem).not.toHaveBeenCalled();

      // Locked item ignored even for writer
      rerender(
        <CalendarView
          items={[locked]}
          properties={PROPERTIES}
          statusOptions={STATUS_OPTIONS}
          priorityOptions={PRIORITY_OPTIONS}
          members={MEMBERS}
          visiblePropertyKeys={['status']}
          canWrite={true}
          onSelectItem={vi.fn()}
          onRescheduleItem={onRescheduleItem}
          onQuickCreateOnDate={onQuickCreateOnDate}
        />
      );
      act(() => {
        capturedCalendarDndProps?.onDragEnd?.({
          active: { id: 'cal-item:cal-locked' },
          over: { id: `cal-day:${nextDay}` }
        });
      });
      expect(onRescheduleItem).not.toHaveBeenCalled();
    });

    it('renders GalleryView cover/content/none modes, visible properties, comment count, and Viewer-gated inline create card', async () => {
      const onChangeCover = vi.fn();
      const onSelectItem = vi.fn();
      const onQuickCreate = vi.fn().mockResolvedValue(undefined);
      const itemWithText = makeItem({
        id: 'gal-1',
        title: 'Design Spec',
        icon: 'rocket',
        openCommentCount: 3,
        customValues: { notes: 'Chi tiết kiến trúc giao diện Dark Mode chuẩn Notion' }
      });

      const { rerender } = render(
        <GalleryView
          items={[itemWithText]}
          properties={PROPERTIES}
          statusOptions={STATUS_OPTIONS}
          priorityOptions={PRIORITY_OPTIONS}
          members={MEMBERS}
          visiblePropertyKeys={['status', 'priority']}
          canWrite={true}
          onChangeGalleryCover={onChangeCover}
          onSelectItem={onSelectItem}
          onQuickCreate={onQuickCreate}
        />
      );

      expect(screen.getByTestId('gallery-view')).toBeInTheDocument();
      expect(screen.getByTestId('gallery-card-cover-gal-1')).toBeInTheDocument();
      expect(screen.getByText('3 bình luận')).toBeInTheDocument();

      // Switch to content mode -> renders custom text preview
      fireEvent.click(screen.getByTestId('gallery-cover-content'));
      expect(onChangeCover).toHaveBeenCalledWith('content');
      expect(screen.getByTestId('gallery-card-content-gal-1')).toHaveTextContent(
        'Chi tiết kiến trúc giao diện Dark Mode chuẩn Notion'
      );

      // Switch to none mode -> hides both cover and content preview
      fireEvent.click(screen.getByTestId('gallery-cover-none'));
      expect(onChangeCover).toHaveBeenCalledWith('none');
      expect(screen.queryByTestId('gallery-card-cover-gal-1')).not.toBeInTheDocument();
      expect(screen.queryByTestId('gallery-card-content-gal-1')).not.toBeInTheDocument();

      // Click card -> onSelectItem
      fireEvent.click(screen.getByTestId('gallery-card-gal-1'));
      expect(onSelectItem).toHaveBeenCalledWith('gal-1');

      // "+ Tạo mới" inline form
      fireEvent.click(screen.getByTestId('gallery-add-card'));
      const form = screen.getByTestId('gallery-add-form');
      fireEvent.change(within(form).getByLabelText('Tiêu đề công việc mới'), {
        target: { value: 'New Gallery Card' }
      });
      fireEvent.submit(form);
      await waitFor(() => {
        expect(onQuickCreate).toHaveBeenCalledWith('New Gallery Card');
      });

      // Viewer hides "+ Tạo mới"
      rerender(
        <GalleryView
          items={[itemWithText]}
          properties={PROPERTIES}
          statusOptions={STATUS_OPTIONS}
          priorityOptions={PRIORITY_OPTIONS}
          members={MEMBERS}
          visiblePropertyKeys={['status']}
          canWrite={false}
          onSelectItem={onSelectItem}
          onQuickCreate={onQuickCreate}
        />
      );
      expect(screen.queryByTestId('gallery-add-card')).not.toBeInTheDocument();
    });

    it('guards CalendarView and GalleryView quick-create forms synchronously against same-tick double-submit and locks cancel controls while pending', async () => {
      const today = getTodayDateOnlyUtc7();

      // 1. CalendarView same-tick double-submit & pending cancel lock
      let resolveCalCreate!: () => void;
      const onQuickCreateOnDate = vi.fn().mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            resolveCalCreate = resolve;
          })
      );

      const { unmount: unmountCal } = render(
        <CalendarView
          items={[makeItem({ id: 'cal-guard', title: 'Existing' })]}
          properties={PROPERTIES}
          statusOptions={STATUS_OPTIONS}
          priorityOptions={PRIORITY_OPTIONS}
          members={MEMBERS}
          visiblePropertyKeys={['status']}
          canWrite={true}
          onSelectItem={vi.fn()}
          onQuickCreateOnDate={onQuickCreateOnDate}
        />
      );

      fireEvent.click(screen.getByTestId(`calendar-add-${today}`));
      const calForm = screen.getByTestId('calendar-quick-create-form');
      fireEvent.change(within(calForm).getByLabelText('Tiêu đề công việc mới'), {
        target: { value: 'Rapid Calendar Task' }
      });

      // Dispatch two submit events in the same tick before React flushes pending state
      fireEvent.submit(calForm);
      fireEvent.submit(calForm);
      expect(onQuickCreateOnDate).toHaveBeenCalledTimes(1);

      // X and Hủy buttons must be disabled while pending and must NOT dismiss popover
      await waitFor(() => {
        expect(within(calForm).getByRole('button', { name: 'Đóng tạo nhanh' })).toBeDisabled();
        expect(within(calForm).getByRole('button', { name: 'Hủy' })).toBeDisabled();
      });
      fireEvent.click(within(calForm).getByRole('button', { name: 'Đóng tạo nhanh' }));
      fireEvent.click(within(calForm).getByRole('button', { name: 'Hủy' }));
      expect(screen.getByTestId('calendar-quick-create-form')).toBeInTheDocument();

      await act(async () => {
        resolveCalCreate();
      });
      await waitFor(() => {
        expect(screen.queryByTestId('calendar-quick-create-form')).not.toBeInTheDocument();
      });
      unmountCal();

      // 2. GalleryView same-tick double-submit, pending lock, and Escape stopPropagation
      let resolveGalCreate!: () => void;
      const onQuickCreate = vi.fn().mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            resolveGalCreate = resolve;
          })
      );
      const parentKeyDown = vi.fn();

      render(
        <div onKeyDown={parentKeyDown}>
          <GalleryView
            items={[makeItem({ id: 'gal-guard', title: 'Existing Card' })]}
            properties={PROPERTIES}
            statusOptions={STATUS_OPTIONS}
            priorityOptions={PRIORITY_OPTIONS}
            members={MEMBERS}
            visiblePropertyKeys={['status']}
            canWrite={true}
            onSelectItem={vi.fn()}
            onQuickCreate={onQuickCreate}
          />
        </div>
      );

      fireEvent.click(screen.getByTestId('gallery-add-card'));
      const galForm = screen.getByTestId('gallery-add-form');
      fireEvent.change(within(galForm).getByLabelText('Tiêu đề công việc mới'), {
        target: { value: 'Rapid Gallery Task' }
      });

      // Two same-tick submits -> strictly 1 call
      fireEvent.submit(galForm);
      fireEvent.submit(galForm);
      expect(onQuickCreate).toHaveBeenCalledTimes(1);

      // Pending lock blocks Escape, X, and Hủy; Escape stops propagation to parent
      await waitFor(() => {
        expect(within(galForm).getByRole('button', { name: 'Hủy tạo mới' })).toBeDisabled();
        expect(within(galForm).getByRole('button', { name: 'Hủy' })).toBeDisabled();
      });
      fireEvent.keyDown(galForm, { key: 'Escape' });
      expect(parentKeyDown).not.toHaveBeenCalled();
      expect(screen.getByTestId('gallery-add-form')).toBeInTheDocument();

      await act(async () => {
        resolveGalCreate();
      });
      await waitFor(() => {
        expect(screen.queryByTestId('gallery-add-form')).not.toBeInTheDocument();
      });

      // Idle Escape closes form and stops propagation to parent container
      fireEvent.click(screen.getByTestId('gallery-add-card'));
      const galForm2 = screen.getByTestId('gallery-add-form');
      fireEvent.keyDown(galForm2, { key: 'Escape' });
      expect(parentKeyDown).not.toHaveBeenCalled();
      expect(screen.queryByTestId('gallery-add-form')).not.toBeInTheDocument();
    });
  });

  // =========================================================================
  // 3. InlineDatabaseView 6-Layout Support
  // =========================================================================
  describe('InlineDatabaseView — All 6 DatabaseViewTypes', () => {
    it('hydrates initialViewId for calendar/gallery/timeline and switches cleanly across all 6 tabs while preserving Viewer RBAC', async () => {
      const views: DatabaseViewDto[] = [
        {
          id: 'v-table',
          databaseId: 'db-inline',
          name: 'Bảng',
          type: 'table',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status', 'priority'],
          configJson: {},
          position: 'a0',
          isDefault: true
        },
        {
          id: 'v-cal',
          databaseId: 'db-inline',
          name: 'Lịch',
          type: 'calendar',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: { calendarMode: 'week' },
          position: 'a1',
          isDefault: false
        },
        {
          id: 'v-gal',
          databaseId: 'db-inline',
          name: 'Thư viện',
          type: 'gallery',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: { galleryCover: 'content' },
          position: 'a2',
          isDefault: false
        }
      ];

      const payload: DatabasePayloadDto = {
        database: {
          id: 'db-inline',
          spaceId: 'sp-1',
          hostPageId: 'pg-host',
          name: 'Inline 6-Layout DB',
          icon: 'kanban',
          description: '',
          position: 'a0'
        },
        properties: PROPERTIES,
        views,
        items: [makeItem({ id: 'in-1', databaseId: 'db-inline', title: 'Inline Task Alpha' })],
        total: 1,
        limit: 50,
        offset: 0,
        hasMore: false
      };

      globalThis.fetch = vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/databases/db-inline')) {
          return Promise.resolve(jsonResponse(payload));
        }
        return Promise.resolve(jsonResponse({ items: MEMBERS }));
      });

      const qc = makeQueryClient();
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <InlineDatabaseView databaseId="db-inline" initialViewId="v-cal" />
          </MemoryRouter>
        </QueryClientProvider>
      );

      // Hydrates directly into CalendarView (week mode from view configJson)
      expect(await screen.findByTestId('calendar-view')).toBeInTheDocument();
      expect(screen.getByTestId('calendar-mode-week')).toHaveAttribute('aria-pressed', 'true');
      expect(document.querySelectorAll('[data-testid^="calendar-day-"]').length).toBe(7);

      // Embedded Calendar toggle (Tuần -> Tháng) MUST update aria-pressed & day grid interactively
      fireEvent.click(screen.getByTestId('calendar-mode-month'));
      expect(screen.getByTestId('calendar-mode-month')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('calendar-mode-week')).toHaveAttribute('aria-pressed', 'false');
      expect(document.querySelectorAll('[data-testid^="calendar-day-"]').length).toBeGreaterThanOrEqual(28);

      // All 6 tabs present with exact labels
      const tablist = screen.getByRole('tablist', { name: 'Chế độ xem bảng nhúng' });
      for (const label of ['Bảng', 'Kanban', 'Danh sách', 'Timeline', 'Lịch', 'Thư viện']) {
        expect(within(tablist).getByRole('tab', { name: label })).toBeInTheDocument();
      }

      // Switch to Gallery -> hydrates galleryCover='content', and clicking Không có / Ảnh bìa updates rendered cards
      fireEvent.click(within(tablist).getByRole('tab', { name: 'Thư viện' }));
      expect(screen.getByTestId('gallery-view')).toBeInTheDocument();
      expect(screen.getByTestId('gallery-card-in-1')).toBeInTheDocument();
      expect(screen.getByTestId('gallery-cover-content')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('gallery-card-content-in-1')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('gallery-cover-none'));
      expect(screen.getByTestId('gallery-cover-none')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('gallery-cover-content')).toHaveAttribute('aria-pressed', 'false');
      expect(screen.queryByTestId('gallery-card-content-in-1')).not.toBeInTheDocument();
      expect(screen.queryByTestId('gallery-card-cover-in-1')).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId('gallery-cover-cover'));
      expect(screen.getByTestId('gallery-cover-cover')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('gallery-card-cover-in-1')).toBeInTheDocument();

      // Switch to Timeline -> renders TimelineView & clicking Ẩn bảng / Hiện bảng toggles left column interactively
      fireEvent.click(within(tablist).getByRole('tab', { name: 'Timeline' }));
      expect(screen.getByTestId('timeline-bar-in-1')).toBeInTheDocument();
      const timelineToggleBtn = screen.getByTestId('timeline-toggle-table-btn');
      expect(timelineToggleBtn).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByText('Tiêu đề & trạng thái')).toBeInTheDocument();

      fireEvent.click(timelineToggleBtn);
      expect(timelineToggleBtn).toHaveAttribute('aria-pressed', 'false');
      expect(timelineToggleBtn).toHaveTextContent('Hiện bảng');
      expect(screen.queryByText('Tiêu đề & trạng thái')).not.toBeInTheDocument();

      fireEvent.click(timelineToggleBtn);
      expect(timelineToggleBtn).toHaveAttribute('aria-pressed', 'true');
      expect(timelineToggleBtn).toHaveTextContent('Ẩn bảng');
      expect(screen.getByText('Tiêu đề & trạng thái')).toBeInTheDocument();
    });

    it('re-hydrates view & resets local overrides when initialViewId prop changes externally (P2.4a + Undo/Redo echo)', async () => {
      const db1Views: DatabaseViewDto[] = [
        {
          id: 'v-table-1',
          databaseId: 'db-1',
          name: 'Bảng',
          type: 'table',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status', 'priority'],
          configJson: {},
          position: 'a0',
          isDefault: true
        },
        {
          id: 'v-cal-week-1',
          databaseId: 'db-1',
          name: 'Lịch tuần 1',
          type: 'calendar',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: { calendarMode: 'week' },
          position: 'a1',
          isDefault: false
        },
        {
          id: 'v-cal-week-2',
          databaseId: 'db-1',
          name: 'Lịch tuần 2',
          type: 'calendar',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: { calendarMode: 'week' },
          position: 'a2',
          isDefault: false
        },
        {
          id: 'v-gal-content-1',
          databaseId: 'db-1',
          name: 'Thư viện nội dung',
          type: 'gallery',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: { galleryCover: 'content' },
          position: 'a3',
          isDefault: false
        }
      ];

      const db1Payload: DatabasePayloadDto = {
        database: {
          id: 'db-1',
          spaceId: 'sp-1',
          hostPageId: 'pg-host',
          name: 'DB One',
          icon: 'kanban',
          description: '',
          position: 'a0'
        },
        properties: PROPERTIES,
        views: db1Views,
        items: [makeItem({ id: 'db1-it-1', databaseId: 'db-1', title: 'Task One' })],
        total: 1,
        limit: 50,
        offset: 0,
        hasMore: false
      };

      globalThis.fetch = vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/databases/db-1')) {
          return Promise.resolve(jsonResponse(db1Payload));
        }
        return Promise.resolve(jsonResponse({ items: MEMBERS }));
      });

      const qc = makeQueryClient();
      const onSelectViewId = vi.fn();
      const { rerender } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <InlineDatabaseView
              databaseId="db-1"
              initialViewId="v-cal-week-1"
              editable={true}
              onSelectViewId={onSelectViewId}
            />
          </MemoryRouter>
        </QueryClientProvider>
      );

      // Hydrates v-cal-week-1 (week mode)
      expect(await screen.findByTestId('calendar-view')).toBeInTheDocument();
      expect(screen.getByTestId('calendar-mode-week')).toHaveAttribute('aria-pressed', 'true');

      // Toggle local override to month
      fireEvent.click(screen.getByTestId('calendar-mode-month'));
      expect(screen.getByTestId('calendar-mode-month')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('calendar-mode-week')).toHaveAttribute('aria-pressed', 'false');

      // Rerender with another calendar view initialViewId="v-cal-week-2" -> MUST reset override back to week
      rerender(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <InlineDatabaseView
              databaseId="db-1"
              initialViewId="v-cal-week-2"
              editable={true}
              onSelectViewId={onSelectViewId}
            />
          </MemoryRouter>
        </QueryClientProvider>
      );
      await waitFor(() => {
        expect(screen.getByTestId('calendar-mode-week')).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByTestId('calendar-mode-month')).toHaveAttribute('aria-pressed', 'false');
      });

      // Rerender with gallery view initialViewId="v-gal-content-1" -> MUST switch to Gallery with galleryCover='content'
      rerender(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <InlineDatabaseView
              databaseId="db-1"
              initialViewId="v-gal-content-1"
              editable={true}
              onSelectViewId={onSelectViewId}
            />
          </MemoryRouter>
        </QueryClientProvider>
      );
      expect(await screen.findByTestId('gallery-view')).toBeInTheDocument();
      expect(screen.getByTestId('gallery-cover-content')).toHaveAttribute('aria-pressed', 'true');

      // Internal tab click emits onSelectViewId; echoing that same viewId back MUST NOT wipe a local override,
      // whereas a subsequent external Undo to v-cal-week-1 MUST re-hydrate cleanly.
      const tablist = screen.getByRole('tablist', { name: 'Chế độ xem bảng nhúng' });
      fireEvent.click(within(tablist).getByRole('tab', { name: 'Lịch' }));
      expect(onSelectViewId).toHaveBeenLastCalledWith('v-cal-week-1');
      fireEvent.click(screen.getByTestId('calendar-mode-month'));
      expect(screen.getByTestId('calendar-mode-month')).toHaveAttribute('aria-pressed', 'true');

      // Echo parent updateAttributes({ viewId: 'v-cal-week-1' }) -> preserves user's local 'month' override
      rerender(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <InlineDatabaseView
              databaseId="db-1"
              initialViewId="v-cal-week-1"
              editable={true}
              onSelectViewId={onSelectViewId}
            />
          </MemoryRouter>
        </QueryClientProvider>
      );
      expect(screen.getByTestId('calendar-mode-month')).toHaveAttribute('aria-pressed', 'true');

      // External Undo back to v-gal-content-1 -> switches to Gallery & resets overrides cleanly
      rerender(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <InlineDatabaseView
              databaseId="db-1"
              initialViewId="v-gal-content-1"
              editable={true}
              onSelectViewId={onSelectViewId}
            />
          </MemoryRouter>
        </QueryClientProvider>
      );
      expect(await screen.findByTestId('gallery-view')).toBeInTheDocument();
      expect(screen.getByTestId('gallery-cover-content')).toHaveAttribute('aria-pressed', 'true');
    });

    it('cleanly remounts & hydrates new databaseId + initialViewId with zero stale layout or override leakage (P2.4b)', async () => {
      const db1Payload: DatabasePayloadDto = {
        database: {
          id: 'db-1',
          spaceId: 'sp-1',
          hostPageId: 'pg-host',
          name: 'DB One',
          icon: 'kanban',
          description: '',
          position: 'a0'
        },
        properties: PROPERTIES,
        views: [
          {
            id: 'v-cal-week-1',
            databaseId: 'db-1',
            name: 'Lịch DB1',
            type: 'calendar',
            groupByPropertyId: null,
            filtersJson: [],
            sortsJson: [],
            visiblePropertyKeys: ['status'],
            configJson: { calendarMode: 'week' },
            position: 'a0',
            isDefault: true
          }
        ],
        items: [makeItem({ id: 'db1-it-1', databaseId: 'db-1', title: 'DB1 Task' })],
        total: 1,
        limit: 50,
        offset: 0,
        hasMore: false
      };

      const db2Payload: DatabasePayloadDto = {
        database: {
          id: 'db-2',
          spaceId: 'sp-1',
          hostPageId: 'pg-host',
          name: 'DB Two',
          icon: 'kanban',
          description: '',
          position: 'a1'
        },
        properties: PROPERTIES,
        views: [
          {
            id: 'v-cal-week-db2',
            databaseId: 'db-2',
            name: 'Lịch DB2',
            type: 'calendar',
            groupByPropertyId: null,
            filtersJson: [],
            sortsJson: [],
            visiblePropertyKeys: ['status'],
            configJson: { calendarMode: 'week' },
            position: 'a0',
            isDefault: false
          },
          {
            id: 'v-gal-none-db2',
            databaseId: 'db-2',
            name: 'Thư viện DB2',
            type: 'gallery',
            groupByPropertyId: null,
            filtersJson: [],
            sortsJson: [],
            visiblePropertyKeys: ['status'],
            configJson: { galleryCover: 'none' },
            position: 'a1',
            isDefault: true
          }
        ],
        items: [makeItem({ id: 'db2-it-1', databaseId: 'db-2', title: 'DB2 Gallery Task' })],
        total: 1,
        limit: 50,
        offset: 0,
        hasMore: false
      };

      globalThis.fetch = vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/databases/db-1')) {
          return Promise.resolve(jsonResponse(db1Payload));
        }
        if (url.includes('/api/v1/databases/db-2')) {
          return Promise.resolve(jsonResponse(db2Payload));
        }
        return Promise.resolve(jsonResponse({ items: MEMBERS }));
      });

      const qc = makeQueryClient();
      const { rerender } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <InlineDatabaseView databaseId="db-1" initialViewId="v-cal-week-1" />
          </MemoryRouter>
        </QueryClientProvider>
      );

      expect(await screen.findByTestId('calendar-view')).toBeInTheDocument();
      expect(screen.getByTestId('calendar-mode-week')).toHaveAttribute('aria-pressed', 'true');

      // Toggle calendar mode override on db-1
      fireEvent.click(screen.getByTestId('calendar-mode-month'));
      expect(screen.getByTestId('calendar-mode-month')).toHaveAttribute('aria-pressed', 'true');

      // Switch databaseId="db-2" + initialViewId="v-gal-none-db2" -> MUST render Gallery with galleryCover='none'
      rerender(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <InlineDatabaseView databaseId="db-2" initialViewId="v-gal-none-db2" />
          </MemoryRouter>
        </QueryClientProvider>
      );

      expect(await screen.findByTestId('gallery-view')).toBeInTheDocument();
      expect(screen.getByTestId('inline-database-view')).toHaveAttribute('data-database-id', 'db-2');
      expect(screen.getByTestId('gallery-cover-none')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.queryByTestId('gallery-card-cover-db2-it-1')).not.toBeInTheDocument();
      expect(screen.queryByTestId('gallery-card-content-db2-it-1')).not.toBeInTheDocument();
    });

    it('clears activeViewId & resets overrides when switching to a layout tab without a saved view and back (P2.4c)', async () => {
      // Views contain only table, calendar (week), gallery — NO saved timeline view
      const views: DatabaseViewDto[] = [
        {
          id: 'v-table',
          databaseId: 'db-no-tl',
          name: 'Bảng',
          type: 'table',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: {},
          position: 'a0',
          isDefault: true
        },
        {
          id: 'v-cal-week-1',
          databaseId: 'db-no-tl',
          name: 'Lịch tuần',
          type: 'calendar',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: { calendarMode: 'week', timelineShowTable: false },
          position: 'a1',
          isDefault: false
        },
        {
          id: 'v-gal-content-1',
          databaseId: 'db-no-tl',
          name: 'Thư viện',
          type: 'gallery',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: { galleryCover: 'content' },
          position: 'a2',
          isDefault: false
        }
      ];

      const payload: DatabasePayloadDto = {
        database: {
          id: 'db-no-tl',
          spaceId: 'sp-1',
          hostPageId: 'pg-host',
          name: 'DB Without Timeline View',
          icon: 'kanban',
          description: '',
          position: 'a0'
        },
        properties: PROPERTIES,
        views,
        items: [makeItem({ id: 'notl-1', databaseId: 'db-no-tl', title: 'No Timeline Saved View Task' })],
        total: 1,
        limit: 50,
        offset: 0,
        hasMore: false
      };

      globalThis.fetch = vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/databases/db-no-tl')) {
          return Promise.resolve(jsonResponse(payload));
        }
        return Promise.resolve(jsonResponse({ items: MEMBERS }));
      });

      const qc = makeQueryClient();
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <InlineDatabaseView databaseId="db-no-tl" initialViewId="v-cal-week-1" />
          </MemoryRouter>
        </QueryClientProvider>
      );

      expect(await screen.findByTestId('calendar-view')).toBeInTheDocument();
      expect(screen.getByTestId('calendar-mode-week')).toHaveAttribute('aria-pressed', 'true');

      // Override calendar mode to month
      fireEvent.click(screen.getByTestId('calendar-mode-month'));
      expect(screen.getByTestId('calendar-mode-month')).toHaveAttribute('aria-pressed', 'true');

      const tablist = screen.getByRole('tablist', { name: 'Chế độ xem bảng nhúng' });

      // Switch to Timeline (NO saved timeline view) -> MUST NOT leak v-cal-week-1's timelineShowTable: false config
      fireEvent.click(within(tablist).getByRole('tab', { name: 'Timeline' }));
      expect(screen.getByTestId('timeline-bar-notl-1')).toBeInTheDocument();
      expect(screen.getByTestId('timeline-toggle-table-btn')).toHaveAttribute('aria-pressed', 'true');

      // Toggle timelineShowTable override to false, then switch back to Lịch
      fireEvent.click(screen.getByTestId('timeline-toggle-table-btn'));
      expect(screen.getByTestId('timeline-toggle-table-btn')).toHaveAttribute('aria-pressed', 'false');

      // Switch back to Lịch -> calendarMode MUST reset cleanly to saved 'week' (override cleared!)
      fireEvent.click(within(tablist).getByRole('tab', { name: 'Lịch' }));
      expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
      expect(screen.getByTestId('calendar-mode-week')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('calendar-mode-month')).toHaveAttribute('aria-pressed', 'false');

      // Switch back to Timeline again -> timelineShowTable override MUST also have been cleared back to default true
      fireEvent.click(within(tablist).getByRole('tab', { name: 'Timeline' }));
      expect(screen.getByTestId('timeline-toggle-table-btn')).toHaveAttribute('aria-pressed', 'true');
    });

    it('preserves Timeline tab when TipTap-style queueMicrotask host echoes earlier Lịch viewId after rapid Lịch -> Timeline click (P3.1g / P3.1j)', async () => {
      // DB has saved table, calendar (week), gallery (content) — NO saved timeline view
      const views: DatabaseViewDto[] = [
        {
          id: 'v-table',
          databaseId: 'db-tiptap-mt',
          name: 'Bảng',
          type: 'table',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: {},
          position: 'a0',
          isDefault: true
        },
        {
          id: 'v-cal-week-1',
          databaseId: 'db-tiptap-mt',
          name: 'Lịch tuần',
          type: 'calendar',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: { calendarMode: 'week' },
          position: 'a1',
          isDefault: false
        },
        {
          id: 'v-gal-content-1',
          databaseId: 'db-tiptap-mt',
          name: 'Thư viện',
          type: 'gallery',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: { galleryCover: 'content' },
          position: 'a2',
          isDefault: false
        }
      ];

      const payload: DatabasePayloadDto = {
        database: {
          id: 'db-tiptap-mt',
          spaceId: 'sp-1',
          hostPageId: 'pg-host',
          name: 'Deferred TipTap Host DB',
          icon: 'kanban',
          description: '',
          position: 'a0'
        },
        properties: PROPERTIES,
        views,
        items: [makeItem({ id: 'def-1', databaseId: 'db-tiptap-mt', title: 'Deferred Echo Task' })],
        total: 1,
        limit: 50,
        offset: 0,
        hasMore: false
      };

      globalThis.fetch = vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/databases/db-tiptap-mt')) {
          return Promise.resolve(jsonResponse(payload));
        }
        return Promise.resolve(jsonResponse({ items: MEMBERS }));
      });

      let externalSetViewId!: (nextId: string | null) => void;
      let microtaskFlushCount = 0;

      function DeferredTipTapHost() {
        const [viewId, setViewId] = React.useState<string | null>('v-table');
        const queuedRef = React.useRef<string | null>('v-table');
        const scheduledRef = React.useRef(false);

        externalSetViewId = (nextId) => {
          queuedRef.current = nextId;
          setViewId(nextId);
        };

        const handleSelectViewId = React.useCallback((nextId: string) => {
          // Mirrors @tiptap/react createContentComponent().notifySubscribers() queueMicrotask deferral
          queuedRef.current = nextId;
          if (!scheduledRef.current) {
            scheduledRef.current = true;
            queueMicrotask(() => {
              scheduledRef.current = false;
              microtaskFlushCount += 1;
              setViewId(queuedRef.current);
            });
          }
        }, []);

        return (
          <InlineDatabaseView
            databaseId="db-tiptap-mt"
            initialViewId={viewId}
            editable={true}
            onSelectViewId={handleSelectViewId}
          />
        );
      }

      const qc = makeQueryClient();
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <DeferredTipTapHost />
          </MemoryRouter>
        </QueryClientProvider>
      );

      expect(await screen.findByText('Deferred Echo Task')).toBeInTheDocument();
      const tablist = screen.getByRole('tablist', { name: 'Chế độ xem bảng nhúng' });
      expect(within(tablist).getByRole('tab', { name: 'Bảng' })).toHaveAttribute(
        'aria-selected',
        'true'
      );

      // Consecutive clicks: Lịch (queues microtask echo 'v-cal-week-1') -> Timeline (no saved timeline view)
      fireEvent.click(within(tablist).getByRole('tab', { name: 'Lịch' }));
      fireEvent.click(within(tablist).getByRole('tab', { name: 'Timeline' }));
      expect(microtaskFlushCount).toBe(0);

      // Flush deferred TipTap queueMicrotask so initialViewId="v-cal-week-1" arrives AFTER Timeline click
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(microtaskFlushCount).toBe(1);

      // Timeline MUST remain selected and rendered (NOT hijacked back to Calendar)
      expect(within(tablist).getByRole('tab', { name: 'Timeline' })).toHaveAttribute(
        'aria-selected',
        'true'
      );
      expect(screen.getByTestId('timeline-bar-def-1')).toBeInTheDocument();
      expect(screen.getByTestId('timeline-toggle-table-btn')).toBeInTheDocument();
      expect(screen.queryByTestId('calendar-view')).not.toBeInTheDocument();

      // Subsequent genuine external change to v-gal-content-1 MUST still re-hydrate Gallery cleanly
      act(() => {
        externalSetViewId('v-gal-content-1');
      });
      expect(await screen.findByTestId('gallery-view')).toBeInTheDocument();
      expect(within(tablist).getByRole('tab', { name: 'Thư viện' })).toHaveAttribute(
        'aria-selected',
        'true'
      );
      expect(screen.getByTestId('gallery-cover-content')).toHaveAttribute('aria-pressed', 'true');
    });

    it('absorbs sequential stale echoes (V_CAL then V_GAL) after rapid Lịch -> Thư viện click without wiping gallery-cover-none override (P3.1f-ii)', async () => {
      const views: DatabaseViewDto[] = [
        {
          id: 'v-table',
          databaseId: 'db-seq-echo',
          name: 'Bảng',
          type: 'table',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: {},
          position: 'a0',
          isDefault: true
        },
        {
          id: 'v-cal-week-1',
          databaseId: 'db-seq-echo',
          name: 'Lịch tuần',
          type: 'calendar',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: { calendarMode: 'week' },
          position: 'a1',
          isDefault: false
        },
        {
          id: 'v-gal-content-1',
          databaseId: 'db-seq-echo',
          name: 'Thư viện',
          type: 'gallery',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: { galleryCover: 'content' },
          position: 'a2',
          isDefault: false
        }
      ];

      const payload: DatabasePayloadDto = {
        database: {
          id: 'db-seq-echo',
          spaceId: 'sp-1',
          hostPageId: 'pg-host',
          name: 'Sequential Echo DB',
          icon: 'kanban',
          description: '',
          position: 'a0'
        },
        properties: PROPERTIES,
        views,
        items: [makeItem({ id: 'seq-1', databaseId: 'db-seq-echo', title: 'Sequential Echo Task' })],
        total: 1,
        limit: 50,
        offset: 0,
        hasMore: false
      };

      globalThis.fetch = vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/databases/db-seq-echo')) {
          return Promise.resolve(jsonResponse(payload));
        }
        return Promise.resolve(jsonResponse({ items: MEMBERS }));
      });

      const qc = makeQueryClient();
      const onSelectViewId = vi.fn();
      const renderTree = (initialViewId: string | null) => (
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <InlineDatabaseView
              databaseId="db-seq-echo"
              initialViewId={initialViewId}
              editable={true}
              onSelectViewId={onSelectViewId}
            />
          </MemoryRouter>
        </QueryClientProvider>
      );

      const { rerender } = render(renderTree('v-table'));
      expect(await screen.findByText('Sequential Echo Task')).toBeInTheDocument();

      const tablist = screen.getByRole('tablist', { name: 'Chế độ xem bảng nhúng' });

      // Rapidly click Lịch then Thư viện before parent emits any echo
      fireEvent.click(within(tablist).getByRole('tab', { name: 'Lịch' }));
      fireEvent.click(within(tablist).getByRole('tab', { name: 'Thư viện' }));
      expect(onSelectViewId).toHaveBeenNthCalledWith(1, 'v-cal-week-1');
      expect(onSelectViewId).toHaveBeenNthCalledWith(2, 'v-gal-content-1');
      expect(screen.getByTestId('gallery-view')).toBeInTheDocument();

      // Toggle local gallery cover override to 'none'
      fireEvent.click(screen.getByTestId('gallery-cover-none'));
      expect(screen.getByTestId('gallery-cover-none')).toHaveAttribute('aria-pressed', 'true');

      // Sequential Echo 1 (stale V_CAL): MUST NOT hijack to Calendar or wipe gallery-cover-none
      rerender(renderTree('v-cal-week-1'));
      expect(screen.getByTestId('gallery-view')).toBeInTheDocument();
      expect(screen.queryByTestId('calendar-view')).not.toBeInTheDocument();
      expect(screen.getByTestId('gallery-cover-none')).toHaveAttribute('aria-pressed', 'true');

      // Sequential Echo 2 (V_GAL): MUST preserve Gallery and gallery-cover-none
      rerender(renderTree('v-gal-content-1'));
      expect(screen.getByTestId('gallery-view')).toBeInTheDocument();
      expect(screen.getByTestId('gallery-cover-none')).toHaveAttribute('aria-pressed', 'true');

      // Later genuine external Undo back to v-cal-week-1 MUST re-hydrate Calendar in saved 'week' mode
      rerender(renderTree('v-cal-week-1'));
      expect(await screen.findByTestId('calendar-view')).toBeInTheDocument();
      expect(screen.getByTestId('calendar-mode-week')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('calendar-mode-month')).toHaveAttribute('aria-pressed', 'false');
    });

    it('preserves immediate display-mode overrides with render-time scoping and cleans up coalesced Table -> Lịch -> Bảng round-trip queue', async () => {
      const views: DatabaseViewDto[] = [
        {
          id: 'v-table',
          databaseId: 'db-scoped-rt',
          name: 'Bảng',
          type: 'table',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: {},
          position: 'a0',
          isDefault: true
        },
        {
          id: 'v-cal-week-1',
          databaseId: 'db-scoped-rt',
          name: 'Lịch tuần',
          type: 'calendar',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: { calendarMode: 'week' },
          position: 'a1',
          isDefault: false
        },
        {
          id: 'v-gal-content-1',
          databaseId: 'db-scoped-rt',
          name: 'Thư viện',
          type: 'gallery',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: { galleryCover: 'content' },
          position: 'a2',
          isDefault: false
        }
      ];

      const payload: DatabasePayloadDto = {
        database: {
          id: 'db-scoped-rt',
          spaceId: 'sp-1',
          hostPageId: 'pg-host',
          name: 'Scoped Override & Round-Trip DB',
          icon: 'kanban',
          description: '',
          position: 'a0'
        },
        properties: PROPERTIES,
        views,
        items: [makeItem({ id: 'srt-1', databaseId: 'db-scoped-rt', title: 'Scoped Task' })],
        total: 1,
        limit: 50,
        offset: 0,
        hasMore: false
      };

      globalThis.fetch = vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/databases/db-scoped-rt')) {
          return Promise.resolve(jsonResponse(payload));
        }
        return Promise.resolve(jsonResponse({ items: MEMBERS }));
      });

      // Part 1: Render-time scoped overrides never clobbered by passive effects after hydration or tab switch
      const qc1 = makeQueryClient();
      const { unmount } = render(
        <QueryClientProvider client={qc1}>
          <MemoryRouter>
            <InlineDatabaseView databaseId="db-scoped-rt" initialViewId="v-cal-week-1" />
          </MemoryRouter>
        </QueryClientProvider>
      );

      expect(await screen.findByTestId('calendar-view')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('calendar-mode-month'));
      await act(async () => {
        await Promise.resolve();
        await new Promise((r) => setTimeout(r, 0));
      });
      expect(screen.getByTestId('calendar-mode-month')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('calendar-mode-week')).toHaveAttribute('aria-pressed', 'false');

      const tablist1 = screen.getByRole('tablist', { name: 'Chế độ xem bảng nhúng' });
      fireEvent.click(within(tablist1).getByRole('tab', { name: 'Thư viện' }));
      fireEvent.click(screen.getByTestId('gallery-cover-none'));
      await act(async () => {
        await Promise.resolve();
        await new Promise((r) => setTimeout(r, 0));
      });
      expect(screen.getByTestId('gallery-cover-none')).toHaveAttribute('aria-pressed', 'true');

      fireEvent.click(within(tablist1).getByRole('tab', { name: 'Timeline' }));
      fireEvent.click(screen.getByTestId('timeline-toggle-table-btn'));
      await act(async () => {
        await Promise.resolve();
        await new Promise((r) => setTimeout(r, 0));
      });
      expect(screen.getByTestId('timeline-toggle-table-btn')).toHaveAttribute('aria-pressed', 'false');
      unmount();

      // Part 2: Coalesced Table (v-table) -> Lịch (v-cal-week-1) -> Bảng (v-table) round-trip
      // must clear stranded queue entries so a later external switch to v-cal-week-1 is never swallowed.
      let externalSetViewId!: (nextId: string | null) => void;
      const emittedRoundTripIds: string[] = [];
      let coalescedFlushValue: string | null = null;

      function CoalescingRoundTripHost() {
        const [viewId, setViewId] = React.useState<string | null>('v-table');
        const queuedRef = React.useRef<string | null>('v-table');
        const scheduledRef = React.useRef(false);

        externalSetViewId = (nextId) => {
          queuedRef.current = nextId;
          setViewId(nextId);
        };

        const handleSelectViewId = React.useCallback((nextId: string) => {
          emittedRoundTripIds.push(nextId);
          queuedRef.current = nextId;
          if (!scheduledRef.current) {
            scheduledRef.current = true;
            queueMicrotask(() => {
              scheduledRef.current = false;
              coalescedFlushValue = queuedRef.current;
              setViewId(queuedRef.current);
            });
          }
        }, []);

        return (
          <InlineDatabaseView
            databaseId="db-scoped-rt"
            initialViewId={viewId}
            editable={true}
            onSelectViewId={handleSelectViewId}
          />
        );
      }

      const qc2 = makeQueryClient();
      render(
        <QueryClientProvider client={qc2}>
          <MemoryRouter>
            <CoalescingRoundTripHost />
          </MemoryRouter>
        </QueryClientProvider>
      );

      expect(await screen.findByText('Scoped Task')).toBeInTheDocument();
      const tablist2 = screen.getByRole('tablist', { name: 'Chế độ xem bảng nhúng' });

      // Rapid round-trip: Lịch -> Bảng before host microtask runs (parent prop coalesces back to 'v-table')
      fireEvent.click(within(tablist2).getByRole('tab', { name: 'Lịch' }));
      fireEvent.click(within(tablist2).getByRole('tab', { name: 'Bảng' }));
      expect(emittedRoundTripIds).toEqual(['v-cal-week-1', 'v-table']);
      expect(coalescedFlushValue).toBeNull();

      // Flush microtasks so host coalesces to 'v-table' and echoEpochRef microtask clears the queue
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(coalescedFlushValue).toBe('v-table');
      expect(within(tablist2).getByRole('tab', { name: 'Bảng' })).toHaveAttribute(
        'aria-selected',
        'true'
      );

      // Later genuine external switch to v-cal-week-1 MUST hydrate Calendar in 'week' mode
      act(() => {
        externalSetViewId('v-cal-week-1');
      });
      expect(await screen.findByTestId('calendar-view')).toBeInTheDocument();
      expect(screen.getByTestId('calendar-mode-week')).toHaveAttribute('aria-pressed', 'true');
    });

    it('drains coalesced 3-click and 4-click cycles (Table -> Lịch -> Bảng -> Lịch [-> Timeline]) so subsequent external Undo to Table is never swallowed (P4.1j-ADV1 / P4.1j-ADV3 / P4.1m)', async () => {
      const views: DatabaseViewDto[] = [
        {
          id: 'v-table',
          databaseId: 'db-cycle-undo',
          name: 'Bảng',
          type: 'table',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: {},
          position: 'a0',
          isDefault: true
        },
        {
          id: 'v-cal-week-1',
          databaseId: 'db-cycle-undo',
          name: 'Lịch tuần',
          type: 'calendar',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: { calendarMode: 'week' },
          position: 'a1',
          isDefault: false
        },
        {
          id: 'v-gal-content-1',
          databaseId: 'db-cycle-undo',
          name: 'Thư viện',
          type: 'gallery',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: { galleryCover: 'content' },
          position: 'a2',
          isDefault: false
        }
      ];

      const payload: DatabasePayloadDto = {
        database: {
          id: 'db-cycle-undo',
          spaceId: 'sp-1',
          hostPageId: 'pg-host',
          name: 'Coalesced Cycle Undo DB',
          icon: 'kanban',
          description: '',
          position: 'a0'
        },
        properties: PROPERTIES,
        views,
        items: [makeItem({ id: 'cyc-1', databaseId: 'db-cycle-undo', title: 'Cycle Undo Task' })],
        total: 1,
        limit: 50,
        offset: 0,
        hasMore: false
      };

      globalThis.fetch = vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/databases/db-cycle-undo')) {
          return Promise.resolve(jsonResponse(payload));
        }
        return Promise.resolve(jsonResponse({ items: MEMBERS }));
      });

      const createCoalescingHost = () => {
        let externalSetViewId!: (nextId: string | null) => void;
        const emittedIds: string[] = [];
        const flushedValues: Array<string | null> = [];

        function CoalescingCycleHost() {
          const [viewId, setViewId] = React.useState<string | null>('v-table');
          const queuedRef = React.useRef<string | null>('v-table');
          const scheduledRef = React.useRef(false);

          externalSetViewId = (nextId) => {
            queuedRef.current = nextId;
            setViewId(nextId);
          };

          const handleSelectViewId = React.useCallback((nextId: string) => {
            emittedIds.push(nextId);
            queuedRef.current = nextId;
            if (!scheduledRef.current) {
              scheduledRef.current = true;
              queueMicrotask(() => {
                scheduledRef.current = false;
                flushedValues.push(queuedRef.current);
                setViewId(queuedRef.current);
              });
            }
          }, []);

          return (
            <InlineDatabaseView
              databaseId="db-cycle-undo"
              initialViewId={viewId}
              editable={true}
              onSelectViewId={handleSelectViewId}
            />
          );
        }

        return {
          Host: CoalescingCycleHost,
          getExternalSetViewId: () => externalSetViewId,
          emittedIds,
          flushedValues
        };
      };

      // Part 1: Rapid 3-click cycle Table (v-table) -> Lịch (v-cal-week-1) -> Bảng (v-table) -> Lịch (v-cal-week-1)
      const host1 = createCoalescingHost();
      const qc1 = makeQueryClient();
      const { unmount } = render(
        <QueryClientProvider client={qc1}>
          <MemoryRouter>
            <host1.Host />
          </MemoryRouter>
        </QueryClientProvider>
      );

      expect(await screen.findByText('Cycle Undo Task')).toBeInTheDocument();
      const tablist1 = screen.getByRole('tablist', { name: 'Chế độ xem bảng nhúng' });
      expect(within(tablist1).getByRole('tab', { name: 'Bảng' })).toHaveAttribute(
        'aria-selected',
        'true'
      );

      fireEvent.click(within(tablist1).getByRole('tab', { name: 'Lịch' }));
      fireEvent.click(within(tablist1).getByRole('tab', { name: 'Bảng' }));
      fireEvent.click(within(tablist1).getByRole('tab', { name: 'Lịch' }));
      expect(host1.emittedIds).toEqual(['v-cal-week-1', 'v-table', 'v-cal-week-1']);
      expect(host1.flushedValues).toEqual([]);

      // Flush microtask: single coalesced v-cal-week-1 echo MUST drain the entire queue
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(host1.flushedValues).toEqual(['v-cal-week-1']);
      expect(within(tablist1).getByRole('tab', { name: 'Lịch' })).toHaveAttribute(
        'aria-selected',
        'true'
      );
      expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
      expect(screen.getByTestId('calendar-mode-week')).toHaveAttribute('aria-pressed', 'true');

      // Subsequent genuine external Undo to v-table MUST NOT be swallowed
      act(() => {
        host1.getExternalSetViewId()('v-table');
      });
      expect(within(tablist1).getByRole('tab', { name: 'Bảng' })).toHaveAttribute(
        'aria-selected',
        'true'
      );
      expect(within(tablist1).getByRole('tab', { name: 'Lịch' })).toHaveAttribute(
        'aria-selected',
        'false'
      );
      expect(screen.queryByTestId('calendar-view')).not.toBeInTheDocument();

      // Subsequent external Redo back to v-cal-week-1 MUST also work cleanly (zero stranded tail entries)
      act(() => {
        host1.getExternalSetViewId()('v-cal-week-1');
      });
      expect(await screen.findByTestId('calendar-view')).toBeInTheDocument();
      expect(screen.getByTestId('calendar-mode-week')).toHaveAttribute('aria-pressed', 'true');
      unmount();

      // Part 2: Rapid 4-click cycle Table -> Lịch -> Bảng -> Lịch -> Timeline (unsaved layout)
      const host2 = createCoalescingHost();
      const qc2 = makeQueryClient();
      render(
        <QueryClientProvider client={qc2}>
          <MemoryRouter>
            <host2.Host />
          </MemoryRouter>
        </QueryClientProvider>
      );

      expect(await screen.findByText('Cycle Undo Task')).toBeInTheDocument();
      const tablist2 = screen.getByRole('tablist', { name: 'Chế độ xem bảng nhúng' });

      fireEvent.click(within(tablist2).getByRole('tab', { name: 'Lịch' }));
      fireEvent.click(within(tablist2).getByRole('tab', { name: 'Bảng' }));
      fireEvent.click(within(tablist2).getByRole('tab', { name: 'Lịch' }));
      fireEvent.click(within(tablist2).getByRole('tab', { name: 'Timeline' }));
      expect(host2.emittedIds).toEqual(['v-cal-week-1', 'v-table', 'v-cal-week-1']);
      expect(host2.flushedValues).toEqual([]);

      // Flush coalesced v-cal-week-1 echo -> Timeline MUST stay active and queue MUST be completely drained
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(host2.flushedValues).toEqual(['v-cal-week-1']);
      expect(within(tablist2).getByRole('tab', { name: 'Timeline' })).toHaveAttribute(
        'aria-selected',
        'true'
      );
      expect(screen.getByTestId('timeline-bar-cyc-1')).toBeInTheDocument();
      expect(screen.getByTestId('timeline-toggle-table-btn')).toBeInTheDocument();
      expect(screen.queryByTestId('calendar-view')).not.toBeInTheDocument();

      // Subsequent genuine external Undo to v-table MUST cleanly return to Table
      act(() => {
        host2.getExternalSetViewId()('v-table');
      });
      expect(within(tablist2).getByRole('tab', { name: 'Bảng' })).toHaveAttribute(
        'aria-selected',
        'true'
      );
      expect(within(tablist2).getByRole('tab', { name: 'Timeline' })).toHaveAttribute(
        'aria-selected',
        'false'
      );
      expect(screen.queryByTestId('timeline-toggle-table-btn')).not.toBeInTheDocument();
    });

    it('drains coalesced 3-click cycle Table -> Lịch -> Thư viện -> Lịch so subsequent external update to Gallery is never swallowed (P4.1j-ADV2)', async () => {
      const views: DatabaseViewDto[] = [
        {
          id: 'v-table',
          databaseId: 'db-cycle-gal',
          name: 'Bảng',
          type: 'table',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: {},
          position: 'a0',
          isDefault: true
        },
        {
          id: 'v-cal-week-1',
          databaseId: 'db-cycle-gal',
          name: 'Lịch tuần',
          type: 'calendar',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: { calendarMode: 'week' },
          position: 'a1',
          isDefault: false
        },
        {
          id: 'v-gal-content-1',
          databaseId: 'db-cycle-gal',
          name: 'Thư viện',
          type: 'gallery',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: { galleryCover: 'content' },
          position: 'a2',
          isDefault: false
        }
      ];

      const payload: DatabasePayloadDto = {
        database: {
          id: 'db-cycle-gal',
          spaceId: 'sp-1',
          hostPageId: 'pg-host',
          name: 'Coalesced Cycle Gallery DB',
          icon: 'kanban',
          description: '',
          position: 'a0'
        },
        properties: PROPERTIES,
        views,
        items: [makeItem({ id: 'gal-cyc-1', databaseId: 'db-cycle-gal', title: 'Cycle Gallery Task' })],
        total: 1,
        limit: 50,
        offset: 0,
        hasMore: false
      };

      globalThis.fetch = vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/databases/db-cycle-gal')) {
          return Promise.resolve(jsonResponse(payload));
        }
        return Promise.resolve(jsonResponse({ items: MEMBERS }));
      });

      let externalSetViewId!: (nextId: string | null) => void;
      const emittedIds: string[] = [];
      const flushedValues: Array<string | null> = [];

      function CoalescingGalleryCycleHost() {
        const [viewId, setViewId] = React.useState<string | null>('v-table');
        const queuedRef = React.useRef<string | null>('v-table');
        const scheduledRef = React.useRef(false);

        externalSetViewId = (nextId) => {
          queuedRef.current = nextId;
          setViewId(nextId);
        };

        const handleSelectViewId = React.useCallback((nextId: string) => {
          emittedIds.push(nextId);
          queuedRef.current = nextId;
          if (!scheduledRef.current) {
            scheduledRef.current = true;
            queueMicrotask(() => {
              scheduledRef.current = false;
              flushedValues.push(queuedRef.current);
              setViewId(queuedRef.current);
            });
          }
        }, []);

        return (
          <InlineDatabaseView
            databaseId="db-cycle-gal"
            initialViewId={viewId}
            editable={true}
            onSelectViewId={handleSelectViewId}
          />
        );
      }

      const qc = makeQueryClient();
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <CoalescingGalleryCycleHost />
          </MemoryRouter>
        </QueryClientProvider>
      );

      expect(await screen.findByText('Cycle Gallery Task')).toBeInTheDocument();
      const tablist = screen.getByRole('tablist', { name: 'Chế độ xem bảng nhúng' });
      expect(within(tablist).getByRole('tab', { name: 'Bảng' })).toHaveAttribute(
        'aria-selected',
        'true'
      );

      // Rapid 3-click cycle: Lịch -> Thư viện -> Lịch before host microtask runs
      fireEvent.click(within(tablist).getByRole('tab', { name: 'Lịch' }));
      fireEvent.click(within(tablist).getByRole('tab', { name: 'Thư viện' }));
      fireEvent.click(within(tablist).getByRole('tab', { name: 'Lịch' }));
      expect(emittedIds).toEqual(['v-cal-week-1', 'v-gal-content-1', 'v-cal-week-1']);
      expect(flushedValues).toEqual([]);

      // Flush single coalesced v-cal-week-1 echo
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(flushedValues).toEqual(['v-cal-week-1']);
      expect(within(tablist).getByRole('tab', { name: 'Lịch' })).toHaveAttribute(
        'aria-selected',
        'true'
      );
      expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
      expect(screen.queryByTestId('gallery-view')).not.toBeInTheDocument();

      // Subsequent genuine external update to v-gal-content-1 MUST switch cleanly to Gallery with saved 'content' cover
      act(() => {
        externalSetViewId('v-gal-content-1');
      });
      expect(await screen.findByTestId('gallery-view')).toBeInTheDocument();
      expect(within(tablist).getByRole('tab', { name: 'Thư viện' })).toHaveAttribute(
        'aria-selected',
        'true'
      );
      expect(within(tablist).getByRole('tab', { name: 'Lịch' })).toHaveAttribute(
        'aria-selected',
        'false'
      );
      expect(screen.getByTestId('gallery-cover-content')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.queryByTestId('calendar-view')).not.toBeInTheDocument();
    });
  });

  // =========================================================================
  // 4. DatabasePage Integration + M3b §4 Polish Items #1, #2, #3
  // =========================================================================
  describe('DatabasePage Integration & M3b §4 Polish Items', () => {
    it('Polish #3: strips NUL bytes, caps lengths/array sizes, enforces atomic 20-rule guard for this_week, and normalizes M3c default configJson dirty-state', () => {
      const qProps = getQueryProperties(PROPERTIES, STATUS_OPTIONS, PRIORITY_OPTIONS);
      const propMap = new Map(qProps.map((p) => [p.key, p]));

      // NUL-byte strip + scalar 500-char cap
      const longWithNul = `abc\u0000${'x'.repeat(600)}`;
      const cleanedScalar = sanitizeSingleFilter(
        { propertyKey: 'notes', operator: 'contains', value: longWithNul },
        propMap
      );
      expect(cleanedScalar).toEqual({
        propertyKey: 'notes',
        operator: 'contains',
        value: `abc${'x'.repeat(497)}`
      });
      expect(String(cleanedScalar!.value).includes('\u0000')).toBe(false);

      // Only NUL bytes -> rejected as null
      expect(
        sanitizeSingleFilter({ propertyKey: 'notes', operator: 'contains', value: '\u0000  \u0000' }, propMap)
      ).toBeNull();

      // Array `in`: strips NUL, caps each element at 100 chars, caps list at 50 items
      const hugeList = Array.from({ length: 65 }, (_, i) => `val-${i}-\u0000${'z'.repeat(120)}`);
      const cleanedArray = sanitizeSingleFilter(
        { propertyKey: 'notes', operator: 'in', value: hugeList },
        propMap
      );
      expect(Array.isArray(cleanedArray?.value)).toBe(true);
      const arr = cleanedArray!.value as string[];
      expect(arr).toHaveLength(50);
      expect(arr[0]).toHaveLength(100);
      expect(arr[0]!.includes('\u0000')).toBe(false);

      // Atomic 20-rule guard at 19 rules: `today` (1 rule) allowed, `this_week` (2 rules) rejected atomically
      const nineteenRules: DatabaseViewFilter[] = Array.from({ length: 19 }, (_, i) => ({
        propertyKey: 'notes',
        operator: 'contains',
        value: `r-${i}`
      }));
      expect(canApplyDatePreset(nineteenRules, 'today')).toBe(true);
      expect(canApplyDatePreset(nineteenRules, 'this_week')).toBe(false);
      expect(toggleDatePresetFilter(nineteenRules, 'this_week')).toEqual(nineteenRules);
      expect(toggleDatePresetFilter(nineteenRules, 'today')).toHaveLength(MAX_VIEW_FILTER_RULES);

      // FilterBuilderPopover disables this_week button at 19 rules
      const anchor = document.createElement('button');
      document.body.appendChild(anchor);
      const onChangeFilters = vi.fn();
      render(
        <FilterBuilderPopover
          anchorEl={anchor}
          filters={nineteenRules}
          properties={PROPERTIES}
          statusOptions={STATUS_OPTIONS}
          priorityOptions={PRIORITY_OPTIONS}
          members={MEMBERS}
          onChangeFilters={onChangeFilters}
          onClearFilters={vi.fn()}
          onClose={vi.fn()}
        />
      );
      expect(screen.getByTestId('date-preset-this_week')).toBeDisabled();
      expect(screen.getByTestId('date-preset-today')).not.toBeDisabled();
      anchor.remove();

      // Dirty-state equivalence for default M3c configJson values
      const savedView: DatabaseViewDto = {
        id: 'v-tl',
        databaseId: 'db-m3c',
        name: 'Timeline',
        type: 'timeline',
        groupByPropertyId: null,
        filtersJson: [],
        sortsJson: [],
        visiblePropertyKeys: ['status', 'priority'],
        configJson: {},
        position: 'a0',
        isDefault: false
      };
      const baseState = {
        type: 'timeline' as const,
        groupByPropertyId: null,
        filtersJson: [],
        sortsJson: [],
        visiblePropertyKeys: ['status', 'priority'],
        configJson: {} as DatabaseViewConfig
      };
      expect(isViewStateDirty({ ...baseState, configJson: { timelineShowTable: true } }, savedView, PROPERTIES, STATUS_OPTIONS, PRIORITY_OPTIONS)).toBe(false);
      expect(isViewStateDirty({ ...baseState, configJson: { timelineShowTable: false } }, savedView, PROPERTIES, STATUS_OPTIONS, PRIORITY_OPTIONS)).toBe(true);
      expect(isViewStateDirty({ ...baseState, configJson: { calendarMode: 'month' } }, savedView, PROPERTIES, STATUS_OPTIONS, PRIORITY_OPTIONS)).toBe(false);
      expect(isViewStateDirty({ ...baseState, configJson: { calendarMode: 'week' } }, savedView, PROPERTIES, STATUS_OPTIONS, PRIORITY_OPTIONS)).toBe(true);
      expect(isViewStateDirty({ ...baseState, configJson: { galleryCover: 'cover' } }, savedView, PROPERTIES, STATUS_OPTIONS, PRIORITY_OPTIONS)).toBe(false);
      expect(isViewStateDirty({ ...baseState, configJson: { galleryCover: 'none' } }, savedView, PROPERTIES, STATUS_OPTIONS, PRIORITY_OPTIONS)).toBe(true);
    });

    it('Polish #1 & #2 + M3c dirty banner: handles custom portal commit rejections without unhandled rejections, surfaces Duplicate View errors via Toast + alert, and persists M3c configJson toggles', async () => {
      const unhandledSpy = vi.fn();
      const onUnhandled = (ev: PromiseRejectionEvent) => {
        ev.preventDefault();
        unhandledSpy(ev.reason);
      };
      window.addEventListener('unhandledrejection', onUnhandled);

      const views: DatabaseViewDto[] = [
        {
          id: 'v-table',
          databaseId: 'db-m3c',
          name: 'Bảng chi tiết',
          type: 'table',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status', 'team', 'reviewer', 'release_date'],
          configJson: {},
          position: 'a0',
          isDefault: true
        },
        {
          id: 'v-tl',
          databaseId: 'db-m3c',
          name: 'Timeline',
          type: 'timeline',
          groupByPropertyId: null,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          configJson: {},
          position: 'a1',
          isDefault: false
        }
      ];

      const dbPayload: DatabasePayloadDto = {
        database: {
          id: 'db-m3c',
          spaceId: 'sp-1',
          hostPageId: null,
          name: 'M3c Integration DB',
          icon: 'kanban',
          description: '',
          position: 'a0'
        },
        properties: PROPERTIES,
        views,
        items: [makeItem({ id: 'it-1', title: 'Portal Task' })],
        total: 1,
        limit: 50,
        offset: 0,
        hasMore: false
      };

      let patchViewPayload: Record<string, unknown> | null = null;
      let itemPatchAttempts = 0;
      globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.includes('/api/v1/spaces')) {
          return jsonResponse({ items: [{ id: 'sp-1', name: 'Engineering', icon: 'code', isPrivate: false }] });
        }
        if (url.includes('/api/v1/favorites')) {
          return jsonResponse({ favorites: [] });
        }
        if (url.includes('/api/v1/members')) {
          return jsonResponse({ items: MEMBERS });
        }
        if (url.includes('/api/v1/templates')) {
          return jsonResponse({ items: [] });
        }
        // Fail custom cell PATCH to test Polish #1
        if (url.includes('/api/v1/databases/db-m3c/items/it-1') && method === 'PATCH') {
          itemPatchAttempts += 1;
          return jsonResponse({ errorCode: 'CONFLICT', detail: 'Phiên bản xung đột' }, 409);
        }
        // Fail Duplicate View POST to test Polish #2
        if (url.endsWith('/api/v1/databases/db-m3c/views') && method === 'POST') {
          return jsonResponse({ errorCode: 'VIEW_LIMIT', detail: 'Đạt giới hạn chế độ xem' }, 400);
        }
        // Capture PATCH view for Timeline configJson toggle
        if (url.includes('/api/v1/databases/db-m3c/views/v-tl') && method === 'PATCH') {
          patchViewPayload = JSON.parse(String(init?.body ?? '{}'));
          views[1] = {
            ...views[1]!,
            configJson: (patchViewPayload?.configJson as DatabaseViewConfig) ?? views[1]!.configJson
          };
          return jsonResponse({ view: views[1] });
        }
        if (url.includes('/api/v1/databases/db-m3c')) {
          return jsonResponse(dbPayload);
        }
        return jsonResponse({});
      });

      try {
        const qc = makeQueryClient();
        render(
          <QueryClientProvider client={qc}>
            <MemoryRouter initialEntries={['/databases/db-m3c?view=v-table']}>
              <Routes>
                <Route
                  path="/databases/:databaseId"
                  element={
                    <>
                      <DatabasePage />
                      <ToastViewport />
                    </>
                  }
                />
              </Routes>
            </MemoryRouter>
          </QueryClientProvider>
        );

        await screen.findByRole('heading', { name: 'M3c Integration DB' });

        // Polish #1: Trigger ALL 3 custom portal commits (select, person, date) that reject 409 -> zero unhandledrejection
        fireEvent.click(screen.getByRole('button', { name: 'Nhóm cho Portal Task' }));
        fireEvent.click(await screen.findByRole('option', { name: 'Frontend' }));
        await waitFor(() => {
          expect(itemPatchAttempts).toBe(1);
          expect(screen.getByRole('alert')).toHaveTextContent('Phiên bản xung đột');
        });

        const reviewerBtn = screen.getByRole('button', { name: 'Người duyệt cho Portal Task' });
        await waitFor(() => expect(reviewerBtn).not.toBeDisabled());
        fireEvent.click(reviewerBtn);
        fireEvent.click(await screen.findByRole('option', { name: /Quang Thanh/i }));
        await waitFor(() => expect(itemPatchAttempts).toBe(2));

        const releaseBtn = screen.getByRole('button', { name: 'Ngày phát hành cho Portal Task' });
        await waitFor(() => expect(releaseBtn).not.toBeDisabled());
        fireEvent.click(releaseBtn);
        const dateInput = await waitFor(() => {
          const el = document.querySelector('input[type="date"]') as HTMLInputElement | null;
          expect(el).not.toBeNull();
          return el!;
        });
        fireEvent.change(dateInput, { target: { value: '2026-08-15' } });
        await waitFor(() => expect(itemPatchAttempts).toBe(3));

        await new Promise((r) => setTimeout(r, 30));
        expect(unhandledSpy).not.toHaveBeenCalled();

        // Polish #2: Duplicate View fails while Create View modal is closed -> visible error alert + Toast
        fireEvent.click(screen.getByRole('tab', { name: 'Bảng chi tiết' }));
        fireEvent.click(
          within(screen.getByTestId('view-settings-popover')).getByRole('button', {
            name: 'Nhân bản chế độ xem'
          })
        );
        await waitFor(() => {
          expect(screen.getByRole('status', { name: 'Thông báo' })).toHaveTextContent(
            'Đạt giới hạn chế độ xem'
          );
        });

        // Switch to Timeline view -> toggle left table -> Unsaved-View Banner appears -> Save persists configJson
        fireEvent.click(screen.getByRole('tab', { name: 'Timeline' }));
        const toggleBtn = await screen.findByTestId('timeline-toggle-table-btn');
        fireEvent.click(toggleBtn);
        const saveBannerBtn = await screen.findByRole('button', { name: 'Lưu cho mọi người' });
        fireEvent.click(saveBannerBtn);
        await waitFor(() => {
          expect(patchViewPayload).not.toBeNull();
          expect((patchViewPayload as { configJson?: DatabaseViewConfig })?.configJson?.timelineShowTable).toBe(false);
        });
      } finally {
        window.removeEventListener('unhandledrejection', onUnhandled);
      }
    });
  });
});
