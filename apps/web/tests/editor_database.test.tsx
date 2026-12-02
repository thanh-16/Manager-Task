import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { BrowserRouter, MemoryRouter, Route, Routes, useSearchParams } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TipTapDoc } from '@teamdesk/shared';
import { BlockEditor } from '../src/components/BlockEditor';
import { CommentThread } from '../src/components/CommentThread';
import { KanbanBoard, createKanbanCollisionDetection } from '../src/components/KanbanBoard';
import { SidePeekDrawer } from '../src/components/SidePeekDrawer';
import type {
  AuthSession,
  CommentDto,
  DatabaseItemDetailDto,
  DatabaseItemSummaryDto,
  DatabasePayloadDto,
  DatabasePropertyDto,
  DatabaseViewDto,
  MemberDto,
  PageDetailDto
} from '../src/lib/api';
import { DatabasePage } from '../src/pages/DatabasePage';
import { PageEditorPage } from '../src/pages/PageEditorPage';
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

function problemResponse(status: number, detail: string, errorCode = 'ERROR', extra?: Record<string, unknown>): Response {
  return jsonResponse(
    {
      type: 'about:blank',
      title: 'Error',
      status,
      detail,
      errorCode,
      traceId: 'trace-test',
      ...extra
    },
    status
  );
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

function makeDoc(text: string): TipTapDoc {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }]
  };
}

const scrollIntoViewMock = vi.fn();
const clipboardWriteMock = vi.fn();

