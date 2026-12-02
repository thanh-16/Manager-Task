import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TipTapDoc } from '@teamdesk/shared';
import { BlockEditor, type BlockEditorHandle } from '../src/components/BlockEditor';
import { stopNodeViewChromeEvent } from '../src/components/editor/nodeViewUtils';
import { api, type UploadDto } from '../src/lib/api';
import { useWorkspaceStore } from '../src/store/useWorkspaceStore';

const EMPTY_DOC: TipTapDoc = { type: 'doc', content: [{ type: 'paragraph' }] };

const clipboardWriteMock = vi.fn().mockResolvedValue(undefined);

function setupJsdomProseMirrorMocks() {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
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
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: clipboardWriteMock }
  });
}

async function waitForProseMirror(container: HTMLElement): Promise<HTMLElement> {
  return waitFor(() => {
    const el = container.querySelector('.ProseMirror');
    expect(el).toBeInTheDocument();
    return el as HTMLElement;
  });
}

async function typeSlashQuery(pm: HTMLElement, query: string) {
  await act(async () => {
    pm.focus();
    const p = pm.querySelector('p')!;
    p.textContent = query;
    const sel = window.getSelection();
    if (sel && p.firstChild) {
      const range = document.createRange();
      range.setStart(p.firstChild, query.length);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    fireEvent.input(pm);
    await new Promise((r) => setTimeout(r, 35));
  });
}

describe('M2a F17–F20 — Modular Content Blocks (Toggle, Callout, Table, Image, Lowlight Code)', () => {
  beforeEach(() => {
    setupJsdomProseMirrorMocks();
    clipboardWriteMock.mockReset().mockResolvedValue(undefined);
    useWorkspaceStore.setState({ toasts: [], commandPaletteOpen: false });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  describe('F17 — Toggle Block', () => {
    it('inserts Toggle via /toggle Slash Menu, toggles open/closed with persistence, and supports > input rule', async () => {
      const onChange = vi.fn();
      const editorRef = React.createRef<BlockEditorHandle>();
      const { container } = render(
        <BlockEditor ref={editorRef} documentId="doc-toggle-1" initialContent={EMPTY_DOC} onChange={onChange} />
      );
      const pm = await waitForProseMirror(container);

      await typeSlashQuery(pm, '/toggle');
      const listbox = await screen.findByRole('listbox', { name: 'Slash Command Menu' });
      const firstOption = listbox.querySelector('[role="option"]');
      expect(firstOption?.textContent).toContain('Toggle');

      await act(async () => {
        fireEvent.keyDown(pm, { key: 'Enter' });
        await new Promise((r) => setTimeout(r, 30));
      });

      const toggleEl = pm.querySelector('[data-type="details"]');
      expect(toggleEl).toBeInTheDocument();
      expect(toggleEl?.getAttribute('data-open')).toBe('true');

      const toggleBtn = screen.getByRole('button', { name: 'Thu gọn khối ẩn/hiện' });
      expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');

      await act(async () => {
        fireEvent.click(toggleBtn);
        await new Promise((r) => setTimeout(r, 20));
      });

      expect(toggleEl?.getAttribute('data-open')).toBe('false');
      expect(screen.getByRole('button', { name: 'Mở rộng khối ẩn/hiện' })).toHaveAttribute('aria-expanded', 'false');
      const latestDoc = onChange.mock.calls.at(-1)?.[0] as TipTapDoc;
      expect(latestDoc.content[0]?.type).toBe('details');
      expect(latestDoc.content[0]?.attrs).toEqual({ open: false });

      // Verify `> ` input rule on a fresh paragraph converts to details block
      const ed = editorRef.current?.getEditor();
      expect(ed).not.toBeNull();
      await act(async () => {
        ed!.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '>' }] }] });
        ed!.commands.focus('end');
        // Trigger ProseMirror handleTextInput with trailing space
        const view = ed!.view;
        const handled = view.someProp('handleTextInput', (f) => f(view, 2, 2, ' '));
        expect(handled).toBe(true);
        await new Promise((r) => setTimeout(r, 20));
      });

      expect(ed!.getJSON().content?.[0]?.type).toBe('details');
    });

    it('allows local expand/collapse in readOnly mode without firing onChange', async () => {
      const onChange = vi.fn();
      const doc: TipTapDoc = {
        type: 'doc',
        content: [
          {
            type: 'details',
            attrs: { open: false },
            content: [
              { type: 'detailsSummary', content: [{ type: 'text', text: 'FAQ Question' }] },
              {
                type: 'detailsContent',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'FAQ Answer' }] }]
              }
            ]
          }
        ]
      };

      const { container } = render(
        <BlockEditor documentId="doc-toggle-ro" initialContent={doc} readOnly={true} onChange={onChange} />
      );
      const toggleEl = await waitFor(() => {
        const el = container.querySelector('[data-type="details"]');
        expect(el).toBeInTheDocument();
        return el as HTMLElement;
      });
      expect(toggleEl.getAttribute('data-open')).toBe('false');

      const btn = screen.getByRole('button', { name: 'Mở rộng khối ẩn/hiện' });
      await act(async () => {
        fireEvent.click(btn);
        await new Promise((r) => setTimeout(r, 20));
      });

      expect(toggleEl?.getAttribute('data-open')).toBe('true');
      expect(screen.getByRole('button', { name: 'Thu gọn khối ẩn/hiện' })).toHaveAttribute('aria-expanded', 'true');
      expect(onChange).not.toHaveBeenCalled();
    });
  });

  describe('F17 — Enhanced Callout Block & Legacy Blockquote Compatibility', () => {
    it('ranks Enhanced Callout first on /callout, supports emoji + color tint pickers, stops Escape propagation, and hides controls when readOnly flips live', async () => {
      const onChange = vi.fn();
      const { container, rerender } = render(
        <BlockEditor documentId="doc-callout-1" initialContent={EMPTY_DOC} onChange={onChange} />
      );
      const pm = await waitForProseMirror(container);

      await typeSlashQuery(pm, '/callout');
      const listbox = await screen.findByRole('listbox', { name: 'Slash Command Menu' });
      const options = Array.from(listbox.querySelectorAll('[role="option"]'));
      expect(options[0]?.textContent).toContain('Callout');
      expect(options[0]?.textContent).not.toContain('Callout / Quote');
      expect(options.some((el) => el.textContent?.includes('Callout / Quote'))).toBe(true);

      await act(async () => {
        fireEvent.keyDown(pm, { key: 'Enter' });
        await new Promise((r) => setTimeout(r, 30));
      });

      const calloutEl = pm.querySelector('[data-type="callout"]');
      expect(calloutEl).toBeInTheDocument();
      expect(calloutEl?.getAttribute('data-callout-color')).toBe('default');

      // Change icon via EmojiIconPicker
      const iconBtn = screen.getByRole('button', { name: 'Đổi biểu tượng Callout' });
      await act(async () => {
        fireEvent.click(iconBtn);
      });
      const emojiDialog = await screen.findByRole('dialog', { name: 'Chọn biểu tượng' });
      const rocketBtn = Array.from(emojiDialog.querySelectorAll('button')).find((b) => b.textContent?.includes('🚀'));
      expect(rocketBtn).toBeDefined();
      await act(async () => {
        fireEvent.click(rocketBtn!);
      });
      expect(calloutEl?.getAttribute('data-callout-icon')).toBe('🚀');

      // Open Color Popover and verify Escape stops propagation / prevents default
      const colorBtn = screen.getByRole('button', { name: 'Đổi màu nền Callout' });
      await act(async () => {
        fireEvent.click(colorBtn);
      });
      const colorDialog = await screen.findByRole('dialog', { name: 'Chọn màu nền Callout' });
      const escEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      await act(async () => {
        colorDialog.dispatchEvent(escEvent);
      });
      expect(escEvent.defaultPrevented).toBe(true);
      expect(screen.queryByRole('dialog', { name: 'Chọn màu nền Callout' })).not.toBeInTheDocument();

      // Reopen Color Popover and choose blue tint
      await act(async () => {
        fireEvent.click(colorBtn);
      });
      const blueBtn = await screen.findByRole('button', { name: 'Xanh dương' });
      await act(async () => {
        fireEvent.click(blueBtn);
      });
      expect(calloutEl?.getAttribute('data-callout-color')).toBe('blue');

      const latestDoc = onChange.mock.calls.at(-1)?.[0] as TipTapDoc;
      expect(latestDoc.content[0]?.type).toBe('callout');
      expect(latestDoc.content[0]?.attrs).toEqual({ icon: '🚀', color: 'blue' });

      // Live transition to readOnly={true} immediately hides emoji & color buttons via useEditorEditable
      rerender(<BlockEditor documentId="doc-callout-1" initialContent={EMPTY_DOC} readOnly={true} onChange={onChange} />);
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: 'Đổi biểu tượng Callout' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Đổi màu nền Callout' })).not.toBeInTheDocument();
      });
    });

    it('preserves legacy blockquote[data-callout-variant] rendering and Callout / Quote slash option', async () => {
      const legacyDoc: TipTapDoc = {
        type: 'doc',
        content: [
          {
            type: 'blockquote',
            attrs: { calloutVariant: 'tip' },
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Legacy tip body' }] }]
          }
        ]
      };
      const { container } = render(<BlockEditor documentId="doc-legacy-bq" initialContent={legacyDoc} />);
      expect(container.querySelector('blockquote[data-callout-variant="tip"]')).toBeInTheDocument();
      expect(container.textContent).toContain('Legacy tip body');
    });
  });

  describe('F18 — Simple Table Block', () => {
    it('inserts 3x3 table via /table, wraps in .tableWrapper, and exercises TableControlsBar mutations', async () => {
      const { container } = render(<BlockEditor documentId="doc-table-1" initialContent={EMPTY_DOC} />);
      const pm = await waitForProseMirror(container);

      await typeSlashQuery(pm, '/table');
      const listbox = await screen.findByRole('listbox', { name: 'Slash Command Menu' });
      expect(listbox.querySelector('[role="option"]')?.textContent).toContain('Table');

      await act(async () => {
        fireEvent.keyDown(pm, { key: 'Enter' });
        await new Promise((r) => setTimeout(r, 35));
      });

      expect(pm.querySelector('.tableWrapper')).toBeInTheDocument();
      expect(pm.querySelectorAll('tr')).toHaveLength(3);
      expect(pm.querySelectorAll('th')).toHaveLength(3);
      expect(pm.querySelectorAll('td')).toHaveLength(6);

      const controls = await screen.findByRole('group', { name: 'Điều khiển bảng' });
      expect(controls).toBeInTheDocument();

      // Add row below -> 4 rows
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Thêm hàng dưới' }));
      });
      expect(pm.querySelectorAll('tr')).toHaveLength(4);

      // Delete row -> 3 rows
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Xóa hàng' }));
      });
      expect(pm.querySelectorAll('tr')).toHaveLength(3);

      // Add column right -> 4 columns per row (12 cells total)
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Thêm cột phải' }));
      });
      expect(pm.querySelectorAll('tr')[0]?.children).toHaveLength(4);

      // Delete column -> back to 3 columns
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Xóa cột' }));
      });
      expect(pm.querySelectorAll('tr')[0]?.children).toHaveLength(3);

      // Toggle header row
      const hadHeaders = pm.querySelectorAll('th').length > 0;
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Hàng tiêu đề' }));
      });
      expect(pm.querySelectorAll('th').length > 0).toBe(!hadHeaders);

      // Delete table -> table removed
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Xóa bảng' }));
      });
      expect(pm.querySelector('table')).toBeNull();
    });
  });

  describe('F19 — Image Block', () => {
    it('opens ImageInsertPanel via /image, validates URLs, uploads file via api.uploadImage, resizes, edits caption, and gates readOnly', async () => {
      const uploadSpy = vi.spyOn(api, 'uploadImage').mockResolvedValue({
        upload: {
          id: '11111111-1111-4111-8111-111111111111',
          url: '/api/v1/uploads/11111111-1111-4111-8111-111111111111',
          mimeType: 'image/png',
          sizeBytes: 128,
          filename: 'diagram.png'
        }
      });

      const onChange = vi.fn();
      const { container, rerender } = render(
        <BlockEditor documentId="doc-img-1" initialContent={EMPTY_DOC} onChange={onChange} />
      );
      const pm = await waitForProseMirror(container);

      await typeSlashQuery(pm, '/image');
      await act(async () => {
        fireEvent.keyDown(pm, { key: 'Enter' });
        await new Promise((r) => setTimeout(r, 30));
      });

      const dialog = await screen.findByRole('dialog', { name: 'Chèn hình ảnh' });
      expect(dialog).toBeInTheDocument();
      // Should NOT have polluted doc with empty src image
      expect(pm.querySelector('img')).toBeNull();

      // Reject unsafe URLs (javascript: and data:image/svg+xml)
      const urlInput = screen.getByLabelText('URL hình ảnh');
      fireEvent.change(urlInput, { target: { value: 'javascript:alert(1)' } });
      fireEvent.click(screen.getByRole('button', { name: 'Chèn ảnh' }));
      expect(await screen.findByRole('alert')).toBeInTheDocument();

      fireEvent.change(urlInput, { target: { value: 'data:image/svg+xml,<svg/>' } });
      fireEvent.click(screen.getByRole('button', { name: 'Chèn ảnh' }));
      expect(await screen.findByRole('alert')).toBeInTheDocument();

      // Upload valid PNG file
      const fileInput = screen.getByLabelText('Tải ảnh từ máy') as HTMLInputElement;
      const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'diagram.png', { type: 'image/png' });
      await act(async () => {
        fireEvent.change(fileInput, { target: { files: [pngFile] } });
        await new Promise((r) => setTimeout(r, 30));
      });

      expect(uploadSpy).toHaveBeenCalledTimes(1);
      const imgEl = await waitFor(() => {
        const el = pm.querySelector('img');
        expect(el).toBeInTheDocument();
        return el!;
      });
      expect(imgEl.getAttribute('src')).toBe('/api/v1/uploads/11111111-1111-4111-8111-111111111111');

      // Resize via keyboard ArrowRight & drag handle
      const slider = screen.getByRole('slider', { name: 'Thay đổi kích thước ảnh' });
      await act(async () => {
        fireEvent.keyDown(slider, { key: 'ArrowRight' });
      });
      const afterKeyDoc = onChange.mock.calls.at(-1)?.[0] as TipTapDoc;
      const imgNodeAfterKey = afterKeyDoc.content.find((n) => n.type === 'image');
      expect(Number(imgNodeAfterKey?.attrs?.width)).toBeGreaterThanOrEqual(120);

      // Edit caption & commit on blur
      const captionInput = screen.getByLabelText('Chú thích ảnh');
      fireEvent.change(captionInput, { target: { value: 'Kiến trúc hệ thống' } });
      await act(async () => {
        fireEvent.blur(captionInput);
      });
      const afterCaptionDoc = onChange.mock.calls.at(-1)?.[0] as TipTapDoc;
      const imgNodeAfterCaption = afterCaptionDoc.content.find((n) => n.type === 'image');
      expect(imgNodeAfterCaption?.attrs?.caption).toBe('Kiến trúc hệ thống');

      // Flip live to readOnly={true} -> resize handle, action buttons, and caption input disappear; figcaption text stays
      rerender(<BlockEditor documentId="doc-img-1" initialContent={EMPTY_DOC} readOnly={true} onChange={onChange} />);
      await waitFor(() => {
        expect(screen.queryByRole('slider', { name: 'Thay đổi kích thước ảnh' })).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Chú thích ảnh')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Xóa ảnh' })).not.toBeInTheDocument();
      });
      expect(pm.querySelector('figcaption')?.textContent).toBe('Kiến trúc hệ thống');
    });

    it('handles clipboard paste & drag-drop image uploads, rejects SVG with Toast, and blocks upload in readOnly mode', async () => {
      const uploadSpy = vi.spyOn(api, 'uploadImage').mockResolvedValue({
        upload: {
          id: '22222222-2222-4222-8222-222222222222',
          url: '/api/v1/uploads/22222222-2222-4222-8222-222222222222',
          mimeType: 'image/png',
          sizeBytes: 64,
          filename: 'pasted.png'
        }
      });

      const { container, rerender } = render(<BlockEditor documentId="doc-img-paste" initialContent={EMPTY_DOC} />);
      const pm = await waitForProseMirror(container);

      // 1. Pasting SVG is rejected with error Toast and ZERO API calls
      const svgFile = new File(['<svg/>'], 'xss.svg', { type: 'image/svg+xml' });
      await act(async () => {
        fireEvent.paste(pm, { clipboardData: { files: [svgFile], items: [], getData: () => '' } });
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(uploadSpy).not.toHaveBeenCalled();
      expect(useWorkspaceStore.getState().toasts.some((t) => t.variant === 'error')).toBe(true);

      // 2. Pasting valid PNG calls api.uploadImage and inserts <img>
      const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'pasted.png', { type: 'image/png' });
      await act(async () => {
        fireEvent.paste(pm, { clipboardData: { files: [pngFile], items: [], getData: () => '' } });
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(uploadSpy).toHaveBeenCalledTimes(1);
      await waitFor(() => {
        expect(pm.querySelector('img[src="/api/v1/uploads/22222222-2222-4222-8222-222222222222"]')).toBeInTheDocument();
      });

      // 3. Dropping valid PNG in readOnly mode makes ZERO API calls
      uploadSpy.mockClear();
      rerender(<BlockEditor documentId="doc-img-paste" initialContent={EMPTY_DOC} readOnly={true} />);
      await act(async () => {
        fireEvent.drop(pm, { dataTransfer: { files: [pngFile], getData: () => '' } });
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(uploadSpy).not.toHaveBeenCalled();
    });

    it('pushes an error Toast when upload fails', async () => {
      vi.spyOn(api, 'uploadImage').mockRejectedValue(new Error('Upload server error'));
      const { container } = render(<BlockEditor documentId="doc-img-fail" initialContent={EMPTY_DOC} />);
      const pm = await waitForProseMirror(container);

      const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'fail.png', { type: 'image/png' });
      await act(async () => {
        fireEvent.paste(pm, { clipboardData: { files: [pngFile], items: [], getData: () => '' } });
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(useWorkspaceStore.getState().toasts.some((t) => t.variant === 'error' && t.message.includes('Upload server error'))).toBe(true);
    });

    it('closes ImageInsertPanel and discards stale upload on cross-document switch mid-upload (0 leaked images, 0 onChange)', async () => {
      let resolveUpload!: (val: { upload: UploadDto }) => void;
      vi.spyOn(api, 'uploadImage').mockImplementation(
        () =>
          new Promise<{ upload: UploadDto }>((resolve) => {
            resolveUpload = resolve;
          })
      );

      const docA: TipTapDoc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Doc A body' }] }] };
      const docB: TipTapDoc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Doc B body' }] }] };
      const onChange = vi.fn();

      const { container, rerender } = render(
        <BlockEditor documentId="doc-race-A" initialContent={docA} onChange={onChange} />
      );
      const pm = await waitForProseMirror(container);

      await typeSlashQuery(pm, '/image');
      await act(async () => {
        fireEvent.keyDown(pm, { key: 'Enter' });
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(await screen.findByRole('dialog', { name: 'Chèn hình ảnh' })).toBeInTheDocument();

      const fileInput = screen.getByLabelText('Tải ảnh từ máy') as HTMLInputElement;
      const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'race.png', { type: 'image/png' });
      await act(async () => {
        fireEvent.change(fileInput, { target: { files: [pngFile] } });
      });

      onChange.mockClear();

      // Switch document while upload is still in flight
      rerender(<BlockEditor documentId="doc-race-B" initialContent={docB} onChange={onChange} />);
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Chèn hình ảnh' })).not.toBeInTheDocument();
        expect(pm.textContent).toContain('Doc B body');
      });

      // Now resolve the stale upload from doc-A
      await act(async () => {
        resolveUpload({
          upload: {
            id: '33333333-3333-4333-8333-333333333333',
            url: '/api/v1/uploads/33333333-3333-4333-8333-333333333333',
            mimeType: 'image/png',
            sizeBytes: 64,
            filename: 'race.png'
          }
        });
        await new Promise((r) => setTimeout(r, 30));
      });

      expect(pm.querySelector('img')).toBeNull();
      expect(onChange).not.toHaveBeenCalled();
    });

    it('discards ImageInsertPanel upload when readOnly transitions to true mid-upload', async () => {
      let resolveUpload!: (val: { upload: UploadDto }) => void;
      vi.spyOn(api, 'uploadImage').mockImplementation(
        () =>
          new Promise<{ upload: UploadDto }>((resolve) => {
            resolveUpload = resolve;
          })
      );

      const onChange = vi.fn();
      const { container, rerender } = render(
        <BlockEditor documentId="doc-ro-race" initialContent={EMPTY_DOC} readOnly={false} onChange={onChange} />
      );
      const pm = await waitForProseMirror(container);

      await typeSlashQuery(pm, '/image');
      await act(async () => {
        fireEvent.keyDown(pm, { key: 'Enter' });
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(await screen.findByRole('dialog', { name: 'Chèn hình ảnh' })).toBeInTheDocument();

      const fileInput = screen.getByLabelText('Tải ảnh từ máy') as HTMLInputElement;
      const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'locked.png', { type: 'image/png' });
      await act(async () => {
        fireEvent.change(fileInput, { target: { files: [pngFile] } });
      });

      onChange.mockClear();

      // Transition to readOnly mid-upload
      rerender(<BlockEditor documentId="doc-ro-race" initialContent={EMPTY_DOC} readOnly={true} onChange={onChange} />);
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Chèn hình ảnh' })).not.toBeInTheDocument();
      });

      await act(async () => {
        resolveUpload({
          upload: {
            id: '44444444-4444-4444-8444-444444444444',
            url: '/api/v1/uploads/44444444-4444-4444-8444-444444444444',
            mimeType: 'image/png',
            sizeBytes: 64,
            filename: 'locked.png'
          }
        });
        await new Promise((r) => setTimeout(r, 30));
      });

      expect(pm.querySelector('img')).toBeNull();
      expect(onChange).not.toHaveBeenCalled();
    });

    it('blocks ImageBlockView replace-image upload mutation when readOnly flips true mid-upload', async () => {
      let resolveUpload!: (val: { upload: UploadDto }) => void;
      vi.spyOn(api, 'uploadImage').mockImplementation(
        () =>
          new Promise<{ upload: UploadDto }>((resolve) => {
            resolveUpload = resolve;
          })
      );

      const originalSrc = 'https://example.com/original.png';
      const imgDoc: TipTapDoc = {
        type: 'doc',
        content: [{ type: 'image', attrs: { src: originalSrc, alt: 'Original', width: 400, caption: '' } }]
      };
      const onChange = vi.fn();

      const { container, rerender } = render(
        <BlockEditor documentId="doc-replace-ro" initialContent={imgDoc} readOnly={false} onChange={onChange} />
      );
      const pm = await waitForProseMirror(container);
      expect(pm.querySelector('img')?.getAttribute('src')).toBe(originalSrc);

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Đổi hình ảnh' }));
      });
      const replaceFileInput = screen.getByLabelText('Tải ảnh thay thế từ máy') as HTMLInputElement;
      const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'new.png', { type: 'image/png' });
      await act(async () => {
        fireEvent.change(replaceFileInput, { target: { files: [pngFile] } });
      });

      onChange.mockClear();

      // Flip live to readOnly mid-upload
      rerender(<BlockEditor documentId="doc-replace-ro" initialContent={imgDoc} readOnly={true} onChange={onChange} />);
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Thay thế hình ảnh' })).not.toBeInTheDocument();
      });

      await act(async () => {
        resolveUpload({
          upload: {
            id: '55555555-5555-4555-8555-555555555555',
            url: '/api/v1/uploads/55555555-5555-4555-8555-555555555555',
            mimeType: 'image/png',
            sizeBytes: 64,
            filename: 'new.png'
          }
        });
        await new Promise((r) => setTimeout(r, 30));
      });

      expect(pm.querySelector('img')?.getAttribute('src')).toBe(originalSrc);
      expect(onChange).not.toHaveBeenCalled();
    });

    it('aborts active ImageBlockView resize drag cleanly when readOnly flips true mid-drag', async () => {
      const imgDoc: TipTapDoc = {
        type: 'doc',
        content: [{ type: 'image', attrs: { src: 'https://example.com/drag.png', alt: 'Drag', width: 320, caption: '' } }]
      };
      const onChange = vi.fn();
      const editorRef = React.createRef<BlockEditorHandle>();

      const { container, rerender } = render(
        <BlockEditor ref={editorRef} documentId="doc-drag-ro" initialContent={imgDoc} readOnly={false} onChange={onChange} />
      );
      await waitForProseMirror(container);

      const slider = screen.getByRole('slider', { name: 'Thay đổi kích thước ảnh' });
      await act(async () => {
        fireEvent.mouseDown(slider, { clientX: 300 });
        fireEvent.mouseMove(window, { clientX: 460 });
      });

      onChange.mockClear();

      // Flip live to readOnly while drag is active
      rerender(<BlockEditor ref={editorRef} documentId="doc-drag-ro" initialContent={imgDoc} readOnly={true} onChange={onChange} />);
      await waitFor(() => {
        expect(screen.queryByRole('slider', { name: 'Thay đổi kích thước ảnh' })).not.toBeInTheDocument();
      });

      // Mouseup after lock must NOT mutate width
      await act(async () => {
        fireEvent.mouseUp(window, { clientX: 460 });
        await new Promise((r) => setTimeout(r, 20));
      });

      expect(onChange).not.toHaveBeenCalled();
      const imgNode = editorRef.current?.getEditor()?.getJSON().content?.find((n) => n.type === 'image');
      expect(imgNode?.attrs?.width).toBe(320);
    });

    it('closes ImageInsertPanel and replace dialog via capture-phase Escape even when focus is on document.body without leaking to window listeners', async () => {
      const sidePeekEscapeSpy = vi.fn();
      const onWindowKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') sidePeekEscapeSpy();
      };
      window.addEventListener('keydown', onWindowKeyDown);

      try {
        const imgDoc: TipTapDoc = {
          type: 'doc',
          content: [
            { type: 'paragraph' },
            { type: 'image', attrs: { src: 'https://example.com/esc.png', alt: 'Esc', width: 300, caption: '' } }
          ]
        };
        const { container } = render(<BlockEditor documentId="doc-esc-panel" initialContent={imgDoc} />);
        const pm = await waitForProseMirror(container);

        // 1. Open ImageInsertPanel via /image, blur focus to document.body, press Escape
        await typeSlashQuery(pm, '/image');
        await act(async () => {
          fireEvent.keyDown(pm, { key: 'Enter' });
          await new Promise((r) => setTimeout(r, 30));
        });
        expect(await screen.findByRole('dialog', { name: 'Chèn hình ảnh' })).toBeInTheDocument();

        (document.activeElement as HTMLElement | null)?.blur?.();
        const escInsert = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        await act(async () => {
          document.body.dispatchEvent(escInsert);
        });
        expect(escInsert.defaultPrevented).toBe(true);
        expect(screen.queryByRole('dialog', { name: 'Chèn hình ảnh' })).not.toBeInTheDocument();
        expect(sidePeekEscapeSpy).not.toHaveBeenCalled();

        // 2. Open ImageBlockView replace dialog, blur focus to document.body, press Escape
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Đổi hình ảnh' }));
        });
        expect(await screen.findByRole('dialog', { name: 'Thay thế hình ảnh' })).toBeInTheDocument();

        (document.activeElement as HTMLElement | null)?.blur?.();
        const escReplace = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        await act(async () => {
          document.body.dispatchEvent(escReplace);
        });
        expect(escReplace.defaultPrevented).toBe(true);
        expect(screen.queryByRole('dialog', { name: 'Thay thế hình ảnh' })).not.toBeInTheDocument();
        expect(sidePeekEscapeSpy).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener('keydown', onWindowKeyDown);
      }
    });

    it('stopNodeViewChromeEvent handles Text nodes inside data-node-view-chrome elements and ignores drag/outside events', () => {
      const chrome = document.createElement('div');
      chrome.setAttribute('data-node-view-chrome', 'true');
      const btn = document.createElement('button');
      const textNode = document.createTextNode('Đổi ảnh');
      btn.appendChild(textNode);
      chrome.appendChild(btn);

      const outside = document.createElement('p');
      const outsideText = document.createTextNode('Body text');
      outside.appendChild(outsideText);

      document.body.appendChild(chrome);
      document.body.appendChild(outside);
      try {
        const makeEvt = (type: string, target: EventTarget) => ({ type, target }) as unknown as Event;
        expect(stopNodeViewChromeEvent({ event: makeEvt('mousedown', textNode) })).toBe(true);
        expect(stopNodeViewChromeEvent({ event: makeEvt('click', btn) })).toBe(true);
        expect(stopNodeViewChromeEvent({ event: makeEvt('dragstart', textNode) })).toBe(false);
        expect(stopNodeViewChromeEvent({ event: makeEvt('drop', textNode) })).toBe(false);
        expect(stopNodeViewChromeEvent({ event: makeEvt('mousedown', outsideText) })).toBe(false);
      } finally {
        chrome.remove();
        outside.remove();
      }
    });

    it('closes replace dialog and discards stale upload when ImageBlockView NodeView is reused across doc-A -> doc-B (resolve & reject)', async () => {
      let resolveUpload!: (val: { upload: UploadDto }) => void;
      let rejectUpload!: (err: Error) => void;
      vi.spyOn(api, 'uploadImage').mockImplementation(
        () =>
          new Promise<{ upload: UploadDto }>((resolve, reject) => {
            resolveUpload = resolve;
            rejectUpload = reject;
          })
      );

      const docA: TipTapDoc = {
        type: 'doc',
        content: [{ type: 'image', attrs: { src: 'https://example.com/doc-a.png', alt: 'Doc A', width: 400, caption: '' } }]
      };
      const docB: TipTapDoc = {
        type: 'doc',
        content: [{ type: 'image', attrs: { src: 'https://example.com/doc-b.png', alt: 'Doc B', width: 320, caption: '' } }]
      };
      const onChange = vi.fn();

      const { container, rerender } = render(
        <BlockEditor documentId="doc-reuse-A" initialContent={docA} onChange={onChange} />
      );
      const pm = await waitForProseMirror(container);
      expect(pm.querySelector('img')?.getAttribute('src')).toBe('https://example.com/doc-a.png');

      // 1. Start replace upload on doc-A, switch to doc-B (reuses ImageBlockView NodeView), then resolve
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Đổi hình ảnh' }));
      });
      expect(await screen.findByRole('dialog', { name: 'Thay thế hình ảnh' })).toBeInTheDocument();

      const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'from-a.png', { type: 'image/png' });
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Tải ảnh thay thế từ máy'), { target: { files: [pngFile] } });
      });

      onChange.mockClear();
      rerender(<BlockEditor documentId="doc-reuse-B" initialContent={docB} onChange={onChange} />);
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Thay thế hình ảnh' })).not.toBeInTheDocument();
        expect(pm.querySelector('img')?.getAttribute('src')).toBe('https://example.com/doc-b.png');
      });

      await act(async () => {
        resolveUpload({
          upload: {
            id: '77777777-7777-4777-8777-777777777777',
            url: '/api/v1/uploads/77777777-7777-4777-8777-777777777777',
            mimeType: 'image/png',
            sizeBytes: 64,
            filename: 'from-a.png'
          }
        });
        await new Promise((r) => setTimeout(r, 30));
      });

      expect(pm.querySelector('img')?.getAttribute('src')).toBe('https://example.com/doc-b.png');
      expect(onChange).not.toHaveBeenCalled();

      // 2. Start replace upload on doc-B, switch back to doc-A, then reject -> zero stale error toast
      useWorkspaceStore.setState({ toasts: [] });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Đổi hình ảnh' }));
      });
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Tải ảnh thay thế từ máy'), { target: { files: [pngFile] } });
      });
      onChange.mockClear();
      rerender(<BlockEditor documentId="doc-reuse-A" initialContent={docA} onChange={onChange} />);
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Thay thế hình ảnh' })).not.toBeInTheDocument();
        expect(pm.querySelector('img')?.getAttribute('src')).toBe('https://example.com/doc-a.png');
      });

      await act(async () => {
        rejectUpload(new Error('Stale doc-B upload error'));
        await new Promise((r) => setTimeout(r, 30));
      });

      expect(pm.querySelector('img')?.getAttribute('src')).toBe('https://example.com/doc-a.png');
      expect(onChange).not.toHaveBeenCalled();
      expect(useWorkspaceStore.getState().toasts).toHaveLength(0);
    });

    it('aborts active ImageBlockView resize drag when NodeView is reused across doc-A -> doc-B (doc-B keeps its width, 0 onChange)', async () => {
      const docA: TipTapDoc = {
        type: 'doc',
        content: [{ type: 'image', attrs: { src: 'https://example.com/drag-a.png', alt: 'A', width: 400, caption: '' } }]
      };
      const docB: TipTapDoc = {
        type: 'doc',
        content: [{ type: 'image', attrs: { src: 'https://example.com/drag-b.png', alt: 'B', width: 300, caption: '' } }]
      };
      const onChange = vi.fn();
      const editorRef = React.createRef<BlockEditorHandle>();

      const { container, rerender } = render(
        <BlockEditor ref={editorRef} documentId="doc-drag-reuse-A" initialContent={docA} onChange={onChange} />
      );
      const pm = await waitForProseMirror(container);

      const slider = screen.getByRole('slider', { name: 'Thay đổi kích thước ảnh' });
      await act(async () => {
        fireEvent.mouseDown(slider, { clientX: 200 });
        fireEvent.mouseMove(window, { clientX: 350 });
      });

      onChange.mockClear();
      rerender(<BlockEditor ref={editorRef} documentId="doc-drag-reuse-B" initialContent={docB} onChange={onChange} />);
      await waitFor(() => {
        expect(pm.querySelector('img')?.getAttribute('src')).toBe('https://example.com/drag-b.png');
      });

      // Stale mousemove & mouseup from doc-A drag must NOT mutate doc-B width
      await act(async () => {
        fireEvent.mouseMove(window, { clientX: 460 });
        fireEvent.mouseUp(window, { clientX: 460 });
        await new Promise((r) => setTimeout(r, 25));
      });

      expect(onChange).not.toHaveBeenCalled();
      const imgNode = editorRef.current?.getEditor()?.getJSON().content?.find((n) => n.type === 'image');
      expect(imgNode?.attrs?.width).toBe(300);
      expect((pm.querySelector('.teamdesk-image-frame') as HTMLElement | null)?.style.width).toBe('300px');
    });

    it('discards stale ImageBlockView replace uploads across reloadNonce 0->1, readOnly false->true->false ABA, and reject-after-readOnly (0 stale toasts)', async () => {
      let resolveUpload!: (val: { upload: UploadDto }) => void;
      let rejectUpload!: (err: Error) => void;
      vi.spyOn(api, 'uploadImage').mockImplementation(
        () =>
          new Promise<{ upload: UploadDto }>((resolve, reject) => {
            resolveUpload = resolve;
            rejectUpload = reject;
          })
      );

      const originalSrc = 'https://example.com/orig-epoch.png';
      const imgDoc: TipTapDoc = {
        type: 'doc',
        content: [{ type: 'image', attrs: { src: originalSrc, alt: 'Orig', width: 360, caption: '' } }]
      };
      const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'replace.png', { type: 'image/png' });
      const onChange = vi.fn();

      const { container, rerender } = render(
        <BlockEditor documentId="doc-img-epoch" reloadNonce={0} initialContent={imgDoc} readOnly={false} onChange={onChange} />
      );
      const pm = await waitForProseMirror(container);

      // 1. reloadNonce 0 -> 1 mid-replace upload
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Đổi hình ảnh' }));
      });
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Tải ảnh thay thế từ máy'), { target: { files: [pngFile] } });
      });
      onChange.mockClear();

      rerender(
        <BlockEditor documentId="doc-img-epoch" reloadNonce={1} initialContent={imgDoc} readOnly={false} onChange={onChange} />
      );
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Thay thế hình ảnh' })).not.toBeInTheDocument();
      });

      await act(async () => {
        resolveUpload({
          upload: {
            id: '88888888-8888-4888-8888-888888888888',
            url: '/api/v1/uploads/88888888-8888-4888-8888-888888888888',
            mimeType: 'image/png',
            sizeBytes: 64,
            filename: 'replace.png'
          }
        });
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(pm.querySelector('img')?.getAttribute('src')).toBe(originalSrc);
      expect(onChange).not.toHaveBeenCalled();

      // 2. readOnly false -> true -> false ABA mid-replace upload
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Đổi hình ảnh' }));
      });
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Tải ảnh thay thế từ máy'), { target: { files: [pngFile] } });
      });
      onChange.mockClear();

      rerender(
        <BlockEditor documentId="doc-img-epoch" reloadNonce={1} initialContent={imgDoc} readOnly={true} onChange={onChange} />
      );
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Thay thế hình ảnh' })).not.toBeInTheDocument();
      });
      rerender(
        <BlockEditor documentId="doc-img-epoch" reloadNonce={1} initialContent={imgDoc} readOnly={false} onChange={onChange} />
      );
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Đổi hình ảnh' })).toBeInTheDocument();
      });

      await act(async () => {
        resolveUpload({
          upload: {
            id: '99999999-9999-4999-8999-999999999999',
            url: '/api/v1/uploads/99999999-9999-4999-8999-999999999999',
            mimeType: 'image/png',
            sizeBytes: 64,
            filename: 'replace.png'
          }
        });
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(pm.querySelector('img')?.getAttribute('src')).toBe(originalSrc);
      expect(onChange).not.toHaveBeenCalled();

      // 3. readOnly false -> true + reject-after-readOnly -> 0 stale error toasts
      useWorkspaceStore.setState({ toasts: [] });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Đổi hình ảnh' }));
      });
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Tải ảnh thay thế từ máy'), { target: { files: [pngFile] } });
      });
      onChange.mockClear();

      rerender(
        <BlockEditor documentId="doc-img-epoch" reloadNonce={1} initialContent={imgDoc} readOnly={true} onChange={onChange} />
      );
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Thay thế hình ảnh' })).not.toBeInTheDocument();
      });

      await act(async () => {
        rejectUpload(new Error('Stale readOnly replace failure'));
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(pm.querySelector('img')?.getAttribute('src')).toBe(originalSrc);
      expect(onChange).not.toHaveBeenCalled();
      expect(useWorkspaceStore.getState().toasts).toHaveLength(0);
    });

    it('guards BlockEditor paste/drop uploads against doc-A->doc-B->doc-A ABA, reloadNonce 0->1, and post-switch/unmount rejections (0 stale toasts)', async () => {
      let resolveUpload!: (val: { upload: UploadDto }) => void;
      let rejectUpload!: (err: Error) => void;
      vi.spyOn(api, 'uploadImage').mockImplementation(
        () =>
          new Promise<{ upload: UploadDto }>((resolve, reject) => {
            resolveUpload = resolve;
            rejectUpload = reject;
          })
      );

      const docA: TipTapDoc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Paste Doc A' }] }] };
      const docB: TipTapDoc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Paste Doc B' }] }] };
      const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'paste.png', { type: 'image/png' });
      const onChange = vi.fn();

      const { container, rerender, unmount } = render(
        <BlockEditor documentId="paste-A" reloadNonce={0} initialContent={docA} onChange={onChange} />
      );
      const pm = await waitForProseMirror(container);

      // 1. Paste ABA: doc-A -> doc-B -> doc-A
      await act(async () => {
        fireEvent.paste(pm, { clipboardData: { files: [pngFile], items: [], getData: () => '' } });
      });
      onChange.mockClear();

      rerender(<BlockEditor documentId="paste-B" reloadNonce={0} initialContent={docB} onChange={onChange} />);
      await waitFor(() => expect(pm.textContent).toContain('Paste Doc B'));
      expect(screen.queryByRole('status')).not.toBeInTheDocument();

      rerender(<BlockEditor documentId="paste-A" reloadNonce={0} initialContent={docA} onChange={onChange} />);
      await waitFor(() => expect(pm.textContent).toContain('Paste Doc A'));

      await act(async () => {
        resolveUpload({
          upload: {
            id: 'aaaa1111-1111-4111-8111-111111111111',
            url: '/api/v1/uploads/aaaa1111-1111-4111-8111-111111111111',
            mimeType: 'image/png',
            sizeBytes: 64,
            filename: 'paste.png'
          }
        });
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(pm.querySelector('img')).toBeNull();
      expect(onChange).not.toHaveBeenCalled();

      // 2. Drop + reloadNonce 0 -> 1
      await act(async () => {
        fireEvent.drop(pm, { dataTransfer: { files: [pngFile], getData: () => '' } });
      });
      onChange.mockClear();

      rerender(<BlockEditor documentId="paste-A" reloadNonce={1} initialContent={docA} onChange={onChange} />);
      await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());

      await act(async () => {
        resolveUpload({
          upload: {
            id: 'bbbb2222-2222-4222-8222-222222222222',
            url: '/api/v1/uploads/bbbb2222-2222-4222-8222-222222222222',
            mimeType: 'image/png',
            sizeBytes: 64,
            filename: 'paste.png'
          }
        });
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(pm.querySelector('img')).toBeNull();
      expect(onChange).not.toHaveBeenCalled();

      // 3. Rejection after doc switch -> 0 stale error toasts
      useWorkspaceStore.setState({ toasts: [] });
      await act(async () => {
        fireEvent.paste(pm, { clipboardData: { files: [pngFile], items: [], getData: () => '' } });
      });
      rerender(<BlockEditor documentId="paste-B" reloadNonce={1} initialContent={docB} onChange={onChange} />);
      await waitFor(() => expect(pm.textContent).toContain('Paste Doc B'));

      await act(async () => {
        rejectUpload(new Error('Stale switch rejection'));
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(useWorkspaceStore.getState().toasts).toHaveLength(0);

      // 4. Rejection after unmount -> 0 stale error toasts & no unmounted state update errors
      useWorkspaceStore.setState({ toasts: [] });
      await act(async () => {
        fireEvent.paste(pm, { clipboardData: { files: [pngFile], items: [], getData: () => '' } });
      });
      unmount();

      await act(async () => {
        rejectUpload(new Error('Stale unmount rejection'));
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(useWorkspaceStore.getState().toasts).toHaveLength(0);
    });

    it('does not swallow Escape on focused URL input in ImageInsertPanel or ImageBlockView replace dialog while commandPaletteOpen is true', async () => {
      const windowEscapeSpy = vi.fn();
      const onWindowKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') windowEscapeSpy();
      };
      window.addEventListener('keydown', onWindowKeyDown);

      try {
        const imgDoc: TipTapDoc = {
          type: 'doc',
          content: [
            { type: 'paragraph' },
            { type: 'image', attrs: { src: 'https://example.com/cmd-esc.png', alt: 'CmdEsc', width: 320, caption: '' } }
          ]
        };
        const { container } = render(<BlockEditor documentId="doc-cmd-esc" initialContent={imgDoc} />);
        const pm = await waitForProseMirror(container);

        // 1. ImageInsertPanel: focused URL <input> while commandPaletteOpen === true
        await typeSlashQuery(pm, '/image');
        await act(async () => {
          fireEvent.keyDown(pm, { key: 'Enter' });
          await new Promise((r) => setTimeout(r, 30));
        });
        expect(await screen.findByRole('dialog', { name: 'Chèn hình ảnh' })).toBeInTheDocument();

        const insertUrlInput = screen.getByLabelText('URL hình ảnh') as HTMLInputElement;
        insertUrlInput.focus();
        expect(document.activeElement).toBe(insertUrlInput);

        useWorkspaceStore.setState({ commandPaletteOpen: true });
        const escInsertPalette = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        await act(async () => {
          insertUrlInput.dispatchEvent(escInsertPalette);
        });
        expect(screen.getByRole('dialog', { name: 'Chèn hình ảnh' })).toBeInTheDocument();
        expect(escInsertPalette.defaultPrevented).toBe(false);
        expect(windowEscapeSpy).toHaveBeenCalledTimes(1);

        // Once CommandPalette closes, Escape on focused URL <input> closes ImageInsertPanel and blocks window
        useWorkspaceStore.setState({ commandPaletteOpen: false });
        windowEscapeSpy.mockClear();
        const escInsertClose = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        await act(async () => {
          insertUrlInput.dispatchEvent(escInsertClose);
        });
        expect(escInsertClose.defaultPrevented).toBe(true);
        expect(screen.queryByRole('dialog', { name: 'Chèn hình ảnh' })).not.toBeInTheDocument();
        expect(windowEscapeSpy).not.toHaveBeenCalled();

        // 2. ImageBlockView replace dialog: focused URL <input> while commandPaletteOpen === true
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Đổi hình ảnh' }));
        });
        expect(await screen.findByRole('dialog', { name: 'Thay thế hình ảnh' })).toBeInTheDocument();

        const replaceUrlInput = screen.getByLabelText('URL ảnh thay thế') as HTMLInputElement;
        replaceUrlInput.focus();
        expect(document.activeElement).toBe(replaceUrlInput);

        useWorkspaceStore.setState({ commandPaletteOpen: true });
        windowEscapeSpy.mockClear();
        const escReplacePalette = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        await act(async () => {
          replaceUrlInput.dispatchEvent(escReplacePalette);
        });
        expect(screen.getByRole('dialog', { name: 'Thay thế hình ảnh' })).toBeInTheDocument();
        expect(escReplacePalette.defaultPrevented).toBe(false);
        expect(windowEscapeSpy).toHaveBeenCalledTimes(1);

        // Once CommandPalette closes, Escape on focused replace URL <input> closes replace dialog and blocks window
        useWorkspaceStore.setState({ commandPaletteOpen: false });
        windowEscapeSpy.mockClear();
        const escReplaceClose = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        await act(async () => {
          replaceUrlInput.dispatchEvent(escReplaceClose);
        });
        expect(escReplaceClose.defaultPrevented).toBe(true);
        expect(screen.queryByRole('dialog', { name: 'Thay thế hình ảnh' })).not.toBeInTheDocument();
        expect(windowEscapeSpy).not.toHaveBeenCalled();
      } finally {
        useWorkspaceStore.setState({ commandPaletteOpen: false });
        window.removeEventListener('keydown', onWindowKeyDown);
      }
    });
  });

  describe('F20 — Enhanced Code Block (Lowlight + Language Selector + Copy)', () => {
    it('renders semantic <pre><code>, applies lowlight .hljs-* highlighting on language switch, copies code with Toast, and keeps Copy enabled in readOnly mode', async () => {
      const codeDoc: TipTapDoc = {
        type: 'doc',
        content: [
          {
            type: 'codeBlock',
            attrs: { language: 'plaintext' },
            content: [{ type: 'text', text: 'const total: number = 42;' }]
          }
        ]
      };
      const onChange = vi.fn();
      const { container, rerender } = render(
        <BlockEditor documentId="doc-code-1" initialContent={codeDoc} onChange={onChange} />
      );
      const pm = await waitForProseMirror(container);

      // Exact semantic <pre><code> DOM inside .ProseMirror
      const codeEl = await waitFor(() => {
        const el = pm.querySelector('pre code');
        expect(el).toBeInTheDocument();
        return el as HTMLElement;
      });
      expect(codeEl.textContent).toContain('const total: number = 42;');

      // Switch language to TypeScript -> lowlight renders .hljs-* highlight spans
      const langSelect = screen.getByLabelText('Ngôn ngữ mã nguồn') as HTMLSelectElement;
      expect(langSelect.value).toBe('plaintext');
      expect(langSelect).not.toBeDisabled();

      await act(async () => {
        fireEvent.change(langSelect, { target: { value: 'typescript' } });
        await new Promise((r) => setTimeout(r, 30));
      });

      expect(langSelect.value).toBe('typescript');
      const latestDoc = onChange.mock.calls.at(-1)?.[0] as TipTapDoc;
      expect(latestDoc.content[0]?.attrs).toEqual({ language: 'typescript' });
      expect(pm.querySelector('pre code span[class^="hljs-"]')).toBeInTheDocument();

      // Copy code button writes exact text to clipboard and pushes success Toast
      const copyBtn = screen.getByRole('button', { name: 'Sao chép mã' });
      await act(async () => {
        fireEvent.click(copyBtn);
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(clipboardWriteMock).toHaveBeenCalledWith('const total: number = 42;');
      expect(useWorkspaceStore.getState().toasts.some((t) => t.variant === 'success')).toBe(true);

      // In readOnly mode: language dropdown is disabled, while Copy code button stays enabled and functional
      clipboardWriteMock.mockClear();
      rerender(<BlockEditor documentId="doc-code-1" initialContent={codeDoc} readOnly={true} onChange={onChange} />);
      await waitFor(() => {
        expect(screen.getByLabelText('Ngôn ngữ mã nguồn')).toBeDisabled();
      });
      const roCopyBtn = screen.getByRole('button', { name: 'Sao chép mã' });
      expect(roCopyBtn).not.toBeDisabled();
      await act(async () => {
        fireEvent.click(roCopyBtn);
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(clipboardWriteMock).toHaveBeenCalledWith('const total: number = 42;');
    });
  });

  describe('Round 3 — NodeView-Reuse EditorSession Cleanup (Callout, Toggle, CodeBlock)', () => {
    it('closes CalloutBlockView color/emoji popovers on doc-A -> doc-B reuse and respects commandPaletteOpen on Escape', async () => {
      const windowEscapeSpy = vi.fn();
      const onWindowKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') windowEscapeSpy();
      };
      window.addEventListener('keydown', onWindowKeyDown);

      try {
        const calloutDocA: TipTapDoc = {
          type: 'doc',
          content: [
            {
              type: 'callout',
              attrs: { icon: '💡', color: 'blue' },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Callout A' }] }]
            }
          ]
        };
        const calloutDocB: TipTapDoc = {
          type: 'doc',
          content: [
            {
              type: 'callout',
              attrs: { icon: '🔥', color: 'green' },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Callout B' }] }]
            }
          ]
        };

        const { container, rerender } = render(<BlockEditor documentId="callout-reuse-A" initialContent={calloutDocA} />);
        const pm = await waitForProseMirror(container);
        expect(pm.textContent).toContain('Callout A');

        // Open color popover and verify Escape does not swallow when commandPaletteOpen === true
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Đổi màu nền Callout' }));
        });
        const colorDialog = await screen.findByRole('dialog', { name: 'Chọn màu nền Callout' });
        expect(colorDialog).toBeInTheDocument();

        useWorkspaceStore.setState({ commandPaletteOpen: true });
        const escWhilePalette = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        await act(async () => {
          colorDialog.dispatchEvent(escWhilePalette);
        });
        expect(screen.getByRole('dialog', { name: 'Chọn màu nền Callout' })).toBeInTheDocument();
        expect(escWhilePalette.defaultPrevented).toBe(false);
        expect(windowEscapeSpy).toHaveBeenCalledTimes(1);
        useWorkspaceStore.setState({ commandPaletteOpen: false });

        // Switch doc-A -> doc-B: color popover closes immediately on reused CalloutBlockView
        rerender(<BlockEditor documentId="callout-reuse-B" initialContent={calloutDocB} />);
        await waitFor(() => {
          expect(screen.queryByRole('dialog', { name: 'Chọn màu nền Callout' })).not.toBeInTheDocument();
          expect(pm.textContent).toContain('Callout B');
        });
      } finally {
        useWorkspaceStore.setState({ commandPaletteOpen: false });
        window.removeEventListener('keydown', onWindowKeyDown);
      }
    });

    it('resets readOnly ToggleBlockView localOpen state when reused across doc-A -> doc-B with identical persisted open=false', async () => {
      const toggleDocA: TipTapDoc = {
        type: 'doc',
        content: [
          {
            type: 'details',
            attrs: { open: false },
            content: [
              { type: 'detailsSummary', content: [{ type: 'text', text: 'Toggle A' }] },
              { type: 'detailsContent', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body A' }] }] }
            ]
          }
        ]
      };
      const toggleDocB: TipTapDoc = {
        type: 'doc',
        content: [
          {
            type: 'details',
            attrs: { open: false },
            content: [
              { type: 'detailsSummary', content: [{ type: 'text', text: 'Toggle B' }] },
              { type: 'detailsContent', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body B' }] }] }
            ]
          }
        ]
      };

      const { container, rerender } = render(
        <BlockEditor documentId="toggle-reuse-A" initialContent={toggleDocA} readOnly={true} />
      );
      const pm = await waitForProseMirror(container);
      expect(pm.querySelector('[data-type="details"]')?.getAttribute('data-open')).toBe('false');

      // Reader expands Toggle A locally
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Mở rộng khối ẩn/hiện' }));
      });
      expect(pm.querySelector('[data-type="details"]')?.getAttribute('data-open')).toBe('true');

      // Switch to doc-B whose Toggle also has persisted open=false -> must reset to closed
      rerender(<BlockEditor documentId="toggle-reuse-B" initialContent={toggleDocB} readOnly={true} />);
      await waitFor(() => {
        expect(pm.textContent).toContain('Toggle B');
        expect(pm.querySelector('[data-type="details"]')?.getAttribute('data-open')).toBe('false');
      });
    });

    it('resets CodeBlockView copied badge and discards stale clipboard resolution on doc-A -> doc-B reuse', async () => {
      const codeDocA: TipTapDoc = {
        type: 'doc',
        content: [
          {
            type: 'codeBlock',
            attrs: { language: 'typescript' },
            content: [{ type: 'text', text: 'const a = 1;' }]
          }
        ]
      };
      const codeDocB: TipTapDoc = {
        type: 'doc',
        content: [
          {
            type: 'codeBlock',
            attrs: { language: 'typescript' },
            content: [{ type: 'text', text: 'const b = 2;' }]
          }
        ]
      };

      const { container, rerender } = render(<BlockEditor documentId="code-reuse-A" initialContent={codeDocA} />);
      const pm = await waitForProseMirror(container);
      expect(pm.textContent).toContain('const a = 1;');

      // 1. Copy on doc-A -> shows "Đã sao chép", then switch to doc-B -> resets to "Sao chép"
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Sao chép mã' }));
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(screen.getByRole('button', { name: 'Sao chép mã' }).textContent).toContain('Đã sao chép');

      rerender(<BlockEditor documentId="code-reuse-B" initialContent={codeDocB} />);
      await waitFor(() => {
        expect(pm.textContent).toContain('const b = 2;');
        expect(screen.getByRole('button', { name: 'Sao chép mã' }).textContent).toContain('Sao chép');
        expect(screen.getByRole('button', { name: 'Sao chép mã' }).textContent).not.toContain('Đã sao chép');
      });

      // 2. Deferred clipboard write starts on doc-B, switches back to doc-A, then resolves -> ignored (0 toast, stays "Sao chép")
      let resolveClip!: () => void;
      clipboardWriteMock.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveClip = resolve;
          })
      );
      useWorkspaceStore.setState({ toasts: [] });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Sao chép mã' }));
      });
      rerender(<BlockEditor documentId="code-reuse-A" initialContent={codeDocA} />);
      await waitFor(() => expect(pm.textContent).toContain('const a = 1;'));

      await act(async () => {
        resolveClip();
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(screen.getByRole('button', { name: 'Sao chép mã' }).textContent).not.toContain('Đã sao chép');
      expect(useWorkspaceStore.getState().toasts).toHaveLength(0);
    });
  });

  describe('Round 4 — ImageBlock Replace URL Cancels Upload & EmojiIconPicker Escape Hierarchy', () => {
    it('cancels an in-flight ImageBlockView file upload when manual URL is submitted (clears spinner, ignores late resolve, suppresses stale reject toast)', async () => {
      let resolveUpload!: (val: { upload: UploadDto }) => void;
      let rejectUpload!: (err: Error) => void;
      vi.spyOn(api, 'uploadImage').mockImplementation(
        () =>
          new Promise<{ upload: UploadDto }>((resolve, reject) => {
            resolveUpload = resolve;
            rejectUpload = reject;
          })
      );

      const imgDoc: TipTapDoc = {
        type: 'doc',
        content: [
          {
            type: 'image',
            attrs: { src: 'https://example.com/orig.png', alt: 'Orig', width: 360, caption: '' }
          }
        ]
      };
      const onChange = vi.fn();
      const { container } = render(<BlockEditor documentId="doc-url-race" initialContent={imgDoc} onChange={onChange} />);
      const pm = await waitForProseMirror(container);
      onChange.mockClear();

      // 1. Open replace dialog and start a slow file upload
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Đổi hình ảnh' }));
      });
      const replaceFileInput = screen.getByLabelText('Tải ảnh thay thế từ máy') as HTMLInputElement;
      const slowFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'slow.png', { type: 'image/png' });
      await act(async () => {
        fireEvent.change(replaceFileInput, { target: { files: [slowFile] } });
      });
      expect(screen.getByText('Đang tải lên...')).toBeInTheDocument();

      // 2. While slow.png is in flight, submit a manual URL
      const replaceUrlInput = screen.getByLabelText('URL ảnh thay thế') as HTMLInputElement;
      await act(async () => {
        fireEvent.change(replaceUrlInput, { target: { value: 'https://example.com/manual.png' } });
        fireEvent.click(screen.getByRole('button', { name: 'Cập nhật' }));
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(screen.queryByRole('dialog', { name: 'Thay thế hình ảnh' })).not.toBeInTheDocument();
      expect(pm.querySelector('img')?.getAttribute('src')).toBe('https://example.com/manual.png');
      const onChangeAfterManual = onChange.mock.calls.length;
      expect(onChangeAfterManual).toBe(1);

      // 3. Reopen dialog before slow.png resolves -> upload button must NOT be stuck on "Đang tải lên..."
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Đổi hình ảnh' }));
      });
      expect(screen.queryByText('Đang tải lên...')).not.toBeInTheDocument();
      expect(screen.getByText('Tải ảnh từ máy')).toBeInTheDocument();

      // 4. Resolve superseded upload -> must NOT overwrite manual URL, close dialog, or trigger extra onChange
      await act(async () => {
        resolveUpload({
          upload: {
            id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
            url: '/api/v1/uploads/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
            mimeType: 'image/png',
            sizeBytes: 64,
            filename: 'slow.png'
          }
        });
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(pm.querySelector('img')?.getAttribute('src')).toBe('https://example.com/manual.png');
      expect(screen.getByRole('dialog', { name: 'Thay thế hình ảnh' })).toBeInTheDocument();
      expect(onChange.mock.calls.length).toBe(onChangeAfterManual);

      // 5. Repeat with superseded upload rejecting -> 0 stale error toasts
      useWorkspaceStore.setState({ toasts: [] });
      const fileInput2 = screen.getByLabelText('Tải ảnh thay thế từ máy') as HTMLInputElement;
      await act(async () => {
        fireEvent.change(fileInput2, { target: { files: [slowFile] } });
      });
      expect(screen.getByText('Đang tải lên...')).toBeInTheDocument();

      const urlInput2 = screen.getByLabelText('URL ảnh thay thế') as HTMLInputElement;
      await act(async () => {
        fireEvent.change(urlInput2, { target: { value: 'https://example.com/manual-2.png' } });
        fireEvent.click(screen.getByRole('button', { name: 'Cập nhật' }));
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(pm.querySelector('img')?.getAttribute('src')).toBe('https://example.com/manual-2.png');

      await act(async () => {
        rejectUpload(new Error('network timeout from superseded upload'));
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(useWorkspaceStore.getState().toasts).toHaveLength(0);
    });

    it('keeps CalloutBlockView EmojiIconPicker open and does not swallow Escape on focused search input while commandPaletteOpen is true, then closes cleanly once false', async () => {
      const windowEscapeSpy = vi.fn();
      const onWindowKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') windowEscapeSpy(ev.defaultPrevented);
      };
      window.addEventListener('keydown', onWindowKeyDown);

      try {
        const calloutDoc: TipTapDoc = {
          type: 'doc',
          content: [
            {
              type: 'callout',
              attrs: { icon: '💡', color: 'blue' },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hi' }] }]
            }
          ]
        };
        const { container } = render(<BlockEditor documentId="doc-emoji-esc" initialContent={calloutDoc} />);
        await waitForProseMirror(container);

        // Open EmojiIconPicker on CalloutBlockView
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Đổi biểu tượng Callout' }));
        });
        expect(await screen.findByRole('dialog', { name: 'Chọn biểu tượng' })).toBeInTheDocument();

        const searchInput = screen.getByLabelText('Tìm biểu tượng') as HTMLInputElement;
        searchInput.focus();
        expect(document.activeElement).toBe(searchInput);

        // When commandPaletteOpen === true, Escape on focused search input must NOT close picker or call preventDefault
        useWorkspaceStore.setState({ commandPaletteOpen: true });
        const escWhilePalette = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        await act(async () => {
          searchInput.dispatchEvent(escWhilePalette);
        });
        expect(screen.getByRole('dialog', { name: 'Chọn biểu tượng' })).toBeInTheDocument();
        expect(escWhilePalette.defaultPrevented).toBe(false);
        expect(windowEscapeSpy).toHaveBeenCalledTimes(1);
        expect(windowEscapeSpy).toHaveBeenCalledWith(false);

        // Once commandPaletteOpen === false, Escape on focused search input closes picker cleanly and blocks window
        useWorkspaceStore.setState({ commandPaletteOpen: false });
        windowEscapeSpy.mockClear();
        const escClose = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        await act(async () => {
          searchInput.dispatchEvent(escClose);
        });
        expect(escClose.defaultPrevented).toBe(true);
        expect(screen.queryByRole('dialog', { name: 'Chọn biểu tượng' })).not.toBeInTheDocument();
        expect(windowEscapeSpy).not.toHaveBeenCalled();
      } finally {
        useWorkspaceStore.setState({ commandPaletteOpen: false });
        window.removeEventListener('keydown', onWindowKeyDown);
      }
    });
  });
});

