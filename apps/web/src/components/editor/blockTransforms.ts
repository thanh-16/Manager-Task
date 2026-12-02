import React from 'react';
import { Extension } from '@tiptap/core';
import type { Fragment, Node as PmNode, Schema } from '@tiptap/pm/model';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/react';
import {
  ALLOWED_BLOCK_BG_COLORS,
  ALLOWED_HIGHLIGHT_COLORS,
  ALLOWED_TEXT_COLORS,
  sanitizeBlockBgColor,
  sanitizeCalloutColor
} from '@teamdesk/shared';
import {
  CheckSquare,
  ChevronRightSquare,
  Code2,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  MessageSquareText,
  Pilcrow,
  Quote
} from 'lucide-react';

export const COLORABLE_BLOCK_TYPES = new Set<string>([
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'taskList',
  'blockquote',
  'details',
  'callout'
]);

export const CONVERTIBLE_BLOCK_TYPES = new Set<string>([
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'taskList',
  'blockquote',
  'details',
  'callout',
  'codeBlock'
]);

export const BlockBackgroundColor = Extension.create({
  name: 'blockBackgroundColor',

  addGlobalAttributes() {
    return [
      {
        types: ['paragraph', 'heading', 'bulletList', 'orderedList', 'taskList', 'blockquote', 'details'],
        attributes: {
          backgroundColor: {
            default: null,
            parseHTML: (element: HTMLElement) => sanitizeBlockBgColor(element.getAttribute('data-block-bg')),
            renderHTML: (attributes: Record<string, unknown>) => {
              const bg = sanitizeBlockBgColor(attributes.backgroundColor);
              return bg ? { 'data-block-bg': bg } : {};
            }
          }
        }
      }
    ];
  }
});

export type BlockTurnIntoTarget =
  | 'paragraph'
  | 'heading1'
  | 'heading2'
  | 'heading3'
  | 'bulletList'
  | 'orderedList'
  | 'taskList'
  | 'blockquote'
  | 'callout'
  | 'details'
  | 'codeBlock';

