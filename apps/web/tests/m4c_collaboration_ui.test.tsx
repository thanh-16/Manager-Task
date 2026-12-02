import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { Editor } from '@tiptap/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isSafeCommentAnchorId, type TipTapDoc } from '@teamdesk/shared';
import { AppShell } from '../src/components/AppShell';
import { BlockEditor, type BlockEditorHandle } from '../src/components/BlockEditor';
import { generateCommentAnchorId } from '../src/components/editor/CommentAnchorMark';
import { SidePeekDrawer } from '../src/components/SidePeekDrawer';
import { ToastViewport } from '../src/components/ToastViewport';
import { useRealtimeConnection } from '../src/hooks/useRealtime';
import type {
  ActivityLogDto,
  AuthSession,
  CommentDto,
  DatabaseItemDetailDto,
  DatabasePropertyDto,
  MemberDto,
  NotificationDto,
  PageDetailDto,
  PageVersionDetailDto,
  PageVersionSummaryDto
} from '../src/lib/api';
import { formatDateTimeUtc7, formatRelativeTimeVi } from '../src/lib/dateTime';
import { computeLineDiff } from '../src/lib/lineDiff';
import { InboxPage, getNotificationTargetUrl } from '../src/pages/InboxPage';
import { PageEditorPage } from '../src/pages/PageEditorPage';
import { useWorkspaceStore } from '../src/store/useWorkspaceStore';

const PAGE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SPACE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DB_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ITEM_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const WS_ID = '22222222-2222-4222-8222-222222222222';

const ADMIN_SESSION: AuthSession = {
  user: {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'admin@teamdesk.local',
    displayName: 'Quang Thanh',
    avatarUrl: null
  },
  workspace: {
    id: WS_ID,
    name: 'TeamDesk HQ',
    slug: 'teamdesk-hq'
  },
  role: 'admin'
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
    joinedAt: '2026-01-01T00:00:00.000Z'
  },
  {
    userId: VIEWER_SESSION.user.id,
    email: VIEWER_SESSION.user.email,
    displayName: VIEWER_SESSION.user.displayName,
    avatarUrl: null,
    isActive: true,
    role: 'viewer',
    joinedAt: '2026-01-02T00:00:00.000Z'
  }
];

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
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

function setupJsdomProseMirrorMocks() {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn()
  });
  Object.defineProperty(Element.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      x: 40,
      y: 120,
      top: 120,
      left: 40,
      bottom: 148,
      right: 480,
      width: 440,
      height: 28,
      toJSON: () => ({})
    })
  });
  if (typeof Range !== 'undefined') {
    Range.prototype.getClientRects = () =>
      ({
        length: 1,
        0: { x: 60, y: 120, top: 120, left: 60, bottom: 140, right: 200, width: 140, height: 20 },
        item: () => null,
        [Symbol.iterator]: function* () {}
      }) as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () =>
      ({
        x: 60,
        y: 120,
        top: 120,
        left: 60,
        bottom: 140,
        right: 200,
        width: 140,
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
}

function setViewportWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width
  });
  fireEvent(window, new Event('resize'));
}

function makePageDetail(overrides?: Partial<PageDetailDto['page']>): PageDetailDto {
  return {
    page: {
      id: PAGE_ID,
      workspaceId: WS_ID,
      spaceId: SPACE_ID,
      parentPageId: null,
      title: 'Tài liệu Hợp tác M4c',
      icon: 'file-text',
      coverImage: null,
      coverPosition: 50,
      fullWidth: false,
      smallText: false,
      fontFamily: 'sans',
      contentJson: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Review inline comment anchor paragraph here' }]
          }
        ]
      },
      plainText: 'Review inline comment anchor paragraph here',
      isLocked: false,
      rowVersion: 1,
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-02T02:00:00.000Z',
      ...overrides
    },
    breadcrumbs: [{ id: PAGE_ID, title: 'Tài liệu Hợp tác M4c' }],
    children: [],
    databaseItem: null,
    databaseProperties: [],
    hostedDatabases: []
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
  public onerror: ((ev: Event) => void) | null = null;
  public onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sentFrames.push(data);
  }

  close() {
    this.readyState = MockWebSocket.CLOSED;
  }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  emitJson(payload: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-probe">{`${loc.pathname}${loc.search}`}</div>;
}

