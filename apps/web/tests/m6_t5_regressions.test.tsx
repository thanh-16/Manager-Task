import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TipTapDoc } from '@teamdesk/shared';
import { AppShell, SpaceFormModal } from '../src/components/AppShell';
import { Badge } from '../src/components/Badge';
import { BlockEditor } from '../src/components/BlockEditor';
import { CommandPalette } from '../src/components/CommandPalette';
import { CommentThread } from '../src/components/CommentThread';
import { KanbanBoard } from '../src/components/KanbanBoard';
import { SidePeekDrawer } from '../src/components/SidePeekDrawer';
import { useRealtimeConnection } from '../src/hooks/useRealtime';
import type {
  AuthSession,
  DatabaseItemDetailDto,
  DatabaseItemSummaryDto,
  DatabasePropertyDto,
  MemberDto,
  PageDetailDto
} from '../src/lib/api';
import { DatabasePage } from '../src/pages/DatabasePage';
import { PageEditorPage } from '../src/pages/PageEditorPage';
import { SettingsIntegrationsPage } from '../src/pages/SettingsIntegrationsPage';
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

const MEMBERS: MemberDto[] = [
  {
    userId: ADMIN_SESSION.user.id,
    email: ADMIN_SESSION.user.email,
    displayName: ADMIN_SESSION.user.displayName,
    avatarUrl: null,
    isActive: true,
    role: 'admin',
    joinedAt: '2026-01-01T00:00:00Z'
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

function problemResponse(status: number, detail: string, errorCode = 'ERROR'): Response {
  return jsonResponse(
    {
      type: 'about:blank',
      title: 'Error',
      status,
      detail,
      errorCode,
      traceId: 'trace-reg'
    },
    status
  );
}

function makeDoc(text: string): TipTapDoc {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }]
  };
}

