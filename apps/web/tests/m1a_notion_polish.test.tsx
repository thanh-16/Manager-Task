import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TipTapDoc } from '@teamdesk/shared';
import { RequireAuthGuard } from '../src/App';
import { AppShell } from '../src/components/AppShell';
import { CommandPalette } from '../src/components/CommandPalette';
import { EmojiIconPicker } from '../src/components/EmojiIconPicker';
import { ToastViewport } from '../src/components/ToastViewport';
import type { AuthSession, PageDetailDto } from '../src/lib/api';
import { DatabasePage } from '../src/pages/DatabasePage';
import { LoginPage } from '../src/pages/LoginPage';
import { PageEditorPage } from '../src/pages/PageEditorPage';
import { SpaceHomePage } from '../src/pages/SpaceHomePage';
import {
  SIDEBAR_WIDTH_STORAGE_KEY,
  THEME_STORAGE_KEY,
  useWorkspaceStore
} from '../src/store/useWorkspaceStore';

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
    ...ADMIN_SESSION.user,
    id: '44444444-4444-4444-8444-444444444444',
    email: 'viewer@teamdesk.local',
    displayName: 'Lan Phuong'
  },
  role: 'viewer'
};

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function makeDoc(text = 'Hello TeamDesk body'): TipTapDoc {
  return {
    type: 'doc',
    content: text
      ? [{ type: 'paragraph', content: [{ type: 'text', text }] }]
      : [{ type: 'paragraph' }]
  };
}

function makePageDetail(overrides?: Partial<PageDetailDto>): PageDetailDto {
  return {
    page: {
      id: 'pg-1',
      workspaceId: ADMIN_SESSION.workspace.id,
      spaceId: 'sp-1',
      parentPageId: null,
      title: 'Architecture Spec',
      icon: 'file-text',
      coverImage: null,
      coverPosition: 50,
      fullWidth: false,
      smallText: false,
      fontFamily: 'sans',
      position: 'a0',
      contentJson: makeDoc('Hello TeamDesk body'),
      plainText: 'Hello TeamDesk body',
      isLocked: false,
      rowVersion: 1,
      deletedAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      ...(overrides?.page ?? {})
    },
    breadcrumbs: overrides?.breadcrumbs ?? [],
    children: overrides?.children ?? [],
    hostedDatabases: overrides?.hostedDatabases ?? [],
    databaseItem: overrides?.databaseItem ?? null,
    databaseProperties: overrides?.databaseProperties
  };
}

function renderApp(ui: React.ReactElement, initialEntries = ['/']) {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false }
    }
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
}

