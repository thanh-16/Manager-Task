import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { addDaysDateOnly, getTodayDateOnlyUtc7 } from '@teamdesk/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InlineDatabaseView } from '../src/components/InlineDatabaseView';
import { ToastViewport } from '../src/components/ToastViewport';
import { TopBarProvider } from '../src/components/TopBarContext';
import { DatabaseTableView } from '../src/components/database/DatabaseTableView';
import { FilterBuilderPopover } from '../src/components/database/FilterBuilderPopover';
import type { DatabaseViewFilter } from '@teamdesk/shared';
import type {
  AuthSession,
  DatabaseItemSummaryDto,
  DatabasePayloadDto,
  DatabasePropertyDto,
  DatabaseViewDto,
  MemberDto,
  SelectOptionDto
} from '../src/lib/api';
import { DatabasePage } from '../src/pages/DatabasePage';
import { useWorkspaceStore } from '../src/store/useWorkspaceStore';

const ADMIN_ID = '11111111-1111-4111-8111-111111111111';
const MEMBER_ID = '22222222-2222-4222-8222-222222222222';
const VIEWER_ID = '33333333-3333-4333-8333-333333333333';

const ADMIN_SESSION: AuthSession = {
  user: { id: ADMIN_ID, email: 'admin@teamdesk.local', displayName: 'Nguyễn Minh', avatarUrl: null },
  workspace: { id: 'ws-1', name: 'TeamDesk HQ', slug: 'teamdesk-hq' },
  role: 'admin'
};

const VIEWER_SESSION: AuthSession = {
  user: { id: VIEWER_ID, email: 'viewer@teamdesk.local', displayName: 'Khách Xem', avatarUrl: null },
  workspace: { id: 'ws-1', name: 'TeamDesk HQ', slug: 'teamdesk-hq' },
  role: 'viewer'
};

const STATUS_OPTIONS: SelectOptionDto[] = [
  { key: 'todo', label: 'Todo', color: 'blue' },
  { key: 'in_progress', label: 'In Progress', color: 'amber' },
  { key: 'done', label: 'Done', color: 'emerald' }
];

const PRIORITY_OPTIONS: SelectOptionDto[] = [
  { key: 'low', label: 'Low', color: 'slate' },
  { key: 'medium', label: 'Medium', color: 'blue' },
  { key: 'high', label: 'High', color: 'amber' },
  { key: 'urgent', label: 'Urgent', color: 'rose' }
];

const MEMBERS: MemberDto[] = [
  { userId: ADMIN_ID, email: 'admin@teamdesk.local', displayName: 'Nguyễn Minh', role: 'admin', joinedAt: '2026-01-01T00:00:00.000Z' },
  { userId: MEMBER_ID, email: 'member@teamdesk.local', displayName: 'Trần Lan', role: 'member', joinedAt: '2026-01-02T00:00:00.000Z' }
];

const PROPERTIES: DatabasePropertyDto[] = [
  { id: '10000000-0000-4000-8000-000000000001', databaseId: 'db-m3b', key: 'status', name: 'Trạng thái', type: 'status', configJson: { options: STATUS_OPTIONS }, position: 'a0', isSystem: true },
  { id: '10000000-0000-4000-8000-000000000002', databaseId: 'db-m3b', key: 'priority', name: 'Độ ưu tiên', type: 'select', configJson: { options: PRIORITY_OPTIONS }, position: 'a1', isSystem: true },
  { id: '10000000-0000-4000-8000-000000000003', databaseId: 'db-m3b', key: 'assignee', name: 'Người phụ trách', type: 'person', configJson: {}, position: 'a2', isSystem: true },
  { id: '10000000-0000-4000-8000-000000000004', databaseId: 'db-m3b', key: 'due_date', name: 'Hạn hoàn thành', type: 'date', configJson: {}, position: 'a3', isSystem: true },
  { id: '10000000-0000-4000-8000-000000000005', databaseId: 'db-m3b', key: 'points', name: 'Story Points', type: 'number', configJson: {}, position: 'a4', isSystem: false },
  { id: '10000000-0000-4000-8000-000000000006', databaseId: 'db-m3b', key: 'qa_passed', name: 'QA Passed', type: 'checkbox', configJson: {}, position: 'a5', isSystem: false },
  {
    id: '10000000-0000-4000-8000-000000000007',
    databaseId: 'db-m3b',
    key: 'squad',
    name: 'Squad',
    type: 'select',
    configJson: {
      options: [
        { key: 'core', label: 'Core', color: 'blue' },
        { key: 'growth', label: 'Growth', color: 'emerald' }
      ]
    },
    position: 'a6',
    isSystem: false
  },
  { id: '10000000-0000-4000-8000-000000000008', databaseId: 'db-m3b', key: 'reviewer', name: 'Reviewer', type: 'person', configJson: {}, position: 'a7', isSystem: false }
];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function makeItems(): DatabaseItemSummaryDto[] {
  const today = getTodayDateOnlyUtc7();
  const plus2 = addDaysDateOnly(today, 2);
  const plus1 = addDaysDateOnly(today, 1);
  const plus4 = addDaysDateOnly(today, 4);
  return [
    {
      id: 'it-1',
      databaseId: 'db-m3b',
      pageId: 'pg-1',
      title: 'Alpha Core API',
      statusKey: 'todo',
      priorityKey: 'high',
      assigneeId: ADMIN_ID,
      assignee: { id: ADMIN_ID, displayName: 'Nguyễn Minh', email: 'admin@teamdesk.local', avatarUrl: null },
      startDate: `${today}T00:00:00.000Z`,
      dueDate: `${plus2}T00:00:00.000Z`,
      position: 'a0',
      customValues: { points: 5, qa_passed: true, squad: 'core', reviewer: MEMBER_ID },
      isLocked: false,
      rowVersion: 1,
      openCommentCount: 2,
      updatedAt: `${today}T00:00:00.000Z`
    },
    {
      id: 'it-2',
      databaseId: 'db-m3b',
      pageId: 'pg-2',
      title: 'Beta Growth UI',
      statusKey: 'in_progress',
      priorityKey: 'low',
      assigneeId: null,
      assignee: null,
      startDate: `${plus1}T00:00:00.000Z`,
      dueDate: `${plus4}T00:00:00.000Z`,
      position: 'a1',
      customValues: { points: 3, qa_passed: false, squad: 'growth' },
      isLocked: false,
      rowVersion: 2,
      openCommentCount: 0,
      updatedAt: `${plus1}T00:00:00.000Z`
    },
    {
      id: 'it-locked',
      databaseId: 'db-m3b',
      pageId: 'pg-3',
      title: 'Gamma Locked Spec',
      statusKey: 'done',
      priorityKey: 'urgent',
      assigneeId: MEMBER_ID,
      assignee: { id: MEMBER_ID, displayName: 'Trần Lan', email: 'member@teamdesk.local', avatarUrl: null },
      startDate: null,
      dueDate: null,
      position: 'a2',
      customValues: { points: 8, qa_passed: true, squad: 'core' },
      isLocked: true,
      rowVersion: 4,
      openCommentCount: 1,
      updatedAt: '2026-05-12T00:00:00.000Z'
    }
  ];
}

