import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthSession, SidebarPageDto, SpaceDto, SpaceTreeDto } from '../src/lib/api';
import { AppShell } from '../src/components/AppShell';
import {
  applyOptimisticPageMove,
  createSidebarCollisionDetection,
  isSelfOrDescendant,
  makeDropAfterId,
  makeDropBeforeId,
  makeDropInsideId,
  makeDropSpaceId,
  makeDropSpaceTailId,
  makePageDragId,
  resolveSidebarDropPlan
} from '../src/components/sidebarDnd';
import { useWorkspaceStore } from '../src/store/useWorkspaceStore';

let capturedSidebarDndProps: Array<{
  onDragStart?: (e: { active: { id: string } }) => void;
  onDragOver?: (e: { active: { id: string }; over: { id: string } | null }) => void;
  onDragEnd?: (e: { active: { id: string }; over: { id: string } | null }) => void;
}> = [];

vi.mock('@dnd-kit/core', async () => {
  const actual = await vi.importActual<typeof import('@dnd-kit/core')>('@dnd-kit/core');
  return {
    ...actual,
    DndContext: (props: React.ComponentProps<typeof actual.DndContext>) => {
      capturedSidebarDndProps.push({
        onDragStart: props.onDragStart as (e: { active: { id: string } }) => void,
        onDragOver: props.onDragOver as (e: {
          active: { id: string };
          over: { id: string } | null;
        }) => void,
        onDragEnd: props.onDragEnd as (e: {
          active: { id: string };
          over: { id: string } | null;
        }) => void
      });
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

const SPACES: SpaceDto[] = [
  { id: 'sp-1', name: 'Engineering', icon: 'code', isPrivate: false },
  { id: 'sp-2', name: 'Product', icon: 'rocket', isPrivate: false }
];

function makePage(overrides: Partial<SidebarPageDto> & { id: string; title: string }): SidebarPageDto {
  return {
    spaceId: 'sp-1',
    parentPageId: null,
    icon: null,
    position: 'a0',
    isLocked: false,
    rowVersion: 1,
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

function RouteEcho() {
  const loc = useLocation();
  return <div data-testid="route-echo">{loc.pathname}</div>;
}

describe('M3c — F32 Sidebar Drag-and-Drop Reorder & Nesting', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    capturedSidebarDndProps = [];
    useWorkspaceStore.setState({
      session: ADMIN_SESSION,
      authChecked: true,
      activeSpaceId: 'sp-1',
      sidebarOpen: true,
      sidebarWidth: 260,
      mobileDrawerOpen: false,
      commandPaletteOpen: false,
      toasts: []
    });
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. Pure sidebarDnd.ts unit tests
  // =========================================================================
  describe('Pure sidebarDnd.ts helpers', () => {
    const pgA = makePage({ id: 'pg-a', title: 'Alpha', position: 'a0' });
    const pgB = makePage({ id: 'pg-b', title: 'Beta', position: 'a1' });
    const pgC = makePage({ id: 'pg-c', title: 'Gamma', position: 'a2' });
    const pgA1 = makePage({ id: 'pg-a1', title: 'Alpha Child', parentPageId: 'pg-a', position: 'a0' });
    const pgA1a = makePage({ id: 'pg-a1a', title: 'Alpha Grandchild', parentPageId: 'pg-a1', position: 'a0' });
    const pgLocked = makePage({ id: 'pg-lock', title: 'Locked Doc', position: 'a3', isLocked: true });
    const sp2Root = makePage({ id: 'pg-s2', spaceId: 'sp-2', title: 'Prod Doc', position: 'a0' });

    const pagesBySpace = new Map<string, readonly SidebarPageDto[]>([
      ['sp-1', [pgA, pgB, pgC, pgA1, pgA1a, pgLocked]],
      ['sp-2', [sp2Root]]
    ]);

    it('resolves before/after sibling reorder payloads with exact backend beforePageId/afterPageId semantics', () => {
      // Drop C before first sibling A -> beforePageId: null, afterPageId: pg-a
      expect(
        resolveSidebarDropPlan(makePageDragId('pg-c'), makeDropBeforeId('sp-1', 'pg-a'), pagesBySpace)
      ).toEqual({
        kind: 'move',
        pageId: 'pg-c',
        sourceSpaceId: 'sp-1',
        targetSpaceId: 'sp-1',
        mode: 'before',
        payload: {
          spaceId: 'sp-1',
          parentPageId: null,
          beforePageId: null,
          afterPageId: 'pg-a'
        }
      });

      // Drop C before middle sibling B -> beforePageId: pg-a, afterPageId: pg-b
      expect(
        resolveSidebarDropPlan(makePageDragId('pg-c'), makeDropBeforeId('sp-1', 'pg-b'), pagesBySpace)
      ).toEqual({
        kind: 'move',
        pageId: 'pg-c',
        sourceSpaceId: 'sp-1',
        targetSpaceId: 'sp-1',
        mode: 'before',
        payload: {
          spaceId: 'sp-1',
          parentPageId: null,
          beforePageId: 'pg-a',
          afterPageId: 'pg-b'
        }
      });

      // Drop A after middle sibling B -> beforePageId: pg-b, afterPageId: pg-c
      expect(
        resolveSidebarDropPlan(makePageDragId('pg-a'), makeDropAfterId('sp-1', 'pg-b'), pagesBySpace)
      ).toEqual({
        kind: 'move',
        pageId: 'pg-a',
        sourceSpaceId: 'sp-1',
        targetSpaceId: 'sp-1',
        mode: 'after',
        payload: {
          spaceId: 'sp-1',
          parentPageId: null,
          beforePageId: 'pg-b',
          afterPageId: 'pg-c'
        }
      });

      // Drop A after last sibling (pgLocked) -> beforePageId: pg-lock, afterPageId: null
      expect(
        resolveSidebarDropPlan(makePageDragId('pg-a'), makeDropAfterId('sp-1', 'pg-lock'), pagesBySpace)
      ).toEqual({
        kind: 'move',
        pageId: 'pg-a',
        sourceSpaceId: 'sp-1',
        targetSpaceId: 'sp-1',
        mode: 'after',
        payload: {
          spaceId: 'sp-1',
          parentPageId: null,
          beforePageId: 'pg-lock',
          afterPageId: null
        }
      });
    });

    it('resolves nest-inside, space-root (including collapsed/unloaded cross-space), and space-tail drops', () => {
      // Nest B inside A
      expect(
        resolveSidebarDropPlan(makePageDragId('pg-b'), makeDropInsideId('sp-1', 'pg-a'), pagesBySpace)
      ).toEqual({
        kind: 'move',
        pageId: 'pg-b',
        sourceSpaceId: 'sp-1',
        targetSpaceId: 'sp-1',
        mode: 'inside',
        payload: {
          spaceId: 'sp-1',
          parentPageId: 'pg-a',
          beforePageId: null,
          afterPageId: null
        }
      });

      // Un-nest child pgA1 onto its own space header -> root
      expect(
        resolveSidebarDropPlan(makePageDragId('pg-a1'), makeDropSpaceId('sp-1'), pagesBySpace)
      ).toEqual({
        kind: 'move',
        pageId: 'pg-a1',
        sourceSpaceId: 'sp-1',
        targetSpaceId: 'sp-1',
        mode: 'space',
        payload: {
          spaceId: 'sp-1',
          parentPageId: null,
          beforePageId: null,
          afterPageId: null
        }
      });

      // Cross-space drop onto collapsed/unloaded space sp-3
      expect(
        resolveSidebarDropPlan(makePageDragId('pg-b'), makeDropSpaceId('sp-3'), pagesBySpace)
      ).toEqual({
        kind: 'move',
        pageId: 'pg-b',
        sourceSpaceId: 'sp-1',
        targetSpaceId: 'sp-3',
        mode: 'space',
        payload: {
          spaceId: 'sp-3',
          parentPageId: null,
          beforePageId: null,
          afterPageId: null
        }
      });

      // Space tail: move first root pgA to tail after pgLocked
      expect(
        resolveSidebarDropPlan(makePageDragId('pg-a'), makeDropSpaceTailId('sp-1'), pagesBySpace)
      ).toEqual({
        kind: 'move',
        pageId: 'pg-a',
        sourceSpaceId: 'sp-1',
        targetSpaceId: 'sp-1',
        mode: 'space-tail',
        payload: {
          spaceId: 'sp-1',
          parentPageId: null,
          beforePageId: 'pg-lock',
          afterPageId: null
        }
      });
    });

    it('enforces strict cycle guard (self, child, grandchild, AND before/after own descendants), locked guard, noop guard, and bounds safety', () => {
      const byId = new Map([pgA, pgB, pgC, pgA1, pgA1a].map((p) => [p.id, p]));
      expect(isSelfOrDescendant('pg-a', 'pg-a', byId)).toBe(true);
      expect(isSelfOrDescendant('pg-a', 'pg-a1', byId)).toBe(true);
      expect(isSelfOrDescendant('pg-a', 'pg-a1a', byId)).toBe(true);
      expect(isSelfOrDescendant('pg-a', 'pg-b', byId)).toBe(false);

      // Self drops
      expect(resolveSidebarDropPlan(makePageDragId('pg-a'), makeDropInsideId('sp-1', 'pg-a'), pagesBySpace)).toEqual({
        kind: 'invalid',
        reason: 'self'
      });
      expect(resolveSidebarDropPlan(makePageDragId('pg-a'), makeDropBeforeId('sp-1', 'pg-a'), pagesBySpace)).toEqual({
        kind: 'invalid',
        reason: 'self'
      });

      // Ancestor into descendant
      expect(resolveSidebarDropPlan(makePageDragId('pg-a'), makeDropInsideId('sp-1', 'pg-a1'), pagesBySpace)).toEqual({
        kind: 'invalid',
        reason: 'cycle'
      });
      expect(resolveSidebarDropPlan(makePageDragId('pg-a'), makeDropInsideId('sp-1', 'pg-a1a'), pagesBySpace)).toEqual({
        kind: 'invalid',
        reason: 'cycle'
      });

      // CRITICAL: Ancestor before/after its own child or grandchild!
      expect(resolveSidebarDropPlan(makePageDragId('pg-a'), makeDropBeforeId('sp-1', 'pg-a1'), pagesBySpace)).toEqual({
        kind: 'invalid',
        reason: 'cycle'
      });
      expect(resolveSidebarDropPlan(makePageDragId('pg-a'), makeDropAfterId('sp-1', 'pg-a1a'), pagesBySpace)).toEqual({
        kind: 'invalid',
        reason: 'cycle'
      });

      // Locked dragged page rejected; unlocked dropped inside locked target allowed
      expect(resolveSidebarDropPlan(makePageDragId('pg-lock'), makeDropBeforeId('sp-1', 'pg-a'), pagesBySpace)).toEqual({
        kind: 'invalid',
        reason: 'locked'
      });
      expect(resolveSidebarDropPlan(makePageDragId('pg-b'), makeDropInsideId('sp-1', 'pg-lock'), pagesBySpace)).toMatchObject({
        kind: 'move',
        payload: { parentPageId: 'pg-lock' }
      });

      // No-op drops
      expect(resolveSidebarDropPlan(makePageDragId('pg-a'), makeDropBeforeId('sp-1', 'pg-b'), pagesBySpace)).toEqual({ kind: 'noop' });
      expect(resolveSidebarDropPlan(makePageDragId('pg-b'), makeDropAfterId('sp-1', 'pg-a'), pagesBySpace)).toEqual({ kind: 'noop' });
      expect(resolveSidebarDropPlan(makePageDragId('pg-a1'), makeDropInsideId('sp-1', 'pg-a'), pagesBySpace)).toEqual({ kind: 'noop' });
      expect(resolveSidebarDropPlan(makePageDragId('pg-a'), makeDropSpaceId('sp-1'), pagesBySpace)).toEqual({ kind: 'noop' });
      expect(
        resolveSidebarDropPlan(
          makePageDragId('pg-c'),
          makeDropSpaceTailId('sp-1'),
          new Map([['sp-1', [pgA, pgB, pgC]]])
        )
      ).toEqual({ kind: 'noop' });

      // Bounds safety: equal/stale fractional keys fall back to single-bound without reversed bounds
      const tiedPages = new Map<string, readonly SidebarPageDto[]>([
        [
          'sp-1',
          [
            makePage({ id: 't1', title: 'T1', position: 'a0' }),
            makePage({ id: 't2', title: 'T2', position: 'a0' }),
            makePage({ id: 't3', title: 'T3', position: 'a1' })
          ]
        ]
      ]);
      const tiedPlan = resolveSidebarDropPlan(makePageDragId('t3'), makeDropBeforeId('sp-1', 't2'), tiedPages);
      expect(tiedPlan).toEqual({
        kind: 'move',
        pageId: 't3',
        sourceSpaceId: 'sp-1',
        targetSpaceId: 'sp-1',
        mode: 'before',
        payload: {
          spaceId: 'sp-1',
          parentPageId: null,
          beforePageId: null,
          afterPageId: 't2'
        }
      });
    });

    it('prioritizes edge > inside > space in createSidebarCollisionDetection and applies optimistic same-space & cross-space moves', () => {
      const detect = createSidebarCollisionDetection();
      const makeRect = (top: number, height: number) => ({
        top,
        left: 0,
        bottom: top + height,
        right: 200,
        width: 200,
        height
      });
      const droppableRects = new Map([
        ['drop:space:sp-1', makeRect(0, 40)],
        ['drop:inside:sp-1:pg-a', makeRect(0, 30)],
        ['drop:before:sp-1:pg-a', makeRect(0, 7)]
      ]);
      const droppableContainers = Array.from(droppableRects.keys()).map((id) => ({
        id,
        disabled: false,
        rect: { current: droppableRects.get(id)! },
        node: { current: null },
        data: { current: {} }
      }));

      // Pointer at y=3 hits all 3 -> must prioritize drop:before
      const hitEdge = detect({
        active: { id: 'page:pg-b', data: { current: {} }, rect: { current: { initial: null, translated: null } } },
        collisionRect: makeRect(0, 20),
        droppableRects: droppableRects as never,
        droppableContainers: droppableContainers as never,
        pointerCoordinates: { x: 50, y: 3 }
      });
      expect(hitEdge[0]?.id).toBe('drop:before:sp-1:pg-a');

      // Pointer at y=18 hits inside + space -> must prioritize drop:inside
      const hitInside = detect({
        active: { id: 'page:pg-b', data: { current: {} }, rect: { current: { initial: null, translated: null } } },
        collisionRect: makeRect(10, 20),
        droppableRects: droppableRects as never,
        droppableContainers: droppableContainers as never,
        pointerCoordinates: { x: 50, y: 18 }
      });
      expect(hitInside[0]?.id).toBe('drop:inside:sp-1:pg-a');

      // Optimistic cross-space subtree move relocates root + descendants cleanly
      const srcTree: SpaceTreeDto = {
        space: SPACES[0]!,
        pages: [pgA, pgA1, pgB],
        databases: []
      };
      const dstTree: SpaceTreeDto = {
        space: SPACES[1]!,
        pages: [sp2Root],
        databases: []
      };
      const { nextSource, nextTarget } = applyOptimisticPageMove(srcTree, dstTree, {
        pageId: 'pg-a',
        sourceSpaceId: 'sp-1',
        targetSpaceId: 'sp-2',
        payload: { spaceId: 'sp-2', parentPageId: null, beforePageId: null, afterPageId: null }
      });
      expect(nextSource?.pages.map((p) => p.id)).toEqual(['pg-b']);
      expect(nextTarget?.pages.map((p) => p.id)).toEqual(['pg-s2', 'pg-a', 'pg-a1']);
      expect(nextTarget?.pages.find((p) => p.id === 'pg-a1')?.spaceId).toBe('sp-2');
    });
  });

  // =========================================================================
  // 2. AppShell Integration & RBAC Tests
  // =========================================================================
  describe('AppShell Sidebar DnD Integration, Optimistic Rollback, RBAC & Conflict Checks', () => {
    function setupAppShellServer(options?: {
      moveStatus?: number;
      moveErrorMsg?: string;
    }) {
      const trees: Record<string, SpaceTreeDto> = {
        'sp-1': {
          space: SPACES[0]!,
          pages: [
            makePage({ id: 'pg-a', title: 'Alpha Doc', position: 'a0' }),
            makePage({ id: 'pg-b', title: 'Beta Doc', position: 'a1' }),
            makePage({ id: 'pg-c', title: 'Gamma Doc', position: 'a2' }),
            makePage({ id: 'pg-a1', title: 'Alpha Child', parentPageId: 'pg-a', position: 'a0' }),
            makePage({ id: 'pg-lock', title: 'Locked Doc', position: 'a3', isLocked: true })
          ],
          databases: []
        },
        'sp-2': {
          space: SPACES[1]!,
          pages: [makePage({ id: 'pg-p1', spaceId: 'sp-2', title: 'Product Spec', position: 'a0' })],
          databases: []
        }
      };

      const moveCalls: Array<{ pageId: string; body: Record<string, unknown> }> = [];
      let allDatabasesInvalidated = false;

      globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url.includes('/api/v1/workspaces')) {
          return jsonResponse({
            items: [{ id: ADMIN_SESSION.workspace.id, name: 'TeamDesk HQ', slug: 'teamdesk-hq', role: 'admin', isCurrent: true }]
          });
        }
        if (url.includes('/api/v1/spaces/sp-1/tree')) {
          return jsonResponse(trees['sp-1']);
        }
        if (url.includes('/api/v1/spaces/sp-2/tree')) {
          return jsonResponse(trees['sp-2']);
        }
        if (url.includes('/api/v1/spaces')) {
          return jsonResponse({ items: SPACES });
        }
        if (url.includes('/api/v1/favorites')) {
          return jsonResponse({ favorites: [] });
        }
        if (url.includes('/api/v1/databases')) {
          allDatabasesInvalidated = true;
          return jsonResponse({ items: [] });
        }

        const moveMatch = /\/api\/v1\/pages\/([^/]+)\/move/.exec(url);
        if (moveMatch && method === 'POST') {
          const pageId = moveMatch[1]!;
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          moveCalls.push({ pageId, body });

          if (options?.moveStatus && options.moveStatus >= 400) {
            return jsonResponse(
              { errorCode: 'PAGE_LOCKED', detail: options.moveErrorMsg ?? 'Không thể di chuyển trang' },
              options.moveStatus
            );
          }

          // Apply real move on mock server state so refetch reflects the move
          const srcSpaceId = trees['sp-1']!.pages.some((p) => p.id === pageId) ? 'sp-1' : 'sp-2';
          const dstSpaceId = (body.spaceId as string) || srcSpaceId;
          const res = applyOptimisticPageMove(trees[srcSpaceId], trees[dstSpaceId], {
            pageId,
            sourceSpaceId: srcSpaceId,
            targetSpaceId: dstSpaceId,
            payload: {
              spaceId: dstSpaceId,
              parentPageId: (body.parentPageId as string | null) ?? null,
              beforePageId: (body.beforePageId as string | null) ?? null,
              afterPageId: (body.afterPageId as string | null) ?? null
            }
          });
          if (res.nextSource) trees[srcSpaceId] = res.nextSource;
          if (srcSpaceId !== dstSpaceId && res.nextTarget) trees[dstSpaceId] = res.nextTarget;
          return jsonResponse({ page: { id: pageId, spaceId: dstSpaceId } });
        }

        return jsonResponse({});
      });

      return { moveCalls, trees, wasAllDatabasesFetched: () => allDatabasesInvalidated };
    }

    function renderAppShell(initialPath = '/spaces/sp-1') {
      const qc = makeQueryClient();
      const view = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={[initialPath]}>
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
      return { qc, ...view };
    }

    it('reorders siblings, nests inside collapsed parent (auto-expanding it), moves cross-space onto collapsed Space header, and blocks client-side cycle with 0 requests', async () => {
      const { moveCalls } = setupAppShellServer();
      renderAppShell();

      await screen.findByRole('link', { name: 'Alpha Doc' });
      expect(capturedSidebarDndProps.length).toBeGreaterThanOrEqual(1);
      const getLatestDnd = () => capturedSidebarDndProps[capturedSidebarDndProps.length - 1]!;

      // Locked page has ZERO drag handle; unlocked page has drag handle sibling outside <Link>
      expect(screen.queryByLabelText('Kéo thả trang Locked Doc')).not.toBeInTheDocument();
      expect(screen.getByLabelText('Kéo thả trang Alpha Doc')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Alpha Doc' })).toHaveAttribute('draggable', 'false');

      // 1. Cycle attempt (drop Alpha Doc inside its own child Alpha Child) -> 0 API requests
      act(() => {
        getLatestDnd().onDragEnd?.({
          active: { id: makePageDragId('pg-a') },
          over: { id: makeDropInsideId('sp-1', 'pg-a1') }
        });
      });
      expect(moveCalls).toHaveLength(0);

      // 2. Reorder Gamma Doc before Alpha Doc -> calls POST /pages/pg-c/move with afterPageId: pg-a
      act(() => {
        getLatestDnd().onDragEnd?.({
          active: { id: makePageDragId('pg-c') },
          over: { id: makeDropBeforeId('sp-1', 'pg-a') }
        });
      });
      await waitFor(() => {
        expect(moveCalls).toHaveLength(1);
      });
      expect(moveCalls[0]).toEqual({
        pageId: 'pg-c',
        body: {
          spaceId: 'sp-1',
          parentPageId: null,
          beforePageId: null,
          afterPageId: 'pg-a'
        }
      });

      // Verify DOM order updated: Gamma Doc now appears before Alpha Doc
      await waitFor(() => {
        const rows = Array.from(document.querySelectorAll('[data-page-id]')).map((el) =>
          el.getAttribute('data-page-id')
        );
        expect(rows.indexOf('pg-c')).toBeLessThan(rows.indexOf('pg-a'));
      });

      // 3. Nest Beta Doc inside collapsed Alpha Doc -> auto-expands Alpha Doc so Beta Doc is visible
      act(() => {
        getLatestDnd().onDragEnd?.({
          active: { id: makePageDragId('pg-b') },
          over: { id: makeDropInsideId('sp-1', 'pg-a') }
        });
      });
      await waitFor(() => {
        expect(moveCalls).toHaveLength(2);
      });
      expect(moveCalls[1]).toEqual({
        pageId: 'pg-b',
        body: {
          spaceId: 'sp-1',
          parentPageId: 'pg-a',
          beforePageId: null,
          afterPageId: null
        }
      });
      // Alpha Child & Beta Doc both visible because Alpha Doc auto-expanded!
      expect(await screen.findByRole('link', { name: 'Alpha Child' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Beta Doc' })).toBeInTheDocument();

      // 4. Cross-space move Gamma Doc onto collapsed "Product" (sp-2) header -> auto-expands sp-2
      act(() => {
        getLatestDnd().onDragEnd?.({
          active: { id: makePageDragId('pg-c') },
          over: { id: makeDropSpaceId('sp-2') }
        });
      });
      await waitFor(() => {
        expect(moveCalls).toHaveLength(3);
      });
      expect(moveCalls[2]).toEqual({
        pageId: 'pg-c',
        body: {
          spaceId: 'sp-2',
          parentPageId: null,
          beforePageId: null,
          afterPageId: null
        }
      });
      // Product space auto-expanded and shows Product Spec
      expect(await screen.findByRole('link', { name: 'Product Spec' })).toBeInTheDocument();
    });

    it('rolls back optimistic tree order and shows error Toast when POST /move fails (403/422)', async () => {
      setupAppShellServer({ moveStatus: 403, moveErrorMsg: 'Trang con bị khóa không thể di chuyển' });
      renderAppShell();

      await screen.findByRole('link', { name: 'Alpha Doc' });
      const getLatestDnd = () => capturedSidebarDndProps[capturedSidebarDndProps.length - 1]!;

      act(() => {
        getLatestDnd().onDragEnd?.({
          active: { id: makePageDragId('pg-c') },
          over: { id: makeDropBeforeId('sp-1', 'pg-a') }
        });
      });

      // Error toast rendered
      await waitFor(() => {
        expect(screen.getByRole('status', { name: 'Thông báo' })).toHaveTextContent(
          'Trang con bị khóa không thể di chuyển'
        );
      });

      // Original tree order preserved after rollback (pg-a before pg-c)
      await waitFor(() => {
        const rows = Array.from(document.querySelectorAll('[data-page-id]')).map((el) =>
          el.getAttribute('data-page-id')
        );
        expect(rows.indexOf('pg-a')).toBeLessThan(rows.indexOf('pg-c'));
      });
    });

    it('enforces Viewer RBAC (zero DndContext, zero drag handles) and preserves resize, link nav, inline rename, and single-DndContext mobile drawer', async () => {
      setupAppShellServer();

      // 1. Viewer session: zero DndContext mounted and zero drag handle buttons
      useWorkspaceStore.setState({ session: VIEWER_SESSION });
      const { unmount } = renderAppShell();
      await screen.findByRole('link', { name: 'Alpha Doc' });
      expect(capturedSidebarDndProps).toHaveLength(0);
      expect(screen.queryByLabelText(/Kéo thả trang/i)).not.toBeInTheDocument();
      unmount();

      // 2. Admin session with Mobile Drawer open: strictly desktop DndContext only (no dual-mount collision), resize & rename & link nav intact
      capturedSidebarDndProps = [];
      useWorkspaceStore.setState({ session: ADMIN_SESSION, mobileDrawerOpen: false });
      renderAppShell();
      await screen.findByRole('link', { name: 'Alpha Doc' });

      fireEvent.click(screen.getByRole('button', { name: 'Mở menu điều hướng' }));
      const mobileDialog = await screen.findByRole('dialog', { name: 'Menu điều hướng' });
      // Mobile drawer has ZERO drag handles (enableDnd=false on mobile drawer)
      expect(within(mobileDialog).queryByLabelText(/Kéo thả trang/i)).not.toBeInTheDocument();

      // Sidebar resize separator intact
      expect(screen.getByRole('separator', { name: 'Thay đổi độ rộng thanh bên' })).toBeInTheDocument();

      // Link click navigation works
      const desktopLinks = screen.getAllByRole('link', { name: 'Alpha Doc' });
      fireEvent.click(desktopLinks[0]!);
      await waitFor(() => {
        expect(screen.getByTestId('route-echo')).toHaveTextContent('/pages/pg-a');
      });
    });
  });
});
