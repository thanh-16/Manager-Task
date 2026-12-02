import React, { useCallback, useEffect, useRef, useState } from 'react';
import Image from '@tiptap/extension-image';
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps
} from '@tiptap/react';
import { AlertCircle, Image as ImageIcon, Link2, Loader2, Trash2, Upload, X } from 'lucide-react';
import { isSafeImageUrl } from '@teamdesk/shared';
import { api } from '../../lib/api';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { stopNodeViewChromeEvent, useEditorEditable, useEditorSession } from './nodeViewUtils';

export const MAX_CLIENT_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MiB
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MIN_IMAGE_WIDTH = 120;
const MAX_IMAGE_WIDTH = 1200;

export function validateImageFile(file: File): string | null {
  if (!file) return 'Không tìm thấy tệp hình ảnh.';
  if (file.size === 0) return 'Tệp hình ảnh trống (0 byte).';
  if (file.size > MAX_CLIENT_IMAGE_BYTES) {
    return 'Hình ảnh vượt quá giới hạn tối đa 5 MiB.';
  }
  const mime = (file.type || '').toLowerCase();
  const name = (file.name || '').toLowerCase();
  if (mime === 'image/svg+xml' || name.endsWith('.svg')) {
    return 'Không hỗ trợ tệp SVG vì lý do bảo mật. Chỉ hỗ trợ PNG, JPEG, GIF, WebP.';
  }
  if (mime && !ALLOWED_IMAGE_MIMES.has(mime)) {
    return 'Chỉ hỗ trợ hình ảnh định dạng PNG, JPEG, GIF hoặc WebP.';
  }
  return null;
}

function clampImageWidth(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.min(MAX_IMAGE_WIDTH, Math.max(MIN_IMAGE_WIDTH, Math.round(value)));
  }
  if (typeof value === 'string' && /^\d{1,4}$/.test(value.trim())) {
    const n = Number(value.trim());
    if (Number.isFinite(n) && n > 0) {
      return Math.min(MAX_IMAGE_WIDTH, Math.max(MIN_IMAGE_WIDTH, Math.round(n)));
    }
  }
  return null;
}