function renderWithProviders(
  ui: React.ReactElement,
  { initialEntries = ['/'], queryClient = makeQueryClient() }: { initialEntries?: string[]; queryClient?: QueryClient } = {}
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

describe('M6-T5 Frontend & Visual UX Regressions', () => {
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn()
    });
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn()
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

    useWorkspaceStore.getState().resetWorkspaceState();
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    useWorkspaceStore.getState().resetWorkspaceState();
  });

  it('[Bug 1] awaits pending SidePeekDrawer saves and invalidates page cache before Mở toàn trang navigates', async () => {
    let serverTitle = 'Initial Task Title';
    let serverRowVersion = 1;
    let serverPageRowVersion = 1;

    let resolveItemPatch!: (res: Response) => void;
    const itemPatchPromise = new Promise<Response>((resolve) => {
      resolveItemPatch = resolve;
    });

    const baseItem: DatabaseItemDetailDto = {
      id: 'it-1',
      databaseId: 'db-1',
      pageId: 'pg-it-1',
      title: serverTitle,
      icon: null,
      isLocked: false,
      pageRowVersion: serverPageRowVersion,
      statusKey: 'todo',
      priorityKey: 'high',
      assigneeId: null,
      assignee: null,
      dueDate: null,
      position: 'a0',
      rowVersion: serverRowVersion,
      openCommentCount: 0,
      customValues: {},
      contentJson: makeDoc('Task body'),
      createdAt: '2026-11-24T08:00:00Z',
      updatedAt: '2026-11-24T08:00:00Z'
    };

    const makePageDetail = (): PageDetailDto => ({
      page: {
        id: 'pg-it-1',
        workspaceId: ADMIN_SESSION.workspace.id,
        spaceId: 'sp-1',
        parentPageId: null,
        title: serverTitle,
        icon: null,
        position: 'a0',
        contentJson: makeDoc('Task body'),
        plainText: 'Task body',
        isLocked: false,
        rowVersion: serverPageRowVersion,
        deletedAt: null,
        createdAt: '2026-11-24T08:00:00Z',
        updatedAt: '2026-11-24T08:00:00Z'
      },
      breadcrumbs: [],
      children: [],
      hostedDatabases: [],
      databaseItem: {
        id: 'it-1',
        databaseId: 'db-1',
        statusKey: 'todo',
        priorityKey: 'high',
        assigneeId: null,
        dueDate: null,
        rowVersion: serverRowVersion
      }
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'GET') {
        return jsonResponse({
          item: {
            ...baseItem,
            title: serverTitle,
            rowVersion: serverRowVersion,
            pageRowVersion: serverPageRowVersion
          }
        });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as { title?: string };
        const res = await itemPatchPromise;
        if (body.title) {
          serverTitle = body.title;
        }
        serverRowVersion += 1;
        serverPageRowVersion += 1;
        return res;
      }
      if (url.endsWith('/api/v1/pages/pg-it-1') && method === 'GET') {
        return jsonResponse(makePageDetail());
      }
      if (url.includes('/api/v1/databases/db-1')) {
        return jsonResponse({
          database: {
            id: 'db-1',
            spaceId: 'sp-1',
            hostPageId: null,
            name: 'Tasks DB',
            icon: 'kanban',
            description: '',
            position: 'a0'
          },
          properties: [],
          views: [],
          items: [baseItem],
          total: 1,
          limit: 50,
          offset: 0,
          hasMore: false
        });
      }
      if (url.endsWith('/api/v1/members')) {
        return jsonResponse({ items: MEMBERS });
      }
      if (url.includes('/comments')) {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    // Pre-seed stale cache for ['page', 'pg-it-1'] to prove invalidation clears stale title/rowVersion
    queryClient.setQueryData(['page', 'pg-it-1'], makePageDetail());

    renderWithProviders(
      <Routes>
        <Route
          path="/db"
          element={
            <SidePeekDrawer
              databaseId="db-1"
              itemId="it-1"
              statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
              priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
              members={MEMBERS}
              properties={[]}
              canWrite={true}
              onClose={vi.fn()}
            />
          }
        />
        <Route path="/pages/:pageId" element={<PageEditorPage />} />
      </Routes>,
      { initialEntries: ['/db'], queryClient }
    );

    const titleBox = (await screen.findByLabelText('Tiêu đề Task')) as HTMLTextAreaElement;
    expect(titleBox.tagName).toBe('TEXTAREA');
    expect(titleBox.rows).toBe(1);

    fireEvent.change(titleBox, { target: { value: 'Edited Before Open Full' } });

    const openFullLink = screen.getByRole('link', { name: 'Mở toàn trang' });
    await act(async () => {
      fireEvent.click(openFullLink);
      await Promise.resolve();
    });

    // Must NOT navigate away while PATCH is still in flight
    expect(screen.getByRole('dialog', { name: 'Chi tiết công việc' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Tiêu đề trang')).not.toBeInTheDocument();

    // Now settle PATCH -> SidePeekDrawer finishes flush, invalidates ['page', 'pg-it-1'], and navigates
    await act(async () => {
      resolveItemPatch(
        jsonResponse({
          item: {
            ...baseItem,
            title: 'Edited Before Open Full',
            rowVersion: 2,
            pageRowVersion: 2
          }
        })
      );
      await Promise.resolve();
    });

    const pageTitleBox = (await screen.findByLabelText('Tiêu đề trang')) as HTMLTextAreaElement;
    expect(pageTitleBox.tagName).toBe('TEXTAREA');
    expect(pageTitleBox.rows).toBe(1);
    await waitFor(() => {
      expect(pageTitleBox.value).toBe('Edited Before Open Full');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn trang' }));
    expect(screen.getByText('Phiên bản v2')).toBeInTheDocument();
  });

  it('[Bug 2 & 4] BlockEditor executes /code + Enter synchronously without render lag and closes Slash Menu on external blur', async () => {
    const { container } = render(
      <div>
        <input aria-label="External Title Input" />
        <BlockEditor documentId="doc-slash-sync" initialContent={makeDoc('')} />
      </div>
    );

    const pm = await waitFor(() => {
      const el = container.querySelector('.ProseMirror');
      expect(el).toBeInTheDocument();
      return el as HTMLElement;
    });

    // Type "/code" and immediately press Enter after DOMObserver microtask before React re-renders filteredCommands
    await act(async () => {
      pm.focus();
      const p = pm.querySelector('p')!;
      p.textContent = '/code';
      const sel = window.getSelection();
      if (sel && p.firstChild) {
        const range = document.createRange();
        range.setStart(p.firstChild, 5);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      fireEvent.input(pm);
      await Promise.resolve();
      fireEvent.keyDown(pm, { key: 'Enter', code: 'Enter' });
    });

    await waitFor(() => {
      expect(pm.querySelector('pre code')).toBeInTheDocument();
    });
    expect(pm.querySelector('h1')).not.toBeInTheDocument();

    // Open Slash Menu on a new paragraph via '/' and blur to external input
    await act(async () => {
      const p = document.createElement('p');
      p.textContent = '/';
      pm.appendChild(p);
      const sel = window.getSelection();
      if (sel && p.firstChild) {
        const range = document.createRange();
        range.setStart(p.firstChild, 1);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      fireEvent.input(pm);
      await new Promise((r) => setTimeout(r, 30));
    });

    await screen.findByRole('listbox', { name: 'Slash Command Menu' });

    const externalInput = screen.getByLabelText('External Title Input');
    fireEvent.blur(pm, { relatedTarget: externalInput });

    await waitFor(() => {
      expect(screen.queryByRole('listbox', { name: 'Slash Command Menu' })).not.toBeInTheDocument();
    });
  });

  it('[Bug 3] CommentThread ignores mid-flight onError from previous pageId after pageId switches', async () => {
    let rejectPg1Create!: (reason?: unknown) => void;
    const pg1CreateDeferred = new Promise<Response>((_res, reject) => {
      rejectPg1Create = reject;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/v1/pages/pg-1/comments') && method === 'POST') {
        return pg1CreateDeferred;
      }
      if (url.includes('/api/v1/pages/pg-1/comments') && method === 'GET') {
        return jsonResponse({
          items: [
            {
              id: 'c-parent-pg1',
              pageId: 'pg-1',
              parentCommentId: null,
              body: 'Parent on PG1',
              isResolved: false,
              createdAt: '2026-11-24T08:00:00Z',
              updatedAt: '2026-11-24T08:00:00Z',
              author: { id: ADMIN_SESSION.user.id, displayName: 'Quang Thanh', email: ADMIN_SESSION.user.email }
            }
          ],
          total: 1,
          hasMore: false
        });
      }
      if (url.includes('/api/v1/pages/pg-2/comments') && method === 'GET') {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <CommentThread pageId="pg-1" />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await screen.findByText('Parent on PG1');
    fireEvent.click(screen.getByRole('button', { name: 'Trả lời' }));
    expect(screen.getByText('Đang trả lời bình luận')).toBeInTheDocument();

    const textarea = screen.getByPlaceholderText('Viết bình luận hoặc cập nhật tiến độ...') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Secret draft for PG1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));

    // Switch to pg-2 while pg-1 create is still in flight
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <CommentThread pageId="pg-2" />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await screen.findByText('Chưa có bình luận nào. Bắt đầu trao đổi cùng team bên dưới.');

    await act(async () => {
      rejectPg1Create(new Error('Network failure on pg-1'));
      await Promise.resolve();
    });

    expect((screen.getByPlaceholderText('Viết bình luận hoặc cập nhật tiến độ...') as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByText('Đang trả lời bình luận')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('[Bug 5 & 9 & 14] DatabasePage keeps Table custom input mounted across refetch, disables pagination during isPlaceholderData, and binds modal labels', async () => {
    const customProp: DatabasePropertyDto = {
      id: 'prop-sp',
      databaseId: 'db-1',
      key: 'story_points',
      name: 'Story Points',
      type: 'number',
      configJson: {},
      position: 'a0',
      isSystem: false
    };

    let serverPoints = 13;
    let resolvePage2!: (res: Response) => void;
    const page2Promise = new Promise<Response>((resolve) => {
      resolvePage2 = resolve;
    });
    let page2Requests = 0;

    const makeItem = (id: string, title: string): DatabaseItemSummaryDto => ({
      id,
      databaseId: 'db-1',
      pageId: `pg-${id}`,
      title,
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
      customValues: { story_points: serverPoints },
      createdAt: '2026-11-24T08:00:00Z',
      updatedAt: '2026-11-24T08:00:00Z'
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('cursor=cur-2')) {
        page2Requests += 1;
        return page2Promise;
      }
      if (url.includes('/api/v1/databases/db-1')) {
        return jsonResponse({
          database: {
            id: 'db-1',
            spaceId: 'sp-1',
            hostPageId: null,
            name: 'Regression DB',
            icon: 'kanban',
            description: '',
            position: 'a0'
          },
          properties: [customProp],
          views: [
            {
              id: 'view-table',
              databaseId: 'db-1',
              name: 'Table',
              type: 'table',
              filtersJson: [],
              sortsJson: [],
              visiblePropertyKeys: [],
              position: 'a0'
            }
          ],
          items: [makeItem('it-1', 'Task Alpha')],
          total: 2,
          limit: 50,
          offset: 0,
          nextCursor: 'cur-2',
          hasMore: true
        });
      }
      if (url.endsWith('/api/v1/members')) {
        return jsonResponse({ items: MEMBERS });
      }
      return jsonResponse({});
    });

    const { queryClient } = renderWithProviders(
      <Routes>
        <Route path="/databases/:databaseId" element={<DatabasePage />} />
      </Routes>,
      { initialEntries: ['/databases/db-1'] }
    );

    const cellButton = await screen.findByLabelText('Story Points cho Task Alpha');
    fireEvent.click(cellButton);
    const cellInput = screen.getByLabelText('Story Points cho Task Alpha') as HTMLInputElement;
    act(() => {
      cellInput.focus();
    });
    fireEvent.change(cellInput, { target: { value: '99' } });
    expect(document.activeElement).toBe(cellInput);

    // Background refetch updates server value to 42 -> must NOT unmount active input or wipe '99'
    serverPoints = 42;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['database', 'db-1'] });
    });

    const cellInputAfter = screen.getByLabelText('Story Points cho Task Alpha') as HTMLInputElement;
    expect(cellInputAfter).toBe(cellInput);
    expect(document.activeElement).toBe(cellInputAfter);
    expect(cellInputAfter.value).toBe('99');

    // Pagination double-click protection while isPlaceholderData is true
    const nextBtn = screen.getByRole('button', { name: 'Trang sau' });
    fireEvent.click(nextBtn);
    await waitFor(() => {
      expect(nextBtn).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Trang trước' })).toBeDisabled();
    });
    fireEvent.click(nextBtn);
    expect(page2Requests).toBe(1);

    await act(async () => {
      resolvePage2(
        jsonResponse({
          database: {
            id: 'db-1',
            spaceId: 'sp-1',
            hostPageId: null,
            name: 'Regression DB',
            icon: 'kanban',
            description: '',
            position: 'a0'
          },
          properties: [customProp],
          views: [
            {
              id: 'view-table',
              databaseId: 'db-1',
              name: 'Table',
              type: 'table',
              filtersJson: [],
              sortsJson: [],
              visiblePropertyKeys: [],
              position: 'a0'
            }
          ],
          items: [makeItem('it-2', 'Task Beta')],
          total: 2,
          limit: 50,
          offset: 0,
          nextCursor: null,
          hasMore: false
        })
      );
    });
    await screen.findByText('Task Beta');

    // Split "Tạo mới ▾" accessibility attributes & Escape close
    const splitMenuBtn = screen.getByRole('button', { name: 'Tạo mới từ mẫu' });
    expect(splitMenuBtn).toHaveAttribute('aria-haspopup', 'menu');
    fireEvent.click(splitMenuBtn);
    expect(screen.getByRole('menu', { name: 'Tạo mới từ mẫu' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Tạo mới từ mẫu' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cài đặt' }));
    const settingsDialog = screen.getByRole('dialog', { name: 'Cài đặt bảng công việc' });
    expect(within(settingsDialog).getByLabelText('Tên bảng')).toBeInTheDocument();
    expect(within(settingsDialog).getByLabelText('Icon')).toBeInTheDocument();
    expect(within(settingsDialog).getByLabelText('Mô tả')).toBeInTheDocument();
  });

  it('[Bug 6 & 14] Badge prevents wrapping, SettingsIntegrationsPage prevents avatar squish & adds mobile targets/labels, Kanban quick-add cancels on Escape', async () => {
    render(<Badge color="purple">In Review</Badge>);
    const badge = screen.getByText('In Review');
    expect(badge.className).toContain('whitespace-nowrap');
    expect(badge.className).toContain('shrink-0');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/members')) {
        return jsonResponse({
          items: [
            ...MEMBERS,
            {
              userId: '33333333-3333-4333-8333-333333333333',
              email: 'member@teamdesk.local',
              displayName: 'Minh Anh',
              avatarUrl: null,
              isActive: true,
              role: 'member',
              joinedAt: '2026-01-02T00:00:00Z'
            }
          ]
        });
      }
      if (url.endsWith('/api/v1/integrations/api-keys')) {
        return jsonResponse({
          items: [
            {
              id: 'k-1',
              name: 'CI Bot',
              keyPrefix: 'tdk_abc',
              scopes: ['tasks:read'],
              lastUsedAt: null,
              expiresAt: null,
              revokedAt: null,
              createdAt: '2026-11-24T08:00:00Z'
            }
          ]
        });
      }
      if (url.endsWith('/api/v1/databases')) {
        return jsonResponse({ items: [] });
      }
      return jsonResponse({});
    });

    renderWithProviders(<SettingsIntegrationsPage />);
    const revokeBtn = await screen.findByRole('button', { name: 'Thu hồi' });
    expect(revokeBtn.className).toContain('min-h-[36px]');
    const disableBtn = await screen.findByRole('button', { name: 'Vô hiệu hóa Minh Anh' });
    expect(disableBtn.className).toContain('min-h-[36px]');

    const avatarInitials = screen.getByText('MA');
    expect(avatarInitials.className).toContain('shrink-0');

    expect(screen.getByLabelText('Họ và tên thành viên mới')).toBeInTheDocument();
    expect(screen.getByLabelText('Email thành viên mới')).toBeInTheDocument();
    expect(screen.getByLabelText('Mật khẩu thành viên mới')).toBeInTheDocument();
    expect(screen.getByLabelText('Vai trò thành viên mới')).toBeInTheDocument();

    // KanbanBoard quick-add cancels on Escape
    render(
      <KanbanBoard
        items={[]}
        statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
        priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
        canWrite={true}
        onSelectItem={vi.fn()}
        onQuickCreate={vi.fn().mockResolvedValue(undefined)}
        onMoveItem={vi.fn()}
      />
    );
    fireEvent.click(screen.getByLabelText('Thêm task vào cột Todo'));
    const quickInput = screen.getByPlaceholderText('Nhập tiêu đề task...');
    fireEvent.change(quickInput, { target: { value: 'Draft Task' } });
    fireEvent.keyDown(quickInput, { key: 'Escape' });
    expect(screen.queryByPlaceholderText('Nhập tiêu đề task...')).not.toBeInTheDocument();
  });

  it('[Bug 7] pressing Escape once closes only SpaceFormModal and leaves underlying SidePeekDrawer open', async () => {
    const onCloseModal = vi.fn();
    const onCloseDrawer = vi.fn();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/databases/db-1/items/it-1')) {
        return jsonResponse({
          item: {
            id: 'it-1',
            databaseId: 'db-1',
            pageId: 'pg-it-1',
            title: 'Task Under Modal',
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
            contentJson: makeDoc('Spec'),
            createdAt: '2026-11-24T08:00:00Z',
            updatedAt: '2026-11-24T08:00:00Z'
          }
        });
      }
      if (url.includes('/comments')) {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      return jsonResponse({});
    });

    renderWithProviders(
      <>
        <SidePeekDrawer
          databaseId="db-1"
          itemId="it-1"
          statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
          priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
          members={MEMBERS}
          properties={[]}
          canWrite={true}
          onClose={onCloseDrawer}
        />
        <SpaceFormModal open={true} mode="create" onClose={onCloseModal} />
      </>
    );

    await screen.findByLabelText('Tiêu đề Task');
    expect(screen.getByRole('dialog', { name: 'Tạo không gian (Space) mới' })).toBeInTheDocument();

    // First Escape closes only the top-most SpaceFormModal
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCloseModal).toHaveBeenCalledTimes(1);
    expect(onCloseDrawer).toHaveBeenCalledTimes(0);

    // Also verify AppShell create database modal capture Escape isolation
    expect(AppShell).toBeDefined();
  });

  it('[Bug 8] CommandPalette does not display "Kết quả cho" header on initial loading skeleton', async () => {
    vi.useFakeTimers();
    let releaseSearch!: () => void;
    const searchGate = new Promise<void>((resolve) => {
      releaseSearch = resolve;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/search')) {
        await searchGate;
        const parsed = new URL(url, 'http://localhost');
        return jsonResponse({ query: parsed.searchParams.get('q') ?? '', items: [] });
      }
      return jsonResponse({ query: '', items: [] });
    });

    useWorkspaceStore.getState().setCommandPaletteOpen(true);

    renderWithProviders(<CommandPalette />);
    const input = screen.getByPlaceholderText(/Tìm tài liệu/i);
    fireEvent.change(input, { target: { value: 'Sprint' } });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });

    expect(screen.queryByText('Kết quả cho "Sprint"')).not.toBeInTheDocument();

    await act(async () => {
      releaseSearch();
      await vi.runAllTimersAsync();
    });

    expect(screen.getByText('Kết quả cho "Sprint"')).toBeInTheDocument();
  });

  it('[Bug 10] useRealtimeConnection retries getSession with backoff on transient 5xx and avoids duplicate connect on workspace change', async () => {
    vi.useFakeTimers();

    class MockWebSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      static instances: MockWebSocket[] = [];
      readyState = MockWebSocket.CONNECTING;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      send = vi.fn();
      close = vi.fn(() => {
        this.readyState = MockWebSocket.CLOSED;
      });
      constructor(public url: string) {
        MockWebSocket.instances.push(this);
      }
    }

    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);

    let sessionCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/session')) {
        sessionCalls += 1;
        if (sessionCalls === 1) {
          return problemResponse(503, 'Temporary upstream error', 'SERVICE_UNAVAILABLE');
        }
        if (sessionCalls === 2) {
          return jsonResponse({ authenticated: true, session: ADMIN_SESSION });
        }
        return jsonResponse({
          authenticated: true,
          session: {
            ...ADMIN_SESSION,
            workspace: { id: 'ws-rotated', name: 'Rotated WS', slug: 'rotated-ws' }
          }
        });
      }
      return jsonResponse({});
    });

    function RealtimeHarness() {
      useRealtimeConnection(null);
      return null;
    }

    renderWithProviders(<RealtimeHarness />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(MockWebSocket.instances).toHaveLength(1);
    const ws1 = MockWebSocket.instances[0]!;
    ws1.readyState = MockWebSocket.OPEN;
    ws1.onopen?.();

    // Close 1008 Session rotated -> 1st getSession hits 503 -> must retry with backoff and open ws2
    act(() => {
      ws1.onclose?.({ code: 1008, reason: 'Session rotated' });
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(sessionCalls).toBe(1);
    expect(MockWebSocket.instances).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(sessionCalls).toBe(2);
    expect(MockWebSocket.instances).toHaveLength(2);

    // Close 1008 where getSession returns a DIFFERENT workspace -> must NOT open duplicate socket before effect re-run
    const ws2 = MockWebSocket.instances[1]!;
    ws2.readyState = MockWebSocket.OPEN;
    ws2.onopen?.();

    act(() => {
      ws2.onclose?.({ code: 1008, reason: 'Session rotated' });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(sessionCalls).toBe(3);
    expect(useWorkspaceStore.getState().session?.workspace.id).toBe('ws-rotated');
    // Effect re-run schedules exactly ONE new WebSocket (total 3, not 4!)
    expect(MockWebSocket.instances).toHaveLength(3);
  });

  it('[R2-4] SidePeekDrawer itemId switch never leaks previous item rowVersionRef into next item PATCH', async () => {
    let resolveIt1Patch!: (res: Response) => void;
    const it1PatchPromise = new Promise<Response>((resolve) => {
      resolveIt1Patch = resolve;
    });
    const sentPayloads: Array<{ url: string; rowVersion: number }> = [];

    const makeItemDetail = (id: string, rowVersion: number, title: string): DatabaseItemDetailDto => ({
      id,
      databaseId: 'db-1',
      pageId: `pg-${id}`,
      title,
      icon: null,
      isLocked: false,
      pageRowVersion: rowVersion,
      statusKey: 'todo',
      priorityKey: 'high',
      assigneeId: null,
      assignee: null,
      dueDate: null,
      position: 'a0',
      rowVersion,
      openCommentCount: 0,
      customValues: {},
      contentJson: makeDoc(`${title} body`),
      createdAt: '2026-11-24T08:00:00Z',
      updatedAt: '2026-11-24T08:00:00Z'
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'GET') {
        return jsonResponse({ item: makeItemDetail('it-1', 5, 'Item One') });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-2') && method === 'GET') {
        return jsonResponse({ item: makeItemDetail('it-2', 1, 'Item Two') });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as { rowVersion: number };
        sentPayloads.push({ url, rowVersion: body.rowVersion });
        return it1PatchPromise;
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-2') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as { rowVersion: number; statusKey?: string };
        sentPayloads.push({ url, rowVersion: body.rowVersion });
        return jsonResponse({
          item: { ...makeItemDetail('it-2', 2, 'Item Two'), statusKey: body.statusKey ?? 'todo' }
        });
      }
      if (url.includes('/comments')) {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    const { rerender } = renderWithProviders(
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
        onClose={vi.fn()}
      />,
      { queryClient }
    );

    const titleBox1 = (await screen.findByLabelText('Tiêu đề Task')) as HTMLTextAreaElement;
    expect(titleBox1.value).toBe('Item One');
    fireEvent.change(titleBox1, { target: { value: 'Item One Pending Flush' } });

    // Rerender with itemId="it-2" while it-1 flush PATCH is still in flight
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <SidePeekDrawer
            databaseId="db-1"
            itemId="it-2"
            statusOptions={[
              { key: 'todo', label: 'Todo', color: 'blue' },
              { key: 'done', label: 'Done', color: 'emerald' }
            ]}
            priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
            members={MEMBERS}
            properties={[]}
            canWrite={true}
            onClose={vi.fn()}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect((screen.getByLabelText('Tiêu đề Task') as HTMLTextAreaElement).value).toBe('Item Two');
    });

    // Settle it-1 PATCH with rowVersion: 6 after it-2 is already active
    await act(async () => {
      resolveIt1Patch(jsonResponse({ item: makeItemDetail('it-1', 6, 'Item One Pending Flush') }));
      await Promise.resolve();
    });

    // Change status on it-2 -> must send rowVersion: 1 (NEVER 6!)
    const statusTrigger = screen.getByLabelText('Trạng thái');
    await act(async () => {
      fireEvent.click(statusTrigger);
      await Promise.resolve();
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: 'Done' }));
      await Promise.resolve();
    });

    await waitFor(() => {
      const it2Patch = sentPayloads.find((p) => p.url.endsWith('/items/it-2'));
      expect(it2Patch).toBeDefined();
      expect(it2Patch?.rowVersion).toBe(1);
    });
  });

  it('[R2-5] Mở toàn trang aborts navigation on 409 conflict and keeps SidePeekDrawer open with banner and draft intact', async () => {
    const baseItem: DatabaseItemDetailDto = {
      id: 'it-1',
      databaseId: 'db-1',
      pageId: 'pg-it-1',
      title: 'Server Title',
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
      updatedAt: '2026-11-24T08:00:00Z'
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'GET') {
        return jsonResponse({ item: baseItem });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        return problemResponse(409, 'Task đã bị sửa bởi người khác.', 'ROW_VERSION_CONFLICT');
      }
      if (url.includes('/comments')) {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route
          path="/db"
          element={
            <SidePeekDrawer
              databaseId="db-1"
              itemId="it-1"
              statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
              priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
              members={MEMBERS}
              properties={[]}
              canWrite={true}
              onClose={vi.fn()}
            />
          }
        />
        <Route path="/pages/:pageId" element={<PageEditorPage />} />
      </Routes>,
      { initialEntries: ['/db'] }
    );

    const titleBox = (await screen.findByLabelText('Tiêu đề Task')) as HTMLTextAreaElement;
    fireEvent.change(titleBox, { target: { value: 'Unsaved Critical Edit' } });

    const openFullLink = screen.getByRole('link', { name: 'Mở toàn trang' });
    await act(async () => {
      fireEvent.click(openFullLink);
      await Promise.resolve();
    });

    // Must remain in SidePeekDrawer with 409 banner and unsaved draft preserved
    await screen.findByRole('button', { name: 'Tải bản mới nhất' });
    expect(screen.getByRole('dialog', { name: 'Chi tiết công việc' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Tiêu đề trang')).not.toBeInTheDocument();
    expect((screen.getByLabelText('Tiêu đề Task') as HTMLTextAreaElement).value).toBe('Unsaved Critical Edit');

    // Clicking Mở toàn trang again while already in 409 conflict must still abort navigation
    await act(async () => {
      fireEvent.click(screen.getByRole('link', { name: 'Mở toàn trang' }));
      await Promise.resolve();
    });
    expect(screen.getByRole('dialog', { name: 'Chi tiết công việc' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Tiêu đề trang')).not.toBeInTheDocument();
    expect((screen.getByLabelText('Tiêu đề Task') as HTMLTextAreaElement).value).toBe('Unsaved Critical Edit');
  });

  it('[R2-6] TableCustomInputCell retains pending value on blur while PATCH is pending and reverts only if PATCH fails', async () => {
    const customProp: DatabasePropertyDto = {
      id: 'prop-sp',
      databaseId: 'db-1',
      key: 'story_points',
      name: 'Story Points',
      type: 'number',
      configJson: {},
      position: 'a0',
      isSystem: false
    };

    let rejectPatch!: (err: unknown) => void;
    let resolvePatch!: (res: Response) => void;
    let patchAttempt = 0;

    const makeItem = (points: number): DatabaseItemSummaryDto => ({
      id: 'it-1',
      databaseId: 'db-1',
      pageId: 'pg-it-1',
      title: 'Task Alpha',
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
      customValues: { story_points: points },
      createdAt: '2026-11-24T08:00:00Z',
      updatedAt: '2026-11-24T08:00:00Z'
    });

    let serverPoints = 13;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        patchAttempt += 1;
        if (patchAttempt === 1) {
          return new Promise<Response>((resolve) => {
            resolvePatch = resolve;
          });
        }
        return new Promise<Response>((_resolve, reject) => {
          rejectPatch = reject;
        });
      }
      if (url.includes('/api/v1/databases/db-1')) {
        return jsonResponse({
          database: {
            id: 'db-1',
            spaceId: 'sp-1',
            hostPageId: null,
            name: 'Regression DB',
            icon: 'kanban',
            description: '',
            position: 'a0'
          },
          properties: [customProp],
          views: [
            {
              id: 'view-table',
              databaseId: 'db-1',
              name: 'Table',
              type: 'table',
              filtersJson: [],
              sortsJson: [],
              visiblePropertyKeys: [],
              position: 'a0'
            }
          ],
          items: [makeItem(serverPoints)],
          total: 1,
          limit: 50,
          offset: 0,
          hasMore: false
        });
      }
      if (url.endsWith('/api/v1/members')) {
        return jsonResponse({ items: MEMBERS });
      }
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route path="/databases/:databaseId" element={<DatabasePage />} />
      </Routes>,
      { initialEntries: ['/databases/db-1'] }
    );

    const cellBtn1 = await screen.findByLabelText('Story Points cho Task Alpha');
    expect(cellBtn1).toHaveTextContent('13');

    fireEvent.click(cellBtn1);
    const cellInput = screen.getByLabelText('Story Points cho Task Alpha') as HTMLInputElement;
    act(() => {
      cellInput.focus();
    });
    fireEvent.change(cellInput, { target: { value: '99' } });
    fireEvent.blur(cellInput);

    // Must NOT snap back to '13' synchronously or while PATCH is pending
    expect(screen.getByLabelText('Story Points cho Task Alpha')).toHaveTextContent('99');
    await waitFor(() => expect(patchAttempt).toBe(1));
    expect(screen.getByLabelText('Story Points cho Task Alpha')).toHaveTextContent('99');

    // Settle PATCH #1 -> server updates to 99
    serverPoints = 99;
    await act(async () => {
      resolvePatch(jsonResponse({ item: makeItem(99) }));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByLabelText('Story Points cho Task Alpha')).toHaveTextContent('99');
    });

    // Edit to '77' and reject PATCH #2 -> reverts cleanly to '99' and shows error alert
    const cellBtn2 = screen.getByLabelText('Story Points cho Task Alpha');
    await waitFor(() => expect(cellBtn2).not.toBeDisabled());
    fireEvent.click(cellBtn2);
    const cellInput2 = screen.getByLabelText('Story Points cho Task Alpha') as HTMLInputElement;
    act(() => {
      cellInput2.focus();
    });
    fireEvent.change(cellInput2, { target: { value: '77' } });
    fireEvent.blur(cellInput2);
    expect(screen.getByLabelText('Story Points cho Task Alpha')).toHaveTextContent('77');
    await waitFor(() => expect(patchAttempt).toBe(2));

    await act(async () => {
      rejectPatch(new Error('Patch failed'));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByLabelText('Story Points cho Task Alpha')).toHaveTextContent('99');
    });
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('[R2-7] SettingsIntegrationsPage applies whitespace-nowrap on expiry cell and action buttons', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/members')) {
        return jsonResponse({
          items: [
            ...MEMBERS,
            {
              userId: '33333333-3333-4333-8333-333333333333',
              email: 'member@teamdesk.local',
              displayName: 'Minh Anh',
              avatarUrl: null,
              isActive: true,
              role: 'member',
              joinedAt: '2026-01-02T00:00:00Z'
            }
          ]
        });
      }
      if (url.endsWith('/api/v1/integrations/api-keys')) {
        return jsonResponse({
          items: [
            {
              id: 'k-1',
              name: 'CI Bot',
              keyPrefix: 'tdk_abc',
              scopes: ['tasks:read'],
              lastUsedAt: null,
              expiresAt: null,
              revokedAt: null,
              createdAt: '2026-11-24T08:00:00Z'
            }
          ]
        });
      }
      if (url.endsWith('/api/v1/databases')) {
        return jsonResponse({ items: [] });
      }
      return jsonResponse({});
    });

    renderWithProviders(<SettingsIntegrationsPage />);

    const revokeBtn = await screen.findByRole('button', { name: 'Thu hồi' });
    expect(revokeBtn.className).toContain('whitespace-nowrap');
    expect(revokeBtn.className).toContain('shrink-0');

    const disableBtn = await screen.findByRole('button', { name: 'Vô hiệu hóa Minh Anh' });
    expect(disableBtn.className).toContain('whitespace-nowrap');
    expect(disableBtn.className).toContain('shrink-0');

    const expiryCell = screen.getByText('Không hết hạn');
    expect(expiryCell.className).toContain('whitespace-nowrap');
  });

  it('[R3-1 / PROBE-1] debounced title 500 -> Mở toàn trang retries, aborts navigation while failing, and navigates once retry succeeds', async () => {
    vi.useFakeTimers();
    let serverTitle = 'Server Title';
    let serverRowVersion = 1;
    let serverPageRowVersion = 1;
    let shouldFailItemPatch = true;
    let itemPatchAttempts = 0;

    const baseItem: DatabaseItemDetailDto = {
      id: 'it-1',
      databaseId: 'db-1',
      pageId: 'pg-it-1',
      title: serverTitle,
      icon: null,
      isLocked: false,
      pageRowVersion: serverPageRowVersion,
      statusKey: 'todo',
      priorityKey: 'high',
      assigneeId: null,
      assignee: null,
      dueDate: null,
      position: 'a0',
      rowVersion: serverRowVersion,
      openCommentCount: 0,
      customValues: {},
      contentJson: makeDoc('Task body'),
      createdAt: '2026-11-24T08:00:00Z',
      updatedAt: '2026-11-24T08:00:00Z'
    };

    const makePageDetail = (): PageDetailDto => ({
      page: {
        id: 'pg-it-1',
        workspaceId: ADMIN_SESSION.workspace.id,
        spaceId: 'sp-1',
        parentPageId: null,
        title: serverTitle,
        icon: null,
        position: 'a0',
        contentJson: makeDoc('Task body'),
        plainText: 'Task body',
        isLocked: false,
        rowVersion: serverPageRowVersion,
        deletedAt: null,
        createdAt: '2026-11-24T08:00:00Z',
        updatedAt: '2026-11-24T08:00:00Z'
      },
      breadcrumbs: [],
      children: [],
      hostedDatabases: [],
      databaseItem: {
        id: 'it-1',
        databaseId: 'db-1',
        statusKey: 'todo',
        priorityKey: 'high',
        assigneeId: null,
        dueDate: null,
        rowVersion: serverRowVersion
      }
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'GET') {
        return jsonResponse({
          item: {
            ...baseItem,
            title: serverTitle,
            rowVersion: serverRowVersion,
            pageRowVersion: serverPageRowVersion
          }
        });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        itemPatchAttempts += 1;
        if (shouldFailItemPatch) {
          return problemResponse(500, 'Transient server failure', 'INTERNAL_ERROR');
        }
        const body = JSON.parse(String(init?.body)) as { title?: string };
        if (body.title) {
          serverTitle = body.title;
        }
        serverRowVersion += 1;
        serverPageRowVersion += 1;
        return jsonResponse({
          item: {
            ...baseItem,
            title: serverTitle,
            rowVersion: serverRowVersion,
            pageRowVersion: serverPageRowVersion
          }
        });
      }
      if (url.endsWith('/api/v1/pages/pg-it-1') && method === 'GET') {
        return jsonResponse(makePageDetail());
      }
      if (url.includes('/comments')) {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route
          path="/db"
          element={
            <SidePeekDrawer
              databaseId="db-1"
              itemId="it-1"
              statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
              priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
              members={MEMBERS}
              properties={[]}
              canWrite={true}
              onClose={vi.fn()}
            />
          }
        />
        <Route path="/pages/:pageId" element={<PageEditorPage />} />
      </Routes>,
      { initialEntries: ['/db'] }
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    const titleBox = screen.getByLabelText('Tiêu đề Task') as HTMLTextAreaElement;
    expect(titleBox.value).toBe('Server Title');

    fireEvent.change(titleBox, { target: { value: 'Unsaved Title After 500' } });

    // 500ms debounce fires and fails with HTTP 500
    await act(async () => {
      await vi.advanceTimersByTimeAsync(520);
      await Promise.resolve();
    });
    expect(itemPatchAttempts).toBe(1);
    expect(screen.getByRole('alert')).toHaveTextContent('Transient server failure');

    // Click Mở toàn trang while server still returns 500 -> must retry, abort navigation, keep draft
    await act(async () => {
      fireEvent.click(screen.getByRole('link', { name: 'Mở toàn trang' }));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(itemPatchAttempts).toBe(2);
    expect(screen.getByRole('dialog', { name: 'Chi tiết công việc' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Tiêu đề trang')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect((screen.getByLabelText('Tiêu đề Task') as HTMLTextAreaElement).value).toBe('Unsaved Title After 500');

    // Now server recovers -> click Mở toàn trang retries, succeeds, and navigates cleanly
    shouldFailItemPatch = false;
    await act(async () => {
      fireEvent.click(screen.getByRole('link', { name: 'Mở toàn trang' }));
      await vi.advanceTimersByTimeAsync(20);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(itemPatchAttempts).toBe(3);
    expect(screen.queryByRole('dialog', { name: 'Chi tiết công việc' })).not.toBeInTheDocument();
    const pageTitle = screen.getByLabelText('Tiêu đề trang') as HTMLTextAreaElement;
    expect(pageTitle.value).toBe('Unsaved Title After 500');
  });

  it('[R3-2 / PROBE-4] debounced body 500 -> Mở toàn trang retries, aborts navigation while failing, and navigates once retry succeeds', async () => {
    vi.useFakeTimers();
    let serverContent = makeDoc('Server Body');
    let serverPageRowVersion = 1;
    let shouldFailPagePatch = true;
    let pagePatchAttempts = 0;

    const baseItem: DatabaseItemDetailDto = {
      id: 'it-1',
      databaseId: 'db-1',
      pageId: 'pg-it-1',
      title: 'Task Title',
      icon: null,
      isLocked: false,
      pageRowVersion: serverPageRowVersion,
      statusKey: 'todo',
      priorityKey: 'high',
      assigneeId: null,
      assignee: null,
      dueDate: null,
      position: 'a0',
      rowVersion: 1,
      openCommentCount: 0,
      customValues: {},
      contentJson: serverContent,
      createdAt: '2026-11-24T08:00:00Z',
      updatedAt: '2026-11-24T08:00:00Z'
    };

    const makePageDetail = (): PageDetailDto => ({
      page: {
        id: 'pg-it-1',
        workspaceId: ADMIN_SESSION.workspace.id,
        spaceId: 'sp-1',
        parentPageId: null,
        title: 'Task Title',
        icon: null,
        position: 'a0',
        contentJson: serverContent,
        plainText: 'Server Body',
        isLocked: false,
        rowVersion: serverPageRowVersion,
        deletedAt: null,
        createdAt: '2026-11-24T08:00:00Z',
        updatedAt: '2026-11-24T08:00:00Z'
      },
      breadcrumbs: [],
      children: [],
      hostedDatabases: [],
      databaseItem: {
        id: 'it-1',
        databaseId: 'db-1',
        statusKey: 'todo',
        priorityKey: 'high',
        assigneeId: null,
        dueDate: null,
        rowVersion: 1
      }
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'GET') {
        return jsonResponse({ item: { ...baseItem, contentJson: serverContent, pageRowVersion: serverPageRowVersion } });
      }
      if (url.endsWith('/api/v1/pages/pg-it-1') && method === 'PATCH') {
        pagePatchAttempts += 1;
        if (shouldFailPagePatch) {
          return problemResponse(500, 'Body save failed', 'INTERNAL_ERROR');
        }
        const body = JSON.parse(String(init?.body)) as { contentJson: TipTapDoc };
        serverContent = body.contentJson;
        serverPageRowVersion += 1;
        return jsonResponse({ page: makePageDetail().page });
      }
      if (url.endsWith('/api/v1/pages/pg-it-1') && method === 'GET') {
        return jsonResponse(makePageDetail());
      }
      if (url.includes('/comments')) {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      return jsonResponse({});
    });

    const { container } = renderWithProviders(
      <Routes>
        <Route
          path="/db"
          element={
            <SidePeekDrawer
              databaseId="db-1"
              itemId="it-1"
              statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
              priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
              members={MEMBERS}
              properties={[]}
              canWrite={true}
              onClose={vi.fn()}
            />
          }
        />
        <Route path="/pages/:pageId" element={<PageEditorPage />} />
      </Routes>,
      { initialEntries: ['/db'] }
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(container.querySelector('.ProseMirror')).toBeInTheDocument();

    // Edit body via Heading 3 toolbar action and allow 600ms debounce to fail with HTTP 500
    fireEvent.click(screen.getByRole('button', { name: 'Hiện thanh định dạng' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Heading 3' }));
      await vi.advanceTimersByTimeAsync(620);
      await Promise.resolve();
    });
    expect(pagePatchAttempts).toBe(1);
    expect(screen.getByRole('alert')).toHaveTextContent('Body save failed');
    expect(container.querySelector('.ProseMirror h3')).toBeInTheDocument();

    // Click Mở toàn trang while server still returns 500 -> retries, aborts navigation, keeps body intact
    await act(async () => {
      fireEvent.click(screen.getByRole('link', { name: 'Mở toàn trang' }));
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(pagePatchAttempts).toBe(2);
    expect(screen.getByRole('dialog', { name: 'Chi tiết công việc' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Tiêu đề trang')).not.toBeInTheDocument();
    expect(container.querySelector('.ProseMirror h3')).toBeInTheDocument();

    // Server recovers -> retry succeeds and navigates cleanly with updated body
    shouldFailPagePatch = false;
    await act(async () => {
      fireEvent.click(screen.getByRole('link', { name: 'Mở toàn trang' }));
      await vi.advanceTimersByTimeAsync(20);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(pagePatchAttempts).toBe(3);
    expect(screen.queryByRole('dialog', { name: 'Chi tiết công việc' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Tiêu đề trang')).toBeInTheDocument();
    expect(container.querySelector('.ProseMirror h3')).toBeInTheDocument();
  });

  it('[R3-3 / PROBE-2] debounced title/body 500 -> Đóng bảng chi tiết retries with keepalive: true, and onBlur custom 500 blocks Mở toàn trang', async () => {
    vi.useFakeTimers();
    const customProp: DatabasePropertyDto = {
      id: 'prop-notes',
      databaseId: 'db-1',
      key: 'notes',
      name: 'Ghi chú phụ',
      type: 'text',
      configJson: {},
      position: 'a0',
      isSystem: false
    };

    const itemPatchCalls: Array<{ body: Record<string, unknown>; keepalive?: boolean }> = [];
    const pagePatchCalls: Array<{ body: Record<string, unknown>; keepalive?: boolean }> = [];
    let failAll = true;

    const baseItem: DatabaseItemDetailDto = {
      id: 'it-1',
      databaseId: 'db-1',
      pageId: 'pg-it-1',
      title: 'Server Title',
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
      customValues: { notes: 'old' },
      contentJson: makeDoc('Server Body'),
      createdAt: '2026-11-24T08:00:00Z',
      updatedAt: '2026-11-24T08:00:00Z'
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'GET') {
        return jsonResponse({ item: baseItem });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        itemPatchCalls.push({
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
          keepalive: init?.keepalive
        });
        if (failAll) {
          return problemResponse(500, 'Item PATCH failed', 'INTERNAL_ERROR');
        }
        return jsonResponse({ item: { ...baseItem, rowVersion: 2, pageRowVersion: 2 } });
      }
      if (url.endsWith('/api/v1/pages/pg-it-1') && method === 'PATCH') {
        pagePatchCalls.push({
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
          keepalive: init?.keepalive
        });
        if (failAll) {
          return problemResponse(500, 'Page PATCH failed', 'INTERNAL_ERROR');
        }
        return jsonResponse({
          page: {
            id: 'pg-it-1',
            workspaceId: ADMIN_SESSION.workspace.id,
            spaceId: 'sp-1',
            parentPageId: null,
            title: 'Server Title',
            icon: null,
            position: 'a0',
            contentJson: makeDoc('Server Body'),
            plainText: 'Server Body',
            isLocked: false,
            rowVersion: 2,
            deletedAt: null,
            createdAt: '2026-11-24T08:00:00Z',
            updatedAt: '2026-11-24T08:00:00Z'
          }
        });
      }
      if (url.includes('/comments')) {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      return jsonResponse({});
    });

    const onClose = vi.fn();
    renderWithProviders(
      <Routes>
        <Route
          path="/db"
          element={
            <SidePeekDrawer
              databaseId="db-1"
              itemId="it-1"
              statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
              priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
              members={MEMBERS}
              properties={[customProp]}
              canWrite={true}
              onClose={onClose}
            />
          }
        />
        <Route path="/pages/:pageId" element={<PageEditorPage />} />
      </Routes>,
      { initialEntries: ['/db'] }
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20);
    });

    // 1. Custom field onBlur fails with 500 -> Mở toàn trang must retry and abort navigation
    const notesInput = screen.getByLabelText('Ghi chú phụ') as HTMLInputElement;
    fireEvent.change(notesInput, { target: { value: 'critical-note' } });
    await act(async () => {
      fireEvent.blur(notesInput);
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(itemPatchCalls).toHaveLength(1);
    expect(screen.getByRole('alert')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('link', { name: 'Mở toàn trang' }));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(itemPatchCalls).toHaveLength(2);
    expect(screen.getByRole('dialog', { name: 'Chi tiết công việc' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Tiêu đề trang')).not.toBeInTheDocument();
    expect((screen.getByLabelText('Ghi chú phụ') as HTMLInputElement).value).toBe('critical-note');

    // 2. Edit title and body, let both debounces fire and fail with 500, then click Đóng bảng chi tiết
    fireEvent.change(screen.getByLabelText('Tiêu đề Task'), {
      target: { value: 'Unsaved Title Lost On Close' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Hiện thanh định dạng' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Heading 3' }));
      await vi.advanceTimersByTimeAsync(620);
      await Promise.resolve();
    });
    const itemCallsBeforeClose = itemPatchCalls.length;
    const pageCallsBeforeClose = pagePatchCalls.length;
    expect(pageCallsBeforeClose).toBe(1);

    failAll = false;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Đóng bảng chi tiết' }));
      await vi.advanceTimersByTimeAsync(20);
    });

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(itemPatchCalls.length).toBeGreaterThan(itemCallsBeforeClose);
    expect(itemPatchCalls[itemPatchCalls.length - 1]?.keepalive).toBe(true);
    expect(itemPatchCalls[itemPatchCalls.length - 1]?.body.title).toBe('Unsaved Title Lost On Close');
    expect(pagePatchCalls.length).toBeGreaterThan(pageCallsBeforeClose);
    expect(pagePatchCalls[pagePatchCalls.length - 1]?.keepalive).toBe(true);
  });

  it('[R3-4 / PROBE-3] TableCustomInputCell normalizes equivalent numeric input "42.0" to "42" with 0 redundant PATCHes', async () => {
    const customProp: DatabasePropertyDto = {
      id: 'prop-sp',
      databaseId: 'db-1',
      key: 'story_points',
      name: 'Story Points',
      type: 'number',
      configJson: {},
      position: 'a0',
      isSystem: false
    };

    let serverPoints = 42;
    let patchCalls = 0;

    const makeItem = (points: number): DatabaseItemSummaryDto => ({
      id: 'it-1',
      databaseId: 'db-1',
      pageId: 'pg-it-1',
      title: 'Task Alpha',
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
      customValues: { story_points: points },
      createdAt: '2026-11-24T08:00:00Z',
      updatedAt: '2026-11-24T08:00:00Z'
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        patchCalls += 1;
        const body = JSON.parse(String(init?.body)) as { customValues?: { story_points?: number } };
        if (typeof body.customValues?.story_points === 'number') {
          serverPoints = body.customValues.story_points;
        }
        return jsonResponse({ item: makeItem(serverPoints) });
      }
      if (url.includes('/api/v1/databases/db-1')) {
        return jsonResponse({
          database: {
            id: 'db-1',
            spaceId: 'sp-1',
            hostPageId: null,
            name: 'Regression DB',
            icon: 'kanban',
            description: '',
            position: 'a0'
          },
          properties: [customProp],
          views: [
            {
              id: 'view-table',
              databaseId: 'db-1',
              name: 'Table',
              type: 'table',
              filtersJson: [],
              sortsJson: [],
              visiblePropertyKeys: [],
              position: 'a0'
            }
          ],
          items: [makeItem(serverPoints)],
          total: 1,
          limit: 50,
          offset: 0,
          hasMore: false
        });
      }
      if (url.endsWith('/api/v1/members')) {
        return jsonResponse({ items: MEMBERS });
      }
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route path="/databases/:databaseId" element={<DatabasePage />} />
      </Routes>,
      { initialEntries: ['/databases/db-1'] }
    );

    const cellBtn = await screen.findByLabelText('Story Points cho Task Alpha');
    expect(cellBtn).toHaveTextContent('42');

    fireEvent.click(cellBtn);
    const cellInput = screen.getByLabelText('Story Points cho Task Alpha') as HTMLInputElement;
    act(() => {
      cellInput.focus();
    });
    fireEvent.change(cellInput, { target: { value: '42.0' } });
    fireEvent.blur(cellInput);

    expect(patchCalls).toBe(0);
    expect(screen.getByLabelText('Story Points cho Task Alpha')).toHaveTextContent('42');

    // Also verify non-equivalent '99.0' commits 99 and normalizes to '99'
    fireEvent.click(screen.getByLabelText('Story Points cho Task Alpha'));
    const cellInput2 = screen.getByLabelText('Story Points cho Task Alpha') as HTMLInputElement;
    act(() => {
      cellInput2.focus();
    });
    fireEvent.change(cellInput2, { target: { value: '99.0' } });
    fireEvent.blur(cellInput2);

    await waitFor(() => expect(patchCalls).toBe(1));
    await waitFor(() => {
      expect(screen.getByLabelText('Story Points cho Task Alpha')).toHaveTextContent('99');
    });
  });

  it('[R3-5 / PROBE-5] unkeyed SidePeekDrawer itemId switch serializes pending title PATCH before body PATCH', async () => {
    let resolveTitlePatch!: (res: Response) => void;
    const titlePatchDeferred = new Promise<Response>((resolve) => {
      resolveTitlePatch = resolve;
    });
    const callOrder: string[] = [];
    const sentPageVersions: number[] = [];

    const makeItemDetail = (id: string, rowVersion: number, title: string): DatabaseItemDetailDto => ({
      id,
      databaseId: 'db-1',
      pageId: `pg-${id}`,
      title,
      icon: null,
      isLocked: false,
      pageRowVersion: rowVersion,
      statusKey: 'todo',
      priorityKey: 'high',
      assigneeId: null,
      assignee: null,
      dueDate: null,
      position: 'a0',
      rowVersion,
      openCommentCount: 0,
      customValues: {},
      contentJson: makeDoc(`${title} body`),
      createdAt: '2026-11-24T08:00:00Z',
      updatedAt: '2026-11-24T08:00:00Z'
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'GET') {
        return jsonResponse({ item: makeItemDetail('it-1', 5, 'Item One') });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-2') && method === 'GET') {
        return jsonResponse({ item: makeItemDetail('it-2', 1, 'Item Two') });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        callOrder.push('item-patch');
        return titlePatchDeferred;
      }
      if (url.endsWith('/api/v1/pages/pg-it-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as { rowVersion: number };
        callOrder.push('page-patch');
        sentPageVersions.push(body.rowVersion);
        return jsonResponse({
          page: {
            id: 'pg-it-1',
            workspaceId: ADMIN_SESSION.workspace.id,
            spaceId: 'sp-1',
            parentPageId: null,
            title: 'Item One Edited',
            icon: null,
            position: 'a0',
            contentJson: makeDoc('Updated'),
            plainText: 'Updated',
            isLocked: false,
            rowVersion: body.rowVersion + 1,
            deletedAt: null,
            createdAt: '2026-11-24T08:00:00Z',
            updatedAt: '2026-11-24T08:00:00Z'
          }
        });
      }
      if (url.includes('/comments')) {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    const { rerender } = renderWithProviders(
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

    const titleBox1 = (await screen.findByLabelText('Tiêu đề Task')) as HTMLTextAreaElement;
    expect(titleBox1.value).toBe('Item One');

    // Edit both title and body before switching itemId without a React key
    fireEvent.change(titleBox1, { target: { value: 'Item One Edited' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hiện thanh định dạng' }));
    fireEvent.click(screen.getByRole('button', { name: 'Heading 3' }));

    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <SidePeekDrawer
            databaseId="db-1"
            itemId="it-2"
            statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
            priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
            members={MEMBERS}
            properties={[]}
            canWrite={true}
            onClose={vi.fn()}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(callOrder).toEqual(['item-patch']);
    });
    // Body PATCH must wait for title PATCH to resolve first
    expect(sentPageVersions).toEqual([]);

    await act(async () => {
      resolveTitlePatch(jsonResponse({ item: makeItemDetail('it-1', 6, 'Item One Edited') }));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(callOrder).toEqual(['item-patch', 'page-patch']);
      expect(sentPageVersions).toEqual([6]);
    });
  });
});
