import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthSession, SearchHitDto, SpaceDto } from '../src/lib/api';
import { AppShell } from '../src/components/AppShell';
import {
  CommandPalette,
  highlightSearchText,
  normalizeSearchText
} from '../src/components/CommandPalette';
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

const SPACES: SpaceDto[] = [
  { id: '10000000-0000-4000-8000-000000000001', name: 'Engineering', icon: 'code', isPrivate: false },
  { id: '10000000-0000-4000-8000-000000000002', name: 'Product', icon: 'rocket', isPrivate: false }
];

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

function RouteEcho() {
  const loc = useLocation();
  return <div data-testid="route-echo">{`${loc.pathname}${loc.search}`}</div>;
}

describe('M3c — F33 Upgraded Command Palette UI', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    useWorkspaceStore.setState({
      session: ADMIN_SESSION,
      authChecked: true,
      activeSpaceId: SPACES[0]!.id,
      theme: 'light',
      commandPaletteOpen: true,
      toasts: []
    });
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. Safe <mark> Highlighting Pure Unit Tests
  // =========================================================================
  describe('highlightSearchText & normalizeSearchText', () => {
    it('handles case-insensitive matching, Vietnamese diacritics, đ/Đ, NFD text, and astral emoji surrogate pairs cleanly', () => {
      expect(normalizeSearchText('Đặc tả Đường Ống')).toBe('dac ta duong ong');

      // Case-insensitive preserving original casing
      const { container: c1 } = render(<>{highlightSearchText('NavHitOne', 'navhit')}</>);
      expect(c1.textContent).toBe('NavHitOne');
      expect(c1.querySelector('mark')?.textContent).toBe('NavHit');

      // Vietnamese diacritics + đ/Đ + emoji surrogate pair intact (contiguous phrase & multi-token)
      const vnPhrase = '🚀 Đặc tả đường ống Cổng Thanh Toán';
      const { container: c2 } = render(<>{highlightSearchText(vnPhrase, 'dac ta duong ong')}</>);
      expect(c2.textContent).toBe(vnPhrase);
      const marks = Array.from(c2.querySelectorAll('mark')).map((m) => m.textContent);
      expect(marks).toContain('Đặc tả đường ống');

      const { container: c2b } = render(<>{highlightSearchText(vnPhrase, 'cong thanh toan')}</>);
      expect(c2b.textContent).toBe(vnPhrase);
      expect(c2b.querySelector('mark')?.textContent).toBe('Cổng Thanh Toán');

      // NFD decomposed Vietnamese text
      const nfdText = 'Co\u0302\u0309ng Thanh Toa\u0301n';
      const { container: c3 } = render(<>{highlightSearchText(nfdText, 'cong thanh toan')}</>);
      expect(c3.textContent).toBe(nfdText);
      expect(c3.querySelector('mark')?.textContent).toBe(nfdText);
    });

    it('treats regex metacharacters literally (no ReDoS/crash) and escapes XSS payloads strictly as text', () => {
      const metaText = 'Auth (OAuth2) [v2] + $.*\\? flow';
      const { container: c1 } = render(<>{highlightSearchText(metaText, '(OAuth2) [v2] + $.*\\?')}</>);
      expect(c1.textContent).toBe(metaText);
      expect(c1.querySelector('mark')?.textContent).toBe('(OAuth2) [v2] + $.*\\?');

      const xssText = '<script>alert(1)</script> and <img src=x onerror=alert(2)>';
      const { container: c2 } = render(<>{highlightSearchText(xssText, 'script onerror')}</>);
      expect(c2.querySelector('script')).toBeNull();
      expect(c2.querySelector('img')).toBeNull();
      expect(c2.textContent).toBe(xssText);
      const xssMarks = Array.from(c2.querySelectorAll('mark')).map((m) => m.textContent);
      expect(xssMarks).toEqual(['script', 'script', 'onerror']);
    });
  });

  // =========================================================================
  // 2. Single <input> Invariant, Filter Wiring, Breadcrumbs & Reset
  // =========================================================================
  describe('Single <input> Contract, Filter Chips, Breadcrumbs & Close Reset', () => {
    it('maintains strictly 1 <input> element across all filter combinations, sends exact query params, renders breadcrumbs, and resets on close', async () => {
      const requestedUrls: string[] = [];
      const hits: SearchHitDto[] = [
        {
          kind: 'task',
          id: 'it-1',
          itemId: 'it-1',
          databaseId: 'db-1',
          pageId: 'pg-task-1',
          spaceId: SPACES[0]!.id,
          spaceName: 'Engineering',
          databaseName: 'Sprint Tasks',
          title: 'Triển khai Cổng Thanh Toán',
          snippet: 'Tối ưu API cổng thanh toán',
          statusKey: 'in_progress',
          updatedAt: '2026-01-01T00:00:00.000Z'
        },
        {
          kind: 'page',
          id: 'pg-2',
          pageId: 'pg-2',
          spaceId: SPACES[1]!.id,
          // Omit spaceName to verify fallback lookup via spaces prop
          title: 'Tài liệu sản phẩm',
          snippet: 'Mô tả roadmap',
          updatedAt: '2026-01-01T00:00:00.000Z'
        }
      ];

      globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        const parsed = new URL(url, 'http://localhost');
        return jsonResponse({ query: parsed.searchParams.get('q') ?? '', items: hits });
      });

      const qc = makeQueryClient();
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <CommandPalette
              spaces={SPACES}
              activeSpaceId={SPACES[0]!.id}
              canWrite={true}
              onCreatePage={vi.fn()}
              onOpenTemplates={vi.fn()}
            />
          </MemoryRouter>
        </QueryClientProvider>
      );

      const dialog = await screen.findByRole('dialog', {
        name: 'Tìm kiếm nhanh tài liệu và task'
      });

      // STRICT single <input> invariant before filters
      expect(dialog.querySelectorAll('input')).toHaveLength(1);

      // Verify breadcrumbs (Task shows spaceName + databaseName; Page falls back to spaces map)
      await waitFor(() => {
        const crumbs = within(dialog).getAllByTestId('search-hit-breadcrumb');
        expect(crumbs).toHaveLength(2);
        expect(crumbs[0]).toHaveTextContent('Engineering');
        expect(crumbs[0]).toHaveTextContent('Sprint Tasks');
        expect(crumbs[1]).toHaveTextContent('Product');
      });

      // Toggle Kind -> Công việc (task)
      fireEvent.click(within(dialog).getByRole('button', { name: 'Công việc' }));
      await waitFor(() => {
        expect(requestedUrls.some((u) => u.includes('kind=task'))).toBe(true);
      });

      // Toggle Chỉ tiêu đề -> titleOnly=true
      const titleOnlyBtn = within(dialog).getByRole('button', { name: 'Chỉ tiêu đề' });
      fireEvent.click(titleOnlyBtn);
      expect(titleOnlyBtn).toHaveAttribute('aria-pressed', 'true');
      await waitFor(() => {
        expect(requestedUrls.some((u) => u.includes('kind=task') && u.includes('titleOnly=true'))).toBe(true);
      });

      // Toggle Space chip -> Engineering
      fireEvent.click(within(dialog).getByRole('button', { name: 'Engineering' }));
      await waitFor(() => {
        expect(
          requestedUrls.some(
            (u) =>
              u.includes(`spaceId=${SPACES[0]!.id}`) &&
              u.includes('kind=task') &&
              u.includes('titleOnly=true')
          )
        ).toBe(true);
      });

      // Type Vietnamese unaccented query -> <mark> highlights accented title & snippet
      const input = within(dialog).getByPlaceholderText(/Tìm tài liệu/i);
      fireEvent.change(input, { target: { value: 'cong thanh toan' } });
      await waitFor(() => {
        expect(requestedUrls.some((u) => u.includes('q=cong+thanh+toan'))).toBe(true);
      });
      await waitFor(() => {
        const marks = Array.from(dialog.querySelectorAll('mark')).map((m) => m.textContent);
        expect(marks).toContain('Cổng Thanh Toán');
      });

      // STRICT single <input> invariant STILL holds after activating every filter
      expect(dialog.querySelectorAll('input')).toHaveLength(1);

      // Click Đặt lại clears all filters
      fireEvent.click(within(dialog).getByRole('button', { name: 'Đặt lại' }));
      expect(titleOnlyBtn).toHaveAttribute('aria-pressed', 'false');
      expect(within(dialog).getByRole('button', { name: 'Tất cả' })).toHaveAttribute('aria-pressed', 'true');
      expect(within(dialog).getByRole('button', { name: 'Tất cả không gian' })).toHaveAttribute('aria-pressed', 'true');

      // Re-activate filter, close & reopen palette -> resets cleanly
      fireEvent.click(within(dialog).getByRole('button', { name: 'Trang' }));
      act(() => {
        useWorkspaceStore.getState().setCommandPaletteOpen(false);
      });
      act(() => {
        useWorkspaceStore.getState().setCommandPaletteOpen(true);
      });
      const reopened = await screen.findByRole('dialog', {
        name: 'Tìm kiếm nhanh tài liệu và task'
      });
      expect(within(reopened).getByRole('button', { name: 'Tất cả' })).toHaveAttribute('aria-pressed', 'true');
      expect(within(reopened).getByRole('button', { name: 'Chỉ tiêu đề' })).toHaveAttribute('aria-pressed', 'false');
    });
  });

  // =========================================================================
  // 3. Quick Actions, Unified Keyboard Nav, Enter-on-Button Guard & Viewer RBAC
  // =========================================================================
  describe('Quick Actions, Keyboard Nav & Viewer RBAC', () => {
    it('supports unified ArrowDown/ArrowUp across hits & Quick Actions, guards Enter on focused buttons, and hides Tạo trang mới for Viewers', async () => {
      const onCreatePage = vi.fn();
      const onOpenTemplates = vi.fn();
      const onOpenTrash = vi.fn();
      const onToggleTheme = vi.fn();

      const singleHit: SearchHitDto = {
        kind: 'page',
        id: 'pg-only',
        pageId: 'pg-only',
        spaceId: SPACES[0]!.id,
        spaceName: 'Engineering',
        title: 'Only Doc',
        snippet: 'Hello',
        updatedAt: '2026-01-01T00:00:00.000Z'
      };

      globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse({ query: '', items: [singleHit] }));

      const qc = makeQueryClient();
      const { rerender } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <CommandPalette
              spaces={SPACES}
              activeSpaceId={SPACES[0]!.id}
              canWrite={true}
              onCreatePage={onCreatePage}
              onOpenTemplates={onOpenTemplates}
              onOpenTrash={onOpenTrash}
              onToggleTheme={onToggleTheme}
            />
          </MemoryRouter>
        </QueryClientProvider>
      );

      const dialog = await screen.findByRole('dialog', {
        name: 'Tìm kiếm nhanh tài liệu và task'
      });
      await within(dialog).findByText('Only Doc');

      // All 4 Quick Actions visible for Admin
      expect(within(dialog).getByRole('button', { name: /Tạo trang mới/i })).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: /Chuyển giao diện Tối/i })).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: /Mở Kho mẫu/i })).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: /Mở Thùng rác/i })).toBeInTheDocument();

      // Enter while Tab-focused on a filter button MUST NOT hijack to open hit
      const pageKindBtn = within(dialog).getByRole('button', { name: 'Trang' });
      pageKindBtn.focus();
      fireEvent.keyDown(pageKindBtn, { key: 'Enter' });
      expect(useWorkspaceStore.getState().commandPaletteOpen).toBe(true);
      expect(onCreatePage).not.toHaveBeenCalled();

      // Unified ArrowDown from hit (index 0) -> Quick Action 0 ("Tạo trang mới", index 1) -> Enter runs onCreatePage
      const input = within(dialog).getByPlaceholderText(/Tìm tài liệu/i);
      input.focus();
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      expect(within(dialog).getByRole('button', { name: /Tạo trang mới/i })).toHaveClass('bg-accent-soft');
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(onCreatePage).toHaveBeenCalledTimes(1);
      expect(useWorkspaceStore.getState().commandPaletteOpen).toBe(false);

      // Reopen as Viewer -> "Tạo trang mới" is HIDDEN while Theme/Templates/Trash remain visible
      act(() => {
        useWorkspaceStore.setState({ session: VIEWER_SESSION, commandPaletteOpen: true });
      });
      rerender(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <CommandPalette
              spaces={SPACES}
              activeSpaceId={SPACES[0]!.id}
              canWrite={false}
              onCreatePage={onCreatePage}
              onOpenTemplates={onOpenTemplates}
              onOpenTrash={onOpenTrash}
              onToggleTheme={onToggleTheme}
            />
          </MemoryRouter>
        </QueryClientProvider>
      );

      const viewerDialog = await screen.findByRole('dialog', {
        name: 'Tìm kiếm nhanh tài liệu và task'
      });
      expect(within(viewerDialog).queryByRole('button', { name: /Tạo trang mới/i })).not.toBeInTheDocument();
      expect(within(viewerDialog).getByRole('button', { name: /Chuyển giao diện Tối/i })).toBeInTheDocument();
      expect(within(viewerDialog).getByRole('button', { name: /Mở Kho mẫu/i })).toBeInTheDocument();
      expect(within(viewerDialog).getByRole('button', { name: /Mở Thùng rác/i })).toBeInTheDocument();
    });

    it('excludes stale cached hits when refetch fails with HTTP 500 so Quick Action 0 stays highlighted and Enter runs Quick Action 0 instead of navigating to a ghost hit', async () => {
      const onCreatePage = vi.fn();
      const ghostHit: SearchHitDto = {
        kind: 'page',
        id: 'pg-ghost',
        pageId: 'pg-ghost',
        spaceId: SPACES[0]!.id,
        spaceName: 'Engineering',
        title: 'Ghost Cached Doc',
        snippet: 'Stale snippet',
        updatedAt: '2026-01-01T00:00:00.000Z'
      };

      let shouldFail = false;
      globalThis.fetch = vi.fn().mockImplementation(async () => {
        if (shouldFail) {
          return jsonResponse(
            { errorCode: 'INTERNAL_ERROR', detail: 'PostgreSQL temporarily unavailable' },
            500
          );
        }
        return jsonResponse({ query: '', items: [ghostHit] });
      });

      // Keep default gcTime so TanStack Query retains stale cached data across close -> reopen (matching production)
      const qc = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false }
        }
      });

      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={['/spaces/home']}>
            <Routes>
              <Route
                path="*"
                element={
                  <>
                    <RouteEcho />
                    <CommandPalette
                      spaces={SPACES}
                      activeSpaceId={SPACES[0]!.id}
                      canWrite={true}
                      onCreatePage={onCreatePage}
                      onOpenTemplates={vi.fn()}
                    />
                  </>
                }
              />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      );

      // 1. Initial open succeeds and populates React Query cache with pg-ghost
      const initialDialog = await screen.findByRole('dialog', {
        name: 'Tìm kiếm nhanh tài liệu và task'
      });
      await within(initialDialog).findByText('Ghost Cached Doc');

      // 2. Close palette, make next search return HTTP 500, and reopen
      act(() => {
        useWorkspaceStore.getState().setCommandPaletteOpen(false);
      });
      shouldFail = true;
      act(() => {
        useWorkspaceStore.getState().setCommandPaletteOpen(true);
      });

      const reopenedDialog = await screen.findByRole('dialog', {
        name: 'Tìm kiếm nhanh tài liệu và task'
      });
      expect(await within(reopenedDialog).findByRole('alert')).toHaveTextContent(
        'PostgreSQL temporarily unavailable'
      );

      // Stale hit is NOT rendered in DOM, and Quick Action 0 ("Tạo trang mới") IS highlighted
      expect(within(reopenedDialog).queryByText('Ghost Cached Doc')).not.toBeInTheDocument();
      const createPageBtn = within(reopenedDialog).getByRole('button', { name: /Tạo trang mới/i });
      expect(createPageBtn).toHaveClass('bg-accent-soft');

      // Pressing Enter inside search <input> invokes Quick Action 0 (NOT navigating to invisible /pages/pg-ghost)
      const input = within(reopenedDialog).getByPlaceholderText(/Tìm tài liệu/i);
      input.focus();
      fireEvent.keyDown(input, { key: 'Enter' });

      expect(onCreatePage).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('route-echo')).toHaveTextContent('/spaces/home');
      expect(screen.getByTestId('route-echo')).not.toHaveTextContent('/pages/pg-ghost');
    });
  });

  // =========================================================================
  // 4. AppShell Host Integration (Ctrl+K -> Create Page / Templates / Trash + Viewer RBAC)
  // =========================================================================
  describe('AppShell Host Wiring for CommandPalette Quick Actions', () => {
    it('wires Tạo trang mới, Mở Kho mẫu, Mở Thùng rác, and Viewer gating from AppShell', async () => {
      const createdPages: Array<Record<string, unknown>> = [];
      let failNextCreate = false;

      globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url.includes('/api/v1/workspaces')) {
          return jsonResponse({
            items: [{ id: ADMIN_SESSION.workspace.id, name: 'TeamDesk HQ', slug: 'teamdesk-hq', role: 'admin', isCurrent: true }]
          });
        }
        if (url.includes('/api/v1/spaces/') && url.includes('/tree')) {
          return jsonResponse({ space: SPACES[0], pages: [], databases: [] });
        }
        if (url.includes('/api/v1/spaces')) {
          return jsonResponse({ items: SPACES });
        }
        if (url.includes('/api/v1/favorites')) {
          return jsonResponse({ favorites: [] });
        }
        if (url.includes('/api/v1/search')) {
          return jsonResponse({ query: '', items: [] });
        }
        if (url.includes('/api/v1/templates')) {
          return jsonResponse({ items: [] });
        }
        if (url.endsWith('/api/v1/pages') && method === 'POST') {
          if (failNextCreate) {
            return jsonResponse({ errorCode: 'FORBIDDEN', detail: 'Không thể tạo trang mới lúc này' }, 403);
          }
          const body = JSON.parse(String(init?.body ?? '{}'));
          createdPages.push(body);
          return jsonResponse({ page: { id: 'pg-created-quick', title: 'Trang mới', spaceId: SPACES[0]!.id } }, 201);
        }
        return jsonResponse({});
      });

      useWorkspaceStore.setState({ commandPaletteOpen: false, session: ADMIN_SESSION });
      const qc = makeQueryClient();
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={[`/spaces/${SPACES[0]!.id}`]}>
            <Routes>
              <Route path="/" element={<AppShell />}>
                <Route path="spaces/:spaceId" element={<RouteEcho />} />
                <Route path="pages/:pageId" element={<RouteEcho />} />
                <Route path="trash" element={<RouteEcho />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      );

      await screen.findByRole('button', { name: 'Engineering' });

      // 1. Ctrl+K -> Tạo trang mới -> POST /api/v1/pages & navigates
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
      const dlg1 = await screen.findByRole('dialog', { name: 'Tìm kiếm nhanh tài liệu và task' });
      fireEvent.click(within(dlg1).getByRole('button', { name: /Tạo trang mới/i }));
      await waitFor(() => {
        expect(createdPages).toHaveLength(1);
        expect(screen.getByTestId('route-echo')).toHaveTextContent('/pages/pg-created-quick');
      });

      // 2. Ctrl+K -> Tạo trang mới failure surfaces error Toast even if sidebar is collapsed
      failNextCreate = true;
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
      const dlgErr = await screen.findByRole('dialog', { name: 'Tìm kiếm nhanh tài liệu và task' });
      fireEvent.click(within(dlgErr).getByRole('button', { name: /Tạo trang mới/i }));
      await waitFor(() => {
        expect(screen.getByRole('status', { name: 'Thông báo' })).toHaveTextContent(
          'Không thể tạo trang mới lúc này'
        );
      });

      // 3. Ctrl+K -> Mở Kho mẫu opens TemplateGalleryModal
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
      const dlg2 = await screen.findByRole('dialog', { name: 'Tìm kiếm nhanh tài liệu và task' });
      fireEvent.click(within(dlg2).getByRole('button', { name: /Mở Kho mẫu/i }));
      expect(await screen.findByRole('dialog', { name: /Kho mẫu/i })).toBeInTheDocument();

      // 4. Ctrl+K -> Mở Thùng rác navigates to /trash
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
      const dlg3 = await screen.findByRole('dialog', { name: 'Tìm kiếm nhanh tài liệu và task' });
      fireEvent.click(within(dlg3).getByRole('button', { name: /Mở Thùng rác/i }));
      await waitFor(() => {
        expect(screen.getByTestId('route-echo')).toHaveTextContent('/trash');
      });

      // 5. Viewer in AppShell -> Tạo trang mới is hidden inside Ctrl+K
      act(() => {
        useWorkspaceStore.setState({ session: VIEWER_SESSION });
      });
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
      const viewerDlg = await screen.findByRole('dialog', { name: 'Tìm kiếm nhanh tài liệu và task' });
      expect(within(viewerDlg).queryByRole('button', { name: /Tạo trang mới/i })).not.toBeInTheDocument();
    });
  });
});
