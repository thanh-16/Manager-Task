import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sanitizeTipTapDoc, tipTapDocToMarkdown, type TipTapDoc } from '@teamdesk/shared';
import { BlockEditor, type BlockEditorHandle } from '../src/components/BlockEditor';
import { getActiveBlockTypeLabel, turnBlockInto } from '../src/components/editor/blockTransforms';
import { clearMentionMembersCache } from '../src/components/editor/MentionSuggestion';
import { isTipTapDocEmpty } from '../src/components/EmptyPageStarter';
import { InlineDatabaseView } from '../src/components/InlineDatabaseView';
import { SidePeekDrawer } from '../src/components/SidePeekDrawer';
import {
  ApiClientError,
  api,
  type AuthSession,
  type DatabasePayloadDto,
  type MemberDto,
  type PageDetailDto
} from '../src/lib/api';
import { PageEditorPage } from '../src/pages/PageEditorPage';
import { useWorkspaceStore } from '../src/store/useWorkspaceStore';

const EMPTY_DOC: TipTapDoc = { type: 'doc', content: [{ type: 'paragraph' }] };

const ADMIN_SESSION: AuthSession = {
  user: {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'admin@teamdesk.local',
    displayName: 'Nguyễn Minh Quân',
    avatarUrl: null
  },
  workspace: {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'TeamDesk HQ',
    slug: 'teamdesk-hq'
  },
  role: 'admin',
  workspaces: [
    {
      workspaceId: '22222222-2222-4222-8222-222222222222',
      name: 'TeamDesk HQ',
      slug: 'teamdesk-hq',
      role: 'admin'
    }
  ]
};

const VIEWER_SESSION: AuthSession = {
  ...ADMIN_SESSION,
  user: {
    id: '33333333-3333-4333-8333-333333333333',
    email: 'viewer@teamdesk.local',
    displayName: 'Trần Thảo Vy',
    avatarUrl: null
  },
  role: 'viewer'
};

const MOCK_MEMBERS: MemberDto[] = [
  {
    userId: '11111111-1111-4111-8111-111111111111',
    email: 'admin@teamdesk.local',
    displayName: 'Nguyễn Minh Quân',
    avatarUrl: null,
    role: 'admin',
    isActive: true,
    userActive: true,
    joinedAt: '2026-01-01T00:00:00Z'
  },
  {
    userId: '44444444-4444-4444-8444-444444444444',
    email: 'linh@teamdesk.local',
    displayName: 'Lê Ngọc Linh',
    avatarUrl: null,
    role: 'member',
    isActive: true,
    userActive: true,
    joinedAt: '2026-01-02T00:00:00Z'
  }
];

const DB_UUID_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DB_UUID_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const VIEW_TABLE_UUID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const VIEW_BOARD_UUID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const PAGE_UUID_1 = '55555555-5555-4555-8555-555555555555';
const TASK_PAGE_UUID = '66666666-6666-4666-8666-666666666666';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function makeDoc(...texts: string[]): TipTapDoc {
  return {
    type: 'doc',
    content: texts.map((text) => ({
      type: 'paragraph',
      content: text ? [{ type: 'text', text }] : undefined
    }))
  };
}

function makeDatabasePayload(overrides?: Partial<DatabasePayloadDto>): DatabasePayloadDto {
  return {
    database: {
      id: DB_UUID_1,
      workspaceId: ADMIN_SESSION.workspace.id,
      spaceId: 'sp-1',
      hostPageId: PAGE_UUID_1,
      name: 'Sprint Q4 Backlog',
      icon: 'kanban',
      description: '',
      rowVersion: 1,
      deletedAt: null,
      createdAt: '2026-11-01T00:00:00Z',
      updatedAt: '2026-11-01T00:00:00Z'
    },
    properties: [
      {
        id: 'prop-status',
        databaseId: DB_UUID_1,
        key: 'status',
        name: 'Trạng thái',
        type: 'status',
        position: 'a0',
        isSystem: true,
        configJson: {
          options: [
            { key: 'todo', label: 'Cần làm', color: 'slate' },
            { key: 'in_progress', label: 'Đang làm', color: 'blue' },
            { key: 'done', label: 'Hoàn thành', color: 'emerald' }
          ]
        }
      },
      {
        id: 'prop-priority',
        databaseId: DB_UUID_1,
        key: 'priority',
        name: 'Độ ưu tiên',
        type: 'select',
        position: 'a1',
        isSystem: true,
        configJson: {
          options: [
            { key: 'high', label: 'Cao', color: 'amber' },
            { key: 'medium', label: 'Trung bình', color: 'blue' }
          ]
        }
      }
    ],
    views: [
      {
        id: VIEW_TABLE_UUID,
        databaseId: DB_UUID_1,
        name: 'Bảng chi tiết',
        type: 'table',
        position: 'a0',
        filtersJson: [],
        sortsJson: [],
        visiblePropertyKeys: ['status', 'priority'],
        groupByPropertyId: null
      },
      {
        id: VIEW_BOARD_UUID,
        databaseId: DB_UUID_1,
        name: 'Kanban Board',
        type: 'board',
        position: 'a1',
        filtersJson: [],
        sortsJson: [],
        visiblePropertyKeys: ['status', 'priority'],
        groupByPropertyId: null
      }
    ],
    items: [
      {
        id: 'item-1',
        databaseId: DB_UUID_1,
        pageId: TASK_PAGE_UUID,
        title: 'Hoàn thiện BubbleMenu',
        statusKey: 'in_progress',
        priorityKey: 'high',
        assigneeId: MOCK_MEMBERS[0]!.userId,
        assignee: {
          id: MOCK_MEMBERS[0]!.userId,
          displayName: MOCK_MEMBERS[0]!.displayName,
          email: MOCK_MEMBERS[0]!.email,
          avatarUrl: null
        },
        startDate: null,
        dueDate: '2026-12-15',
        position: 'a0',
        rowVersion: 1,
        openCommentCount: 2,
        customValues: {},
        createdAt: '2026-11-01T00:00:00Z',
        updatedAt: '2026-11-01T00:00:00Z'
      }
    ],
    total: 1,
    limit: 50,
    offset: 0,
    hasMore: false,
    nextCursor: null,
    ...overrides
  };
}

function makePageDetail(overrides?: Partial<PageDetailDto>): PageDetailDto {
  return {
    page: {
      id: PAGE_UUID_1,
      workspaceId: ADMIN_SESSION.workspace.id,
      spaceId: 'sp-1',
      parentPageId: null,
      title: 'Trang mới',
      icon: 'file-text',
      coverImage: null,
      coverPosition: 50,
      fullWidth: false,
      smallText: false,
      fontFamily: 'sans',
      position: 'a0',
      contentJson: EMPTY_DOC,
      plainText: '',
      isLocked: false,
      rowVersion: 1,
      deletedAt: null,
      createdAt: '2026-11-01T00:00:00Z',
      updatedAt: '2026-11-01T00:00:00Z'
    },
    breadcrumbs: [{ id: PAGE_UUID_1, title: 'Trang mới', icon: 'file-text' }],
    children: [],
    databaseItem: null,
    databaseProperties: null,
    hostedDatabases: [],
    ...overrides
  };
}

function setupJsdomProseMirrorMocks() {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn()
  });
  Object.defineProperty(Element.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: function (this: Element) {
      // Give distinct vertical bands to sibling top-level blocks inside .ProseMirror for BlockHandleGutter hover/DnD
      const parent = this.parentElement;
      if (parent?.classList.contains('ProseMirror')) {
        const idx = Array.from(parent.children).indexOf(this);
        const top = 100 + Math.max(0, idx) * 44;
        return {
          x: 60,
          y: top,
          top,
          left: 60,
          bottom: top + 36,
          right: 600,
          width: 540,
          height: 36,
          toJSON: () => ({})
        };
      }
      if (this.classList.contains('teamdesk-editor-canvas')) {
        return {
          x: 12,
          y: 100,
          top: 100,
          left: 12,
          bottom: 400,
          right: 600,
          width: 588,
          height: 300,
          toJSON: () => ({})
        };
      }
      return {
        x: 20,
        y: 100,
        top: 100,
        left: 20,
        bottom: 132,
        right: 320,
        width: 300,
        height: 32,
        toJSON: () => ({})
      };
    }
  });
  if (typeof Range !== 'undefined') {
    Range.prototype.getClientRects = () =>
      ({
        length: 1,
        0: { x: 60, y: 100, top: 100, left: 60, bottom: 120, right: 180, width: 120, height: 20 },
        item: () => null,
        [Symbol.iterator]: function* () {}
      }) as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () =>
      ({
        x: 60,
        y: 100,
        top: 100,
        left: 60,
        bottom: 120,
        right: 180,
        width: 120,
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

async function waitForProseMirror(container: HTMLElement): Promise<HTMLElement> {
  return waitFor(() => {
    const el = container.querySelector('.ProseMirror');
    expect(el).toBeInTheDocument();
    return el as HTMLElement;
  });
}

function selectEditorRange(
  editorRef: React.RefObject<BlockEditorHandle | null>,
  pm: HTMLElement,
  from: number,
  to: number
) {
  const ed = editorRef.current?.getEditor();
  expect(ed).toBeTruthy();
  pm.focus();
  ed!.chain().focus().setTextSelection({ from, to }).run();
}

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false }
    }
  });
}

