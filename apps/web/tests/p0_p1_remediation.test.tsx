import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractDateOnlyInput,
  formatDateOnlyVi,
  normalizeDateOnlyToIso,
  type TipTapDoc
} from '@teamdesk/shared';
import { AppShell } from '../src/components/AppShell';
import { CommandPalette } from '../src/components/CommandPalette';
import { KanbanBoard, createKanbanCollisionDetection } from '../src/components/KanbanBoard';
import { SidePeekDrawer } from '../src/components/SidePeekDrawer';
import { useRealtimeConnection } from '../src/hooks/useRealtime';
import {
  api,
  setQueryCacheClearer,
  setUnauthorizedHandler,
  type ApiKeyDto,
  type AuthSession,
  type DatabaseItemDetailDto,
  type DatabaseItemSummaryDto,
  type DatabasePayloadDto,
  type DatabasePropertyDto,
  type MemberDto,
  type PageDetailDto,
  type TrashDatabaseDto
} from '../src/lib/api';
import { DatabasePage } from '../src/pages/DatabasePage';
import { PageEditorPage } from '../src/pages/PageEditorPage';
import { SettingsIntegrationsPage } from '../src/pages/SettingsIntegrationsPage';
import { TrashPage } from '../src/pages/TrashPage';
import { useWorkspaceStore } from '../src/store/useWorkspaceStore';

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

const MEMBER_SESSION: AuthSession = {
  user: {
    id: '33333333-3333-4333-8333-333333333333',
    email: 'member@teamdesk.local',
    displayName: 'Minh Anh',
    avatarUrl: null
  },
  workspace: ADMIN_SESSION.workspace,
  role: 'member'
};

const VIEWER_SESSION: AuthSession = {
  user: {
    id: '44444444-4444-4444-8444-444444444444',
    email: 'viewer@teamdesk.local',
    displayName: 'Lan Phuong',
    avatarUrl: null
  },
  workspace: ADMIN_SESSION.workspace,
  role: 'viewer'
};

const MEMBERS: MemberDto[] = [
  {
    userId: ADMIN_SESSION.user.id,
    email: ADMIN_SESSION.user.email,
    displayName: ADMIN_SESSION.user.displayName,
    avatarUrl: null,
    isActive: true,
    role: 'admin',
    joinedAt: '2026-01-01T00:00:00Z'
  },
  {
    userId: MEMBER_SESSION.user.id,
    email: MEMBER_SESSION.user.email,
    displayName: MEMBER_SESSION.user.displayName,
    avatarUrl: null,
    isActive: true,
    role: 'member',
    joinedAt: '2026-01-02T00:00:00Z'
  }
];

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false }
    }
  });
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function problemResponse(
  status: number,
  detail: string,
  errorCode = 'ERROR',
  extra?: Record<string, unknown>
): Response {
  return jsonResponse(
    {
      type: 'about:blank',
      title: 'Error',
      status,
      detail,
      errorCode,
      traceId: 'trace-p0p1',
      ...extra
    },
    status
  );
}

function renderWithProviders(
  ui: React.ReactElement,
  {
    initialEntries = ['/'],
    queryClient = makeQueryClient()
  }: { initialEntries?: string[]; queryClient?: QueryClient } = {}
) {
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
      </QueryClientProvider>
    )
  };
}

function makeDoc(text: string): TipTapDoc {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }]
  };
}

function makeItemDetail(overrides?: Partial<DatabaseItemDetailDto>): DatabaseItemDetailDto {
  return {
    id: 'it-1',
    databaseId: 'db-1',
    pageId: 'pg-it-1',
    title: 'Original Task',
    icon: null,
    isLocked: false,
    pageRowVersion: 1,
    statusKey: 'todo',
    priorityKey: 'high',
    assigneeId: null,
    assignee: null,
    dueDate: null,
    position: 'a0',
    rowVersion: 1,
    openCommentCount: 0,
    customValues: {},
    contentJson: makeDoc('Task body'),
    createdAt: '2026-11-24T08:00:00Z',
    updatedAt: '2026-11-24T08:00:00Z',
    ...overrides
  };
}

function makePageDetail(overrides?: Partial<PageDetailDto>): PageDetailDto {
  return {
    page: {
      id: 'pg-1',
      workspaceId: ADMIN_SESSION.workspace.id,
      spaceId: 'sp-1',
      parentPageId: null,
      title: 'Initial Doc Title',
      icon: 'file-text',
      position: 'a0',
      contentJson: makeDoc('Initial content'),
      plainText: 'Initial content',
      isLocked: false,
      rowVersion: 1,
      deletedAt: null,
      createdAt: '2026-11-24T08:00:00Z',
      updatedAt: '2026-11-24T08:00:00Z'
    },
    breadcrumbs: [],
    children: [],
    hostedDatabases: [],
    databaseItem: null,
    ...overrides
  };
}

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  public readonly url: string;
  public readyState = MockWebSocket.CONNECTING;
  public sentFrames: string[] = [];
  public onopen: ((ev: Event) => void) | null = null;
  public onmessage: ((ev: MessageEvent) => void) | null = null;
  public onclose: ((ev: CloseEvent) => void) | null = null;
  public onerror: ((ev: Event) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sentFrames.push(data);
  }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  emitMessage(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }

  close(code = 1000, reason = '') {
    this.readyState = MockWebSocket.CLOSED;
    const ev = Object.assign(new Event('close'), { code, reason }) as CloseEvent;
    this.onclose?.(ev);
  }
}

const scrollIntoViewMock = vi.fn();
const clipboardWriteMock = vi.fn();

beforeEach(() => {
  MockWebSocket.instances = [];
  scrollIntoViewMock.mockReset();
  clipboardWriteMock.mockReset().mockResolvedValue(undefined);

  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: scrollIntoViewMock
  });
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    value: scrollIntoViewMock
  });
  Object.defineProperty(Element.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      x: 20,
      y: 40,
      top: 40,
      left: 20,
      bottom: 80,
      right: 600,
      width: 580,
      height: 40,
      toJSON: () => ({})
    })
  });
  if (typeof Range !== 'undefined') {
    Range.prototype.getClientRects = () =>
      ({
        length: 1,
        0: { x: 20, y: 40, top: 40, left: 20, bottom: 60, right: 120, width: 100, height: 20 },
        item: () => null,
        [Symbol.iterator]: function* () {}
      }) as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () =>
      ({
        x: 20,
        y: 40,
        top: 40,
        left: 20,
        bottom: 60,
        right: 120,
        width: 100,
        height: 20,
        toJSON: () => ({})
      }) as DOMRect;
  }
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: () => document.body
  });
  Object.defineProperty(window, 'scrollBy', {
    configurable: true,
    value: vi.fn()
  });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: clipboardWriteMock }
  });

  useWorkspaceStore.setState({
    session: ADMIN_SESSION,
    authChecked: true,
    activeSpaceId: 'sp-1',
    sidePeekPageId: null,
    sidebarOpen: true,
    mobileDrawerOpen: false,
    commandPaletteOpen: false,
    wsConnected: false,
    presenceByRoom: {}
  });
  setUnauthorizedHandler(null);
  setQueryCacheClearer(null);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