beforeEach(() => {
  scrollIntoViewMock.mockReset();
  clipboardWriteMock.mockReset().mockResolvedValue(undefined);

  // Polyfill DOM geometry & selection APIs required by TipTap/ProseMirror & @dnd-kit in jsdom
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
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// ---- Group 1: BlockEditor ----
describe('1. BlockEditor Slash Menu, Callouts, Links, Export & Reset Guard', () => {
  it('supports toolbar actions (H3, Divider, Undo/Redo), Link popover isSafeLinkUrl validation, Callout variant preservation, and Markdown copy', async () => {
    const onChange = vi.fn();
    const calloutDoc: TipTapDoc = {
      type: 'doc',
      content: [
        {
          type: 'blockquote',
          attrs: { calloutVariant: 'tip' },
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ghi chú quan trọng' }] }]
        }
      ]
    };

    const { container } = render(
      <BlockEditor documentId="doc-1" initialContent={calloutDoc} onChange={onChange} />
    );

    await waitFor(() => {
      expect(container.querySelector('.ProseMirror')).toBeInTheDocument();
    });

    // Callout variant DOM attribute preserved on initial render
    const blockquote = container.querySelector('blockquote[data-callout-variant="tip"]');
    expect(blockquote).toBeInTheDocument();

    // Static toolbar is collapsed by default; expand toggleable compact toolbar
    expect(screen.queryByRole('toolbar', { name: 'Thanh định dạng văn bản' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hiện thanh định dạng' }));

    // Verify H3, Divider, Link, Undo/Redo, and Markdown copy buttons exist
    expect(screen.getByRole('button', { name: 'Heading 3' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Đường kẻ ngang' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hoàn tác' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Làm lại' })).toBeInTheDocument();

    // Insert Divider + H3 and verify onChange receives valid TipTapDoc
    fireEvent.click(screen.getByRole('button', { name: 'Đường kẻ ngang' }));
    await waitFor(() => {
      expect(container.querySelector('.ProseMirror hr')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Heading 3' }));
    await waitFor(() => {
      expect(onChange).toHaveBeenCalled();
    });
    const lastDoc = onChange.mock.calls[onChange.mock.calls.length - 1]![0] as TipTapDoc;
    expect(lastDoc.content.some((n) => n.type === 'blockquote' && n.attrs?.calloutVariant === 'tip')).toBe(true);

    // Markdown copy button exports TipTapDoc via tipTapDocToMarkdown
    fireEvent.click(screen.getByRole('button', { name: 'Sao chép Markdown' }));
    await waitFor(() => {
      expect(clipboardWriteMock).toHaveBeenCalledTimes(1);
    });
    const exportedMd = clipboardWriteMock.mock.calls[0]![0] as string;
    expect(exportedMd).toContain('> [!TIP]');
    expect(exportedMd).toContain('---');
    expect(exportedMd).toContain('### Ghi chú quan trọng');

    // Link popover rejects javascript: URL and accepts https:// URL
    fireEvent.click(screen.getByRole('button', { name: 'Chèn liên kết' }));
    const urlInput = screen.getByPlaceholderText('https://...');
    fireEvent.change(urlInput, { target: { value: 'javascript:alert(1)' } });
    fireEvent.submit(urlInput.closest('form')!);
    expect(screen.getByRole('alert')).toHaveTextContent(/URL không hợp lệ/i);

    fireEvent.change(urlInput, { target: { value: 'https://teamdesk.local/docs' } });
    fireEvent.submit(urlInput.closest('form')!);
    expect(screen.queryByPlaceholderText('https://...')).not.toBeInTheDocument();
  });

  it('intercepts Slash Menu keys in editorProps.handleKeyDown (including Escape on 0 matches) and clamps viewport coordinates', async () => {
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });

    const { container } = render(
      <BlockEditor documentId="doc-slash" initialContent={makeDoc('')} />
    );

    const pm = await waitFor(() => {
      const el = container.querySelector('.ProseMirror');
      expect(el).toBeInTheDocument();
      return el as HTMLElement;
    });

    // Simulate typing '/' and verifying Slash Menu opens, filters to 0 matches, and Escape closes
    await act(async () => {
      pm.focus();
      const p = pm.querySelector('p')!;
      p.textContent = '/';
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

    const menu = await screen.findByRole('listbox', { name: 'Slash Command Menu' });
    expect(menu).toBeInTheDocument();
    const leftPx = parseInt(menu.style.left || '0', 10);
    const widthPx = parseInt(menu.style.width || '288', 10);
    expect(widthPx).toBeLessThanOrEqual(390);
    expect(leftPx + widthPx).toBeLessThanOrEqual(390);

    await act(async () => {
      fireEvent.keyDown(pm, { key: 'ArrowDown' });
    });
    const options = within(menu).getAllByRole('option');
    expect(options[1]).toHaveAttribute('aria-selected', 'true');

    // Filter to 0 matches and verify Escape still closes
    await act(async () => {
      const p = pm.querySelector('p')!;
      p.textContent = '/xyznonexistent';
      const sel = window.getSelection();
      if (sel && p.firstChild) {
        const range = document.createRange();
        range.setStart(p.firstChild, p.textContent.length);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      fireEvent.input(pm);
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(screen.getByText('Không tìm thấy khối phù hợp.')).toBeInTheDocument();

    await act(async () => {
      fireEvent.keyDown(pm, { key: 'Escape' });
    });
    expect(screen.queryByRole('listbox', { name: 'Slash Command Menu' })).not.toBeInTheDocument();

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight });
  });

  it('suppresses Slash Menu inside codeBlock and closes an open Slash Menu when entering codeBlock', async () => {
    const codeDoc: TipTapDoc = {
      type: 'doc',
      content: [
        {
          type: 'codeBlock',
          attrs: { language: 'bash' },
          content: [{ type: 'text', text: 'cd ' }]
        },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: '' }]
        }
      ]
    };

    const { container } = render(
      <BlockEditor documentId="doc-code-slash" initialContent={codeDoc} />
    );

    const pm = await waitFor(() => {
      const el = container.querySelector('.ProseMirror');
      expect(el).toBeInTheDocument();
      return el as HTMLElement;
    });

    // Typing '/' inside codeBlock must NOT open Slash Command Menu
    await act(async () => {
      pm.focus();
      const codeEl = pm.querySelector('pre code')!;
      codeEl.textContent = 'cd /tmp';
      const sel = window.getSelection();
      if (sel && codeEl.firstChild) {
        const range = document.createRange();
        range.setStart(codeEl.firstChild, codeEl.textContent.length);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      fireEvent.input(pm);
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(screen.queryByRole('listbox', { name: 'Slash Command Menu' })).not.toBeInTheDocument();

    // Positive control: typing '/' inside a normal paragraph DOES open Slash Command Menu
    await act(async () => {
      const p = pm.querySelector('p')!;
      p.textContent = '/';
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
    expect(await screen.findByRole('listbox', { name: 'Slash Command Menu' })).toBeInTheDocument();

    // Moving cursor/selection directly into an existing codeBlock WITHOUT editing text
    // must immediately close the Slash Command Menu, and Enter inside codeBlock must NOT trigger a slash command
    await act(async () => {
      const codeEl = pm.querySelector('pre code')!;
      const sel = window.getSelection();
      let leafText: Node | null = codeEl.lastChild;
      while (leafText && leafText.nodeType !== Node.TEXT_NODE && leafText.lastChild) {
        leafText = leafText.lastChild;
      }
      if (sel) {
        const range = document.createRange();
        if (leafText && leafText.nodeType === Node.TEXT_NODE) {
          range.setStart(leafText, leafText.textContent?.length ?? 0);
        } else {
          range.setStart(codeEl, codeEl.childNodes.length);
        }
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      document.dispatchEvent(new Event('selectionchange'));
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(screen.queryByRole('listbox', { name: 'Slash Command Menu' })).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.keyDown(pm, { key: 'Enter' });
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(screen.queryByRole('listbox', { name: 'Slash Command Menu' })).not.toBeInTheDocument();
    expect(pm.querySelector('h1')).toBeNull();
    expect(pm.querySelector('pre code')).toBeInTheDocument();
    expect(pm.querySelector('pre code')?.textContent).toContain('cd /tmp');
  });

  it('keeps Slash Menu open across /head query updates and closes it on non-empty selection or leaving active slash range', async () => {
    const multiDoc: TipTapDoc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'First line' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '' }] }
      ]
    };

    const { container } = render(
      <BlockEditor documentId="doc-slash-sel" initialContent={multiDoc} />
    );

    const pm = await waitFor(() => {
      const el = container.querySelector('.ProseMirror');
      expect(el).toBeInTheDocument();
      return el as HTMLElement;
    });

    // Type /head in second paragraph -> stays open and filters to headings
    await act(async () => {
      pm.focus();
      const paragraphs = pm.querySelectorAll('p');
      const p2 = paragraphs[1]!;
      p2.textContent = '/head';
      const sel = window.getSelection();
      if (sel && p2.firstChild) {
        const range = document.createRange();
        range.setStart(p2.firstChild, 5);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      fireEvent.input(pm);
      await new Promise((r) => setTimeout(r, 30));
    });

    const menu = await screen.findByRole('listbox', { name: 'Slash Command Menu' });
    expect(within(menu).getByRole('option', { name: /Heading 1/i })).toBeInTheDocument();
    expect(within(menu).queryByRole('option', { name: /Code Block/i })).not.toBeInTheDocument();

    // Non-empty selection immediately closes Slash Menu
    await act(async () => {
      const p2 = pm.querySelectorAll('p')[1]!;
      const sel = window.getSelection();
      if (sel && p2.firstChild) {
        const range = document.createRange();
        range.setStart(p2.firstChild, 0);
        range.setEnd(p2.firstChild, 5);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      document.dispatchEvent(new Event('selectionchange'));
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(screen.queryByRole('listbox', { name: 'Slash Command Menu' })).not.toBeInTheDocument();

    // Re-open with '/' in p2, then move caret into p1 without editing -> closes Slash Menu
    await act(async () => {
      const p2 = pm.querySelectorAll('p')[1]!;
      p2.textContent = '/';
      const sel = window.getSelection();
      if (sel && p2.firstChild) {
        const range = document.createRange();
        range.setStart(p2.firstChild, 1);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      fireEvent.input(pm);
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(await screen.findByRole('listbox', { name: 'Slash Command Menu' })).toBeInTheDocument();

    await act(async () => {
      const p1 = pm.querySelectorAll('p')[0]!;
      const sel = window.getSelection();
      if (sel && p1.firstChild) {
        const range = document.createRange();
        range.setStart(p1.firstChild, 2);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      document.dispatchEvent(new Event('selectionchange'));
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(screen.queryByRole('listbox', { name: 'Slash Command Menu' })).not.toBeInTheDocument();
  });

  it('guards against clobbering dirty content on initialContent change while applying clean remote updates and reloadNonce', async () => {
    const { container, rerender } = render(
      <BlockEditor
        documentId="doc-guard"
        reloadNonce={0}
        hasUnsavedChanges={true}
        initialContent={makeDoc('Initial v1')}
      />
    );

    const pm = await waitFor(() => container.querySelector('.ProseMirror') as HTMLElement);
    expect(pm.textContent).toContain('Initial v1');

    // Remote content update while hasUnsavedChanges=true must NOT overwrite editor
    rerender(
      <BlockEditor
        documentId="doc-guard"
        reloadNonce={0}
        hasUnsavedChanges={true}
        initialContent={makeDoc('Remote v2')}
      />
    );
    expect(pm.textContent).toContain('Initial v1');
    expect(pm.textContent).not.toContain('Remote v2');

    // Once clean (hasUnsavedChanges=false), a new remote content update applies cleanly
    rerender(
      <BlockEditor
        documentId="doc-guard"
        reloadNonce={0}
        hasUnsavedChanges={false}
        initialContent={makeDoc('Remote v3')}
      />
    );
    await waitFor(() => {
      expect(pm.textContent).toContain('Remote v3');
    });

    // Explicit reloadNonce increment resets content even if dirty
    rerender(
      <BlockEditor
        documentId="doc-guard"
        reloadNonce={1}
        hasUnsavedChanges={true}
        initialContent={makeDoc('Forced v4')}
      />
    );
    await waitFor(() => {
      expect(pm.textContent).toContain('Forced v4');
    });
  });

  it('suppresses mount onUpdate when idle, applies clean remote updates live, and submits relative / and # links via Link Popover', async () => {
    const onChange = vi.fn();
    const { container, rerender } = render(
      <BlockEditor
        documentId="doc-idle"
        reloadNonce={0}
        hasUnsavedChanges={false}
        initialContent={makeDoc('Initial server text')}
        onChange={onChange}
      />
    );

    const pm = await waitFor(() => container.querySelector('.ProseMirror') as HTMLElement);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(onChange).not.toHaveBeenCalled();

    // Clean remote update applies live when hasUnsavedChanges=false
    rerender(
      <BlockEditor
        documentId="doc-idle"
        reloadNonce={0}
        hasUnsavedChanges={false}
        initialContent={makeDoc('Remote agent update v2')}
        onChange={onChange}
      />
    );
    await waitFor(() => {
      expect(pm.textContent).toContain('Remote agent update v2');
    });
    expect(onChange).not.toHaveBeenCalled();

    // Link Popover has noValidate and accepts relative /docs/intro & #section while rejecting invalid strings
    fireEvent.click(screen.getByRole('button', { name: 'Hiện thanh định dạng' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chèn liên kết' }));
    const urlInput = screen.getByPlaceholderText('https://...') as HTMLInputElement;
    const form = urlInput.closest('form') as HTMLFormElement;
    expect(form.noValidate).toBe(true);

    fireEvent.change(urlInput, { target: { value: 'not a valid url' } });
    fireEvent.submit(form);
    expect(screen.getByRole('alert')).toHaveTextContent(/URL không hợp lệ/i);

    fireEvent.change(urlInput, { target: { value: '/docs/intro' } });
    fireEvent.submit(form);
    expect(screen.queryByPlaceholderText('https://...')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Chèn liên kết' }));
    const urlInput2 = screen.getByPlaceholderText('https://...') as HTMLInputElement;
    fireEvent.change(urlInput2, { target: { value: '#section' } });
    fireEvent.submit(urlInput2.closest('form')!);
    expect(screen.queryByPlaceholderText('https://...')).not.toBeInTheDocument();
  });

  it('keeps DOM focus inside .ProseMirror synchronously on toolbar "Đậm" mousedown+click and types bold text without dropping characters while Link input stays focusable', async () => {
    const onChange = vi.fn();
    const { container } = render(
      <BlockEditor documentId="doc-toolbar-focus" initialContent={makeDoc('')} onChange={onChange} />
    );

    const pm = await waitFor(() => {
      const el = container.querySelector('.ProseMirror');
      expect(el).toBeInTheDocument();
      return el as HTMLElement;
    });

    await act(async () => {
      pm.focus();
      const p = pm.querySelector('p')!;
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.setStart(p, 0);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    });
    expect(pm.contains(document.activeElement)).toBe(true);

    // Expand toggleable compact toolbar without stealing focus from .ProseMirror
    const toggleToolbarBtn = screen.getByRole('button', { name: 'Hiện thanh định dạng' });
    const toggleMouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    toggleToolbarBtn.dispatchEvent(toggleMouseDown);
    expect(toggleMouseDown.defaultPrevented).toBe(true);
    fireEvent.click(toggleToolbarBtn);
    expect(pm.contains(document.activeElement)).toBe(true);

    const boldBtn = screen.getByRole('button', { name: 'Đậm' });
    const boldMouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    const notCancelled = boldBtn.dispatchEvent(boldMouseDown);
    expect(notCancelled).toBe(false);
    expect(boldMouseDown.defaultPrevented).toBe(true);
    if (!boldMouseDown.defaultPrevented) {
      boldBtn.focus();
    }

    fireEvent.click(boldBtn);
    // Focus stays inside .ProseMirror synchronously (never stolen by the toolbar button)
    expect(pm.contains(document.activeElement)).toBe(true);
    expect(boldBtn.className).toContain('bg-accent');

    // Immediate typing triggers bold text via ProseMirror DOMObserver + storedMarks without losing leading characters
    await act(async () => {
      const p = pm.querySelector('p')!;
      p.textContent = 'ToolbarBoldText';
      const sel = window.getSelection();
      if (sel && p.firstChild) {
        const range = document.createRange();
        range.setStart(p.firstChild, p.textContent.length);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      fireEvent.input(pm);
      await new Promise((r) => setTimeout(r, 30));
    });

    await waitFor(() => {
      const strongEl = pm.querySelector('strong');
      expect(strongEl).toBeInTheDocument();
      expect(strongEl?.textContent).toBe('ToolbarBoldText');
    });
    expect(onChange).toHaveBeenCalled();
    const lastDoc = onChange.mock.calls[onChange.mock.calls.length - 1]![0] as TipTapDoc;
    expect(JSON.stringify(lastDoc)).toContain('ToolbarBoldText');
    expect(JSON.stringify(lastDoc)).toContain('"type":"bold"');

    // Link popover URL input can still receive normal mousedown and focus
    const linkBtn = screen.getByRole('button', { name: 'Chèn liên kết' });
    const linkBtnMouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    linkBtn.dispatchEvent(linkBtnMouseDown);
    expect(linkBtnMouseDown.defaultPrevented).toBe(true);
    fireEvent.click(linkBtn);

    const urlInput = screen.getByPlaceholderText('https://...') as HTMLInputElement;
    const inputMouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    const inputNotCancelled = urlInput.dispatchEvent(inputMouseDown);
    expect(inputNotCancelled).toBe(true);
    expect(inputMouseDown.defaultPrevented).toBe(false);
    urlInput.focus();
    expect(document.activeElement).toBe(urlInput);
  });
});

// ---- Group 2: PageEditorPage ----
describe('2. PageEditorPage Flush on Unmount, 409 Reload, Actions, Hosted DBs & Task Bar', () => {
  function makePageDetail(overrides?: Partial<PageDetailDto>): PageDetailDto {
    return {
      page: {
        id: 'pg-1',
        workspaceId: ADMIN_SESSION.workspace.id,
        spaceId: 'sp-1',
        parentPageId: null,
        title: 'Architecture Spec',
        icon: 'file-text',
        position: 'a0',
        contentJson: makeDoc('Original body'),
        plainText: 'Original body',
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

  it('flushes dirty title on unmount with keepalive: true and invalidates search/space-tree', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'GET') {
        return jsonResponse(makePageDetail());
      }
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'PATCH') {
        return jsonResponse({
          page: {
            ...makePageDetail().page,
            title: 'Flushed Title',
            rowVersion: 2
          }
        });
      }
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const { unmount } = renderWithProviders(
      <Routes>
        <Route path="/pages/:pageId" element={<PageEditorPage />} />
      </Routes>,
      { initialEntries: ['/pages/pg-1'], queryClient }
    );

    const titleInput = await screen.findByLabelText('Tiêu đề trang');
    fireEvent.change(titleInput, { target: { value: 'Flushed Title' } });

    // Unmount immediately before 600ms debounce timer fires
    unmount();

    await waitFor(() => {
      const patchCall = fetchMock.mock.calls.find(
        ([u, i]) => String(u).endsWith('/api/v1/pages/pg-1') && i?.method === 'PATCH'
      );
      expect(patchCall).toBeDefined();
      expect(patchCall?.[1]?.keepalive).toBe(true);
      expect(JSON.parse(String(patchCall?.[1]?.body))).toMatchObject({
        title: 'Flushed Title',
        rowVersion: 1
      });
    });

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['search'] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['space-tree', 'sp-1'] });
    });
  });

  it('recovers from 409 conflict on "Tải bản mới nhất" even when query cache already holds newer version, and surfaces lock/delete/duplicate actions', async () => {
    let getCallCount = 0;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'GET') {
        getCallCount += 1;
        if (getCallCount === 1) {
          return jsonResponse(makePageDetail());
        }
        return jsonResponse(
          makePageDetail({
            page: {
              ...makePageDetail().page,
              title: 'Latest v2 Title',
              contentJson: makeDoc('Latest v2 Body'),
              rowVersion: 2
            }
          })
        );
      }
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'PATCH') {
        return problemResponse(409, 'Trang đã được cập nhật bởi thành viên khác.', 'VERSION_CONFLICT', {
          currentRowVersion: 2
        });
      }
      if (url.endsWith('/api/v1/pages/pg-1/lock') && method === 'POST') {
        return problemResponse(403, 'Không đủ quyền khóa trang.', 'FORBIDDEN');
      }
      if (url.endsWith('/api/v1/pages/pg-1/duplicate') && method === 'POST') {
        return jsonResponse({
          page: { ...makePageDetail().page, id: 'pg-dup', title: 'Architecture Spec (Copy)' }
        });
      }
      if (url.endsWith('/api/v1/pages/pg-dup') && method === 'GET') {
        return jsonResponse(
          makePageDetail({
            page: { ...makePageDetail().page, id: 'pg-dup', title: 'Architecture Spec (Copy)' }
          })
        );
      }
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route path="/pages/:pageId" element={<PageEditorPage />} />
      </Routes>,
      { initialEntries: ['/pages/pg-1'] }
    );

    const titleInput = (await screen.findByLabelText('Tiêu đề trang')) as HTMLInputElement;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.change(titleInput, { target: { value: 'Conflicting Draft' } });
    await act(async () => {
      vi.advanceTimersByTime(650);
    });
    vi.useRealTimers();

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Trang đã được cập nhật bởi thành viên khác.');
    });

    // Click "Tải bản mới nhất" -> reloads v2 cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Tải bản mới nhất' }));
    await waitFor(() => {
      expect((screen.getByLabelText('Tiêu đề trang') as HTMLInputElement).value).toBe('Latest v2 Title');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn trang' }));
    expect(screen.getByText('Phiên bản v2')).toBeInTheDocument();

    // Lock error surfaces role="alert"
    fireEvent.click(screen.getByRole('menuitem', { name: 'Khóa trang' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Không đủ quyền khóa trang.');
    });

    // Duplicate navigates to /pages/pg-dup
    fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn trang' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Nhân bản' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/pages/pg-1/duplicate'),
        expect.objectContaining({ method: 'POST' })
      );
      expect((screen.getByLabelText('Tiêu đề trang') as HTMLInputElement).value).toBe(
        'Architecture Spec (Copy)'
      );
    });
  });

  it('renders hostedDatabases cards and databaseItem inline property bar while hiding subpage creation', async () => {
    const detail = makePageDetail({
      hostedDatabases: [
        {
          id: 'db-hosted',
          spaceId: 'sp-1',
          hostPageId: 'pg-1',
          name: 'Q4 Engineering Roadmap',
          icon: 'kanban',
          position: 'a0'
        }
      ],
      databaseItem: {
        id: 'item-1',
        databaseId: 'db-1',
        statusKey: 'todo',
        priorityKey: 'high',
        assigneeId: ADMIN_SESSION.user.id,
        dueDate: null,
        rowVersion: 3
      }
    });

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'GET') {
        return jsonResponse(detail);
      }
      if (url.includes('/api/v1/databases/db-1')) {
        if (method === 'PATCH') {
          return jsonResponse({
            item: {
              id: 'item-1',
              statusKey: 'done',
              rowVersion: 4
            }
          });
        }
        return jsonResponse({
          database: { id: 'db-1', spaceId: 'sp-1', hostPageId: null, name: 'Sprint', icon: 'kanban', position: 'a0' },
          properties: [],
          views: [],
          items: []
        });
      }
      if (url.endsWith('/api/v1/members')) {
        return jsonResponse({ items: MEMBERS });
      }
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route path="/pages/:pageId" element={<PageEditorPage />} />
      </Routes>,
      { initialEntries: ['/pages/pg-1'] }
    );

    await screen.findByLabelText('Tiêu đề trang');

    // Hosted database link rendered
    expect(screen.getByRole('link', { name: 'Q4 Engineering Roadmap' })).toHaveAttribute(
      'href',
      '/databases/db-hosted'
    );

    // Task link + inline property bar rendered, and "Thêm trang con" hidden
    expect(screen.getByRole('link', { name: 'Mở trong Bảng Task' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Thêm trang con' })).not.toBeInTheDocument();

    const statusTrigger = screen.getByLabelText('Trạng thái');
    fireEvent.click(statusTrigger);
    fireEvent.click(screen.getByRole('option', { name: 'Done' }));
    await waitFor(() => {
      const patchCall = fetchMock.mock.calls.find(
        ([u, i]) => String(u).includes('/api/v1/databases/db-1/items/item-1') && i?.method === 'PATCH'
      );
      expect(patchCall).toBeDefined();
      expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual({
        statusKey: 'done',
        rowVersion: 3
      });
    });
  });

  it('flushes dirty pg-1 to /api/v1/pages/pg-1 (never pg-2) on route switch, emits zero idle PATCH, and applies clean remote refetches', async () => {
    let pg1Detail = makePageDetail({
      page: {
        ...makePageDetail().page,
        id: 'pg-1',
        title: 'Page One',
        contentJson: makeDoc('Page One Body'),
        rowVersion: 1
      },
      children: [{ id: 'pg-2', title: 'Subpage Two', icon: 'file-text', position: 'a0' }]
    });
    const pg2Detail = makePageDetail({
      page: {
        ...makePageDetail().page,
        id: 'pg-2',
        title: 'Subpage Two',
        contentJson: makeDoc('Page Two Body'),
        rowVersion: 4
      }
    });

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'GET') {
        return jsonResponse(pg1Detail);
      }
      if (url.endsWith('/api/v1/pages/pg-2') && method === 'GET') {
        return jsonResponse(pg2Detail);
      }
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body));
        return jsonResponse({
          page: { ...pg1Detail.page, title: body.title, rowVersion: pg1Detail.page.rowVersion + 1 }
        });
      }
      if (url.endsWith('/api/v1/pages/pg-2') && method === 'PATCH') {
        return jsonResponse({ page: pg2Detail.page });
      }
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    const { container } = renderWithProviders(
      <Routes>
        <Route path="/pages/:pageId" element={<PageEditorPage />} />
      </Routes>,
      { initialEntries: ['/pages/pg-1'], queryClient }
    );

    const titleInput = (await screen.findByLabelText('Tiêu đề trang')) as HTMLInputElement;
    expect(titleInput.value).toBe('Page One');

    // Idle wait 700ms -> ZERO PATCH calls emitted
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    expect(
      fetchMock.mock.calls.filter(([, i]) => (i?.method ?? 'GET') === 'PATCH')
    ).toHaveLength(0);

    // Clean remote refetch updates .ProseMirror live
    pg1Detail = makePageDetail({
      ...pg1Detail,
      page: {
        ...pg1Detail.page,
        contentJson: makeDoc('Remote Body v2'),
        rowVersion: 2
      }
    });
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['page', 'pg-1'] });
    });
    await waitFor(() => {
      expect(container.querySelector('.ProseMirror')?.textContent).toContain('Remote Body v2');
    });

    // Edit pg-1 title and immediately navigate to /pages/pg-2 via subpage link
    fireEvent.change(titleInput, { target: { value: 'Edited Page 1 Dirty' } });
    fireEvent.click(screen.getByRole('link', { name: 'Subpage Two' }));

    await waitFor(() => {
      expect((screen.getByLabelText('Tiêu đề trang') as HTMLInputElement).value).toBe('Subpage Two');
    });

    await waitFor(() => {
      const pg1Patch = fetchMock.mock.calls.find(
        ([u, i]) => String(u).endsWith('/api/v1/pages/pg-1') && i?.method === 'PATCH'
      );
      expect(pg1Patch).toBeDefined();
      expect(pg1Patch?.[1]?.keepalive).toBe(true);
      expect(JSON.parse(String(pg1Patch?.[1]?.body))).toMatchObject({
        title: 'Edited Page 1 Dirty',
        rowVersion: 2
      });
    });

    const pg2Patch = fetchMock.mock.calls.find(
      ([u, i]) => String(u).endsWith('/api/v1/pages/pg-2') && i?.method === 'PATCH'
    );
    expect(pg2Patch).toBeUndefined();
  });

  it('keeps "Đã lưu" status and bumped rowVersion visible after debounced autosave updates query cache', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'GET') {
        return jsonResponse(makePageDetail());
      }
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body));
        return jsonResponse({
          page: { ...makePageDetail().page, title: body.title ?? 'Architecture Spec', rowVersion: 2 }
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

    const titleInput = (await screen.findByLabelText('Tiêu đề trang')) as HTMLInputElement;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.change(titleInput, { target: { value: 'Autosaved Title v2' } });
    await act(async () => {
      vi.advanceTimersByTime(650);
    });
    vi.useRealTimers();

    await waitFor(() => {
      expect(screen.getByText('Đã lưu')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn trang' }));
    expect(screen.getByText('Phiên bản v2')).toBeInTheDocument();
  });

  it('flushes dirty pg-1 on warm-cache navigation to cached pg-2, keeps autosave working on pg-2, and skips flush when leaving a 409 conflicted page', async () => {
    let pg1Detail = makePageDetail({
      page: {
        ...makePageDetail().page,
        id: 'pg-1',
        title: 'Page One',
        contentJson: makeDoc('Page One Body'),
        rowVersion: 1
      },
      children: [{ id: 'pg-2', title: 'Page Two', icon: 'file-text', position: 'a0' }]
    });
    let pg2Detail = makePageDetail({
      page: {
        ...makePageDetail().page,
        id: 'pg-2',
        parentPageId: 'pg-1',
        title: 'Page Two',
        contentJson: makeDoc('Page Two Body'),
        rowVersion: 4
      },
      breadcrumbs: [{ id: 'pg-1', title: 'Page One', icon: 'file-text' }],
      children: [{ id: 'pg-3', title: 'Page Three', icon: 'file-text', position: 'a0' }]
    });
    const pg3Detail = makePageDetail({
      page: {
        ...makePageDetail().page,
        id: 'pg-3',
        parentPageId: 'pg-2',
        title: 'Page Three',
        contentJson: makeDoc('Page Three Body'),
        rowVersion: 1
      },
      breadcrumbs: [
        { id: 'pg-1', title: 'Page One', icon: 'file-text' },
        { id: 'pg-2', title: 'Page Two', icon: 'file-text' }
      ]
    });

    let failPg2With409 = false;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'GET') {
        return jsonResponse(pg1Detail);
      }
      if (url.endsWith('/api/v1/pages/pg-2') && method === 'GET') {
        return jsonResponse(pg2Detail);
      }
      if (url.endsWith('/api/v1/pages/pg-3') && method === 'GET') {
        return jsonResponse(pg3Detail);
      }
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body));
        pg1Detail = {
          ...pg1Detail,
          page: { ...pg1Detail.page, title: body.title, rowVersion: pg1Detail.page.rowVersion + 1 }
        };
        return jsonResponse({ page: pg1Detail.page });
      }
      if (url.endsWith('/api/v1/pages/pg-2') && method === 'PATCH') {
        if (failPg2With409) {
          return problemResponse(409, 'Trang 2 xung đột phiên bản.', 'VERSION_CONFLICT', {
            currentRowVersion: 6
          });
        }
        const body = JSON.parse(String(init?.body));
        pg2Detail = {
          ...pg2Detail,
          page: { ...pg2Detail.page, title: body.title, rowVersion: pg2Detail.page.rowVersion + 1 }
        };
        return jsonResponse({ page: pg2Detail.page });
      }
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route path="/pages/:pageId" element={<PageEditorPage />} />
      </Routes>,
      { initialEntries: ['/pages/pg-1'] }
    );

    // 1. Load pg-1 -> visit pg-2 (warms TanStack Query cache for pg-2) -> return to pg-1 via breadcrumb
    await screen.findByDisplayValue('Page One');
    fireEvent.click(screen.getByRole('link', { name: 'Page Two' }));
    await screen.findByDisplayValue('Page Two');

    const breadcrumbNav = screen.getByRole('navigation', { name: 'Breadcrumb' });
    fireEvent.click(within(breadcrumbNav).getByRole('link', { name: 'Page One' }));
    const pg1Input = (await screen.findByLabelText('Tiêu đề trang')) as HTMLInputElement;
    expect(pg1Input.value).toBe('Page One');

    // 2. Dirty edit pg-1 and immediately navigate to already-cached pg-2 (< 600ms)
    fireEvent.change(pg1Input, { target: { value: 'Page One Dirty Unsaved' } });
    fireEvent.click(screen.getByRole('link', { name: 'Page Two' }));

    const pg2Input = (await screen.findByLabelText('Tiêu đề trang')) as HTMLInputElement;
    expect(pg2Input.value).toBe('Page Two');

    // Verify keepalive PATCH fired for pg-1
    await waitFor(() => {
      const pg1Patch = fetchMock.mock.calls.find(
        ([u, i]) => String(u).endsWith('/api/v1/pages/pg-1') && i?.method === 'PATCH'
      );
      expect(pg1Patch).toBeDefined();
      expect(pg1Patch?.[1]?.keepalive).toBe(true);
      expect(JSON.parse(String(pg1Patch?.[1]?.body))).toMatchObject({
        title: 'Page One Dirty Unsaved',
        rowVersion: 1
      });
    });

    // 3. Edit destination pg-2 and verify autosave still works after warm-cache switch
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.change(pg2Input, { target: { value: 'Page Two Autosaved' } });
    await act(async () => {
      vi.advanceTimersByTime(650);
    });
    vi.useRealTimers();

    await waitFor(() => {
      const pg2Patch = fetchMock.mock.calls.find(
        ([u, i]) => String(u).endsWith('/api/v1/pages/pg-2') && i?.method === 'PATCH'
      );
      expect(pg2Patch).toBeDefined();
      expect(JSON.parse(String(pg2Patch?.[1]?.body))).toMatchObject({
        title: 'Page Two Autosaved',
        rowVersion: 4
      });
      expect(screen.getByText('Đã lưu')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn trang' }));
    expect(screen.getByText('Phiên bản v5')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn trang' }));

    // 4. Trigger 409 conflict on pg-2, then navigate to uncached pg-3 -> must NOT send spurious PATCH for pg-2
    failPg2With409 = true;
    const pg2PatchCountBefore409 = fetchMock.mock.calls.filter(
      ([u, i]) => String(u).endsWith('/api/v1/pages/pg-2') && i?.method === 'PATCH'
    ).length;

    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.change(pg2Input, { target: { value: 'Page Two Conflict Draft' } });
    await act(async () => {
      vi.advanceTimersByTime(650);
    });
    vi.useRealTimers();

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Trang 2 xung đột phiên bản.');
    });

    const pg2PatchCountAt409 = fetchMock.mock.calls.filter(
      ([u, i]) => String(u).endsWith('/api/v1/pages/pg-2') && i?.method === 'PATCH'
    ).length;
    expect(pg2PatchCountAt409).toBe(pg2PatchCountBefore409 + 1);

    fireEvent.click(screen.getByRole('link', { name: 'Page Three' }));
    await screen.findByDisplayValue('Page Three');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    const pg2PatchCountAfterNav = fetchMock.mock.calls.filter(
      ([u, i]) => String(u).endsWith('/api/v1/pages/pg-2') && i?.method === 'PATCH'
    ).length;
    expect(pg2PatchCountAfterNav).toBe(pg2PatchCountAt409);
  });

  it('does not show "Đã lưu" prematurely when a second edit arrives while an earlier PATCH is in flight, and still flushes keepalive on unmount', async () => {
    const patchResolvers: Array<(res: Response) => void> = [];
    const patchBodies: Array<{ title?: string; rowVersion?: number; keepalive?: boolean }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'GET') {
        return Promise.resolve(jsonResponse(makePageDetail({ page: { ...makePageDetail().page, title: 'Initial Title', rowVersion: 1 } })));
      }
      if (url.endsWith('/api/v1/pages/pg-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as { title?: string; rowVersion?: number };
        patchBodies.push({ ...body, keepalive: Boolean(init?.keepalive) });
        return new Promise<Response>((resolve) => {
          patchResolvers.push(resolve);
        });
      }
      return Promise.resolve(jsonResponse({}));
    });

    const { unmount } = renderWithProviders(
      <Routes>
        <Route path="/pages/:pageId" element={<PageEditorPage />} />
      </Routes>,
      { initialEntries: ['/pages/pg-1'] }
    );

    const titleInput = (await screen.findByLabelText('Tiêu đề trang')) as HTMLInputElement;

    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.change(titleInput, { target: { value: 'First Edit' } });
    await act(async () => {
      vi.advanceTimersByTime(650);
    });

    expect(patchBodies).toHaveLength(1);
    expect(patchBodies[0]).toMatchObject({ title: 'First Edit', rowVersion: 1 });
    expect(screen.getByText('Đang lưu...')).toBeInTheDocument();

    // Type second edit while PATCH #1 is still in flight
    fireEvent.change(titleInput, { target: { value: 'Second Edit' } });
    expect(titleInput.value).toBe('Second Edit');

    // Resolve PATCH #1 -> must NOT prematurely display "Đã lưu"
    await act(async () => {
      patchResolvers[0]?.(
        jsonResponse({
          page: { ...makePageDetail().page, title: 'First Edit', rowVersion: 2 }
        })
      );
    });

    expect(screen.queryByText('Đã lưu')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn trang' }));
    expect(screen.getByText('Phiên bản v2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn trang' }));
    expect(titleInput.value).toBe('Second Edit');

    // Advance debounce for second edit -> PATCH #2 uses rowVersion: 2
    await act(async () => {
      vi.advanceTimersByTime(650);
    });
    vi.useRealTimers();

    expect(patchBodies).toHaveLength(2);
    expect(patchBodies[1]).toMatchObject({ title: 'Second Edit', rowVersion: 2 });
    expect(screen.queryByText('Đã lưu')).not.toBeInTheDocument();
    expect(screen.getByText('Đang lưu...')).toBeInTheDocument();

    // Resolve PATCH #2 -> now "Đã lưu" appears with v3
    await act(async () => {
      patchResolvers[1]?.(
        jsonResponse({
          page: { ...makePageDetail().page, title: 'Second Edit', rowVersion: 3 }
        })
      );
    });

    await waitFor(() => {
      expect(screen.getByText('Đã lưu')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn trang' }));
    expect(screen.getByText('Phiên bản v3')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn trang' }));

    // Now start Edit 3, let PATCH #3 go in flight, type Edit 4 while in flight, and unmount -> keepalive PATCH #4 fires after #3 settles
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.change(titleInput, { target: { value: 'Third Edit' } });
    await act(async () => {
      vi.advanceTimersByTime(650);
    });
    vi.useRealTimers();

    expect(patchBodies).toHaveLength(3);
    expect(patchBodies[2]).toMatchObject({ title: 'Third Edit', rowVersion: 3 });

    fireEvent.change(titleInput, { target: { value: 'Fourth Unmount Edit' } });
    unmount();

    // Resolve PATCH #3 after unmount -> chained keepalive PATCH #4 fires with rowVersion: 4
    await act(async () => {
      patchResolvers[2]?.(
        jsonResponse({
          page: { ...makePageDetail().page, title: 'Third Edit', rowVersion: 4 }
        })
      );
    });

    await waitFor(() => {
      expect(patchBodies).toHaveLength(4);
      expect(patchBodies[3]).toMatchObject({
        title: 'Fourth Unmount Edit',
        rowVersion: 4,
        keepalive: true
      });
    });
  });
});

// ---- Group 3: CommentThread ----
describe('3. CommentThread Grouping, Root Resolve Filter, Edit/Delete & Cache Invalidation', () => {
  const comments: CommentDto[] = [
    {
      id: 'c-root-a',
      pageId: 'pg-1',
      parentCommentId: null,
      body: 'Root A discussion',
      isResolved: false,
      createdAt: '2026-11-24T08:00:00Z',
      updatedAt: '2026-11-24T08:00:00Z',
      author: { id: ADMIN_SESSION.user.id, displayName: 'Quang Thanh', email: 'admin@teamdesk.local' }
    },
    {
      id: 'c-root-b',
      pageId: 'pg-1',
      parentCommentId: null,
      body: 'Root B discussion',
      isResolved: false,
      createdAt: '2026-11-24T08:05:00Z',
      updatedAt: '2026-11-24T08:05:00Z',
      author: { id: MEMBER_SESSION.user.id, displayName: 'Minh Anh', email: 'member@teamdesk.local' }
    },
    {
      id: 'c-reply-a1',
      pageId: 'pg-1',
      parentCommentId: 'c-root-a',
      body: 'Reply A1 under Root A',
      isResolved: false,
      createdAt: '2026-11-24T08:10:00Z',
      updatedAt: '2026-11-24T08:10:00Z',
      author: { id: MEMBER_SESSION.user.id, displayName: 'Minh Anh', email: 'member@teamdesk.local' }
    }
  ];

  it('groups replies under parentCommentId, supports root-level resolve toggle, author edit/delete, and invalidates database queries', async () => {
    useWorkspaceStore.getState().setSession(MEMBER_SESSION);
    let currentComments = [...comments];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/v1/pages/pg-1/comments') && method === 'GET') {
        return jsonResponse({ items: currentComments, total: currentComments.length, hasMore: false });
      }
      if (url.endsWith('/api/v1/comments/c-root-b') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body));
        currentComments = currentComments.map((c) =>
          c.id === 'c-root-b' ? { ...c, body: body.body, updatedAt: '2026-11-24T09:00:00Z' } : c
        );
        return jsonResponse({ comment: currentComments.find((c) => c.id === 'c-root-b') });
      }
      if (url.endsWith('/api/v1/comments/c-reply-a1') && method === 'DELETE') {
        currentComments = currentComments.filter((c) => c.id !== 'c-reply-a1');
        return jsonResponse({ ok: true, id: 'c-reply-a1' });
      }
      const resolveMatch = /\/api\/v1\/comments\/([^/]+)\/resolve$/.exec(url);
      if (resolveMatch && method === 'PATCH') {
        const targetId = resolveMatch[1]!;
        const body = JSON.parse(String(init?.body));
        currentComments = currentComments.map((c) =>
          c.id === targetId ? { ...c, isResolved: body.isResolved } : c
        );
        return jsonResponse({ comment: currentComments.find((c) => c.id === targetId) });
      }
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    renderWithProviders(<CommentThread pageId="pg-1" />, { queryClient });

    await screen.findByText('Root A discussion');
    const section = screen.getByLabelText('Bình luận');
    const text = section.textContent ?? '';
    expect(text.indexOf('Root A discussion')).toBeLessThan(text.indexOf('Reply A1 under Root A'));
    expect(text.indexOf('Reply A1 under Root A')).toBeLessThan(text.indexOf('Root B discussion'));
    // Open counter counts non-resolved root threads (Root A + Root B = 2), excluding nested replies
    expect(screen.getByText('Thảo luận (2)')).toBeInTheDocument();

    // Non-admin member cannot see Edit/Delete on Root A (authored by Admin)
    const rootACard = section.querySelectorAll('div.rounded-lg')[0] as HTMLElement;
    expect(within(rootACard).queryByRole('button', { name: 'Sửa' })).not.toBeInTheDocument();
    expect(within(rootACard).queryByRole('button', { name: 'Xóa' })).not.toBeInTheDocument();

    // Member CAN edit own comment Root B
    const rootBCard = section.querySelectorAll('div.rounded-lg')[2] as HTMLElement;
    fireEvent.click(within(rootBCard).getByRole('button', { name: 'Sửa' }));
    const editBox = screen.getByLabelText('Chỉnh sửa bình luận');
    fireEvent.change(editBox, { target: { value: 'Root B edited' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await screen.findByText('Root B edited');
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['database'] });

    // Resolving Root A hides both Root A and Reply A1 and decrements open root count to 1
    fireEvent.click(within(rootACard).getByRole('button', { name: 'Resolve' }));
    await waitFor(() => {
      expect(screen.queryByText('Root A discussion')).not.toBeInTheDocument();
      expect(screen.queryByText('Reply A1 under Root A')).not.toBeInTheDocument();
    });
    expect(screen.getByText('Thảo luận (1)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hiện 1 bình luận đã xong' })).toBeInTheDocument();

    // Resolving Root B drops open root count to 0 next to empty state (even though Reply A1 is unresolved under resolved Root A)
    const editedRootBCard = screen.getByText('Root B edited').closest('div.rounded-lg') as HTMLElement;
    fireEvent.click(within(editedRootBCard).getByRole('button', { name: 'Resolve' }));
    await waitFor(() => {
      expect(screen.getByText('Thảo luận (0)')).toBeInTheDocument();
      expect(screen.getByText(/Chưa có bình luận nào\./)).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Hiện 2 bình luận đã xong' })).toBeInTheDocument();

    // Restore visibility & 2-step delete Reply A1
    fireEvent.click(screen.getByRole('button', { name: 'Hiện 2 bình luận đã xong' }));
    await screen.findByText('Reply A1 under Root A');
    const replyCard = screen.getByText('Reply A1 under Root A').closest('div.rounded-lg') as HTMLElement;
    fireEvent.click(within(replyCard).getByRole('button', { name: 'Xóa' }));
    fireEvent.click(within(replyCard).getByRole('button', { name: 'Xác nhận xóa' }));
    await waitFor(() => {
      expect(screen.queryByText('Reply A1 under Root A')).not.toBeInTheDocument();
    });
  });

  it('renders cyclic parentCommentId threads without infinite recursion and resets draft state on pageId change', async () => {
    const cyclicComments: CommentDto[] = [
      {
        id: 'c-x',
        pageId: 'pg-cycle',
        parentCommentId: 'c-y',
        body: 'Cyclic comment X',
        isResolved: false,
        createdAt: '2026-11-24T08:00:00Z',
        updatedAt: '2026-11-24T08:00:00Z',
        author: { id: ADMIN_SESSION.user.id, displayName: 'Quang Thanh', email: 'admin@teamdesk.local' }
      },
      {
        id: 'c-y',
        pageId: 'pg-cycle',
        parentCommentId: 'c-x',
        body: 'Cyclic comment Y',
        isResolved: false,
        createdAt: '2026-11-24T08:01:00Z',
        updatedAt: '2026-11-24T08:01:00Z',
        author: { id: MEMBER_SESSION.user.id, displayName: 'Minh Anh', email: 'member@teamdesk.local' }
      }
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/pages/pg-cycle/comments')) {
        return jsonResponse({ items: cyclicComments, total: 2, hasMore: false });
      }
      if (url.includes('/api/v1/pages/pg-other/comments')) {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    const { rerender } = renderWithProviders(<CommentThread pageId="pg-cycle" />, { queryClient });

    await screen.findByText('Cyclic comment X');
    expect(screen.getByText('Cyclic comment Y')).toBeInTheDocument();
    // Cyclic pair is rooted once at c-x with child c-y -> 1 open root thread
    expect(screen.getByText('Thảo luận (1)')).toBeInTheDocument();

    // Start editing c-x and typing in composer, then switch pageId -> local state resets
    const composer = screen.getByPlaceholderText('Viết bình luận hoặc cập nhật tiến độ...') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Unsent draft on pg-cycle' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Sửa' })[0]!);
    expect(screen.getByLabelText('Chỉnh sửa bình luận')).toBeInTheDocument();

    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <CommentThread pageId="pg-other" />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.queryByLabelText('Chỉnh sửa bình luận')).not.toBeInTheDocument();
    });
    expect(
      (screen.getByPlaceholderText('Viết bình luận hoặc cập nhật tiến độ...') as HTMLTextAreaElement).value
    ).toBe('');
  });

  it('clears composer on submit so typing next comment during in-flight POST is not wiped onSuccess, and restores draft on error', async () => {
    let resolveFirstPost!: (res: Response) => void;
    let postCall = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/v1/pages/pg-1/comments') && method === 'GET') {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      if (url.endsWith('/api/v1/pages/pg-1/comments') && method === 'POST') {
        postCall += 1;
        if (postCall === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirstPost = resolve;
          });
        }
        return problemResponse(500, 'Lỗi máy chủ', 'INTERNAL_ERROR');
      }
      return jsonResponse({});
    });

    renderWithProviders(<CommentThread pageId="pg-1" />);
    const composer = (await screen.findByPlaceholderText(
      'Viết bình luận hoặc cập nhật tiến độ...'
    )) as HTMLTextAreaElement;

    fireEvent.change(composer, { target: { value: 'Comment-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));

    await waitFor(() => {
      expect(composer.value).toBe('');
    });

    // User types Comment-2 while Comment-1 POST is still in flight
    fireEvent.change(composer, { target: { value: 'Comment-2' } });
    expect(composer.value).toBe('Comment-2');

    await act(async () => {
      resolveFirstPost(
        jsonResponse(
          {
            comment: {
              id: 'c-new-1',
              pageId: 'pg-1',
              parentCommentId: null,
              body: 'Comment-1',
              isResolved: false,
              createdAt: '2026-11-24T08:00:00Z',
              updatedAt: '2026-11-24T08:00:00Z',
              author: { id: ADMIN_SESSION.user.id, displayName: 'Quang Thanh', email: 'admin@teamdesk.local' }
            }
          },
          201
        )
      );
    });

    // Comment-2 draft must NOT be wiped by Comment-1 onSuccess
    expect(composer.value).toBe('Comment-2');

    // Wait for first mutation to settle so submit button is enabled, then submit Comment-2 and verify error restores draft
    const sendBtn = screen.getByRole('button', { name: 'Gửi' });
    await waitFor(() => {
      expect(sendBtn).toBeEnabled();
    });
    fireEvent.click(sendBtn);
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Lỗi máy chủ');
    });
    expect(composer.value).toBe('Comment-2');
  });
});

// ---- Group 4: KanbanBoard & DatabasePage ----
describe('4. KanbanBoard Fractional Ordering, DatabasePage Table Inline Edit, Views, Properties & Pagination', () => {
  const customProp: DatabasePropertyDto = {
    id: 'prop-points',
    databaseId: 'db-1',
    key: 'points',
    name: 'Story Points',
    type: 'number',
    configJson: {},
    position: 'a4',
    isSystem: false
  };

  const views: DatabaseViewDto[] = [
    {
      id: 'view-board',
      databaseId: 'db-1',
      name: 'Kanban Board',
      type: 'board',
      filtersJson: [],
      sortsJson: [],
      visiblePropertyKeys: ['status', 'priority', 'assignee', 'due_date'],
      position: 'a0'
    },
    {
      id: 'view-table',
      databaseId: 'db-1',
      name: 'Bảng chi tiết',
      type: 'table',
      filtersJson: [],
      sortsJson: [],
      visiblePropertyKeys: ['status', 'priority', 'assignee', 'due_date', 'points'],
      position: 'a1'
    },
    {
      id: 'view-list',
      databaseId: 'db-1',
      name: 'Danh sách gọn',
      type: 'list',
      filtersJson: [],
      sortsJson: [],
      visiblePropertyKeys: ['status', 'priority'],
      position: 'a2'
    }
  ];

  const baseItems: DatabaseItemSummaryDto[] = [
    {
      id: 'it-2',
      databaseId: 'db-1',
      pageId: 'pg-it-2',
      title: 'Second Task',
      icon: null,
      isLocked: false,
      pageRowVersion: 1,
      statusKey: 'todo',
      priorityKey: 'medium',
      assigneeId: null,
      assignee: null,
      dueDate: null,
      position: 'a2',
      rowVersion: 1,
      openCommentCount: 1,
      customValues: { points: 5 },
      createdAt: '2026-11-24T08:00:00Z',
      updatedAt: '2026-11-24T08:00:00Z'
    },
    {
      id: 'it-1',
      databaseId: 'db-1',
      pageId: 'pg-it-1',
      title: 'First Task',
      icon: null,
      isLocked: false,
      pageRowVersion: 1,
      statusKey: 'todo',
      priorityKey: 'high',
      assigneeId: ADMIN_SESSION.user.id,
      assignee: { id: ADMIN_SESSION.user.id, displayName: 'Quang Thanh', email: 'admin@teamdesk.local' },
      dueDate: '2026-12-01T17:00:00.000Z',
      position: 'a0',
      rowVersion: 2,
      openCommentCount: 3,
      customValues: { points: 8 },
      createdAt: '2026-11-24T07:00:00Z',
      updatedAt: '2026-11-24T07:00:00Z'
    }
  ];

  it('sorts KanbanBoard columns by compareFractionalKeys and hides drag handles when dndDisabled is true', () => {
    render(
      <KanbanBoard
        items={baseItems}
        statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
        priorityOptions={[
          { key: 'medium', label: 'Medium', color: 'blue' },
          { key: 'high', label: 'High', color: 'amber' }
        ]}
        canWrite={true}
        dndDisabled={false}
        onSelectItem={vi.fn()}
        onQuickCreate={vi.fn().mockResolvedValue(undefined)}
        onMoveItem={vi.fn()}
      />
    );

    const col = screen.getByTestId('kanban-col-todo');
    const colText = col.textContent ?? '';
    expect(colText.indexOf('First Task')).toBeLessThan(colText.indexOf('Second Task'));
    expect(screen.getByLabelText('Kéo thẻ First Task')).toBeInTheDocument();

    cleanup();

    render(
      <KanbanBoard
        items={baseItems}
        statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
        priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
        canWrite={true}
        dndDisabled={true}
        sortHint="Kéo thả tạm khóa"
        onSelectItem={vi.fn()}
        onQuickCreate={vi.fn().mockResolvedValue(undefined)}
        onMoveItem={vi.fn()}
      />
    );

    expect(screen.getByText('Kéo thả tạm khóa')).toBeInTheDocument();
    expect(screen.queryByLabelText('Kéo thẻ First Task')).not.toBeInTheDocument();
  });

  it('supports Table inline edits with pending row guard, List openCommentCount, ?view= sync, Property/Settings modals & Pagination', async () => {
    let dbPayload: DatabasePayloadDto = {
      database: {
        id: 'db-1',
        spaceId: 'sp-1',
        hostPageId: null,
        name: 'Sprint 12',
        icon: 'kanban',
        description: 'Engineering tasks',
        position: 'a0'
      },
      properties: [
        {
          id: 'p-status',
          databaseId: 'db-1',
          key: 'status',
          name: 'Trạng thái',
          type: 'status',
          configJson: {
            options: [
              { key: 'todo', label: 'Todo', color: 'blue' },
              { key: 'done', label: 'Done', color: 'emerald' }
            ]
          },
          position: 'a0',
          isSystem: true
        },
        {
          id: 'p-prio',
          databaseId: 'db-1',
          key: 'priority',
          name: 'Độ ưu tiên',
          type: 'select',
          configJson: {
            options: [
              { key: 'medium', label: 'Medium', color: 'blue' },
              { key: 'high', label: 'High', color: 'amber' }
            ]
          },
          position: 'a1',
          isSystem: true
        },
        customProp
      ],
      views,
      items: baseItems,
      total: 60,
      limit: 50,
      offset: 0,
      hasMore: true
    };

    let resolvePatch: ((res: Response) => void) | null = null;

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body));
        if (body.statusKey === 'done') {
          return new Promise<Response>((resolve) => {
            resolvePatch = resolve;
          });
        }
        return jsonResponse({
          item: {
            ...baseItems[1],
            ...body,
            customValues: { ...baseItems[1]!.customValues, ...(body.customValues ?? {}) },
            rowVersion: 3
          }
        });
      }
      if (url.includes('/api/v1/databases/db-1/properties/') && method === 'DELETE') {
        const propId = url.split('/').pop()!;
        dbPayload = {
          ...dbPayload,
          properties: dbPayload.properties.filter((p) => p.id !== propId)
        };
        return jsonResponse({ ok: true, id: propId });
      }
      if (url.includes('/api/v1/databases/db-1/properties') && method === 'POST') {
        const body = JSON.parse(String(init?.body));
        const created: DatabasePropertyDto = {
          id: 'prop-new',
          databaseId: 'db-1',
          key: body.key || 'qa_owner',
          name: body.name,
          type: body.type,
          configJson: body.configJson ?? {},
          position: 'a5',
          isSystem: false
        };
        dbPayload = { ...dbPayload, properties: [...dbPayload.properties, created] };
        return jsonResponse({ property: created }, 201);
      }
      if (url.includes('/api/v1/databases/db-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body));
        dbPayload = { ...dbPayload, database: { ...dbPayload.database, ...body } };
        return jsonResponse({ database: dbPayload.database });
      }
      if (url.includes('/api/v1/databases/db-1') && method === 'GET') {
        return jsonResponse(dbPayload);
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

    await screen.findByRole('heading', { name: 'Sprint 12' });

    // Pagination bar rendered when hasMore=true
    expect(screen.getByText('Hiển thị 2 / 60 task')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Trang sau' })).toBeEnabled();

    // Sort away from position -> DnD disabled + quick reset button visible
    fireEvent.click(screen.getByTestId('toolbar-sort-btn'));
    const sortPop = screen.getByTestId('sort-builder-popover');
    fireEvent.click(within(sortPop).getByRole('button', { name: 'Thêm sắp xếp' }));
    expect(screen.getByRole('button', { name: 'Về thứ tự cột' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Về thứ tự cột' }));

    // Switch to Table view
    fireEvent.click(screen.getByRole('tab', { name: 'Bảng chi tiết' }));
    const statusTrigger = screen.getByLabelText('Đổi trạng thái cho First Task') as HTMLButtonElement;
    const priorityTrigger = screen.getByLabelText('Đổi ưu tiên cho First Task') as HTMLButtonElement;

    // Trigger inline status patch via Popover Picker -> row controls disabled while pending
    fireEvent.click(statusTrigger);
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'Done' }));
    await waitFor(() => {
      expect(statusTrigger).toBeDisabled();
      expect(priorityTrigger).toBeDisabled();
    });

    // Resolve patch -> row controls re-enabled and updated rowVersion synced
    await act(async () => {
      resolvePatch?.(
        jsonResponse({
          item: { ...baseItems[1], statusKey: 'done', rowVersion: 3 }
        })
      );
    });
    await waitFor(() => {
      expect(statusTrigger).toBeEnabled();
    });

    // Inline custom number edit (click flat cell button to activate inline borderless input)
    fireEvent.click(screen.getByLabelText('Story Points cho First Task'));
    const pointsInput = screen.getByLabelText('Story Points cho First Task') as HTMLInputElement;
    fireEvent.change(pointsInput, { target: { value: '13' } });
    fireEvent.blur(pointsInput);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/databases/db-1/items/it-1'),
        expect.objectContaining({
          method: 'PATCH',
          body: expect.stringContaining('"points":13')
        })
      );
    });

    // Switch to List view and verify openCommentCount is shown
    fireEvent.click(screen.getByRole('tab', { name: 'Danh sách gọn' }));
    expect(screen.getAllByTitle('Bình luận đang mở').length).toBeGreaterThanOrEqual(2);

    // Open Split "Tạo mới ▾" template menu and close with Escape
    fireEvent.click(screen.getByRole('button', { name: 'Tạo mới từ mẫu' }));
    expect(screen.getByRole('menu', { name: 'Tạo mới từ mẫu' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Tạo mới từ mẫu' })).not.toBeInTheDocument();

    // Open Properties modal, add a custom property, and verify Xóa thuộc tính confirmation modal (cancel + confirm)
    fireEvent.click(screen.getByRole('button', { name: 'Quản lý thuộc tính' }));
    const propDialog = screen.getByRole('dialog', { name: 'Quản lý thuộc tính' });
    fireEvent.change(within(propDialog).getByPlaceholderText('Ví dụ: Story Points'), {
      target: { value: 'QA Owner' }
    });
    fireEvent.click(within(propDialog).getByRole('button', { name: 'Thêm thuộc tính' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/databases/db-1/properties'),
        expect.objectContaining({ method: 'POST' })
      );
    });

    // Cancel path on Xóa thuộc tính: opens dialog, Hủy closes without DELETE
    fireEvent.click(within(propDialog).getByLabelText('Xóa thuộc tính Story Points'));
    const confirmDeletePropDialog = screen.getByRole('dialog', { name: 'Xác nhận xóa thuộc tính' });
    expect(confirmDeletePropDialog).toHaveTextContent('Story Points');
    fireEvent.click(within(confirmDeletePropDialog).getByRole('button', { name: 'Hủy' }));
    expect(screen.queryByRole('dialog', { name: 'Xác nhận xóa thuộc tính' })).not.toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(
        ([u, i]) => String(u).includes('/api/v1/databases/db-1/properties/prop-points') && i?.method === 'DELETE'
      )
    ).toBe(false);

    // Confirm path on Xóa thuộc tính: invokes DELETE and removes property
    fireEvent.click(within(propDialog).getByLabelText('Xóa thuộc tính Story Points'));
    const confirmDeletePropDialog2 = screen.getByRole('dialog', { name: 'Xác nhận xóa thuộc tính' });
    fireEvent.click(within(confirmDeletePropDialog2).getByRole('button', { name: 'Xác nhận xóa' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/databases/db-1/properties/prop-points'),
        expect.objectContaining({ method: 'DELETE' })
      );
      expect(screen.queryByRole('dialog', { name: 'Xác nhận xóa thuộc tính' })).not.toBeInTheDocument();
    });
    fireEvent.keyDown(window, { key: 'Escape' });

    // Open Database Settings modal and rename database
    fireEvent.click(screen.getByRole('button', { name: 'Cài đặt' }));
    const settingsDialog = screen.getByRole('dialog', { name: 'Cài đặt bảng công việc' });
    const nameInput = within(settingsDialog).getByDisplayValue('Sprint 12');
    fireEvent.change(nameInput, { target: { value: 'Sprint 12 Updated' } });
    fireEvent.click(within(settingsDialog).getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Sprint 12 Updated' })).toBeInTheDocument();
    });
  });

  it('syncs non-board views[0], implicit view deletion, ?view= deep-link filters/sorts, View CRUD, and resets pagination synchronously on filter change', async () => {
    const requestedUrls: string[] = [];
    let deleteBoardViewCalls = 0;
    let currentViews: DatabaseViewDto[] = [
      {
        id: 'v-board',
        databaseId: 'db-view',
        name: 'Kanban Default',
        type: 'board',
        filtersJson: [],
        sortsJson: [],
        visiblePropertyKeys: ['status', 'priority'],
        position: 'a0'
      },
      {
        id: 'v-table-filtered',
        databaseId: 'db-view',
        name: 'Bảng Đã Xong',
        type: 'table',
        filtersJson: [{ propertyKey: 'status', operator: 'eq', value: 'done' }],
        sortsJson: [{ propertyKey: 'title', direction: 'asc' }],
        visiblePropertyKeys: ['status', 'priority'],
        position: 'a1'
      }
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (method === 'GET' && url.includes('/api/v1/databases/db-view')) {
        requestedUrls.push(url);
        return jsonResponse({
          database: {
            id: 'db-view',
            spaceId: 'sp-1',
            hostPageId: null,
            name: 'View Sync DB',
            icon: 'kanban',
            description: '',
            position: 'a0'
          },
          properties: [
            {
              id: 'p-status',
              databaseId: 'db-view',
              key: 'status',
              name: 'Trạng thái',
              type: 'status',
              configJson: {
                options: [
                  { key: 'todo', label: 'Todo', color: 'blue' },
                  { key: 'done', label: 'Done', color: 'emerald' }
                ]
              },
              position: 'a0',
              isSystem: true
            }
          ],
          views: currentViews,
          items: baseItems,
          total: 120,
          limit: 50,
          offset: url.includes('offset=50') ? 50 : 0,
          hasMore: !url.includes('offset=50')
        });
      }
      if (url.includes('/api/v1/databases/db-view/views') && method === 'POST') {
        const body = JSON.parse(String(init?.body));
        const created: DatabaseViewDto = {
          id: 'v-list-created',
          databaseId: 'db-view',
          name: body.name,
          type: body.type,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          position: 'a2'
        };
        currentViews = [...currentViews, created];
        return jsonResponse({ view: created }, 201);
      }
      if (url.endsWith('/api/v1/databases/db-view/views/v-board') && method === 'DELETE') {
        deleteBoardViewCalls += 1;
        currentViews = currentViews.filter((v) => v.id !== 'v-board');
        return jsonResponse({ ok: true, id: 'v-board' });
      }
      if (url.includes('/api/v1/databases/db-view/views/') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body));
        currentViews = currentViews.map((v) =>
          url.endsWith(v.id) ? { ...v, ...body } : v
        );
        return jsonResponse({ view: currentViews.find((v) => url.endsWith(v.id)) });
      }
      if (url.endsWith('/api/v1/members')) {
        return jsonResponse({ items: MEMBERS });
      }
      return jsonResponse({});
    });

    // 1. Render without ?view= when views[0].type === 'table' -> renders Table (not Kanban) with Table tab selected
    currentViews = [
      {
        id: 'v-table-only-first',
        databaseId: 'db-view',
        name: 'Bảng mặc định',
        type: 'table',
        filtersJson: [],
        sortsJson: [],
        visiblePropertyKeys: ['status', 'priority'],
        position: 'a0'
      },
      {
        id: 'v-board',
        databaseId: 'db-view',
        name: 'Kanban Default',
        type: 'board',
        filtersJson: [],
        sortsJson: [],
        visiblePropertyKeys: ['status', 'priority'],
        position: 'a1'
      }
    ];
    renderWithProviders(
      <Routes>
        <Route path="/databases/:databaseId" element={<DatabasePage />} />
      </Routes>,
      { initialEntries: ['/databases/db-view'] }
    );
    await screen.findByRole('heading', { name: 'View Sync DB' });
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'Bảng mặc định' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('table')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('kanban-col-todo')).not.toBeInTheDocument();
    cleanup();

    // Restore [Board, Table] views for deep-link, CRUD, implicit delete & pagination checks
    currentViews = [
      {
        id: 'v-board',
        databaseId: 'db-view',
        name: 'Kanban Default',
        type: 'board',
        filtersJson: [],
        sortsJson: [],
        visiblePropertyKeys: ['status', 'priority'],
        position: 'a0'
      },
      {
        id: 'v-table-filtered',
        databaseId: 'db-view',
        name: 'Bảng Đã Xong',
        type: 'table',
        filtersJson: [{ propertyKey: 'status', operator: 'eq', value: 'done' }],
        sortsJson: [{ propertyKey: 'title', direction: 'asc' }],
        visiblePropertyKeys: ['status', 'priority'],
        position: 'a1'
      }
    ];

    // 2. Deep-link ?view=v-table-filtered applies table view + saved filtersJson & sortsJson
    renderWithProviders(
      <Routes>
        <Route path="/databases/:databaseId" element={<DatabasePage />} />
      </Routes>,
      { initialEntries: ['/databases/db-view?view=v-table-filtered'] }
    );

    await screen.findByRole('heading', { name: 'View Sync DB' });
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'Bảng Đã Xong' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('table')).toBeInTheDocument();
      expect(screen.getByTestId('filter-count-badge')).toHaveTextContent('1');
      expect(screen.getByTestId('sort-count-badge')).toHaveTextContent('1');
    });

    // 2. View CRUD: create a view, edit filter, save view for everyone, then delete implicit views[0]
    fireEvent.click(screen.getByRole('button', { name: 'Tạo view' }));
    const createViewDialog = screen.getByRole('dialog', { name: 'Tạo chế độ xem mới' });
    fireEvent.change(within(createViewDialog).getByPlaceholderText('Ví dụ: Sprint hiện tại'), {
      target: { value: 'Sprint List' }
    });
    fireEvent.change(within(createViewDialog).getByRole('combobox'), { target: { value: 'list' } });
    fireEvent.click(within(createViewDialog).getByRole('button', { name: 'Tạo chế độ xem' }));
    await screen.findByRole('tab', { name: 'Sprint List' });
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'Sprint List' })).toHaveAttribute('aria-selected', 'true');
    });
    expect(screen.queryByTestId('filter-count-badge')).not.toBeInTheDocument();
    expect(screen.queryByTestId('sort-count-badge')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('toolbar-filter-btn'));
    const filterPop1 = screen.getByTestId('filter-builder-popover');
    fireEvent.click(within(filterPop1).getByRole('button', { name: 'Thêm bộ lọc' }));
    fireEvent.change(within(filterPop1).getByLabelText('Giá trị lọc 1'), { target: { value: 'todo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cho mọi người' }));
    await waitFor(() => {
      expect(currentViews.find((v) => v.id === 'v-list-created')?.filtersJson).toEqual([
        { propertyKey: 'status', operator: 'eq', value: 'todo' }
      ]);
    });

    cleanup();

    // 3. Render without ?view= when views[0] is Board, delete implicit views[0] -> switches to Table
    requestedUrls.length = 0;
    renderWithProviders(
      <Routes>
        <Route path="/databases/:databaseId" element={<DatabasePage />} />
      </Routes>,
      { initialEntries: ['/databases/db-view'] }
    );
    await screen.findByRole('heading', { name: 'View Sync DB' });
    expect(screen.getByTestId('kanban-col-todo')).toBeInTheDocument();

    // Cancel path on Xóa chế độ xem: opens View Settings Popover -> confirmation dialog -> Hủy closes without calling DELETE
    fireEvent.click(screen.getByRole('tab', { name: 'Kanban Default' }));
    fireEvent.click(within(screen.getByTestId('view-settings-popover')).getByRole('button', { name: 'Xóa chế độ xem' }));
    const confirmDeleteViewDialog = screen.getByRole('dialog', { name: 'Xác nhận xóa chế độ xem' });
    expect(confirmDeleteViewDialog).toHaveTextContent('Kanban Default');
    fireEvent.click(within(confirmDeleteViewDialog).getByRole('button', { name: 'Hủy' }));
    expect(screen.queryByRole('dialog', { name: 'Xác nhận xóa chế độ xem' })).not.toBeInTheDocument();
    expect(screen.getByTestId('kanban-col-todo')).toBeInTheDocument();
    expect(deleteBoardViewCalls).toBe(0);

    // Confirm path on Xóa chế độ xem: calls DELETE and switches to Table view
    fireEvent.click(screen.getByRole('tab', { name: 'Kanban Default' }));
    fireEvent.click(within(screen.getByTestId('view-settings-popover')).getByRole('button', { name: 'Xóa chế độ xem' }));
    const confirmDeleteViewDialog2 = screen.getByRole('dialog', { name: 'Xác nhận xóa chế độ xem' });
    fireEvent.click(within(confirmDeleteViewDialog2).getByRole('button', { name: 'Xác nhận xóa' }));
    await waitFor(() => {
      expect(deleteBoardViewCalls).toBe(1);
      expect(screen.getByRole('tab', { name: 'Bảng Đã Xong' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('table')).toBeInTheDocument();
    });

    // 4. Pagination: click "Trang sau" (offset=50), then "Trang trước", then go to page 2 and change filter
    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes('offset=50'))).toBe(true);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Trang trước' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Trang trước' })).toBeDisabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Trang trước' })).toBeEnabled();
    });

    requestedUrls.length = 0;
    fireEvent.click(screen.getByTestId('toolbar-filter-btn'));
    const filterPop2 = screen.getByTestId('filter-builder-popover');
    fireEvent.change(within(filterPop2).getByLabelText('Giá trị lọc 1'), { target: { value: 'todo' } });
    await waitFor(() => {
      expect(requestedUrls.some((u) => decodeURIComponent(u).includes('"value":"todo"'))).toBe(true);
    });
    // Must NEVER emit a stale offset=50 request with the new filter
    expect(
      requestedUrls.some((u) => decodeURIComponent(u).includes('"value":"todo"') && u.includes('offset=50'))
    ).toBe(false);
  });

  it('updates aria-selected synchronously on EVERY React.Profiler commit when switching views in MemoryRouter & BrowserRouter', async () => {
    const dbPayload: DatabasePayloadDto = {
      database: {
        id: 'db-1',
        spaceId: 'sp-1',
        hostPageId: null,
        name: 'Profiler Sync DB',
        icon: 'kanban',
        description: '',
        position: 'a0'
      },
      properties: [],
      views,
      items: baseItems,
      total: baseItems.length,
      limit: 50,
      offset: 0,
      hasMore: false
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/databases/db-1')) {
        return jsonResponse(dbPayload);
      }
      if (url.endsWith('/api/v1/members')) {
        return jsonResponse({ items: MEMBERS });
      }
      return jsonResponse({});
    });

    // 1. MemoryRouter commit-by-commit check
    let recording = false;
    const memoryCommits: Array<{ phase: string; selectedTabs: string[]; hasTable: boolean }> = [];
    const { container: memContainer } = renderWithProviders(
      <React.Profiler
        id="db-view-memory"
        onRender={(_id, phase) => {
          if (!recording) return;
          const selectedTabs = Array.from(
            memContainer.querySelectorAll('[role="tab"][aria-selected="true"]')
          ).map((el) => el.textContent?.trim() ?? '');
          memoryCommits.push({
            phase,
            selectedTabs,
            hasTable: Boolean(memContainer.querySelector('table'))
          });
        }}
      >
        <Routes>
          <Route path="/databases/:databaseId" element={<DatabasePage />} />
        </Routes>
      </React.Profiler>,
      { initialEntries: ['/databases/db-1?view=view-board'] }
    );

    await screen.findByRole('heading', { name: 'Profiler Sync DB' });
    expect(screen.getByRole('tab', { name: 'Kanban Board' })).toHaveAttribute('aria-selected', 'true');

    recording = true;
    fireEvent.click(screen.getByRole('tab', { name: 'Bảng chi tiết' }));
    await waitFor(() => {
      expect(screen.getByRole('table')).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Bảng chi tiết' })).toHaveAttribute('aria-selected', 'true');
    });

    expect(memoryCommits.length).toBeGreaterThanOrEqual(1);
    for (const snap of memoryCommits) {
      expect(snap.selectedTabs).toEqual(['Bảng chi tiết']);
      expect(snap.hasTable).toBe(true);
    }

    cleanup();

    // 2. BrowserRouter commit-by-commit check (React Router v7 transition setSearchParams)
    const originalUrl = window.location.pathname + window.location.search + window.location.hash;
    window.history.replaceState({}, '', '/databases/db-1?view=view-board');
    try {
      let browserRecording = false;
      const browserCommits: Array<{ phase: string; selectedTabs: string[]; hasTable: boolean }> = [];
      const queryClient = makeQueryClient();
      const { container: browserContainer } = render(
        <QueryClientProvider client={queryClient}>
          <BrowserRouter>
            <React.Profiler
              id="db-view-browser"
              onRender={(_id, phase) => {
                if (!browserRecording) return;
                const selectedTabs = Array.from(
                  browserContainer.querySelectorAll('[role="tab"][aria-selected="true"]')
                ).map((el) => el.textContent?.trim() ?? '');
                browserCommits.push({
                  phase,
                  selectedTabs,
                  hasTable: Boolean(browserContainer.querySelector('table'))
                });
              }}
            >
              <Routes>
                <Route path="/databases/:databaseId" element={<DatabasePage />} />
              </Routes>
            </React.Profiler>
          </BrowserRouter>
        </QueryClientProvider>
      );

      await screen.findByRole('heading', { name: 'Profiler Sync DB' });
      expect(screen.getByRole('tab', { name: 'Kanban Board' })).toHaveAttribute('aria-selected', 'true');

      browserRecording = true;
      fireEvent.click(screen.getByRole('tab', { name: 'Bảng chi tiết' }));
      await waitFor(() => {
        expect(screen.getByRole('table')).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: 'Bảng chi tiết' })).toHaveAttribute('aria-selected', 'true');
      });

      expect(browserCommits.length).toBeGreaterThanOrEqual(1);
      for (const snap of browserCommits) {
        expect(snap.selectedTabs).toEqual(['Bảng chi tiết']);
        expect(snap.hasTable).toBe(true);
      }
    } finally {
      window.history.replaceState({}, '', originalUrl || '/');
    }
  });

  it('resets active statusFilter, sortBy, and searchText (q) via applyViewState on new view creation without leaking prior view filters', async () => {
    let currentViews: DatabaseViewDto[] = [
      {
        id: 'view-a',
        databaseId: 'db-create',
        name: 'Filtered Board',
        type: 'board',
        filtersJson: [{ propertyKey: 'status', operator: 'eq', value: 'todo' }],
        sortsJson: [{ propertyKey: 'title', direction: 'asc' }],
        visiblePropertyKeys: ['status', 'priority'],
        position: 'a0'
      }
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/v1/databases/db-create/views') && method === 'POST') {
        const body = JSON.parse(String(init?.body));
        const created: DatabaseViewDto = {
          id: 'view-b',
          databaseId: 'db-create',
          name: body.name,
          type: body.type,
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status', 'priority'],
          position: 'a1'
        };
        currentViews = [...currentViews, created];
        return jsonResponse({ view: created }, 201);
      }
      if (url.includes('/api/v1/databases/db-create') && method === 'GET') {
        return jsonResponse({
          database: {
            id: 'db-create',
            spaceId: 'sp-1',
            hostPageId: null,
            name: 'Create View Reset DB',
            icon: 'kanban',
            description: '',
            position: 'a0'
          },
          properties: [],
          views: currentViews,
          items: baseItems,
          total: baseItems.length,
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
      { initialEntries: ['/databases/db-create?view=view-a'] }
    );

    await screen.findByRole('heading', { name: 'Create View Reset DB' });
    await waitFor(() => {
      expect(screen.getByTestId('filter-count-badge')).toHaveTextContent('1');
      expect(screen.getByTestId('sort-count-badge')).toHaveTextContent('1');
    });

    // Also type quick-search query (q) before creating new view
    fireEvent.click(screen.getByTestId('toolbar-search-toggle'));
    const quickSearch = screen.getByLabelText('Lọc task theo từ khóa') as HTMLInputElement;
    fireEvent.change(quickSearch, { target: { value: 'First' } });
    expect(quickSearch.value).toBe('First');

    // Create a fresh table view -> must reset filters, sorts, and q cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Tạo view' }));
    const dialog = screen.getByRole('dialog', { name: 'Tạo chế độ xem mới' });
    fireEvent.change(within(dialog).getByPlaceholderText('Ví dụ: Sprint hiện tại'), {
      target: { value: 'Clean Table' }
    });
    fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'table' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tạo chế độ xem' }));

    await screen.findByRole('tab', { name: 'Clean Table' });
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'Clean Table' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('table')).toBeInTheDocument();
      expect(screen.queryByTestId('filter-count-badge')).not.toBeInTheDocument();
      expect(screen.queryByTestId('sort-count-badge')).not.toBeInTheDocument();
      expect((screen.getByLabelText('Lọc task theo từ khóa') as HTMLInputElement).value).toBe('');
    });
  });

  it('Probe 3C: deleting pending view on Commit 1 before BrowserRouter ?view= settles updates ?view= cleanly without stranding deleted viewId', async () => {
    const originalUrl = window.location.pathname + window.location.search + window.location.hash;

    const runProbe3C = async (initialUrl: string, initialViews: DatabaseViewDto[]) => {
      let currentViews = [...initialViews];
      let deleteCalls = 0;
      const dbId = initialViews[0]!.databaseId;

      vi.restoreAllMocks();
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.includes(`/api/v1/databases/${dbId}/views/view-b`) && method === 'DELETE') {
          deleteCalls += 1;
          currentViews = currentViews.filter((v) => v.id !== 'view-b');
          return jsonResponse({ ok: true, id: 'view-b' });
        }
        if (url.includes(`/api/v1/databases/${dbId}`) && method === 'GET') {
          return jsonResponse({
            database: {
              id: dbId,
              spaceId: 'sp-1',
              hostPageId: null,
              name: 'Probe 3C DB',
              icon: 'kanban',
              description: '',
              position: 'a0'
            },
            properties: [],
            views: currentViews,
            items: baseItems,
            total: baseItems.length,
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

      window.history.replaceState({}, '', initialUrl);
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);
      const queryClient = makeQueryClient();

      let latestRouterViewParam: string | null = null;
      let triggeredDeleteOnCommit1 = false;
      let confirmedDeleteOnDialog = false;
      let deleteObservedRouterViewParam: string | null = null;
      const postDeleteSnapshots: Array<{ selectedTabs: string[]; hasTable: boolean }> = [];

      function SearchParamSpy() {
        const [sp] = useSearchParams();
        latestRouterViewParam = sp.get('view');
        return null;
      }

      try {
        await act(async () => {
          root.render(
            <QueryClientProvider client={queryClient}>
              <BrowserRouter>
                <SearchParamSpy />
                <React.Profiler
                  id={`probe-3c-${dbId}`}
                  onRender={() => {
                    const selectedTabs = Array.from(
                      container.querySelectorAll('[role="tab"][aria-selected="true"]')
                    ).map((el) => el.textContent?.trim() ?? '');
                    const hasTable = Boolean(container.querySelector('table'));

                    if (!triggeredDeleteOnCommit1 && selectedTabs.includes('Table B')) {
                      triggeredDeleteOnCommit1 = true;
                      deleteObservedRouterViewParam = latestRouterViewParam;
                      const activeTab = container.querySelector<HTMLButtonElement>(
                        '[role="tab"][aria-selected="true"]'
                      );
                      queueMicrotask(() => {
                        activeTab?.click();
                      });
                    } else if (triggeredDeleteOnCommit1 && !confirmedDeleteOnDialog) {
                      const settingsPopover = document.body.querySelector(
                        '[data-testid="view-settings-popover"]'
                      );
                      const confirmDialog = container.querySelector(
                        '[role="dialog"][aria-label="Xác nhận xóa chế độ xem"]'
                      );
                      if (confirmDialog) {
                        confirmedDeleteOnDialog = true;
                        const confirmBtn = Array.from(confirmDialog.querySelectorAll('button')).find(
                          (b) => b.textContent?.trim() === 'Xác nhận xóa'
                        );
                        queueMicrotask(() => {
                          confirmBtn?.click();
                        });
                      } else if (settingsPopover) {
                        const deleteBtn = Array.from(settingsPopover.querySelectorAll('button')).find(
                          (b) => b.textContent?.trim() === 'Xóa chế độ xem'
                        );
                        queueMicrotask(() => {
                          deleteBtn?.click();
                        });
                      }
                    } else if (
                      deleteCalls > 0 &&
                      !container.querySelector('[role="dialog"][aria-label="Xác nhận xóa chế độ xem"]')
                    ) {
                      postDeleteSnapshots.push({ selectedTabs, hasTable });
                    }
                  }}
                >
                  <Routes>
                    <Route path="/databases/:databaseId" element={<DatabasePage />} />
                  </Routes>
                </React.Profiler>
              </BrowserRouter>
            </QueryClientProvider>
          );
        });

        await waitFor(() => {
          expect(container.querySelector('h1')?.textContent).toBe('Probe 3C DB');
        });

        const tableTab = Array.from(container.querySelectorAll('[role="tab"]')).find(
          (el) => el.textContent?.trim() === 'Table B'
        ) as HTMLButtonElement | undefined;
        expect(tableTab).toBeDefined();
        await act(async () => {
          tableTab!.click();
          for (let i = 0; i < 6; i += 1) {
            await Promise.resolve();
          }
        });

        await waitFor(() => {
          expect(deleteCalls).toBe(1);
          expect(window.location.search).toBe('?view=view-a');
          expect(latestRouterViewParam).toBe('view-a');
        });

        expect(triggeredDeleteOnCommit1).toBe(true);
        expect(confirmedDeleteOnDialog).toBe(true);
        expect(deleteObservedRouterViewParam).not.toBe('view-b');
        expect(window.location.search).not.toBe('?view=view-b');
        expect(latestRouterViewParam).not.toBe('view-b');
        expect(postDeleteSnapshots.length).toBeGreaterThanOrEqual(1);
        for (const snap of postDeleteSnapshots) {
          expect(snap.selectedTabs).toEqual(['Board A']);
          expect(snap.hasTable).toBe(false);
        }
      } finally {
        act(() => {
          root.unmount();
        });
        container.remove();
      }
    };

    try {
      const threeViews: DatabaseViewDto[] = [
        {
          id: 'view-a',
          databaseId: 'db-3c',
          name: 'Board A',
          type: 'board',
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          position: 'a0'
        },
        {
          id: 'view-b',
          databaseId: 'db-3c',
          name: 'Table B',
          type: 'table',
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          position: 'a1'
        },
        {
          id: 'view-c',
          databaseId: 'db-3c',
          name: 'List C',
          type: 'list',
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: ['status'],
          position: 'a2'
        }
      ];
      await runProbe3C('/databases/db-3c?view=view-c', threeViews);

      const twoViews: DatabaseViewDto[] = [
        { ...threeViews[0]!, databaseId: 'db-3c-noparam' },
        { ...threeViews[1]!, databaseId: 'db-3c-noparam' }
      ];
      await runProbe3C('/databases/db-3c-noparam', twoViews);
    } finally {
      window.history.replaceState({}, '', originalUrl || '/');
    }
  });

  it('does not clobber a newer surviving pendingView switch when an earlier view deletion completes', async () => {
    let currentViews: DatabaseViewDto[] = [
      {
        id: 'view-a',
        databaseId: 'db-edge',
        name: 'Board A',
        type: 'board',
        filtersJson: [],
        sortsJson: [],
        visiblePropertyKeys: ['status'],
        position: 'a0'
      },
      {
        id: 'view-b',
        databaseId: 'db-edge',
        name: 'Table B',
        type: 'table',
        filtersJson: [],
        sortsJson: [],
        visiblePropertyKeys: ['status'],
        position: 'a1'
      },
      {
        id: 'view-c',
        databaseId: 'db-edge',
        name: 'List C',
        type: 'list',
        filtersJson: [],
        sortsJson: [],
        visiblePropertyKeys: ['status'],
        position: 'a2'
      }
    ];

    let resolveDelete!: (res: Response) => void;
    const deleteDeferred = new Promise<Response>((resolve) => {
      resolveDelete = resolve;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/v1/databases/db-edge/views/view-a') && method === 'DELETE') {
        currentViews = currentViews.filter((v) => v.id !== 'view-a');
        return deleteDeferred;
      }
      if (url.includes('/api/v1/databases/db-edge') && method === 'GET') {
        return jsonResponse({
          database: {
            id: 'db-edge',
            spaceId: 'sp-1',
            hostPageId: null,
            name: 'Edge Switch DB',
            icon: 'kanban',
            description: '',
            position: 'a0'
          },
          properties: [],
          views: currentViews,
          items: baseItems,
          total: baseItems.length,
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

    let latestSearch = '';
    function LocationSpy() {
      const [sp] = useSearchParams();
      latestSearch = sp.toString();
      return null;
    }

    renderWithProviders(
      <>
        <LocationSpy />
        <Routes>
          <Route path="/databases/:databaseId" element={<DatabasePage />} />
        </Routes>
      </>,
      { initialEntries: ['/databases/db-edge?view=view-a'] }
    );

    await screen.findByRole('heading', { name: 'Edge Switch DB' });
    expect(screen.getByRole('tab', { name: 'Board A' })).toHaveAttribute('aria-selected', 'true');

    // Start deleting view-a (confirm modal -> stays in-flight), then immediately switch to surviving view-c
    fireEvent.click(screen.getByRole('tab', { name: 'Board A' }));
    fireEvent.click(within(screen.getByTestId('view-settings-popover')).getByRole('button', { name: 'Xóa chế độ xem' }));
    const deleteViewDialog = screen.getByRole('dialog', { name: 'Xác nhận xóa chế độ xem' });
    fireEvent.click(within(deleteViewDialog).getByRole('button', { name: 'Xác nhận xóa' }));
    fireEvent.click(screen.getByRole('tab', { name: 'List C' }));
    expect(screen.getByRole('tab', { name: 'List C' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();

    // Complete DELETE /views/view-a -> must keep List C selected and NOT snap to Table B
    await act(async () => {
      resolveDelete(jsonResponse({ ok: true, id: 'view-a' }));
    });

    await waitFor(() => {
      expect(screen.queryByRole('tab', { name: 'Board A' })).not.toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'List C' })).toHaveAttribute('aria-selected', 'true');
      expect(latestSearch).toBe('view=view-c');
    });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});

// ---- Group 5: SidePeekDrawer ----
describe('5. SidePeekDrawer Editor Stability, Flush on Close, 409 Reload & Custom Values', () => {
  const customProp: DatabasePropertyDto = {
    id: 'prop-notes',
    databaseId: 'db-1',
    key: 'notes',
    name: 'Ghi chú phụ',
    type: 'text',
    configJson: {},
    position: 'a5',
    isSystem: false
  };

  function makeItemDetail(overrides?: Partial<DatabaseItemDetailDto>): DatabaseItemDetailDto {
    return {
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
      customValues: { notes: 'Initial note' },
      contentJson: makeDoc('Spec line 1'),
      createdAt: '2026-11-24T08:00:00Z',
      updatedAt: '2026-11-24T08:00:00Z',
      ...overrides
    };
  }

  it('does NOT reset BlockEditor when title patch bumps pageRowVersion, flushes pending title on close, and supports 409 reload + customValues', async () => {
    let currentDetail = makeItemDetail();
    let patchItemCount = 0;

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'GET') {
        return jsonResponse({ item: currentDetail });
      }
      if (url.includes('/api/v1/pages/pg-it-1/comments')) {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        patchItemCount += 1;
        const body = JSON.parse(String(init?.body));
        if (body.statusKey === 'done' && patchItemCount >= 2) {
          currentDetail = makeItemDetail({
            title: 'Remote Server Title',
            rowVersion: 5,
            pageRowVersion: 5,
            contentJson: makeDoc('Remote Server Body')
          });
          return problemResponse(409, 'Task đã thay đổi phiên bản.', 'VERSION_CONFLICT', {
            currentRowVersion: 5
          });
        }
        currentDetail = {
          ...currentDetail,
          ...body,
          customValues: { ...currentDetail.customValues, ...(body.customValues ?? {}) },
          rowVersion: currentDetail.rowVersion + 1,
          pageRowVersion: body.title ? currentDetail.pageRowVersion + 1 : currentDetail.pageRowVersion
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
        properties={[customProp]}
        canWrite={true}
        onClose={onClose}
      />
    );

    const titleInput = (await screen.findByLabelText('Tiêu đề Task')) as HTMLInputElement;
    expect(screen.getByText('Spec line 1')).toBeInTheDocument();

    // Edit custom property
    const customInput = screen.getByLabelText('Ghi chú phụ') as HTMLInputElement;
    fireEvent.change(customInput, { target: { value: 'Updated custom note' } });
    fireEvent.blur(customInput);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/databases/db-1/items/it-1'),
        expect.objectContaining({
          method: 'PATCH',
          body: expect.stringContaining('"notes":"Updated custom note"')
        })
      );
    });

    // Trigger 409 conflict via status change -> click "Tải bản mới nhất"
    fireEvent.click(screen.getByLabelText('Trạng thái'));
    fireEvent.click(screen.getByRole('option', { name: 'Done' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Task đã thay đổi phiên bản.');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Tải bản mới nhất' }));
    await waitFor(() => {
      expect((screen.getByLabelText('Tiêu đề Task') as HTMLInputElement).value).toBe('Remote Server Title');
      expect(screen.getByText('Remote Server Body')).toBeInTheDocument();
    });

    // Type new title without waiting 500ms, then close immediately -> must flush title patch
    fireEvent.change(titleInput, { target: { value: 'Flushed SidePeek Title' } });
    fireEvent.click(screen.getByLabelText('Đóng bảng chi tiết'));
    expect(onClose).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      const flushCall = fetchMock.mock.calls.find(
        ([u, i]) =>
          String(u).endsWith('/api/v1/databases/db-1/items/it-1') &&
          i?.method === 'PATCH' &&
          String(i?.body).includes('Flushed SidePeek Title')
      );
      expect(flushCall).toBeDefined();
    });
  });

  it('preserves unsaved BlockEditor body across title pageRowVersion bump, preserves unblurred customDrafts across refetch, isolates Escape, and avoids premature flush on parent re-render', async () => {
    let currentDetail = makeItemDetail({
      customValues: { notes: 'Initial note' }
    });
    const commentItem: CommentDto = {
      id: 'c-sp-1',
      pageId: 'pg-it-1',
      parentCommentId: null,
      body: 'SidePeek comment',
      isResolved: false,
      createdAt: '2026-11-24T08:00:00Z',
      updatedAt: '2026-11-24T08:00:00Z',
      author: { id: ADMIN_SESSION.user.id, displayName: 'Quang Thanh', email: 'admin@teamdesk.local' }
    };

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'GET') {
        return jsonResponse({ item: currentDetail });
      }
      if (url.includes('/api/v1/pages/pg-it-1/comments')) {
        return jsonResponse({ items: [commentItem], total: 1, hasMore: false });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body));
        currentDetail = {
          ...currentDetail,
          ...body,
          customValues: { ...currentDetail.customValues, ...(body.customValues ?? {}) },
          rowVersion: currentDetail.rowVersion + 1,
          pageRowVersion: body.title ? currentDetail.pageRowVersion + 1 : currentDetail.pageRowVersion
        };
        return jsonResponse({ item: currentDetail });
      }
      if (url.endsWith('/api/v1/pages/pg-it-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body));
        currentDetail = {
          ...currentDetail,
          contentJson: body.contentJson ?? currentDetail.contentJson,
          pageRowVersion: currentDetail.pageRowVersion + 1
        };
        return jsonResponse({
          page: {
            id: 'pg-it-1',
            workspaceId: ADMIN_SESSION.workspace.id,
            spaceId: 'sp-1',
            parentPageId: null,
            title: currentDetail.title,
            icon: null,
            position: 'a0',
            contentJson: currentDetail.contentJson,
            plainText: 'Updated',
            isLocked: false,
            rowVersion: currentDetail.pageRowVersion,
            deletedAt: null,
            createdAt: '2026-11-24T08:00:00Z',
            updatedAt: '2026-11-24T08:00:00Z'
          }
        });
      }
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    const onClose1 = vi.fn();
    const onClose2 = vi.fn();

    const { container, rerender } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <SidePeekDrawer
            databaseId="db-1"
            itemId="it-1"
            statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
            priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
            members={MEMBERS}
            properties={[customProp]}
            canWrite={true}
            onClose={onClose1}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );

    const titleInput = (await screen.findByLabelText('Tiêu đề Task')) as HTMLInputElement;
    const pm = container.querySelector('.ProseMirror') as HTMLElement;
    expect(pm.textContent).toContain('Spec line 1');

    // 1. Escape inside Slash Menu, Link Popover, and Comment Edit must NOT close SidePeekDrawer
    await act(async () => {
      pm.focus();
      const p = pm.querySelector('p')!;
      p.textContent = '/';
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
    fireEvent.keyDown(pm, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Slash Command Menu' })).not.toBeInTheDocument();
    expect(onClose1).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Hiện thanh định dạng' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chèn liên kết' }));
    const linkInput = screen.getByPlaceholderText('https://...');
    fireEvent.keyDown(linkInput, { key: 'Escape' });
    expect(screen.queryByPlaceholderText('https://...')).not.toBeInTheDocument();
    expect(onClose1).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Sửa' }));
    const commentEditBox = screen.getByLabelText('Chỉnh sửa bình luận');
    fireEvent.keyDown(commentEditBox, { key: 'Escape' });
    expect(screen.queryByLabelText('Chỉnh sửa bình luận')).not.toBeInTheDocument();
    expect(onClose1).not.toHaveBeenCalled();

    // 2. Edit BlockEditor body (via Heading 3 toolbar action) so body is dirty, then change title and trigger parent re-render with new onClose ref
    fireEvent.click(screen.getByRole('button', { name: 'Heading 3' }));
    await waitFor(() => {
      expect(container.querySelector('.ProseMirror h3')).toBeInTheDocument();
    });

    fireEvent.change(titleInput, { target: { value: 'Title Bump v2' } });
    // Re-render parent immediately with new onClose reference -> must NOT prematurely flush debounced edits
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <SidePeekDrawer
            databaseId="db-1"
            itemId="it-1"
            statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
            priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
            members={MEMBERS}
            properties={[customProp]}
            canWrite={true}
            onClose={onClose2}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(
      fetchMock.mock.calls.filter(
        ([u, i]) => String(u).endsWith('/api/v1/databases/db-1/items/it-1') && i?.method === 'PATCH'
      )
    ).toHaveLength(0);

    // Wait for debounce to save title + body; body h3 in BlockEditor must stay intact across pageRowVersion bump & refetch
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([u, i]) =>
            String(u).endsWith('/api/v1/databases/db-1/items/it-1') &&
            i?.method === 'PATCH' &&
            String(i?.body).includes('Title Bump v2')
        )
      ).toBe(true);
    });
    await waitFor(() => {
      expect(container.querySelector('.ProseMirror h3')).toBeInTheDocument();
    });

    // 3. Unblurred customDrafts survives background ['database-item'] refetch and flushes on Escape
    const customInput = screen.getByLabelText('Ghi chú phụ') as HTMLInputElement;
    fireEvent.change(customInput, { target: { value: 'Unsaved custom note' } });

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['database-item', 'db-1', 'it-1'] });
    });
    expect(customInput.value).toBe('Unsaved custom note');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose2).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/databases/db-1/items/it-1'),
        expect.objectContaining({
          method: 'PATCH',
          body: expect.stringContaining('"notes":"Unsaved custom note"')
        })
      );
    });
  });

  it('cancels and gates itemQuery during deleteMutation so invalidation never triggers post-delete GET 404 refetch', async () => {
    const detail = makeItemDetail();
    let getItemCount = 0;
    let deleteCalls = 0;
    let resolveDelete!: (res: Response) => void;
    const deleteDeferred = new Promise<Response>((resolve) => {
      resolveDelete = resolve;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'GET') {
        getItemCount += 1;
        return jsonResponse({ item: detail });
      }
      if (url.includes('/api/v1/pages/pg-it-1/comments')) {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'DELETE') {
        deleteCalls += 1;
        return deleteDeferred;
      }
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const removeSpy = vi.spyOn(queryClient, 'removeQueries');
    const onClose = vi.fn();

    renderWithProviders(
      <SidePeekDrawer
        databaseId="db-1"
        itemId="it-1"
        statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
        priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
        members={MEMBERS}
        properties={[customProp]}
        canWrite={true}
        onClose={onClose}
      />,
      { queryClient }
    );

    await screen.findByLabelText('Tiêu đề Task');
    expect(getItemCount).toBe(1);

    // Cancel path: clicking "Xóa task vào thùng rác" opens modal; "Hủy" aborts without DELETE
    fireEvent.click(screen.getByLabelText('Xóa task vào thùng rác'));
    const deleteTaskDialog = screen.getByRole('dialog', { name: 'Xác nhận xóa công việc' });
    expect(deleteTaskDialog).toHaveTextContent('Task Alpha');
    fireEvent.click(within(deleteTaskDialog).getByRole('button', { name: 'Hủy' }));
    expect(screen.queryByRole('dialog', { name: 'Xác nhận xóa công việc' })).not.toBeInTheDocument();
    expect(deleteCalls).toBe(0);
    expect(onClose).not.toHaveBeenCalled();

    // Confirm path: clicking "Xác nhận xóa" invokes DELETE and gates itemQuery
    fireEvent.click(screen.getByLabelText('Xóa task vào thùng rác'));
    const deleteTaskDialog2 = screen.getByRole('dialog', { name: 'Xác nhận xóa công việc' });
    fireEvent.click(within(deleteTaskDialog2).getByRole('button', { name: 'Xác nhận xóa' }));
    await waitFor(() => {
      expect(deleteCalls).toBe(1);
    });

    // Simulate WS item:deleted or background invalidation while DELETE is in-flight
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['database-item', 'db-1', 'it-1'] });
    });
    expect(getItemCount).toBe(1);

    await act(async () => {
      resolveDelete(jsonResponse({ ok: true, id: 'it-1' }));
    });

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(removeSpy).toHaveBeenCalledWith({ queryKey: ['database-item', 'db-1', 'it-1'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['database', 'db-1'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['space-tree'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['trash'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['search'] });
    expect(getItemCount).toBe(1);
  });

  it('resets saveState from "Đã lưu" on debounced title/body edits and does not fast-forward dirty rowVersionRef on background refetch', async () => {
    let currentDetail = makeItemDetail({ rowVersion: 1, pageRowVersion: 1 });
    const sentItemPatches: Array<Record<string, unknown>> = [];
    const sentPagePatches: Array<Record<string, unknown>> = [];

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
        sentItemPatches.push(body);
        currentDetail = {
          ...currentDetail,
          ...(typeof body.title === 'string' ? { title: body.title } : {}),
          ...(typeof body.statusKey === 'string' ? { statusKey: body.statusKey } : {}),
          rowVersion: (body.rowVersion as number) + 1,
          pageRowVersion: body.title !== undefined ? currentDetail.pageRowVersion + 1 : currentDetail.pageRowVersion
        };
        return jsonResponse({ item: currentDetail });
      }
      if (url.endsWith('/api/v1/pages/pg-it-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sentPagePatches.push(body);
        currentDetail = {
          ...currentDetail,
          pageRowVersion: (body.rowVersion as number) + 1
        };
        return jsonResponse({
          page: {
            id: 'pg-it-1',
            workspaceId: ADMIN_SESSION.workspace.id,
            spaceId: 'sp-1',
            parentPageId: null,
            title: currentDetail.title,
            icon: null,
            position: 'a0',
            contentJson: currentDetail.contentJson,
            plainText: 'Updated',
            isLocked: false,
            rowVersion: currentDetail.pageRowVersion,
            deletedAt: null,
            createdAt: '2026-11-24T08:00:00Z',
            updatedAt: '2026-11-24T08:00:00Z'
          }
        });
      }
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();

    renderWithProviders(
      <SidePeekDrawer
        databaseId="db-1"
        itemId="it-1"
        statusOptions={[
          { key: 'todo', label: 'Todo', color: 'blue' },
          { key: 'in_progress', label: 'In Progress', color: 'amber' }
        ]}
        priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
        members={MEMBERS}
        properties={[customProp]}
        canWrite={true}
        onClose={vi.fn()}
      />,
      { queryClient }
    );

    const titleInput = (await screen.findByLabelText('Tiêu đề Task')) as HTMLInputElement;

    // Property patch sets "Đã lưu"
    fireEvent.click(screen.getByLabelText('Trạng thái'));
    fireEvent.click(screen.getByRole('option', { name: 'In Progress' }));
    await screen.findByText('Đã lưu');

    // Editing title immediately clears "Đã lưu" while debounce is pending
    fireEvent.change(titleInput, { target: { value: 'Dirty Title Pending' } });
    expect(screen.queryByText('Đã lưu')).not.toBeInTheDocument();

    // Background refetch returning higher rowVersion/pageRowVersion must NOT fast-forward dirty refs
    currentDetail = { ...currentDetail, rowVersion: 9, pageRowVersion: 9 };
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['database-item', 'db-1', 'it-1'] });
    });

    // Wait for 500ms title debounce to fire -> must send rowVersion: 2 (not 9!)
    await waitFor(() => {
      expect(sentItemPatches.some((p) => p.title === 'Dirty Title Pending')).toBe(true);
    });
    const titlePatch = sentItemPatches.find((p) => p.title === 'Dirty Title Pending');
    expect(titlePatch?.rowVersion).toBe(2);

    await screen.findByText('Đã lưu');

    // Editing BlockEditor body immediately clears "Đã lưu" while 600ms debounce is pending
    fireEvent.click(screen.getByRole('button', { name: 'Hiện thanh định dạng' }));
    fireEvent.click(screen.getByRole('button', { name: 'Heading 3' }));
    await waitFor(() => {
      expect(screen.queryByText('Đã lưu')).not.toBeInTheDocument();
    });

    await waitFor(() => {
      expect(sentPagePatches.length).toBeGreaterThanOrEqual(1);
    });
    await screen.findByText('Đã lưu');
  });

  it('[3D-1] emits zero unhandledRejection when debounced title PATCH fails with 409', async () => {
    const detail = makeItemDetail({ rowVersion: 1, pageRowVersion: 1 });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'GET') {
        return jsonResponse({ item: detail });
      }
      if (url.includes('/api/v1/pages/pg-it-1/comments')) {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        return problemResponse(409, 'Title conflict', 'VERSION_CONFLICT');
      }
      return jsonResponse({});
    });

    try {
      renderWithProviders(
        <SidePeekDrawer
          databaseId="db-1"
          itemId="it-1"
          statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
          priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
          members={MEMBERS}
          properties={[customProp]}
          canWrite={true}
          onClose={vi.fn()}
        />
      );

      const titleInput = (await screen.findByLabelText('Tiêu đề Task')) as HTMLInputElement;
      fireEvent.change(titleInput, { target: { value: 'Conflict Title' } });

      await screen.findByRole('alert');
      expect(screen.getByRole('button', { name: 'Tải bản mới nhất' })).toBeInTheDocument();
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('[2C] reconciles pageRowVersionRef monotonically with Math.max when saveBody and title PATCH overlap', async () => {
    let currentDetail = makeItemDetail({ rowVersion: 1, pageRowVersion: 1 });
    const sentPageRowVersions: number[] = [];
    let resolveFirstPagePatch!: (res: Response) => void;
    const firstPagePatchDeferred = new Promise<Response>((resolve) => {
      resolveFirstPagePatch = resolve;
    });
    let pagePatchCallCount = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'GET') {
        return jsonResponse({ item: currentDetail });
      }
      if (url.includes('/api/v1/pages/pg-it-1/comments')) {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      if (url.endsWith('/api/v1/pages/pg-it-1') && method === 'PATCH') {
        pagePatchCallCount += 1;
        const body = JSON.parse(String(init?.body)) as { rowVersion: number };
        sentPageRowVersions.push(body.rowVersion);
        if (pagePatchCallCount === 1) {
          return firstPagePatchDeferred;
        }
        if (body.rowVersion !== currentDetail.pageRowVersion) {
          return problemResponse(409, `Expected ${currentDetail.pageRowVersion}, got ${body.rowVersion}`, 'VERSION_CONFLICT');
        }
        currentDetail = { ...currentDetail, pageRowVersion: currentDetail.pageRowVersion + 1 };
        return jsonResponse({
          page: {
            id: 'pg-it-1',
            workspaceId: ADMIN_SESSION.workspace.id,
            spaceId: 'sp-1',
            parentPageId: null,
            title: currentDetail.title,
            icon: null,
            position: 'a0',
            contentJson: currentDetail.contentJson,
            plainText: 'Updated',
            isLocked: false,
            rowVersion: currentDetail.pageRowVersion,
            deletedAt: null,
            createdAt: '2026-11-24T08:00:00Z',
            updatedAt: '2026-11-24T08:00:00Z'
          }
        });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as { title?: string; rowVersion: number };
        currentDetail = {
          ...currentDetail,
          ...(body.title ? { title: body.title } : {}),
          rowVersion: body.rowVersion + 1,
          // Simulate server already bumped to 2 by first in-flight saveBody, then title bumps to 3
          pageRowVersion: 3
        };
        return jsonResponse({ item: currentDetail });
      }
      return jsonResponse({});
    });

    renderWithProviders(
      <SidePeekDrawer
        databaseId="db-1"
        itemId="it-1"
        statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
        priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
        members={MEMBERS}
        properties={[customProp]}
        canWrite={true}
        onClose={vi.fn()}
      />
    );

    const titleInput = (await screen.findByLabelText('Tiêu đề Task')) as HTMLInputElement;

    // 1. Trigger body edit and wait 600ms so saveBody is in-flight (server bumps 1 -> 2)
    fireEvent.click(screen.getByRole('button', { name: 'Hiện thanh định dạng' }));
    fireEvent.click(screen.getByRole('button', { name: 'Heading 3' }));
    await waitFor(() => {
      expect(sentPageRowVersions).toEqual([1]);
    });

    // 2. While saveBody is in-flight, edit title -> resolves immediately with pageRowVersion: 3
    fireEvent.change(titleInput, { target: { value: 'Concurrent Title' } });
    await waitFor(() => {
      expect(currentDetail.title).toBe('Concurrent Title');
    });

    // 3. Resolve delayed first saveBody with stale page.rowVersion: 2
    await act(async () => {
      resolveFirstPagePatch(
        jsonResponse({
          page: {
            id: 'pg-it-1',
            workspaceId: ADMIN_SESSION.workspace.id,
            spaceId: 'sp-1',
            parentPageId: null,
            title: currentDetail.title,
            icon: null,
            position: 'a0',
            contentJson: currentDetail.contentJson,
            plainText: 'Updated',
            isLocked: false,
            rowVersion: 2,
            deletedAt: null,
            createdAt: '2026-11-24T08:00:00Z',
            updatedAt: '2026-11-24T08:00:00Z'
          }
        })
      );
    });

    // 4. Subsequent body edit must send rowVersion: 3 (not 2!) and succeed without 409
    fireEvent.click(screen.getByRole('button', { name: 'Heading 2' }));
    await waitFor(() => {
      expect(sentPageRowVersions).toEqual([1, 3]);
    });
    await screen.findByText('Đã lưu');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('[3D-2] blocks background itemQuery refetch from fast-forwarding itemRowVersionRef while debounced title PATCH is in flight', async () => {
    let currentDetail = makeItemDetail({ rowVersion: 1, pageRowVersion: 1 });
    const sentRowVersions: number[] = [];
    let resolveTitlePatch!: (res: Response) => void;
    const titlePatchDeferred = new Promise<Response>((resolve) => {
      resolveTitlePatch = resolve;
    });
    let patchCount = 0;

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
        patchCount += 1;
        const body = JSON.parse(String(init?.body)) as { rowVersion: number };
        sentRowVersions.push(body.rowVersion);
        if (patchCount === 1) {
          return titlePatchDeferred;
        }
        currentDetail = { ...currentDetail, rowVersion: body.rowVersion + 1 };
        return jsonResponse({ item: currentDetail });
      }
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    renderWithProviders(
      <SidePeekDrawer
        databaseId="db-1"
        itemId="it-1"
        statusOptions={[
          { key: 'todo', label: 'Todo', color: 'blue' },
          { key: 'in_progress', label: 'In Progress', color: 'amber' }
        ]}
        priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
        members={MEMBERS}
        properties={[customProp]}
        canWrite={true}
        onClose={vi.fn()}
      />,
      { queryClient }
    );

    const titleInput = (await screen.findByLabelText('Tiêu đề Task')) as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: 'In-flight Title' } });

    // Wait for 500ms debounce to fire so PATCH #1 is in-flight
    await waitFor(() => {
      expect(sentRowVersions).toEqual([1]);
    });

    // Background refetch returning rowVersion: 9 settles while PATCH #1 is still in-flight
    currentDetail = { ...currentDetail, rowVersion: 9 };
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['database-item', 'db-1', 'it-1'] });
    });

    // Resolve PATCH #1 with rowVersion: 2
    await act(async () => {
      currentDetail = { ...currentDetail, rowVersion: 2 };
      resolveTitlePatch(jsonResponse({ item: currentDetail }));
    });

    // Next property patch must use rowVersion: 2 (from PATCH #1), NOT 9 from background refetch
    fireEvent.click(screen.getByLabelText('Trạng thái'));
    fireEvent.click(screen.getByRole('option', { name: 'In Progress' }));
    await waitFor(() => {
      expect(sentRowVersions).toEqual([1, 2]);
    });
  });

  it('[3E] blocks background itemQuery refetch from fast-forwarding itemRowVersionRef while custom field is dirty before blur', async () => {
    let currentDetail = makeItemDetail({ rowVersion: 1, pageRowVersion: 1 });
    const sentRowVersions: number[] = [];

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
        const body = JSON.parse(String(init?.body)) as { rowVersion: number };
        sentRowVersions.push(body.rowVersion);
        currentDetail = { ...currentDetail, rowVersion: body.rowVersion + 1 };
        return jsonResponse({ item: currentDetail });
      }
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    renderWithProviders(
      <SidePeekDrawer
        databaseId="db-1"
        itemId="it-1"
        statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
        priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
        members={MEMBERS}
        properties={[customProp]}
        canWrite={true}
        onClose={vi.fn()}
      />,
      { queryClient }
    );

    const customInput = (await screen.findByLabelText('Ghi chú phụ')) as HTMLInputElement;
    fireEvent.change(customInput, { target: { value: 'Dirty unblurred custom text' } });

    // Background refetch returning rowVersion: 9 settles before blur
    currentDetail = { ...currentDetail, rowVersion: 9 };
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['database-item', 'db-1', 'it-1'] });
    });

    // Blur sends PATCH -> must still send rowVersion: 1 (not 9!)
    fireEvent.blur(customInput);
    await waitFor(() => {
      expect(sentRowVersions).toEqual([1]);
    });
  });
});

