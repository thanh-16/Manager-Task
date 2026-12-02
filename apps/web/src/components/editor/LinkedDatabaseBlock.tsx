import React from 'react';
import { mergeAttributes, Node } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react';
import { AlertCircle, Trash2 } from 'lucide-react';
import { InlineDatabaseView } from '../InlineDatabaseView';
import { stopNodeViewChromeEvent, useEditorEditable, useEditorSession } from './nodeViewUtils';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    linkedDatabase: {
      insertLinkedDatabase: (attrs: { databaseId: string; viewId?: string | null }) => ReturnType;
    };
  }
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseUuidAttr(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return UUID_REGEX.test(trimmed) ? trimmed : null;
}

export function LinkedDatabaseView({
  editor,
  node,
  updateAttributes,
  deleteNode
}: ReactNodeViewProps) {
  const editable = useEditorEditable(editor);
  const { navigate } = useEditorSession();
  const databaseId = parseUuidAttr(node.attrs.databaseId);
  const viewId = parseUuidAttr(node.attrs.viewId);

  return (
    <NodeViewWrapper
      as="div"
      data-type="linkedDatabase"
      data-database-id={databaseId ?? ''}
      data-node-view-chrome="true"
      contentEditable={false}
      className="teamdesk-linked-db my-3 max-w-full"
    >
      {!databaseId ? (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3 py-2.5 text-xs text-muted">
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
            <span>Khối bảng công việc nhúng không hợp lệ.</span>
          </span>
          {editable && (
            <button
              type="button"
              aria-label="Gỡ bảng nhúng"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => deleteNode()}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-danger-soft hover:text-danger"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      ) : (
        <InlineDatabaseView
          databaseId={databaseId}
          initialViewId={viewId}
          editable={editable}
          onRemove={editable ? () => deleteNode() : undefined}
          onSelectViewId={
            editable
              ? (nextViewId) => {
                  const safeNextViewId = parseUuidAttr(nextViewId);
                  if (safeNextViewId && !editor.isDestroyed && editor.isEditable) {
                    updateAttributes({ viewId: safeNextViewId });
                  }
                }
              : undefined
          }
          onNavigate={navigate}
        />
      )}
    </NodeViewWrapper>
  );
}

export const LinkedDatabaseBlock = Node.create({
  name: 'linkedDatabase',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      databaseId: {
        default: null,
        parseHTML: (el: HTMLElement) => parseUuidAttr(el.getAttribute('data-database-id')),
        renderHTML: (attrs: Record<string, unknown>) => {
          const valid = parseUuidAttr(attrs.databaseId);
          return valid ? { 'data-database-id': valid } : {};
        }
      },
      viewId: {
        default: null,
        parseHTML: (el: HTMLElement) => parseUuidAttr(el.getAttribute('data-view-id')),
        renderHTML: (attrs: Record<string, unknown>) => {
          const valid = parseUuidAttr(attrs.viewId);
          return valid ? { 'data-view-id': valid } : {};
        }
      }
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="linkedDatabase"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'linkedDatabase' })];
  },

  addCommands() {
    return {
      insertLinkedDatabase:
        ({ databaseId, viewId }) =>
        ({ state, dispatch }) => {
          const safeDatabaseId = parseUuidAttr(databaseId);
          if (!safeDatabaseId) return false;
          const { schema, selection } = state;
          const linkedDbType = schema.nodes.linkedDatabase;
          const paragraphType = schema.nodes.paragraph;
          if (!linkedDbType || !paragraphType) return false;

          const dbNode = linkedDbType.create({
            databaseId: safeDatabaseId,
            viewId: parseUuidAttr(viewId)
          });
          const trailingParagraph = paragraphType.create();
          const { $from } = selection;
          const tr = state.tr;
          let afterPos: number;

          if (
            $from.parent.type === paragraphType &&
            $from.parent.content.size === 0 &&
            $from.depth >= 1
          ) {
            const paraFrom = $from.before($from.depth);
            const paraTo = $from.after($from.depth);
            tr.replaceWith(paraFrom, paraTo, [dbNode, trailingParagraph]);
            afterPos = paraFrom + dbNode.nodeSize + 1;
          } else {
            const insertPos = $from.depth >= 1 ? $from.after(1) : state.doc.content.size;
            tr.insert(insertPos, [dbNode, trailingParagraph]);
            afterPos = insertPos + dbNode.nodeSize + 1;
          }

          tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, afterPos))));
          if (dispatch) dispatch(tr.scrollIntoView());
          return true;
        }
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(LinkedDatabaseView, {
      stopEvent: stopNodeViewChromeEvent
    });
  }
});