// ---- Group 1: Bug #11 — Timezone-Safe UTC+7 dueDate & Custom Date Properties ----
describe('1. Bug #11: UTC+7 Timezone-Safe dueDate & Date Custom Properties', () => {
  it('handles valid, late-UTC-evening, null/empty, invalid, and leap-year boundary dates without +1 day shift', () => {
    expect(normalizeDateOnlyToIso('2026-11-25')).toBe('2026-11-25T00:00:00.000Z');
    expect(normalizeDateOnlyToIso('2028-02-29')).toBe('2028-02-29T00:00:00.000Z');
    expect(normalizeDateOnlyToIso('2027-02-29')).toBeNull();
    expect(normalizeDateOnlyToIso('2026-02-30')).toBeNull();
    expect(normalizeDateOnlyToIso('2026-13-01')).toBeNull();
    expect(normalizeDateOnlyToIso('')).toBeNull();
    expect(normalizeDateOnlyToIso('   ')).toBeNull();
    expect(normalizeDateOnlyToIso(null)).toBeNull();
    expect(normalizeDateOnlyToIso(undefined)).toBeNull();
    expect(normalizeDateOnlyToIso('not-a-date')).toBeNull();

    // Late UTC timestamp (23:59Z = next day 06:59 in UTC+7) must NEVER shift to 26/11/2026
    expect(extractDateOnlyInput('2026-11-25T23:59:59.000Z')).toBe('2026-11-25');
    expect(extractDateOnlyInput('2026-11-25T00:00:00.000Z')).toBe('2026-11-25');
    expect(extractDateOnlyInput('')).toBe('');
    expect(extractDateOnlyInput(null)).toBe('');

    expect(formatDateOnlyVi('2026-11-25T23:59:59.000Z')).toBe('25/11/2026');
    expect(formatDateOnlyVi('2026-11-25T00:00:00.000Z')).toBe('25/11/2026');
    expect(formatDateOnlyVi(null)).toBe('');
    expect(formatDateOnlyVi('bad')).toBe('');
  });

  it('sends YYYY-MM-DDT00:00:00.000Z (and null on clear) in SidePeekDrawer & DatabasePage and renders 25/11/2026 (never 26/11/2026) in KanbanBoard & DatabasePage', async () => {
    const sentPatches: Array<Record<string, unknown>> = [];
    const dateProp: DatabasePropertyDto = {
      id: 'prop-release',
      databaseId: 'db-1',
      key: 'release_date',
      name: 'Ngày phát hành',
      type: 'date',
      configJson: {},
      position: 'a5',
      isSystem: false
    };

    let itemDetail = makeItemDetail({
      dueDate: '2026-11-25T23:00:00.000Z',
      customValues: { release_date: '2026-11-25T23:30:00.000Z' }
    });

    const dbPayload: DatabasePayloadDto = {
      database: {
        id: 'db-1',
        spaceId: 'sp-1',
        hostPageId: null,
        name: 'Date TZ Board',
        icon: 'kanban',
        description: '',
        position: 'a0'
      },
      properties: [dateProp],
      views: [
        {
          id: 'v-table',
          databaseId: 'db-1',
          name: 'Bảng chi tiết',
          type: 'table',
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status', 'priority', 'due_date', 'release_date'],
          position: 'a0'
        },
        {
          id: 'v-list',
          databaseId: 'db-1',
          name: 'Danh sách',
          type: 'list',
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status', 'priority', 'due_date'],
          position: 'a1'
        }
      ],
      items: [itemDetail],
      total: 1,
      limit: 50,
      offset: 0,
      hasMore: false
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'GET') {
        return jsonResponse({ item: itemDetail });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sentPatches.push(body);
        itemDetail = {
          ...itemDetail,
          ...(body.dueDate !== undefined ? { dueDate: body.dueDate as string | null } : {}),
          ...(body.customValues
            ? {
                customValues: {
                  ...itemDetail.customValues,
                  ...(body.customValues as Record<string, string | null>)
                }
              }
            : {}),
          rowVersion: itemDetail.rowVersion + 1
        };
        return jsonResponse({ item: itemDetail });
      }
      if (url.includes('/api/v1/pages/pg-it-1/comments')) {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      if (url.includes('/api/v1/databases/db-1') && method === 'GET') {
        return jsonResponse(dbPayload);
      }
      if (url.endsWith('/api/v1/members')) {
        return jsonResponse({ items: MEMBERS });
      }
      return jsonResponse({});
    });

    // 1. SidePeekDrawer input extraction + UTC midnight ISO payload + null on clear
    const { unmount: unmountPeek } = renderWithProviders(
      <SidePeekDrawer
        databaseId="db-1"
        itemId="it-1"
        statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
        priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
        members={MEMBERS}
        properties={[dateProp]}
        canWrite={true}
        onClose={vi.fn()}
      />
    );

    const dueTrigger = await screen.findByLabelText('Hạn hoàn thành');
    const customDateTrigger = screen.getByLabelText('Ngày phát hành');
    expect(dueTrigger).toHaveTextContent('25/11/2026');
    expect(dueTrigger).toHaveAttribute('data-value', '2026-11-25');
    expect(customDateTrigger).toHaveTextContent('25/11/2026');
    expect(customDateTrigger).toHaveAttribute('data-value', '2026-11-25');

    fireEvent.click(dueTrigger);
    const dueInput = screen.getByLabelText('Chọn ngày') as HTMLInputElement;
    expect(dueInput.value).toBe('2026-11-25');
    fireEvent.change(dueInput, { target: { value: '2026-12-05' } });
    await waitFor(() => {
      expect(sentPatches).toContainEqual({
        dueDate: '2026-12-05T00:00:00.000Z',
        rowVersion: 1
      });
    });

    fireEvent.click(screen.getByLabelText('Hạn hoàn thành'));
    fireEvent.click(screen.getByRole('button', { name: 'Xóa ngày' }));
    await waitFor(() => {
      expect(sentPatches).toContainEqual({
        dueDate: null,
        rowVersion: 2
      });
    });

    fireEvent.click(screen.getByLabelText('Ngày phát hành'));
    const customDateInput = screen.getByLabelText('Chọn ngày') as HTMLInputElement;
    expect(customDateInput.value).toBe('2026-11-25');
    fireEvent.change(customDateInput, { target: { value: '2026-12-10' } });
    await waitFor(() => {
      expect(sentPatches).toContainEqual({
        customValues: { release_date: '2026-12-10T00:00:00.000Z' },
        rowVersion: 3
      });
    });
    unmountPeek();

    // 2. KanbanBoard renders 25/11/2026 cleanly (never shifted to 26/11/2026)
    const { unmount: unmountKanban } = render(
      <KanbanBoard
        items={[makeItemDetail({ dueDate: '2026-11-25T23:00:00.000Z' })]}
        statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
        priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
        canWrite={true}
        onSelectItem={vi.fn()}
        onQuickCreate={vi.fn().mockResolvedValue(undefined)}
        onMoveItem={vi.fn()}
      />
    );
    expect(screen.getByText('25/11/2026')).toBeInTheDocument();
    expect(screen.queryByText('26/11/2026')).not.toBeInTheDocument();
    unmountKanban();

    // 3. DatabasePage List view displays 25/11/2026 cleanly & Table editable date input sends UTC midnight ISO
    sentPatches.length = 0;
    itemDetail = makeItemDetail({ dueDate: '2026-11-25T23:00:00.000Z', rowVersion: 1 });
    dbPayload.items = [itemDetail];

    renderWithProviders(
      <Routes>
        <Route path="/databases/:databaseId" element={<DatabasePage />} />
      </Routes>,
      { initialEntries: ['/databases/db-1'] }
    );

    const tableDueTrigger = await screen.findByLabelText(
      'Đổi hạn hoàn thành cho Original Task'
    );
    expect(tableDueTrigger).toHaveTextContent('25/11/2026');
    expect(tableDueTrigger).toHaveAttribute('data-value', '2026-11-25');

    // Switch to List view first to verify 25/11/2026 formatting (never 26/11/2026)
    fireEvent.click(screen.getByRole('tab', { name: 'Danh sách' }));
    await waitFor(() => {
      expect(screen.getByText('25/11/2026')).toBeInTheDocument();
    });
    expect(screen.queryByText('26/11/2026')).not.toBeInTheDocument();

    // Switch back to Table view and update dueDate -> sends YYYY-MM-DDT00:00:00.000Z
    fireEvent.click(screen.getByRole('tab', { name: 'Bảng chi tiết' }));
    const tableDueTrigger2 = await screen.findByLabelText(
      'Đổi hạn hoàn thành cho Original Task'
    );
    fireEvent.click(tableDueTrigger2);
    const tableDateInput = screen.getByLabelText('Chọn ngày') as HTMLInputElement;
    expect(tableDateInput.value).toBe('2026-11-25');
    fireEvent.change(tableDateInput, { target: { value: '2026-11-28' } });
    await waitFor(() => {
      expect(sentPatches).toContainEqual({
        dueDate: '2026-11-28T00:00:00.000Z',
        rowVersion: 1
      });
    });
  });
});

