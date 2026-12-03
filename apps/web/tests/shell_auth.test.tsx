import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppErrorBoundary } from '../src/App';
import { AppShell } from '../src/components/AppShell';
import { CommandPalette } from '../src/components/CommandPalette';
import { useRealtimeConnection } from '../src/hooks/useRealtime';
import {
  ApiClientError,
  apiRequest,
  getTabClientId,
  setQueryCacheClearer,
  setUnauthorizedHandler,
  type AuthSession
} from '../src/lib/api';
import { LoginPage } from '../src/pages/LoginPage';
import { SettingsIntegrationsPage } from '../src/pages/SettingsIntegrationsPage';
import { SpaceHomePage } from '../src/pages/SpaceHomePage';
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
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: clipboardWriteMock }
  });
  useWorkspaceStore.setState({
    session: null,
    authChecked: true,
    activeSpaceId: null,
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

// ---- Group 1: Store, 401 Global Handler & ErrorBoundary ----
describe('1. Store Reset, API 401 Handler & AppErrorBoundary', () => {
  it('resetWorkspaceState clears user/workspace state while preserving authChecked', () => {
    useWorkspaceStore.setState({
      session: ADMIN_SESSION,
      authChecked: true,
      activeSpaceId: 'sp-1',
      sidePeekPageId: 'pg-peek-1',
      mobileDrawerOpen: true,
      commandPaletteOpen: true,
      wsConnected: true,
      presenceByRoom: { 'page:p-1': [{ userId: 'u-1', displayName: 'Test' }] }
    });

    useWorkspaceStore.getState().resetWorkspaceState();
    const state = useWorkspaceStore.getState();

    expect(state.session).toBeNull();
    expect(state.activeSpaceId).toBeNull();
    expect(state.sidePeekPageId).toBeNull();
    expect(state.mobileDrawerOpen).toBe(false);
    expect(state.commandPaletteOpen).toBe(false);
    expect(state.wsConnected).toBe(false);
    expect(state.presenceByRoom).toEqual({});
    expect(state.authChecked).toBe(true);
  });

  it('triggers global 401 handler once per burst on non-auth routes and skips /api/v1/auth/*', async () => {
    const onUnauthorized = vi.fn(() => {
      useWorkspaceStore.getState().resetWorkspaceState();
    });
    setUnauthorizedHandler(onUnauthorized);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/auth/login')) {
        return jsonResponse(
          {
            type: 'about:blank',
            title: 'Unauthorized',
            status: 401,
            detail: 'Sai mật khẩu',
            errorCode: 'INVALID_CREDENTIALS',
            traceId: 't-auth'
          },
          401
        );
      }
      return jsonResponse(
        {
          type: 'about:blank',
          title: 'Unauthorized',
          status: 401,
          detail: 'Phiên đăng nhập hết hạn',
          errorCode: 'UNAUTHORIZED',
          traceId: 't-401'
        },
        401
      );
    });

    // /api/v1/auth/* should NOT trigger global 401 logout handler
    await expect(apiRequest('/api/v1/auth/login', { method: 'POST', body: '{}' })).rejects.toMatchObject({
      status: 401
    });
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(useWorkspaceStore.getState().session).toEqual(ADMIN_SESSION);

    // Concurrent 401 burst on non-auth routes should coalesce to a single invocation
    const results = await Promise.allSettled([
      apiRequest('/api/v1/spaces'),
      apiRequest('/api/v1/members')
    ]);
    expect(results[0].status).toBe('rejected');
    expect((results[0] as PromiseRejectedResult).reason).toBeInstanceOf(ApiClientError);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(useWorkspaceStore.getState().session).toBeNull();
  });

  it('AppErrorBoundary catches render errors and recovers on reset click', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let shouldThrow = true;

    function Bomb() {
      if (shouldThrow) {
        throw new Error('Render exploded');
      }
      return <div>Đã khôi phục</div>;
    }

    render(
      <AppErrorBoundary>
        <Bomb />
      </AppErrorBoundary>
    );

    const alert = screen.getByRole('alert');
    expect(within(alert).getByText('Đã xảy ra lỗi hiển thị')).toBeInTheDocument();
    expect(within(alert).getByText('Render exploded')).toBeInTheDocument();

    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(screen.getByText('Đã khôi phục')).toBeInTheDocument();
  });
});

// ---- Group 2: LoginPage ----
describe('2. LoginPage Hardening', () => {
  it('redirects already-authenticated users to /', () => {
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/" element={<div>Dashboard Home</div>} />
      </Routes>,
      { initialEntries: ['/login'] }
    );

    expect(screen.getByText('Dashboard Home')).toBeInTheDocument();
  });

  it('hides demo accounts when DEV is false and VITE_ENABLE_DEMO_ACCOUNTS is not true', () => {
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_ENABLE_DEMO_ACCOUNTS', 'false');

    renderWithProviders(<LoginPage />, { initialEntries: ['/login'] });

    expect(screen.queryByRole('button', { name: 'Admin' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Member' })).not.toBeInTheDocument();
    expect((screen.getByLabelText('Email nội bộ') as HTMLInputElement).value).toBe('');
  });

  it('submits credentials + optional workspaceSlug, clears cache, sets session, and surfaces 401 alert', async () => {
    const clearSpy = vi.fn();
    setQueryCacheClearer(clearSpy);

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}'));
      if (parsed.password === 'WrongPass123') {
        return jsonResponse(
          {
            type: 'about:blank',
            title: 'Unauthorized',
            status: 401,
            detail: 'Email hoặc mật khẩu không đúng.',
            errorCode: 'INVALID_CREDENTIALS',
            traceId: 't-login-err'
          },
          401
        );
      }
      return jsonResponse(MEMBER_SESSION, 200);
    });

    renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/" element={<div>Workspace Loaded</div>} />
      </Routes>,
      { initialEntries: ['/login'] }
    );

    fireEvent.change(screen.getByLabelText('Email nội bộ'), { target: { value: 'member@teamdesk.local' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục' }));
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'WrongPass123' } });
    fireEvent.submit(screen.getByRole('button', { name: /Đăng nhập vào Workspace/i }).closest('form')!);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Email hoặc mật khẩu không đúng.');
    });

    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'Member@123456' } });
    fireEvent.change(screen.getByLabelText(/Workspace Slug/i), { target: { value: 'teamdesk-hq' } });
    fireEvent.submit(screen.getByRole('button', { name: /Đăng nhập vào Workspace/i }).closest('form')!);

    await waitFor(() => {
      expect(screen.getByText('Workspace Loaded')).toBeInTheDocument();
    });

    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(useWorkspaceStore.getState().session).toEqual(MEMBER_SESSION);
    const lastBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(lastBody).toEqual({
      email: 'member@teamdesk.local',
      password: 'Member@123456',
      workspaceSlug: 'teamdesk-hq'
    });
  });
});

