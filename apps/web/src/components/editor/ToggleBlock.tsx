import React, { useEffect, useState } from 'react';
import { InputRule, mergeAttributes, Node } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps
} from '@tiptap/react';
import { ChevronRight } from 'lucide-react';
import { sanitizeBlockBgColor } from '@teamdesk/shared';
import { stopNodeViewChromeEvent, useEditorEditable, useEditorSession } from './nodeViewUtils';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    details: {
      insertToggle: () => ReturnType;
    };
  }
}

export function ToggleBlockView({ editor, node, updateAttributes }: ReactNodeViewProps) {
  const editable = useEditorEditable(editor);
  const { epoch } = useEditorSession();
  const persistedOpen = Boolean(node.attrs.open ?? true);
  const [localOpen, setLocalOpen] = useState<boolean>(persistedOpen);

  useEffect(() => {
    setLocalOpen(persistedOpen);
  }, [persistedOpen, epoch]);

  const isOpen = editable ? persistedOpen : localOpen;

  const handleToggle = () => {
    if (editable) {
      if (!editor.isDestroyed && editor.isEditable) {
        updateAttributes({ open: !isOpen });
      }
    } else {
      // Readers on viewer/locked pages can expand/collapse locally without mutating document JSON
      setLocalOpen((prev) => !prev);
    }
  };

  const blockBg = sanitizeBlockBgColor(node.attrs.backgroundColor);

  return (
    <NodeViewWrapper
      as="div"
      data-type="details"
      data-open={isOpen ? 'true' : 'false'}
      data-block-bg={blockBg ?? undefined}
      className="teamdesk-toggle-block flex items-start gap-1.5 rounded-lg py-0.5"
    >
      <div contentEditable={false} data-node-view-chrome="true" className="shrink-0 pt-0.5">
        <button
          type="button"
          aria-expanded={isOpen}
          aria-label={isOpen ? 'Thu gọn khối ẩn/hiện' : 'Mở rộng khối ẩn/hiện'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleToggle}
          className="inline-flex h-7 w-7 sm:h-6 sm:w-6 items-center justify-center rounded text-muted transition-colors hover:bg-surface-hover hover:text-ink"
        >
          <ChevronRight
            className={`h-4 w-4 transition-transform duration-150 ${isOpen ? 'rotate-90' : ''}`}
            aria-hidden="true"
          />
        </button>
      </div>
      <NodeViewContent className="teamdesk-toggle-inner min-w-0 flex-1" />
    </NodeViewWrapper>
  );
}