// ---- Group 2: Bug #12 — SidePeek Stale Title Sync & Presence Store Integration ----
describe('2. Bug #12: SidePeekDrawer Clean Refetch Title Sync & Presence Room Integration', () => {
  it('updates title on clean refetch, protects dirty title from remote clobber, sets/clears sidePeekPageId, and renders presence avatars', async () => {
    let currentDetail = makeItemDetail({
      pageId: 'pg-peek-1',
      title: 'Initial Task Title',
      rowVersion: 1
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'GET') {
        return jsonResponse({ item: currentDetail });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        currentDetail = {
          ...currentDetail,
          ...(typeof body.title === 'string' ? { title: body.title } : {}),
          rowVersion: currentDetail.rowVersion + 1
        };
        return jsonResponse({ item: currentDetail });
      }
      if (url.includes('/api/v1/pages/pg-peek-1/comments')) {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    const { unmount } = renderWithProviders(
      <SidePeekDrawer
        databaseId="db-1"
        itemId="it-1"
        statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
        priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
        members={MEMBERS}
        properties={[]}
        canWrite={true}
        onClose={vi.fn()}
      />,
      { queryClient }
    );

    const titleInput = (await screen.findByLabelText('Tiêu đề Task')) as HTMLTextAreaElement;
    expect(titleInput.value).toBe('Initial Task Title');
    expect(useWorkspaceStore.getState().sidePeekPageId).toBe('pg-peek-1');

    // Presence update for side-peek page renders avatar in header
    act(() => {
      useWorkspaceStore
        .getState()
        .setRoomPresence('page:pg-peek-1', [{ userId: MEMBER_SESSION.user.id, displayName: 'Minh Anh' }]);
    });
    expect(screen.getByTitle('Minh Anh')).toHaveTextContent('MA');

    // Clean refetch updates title state so stale title can never overwrite remote change
    currentDetail = { ...currentDetail, title: 'Agent Updated Title v2', rowVersion: 2 };
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['database-item', 'db-1', 'it-1'] });
    });
    await waitFor(() => {
      expect(titleInput.value).toBe('Agent Updated Title v2');
    });

    // Dirty local title edit is protected from background refetch overwrite
    fireEvent.change(titleInput, { target: { value: 'Local Unsaved Draft' } });
    currentDetail = { ...currentDetail, title: 'Concurrent Remote Title v3', rowVersion: 3 };
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['database-item', 'db-1', 'it-1'] });
    });
    expect(titleInput.value).toBe('Local Unsaved Draft');

    unmount();
    expect(useWorkspaceStore.getState().sidePeekPageId).toBeNull();
  });

  it('subscribes AppShell WebSocket presence to sidePeekPageId when viewing a database route', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/workspaces')) return jsonResponse({ items: [] });
      if (url.endsWith('/api/v1/spaces')) return jsonResponse({ items: [] });
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route path="/" element={<AppShell />}>
          <Route path="databases/:databaseId" element={<div>DB View</div>} />
        </Route>
      </Routes>,
      { initialEntries: ['/databases/db-1'] }
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(MockWebSocket.instances).toHaveLength(1);
    const ws = MockWebSocket.instances[0]!;
    act(() => {
      ws.open();
    });
    expect(ws.sentFrames).toHaveLength(0);

    act(() => {
      useWorkspaceStore.getState().setSidePeekPageId('pg-peek-42');
    });
    expect(ws.sentFrames).toContain(JSON.stringify({ type: 'join_page', pageId: 'pg-peek-42' }));

    act(() => {
      useWorkspaceStore.getState().setSidePeekPageId(null);
    });
    expect(ws.sentFrames).toContain(JSON.stringify({ type: 'leave_page', pageId: 'pg-peek-42' }));
  });
});

// ---- Group 3: Bug #13 — Realtime tree:changed, 1008 Rate-Limit Backoff & online Recovery ----
describe('3. Bug #13: tree:changed Invalidation, 1008 Rate-Limit Backoff & online Recovery', () => {
  it('invalidates database, page, space-tree, spaces, all-databases, trash & search on tree:changed', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    const queryClient = makeQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    function Harness() {
      useRealtimeConnection('pg-1');
      return null;
    }

    render(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const ws = MockWebSocket.instances[0]!;
    act(() => {
      ws.open();
    });

    invalidateSpy.mockClear();
    ws.emitMessage({
      type: 'tree:changed',
      workspaceId: ADMIN_SESSION.workspace.id,
      spaceId: 'sp-9'
    });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['spaces'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['space-tree', 'sp-9'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['all-databases'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['database'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['page'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['trash'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['search'] });
  });

  it('backs off >= 2000ms exponentially on WS 1008 Rate limit exceeded (no 150ms storm, preserves session)', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    const clearSpy = vi.fn();
    setQueryCacheClearer(clearSpy);

    const queryClient = makeQueryClient();
    function Harness() {
      useRealtimeConnection(null);
      return null;
    }

    render(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(MockWebSocket.instances).toHaveLength(1);
    act(() => {
      MockWebSocket.instances[0]!.open();
    });

    // Close #1 with 1008 Rate limit exceeded -> must NOT log out or reconnect at 150ms
    act(() => {
      MockWebSocket.instances[0]!.close(1008, 'Rate limit exceeded');
    });
    expect(useWorkspaceStore.getState().session).toEqual(ADMIN_SESSION);
    expect(clearSpy).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(MockWebSocket.instances).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1849); // 1999ms total
    });
    expect(MockWebSocket.instances).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1); // 2000ms total
    });
    expect(MockWebSocket.instances).toHaveLength(2);

    // Consecutive 1008 rate limit without open doubles backoff to 4000ms
    act(() => {
      MockWebSocket.instances[1]!.close(1008, 'Rate limit exceeded');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3999);
    });
    expect(MockWebSocket.instances).toHaveLength(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(MockWebSocket.instances).toHaveLength(3);

    // Successful open resets rateLimitAttempt back to 2000ms
    act(() => {
      MockWebSocket.instances[2]!.open();
      MockWebSocket.instances[2]!.close(1008, 'Rate limit exceeded');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1999);
    });
    expect(MockWebSocket.instances).toHaveLength(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(MockWebSocket.instances).toHaveLength(4);
  });

  it('pauses after 6 transient session check failures and resumes immediately on browser online event (without duplicating open sockets)', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    let sessionHealthy = false;
    let sessionFetchCount = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/session')) {
        sessionFetchCount += 1;
        if (!sessionHealthy) {
          return problemResponse(500, 'API temporarily unavailable', 'INTERNAL_ERROR');
        }
        return jsonResponse({ authenticated: true, session: ADMIN_SESSION });
      }
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    function Harness() {
      useRealtimeConnection(null);
      return null;
    }

    render(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(MockWebSocket.instances).toHaveLength(1);
    act(() => {
      MockWebSocket.instances[0]!.open();
      MockWebSocket.instances[0]!.close(1008, 'Session rotated');
    });

    // Exhaust initial check (150ms) + 6 retries (500 + 1000 + 2000 + 4000 + 8000 + 10000 = 25,650ms)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(sessionFetchCount).toBe(7);
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(useWorkspaceStore.getState().session).toEqual(ADMIN_SESSION);

    // Remains paused until browser 'online' event fires
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(sessionFetchCount).toBe(7);

    // Network recovers -> 'online' resumes session check and reconnects WebSocket
    sessionHealthy = true;
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sessionFetchCount).toBe(8);
    expect(MockWebSocket.instances).toHaveLength(2);

    // Normal 1006 disconnect backoff is bypassed immediately on 'online'
    act(() => {
      MockWebSocket.instances[1]!.open();
      MockWebSocket.instances[1]!.close(1006, 'Abnormal closure');
    });
    expect(MockWebSocket.instances).toHaveLength(2);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(MockWebSocket.instances).toHaveLength(3);

    // 'online' while already OPEN must NOT create a duplicate socket
    act(() => {
      MockWebSocket.instances[2]!.open();
      window.dispatchEvent(new Event('online'));
    });
    expect(MockWebSocket.instances).toHaveLength(3);
  });
});