export interface BlockTurnIntoOption {
  id: BlockTurnIntoTarget;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

export const BLOCK_TURN_INTO_OPTIONS: BlockTurnIntoOption[] = [
  { id: 'paragraph', label: 'Văn bản', icon: Pilcrow },
  { id: 'heading1', label: 'Tiêu đề 1', icon: Heading1 },
  { id: 'heading2', label: 'Tiêu đề 2', icon: Heading2 },
  { id: 'heading3', label: 'Tiêu đề 3', icon: Heading3 },
  { id: 'bulletList', label: 'Danh sách', icon: List },
  { id: 'orderedList', label: 'Đánh số', icon: ListOrdered },
  { id: 'taskList', label: 'Checklist', icon: CheckSquare },
  { id: 'blockquote', label: 'Trích dẫn', icon: Quote },
  { id: 'callout', label: 'Callout', icon: MessageSquareText },
  { id: 'details', label: 'Toggle', icon: ChevronRightSquare },
  { id: 'codeBlock', label: 'Khối mã', icon: Code2 }
];

export interface EditorColorOption {
  key: string;
  label: string;
  value: string | null;
  swatchVar: string;
}

export const EDITOR_TEXT_COLOR_OPTIONS: EditorColorOption[] = [
  { key: 'default', label: 'Mặc định', value: null, swatchVar: 'var(--color-ink)' },
  { key: 'gray', label: 'Xám', value: 'var(--editor-text-gray)', swatchVar: 'var(--editor-text-gray)' },
  { key: 'brown', label: 'Nâu', value: 'var(--editor-text-brown)', swatchVar: 'var(--editor-text-brown)' },
  { key: 'orange', label: 'Cam', value: 'var(--editor-text-orange)', swatchVar: 'var(--editor-text-orange)' },
  { key: 'yellow', label: 'Vàng', value: 'var(--editor-text-yellow)', swatchVar: 'var(--editor-text-yellow)' },
  { key: 'green', label: 'Xanh lá', value: 'var(--editor-text-green)', swatchVar: 'var(--editor-text-green)' },
  { key: 'blue', label: 'Xanh dương', value: 'var(--editor-text-blue)', swatchVar: 'var(--editor-text-blue)' },
  { key: 'purple', label: 'Tím', value: 'var(--editor-text-purple)', swatchVar: 'var(--editor-text-purple)' },
  { key: 'pink', label: 'Hồng', value: 'var(--editor-text-pink)', swatchVar: 'var(--editor-text-pink)' },
  { key: 'red', label: 'Đỏ', value: 'var(--editor-text-red)', swatchVar: 'var(--editor-text-red)' }
].filter((opt) => opt.value === null || ALLOWED_TEXT_COLORS.has(opt.value));

export const EDITOR_HIGHLIGHT_COLOR_OPTIONS: EditorColorOption[] = [
  { key: 'default', label: 'Mặc định', value: null, swatchVar: 'transparent' },
  { key: 'gray', label: 'Xám', value: 'var(--editor-highlight-gray)', swatchVar: 'var(--editor-highlight-gray)' },
  { key: 'brown', label: 'Nâu', value: 'var(--editor-highlight-brown)', swatchVar: 'var(--editor-highlight-brown)' },
  { key: 'orange', label: 'Cam', value: 'var(--editor-highlight-orange)', swatchVar: 'var(--editor-highlight-orange)' },
  { key: 'yellow', label: 'Vàng', value: 'var(--editor-highlight-yellow)', swatchVar: 'var(--editor-highlight-yellow)' },
  { key: 'green', label: 'Xanh lá', value: 'var(--editor-highlight-green)', swatchVar: 'var(--editor-highlight-green)' },
  { key: 'blue', label: 'Xanh dương', value: 'var(--editor-highlight-blue)', swatchVar: 'var(--editor-highlight-blue)' },
  { key: 'purple', label: 'Tím', value: 'var(--editor-highlight-purple)', swatchVar: 'var(--editor-highlight-purple)' },
  { key: 'pink', label: 'Hồng', value: 'var(--editor-highlight-pink)', swatchVar: 'var(--editor-highlight-pink)' },
  { key: 'red', label: 'Đỏ', value: 'var(--editor-highlight-red)', swatchVar: 'var(--editor-highlight-red)' }
].filter((opt) => opt.value === null || ALLOWED_HIGHLIGHT_COLORS.has(opt.value));

export interface BlockBgColorOption {
  key: string;
  label: string;
  swatchVar: string;
}

export const BLOCK_BG_COLOR_OPTIONS: BlockBgColorOption[] = [
  { key: 'default', label: 'Mặc định', swatchVar: 'var(--color-bg)' },
  { key: 'gray', label: 'Xám', swatchVar: 'var(--editor-highlight-gray)' },
  { key: 'brown', label: 'Nâu', swatchVar: 'var(--editor-highlight-brown)' },
  { key: 'orange', label: 'Cam', swatchVar: 'var(--editor-highlight-orange)' },
  { key: 'yellow', label: 'Vàng', swatchVar: 'var(--editor-highlight-yellow)' },
  { key: 'green', label: 'Xanh lá', swatchVar: 'var(--editor-highlight-green)' },
  { key: 'blue', label: 'Xanh dương', swatchVar: 'var(--editor-highlight-blue)' },
  { key: 'purple', label: 'Tím', swatchVar: 'var(--editor-highlight-purple)' },
  { key: 'pink', label: 'Hồng', swatchVar: 'var(--editor-highlight-pink)' },
  { key: 'red', label: 'Đỏ', swatchVar: 'var(--editor-highlight-red)' }
].filter((opt) => opt.key === 'default' || ALLOWED_BLOCK_BG_COLORS.has(opt.key));

export function getActiveBlockTypeLabel(editor: Editor): string {
  if (editor.isActive('heading', { level: 1 })) return 'Tiêu đề 1';
  if (editor.isActive('heading', { level: 2 })) return 'Tiêu đề 2';
  if (editor.isActive('heading', { level: 3 })) return 'Tiêu đề 3';
  if (editor.isActive('taskList')) return 'Checklist';
  if (editor.isActive('bulletList')) return 'Danh sách';
  if (editor.isActive('orderedList')) return 'Đánh số';
  if (editor.isActive('callout')) return 'Callout';
  if (editor.isActive('details')) return 'Toggle';
  if (editor.isActive('blockquote')) return 'Trích dẫn';
  if (editor.isActive('codeBlock')) return 'Khối mã';

  const { state } = editor;
  if (state.selection.$from.depth < 1 && state.doc.childCount > 0) {
    const first = state.doc.child(0);
    if (first.type.name === 'heading') {
      if (first.attrs?.level === 1) return 'Tiêu đề 1';
      if (first.attrs?.level === 2) return 'Tiêu đề 2';
      if (first.attrs?.level === 3) return 'Tiêu đề 3';
    }
    if (first.type.name === 'taskList') return 'Checklist';
    if (first.type.name === 'bulletList') return 'Danh sách';
    if (first.type.name === 'orderedList') return 'Đánh số';
    if (first.type.name === 'callout') return 'Callout';
    if (first.type.name === 'details') return 'Toggle';
    if (first.type.name === 'blockquote') return 'Trích dẫn';
    if (first.type.name === 'codeBlock') return 'Khối mã';
  }
  return 'Văn bản';
}

export interface TopLevelBlockInfo {
  index: number;
  pos: number;
  endPos: number;
  node: PmNode;
  dom: HTMLElement | null;
}

export function getTopLevelBlocks(editor: Editor): TopLevelBlockInfo[] {
  if (editor.isDestroyed) return [];
  const blocks: TopLevelBlockInfo[] = [];
  const pmChildren = editor.view.dom.children;
  editor.state.doc.forEach((node, offset, index) => {
    let dom: HTMLElement | null = null;
    try {
      const nodeDom = editor.view.nodeDOM(offset);
      if (nodeDom instanceof HTMLElement) {
        dom = nodeDom;
      }
    } catch {
      dom = null;
    }
    if (!dom && pmChildren[index] instanceof HTMLElement) {
      dom = pmChildren[index] as HTMLElement;
    }
    blocks.push({
      index,
      pos: offset,
      endPos: offset + node.nodeSize,
      node,
      dom
    });
  });
  return blocks;
}

function extractInlineFragments(schema: Schema, node: PmNode): Fragment[] {
  const paragraphType = schema.nodes.paragraph;
  if (!paragraphType) return [];
  const fragments: Fragment[] = [];

  const collect = (n: PmNode) => {
    const typeName = n.type.name;
    if (typeName === 'paragraph' || typeName === 'heading' || typeName === 'detailsSummary') {
      fragments.push(n.content);
      return;
    }
    if (typeName === 'codeBlock') {
      const lines = n.textContent.split('\n');
      for (const line of lines) {
        if (line.length > 0) {
          fragments.push(paragraphType.create(null, schema.text(line)).content);
        } else {
          fragments.push(paragraphType.create().content);
        }
      }
      return;
    }
    if (typeName === 'details') {
      const summary = n.childCount > 0 ? n.child(0) : null;
      const content = n.childCount > 1 ? n.child(1) : null;
      if (summary) fragments.push(summary.content);
      if (content) {
        const innerCountBefore = fragments.length;
        content.forEach((child) => collect(child));
        // If detailsSummary had content and detailsContent only had a single empty paragraph, drop the empty trailing fragment
        if (
          summary &&
          summary.content.size > 0 &&
          fragments.length === innerCountBefore + 1 &&
          fragments[innerCountBefore]!.size === 0
        ) {
          fragments.pop();
        }
      }
      return;
    }
    if (
      typeName === 'blockquote' ||
      typeName === 'callout' ||
      typeName === 'bulletList' ||
      typeName === 'orderedList' ||
      typeName === 'taskList' ||
      typeName === 'listItem' ||
      typeName === 'taskItem' ||
      typeName === 'detailsContent'
    ) {
      n.forEach((child) => collect(child));
      return;
    }
    if (n.textContent.trim().length > 0) {
      fragments.push(paragraphType.create(null, schema.text(n.textContent)).content);
    }
  };

  collect(node);
  if (fragments.length === 0) {
    fragments.push(paragraphType.create().content);
  }
  return fragments;
}

function extractBlocksForContainer(schema: Schema, node: PmNode): PmNode[] {
  const paragraphType = schema.nodes.paragraph;
  if (!paragraphType) return [];
  const typeName = node.type.name;
  if (typeName === 'blockquote' || typeName === 'callout') {
    const children: PmNode[] = [];
    node.forEach((child) => children.push(child));
    return children.length > 0 ? children : [paragraphType.create()];
  }
  if (typeName === 'details') {
    const blocks: PmNode[] = [];
    const summary = node.childCount > 0 ? node.child(0) : null;
    const content = node.childCount > 1 ? node.child(1) : null;
    if (summary && summary.content.size > 0) {
      blocks.push(paragraphType.create(null, summary.content));
    }
    if (content) {
      content.forEach((child) => {
        if (
          blocks.length > 0 &&
          content.childCount === 1 &&
          child.type.name === 'paragraph' &&
          child.content.size === 0
        ) {
          return;
        }
        blocks.push(child);
      });
    }
    return blocks.length > 0 ? blocks : [paragraphType.create()];
  }
  if (typeName === 'paragraph' || typeName === 'heading') {
    return [paragraphType.create(null, node.content)];
  }
  const fragments = extractInlineFragments(schema, node);
  return fragments.map((frag) => paragraphType.create(null, frag));
}

function buildReplacementNodesForTarget(
  schema: Schema,
  sourceNode: PmNode,
  target: BlockTurnIntoTarget
): PmNode[] | null {
  const paragraphType = schema.nodes.paragraph;
  if (!paragraphType) return null;

  const existingBg = sanitizeBlockBgColor(sourceNode.attrs?.backgroundColor);
  const bgAttr = existingBg ? { backgroundColor: existingBg } : {};

  if (target === 'paragraph') {
    const fragments = extractInlineFragments(schema, sourceNode);
    return fragments.map((frag, idx) => paragraphType.create(idx === 0 ? bgAttr : undefined, frag));
  }

  if (target === 'heading1' || target === 'heading2' || target === 'heading3') {
    const headingType = schema.nodes.heading;
    if (!headingType) return null;
    const level = target === 'heading1' ? 1 : target === 'heading2' ? 2 : 3;
    const fragments = extractInlineFragments(schema, sourceNode);
    const first = headingType.create({ level, ...bgAttr }, fragments[0]);
    const rest = fragments.slice(1).map((frag) => paragraphType.create(null, frag));
    return [first, ...rest];
  }

  if (target === 'bulletList' || target === 'orderedList') {
    const listType = schema.nodes[target];
    const itemType = schema.nodes.listItem;
    if (!listType || !itemType) return null;
    const fragments = extractInlineFragments(schema, sourceNode);
    const items = fragments.map((frag) => itemType.create(null, [paragraphType.create(null, frag)]));
    return [listType.create(bgAttr, items)];
  }

  if (target === 'taskList') {
    const taskListType = schema.nodes.taskList;
    const taskItemType = schema.nodes.taskItem;
    if (!taskListType || !taskItemType) return null;
    const fragments = extractInlineFragments(schema, sourceNode);
    const items = fragments.map((frag) =>
      taskItemType.create({ checked: false }, [paragraphType.create(null, frag)])
    );
    return [taskListType.create(bgAttr, items)];
  }

  if (target === 'blockquote') {
    const blockquoteType = schema.nodes.blockquote;
    if (!blockquoteType) return null;
    const blocks = extractBlocksForContainer(schema, sourceNode);
    return [blockquoteType.create(bgAttr, blocks)];
  }

  if (target === 'callout') {
    const calloutType = schema.nodes.callout;
    if (!calloutType) return null;
    const blocks = extractBlocksForContainer(schema, sourceNode);
    const calloutColor =
      sourceNode.type.name === 'callout'
        ? sanitizeCalloutColor(sourceNode.attrs?.color)
        : existingBg ?? 'default';
    const icon =
      sourceNode.type.name === 'callout' && typeof sourceNode.attrs?.icon === 'string' && sourceNode.attrs.icon.trim()
        ? sourceNode.attrs.icon.trim()
        : '💡';
    return [calloutType.create({ icon, color: calloutColor }, blocks)];
  }

  if (target === 'details') {
    const detailsType = schema.nodes.details;
    const summaryType = schema.nodes.detailsSummary;
    const contentType = schema.nodes.detailsContent;
    if (!detailsType || !summaryType || !contentType) return null;
    const fragments = extractInlineFragments(schema, sourceNode);
    const summaryFrag = fragments[0];
    const remainingBlocks =
      fragments.length > 1
        ? fragments.slice(1).map((frag) => paragraphType.create(null, frag))
        : [paragraphType.create()];
    return [
      detailsType.create({ open: true, ...bgAttr }, [
        summaryType.create(null, summaryFrag),
        contentType.create(null, remainingBlocks)
      ])
    ];
  }

  if (target === 'codeBlock') {
    const codeBlockType = schema.nodes.codeBlock;
    if (!codeBlockType) return null;
    const fragments = extractInlineFragments(schema, sourceNode);
    const leafText = (leaf: PmNode): string => {
      if (leaf.type.name === 'mention') {
        const label = typeof leaf.attrs?.label === 'string' ? leaf.attrs.label : '';
        const mentionType = leaf.attrs?.mentionType;
        if (!label) return '';
        return mentionType === 'page' || mentionType === 'task' ? label : `@${label}`;
      }
      if (leaf.type.name === 'hardBreak') return '\n';
      return '';
    };
    const text = fragments.map((frag) => frag.textBetween(0, frag.size, '\n', leafText)).join('\n');
    const content = text.length > 0 ? schema.text(text) : undefined;
    return [codeBlockType.create({ language: 'plaintext' }, content)];
  }

  return null;
}

export function turnBlockInto(
  editor: Editor,
  target: BlockTurnIntoTarget,
  topLevelBlockIndex?: number
): boolean {
  if (editor.isDestroyed || !editor.isEditable) return false;
  const { state } = editor;
  const { schema } = state;

  let blockFrom: number;
  let blockTo: number;
  let sourceNode: PmNode;

  if (typeof topLevelBlockIndex === 'number') {
    const blocks = getTopLevelBlocks(editor);
    const targetBlock = blocks[topLevelBlockIndex];
    if (!targetBlock || !CONVERTIBLE_BLOCK_TYPES.has(targetBlock.node.type.name)) {
      return false;
    }
    blockFrom = targetBlock.pos;
    blockTo = targetBlock.endPos;
    sourceNode = targetBlock.node;
  } else {
    const { $from } = state.selection;
    if ($from.depth < 1) {
      if (state.doc.childCount === 0) return false;
      const blocks = getTopLevelBlocks(editor);
      const firstConvertible = blocks.find((b) => CONVERTIBLE_BLOCK_TYPES.has(b.node.type.name));
      if (!firstConvertible) return false;
      blockFrom = firstConvertible.pos;
      blockTo = firstConvertible.endPos;
      sourceNode = firstConvertible.node;
    } else {
      // Check if selection is inside a table cell (convert only the inner block, not the whole table)
      let targetDepth = 1;
      for (let d = $from.depth; d >= 1; d--) {
        const parentName = d > 1 ? $from.node(d - 1).type.name : 'doc';
        if (parentName === 'tableCell' || parentName === 'tableHeader') {
          targetDepth = d;
          break;
        }
      }
      sourceNode = $from.node(targetDepth);
      if (!CONVERTIBLE_BLOCK_TYPES.has(sourceNode.type.name)) {
        return false;
      }
      blockFrom = $from.before(targetDepth);
      blockTo = $from.after(targetDepth);
    }
  }

  const replacement = buildReplacementNodesForTarget(schema, sourceNode, target);
  if (!replacement || replacement.length === 0) return false;

  const tr = state.tr.replaceWith(blockFrom, blockTo, replacement);
  const firstNodeSize = replacement[0]!.nodeSize;
  const targetCaret = Math.min(
    tr.doc.content.size,
    Math.max(1, blockFrom + Math.min(2, Math.max(1, firstNodeSize - 1)))
  );
  tr.setSelection(TextSelection.near(tr.doc.resolve(targetCaret)));
  editor.view.dispatch(tr.scrollIntoView());
  editor.view.focus();
  return true;
}

export function insertEmptyParagraphBelow(editor: Editor, blockIndex: number): number | null {
  if (editor.isDestroyed || !editor.isEditable) return null;
  const blocks = getTopLevelBlocks(editor);
  const block = blocks[blockIndex];
  const paragraphType = editor.state.schema.nodes.paragraph;
  if (!block || !paragraphType) return null;

  const insertPos = block.endPos;
  const tr = editor.state.tr.insert(insertPos, paragraphType.create());
  const caretPos = Math.min(tr.doc.content.size, insertPos + 1);
  tr.setSelection(TextSelection.create(tr.doc, caretPos));
  editor.view.dispatch(tr.scrollIntoView());
  editor.view.focus();
  return caretPos;
}

export function moveTopLevelBlock(
  editor: Editor,
  sourceIndex: number,
  targetSlotIndex: number
): boolean {
  if (editor.isDestroyed || !editor.isEditable) return false;
  const blocks = getTopLevelBlocks(editor);
  const count = blocks.length;
  if (sourceIndex < 0 || sourceIndex >= count) return false;

  const clampedTarget = Math.max(0, Math.min(count, targetSlotIndex));
  // No-op if dropping right before or right after the same block
  if (clampedTarget === sourceIndex || clampedTarget === sourceIndex + 1) {
    return false;
  }

  const source = blocks[sourceIndex]!;
  const rawInsertPos = clampedTarget < count ? blocks[clampedTarget]!.pos : editor.state.doc.content.size;

  const tr = editor.state.tr;
  tr.delete(source.pos, source.endPos);
  const mappedPos = tr.mapping.map(rawInsertPos);
  tr.insert(mappedPos, source.node);

  try {
    if (source.node.isAtom) {
      tr.setSelection(NodeSelection.create(tr.doc, mappedPos));
    } else {
      const innerPos = Math.min(tr.doc.content.size, mappedPos + 1);
      tr.setSelection(TextSelection.near(tr.doc.resolve(innerPos)));
    }
  } catch {
    // Fallback to safe near selection
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, mappedPos))));
  }

  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