// ---- Group 3: useRealtimeConnection ----
describe('3. useRealtimeConnection Sync & Self-Invalidation Guard', () => {
  it('joins/leaves pages, updates presence, suppresses only same-tab user events (while processing agent push & other-tab events), and invalidates comments/tree/deleted items', async () => {
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    const queryClient = makeQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    function RealtimeHarness({ pageId }: { pageId: string | null }) {
      useRealtimeConnection(pageId);
      return null;
    }

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <RealtimeHarness pageId="page-1" />
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const ws = MockWebSocket.instances[0]!;
    act(() => {
      ws.open();
    });
    expect(useWorkspaceStore.getState().wsConnected).toBe(true);
    expect(ws.sentFrames).toContain(JSON.stringify({ type: 'join_page', pageId: 'page-1' }));

    // Route change sends leave_page then join_page
    rerender(
      <QueryClientProvider client={queryClient}>
        <RealtimeHarness pageId="page-2" />
      </QueryClientProvider>
    );
    expect(ws.sentFrames).toContain(JSON.stringify({ type: 'leave_page', pageId: 'page-1' }));
    expect(ws.sentFrames).toContain(JSON.stringify({ type: 'join_page', pageId: 'page-2' }));

    // Presence update
    ws.emitMessage({
      type: 'presence:update',
      roomId: 'page:page-2',
      users: [{ userId: MEMBER_SESSION.user.id, displayName: 'Minh Anh' }]
    });
    expect(useWorkspaceStore.getState().presenceByRoom['page:page-2']).toEqual([
      { userId: MEMBER_SESSION.user.id, displayName: 'Minh Anh' }
    ]);

    // Same-tab user events (source: 'user', clientId === getTabClientId()) ARE suppressed
    const tabClientId = getTabClientId();
    invalidateSpy.mockClear();
    ws.emitMessage({
      type: 'page:updated',
      workspaceId: ADMIN_SESSION.workspace.id,
      pageId: 'page-2',
      rowVersion: 2,
      actorId: ADMIN_SESSION.user.id,
      source: 'user',
      clientId: tabClientId
    });
    ws.emitMessage({
      type: 'item:upserted',
      workspaceId: ADMIN_SESSION.workspace.id,
      databaseId: 'db-1',
      itemId: 'item-1',
      actorId: ADMIN_SESSION.user.id,
      source: 'user',
      clientId: tabClientId
    });
    ws.emitMessage({
      type: 'kanban:item_moved',
      workspaceId: ADMIN_SESSION.workspace.id,
      databaseId: 'db-1',
      itemId: 'item-1',
      statusKey: 'done',
      position: 'a1',
      actorId: ADMIN_SESSION.user.id,
      source: 'user',
      clientId: tabClientId
    });
    expect(invalidateSpy).not.toHaveBeenCalled();

    // Agent Push events (source: 'agent') MUST be processed even when actorId === currentUserId or clientId matches
    invalidateSpy.mockClear();
    ws.emitMessage({
      type: 'page:updated',
      workspaceId: ADMIN_SESSION.workspace.id,
      pageId: 'page-2',
      rowVersion: 3,
      actorId: ADMIN_SESSION.user.id,
      source: 'agent',
      clientId: null
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['page', 'page-2'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['database-item'] });

    invalidateSpy.mockClear();
    ws.emitMessage({
      type: 'item:upserted',
      workspaceId: ADMIN_SESSION.workspace.id,
      databaseId: 'db-1',
      itemId: 'item-agent',
      actorId: ADMIN_SESSION.user.id,
      source: 'agent',
      clientId: tabClientId
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['database', 'db-1'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['database-item', 'db-1', 'item-agent'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['search'] });

    // Other-tab events from the same user (source: 'user', clientId !== getTabClientId()) MUST be processed
    invalidateSpy.mockClear();
    ws.emitMessage({
      type: 'page:updated',
      workspaceId: ADMIN_SESSION.workspace.id,
      pageId: 'page-2',
      rowVersion: 4,
      actorId: ADMIN_SESSION.user.id,
      source: 'user',
      clientId: 'other-tab-client'
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['page', 'page-2'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['database-item'] });

    invalidateSpy.mockClear();
    ws.emitMessage({
      type: 'kanban:item_moved',
      workspaceId: ADMIN_SESSION.workspace.id,
      databaseId: 'db-1',
      itemId: 'item-1',
      statusKey: 'in_progress',
      position: 'a2',
      actorId: ADMIN_SESSION.user.id,
      source: 'user',
      clientId: 'other-tab-client'
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['database', 'db-1'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['database-item', 'db-1', 'item-1'] });

    // Other actor page:updated SHOULD invalidate ['page', pageId]
    invalidateSpy.mockClear();
    ws.emitMessage({
      type: 'page:updated',
      workspaceId: ADMIN_SESSION.workspace.id,
      pageId: 'page-2',
      rowVersion: 5,
      actorId: MEMBER_SESSION.user.id,
      source: 'user',
      clientId: 'member-tab-1'
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['page', 'page-2'] });

    // comment:updated & comment:created invalidate comments AND database
    invalidateSpy.mockClear();
    ws.emitMessage({
      type: 'comment:updated',
      workspaceId: ADMIN_SESSION.workspace.id,
      pageId: 'page-2',
      commentId: 'c-1',
      actorId: MEMBER_SESSION.user.id
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['comments', 'page-2'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['database'] });

    // tree:changed invalidates spaces, space-tree, all-databases, database, page, trash, search
    invalidateSpy.mockClear();
    ws.emitMessage({
      type: 'tree:changed',
      workspaceId: ADMIN_SESSION.workspace.id,
      spaceId: 'sp-1'
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['spaces'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['space-tree', 'sp-1'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['all-databases'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['database'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['page'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['trash'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['search'] });

    // item:deleted from other tab or agent invalidates database, database-item, trash, search
    invalidateSpy.mockClear();
    ws.emitMessage({
      type: 'item:deleted',
      workspaceId: ADMIN_SESSION.workspace.id,
      databaseId: 'db-1',
      itemId: 'item-1',
      actorId: ADMIN_SESSION.user.id,
      source: 'agent'
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['database', 'db-1'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['database-item', 'db-1', 'item-1'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['trash'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['search'] });

    // item:deleted from same tab (source: 'user', clientId: getTabClientId()) skips ['database-item', ...] while keeping database/trash/search
    invalidateSpy.mockClear();
    ws.emitMessage({
      type: 'item:deleted',
      workspaceId: ADMIN_SESSION.workspace.id,
      databaseId: 'db-1',
      itemId: 'item-1',
      actorId: ADMIN_SESSION.user.id,
      source: 'user',
      clientId: tabClientId
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['database', 'db-1'] });
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['database-item', 'db-1', 'item-1'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['trash'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['search'] });

    // item:upserted from another actor also invalidates search
    invalidateSpy.mockClear();
    ws.emitMessage({
      type: 'item:upserted',
      workspaceId: ADMIN_SESSION.workspace.id,
      databaseId: 'db-1',
      itemId: 'item-2',
      actorId: MEMBER_SESSION.user.id,
      source: 'user',
      clientId: 'member-tab-2'
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['search'] });
  });

  it('stops reconnecting and resets session when WebSocket closes with code 1008', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    const clearSpy = vi.fn();
    setQueryCacheClearer(clearSpy);

    const queryClient = makeQueryClient();
    function RealtimeHarness() {
      useRealtimeConnection(null);
      return null;
    }

    render(
      <QueryClientProvider client={queryClient}>
        <RealtimeHarness />
      </QueryClientProvider>
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(MockWebSocket.instances).toHaveLength(1);
    const ws = MockWebSocket.instances[0]!;
    act(() => {
      ws.open();
    });
    expect(useWorkspaceStore.getState().wsConnected).toBe(true);

    act(() => {
      ws.close(1008, 'Session revoked');
    });

    expect(useWorkspaceStore.getState().wsConnected).toBe(false);
    expect(useWorkspaceStore.getState().session).toBeNull();
    expect(clearSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(MockWebSocket.instances).toHaveLength(1);
  });

  it('handles WS 1008 Session rotated via api.getSession() after 150ms: reconnects when authenticated and logs out when unauthenticated or stops on error', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    const clearSpy = vi.fn();
    setQueryCacheClearer(clearSpy);

    let sessionResponse: { authenticated: boolean; session: AuthSession | null } = {
      authenticated: true,
      session: {
        ...ADMIN_SESSION,
        user: { ...ADMIN_SESSION.user, displayName: 'Quang Thanh Refreshed' }
      }
    };
    let rejectSession = false;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/session')) {
        if (rejectSession) {
          return jsonResponse({ detail: 'Server error' }, 500);
        }
        return jsonResponse(sessionResponse);
      }
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    function RealtimeHarness() {
      useRealtimeConnection(null);
      return null;
    }

    render(
      <QueryClientProvider client={queryClient}>
        <RealtimeHarness />
      </QueryClientProvider>
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(MockWebSocket.instances).toHaveLength(1);
    const ws1 = MockWebSocket.instances[0]!;
    act(() => {
      ws1.open();
    });
    expect(useWorkspaceStore.getState().wsConnected).toBe(true);

    // 1. Session rotated with valid refreshed cookie -> preserves session, updates session, reconnects WS after 150ms
    act(() => {
      ws1.close(1008, 'Session rotated');
    });
    expect(useWorkspaceStore.getState().session).not.toBeNull();
    expect(clearSpy).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(160);
    });

    expect(MockWebSocket.instances).toHaveLength(2);
    expect(useWorkspaceStore.getState().session?.user.displayName).toBe('Quang Thanh Refreshed');
    const ws2 = MockWebSocket.instances[1]!;
    act(() => {
      ws2.open();
    });
    expect(useWorkspaceStore.getState().wsConnected).toBe(true);

    // 2. Session rotated with stale cookie (authenticated: false) -> resets session & cache and stops reconnecting
    sessionResponse = { authenticated: false, session: null };
    act(() => {
      ws2.close(1008, 'Session rotated');
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(160);
    });

    expect(useWorkspaceStore.getState().session).toBeNull();
    expect(clearSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(MockWebSocket.instances).toHaveLength(2);

    // 3. Session rotated when /auth/session fails (500) -> stops reconnecting without unhandled rejections
    rejectSession = true;
    await act(async () => {
      useWorkspaceStore.getState().setSession(ADMIN_SESSION);
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(MockWebSocket.instances).toHaveLength(3);
    const ws3 = MockWebSocket.instances[2]!;
    act(() => {
      ws3.open();
    });

    act(() => {
      ws3.close(1008, 'Session rotated');
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(160);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(MockWebSocket.instances).toHaveLength(3);
  });

  it('cancels premature WebSocket open during React.StrictMode mount->unmount->remount cycle', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    const closeSpy = vi.spyOn(MockWebSocket.prototype, 'close');
    const queryClient = makeQueryClient();

    function RealtimeHarness() {
      useRealtimeConnection('page-1');
      return null;
    }

    const { unmount } = render(
      <React.StrictMode>
        <QueryClientProvider client={queryClient}>
          <RealtimeHarness />
        </QueryClientProvider>
      </React.StrictMode>
    );

    // Before the deferred timer fires, StrictMode's mount->unmount leaves 0 opened/aborted sockets
    expect(MockWebSocket.instances).toHaveLength(0);
    expect(closeSpy).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // Surviving mount opens exactly 1 clean WebSocket with zero premature closes
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(closeSpy).not.toHaveBeenCalled();

    act(() => {
      MockWebSocket.instances[0]!.open();
    });
    expect(useWorkspaceStore.getState().wsConnected).toBe(true);

    unmount();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });
});

// ---- Group 4: AppShell & SpaceHomePage ----
describe('4. AppShell Tree, Icons, Workspace Switcher, Page Menu & SpaceHomePage', () => {
  const space1 = {
    id: 'sp-1',
    workspaceId: ADMIN_SESSION.workspace.id,
    name: 'Engineering',
    slug: 'engineering',
    icon: 'code',
    isPrivate: false,
    position: 'a0'
  };
  const space2 = {
    id: 'sp-2',
    workspaceId: ADMIN_SESSION.workspace.id,
    name: 'Private Ops',
    slug: 'private-ops',
    icon: 'shield',
    isPrivate: true,
    position: 'a1'
  };
  const pages = [
    {
      id: 'pg-root',
      spaceId: 'sp-1',
      parentPageId: null,
      title: 'Architecture Root',
      icon: '🚀',
      position: 'a0',
      isLocked: false,
      rowVersion: 1,
      updatedAt: '2026-11-24T08:00:00Z'
    },
    {
      id: 'pg-child',
      spaceId: 'sp-1',
      parentPageId: 'pg-root',
      title: 'API Contracts Child',
      icon: 'file-text',
      position: 'a0',
      isLocked: false,
      rowVersion: 2,
      updatedAt: '2026-11-24T08:00:00Z'
    }
  ];

  it('auto-expands ancestors, renders icons, switches workspaces, handles Escape & node menu actions', async () => {
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (url.endsWith('/api/v1/auth/workspaces')) {
        return jsonResponse({
          items: [
            {
              id: ADMIN_SESSION.workspace.id,
              name: 'TeamDesk HQ',
              slug: 'teamdesk-hq',
              role: 'admin',
              joinedAt: '2026-01-01T00:00:00Z',
              isCurrent: true
            },
            {
              id: 'ws-2',
              name: 'Design Studio',
              slug: 'design-studio',
              role: 'member',
              joinedAt: '2026-02-01T00:00:00Z',
              isCurrent: false
            }
          ]
        });
      }
      if (url.endsWith('/api/v1/spaces') && method === 'GET') {
        return jsonResponse({ items: [space1, space2] });
      }
      if (url.endsWith('/api/v1/spaces/sp-1/tree')) {
        return jsonResponse({
          space: space1,
          pages,
          databases: [
            {
              id: 'db-1',
              spaceId: 'sp-1',
              hostPageId: null,
              name: 'Sprint Tasks',
              icon: 'kanban',
              description: 'Sprint board',
              position: 'a0',
              updatedAt: '2026-11-24T08:00:00Z'
            }
          ]
        });
      }
      if (url.endsWith('/api/v1/pages/pg-child') && method === 'PATCH') {
        return jsonResponse(
          {
            type: 'about:blank',
            title: 'Conflict',
            status: 409,
            detail: 'Phiên bản trang đã thay đổi.',
            errorCode: 'VERSION_CONFLICT',
            traceId: 't-409'
          },
          409
        );
      }
      if (url.endsWith('/api/v1/pages/pg-child/duplicate') && method === 'POST') {
        return jsonResponse({
          page: { ...pages[1], id: 'pg-dup', title: 'API Contracts Child (Copy)' }
        });
      }
      if (url.endsWith('/api/v1/auth/switch-workspace') && method === 'POST') {
        return jsonResponse({
          user: ADMIN_SESSION.user,
          workspace: { id: 'ws-2', name: 'Design Studio', slug: 'design-studio' },
          role: 'member'
        });
      }
      return jsonResponse({});
    });

    function PageViewStub() {
      const { pageId } = useParams();
      return <div>Page View: {pageId}</div>;
    }

    const { queryClient } = renderWithProviders(
      <Routes>
        <Route path="/" element={<AppShell />}>
          <Route index element={<SpaceHomePage />} />
          <Route path="spaces/:spaceId" element={<SpaceHomePage />} />
          <Route path="pages/:pageId" element={<PageViewStub />} />
        </Route>
      </Routes>,
      { initialEntries: ['/pages/pg-child'] }
    );

    // Ancestor auto-expanded so child link + emoji icon are visible
    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'API Contracts Child' })).toBeInTheDocument();
    });
    expect(screen.getByText('🚀')).toBeInTheDocument();

    // Ctrl+\ toggles sidebar
    fireEvent.keyDown(window, { key: '\\', ctrlKey: true });
    expect(useWorkspaceStore.getState().sidebarOpen).toBe(false);
    fireEvent.keyDown(window, { key: '\\', ctrlKey: true });
    expect(useWorkspaceStore.getState().sidebarOpen).toBe(true);

    // Ctrl+K opens CommandPalette, Escape closes
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.getByRole('dialog', { name: 'Tìm kiếm nhanh tài liệu và task' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByPlaceholderText(/Tìm tài liệu/i), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Tìm kiếm nhanh tài liệu và task' })).not.toBeInTheDocument();

    // Create Space modal opens and closes on Escape
    fireEvent.click(screen.getByLabelText('Tạo Space mới'));
    expect(screen.getByRole('dialog', { name: 'Tạo không gian (Space) mới' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Tạo không gian (Space) mới' })).not.toBeInTheDocument();

    // Per-node "..." menu -> Rename error surfaces alert
    fireEvent.click(screen.getByLabelText('Tùy chọn cho API Contracts Child'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đổi tên' }));
    const renameDialog = screen.getByRole('dialog', { name: 'Đổi tên trang' });
    fireEvent.change(within(renameDialog).getByPlaceholderText('Nhập tiêu đề trang mới...'), {
      target: { value: 'Updated Title' }
    });
    fireEvent.click(within(renameDialog).getByRole('button', { name: 'Lưu tên' }));

    await waitFor(() => {
      expect(within(renameDialog).getByRole('alert')).toHaveTextContent('Phiên bản trang đã thay đổi.');
    });
    fireEvent.keyDown(window, { key: 'Escape' });

    // Per-node "..." menu -> Duplicate navigates to new page
    fireEvent.click(screen.getByLabelText('Tùy chọn cho API Contracts Child'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Nhân bản' }));
    await screen.findByText('Page View: pg-dup');
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/pages/pg-child/duplicate'),
      expect.objectContaining({ method: 'POST' })
    );
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });

    // Workspace Switcher switches workspace
    const switcherBtn = await screen.findByLabelText('Chuyển Workspace');
    fireEvent.click(switcherBtn);
    fireEvent.click(screen.getByRole('option', { name: /Design Studio/i }));
    await waitFor(() => {
      expect(useWorkspaceStore.getState().session?.workspace.id).toBe('ws-2');
      expect(queryClient.isFetching()).toBe(0);
    });
  });

  it('SpaceHomePage displays privacy badge outside h1, Admin Edit button, and preserves private members on rename', async () => {
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/spaces')) {
        return jsonResponse({ items: [space2] });
      }
      if (url.endsWith('/api/v1/spaces/sp-2/tree')) {
        return jsonResponse({ space: space2, pages: [], databases: [] });
      }
      if (url.endsWith('/api/v1/members')) {
        return jsonResponse({
          items: [
            {
              userId: ADMIN_SESSION.user.id,
              email: ADMIN_SESSION.user.email,
              displayName: ADMIN_SESSION.user.displayName,
              avatarUrl: null,
              isActive: true,
              role: 'admin',
              joinedAt: '2026-01-01T00:00:00Z'
            }
          ]
        });
      }
      if (url.endsWith('/api/v1/spaces/sp-2') && method === 'PATCH') {
        return jsonResponse({ space: { ...space2, name: 'Private Ops Renamed' } });
      }
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route path="/spaces/:spaceId" element={<SpaceHomePage />} />
      </Routes>,
      { initialEntries: ['/spaces/sp-2'] }
    );

    const heading = await screen.findByRole('heading', { name: 'Private Ops' });
    expect(heading.textContent).toBe('Private Ops');
    expect(screen.getByText('Riêng tư')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Chỉnh sửa Space' }));
    const editDialog = screen.getByRole('dialog', { name: 'Chỉnh sửa không gian' });
    fireEvent.change(within(editDialog).getByLabelText('Tên không gian'), {
      target: { value: 'Private Ops Renamed' }
    });
    fireEvent.click(within(editDialog).getByRole('button', { name: 'Lưu thay đổi' }));

    await waitFor(() => {
      const patchCall = fetchMock.mock.calls.find(
        ([u, i]) => String(u).endsWith('/api/v1/spaces/sp-2') && i?.method === 'PATCH'
      );
      expect(patchCall).toBeDefined();
      const body = JSON.parse(String(patchCall?.[1]?.body));
      expect(body).toEqual({
        name: 'Private Ops Renamed',
        icon: 'shield',
        isPrivate: true
      });
      expect(body.memberUserIds).toBeUndefined();
    });
  });

  it('preserves unsaved Edit Space inputs & errors across SpaceHomePage refetches', async () => {
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);
    let treeFetchCount = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/spaces')) {
        return jsonResponse({ items: [space2] });
      }
      if (url.endsWith('/api/v1/spaces/sp-2/tree')) {
        treeFetchCount += 1;
        return jsonResponse({
          space: { ...space2 },
          pages:
            treeFetchCount > 1
              ? [
                  {
                    id: 'pg-new',
                    spaceId: 'sp-2',
                    parentPageId: null,
                    title: 'Refetched Page',
                    icon: null,
                    position: 'a0',
                    isLocked: false,
                    rowVersion: 1,
                    updatedAt: '2026-11-24T09:00:00Z'
                  }
                ]
              : [],
          databases: [],
          memberUserIds: [ADMIN_SESSION.user.id]
        });
      }
      if (url.endsWith('/api/v1/members')) {
        return jsonResponse({
          items: [
            {
              userId: ADMIN_SESSION.user.id,
              email: ADMIN_SESSION.user.email,
              displayName: ADMIN_SESSION.user.displayName,
              avatarUrl: null,
              isActive: true,
              role: 'admin',
              joinedAt: '2026-01-01T00:00:00Z'
            }
          ]
        });
      }
      if (url.endsWith('/api/v1/spaces/sp-2') && method === 'PATCH') {
        return jsonResponse(
          {
            type: 'about:blank',
            title: 'Conflict',
            status: 409,
            detail: 'Tên không gian đã tồn tại.',
            errorCode: 'CONFLICT',
            traceId: 't-sp-409'
          },
          409
        );
      }
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    renderWithProviders(
      <Routes>
        <Route path="/spaces/:spaceId" element={<SpaceHomePage />} />
      </Routes>,
      { initialEntries: ['/spaces/sp-2'], queryClient }
    );

    await screen.findByRole('heading', { name: 'Private Ops' });
    fireEvent.click(screen.getByRole('button', { name: 'Chỉnh sửa Space' }));

    const editDialog = screen.getByRole('dialog', { name: 'Chỉnh sửa không gian' });
    const nameInput = within(editDialog).getByLabelText('Tên không gian') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'Unsaved Space Draft' } });
    fireEvent.click(within(editDialog).getByRole('button', { name: 'Lưu thay đổi' }));

    await waitFor(() => {
      expect(within(editDialog).getByRole('alert')).toHaveTextContent('Tên không gian đã tồn tại.');
    });

    // Trigger a background refetch of space-tree while modal is still open
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['space-tree', 'sp-2'] });
    });

    await waitFor(() => {
      expect(treeFetchCount).toBeGreaterThanOrEqual(2);
    });
    expect(nameInput.value).toBe('Unsaved Space Draft');
    expect(within(editDialog).getByRole('alert')).toHaveTextContent('Tên không gian đã tồn tại.');
  });

  it('keeps locked page link name clean, toggles node menu cleanly, defaults private members & falls back stale activeSpaceId', async () => {
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);
    useWorkspaceStore.getState().setActiveSpaceId('sp-deleted');

    const lockedPage = {
      id: 'pg-locked',
      spaceId: 'sp-1',
      parentPageId: null,
      title: 'Locked Doc',
      icon: null,
      position: 'a0',
      isLocked: true,
      rowVersion: 1,
      updatedAt: '2026-11-24T08:00:00Z'
    };

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/auth/workspaces')) {
        return jsonResponse({ items: [] });
      }
      if (url.endsWith('/api/v1/spaces') && method === 'GET') {
        return jsonResponse({ items: [space1] });
      }
      if (url.endsWith('/api/v1/spaces/sp-1/tree')) {
        return jsonResponse({ space: space1, pages: [lockedPage], databases: [], memberUserIds: [] });
      }
      if (url.endsWith('/api/v1/members')) {
        return jsonResponse({
          items: [
            {
              userId: ADMIN_SESSION.user.id,
              email: ADMIN_SESSION.user.email,
              displayName: ADMIN_SESSION.user.displayName,
              avatarUrl: null,
              isActive: true,
              role: 'admin',
              joinedAt: '2026-01-01T00:00:00Z'
            }
          ]
        });
      }
      if (url.endsWith('/api/v1/spaces/sp-1') && method === 'PATCH') {
        return jsonResponse({ space: { ...space1, isPrivate: true } });
      }
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route path="/" element={<AppShell />}>
          <Route index element={<SpaceHomePage />} />
          <Route path="spaces/:spaceId" element={<SpaceHomePage />} />
        </Route>
      </Routes>,
      { initialEntries: ['/'] }
    );

    // Stale activeSpaceId fell back to sp-1 and locked page link name is strictly "Locked Doc"
    const lockedLink = await screen.findByRole('link', { name: 'Locked Doc' });
    expect(lockedLink).toBeInTheDocument();

    // Node "..." trigger toggles open -> closed cleanly (mousedown + click)
    const menuTrigger = screen.getByLabelText('Tùy chọn cho Locked Doc');
    fireEvent.mouseDown(menuTrigger);
    fireEvent.click(menuTrigger);
    expect(screen.getByRole('menu', { name: 'Tùy chọn cho Locked Doc' })).toBeInTheDocument();

    fireEvent.mouseDown(menuTrigger);
    fireEvent.click(menuTrigger);
    expect(screen.queryByRole('menu', { name: 'Tùy chọn cho Locked Doc' })).not.toBeInTheDocument();

    // Public-to-private toggle defaults memberUserIds to [session.user.id]
    fireEvent.click(screen.getByRole('button', { name: 'Chỉnh sửa Space' }));
    const editDialog = screen.getByRole('dialog', { name: 'Chỉnh sửa không gian' });
    fireEvent.click(within(editDialog).getByLabelText(/Không gian riêng tư/i));
    fireEvent.click(within(editDialog).getByRole('button', { name: 'Lưu thay đổi' }));

    await waitFor(() => {
      const patchCall = fetchMock.mock.calls.find(
        ([u, i]) => String(u).endsWith('/api/v1/spaces/sp-1') && i?.method === 'PATCH'
      );
      expect(patchCall).toBeDefined();
      expect(JSON.parse(String(patchCall?.[1]?.body))).toMatchObject({
        isPrivate: true,
        memberUserIds: [ADMIN_SESSION.user.id]
      });
    });
  });
});

// ---- Group 5: CommandPalette ----
describe('5. CommandPalette Search, StaleTime 0, Keyboard Scroll & Database Hits', () => {
  it('re-queries with staleTime 0, scrolls on ArrowDown/Up, handles database hits & error banner', async () => {
    useWorkspaceStore.getState().setCommandPaletteOpen(true);
    let searchCount = 0;

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('q=fail')) {
        return jsonResponse(
          {
            type: 'about:blank',
            title: 'Server Error',
            status: 500,
            detail: 'Lỗi tìm kiếm PostgreSQL',
            errorCode: 'INTERNAL_ERROR',
            traceId: 't-search-err'
          },
          500
        );
      }
      searchCount += 1;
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
            title: 'Architecture Spec',
            icon: null,
            snippet: 'System overview',
            updatedAt: '2026-11-24T08:00:00Z'
          },
          {
            kind: 'database',
            pageId: null,
            spaceId: 'sp-1',
            itemId: null,
            databaseId: 'db-99',
            statusKey: null,
            title: 'SearchDB Sprint',
            icon: 'kanban',
            snippet: 'Sprint board',
            updatedAt: '2026-11-24T08:00:00Z'
          }
        ]
      });
    });

    const { rerender, queryClient } = renderWithProviders(
      <Routes>
        <Route path="*" element={<CommandPalette />} />
        <Route path="/databases/:databaseId" element={<div>Database Route Loaded</div>} />
      </Routes>
    );

    await waitFor(() => {
      expect(screen.getByText('Architecture Spec')).toBeInTheDocument();
    });
    expect(screen.getByText('SearchDB Sprint')).toBeInTheDocument();
    expect(screen.getByText('Bảng task')).toBeInTheDocument();
    expect(searchCount).toBe(1);

    // Reopen triggers fresh search because staleTime is 0
    act(() => {
      useWorkspaceStore.getState().setCommandPaletteOpen(false);
    });
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <Routes>
            <Route path="*" element={<CommandPalette />} />
            <Route path="/databases/:databaseId" element={<div>Database Route Loaded</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    act(() => {
      useWorkspaceStore.getState().setCommandPaletteOpen(true);
    });
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <Routes>
            <Route path="*" element={<CommandPalette />} />
            <Route path="/databases/:databaseId" element={<div>Database Route Loaded</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(searchCount).toBe(2);
    });

    // ArrowDown scrolls into view & Enter navigates to /databases/db-99
    const searchInput = screen.getByPlaceholderText(/Tìm tài liệu/i);
    fireEvent.keyDown(searchInput, { key: 'ArrowDown' });
    expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: 'nearest' });

    fireEvent.keyDown(searchInput, { key: 'Enter' });
    await waitFor(() => {
      expect(screen.getByText('Database Route Loaded')).toBeInTheDocument();
    });

    // Error banner when search fails
    act(() => {
      useWorkspaceStore.getState().setCommandPaletteOpen(true);
    });
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <CommandPalette />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const input2 = screen.getByPlaceholderText(/Tìm tài liệu/i);
    fireEvent.change(input2, { target: { value: 'fail' } });
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Lỗi tìm kiếm PostgreSQL');
    });
    expect(fetchMock).toHaveBeenCalled();
  });

  it('Escape in CommandPalette closes ONLY CommandPalette and leaves underlying AppShell and TrashPage modals open', async () => {
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/workspaces')) return jsonResponse({ items: [] });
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
          space: {
            id: 'sp-1',
            workspaceId: ADMIN_SESSION.workspace.id,
            name: 'Engineering',
            slug: 'engineering',
            icon: 'code',
            isPrivate: false,
            position: 'a0'
          },
          pages: [
            {
              id: 'pg-1',
              spaceId: 'sp-1',
              parentPageId: null,
              title: 'Spec Doc',
              icon: null,
              position: 'a0',
              isLocked: false,
              rowVersion: 1,
              updatedAt: '2026-11-24T08:00:00Z'
            }
          ],
          databases: []
        });
      }
      if (url.endsWith('/api/v1/trash')) {
        return jsonResponse({
          items: [
            {
              id: 'pg-del-1',
              spaceId: 'sp-1',
              title: 'Deleted Spec',
              icon: null,
              deletedAt: '2026-11-24T08:00:00Z',
              updatedAt: '2026-11-24T08:00:00Z',
              databaseItemId: null,
              databaseId: null
            }
          ]
        });
      }
      if (url.includes('/api/v1/search')) {
        return jsonResponse({ query: '', items: [] });
      }
      return jsonResponse({});
    });

    // 1. Over AppShell Rename modal
    const { unmount } = renderWithProviders(
      <Routes>
        <Route path="/" element={<AppShell />}>
          <Route path="spaces/:spaceId" element={<div>Space</div>} />
        </Route>
      </Routes>,
      { initialEntries: ['/spaces/sp-1'] }
    );

    await screen.findByRole('link', { name: 'Spec Doc' });
    fireEvent.click(screen.getByLabelText('Tùy chọn cho Spec Doc'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đổi tên' }));
    expect(screen.getByRole('dialog', { name: 'Đổi tên trang' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.getByRole('dialog', { name: 'Tìm kiếm nhanh tài liệu và task' })).toBeInTheDocument();

    fireEvent.keyDown(screen.getByPlaceholderText(/Tìm tài liệu/i), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Tìm kiếm nhanh tài liệu và task' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Đổi tên trang' })).toBeInTheDocument();

    // Second Escape closes the underlying Rename modal
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Đổi tên trang' })).not.toBeInTheDocument();
    unmount();

    // 2. Over TrashPage confirm modal (including window-level Escape)
    renderWithProviders(
      <>
        <TrashPage />
        <CommandPalette />
      </>
    );

    await screen.findByText('Deleted Spec');
    fireEvent.click(screen.getByRole('button', { name: 'Xóa vĩnh viễn' }));
    expect(screen.getByRole('dialog', { name: 'Xác nhận xóa vĩnh viễn' })).toBeInTheDocument();

    act(() => {
      useWorkspaceStore.getState().setCommandPaletteOpen(true);
    });
    expect(screen.getByRole('dialog', { name: 'Tìm kiếm nhanh tài liệu và task' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Tìm kiếm nhanh tài liệu và task' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Xác nhận xóa vĩnh viễn' })).toBeInTheDocument();
  });
});