export function ImageBlockView({ editor, node, updateAttributes, deleteNode, selected }: ReactNodeViewProps) {
  const editable = useEditorEditable(editor);
  const { epoch, getEpoch } = useEditorSession();
  const src = typeof node.attrs.src === 'string' ? node.attrs.src : '';
  const alt = typeof node.attrs.alt === 'string' ? node.attrs.alt : '';
  const persistedWidth = clampImageWidth(node.attrs.width);
  const persistedCaption = typeof node.attrs.caption === 'string' ? node.attrs.caption : '';

  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [captionDraft, setCaptionDraft] = useState<string>(persistedCaption);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [replaceUrl, setReplaceUrl] = useState(src);
  const [replaceError, setReplaceError] = useState<string | null>(null);
  const [uploadingReplace, setUploadingReplace] = useState(false);

  const frameRef = useRef<HTMLDivElement | null>(null);
  const replaceFileInputRef = useRef<HTMLInputElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const mountedRef = useRef(true);
  const sessionGenRef = useRef(0);
  const replaceUploadGenRef = useRef(0);
  const prevEpochRef = useRef(epoch);

  const closeReplaceDialog = useCallback(() => {
    replaceUploadGenRef.current += 1;
    setReplaceOpen(false);
    setReplaceError(null);
    setUploadingReplace(false);
  }, []);

  useEffect(() => {
    setCaptionDraft(persistedCaption);
  }, [persistedCaption, epoch]);

  useEffect(() => {
    const epochChanged = prevEpochRef.current !== epoch;
    prevEpochRef.current = epoch;
    if (epochChanged || !editable) {
      sessionGenRef.current += 1;
      replaceUploadGenRef.current += 1;
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      setDragWidth(null);
      setReplaceOpen(false);
      setReplaceError(null);
      setUploadingReplace(false);
      setReplaceUrl('');
    }
  }, [epoch, editable]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!replaceOpen) return;
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      if (ev.defaultPrevented || useWorkspaceStore.getState().commandPaletteOpen) return;
      ev.preventDefault();
      ev.stopPropagation();
      closeReplaceDialog();
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [replaceOpen, closeReplaceDialog]);

  const displayWidth = dragWidth ?? persistedWidth;
  const safeSrc = isSafeImageUrl(src);

  const commitCaption = () => {
    if (!editable || !mountedRef.current || editor.isDestroyed || !editor.isEditable || getEpoch() !== epoch) return;
    const trimmed = captionDraft.trim();
    if (trimmed !== persistedCaption) {
      updateAttributes({ caption: trimmed });
    }
  };

  const startResizeDrag = (ev: React.MouseEvent | React.PointerEvent) => {
    if (!editable || !mountedRef.current || editor.isDestroyed || !editor.isEditable) return;
    ev.preventDefault();
    ev.stopPropagation();

    const capturedEpoch = getEpoch();
    const capturedGen = sessionGenRef.current;
    const isSessionActive = () =>
      mountedRef.current &&
      getEpoch() === capturedEpoch &&
      sessionGenRef.current === capturedGen &&
      !editor.isDestroyed &&
      editor.isEditable;

    const frameRect = frameRef.current?.getBoundingClientRect();
    const startX = ev.clientX;
    const startWidth = Math.max(
      MIN_IMAGE_WIDTH,
      Math.round(frameRect && frameRect.width > 0 ? frameRect.width : displayWidth ?? 480)
    );
    const parentWidth = frameRef.current?.parentElement?.getBoundingClientRect().width;
    const maxBound =
      parentWidth && parentWidth >= MIN_IMAGE_WIDTH
        ? Math.min(MAX_IMAGE_WIDTH, Math.round(parentWidth))
        : MAX_IMAGE_WIDTH;

    let latestWidth = startWidth;

    const cleanupDrag = () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
      if (dragCleanupRef.current === cleanupDrag) {
        dragCleanupRef.current = null;
      }
    };

    const handleMove = (moveEv: MouseEvent) => {
      if (!isSessionActive()) {
        cleanupDrag();
        if (mountedRef.current) setDragWidth(null);
        return;
      }
      const delta = moveEv.clientX - startX;
      latestWidth = Math.min(maxBound, Math.max(MIN_IMAGE_WIDTH, Math.round(startWidth + delta)));
      setDragWidth(latestWidth);
    };

    const handleUp = () => {
      cleanupDrag();
      if (!mountedRef.current) return;
      setDragWidth(null);
      if (!isSessionActive()) return;
      updateAttributes({ width: latestWidth });
    };

    dragCleanupRef.current?.();
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    dragCleanupRef.current = cleanupDrag;
  };

  const handleResizeKeyDown = (ev: React.KeyboardEvent) => {
    if (!editable || editor.isDestroyed || !editor.isEditable) return;
    const baseWidth =
      displayWidth ??
      Math.max(MIN_IMAGE_WIDTH, Math.round(frameRef.current?.getBoundingClientRect().width || 480));
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      ev.stopPropagation();
      const next = Math.min(MAX_IMAGE_WIDTH, baseWidth + 20);
      updateAttributes({ width: next });
    } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') {
      ev.preventDefault();
      ev.stopPropagation();
      const next = Math.max(MIN_IMAGE_WIDTH, baseWidth - 20);
      updateAttributes({ width: next });
    }
  };

  const handleReplaceUrlSubmit = (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!editable || editor.isDestroyed || !editor.isEditable || getEpoch() !== epoch) return;
    const trimmed = replaceUrl.trim();
    if (!isSafeImageUrl(trimmed)) {
      setReplaceError('URL hình ảnh không hợp lệ hoặc không an toàn (chỉ hỗ trợ https://, http:// hoặc /api/v1/uploads/...).');
      return;
    }
    updateAttributes({ src: trimmed });
    closeReplaceDialog();
  };

  const handleReplaceFileChange = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file || !editable || editor.isDestroyed || !editor.isEditable) return;
    const err = validateImageFile(file);
    if (err) {
      setReplaceError(err);
      useWorkspaceStore.getState().pushToast({ message: err, variant: 'error' });
      return;
    }

    const capturedEpoch = getEpoch();
    const capturedGen = sessionGenRef.current;
    const capturedUploadGen = ++replaceUploadGenRef.current;
    const isUploadStillValid = () =>
      mountedRef.current &&
      getEpoch() === capturedEpoch &&
      sessionGenRef.current === capturedGen &&
      replaceUploadGenRef.current === capturedUploadGen &&
      !editor.isDestroyed &&
      editor.isEditable;

    setUploadingReplace(true);
    setReplaceError(null);
    try {
      const res = await api.uploadImage(file);
      if (!isUploadStillValid()) return;
      updateAttributes({ src: res.upload.url, alt: res.upload.filename });
      setReplaceOpen(false);
    } catch (error) {
      if (!isUploadStillValid()) return;
      const msg = error instanceof Error ? error.message : 'Không thể tải ảnh lên.';
      setReplaceError(msg);
      useWorkspaceStore.getState().pushToast({ message: msg, variant: 'error' });
    } finally {
      if (
        mountedRef.current &&
        getEpoch() === capturedEpoch &&
        sessionGenRef.current === capturedGen &&
        replaceUploadGenRef.current === capturedUploadGen
      ) {
        setUploadingReplace(false);
      }
    }
  };

  return (
    <NodeViewWrapper as="figure" data-type="image-block" className="teamdesk-image-block my-4 max-w-full">
      <div
        ref={frameRef}
        style={{
          width: displayWidth ? `${displayWidth}px` : undefined,
          maxWidth: '100%'
        }}
        className={`teamdesk-image-frame group relative mx-auto max-w-full rounded-lg transition-shadow ${
          selected && editable ? 'ring-2 ring-accent' : ''
        }`}
      >
        {safeSrc ? (
          <img
            src={src}
            alt={alt || persistedCaption || 'Hình ảnh'}
            draggable={false}
            className="block h-auto w-full max-w-full rounded-lg border border-line object-contain"
          />
        ) : (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2.5 text-xs font-medium text-danger"
          >
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Không thể hiển thị hình ảnh: đường dẫn không hợp lệ hoặc bị chặn.</span>
          </div>
        )}

        {editable && (
          <>
            <div
              contentEditable={false}
              data-node-view-chrome="true"
              className="absolute right-2 top-2 z-10 flex items-center gap-1 rounded-lg border border-line bg-bg/90 p-1 shadow-sm backdrop-blur-sm opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100 transition-opacity"
            >
              <button
                type="button"
                aria-label="Đổi hình ảnh"
                title="Đổi URL hoặc tải ảnh thay thế"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  if (replaceOpen) {
                    closeReplaceDialog();
                  } else {
                    setReplaceUrl(src);
                    setReplaceError(null);
                    setReplaceOpen(true);
                  }
                }}
                className="inline-flex min-h-[32px] sm:min-h-0 items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-ink hover:bg-surface-hover"
              >
                <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Đổi ảnh</span>
              </button>
              <button
                type="button"
                aria-label="Xóa ảnh"
                title="Xóa ảnh"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => deleteNode()}
                className="inline-flex min-h-[32px] sm:min-h-0 items-center justify-center rounded p-1 text-danger hover:bg-danger-soft"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            {safeSrc && (
              <div
                contentEditable={false}
                data-node-view-chrome="true"
                role="slider"
                tabIndex={0}
                aria-label="Thay đổi kích thước ảnh"
                aria-valuemin={MIN_IMAGE_WIDTH}
                aria-valuemax={MAX_IMAGE_WIDTH}
                aria-valuenow={displayWidth ?? 480}
                title="Kéo để thay đổi kích thước ảnh"
                onMouseDown={startResizeDrag}
                onKeyDown={handleResizeKeyDown}
                className="teamdesk-image-resize-handle absolute right-1 top-1/2 z-10 flex h-12 w-3 -translate-y-1/2 cursor-ew-resize items-center justify-center rounded-full bg-bg/85 border border-line shadow-sm opacity-90 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 transition-opacity"
              >
                <span className="h-6 w-1 rounded-full bg-muted" aria-hidden="true" />
              </div>
            )}
          </>
        )}
      </div>

      {editable && replaceOpen && (
        <div
          contentEditable={false}
          data-node-view-chrome="true"
          role="dialog"
          aria-label="Thay thế hình ảnh"
          className="mx-auto mt-2 max-w-lg rounded-lg border border-line bg-bg p-2.5 shadow-md"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-ink">Thay thế hình ảnh</span>
            <button
              type="button"
              aria-label="Đóng khung thay thế ảnh"
              onClick={closeReplaceDialog}
              className="rounded p-1 text-muted hover:bg-surface-hover hover:text-ink"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <div className="mb-2 flex items-center gap-2">
            <input
              ref={replaceFileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              aria-label="Tải ảnh thay thế từ máy"
              className="hidden"
              onChange={(e) => void handleReplaceFileChange(e)}
            />
            <button
              type="button"
              disabled={uploadingReplace}
              onClick={() => replaceFileInputRef.current?.click()}
              className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
            >
              {uploadingReplace ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              <span>{uploadingReplace ? 'Đang tải lên...' : 'Tải ảnh từ máy'}</span>
            </button>
          </div>
          <form noValidate onSubmit={handleReplaceUrlSubmit} className="flex flex-wrap items-center gap-2">
            <input
              type="url"
              aria-label="URL ảnh thay thế"
              value={replaceUrl}
              onChange={(e) => {
                setReplaceUrl(e.target.value);
                if (replaceError) setReplaceError(null);
              }}
              placeholder="https://..."
              className="min-w-[180px] flex-1 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
            />
            <button
              type="submit"
              className="min-h-[36px] sm:min-h-0 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:bg-accent-hover"
            >
              Cập nhật
            </button>
          </form>
          {replaceError && (
            <div role="alert" className="mt-1.5 text-xs font-medium text-danger">
              {replaceError}
            </div>
          )}
        </div>
      )}

      {editable ? (
        <figcaption contentEditable={false} data-node-view-chrome="true" className="mt-1.5 text-center">
          <input
            type="text"
            aria-label="Chú thích ảnh"
            placeholder="Thêm chú thích cho ảnh..."
            value={captionDraft}
            onChange={(e) => setCaptionDraft(e.target.value)}
            onBlur={commitCaption}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitCaption();
                (e.currentTarget as HTMLInputElement).blur();
              }
            }}
            className="w-full max-w-full bg-transparent text-center text-xs text-muted placeholder:text-muted focus:text-ink focus:outline-none"
          />
        </figcaption>
      ) : persistedCaption.trim() ? (
        <figcaption className="mt-1.5 text-center text-xs text-muted">{persistedCaption}</figcaption>
      ) : null}
    </NodeViewWrapper>
  );
}