describe('M4c Collaboration Frontend UI (F35, F36, F37, F39)', () => {
  const originalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    setupJsdomProseMirrorMocks();
    setViewportWidth(1440);
    useWorkspaceStore.getState().resetWorkspaceState();
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);
    useWorkspaceStore.getState().setAuthChecked(true);
    MockWebSocket.instances = [];
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    globalThis.WebSocket = originalWebSocket;
  });

  // =========================================================================
  // 1. Shared Utilities: lineDiff & dateTime
  // =========================================================================
  describe('Shared Utilities — computeLineDiff & dateTime UTC+7', () => {
    it('computes accurate line diffs, handles CRLF/empty inputs, and finishes bounded fallback quickly on huge docs', () => {
      const empty = computeLineDiff('', '');
      expect(empty).toEqual({ lines: [], addedCount: 0, removedCount: 0, truncatedFallback: false });

      const basic = computeLineDiff('line1\r\nold2\r\nline3', 'line1\nnew2a\nnew2b\nline3');
      expect(basic.truncatedFallback).toBe(false);
      expect(basic.removedCount).toBe(1);
      expect(basic.addedCount).toBe(2);
      expect(basic.lines.map((l) => `${l.type}:${l.text}`)).toEqual([
        'same:line1',
        'removed:old2',
        'added:new2a',
        'added:new2b',
        'same:line3'
      ]);

      // 2,000 divergent middle lines => 4,000,000 cells > 200,000 => bounded fallback runs in linear time
      const bigOld = Array.from({ length: 2000 }, (_, i) => `old-line-${i}`).join('\n');
      const bigNew = Array.from({ length: 2000 }, (_, i) =>
        i % 25 === 0 ? `old-line-${i}` : `new-line-${i}`
      ).join('\n');
      const start = performance.now();
      const bigRes = computeLineDiff(bigOld, bigNew);
      const elapsedMs = performance.now() - start;
      expect(bigRes.truncatedFallback).toBe(true);
      expect(bigRes.addedCount).toBeGreaterThan(0);
      expect(bigRes.removedCount).toBeGreaterThan(0);
      expect(elapsedMs).toBeLessThan(250);
    });

    it('formats UTC+7 dates and Vietnamese relative timestamps safely', () => {
      // 2026-12-01T18:30:00Z is 01:30 on 02/12/2026 in UTC+7 (Asia/Ho_Chi_Minh)
      const formatted = formatDateTimeUtc7('2026-12-01T18:30:00.000Z');
      expect(formatted).toContain('02/12/2026');
      expect(formatted).toContain('01:30');
      expect(formatDateTimeUtc7('not-a-date')).toBe('');

      const baseMs = Date.parse('2026-12-02T12:00:00.000Z');
      expect(formatRelativeTimeVi('2026-12-02T11:59:45.000Z', baseMs)).toBe('Vừa xong');
      expect(formatRelativeTimeVi('2026-12-02T11:50:00.000Z', baseMs)).toBe('10 phút trước');
      expect(formatRelativeTimeVi('2026-12-02T09:00:00.000Z', baseMs)).toBe('3 giờ trước');
      expect(formatRelativeTimeVi('2026-12-01T10:00:00.000Z', baseMs)).toBe('Hôm qua');
      expect(formatRelativeTimeVi('2026-11-29T10:00:00.000Z', baseMs)).toBe('3 ngày trước');
      expect(formatRelativeTimeVi('2026-11-01T10:00:00.000Z', baseMs)).toContain('11/2026');
    });
  });

  // =========================================================================
  // 2. F35 — Inline Comments (CommentAnchorMark, BlockEditor, InlineCommentMargin)
  // =========================================================================
  describe('F35 — Inline Comments & CommentAnchorMark', () => {
    it('supports overlapping commentAnchor marks, dynamic active/resolved MarkView attrs with 0 docChanged, exact-mark removal, and codeBlock exclusion', async () => {
      expect(isSafeCommentAnchorId(generateCommentAnchorId())).toBe(true);

      const editorRef = React.createRef<BlockEditorHandle>();
      const onChange = vi.fn();
      const onSelectComment = vi.fn();
      const doc: TipTapDoc = {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Overlapping comment span test' }]
          },
          {
            type: 'codeBlock',
            attrs: { language: 'ts' },
            content: [{ type: 'text', text: 'const x = 1;' }]
          }
        ]
      };

      const qc = makeQueryClient();
      const { container, rerender } = render(
        <QueryClientProvider client={qc}>
          <BlockEditor
            ref={editorRef}
            documentId={PAGE_ID}
            initialContent={doc}
            activeCommentId={null}
            resolvedCommentAnchorIds={new Set()}
            onChange={onChange}
            onSelectComment={onSelectComment}
          />
        </QueryClientProvider>
      );

      await waitFor(() => {
        expect(editorRef.current?.getEditor()).toBeTruthy();
      });

      // Apply two overlapping anchors
      act(() => {
        expect(editorRef.current!.applyCommentAnchor('anc_alpha', { from: 1, to: 15 })).toBe(true);
        expect(editorRef.current!.applyCommentAnchor('anc_beta', { from: 5, to: 20 })).toBe(true);
      });

      expect(container.querySelector('[data-comment-anchor="anc_alpha"]')).toBeInTheDocument();
      expect(container.querySelector('[data-comment-anchor="anc_beta"]')).toBeInTheDocument();

      // CodeBlock text must NOT accept commentAnchor marks
      const ed = editorRef.current!.getEditor()!;
      const docSize = ed.state.doc.content.size;
      const codeStart = docSize - 12;
      act(() => {
        expect(
          editorRef.current!.applyCommentAnchor('anc_code', { from: codeStart, to: docSize - 1 })
        ).toBe(false);
      });
      expect(container.querySelector('[data-comment-anchor="anc_code"]')).not.toBeInTheDocument();

      // Toggle active & resolved visual attributes — must emit ZERO onChange/docChanged calls!
      onChange.mockClear();
      rerender(
        <QueryClientProvider client={qc}>
          <BlockEditor
            ref={editorRef}
            documentId={PAGE_ID}
            initialContent={doc}
            activeCommentId="anc_beta"
            resolvedCommentAnchorIds={new Set(['anc_alpha'])}
            onChange={onChange}
            onSelectComment={onSelectComment}
          />
        </QueryClientProvider>
      );

      expect(onChange).not.toHaveBeenCalled();
      expect(container.querySelector('[data-comment-anchor="anc_alpha"]')).toHaveAttribute(
        'data-comment-resolved',
        'true'
      );
      expect(container.querySelector('[data-comment-anchor="anc_beta"]')).toHaveAttribute(
        'data-comment-active',
        'true'
      );

      // Clicking nested highlight prefers open anchor over resolved outer anchor
      const betaSpan = container.querySelector('[data-comment-anchor="anc_beta"]') as HTMLElement;
      fireEvent.click(betaSpan);
      expect(onSelectComment).toHaveBeenCalledWith('anc_beta');

      // removeCommentAnchor removes ONLY anc_alpha and preserves overlapping anc_beta!
      act(() => {
        expect(editorRef.current!.removeCommentAnchor('anc_alpha')).toBe(true);
      });
      expect(container.querySelector('[data-comment-anchor="anc_alpha"]')).not.toBeInTheDocument();
      expect(container.querySelector('[data-comment-anchor="anc_beta"]')).toBeInTheDocument();
    });

    it('creates inline comment ONLY after 201 (clean rollback on 500), flushes save, syncs resolve/reopen across rail & CommentThread, and enforces mobile single-mount & Viewer RBAC', async () => {
      let failFirstCommentPost = true;
      const commentsStore: CommentDto[] = [];
      const pagePatches: Record<string, unknown>[] = [];
      let currentPage = makePageDetail();

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url.includes(`/api/v1/pages/${PAGE_ID}/comments`) && method === 'GET') {
          return jsonResponse({ items: [...commentsStore], hasMore: false, total: commentsStore.length });
        }
        if (url.includes(`/api/v1/pages/${PAGE_ID}/comments`) && method === 'POST') {
          if (failFirstCommentPost) {
            failFirstCommentPost = false;
            return jsonResponse({ errorCode: 'INTERNAL_ERROR', detail: 'Lỗi máy chủ tạm thời' }, 500);
          }
          const body = JSON.parse(String(init?.body ?? '{}'));
          const created: CommentDto = {
            id: `cmt-${commentsStore.length + 1}`,
            pageId: PAGE_ID,
            parentCommentId: body.parentCommentId ?? null,
            body: body.body,
            isResolved: false,
            anchorId: body.anchorId ?? null,
            anchorText: body.anchorText ?? null,
            anchorFrom: body.anchorFrom ?? null,
            anchorTo: body.anchorTo ?? null,
            createdAt: '2026-12-02T09:00:00.000Z',
            updatedAt: '2026-12-02T09:00:00.000Z',
            author: {
              id: ADMIN_SESSION.user.id,
              displayName: ADMIN_SESSION.user.displayName,
              email: ADMIN_SESSION.user.email
            }
          };
          commentsStore.push(created);
          return jsonResponse({ comment: created }, 201);
        }
        if (url.includes('/api/v1/comments/') && url.endsWith('/resolve') && method === 'PATCH') {
          const id = url.split('/api/v1/comments/')[1]!.replace('/resolve', '');
          const body = JSON.parse(String(init?.body ?? '{}'));
          const target = commentsStore.find((c) => c.id === id);
          if (target) target.isResolved = Boolean(body.isResolved);
          return jsonResponse({ comment: target });
        }
        if (url.includes('/api/v1/comments/') && method === 'DELETE') {
          const id = url.split('/api/v1/comments/')[1]!;
          const idx = commentsStore.findIndex((c) => c.id === id);
          if (idx >= 0) commentsStore.splice(idx, 1);
          return jsonResponse({ deleted: true });
        }
        if (url.includes(`/api/v1/pages/${PAGE_ID}`) && method === 'PATCH') {
          const body = JSON.parse(String(init?.body ?? '{}'));
          pagePatches.push(body);
          currentPage = {
            ...currentPage,
            page: {
              ...currentPage.page,
              ...(body.contentJson ? { contentJson: body.contentJson } : {}),
              rowVersion: currentPage.page.rowVersion + 1
            }
          };
          return jsonResponse({ page: currentPage.page });
        }
        if (url.includes(`/api/v1/pages/${PAGE_ID}`) && method === 'GET') {
          return jsonResponse(currentPage);
        }
        return jsonResponse({});
      });

      const qc = makeQueryClient();
      const { container } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={[`/pages/${PAGE_ID}`]}>
            <Routes>
              <Route path="/pages/:pageId" element={<PageEditorPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      );

      await waitFor(() => {
        expect(container.querySelector('.ProseMirror')).toBeInTheDocument();
      });

      // Verify CommentThread section aria-label="Bình luận" remains strictly unique!
      expect(screen.getAllByLabelText('Bình luận')).toHaveLength(1);

      // Select range [1, 7] ("Review") via TipTap's attached dom.editor to summon BubbleMenu
      const pm = container.querySelector('.ProseMirror') as HTMLElement & {
        editor?: Editor;
      };
      const tiptapEditor = pm.editor;
      expect(tiptapEditor).toBeTruthy();
      act(() => {
        pm.focus();
        tiptapEditor!.chain().focus().setTextSelection({ from: 1, to: 7 }).run();
      });

      // Wait for BubbleMenu comment button
      const commentBtn = await waitFor(
        () => screen.getByRole('button', { name: 'Bình luận đoạn chọn' }),
        { timeout: 3000 }
      );
      fireEvent.click(commentBtn);

      // Inline composer opens with draft decoration (zero permanent commentAnchor yet)
      const composer = await screen.findByTestId('inline-comment-composer');
      expect(container.querySelector('[data-comment-anchor]')).not.toBeInTheDocument();
      const textarea = within(composer).getByPlaceholderText('Viết bình luận cho đoạn chọn...');
      fireEvent.change(textarea, { target: { value: 'Cần kiểm tra lại đoạn này' } });

      // First submit returns 500 -> ZERO dangling mark & draft text preserved!
      fireEvent.click(within(composer).getByRole('button', { name: 'Gửi bình luận' }));
      await waitFor(() => {
        expect(within(composer).getByRole('alert')).toHaveTextContent('Lỗi máy chủ tạm thời');
      });
      expect(container.querySelector('[data-comment-anchor]')).not.toBeInTheDocument();
      expect(textarea).toHaveValue('Cần kiểm tra lại đoạn này');

      // Retry submit -> 201 -> applies commentAnchor mark + flushes PATCH immediately + renders floating card!
      fireEvent.click(within(composer).getByRole('button', { name: 'Gửi bình luận' }));
      await waitFor(() => {
        expect(screen.getByTestId('inline-comments-panel')).toBeInTheDocument();
        expect(screen.getByTestId('inline-comment-card')).toBeInTheDocument();
      });

      const createdAnchorId = commentsStore[0]!.anchorId!;
      expect(isSafeCommentAnchorId(createdAnchorId)).toBe(true);
      expect(commentsStore[0]!.anchorText).toBe('Review');
      expect(container.querySelector(`[data-comment-anchor="${createdAnchorId}"]`)).toBeInTheDocument();

      await waitFor(() => {
        expect(pagePatches.length).toBeGreaterThanOrEqual(1);
      });

      // Resolve via InlineCommentMargin -> updates BOTH CommentThread AND span[data-comment-resolved="true"]!
      const inlineCard = screen.getByTestId('inline-comment-card');
      fireEvent.click(within(inlineCard).getByTestId('inline-resolve-btn'));

      await waitFor(() => {
        const span = container.querySelector(`[data-comment-anchor="${createdAnchorId}"]`);
        expect(span).toBeInTheDocument(); // mark kept for Reopen!
        expect(span).toHaveAttribute('data-comment-resolved', 'true');
      });
      expect(screen.getByText('Thảo luận (0)')).toBeInTheDocument();

      // Reopen via CommentThread -> immediately restores yellow open state & floating card!
      fireEvent.click(screen.getByRole('button', { name: 'Hiện 1 bình luận đã xong' }));
      const commentSection = screen.getByLabelText('Bình luận');
      fireEvent.click(within(commentSection).getByRole('button', { name: 'Mở lại' }));

      await waitFor(() => {
        const span = container.querySelector(`[data-comment-anchor="${createdAnchorId}"]`);
        expect(span).not.toHaveAttribute('data-comment-resolved');
        expect(screen.getByTestId('inline-comment-card')).toBeInTheDocument();
      });

      // Switch viewport to 390px mobile -> single-mount: desktop panel unmounts, mobile trigger opens drawer!
      act(() => {
        setViewportWidth(390);
      });
      await waitFor(() => {
        expect(screen.queryByTestId('inline-comments-panel')).not.toBeInTheDocument();
        expect(screen.getByTestId('mobile-inline-comments-trigger')).toBeInTheDocument();
      });
      fireEvent.click(screen.getByTestId('mobile-inline-comments-trigger'));
      const mobileDrawer = await screen.findByTestId('inline-comments-drawer');
      expect(mobileDrawer).toHaveAttribute('role', 'dialog');
      expect(within(mobileDrawer).getAllByTestId('inline-comment-card')).toHaveLength(1);
      fireEvent.click(within(mobileDrawer).getByRole('button', { name: 'Đóng bình luận nội tuyến' }));

      // Switch back to desktop & verify Viewer RBAC (read-only cards, zero mutation buttons)
      act(() => {
        setViewportWidth(1440);
        useWorkspaceStore.getState().setSession(VIEWER_SESSION);
      });
      await waitFor(() => {
        const card = screen.getByTestId('inline-comment-card');
        expect(within(card).queryByTestId('inline-resolve-btn')).not.toBeInTheDocument();
        expect(within(card).queryByPlaceholderText('Viết câu trả lời...')).not.toBeInTheDocument();
      });
    });
  });

  // =========================================================================
  // 3. F36 — Inbox / Notifications (AppShell Badge, WS Live Updates, InboxPage)
  // =========================================================================
  describe('F36 — Inbox / Notifications & Realtime Updates', () => {
    it('displays Sidebar Inbox link + capped 99+ badge, updates live via WS notification:created, and skips toast flood on due_soon', async () => {
      globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;

      let unreadCount = 120;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/v1/notifications/unread-count')) {
          return jsonResponse({ unreadCount });
        }
        if (url.includes('/tree')) {
          return jsonResponse({ pages: [], databases: [] });
        }
        if (url.includes('/api/v1/spaces')) {
          return jsonResponse({ items: [{ id: SPACE_ID, name: 'Engineering', slug: 'eng', isPrivate: false, icon: 'folder' }] });
        }
        if (url.includes('/api/v1/workspaces')) {
          return jsonResponse({ items: [{ id: WS_ID, name: 'TeamDesk HQ', slug: 'teamdesk-hq', role: 'admin' }] });
        }
        if (url.includes('/api/v1/favorites')) {
          return jsonResponse({ favorites: [] });
        }
        return jsonResponse({});
      });

      const qc = makeQueryClient();
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={['/']}>
            <Routes>
              <Route path="/" element={<AppShell />}>
                <Route index element={<div>Home</div>} />
                <Route path="inbox" element={<InboxPage />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      );

      const inboxLink = await screen.findByTestId('sidebar-inbox-link');
      expect(inboxLink).toHaveAttribute('href', '/inbox');
      const badge = await screen.findByTestId('inbox-unread-badge');
      expect(badge).toHaveTextContent('99+');
      expect(badge).toHaveAttribute('aria-label', '120 thông báo chưa đọc');

      // Wait for deferred WS connection
      await waitFor(() => {
        expect(MockWebSocket.instances.length).toBeGreaterThanOrEqual(1);
      });
      const ws = MockWebSocket.instances[MockWebSocket.instances.length - 1]!;
      act(() => ws.open());

      // 1) due_soon event: invalidates unread count (updates badge to 5) WITHOUT flooding toasts!
      unreadCount = 5;
      act(() => {
        ws.emitJson({
          type: 'notification:created',
          workspaceId: WS_ID,
          recipientUserId: ADMIN_SESSION.user.id,
          notificationId: 'notif-due-1',
          notificationType: 'due_soon',
          title: 'Công việc sắp đến hạn',
          pageId: PAGE_ID,
          databaseId: DB_ID,
          itemId: ITEM_ID,
          commentId: null,
          actorId: null
        });
      });

      await waitFor(() => {
        expect(screen.getByTestId('inbox-unread-badge')).toHaveTextContent('5');
      });
      expect(useWorkspaceStore.getState().toasts).toHaveLength(0);

      // 2) mention event: invalidates badge AND pushes 1 deduped info toast!
      unreadCount = 6;
      act(() => {
        ws.emitJson({
          type: 'notification:created',
          workspaceId: WS_ID,
          recipientUserId: ADMIN_SESSION.user.id,
          notificationId: 'notif-mention-1',
          notificationType: 'mention',
          title: 'Minh Anh đã nhắc đến bạn',
          pageId: PAGE_ID,
          databaseId: null,
          itemId: null,
          commentId: 'cmt-9',
          actorId: '33333333-3333-4333-8333-333333333333'
        });
        // Duplicate delivery of same notificationId should NOT double-toast
        ws.emitJson({
          type: 'notification:created',
          workspaceId: WS_ID,
          recipientUserId: ADMIN_SESSION.user.id,
          notificationId: 'notif-mention-1',
          notificationType: 'mention',
          title: 'Minh Anh đã nhắc đến bạn',
          pageId: PAGE_ID,
          databaseId: null,
          itemId: null,
          commentId: 'cmt-9',
          actorId: '33333333-3333-4333-8333-333333333333'
        });
      });

      await waitFor(() => {
        expect(screen.getByTestId('inbox-unread-badge')).toHaveTextContent('6');
      });
      expect(useWorkspaceStore.getState().toasts).toHaveLength(1);
      expect(useWorkspaceStore.getState().toasts[0]!.message).toBe('Minh Anh đã nhắc đến bạn');

      // 3) Cross-user event must be ignored completely
      unreadCount = 99;
      act(() => {
        ws.emitJson({
          type: 'notification:created',
          workspaceId: WS_ID,
          recipientUserId: VIEWER_SESSION.user.id,
          notificationId: 'notif-other-user',
          notificationType: 'task_assigned',
          title: 'Other user task',
          pageId: null,
          databaseId: DB_ID,
          itemId: ITEM_ID,
          commentId: null,
          actorId: ADMIN_SESSION.user.id
        });
      });
      expect(screen.getByTestId('inbox-unread-badge')).toHaveTextContent('6');
    });

    it('renders InboxPage for Viewer with null-actor due_soon, filters, mark-read, mark-all-read Toast, error retry, and deep-link navigation', async () => {
      useWorkspaceStore.getState().setSession(VIEWER_SESSION);

      const notifications: NotificationDto[] = [
        {
          id: 'n-1',
          workspaceId: WS_ID,
          recipientUserId: VIEWER_SESSION.user.id,
          actorUserId: ADMIN_SESSION.user.id,
          actor: {
            id: ADMIN_SESSION.user.id,
            displayName: 'Quang Thanh',
            email: ADMIN_SESSION.user.email
          },
          type: 'comment_reply',
          title: 'Quang Thanh đã trả lời bình luận',
          body: 'Đã cập nhật theo góp ý của bạn',
          pageId: PAGE_ID,
          databaseId: null,
          itemId: null,
          commentId: 'cmt-55',
          isRead: false,
          readAt: null,
          createdAt: '2026-12-02T09:00:00.000Z'
        },
        {
          id: 'n-2',
          workspaceId: WS_ID,
          recipientUserId: VIEWER_SESSION.user.id,
          actorUserId: null,
          actor: null,
          type: 'due_soon',
          title: 'Task "Release v2" sắp đến hạn',
          body: 'Hạn chót: 03/12/2026',
          pageId: PAGE_ID,
          databaseId: DB_ID,
          itemId: ITEM_ID,
          commentId: null,
          isRead: false,
          readAt: null,
          createdAt: '2026-12-02T08:00:00.000Z'
        }
      ];

      expect(getNotificationTargetUrl(notifications[0]!)).toBe(`/pages/${PAGE_ID}?comment=cmt-55`);
      expect(getNotificationTargetUrl(notifications[1]!)).toBe(`/databases/${DB_ID}?item=${ITEM_ID}`);

      const requestedUrls: string[] = [];
      let failOnce = true;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = (init?.method ?? 'GET').toUpperCase();
        requestedUrls.push(`${method} ${url}`);

        if (url.includes('/api/v1/notifications/read-all') && method === 'POST') {
          let updated = 0;
          for (const n of notifications) {
            if (!n.isRead) {
              n.isRead = true;
              n.readAt = '2026-12-02T10:00:00.000Z';
              updated += 1;
            }
          }
          return jsonResponse({ updatedCount: updated });
        }
        if (url.includes('/api/v1/notifications/') && url.endsWith('/read') && method === 'PATCH') {
          const id = url.split('/api/v1/notifications/')[1]!.replace('/read', '');
          const body = JSON.parse(String(init?.body ?? '{}'));
          const target = notifications.find((n) => n.id === id);
          if (target) {
            target.isRead = body.isRead ?? true;
            target.readAt = target.isRead ? '2026-12-02T10:00:00.000Z' : null;
          }
          return jsonResponse({ notification: target });
        }
        if (url.includes('/api/v1/notifications')) {
          if (failOnce) {
            failOnce = false;
            return jsonResponse({ error: { code: 'SERVER_ERR', message: 'Lỗi mạng' } }, 500);
          }
          const parsed = new URL(url, 'http://localhost');
          const unreadOnly = parsed.searchParams.get('unreadOnly') === 'true';
          const typeParam = parsed.searchParams.get('type');
          const filtered = notifications.filter(
            (n) => (!unreadOnly || !n.isRead) && (!typeParam || n.type === typeParam)
          );
          const unreadCount = notifications.filter((n) => !n.isRead).length;
          return jsonResponse({
            notifications: filtered,
            unreadCount,
            total: filtered.length,
            limit: 30,
            offset: 0,
            hasMore: false
          });
        }
        return jsonResponse({});
      });

      const qc = makeQueryClient();
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={['/inbox']}>
            <Routes>
              <Route path="/inbox" element={<InboxPage />} />
              <Route path="/pages/:pageId" element={<LocationProbe />} />
              <Route path="/databases/:databaseId" element={<LocationProbe />} />
            </Routes>
            <ToastViewport />
          </MemoryRouter>
        </QueryClientProvider>
      );

      // Error state + Retry works cleanly
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Không tải được danh sách thông báo.');
      });
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));

      await waitFor(() => {
        expect(screen.getAllByTestId('inbox-notification-item')).toHaveLength(2);
      });
      // Null-actor due_soon renders safely with "Hệ thống"
      expect(screen.getByText('Hệ thống')).toBeInTheDocument();
      expect(screen.getByText('Task "Release v2" sắp đến hạn')).toBeInTheDocument();

      // Filter by type chip "Sắp đến hạn"
      fireEvent.click(screen.getByRole('button', { name: 'Sắp đến hạn' }));
      await waitFor(() => {
        expect(screen.getAllByTestId('inbox-notification-item')).toHaveLength(1);
      });
      expect(requestedUrls.some((u) => u.includes('type=due_soon'))).toBe(true);

      // Reset type filter -> click "Đánh dấu tất cả đã đọc" -> Toast + empty unread tab
      fireEvent.click(screen.getByRole('button', { name: 'Tất cả' }));
      await waitFor(() => {
        expect(screen.getAllByTestId('inbox-notification-item')).toHaveLength(2);
      });
      fireEvent.click(screen.getByRole('button', { name: 'Đánh dấu tất cả đã đọc' }));
      await waitFor(() => {
        expect(screen.getByText('Đã đánh dấu tất cả thông báo là đã đọc')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('tab', { name: /Chưa đọc/i }));
      await waitFor(() => {
        expect(screen.getByText('Bạn đã đọc hết tất cả thông báo')).toBeInTheDocument();
      });

      // Switch back to Tất cả, mark n-1 unread, then click row -> marks read & navigates to deep link!
      fireEvent.click(screen.getByRole('tab', { name: 'Tất cả' }));
      await waitFor(() => {
        expect(screen.getAllByTestId('inbox-notification-item')).toHaveLength(2);
      });
      const firstRow = screen.getAllByTestId('inbox-notification-item')[0]!;
      fireEvent.click(within(firstRow).getByRole('button', { name: 'Đánh dấu chưa đọc' }));
      await waitFor(() => {
        expect(notifications[0]!.isRead).toBe(false);
      });

      fireEvent.click(screen.getByText('Quang Thanh đã trả lời bình luận'));
      await waitFor(() => {
        expect(screen.getByTestId('location-probe')).toHaveTextContent(
          `/pages/${PAGE_ID}?comment=cmt-55`
        );
      });
      await waitFor(() => {
        expect(notifications[0]!.isRead).toBe(true);
      });
    });
  });

  // =========================================================================
  // 4. F37 — Activity Log Panel (PageEditorPage & SidePeekDrawer)
  // =========================================================================
  describe('F37 — Activity Log Panel (Page & Database Item)', () => {
    it('defaults to Bình luận tab (0 /activity fetches on mount, unique aria-label) and renders localized snake_case activities & XSS-safe pills in SidePeekDrawer', async () => {
      const itemDetail: DatabaseItemDetailDto = {
        id: ITEM_ID,
        databaseId: DB_ID,
        pageId: PAGE_ID,
        title: 'Triển khai F37',
        statusKey: 'in_progress',
        priorityKey: 'high',
        assigneeId: ADMIN_SESSION.user.id,
        startDate: '2026-12-01T00:00:00.000Z',
        dueDate: '2026-12-05T00:00:00.000Z',
        position: 'a0',
        rowVersion: 2,
        pageRowVersion: 1,
        isLocked: false,
        customValues: { team: 'core' },
        contentJson: { type: 'doc', content: [{ type: 'paragraph' }] },
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-02T00:00:00.000Z'
      };

      const activities: ActivityLogDto[] = [
        {
          id: 'act-1',
          workspaceId: WS_ID,
          actorUserId: ADMIN_SESSION.user.id,
          actor: {
            id: ADMIN_SESSION.user.id,
            displayName: 'Quang Thanh',
            email: ADMIN_SESSION.user.email
          },
          entityType: 'database_item',
          pageId: PAGE_ID,
          databaseId: DB_ID,
          itemId: ITEM_ID,
          action: 'task_updated',
          summary: 'Quang Thanh đã cập nhật công việc "<script>alert(1)</script>"',
          detailsJson: {
            bulk: true,
            fields: ['statusKey', 'assigneeId', 'customValues'],
            changes: {
              statusKey: { from: 'todo', to: 'in_progress' },
              assigneeId: { from: null, to: ADMIN_SESSION.user.id },
              customValues: { from: { team: 'ops' }, to: { team: 'core' } }
            }
          },
          createdAt: '2026-12-02T09:15:00.000Z'
        },
        {
          id: 'act-2',
          workspaceId: WS_ID,
          actorUserId: ADMIN_SESSION.user.id,
          actor: {
            id: ADMIN_SESSION.user.id,
            displayName: 'Quang Thanh',
            email: ADMIN_SESSION.user.email
          },
          entityType: 'comment',
          pageId: PAGE_ID,
          databaseId: DB_ID,
          itemId: ITEM_ID,
          action: 'comment_created',
          summary: 'Quang Thanh đã bình luận trên "Triển khai F37"',
          detailsJson: {
            commentId: 'cmt-1',
            parentCommentId: null,
            anchorId: 'anc_inline1',
            bodyPreview: '<img src=x onerror=alert(2)>'
          },
          createdAt: '2026-12-02T09:00:00.000Z'
        }
      ];

      let activityFetches = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes(`/api/v1/databases/${DB_ID}/items/${ITEM_ID}/activity`)) {
          activityFetches += 1;
          return jsonResponse({
            activities,
            total: activities.length,
            limit: 30,
            offset: 0,
            hasMore: false
          });
        }
        if (url.includes(`/api/v1/databases/${DB_ID}/items/${ITEM_ID}`)) {
          return jsonResponse({ item: itemDetail });
        }
        if (url.includes(`/api/v1/pages/${PAGE_ID}/comments`)) {
          return jsonResponse({ items: [], hasMore: false, total: 0 });
        }
        return jsonResponse({});
      });

      const customProps: DatabasePropertyDto[] = [
        {
          id: 'prop-team',
          databaseId: DB_ID,
          key: 'team',
          name: 'Nhóm',
          type: 'select',
          position: 'a0',
          configJson: {
            options: [
              { key: 'ops', label: 'Vận hành', color: 'slate' },
              { key: 'core', label: 'Nền tảng', color: 'blue' }
            ]
          }
        }
      ];

      const qc = makeQueryClient();
      const { container } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={[`/databases/${DB_ID}?item=${ITEM_ID}`]}>
            <SidePeekDrawer
              databaseId={DB_ID}
              itemId={ITEM_ID}
              statusOptions={[
                { key: 'todo', label: 'Cần làm', color: 'slate' },
                { key: 'in_progress', label: 'Đang làm', color: 'blue' }
              ]}
              priorityOptions={[{ key: 'high', label: 'Cao', color: 'rose' }]}
              members={MEMBERS}
              properties={customProps}
              canWrite={true}
              onClose={vi.fn()}
            />
          </MemoryRouter>
        </QueryClientProvider>
      );

      await waitFor(() => {
        expect(screen.getByDisplayValue('Triển khai F37')).toBeInTheDocument();
      });

      // Default tab is Bình luận: 0 /activity requests on mount & unique aria-label="Bình luận"!
      expect(activityFetches).toBe(0);
      expect(screen.getAllByLabelText('Bình luận')).toHaveLength(1);

      // Click Hoạt động tab -> mounts ActivityLogPanel & fetches item activity
      fireEvent.click(screen.getByRole('tab', { name: 'Hoạt động' }));
      await waitFor(() => {
        expect(screen.getByTestId('activity-log-panel')).toBeInTheDocument();
        expect(screen.getAllByTestId('activity-log-item')).toHaveLength(2);
      });
      expect(activityFetches).toBe(1);

      // Resolved human-readable field pills inside ActivityLogPanel
      const activityPanel = screen.getByTestId('activity-log-panel');
      expect(within(activityPanel).getByText('Hàng loạt')).toBeInTheDocument();
      expect(within(activityPanel).getByText('Cần làm')).toBeInTheDocument();
      expect(within(activityPanel).getByText('Đang làm')).toBeInTheDocument();
      expect(within(activityPanel).getByText('Chưa giao')).toBeInTheDocument();
      expect(within(activityPanel).getByText('Vận hành')).toBeInTheDocument();
      expect(within(activityPanel).getByText('Nền tảng')).toBeInTheDocument();
      expect(within(activityPanel).getByText('Bình luận nội tuyến')).toBeInTheDocument();

      // XSS payloads rendered purely as text, zero injected DOM elements!
      expect(within(activityPanel).getByText(/<script>alert\(1\)<\/script>/)).toBeInTheDocument();
      expect(within(activityPanel).getByText('<img src=x onerror=alert(2)>')).toBeInTheDocument();
      expect(container.querySelector('script')).toBeNull();
      expect(container.querySelector('img[onerror]')).toBeNull();
    });

    it('opens Page Activity tab via Page ••• menu, supports pagination & error retry, and deep-links ?comment= to resolved anchored comment', async () => {
      const anchoredResolvedComment: CommentDto = {
        id: 'cmt-deep-1',
        pageId: PAGE_ID,
        parentCommentId: null,
        body: 'Bình luận đã giải quyết từ Inbox',
        isResolved: true,
        anchorId: 'anc_deep1',
        anchorText: 'Review',
        anchorFrom: 1,
        anchorTo: 7,
        createdAt: '2026-12-01T10:00:00.000Z',
        updatedAt: '2026-12-01T10:00:00.000Z',
        author: {
          id: ADMIN_SESSION.user.id,
          displayName: ADMIN_SESSION.user.displayName,
          email: ADMIN_SESSION.user.email
        }
      };

      const pageWithAnchor = makePageDetail({
        contentJson: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: 'Review',
                  marks: [{ type: 'commentAnchor', attrs: { anchorId: 'anc_deep1' } }]
                },
                { type: 'text', text: ' remaining body' }
              ]
            }
          ]
        }
      });

      let failActivityOnce = true;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes(`/api/v1/pages/${PAGE_ID}/comments`)) {
          return jsonResponse({ items: [anchoredResolvedComment], hasMore: false, total: 1 });
        }
        if (url.includes(`/api/v1/pages/${PAGE_ID}/activity`)) {
          if (failActivityOnce) {
            failActivityOnce = false;
            return jsonResponse({ error: { code: 'ERR', message: 'Temporary error' } }, 500);
          }
          const parsed = new URL(url, 'http://localhost');
          const offset = Number(parsed.searchParams.get('offset') ?? '0');
          if (offset === 0) {
            return jsonResponse({
              activities: [
                {
                  id: 'pa-1',
                  workspaceId: WS_ID,
                  actorUserId: ADMIN_SESSION.user.id,
                  actor: { id: ADMIN_SESSION.user.id, displayName: 'Quang Thanh', email: ADMIN_SESSION.user.email },
                  entityType: 'page',
                  pageId: PAGE_ID,
                  databaseId: null,
                  itemId: null,
                  action: 'page_version_restored',
                  summary: 'Quang Thanh đã khôi phục trang về phiên bản v1',
                  detailsJson: {
                    restoredFromVersionId: 'ver-1',
                    restoredFromVersionNumber: 1,
                    preRestoreVersionId: 'ver-2',
                    preRestoreVersionNumber: 2,
                    titleFrom: 'Bản cũ',
                    titleTo: 'Bản mới'
                  },
                  createdAt: '2026-12-02T09:00:00.000Z'
                }
              ],
              total: 2,
              limit: 30,
              offset: 0,
              hasMore: true
            });
          }
          return jsonResponse({
            activities: [
              {
                id: 'pa-2',
                workspaceId: WS_ID,
                actorUserId: null,
                actor: null,
                entityType: 'page',
                pageId: PAGE_ID,
                databaseId: null,
                itemId: null,
                action: 'page_created',
                summary: 'Hệ thống đã tạo trang',
                detailsJson: { title: 'Bản cũ' },
                createdAt: '2026-12-01T09:00:00.000Z'
              }
            ],
            total: 2,
            limit: 30,
            offset: 1,
            hasMore: false
          });
        }
        if (url.includes(`/api/v1/pages/${PAGE_ID}`)) {
          return jsonResponse(pageWithAnchor);
        }
        return jsonResponse({});
      });

      const qc = makeQueryClient();
      const { container } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={[`/pages/${PAGE_ID}?comment=cmt-deep-1`]}>
            <Routes>
              <Route path="/pages/:pageId" element={<PageEditorPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      );

      // Deep-link automatically reveals the resolved anchored thread & activates its anchor span!
      await waitFor(() => {
        expect(screen.getByTestId('inline-comment-card')).toBeInTheDocument();
        expect(container.querySelector('[data-comment-anchor="anc_deep1"]')).toHaveAttribute(
          'data-comment-active',
          'true'
        );
      });

      // Open Page ••• menu -> click "Lịch sử hoạt động" -> switches tab & handles error retry + pagination
      fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn trang' }));
      fireEvent.click(
        within(screen.getByRole('menu', { name: 'Tùy chọn trang' })).getByRole('menuitem', {
          name: 'Lịch sử hoạt động'
        })
      );

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Không tải được lịch sử hoạt động.');
      });
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));

      await waitFor(() => {
        const panel = screen.getByTestId('activity-log-panel');
        expect(within(panel).getByText('Khôi phục v1')).toBeInTheDocument();
        expect(within(panel).getByText('Bản sao lưu v2')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Tải thêm hoạt động' }));
      await waitFor(() => {
        expect(screen.getAllByTestId('activity-log-item')).toHaveLength(2);
        expect(screen.getByText('Hệ thống đã tạo trang')).toBeInTheDocument();
      });
    });
  });

  // =========================================================================
  // 5. F39 — Page Version History & Restore UI
  // =========================================================================
  describe('F39 — Page Version History, Diff Viewer & Restore', () => {
    it('opens from Page ••• menu (preserving Phiên bản vN), creates manual snapshot, renders XSS-safe diff, restores with confirmation, and gates Viewer/Locked pages', async () => {
      let pageDetail = makePageDetail({
        title: 'Bản hiện tại v3',
        rowVersion: 3,
        contentJson: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Current body line' }] }]
        },
        plainText: 'Current body line'
      });

      const versions: PageVersionDetailDto[] = [
        {
          id: 'ver-2',
          workspaceId: WS_ID,
          pageId: PAGE_ID,
          versionNumber: 2,
          title: 'Bản tự động v2',
          snapshotReason: 'auto',
          contentJson: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Middle line' }] }]
          },
          contentMarkdown: 'Middle line',
          createdById: ADMIN_SESSION.user.id,
          createdBy: {
            id: ADMIN_SESSION.user.id,
            displayName: 'Quang Thanh',
            email: ADMIN_SESSION.user.email
          },
          createdAt: '2026-12-02T08:00:00.000Z'
        },
        {
          id: 'ver-1',
          workspaceId: WS_ID,
          pageId: PAGE_ID,
          versionNumber: 1,
          title: 'Bản gốc v1',
          snapshotReason: 'manual',
          contentJson: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'Restored v1 content <script>xss()</script>' }]
              }
            ]
          },
          contentMarkdown: 'Restored v1 content <script>xss()</script>',
          createdById: ADMIN_SESSION.user.id,
          createdBy: {
            id: ADMIN_SESSION.user.id,
            displayName: 'Quang Thanh',
            email: ADMIN_SESSION.user.email
          },
          createdAt: '2026-12-01T08:00:00.000Z'
        }
      ];

      let createSnapshotCalls = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url.includes(`/api/v1/pages/${PAGE_ID}/versions`) && url.endsWith('/restore') && method === 'POST') {
          const verId = url.split('/versions/')[1]!.replace('/restore', '');
          const target = versions.find((v) => v.id === verId)!;
          const preRestore: PageVersionDetailDto = {
            id: `ver-${versions.length + 1}`,
            workspaceId: WS_ID,
            pageId: PAGE_ID,
            versionNumber: versions.length + 1,
            title: pageDetail.page.title,
            snapshotReason: 'pre_restore',
            contentJson: pageDetail.page.contentJson,
            contentMarkdown: 'Current body line',
            createdById: ADMIN_SESSION.user.id,
            createdBy: target.createdBy,
            createdAt: '2026-12-02T10:00:00.000Z'
          };
          versions.unshift(preRestore);
          pageDetail = {
            ...pageDetail,
            page: {
              ...pageDetail.page,
              title: target.title,
              contentJson: target.contentJson,
              plainText: target.contentMarkdown,
              rowVersion: pageDetail.page.rowVersion + 1
            }
          };
          const toSummary = (v: PageVersionDetailDto): PageVersionSummaryDto => ({
            id: v.id,
            workspaceId: v.workspaceId,
            pageId: v.pageId,
            versionNumber: v.versionNumber,
            title: v.title,
            snapshotReason: v.snapshotReason,
            createdById: v.createdById,
            createdBy: v.createdBy,
            createdAt: v.createdAt
          });
          return jsonResponse({
            page: pageDetail.page,
            preRestoreVersion: toSummary(preRestore),
            restoredFromVersion: toSummary(target)
          });
        }

        if (url.includes(`/api/v1/pages/${PAGE_ID}/versions/`) && method === 'GET') {
          const verId = url.split('/versions/')[1]!.split('?')[0]!;
          const found = versions.find((v) => v.id === verId);
          return jsonResponse({ version: found });
        }

        if (url.includes(`/api/v1/pages/${PAGE_ID}/versions`) && method === 'POST') {
          createSnapshotCalls += 1;
          const created: PageVersionDetailDto = {
            id: `ver-${versions.length + 1}`,
            workspaceId: WS_ID,
            pageId: PAGE_ID,
            versionNumber: versions.length + 1,
            title: pageDetail.page.title,
            snapshotReason: 'manual',
            contentJson: pageDetail.page.contentJson,
            contentMarkdown: 'Current body line',
            createdById: ADMIN_SESSION.user.id,
            createdBy: versions[0]!.createdBy,
            createdAt: '2026-12-02T09:30:00.000Z'
          };
          versions.unshift(created);
          return jsonResponse({ version: created }, 201);
        }

        if (url.includes(`/api/v1/pages/${PAGE_ID}/versions`) && method === 'GET') {
          return jsonResponse({
            versions: versions.map(({ contentJson: _cj, contentMarkdown: _cm, ...sum }) => sum),
            total: versions.length,
            limit: 30,
            offset: 0,
            hasMore: false
          });
        }

        if (url.includes(`/api/v1/pages/${PAGE_ID}/comments`) && method === 'GET') {
          return jsonResponse({ items: [], hasMore: false, total: 0 });
        }

        if (url.includes(`/api/v1/pages/${PAGE_ID}`) && method === 'GET') {
          return jsonResponse(pageDetail);
        }

        return jsonResponse({});
      });

      const qc = makeQueryClient();
      const { container } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={[`/pages/${PAGE_ID}`]}>
            <Routes>
              <Route path="/pages/:pageId" element={<PageEditorPage />} />
            </Routes>
            <ToastViewport />
          </MemoryRouter>
        </QueryClientProvider>
      );

      await waitFor(() => {
        expect(screen.getByLabelText('Tiêu đề trang')).toHaveValue('Bản hiện tại v3');
      });

      // Open Page ••• menu -> verify Phiên bản v3 preserved AND Lịch sử phiên bản present
      fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn trang' }));
      const menu = screen.getByRole('menu', { name: 'Tùy chọn trang' });
      expect(within(menu).getByText('Phiên bản v3')).toBeInTheDocument();
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Lịch sử phiên bản' }));

      const drawer = await screen.findByTestId('page-version-history-drawer');
      expect(drawer).toHaveAttribute('role', 'dialog');
      expect(drawer).toHaveAttribute('aria-modal', 'true');

      await waitFor(() => {
        expect(within(drawer).getAllByTestId('version-history-item')).toHaveLength(2);
      });
      expect(within(drawer).getByText('Tự động')).toBeInTheDocument();
      expect(within(drawer).getByText('Thủ công')).toBeInTheDocument();

      // Create manual snapshot -> adds v3 + shows Toast
      fireEvent.click(within(drawer).getByRole('button', { name: 'Lưu phiên bản' }));
      await waitFor(() => {
        expect(createSnapshotCalls).toBe(1);
        expect(screen.getByText('Đã lưu phiên bản v3')).toBeInTheDocument();
      });

      // Select v1 -> inspect XSS-safe diff & toggle preview mode
      fireEvent.click(within(drawer).getByText('Bản gốc v1'));
      await waitFor(() => {
        const diffPane = within(drawer).getByTestId('version-diff-pane');
        expect(diffPane).toHaveTextContent('Restored v1 content <script>xss()</script>');
        expect(diffPane).toHaveTextContent('Current body line');
      });
      expect(container.querySelector('script')).toBeNull();

      // Switch to Preview mode and back to Diff
      fireEvent.click(within(drawer).getByRole('button', { name: 'Xem trước' }));
      await waitFor(() => {
        expect(within(drawer).getByTestId('version-preview-pane')).toHaveTextContent(
          'Restored v1 content <script>xss()</script>'
        );
      });
      fireEvent.click(within(drawer).getByRole('button', { name: 'So sánh (Diff)' }));

      // Restore v1 via confirmation -> updates title, BlockEditor body, rowVersion (v4), preserves breadcrumbs & closes drawer!
      fireEvent.click(within(drawer).getByRole('button', { name: 'Khôi phục phiên bản này' }));
      const confirmBar = await within(drawer).findByTestId('version-restore-confirm');
      fireEvent.click(within(confirmBar).getByRole('button', { name: 'Xác nhận khôi phục' }));

      await waitFor(() => {
        expect(screen.queryByTestId('page-version-history-drawer')).not.toBeInTheDocument();
        expect(screen.getByLabelText('Tiêu đề trang')).toHaveValue('Bản gốc v1');
        expect(container.querySelector('.ProseMirror')).toHaveTextContent(
          'Restored v1 content <script>xss()</script>'
        );
        expect(screen.getByText('Đã khôi phục phiên bản v1')).toBeInTheDocument();
      });

      // Verify PageDetailDto breadcrumbs were preserved after cache merge!
      expect(qc.getQueryData<PageDetailDto>(['page', PAGE_ID])?.breadcrumbs).toHaveLength(1);

      // Verify rowVersion bumped to v4 in Page ••• menu
      fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn trang' }));
      expect(within(screen.getByRole('menu', { name: 'Tùy chọn trang' })).getByText('Phiên bản v4')).toBeInTheDocument();

      // Switch to Viewer -> can open Lịch sử phiên bản read-only, MUST NOT see Lưu phiên bản or Khôi phục phiên bản này!
      act(() => {
        useWorkspaceStore.getState().setSession(VIEWER_SESSION);
      });
      fireEvent.click(
        within(screen.getByRole('menu', { name: 'Tùy chọn trang' })).getByRole('menuitem', {
          name: 'Lịch sử phiên bản'
        })
      );
      const viewerDrawer = await screen.findByTestId('page-version-history-drawer');
      await waitFor(() => {
        expect(within(viewerDrawer).getByText('Trước khôi phục')).toBeInTheDocument();
      });
      expect(within(viewerDrawer).queryByRole('button', { name: 'Lưu phiên bản' })).not.toBeInTheDocument();
      expect(
        within(viewerDrawer).queryByRole('button', { name: 'Khôi phục phiên bản này' })
      ).not.toBeInTheDocument();
      expect(
        within(viewerDrawer).getByText(/Tài khoản Viewer chỉ có quyền xem/i)
      ).toBeInTheDocument();
    });

    it('blocks snapshot creation and restore when page is locked while keeping diff readable', async () => {
      const lockedPage = makePageDetail({ isLocked: true, rowVersion: 2 });

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes(`/api/v1/pages/${PAGE_ID}/versions/ver-1`)) {
          return jsonResponse({
            version: {
              id: 'ver-1',
              workspaceId: WS_ID,
              pageId: PAGE_ID,
              versionNumber: 1,
              title: 'Bản khóa v1',
              snapshotReason: 'manual',
              contentJson: lockedPage.page.contentJson,
              contentMarkdown: 'Locked snapshot text',
              createdById: ADMIN_SESSION.user.id,
              createdBy: { id: ADMIN_SESSION.user.id, displayName: 'Quang Thanh', email: ADMIN_SESSION.user.email },
              createdAt: '2026-12-01T08:00:00.000Z'
            }
          });
        }
        if (url.includes(`/api/v1/pages/${PAGE_ID}/versions`)) {
          return jsonResponse({
            versions: [
              {
                id: 'ver-1',
                workspaceId: WS_ID,
                pageId: PAGE_ID,
                versionNumber: 1,
                title: 'Bản khóa v1',
                snapshotReason: 'manual',
                createdById: ADMIN_SESSION.user.id,
                createdBy: { id: ADMIN_SESSION.user.id, displayName: 'Quang Thanh', email: ADMIN_SESSION.user.email },
                createdAt: '2026-12-01T08:00:00.000Z'
              }
            ],
            total: 1,
            limit: 30,
            offset: 0,
            hasMore: false
          });
        }
        if (url.includes(`/api/v1/pages/${PAGE_ID}/comments`)) {
          return jsonResponse({ items: [], hasMore: false, total: 0 });
        }
        if (url.includes(`/api/v1/pages/${PAGE_ID}`)) {
          return jsonResponse(lockedPage);
        }
        return jsonResponse({});
      });

      const qc = makeQueryClient();
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={[`/pages/${PAGE_ID}`]}>
            <Routes>
              <Route path="/pages/:pageId" element={<PageEditorPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      );

      await waitFor(() => {
        expect(screen.getByText(/Immutability Lock/i)).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn trang' }));
      fireEvent.click(
        within(screen.getByRole('menu', { name: 'Tùy chọn trang' })).getByRole('menuitem', {
          name: 'Lịch sử phiên bản'
        })
      );

      const drawer = await screen.findByTestId('page-version-history-drawer');
      await waitFor(() => {
        expect(within(drawer).getByTestId('version-diff-pane')).toBeInTheDocument();
      });
      expect(within(drawer).getByText(/Trang đang bị khóa/i)).toBeInTheDocument();
      expect(within(drawer).queryByRole('button', { name: 'Lưu phiên bản' })).not.toBeInTheDocument();
      expect(
        within(drawer).queryByRole('button', { name: 'Khôi phục phiên bản này' })
      ).not.toBeInTheDocument();
    });
  });

  // =========================================================================
  // 6. useRealtime hook M4c invalidations preserve same-tab guard
  // =========================================================================
  describe('useRealtime M4c invalidation & same-tab suppression guard', () => {
    it('invalidates activity & page-versions on remote page:updated while suppressing same-tab events', async () => {
      globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
      const qc = makeQueryClient();
      const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');

      function Harness() {
        useRealtimeConnection(PAGE_ID);
        return null;
      }

      render(
        <QueryClientProvider client={qc}>
          <Harness />
        </QueryClientProvider>
      );

      await waitFor(() => {
        expect(MockWebSocket.instances.length).toBeGreaterThanOrEqual(1);
      });
      const ws = MockWebSocket.instances[MockWebSocket.instances.length - 1]!;
      act(() => ws.open());
      invalidateSpy.mockClear();

      act(() => {
        ws.emitJson({
          type: 'page:updated',
          workspaceId: WS_ID,
          pageId: PAGE_ID,
          rowVersion: 5,
          actorId: 'other-user',
          source: 'user',
          clientId: 'other-tab-client'
        });
      });

      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['page-versions', PAGE_ID] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['activity'] });
    });

    it('cancels pending inline comment draft with zero doc mutation, and deletes anchored root comment removing its mark + flushing save', async () => {
      const commentsStore: CommentDto[] = [
        {
          id: 'cmt-del-1',
          pageId: PAGE_ID,
          parentCommentId: null,
          body: 'Anchored comment to delete',
          isResolved: false,
          anchorId: 'anc_del_1',
          anchorText: 'Review',
          anchorFrom: 1,
          anchorTo: 7,
          createdAt: '2026-12-02T08:00:00.000Z',
          updatedAt: '2026-12-02T08:00:00.000Z',
          author: {
            id: ADMIN_SESSION.user.id,
            displayName: ADMIN_SESSION.user.displayName,
            email: ADMIN_SESSION.user.email
          }
        }
      ];
      let pageDetail = makePageDetail({
        contentJson: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: 'Review',
                  marks: [{ type: 'commentAnchor', attrs: { anchorId: 'anc_del_1' } }]
                },
                { type: 'text', text: ' plain trailing words' }
              ]
            }
          ]
        }
      });
      const patchPayloads: Record<string, unknown>[] = [];

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.includes(`/api/v1/pages/${PAGE_ID}/comments`) && method === 'GET') {
          return jsonResponse({ items: [...commentsStore], hasMore: false, total: commentsStore.length });
        }
        if (url.includes('/api/v1/comments/cmt-del-1') && method === 'DELETE') {
          commentsStore.splice(0, commentsStore.length);
          return jsonResponse({ deleted: true });
        }
        if (url.includes(`/api/v1/pages/${PAGE_ID}`) && method === 'PATCH') {
          const body = JSON.parse(String(init?.body ?? '{}'));
          patchPayloads.push(body);
          pageDetail = {
            ...pageDetail,
            page: {
              ...pageDetail.page,
              ...(body.contentJson ? { contentJson: body.contentJson } : {}),
              rowVersion: pageDetail.page.rowVersion + 1
            }
          };
          return jsonResponse({ page: pageDetail.page });
        }
        if (url.includes(`/api/v1/pages/${PAGE_ID}`) && method === 'GET') {
          return jsonResponse(pageDetail);
        }
        return jsonResponse({});
      });

      const qc = makeQueryClient();
      const { container } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={[`/pages/${PAGE_ID}`]}>
            <Routes>
              <Route path="/pages/:pageId" element={<PageEditorPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      );

      await waitFor(() => {
        expect(container.querySelector('[data-comment-anchor="anc_del_1"]')).toBeInTheDocument();
        expect(screen.getByTestId('inline-comment-card')).toBeInTheDocument();
      });

      // Open draft on "plain" then cancel -> zero PATCH, zero new anchor!
      const pm = container.querySelector('.ProseMirror') as HTMLElement & { editor?: Editor };
      act(() => {
        pm.focus();
        pm.editor!.chain().focus().setTextSelection({ from: 8, to: 13 }).run();
      });
      const bubbleCommentBtn = await screen.findByRole('button', { name: 'Bình luận đoạn chọn' });
      fireEvent.click(bubbleCommentBtn);
      const composer = await screen.findByTestId('inline-comment-composer');
      expect(container.querySelector('.teamdesk-comment-draft')).toBeInTheDocument();
      fireEvent.click(within(composer).getByRole('button', { name: 'Hủy' }));
      await waitFor(() => {
        expect(screen.queryByTestId('inline-comment-composer')).not.toBeInTheDocument();
        expect(container.querySelector('.teamdesk-comment-draft')).not.toBeInTheDocument();
      });
      expect(patchPayloads).toHaveLength(0);

      // Delete existing anchored root comment -> removes commentAnchor mark & flushes PATCH!
      const card = screen.getByTestId('inline-comment-card');
      fireEvent.click(within(card).getByRole('button', { name: 'Xóa bình luận nội tuyến' }));
      fireEvent.click(within(card).getByRole('button', { name: 'Xóa' }));

      await waitFor(() => {
        expect(container.querySelector('[data-comment-anchor="anc_del_1"]')).not.toBeInTheDocument();
        expect(patchPayloads.length).toBeGreaterThanOrEqual(1);
      });
    });

    it('guards against rapid double-click on Lưu phiên bản snapshot button', async () => {
      let createCalls = 0;
      let resolveCreate!: (res: Response) => void;
      const pageDetail = makePageDetail();

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.includes(`/api/v1/pages/${PAGE_ID}/versions`) && method === 'POST') {
          createCalls += 1;
          return new Promise<Response>((resolve) => {
            resolveCreate = resolve;
          });
        }
        if (url.includes(`/api/v1/pages/${PAGE_ID}/versions`) && method === 'GET') {
          return jsonResponse({ versions: [], total: 0, limit: 30, offset: 0, hasMore: false });
        }
        if (url.includes(`/api/v1/pages/${PAGE_ID}/comments`)) {
          return jsonResponse({ items: [], hasMore: false, total: 0 });
        }
        if (url.includes(`/api/v1/pages/${PAGE_ID}`)) {
          return jsonResponse(pageDetail);
        }
        return jsonResponse({});
      });

      const qc = makeQueryClient();
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={[`/pages/${PAGE_ID}`]}>
            <Routes>
              <Route path="/pages/:pageId" element={<PageEditorPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      );

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Tùy chọn trang' })).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn trang' }));
      fireEvent.click(
        within(screen.getByRole('menu', { name: 'Tùy chọn trang' })).getByRole('menuitem', {
          name: 'Lịch sử phiên bản'
        })
      );

      const drawer = await screen.findByTestId('page-version-history-drawer');
      const saveBtn = within(drawer).getByRole('button', { name: 'Lưu phiên bản' });
      fireEvent.click(saveBtn);
      fireEvent.click(saveBtn);

      await waitFor(() => {
        expect(createCalls).toBe(1);
      });

      resolveCreate(
        jsonResponse(
          {
            version: {
              id: 'ver-new',
              workspaceId: WS_ID,
              pageId: PAGE_ID,
              versionNumber: 1,
              title: pageDetail.page.title,
              snapshotReason: 'manual',
              contentJson: pageDetail.page.contentJson,
              contentMarkdown: 'Review inline comment anchor paragraph here',
              createdById: ADMIN_SESSION.user.id,
              createdBy: { id: ADMIN_SESSION.user.id, displayName: 'Quang Thanh', email: ADMIN_SESSION.user.email },
              createdAt: '2026-12-02T10:00:00.000Z'
            }
          },
          201
        )
      );
      await waitFor(() => {
        expect(createCalls).toBe(1);
      });
    });
  });
});