// ---- Group 6: TrashPage ----
describe('6. TrashPage RBAC, Alerts, Escape & Empty Trash', () => {
  const trashItems = [
    {
      id: 'pg-del-1',
      spaceId: 'sp-1',
      title: 'Deleted Spec',
      icon: null,
      deletedAt: '2026-11-24T08:00:00Z',
      updatedAt: '2026-11-24T08:00:00Z',
      databaseItemId: null,
      databaseId: null
    }
  ];

  it('enforces viewer/member/admin action visibility', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ items: trashItems }));

    // Viewer sees zero buttons
    useWorkspaceStore.getState().setSession(VIEWER_SESSION);
    const { unmount } = renderWithProviders(<TrashPage />);
    await screen.findByText('Deleted Spec');
    expect(screen.queryByRole('button', { name: 'Khôi phục' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Xóa vĩnh viễn' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Dọn sạch thùng rác' })).not.toBeInTheDocument();
    unmount();

    // Member sees Restore only
    useWorkspaceStore.getState().setSession(MEMBER_SESSION);
    renderWithProviders(<TrashPage />);
    await screen.findByText('Deleted Spec');
    expect(screen.getByRole('button', { name: 'Khôi phục' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Xóa vĩnh viễn' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Dọn sạch thùng rác' })).not.toBeInTheDocument();
  });

  it('handles restore errors, invalidates caches, closes modal on Escape/backdrop, and supports Empty Trash', async () => {
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);
    let currentItems = [...trashItems];

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/trash') && method === 'GET') {
        return jsonResponse({ items: currentItems });
      }
      if (url.endsWith('/api/v1/pages/pg-del-1/restore') && method === 'POST') {
        return jsonResponse(
          {
            type: 'about:blank',
            title: 'Conflict',
            status: 409,
            detail: 'Không thể khôi phục vì bảng cha đã bị xóa.',
            errorCode: 'PARENT_DELETED',
            traceId: 't-restore'
          },
          409
        );
      }
      if (url.endsWith('/api/v1/trash') && method === 'DELETE') {
        currentItems = [];
        return jsonResponse({ ok: true, deletedCount: 1 });
      }
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    renderWithProviders(<TrashPage />, { queryClient });
    await screen.findByText('Deleted Spec');

    // Restore error shows alert
    fireEvent.click(screen.getByRole('button', { name: 'Khôi phục' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Không thể khôi phục vì bảng cha đã bị xóa.');
    });

    // Permanent delete modal opens and closes on Escape
    fireEvent.click(screen.getByRole('button', { name: 'Xóa vĩnh viễn' }));
    expect(screen.getByRole('dialog', { name: 'Xác nhận xóa vĩnh viễn' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Xác nhận xóa vĩnh viễn' })).not.toBeInTheDocument();

    // Backdrop mouseDown closes permanent delete modal
    fireEvent.click(screen.getByRole('button', { name: 'Xóa vĩnh viễn' }));
    const permDialog = screen.getByRole('dialog', { name: 'Xác nhận xóa vĩnh viễn' });
    fireEvent.mouseDown(permDialog);
    expect(screen.queryByRole('dialog', { name: 'Xác nhận xóa vĩnh viễn' })).not.toBeInTheDocument();

    // Admin Empty Trash
    fireEvent.click(screen.getByRole('button', { name: 'Dọn sạch thùng rác' }));
    const emptyDialog = screen.getByRole('dialog', { name: 'Xác nhận dọn sạch thùng rác' });
    fireEvent.click(within(emptyDialog).getByRole('button', { name: 'Dọn sạch thùng rác' }));

    await waitFor(() => {
      expect(screen.getByText('Thùng rác đang trống.')).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/trash'),
      expect.objectContaining({ method: 'DELETE' })
    );
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['search'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['space-tree'] });
  });

  it('renders permanentDelete & emptyTrash errors visibly inside open confirmation modals and clears on dismiss', async () => {
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/trash') && method === 'GET') {
        return jsonResponse({ items: trashItems });
      }
      if (url.endsWith('/api/v1/pages/pg-del-1/permanent') && method === 'DELETE') {
        return jsonResponse(
          {
            type: 'about:blank',
            title: 'Forbidden',
            status: 403,
            detail: 'Trang đang khóa, không thể xóa vĩnh viễn.',
            errorCode: 'PAGE_LOCKED',
            traceId: 't-perm-403'
          },
          403
        );
      }
      if (url.endsWith('/api/v1/trash') && method === 'DELETE') {
        return jsonResponse(
          {
            type: 'about:blank',
            title: 'Server Error',
            status: 500,
            detail: 'Lỗi dọn thùng rác từ máy chủ.',
            errorCode: 'INTERNAL_ERROR',
            traceId: 't-empty-500'
          },
          500
        );
      }
      return jsonResponse({});
    });

    renderWithProviders(<TrashPage />);
    await screen.findByText('Deleted Spec');

    // Permanent delete error appears INSIDE open dialog
    fireEvent.click(screen.getByRole('button', { name: 'Xóa vĩnh viễn' }));
    const permDialog = screen.getByRole('dialog', { name: 'Xác nhận xóa vĩnh viễn' });
    fireEvent.click(within(permDialog).getByRole('button', { name: 'Xóa vĩnh viễn' }));

    await waitFor(() => {
      expect(within(permDialog).getByRole('alert')).toHaveTextContent(
        'Trang đang khóa, không thể xóa vĩnh viễn.'
      );
    });
    expect(screen.getAllByRole('alert')).toHaveLength(1);

    // Closing dialog clears stale error
    fireEvent.click(within(permDialog).getByRole('button', { name: 'Hủy' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // Empty trash error appears INSIDE open dialog and clears on Escape
    fireEvent.click(screen.getByRole('button', { name: 'Dọn sạch thùng rác' }));
    const emptyDialog = screen.getByRole('dialog', { name: 'Xác nhận dọn sạch thùng rác' });
    fireEvent.click(within(emptyDialog).getByRole('button', { name: 'Dọn sạch thùng rác' }));

    await waitFor(() => {
      expect(within(emptyDialog).getByRole('alert')).toHaveTextContent('Lỗi dọn thùng rác từ máy chủ.');
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Xác nhận dọn sạch thùng rác' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

// ---- Group 7: SettingsIntegrationsPage ----
describe('7. SettingsIntegrationsPage Roles, Copy States, Expiry, Profile/Password & Workspace', () => {
  const membersList = [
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

  it('gates /api/v1/databases for non-admin while allowing profile and password forms', async () => {
    useWorkspaceStore.getState().setSession(MEMBER_SESSION);

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/members')) {
        return jsonResponse({ items: membersList });
      }
      if (url.endsWith('/api/v1/auth/me') && method === 'PATCH') {
        return jsonResponse({ user: { ...MEMBER_SESSION.user, displayName: 'Minh Anh Updated' } });
      }
      if (url.endsWith('/api/v1/auth/password') && method === 'PATCH') {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({});
    });

    renderWithProviders(<SettingsIntegrationsPage />);

    await screen.findByText('Minh Anh');
    expect(screen.getByText(/Chỉ quản trị viên/i)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('/api/v1/databases'), expect.anything());

    // Update profile
    fireEvent.change(screen.getByLabelText('Tên hiển thị'), { target: { value: 'Minh Anh Updated' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu hồ sơ' }));
    await waitFor(() => {
      expect(useWorkspaceStore.getState().session?.user.displayName).toBe('Minh Anh Updated');
    });

    // Password mismatch shows inline alert
    fireEvent.change(screen.getByLabelText('Mật khẩu hiện tại'), { target: { value: 'Member@123456' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu mới'), { target: { value: 'NewPass@123456' } });
    fireEvent.change(screen.getByLabelText('Xác nhận mật khẩu mới'), { target: { value: 'Mismatch@123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cập nhật mật khẩu' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Mật khẩu xác nhận không khớp.');

    // Matching passwords submit PATCH /api/v1/auth/password
    fireEvent.change(screen.getByLabelText('Xác nhận mật khẩu mới'), { target: { value: 'NewPass@123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cập nhật mật khẩu' }));
    await waitFor(() => {
      expect(screen.getByText('Đổi mật khẩu thành công.')).toBeInTheDocument();
    });
  });

  it('keeps active session logged in and reconnects WS when changing password in SettingsIntegrationsPage with active useRealtimeConnection', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    useWorkspaceStore.getState().setSession(MEMBER_SESSION);

    const clearSpy = vi.fn();
    setQueryCacheClearer(clearSpy);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/members')) {
        return jsonResponse({ items: membersList });
      }
      if (url.endsWith('/api/v1/auth/password') && method === 'PATCH') {
        // Mirror server closing active tab's old WS with (1008, 'Session rotated') as fresh Set-Cookie is issued
        MockWebSocket.instances[0]?.close(1008, 'Session rotated');
        return jsonResponse({ ok: true, token: 'new-rotated-jwt' });
      }
      if (url.endsWith('/api/v1/auth/session')) {
        return jsonResponse({ authenticated: true, session: MEMBER_SESSION });
      }
      return jsonResponse({});
    });

    function SettingsWithRealtime() {
      useRealtimeConnection(null);
      return <SettingsIntegrationsPage />;
    }

    renderWithProviders(<SettingsWithRealtime />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(MockWebSocket.instances).toHaveLength(1);
    const ws1 = MockWebSocket.instances[0]!;
    act(() => {
      ws1.open();
    });
    expect(useWorkspaceStore.getState().wsConnected).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(screen.getByText('Minh Anh')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Mật khẩu hiện tại'), { target: { value: 'Member@123456' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu mới'), { target: { value: 'NewPass@123456' } });
    fireEvent.change(screen.getByLabelText('Xác nhận mật khẩu mới'), { target: { value: 'NewPass@123456' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cập nhật mật khẩu' }));
      await vi.advanceTimersByTimeAsync(10);
    });

    expect(screen.getByText('Đổi mật khẩu thành công.')).toBeInTheDocument();
    expect(useWorkspaceStore.getState().session?.user.id).toBe(MEMBER_SESSION.user.id);
    expect(clearSpy).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(160);
    });

    expect(MockWebSocket.instances).toHaveLength(2);
    act(() => {
      MockWebSocket.instances[1]!.open();
    });
    expect(useWorkspaceStore.getState().wsConnected).toBe(true);
    expect(useWorkspaceStore.getState().session?.user.id).toBe(MEMBER_SESSION.user.id);
  });

  it('handles expiresInDays, separate copy states, workspace rename, member active toggle & self-role sync', async () => {
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/members') && method === 'GET') {
        return jsonResponse({ items: membersList });
      }
      if (url.endsWith('/api/v1/integrations/api-keys') && method === 'GET') {
        return jsonResponse({ items: [] });
      }
      if (url.endsWith('/api/v1/databases')) {
        return jsonResponse({ items: [{ id: 'db-1', spaceId: 'sp-1', hostPageId: null, name: 'Tasks', icon: 'kanban', position: 'a0', updatedAt: '2026-11-24T08:00:00Z' }] });
      }
      if (url.endsWith('/api/v1/integrations/api-keys') && method === 'POST') {
        return jsonResponse({
          apiKey: {
            id: 'k-1',
            name: 'Antigravity Automation',
            keyPrefix: 'tdk_abc1',
            scopes: ['tasks:read'],
            lastUsedAt: null,
            expiresAt: '2026-12-24T00:00:00Z',
            revokedAt: null,
            createdAt: '2026-11-24T00:00:00Z'
          },
          plainKey: 'tdk_secret_token_123'
        });
      }
      if (url.endsWith('/api/v1/workspace') && method === 'PATCH') {
        return jsonResponse({
          workspace: { ...ADMIN_SESSION.workspace, name: 'TeamDesk Enterprise' }
        });
      }
      if (url.endsWith(`/api/v1/members/${MEMBER_SESSION.user.id}`) && method === 'PATCH') {
        return jsonResponse({
          member: { ...membersList[1], isActive: false }
        });
      }
      if (url.endsWith(`/api/v1/members/${ADMIN_SESSION.user.id}/role`) && method === 'PATCH') {
        return jsonResponse({
          userId: ADMIN_SESSION.user.id,
          role: 'member'
        });
      }
      return jsonResponse({});
    });

    renderWithProviders(<SettingsIntegrationsPage />);
    await screen.findByText('Quang Thanh');

    // Create API Key with expiresInDays=30
    const expiresInput = document.querySelector('#api-key-expires') as HTMLInputElement;
    expect(expiresInput).not.toBeNull();
    fireEvent.change(expiresInput, { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo Agent API Key' }));

    await waitFor(() => {
      expect(screen.getByTestId('created-api-key')).toHaveTextContent('tdk_secret_token_123');
    });
    const postKeyCall = fetchMock.mock.calls.find(
      ([u, i]) => String(u).endsWith('/api/v1/integrations/api-keys') && i?.method === 'POST'
    );
    expect(JSON.parse(String(postKeyCall?.[1]?.body))).toMatchObject({ expiresInDays: 30 });

    // Separate copy states: clicking Chép Key does NOT flip Chép lệnh, and vice versa
    fireEvent.click(screen.getByRole('button', { name: 'Chép Key' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Đã chép' })).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Chép lệnh' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Chép lệnh' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Đã chép lệnh' })).toBeInTheDocument();
    });

    // Workspace rename updates session
    fireEvent.change(screen.getByLabelText('Tên Workspace'), { target: { value: 'TeamDesk Enterprise' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu tên Workspace' }));
    await waitFor(() => {
      expect(useWorkspaceStore.getState().session?.workspace.name).toBe('TeamDesk Enterprise');
    });

    // Member active toggle calls PATCH /api/v1/members/:userId
    fireEvent.click(screen.getByLabelText('Vô hiệu hóa Minh Anh'));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining(`/api/v1/members/${MEMBER_SESSION.user.id}`),
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ isActive: false })
        })
      );
    });

    // Self-role select keeps PATCH /api/v1/members/:userId/role and updates session.role
    fireEvent.change(screen.getByLabelText('Vai trò của Quang Thanh'), { target: { value: 'member' } });
    await waitFor(() => {
      expect(useWorkspaceStore.getState().session?.role).toBe('member');
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(`/api/v1/members/${ADMIN_SESSION.user.id}/role`),
      expect.objectContaining({ method: 'PATCH' })
    );
  });

  it('surfaces load errors for membersQuery/keysQuery and clears saved feedback on validation errors', async () => {
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);
    let failLoads = true;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/members') && method === 'GET') {
        if (failLoads) {
          return jsonResponse(
            {
              type: 'about:blank',
              title: 'Server Error',
              status: 500,
              detail: 'Không tải được danh sách thành viên.',
              errorCode: 'INTERNAL_ERROR',
              traceId: 't-mem-500'
            },
            500
          );
        }
        return jsonResponse({ items: membersList });
      }
      if (url.endsWith('/api/v1/integrations/api-keys') && method === 'GET') {
        if (failLoads) {
          return jsonResponse(
            {
              type: 'about:blank',
              title: 'Server Error',
              status: 500,
              detail: 'Không tải được danh sách khóa API.',
              errorCode: 'INTERNAL_ERROR',
              traceId: 't-key-500'
            },
            500
          );
        }
        return jsonResponse({ items: [] });
      }
      if (url.endsWith('/api/v1/databases')) {
        return jsonResponse({ items: [] });
      }
      if (url.endsWith('/api/v1/auth/me') && method === 'PATCH') {
        return jsonResponse({ user: { ...ADMIN_SESSION.user, displayName: 'Quang Thanh Pro' } });
      }
      if (url.endsWith('/api/v1/auth/password') && method === 'PATCH') {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({});
    });

    renderWithProviders(<SettingsIntegrationsPage />);

    await waitFor(() => {
      const alerts = screen.getAllByRole('alert');
      expect(alerts.some((a) => a.textContent?.includes('Không tải được danh sách thành viên.'))).toBe(true);
      expect(alerts.some((a) => a.textContent?.includes('Không tải được danh sách khóa API.'))).toBe(true);
    });

    // Retry recovers both sections
    failLoads = false;
    const retryButtons = screen.getAllByRole('button', { name: 'Thử lại' });
    expect(retryButtons).toHaveLength(2);
    fireEvent.click(retryButtons[0]!);
    fireEvent.click(retryButtons[1]!);
    await screen.findByText('Quang Thanh');

    // Profile saved message clears when subsequent validation fails
    fireEvent.change(screen.getByLabelText('Tên hiển thị'), { target: { value: 'Quang Thanh Pro' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu hồ sơ' }));
    await screen.findByText('Đã cập nhật tên hiển thị.');

    fireEvent.change(screen.getByLabelText('Tên hiển thị'), { target: { value: 'A' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Lưu hồ sơ' }).closest('form')!);
    expect(screen.getByRole('alert')).toHaveTextContent('Tên hiển thị phải có ít nhất 2 ký tự.');
    expect(screen.queryByText('Đã cập nhật tên hiển thị.')).not.toBeInTheDocument();

    // Password saved message clears when subsequent validation fails
    fireEvent.change(screen.getByLabelText('Mật khẩu hiện tại'), { target: { value: 'OldPass@123' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu mới'), { target: { value: 'NewPass@123456' } });
    fireEvent.change(screen.getByLabelText('Xác nhận mật khẩu mới'), { target: { value: 'NewPass@123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cập nhật mật khẩu' }));
    await screen.findByText('Đổi mật khẩu thành công.');

    fireEvent.change(screen.getByLabelText('Mật khẩu hiện tại'), { target: { value: 'NewPass@123456' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu mới'), { target: { value: 'AnotherPass@1' } });
    fireEvent.change(screen.getByLabelText('Xác nhận mật khẩu mới'), { target: { value: 'Mismatch@1' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Cập nhật mật khẩu' }).closest('form')!);
    expect(
      screen.getAllByRole('alert').some((a) => a.textContent?.includes('Mật khẩu xác nhận không khớp.'))
    ).toBe(true);
    expect(screen.queryByText('Đổi mật khẩu thành công.')).not.toBeInTheDocument();
  });
});

// ---- Group 7: CommandPalette Debounced Search & Keyboard Navigation ----
describe('7. CommandPalette Debounced Search, keepPreviousData & Arrow Navigation', () => {
  it('preserves previous hits during debounced fetch, updates heading on resolution, and supports ArrowDown/ArrowUp/Enter', async () => {
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);
    useWorkspaceStore.getState().setCommandPaletteOpen(true);

    let resolveSearch!: (res: Response) => void;
    const deferredSearch = new Promise<Response>((resolve) => {
      resolveSearch = resolve;
    });

    const recentHits = [
      {
        kind: 'page',
        pageId: 'pg-recent',
        spaceId: 'sp-1',
        itemId: null,
        databaseId: null,
        statusKey: null,
        title: 'Recent Doc',
        icon: null,
        snippet: 'Recent summary',
        updatedAt: '2026-11-24T08:00:00Z'
      }
    ];
    const navHits = [
      {
        kind: 'task',
        pageId: 'pg-nav-1',
        spaceId: 'sp-1',
        itemId: 'it-1',
        databaseId: 'db-nav',
        statusKey: 'todo',
        title: 'NavHitOne',
        icon: null,
        snippet: 'First hit',
        updatedAt: '2026-11-24T09:00:00Z'
      },
      {
        kind: 'task',
        pageId: 'pg-nav-2',
        spaceId: 'sp-1',
        itemId: 'it-2',
        databaseId: 'db-nav',
        statusKey: 'done',
        title: 'NavHitTwo',
        icon: null,
        snippet: 'Second hit',
        updatedAt: '2026-11-24T09:01:00Z'
      }
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/search?q=NavHit')) {
        return deferredSearch;
      }
      if (url.includes('/api/v1/search')) {
        return jsonResponse({ query: '', items: recentHits });
      }
      return jsonResponse({});
    });

    function DatabaseRouteSpy() {
      const loc = useLocation();
      return <div data-testid="nav-target">{loc.pathname + loc.search}</div>;
    }

    renderWithProviders(
      <>
        <CommandPalette />
        <Routes>
          <Route path="/" element={<div>Home</div>} />
          <Route path="/databases/:databaseId" element={<DatabaseRouteSpy />} />
        </Routes>
      </>,
      { initialEntries: ['/'] }
    );

    const dialog = screen.getByRole('dialog', { name: 'Tìm kiếm nhanh tài liệu và task' });
    await within(dialog).findByText('Recent Doc');
    expect(within(dialog).getByText('Cập nhật gần đây')).toBeInTheDocument();

    // Type query and wait past 180ms debounce while GET /search?q=NavHit is still in-flight
    const input = within(dialog).getByPlaceholderText(/Tìm tài liệu/i);
    fireEvent.change(input, { target: { value: 'NavHit' } });

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/search?q=NavHit'),
        expect.anything()
      );
    });

    // Previous hits remain visible (keepPreviousData) and heading stays "Cập nhật gần đây" until resolved
    expect(within(dialog).getByText('Recent Doc')).toBeInTheDocument();
    expect(within(dialog).queryByText('Không tìm thấy tài liệu hoặc task khớp với từ khóa này.')).not.toBeInTheDocument();
    expect(within(dialog).getByText('Cập nhật gần đây')).toBeInTheDocument();

    // Resolve debounced search -> heading updates to Kết quả cho "NavHit" and ArrowDown/ArrowUp/Enter navigate
    await act(async () => {
      resolveSearch(jsonResponse({ query: 'NavHit', items: navHits }));
    });

    await within(dialog).findByText('Kết quả cho "NavHit"');
    const hitOneTitle = within(dialog).getByText(
      (_, el) => el?.tagName === 'SPAN' && el.textContent === 'NavHitOne'
    );
    const hitTwoTitle = within(dialog).getByText(
      (_, el) => el?.tagName === 'SPAN' && el.textContent === 'NavHitTwo'
    );
    expect(hitOneTitle).toBeInTheDocument();
    expect(hitTwoTitle).toBeInTheDocument();

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(hitTwoTitle.closest('button')).toHaveClass('bg-accent-soft');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(hitOneTitle.closest('button')).toHaveClass('bg-accent-soft');

    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => {
      expect(screen.getByTestId('nav-target')).toHaveTextContent('/databases/db-nav?item=it-1');
    });
    expect(useWorkspaceStore.getState().commandPaletteOpen).toBe(false);
  });
});