export const ToggleDetails = Node.create({
  name: 'details',
  group: 'block',
  content: 'detailsSummary detailsContent',
  defining: true,
  isolating: false,

  addAttributes() {
    return {
      open: {
        default: true,
        parseHTML: (element: HTMLElement) => {
          const dataOpen = element.getAttribute('data-open');
          if (dataOpen === 'false') return false;
          if (dataOpen === 'true') return true;
          if (element.tagName === 'DETAILS') return element.hasAttribute('open');
          return true;
        },
        renderHTML: (attributes: Record<string, unknown>) => ({
          'data-open': String(Boolean(attributes.open))
        })
      }
    };
  },

  parseHTML() {
    return [{ tag: 'details' }, { tag: 'div[data-type="details"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'details' }), 0];
  },

  addCommands() {
    return {
      insertToggle:
        () =>
        ({ state, dispatch }) => {
          const { schema, selection } = state;
          const detailsType = schema.nodes.details;
          const summaryType = schema.nodes.detailsSummary;
          const contentType = schema.nodes.detailsContent;
          const paragraphType = schema.nodes.paragraph;
          if (!detailsType || !summaryType || !contentType || !paragraphType) return false;

          const detailsNode = detailsType.create(
            { open: true },
            [summaryType.create(), contentType.create(null, [paragraphType.create()])]
          );

          const { $from } = selection;
          const tr = state.tr;
          let insertPos = selection.from;

          if ($from.parent.type === paragraphType && $from.parent.content.size === 0 && $from.depth >= 1) {
            const paraFrom = $from.before($from.depth);
            const paraTo = $from.after($from.depth);
            tr.replaceWith(paraFrom, paraTo, detailsNode);
            insertPos = paraFrom;
          } else {
            tr.replaceSelectionWith(detailsNode);
            insertPos = Math.max(0, tr.selection.from - detailsNode.nodeSize);
          }

          // Place caret inside detailsSummary (+2 steps into details -> detailsSummary)
          const targetPos = Math.min(tr.doc.content.size, insertPos + 2);
          tr.setSelection(TextSelection.near(tr.doc.resolve(targetPos)));
          if (dispatch) dispatch(tr.scrollIntoView());
          return true;
        }
    };
  },

  addInputRules() {
    return [
      new InputRule({
        find: /^>\s$/,
        handler: ({ state, range }) => {
          const { schema } = state;
          const $from = state.doc.resolve(range.from);
          if ($from.parent.type.name !== 'paragraph') return null;
          if (range.from !== $from.start()) return null;

          // Do not trigger inside codeBlock or detailsSummary
          for (let d = $from.depth; d > 0; d--) {
            const name = $from.node(d).type.name;
            if (name === 'codeBlock' || name === 'detailsSummary') return null;
          }

          const detailsType = schema.nodes.details;
          const summaryType = schema.nodes.detailsSummary;
          const contentType = schema.nodes.detailsContent;
          const paragraphType = schema.nodes.paragraph;
          if (!detailsType || !summaryType || !contentType || !paragraphType) return null;

          const paraFrom = $from.before($from.depth);
          const paraTo = $from.after($from.depth);
          const remainingContent = $from.parent.content.cut(range.to - $from.start());
          const detailsNode = detailsType.create(
            { open: true },
            [summaryType.create(null, remainingContent), contentType.create(null, [paragraphType.create()])]
          );

          state.tr.replaceWith(paraFrom, paraTo, detailsNode);
          const targetPos = Math.min(state.tr.doc.content.size, paraFrom + 2);
          state.tr.setSelection(TextSelection.near(state.tr.doc.resolve(targetPos)));
        }
      })
    ];
  },

  addKeyboardShortcuts() {
    return {
      'Mod-Enter': () => {
        const { state } = this.editor;
        const { $from } = state.selection;
        for (let d = $from.depth; d > 0; d--) {
          if ($from.node(d).type.name === 'details') {
            const afterDetails = $from.after(d);
            const paragraphType = state.schema.nodes.paragraph;
            if (!paragraphType) return false;
            const tr = state.tr.insert(afterDetails, paragraphType.create());
            tr.setSelection(TextSelection.near(tr.doc.resolve(afterDetails + 1)));
            this.editor.view.dispatch(tr.scrollIntoView());
            return true;
          }
        }
        return false;
      }
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(ToggleBlockView, {
      stopEvent: stopNodeViewChromeEvent
    });
  }
});

export const ToggleSummary = Node.create({
  name: 'detailsSummary',
  content: 'inline*',
  defining: true,
  isolating: true,

  parseHTML() {
    return [{ tag: 'summary' }, { tag: 'div[data-type="detailsSummary"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'detailsSummary', class: 'teamdesk-toggle-summary' }), 0];
  },

  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { state } = this.editor;
        const { $from } = state.selection;
        if ($from.parent.type.name !== 'detailsSummary') return false;

        let detailsDepth = -1;
        for (let d = $from.depth; d > 0; d--) {
          if ($from.node(d).type.name === 'details') {
            detailsDepth = d;
            break;
          }
        }
        if (detailsDepth === -1) return false;

        const detailsNode = $from.node(detailsDepth);
        const isOpen = Boolean(detailsNode.attrs.open ?? true);
        if (isOpen) {
          // Move cursor into start of sibling detailsContent
          const afterSummary = $from.after($from.depth);
          const targetPos = Math.min(state.doc.content.size, afterSummary + 2);
          const tr = state.tr.setSelection(TextSelection.near(state.doc.resolve(targetPos)));
          this.editor.view.dispatch(tr.scrollIntoView());
          return true;
        }

        // Closed toggle: insert paragraph right after details node
        const paragraphType = state.schema.nodes.paragraph;
        if (!paragraphType) return false;
        const afterDetails = $from.after(detailsDepth);
        const tr = state.tr.insert(afterDetails, paragraphType.create());
        tr.setSelection(TextSelection.near(tr.doc.resolve(afterDetails + 1)));
        this.editor.view.dispatch(tr.scrollIntoView());
        return true;
      },

      Backspace: () => {
        const { state } = this.editor;
        const { $from, empty } = state.selection;
        if (!empty || $from.parent.type.name !== 'detailsSummary' || $from.parentOffset !== 0) {
          return false;
        }
        if ($from.parent.content.size > 0) return false;

        let detailsDepth = -1;
        for (let d = $from.depth; d > 0; d--) {
          if ($from.node(d).type.name === 'details') {
            detailsDepth = d;
            break;
          }
        }
        if (detailsDepth === -1) return false;

        const detailsNode = $from.node(detailsDepth);
        const contentNode = detailsNode.childCount >= 2 ? detailsNode.child(1) : null;
        const isContentEmpty = !contentNode || contentNode.textContent.trim().length === 0;
        if (!isContentEmpty) return false;

        const paragraphType = state.schema.nodes.paragraph;
        if (!paragraphType) return false;
        const detailsFrom = $from.before(detailsDepth);
        const detailsTo = $from.after(detailsDepth);
        const tr = state.tr.replaceWith(detailsFrom, detailsTo, paragraphType.create());
        tr.setSelection(TextSelection.near(tr.doc.resolve(detailsFrom + 1)));
        this.editor.view.dispatch(tr.scrollIntoView());
        return true;
      }
    };
  }
});

export const ToggleContent = Node.create({
  name: 'detailsContent',
  content: 'block+',
  defining: true,
  isolating: true,

  parseHTML() {
    return [{ tag: 'div[data-type="detailsContent"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'detailsContent', class: 'teamdesk-toggle-content' }), 0];
  }
});
