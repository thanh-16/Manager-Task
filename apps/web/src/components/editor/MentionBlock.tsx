import React from 'react';
import { mergeAttributes, Node } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react';
import { ALLOWED_MENTION_TYPES } from '@teamdesk/shared';
import { Calendar, CheckSquare, FileText } from 'lucide-react';
import { stopNodeViewChromeEvent, useEditorSession } from './nodeViewUtils';

export type MentionType = 'user' | 'page' | 'task' | 'date';

const SAFE_MENTION_ID_REGEX = /^[a-zA-Z0-9._:-]{1,128}$/;

export function normalizeMentionType(value: unknown): MentionType {
  if (typeof value === 'string') {
    const norm = value.trim().toLowerCase();
    if (ALLOWED_MENTION_TYPES.has(norm)) {
      return norm as MentionType;
    }
  }
  return 'user';
}

export function resolveMentionNavigationPath(mentionType: MentionType, rawId: string): string | null {
  const id = rawId.trim();
  if (!id || id === '.' || id === '..' || !SAFE_MENTION_ID_REGEX.test(id)) {
    return null;
  }
  if (mentionType === 'page') {
    return `/pages/${encodeURIComponent(id)}`;
  }
  if (mentionType === 'task') {
    if (id.includes(':')) {
      const parts = id.split(':');
      if (parts.length === 2 && parts[0] && parts[1] && parts[0] !== '.' && parts[0] !== '..' && parts[1] !== '.' && parts[1] !== '..') {
        return `/databases/${encodeURIComponent(parts[0])}?item=${encodeURIComponent(parts[1])}`;
      }
      return null;
    }
    return `/pages/${encodeURIComponent(id)}`;
  }
  return null;
}

export function MentionPillView({ node }: ReactNodeViewProps) {
  const { navigate } = useEditorSession();
  const mentionType = normalizeMentionType(node.attrs.mentionType);
  const id = typeof node.attrs.id === 'string' ? node.attrs.id.trim() : '';
  const label = typeof node.attrs.label === 'string' && node.attrs.label.trim() ? node.attrs.label.trim() : id || 'mention';
  const targetPath = resolveMentionNavigationPath(mentionType, id);

  if (targetPath && (mentionType === 'page' || mentionType === 'task')) {
    return (
      <NodeViewWrapper as="span" className="inline">
        <a
          href={targetPath}
          data-type="mention"
          data-mention-type={mentionType}
          data-mention-id={id}
          data-node-view-chrome="true"
          contentEditable={false}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (navigate) {
              navigate(targetPath);
            }
          }}
          className="teamdesk-mention teamdesk-mention-link"
        >
          {mentionType === 'task' ? (
            <CheckSquare className="h-3 w-3 shrink-0" aria-hidden="true" />
          ) : (
            <FileText className="h-3 w-3 shrink-0" aria-hidden="true" />
          )}
          <span className="truncate max-w-[240px]">{label}</span>
        </a>
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper
      as="span"
      data-type="mention"
      data-mention-type={mentionType}
      data-mention-id={id}
      contentEditable={false}
      className={`teamdesk-mention ${mentionType === 'date' ? 'teamdesk-mention-date' : ''}`}
    >
      {mentionType === 'date' ? (
        <Calendar className="h-3 w-3 shrink-0" aria-hidden="true" />
      ) : null}
      <span className="truncate max-w-[240px]">@{label}</span>
    </NodeViewWrapper>
  );
}

export const MentionBlock = Node.create({
  name: 'mention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      id: {
        default: '',
        parseHTML: (el: HTMLElement) => el.getAttribute('data-mention-id') ?? '',
        renderHTML: (attrs: Record<string, unknown>) =>
          typeof attrs.id === 'string' && attrs.id ? { 'data-mention-id': attrs.id } : {}
      },
      label: {
        default: '',
        parseHTML: (el: HTMLElement) => el.getAttribute('data-mention-label') ?? el.textContent?.replace(/^@/, '') ?? '',
        renderHTML: (attrs: Record<string, unknown>) =>
          typeof attrs.label === 'string' && attrs.label ? { 'data-mention-label': attrs.label } : {}
      },
      mentionType: {
        default: 'user',
        parseHTML: (el: HTMLElement) => normalizeMentionType(el.getAttribute('data-mention-type')),
        renderHTML: (attrs: Record<string, unknown>) => ({
          'data-mention-type': normalizeMentionType(attrs.mentionType)
        })
      }
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-type="mention"]' }, { tag: 'a[data-type="mention"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const mentionType = normalizeMentionType(node.attrs.mentionType);
    const label = typeof node.attrs.label === 'string' ? node.attrs.label : '';
    const displayText = mentionType === 'page' || mentionType === 'task' ? label : `@${label}`;
    return ['span', mergeAttributes({ 'data-type': 'mention', class: 'teamdesk-mention' }, HTMLAttributes), displayText];
  },

  renderText({ node }) {
    const mentionType = normalizeMentionType(node.attrs.mentionType);
    const label = typeof node.attrs.label === 'string' ? node.attrs.label : '';
    return mentionType === 'page' || mentionType === 'task' ? label : `@${label}`;
  },

  addNodeView() {
    return ReactNodeViewRenderer(MentionPillView, {
      stopEvent: stopNodeViewChromeEvent
    });
  }
});
