import React, { useEffect, useRef, useState } from 'react';
import { mergeAttributes, Node } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps
} from '@tiptap/react';
import { Palette } from 'lucide-react';
import { ALLOWED_CALLOUT_COLORS, sanitizeCalloutColor } from '@teamdesk/shared';
import { EmojiIconPicker } from '../EmojiIconPicker';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { stopNodeViewChromeEvent, useEditorEditable, useEditorSession } from './nodeViewUtils';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    callout: {
      insertCallout: (attrs?: { icon?: string; color?: string }) => ReturnType;
    };
  }
}

export interface CalloutColorOption {
  key: string;
  label: string;
  swatchVar: string;
}

export const CALLOUT_COLOR_OPTIONS: CalloutColorOption[] = [
  { key: 'default', label: 'Mặc định', swatchVar: 'var(--callout-bg-default)' },
  { key: 'gray', label: 'Xám', swatchVar: 'var(--callout-bg-gray)' },
  { key: 'blue', label: 'Xanh dương', swatchVar: 'var(--callout-bg-blue)' },
  { key: 'green', label: 'Xanh lá', swatchVar: 'var(--callout-bg-green)' },
  { key: 'yellow', label: 'Vàng', swatchVar: 'var(--callout-bg-yellow)' },
  { key: 'orange', label: 'Cam', swatchVar: 'var(--callout-bg-orange)' },
  { key: 'red', label: 'Đỏ', swatchVar: 'var(--callout-bg-red)' },
  { key: 'purple', label: 'Tím', swatchVar: 'var(--callout-bg-purple)' },
  { key: 'pink', label: 'Hồng', swatchVar: 'var(--callout-bg-pink)' },
  { key: 'brown', label: 'Nâu', swatchVar: 'var(--callout-bg-brown)' }
].filter((opt) => ALLOWED_CALLOUT_COLORS.has(opt.key));