export function duplicateTopLevelBlock(editor: Editor, blockIndex: number): boolean {
  if (editor.isDestroyed || !editor.isEditable) return false;
  const blocks = getTopLevelBlocks(editor);
  const block = blocks[blockIndex];
  if (!block) return false;

  const cloned = editor.state.schema.nodeFromJSON(block.node.toJSON());
  const insertPos = block.endPos;
  const tr = editor.state.tr.insert(insertPos, cloned);
  try {
    if (cloned.isAtom) {
      tr.setSelection(NodeSelection.create(tr.doc, insertPos));
    } else {
      tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, insertPos + 1))));
    }
  } catch {
    // Keep default selection
  }
  editor.view.dispatch(tr.scrollIntoView());
  editor.view.focus();
  return true;
}

export function deleteTopLevelBlock(editor: Editor, blockIndex: number): boolean {
  if (editor.isDestroyed || !editor.isEditable) return false;
  const blocks = getTopLevelBlocks(editor);
  const block = blocks[blockIndex];
  if (!block) return false;

  const tr = editor.state.tr;
  if (blocks.length <= 1) {
    const paragraphType = editor.state.schema.nodes.paragraph;
    if (!paragraphType) return false;
    tr.replaceWith(block.pos, block.endPos, paragraphType.create());
    tr.setSelection(TextSelection.near(tr.doc.resolve(1)));
  } else {
    tr.delete(block.pos, block.endPos);
    const nextPos = Math.min(tr.doc.content.size, Math.max(0, block.pos));
    tr.setSelection(TextSelection.near(tr.doc.resolve(nextPos)));
  }

  editor.view.dispatch(tr.scrollIntoView());
  editor.view.focus();
  return true;
}

export function setTopLevelBlockBackground(
  editor: Editor,
  blockIndex: number,
  colorKey: string
): boolean {
  if (editor.isDestroyed || !editor.isEditable) return false;
  const blocks = getTopLevelBlocks(editor);
  const block = blocks[blockIndex];
  if (!block || !COLORABLE_BLOCK_TYPES.has(block.node.type.name)) {
    return false;
  }

  const tr = editor.state.tr;
  if (block.node.type.name === 'callout') {
    const nextColor = sanitizeCalloutColor(colorKey);
    tr.setNodeMarkup(block.pos, undefined, { ...block.node.attrs, color: nextColor });
  } else {
    const nextBg = colorKey === 'default' ? null : sanitizeBlockBgColor(colorKey);
    tr.setNodeMarkup(block.pos, undefined, { ...block.node.attrs, backgroundColor: nextBg });
  }

  editor.view.dispatch(tr);
  editor.view.focus();
  return true;
}