// ---- Group 6: M6-T4 Responsive Parity, Kanban Collision & Fixed Slash Menu Regressions ----
describe('6. M6-T4 Kanban Collision, Fixed Slash Menu & Mobile Layout Regressions', () => {
  it('routes Kanban drops via pointerWithin-first collision detection into target column even when dragged rect overlaps adjacent card', () => {
    const itemStatusMap = new Map<string, string>([
      ['t1-in-progress', 'in_progress'],
      ['t2-backlog', 'backlog']
    ]);
    const detect = createKanbanCollisionDetection(itemStatusMap);

    const makeContainer = (id: string) => ({ id }) as never;
    const droppableRects = new Map([
      ['col:backlog', { top: 0, left: 0, bottom: 500, right: 288, width: 288, height: 500 }],
      ['col:in_progress', { top: 0, left: 304, bottom: 500, right: 592, width: 288, height: 500 }],
      ['col:review', { top: 0, left: 608, bottom: 500, right: 896, width: 288, height: 500 }],
      ['t1-in-progress', { top: 48, left: 314, bottom: 132, right: 582, width: 268, height: 84 }]
    ]);
    const droppableContainers = [
      makeContainer('col:backlog'),
      makeContainer('col:in_progress'),
      makeContainer('t1-in-progress'),
      makeContainer('col:review')
    ];

    // Simulate top-right grip drag: card collisionRect overlaps t1-in-progress while pointer is inside empty col:review
    const reviewDrop = detect({
      active: makeContainer('t2-backlog'),
      collisionRect: { top: 48, left: 480, bottom: 132, right: 748, width: 268, height: 84 },
      droppableRects,
      droppableContainers,
      pointerCoordinates: { x: 752, y: 120 }
    });
    expect(reviewDrop.map((c) => c.id)).toEqual(['col:review']);

    // When pointer is directly over t1-in-progress inside col:in_progress, card collision wins within that column
    const inProgressCardDrop = detect({
      active: makeContainer('t2-backlog'),
      collisionRect: { top: 48, left: 314, bottom: 132, right: 582, width: 268, height: 84 },
      droppableRects,
      droppableContainers,
      pointerCoordinates: { x: 450, y: 90 }
    });
    expect(inProgressCardDrop.map((c) => c.id)).toEqual(['t1-in-progress']);

    // Keyboard drag (pointerCoordinates === null) falls back cleanly to closestCorners
    const keyboardDrop = detect({
      active: makeContainer('t2-backlog'),
      collisionRect: { top: 48, left: 618, bottom: 132, right: 886, width: 268, height: 84 },
      droppableRects,
      droppableContainers,
      pointerCoordinates: null
    });
    expect(keyboardDrop.length).toBeGreaterThan(0);

    // Also verify touch-none and min-w-0 break-words on rendered KanbanBoard
    render(
      <KanbanBoard
        items={[
          {
            id: 't1-in-progress',
            databaseId: 'db-1',
            pageId: 'pg-1',
            title: 'LongUnbrokenKanbanCardTitleWithoutSpaces',
            icon: null,
            isLocked: false,
            pageRowVersion: 1,
            statusKey: 'in_progress',
            priorityKey: 'high',
            assigneeId: null,
            assignee: null,
            dueDate: null,
            position: 'a0',
            rowVersion: 1,
            openCommentCount: 0,
            customValues: {},
            createdAt: '2026-11-24T08:00:00Z',
            updatedAt: '2026-11-24T08:00:00Z'
          }
        ]}
        statusOptions={[{ key: 'in_progress', label: 'In Progress', color: 'amber' }]}
        priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
        canWrite={true}
        onSelectItem={vi.fn()}
        onQuickCreate={vi.fn().mockResolvedValue(undefined)}
        onMoveItem={vi.fn()}
      />
    );
    const dragHandle = screen.getByLabelText('Kéo thẻ LongUnbrokenKanbanCardTitleWithoutSpaces');
    expect(dragHandle.className).toContain('touch-none');
    const cardBtn = screen.getByRole('button', { name: 'LongUnbrokenKanbanCardTitleWithoutSpaces' });
    expect(cardBtn.className).toContain('min-w-0');
    expect(cardBtn.className).toContain('break-words');
  });

  it('renders BlockEditor Slash Menu with position: fixed, viewport maxHeight clamp, and live scroll repositioning', async () => {
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 420 });

    const { container } = render(
      <div data-testid="scroll-parent" className="h-48 overflow-y-auto">
        <BlockEditor documentId="doc-fixed-slash" initialContent={makeDoc('')} />
      </div>
    );

    const pm = await waitFor(() => {
      const el = container.querySelector('.ProseMirror');
      expect(el).toBeInTheDocument();
      return el as HTMLElement;
    });

    await act(async () => {
      pm.focus();
      const p = pm.querySelector('p')!;
      p.textContent = '/';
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

    const menu = await screen.findByRole('listbox', { name: 'Slash Command Menu' });
    expect(menu.className).toContain('fixed');
    expect(parseInt(menu.style.maxHeight || '999', 10)).toBeLessThanOrEqual(420 - 16);
    const initialTop = menu.style.top;

    // Simulate scroll changing Range rect coordinates and verify scroll listener repositions fixed menu
    const origGetClientRects = Range.prototype.getClientRects;
    Range.prototype.getClientRects = () =>
      ({
        length: 1,
        0: { x: 20, y: 180, top: 180, left: 20, bottom: 200, right: 120, width: 100, height: 20 },
        item: () => null,
        [Symbol.iterator]: function* () {}
      }) as unknown as DOMRectList;

    try {
      fireEvent.scroll(screen.getByTestId('scroll-parent'));
      await waitFor(() => {
        expect(menu.style.top).not.toBe(initialTop);
      });
    } finally {
      Range.prototype.getClientRects = origGetClientRects;
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight });
    }
  });

  it('applies flex-wrap/min-w-0/shrink-0 on SidePeekDrawer mobile header and min-w-0 on PageEditorPage grid links', async () => {
    const itemDetail: DatabaseItemDetailDto = {
      id: 'it-resp',
      databaseId: 'db-1',
      pageId: 'pg-it-resp',
      title: 'Responsive Task',
      icon: null,
      isLocked: true,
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
      contentJson: makeDoc('Body'),
      createdAt: '2026-11-24T08:00:00Z',
      updatedAt: '2026-11-24T08:00:00Z'
    };
    const pageDetail: PageDetailDto = {
      page: {
        id: 'pg-host',
        workspaceId: ADMIN_SESSION.workspace.id,
        spaceId: 'sp-1',
        parentPageId: null,
        title: 'Host Page',
        icon: 'file-text',
        position: 'a0',
        contentJson: makeDoc('Host body'),
        plainText: 'Host body',
        isLocked: false,
        rowVersion: 1,
        deletedAt: null,
        createdAt: '2026-11-24T08:00:00Z',
        updatedAt: '2026-11-24T08:00:00Z'
      },
      breadcrumbs: [],
      children: [{ id: 'pg-child-long', title: 'VeryLongSubpageTitleWithoutSpacesForMobileGridCheck', icon: 'file-text', position: 'a0' }],
      hostedDatabases: [
        {
          id: 'db-hosted-long',
          spaceId: 'sp-1',
          hostPageId: 'pg-host',
          name: 'VeryLongDatabaseTitleWithoutSpacesForMobileGridCheck',
          icon: 'kanban',
          position: 'a0'
        }
      ],
      databaseItem: null
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/databases/db-1/items/it-resp')) {
        return jsonResponse({ item: itemDetail });
      }
      if (url.includes('/comments')) {
        return jsonResponse({ items: [], total: 0, hasMore: false });
      }
      if (url.endsWith('/api/v1/pages/pg-host')) {
        return jsonResponse(pageDetail);
      }
      return jsonResponse({});
    });

    const { unmount } = renderWithProviders(
      <SidePeekDrawer
        databaseId="db-1"
        itemId="it-resp"
        statusOptions={[{ key: 'todo', label: 'Todo', color: 'blue' }]}
        priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
        members={MEMBERS}
        properties={[]}
        canWrite={true}
        onClose={vi.fn()}
      />
    );

    const openFullLink = await screen.findByRole('link', { name: 'Mở toàn trang' });
    expect(openFullLink.className).toContain('shrink-0');
    expect(openFullLink.className).toContain('min-h-[36px]');
    const headerRow = openFullLink.closest('div')?.parentElement;
    expect(headerRow?.className).toContain('flex-wrap');
    expect(screen.getByRole('button', { name: 'Mở khóa' }).className).toContain('shrink-0');
    expect(screen.getByLabelText('Trạng thái').className).toContain('min-w-0');
    expect(screen.getByLabelText('Hạn hoàn thành').className).toContain('min-w-0');
    unmount();

    renderWithProviders(
      <Routes>
        <Route path="/pages/:pageId" element={<PageEditorPage />} />
      </Routes>,
      { initialEntries: ['/pages/pg-host'] }
    );

    const dbLink = await screen.findByRole('link', { name: 'VeryLongDatabaseTitleWithoutSpacesForMobileGridCheck' });
    const childLink = screen.getByRole('link', { name: 'VeryLongSubpageTitleWithoutSpacesForMobileGridCheck' });
    expect(dbLink.className).toContain('min-w-0');
    expect(childLink.className).toContain('min-w-0');
  });
});