export const ImageBlockExtension = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (element: HTMLElement) => clampImageWidth(element.getAttribute('width')),
        renderHTML: (attributes: Record<string, unknown>) => {
          const w = clampImageWidth(attributes.width);
          return w ? { width: String(w) } : {};
        }
      },
      caption: {
        default: '',
        parseHTML: (element: HTMLElement) => element.getAttribute('data-caption') || '',
        renderHTML: (attributes: Record<string, unknown>) => {
          const c = typeof attributes.caption === 'string' ? attributes.caption.trim() : '';
          return c ? { 'data-caption': c } : {};
        }
      }
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(ImageBlockView, {
      stopEvent: stopNodeViewChromeEvent
    });
  }
}).configure({
  inline: false,
  allowBase64: false
});

export interface ImageInsertPanelProps {
  onInsertImage: (attrs: { src: string; alt?: string }) => void;
  onClose: () => void;
}

export function ImageInsertPanel({ onInsertImage, onClose }: ImageInsertPanelProps) {
  const [urlInput, setUrlInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      if (ev.defaultPrevented || useWorkspaceStore.getState().commandPaletteOpen) return;
      ev.preventDefault();
      ev.stopPropagation();
      onCloseRef.current();
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, []);

  const handleFileChange = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;

    const validationErr = validateImageFile(file);
    if (validationErr) {
      setError(validationErr);
      useWorkspaceStore.getState().pushToast({ message: validationErr, variant: 'error' });
      return;
    }

    setUploading(true);
    setError(null);
    try {
      const res = await api.uploadImage(file);
      if (!mountedRef.current) return;
      onInsertImage({ src: res.upload.url, alt: res.upload.filename });
      onClose();
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = err instanceof Error ? err.message : 'Không thể tải ảnh lên.';
      setError(msg);
      useWorkspaceStore.getState().pushToast({ message: msg, variant: 'error' });
    } finally {
      if (mountedRef.current) {
        setUploading(false);
      }
    }
  };

  const handleUrlSubmit = (ev: React.FormEvent) => {
    ev.preventDefault();
    const trimmed = urlInput.trim();
    if (!isSafeImageUrl(trimmed)) {
      setError('URL hình ảnh không hợp lệ hoặc không an toàn (chỉ hỗ trợ https://, http:// hoặc /api/v1/uploads/...; chặn SVG/javascript:/data:).');
      return;
    }
    setError(null);
    onInsertImage({ src: trimmed });
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-label="Chèn hình ảnh"
      className="mb-3 max-w-full rounded-xl border border-line bg-bg p-3 shadow-md"
    >
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
          <ImageIcon className="h-4 w-4 text-accent" aria-hidden="true" />
          <span>Chèn hình ảnh</span>
        </span>
        <button
          type="button"
          aria-label="Đóng khung chèn hình ảnh"
          onClick={onClose}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-ink"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            aria-label="Tải ảnh từ máy"
            onChange={(e) => void handleFileChange(e)}
            className="sr-only"
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-surface-hover disabled:opacity-50"
          >
            {uploading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" aria-hidden="true" />
            ) : (
              <Upload className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            )}
            <span>{uploading ? 'Đang tải ảnh lên...' : 'Chọn tệp ảnh'}</span>
          </button>
          <span className="text-[11px] text-muted">PNG, JPEG, GIF, WebP — tối đa 5 MiB</span>
        </div>

        <form noValidate onSubmit={handleUrlSubmit} className="flex flex-wrap items-center gap-2">
          <input
            autoFocus
            type="url"
            aria-label="URL hình ảnh"
            placeholder="https://..."
            value={urlInput}
            onChange={(e) => {
              setUrlInput(e.target.value);
              if (error) setError(null);
            }}
            className="min-w-[200px] flex-1 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
          />
          <button
            type="submit"
            disabled={uploading}
            className="min-h-[36px] sm:min-h-0 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-accent-hover disabled:opacity-50"
          >
            Chèn ảnh
          </button>
        </form>

        {error && (
          <div role="alert" className="flex items-start gap-1.5 text-xs font-medium text-danger">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}
      </div>
    </div>
  );
}