// ---- Group 4: Bug #14 — Expired API Key, Read-Only Table Formatting, Vietnamese Slugify & Trash Databases ----
describe('4. Bug #14: UI Display Parity (Expired Keys, Read-Only Table, Vietnamese Slugify & Trashed Databases)', () => {
  it('displays "Hết hạn" (not "Hoạt động") for expired API keys and preserves "Đã thu hồi" precedence', async () => {
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    const activeKeys: ApiKeyDto[] = [
      {
        id: 'key-expired',
        name: 'Expired Bot Key',
        keyPrefix: 'tdk_exp1',
        scopes: ['tasks:read'],
        lastUsedAt: null,
        expiresAt: '2020-01-01T00:00:00.000Z',
        revokedAt: null,
        createdAt: '2019-12-01T00:00:00.000Z'
      },
      {
        id: 'key-active',
        name: 'Active Future Key',
        keyPrefix: 'tdk_act1',
        scopes: ['tasks:write'],
        lastUsedAt: null,
        expiresAt: '2099-01-01T00:00:00.000Z',
        revokedAt: null,
        createdAt: '2026-01-01T00:00:00.000Z'
      }
    ];
    const revokedKey: ApiKeyDto = {
      id: 'key-revoked-expired',
      name: 'Revoked Expired Key',
      keyPrefix: 'tdk_rev1',
      scopes: ['pages:read'],
      lastUsedAt: null,
      expiresAt: '2020-01-01T00:00:00.000Z',
      revokedAt: '2025-05-01T00:00:00.000Z',
      createdAt: '2019-11-01T00:00:00.000Z'
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/integrations/api-keys')) {
        const items = url.includes('includeRevoked=true') ? [...activeKeys, revokedKey] : activeKeys;
        return jsonResponse({ items, total: items.length, hasMore: false });
      }
      if (url.endsWith('/api/v1/members')) return jsonResponse({ items: MEMBERS });
      if (url.endsWith('/api/v1/databases')) return jsonResponse({ items: [] });
      return jsonResponse({});
    });

    renderWithProviders(<SettingsIntegrationsPage />);

    const expiredRow = (await screen.findByText('Expired Bot Key')).closest('tr')!;
    expect(within(expiredRow).getByText('Hết hạn')).toBeInTheDocument();
    expect(within(expiredRow).queryByText('Hoạt động')).not.toBeInTheDocument();

    const activeRow = screen.getByText('Active Future Key').closest('tr')!;
    expect(within(activeRow).getByText('Hoạt động')).toBeInTheDocument();

    // Toggle "Hiện key đã thu hồi" -> revoked+expired key shows "Đã thu hồi"
    fireEvent.click(screen.getByLabelText('Hiện key đã thu hồi'));
    const revokedRow = (await screen.findByText('Revoked Expired Key')).closest('tr')!;
    expect(within(revokedRow).getByText('Đã thu hồi')).toBeInTheDocument();
    expect(within(revokedRow).queryByText('Hết hạn')).not.toBeInTheDocument();
  });

  it('formats person, select, multi_select, date, checkbox, and safe/unsafe url cleanly in read-only Table view', async () => {
    useWorkspaceStore.getState().setSession(VIEWER_SESSION);

    const properties: DatabasePropertyDto[] = [
      {
        id: 'p-reviewer',
        databaseId: 'db-ro',
        key: 'reviewer',
        name: 'Người duyệt',
        type: 'person',
        configJson: {},
        position: 'a1',
        isSystem: false
      },
      {
        id: 'p-cat',
        databaseId: 'db-ro',
        key: 'category',
        name: 'Phân loại',
        type: 'select',
        configJson: {
          options: [{ key: 'be_api', label: 'Backend API', color: 'purple' }]
        },
        position: 'a2',
        isSystem: false
      },
      {
        id: 'p-tags',
        databaseId: 'db-ro',
        key: 'tags',
        name: 'Nhãn',
        type: 'multi_select',
        configJson: {
          options: [
            { key: 'urgent_fix', label: 'Khẩn cấp', color: 'rose' },
            { key: 'v2_rel', label: 'Bản v2', color: 'blue' }
          ]
        },
        position: 'a3',
        isSystem: false
      },
      {
        id: 'p-date',
        databaseId: 'db-ro',
        key: 'release_date',
        name: 'Ngày phát hành',
        type: 'date',
        configJson: {},
        position: 'a4',
        isSystem: false
      },
      {
        id: 'p-check',
        databaseId: 'db-ro',
        key: 'verified',
        name: 'Đã duyệt',
        type: 'checkbox',
        configJson: {},
        position: 'a5',
        isSystem: false
      },
      {
        id: 'p-url',
        databaseId: 'db-ro',
        key: 'spec_url',
        name: 'Liên kết',
        type: 'url',
        configJson: {},
        position: 'a6',
        isSystem: false
      }
    ];

    const roItems: DatabaseItemSummaryDto[] = [
      {
        ...makeItemDetail({
          id: 'it-ro-1',
          title: 'Formatted Read-Only Task',
          dueDate: '2026-11-25T23:00:00.000Z',
          customValues: {
            reviewer: MEMBER_SESSION.user.id,
            category: 'be_api',
            tags: ['urgent_fix', 'v2_rel'],
            release_date: '2026-11-25T23:30:00.000Z',
            verified: true,
            spec_url: 'https://teamdesk.local/spec'
          }
        })
      },
      {
        ...makeItemDetail({
          id: 'it-ro-2',
          title: 'Unsafe URL & Empty Custom Row',
          dueDate: null,
          customValues: {
            reviewer: null,
            category: null,
            tags: [],
            release_date: null,
            verified: false,
            spec_url: 'javascript:alert(1)'
          }
        })
      }
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/databases/db-ro')) {
        return jsonResponse({
          database: {
            id: 'db-ro',
            spaceId: 'sp-1',
            hostPageId: null,
            name: 'Viewer Read-Only Table',
            icon: 'kanban',
            description: '',
            position: 'a0'
          },
          properties,
          views: [
            {
              id: 'v-table',
              databaseId: 'db-ro',
              name: 'Bảng chi tiết',
              type: 'table',
              filtersJson: [],
              sortsJson: [],
              visiblePropertyKeys: [],
              position: 'a0'
            }
          ],
          items: roItems,
          total: 2,
          limit: 50,
          offset: 0,
          hasMore: false
        });
      }
      if (url.endsWith('/api/v1/members')) return jsonResponse({ items: MEMBERS });
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route path="/databases/:databaseId" element={<DatabasePage />} />
      </Routes>,
      { initialEntries: ['/databases/db-ro'] }
    );

    await screen.findByRole('table');
    const row1 = (await screen.findByText('Formatted Read-Only Task')).closest('tr')!;
    // Person displays displayName (never raw UUID)
    expect(within(row1).getByText('Minh Anh')).toBeInTheDocument();
    expect(within(row1).queryByText(MEMBER_SESSION.user.id)).not.toBeInTheDocument();
    // Select & multi_select display option labels (never raw keys)
    expect(within(row1).getByText('Backend API')).toBeInTheDocument();
    expect(within(row1).queryByText('be_api')).not.toBeInTheDocument();
    expect(within(row1).getByText('Khẩn cấp')).toBeInTheDocument();
    expect(within(row1).getByText('Bản v2')).toBeInTheDocument();
    // Date displays dd/mm/yyyy (never raw ISO string or +1 day)
    expect(within(row1).getAllByText('25/11/2026')).toHaveLength(2);
    expect(within(row1).queryByText(/2026-11-25T/)).not.toBeInTheDocument();
    // Checkbox & safe URL link
    expect(within(row1).getByText('Có')).toBeInTheDocument();
    const safeLink = within(row1).getByRole('link', { name: 'https://teamdesk.local/spec' });
    expect(safeLink).toHaveAttribute('href', 'https://teamdesk.local/spec');

    // Second row: unsafe javascript: URL must NOT render an <a> link; empty values render cleanly
    const row2 = screen.getByText('Unsafe URL & Empty Custom Row').closest('tr')!;
    expect(within(row2).getByText('Không')).toBeInTheDocument();
    expect(within(row2).queryByRole('link')).not.toBeInTheDocument();
  });

  it('slugifies Vietnamese "Độ ưu tiên", deduplicates "Độ, Đỏ, Độ" option keys, and sanitizes numeric/symbol property keys', async () => {
    const createdBodies: Array<{
      name: string;
      key: string;
      type: string;
      configJson?: { options?: Array<{ key: string; label: string; color: string }> };
    }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/v1/databases/db-slug/properties') && method === 'POST') {
        const body = JSON.parse(String(init?.body));
        createdBodies.push(body);
        return jsonResponse(
          {
            property: {
              id: `prop-${createdBodies.length}`,
              databaseId: 'db-slug',
              ...body,
              position: `a${createdBodies.length}`,
              isSystem: false
            }
          },
          201
        );
      }
      if (url.includes('/api/v1/databases/db-slug') && method === 'GET') {
        return jsonResponse({
          database: {
            id: 'db-slug',
            spaceId: 'sp-1',
            hostPageId: null,
            name: 'Slugify DB',
            icon: 'kanban',
            description: '',
            position: 'a0'
          },
          properties: [],
          views: [
            {
              id: 'v-1',
              databaseId: 'db-slug',
              name: 'Board',
              type: 'board',
              filtersJson: [],
              sortsJson: [],
              visiblePropertyKeys: [],
              position: 'a0'
            }
          ],
          items: [],
          total: 0,
          limit: 50,
          offset: 0,
          hasMore: false
        });
      }
      if (url.endsWith('/api/v1/members')) return jsonResponse({ items: MEMBERS });
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route path="/databases/:databaseId" element={<DatabasePage />} />
      </Routes>,
      { initialEntries: ['/databases/db-slug'] }
    );

    await screen.findByRole('heading', { name: 'Slugify DB' });
    fireEvent.click(screen.getByRole('button', { name: 'Quản lý thuộc tính' }));
    const dialog = screen.getByRole('dialog', { name: 'Quản lý thuộc tính' });

    // 1. Vietnamese Đ/đ name + colliding Vietnamese options "Độ, Đỏ, Độ"
    fireEvent.change(within(dialog).getByLabelText('Tên thuộc tính'), {
      target: { value: 'Độ ưu tiên' }
    });
    fireEvent.change(within(dialog).getByLabelText('Loại thuộc tính'), {
      target: { value: 'select' }
    });
    fireEvent.change(within(dialog).getByLabelText('Danh sách tùy chọn (phân tách dấu phẩy)'), {
      target: { value: 'Độ, Đỏ, Độ' }
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm thuộc tính' }));

    await waitFor(() => {
      expect(createdBodies).toHaveLength(1);
    });
    expect(createdBodies[0]!.key).toBe('do_uu_tien');
    const optionKeys = (createdBodies[0]!.configJson?.options ?? []).map((o) => o.key);
    expect(optionKeys).toEqual(['do', 'do_2', 'do_3']);
    expect(new Set(optionKeys).size).toBe(3);

    // 2. Numeric prefix gets 'prop_' prefix to satisfy /^[a-z][a-z0-9_]*$/
    fireEvent.change(within(dialog).getByLabelText('Loại thuộc tính'), { target: { value: 'text' } });
    fireEvent.change(within(dialog).getByLabelText('Tên thuộc tính'), {
      target: { value: '123 Đánh giá' }
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm thuộc tính' }));

    await waitFor(() => {
      expect(createdBodies).toHaveLength(2);
    });
    expect(createdBodies[1]!.key).toBe('prop_123_danh_gia');

    // 3. Symbol-only name falls back to 'custom_field'
    fireEvent.change(within(dialog).getByLabelText('Tên thuộc tính'), {
      target: { value: '!!!' }
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm thuộc tính' }));

    await waitFor(() => {
      expect(createdBodies).toHaveLength(3);
    });
    expect(createdBodies[2]!.key).toBe('custom_field');
  });

  it('renders trashed databases in TrashPage with RBAC, restore action, and permanent delete confirmation modal', async () => {
    const trashedDatabases: TrashDatabaseDto[] = [
      {
        id: 'db-trash-1',
        spaceId: 'sp-1',
        hostPageId: null,
        name: 'Archived Q3 Board',
        icon: 'kanban',
        description: 'Old sprint',
        deletedAt: '2026-11-24T08:00:00Z',
        updatedAt: '2026-11-24T08:00:00Z'
      }
    ];
    let currentDbs = [...trashedDatabases];
    let permanentDeleteCalls = 0;

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/trash') && method === 'GET') {
        return jsonResponse({ items: [], databases: currentDbs });
      }
      if (url.endsWith('/api/v1/databases/db-trash-1/restore') && method === 'POST') {
        currentDbs = [];
        return jsonResponse({
          database: {
            id: 'db-trash-1',
            spaceId: 'sp-1',
            hostPageId: null,
            name: 'Archived Q3 Board',
            icon: 'kanban',
            position: 'a0'
          },
          restoredItemCount: 3
        });
      }
      if (url.endsWith('/api/v1/databases/db-trash-1/permanent') && method === 'DELETE') {
        permanentDeleteCalls += 1;
        currentDbs = [];
        return jsonResponse({ ok: true, id: 'db-trash-1' });
      }
      return jsonResponse({});
    });

    // 1. Viewer sees trashed database (not empty state) with zero mutation buttons
    useWorkspaceStore.getState().setSession(VIEWER_SESSION);
    const { unmount } = renderWithProviders(<TrashPage />);
    await screen.findByText('Archived Q3 Board');
    expect(screen.queryByText('Thùng rác đang trống.')).not.toBeInTheDocument();
    expect(screen.getByText('Bảng công việc (1)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Khôi phục' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Xóa vĩnh viễn' })).not.toBeInTheDocument();
    unmount();

    // 2. Admin sees restore + permanent delete modal (cancel path does NOT delete) + restore succeeds
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);
    const queryClient = makeQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const { unmount: unmountAdmin } = renderWithProviders(<TrashPage />, { queryClient });

    await screen.findByText('Archived Q3 Board');
    expect(screen.getByRole('button', { name: 'Dọn sạch thùng rác' })).toBeInTheDocument();

    // Cancel permanent delete
    fireEvent.click(screen.getByRole('button', { name: 'Xóa vĩnh viễn' }));
    const permDialog = screen.getByRole('dialog', { name: 'Xác nhận xóa vĩnh viễn' });
    expect(permDialog).toHaveTextContent('Archived Q3 Board');
    fireEvent.click(within(permDialog).getByRole('button', { name: 'Hủy' }));
    expect(screen.queryByRole('dialog', { name: 'Xác nhận xóa vĩnh viễn' })).not.toBeInTheDocument();
    expect(permanentDeleteCalls).toBe(0);

    // Restore database
    fireEvent.click(screen.getByRole('button', { name: 'Khôi phục' }));
    await waitFor(() => {
      expect(screen.getByText('Thùng rác đang trống.')).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/databases/db-trash-1/restore'),
      expect.objectContaining({ method: 'POST' })
    );
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['all-databases'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['space-tree'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['database'] });
    unmountAdmin();

    // 3. Confirm permanent delete calls DELETE /api/v1/databases/:id/permanent
    currentDbs = [...trashedDatabases];
    renderWithProviders(<TrashPage />);
    await screen.findByText('Archived Q3 Board');
    fireEvent.click(screen.getByRole('button', { name: 'Xóa vĩnh viễn' }));
    const permDialog2 = screen.getByRole('dialog', { name: 'Xác nhận xóa vĩnh viễn' });
    fireEvent.click(within(permDialog2).getByRole('button', { name: 'Xóa vĩnh viễn' }));
    await waitFor(() => {
      expect(permanentDeleteCalls).toBe(1);
    });
  });
});

// ---- Group 5: P1 UX & Accessibility ----
describe('5. P1 UX & Accessibility: Save Retry, Title MaxLength, beforeunload, Member/Password Flows, Focus Trap & Kanban Keyboard Target', () => {
  it('PageEditorPage enforces maxLength={200}, retries failed saves via "Thử lưu lại", and guards beforeunload only when dirty', async () => {
    let shouldFailPatch = true;
    const patchCalls: Array<{ title?: string; rowVersion?: number; keepalive?: boolean }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'GET') {
        return jsonResponse(makePageDetail());
      }
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as { title?: string; rowVersion?: number };
        patchCalls.push({ ...body, keepalive: Boolean(init?.keepalive) });
        if (shouldFailPatch) {
          return problemResponse(500, 'Lỗi máy chủ khi lưu trang.', 'INTERNAL_ERROR');
        }
        return jsonResponse({
          page: {
            ...makePageDetail().page,
            title: body.title ?? 'Initial Doc Title',
            rowVersion: (body.rowVersion ?? 1) + 1
          }
        });
      }
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route path="/pages/:pageId" element={<PageEditorPage />} />
      </Routes>,
      { initialEntries: ['/pages/pg-1'] }
    );

    const titleInput = (await screen.findByLabelText('Tiêu đề trang')) as HTMLTextAreaElement;
    expect(titleInput).toHaveAttribute('maxlength', '200');

    // Clean state: beforeunload is NOT prevented
    const cleanUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);

    // Edit title -> debounced save fails with 500 -> "Thử lưu lại" button appears
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.change(titleInput, { target: { value: 'Retryable Page Title' } });
    await act(async () => {
      vi.advanceTimersByTime(650);
    });
    vi.useRealTimers();

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Lỗi máy chủ khi lưu trang.');
    });
    const retryBtn = screen.getByRole('button', { name: 'Thử lưu lại' });
    expect(retryBtn).toBeInTheDocument();

    // Retry succeeds -> clears alert, bumps version, marks saved
    shouldFailPatch = false;
    fireEvent.click(retryBtn);
    await waitFor(() => {
      expect(screen.getByText('Đã lưu')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn trang' }));
    expect(screen.getByText('Phiên bản v2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn trang' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(patchCalls[1]).toMatchObject({ title: 'Retryable Page Title', rowVersion: 1 });

    // Clean again after successful retry -> beforeunload is NOT prevented
    const postSaveUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(postSaveUnload);
    expect(postSaveUnload.defaultPrevented).toBe(false);

    // Dirty edit before debounce -> beforeunload IS prevented and flushes with keepalive: true
    fireEvent.change(titleInput, { target: { value: 'Dirty Unload Title' } });
    const dirtyUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);

    await waitFor(() => {
      expect(patchCalls.some((c) => c.title === 'Dirty Unload Title' && c.keepalive === true && c.rowVersion === 2)).toBe(true);
    });
  });

  it('SidePeekDrawer enforces maxLength={200}, retries failed property saves via "Thử lưu lại", guards beforeunload when dirty, and isolates Escape in delete modal', async () => {
    let shouldFailPatch = true;
    const patchCalls: Array<Record<string, unknown> & { __keepalive?: boolean }> = [];
    let currentDetail = makeItemDetail({ rowVersion: 1 });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'GET') {
        return jsonResponse({ item: currentDetail });
      }
      if (url.includes('/api/v1/pages/pg-it-1/comments')) {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        patchCalls.push({ ...body, __keepalive: Boolean(init?.keepalive) });
        if (shouldFailPatch) {
          return problemResponse(500, 'Lỗi mạng khi cập nhật task.', 'INTERNAL_ERROR');
        }
        currentDetail = {
          ...currentDetail,
          ...(typeof body.statusKey === 'string' ? { statusKey: body.statusKey } : {}),
          ...(typeof body.title === 'string' ? { title: body.title } : {}),
          rowVersion: (body.rowVersion as number) + 1
        };
        return jsonResponse({ item: currentDetail });
      }
      return jsonResponse({});
    });

    const onClose = vi.fn();
    renderWithProviders(
      <SidePeekDrawer
        databaseId="db-1"
        itemId="it-1"
        statusOptions={[
          { key: 'todo', label: 'Todo', color: 'blue' },
          { key: 'done', label: 'Done', color: 'emerald' }
        ]}
        priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
        members={MEMBERS}
        properties={[]}
        canWrite={true}
        onClose={onClose}
      />
    );

    const titleInput = (await screen.findByLabelText('Tiêu đề Task')) as HTMLTextAreaElement;
    expect(titleInput).toHaveAttribute('maxlength', '200');

    // Clean state: beforeunload is NOT prevented
    const cleanUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);

    // Direct property patch fails with 500 -> shows "Thử lưu lại" (and NOT "Tải bản mới nhất")
    fireEvent.click(screen.getByLabelText('Trạng thái'));
    fireEvent.click(screen.getByRole('option', { name: 'Done' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Lỗi mạng khi cập nhật task.');
    });
    expect(screen.getByRole('button', { name: 'Thử lưu lại' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tải bản mới nhất' })).not.toBeInTheDocument();

    // Retry succeeds -> clears alert & shows "Đã lưu"
    shouldFailPatch = false;
    fireEvent.click(screen.getByRole('button', { name: 'Thử lưu lại' }));
    await waitFor(() => {
      expect(screen.getByText('Đã lưu')).toBeInTheDocument();
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(patchCalls[1]).toMatchObject({ statusKey: 'done', rowVersion: 1 });

    // Escape while confirm delete modal is open closes ONLY the confirm modal, not the SidePeekDrawer
    fireEvent.click(screen.getByLabelText('Xóa task vào thùng rác'));
    expect(screen.getByRole('dialog', { name: 'Xác nhận xóa công việc' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Xác nhận xóa công việc' })).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    // Dirty title edit -> beforeunload IS prevented and flushes with keepalive: true
    fireEvent.change(titleInput, { target: { value: 'Dirty SidePeek Unload' } });
    const dirtyUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);

    await waitFor(() => {
      expect(
        patchCalls.some(
          (c) => c.title === 'Dirty SidePeek Unload' && c.__keepalive === true && c.rowVersion === 2
        )
      ).toBe(true);
    });
  });

  it('SettingsIntegrationsPage supports adding existing member without password, validates inputs, and executes Admin "Đặt lại mật khẩu" flow (gated from non-admin)', async () => {
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    const createMemberBodies: Array<Record<string, unknown>> = [];
    const resetPasswordCalls: Array<{ url: string; body: Record<string, unknown> }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/members') && method === 'GET') {
        return jsonResponse({ items: MEMBERS, total: MEMBERS.length, hasMore: false });
      }
      if (url.endsWith('/api/v1/members') && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        createMemberBodies.push(body);
        return jsonResponse(
          {
            member: {
              userId: '55555555-5555-4555-8555-555555555555',
              email: body.email,
              displayName: body.displayName || 'Existing User',
              avatarUrl: null,
              isActive: true,
              role: body.role || 'member',
              joinedAt: '2026-11-25T00:00:00Z'
            },
            existingUserAdded: !body.password
          },
          201
        );
      }
      if (url.includes('/reset-password') && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        resetPasswordCalls.push({ url, body });
        return jsonResponse({ ok: true, userId: MEMBER_SESSION.user.id });
      }
      if (url.includes('/api/v1/integrations/api-keys')) {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      if (url.endsWith('/api/v1/databases')) {
        return jsonResponse({ items: [] });
      }
      return jsonResponse({});
    });

    const { unmount } = renderWithProviders(<SettingsIntegrationsPage />);
    await screen.findByText('Minh Anh');

    // 1. Add existing member with optional password & displayName omitted
    const emailInput = screen.getByLabelText('Email thành viên mới');
    const passwordInput = screen.getByLabelText('Mật khẩu thành viên mới');
    const addForm = emailInput.closest('form')!;
    fireEvent.change(emailInput, { target: { value: 'existing@teamdesk.local' } });
    fireEvent.submit(addForm);

    await waitFor(() => {
      expect(
        screen.getByText('Đã thêm tài khoản hiện có (existing@teamdesk.local) vào Workspace.')
      ).toBeInTheDocument();
    });
    expect(createMemberBodies).toEqual([{ email: 'existing@teamdesk.local', role: 'member' }]);

    // 2. Short password (< 8 chars) is rejected client-side without calling POST
    fireEvent.change(emailInput, { target: { value: 'newuser@teamdesk.local' } });
    fireEvent.change(passwordInput, { target: { value: '1234567' } });
    fireEvent.submit(addForm);
    expect(screen.getByRole('alert')).toHaveTextContent('Mật khẩu phải có ít nhất 8 ký tự.');
    expect(createMemberBodies).toHaveLength(1);

    // 3. Admin "Đặt lại mật khẩu" modal validation & successful submission
    fireEvent.click(screen.getByLabelText('Đặt lại mật khẩu cho Minh Anh'));
    const resetDialog = screen.getByRole('dialog', { name: 'Đặt lại mật khẩu thành viên' });
    const resetForm = within(resetDialog).getByRole('button', { name: 'Xác nhận đặt lại' }).closest('form')!;
    const newPassField = within(resetDialog).getByLabelText('Mật khẩu mới');
    const confirmPassField = within(resetDialog).getByLabelText('Xác nhận mật khẩu mới');

    // Short password rejected
    fireEvent.change(newPassField, { target: { value: 'short77' } });
    fireEvent.change(confirmPassField, { target: { value: 'short77' } });
    fireEvent.submit(resetForm);
    expect(within(resetDialog).getByRole('alert')).toHaveTextContent(
      'Mật khẩu mới phải có ít nhất 8 ký tự.'
    );
    expect(resetPasswordCalls).toHaveLength(0);

    // Mismatch rejected
    fireEvent.change(newPassField, { target: { value: 'ValidPass@2026' } });
    fireEvent.change(confirmPassField, { target: { value: 'Different@2026' } });
    fireEvent.submit(resetForm);
    expect(within(resetDialog).getByRole('alert')).toHaveTextContent(
      'Mật khẩu xác nhận không khớp.'
    );
    expect(resetPasswordCalls).toHaveLength(0);

    // Valid match submits POST /api/v1/members/:userId/reset-password
    fireEvent.change(confirmPassField, { target: { value: 'ValidPass@2026' } });
    fireEvent.submit(resetForm);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Đặt lại mật khẩu thành viên' })).not.toBeInTheDocument();
      expect(screen.getByText('Đã đặt lại mật khẩu cho Minh Anh.')).toBeInTheDocument();
    });
    expect(resetPasswordCalls).toEqual([
      {
        url: expect.stringContaining(`/api/v1/members/${MEMBER_SESSION.user.id}/reset-password`),
        body: { newPassword: 'ValidPass@2026' }
      }
    ]);

    // Escape closes reset password modal
    fireEvent.click(screen.getByLabelText('Đặt lại mật khẩu cho Minh Anh'));
    expect(screen.getByRole('dialog', { name: 'Đặt lại mật khẩu thành viên' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Đặt lại mật khẩu thành viên' })).not.toBeInTheDocument();
    unmount();

    // 4. RBAC: Non-admin Member cannot see "Đặt lại mật khẩu" or Add Member form
    useWorkspaceStore.getState().setSession(MEMBER_SESSION);
    renderWithProviders(<SettingsIntegrationsPage />);
    await screen.findByText('Minh Anh');
    expect(screen.queryByLabelText('Đặt lại mật khẩu cho Minh Anh')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Email thành viên mới')).not.toBeInTheDocument();
  });

  it('traps Tab/Shift+Tab focus and closes on Escape for CommandPalette and AppShell Mobile Drawer (with focus restore)', async () => {
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/search')) {
        return jsonResponse({
          query: '',
          items: [
            {
              kind: 'page',
              pageId: 'pg-1',
              spaceId: 'sp-1',
              itemId: null,
              databaseId: null,
              statusKey: null,
              title: 'Alpha Doc',
              icon: null,
              snippet: 'Alpha snippet',
              updatedAt: '2026-11-24T08:00:00Z'
            },
            {
              kind: 'page',
              pageId: 'pg-2',
              spaceId: 'sp-1',
              itemId: null,
              databaseId: null,
              statusKey: null,
              title: 'Beta Doc',
              icon: null,
              snippet: 'Beta snippet',
              updatedAt: '2026-11-24T08:01:00Z'
            }
          ]
        });
      }
      if (url.endsWith('/api/v1/auth/workspaces')) return jsonResponse({ items: [] });
      if (url.endsWith('/api/v1/spaces')) return jsonResponse({ items: [] });
      return jsonResponse({});
    });

    // Part A: CommandPalette focus trap & Escape close
    useWorkspaceStore.getState().setCommandPaletteOpen(true);
    const { unmount: unmountPalette } = renderWithProviders(<CommandPalette />);

    const paletteDialog = screen.getByRole('dialog', { name: 'Tìm kiếm nhanh tài liệu và task' });
    await within(paletteDialog).findByText('Beta Doc');

    const searchInput = within(paletteDialog).getByPlaceholderText(/Tìm tài liệu/i);
    const lastHitBtn = within(paletteDialog).getByText('Beta Doc').closest('button')!;

    // Shift+Tab on first focusable wraps to last focusable inside CommandPalette
    searchInput.focus();
    expect(document.activeElement).toBe(searchInput);
    fireEvent.keyDown(searchInput, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(lastHitBtn);

    // Tab on last focusable wraps back to first focusable inside CommandPalette
    fireEvent.keyDown(lastHitBtn, { key: 'Tab' });
    expect(document.activeElement).toBe(searchInput);

    // Escape closes CommandPalette
    fireEvent.keyDown(searchInput, { key: 'Escape' });
    expect(
      screen.queryByRole('dialog', { name: 'Tìm kiếm nhanh tài liệu và task' })
    ).not.toBeInTheDocument();
    expect(useWorkspaceStore.getState().commandPaletteOpen).toBe(false);
    unmountPalette();

    // Part B: AppShell Mobile Drawer focus trap, Escape close & focus restore
    renderWithProviders(
      <Routes>
        <Route path="/" element={<AppShell />}>
          <Route index element={<div>Home</div>} />
        </Route>
      </Routes>,
      { initialEntries: ['/'] }
    );

    const openMenuBtn = screen.getByLabelText('Mở menu điều hướng');
    openMenuBtn.focus();
    expect(document.activeElement).toBe(openMenuBtn);

    fireEvent.click(openMenuBtn);
    const drawerDialog = screen.getByRole('dialog', { name: 'Menu điều hướng' });
    expect(drawerDialog).toBeInTheDocument();

    const firstDrawerLink = within(drawerDialog).getByRole('link', { name: /TeamDesk HQ/i });
    const lastDrawerBtn = within(drawerDialog).getByLabelText('Đăng xuất');
    expect(document.activeElement).toBe(firstDrawerLink);

    // Shift+Tab on first element wraps to last (Đăng xuất)
    fireEvent.keyDown(firstDrawerLink, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(lastDrawerBtn);

    // Tab on last element wraps back to first
    fireEvent.keyDown(lastDrawerBtn, { key: 'Tab' });
    expect(document.activeElement).toBe(firstDrawerLink);

    // Escape closes mobile drawer and restores focus to trigger button
    fireEvent.keyDown(firstDrawerLink, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Menu điều hướng' })).not.toBeInTheDocument();
    expect(useWorkspaceStore.getState().mobileDrawerOpen).toBe(false);
    expect(document.activeElement).toBe(openMenuBtn);
  });

  it('KanbanBoard exposes keyboard-focusable empty column drop targets and routes empty:<statusKey> collisions', () => {
    const statusOptions = [
      { key: 'todo', label: 'Todo', color: 'blue' as const },
      { key: 'done', label: 'Done', color: 'emerald' as const }
    ];
    const priorityOptions = [{ key: 'high', label: 'High', color: 'amber' as const }];
    const items = [makeItemDetail({ id: 't-1', statusKey: 'todo', title: 'Todo Card' })];

    const { rerender } = render(
      <KanbanBoard
        items={items}
        statusOptions={statusOptions}
        priorityOptions={priorityOptions}
        canWrite={true}
        dndDisabled={false}
        onSelectItem={vi.fn()}
        onQuickCreate={vi.fn().mockResolvedValue(undefined)}
        onMoveItem={vi.fn()}
      />
    );

    // Empty "Done" column has keyboard-focusable drop target; non-empty "Todo" column does not
    const emptyDoneRegion = screen.getByRole('region', { name: 'Vùng thả trống cột Done' });
    expect(emptyDoneRegion).toHaveAttribute('tabindex', '0');
    expect(screen.queryByRole('region', { name: 'Vùng thả trống cột Todo' })).not.toBeInTheDocument();

    // Opening quick-create form temporarily hides empty target; Escape restores it
    fireEvent.click(screen.getByLabelText('Thêm task vào cột Done'));
    expect(screen.queryByRole('region', { name: 'Vùng thả trống cột Done' })).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByPlaceholderText('Nhập tiêu đề task...'), { key: 'Escape' });
    expect(screen.getByRole('region', { name: 'Vùng thả trống cột Done' })).toHaveAttribute(
      'tabindex',
      '0'
    );

    // Disabled when Viewer (!canWrite) or when dndDisabled is true
    rerender(
      <KanbanBoard
        items={items}
        statusOptions={statusOptions}
        priorityOptions={priorityOptions}
        canWrite={false}
        dndDisabled={false}
        onSelectItem={vi.fn()}
        onQuickCreate={vi.fn().mockResolvedValue(undefined)}
        onMoveItem={vi.fn()}
      />
    );
    expect(screen.getByRole('region', { name: 'Vùng thả trống cột Done' })).not.toHaveAttribute(
      'tabindex'
    );

    rerender(
      <KanbanBoard
        items={items}
        statusOptions={statusOptions}
        priorityOptions={priorityOptions}
        canWrite={true}
        dndDisabled={true}
        onSelectItem={vi.fn()}
        onQuickCreate={vi.fn().mockResolvedValue(undefined)}
        onMoveItem={vi.fn()}
      />
    );
    expect(screen.getByRole('region', { name: 'Vùng thả trống cột Done' })).not.toHaveAttribute(
      'tabindex'
    );

    // Collision detection handles empty:<statusKey> for both pointer & keyboard (null pointerCoordinates) drops
    const detect = createKanbanCollisionDetection(new Map([['t-1', 'todo']]));
    const makeContainer = (id: string) => ({ id }) as never;
    const droppableRects = new Map([
      ['col:todo', { top: 0, left: 0, bottom: 500, right: 288, width: 288, height: 500 }],
      ['t-1', { top: 48, left: 10, bottom: 132, right: 278, width: 268, height: 84 }],
      ['col:done', { top: 0, left: 304, bottom: 500, right: 592, width: 288, height: 500 }],
      ['empty:done', { top: 48, left: 314, bottom: 200, right: 582, width: 268, height: 152 }]
    ]);
    const droppableContainers = [
      makeContainer('col:todo'),
      makeContainer('t-1'),
      makeContainer('empty:done'),
      makeContainer('col:done')
    ];

    const pointerHit = detect({
      active: makeContainer('t-1'),
      collisionRect: { top: 48, left: 180, bottom: 132, right: 448, width: 268, height: 84 },
      droppableRects,
      droppableContainers,
      pointerCoordinates: { x: 400, y: 100 }
    });
    expect(pointerHit.map((c) => c.id)).toEqual(['empty:done']);

    const keyboardHit = detect({
      active: makeContainer('t-1'),
      collisionRect: { top: 48, left: 314, bottom: 200, right: 582, width: 268, height: 152 },
      droppableRects,
      droppableContainers,
      pointerCoordinates: null
    });
    expect(keyboardHit[0]?.id).toBe('empty:done');
  });

  it('Red-Team Blocker #5: wrong current password on PATCH /api/v1/auth/password (401 INVALID_CREDENTIALS) does NOT log out user while SESSION_REVOKED does', async () => {
    const unauthorizedSpy = vi.fn();
    setUnauthorizedHandler(unauthorizedSpy);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse(
          {
            type: 'about:blank',
            title: 'Invalid Credentials',
            status: 401,
            detail: 'Current password is incorrect.',
            errorCode: 'INVALID_CREDENTIALS',
            traceId: 'trace-pw-wrong'
          },
          401
        )
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            type: 'about:blank',
            title: 'Session Revoked',
            status: 401,
            detail: 'Your session has been revoked.',
            errorCode: 'SESSION_REVOKED',
            traceId: 'trace-pw-revoked'
          },
          401
        )
      );

    await expect(
      api.changePassword({ currentPassword: 'WrongPassword', newPassword: 'NewPassword@123' })
    ).rejects.toMatchObject({ status: 401, errorCode: 'INVALID_CREDENTIALS' });

    // Session MUST remain intact and unauthorized handler MUST NOT fire
    expect(unauthorizedSpy).not.toHaveBeenCalled();
    expect(useWorkspaceStore.getState().session?.user.id).toBe(ADMIN_SESSION.user.id);

    // Genuine 401 SESSION_REVOKED on the same endpoint MUST still trigger unauthorized handler
    await expect(
      api.changePassword({ currentPassword: 'ValidPassword', newPassword: 'NewPassword@123' })
    ).rejects.toMatchObject({ status: 401, errorCode: 'SESSION_REVOKED' });

    expect(unauthorizedSpy).toHaveBeenCalledTimes(1);
    setUnauthorizedHandler(null);
  });
});