function makeDefaultViews(): DatabaseViewDto[] {
  return [
    {
      id: 'v-board',
      databaseId: 'db-m3b',
      name: 'Kanban Board',
      type: 'board',
      groupByPropertyId: null,
      filtersJson: [],
      sortsJson: [],
      visiblePropertyKeys: [],
      configJson: {},
      position: 'a0'
    },
    {
      id: 'v-table',
      databaseId: 'db-m3b',
      name: 'Bảng chi tiết',
      type: 'table',
      groupByPropertyId: null,
      filtersJson: [],
      sortsJson: [],
      visiblePropertyKeys: [],
      configJson: {},
      position: 'a1'
    },
    {
      id: 'v-list',
      databaseId: 'db-m3b',
      name: 'Danh sách',
      type: 'list',
      groupByPropertyId: null,
      filtersJson: [],
      sortsJson: [],
      visiblePropertyKeys: [],
      configJson: {},
      position: 'a2'
    },
    {
      id: 'v-timeline',
      databaseId: 'db-m3b',
      name: 'Timeline',
      type: 'timeline',
      groupByPropertyId: null,
      filtersJson: [],
      sortsJson: [],
      visiblePropertyKeys: [],
      configJson: {},
      position: 'a3'
    }
  ];
}

function renderDbPage(initialUrl = '/databases/db-m3b', session: AuthSession = ADMIN_SESSION) {
  useWorkspaceStore.setState({ session, activeSpaceId: 'sp-1', toasts: [], commandPaletteOpen: false });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialUrl]}>
        <TopBarProvider>
          <Routes>
            <Route path="/databases/:databaseId" element={<DatabasePage />} />
          </Routes>
          <ToastViewport />
        </TopBarProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function setupMockServer(opts?: {
  views?: DatabaseViewDto[];
  items?: DatabaseItemSummaryDto[];
  properties?: DatabasePropertyDto[];
  bulkUpdateResponse?: { updatedIds: string[]; skippedLockedIds: string[] };
  bulkDeleteResponse?: { deletedIds: string[]; skippedLockedIds: string[] };
  failPropertyPatchMessage?: string;
  failPropertyDeleteMessage?: string;
  enablePagination?: boolean;
}) {
  let views = opts?.views ? [...opts.views] : makeDefaultViews();
  let items = opts?.items ? [...opts.items] : makeItems();
  let properties = opts?.properties ? [...opts.properties] : [...PROPERTIES];
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];

  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body && typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });

    if (url.endsWith('/api/v1/members') && method === 'GET') {
      return jsonResponse({ items: MEMBERS });
    }
    if (url.endsWith('/api/v1/favorites') && method === 'GET') {
      return jsonResponse({ favorites: [] });
    }
    if (url.includes('/api/v1/databases/db-m3b/views') && method === 'POST') {
      const created: DatabaseViewDto = {
        id: `v-created-${views.length + 1}`,
        databaseId: 'db-m3b',
        name: body.name,
        type: body.type,
        groupByPropertyId: body.groupByPropertyId ?? null,
        filtersJson: body.filtersJson ?? [],
        sortsJson: body.sortsJson ?? [],
        visiblePropertyKeys: body.visiblePropertyKeys ?? [],
        configJson: body.configJson ?? {},
        position: `a${views.length}`
      };
      views = [...views, created];
      return jsonResponse({ view: created }, 201);
    }
    if (/\/api\/v1\/databases\/db-m3b\/views\/[^/]+$/.test(url) && method === 'PATCH') {
      const id = url.split('/').pop()!;
      const existing = views.find((v) => v.id === id);
      const updated: DatabaseViewDto = { ...(existing ?? views[0]!), ...body };
      views = views.map((v) => (v.id === id ? updated : v));
      return jsonResponse({ view: updated });
    }
    if (/\/api\/v1\/databases\/db-m3b\/views\/[^/]+$/.test(url) && method === 'DELETE') {
      const id = url.split('/').pop()!;
      views = views.filter((v) => v.id !== id);
      return jsonResponse({ ok: true, id });
    }
    if (/\/api\/v1\/databases\/db-m3b\/properties\/[^/]+$/.test(url) && method === 'PATCH') {
      if (opts?.failPropertyPatchMessage) {
        return jsonResponse(
          {
            title: 'Conflict',
            detail: opts.failPropertyPatchMessage,
            errorCode: 'PROPERTY_UPDATE_FAILED'
          },
          409
        );
      }
      const id = url.split('/').pop()!;
      const existing = properties.find((p) => p.id === id)!;
      const updated = { ...existing, ...body };
      properties = properties.map((p) => (p.id === id ? updated : p));
      return jsonResponse({ property: updated });
    }
    if (/\/api\/v1\/databases\/db-m3b\/properties\/[^/]+$/.test(url) && method === 'DELETE') {
      if (opts?.failPropertyDeleteMessage) {
        return jsonResponse(
          {
            title: 'Internal Error',
            detail: opts.failPropertyDeleteMessage,
            errorCode: 'PROPERTY_DELETE_FAILED'
          },
          500
        );
      }
      const id = url.split('/').pop()!;
      properties = properties.filter((p) => p.id !== id);
      return jsonResponse({ ok: true, id });
    }
    if (url.includes('/api/v1/databases/db-m3b/items/bulk-update') && method === 'POST') {
      return jsonResponse(
        opts?.bulkUpdateResponse ?? {
          updatedIds: body.itemIds,
          skippedLockedIds: []
        }
      );
    }
    if (url.includes('/api/v1/databases/db-m3b/items/bulk-delete') && method === 'POST') {
      const resp = opts?.bulkDeleteResponse ?? {
        deletedIds: body.itemIds,
        skippedLockedIds: []
      };
      items = items.filter((it) => !resp.deletedIds.includes(it.id));
      return jsonResponse(resp);
    }
    if (/\/api\/v1\/databases\/db-m3b\/items\/it-1$/.test(url) && method === 'GET') {
      return jsonResponse({
        item: {
          ...items[0]!,
          contentJson: { type: 'doc', content: [{ type: 'paragraph' }] },
          pageRowVersion: 1
        }
      });
    }
    if (/\/api\/v1\/pages\/pg-1\/comments/.test(url) && method === 'GET') {
      return jsonResponse({ items: [] });
    }
    if (url.includes('/api/v1/databases/db-m3b') && method === 'GET') {
      const hasCursor = url.includes('cursor=');
      const payload: DatabasePayloadDto = {
        database: {
          id: 'db-m3b',
          spaceId: 'sp-1',
          hostPageId: null,
          name: 'M3b Sprint Hub',
          icon: 'kanban',
          description: '',
          position: 'a0'
        },
        properties,
        views,
        items,
        total: opts?.enablePagination ? 60 : items.length,
        limit: 50,
        offset: 0,
        hasMore: Boolean(opts?.enablePagination && !hasCursor),
        ...(opts?.enablePagination && !hasCursor ? { nextCursor: 'cur-page-2' } : {})
      };
      return jsonResponse(payload);
    }
    return jsonResponse({});
  });

  return { fetchMock, calls, getViews: () => views };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.theme;
});