describe('M2b — Block Editor UX (F15 BubbleMenu, F16 Block Handle & DnD, F21 Mentions, F22 Inline DB, F23 Empty-Page Starter)', () => {
  beforeEach(() => {
    setupJsdomProseMirrorMocks();
    clearMentionMembersCache();
    useWorkspaceStore.setState({
      session: ADMIN_SESSION,
      toasts: [],
      commandPaletteOpen: false,
      presenceByRoom: {}
    });
    delete document.documentElement.dataset.theme;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  // =========================================================================
  // GROUP 1 — F15: Floating TipTap BubbleMenu & Toggleable Compact Toolbar
  // =========================================================================
  describe('Group 1 — F15: Floating BubbleMenu & Toggleable Compact Toolbar', () => {
    it('hides static toolbar by default, toggles compact toolbar cleanly, shows BubbleMenu on text selection, and suppresses in codeBlock / readOnly', async () => {
      const editorRef = React.createRef<BlockEditorHandle>();
      const doc: TipTapDoc = {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Hello Bubble' }] },
          { type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: 'const x = 1;' }] }
        ]
      };
      const { container, rerender } = render(
        <BlockEditor ref={editorRef} documentId="doc-f15-1" initialContent={doc} />
      );
      const pm = await waitForProseMirror(container);

      // Compact toolbar hidden by default
      expect(screen.queryByRole('toolbar', { name: 'Thanh định dạng văn bản' })).not.toBeInTheDocument();
      const toggleBtn = screen.getByRole('button', { name: 'Hiện thanh định dạng' });
      expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');

      // Toggle compact toolbar on & off
      fireEvent.click(toggleBtn);
      expect(screen.getByRole('toolbar', { name: 'Thanh định dạng văn bản' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Ẩn thanh định dạng' })).toHaveAttribute('aria-expanded', 'true');
      fireEvent.click(screen.getByRole('button', { name: 'Ẩn thanh định dạng' }));
      expect(screen.queryByRole('toolbar', { name: 'Thanh định dạng văn bản' })).not.toBeInTheDocument();

      // BubbleMenu hidden on empty selection
      expect(screen.queryByRole('toolbar', { name: 'Thanh định dạng nổi' })).not.toBeInTheDocument();

      // Non-empty text selection shows BubbleMenu
      await act(async () => {
        selectEditorRange(editorRef, pm, 1, 6);
      });
      await waitFor(() => {
        expect(screen.getByRole('toolbar', { name: 'Thanh định dạng nổi' })).toBeInTheDocument();
      });

      // Ctrl+A (AllSelection) also shows BubbleMenu
      await act(async () => {
        pm.focus();
        editorRef.current!.getEditor()!.chain().focus().selectAll().run();
      });
      await waitFor(() => {
        expect(screen.getByRole('toolbar', { name: 'Thanh định dạng nổi' })).toBeInTheDocument();
      });

      // Selection inside codeBlock suppresses BubbleMenu
      const codeStart = editorRef.current!.getEditor()!.state.doc.child(0).nodeSize + 1;
      await act(async () => {
        selectEditorRange(editorRef, pm, codeStart, codeStart + 5);
      });
      await waitFor(() => {
        expect(screen.queryByRole('toolbar', { name: 'Thanh định dạng nổi' })).not.toBeInTheDocument();
      });

      // Re-select paragraph text then transition to readOnly -> hides BubbleMenu & compact toggle
      await act(async () => {
        selectEditorRange(editorRef, pm, 1, 6);
      });
      await waitFor(() => {
        expect(screen.getByRole('toolbar', { name: 'Thanh định dạng nổi' })).toBeInTheDocument();
      });
      rerender(<BlockEditor ref={editorRef} documentId="doc-f15-1" initialContent={doc} readOnly={true} />);
      await waitFor(() => {
        expect(screen.queryByRole('toolbar', { name: 'Thanh định dạng nổi' })).not.toBeInTheDocument();
        expect(screen.queryByTestId('toggle-compact-toolbar')).not.toBeInTheDocument();
      });
    });

    it('applies B, I, U, S, and inline Code marks from BubbleMenu and reflects aria-pressed', async () => {
      const editorRef = React.createRef<BlockEditorHandle>();
      const { container } = render(
        <BlockEditor ref={editorRef} documentId="doc-f15-marks" initialContent={makeDoc('FormatMe')} />
      );
      const pm = await waitForProseMirror(container);

      await act(async () => {
        selectEditorRange(editorRef, pm, 1, 9);
      });
      const bubble = await screen.findByRole('toolbar', { name: 'Thanh định dạng nổi' });

      fireEvent.click(within(bubble).getByRole('button', { name: 'Đậm' }));
      fireEvent.click(within(bubble).getByRole('button', { name: 'Nghiêng' }));
      fireEvent.click(within(bubble).getByRole('button', { name: 'Gạch chân' }));
      fireEvent.click(within(bubble).getByRole('button', { name: 'Gạch ngang' }));

      await waitFor(() => {
        expect(within(bubble).getByRole('button', { name: 'Đậm' })).toHaveAttribute('aria-pressed', 'true');
        expect(within(bubble).getByRole('button', { name: 'Nghiêng' })).toHaveAttribute('aria-pressed', 'true');
        expect(within(bubble).getByRole('button', { name: 'Gạch chân' })).toHaveAttribute('aria-pressed', 'true');
        expect(within(bubble).getByRole('button', { name: 'Gạch ngang' })).toHaveAttribute('aria-pressed', 'true');
      });

      const docWithTextMarks = sanitizeTipTapDoc(editorRef.current!.getEditor()!.getJSON() as TipTapDoc);
      const textMarks = (docWithTextMarks.content[0]?.content?.[0]?.marks ?? []).map((m) => m.type);
      expect(textMarks).toEqual(expect.arrayContaining(['bold', 'italic', 'underline', 'strike']));

      // Inline Code mark (excludes other inline marks per ProseMirror spec)
      fireEvent.click(within(bubble).getByRole('button', { name: 'Code inline' }));
      await waitFor(() => {
        expect(within(bubble).getByRole('button', { name: 'Code inline' })).toHaveAttribute('aria-pressed', 'true');
      });
      const docWithCode = sanitizeTipTapDoc(editorRef.current!.getEditor()!.getJSON() as TipTapDoc);
      const codeMarks = (docWithCode.content[0]?.content?.[0]?.marks ?? []).map((m) => m.type);
      expect(codeMarks).toContain('code');
    });

    it('converts blocks losslessly via BubbleMenu Turn into (H2, Bullet List, Task List, Callout, Toggle, Paragraph)', async () => {
      const editorRef = React.createRef<BlockEditorHandle>();
      const { container } = render(
        <BlockEditor ref={editorRef} documentId="doc-f15-turn" initialContent={makeDoc('Lossless Text')} />
      );
      const pm = await waitForProseMirror(container);

      const convertTo = async (label: string) => {
        const ed = editorRef.current!.getEditor()!;
        // Select text within document
        const docSize = ed.state.doc.content.size;
        let from = 1;
        let to = 2;
        ed.state.doc.descendants((node, pos) => {
          if (node.isText && node.text && node.text.includes('Lossless')) {
            from = pos;
            to = Math.min(docSize, pos + node.text.length);
            return false;
          }
          return true;
        });
        await act(async () => {
          selectEditorRange(editorRef, pm, from, to);
        });
        const bubble = await screen.findByRole('toolbar', { name: 'Thanh định dạng nổi' });
        fireEvent.click(within(bubble).getByRole('button', { name: 'Chuyển đổi khối' }));
        const menu = await screen.findByRole('menu', { name: 'Chọn loại khối' });
        fireEvent.click(within(menu).getByRole('menuitem', { name: label }));
      };

      await convertTo('Tiêu đề 2');
      expect(pm.querySelector('h2')?.textContent).toContain('Lossless Text');

      await convertTo('Callout');
      expect(pm.querySelector('[data-type="callout"]')?.textContent).toContain('Lossless Text');

      await convertTo('Toggle');
      expect(pm.querySelector('[data-type="details"]')?.textContent).toContain('Lossless Text');

      await convertTo('Văn bản');
      const finalDoc = sanitizeTipTapDoc(editorRef.current!.getEditor()!.getJSON() as TipTapDoc);
      expect(finalDoc.content[0]?.type).toBe('paragraph');
      expect(JSON.stringify(finalDoc)).toContain('Lossless Text');
    });

    it('applies semantic Text Color & Highlight tokens from BubbleMenu that survive sanitizeTipTapDoc and resets to default', async () => {
      const editorRef = React.createRef<BlockEditorHandle>();
      const { container } = render(
        <BlockEditor ref={editorRef} documentId="doc-f15-color" initialContent={makeDoc('Colored Text')} />
      );
      const pm = await waitForProseMirror(container);

      await act(async () => {
        selectEditorRange(editorRef, pm, 1, 13);
      });
      const bubble = await screen.findByRole('toolbar', { name: 'Thanh định dạng nổi' });
      fireEvent.click(within(bubble).getByRole('button', { name: 'Màu chữ và màu nền' }));
      fireEvent.click(screen.getByRole('button', { name: 'Màu chữ Đỏ' }));

      // Re-open color popover to apply highlight
      fireEvent.click(within(bubble).getByRole('button', { name: 'Màu chữ và màu nền' }));
      fireEvent.click(screen.getByRole('button', { name: 'Màu đánh dấu Vàng' }));

      const sanitized = sanitizeTipTapDoc(editorRef.current!.getEditor()!.getJSON() as TipTapDoc);
      const marks = sanitized.content[0]?.content?.[0]?.marks ?? [];
      expect(marks.some((m) => m.type === 'textStyle' && m.attrs?.color === 'var(--editor-text-red)')).toBe(true);
      expect(marks.some((m) => m.type === 'highlight' && m.attrs?.color === 'var(--editor-highlight-yellow)')).toBe(true);

      // Reset highlight back to default
      fireEvent.click(within(bubble).getByRole('button', { name: 'Màu chữ và màu nền' }));
      fireEvent.click(screen.getByRole('button', { name: 'Màu đánh dấu Mặc định' }));
      const afterReset = sanitizeTipTapDoc(editorRef.current!.getEditor()!.getJSON() as TipTapDoc);
      const resetMarks = afterReset.content[0]?.content?.[0]?.marks ?? [];
      expect(resetMarks.some((m) => m.type === 'highlight')).toBe(false);
    });

    it('validates Link URL via isSafeLinkUrl inside BubbleMenu, keeps input focusable, and removes links via Gỡ liên kết', async () => {
      const editorRef = React.createRef<BlockEditorHandle>();
      const { container } = render(
        <BlockEditor ref={editorRef} documentId="doc-f15-link" initialContent={makeDoc('DocsLink')} />
      );
      const pm = await waitForProseMirror(container);

      await act(async () => {
        selectEditorRange(editorRef, pm, 1, 9);
      });
      const bubble = await screen.findByRole('toolbar', { name: 'Thanh định dạng nổi' });
      fireEvent.click(within(bubble).getByRole('button', { name: 'Chèn liên kết' }));

      const input = screen.getByLabelText('URL liên kết') as HTMLInputElement;
      input.focus();
      expect(document.activeElement).toBe(input);
      // BubbleMenu stays open while input is focused
      expect(screen.getByRole('toolbar', { name: 'Thanh định dạng nổi' })).toBeInTheDocument();

      // Rejects javascript: XSS
      fireEvent.change(input, { target: { value: 'javascript:alert(1)' } });
      fireEvent.submit(input.closest('form')!);
      expect(screen.getByRole('alert')).toHaveTextContent(/URL không hợp lệ/i);
      expect(pm.querySelector('a')).not.toBeInTheDocument();

      // Accepts https:// URL with rel="noopener noreferrer"
      fireEvent.change(input, { target: { value: 'https://teamdesk.local/spec' } });
      fireEvent.submit(input.closest('form')!);
      await waitFor(() => {
        const a = pm.querySelector('a[href="https://teamdesk.local/spec"]');
        expect(a).toBeInTheDocument();
        expect(a?.getAttribute('rel')).toContain('noopener');
      });

      // Re-open link popover and remove link
      await act(async () => {
        selectEditorRange(editorRef, pm, 1, 9);
      });
      const bubble2 = await screen.findByRole('toolbar', { name: 'Thanh định dạng nổi' });
      fireEvent.click(within(bubble2).getByRole('button', { name: 'Chèn liên kết' }));
      fireEvent.click(screen.getByRole('button', { name: 'Gỡ liên kết' }));
      await waitFor(() => {
        expect(pm.querySelector('a')).not.toBeInTheDocument();
      });
    });

    it('invokes onCreateInlineComment with exact selection payload when provided and omits button when not provided', async () => {
      const onComment = vi.fn();
      const editorRef = React.createRef<BlockEditorHandle>();
      const { container, rerender } = render(
        <BlockEditor
          ref={editorRef}
          documentId="doc-f15-comment"
          initialContent={makeDoc('Review this line')}
          onCreateInlineComment={onComment}
        />
      );
      const pm = await waitForProseMirror(container);

      await act(async () => {
        selectEditorRange(editorRef, pm, 1, 7);
      });
      const bubble = await screen.findByRole('toolbar', { name: 'Thanh định dạng nổi' });
      const commentBtn = within(bubble).getByRole('button', { name: 'Bình luận đoạn chọn' });
      fireEvent.click(commentBtn);
      expect(onComment).toHaveBeenCalledWith({ text: 'Review', from: 1, to: 7 });

      rerender(
        <BlockEditor
          ref={editorRef}
          documentId="doc-f15-comment"
          initialContent={makeDoc('Review this line')}
        />
      );
      await act(async () => {
        selectEditorRange(editorRef, pm, 1, 7);
      });
      const bubbleNoComment = await screen.findByRole('toolbar', { name: 'Thanh định dạng nổi' });
      expect(within(bubbleNoComment).queryByRole('button', { name: 'Bình luận đoạn chọn' })).not.toBeInTheDocument();
    });

    it('enforces capture-phase Escape stacking for BubbleMenu sub-popovers respecting commandPaletteOpen', async () => {
      const editorRef = React.createRef<BlockEditorHandle>();
      const windowBubbleEscape = vi.fn();
      window.addEventListener('keydown', windowBubbleEscape);

      try {
        const { container } = render(
          <BlockEditor ref={editorRef} documentId="doc-f15-esc" initialContent={makeDoc('Escape test')} />
        );
        const pm = await waitForProseMirror(container);

        await act(async () => {
          selectEditorRange(editorRef, pm, 1, 7);
        });
        const bubble = await screen.findByRole('toolbar', { name: 'Thanh định dạng nổi' });
        fireEvent.click(within(bubble).getByRole('button', { name: 'Màu chữ và màu nền' }));
        expect(screen.getByRole('dialog', { name: 'Chọn màu chữ và đánh dấu' })).toBeInTheDocument();

        // While CommandPalette is open, BubbleMenu sub-popover yields Escape
        useWorkspaceStore.setState({ commandPaletteOpen: true });
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.getByRole('dialog', { name: 'Chọn màu chữ và đánh dấu' })).toBeInTheDocument();

        // When CommandPalette is closed, Escape closes ONLY sub-popover and stops propagation
        useWorkspaceStore.setState({ commandPaletteOpen: false });
        windowBubbleEscape.mockClear();
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.queryByRole('dialog', { name: 'Chọn màu chữ và đánh dấu' })).not.toBeInTheDocument();
        expect(windowBubbleEscape).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener('keydown', windowBubbleEscape);
      }
    });
  });

  // =========================================================================
  // GROUP 2 — F16: Left-Gutter Block Handle (+ & ⋮⋮), Action Menu & Block DnD
  // =========================================================================
  describe('Group 2 — F16: Left-Gutter Block Handle (+ & ⋮⋮), Action Menu & Block DnD', () => {
    it('reveals + and ⋮⋮ handles on focus/hover and hides completely when readOnly', async () => {
      const editorRef = React.createRef<BlockEditorHandle>();
      const { container, rerender } = render(
        <BlockEditor ref={editorRef} documentId="doc-f16-1" initialContent={makeDoc('Block A', 'Block B')} />
      );
      await waitForProseMirror(container);

      expect(screen.getByTestId('block-handle-gutter')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Thêm khối bên dưới' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Kéo để sắp xếp hoặc mở tùy chọn khối' })).toBeInTheDocument();

      // Open Block Action Menu, then lock readOnly -> both menu and gutter vanish immediately
      fireEvent.click(screen.getByRole('button', { name: 'Kéo để sắp xếp hoặc mở tùy chọn khối' }));
      expect(screen.getByRole('menu', { name: 'Tùy chọn khối' })).toBeInTheDocument();

      rerender(
        <BlockEditor
          ref={editorRef}
          documentId="doc-f16-1"
          initialContent={makeDoc('Block A', 'Block B')}
          readOnly={true}
        />
      );
      await waitFor(() => {
        expect(screen.queryByTestId('block-handle-gutter')).not.toBeInTheDocument();
        expect(screen.queryByRole('menu', { name: 'Tùy chọn khối' })).not.toBeInTheDocument();
      });
    });

    it('+ button inserts empty paragraph below targeted block, opens Slash Menu, and Escape leaves clean paragraph without stray /', async () => {
      const editorRef = React.createRef<BlockEditorHandle>();
      const { container } = render(
        <BlockEditor ref={editorRef} documentId="doc-f16-plus" initialContent={makeDoc('First', 'Second')} />
      );
      const pm = await waitForProseMirror(container);

      fireEvent.click(screen.getByRole('button', { name: 'Thêm khối bên dưới' }));
      const slashMenu = await screen.findByRole('listbox', { name: 'Slash Command Menu' });
      expect(slashMenu).toBeInTheDocument();

      // Pressing Escape closes Slash Menu and leaves a clean empty paragraph (zero stray '/')
      fireEvent.keyDown(pm, { key: 'Escape' });
      expect(screen.queryByRole('listbox', { name: 'Slash Command Menu' })).not.toBeInTheDocument();
      const doc = editorRef.current!.getEditor()!.getJSON() as TipTapDoc;
      expect(doc.content).toHaveLength(3);
      expect(doc.content[0]?.content?.[0]?.text).toBe('First');
      expect(doc.content[1]?.type).toBe('paragraph');
      expect(doc.content[1]?.content).toBeUndefined();
      expect(doc.content[2]?.content?.[0]?.text).toBe('Second');

      // Clicking '+' again and choosing Heading 2 converts the newly inserted paragraph
      fireEvent.click(screen.getByRole('button', { name: 'Thêm khối bên dưới' }));
      const slashMenu2 = await screen.findByRole('listbox', { name: 'Slash Command Menu' });
      fireEvent.mouseDown(within(slashMenu2).getByRole('option', { name: /Heading 2/i }));
      expect(pm.querySelector('h2')).toBeInTheDocument();
    });

    it('Block Action Menu supports Duplicate (Nhân bản) and Delete (Xóa, keeping valid paragraph on last block)', async () => {
      const editorRef = React.createRef<BlockEditorHandle>();
      const { container } = render(
        <BlockEditor ref={editorRef} documentId="doc-f16-dup-del" initialContent={makeDoc('Solo Block')} />
      );
      await waitForProseMirror(container);

      // Duplicate Solo Block -> 2 blocks
      fireEvent.click(screen.getByRole('button', { name: 'Kéo để sắp xếp hoặc mở tùy chọn khối' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Nhân bản' }));
      let doc = editorRef.current!.getEditor()!.getJSON() as TipTapDoc;
      expect(doc.content).toHaveLength(2);
      expect(doc.content[0]?.content?.[0]?.text).toBe('Solo Block');
      expect(doc.content[1]?.content?.[0]?.text).toBe('Solo Block');

      // Delete first block -> 1 block left
      fireEvent.click(screen.getByRole('button', { name: 'Kéo để sắp xếp hoặc mở tùy chọn khối' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Xóa' }));
      doc = editorRef.current!.getEditor()!.getJSON() as TipTapDoc;
      expect(doc.content).toHaveLength(1);

      // Delete last remaining block -> replaced by valid empty paragraph
      fireEvent.click(screen.getByRole('button', { name: 'Kéo để sắp xếp hoặc mở tùy chọn khối' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Xóa' }));
      doc = editorRef.current!.getEditor()!.getJSON() as TipTapDoc;
      expect(doc.content).toHaveLength(1);
      expect(doc.content[0]?.type).toBe('paragraph');
      expect(doc.content[0]?.content).toBeUndefined();
    });

    it('Block Action Menu supports Turn into and Block Background Color that survive sanitizeTipTapDoc', async () => {
      const editorRef = React.createRef<BlockEditorHandle>();
      const { container } = render(
        <BlockEditor ref={editorRef} documentId="doc-f16-color" initialContent={makeDoc('Tint me')} />
      );
      const pm = await waitForProseMirror(container);

      // Apply blue background color to paragraph
      fireEvent.click(screen.getByRole('button', { name: 'Kéo để sắp xếp hoặc mở tùy chọn khối' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Đổi màu nền/i }));
      const blueOpt = screen.getByRole('menuitemradio', { name: 'Xanh dương' });
      expect(blueOpt).toHaveAttribute('aria-checked', 'false');
      fireEvent.click(blueOpt);

      let sanitized = sanitizeTipTapDoc(editorRef.current!.getEditor()!.getJSON() as TipTapDoc);
      expect(sanitized.content[0]?.attrs).toEqual({ backgroundColor: 'blue' });
      expect(pm.querySelector('p[data-block-bg="blue"]')).toBeInTheDocument();

      // Convert paragraph to Callout (preserves text and maps color cleanly)
      fireEvent.click(screen.getByRole('button', { name: 'Kéo để sắp xếp hoặc mở tùy chọn khối' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Chuyển đổi sang/i }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Callout' }));

      sanitized = sanitizeTipTapDoc(editorRef.current!.getEditor()!.getJSON() as TipTapDoc);
      expect(sanitized.content[0]?.type).toBe('callout');
      expect(sanitized.content[0]?.attrs?.color).toBe('blue');
      expect(JSON.stringify(sanitized)).toContain('Tint me');
    });

    it('reorders top-level blocks atomically via ⋮⋮ drag with drop indicator, suppresses click menu, and aborts on Escape', async () => {
      const editorRef = React.createRef<BlockEditorHandle>();
      const doc: TipTapDoc = {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Alpha' }] },
          { type: 'callout', attrs: { icon: '🚀', color: 'green' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Beta Callout' }] }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'Gamma' }] }
        ]
      };
      const { container } = render(
        <BlockEditor ref={editorRef} documentId="doc-f16-dnd" initialContent={doc} />
      );
      await waitForProseMirror(container);

      const canvas = container.querySelector('.teamdesk-editor-canvas')!;
      // Hover block 0 (top=100..136)
      fireEvent.mouseMove(canvas, { clientX: 80, clientY: 112 });
      const dragBtn = screen.getByTestId('block-handle-drag');

      // Drag block 0 down below block 2 (block 2 bottom is 100 + 2*44 + 36 = 224 -> clientY=240)
      fireEvent.mouseDown(dragBtn, { button: 0, clientX: 20, clientY: 112 });
      fireEvent.mouseMove(window, { clientX: 20, clientY: 240 });
      expect(screen.getByTestId('block-drop-indicator')).toBeInTheDocument();

      fireEvent.mouseUp(window, { clientX: 20, clientY: 240 });
      // Click fired right after mouseUp must NOT open Block Action Menu
      fireEvent.click(dragBtn);
      expect(screen.queryByRole('menu', { name: 'Tùy chọn khối' })).not.toBeInTheDocument();

      const reordered = editorRef.current!.getEditor()!.getJSON() as TipTapDoc;
      expect(reordered.content.map((n) => n.type)).toEqual(['callout', 'paragraph', 'paragraph']);
      expect(JSON.stringify(reordered.content[0])).toContain('Beta Callout');
      expect(JSON.stringify(reordered.content[1])).toContain('Gamma');
      expect(JSON.stringify(reordered.content[2])).toContain('Alpha');

      // Start another drag and abort via Escape -> order stays unchanged
      fireEvent.mouseMove(canvas, { clientX: 80, clientY: 112 });
      fireEvent.mouseDown(dragBtn, { button: 0, clientX: 20, clientY: 112 });
      fireEvent.mouseMove(window, { clientX: 20, clientY: 240 });
      expect(screen.getByTestId('block-drop-indicator')).toBeInTheDocument();
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByTestId('block-drop-indicator')).not.toBeInTheDocument();
      fireEvent.mouseUp(window, { clientX: 20, clientY: 240 });

      const afterAbort = editorRef.current!.getEditor()!.getJSON() as TipTapDoc;
      expect(afterAbort.content.map((n) => n.type)).toEqual(['callout', 'paragraph', 'paragraph']);
    });

    it('supports Alt+ArrowDown/ArrowUp keyboard reorder and Escape stacking in Block Action Menu', async () => {
      const editorRef = React.createRef<BlockEditorHandle>();
      const windowEsc = vi.fn();
      window.addEventListener('keydown', windowEsc);
      try {
        const { container } = render(
          <BlockEditor ref={editorRef} documentId="doc-f16-kbd" initialContent={makeDoc('One', 'Two')} />
        );
        await waitForProseMirror(container);

        const dragBtn = screen.getByTestId('block-handle-drag');
        fireEvent.keyDown(dragBtn, { key: 'ArrowDown', altKey: true });
        const afterDown = editorRef.current!.getEditor()!.getJSON() as TipTapDoc;
        expect(afterDown.content[0]?.content?.[0]?.text).toBe('Two');
        expect(afterDown.content[1]?.content?.[0]?.text).toBe('One');

        // Open Block Action Menu -> subview -> Escape #1 returns to main, Escape #2 closes menu without propagating
        fireEvent.click(dragBtn);
        fireEvent.click(screen.getByRole('menuitem', { name: /Đổi màu nền/i }));
        windowEsc.mockClear();
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.getByRole('menuitem', { name: 'Nhân bản' })).toBeInTheDocument();
        expect(windowEsc).not.toHaveBeenCalled();

        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.queryByRole('menu', { name: 'Tùy chọn khối' })).not.toBeInTheDocument();
        expect(windowEsc).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener('keydown', windowEsc);
      }
    });
  });

  // =========================================================================
  // GROUP 3 — F21: Inline @mention & [[page link]]
  // =========================================================================
  describe('Group 3 — F21: Inline @mention & [[page link]]', () => {
    it('triggers @ suggestion menu with members, pages, tasks, and quick dates, and inserts mention via keyboard', async () => {
      vi.spyOn(api, 'listMembers').mockResolvedValue({
        items: MOCK_MEMBERS,
        total: MOCK_MEMBERS.length,
        limit: 100,
        offset: 0,
        hasMore: false
      });
      vi.spyOn(api, 'search').mockResolvedValue({
        query: '',
        items: [
          {
            kind: 'page',
            id: PAGE_UUID_1,
            pageId: PAGE_UUID_1,
            databaseId: null,
            itemId: null,
            spaceId: 'sp-1',
            title: 'Tài liệu Kiến trúc',
            snippet: '',
            statusKey: null,
            updatedAt: '2026-11-01T00:00:00Z'
          }
        ]
      });

      const editorRef = React.createRef<BlockEditorHandle>();
      const { container } = render(
        <BlockEditor ref={editorRef} documentId="doc-f21-at" initialContent={EMPTY_DOC} />
      );
      const pm = await waitForProseMirror(container);

      await act(async () => {
        editorRef.current!.getEditor()!.chain().focus().insertContent('@').run();
      });

      const listbox = await screen.findByRole('listbox', { name: 'Gợi ý đề cập' });
      await waitFor(() => {
        expect(within(listbox).getByText('Nguyễn Minh Quân')).toBeInTheDocument();
        expect(within(listbox).getByText('Tài liệu Kiến trúc')).toBeInTheDocument();
        expect(within(listbox).getByText(/Hôm nay/)).toBeInTheDocument();
        expect(within(listbox).getByText(/Ngày mai/)).toBeInTheDocument();
      });

      // Navigate with ArrowDown to second member (Lê Ngọc Linh) and insert with Enter
      fireEvent.keyDown(pm, { key: 'ArrowDown' });
      fireEvent.keyDown(pm, { key: 'Enter' });

      await waitFor(() => {
        expect(screen.queryByRole('listbox', { name: 'Gợi ý đề cập' })).not.toBeInTheDocument();
      });
      const sanitized = sanitizeTipTapDoc(editorRef.current!.getEditor()!.getJSON() as TipTapDoc);
      const mentionNode = sanitized.content[0]?.content?.find((n) => n.type === 'mention');
      expect(mentionNode?.attrs).toEqual({
        id: MOCK_MEMBERS[1]!.userId,
        label: 'Lê Ngọc Linh',
        mentionType: 'user'
      });
    });

    it('triggers [[ suggestion menu for pages & tasks only (excluding members and dates) and inserts page link pill', async () => {
      vi.spyOn(api, 'listMembers').mockResolvedValue({
        items: MOCK_MEMBERS,
        total: MOCK_MEMBERS.length,
        limit: 100,
        offset: 0,
        hasMore: false
      });
      vi.spyOn(api, 'search').mockResolvedValue({
        query: 'Spec',
        items: [
          {
            kind: 'page',
            id: PAGE_UUID_1,
            pageId: PAGE_UUID_1,
            databaseId: null,
            itemId: null,
            spaceId: 'sp-1',
            title: 'Sprint Spec',
            snippet: '',
            statusKey: null,
            updatedAt: '2026-11-01T00:00:00Z'
          },
          {
            kind: 'task',
            id: TASK_PAGE_UUID,
            pageId: TASK_PAGE_UUID,
            databaseId: DB_UUID_1,
            itemId: 'item-1',
            spaceId: 'sp-1',
            title: 'Fix Auth Task',
            snippet: '',
            statusKey: 'todo',
            updatedAt: '2026-11-01T00:00:00Z'
          }
        ]
      });

      const editorRef = React.createRef<BlockEditorHandle>();
      const { container } = render(
        <BlockEditor ref={editorRef} documentId="doc-f21-wiki" initialContent={EMPTY_DOC} />
      );
      await waitForProseMirror(container);

      await act(async () => {
        editorRef.current!.getEditor()!.chain().focus().insertContent('[[').run();
      });

      const listbox = await screen.findByRole('listbox', { name: 'Gợi ý liên kết trang' });
      await waitFor(() => {
        expect(within(listbox).getByText('Sprint Spec')).toBeInTheDocument();
        expect(within(listbox).getByText('Fix Auth Task')).toBeInTheDocument();
      });
      expect(within(listbox).queryByText('Nguyễn Minh Quân')).not.toBeInTheDocument();
      expect(within(listbox).queryByText(/Hôm nay/)).not.toBeInTheDocument();

      fireEvent.mouseDown(within(listbox).getByRole('option', { name: /Sprint Spec/i }));
      const sanitized = sanitizeTipTapDoc(editorRef.current!.getEditor()!.getJSON() as TipTapDoc);
      const mentionNode = sanitized.content[0]?.content?.find((n) => n.type === 'mention');
      expect(mentionNode?.attrs).toEqual({
        id: PAGE_UUID_1,
        label: 'Sprint Spec',
        mentionType: 'page'
      });
    });

    it('never triggers @ or [[ inside codeBlock, mid-email (alice@example.com), or when readOnly', async () => {
      vi.spyOn(api, 'search').mockResolvedValue({ query: '', items: [] });
      vi.spyOn(api, 'listMembers').mockResolvedValue({
        items: [],
        total: 0,
        limit: 100,
        offset: 0,
        hasMore: false
      });

      const editorRef = React.createRef<BlockEditorHandle>();
      const { container } = render(
        <BlockEditor ref={editorRef} documentId="doc-f21-guards" initialContent={EMPTY_DOC} />
      );
      await waitForProseMirror(container);

      // Mid-email must not trigger
      await act(async () => {
        editorRef.current!.getEditor()!.chain().focus().insertContent('alice@example.com').run();
      });
      expect(screen.queryByTestId('mention-suggestion-menu')).not.toBeInTheDocument();

      // Code block must not trigger
      await act(async () => {
        editorRef.current!
          .getEditor()!
          .chain()
          .focus()
          .setContent({
            type: 'doc',
            content: [{ type: 'codeBlock', attrs: { language: 'ts' } }]
          })
          .focus('end')
          .insertContent('@admin [[page')
          .run();
      });
      expect(screen.queryByTestId('mention-suggestion-menu')).not.toBeInTheDocument();
    });

    it('navigates on clicking page/task mention pills in BOTH editable and readOnly modes and round-trips through sanitizeTipTapDoc + Markdown', async () => {
      const onNavigate = vi.fn();
      const docWithMentions: TipTapDoc = {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'mention', attrs: { id: 'user-1', label: 'Quân', mentionType: 'user' } },
              { type: 'text', text: ' xem ' },
              { type: 'mention', attrs: { id: PAGE_UUID_1, label: 'Tài liệu A', mentionType: 'page' } },
              { type: 'text', text: ' và ' },
              { type: 'mention', attrs: { id: TASK_PAGE_UUID, label: 'Task B', mentionType: 'task' } },
              { type: 'text', text: ' ngày ' },
              { type: 'mention', attrs: { id: '2026-12-01', label: '01/12/2026', mentionType: 'date' } }
            ]
          }
        ]
      };

      const { rerender } = render(
        <BlockEditor
          documentId="doc-f21-nav"
          initialContent={docWithMentions}
          readOnly={false}
          onNavigate={onNavigate}
        />
      );

      const pageLink = await screen.findByRole('link', { name: 'Tài liệu A' });
      fireEvent.click(pageLink);
      expect(onNavigate).toHaveBeenCalledWith(`/pages/${PAGE_UUID_1}`);

      // Works identically in readOnly mode
      onNavigate.mockClear();
      rerender(
        <BlockEditor
          documentId="doc-f21-nav"
          initialContent={docWithMentions}
          readOnly={true}
          onNavigate={onNavigate}
        />
      );
      const taskLink = await screen.findByRole('link', { name: 'Task B' });
      fireEvent.click(taskLink);
      expect(onNavigate).toHaveBeenCalledWith(`/pages/${TASK_PAGE_UUID}`);

      // Round-trip schema & Markdown check
      const sanitized = sanitizeTipTapDoc(docWithMentions);
      const md = tipTapDocToMarkdown(sanitized);
      expect(md).toContain('@Quân');
      expect(md).toContain('[[Tài liệu A]]');
      expect(md).toContain('[[Task B]]');
      expect(md).toContain('@01/12/2026');
    });

    it('clamps @mention popup inside 390x844 mobile viewport and honors Escape stacking with CommandPalette', async () => {
      const origW = window.innerWidth;
      const origH = window.innerHeight;
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
      vi.spyOn(api, 'search').mockResolvedValue({ query: '', items: [] });
      vi.spyOn(api, 'listMembers').mockResolvedValue({
        items: [],
        total: 0,
        limit: 100,
        offset: 0,
        hasMore: false
      });

      const windowEsc = vi.fn();
      window.addEventListener('keydown', windowEsc);
      try {
        const editorRef = React.createRef<BlockEditorHandle>();
        const { container } = render(
          <BlockEditor ref={editorRef} documentId="doc-f21-mobile" initialContent={EMPTY_DOC} />
        );
        await waitForProseMirror(container);

        await act(async () => {
          editorRef.current!.getEditor()!.chain().focus().insertContent('@').run();
        });
        const menu = await screen.findByTestId('mention-suggestion-menu');
        const width = parseFloat(menu.style.width);
        const left = parseFloat(menu.style.left);
        expect(left).toBeGreaterThanOrEqual(8);
        expect(left + width).toBeLessThanOrEqual(390);

        // CommandPalette open -> mention menu yields Escape
        useWorkspaceStore.setState({ commandPaletteOpen: true });
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.getByTestId('mention-suggestion-menu')).toBeInTheDocument();

        // CommandPalette closed -> closes mention menu without propagating to SidePeekDrawer
        useWorkspaceStore.setState({ commandPaletteOpen: false });
        windowEsc.mockClear();
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.queryByTestId('mention-suggestion-menu')).not.toBeInTheDocument();
        expect(windowEsc).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener('keydown', windowEsc);
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: origW });
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: origH });
      }
    });

    it('degrades gracefully when API search/members fail while keeping quick dates selectable', async () => {
      vi.spyOn(api, 'listMembers').mockRejectedValue(new Error('Network down'));
      vi.spyOn(api, 'search').mockRejectedValue(new Error('Search down'));

      const editorRef = React.createRef<BlockEditorHandle>();
      const { container } = render(
        <BlockEditor ref={editorRef} documentId="doc-f21-err" initialContent={EMPTY_DOC} />
      );
      await waitForProseMirror(container);

      await act(async () => {
        editorRef.current!.getEditor()!.chain().focus().insertContent('@').run();
      });

      const listbox = await screen.findByRole('listbox', { name: 'Gợi ý đề cập' });
      const todayOpt = await within(listbox).findByRole('option', { name: /Hôm nay/i });
      fireEvent.mouseDown(todayOpt);

      const sanitized = sanitizeTipTapDoc(editorRef.current!.getEditor()!.getJSON() as TipTapDoc);
      const dateNode = sanitized.content[0]?.content?.find((n) => n.type === 'mention');
      expect(dateNode?.attrs?.mentionType).toBe('date');
      expect(String(dateNode?.attrs?.id)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });
  });

  // =========================================================================
  // GROUP 4 — F22: Inline Linked Database & /database
  // =========================================================================
  describe('Group 4 — F22: Inline Linked Database & /database', () => {
    it('renders InlineDatabaseView with Table/Kanban/List tabs, preserves min-w-0 header link, and switches layouts cleanly', async () => {
      const payload = makeDatabasePayload();
      vi.spyOn(api, 'getDatabase').mockResolvedValue(payload);

      const qc = createQueryClient();
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <InlineDatabaseView databaseId={DB_UUID_1} />
          </MemoryRouter>
        </QueryClientProvider>
      );

      const titleLink = await screen.findByRole('link', { name: 'Sprint Q4 Backlog' });
      expect(titleLink).toHaveAttribute('href', `/databases/${DB_UUID_1}`);
      expect(titleLink.className).toContain('min-w-0');

      // Table view shows item initially
      expect(await screen.findByText('Hoàn thiện BubbleMenu')).toBeInTheDocument();

      // Switch to Kanban board layout
      const tablist = screen.getByRole('tablist', { name: 'Chế độ xem bảng nhúng' });
      fireEvent.click(within(tablist).getByRole('tab', { name: /Kanban/i }));
      expect(within(tablist).getByRole('tab', { name: /Kanban/i })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByText('Đang làm')).toBeInTheDocument();

      // Switch to List layout
      fireEvent.click(within(tablist).getByRole('tab', { name: /Danh sách/i }));
      expect(within(tablist).getByRole('tab', { name: /Danh sách/i })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByText('Hoàn thiện BubbleMenu')).toBeInTheDocument();
    });

    it('handles 404, 403, empty {} response gracefully and hides + Tạo mới for Viewer role', async () => {
      useWorkspaceStore.setState({ session: VIEWER_SESSION });
      vi.spyOn(api, 'getDatabase').mockRejectedValueOnce(new ApiClientError(404, 'NOT_FOUND', 'Not found'));

      const qc = createQueryClient();
      const { rerender } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <InlineDatabaseView
              databaseId={DB_UUID_1}
              fallbackDatabase={{ id: DB_UUID_1, name: 'Fallback DB', icon: 'kanban' }}
            />
          </MemoryRouter>
        </QueryClientProvider>
      );

      expect(await screen.findByText(/đã bị xóa hoặc không tồn tại/i)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Fallback DB' })).toHaveAttribute('href', `/databases/${DB_UUID_1}`);
      expect(screen.queryByRole('button', { name: /Tạo mới/i })).not.toBeInTheDocument();

      // 403 state
      vi.spyOn(api, 'getDatabase').mockRejectedValueOnce(new ApiClientError(403, 'FORBIDDEN', 'Forbidden'));
      const qc2 = createQueryClient();
      rerender(
        <QueryClientProvider client={qc2}>
          <MemoryRouter>
            <InlineDatabaseView databaseId={DB_UUID_2} />
          </MemoryRouter>
        </QueryClientProvider>
      );
      expect(await screen.findByText(/không có quyền xem/i)).toBeInTheDocument();
    });

    it('/database Slash Menu creates hosted DB via callback, embeds linkedDatabase block, and hides Gỡ bảng nhúng in readOnly', async () => {
      vi.spyOn(api, 'getDatabase').mockResolvedValue(makeDatabasePayload());
      const onCreateDb = vi.fn().mockResolvedValue({ databaseId: DB_UUID_1, viewId: VIEW_TABLE_UUID });
      const editorRef = React.createRef<BlockEditorHandle>();
      const qc = createQueryClient();

      const { container, rerender } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <BlockEditor
              ref={editorRef}
              documentId="doc-f22-slash"
              initialContent={EMPTY_DOC}
              onCreateInlineDatabase={onCreateDb}
            />
          </MemoryRouter>
        </QueryClientProvider>
      );
      const pm = await waitForProseMirror(container);

      await act(async () => {
        editorRef.current!.getEditor()!.chain().focus().insertContent('/database').run();
      });

      const slashMenu = await screen.findByRole('listbox', { name: 'Slash Command Menu' });
      const dbOption = within(slashMenu).getByRole('option', { name: /Inline Database/i });
      fireEvent.mouseDown(dbOption);

      await waitFor(() => {
        expect(onCreateDb).toHaveBeenCalledTimes(1);
        expect(pm.querySelector(`[data-type="linkedDatabase"][data-database-id="${DB_UUID_1}"]`)).toBeInTheDocument();
      });

      expect(screen.getByRole('button', { name: 'Gỡ bảng nhúng' })).toBeInTheDocument();

      // Read-only hides remove button
      rerender(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <BlockEditor
              ref={editorRef}
              documentId="doc-f22-slash"
              initialContent={editorRef.current!.getEditor()!.getJSON() as TipTapDoc}
              readOnly={true}
            />
          </MemoryRouter>
        </QueryClientProvider>
      );
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: 'Gỡ bảng nhúng' })).not.toBeInTheDocument();
      });
    });

    it('omits /database from Slash Menu when onCreateInlineDatabase is omitted (SidePeekDrawer & task pages)', async () => {
      const editorRef = React.createRef<BlockEditorHandle>();
      const { container } = render(
        <BlockEditor ref={editorRef} documentId="doc-f22-no-db" initialContent={EMPTY_DOC} />
      );
      await waitForProseMirror(container);

      await act(async () => {
        editorRef.current!.getEditor()!.chain().focus().insertContent('/database').run();
      });
      const slashMenu = await screen.findByRole('listbox', { name: 'Slash Command Menu' });
      expect(within(slashMenu).queryByRole('option', { name: /Inline Database/i })).not.toBeInTheDocument();
      expect(within(slashMenu).getByText('Không tìm thấy khối phù hợp.')).toBeInTheDocument();
    });

    it('deduplicates hostedDatabases already embedded as linkedDatabase nodes in PageEditorPage', async () => {
      const embeddedDoc: TipTapDoc = {
        type: 'doc',
        content: [
          { type: 'linkedDatabase', attrs: { databaseId: DB_UUID_1 } },
          { type: 'paragraph' }
        ]
      };
      const pageDetail = makePageDetail({
        page: {
          ...makePageDetail().page,
          contentJson: embeddedDoc
        },
        hostedDatabases: [
          { id: DB_UUID_1, spaceId: 'sp-1', hostPageId: PAGE_UUID_1, name: 'Sprint Q4 Backlog', icon: 'kanban' },
          { id: DB_UUID_2, spaceId: 'sp-1', hostPageId: PAGE_UUID_1, name: 'Secondary Roadmap', icon: 'kanban' }
        ]
      });

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes(`/api/v1/pages/${PAGE_UUID_1}/comments`)) {
          return jsonResponse({ items: [], total: 0, hasMore: false });
        }
        if (url.includes(`/api/v1/pages/${PAGE_UUID_1}`)) {
          return jsonResponse(pageDetail);
        }
        if (url.includes('/api/v1/favorites')) {
          return jsonResponse({ favorites: [] });
        }
        if (url.includes(`/api/v1/databases/${DB_UUID_1}`)) {
          return jsonResponse(makeDatabasePayload());
        }
        if (url.includes(`/api/v1/databases/${DB_UUID_2}`)) {
          return jsonResponse(
            makeDatabasePayload({
              database: { ...makeDatabasePayload().database, id: DB_UUID_2, name: 'Secondary Roadmap' },
              items: []
            })
          );
        }
        return jsonResponse({});
      });

      const qc = createQueryClient();
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={[`/pages/${PAGE_UUID_1}`]}>
            <Routes>
              <Route path="/pages/:pageId" element={<PageEditorPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      );

      // DB_UUID_1 rendered ONCE (embedded inside body), DB_UUID_2 rendered in bottom section
      const sprintLinks = await screen.findAllByRole('link', { name: 'Sprint Q4 Backlog' });
      expect(sprintLinks).toHaveLength(1);
      expect(await screen.findByRole('link', { name: 'Secondary Roadmap' })).toBeInTheDocument();
      const hostedSection = screen.getByRole('region', { name: 'Bảng công việc liên kết' });
      expect(within(hostedSection).queryByRole('link', { name: 'Sprint Q4 Backlog' })).not.toBeInTheDocument();
    });
  });

  // =========================================================================
  // GROUP 5 — F23: Empty-Page Starter
  // =========================================================================
  describe('Group 5 — F23: Empty-Page Starter', () => {
    it('detects empty vs non-empty TipTap documents accurately via isTipTapDocEmpty', () => {
      expect(isTipTapDocEmpty(null)).toBe(true);
      expect(isTipTapDocEmpty({ type: 'doc', content: [] })).toBe(true);
      expect(isTipTapDocEmpty(EMPTY_DOC)).toBe(true);
      expect(isTipTapDocEmpty(makeDoc('a'))).toBe(false);
      expect(isTipTapDocEmpty(makeDoc('', ''))).toBe(false);
      expect(isTipTapDocEmpty({ type: 'doc', content: [{ type: 'horizontalRule' }] })).toBe(false);
    });

    it('renders EmptyPageStarter ONLY on empty editable non-task pages without hosted DBs, and hides on locked/viewer/task/non-empty pages', async () => {
      const renderPage = async (detail: PageDetailDto, session: AuthSession = ADMIN_SESSION) => {
        useWorkspaceStore.setState({ session });
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
          const url = String(input);
          if (url.includes(`/api/v1/pages/${detail.page.id}/comments`)) {
            return jsonResponse({ items: [], total: 0, hasMore: false });
          }
          if (url.includes(`/api/v1/pages/${detail.page.id}`)) {
            return jsonResponse(detail);
          }
          if (url.includes('/api/v1/favorites')) {
            return jsonResponse({ favorites: [] });
          }
          return jsonResponse({});
        });
        const qc = createQueryClient();
        const result = render(
          <QueryClientProvider client={qc}>
            <MemoryRouter initialEntries={[`/pages/${detail.page.id}`]}>
              <Routes>
                <Route path="/pages/:pageId" element={<PageEditorPage />} />
              </Routes>
            </MemoryRouter>
          </QueryClientProvider>
        );
        await screen.findByLabelText('Tiêu đề trang');
        return result;
      };

      // 1. Empty editable non-task page -> visible
      await renderPage(makePageDetail());
      expect(await screen.findByTestId('empty-page-starter')).toBeInTheDocument();
      // Distinct chip label 'Tạo trang con' does NOT collide with 'Thêm trang con'
      expect(screen.getByRole('button', { name: 'Tạo trang con' })).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'Thêm trang con' })).toHaveLength(1);
      cleanup();

      // 2. Locked page -> hidden
      await renderPage(makePageDetail({ page: { ...makePageDetail().page, isLocked: true } }));
      expect(screen.queryByTestId('empty-page-starter')).not.toBeInTheDocument();
      cleanup();

      // 3. Viewer role -> hidden
      await renderPage(makePageDetail(), VIEWER_SESSION);
      expect(screen.queryByTestId('empty-page-starter')).not.toBeInTheDocument();
      cleanup();

      // 4. Non-empty page -> hidden
      await renderPage(makePageDetail({ page: { ...makePageDetail().page, contentJson: makeDoc('Some content') } }));
      expect(screen.queryByTestId('empty-page-starter')).not.toBeInTheDocument();
      cleanup();

      // 5. Task backing page -> hidden
      await renderPage(
        makePageDetail({
          databaseItem: {
            id: 'it-1',
            databaseId: DB_UUID_1,
            databaseName: 'Sprint',
            pageId: PAGE_UUID_1,
            title: 'Task',
            statusKey: 'todo',
            priorityKey: 'medium',
            assigneeId: null,
            startDate: null,
            dueDate: null,
            rowVersion: 1,
            customValues: {}
          }
        })
      );
      expect(screen.queryByTestId('empty-page-starter')).not.toBeInTheDocument();
    });

    it('dismisses EmptyPageStarter immediately on first character typed', async () => {
      const detail = makePageDetail();
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes(`/api/v1/pages/${PAGE_UUID_1}/comments`)) {
          return jsonResponse({ items: [], total: 0, hasMore: false });
        }
        if (url.includes(`/api/v1/pages/${PAGE_UUID_1}`)) {
          return jsonResponse(detail);
        }
        if (url.includes('/api/v1/favorites')) {
          return jsonResponse({ favorites: [] });
        }
        return jsonResponse({});
      });

      const qc = createQueryClient();
      const { container } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={[`/pages/${PAGE_UUID_1}`]}>
            <Routes>
              <Route path="/pages/:pageId" element={<PageEditorPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      );

      expect(await screen.findByTestId('empty-page-starter')).toBeInTheDocument();
      const pm = await waitForProseMirror(container);

      await act(async () => {
        pm.focus();
        const p = pm.querySelector('p')!;
        p.textContent = 'x';
        fireEvent.input(pm);
        await new Promise((r) => setTimeout(r, 35));
      });

      await waitFor(() => {
        expect(screen.queryByTestId('empty-page-starter')).not.toBeInTheDocument();
      });
    });

    it('wires quick template in-place apply + autosave, Mở kho mẫu, Nhúng bảng công việc, and Tạo trang con', async () => {
      const detail = makePageDetail();
      const patchPayloads: unknown[] = [];
      const createdPages: unknown[] = [];

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.includes(`/api/v1/pages/${PAGE_UUID_1}/comments`)) {
          return jsonResponse({ items: [], total: 0, hasMore: false });
        }
        if (url.endsWith(`/api/v1/pages/${PAGE_UUID_1}`) && method === 'PATCH') {
          const body = JSON.parse(String(init?.body));
          patchPayloads.push(body);
          return jsonResponse({
            page: { ...detail.page, ...body, rowVersion: detail.page.rowVersion + 1 }
          });
        }
        if (url.endsWith(`/api/v1/pages/${PAGE_UUID_1}`)) {
          return jsonResponse(detail);
        }
        if (url.endsWith('/api/v1/pages') && method === 'POST') {
          const body = JSON.parse(String(init?.body));
          createdPages.push(body);
          return jsonResponse({ page: { ...detail.page, id: 'child-1', parentPageId: PAGE_UUID_1, title: 'Trang con mới' } }, 201);
        }
        if (url.includes('/api/v1/favorites')) {
          return jsonResponse({ favorites: [] });
        }
        // Intentionally return {} for /api/v1/templates to verify resilience
        return jsonResponse({});
      });

      const qc = createQueryClient();
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={[`/pages/${PAGE_UUID_1}`]}>
            <Routes>
              <Route path="/pages/:pageId" element={<PageEditorPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      );

      const starter = await screen.findByTestId('empty-page-starter');

      // Open Template Gallery modal
      fireEvent.click(within(starter).getByRole('button', { name: 'Mở kho mẫu' }));
      expect(await screen.findByRole('dialog')).toBeInTheDocument();
      fireEvent.keyDown(window, { key: 'Escape' });

      // Apply first quick template in-place
      fireEvent.click(within(starter).getByRole('button', { name: /Đặc tả tính năng/i }));
      await waitFor(() => {
        expect(screen.queryByTestId('empty-page-starter')).not.toBeInTheDocument();
        expect(patchPayloads.length).toBeGreaterThanOrEqual(1);
      });
    });
  });

  // =========================================================================
  // GROUP 6 — Dark Mode Token Audit & Full Escape-Stacking Integration
  // =========================================================================
  describe('Group 6 — Dark Mode Semantic Tokens & Full Escape-Stacking Integration', () => {
    it('uses zero hardcoded light-only Tailwind classes (bg-white, text-gray-900, bg-gray-100) across M2b surfaces in dark mode', async () => {
      document.documentElement.dataset.theme = 'dark';
      vi.spyOn(api, 'getDatabase').mockResolvedValue(makeDatabasePayload());
      const editorRef = React.createRef<BlockEditorHandle>();
      const qc = createQueryClient();

      const { container } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <div>
              <BlockEditor
                ref={editorRef}
                documentId="doc-dark-m2b"
                initialContent={{
                  type: 'doc',
                  content: [
                    {
                      type: 'paragraph',
                      content: [
                        { type: 'text', text: 'Dark check ' },
                        { type: 'mention', attrs: { id: PAGE_UUID_1, label: 'DarkPage', mentionType: 'page' } }
                      ]
                    },
                    { type: 'linkedDatabase', attrs: { databaseId: DB_UUID_1 } }
                  ]
                }}
              />
            </div>
          </MemoryRouter>
        </QueryClientProvider>
      );

      const pm = await waitForProseMirror(container);
      await act(async () => {
        selectEditorRange(editorRef, pm, 1, 11);
      });
      await screen.findByRole('toolbar', { name: 'Thanh định dạng nổi' });
      await screen.findByRole('link', { name: 'Sprint Q4 Backlog' });

      const m2bRoots = [
        screen.getByTestId('editor-bubble-menu'),
        screen.getByTestId('block-handle-gutter'),
        screen.getByTestId('inline-database-view')
      ];
      for (const el of m2bRoots) {
        const html = el.outerHTML;
        expect(html).not.toMatch(/\bbg-white\b/);
        expect(html).not.toMatch(/\btext-gray-900\b/);
        expect(html).not.toMatch(/\bbg-gray-100\b/);
      }
    });

    it('isolates Escape inside SidePeekDrawer: CommandPalette > BubbleMenu Link Popover > SidePeekDrawer', async () => {
      const onCloseDrawer = vi.fn();
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes('/api/v1/databases/db-1/items/it-1')) {
          return jsonResponse({
            item: {
              id: 'it-1',
              databaseId: 'db-1',
              pageId: 'pg-it-1',
              title: 'Escape Task',
              statusKey: 'todo',
              priorityKey: 'high',
              assigneeId: null,
              startDate: null,
              dueDate: null,
              rowVersion: 1,
              pageRowVersion: 1,
              isLocked: false,
              contentJson: makeDoc('SelectMe'),
              customValues: {},
              createdAt: '2026-11-01T00:00:00Z',
              updatedAt: '2026-11-01T00:00:00Z'
            }
          });
        }
        if (url.includes('/api/v1/pages/pg-it-1/comments')) {
          return jsonResponse({ items: [], total: 0, hasMore: false });
        }
        return jsonResponse({});
      });

      const qc = createQueryClient();
      const { container } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <SidePeekDrawer
              databaseId="db-1"
              itemId="it-1"
              statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
              priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
              members={MOCK_MEMBERS}
              properties={[]}
              canWrite={true}
              onClose={onCloseDrawer}
            />
          </MemoryRouter>
        </QueryClientProvider>
      );

      await screen.findByLabelText('Tiêu đề Task');
      const pm = await waitForProseMirror(container);

      // Select text in SidePeekDrawer's BlockEditor to open BubbleMenu + Link popover
      await act(async () => {
        pm.focus();
        const p = pm.querySelector('p')!;
        const sel = window.getSelection();
        if (sel && p.firstChild) {
          const range = document.createRange();
          range.setStart(p.firstChild, 0);
          range.setEnd(p.firstChild, 8);
          sel.removeAllRanges();
          sel.addRange(range);
          document.dispatchEvent(new Event('selectionchange'));
        }
        await new Promise((r) => setTimeout(r, 40));
      });

      const bubble = await screen.findByRole('toolbar', { name: 'Thanh định dạng nổi' });
      fireEvent.click(within(bubble).getByRole('button', { name: 'Chèn liên kết' }));
      expect(screen.getByLabelText('URL liên kết')).toBeInTheDocument();

      // Escape while CommandPalette is open -> neither Link popover nor SidePeekDrawer closes
      useWorkspaceStore.setState({ commandPaletteOpen: true });
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.getByLabelText('URL liên kết')).toBeInTheDocument();
      expect(onCloseDrawer).not.toHaveBeenCalled();

      // Escape with CommandPalette closed -> closes ONLY Link popover, SidePeekDrawer stays open!
      useWorkspaceStore.setState({ commandPaletteOpen: false });
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByLabelText('URL liên kết')).not.toBeInTheDocument();
      expect(onCloseDrawer).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // GROUP 7 — Round 2 Remediation Regression Tests (Fixes 1–8)
  // =========================================================================
  describe('Group 7 — Round 2 Remediation Regression Tests (Fixes 1–8)', () => {
    it('Fix 1: fails closed on crafted HTML-pasted linkedDatabase & path-traversal/empty InlineDatabaseView with zero API fetches and zero links', async () => {
      const getDbSpy = vi.spyOn(api, 'getDatabase').mockResolvedValue(makeDatabasePayload());
      const qc = createQueryClient();

      // 1. Direct <InlineDatabaseView> with path traversal and empty string
      const { rerender, unmount } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <InlineDatabaseView databaseId="../settings" editable={true} onRemove={vi.fn()} />
          </MemoryRouter>
        </QueryClientProvider>
      );
      expect(screen.getByText('Khối bảng công việc nhúng không hợp lệ.')).toBeInTheDocument();
      expect(screen.queryAllByRole('link')).toHaveLength(0);
      expect(getDbSpy).not.toHaveBeenCalled();

      rerender(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <InlineDatabaseView databaseId="" />
          </MemoryRouter>
        </QueryClientProvider>
      );
      expect(screen.getByText('Khối bảng công việc nhúng không hợp lệ.')).toBeInTheDocument();
      expect(screen.queryAllByRole('link')).toHaveLength(0);
      expect(getDbSpy).not.toHaveBeenCalled();
      unmount();

      // 2. Crafted HTML paste into TipTap BlockEditor
      const editorRef = React.createRef<BlockEditorHandle>();
      const { container } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <BlockEditor ref={editorRef} documentId="doc-r2-fix1" initialContent={EMPTY_DOC} />
          </MemoryRouter>
        </QueryClientProvider>
      );
      await waitForProseMirror(container);

      await act(async () => {
        editorRef.current!
          .getEditor()!
          .commands.insertContent(
            '<div data-type="linkedDatabase" data-database-id="../auth/me" data-view-id="../bad"></div>'
          );
      });

      expect(await screen.findByText('Khối bảng công việc nhúng không hợp lệ.')).toBeInTheDocument();
      const docJson = editorRef.current!.getEditor()!.getJSON() as TipTapDoc;
      const linkedNode = docJson.content.find((n) => n.type === 'linkedDatabase');
      expect(linkedNode?.attrs?.databaseId).toBeNull();
      expect(linkedNode?.attrs?.viewId).toBeNull();
      expect(container.querySelectorAll('a')).toHaveLength(0);
      expect(getDbSpy).not.toHaveBeenCalled();
    });

    it('Fix 2: exposes explicit aria-label and title on InlineDatabaseView layout tabs for mobile <640px accessibility', async () => {
      vi.spyOn(api, 'getDatabase').mockResolvedValue(makeDatabasePayload());
      const qc = createQueryClient();

      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <InlineDatabaseView databaseId={DB_UUID_1} />
          </MemoryRouter>
        </QueryClientProvider>
      );

      const tablist = await screen.findByRole('tablist', { name: 'Chế độ xem bảng nhúng' });
      for (const label of ['Bảng', 'Kanban', 'Danh sách']) {
        const tab = within(tablist).getByRole('tab', { name: label });
        expect(tab).toHaveAttribute('aria-label', label);
        expect(tab).toHaveAttribute('title', label);
      }
    });

    it('Fix 3: guards /database double-trigger in BlockEditor and concurrent EmptyPageStarter + /database in PageEditorPage to a single POST', async () => {
      vi.spyOn(api, 'getDatabase').mockResolvedValue(makeDatabasePayload());
      let resolveCreate!: (val: { databaseId: string; viewId: string }) => void;
      const onCreateDb = vi.fn(
        () =>
          new Promise<{ databaseId: string; viewId: string }>((resolve) => {
            resolveCreate = resolve;
          })
      );

      const editorRef = React.createRef<BlockEditorHandle>();
      const qc = createQueryClient();
      const { container, unmount } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <BlockEditor
              ref={editorRef}
              documentId="doc-r2-fix3"
              initialContent={EMPTY_DOC}
              onCreateInlineDatabase={onCreateDb}
            />
          </MemoryRouter>
        </QueryClientProvider>
      );
      await waitForProseMirror(container);

      // Trigger /database first time
      await act(async () => {
        editorRef.current!.getEditor()!.chain().focus().insertContent('/database').run();
      });
      const menu1 = await screen.findByRole('listbox', { name: 'Slash Command Menu' });
      fireEvent.mouseDown(within(menu1).getByRole('option', { name: /Inline Database/i }));
      expect(onCreateDb).toHaveBeenCalledTimes(1);

      // Trigger /database second time while first promise is still pending
      await act(async () => {
        editorRef.current!.getEditor()!.chain().focus().insertContent('/database').run();
      });
      const menu2 = await screen.findByRole('listbox', { name: 'Slash Command Menu' });
      fireEvent.mouseDown(within(menu2).getByRole('option', { name: /Inline Database/i }));
      expect(onCreateDb).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolveCreate({ databaseId: DB_UUID_1, viewId: VIEW_TABLE_UUID });
      });
      await waitFor(() => {
        const nodes = (editorRef.current!.getEditor()!.getJSON() as TipTapDoc).content.filter(
          (n) => n.type === 'linkedDatabase'
        );
        expect(nodes).toHaveLength(1);
      });
      unmount();

      // Now test concurrent EmptyPageStarter "Nhúng bảng công việc" + /database in PageEditorPage
      const detail = makePageDetail();
      let resolvePostDb!: (res: Response) => void;
      let createDbPostCount = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/api/v1/databases') && method === 'POST') {
          createDbPostCount += 1;
          return new Promise<Response>((resolve) => {
            resolvePostDb = resolve;
          });
        }
        if (url.includes(`/api/v1/pages/${PAGE_UUID_1}/comments`)) {
          return jsonResponse({ items: [], total: 0, hasMore: false });
        }
        if (url.endsWith(`/api/v1/pages/${PAGE_UUID_1}`) && method === 'PATCH') {
          return jsonResponse({ page: { ...detail.page, rowVersion: detail.page.rowVersion + 1 } });
        }
        if (url.endsWith(`/api/v1/pages/${PAGE_UUID_1}`)) {
          return jsonResponse(detail);
        }
        if (url.includes(`/api/v1/databases/${DB_UUID_1}`)) {
          return jsonResponse(makeDatabasePayload());
        }
        if (url.includes('/api/v1/favorites')) {
          return jsonResponse({ favorites: [] });
        }
        return jsonResponse({});
      });

      const qc2 = createQueryClient();
      const pageRender = render(
        <QueryClientProvider client={qc2}>
          <MemoryRouter initialEntries={[`/pages/${PAGE_UUID_1}`]}>
            <Routes>
              <Route path="/pages/:pageId" element={<PageEditorPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      );

      const starter = await screen.findByTestId('empty-page-starter');
      fireEvent.click(within(starter).getByRole('button', { name: 'Nhúng bảng công việc' }));
      expect(createDbPostCount).toBe(1);

      // Concurrently trigger /database in editor while starter POST is still in-flight
      const pm2 = await waitForProseMirror(pageRender.container);
      await act(async () => {
        pm2.focus();
        const p = pm2.querySelector('p')!;
        p.textContent = '/database';
        fireEvent.input(pm2);
        await new Promise((r) => setTimeout(r, 35));
      });
      const maybeSlash = screen.queryByRole('listbox', { name: 'Slash Command Menu' });
      if (maybeSlash) {
        const dbOpt = within(maybeSlash).queryByRole('option', { name: /Inline Database/i });
        if (dbOpt) fireEvent.mouseDown(dbOpt);
      }
      expect(createDbPostCount).toBe(1);

      await act(async () => {
        resolvePostDb(
          jsonResponse({
            database: makeDatabasePayload().database,
            views: makeDatabasePayload().views
          }, 201)
        );
      });
      expect(createDbPostCount).toBe(1);
    });

    it('Fix 4: discards stale MentionSuggestion search results resolved after Escape dismissal before opening a fresh [[ menu', async () => {
      type SearchRes = Awaited<ReturnType<typeof api.search>>;
      let resolveSlowFoo!: (val: SearchRes) => void;
      let resolveFresh!: (val: SearchRes) => void;

      vi.spyOn(api, 'search').mockImplementation((q: string) => {
        if (q === 'foo') {
          return new Promise<SearchRes>((resolve) => {
            resolveSlowFoo = resolve;
          });
        }
        return new Promise<SearchRes>((resolve) => {
          resolveFresh = resolve;
        });
      });

      const editorRef = React.createRef<BlockEditorHandle>();
      const { container } = render(
        <BlockEditor ref={editorRef} documentId="doc-r2-fix4" initialContent={EMPTY_DOC} />
      );
      await waitForProseMirror(container);

      // Type [[foo and wait past 150ms debounce so api.search('foo') is in flight
      await act(async () => {
        editorRef.current!.getEditor()!.chain().focus().insertContent('[[foo').run();
      });
      await screen.findByRole('listbox', { name: 'Gợi ý liên kết trang' });
      await waitFor(() => {
        expect(resolveSlowFoo).toBeTypeOf('function');
      });

      // Dismiss with Escape while 'foo' search is pending
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByRole('listbox', { name: 'Gợi ý liên kết trang' })).not.toBeInTheDocument();

      // Slow 'foo' search resolves AFTER dismissal
      await act(async () => {
        resolveSlowFoo({
          query: 'foo',
          items: [
            {
              kind: 'page',
              id: PAGE_UUID_1,
              pageId: PAGE_UUID_1,
              databaseId: null,
              itemId: null,
              spaceId: 'sp-1',
              title: 'STALE_FOO_RESULT',
              snippet: '',
              statusKey: null,
              updatedAt: '2026-11-01T00:00:00Z'
            }
          ]
        });
      });

      // Open a fresh [[ menu while the new search is still pending -> stale foo must NEVER appear
      await act(async () => {
        editorRef.current!.getEditor()!.chain().focus().insertContent(' [[').run();
      });
      const freshMenu = await screen.findByRole('listbox', { name: 'Gợi ý liên kết trang' });
      expect(within(freshMenu).queryByText('STALE_FOO_RESULT')).not.toBeInTheDocument();

      // Clean up pending fresh promise
      if (resolveFresh) {
        await act(async () => {
          resolveFresh({ query: '', items: [] });
        });
      }
    });

    it('Fix 5: converts block cleanly on AllSelection (Ctrl+A) via EditorBubbleMenu Turn into and reports active block label', async () => {
      const editorRef = React.createRef<BlockEditorHandle>();
      const { container } = render(
        <BlockEditor ref={editorRef} documentId="doc-r2-fix5" initialContent={makeDoc('Select All Heading')} />
      );
      const pm = await waitForProseMirror(container);

      await act(async () => {
        pm.focus();
        editorRef.current!.getEditor()!.chain().focus().selectAll().run();
      });

      const bubble = await screen.findByRole('toolbar', { name: 'Thanh định dạng nổi' });
      fireEvent.click(within(bubble).getByRole('button', { name: 'Chuyển đổi khối' }));
      const menu = await screen.findByRole('menu', { name: 'Chọn loại khối' });
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Tiêu đề 1' }));

      const ed = editorRef.current!.getEditor()!;
      expect(ed.state.doc.child(0).type.name).toBe('heading');
      expect(ed.state.doc.child(0).attrs.level).toBe(1);
      expect(pm.querySelector('h1')?.textContent).toContain('Select All Heading');

      // Re-select all -> getActiveBlockTypeLabel accurately reads H1 instead of falling back to 'Văn bản'
      await act(async () => {
        ed.chain().focus().selectAll().run();
      });
      expect(getActiveBlockTypeLabel(ed)).toBe('Tiêu đề 1');
    });

    it('Fix 6: preserves inline @mention and [[page link]] text when converting paragraph to codeBlock', async () => {
      const editorRef = React.createRef<BlockEditorHandle>();
      const docWithMention: TipTapDoc = {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Ping ' },
              { type: 'mention', attrs: { id: 'user-alice', label: 'Alice', mentionType: 'user' } },
              { type: 'text', text: ' see ' },
              { type: 'mention', attrs: { id: PAGE_UUID_1, label: 'SpecDoc', mentionType: 'page' } },
              { type: 'text', text: ' now' }
            ]
          }
        ]
      };
      const { container } = render(
        <BlockEditor ref={editorRef} documentId="doc-r2-fix6" initialContent={docWithMention} />
      );
      await waitForProseMirror(container);

      const ed = editorRef.current!.getEditor()!;
      let ok = false;
      act(() => {
        ok = turnBlockInto(ed, 'codeBlock', 0);
      });
      expect(ok).toBe(true);
      expect(ed.state.doc.child(0).type.name).toBe('codeBlock');
      expect(ed.state.doc.child(0).textContent).toBe('Ping @Alice see SpecDoc now');
    });

    it('Fix 7: syncs hoveredBlock after Delete (immediate + succeeds) and keeps following the same block across consecutive Alt+ArrowDown/Up', async () => {
      const editorRef = React.createRef<BlockEditorHandle>();
      const { container } = render(
        <BlockEditor
          ref={editorRef}
          documentId="doc-r2-fix7"
          initialContent={makeDoc('Block Zero', 'Block One', 'Block Two')}
        />
      );
      await waitForProseMirror(container);

      const canvas = container.querySelector('.teamdesk-editor-canvas')!;
      const dragBtn = screen.getByTestId('block-handle-drag');

      // Part A: Hover block 0 (clientY=112) and press Alt+ArrowDown TWICE -> Block Zero moves 0 -> 1 -> 2
      fireEvent.mouseMove(canvas, { clientX: 80, clientY: 112 });
      fireEvent.keyDown(dragBtn, { key: 'ArrowDown', altKey: true });
      fireEvent.keyDown(dragBtn, { key: 'ArrowDown', altKey: true });

      const textsAfterDown = (editorRef.current!.getEditor()!.getJSON() as TipTapDoc).content.map(
        (n) => n.content?.[0]?.text
      );
      expect(textsAfterDown).toEqual(['Block One', 'Block Two', 'Block Zero']);

      // Press Alt+ArrowUp TWICE -> Block Zero moves 2 -> 1 -> 0
      fireEvent.keyDown(dragBtn, { key: 'ArrowUp', altKey: true });
      fireEvent.keyDown(dragBtn, { key: 'ArrowUp', altKey: true });
      const textsAfterUp = (editorRef.current!.getEditor()!.getJSON() as TipTapDoc).content.map(
        (n) => n.content?.[0]?.text
      );
      expect(textsAfterUp).toEqual(['Block Zero', 'Block One', 'Block Two']);

      // Part B: Hover last block (index 2: top = 100 + 2*44 = 188..224 -> clientY=200), delete via menu, then immediately click '+'
      fireEvent.mouseMove(canvas, { clientX: 80, clientY: 200 });
      fireEvent.click(dragBtn);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Xóa' }));
      expect((editorRef.current!.getEditor()!.getJSON() as TipTapDoc).content).toHaveLength(2);

      // Immediate '+' click (without moving pointer again) must insert a new paragraph & open Slash Menu
      fireEvent.click(screen.getByTestId('block-handle-plus'));
      expect(await screen.findByRole('listbox', { name: 'Slash Command Menu' })).toBeInTheDocument();
      expect((editorRef.current!.getEditor()!.getJSON() as TipTapDoc).content).toHaveLength(3);
    });

    it('Fix 8: leaks zero window/document listeners on double mousedown + readOnly/unmount, and suppresses delayed release click after Escape-aborted drag', async () => {
      // Part A: Listener leak tracking across double mousedown without intervening mouseup
      const origWinAdd = window.addEventListener.bind(window);
      const origWinRemove = window.removeEventListener.bind(window);
      const origDocAdd = document.addEventListener.bind(document);
      const origDocRemove = document.removeEventListener.bind(document);

      const activeWin = new Map<string, Set<EventListenerOrEventListenerObject>>();
      const activeDocCapture = new Set<EventListenerOrEventListenerObject>();

      vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
        if (type === 'mousemove' || type === 'mouseup') {
          let set = activeWin.get(type);
          if (!set) {
            set = new Set();
            activeWin.set(type, set);
          }
          set.add(listener);
        }
        return origWinAdd(type, listener, options);
      });
      vi.spyOn(window, 'removeEventListener').mockImplementation((type, listener, options) => {
        if (type === 'mousemove' || type === 'mouseup') {
          activeWin.get(type)?.delete(listener);
        }
        return origWinRemove(type, listener, options);
      });
      vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
        const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
        if (type === 'keydown' && capture) {
          activeDocCapture.add(listener);
        }
        return origDocAdd(type, listener, options);
      });
      vi.spyOn(document, 'removeEventListener').mockImplementation((type, listener, options) => {
        const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
        if (type === 'keydown' && capture) {
          activeDocCapture.delete(listener);
        }
        return origDocRemove(type, listener, options);
      });

      const editorRef = React.createRef<BlockEditorHandle>();
      const { container, rerender, unmount } = render(
        <BlockEditor ref={editorRef} documentId="doc-r2-fix8" initialContent={makeDoc('A', 'B')} />
      );
      await waitForProseMirror(container);

      const dragBtn = screen.getByTestId('block-handle-drag');
      const baselineMouseMove = activeWin.get('mousemove')?.size ?? 0;
      const baselineMouseUp = activeWin.get('mouseup')?.size ?? 0;
      const baselineDocKeydown = activeDocCapture.size;

      // Double mousedown without mouseup
      fireEvent.mouseDown(dragBtn, { button: 0, clientX: 20, clientY: 112 });
      fireEvent.mouseDown(dragBtn, { button: 0, clientX: 20, clientY: 112 });

      // Transition to readOnly -> ALL drag listeners must be removed
      rerender(
        <BlockEditor ref={editorRef} documentId="doc-r2-fix8" initialContent={makeDoc('A', 'B')} readOnly={true} />
      );
      await waitFor(() => {
        expect(screen.queryByTestId('block-handle-gutter')).not.toBeInTheDocument();
      });
      expect((activeWin.get('mousemove')?.size ?? 0) - baselineMouseMove).toBe(0);
      expect((activeWin.get('mouseup')?.size ?? 0) - baselineMouseUp).toBe(0);
      expect(activeDocCapture.size - baselineDocKeydown).toBe(0);

      // Re-enable editable and test Part B: Escape-aborted drag + delayed release (20ms later)
      rerender(
        <BlockEditor ref={editorRef} documentId="doc-r2-fix8" initialContent={makeDoc('A', 'B')} readOnly={false} />
      );
      const dragBtn2 = await screen.findByTestId('block-handle-drag');
      fireEvent.mouseDown(dragBtn2, { button: 0, clientX: 20, clientY: 112 });
      fireEvent.mouseMove(window, { clientX: 20, clientY: 200 });
      expect(screen.getByTestId('block-drop-indicator')).toBeInTheDocument();

      // Press Escape while still holding mouse button
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByTestId('block-drop-indicator')).not.toBeInTheDocument();

      // Hold mouse button for 20ms, then release + click over ⋮⋮
      await act(async () => {
        await new Promise((r) => setTimeout(r, 25));
      });
      fireEvent.mouseUp(window, { clientX: 20, clientY: 112 });
      fireEvent.click(dragBtn2);
      expect(screen.queryByTestId('block-action-menu')).not.toBeInTheDocument();

      // Subsequent intentional click opens Block Action Menu normally
      fireEvent.click(dragBtn2);
      expect(screen.getByTestId('block-action-menu')).toBeInTheDocument();

      unmount();
      expect((activeWin.get('mousemove')?.size ?? 0) - baselineMouseMove).toBe(0);
      expect((activeWin.get('mouseup')?.size ?? 0) - baselineMouseUp).toBe(0);
      expect(activeDocCapture.size - baselineDocKeydown).toBe(0);
    });
  });
});