describe('M1a Notion Polish & Quick Wins (F02–F08)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.dataset.theme = 'light';
    useWorkspaceStore.setState({
      session: ADMIN_SESSION,
      authChecked: true,
      isLoggingOut: false,
      activeSpaceId: 'sp-1',
      sidePeekPageId: null,
      sidebarOpen: true,
      sidebarWidth: 256,
      mobileDrawerOpen: false,
      commandPaletteOpen: false,
      wsConnected: true,
      presenceByRoom: {},
      theme: 'light',
      toasts: [],
      recentsByWorkspace: {}
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('F02 + F03 + F04 + F05 + F06: renders single unified 44px header, multi-expand Teamspaces, Favorites, Recents, Resize, Inline Rename + Icon, Dark Mode (1 workspace), and Undo Toast', async () => {
    let restoreCalled = false;
    let renamedPayload: Record<string, unknown> | null = null;
    let favoritesData = [
      {
        targetType: 'page',
        targetId: 'pg-1',
        title: 'Architecture Spec',
        icon: '🚀',
        spaceId: 'sp-1',
        databaseId: null,
        createdAt: '2026-01-01T00:00:00.000Z'
      }
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/workspaces')) {
        return jsonResponse({
          items: [
            {
              id: ADMIN_SESSION.workspace.id,
              name: ADMIN_SESSION.workspace.name,
              slug: ADMIN_SESSION.workspace.slug,
              role: 'admin',
              isCurrent: true
            }
          ]
        });
      }
      if (url.endsWith('/api/v1/spaces')) {
        return jsonResponse({
          items: [
            { id: 'sp-1', workspaceId: ADMIN_SESSION.workspace.id, name: 'Engineering', slug: 'engineering', icon: 'code', isPrivate: false, position: 'a0' },
            { id: 'sp-2', workspaceId: ADMIN_SESSION.workspace.id, name: 'Product', slug: 'product', icon: 'rocket', isPrivate: false, position: 'a1' }
          ]
        });
      }
      if (url.endsWith('/api/v1/spaces/sp-1/tree')) {
        return jsonResponse({
          space: { id: 'sp-1', name: 'Engineering', slug: 'engineering', icon: 'code', isPrivate: false, position: 'a0' },
          databases: [{ id: 'db-1', spaceId: 'sp-1', name: 'Sprint Board', icon: 'kanban', position: 'a0' }],
          pages: [
            {
              id: 'pg-1',
              spaceId: 'sp-1',
              parentPageId: null,
              title: 'Architecture Spec',
              icon: '🚀',
              position: 'a0',
              isLocked: false,
              rowVersion: 1,
              updatedAt: '2026-01-01T00:00:00.000Z'
            }
          ]
        });
      }
      if (url.endsWith('/api/v1/spaces/sp-2/tree')) {
        return jsonResponse({
          space: { id: 'sp-2', name: 'Product', slug: 'product', icon: 'rocket', isPrivate: false, position: 'a1' },
          databases: [],
          pages: [
            {
              id: 'pg-2',
              spaceId: 'sp-2',
              parentPageId: null,
              title: 'Q4 Roadmap',
              icon: '🎯',
              position: 'a0',
              isLocked: false,
              rowVersion: 1,
              updatedAt: '2026-01-01T00:00:00.000Z'
            }
          ]
        });
      }
      if (url.endsWith('/api/v1/favorites') && method === 'GET') {
        return jsonResponse({ favorites: favoritesData });
      }
      if (url.endsWith('/api/v1/favorites/page/pg-1') && method === 'DELETE') {
        favoritesData = [];
        return jsonResponse({ removed: true });
      }
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'GET') {
        return jsonResponse(makePageDetail({ page: { ...makePageDetail().page, icon: '🚀' } }));
      }
      if (url.endsWith('/api/v1/pages/pg-1/comments')) {
        return jsonResponse({ comments: [] });
      }
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'PATCH') {
        renamedPayload = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return jsonResponse({
          page: { ...makePageDetail().page, ...renamedPayload, rowVersion: 2 }
        });
      }
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'DELETE') {
        return jsonResponse({ deleted: true });
      }
      if (url.endsWith('/api/v1/pages/pg-1/restore') && method === 'POST') {
        restoreCalled = true;
        return jsonResponse({ restored: true });
      }
      return jsonResponse({});
    });

    const { container } = renderApp(
      <Routes>
        <Route path="/" element={<AppShell />}>
          <Route path="spaces/:spaceId" element={<div>Space Home</div>} />
          <Route path="pages/:pageId" element={<PageEditorPage />} />
        </Route>
      </Routes>,
      ['/pages/pg-1']
    );

    // F02: Exactly ONE <header> (single unified 44px top bar) with Breadcrumb showing actual parent Space name
    await screen.findByDisplayValue('Architecture Spec');
    const headers = container.querySelectorAll('header');
    expect(headers).toHaveLength(1);
    const breadcrumbNav = within(headers[0]!).getByRole('navigation', { name: 'Breadcrumb' });
    expect(breadcrumbNav).toBeInTheDocument();
    await waitFor(() => {
      expect(within(breadcrumbNav).getByRole('link', { name: 'Engineering' })).toBeInTheDocument();
    });
    expect(within(breadcrumbNav).queryByText('Không gian')).not.toBeInTheDocument();

    // F03: Favorites section renders as buttons (not duplicate links) & Teamspaces chevron multi-expands Product alongside Engineering
    const favRegion = await screen.findByRole('region', { name: 'Yêu thích' });
    expect(within(favRegion).getByRole('button', { name: 'Architecture Spec' })).toBeInTheDocument();
    expect(within(favRegion).queryByRole('link', { name: 'Architecture Spec' })).not.toBeInTheDocument();

    const expandProductBtn = screen.getByRole('button', { name: 'Mở rộng không gian' });
    fireEvent.click(expandProductBtn);
    await screen.findByRole('link', { name: 'Q4 Roadmap' });
    // Engineering remains expanded concurrently
    expect(screen.getByRole('link', { name: 'Architecture Spec' })).toBeInTheDocument();

    // Recents section records visited page pg-1
    const recentsRegion = await screen.findByRole('region', { name: 'Gần đây' });
    expect(within(recentsRegion).getByRole('button', { name: 'Architecture Spec' })).toBeInTheDocument();

    // Clicking Teamspace name button switches active space and focuses ONLY that space (preserves T1-05-02)
    fireEvent.click(screen.getByRole('button', { name: 'Product' }));
    await waitFor(() => {
      expect(screen.queryByRole('link', { name: 'Architecture Spec' })).not.toBeInTheDocument();
    });
    expect(screen.getByRole('link', { name: 'Q4 Roadmap' })).toBeInTheDocument();

    // Switch back to Engineering for Rename & Delete Undo Toast
    fireEvent.click(screen.getByRole('button', { name: 'Engineering' }));
    await screen.findByRole('link', { name: 'Architecture Spec' });

    // F04: Desktop sidebar resize handle clamps to [200, 420] and persists in localStorage
    const resizeHandle = screen.getByRole('separator', { name: 'Thay đổi độ rộng thanh bên' });
    fireEvent.mouseDown(resizeHandle, { clientX: 256 });
    fireEvent.mouseMove(window, { clientX: 520 });
    fireEvent.mouseUp(window);
    expect(useWorkspaceStore.getState().sidebarWidth).toBe(420);
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe('420');

    // F04: Anchored Inline Rename Popover updates title + icon via EmojiIconPicker
    fireEvent.click(screen.getByLabelText('Tùy chọn cho Architecture Spec'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đổi tên' }));
    const renameDialog = screen.getByRole('dialog', { name: 'Đổi tên trang' });
    const renameIconBtn = within(renameDialog).getByLabelText('Chọn biểu tượng trang');
    fireEvent.mouseDown(renameIconBtn);
    fireEvent.click(renameIconBtn);
    expect(screen.getByRole('dialog', { name: 'Chọn biểu tượng' })).toBeInTheDocument();
    fireEvent.mouseDown(renameIconBtn);
    fireEvent.click(renameIconBtn);
    expect(screen.queryByRole('dialog', { name: 'Chọn biểu tượng' })).not.toBeInTheDocument();
    fireEvent.mouseDown(renameIconBtn);
    fireEvent.click(renameIconBtn);
    const emojiDialog = screen.getByRole('dialog', { name: 'Chọn biểu tượng' });
    fireEvent.click(within(emojiDialog).getByRole('button', { name: 'Ý tưởng' }));
    fireEvent.change(within(renameDialog).getByPlaceholderText('Nhập tiêu đề trang mới...'), {
      target: { value: 'Renamed Spec' }
    });
    fireEvent.click(within(renameDialog).getByRole('button', { name: 'Lưu tên' }));
    await waitFor(() => {
      expect(renamedPayload).toMatchObject({ title: 'Renamed Spec', icon: '💡', rowVersion: 1 });
    });

    // F05: Workspace menu is accessible even with 1 workspace and toggles Dark Mode
    fireEvent.click(screen.getByLabelText('Chuyển Workspace'));
    fireEvent.click(screen.getByRole('button', { name: /Chuyển giao diện Tối/i }));
    expect(useWorkspaceStore.getState().theme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    // resetWorkspaceState preserves theme and sidebarWidth while clearing toasts
    act(() => {
      useWorkspaceStore.getState().pushToast({ message: 'Transient toast' });
      useWorkspaceStore.getState().resetWorkspaceState();
    });
    expect(useWorkspaceStore.getState().theme).toBe('dark');
    expect(useWorkspaceStore.getState().sidebarWidth).toBe(420);
    expect(useWorkspaceStore.getState().toasts).toEqual([]);

    // Restore session and verify F06 soft-delete Undo Toast calls api.restorePage
    act(() => {
      useWorkspaceStore.getState().setSession(ADMIN_SESSION);
    });
    fireEvent.click(screen.getByLabelText('Tùy chọn cho Architecture Spec'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Chuyển vào thùng rác' }));
    const undoBtn = await screen.findByRole('button', { name: 'Hoàn tác' });
    fireEvent.click(undoBtn);
    await waitFor(() => {
      expect(restoreCalled).toBe(true);
    });
  }, 15_000);

  it('F05: CommandPalette Quick Action toggles Dark Mode via keyboard Enter on "dark" search', async () => {
    useWorkspaceStore.getState().setCommandPaletteOpen(true);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ query: 'dark', items: [] }));

    renderApp(<CommandPalette />);
    const input = await screen.findByPlaceholderText(/Tìm tài liệu/i);
    fireEvent.change(input, { target: { value: 'dark' } });

    expect(screen.getByRole('button', { name: /Chuyển giao diện Tối/i })).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(useWorkspaceStore.getState().theme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(useWorkspaceStore.getState().commandPaletteOpen).toBe(false);
  });

  it('F07: EmojiIconPicker supports accent-insensitive Vietnamese search, remove, and Escape stopPropagation isolation', () => {
    const parentEscSpy = vi.fn();
    const onSelect = vi.fn();
    const onClose = vi.fn();

    render(
      <div onKeyDown={(e) => e.key === 'Escape' && parentEscSpy()}>
        <EmojiIconPicker open={true} value="🚀" onSelect={onSelect} onClose={onClose} />
      </div>
    );

    const searchInput = screen.getByLabelText('Tìm biểu tượng');
    fireEvent.change(searchInput, { target: { value: 'y tuong' } });
    expect(screen.getByRole('button', { name: 'Ý tưởng' })).toBeInTheDocument();

    fireEvent.keyDown(searchInput, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(parentEscSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Gỡ biểu tượng' }));
    expect(onSelect).toHaveBeenCalledWith(null);
  });

  it('F07 + F08: serializes concurrent title + appearance saves with zero 409 races, validates cover URL, moves focus on Enter/ArrowDown, and applies Page ••• menu settings', async () => {
    const patchResolvers: Array<(res: Response) => void> = [];
    const patchBodies: Array<Record<string, unknown>> = [];
    let currentVersion = 1;

    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'GET') {
        return Promise.resolve(jsonResponse(makePageDetail()));
      }
      if (url.endsWith('/api/v1/pages/pg-1/comments')) {
        return Promise.resolve(jsonResponse({ comments: [] }));
      }
      if (url.endsWith('/api/v1/favorites')) {
        return Promise.resolve(jsonResponse({ favorites: [] }));
      }
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        patchBodies.push(body);
        return new Promise<Response>((resolve) => {
          patchResolvers.push(resolve);
        });
      }
      return Promise.resolve(jsonResponse({}));
    });

    const { container } = renderApp(
      <>
        <Routes>
          <Route path="/pages/:pageId" element={<PageEditorPage />} />
        </Routes>
        <ToastViewport />
      </>,
      ['/pages/pg-1']
    );

    const titleTextarea = (await screen.findByLabelText('Tiêu đề trang')) as HTMLTextAreaElement;

    // F08: Enter & ArrowDown at end of title focus BlockEditor (.ProseMirror)
    titleTextarea.focus();
    titleTextarea.setSelectionRange(titleTextarea.value.length, titleTextarea.value.length);
    fireEvent.keyDown(titleTextarea, { key: 'Enter' });
    await waitFor(() => {
      expect(document.activeElement?.closest('.ProseMirror')).not.toBeNull();
    });

    // ArrowDown in middle of title does NOT steal focus prematurely
    titleTextarea.focus();
    titleTextarea.setSelectionRange(2, 2);
    fireEvent.keyDown(titleTextarea, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(titleTextarea);

    // ArrowDown at end moves focus into BlockEditor
    titleTextarea.setSelectionRange(titleTextarea.value.length, titleTextarea.value.length);
    fireEvent.keyDown(titleTextarea, { key: 'ArrowDown' });
    await waitFor(() => {
      expect(document.activeElement?.closest('.ProseMirror')).not.toBeNull();
    });

    // F07: Autosave race serialization — title PATCH #1 in-flight while user toggles Full Width -> queued PATCH #2 waits and uses rowVersion: 2
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.change(titleTextarea, { target: { value: 'Serialized Title' } });
    await act(async () => {
      vi.advanceTimersByTime(650);
    });
    vi.useRealTimers();

    expect(patchBodies).toHaveLength(1);
    expect(patchBodies[0]).toMatchObject({ title: 'Serialized Title', rowVersion: 1 });

    // Open Page ••• menu while PATCH #1 is still in flight and toggle Toàn chiều rộng + Serif + Chữ nhỏ
    fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn trang' }));
    expect(screen.getByText(/Đếm từ:/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Toàn chiều rộng' }));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Chữ nhỏ' }));
    fireEvent.click(screen.getByRole('button', { name: /Serif/i }));

    // Still ONLY 1 PATCH in flight (no concurrent race!)
    expect(patchBodies).toHaveLength(1);
    expect(container.querySelector('.teamdesk-page-small')).not.toBeNull();
    expect(container.querySelector('.font-serif')).not.toBeNull();

    // Settle PATCH #1 -> queued PATCH #2 immediately fires with rowVersion: 2 and all 3 appearance fields
    currentVersion = 2;
    await act(async () => {
      patchResolvers[0]?.(
        jsonResponse({
          page: { ...makePageDetail().page, title: 'Serialized Title', rowVersion: currentVersion }
        })
      );
    });

    await waitFor(() => {
      expect(patchBodies).toHaveLength(2);
    });
    expect(patchBodies[1]).toMatchObject({
      fullWidth: true,
      smallText: true,
      fontFamily: 'serif',
      rowVersion: 2
    });

    currentVersion = 3;
    await act(async () => {
      patchResolvers[1]?.(
        jsonResponse({
          page: {
            ...makePageDetail().page,
            title: 'Serialized Title',
            fullWidth: true,
            smallText: true,
            fontFamily: 'serif',
            rowVersion: currentVersion
          }
        })
      );
    });

    // F07: Cover Banner add + custom unsafe URL rejection + valid URL accept + remove
    fireEvent.click(screen.getByRole('button', { name: 'Thêm ảnh bìa' }));
    await waitFor(() => {
      expect(patchBodies).toHaveLength(3);
    });
    expect(patchBodies[2]).toMatchObject({ coverImage: 'gradient:ocean-blue', rowVersion: 3 });

    await act(async () => {
      patchResolvers[2]?.(
        jsonResponse({
          page: { ...makePageDetail().page, coverImage: 'gradient:ocean-blue', rowVersion: 4 }
        })
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Đổi ảnh bìa' }));
    fireEvent.click(screen.getByRole('button', { name: 'Liên kết' }));
    const urlInput = screen.getByLabelText('URL ảnh bìa');
    fireEvent.change(urlInput, { target: { value: 'javascript:alert(1)' } });
    fireEvent.click(screen.getByRole('button', { name: 'Áp dụng' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/URL ảnh bìa không hợp lệ/i);
    expect(patchBodies).toHaveLength(3);

    fireEvent.change(urlInput, { target: { value: 'https://images.example.com/cover.jpg' } });
    fireEvent.click(screen.getByRole('button', { name: 'Áp dụng' }));
    await waitFor(() => {
      expect(patchBodies).toHaveLength(4);
    });
    expect(patchBodies[3]).toMatchObject({
      coverImage: 'https://images.example.com/cover.jpg',
      rowVersion: 4
    });
  });

  it('F08: Viewer role sees read-only Page ••• menu (utilities & metadata visible, write actions hidden)', async () => {
    useWorkspaceStore.setState({ session: VIEWER_SESSION });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/pages/pg-1')) return jsonResponse(makePageDetail());
      if (url.endsWith('/api/v1/pages/pg-1/comments')) return jsonResponse({ comments: [] });
      if (url.endsWith('/api/v1/favorites')) return jsonResponse({ favorites: [] });
      return jsonResponse({});
    });

    renderApp(
      <Routes>
        <Route path="/pages/:pageId" element={<PageEditorPage />} />
      </Routes>,
      ['/pages/pg-1']
    );

    await screen.findByDisplayValue('Architecture Spec');
    expect(screen.queryByRole('button', { name: 'Thêm biểu tượng' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Thêm ảnh bìa' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn trang' }));
    expect(screen.getByRole('menuitem', { name: 'Sao chép liên kết' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Sao chép Markdown' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Xuất / In' })).toBeInTheDocument();
    expect(screen.getByText('Phiên bản v1')).toBeInTheDocument();
    expect(screen.getByRole('menuitemcheckbox', { name: 'Toàn chiều rộng' })).toBeDisabled();
    expect(screen.queryByRole('menuitem', { name: 'Khóa trang' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Xóa' })).not.toBeInTheDocument();
  });

  // ---- Round 2 Regression Tests (Defects 1–7) ----

  it('R2-2 (F02): Unified Top Bar Breadcrumb displays actual parent Space name ("Engineering") on DatabasePage', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/workspaces')) {
        return jsonResponse({
          items: [
            {
              id: ADMIN_SESSION.workspace.id,
              name: ADMIN_SESSION.workspace.name,
              slug: ADMIN_SESSION.workspace.slug,
              role: 'admin',
              isCurrent: true
            }
          ]
        });
      }
      if (url.endsWith('/api/v1/spaces')) {
        return jsonResponse({
          items: [
            {
              id: 'sp-1',
              workspaceId: ADMIN_SESSION.workspace.id,
              name: 'Engineering',
              slug: 'engineering',
              icon: 'code',
              isPrivate: false,
              position: 'a0'
            }
          ]
        });
      }
      if (url.endsWith('/api/v1/spaces/sp-1/tree')) {
        return jsonResponse({
          space: { id: 'sp-1', name: 'Engineering', slug: 'engineering', icon: 'code', isPrivate: false, position: 'a0' },
          databases: [{ id: 'db-1', spaceId: 'sp-1', name: 'Sprint Board', icon: 'kanban', position: 'a0' }],
          pages: []
        });
      }
      if (url.endsWith('/api/v1/favorites')) {
        return jsonResponse({ favorites: [] });
      }
      if (url.endsWith('/api/v1/members')) {
        return jsonResponse({ items: [] });
      }
      if (url.includes('/api/v1/databases/db-1')) {
        return jsonResponse({
          database: {
            id: 'db-1',
            workspaceId: ADMIN_SESSION.workspace.id,
            spaceId: 'sp-1',
            hostPageId: null,
            name: 'Sprint Board',
            description: '',
            icon: 'kanban',
            position: 'a0',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z'
          },
          properties: [],
          views: [
            {
              id: 'vw-1',
              databaseId: 'db-1',
              name: 'Kanban Board',
              type: 'board',
              position: 'a0',
              isDefault: true,
              filtersJson: [],
              sortsJson: [],
              visiblePropertyKeys: [],
              groupByPropertyId: null
            }
          ],
          items: [],
          total: 0,
          hasMore: false,
          nextCursor: null
        });
      }
      return jsonResponse({});
    });

    const { container } = renderApp(
      <Routes>
        <Route path="/" element={<AppShell />}>
          <Route path="databases/:databaseId" element={<DatabasePage />} />
        </Route>
      </Routes>,
      ['/databases/db-1']
    );

    const headers = container.querySelectorAll('header');
    expect(headers).toHaveLength(1);
    const breadcrumbNav = await within(headers[0]!).findByRole('navigation', { name: 'Breadcrumb' });
    await waitFor(() => {
      expect(within(breadcrumbNav).getByRole('link', { name: 'Engineering' })).toBeInTheDocument();
    });
    expect(within(breadcrumbNav).queryByText('Không gian')).not.toBeInTheDocument();
    expect(within(breadcrumbNav).getByText('Sprint Board')).toBeInTheDocument();
  });

  it('R2-3 (F07): Cover Banner refuses to mount <img> for unsafe javascript: and data:image/svg+xml server coverImage URLs', async () => {
    for (const unsafeUrl of [
      'javascript:alert(1)',
      'data:image/svg+xml,<svg onload=alert(1)>'
    ]) {
      vi.restoreAllMocks();
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith('/api/v1/pages/pg-1')) {
          return jsonResponse(
            makePageDetail({ page: { ...makePageDetail().page, coverImage: unsafeUrl } })
          );
        }
        if (url.endsWith('/api/v1/pages/pg-1/comments')) return jsonResponse({ comments: [] });
        if (url.endsWith('/api/v1/favorites')) return jsonResponse({ favorites: [] });
        return jsonResponse({});
      });

      const { container, unmount } = renderApp(
        <Routes>
          <Route path="/pages/:pageId" element={<PageEditorPage />} />
        </Routes>,
        ['/pages/pg-1']
      );

      await screen.findByDisplayValue('Architecture Spec');
      const banner = screen.getByTestId('page-cover-banner');
      expect(banner.tagName).toBe('DIV');
      expect(container.querySelectorAll('img')).toHaveLength(0);
      unmount();
    }
  });

  it('R2-4 (F03): Cross-user Recents isolation prevents User A private space recents from leaking to User B before and after spaces load', async () => {
    // User A records a private space page in Recents
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);
    useWorkspaceStore.getState().recordRecent(
      ADMIN_SESSION.workspace.id,
      {
        targetType: 'page',
        targetId: 'pg-secret',
        spaceId: 'sp-private',
        title: 'TOP SECRET SALARY DOC',
        icon: '🔒'
      },
      ADMIN_SESSION.user.id
    );

    // User A logs out -> resetWorkspaceState clears in-memory recentsByWorkspace
    useWorkspaceStore.getState().resetWorkspaceState();
    expect(useWorkspaceStore.getState().recentsByWorkspace).toEqual({});

    // User B logs in while /api/v1/spaces is initially pending
    useWorkspaceStore.getState().setSession(VIEWER_SESSION);

    let resolveSpaces!: (res: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/workspaces')) {
        return Promise.resolve(
          jsonResponse({
            items: [
              {
                id: VIEWER_SESSION.workspace.id,
                name: VIEWER_SESSION.workspace.name,
                slug: VIEWER_SESSION.workspace.slug,
                role: 'viewer',
                isCurrent: true
              }
            ]
          })
        );
      }
      if (url.endsWith('/api/v1/spaces')) {
        return new Promise<Response>((resolve) => {
          resolveSpaces = resolve;
        });
      }
      if (url.endsWith('/api/v1/spaces/sp-public/tree')) {
        return Promise.resolve(
          jsonResponse({
            space: { id: 'sp-public', name: 'Public', slug: 'public', icon: 'globe', isPrivate: false, position: 'a0' },
            databases: [],
            pages: []
          })
        );
      }
      if (url.endsWith('/api/v1/favorites')) {
        return Promise.resolve(jsonResponse({ favorites: [] }));
      }
      return Promise.resolve(jsonResponse({}));
    });

    renderApp(
      <Routes>
        <Route path="/" element={<AppShell />}>
          <Route index element={<div>Home</div>} />
        </Route>
      </Routes>,
      ['/']
    );

    // While /api/v1/spaces is still in-flight: User A's private page MUST NOT appear
    expect(screen.queryByText('TOP SECRET SALARY DOC')).not.toBeInTheDocument();

    // Even if User B previously had an entry for sp-private in their own storage before being revoked,
    // it MUST NOT render before spacesQuery.isSuccess
    act(() => {
      useWorkspaceStore.getState().recordRecent(
        VIEWER_SESSION.workspace.id,
        {
          targetType: 'page',
          targetId: 'pg-revoked',
          spaceId: 'sp-private',
          title: 'REVOKED PRIVATE DOC',
          icon: '🔒'
        },
        VIEWER_SESSION.user.id
      );
    });
    expect(screen.queryByText('REVOKED PRIVATE DOC')).not.toBeInTheDocument();

    // Resolve spaces with only sp-public -> neither private title appears
    await act(async () => {
      resolveSpaces(
        jsonResponse({
          items: [
            {
              id: 'sp-public',
              workspaceId: VIEWER_SESSION.workspace.id,
              name: 'Public',
              slug: 'public',
              icon: 'globe',
              isPrivate: false,
              position: 'a0'
            }
          ]
        })
      );
    });

    await screen.findByRole('button', { name: 'Public' });
    expect(screen.queryByText('TOP SECRET SALARY DOC')).not.toBeInTheDocument();
    expect(screen.queryByText('REVOKED PRIVATE DOC')).not.toBeInTheDocument();
  });

  it('R2-1 (T3-14): Logout from private space when WS 1008 fires before api.logout() resolves redirects cleanly to /login without ?returnTo=', async () => {
    let resolveLogout!: (res: Response) => void;
    let capturedLocation = '';

    function LocationSpy() {
      const loc = useLocation();
      capturedLocation = `${loc.pathname}${loc.search}`;
      return null;
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/auth/logout') && method === 'POST') {
        return new Promise<Response>((resolve) => {
          resolveLogout = resolve;
        });
      }
      if (url.endsWith('/api/v1/workspaces')) {
        return Promise.resolve(
          jsonResponse({
            items: [
              {
                id: ADMIN_SESSION.workspace.id,
                name: ADMIN_SESSION.workspace.name,
                slug: ADMIN_SESSION.workspace.slug,
                role: 'admin',
                isCurrent: true
              }
            ]
          })
        );
      }
      if (url.endsWith('/api/v1/spaces')) {
        return Promise.resolve(
          jsonResponse({
            items: [
              {
                id: 'sp-priv',
                workspaceId: ADMIN_SESSION.workspace.id,
                name: 'Private Vault',
                slug: 'private-vault',
                icon: 'lock',
                isPrivate: true,
                position: 'a0'
              }
            ]
          })
        );
      }
      if (url.endsWith('/api/v1/spaces/sp-priv/tree')) {
        return Promise.resolve(
          jsonResponse({
            space: { id: 'sp-priv', name: 'Private Vault', slug: 'private-vault', icon: 'lock', isPrivate: true, position: 'a0' },
            databases: [],
            pages: []
          })
        );
      }
      if (url.endsWith('/api/v1/favorites')) {
        return Promise.resolve(jsonResponse({ favorites: [] }));
      }
      return Promise.resolve(jsonResponse({}));
    });

    useWorkspaceStore.setState({ activeSpaceId: 'sp-priv' });

    renderApp(
      <>
        <LocationSpy />
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/"
            element={
              <RequireAuthGuard>
                <AppShell />
              </RequireAuthGuard>
            }
          >
            <Route path="spaces/:spaceId" element={<SpaceHomePage />} />
          </Route>
        </Routes>
      </>,
      ['/spaces/sp-priv']
    );

    await screen.findByRole('button', { name: 'Private Vault' });

    // Click Logout -> sets isLoggingOut = true before POST /api/v1/auth/logout resolves
    fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }));
    await waitFor(() => {
      expect(typeof resolveLogout).toBe('function');
    });

    // Simulate WS 1008 Session revoked arriving BEFORE api.logout() HTTP response resolves
    act(() => {
      useWorkspaceStore.getState().resetWorkspaceState();
    });

    // RequireAuthGuard must redirect cleanly to /login with ZERO ?returnTo=/spaces/sp-priv
    await waitFor(() => {
      expect(capturedLocation).toBe('/login');
    });
    expect(capturedLocation).not.toContain('returnTo');
    expect(capturedLocation).not.toContain('sp-priv');

    // Settle api.logout() HTTP response afterwards
    await act(async () => {
      resolveLogout(jsonResponse({ ok: true }));
    });
    expect(capturedLocation).toBe('/login');
  });

  it('R2-5 (F04): Mobile Drawer + openNodeMenu Escape closes ONLY openNodeMenu and keeps mobileDrawerOpen true', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/workspaces')) {
        return jsonResponse({
          items: [
            {
              id: ADMIN_SESSION.workspace.id,
              name: ADMIN_SESSION.workspace.name,
              slug: ADMIN_SESSION.workspace.slug,
              role: 'admin',
              isCurrent: true
            }
          ]
        });
      }
      if (url.endsWith('/api/v1/spaces')) {
        return jsonResponse({
          items: [
            { id: 'sp-1', workspaceId: ADMIN_SESSION.workspace.id, name: 'Engineering', slug: 'engineering', icon: 'code', isPrivate: false, position: 'a0' }
          ]
        });
      }
      if (url.endsWith('/api/v1/spaces/sp-1/tree')) {
        return jsonResponse({
          space: { id: 'sp-1', name: 'Engineering', slug: 'engineering', icon: 'code', isPrivate: false, position: 'a0' },
          databases: [],
          pages: [
            {
              id: 'pg-1',
              spaceId: 'sp-1',
              parentPageId: null,
              title: 'Spec Doc',
              icon: 'file-text',
              position: 'a0',
              isLocked: false,
              rowVersion: 1,
              updatedAt: '2026-01-01T00:00:00.000Z'
            }
          ]
        });
      }
      if (url.endsWith('/api/v1/favorites')) return jsonResponse({ favorites: [] });
      return jsonResponse({});
    });

    renderApp(
      <Routes>
        <Route path="/" element={<AppShell />}>
          <Route index element={<div>Home</div>} />
        </Route>
      </Routes>,
      ['/']
    );

    await screen.findAllByLabelText('Tùy chọn cho Spec Doc');

    // Open Mobile Drawer cleanly after mount (simulating mobile user clicking hamburger)
    fireEvent.click(screen.getByRole('button', { name: 'Mở menu điều hướng' }));
    expect(useWorkspaceStore.getState().mobileDrawerOpen).toBe(true);

    // Click node menu trigger inside the Mobile Drawer
    const mobileDialog = screen.getByRole('dialog', { name: 'Menu điều hướng' });
    fireEvent.click(within(mobileDialog).getByLabelText('Tùy chọn cho Spec Doc'));
    expect(screen.getByRole('menu', { name: 'Tùy chọn cho Spec Doc' })).toBeInTheDocument();

    // First Escape closes ONLY the node context menu, leaving Mobile Drawer open
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('menu', { name: 'Tùy chọn cho Spec Doc' })).not.toBeInTheDocument();
    });
    expect(useWorkspaceStore.getState().mobileDrawerOpen).toBe(true);

    // Second Escape closes the Mobile Drawer cleanly
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(useWorkspaceStore.getState().mobileDrawerOpen).toBe(false);
    });
  });

  it('R2-6 (F04/F07): Clicking Cover Picker and Emoji Icon Picker trigger buttons twice (mouseDown + click) cleanly toggles open then closed', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/pages/pg-1')) {
        return jsonResponse(
          makePageDetail({
            page: {
              ...makePageDetail().page,
              icon: '🚀',
              coverImage: 'gradient:ocean-blue'
            }
          })
        );
      }
      if (url.endsWith('/api/v1/pages/pg-1/comments')) return jsonResponse({ comments: [] });
      if (url.endsWith('/api/v1/favorites')) return jsonResponse({ favorites: [] });
      return jsonResponse({});
    });

    renderApp(
      <Routes>
        <Route path="/pages/:pageId" element={<PageEditorPage />} />
      </Routes>,
      ['/pages/pg-1']
    );

    await screen.findByDisplayValue('Architecture Spec');

    // Cover Picker trigger toggle (mouseDown + click opens, second mouseDown + click closes)
    const coverBtn = screen.getByRole('button', { name: 'Đổi ảnh bìa' });
    fireEvent.mouseDown(coverBtn);
    fireEvent.click(coverBtn);
    expect(screen.getByRole('dialog', { name: 'Chọn ảnh bìa' })).toBeInTheDocument();

    fireEvent.mouseDown(coverBtn);
    fireEvent.click(coverBtn);
    expect(screen.queryByRole('dialog', { name: 'Chọn ảnh bìa' })).not.toBeInTheDocument();

    // Page Emoji Icon Picker trigger toggle (mouseDown + click opens, second mouseDown + click closes)
    const iconBtn = screen.getByRole('button', { name: 'Đổi biểu tượng trang' });
    fireEvent.mouseDown(iconBtn);
    fireEvent.click(iconBtn);
    expect(screen.getByRole('dialog', { name: 'Chọn biểu tượng' })).toBeInTheDocument();

    fireEvent.mouseDown(iconBtn);
    fireEvent.click(iconBtn);
    expect(screen.queryByRole('dialog', { name: 'Chọn biểu tượng' })).not.toBeInTheDocument();
  });

  it('R2-7 (F06): ToastViewport same-tick double-click on Hoàn tác invokes action.onClick exactly once', async () => {
    let resolveUndo!: () => void;
    const undoSpy = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveUndo = resolve;
        })
    );

    useWorkspaceStore.getState().pushToast({
      message: 'Đã chuyển "Spec Doc" vào thùng rác',
      variant: 'info',
      action: {
        label: 'Hoàn tác',
        onClick: undoSpy
      }
    });

    render(<ToastViewport />);
    const undoBtn = screen.getByRole('button', { name: 'Hoàn tác' });

    // Dispatch two raw synchronous click events within the same React tick
    act(() => {
      undoBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      undoBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(undoSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveUndo();
    });
    expect(undoSpy).toHaveBeenCalledTimes(1);
  });

  // ---- Round 3 Regression Tests (Challenger 1 Findings) ----

  it('R3-1 (F06): ToastViewport keeps Hoàn tác mounted & enabled for retry after transient error and pauses auto-dismiss while running', async () => {
    vi.useFakeTimers();
    let attempt = 0;
    let resolveSecondAttempt!: () => void;

    const flakyUndo = vi.fn(() => {
      attempt += 1;
      if (attempt === 1) {
        return Promise.reject(new Error('Transient 503'));
      }
      return new Promise<void>((resolve) => {
        resolveSecondAttempt = resolve;
      });
    });

    useWorkspaceStore.getState().pushToast({
      message: 'Đã chuyển "Spec Doc" vào thùng rác',
      variant: 'info',
      durationMs: 2000,
      action: {
        label: 'Hoàn tác',
        onClick: flakyUndo
      }
    });

    render(<ToastViewport />);

    // First click rejects with Transient 503 -> error toast appears AND Hoàn tác stays mounted & re-enabled
    const undoBtn = screen.getByRole('button', { name: 'Hoàn tác' });
    await act(async () => {
      fireEvent.click(undoBtn);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(flakyUndo).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Transient 503')).toBeInTheDocument();
    const retryBtn = screen.getByRole('button', { name: 'Hoàn tác' });
    expect(retryBtn).not.toBeDisabled();

    // Second click starts slow restore -> auto-dismiss timer MUST pause while in flight
    fireEvent.click(retryBtn);
    expect(flakyUndo).toHaveBeenCalledTimes(2);
    expect(retryBtn).toBeDisabled();

    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    // Still mounted while async restore is running
    expect(screen.getByRole('button', { name: 'Hoàn tác' })).toBeInTheDocument();

    // Resolve second attempt -> Undo toast cleanly dismisses
    await act(async () => {
      resolveSecondAttempt();
      await Promise.resolve();
    });
    expect(screen.queryByRole('button', { name: 'Hoàn tác' })).not.toBeInTheDocument();
  });

  it('R3-2 (T3-14 / Auth): Stale api.logout() resolving after WS 1008 + /login does NOT clobber same-user re-login and does NOT strip ?returnTo=', async () => {
    // Sub-case (a): Same-user re-login with new session object is preserved when old api.logout() resolves
    let resolveLogoutA!: (res: Response) => void;
    let capturedLocationA = '';
    let navA!: ReturnType<typeof useNavigate>;

    function RouterSpyA() {
      const loc = useLocation();
      navA = useNavigate();
      capturedLocationA = `${loc.pathname}${loc.search}`;
      return null;
    }

    const mockAuthFetch = (onLogout: (resolve: (res: Response) => void) => void) =>
      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/api/v1/auth/logout') && method === 'POST') {
          return new Promise<Response>((resolve) => {
            onLogout(resolve);
          });
        }
        if (url.endsWith('/api/v1/workspaces')) {
          return Promise.resolve(
            jsonResponse({
              items: [
                {
                  id: ADMIN_SESSION.workspace.id,
                  name: ADMIN_SESSION.workspace.name,
                  slug: ADMIN_SESSION.workspace.slug,
                  role: 'admin',
                  isCurrent: true
                }
              ]
            })
          );
        }
        if (url.endsWith('/api/v1/spaces')) {
          return Promise.resolve(
            jsonResponse({
              items: [
                {
                  id: 'sp-priv',
                  workspaceId: ADMIN_SESSION.workspace.id,
                  name: 'Private Vault',
                  slug: 'private-vault',
                  icon: 'lock',
                  isPrivate: true,
                  position: 'a0'
                }
              ]
            })
          );
        }
        if (url.endsWith('/api/v1/spaces/sp-priv/tree')) {
          return Promise.resolve(
            jsonResponse({
              space: {
                id: 'sp-priv',
                name: 'Private Vault',
                slug: 'private-vault',
                icon: 'lock',
                isPrivate: true,
                position: 'a0'
              },
              databases: [],
              pages: []
            })
          );
        }
        if (url.endsWith('/api/v1/favorites')) {
          return Promise.resolve(jsonResponse({ favorites: [] }));
        }
        return Promise.resolve(jsonResponse({}));
      });

    mockAuthFetch((resolve) => {
      resolveLogoutA = resolve;
    });
    useWorkspaceStore.setState({ session: { ...ADMIN_SESSION }, activeSpaceId: 'sp-priv', isLoggingOut: false });

    const firstRender = renderApp(
      <>
        <RouterSpyA />
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/"
            element={
              <RequireAuthGuard>
                <AppShell />
              </RequireAuthGuard>
            }
          >
            <Route index element={<div>Home</div>} />
            <Route path="spaces/:spaceId" element={<SpaceHomePage />} />
            <Route path="pages/:pageId" element={<div>Page View</div>} />
          </Route>
        </Routes>
      </>,
      ['/spaces/sp-priv']
    );

    await screen.findByRole('button', { name: 'Private Vault' });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }));
    await waitFor(() => expect(typeof resolveLogoutA).toBe('function'));

    // WS 1008 fires -> lands on /login (which resets isLoggingOut = false)
    act(() => {
      useWorkspaceStore.getState().resetWorkspaceState();
    });
    await waitFor(() => expect(capturedLocationA).toBe('/login'));

    // Same user (User 1) logs back in with a fresh session object and returns to /
    const freshSession: AuthSession = {
      ...ADMIN_SESSION,
      user: { ...ADMIN_SESSION.user },
      workspace: { ...ADMIN_SESSION.workspace }
    };
    act(() => {
      useWorkspaceStore.getState().setSession(freshSession);
      navA('/');
    });
    await waitFor(() => expect(capturedLocationA).toBe('/'));

    // Stale api.logout() resolves now -> MUST NOT wipe User 1's new session or redirect to /login
    await act(async () => {
      resolveLogoutA(jsonResponse({ ok: true }));
    });
    expect(useWorkspaceStore.getState().session).toBe(freshSession);
    expect(useWorkspaceStore.getState().session?.user.id).toBe(ADMIN_SESSION.user.id);
    expect(capturedLocationA).toBe('/');
    firstRender.unmount();

    // Sub-case (b): Unauthenticated deep-link to /pages/some-id preserves ?returnTo= when old api.logout() resolves
    vi.restoreAllMocks();
    let resolveLogoutB!: (res: Response) => void;
    let capturedLocationB = '';
    let navB!: ReturnType<typeof useNavigate>;

    function RouterSpyB() {
      const loc = useLocation();
      navB = useNavigate();
      capturedLocationB = `${loc.pathname}${loc.search}`;
      return null;
    }

    mockAuthFetch((resolve) => {
      resolveLogoutB = resolve;
    });
    useWorkspaceStore.setState({ session: { ...ADMIN_SESSION }, activeSpaceId: 'sp-priv', isLoggingOut: false });

    renderApp(
      <>
        <RouterSpyB />
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/"
            element={
              <RequireAuthGuard>
                <AppShell />
              </RequireAuthGuard>
            }
          >
            <Route index element={<div>Home</div>} />
            <Route path="spaces/:spaceId" element={<SpaceHomePage />} />
            <Route path="pages/:pageId" element={<div>Page View</div>} />
          </Route>
        </Routes>
      </>,
      ['/spaces/sp-priv']
    );

    await screen.findByRole('button', { name: 'Private Vault' });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }));
    await waitFor(() => expect(typeof resolveLogoutB).toBe('function'));

    act(() => {
      useWorkspaceStore.getState().resetWorkspaceState();
    });
    await waitFor(() => expect(capturedLocationB).toBe('/login'));

    // Unauthenticated user navigates to /pages/some-id -> lands on /login?returnTo=%2Fpages%2Fsome-id
    act(() => {
      navB('/pages/some-id');
    });
    await waitFor(() => expect(capturedLocationB).toBe('/login?returnTo=%2Fpages%2Fsome-id'));

    // Stale api.logout() resolves now -> MUST NOT strip ?returnTo=
    await act(async () => {
      resolveLogoutB(jsonResponse({ ok: true }));
    });
    expect(capturedLocationB).toBe('/login?returnTo=%2Fpages%2Fsome-id');
  });

  it('R3-3 (F07): Whitespace-padded gradient coverImage ("   gradient:ocean-blue   ") renders as preset gradient DIV with 0 <img> elements', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/pages/pg-1')) {
        return jsonResponse(
          makePageDetail({
            page: { ...makePageDetail().page, coverImage: '   gradient:ocean-blue   ' }
          })
        );
      }
      if (url.endsWith('/api/v1/pages/pg-1/comments')) return jsonResponse({ comments: [] });
      if (url.endsWith('/api/v1/favorites')) return jsonResponse({ favorites: [] });
      return jsonResponse({});
    });

    const { container } = renderApp(
      <Routes>
        <Route path="/pages/:pageId" element={<PageEditorPage />} />
      </Routes>,
      ['/pages/pg-1']
    );

    await screen.findByDisplayValue('Architecture Spec');
    const banner = screen.getByTestId('page-cover-banner');
    expect(banner.tagName).toBe('DIV');
    expect(banner.style.backgroundImage).toContain('#2383e2');
    expect(container.querySelectorAll('img')).toHaveLength(0);
  });
});