export function CalloutBlockView({ editor, node, updateAttributes }: ReactNodeViewProps) {
  const editable = useEditorEditable(editor);
  const { epoch } = useEditorSession();
  const icon = typeof node.attrs.icon === 'string' && node.attrs.icon.trim() ? node.attrs.icon.trim() : '💡';
  const color = sanitizeCalloutColor(node.attrs.color);

  const [emojiOpen, setEmojiOpen] = useState(false);
  const [colorOpen, setColorOpen] = useState(false);

  const iconBtnRef = useRef<HTMLButtonElement | null>(null);
  const colorBtnRef = useRef<HTMLButtonElement | null>(null);
  const colorPopoverRef = useRef<HTMLDivElement | null>(null);
  const prevEpochRef = useRef(epoch);

  useEffect(() => {
    const epochChanged = prevEpochRef.current !== epoch;
    prevEpochRef.current = epoch;
    if (epochChanged || !editable) {
      setEmojiOpen(false);
      setColorOpen(false);
    }
  }, [epoch, editable]);

  useEffect(() => {
    if (!colorOpen) return;
    const handleMouseDown = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (!target) return;
      if (colorPopoverRef.current?.contains(target) || colorBtnRef.current?.contains(target)) {
        return;
      }
      setColorOpen(false);
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (ev.defaultPrevented || useWorkspaceStore.getState().commandPaletteOpen) return;
        ev.preventDefault();
        ev.stopPropagation();
        setColorOpen(false);
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [colorOpen]);

  return (
    <NodeViewWrapper
      as="div"
      data-type="callout"
      data-callout-color={color}
      data-callout-icon={icon}
      className="teamdesk-callout relative flex items-start gap-2.5"
    >
      <div contentEditable={false} data-node-view-chrome="true" className="relative shrink-0 pt-0.5">
        {editable ? (
          <>
            <button
              ref={iconBtnRef}
              type="button"
              aria-label="Đổi biểu tượng Callout"
              aria-expanded={emojiOpen}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setColorOpen(false);
                setEmojiOpen((o) => !o);
              }}
              className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-md text-lg leading-none transition-colors hover:bg-surface-hover"
            >
              <span aria-hidden="true">{icon}</span>
            </button>
            <EmojiIconPicker
              open={emojiOpen}
              value={icon}
              triggerRef={iconBtnRef}
              onSelect={(next) => {
                if (!editable || editor.isDestroyed || !editor.isEditable) return;
                updateAttributes({ icon: next ?? '💡' });
                setEmojiOpen(false);
              }}
              onClose={() => setEmojiOpen(false)}
            />
          </>
        ) : (
          <span
            aria-hidden="true"
            className="inline-flex h-7 w-7 items-center justify-center text-lg leading-none select-none"
          >
            {icon}
          </span>
        )}
      </div>

      <NodeViewContent className="teamdesk-callout-content min-w-0 flex-1" />

      {editable && (
        <div contentEditable={false} data-node-view-chrome="true" className="relative shrink-0">
          <button
            ref={colorBtnRef}
            type="button"
            aria-label="Đổi màu nền Callout"
            aria-expanded={colorOpen}
            title="Đổi màu nền Callout"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setEmojiOpen(false);
              setColorOpen((o) => !o);
            }}
            className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-hover hover:text-ink"
          >
            <Palette className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          {colorOpen && (
            <div
              ref={colorPopoverRef}
              role="dialog"
              aria-label="Chọn màu nền Callout"
              className="absolute right-0 top-full z-50 mt-1.5 w-56 max-w-[calc(100vw-2rem)] rounded-xl border border-line bg-bg p-2 shadow-lg"
            >
              <div className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
                Màu nền Callout
              </div>
              <div className="grid grid-cols-2 gap-1">
                {CALLOUT_COLOR_OPTIONS.map((opt) => {
                  const selected = color === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      aria-pressed={selected}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        if (!editable || editor.isDestroyed || !editor.isEditable) return;
                        updateAttributes({ color: opt.key });
                        setColorOpen(false);
                      }}
                      className={`flex min-h-[36px] sm:min-h-0 items-center gap-2 rounded-md border px-2 py-1 text-left text-xs font-medium transition-colors ${
                        selected
                          ? 'border-accent bg-accent-soft text-accent'
                          : 'border-transparent text-ink hover:bg-surface-hover'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className="h-3.5 w-3.5 shrink-0 rounded-full border border-line"
                        style={{ backgroundColor: opt.swatchVar }}
                      />
                      <span className="truncate">{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </NodeViewWrapper>
  );
}

export const CalloutBlock = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,

  addAttributes() {
    return {
      icon: {
        default: '💡',
        parseHTML: (element: HTMLElement) => element.getAttribute('data-callout-icon') || '💡',
        renderHTML: (attributes: Record<string, unknown>) => ({
          'data-callout-icon': typeof attributes.icon === 'string' && attributes.icon.trim() ? attributes.icon.trim().slice(0, 16) : '💡'
        })
      },
      color: {
        default: 'default',
        parseHTML: (element: HTMLElement) => sanitizeCalloutColor(element.getAttribute('data-callout-color')),
        renderHTML: (attributes: Record<string, unknown>) => ({
          'data-callout-color': sanitizeCalloutColor(attributes.color)
        })
      }
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="callout"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'callout' }), 0];
  },

  addCommands() {
    return {
      insertCallout:
        (attrs) =>
        ({ state, dispatch }) => {
          const { schema, selection } = state;
          const calloutType = schema.nodes.callout;
          const paragraphType = schema.nodes.paragraph;
          if (!calloutType || !paragraphType) return false;

          const node = calloutType.create(
            {
              icon: attrs?.icon?.trim() ? attrs.icon.trim().slice(0, 16) : '💡',
              color: sanitizeCalloutColor(attrs?.color)
            },
            [paragraphType.create()]
          );

          const { $from } = selection;
          const tr = state.tr;
          let insertPos = selection.from;

          if ($from.parent.type === paragraphType && $from.parent.content.size === 0 && $from.depth >= 1) {
            const paraFrom = $from.before($from.depth);
            const paraTo = $from.after($from.depth);
            tr.replaceWith(paraFrom, paraTo, node);
            insertPos = paraFrom;
          } else {
            tr.replaceSelectionWith(node);
            insertPos = Math.max(0, tr.selection.from - node.nodeSize);
          }

          const targetPos = Math.min(tr.doc.content.size, insertPos + 2);
          tr.setSelection(TextSelection.near(tr.doc.resolve(targetPos)));
          if (dispatch) dispatch(tr.scrollIntoView());
          return true;
        }
    };
  },

  addKeyboardShortcuts() {
    return {
      'Mod-Enter': () => {
        const { state } = this.editor;
        const { $from } = state.selection;
        for (let d = $from.depth; d > 0; d--) {
          if ($from.node(d).type.name === 'callout') {
            const afterCallout = $from.after(d);
            const paragraphType = state.schema.nodes.paragraph;
            if (!paragraphType) return false;
            const tr = state.tr.insert(afterCallout, paragraphType.create());
            tr.setSelection(TextSelection.near(tr.doc.resolve(afterCallout + 1)));
            this.editor.view.dispatch(tr.scrollIntoView());
            return true;
          }
        }
        return false;
      },
      Backspace: () => {
        const { state } = this.editor;
        const { $from, empty } = state.selection;
        if (!empty || $from.parentOffset !== 0 || $from.parent.content.size > 0) return false;
        let calloutDepth = -1;
        for (let d = $from.depth; d > 0; d--) {
          if ($from.node(d).type.name === 'callout') {
            calloutDepth = d;
            break;
          }
        }
        if (calloutDepth === -1) return false;
        const calloutNode = $from.node(calloutDepth);
        if (calloutNode.childCount !== 1 || calloutNode.textContent.trim().length > 0) return false;
        const paragraphType = state.schema.nodes.paragraph;
        if (!paragraphType) return false;
        const from = $from.before(calloutDepth);
        const to = $from.after(calloutDepth);
        const tr = state.tr.replaceWith(from, to, paragraphType.create());
        tr.setSelection(TextSelection.near(tr.doc.resolve(from + 1)));
        this.editor.view.dispatch(tr.scrollIntoView());
        return true;
      }
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(CalloutBlockView, {
      stopEvent: stopNodeViewChromeEvent
    });
  }
});
