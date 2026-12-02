import { createContext, useContext, useEffect, useState } from 'react';
import type { Editor } from '@tiptap/react';

/**
 * Stops ProseMirror from intercepting pointer/keyboard events targeting non-editable
 * React NodeView chrome (buttons, SVG icons, popovers, selects, inputs, resize handles),
 * while allowing drag/drop events and contentDOM editing events to flow normally.
 */
export function stopNodeViewChromeEvent({ event }: { event: Event }): boolean {
  const rawTarget = event.target;
  if (!rawTarget) return false;
  if (event.type.startsWith('drag') || event.type === 'drop') return false;
  const el = rawTarget instanceof Element ? rawTarget : (rawTarget as Node).parentElement;
  if (!el || typeof el.closest !== 'function') return false;
  return Boolean(el.closest('[data-node-view-chrome="true"]'));
}

/**
 * Subscribes a React NodeView to live `editor.setEditable(...)` transitions so locking
 * or unlocking a page immediately updates NodeView interactive controls.
 */
export function useEditorEditable(editor: Editor): boolean {
  const [editable, setEditable] = useState<boolean>(() => editor.isEditable);

  useEffect(() => {
    const sync = () => {
      setEditable((prev) => (prev === editor.isEditable ? prev : editor.isEditable));
    };
    sync();
    editor.on('update', sync);
    editor.on('transaction', sync);
    return () => {
      editor.off('update', sync);
      editor.off('transaction', sync);
    };
  }, [editor]);

  return editable;
}

export interface EditorSessionContextValue {
  /** Monotonic counter incremented on doc switch, reloadNonce bump, remote full-doc reset, or readOnly lock. */
  epoch: number;
  /** Synchronous getter returning the latest epoch (zero render-delay window for async callbacks and drag listeners). */
  getEpoch: () => number;
  /** Optional SPA router navigation helper supplied by RouterNavigateBridge (omitted in standalone non-Router tests). */
  navigate?: (to: string) => void;
}

const DEFAULT_EDITOR_SESSION: EditorSessionContextValue = {
  epoch: 0,
  getEpoch: () => 0
};

export const EditorSessionContext = createContext<EditorSessionContextValue>(DEFAULT_EDITOR_SESSION);

export function useEditorSession(): EditorSessionContextValue {
  return useContext(EditorSessionContext);
}