describe('M3b View Engine UI & Table Pro (F25–F29)', () => {
  // ---- Group 1: F25 ----
  describe('Group 1 — F25: View Settings Popover, Clean Toolbar, 6 Layouts & Unsaved Banner', () => {
    it('switches immediately on inactive tab click and opens View Settings Popover on active tab click (Rename, Duplicate, 6 Layouts, Delete)', async () => {
      const { calls } = setupMockServer();
      renderDbPage('/databases/db-m3b?view=v-board');
      await screen.findByRole('heading', { name: 'M3b Sprint Hub' });

      // Clicking inactive tab switches without opening View Settings Popover
      fireEvent.click(screen.getByRole('tab', { name: 'Bảng chi tiết' }));
      expect(screen.queryByTestId('view-settings-popover')).not.toBeInTheDocument();
      expect(screen.getByRole('table')).toBeInTheDocument();

      // Clicking active tab opens View Settings Popover
      fireEvent.click(screen.getByRole('tab', { name: 'Bảng chi tiết' }));
      const pop = screen.getByTestId('view-settings-popover');
      expect(pop).toBeInTheDocument();

      // Verify all 6 layout options are rendered
      for (const label of ['Kanban Board', 'Bảng chi tiết', 'Danh sách', 'Timeline', 'Lịch', 'Thư viện']) {
        expect(within(pop).getByRole('radio', { name: label })).toBeInTheDocument();
      }

      // Inline Rename
      fireEvent.change(within(pop).getByLabelText('Đổi tên chế độ xem'), { target: { value: 'Bảng Sprint Pro' } });
      fireEvent.click(within(pop).getByRole('button', { name: 'Lưu' }));
      await waitFor(() => {
        expect(screen.getByRole('tab', { name: 'Bảng Sprint Pro' })).toBeInTheDocument();
      });

      // Switch to Calendar layout -> persists type='calendar' and renders CalendarView
      fireEvent.click(screen.getByRole('tab', { name: 'Bảng Sprint Pro' }));
      const pop2 = screen.getByTestId('view-settings-popover');
      fireEvent.click(within(pop2).getByRole('radio', { name: 'Lịch' }));
      await waitFor(() => {
        expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
      });
      expect(calls.some((c) => c.method === 'PATCH' && (c.body as { type?: string })?.type === 'calendar')).toBe(true);

      // Duplicate view
      fireEvent.click(screen.getByRole('tab', { name: 'Bảng Sprint Pro' }));
      fireEvent.click(within(screen.getByTestId('view-settings-popover')).getByRole('button', { name: 'Nhân bản chế độ xem' }));
      await waitFor(() => {
        expect(screen.getByRole('tab', { name: 'Bảng Sprint Pro (bản sao)' })).toBeInTheDocument();
      });
    });

    it('supports expandable Search and Viewer RBAC on Unsaved Banner & View Settings', async () => {
      const { calls } = setupMockServer();
      renderDbPage('/databases/db-m3b?view=v-table', VIEWER_SESSION);
      await screen.findByRole('heading', { name: 'M3b Sprint Hub' });

      // Viewer cannot see "+" create view button
      expect(screen.queryByRole('button', { name: 'Tạo view' })).not.toBeInTheDocument();

      // Expandable search
      fireEvent.click(screen.getByTestId('toolbar-search-toggle'));
      const searchInput = screen.getByLabelText('Lọc task theo từ khóa') as HTMLInputElement;
      fireEvent.change(searchInput, { target: { value: 'Alpha' } });
      expect(searchInput.value).toBe('Alpha');

      // Viewer opens View Settings -> no Rename/Duplicate/Delete write controls
      fireEvent.click(screen.getByRole('tab', { name: 'Bảng chi tiết' }));
      const pop = screen.getByTestId('view-settings-popover');
      expect(within(pop).queryByLabelText('Đổi tên chế độ xem')).not.toBeInTheDocument();
      expect(within(pop).queryByRole('button', { name: 'Nhân bản chế độ xem' })).not.toBeInTheDocument();
      expect(within(pop).queryByRole('button', { name: 'Xóa chế độ xem' })).not.toBeInTheDocument();

      // Viewer modifies local filter -> Unsaved banner shows Hoàn tác ONLY (no Lưu cho mọi người)
      fireEvent.click(screen.getByTestId('toolbar-filter-btn'));
      const filterPop = screen.getByTestId('filter-builder-popover');
      fireEvent.click(within(filterPop).getByTestId('date-preset-today'));
      const banner = await screen.findByTestId('unsaved-view-banner');
      expect(within(banner).getByRole('button', { name: 'Hoàn tác' })).toBeInTheDocument();
      expect(within(banner).queryByRole('button', { name: 'Lưu cho mọi người' })).not.toBeInTheDocument();

      // Clicking Hoàn tác resets dirty state cleanly with zero PATCH calls
      fireEvent.click(within(banner).getByRole('button', { name: 'Hoàn tác' }));
      await waitFor(() => {
        expect(screen.queryByTestId('unsaved-view-banner')).not.toBeInTheDocument();
      });
      expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
    });
  });

  // ---- Group 2: F26 ----
  describe('Group 2 — F26: Per-View Show/Hide & Reorder Properties Across All Views', () => {
    it('hides & reorders columns in Table View, persists visiblePropertyKeys via Lưu cho mọi người, and applies across Board/List/Timeline', async () => {
      const { calls } = setupMockServer();
      renderDbPage('/databases/db-m3b?view=v-table');
      await screen.findByRole('table');

      // Open Properties visibility popover
      fireEvent.click(screen.getByTestId('toolbar-properties-btn'));
      const pop = screen.getByTestId('properties-visibility-popover');

      // Hide Priority and move Story Points up
      fireEvent.click(within(pop).getByRole('switch', { name: 'Ẩn thuộc tính Độ ưu tiên' }));
      await waitFor(() => {
        expect(document.querySelector('th[data-col-key="priority"]')).toBeNull();
      });

      // Move Story Points up one position
      fireEvent.click(within(pop).getByRole('button', { name: 'Di chuyển Story Points lên' }));

      // Unsaved banner appears -> save for everyone
      fireEvent.click(screen.getByRole('button', { name: 'Lưu cho mọi người' }));
      await waitFor(() => {
        const patchCall = calls.find((c) => c.method === 'PATCH' && c.url.includes('/views/v-table'));
        expect(patchCall).toBeTruthy();
        const savedKeys = (patchCall!.body as { visiblePropertyKeys: string[] }).visiblePropertyKeys;
        expect(savedKeys).not.toContain('priority');
        expect(savedKeys).toContain('points');
      });

      // Hide All -> persists ['title'] sentinel and keeps Title column visible
      fireEvent.keyDown(document, { key: 'Escape' });
      fireEvent.click(screen.getByTestId('toolbar-properties-btn'));
      fireEvent.click(within(screen.getByTestId('properties-visibility-popover')).getByRole('button', { name: 'Ẩn tất cả' }));
      expect(document.querySelector('th[data-col-key="title"]')).not.toBeNull();
      expect(document.querySelector('th[data-col-key="status"]')).toBeNull();
    });

    it('renders visiblePropertyKeys in Kanban cards, List rows, Timeline rows, and InlineDatabaseView', async () => {
      const customViews = makeDefaultViews().map((v) => ({
        ...v,
        visiblePropertyKeys: ['points', 'status', 'squad']
      }));
      setupMockServer({ views: customViews });

      renderDbPage('/databases/db-m3b?view=v-board');
      await screen.findByTestId('kanban-card-it-1');
      // Kanban card shows Story Points & Squad chip (status skipped since grouped by status)
      const card1 = screen.getByTestId('kanban-card-it-1');
      expect(within(card1).getByText('5')).toBeInTheDocument();
      expect(within(card1).getByText('Core')).toBeInTheDocument();

      // List view shows visible properties
      fireEvent.click(screen.getByRole('tab', { name: 'Danh sách' }));
      const listBtn = await screen.findByRole('button', { name: /Alpha Core API/ });
      expect(within(listBtn).getByText('5')).toBeInTheDocument();
      expect(within(listBtn).getByText('Core')).toBeInTheDocument();

      // Timeline view shows visible properties in sticky left column
      fireEvent.click(screen.getByRole('tab', { name: 'Timeline' }));
      await screen.findByTestId('timeline-bar-it-1');
      expect(screen.getAllByText('Core').length).toBeGreaterThanOrEqual(1);

      cleanup();

      // InlineDatabaseView respects active view's visiblePropertyKeys
      setupMockServer({ views: customViews });
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <InlineDatabaseView databaseId="db-m3b" initialViewId="v-table" />
          </MemoryRouter>
        </QueryClientProvider>
      );
      await screen.findByText('Alpha Core API');
      expect(document.querySelector('th[data-col-key="points"]')).not.toBeNull();
      expect(document.querySelector('th[data-col-key="squad"]')).not.toBeNull();
      expect(document.querySelector('th[data-col-key="priority"]')).toBeNull();
    });
  });

  // ---- Group 3: F27 ----
  describe('Group 3 — F27: Custom Filter Builder (8 Operators + Presets) & Multi-Sort UI', () => {
    it('builds multi-rule custom filters (including is_empty, gt on number, UTC+7 presets) and multi-level sorts', async () => {
      const { calls } = setupMockServer();
      renderDbPage('/databases/db-m3b?view=v-table');
      await screen.findByRole('table');

      // Open Filter Builder -> click Quick Preset "Quá hạn" + add custom number rule `points gt 3` + `due_date is_empty`
      fireEvent.click(screen.getByTestId('toolbar-filter-btn'));
      const filterPop = screen.getByTestId('filter-builder-popover');

      fireEvent.click(within(filterPop).getByTestId('date-preset-overdue'));
      fireEvent.click(within(filterPop).getByRole('button', { name: 'Thêm bộ lọc' }));
      fireEvent.change(within(filterPop).getByLabelText('Thuộc tính lọc 2'), { target: { value: 'points' } });
      fireEvent.change(within(filterPop).getByLabelText('Toán tử lọc 2'), { target: { value: 'gt' } });
      fireEvent.change(within(filterPop).getByLabelText('Giá trị lọc 2'), { target: { value: '3' } });

      fireEvent.click(within(filterPop).getByRole('button', { name: 'Thêm bộ lọc' }));
      fireEvent.change(within(filterPop).getByLabelText('Thuộc tính lọc 3'), { target: { value: 'squad' } });
      fireEvent.change(within(filterPop).getByLabelText('Toán tử lọc 3'), { target: { value: 'is_empty' } });
      // Value input hidden for is_empty
      expect(within(filterPop).queryByLabelText('Giá trị lọc 3')).not.toBeInTheDocument();

      await waitFor(() => {
        expect(screen.getByTestId('filter-count-badge')).toHaveTextContent('3');
      });

      const lastGetWithFilters = [...calls]
        .reverse()
        .find((c) => c.method === 'GET' && c.url.includes('filters='));
      expect(lastGetWithFilters).toBeTruthy();
      const decoded = decodeURIComponent(lastGetWithFilters!.url);
      expect(decoded).toContain('"propertyKey":"points","operator":"gt","value":3');
      expect(decoded).toContain('"propertyKey":"squad","operator":"is_empty"');

      // Open Sort Builder -> add 2 sort levels, toggle direction, reorder
      fireEvent.click(screen.getByTestId('toolbar-sort-btn'));
      const sortPop = screen.getByTestId('sort-builder-popover');
      fireEvent.click(within(sortPop).getByRole('button', { name: 'Thêm sắp xếp' }));
      fireEvent.click(within(sortPop).getByRole('button', { name: 'Thêm sắp xếp' }));
      fireEvent.change(within(sortPop).getByLabelText('Thuộc tính sắp xếp 2'), { target: { value: 'points' } });
      fireEvent.change(within(sortPop).getByLabelText('Chiều sắp xếp 2'), { target: { value: 'desc' } });
      fireEvent.click(within(sortPop).getByLabelText('Ưu tiên sắp xếp 2 lên'));

      await waitFor(() => {
        expect(screen.getByTestId('sort-count-badge')).toHaveTextContent('2');
        const lastGetWithSorts = [...calls]
          .reverse()
          .find((c) => c.method === 'GET' && c.url.includes('sorts='));
        expect(lastGetWithSorts).toBeTruthy();
        expect(decodeURIComponent(lastGetWithSorts!.url)).toContain(
          '"propertyKey":"points","direction":"desc"'
        );
      });
    });
  });

  // ---- Group 4: F28 ----
  describe('Group 4 — F28: Dynamic Group By (Kanban & List), Collapse & Hide Empty Groups', () => {
    it('groups Kanban by Priority, Assignee, and custom Select, collapses groups, hides empty groups, and persists groupByPropertyId + configJson', async () => {
      const { calls } = setupMockServer();
      renderDbPage('/databases/db-m3b?view=v-board');
      await screen.findByTestId('kanban-col-todo');

      // Group by custom Select "Squad"
      fireEvent.click(screen.getByTestId('toolbar-group-btn'));
      const groupPop = screen.getByTestId('group-by-popover');
      fireEvent.click(within(groupPop).getByRole('option', { name: 'Squad' }));

      await waitFor(() => {
        expect(screen.getByTestId('kanban-col-core')).toBeInTheDocument();
        expect(screen.getByTestId('kanban-col-growth')).toBeInTheDocument();
        expect(screen.getByTestId('kanban-col-__empty__')).toBeInTheDocument();
      });

      // Toggle Hide Empty Groups -> hides empty `__empty__` column
      fireEvent.click(within(groupPop).getByRole('switch', { name: 'Ẩn nhóm trống' }));
      await waitFor(() => {
        expect(screen.queryByTestId('kanban-col-__empty__')).not.toBeInTheDocument();
      });

      // Collapse "Core" column
      fireEvent.click(screen.getByLabelText('Thu gọn nhóm Core'));
      expect(screen.getByTestId('kanban-col-core')).toHaveAttribute('data-collapsed', 'true');

      // Persist via Lưu cho mọi người
      fireEvent.click(screen.getByRole('button', { name: 'Lưu cho mọi người' }));
      await waitFor(() => {
        const patch = calls.find((c) => c.method === 'PATCH' && c.url.includes('/views/v-board'));
        expect(patch).toBeTruthy();
        expect((patch!.body as { groupByPropertyId?: string }).groupByPropertyId).toBe(
          '10000000-0000-4000-8000-000000000007'
        );
        expect((patch!.body as { configJson?: { hideEmptyGroups?: boolean; collapsedGroups?: string[] } }).configJson).toMatchObject({
          hideEmptyGroups: true,
          collapsedGroups: ['core']
        });
      });

      // Switch to List View -> group by Priority and collapse a section
      fireEvent.click(screen.getByRole('tab', { name: 'Danh sách' }));
      fireEvent.click(screen.getByTestId('toolbar-group-btn'));
      fireEvent.click(within(screen.getByTestId('group-by-popover')).getByRole('option', { name: 'Độ ưu tiên' }));

      const highGroup = await screen.findByTestId('list-group-high');
      expect(within(highGroup).getByRole('button', { name: /Alpha Core API/ })).toBeInTheDocument();
      fireEvent.click(within(highGroup).getByRole('button', { expanded: true }));
      expect(within(highGroup).queryByRole('button', { name: /Alpha Core API/ })).not.toBeInTheDocument();
    });
  });

  // ---- Group 5: F29 ----
  describe('Group 5 — F29: Table Pro (Column Resize, Header Menu, Bulk Actions + skippedLockedIds, Calculate Row)', () => {
    it('drags column resize handle clamped to [60, 1200], cleans up window listeners on pointerup/unmount, and persists columnWidths', async () => {
      const { calls } = setupMockServer();
      const addSpy = vi.spyOn(window, 'addEventListener');
      const removeSpy = vi.spyOn(window, 'removeEventListener');

      const { unmount } = renderDbPage('/databases/db-m3b?view=v-table');
      await screen.findByRole('table');

      const resizeHandle = screen.getByRole('separator', { name: 'Thay đổi độ rộng cột Tên công việc' });
      act(() => {
        resizeHandle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 200 }));
      });
      act(() => {
        window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 320 }));
      });
      act(() => {
        window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
      });

      expect(resizeHandle).toHaveAttribute('aria-valuenow', '360');

      // Save -> verifies rounded int width persisted under raw property key 'title'
      fireEvent.click(screen.getByRole('button', { name: 'Lưu cho mọi người' }));
      await waitFor(() => {
        const patch = calls.find((c) => c.method === 'PATCH' && c.url.includes('/views/v-table'));
        expect((patch?.body as { configJson?: { columnWidths?: Record<string, number> } })?.configJson?.columnWidths?.title).toBe(360);
      });

      // Start another drag and unmount mid-drag -> listeners must be removed cleanly
      act(() => {
        resizeHandle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 200 }));
      });
      unmount();

      const addedMove = addSpy.mock.calls.filter(([t]) => t === 'pointermove').length;
      const removedMove = removeSpy.mock.calls.filter(([t]) => t === 'pointermove').length;
      expect(addedMove).toBeGreaterThanOrEqual(2);
      expect(removedMove).toBe(addedMove);
    });

    it('opens Column Header Menu (Rename custom prop, Sort, Hide, Delete) and gates Viewer write options', async () => {
      const { calls } = setupMockServer();
      renderDbPage('/databases/db-m3b?view=v-table');
      await screen.findByRole('table');

      // Click custom property column header "Story Points"
      fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn cột Story Points' }));
      const menu = screen.getByTestId('column-header-menu');
      expect(within(menu).getByLabelText('Đổi tên thuộc tính')).toBeInTheDocument();
      expect(within(menu).getByRole('button', { name: 'Xóa thuộc tính' })).toBeInTheDocument();

      // Rename custom property
      fireEvent.change(within(menu).getByLabelText('Đổi tên thuộc tính'), { target: { value: 'Effort' } });
      fireEvent.click(within(menu).getByRole('button', { name: 'Lưu' }));
      await waitFor(() => {
        expect(calls.some((c) => c.method === 'PATCH' && c.url.includes('/properties/') && (c.body as { name?: string })?.name === 'Effort')).toBe(true);
      });

      // Click Sort descending -> triggers sorts query
      fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn cột Trạng thái' }));
      fireEvent.click(within(screen.getByTestId('column-header-menu')).getByRole('button', { name: 'Sắp xếp giảm dần (Z → A)' }));
      expect(screen.getByTestId('sort-count-badge')).toHaveTextContent('1');

      cleanup();

      // Viewer sees only Sort & Hide (NO rename/delete)
      setupMockServer();
      renderDbPage('/databases/db-m3b?view=v-table', VIEWER_SESSION);
      await screen.findByRole('table');
      fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn cột Story Points' }));
      const viewerMenu = screen.getByTestId('column-header-menu');
      expect(within(viewerMenu).queryByLabelText('Đổi tên thuộc tính')).not.toBeInTheDocument();
      expect(within(viewerMenu).queryByRole('button', { name: 'Xóa thuộc tính' })).not.toBeInTheDocument();
      expect(within(viewerMenu).getByRole('button', { name: 'Ẩn khỏi chế độ xem' })).toBeInTheDocument();
    });

    it('handles Bulk Selection, Batch Update/Delete, skippedLockedIds Toast feedback, and Viewer bulk RBAC', async () => {
      const { calls } = setupMockServer({
        bulkUpdateResponse: { updatedIds: ['it-1', 'it-2'], skippedLockedIds: ['it-locked'] },
        bulkDeleteResponse: { deletedIds: ['it-1'], skippedLockedIds: ['it-locked'] }
      });

      renderDbPage('/databases/db-m3b?view=v-table');
      await screen.findByRole('table');

      // Select all visible rows
      fireEvent.click(screen.getByLabelText('Chọn tất cả công việc hiển thị'));
      const batchBar = screen.getByTestId('table-batch-bar');
      expect(batchBar).toHaveTextContent('Đã chọn 3 mục');

      // Bulk update status -> surfaces skippedLockedIds in Toast
      fireEvent.click(within(batchBar).getByRole('button', { name: 'Đổi trạng thái' }));
      fireEvent.click(within(screen.getByRole('listbox', { name: 'Đổi trạng thái hàng loạt' })).getByRole('option', { name: 'Done' }));

      await waitFor(() => {
        expect(calls.some((c) => c.method === 'POST' && c.url.includes('/items/bulk-update'))).toBe(true);
        expect(screen.getByText(/Đã cập nhật 2 mục \(bỏ qua 1 mục đang bị khóa\)/)).toBeInTheDocument();
      });

      // Select 2 rows and Bulk Delete -> confirmation dialog -> surfaces skippedLockedIds in Toast
      fireEvent.click(screen.getByLabelText('Chọn công việc Alpha Core API'));
      fireEvent.click(screen.getByLabelText('Chọn công việc Gamma Locked Spec'));
      fireEvent.click(within(screen.getByTestId('table-batch-bar')).getByRole('button', { name: 'Xóa hàng loạt' }));
      const confirmDialog = screen.getByRole('dialog', { name: 'Xác nhận xóa hàng loạt' });
      fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Xác nhận xóa' }));

      await waitFor(() => {
        expect(calls.some((c) => c.method === 'POST' && c.url.includes('/items/bulk-delete'))).toBe(true);
        expect(screen.getByText(/Đã chuyển 1 mục vào thùng rác \(bỏ qua 1 mục đang bị khóa\)/)).toBeInTheDocument();
      });

      cleanup();

      // Viewer sees NO bulk checkboxes and NO batch bar
      setupMockServer();
      renderDbPage('/databases/db-m3b?view=v-table', VIEWER_SESSION);
      await screen.findByRole('table');
      expect(screen.queryByLabelText('Chọn tất cả công việc hiển thị')).not.toBeInTheDocument();
      expect(screen.queryByTestId('table-batch-bar')).not.toBeInTheDocument();
    });

    it('renders Calculate Footer Row inside <tfoot> alongside + Tạo mới and persists exact M3a enum calculation modes', async () => {
      const { calls } = setupMockServer();
      renderDbPage('/databases/db-m3b?view=v-table');
      const table = await screen.findByRole('table');
      const tfoot = table.querySelector('tfoot')!;
      expect(within(tfoot).getByRole('button', { name: '+ Tạo mới' })).toBeInTheDocument();
      expect(within(tfoot).getByTestId('table-calculate-row')).toBeInTheDocument();

      // Select `sum` on Story Points (5 + 3 + 8 = 16)
      fireEvent.click(screen.getByTestId('table-calc-cell-points'));
      const calcPop = screen.getByTestId('calculate-mode-popover');
      fireEvent.click(within(calcPop).getByRole('option', { name: 'Tổng' }));
      expect(screen.getByTestId('table-calc-cell-points')).toHaveTextContent('Tổng: 16');

      // Select `% đã đánh dấu` (`percent_not_empty`) on QA Passed (2/3 = 66.7%)
      fireEvent.click(screen.getByTestId('table-calc-cell-qa_passed'));
      fireEvent.click(within(screen.getByTestId('calculate-mode-popover')).getByRole('option', { name: '% đã đánh dấu' }));
      expect(screen.getByTestId('table-calc-cell-qa_passed')).toHaveTextContent('66.7%');

      // Persist -> verifies exact M3a enum keys (`sum` & `percent_not_empty`, NEVER `percent_checked`)
      fireEvent.click(screen.getByRole('button', { name: 'Lưu cho mọi người' }));
      await waitFor(() => {
        const patch = calls.find((c) => c.method === 'PATCH' && c.url.includes('/views/v-table'));
        expect((patch?.body as { configJson?: { columnCalculations?: Record<string, string> } })?.configJson?.columnCalculations).toEqual({
          points: 'sum',
          qa_passed: 'percent_not_empty'
        });
      });
    });
  });

  // ---- Group 6: Escape Stacking & Dark Mode Semantic Tokens ----
  describe('Group 6 — Escape Stacking & Dark Mode Semantic Tokens', () => {
    it('closes toolbar popover on Escape WITHOUT closing underlying SidePeekDrawer', async () => {
      setupMockServer();
      renderDbPage('/databases/db-m3b?view=v-table&item=it-1');

      await screen.findByRole('dialog', { name: 'Chi tiết công việc' });
      fireEvent.click(screen.getByTestId('toolbar-filter-btn'));
      expect(screen.getByTestId('filter-builder-popover')).toBeInTheDocument();

      // First Escape closes Filter popover ONLY, leaving SidePeekDrawer open
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByTestId('filter-builder-popover')).not.toBeInTheDocument();
      expect(screen.getByRole('dialog', { name: 'Chi tiết công việc' })).toBeInTheDocument();
    });

    it('uses 100% semantic CSS tokens in Dark Mode (zero hardcoded bg-white / bg-gray-* / text-gray-*)', async () => {
      document.documentElement.dataset.theme = 'dark';
      setupMockServer();
      renderDbPage('/databases/db-m3b?view=v-table');
      await screen.findByRole('table');

      // Open Filter popover & trigger Unsaved Banner & Batch Actions Bar
      fireEvent.click(screen.getByLabelText('Chọn tất cả công việc hiển thị'));
      fireEvent.click(screen.getByTestId('toolbar-filter-btn'));
      fireEvent.click(within(screen.getByTestId('filter-builder-popover')).getByTestId('date-preset-today'));

      const surfaces = [
        screen.getByTestId('filter-builder-popover'),
        screen.getByTestId('unsaved-view-banner'),
        screen.getByTestId('table-batch-bar'),
        screen.getByTestId('table-calculate-row')
      ];
      for (const el of surfaces) {
        const html = el.outerHTML;
        expect(html).not.toMatch(/\bbg-white\b|\bbg-gray-\d+|\btext-gray-\d+/);
      }
    });
  });

  // ---- Group 7: Round 2 Remediation Regressions (B1, B2, Detached Popovers, Pagination Reset) ----
  describe('Group 7 — Round 2 Regressions: CommaListFilterInput (B1), Header Rename/Delete Errors (B2), Detached Popovers & Pagination Reset', () => {
    it('B1: preserves every typed character in comma-separated `in` filter inputs for number ("1, 2, -3.5") and text ("Alpha Core, Beta") and emits exact typed arrays', () => {
      const anchor = document.createElement('button');
      document.body.appendChild(anchor);
      const emittedLog: DatabaseViewFilter[][] = [];

      function Harness({ initial }: { initial: DatabaseViewFilter[] }) {
        const [filters, setFilters] = React.useState<DatabaseViewFilter[]>(initial);
        return (
          <div>
            <button
              type="button"
              data-testid="external-reset"
              onClick={() => setFilters([{ propertyKey: 'points', operator: 'in', value: [99] }])}
            >
              Reset
            </button>
            <FilterBuilderPopover
              anchorEl={anchor}
              filters={filters}
              properties={PROPERTIES}
              statusOptions={STATUS_OPTIONS}
              priorityOptions={PRIORITY_OPTIONS}
              members={MEMBERS}
              onChangeFilters={(next) => {
                emittedLog.push(next);
                setFilters(next);
              }}
              onClearFilters={() => setFilters([])}
              onClose={() => undefined}
            />
          </div>
        );
      }

      const { unmount } = render(
        <Harness
          initial={[
            { propertyKey: 'points', operator: 'in', value: [] },
            { propertyKey: 'title', operator: 'in', value: [] }
          ]}
        />
      );

      try {
        // 1. Keystroke-by-keystroke number typing: "1, 2, -3.5"
        const numInput = screen.getByLabelText('Danh sách giá trị lọc 1') as HTMLInputElement;
        fireEvent.focus(numInput);
        const numTarget = '1, 2, -3.5';
        for (let i = 1; i <= numTarget.length; i++) {
          const partial = numTarget.slice(0, i);
          fireEvent.change(numInput, { target: { value: partial } });
          expect(numInput.value).toBe(partial);
        }
        expect(emittedLog[emittedLog.length - 1]![0]!.value).toEqual([1, 2, -3.5]);
        fireEvent.blur(numInput);
        expect(numInput.value).toBe('1, 2, -3.5');

        // Trailing comma normalizes cleanly on blur
        fireEvent.focus(numInput);
        fireEvent.change(numInput, { target: { value: '1, 2, ' } });
        expect(numInput.value).toBe('1, 2, ');
        fireEvent.blur(numInput);
        expect(numInput.value).toBe('1, 2');

        // External sync while unfocused updates rawDraft cleanly
        fireEvent.click(screen.getByTestId('external-reset'));
        expect((screen.getByLabelText('Danh sách giá trị lọc 1') as HTMLInputElement).value).toBe('99');

        // 2. Keystroke-by-keystroke text typing: "Alpha Core, Beta"
        const textAnchor = document.createElement('button');
        document.body.appendChild(textAnchor);
        unmount();

        const textEmitted: DatabaseViewFilter[][] = [];
        function TextHarness() {
          const [filters, setFilters] = React.useState<DatabaseViewFilter[]>([
            { propertyKey: 'title', operator: 'in', value: [] }
          ]);
          return (
            <FilterBuilderPopover
              anchorEl={textAnchor}
              filters={filters}
              properties={PROPERTIES}
              statusOptions={STATUS_OPTIONS}
              priorityOptions={PRIORITY_OPTIONS}
              members={MEMBERS}
              onChangeFilters={(next) => {
                textEmitted.push(next);
                setFilters(next);
              }}
              onClearFilters={() => setFilters([])}
              onClose={() => undefined}
            />
          );
        }
        render(<TextHarness />);
        const textInput = screen.getByLabelText('Danh sách giá trị lọc 1') as HTMLInputElement;
        fireEvent.focus(textInput);
        const textTarget = 'Alpha Core, Beta';
        for (let i = 1; i <= textTarget.length; i++) {
          const partial = textTarget.slice(0, i);
          fireEvent.change(textInput, { target: { value: partial } });
          expect(textInput.value).toBe(partial);
        }
        expect(textEmitted[textEmitted.length - 1]![0]!.value).toEqual(['Alpha Core', 'Beta']);
        fireEvent.blur(textInput);
        expect(textInput.value).toBe('Alpha Core, Beta');
        textAnchor.remove();
      } finally {
        anchor.remove();
      }
    });

    it('B2: rejected table header rename emits 0 unhandled rejections and surfaces visible error banner & Toast', async () => {
      setupMockServer({ failPropertyPatchMessage: 'Tên thuộc tính đã tồn tại.' });
      const unhandledErrors: unknown[] = [];
      const onProcessRejection = (reason: unknown) => {
        unhandledErrors.push(reason);
      };
      const onWindowRejection = (e: PromiseRejectionEvent) => {
        unhandledErrors.push(e.reason);
      };
      process.on('unhandledRejection', onProcessRejection);
      window.addEventListener('unhandledrejection', onWindowRejection);

      try {
        renderDbPage('/databases/db-m3b?view=v-table');
        await screen.findByRole('table');

        fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn cột Story Points' }));
        const menu = screen.getByTestId('column-header-menu');
        fireEvent.change(within(menu).getByLabelText('Đổi tên thuộc tính'), {
          target: { value: 'Duplicate Name' }
        });
        fireEvent.click(within(menu).getByRole('button', { name: 'Lưu' }));

        await waitFor(() => {
          expect(screen.getByRole('alert')).toHaveTextContent('Tên thuộc tính đã tồn tại.');
          const statusToasts = screen.getAllByText('Tên thuộc tính đã tồn tại.');
          expect(statusToasts.length).toBeGreaterThanOrEqual(2);
        });

        // Flush macrotask queue to confirm zero unhandled rejections
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
        expect(unhandledErrors).toHaveLength(0);
      } finally {
        process.off('unhandledRejection', onProcessRejection);
        window.removeEventListener('unhandledrejection', onWindowRejection);
      }
    });

    it('B2: rejected table header delete emits 0 unhandled rejections and surfaces visible error banner & Toast', async () => {
      setupMockServer({ failPropertyDeleteMessage: 'Không thể xóa thuộc tính này.' });
      const unhandledErrors: unknown[] = [];
      const onProcessRejection = (reason: unknown) => {
        unhandledErrors.push(reason);
      };
      const onWindowRejection = (e: PromiseRejectionEvent) => {
        unhandledErrors.push(e.reason);
      };
      process.on('unhandledRejection', onProcessRejection);
      window.addEventListener('unhandledrejection', onWindowRejection);

      try {
        renderDbPage('/databases/db-m3b?view=v-table');
        await screen.findByRole('table');

        fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn cột Story Points' }));
        fireEvent.click(
          within(screen.getByTestId('column-header-menu')).getByRole('button', {
            name: 'Xóa thuộc tính'
          })
        );
        const confirmDialog = screen.getByRole('dialog', { name: 'Xác nhận xóa thuộc tính' });
        fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Xác nhận xóa' }));

        await waitFor(() => {
          expect(screen.getByRole('alert')).toHaveTextContent('Không thể xóa thuộc tính này.');
          const matches = screen.getAllByText('Không thể xóa thuộc tính này.');
          expect(matches.length).toBeGreaterThanOrEqual(2);
        });

        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
        expect(unhandledErrors).toHaveLength(0);
      } finally {
        process.off('unhandledRejection', onProcessRejection);
        window.removeEventListener('unhandledrejection', onWindowRejection);
      }
    });

    it('Detached Popover Guard: closes batchPopover when selection clears or canWrite drops, and resets all table popovers on databaseId switch', () => {
      const items = makeItems();
      const baseProps = {
        databaseId: 'db-1',
        items,
        properties: PROPERTIES,
        statusOptions: STATUS_OPTIONS,
        priorityOptions: PRIORITY_OPTIONS,
        members: MEMBERS,
        visiblePropertyKeys: ['status', 'priority', 'points'],
        sorts: [],
        columnWidths: {},
        columnCalculations: {},
        canWrite: true,
        pendingItemIds: new Set<string>(),
        activeTableCell: null,
        onToggleCellPopover: vi.fn(),
        editingTitleItemId: null,
        editingTitleDraft: '',
        onStartEditTitle: vi.fn(),
        onChangeTitleDraft: vi.fn(),
        onCommitInlineTitle: vi.fn(),
        onCancelInlineTitle: vi.fn(),
        onCommitCustomValue: vi.fn(),
        onValidationError: vi.fn(),
        onSelectItem: vi.fn(),
        onOpenAddProperty: vi.fn(),
        tableAddingRow: false,
        tableNewTitle: '',
        onStartTableInlineCreate: vi.fn(),
        onChangeTableNewTitle: vi.fn(),
        onCommitTableInlineCreate: vi.fn(),
        onCancelTableInlineCreate: vi.fn(),
        onChangeColumnWidth: vi.fn(),
        onResetColumnWidth: vi.fn(),
        onChangeColumnCalculation: vi.fn(),
        onSortColumn: vi.fn(),
        onHideColumn: vi.fn(),
        onRenameProperty: vi.fn(),
        onRequestDeleteProperty: vi.fn(),
        selectedRowIds: new Set(['it-1']),
        onChangeSelectedRowIds: vi.fn(),
        onBulkUpdateStatus: vi.fn(),
        onBulkUpdatePriority: vi.fn(),
        onBulkUpdateAssignee: vi.fn(),
        onRequestBulkDelete: vi.fn()
      };

      const { rerender } = render(<DatabaseTableView {...baseProps} />);

      // Open Batch Status Popover -> clearing selection must close & unmount it immediately
      fireEvent.click(within(screen.getByTestId('table-batch-bar')).getByRole('button', { name: 'Đổi trạng thái' }));
      expect(screen.getByRole('listbox', { name: 'Đổi trạng thái hàng loạt' })).toBeInTheDocument();

      rerender(<DatabaseTableView {...baseProps} selectedRowIds={new Set()} />);
      expect(screen.queryByRole('listbox', { name: 'Đổi trạng thái hàng loạt' })).not.toBeInTheDocument();

      // Re-select and open Batch Priority Popover -> losing canWrite must close it immediately
      rerender(<DatabaseTableView {...baseProps} selectedRowIds={new Set(['it-1'])} />);
      fireEvent.click(within(screen.getByTestId('table-batch-bar')).getByRole('button', { name: 'Đổi độ ưu tiên' }));
      expect(screen.getByRole('listbox', { name: 'Đổi độ ưu tiên hàng loạt' })).toBeInTheDocument();

      rerender(<DatabaseTableView {...baseProps} selectedRowIds={new Set(['it-1'])} canWrite={false} />);
      expect(screen.queryByRole('listbox', { name: 'Đổi độ ưu tiên hàng loạt' })).not.toBeInTheDocument();

      // Open Header Menu & Calc Menu, then switch databaseId -> all popovers reset cleanly
      rerender(<DatabaseTableView {...baseProps} selectedRowIds={new Set(['it-1'])} canWrite />);
      fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn cột Story Points' }));
      expect(screen.getByTestId('column-header-menu')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('table-calc-cell-points'));
      expect(screen.getByTestId('calculate-mode-popover')).toBeInTheDocument();

      rerender(<DatabaseTableView {...baseProps} databaseId="db-2" />);
      expect(screen.queryByTestId('column-header-menu')).not.toBeInTheDocument();
      expect(screen.queryByTestId('calculate-mode-popover')).not.toBeInTheDocument();
    });

    it('Pagination Reset: resets pagination back to page 1 when deleting a custom property referenced in active sorts or filters', async () => {
      const { calls } = setupMockServer({ enablePagination: true });
      renderDbPage('/databases/db-m3b?view=v-table');
      await screen.findByRole('table');

      // 1) Sort by custom property "Story Points" (points), advance to page 2, then delete it
      fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn cột Story Points' }));
      fireEvent.click(
        within(screen.getByTestId('column-header-menu')).getByRole('button', {
          name: 'Sắp xếp giảm dần (Z → A)'
        })
      );
      await waitFor(() => {
        expect(screen.getByTestId('sort-count-badge')).toHaveTextContent('1');
        expect(screen.getByRole('button', { name: 'Trang sau' })).not.toBeDisabled();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
      await waitFor(() => {
        expect(calls.some((c) => c.method === 'GET' && c.url.includes('cursor=cur-page-2'))).toBe(true);
        expect(screen.getByRole('button', { name: 'Trang trước' })).not.toBeDisabled();
      });

      const callCountBeforeSortDelete = calls.length;

      fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn cột Story Points' }));
      fireEvent.click(
        within(screen.getByTestId('column-header-menu')).getByRole('button', {
          name: 'Xóa thuộc tính'
        })
      );
      fireEvent.click(
        within(screen.getByRole('dialog', { name: 'Xác nhận xóa thuộc tính' })).getByRole('button', {
          name: 'Xác nhận xóa'
        })
      );

      await waitFor(() => {
        expect(screen.queryByTestId('sort-count-badge')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Trang trước' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Trang sau' })).not.toBeDisabled();
      });

      await waitFor(() => {
        const postDeleteGets = calls
          .slice(callCountBeforeSortDelete)
          .filter((c) => c.method === 'GET' && c.url.includes('/api/v1/databases/db-m3b'));
        expect(postDeleteGets.length).toBeGreaterThanOrEqual(1);
        const latestGet = postDeleteGets[postDeleteGets.length - 1]!;
        expect(latestGet.url).not.toContain('cursor=');
        expect(latestGet.url).not.toContain('offset=');
      });

      // 2) Filter by custom property "Squad" (squad), advance to page 2, then delete it -> must also reset pagination
      fireEvent.click(screen.getByTestId('toolbar-filter-btn'));
      const filterPop = screen.getByTestId('filter-builder-popover');
      fireEvent.click(within(filterPop).getByRole('button', { name: 'Thêm bộ lọc' }));
      fireEvent.change(within(filterPop).getByLabelText('Thuộc tính lọc 1'), {
        target: { value: 'squad' }
      });
      fireEvent.change(within(filterPop).getByLabelText('Toán tử lọc 1'), {
        target: { value: 'is_not_empty' }
      });
      fireEvent.keyDown(document, { key: 'Escape' });

      await waitFor(() => {
        expect(screen.getByTestId('filter-count-badge')).toHaveTextContent('1');
        expect(screen.getByRole('button', { name: 'Trang sau' })).not.toBeDisabled();
      });

      const callCountBeforePage2Filter = calls.length;
      fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
      await waitFor(() => {
        expect(
          calls
            .slice(callCountBeforePage2Filter)
            .some((c) => c.method === 'GET' && c.url.includes('cursor=cur-page-2'))
        ).toBe(true);
        expect(screen.getByRole('button', { name: 'Trang trước' })).not.toBeDisabled();
      });

      const callCountBeforeFilterDelete = calls.length;
      fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn cột Squad' }));
      fireEvent.click(
        within(screen.getByTestId('column-header-menu')).getByRole('button', {
          name: 'Xóa thuộc tính'
        })
      );
      fireEvent.click(
        within(screen.getByRole('dialog', { name: 'Xác nhận xóa thuộc tính' })).getByRole('button', {
          name: 'Xác nhận xóa'
        })
      );

      await waitFor(() => {
        expect(screen.queryByTestId('filter-count-badge')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Trang trước' })).toBeDisabled();
      });

      await waitFor(() => {
        const postDeleteGets = calls
          .slice(callCountBeforeFilterDelete)
          .filter((c) => c.method === 'GET' && c.url.includes('/api/v1/databases/db-m3b'));
        expect(postDeleteGets.length).toBeGreaterThanOrEqual(1);
        const latestGet = postDeleteGets[postDeleteGets.length - 1]!;
        expect(latestGet.url).not.toContain('cursor=');
        expect(latestGet.url).not.toContain('offset=');
      });
    });
  });
});
