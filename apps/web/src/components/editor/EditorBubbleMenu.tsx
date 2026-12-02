import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isNodeSelection, isTextSelection, posToDOMRect } from '@tiptap/core';
import { AllSelection, TextSelection } from '@tiptap/pm/state';
import { useEditorState, type Editor } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import {
  Bold,
  ChevronDown,
  Code,
  Italic,
  Link2,
  MessageSquarePlus,
  Palette,
  Strikethrough,
  Underline
} from 'lucide-react';
import { isSafeLinkUrl } from '@teamdesk/shared';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import {
  BLOCK_TURN_INTO_OPTIONS,
  EDITOR_HIGHLIGHT_COLOR_OPTIONS,
  EDITOR_TEXT_COLOR_OPTIONS,
  getActiveBlockTypeLabel,
  turnBlockInto
} from './blockTransforms';
import { useEditorSession } from './nodeViewUtils';

export interface EditorBubbleMenuProps {
  editor: Editor;
  readOnly: boolean;
  slashOpenRef: React.RefObject<boolean>;
  mentionOpenRef: React.RefObject<boolean>;
  onCreateInlineComment?: (selection: { text: string; from: number; to: number }) => void;
}

type ActiveSubmenu = null | 'turnInto' | 'color' | 'link';

export function EditorBubbleMenu({
  editor,
  readOnly,
  slashOpenRef,
  mentionOpenRef,
  onCreateInlineComment
}: EditorBubbleMenuProps) {
  const { epoch } = useEditorSession();
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  const [activeSubmenu, setActiveSubmenu] = useState<ActiveSubmenu>(null);
  const [linkInput, setLinkInput] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const linkInputRef = useRef<HTMLInputElement | null>(null);
  const bubbleElRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setActiveSubmenu(null);
    setLinkError(null);
  }, [epoch, readOnly]);

  // Capture-phase Escape stacking: closes active BubbleMenu sub-popover without closing SidePeekDrawer,
  // while yielding to CommandPalette whenever commandPaletteOpen is true.
  useEffect(() => {
    if (activeSubmenu === null) return;
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      if (ev.defaultPrevented || useWorkspaceStore.getState().commandPaletteOpen) return;
      ev.preventDefault();
      ev.stopPropagation();
      setActiveSubmenu(null);
      setLinkError(null);
      if (!editor.isDestroyed) {
        editor.view.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [activeSubmenu, editor]);

  const handleMenuShow = useCallback(() => {
    // TipTap v3 BubbleMenu initializes menuEl.style.position = 'absolute' before updatePosition();
    // switch to 'fixed' synchronously in onShow so @floating-ui/dom computes viewport coords against window.
    if (bubbleElRef.current) {
      bubbleElRef.current.style.position = 'fixed';
    }
  }, []);

  const handleMenuHide = useCallback(() => {
    setActiveSubmenu(null);
    setLinkError(null);
  }, []);

  const bubbleOptions = useMemo(
    () => ({
      strategy: 'fixed' as const,
      placement: 'top' as const,
      offset: 8,
      flip: { padding: 8 },
      shift: { padding: 8, crossAxis: true },
      onShow: handleMenuShow,
      onHide: handleMenuHide
    }),
    [handleMenuShow, handleMenuHide]
  );

  const getReferencedVirtualElement = useCallback(() => {
    if (editor.isDestroyed) return null;
    const { view, state } = editor;
    const { selection, doc } = state;

    if (typeof window !== 'undefined') {
      const domSel = window.getSelection();
      if (domSel && domSel.rangeCount > 0 && !domSel.isCollapsed) {
        const range = domSel.getRangeAt(0);
        if (view.dom.contains(range.commonAncestorContainer)) {
          const rect = range.getBoundingClientRect();
          if (rect.width > 0 || rect.height > 0) {
            return {
              getBoundingClientRect: () => rect,
              getClientRects: () => Array.from(range.getClientRects())
            };
          }
        }
      }
    }

    let from = selection.from;
    let to = selection.to;
    if (selection instanceof AllSelection && doc.content.size >= 2) {
      from = TextSelection.atStart(doc).from;
      to = TextSelection.atEnd(doc).to;
    }
    const rect = posToDOMRect(view, from, to);
    return {
      getBoundingClientRect: () => rect,
      getClientRects: () => [rect]
    };
  }, [editor]);

  const shouldShow = useCallback(
    ({
      editor: ed,
      view,
      state,
      element,
      from,
      to
    }: {
      editor: Editor;
      element: HTMLElement;
      view: Editor['view'];
      state: Editor['state'];
      from: number;
      to: number;
    }) => {
      if (readOnlyRef.current || !ed.isEditable) return false;
      if (slashOpenRef.current || mentionOpenRef.current) return false;
      const { selection, doc } = state;
      if (selection.empty || isNodeSelection(selection)) return false;
      const isTextOrAll = isTextSelection(selection) || selection instanceof AllSelection;
      if (!isTextOrAll) return false;
      if (doc.textBetween(from, to).length === 0) return false;
      if (ed.isActive('codeBlock')) return false;
      const isChildOfMenu = Boolean(
        element && document.activeElement && element.contains(document.activeElement)
      );
      const hasEditorFocus = view.hasFocus();
      return hasEditorFocus || isChildOfMenu;
    },
    [slashOpenRef, mentionOpenRef]
  );

  const activeState = useEditorState({
    editor,
    selector: ({ editor: ed }) => {
      if (!ed || ed.isDestroyed) {
        return {
          blockLabel: 'Văn bản',
          bold: false,
          italic: false,
          underline: false,
          strike: false,
          code: false,
          link: false,
          textColor: null as string | null,
          highlightColor: null as string | null
        };
      }
      const textColorAttr = ed.getAttributes('textStyle').color;
      const highlightColorAttr = ed.getAttributes('highlight').color;
      return {
        blockLabel: getActiveBlockTypeLabel(ed),
        bold: ed.isActive('bold'),
        italic: ed.isActive('italic'),
        underline: ed.isActive('underline'),
        strike: ed.isActive('strike'),
        code: ed.isActive('code'),
        link: ed.isActive('link'),
        textColor: typeof textColorAttr === 'string' ? textColorAttr : null,
        highlightColor: typeof highlightColorAttr === 'string' ? highlightColorAttr : null
      };
    }
  });

  const handleOpenLinkSubmenu = () => {
    if (activeSubmenu === 'link') {
      setActiveSubmenu(null);
      setLinkError(null);
      return;
    }
    const existingHref = (editor.getAttributes('link').href as string | undefined) ?? '';
    setLinkInput(existingHref);
    setLinkError(null);
    setActiveSubmenu('link');
    window.setTimeout(() => {
      linkInputRef.current?.focus();
    }, 0);
  };

  const handleApplyLink = (e: React.FormEvent) => {
    e.preventDefault();
    if (editor.isDestroyed || !editor.isEditable) return;
    const trimmed = linkInput.trim();
    if (!trimmed) {
      if (editor.isActive('link')) {
        editor.chain().focus().unsetLink().run();
      }
      setLinkError(null);
      setActiveSubmenu(null);
      return;
    }
    if (!isSafeLinkUrl(trimmed)) {
      setLinkError('URL không hợp lệ hoặc không an toàn (chỉ hỗ trợ https://, http://, mailto:, / hoặc #).');
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: trimmed }).run();
    setLinkError(null);
    setActiveSubmenu(null);
  };

  const handleCreateComment = () => {
    if (!onCreateInlineComment || editor.isDestroyed) return;
    const { from, to } = editor.state.selection;
    const text = editor.state.doc.textBetween(from, to, ' ').trim();
    setActiveSubmenu(null);
    onCreateInlineComment({ text, from, to });
  };

  if (readOnly) {
    return null;
  }

  return (
    <BubbleMenu
      ref={bubbleElRef}
      editor={editor}
      pluginKey="teamdeskBubbleMenu"
      updateDelay={0}
      shouldShow={shouldShow}
      getReferencedVirtualElement={getReferencedVirtualElement}
      options={bubbleOptions}
      className="z-50 max-w-[calc(100vw-16px)]"
    >
      <div className="relative flex flex-col items-start gap-1.5">
        <div
          role="toolbar"
          aria-label="Thanh định dạng nổi"
          data-testid="editor-bubble-menu"
          className="flex max-w-[calc(100vw-16px)] flex-wrap items-center gap-0.5 rounded-xl border border-line bg-bg p-1 shadow-xl"
        >
          {/* Turn Into trigger */}
          <button
            type="button"
            aria-label="Chuyển đổi khối"
            aria-expanded={activeSubmenu === 'turnInto'}
            title="Chuyển đổi loại khối"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setActiveSubmenu((cur) => (cur === 'turnInto' ? null : 'turnInto'))}
            className={`inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors ${
              activeSubmenu === 'turnInto'
                ? 'bg-accent-soft text-accent'
                : 'text-ink hover:bg-surface-hover'
            }`}
          >
            <span className="max-w-[96px] truncate">{activeState.blockLabel}</span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
          </button>

          <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />

          {/* Inline Marks: B / I / U / S / Code */}
          <button
            type="button"
            aria-label="Đậm"
            aria-pressed={activeState.bold}
            title="Đậm"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().toggleBold().run()}
            className={`inline-flex h-8 w-8 items-center justify-center rounded-md text-sm transition-colors ${
              activeState.bold ? 'bg-accent text-white' : 'text-ink hover:bg-surface-hover'
            }`}
          >
            <Bold className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            aria-label="Nghiêng"
            aria-pressed={activeState.italic}
            title="Nghiêng"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().toggleItalic().run()}
            className={`inline-flex h-8 w-8 items-center justify-center rounded-md text-sm transition-colors ${
              activeState.italic ? 'bg-accent text-white' : 'text-ink hover:bg-surface-hover'
            }`}
          >
            <Italic className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            aria-label="Gạch chân"
            aria-pressed={activeState.underline}
            title="Gạch chân"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().toggleUnderline().run()}
            className={`inline-flex h-8 w-8 items-center justify-center rounded-md text-sm transition-colors ${
              activeState.underline ? 'bg-accent text-white' : 'text-ink hover:bg-surface-hover'
            }`}
          >
            <Underline className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            aria-label="Gạch ngang"
            aria-pressed={activeState.strike}
            title="Gạch ngang"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().toggleStrike().run()}
            className={`inline-flex h-8 w-8 items-center justify-center rounded-md text-sm transition-colors ${
              activeState.strike ? 'bg-accent text-white' : 'text-ink hover:bg-surface-hover'
            }`}
          >
            <Strikethrough className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            aria-label="Code inline"
            aria-pressed={activeState.code}
            title="Code inline"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().toggleCode().run()}
            className={`inline-flex h-8 w-8 items-center justify-center rounded-md text-sm transition-colors ${
              activeState.code ? 'bg-accent text-white' : 'text-ink hover:bg-surface-hover'
            }`}
          >
            <Code className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />

          {/* Text Color & Highlight trigger */}
          <button
            type="button"
            aria-label="Màu chữ và màu nền"
            aria-expanded={activeSubmenu === 'color'}
            title="Màu chữ & đánh dấu"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setActiveSubmenu((cur) => (cur === 'color' ? null : 'color'))}
            className={`inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors ${
              activeSubmenu === 'color' || activeState.textColor || activeState.highlightColor
                ? 'bg-accent-soft text-accent'
                : 'text-ink hover:bg-surface-hover'
            }`}
          >
            <Palette className="h-3.5 w-3.5" aria-hidden="true" />
            <ChevronDown className="h-3 w-3 text-muted" aria-hidden="true" />
          </button>

          {/* Link trigger */}
          <button
            type="button"
            aria-label="Chèn liên kết"
            aria-pressed={activeState.link || activeSubmenu === 'link'}
            title="Chèn liên kết"
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleOpenLinkSubmenu}
            className={`inline-flex h-8 w-8 items-center justify-center rounded-md text-sm transition-colors ${
              activeState.link || activeSubmenu === 'link'
                ? 'bg-accent text-white'
                : 'text-ink hover:bg-surface-hover'
            }`}
          >
            <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          {/* Optional Inline Comment trigger (distinct aria-label so CommentThread's "Bình luận" stays unique) */}
          {onCreateInlineComment && (
            <>
              <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />
              <button
                type="button"
                aria-label="Bình luận đoạn chọn"
                title="Bình luận đoạn chọn"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleCreateComment}
                className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-ink transition-colors hover:bg-surface-hover"
              >
                <MessageSquarePlus className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                <span className="hidden sm:inline">Bình luận</span>
              </button>
            </>
          )}
        </div>

        {/* Sub-popover: Turn Into */}
        {activeSubmenu === 'turnInto' && (
          <div
            role="menu"
            aria-label="Chọn loại khối"
            className="w-52 max-w-[calc(100vw-16px)] max-h-64 overflow-y-auto rounded-xl border border-line bg-bg p-1 shadow-xl"
          >
            {BLOCK_TURN_INTO_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="menuitem"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    turnBlockInto(editor, opt.id);
                    setActiveSubmenu(null);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-ink transition-colors hover:bg-surface-hover"
                >
                  <Icon className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                  <span className="truncate">{opt.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Sub-popover: Text Color & Highlight */}
        {activeSubmenu === 'color' && (
          <div
            role="dialog"
            aria-label="Chọn màu chữ và đánh dấu"
            className="w-64 max-w-[calc(100vw-16px)] space-y-2.5 rounded-xl border border-line bg-bg p-2.5 shadow-xl"
          >
            <div>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
                Màu chữ
              </div>
              <div className="grid grid-cols-5 gap-1">
                {EDITOR_TEXT_COLOR_OPTIONS.map((opt) => {
                  const selected =
                    opt.value === null ? !activeState.textColor : activeState.textColor === opt.value;
                  return (
                    <button
                      key={`text-${opt.key}`}
                      type="button"
                      aria-label={`Màu chữ ${opt.label}`}
                      aria-pressed={selected}
                      title={opt.label}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        if (opt.value === null) {
                          editor.chain().focus().unsetColor().run();
                        } else {
                          editor.chain().focus().setColor(opt.value).run();
                        }
                        setActiveSubmenu(null);
                      }}
                      className={`inline-flex h-8 w-full items-center justify-center rounded-md border text-xs font-bold transition-colors ${
                        selected
                          ? 'border-accent bg-accent-soft'
                          : 'border-line bg-surface hover:bg-surface-hover'
                      }`}
                      style={{ color: opt.swatchVar }}
                    >
                      A
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
                Màu đánh dấu
              </div>
              <div className="grid grid-cols-5 gap-1">
                {EDITOR_HIGHLIGHT_COLOR_OPTIONS.map((opt) => {
                  const selected =
                    opt.value === null
                      ? !activeState.highlightColor
                      : activeState.highlightColor === opt.value;
                  return (
                    <button
                      key={`hl-${opt.key}`}
                      type="button"
                      aria-label={`Màu đánh dấu ${opt.label}`}
                      aria-pressed={selected}
                      title={opt.label}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        if (opt.value === null) {
                          editor.chain().focus().unsetHighlight().run();
                        } else {
                          editor.chain().focus().setHighlight({ color: opt.value }).run();
                        }
                        setActiveSubmenu(null);
                      }}
                      className={`inline-flex h-8 w-full items-center justify-center rounded-md border text-xs font-semibold text-ink transition-colors ${
                        selected ? 'border-accent ring-1 ring-accent' : 'border-line hover:border-border-ui'
                      }`}
                      style={{
                        backgroundColor: opt.value === null ? 'var(--color-bg)' : opt.swatchVar
                      }}
                    >
                      A
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* Sub-popover: Link form (kept inside BubbleMenu DOM so focusing <input> keeps BubbleMenu open) */}
        {activeSubmenu === 'link' && (
          <form
            noValidate
            onSubmit={handleApplyLink}
            className="flex w-72 max-w-[calc(100vw-16px)] flex-wrap items-center gap-1.5 rounded-xl border border-line bg-bg p-2 shadow-xl"
          >
            <input
              ref={linkInputRef}
              type="url"
              value={linkInput}
              onChange={(e) => {
                setLinkInput(e.target.value);
                if (linkError) setLinkError(null);
              }}
              placeholder="https://..."
              aria-label="URL liên kết"
              className="min-w-[160px] flex-1 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
            />
            <button
              type="submit"
              className="min-h-[32px] rounded-md bg-accent px-2.5 py-1 text-xs font-semibold text-white hover:bg-accent-hover"
            >
              Áp dụng
            </button>
            {activeState.link && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  editor.chain().focus().unsetLink().run();
                  setLinkError(null);
                  setActiveSubmenu(null);
                }}
                className="min-h-[32px] rounded-md border border-line px-2 py-1 text-xs font-medium text-muted hover:bg-surface-hover hover:text-ink"
              >
                Gỡ liên kết
              </button>
            )}
            {linkError && (
              <div role="alert" className="w-full text-xs font-medium text-danger">
                {linkError}
              </div>
            )}
          </form>
        )}
      </div>
    </BubbleMenu>
  );
}
