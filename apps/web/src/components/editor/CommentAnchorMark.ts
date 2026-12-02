import { Mark, mergeAttributes, type Editor } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { MAX_COMMENT_ANCHORS_PER_TEXT_NODE, sanitizeCommentAnchorId } from '@teamdesk/shared';

export interface CommentDraftRange {
  from: number;
  to: number;
}

export interface CommentAnchorStorage {
  activeAnchorId: string | null;
  resolvedAnchorIds: ReadonlySet<string>;
  listeners: Set<() => void>;
  syncAll: () => void;
}

export const commentDraftHighlightPluginKey = new PluginKey<CommentDraftRange | null>(
  'teamdeskCommentDraftHighlight'
);

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    commentAnchor: {
      setCommentAnchor: (options: {
        anchorId: string;
        from?: number;
        to?: number;
      }) => ReturnType;
      removeCommentAnchor: (anchorId: string) => ReturnType;
    };
  }
}

/**
 * Generates a collision-resistant safe comment anchor ID compatible with
 * packages/shared `isSafeCommentAnchorId` (works even on non-HTTPS LAN origins).
 */
export function generateCommentAnchorId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `anc_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  }
  const timePart = Date.now().toString(36);
  const randPart = Math.random().toString(36).slice(2, 10).padEnd(8, '0');
  return `anc_${timePart}_${randPart}`;
}

function getCommentAnchorStorage(editor: Editor): CommentAnchorStorage | null {
  const storageMap = editor.storage as unknown as Record<string, CommentAnchorStorage | undefined>;
  return storageMap.commentAnchor ?? null;
}

/**
 * Syncs dynamic active/resolved visual attributes onto rendered MarkView <span> elements
 * with zero ProseMirror docChanged transactions, zero Yjs updates, and zero DOMObserver churn.
 */
export function syncCommentAnchorVisualState(
  editor: Editor,
  activeAnchorId: string | null,
  resolvedAnchorIds: ReadonlySet<string>
): void {
  if (editor.isDestroyed) return;
  const storage = getCommentAnchorStorage(editor);
  if (!storage) return;
  storage.activeAnchorId = activeAnchorId;
  storage.resolvedAnchorIds = resolvedAnchorIds;
  storage.syncAll();
}

export function setDraftCommentHighlight(editor: Editor, range: CommentDraftRange | null): void {
  if (editor.isDestroyed) return;
  const tr = editor.state.tr
    .setMeta(commentDraftHighlightPluginKey, range)
    .setMeta('addToHistory', false);
  editor.view.dispatch(tr);
}

export function getMappedDraftCommentRange(editor: Editor): CommentDraftRange | null {
  if (editor.isDestroyed) return null;
  return commentDraftHighlightPluginKey.getState(editor.state) ?? null;
}

export const CommentAnchorMark = Mark.create<Record<string, never>, CommentAnchorStorage>({
  name: 'commentAnchor',
  // Empty excludes string allows overlapping commentAnchor marks on the same text range
  // (also supported by @tiptap/y-tiptap via attribute-hashed overlapping mark keys).
  excludes: '',
  inclusive: false,
  keepOnSplit: false,
  clearable: false,
  spanning: true,

  addStorage(): CommentAnchorStorage {
    const storage: CommentAnchorStorage = {
      activeAnchorId: null,
      resolvedAnchorIds: new Set<string>(),
      listeners: new Set<() => void>(),
      syncAll: () => {
        for (const listener of [...storage.listeners]) {
          try {
            listener();
          } catch {
            // Isolate individual MarkView sync errors
          }
        }
      }
    };
    return storage;
  },

  addAttributes() {
    return {
      anchorId: {
        default: null,
        parseHTML: (element: HTMLElement) =>
          sanitizeCommentAnchorId(element.getAttribute('data-comment-anchor')),
        renderHTML: (attributes: Record<string, unknown>) => {
          const valid = sanitizeCommentAnchorId(attributes.anchorId);
          if (!valid) return {};
          return { 'data-comment-anchor': valid };
        }
      }
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-comment-anchor]',
        getAttrs: (element) => {
          if (!(element instanceof HTMLElement)) return false;
          const valid = sanitizeCommentAnchorId(element.getAttribute('data-comment-anchor'));
          return valid ? { anchorId: valid } : false;
        }
      }
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes({ class: 'teamdesk-comment-anchor' }, HTMLAttributes), 0];
  },

  addMarkView() {
    return ({ mark }) => {
      const storage = this.storage;
      const anchorId = sanitizeCommentAnchorId(mark.attrs?.anchorId);
      const dom = document.createElement('span');
      dom.className = 'teamdesk-comment-anchor';
      if (anchorId) {
        dom.setAttribute('data-comment-anchor', anchorId);
      }

      const sync = () => {
        if (!anchorId) return;
        const isActive = storage.activeAnchorId === anchorId;
        const isResolved = storage.resolvedAnchorIds.has(anchorId);
        if (isActive) {
          if (dom.getAttribute('data-comment-active') !== 'true') {
            dom.setAttribute('data-comment-active', 'true');
          }
        } else if (dom.hasAttribute('data-comment-active')) {
          dom.removeAttribute('data-comment-active');
        }

        if (isResolved) {
          if (dom.getAttribute('data-comment-resolved') !== 'true') {
            dom.setAttribute('data-comment-resolved', 'true');
          }
        } else if (dom.hasAttribute('data-comment-resolved')) {
          dom.removeAttribute('data-comment-resolved');
        }
      };

      if (anchorId) {
        sync();
        storage.listeners.add(sync);
      }

      return {
        dom,
        contentDOM: dom,
        ignoreMutation: (mutation) => mutation.type === 'attributes' && mutation.target === dom,
        destroy: () => {
          storage.listeners.delete(sync);
        }
      };
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<CommentDraftRange | null>({
        key: commentDraftHighlightPluginKey,
        state: {
          init: () => null,
          apply: (tr, prev) => {
            const meta = tr.getMeta(commentDraftHighlightPluginKey) as
              | CommentDraftRange
              | null
              | undefined;
            if (meta !== undefined) {
              if (meta === null) return null;
              const maxPos = tr.doc.content.size;
              const from = Math.max(0, Math.min(Math.floor(meta.from), maxPos));
              const to = Math.max(0, Math.min(Math.floor(meta.to), maxPos));
              return from < to ? { from, to } : null;
            }
            if (prev && tr.docChanged) {
              const maxPos = tr.doc.content.size;
              const mappedFrom = Math.max(0, Math.min(tr.mapping.map(prev.from, 1), maxPos));
              const mappedTo = Math.max(0, Math.min(tr.mapping.map(prev.to, -1), maxPos));
              return mappedFrom < mappedTo ? { from: mappedFrom, to: mappedTo } : null;
            }
            return prev;
          }
        },
        props: {
          decorations: (state) => {
            const draft = commentDraftHighlightPluginKey.getState(state);
            if (!draft) return DecorationSet.empty;
            const maxPos = state.doc.content.size;
            const from = Math.max(0, Math.min(draft.from, maxPos));
            const to = Math.max(0, Math.min(draft.to, maxPos));
            if (from >= to) return DecorationSet.empty;
            return DecorationSet.create(state.doc, [
              Decoration.inline(from, to, {
                class: 'teamdesk-comment-draft',
                'data-comment-draft': 'true'
              })
            ]);
          }
        }
      })
    ];
  },

  addCommands() {
    return {
      setCommentAnchor:
        ({ anchorId, from, to }) =>
        ({ tr, dispatch }) => {
          const validId = sanitizeCommentAnchorId(anchorId);
          if (!validId) return false;
          const markType = this.type;
          const docSize = tr.doc.content.size;
          const rawFrom = typeof from === 'number' ? Math.floor(from) : tr.selection.from;
          const rawTo = typeof to === 'number' ? Math.floor(to) : tr.selection.to;
          const clampedFrom = Math.max(0, Math.min(rawFrom, docSize));
          const clampedTo = Math.max(0, Math.min(rawTo, docSize));
          if (clampedFrom >= clampedTo) return false;

          let applied = false;
          let alreadyPresent = false;
          const markInstance = markType.create({ anchorId: validId });

          tr.doc.nodesBetween(clampedFrom, clampedTo, (node, pos, parent) => {
            if (node.type.name === 'codeBlock' || parent?.type.name === 'codeBlock') {
              return false;
            }
            if (!node.isText) return true;

            const segFrom = Math.max(clampedFrom, pos);
            const segTo = Math.min(clampedTo, pos + node.nodeSize);
            if (segFrom >= segTo) return false;

            const distinctAnchors = new Set<string>();
            for (const m of node.marks) {
              if (m.type === markType) {
                const existing = sanitizeCommentAnchorId(m.attrs?.anchorId);
                if (existing) distinctAnchors.add(existing);
              }
            }
            if (distinctAnchors.has(validId)) {
              alreadyPresent = true;
              return false;
            }
            if (distinctAnchors.size >= MAX_COMMENT_ANCHORS_PER_TEXT_NODE) {
              return false;
            }

            tr.addMark(segFrom, segTo, markInstance);
            applied = true;
            return false;
          });

          if (!applied) {
            return alreadyPresent;
          }
          if (dispatch) {
            dispatch(tr);
          }
          return true;
        },

      removeCommentAnchor:
        (anchorId: string) =>
        ({ tr, dispatch }) => {
          const validId = sanitizeCommentAnchorId(anchorId);
          if (!validId) return false;
          const markType = this.type;
          let removed = false;

          tr.doc.descendants((node, pos) => {
            if (!node.isText) return true;
            for (const m of node.marks) {
              if (m.type === markType && m.attrs?.anchorId === validId) {
                // Remove ONLY the exact Mark instance so overlapping sibling anchors survive!
                tr.removeMark(pos, pos + node.nodeSize, m);
                removed = true;
              }
            }
            return false;
          });

          if (tr.storedMarks) {
            const nextStored = tr.storedMarks.filter(
              (m) => !(m.type === markType && m.attrs?.anchorId === validId)
            );
            if (nextStored.length !== tr.storedMarks.length) {
              tr.setStoredMarks(nextStored);
              removed = true;
            }
          }

          if (removed && dispatch) {
            dispatch(tr);
          }
          return removed;
        }
    };
  }
});
