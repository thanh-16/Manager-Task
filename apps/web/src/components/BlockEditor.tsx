import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, Extension, useEditor, useEditorState, type Editor } from '@tiptap/react';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import StarterKit from '@tiptap/starter-kit';
import {
  AlertCircle,
  Bold,
  Check,
  CheckSquare,
  Code,
  Code2,
  Copy,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Quote,
  Redo2,
  Strikethrough,
  Undo2,
  X
} from 'lucide-react';
import { isSafeLinkUrl, sanitizeTipTapDoc, tipTapDocToMarkdown, type TipTapDoc } from '@teamdesk/shared';

const CALLOUT_VARIANTS = ['note', 'tip', 'important', 'warning', 'caution'] as const;
type CalloutVariant = (typeof CALLOUT_VARIANTS)[number];

const CALLOUT_VARIANT_OPTIONS: Array<{ value: CalloutVariant | null; label: string }> = [
  { value: null, label: 'Quote' },
  { value: 'note', label: 'Note' },
  { value: 'tip', label: 'Tip' },
  { value: 'important', label: 'Important' },
  { value: 'warning', label: 'Warning' },
  { value: 'caution', label: 'Caution' }
];

function normalizeCalloutVariant(value: unknown): CalloutVariant | null {
  if (typeof value !== 'string') return null;
  const lower = value.toLowerCase();
  return CALLOUT_VARIANTS.includes(lower as CalloutVariant) ? (lower as CalloutVariant) : null;
}

const CalloutAttribute = Extension.create({
  name: 'calloutAttribute',
  addGlobalAttributes() {
    return [
      {
        types: ['blockquote'],
        attributes: {
          calloutVariant: {
            default: null,
            parseHTML: (element: HTMLElement) =>
              normalizeCalloutVariant(element.getAttribute('data-callout-variant')),
            renderHTML: (attributes: Record<string, unknown>) => {
              const variant = normalizeCalloutVariant(attributes.calloutVariant);
              return variant ? { 'data-callout-variant': variant } : {};
            }
          }
        }
      }
    ];
  }
});

type EditorChain = ReturnType<Editor['chain']>;

interface SlashCommandItem {
  id: string;
  label: string;
  description: string;
  keywords: string;
  icon: React.ComponentType<{ className?: string }>;
  apply: (chain: EditorChain) => EditorChain;
}

const SLASH_COMMANDS: SlashCommandItem[] = [
  {
    id: 'h1',
    label: 'Heading 1',
    description: 'Tiêu đề mục lớn',
    keywords: 'h1 heading tieu de 1',
    icon: Heading1,
    apply: (chain) => chain.toggleHeading({ level: 1 })
  },
  {
    id: 'h2',
    label: 'Heading 2',
    description: 'Tiêu đề mục vừa',
    keywords: 'h2 heading tieu de 2',
    icon: Heading2,
    apply: (chain) => chain.toggleHeading({ level: 2 })
  },
  {
    id: 'h3',
    label: 'Heading 3',
    description: 'Tiêu đề mục nhỏ',
    keywords: 'h3 heading tieu de 3',
    icon: Heading3,
    apply: (chain) => chain.toggleHeading({ level: 3 })
  },
  {
    id: 'todo',
    label: 'Checklist (To-do)',
    description: 'Danh sách công việc có ô tick',
    keywords: 'todo task checklist viec can lam',
    icon: CheckSquare,
    apply: (chain) => chain.toggleTaskList()
  },
  {
    id: 'bullet',
    label: 'Bullet List',
    description: 'Danh sách gạch đầu dòng',
    keywords: 'bullet list danh sach ul',
    icon: List,
    apply: (chain) => chain.toggleBulletList()
  },
  {
    id: 'ordered',
    label: 'Numbered List',
    description: 'Danh sách đánh số thứ tự',
    keywords: 'ordered numbered list so thu tu ol danh so',
    icon: ListOrdered,
    apply: (chain) => chain.toggleOrderedList()
  },
  {
    id: 'code',
    label: 'Code Block',
    description: 'Khối mã nguồn monospace',
    keywords: 'code block snippet ma nguon',
    icon: Code2,
    apply: (chain) => chain.toggleCodeBlock()
  },
  {
    id: 'quote',
    label: 'Callout / Quote',
    description: 'Khối ghi chú nổi bật hoặc trích dẫn',
    keywords: 'quote callout note ghi chu trich dan',
    icon: Quote,
    apply: (chain) => chain.toggleBlockquote()
  },
  {
    id: 'divider',
    label: 'Divider',
    description: 'Đường kẻ phân tách nội dung',
    keywords: 'divider hr line ke ngang duong ke',
    icon: Minus,
    apply: (chain) => chain.setHorizontalRule()
  }
];

const SLASH_TRIGGER_REGEX = /(?:^|\s)\/([\p{L}\p{N}_-]{0,20})$/u;

interface SlashState {
  open: boolean;
  query: string;
  rangeFrom: number;
  rangeTo: number;
  selectedIndex: number;
}

function normalizeSlashSearch(input: string): string {
  return input
    .replace(/[đĐ]/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function filterSlashCommands(query: string): SlashCommandItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return SLASH_COMMANDS;
  const qNorm = normalizeSlashSearch(q);
  return SLASH_COMMANDS.filter(
    (cmd) =>
      cmd.label.toLowerCase().includes(q) ||
      cmd.description.toLowerCase().includes(q) ||
      cmd.keywords.includes(q) ||
      normalizeSlashSearch(cmd.label).includes(qNorm) ||
      normalizeSlashSearch(cmd.description).includes(qNorm) ||
      cmd.keywords.includes(qNorm)
  );
}

function isSlashContextValid(state: Editor['state'], activeSlash: SlashState): boolean {
  if (!activeSlash.open) return false;
  const { from, empty, $from } = state.selection;
  if (!empty) return false;
  if ($from.parent.type.name === 'codeBlock') return false;
  if (from < activeSlash.rangeFrom || from > activeSlash.rangeTo) return false;
  const textBefore = $from.parent.textBetween(0, $from.parentOffset, '\0', '\0');
  const match = textBefore.match(SLASH_TRIGGER_REGEX);
  if (!match) return false;
  const query = match[1] ?? '';
  const tokenStart = from - (query.length + 1);
  return tokenStart === activeSlash.rangeFrom;
}

export interface BlockEditorProps {
  documentId: string;
  initialContent: TipTapDoc;
  readOnly?: boolean;
  placeholder?: string;
  reloadNonce?: number;
  hasUnsavedChanges?: boolean;
  onChange?: (doc: TipTapDoc) => void;
}

export function BlockEditor({
  documentId,
  initialContent,
  readOnly = false,
  placeholder = "Gõ '/' để mở Slash Menu chèn Heading, Checklist, Code Block hoặc viết Markdown...",
  reloadNonce,
  hasUnsavedChanges,
  onChange
}: BlockEditorProps) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const hasUnsavedChangesRef = useRef(Boolean(hasUnsavedChanges));
  hasUnsavedChangesRef.current = Boolean(hasUnsavedChanges);

  const safeInitialContent = useMemo(() => sanitizeTipTapDoc(initialContent), [initialContent]);
  const lastSyncedDocIdRef = useRef<string>(documentId);
  const lastReloadNonceRef = useRef<number | undefined>(reloadNonce);
  const lastServerJsonRef = useRef<string>(JSON.stringify(safeInitialContent));
  const lastCleanPmDocRef = useRef<Editor['state']['doc'] | null>(null);
  const localDirtyRef = useRef<boolean>(false);
  const isEditorReadyRef = useRef<boolean>(false);
  const isApplyingExternalContentRef = useRef<boolean>(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const copyErrorTimerRef = useRef<number | null>(null);

  const [slash, setSlash] = useState<SlashState>({
    open: false,
    query: '',
    rangeFrom: 0,
    rangeTo: 0,
    selectedIndex: 0
  });
  const [slashPos, setSlashPos] = useState<{ left: number; top: number; width: number; maxHeight: number }>({
    left: 8,
    top: 56,
    width: 288,
    maxHeight: 318
  });

  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false);
  const [linkUrlInput, setLinkUrlInput] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [copiedMarkdown, setCopiedMarkdown] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const filteredCommands = useMemo(() => filterSlashCommands(slash.query), [slash.query]);

  const slashRef = useRef(slash);
  slashRef.current = slash;
  const filteredCommandsRef = useRef(filteredCommands);
  filteredCommandsRef.current = filteredCommands;
  const executeSlashCommandRef = useRef<(cmd: SlashCommandItem) => void>(() => {});

  const applySlashState = useCallback((next: SlashState) => {
    slashRef.current = next;
    filteredCommandsRef.current = filterSlashCommands(next.query);
    setSlash(next);
  }, []);

  const closeSlashMenu = useCallback(() => {
    if (!slashRef.current.open) return;
    const closed: SlashState = { ...slashRef.current, open: false };
    slashRef.current = closed;
    setSlash(closed);
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (copyErrorTimerRef.current !== null) {
        window.clearTimeout(copyErrorTimerRef.current);
      }
    };
  }, []);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        link: false,
        heading: { levels: [1, 2, 3, 4, 5, 6] }
      }),
      CalloutAttribute,
      TaskList,
      TaskItem.configure({ nested: true }),
      Placeholder.configure({ placeholder }),
      Link.configure({
        openOnClick: true,
        autolink: true,
        isAllowedUri: (url) => isSafeLinkUrl(url),
        shouldAutoLink: (url) => isSafeLinkUrl(url),
        HTMLAttributes: {
          rel: 'noopener noreferrer',
          target: '_blank'
        }
      })
    ],
    content: safeInitialContent,
    editable: !readOnly,
    onCreate: ({ editor: ed }) => {
      lastCleanPmDocRef.current = ed.state.doc;
      isEditorReadyRef.current = true;
    },
    editorProps: {
      handleKeyDown: (view, event) => {
        if (!slashRef.current.open || readOnlyRef.current) return false;
        if (!isSlashContextValid(view.state, slashRef.current)) {
          closeSlashMenu();
          return false;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          closeSlashMenu();
          return true;
        }
        const cmds = filterSlashCommands(slashRef.current.query);
        if (cmds.length === 0) return false;

        if (event.key === 'ArrowDown') {
          event.preventDefault();
          applySlashState({
            ...slashRef.current,
            selectedIndex: (slashRef.current.selectedIndex + 1) % cmds.length
          });
          return true;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          applySlashState({
            ...slashRef.current,
            selectedIndex: (slashRef.current.selectedIndex - 1 + cmds.length) % cmds.length
          });
          return true;
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          const chosen = cmds[slashRef.current.selectedIndex] ?? cmds[0];
          if (chosen) executeSlashCommandRef.current(chosen);
          return true;
        }
        return false;
      }
    },
    onSelectionUpdate: ({ editor: ed }) => {
      if (!slashRef.current.open) return;
      if (readOnlyRef.current || !isSlashContextValid(ed.state, slashRef.current)) {
        closeSlashMenu();
      }
    },
    onBlur: ({ event }) => {
      const related = (event as FocusEvent | undefined)?.relatedTarget;
      if (related instanceof Node && menuRef.current?.contains(related)) {
        return;
      }
      closeSlashMenu();
    },
    onUpdate: ({ editor: ed, transaction }) => {
      if (!isEditorReadyRef.current || isApplyingExternalContentRef.current) return;
      if (!transaction.docChanged) return;
      if (
        !localDirtyRef.current &&
        lastCleanPmDocRef.current &&
        ed.state.doc.eq(lastCleanPmDocRef.current)
      ) {
        return;
      }

      localDirtyRef.current = true;
      const nextDoc = ed.getJSON() as TipTapDoc;
      onChangeRef.current?.(nextDoc);

      // Detect trailing `/query` in current text block for Slash Command Menu
      const { from, empty } = ed.state.selection;
      if (!empty || readOnlyRef.current) {
        closeSlashMenu();
        return;
      }
      const $from = ed.state.selection.$from;
      if ($from.parent.type.name === 'codeBlock') {
        closeSlashMenu();
        return;
      }
      const textBefore = $from.parent.textBetween(0, $from.parentOffset, '\0', '\0');
      const match = textBefore.match(SLASH_TRIGGER_REGEX);
      if (match) {
        const query = match[1] ?? '';
        const slashTokenLen = query.length + 1;
        applySlashState({
          open: true,
          query,
          rangeFrom: from - slashTokenLen,
          rangeTo: from,
          selectedIndex: 0
        });
      } else {
        closeSlashMenu();
      }
    }
  });

  useEffect(() => {
    if (hasUnsavedChanges === false) {
      localDirtyRef.current = false;
      if (editor) {
        lastCleanPmDocRef.current = editor.state.doc;
      }
    }
  }, [hasUnsavedChanges, editor]);

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!readOnly);
    if (readOnly) {
      closeSlashMenu();
      setLinkPopoverOpen(false);
    }
  }, [editor, readOnly, closeSlashMenu]);

  // Document Reset Guard: reset only on document switch, explicit reloadNonce bump, or clean remote update
  useEffect(() => {
    if (!editor) return;
    const nextServerJson = JSON.stringify(safeInitialContent);
    const docChanged = lastSyncedDocIdRef.current !== documentId;
    const reloadChanged = lastReloadNonceRef.current !== reloadNonce;

    if (docChanged || reloadChanged) {
      lastSyncedDocIdRef.current = documentId;
      lastReloadNonceRef.current = reloadNonce;
      lastServerJsonRef.current = nextServerJson;
      localDirtyRef.current = false;
      closeSlashMenu();
      isApplyingExternalContentRef.current = true;
      try {
        editor.commands.setContent(safeInitialContent, { emitUpdate: false });
        lastCleanPmDocRef.current = editor.state.doc;
      } finally {
        isApplyingExternalContentRef.current = false;
      }
      return;
    }

    if (nextServerJson !== lastServerJsonRef.current) {
      lastServerJsonRef.current = nextServerJson;
      const currentEditorJson = JSON.stringify(sanitizeTipTapDoc(editor.getJSON() as TipTapDoc));
      if (currentEditorJson === nextServerJson) {
        localDirtyRef.current = false;
        lastCleanPmDocRef.current = editor.state.doc;
      } else if (!localDirtyRef.current && !hasUnsavedChangesRef.current) {
        isApplyingExternalContentRef.current = true;
        try {
          editor.commands.setContent(safeInitialContent, { emitUpdate: false });
          lastCleanPmDocRef.current = editor.state.doc;
        } finally {
          isApplyingExternalContentRef.current = false;
        }
      }
    }
  }, [editor, documentId, reloadNonce, safeInitialContent, closeSlashMenu]);

  const computeSlashPosition = useCallback(
    (ed: Editor, rangeFrom: number, menuHeight = 310) => {
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
      const menuWidth = Math.min(288, Math.max(200, vw - 16));
      const maxHeight = Math.max(120, Math.min(318, vh - 16));
      const effectiveHeight = Math.min(menuHeight, maxHeight);

      try {
        const clampedPos = Math.max(0, Math.min(rangeFrom, ed.state.doc.content.size));
        const coords = ed.view.coordsAtPos(clampedPos);
        const clampedViewportLeft = Math.max(8, Math.min(coords.left, vw - menuWidth - 8));
        const belowTop = coords.bottom + 6;
        let clampedViewportTop: number;
        if (belowTop + effectiveHeight <= vh - 8) {
          clampedViewportTop = Math.max(8, belowTop);
        } else if (coords.top - 6 - effectiveHeight >= 8) {
          clampedViewportTop = coords.top - 6 - effectiveHeight;
        } else {
          clampedViewportTop = Math.max(8, vh - effectiveHeight - 8);
        }

        return {
          left: Math.round(clampedViewportLeft),
          top: Math.round(clampedViewportTop),
          width: menuWidth,
          maxHeight
        };
      } catch {
        return { left: 8, top: 56, width: menuWidth, maxHeight };
      }
    },
    []
  );

  useLayoutEffect(() => {
    if (!editor || !slash.open || readOnly) return;

    const updatePosition = () => {
      const actualHeight = menuRef.current?.offsetHeight || 310;
      setSlashPos(computeSlashPosition(editor, slash.rangeFrom, actualHeight));
    };

    updatePosition();

    const selectedEl = menuRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    selectedEl?.scrollIntoView?.({ block: 'nearest' });

    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [editor, slash.open, slash.rangeFrom, slash.selectedIndex, filteredCommands.length, readOnly, computeSlashPosition]);

  const executeSlashCommand = useCallback(
    (cmd: SlashCommandItem) => {
      if (!editor) return;
      const docSize = editor.state.doc.content.size;
      const from = Math.max(0, Math.min(slashRef.current.rangeFrom, docSize));
      const to = Math.max(from, Math.min(slashRef.current.rangeTo, docSize));
      cmd.apply(editor.chain().focus().deleteRange({ from, to })).run();
      applySlashState({ ...slashRef.current, open: false, query: '', selectedIndex: 0 });
    },
    [editor, applySlashState]
  );
  executeSlashCommandRef.current = executeSlashCommand;

  function openLinkPopover() {
    if (!editor) return;
    const existingHref = (editor.getAttributes('link').href as string | undefined) ?? '';
    setLinkUrlInput(existingHref);
    setLinkError(null);
    setLinkPopoverOpen((open) => !open);
  }

  function applyLink(e: React.FormEvent) {
    e.preventDefault();
    if (!editor) return;
    const trimmed = linkUrlInput.trim();
    if (!trimmed) {
      if (editor.isActive('link')) {
        editor.chain().focus().unsetLink().run();
      }
      setLinkError(null);
      setLinkPopoverOpen(false);
      return;
    }
    if (!isSafeLinkUrl(trimmed)) {
      setLinkError('URL không hợp lệ hoặc không an toàn (chỉ hỗ trợ https://, http://, mailto:, / hoặc #).');
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: trimmed }).run();
    setLinkError(null);
    setLinkPopoverOpen(false);
  }

  async function handleCopyMarkdown() {
    if (!editor) return;
    setCopyError(null);
    const md = tipTapDocToMarkdown(sanitizeTipTapDoc(editor.getJSON() as TipTapDoc));
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(md);
      setCopiedMarkdown(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedMarkdown(false), 1800);
    } catch {
      setCopiedMarkdown(false);
      setCopyError(
        'Không thể sao chép Markdown vào clipboard (trình duyệt có thể chặn quyền trên kết nối HTTP LAN).'
      );
      if (copyErrorTimerRef.current !== null) window.clearTimeout(copyErrorTimerRef.current);
      copyErrorTimerRef.current = window.setTimeout(() => setCopyError(null), 5000);
    }
  }

  const toolbarState = useEditorState({
    editor,
    selector: ({ editor: ed }) => {
      if (!ed) {
        return {
          bold: false,
          italic: false,
          strike: false,
          code: false,
          h1: false,
          h2: false,
          h3: false,
          taskList: false,
          bulletList: false,
          orderedList: false,
          blockquote: false,
          codeBlock: false,
          link: false,
          canUndo: false,
          canRedo: false,
          calloutVariant: null as CalloutVariant | null
        };
      }
      return {
        bold: ed.isActive('bold'),
        italic: ed.isActive('italic'),
        strike: ed.isActive('strike'),
        code: ed.isActive('code'),
        h1: ed.isActive('heading', { level: 1 }),
        h2: ed.isActive('heading', { level: 2 }),
        h3: ed.isActive('heading', { level: 3 }),
        taskList: ed.isActive('taskList'),
        bulletList: ed.isActive('bulletList'),
        orderedList: ed.isActive('orderedList'),
        blockquote: ed.isActive('blockquote'),
        codeBlock: ed.isActive('codeBlock'),
        link: ed.isActive('link'),
        canUndo: ed.can().undo(),
        canRedo: ed.can().redo(),
        calloutVariant: normalizeCalloutVariant(ed.getAttributes('blockquote').calloutVariant)
      };
    }
  });

  if (!editor) {
    return <div className="h-64 animate-pulse rounded-lg bg-surface" />;
  }

  const toolbarButtons: Array<{
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    active: boolean;
    isToggle: boolean;
    onClick: () => void;
  }> = [
    { label: 'Đậm', icon: Bold, active: toolbarState.bold, isToggle: true, onClick: () => editor.chain().focus().toggleBold().run() },
    { label: 'Nghiêng', icon: Italic, active: toolbarState.italic, isToggle: true, onClick: () => editor.chain().focus().toggleItalic().run() },
    { label: 'Gạch ngang', icon: Strikethrough, active: toolbarState.strike, isToggle: true, onClick: () => editor.chain().focus().toggleStrike().run() },
    { label: 'Code inline', icon: Code, active: toolbarState.code, isToggle: true, onClick: () => editor.chain().focus().toggleCode().run() },
    { label: 'Heading 1', icon: Heading1, active: toolbarState.h1, isToggle: true, onClick: () => editor.chain().focus().toggleHeading({ level: 1 }).run() },
    { label: 'Heading 2', icon: Heading2, active: toolbarState.h2, isToggle: true, onClick: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
    { label: 'Heading 3', icon: Heading3, active: toolbarState.h3, isToggle: true, onClick: () => editor.chain().focus().toggleHeading({ level: 3 }).run() },
    { label: 'Checklist', icon: CheckSquare, active: toolbarState.taskList, isToggle: true, onClick: () => editor.chain().focus().toggleTaskList().run() },
    { label: 'Danh sách', icon: List, active: toolbarState.bulletList, isToggle: true, onClick: () => editor.chain().focus().toggleBulletList().run() },
    { label: 'Đánh số', icon: ListOrdered, active: toolbarState.orderedList, isToggle: true, onClick: () => editor.chain().focus().toggleOrderedList().run() },
    { label: 'Trích dẫn', icon: Quote, active: toolbarState.blockquote, isToggle: true, onClick: () => editor.chain().focus().toggleBlockquote().run() },
    { label: 'Khối mã', icon: Code2, active: toolbarState.codeBlock, isToggle: true, onClick: () => editor.chain().focus().toggleCodeBlock().run() },
    { label: 'Đường kẻ ngang', icon: Minus, active: false, isToggle: false, onClick: () => editor.chain().focus().setHorizontalRule().run() }
  ];

  const isBlockquoteActive = !readOnly && toolbarState.blockquote;
  const activeCalloutVariant = toolbarState.calloutVariant;

  return (
    <div ref={containerRef} className="relative">
      {!readOnly && (
        <div className="mb-3 space-y-2">
          <div
            role="toolbar"
            aria-label="Thanh định dạng văn bản"
            className="flex flex-wrap items-center gap-0.5 rounded-lg border border-line bg-surface p-1"
          >
            {toolbarButtons.map((btn) => {
              const Icon = btn.icon;
              return (
                <button
                  key={btn.label}
                  type="button"
                  aria-label={btn.label}
                  aria-pressed={btn.isToggle ? btn.active : undefined}
                  title={btn.label}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={btn.onClick}
                  className={`inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-md text-sm transition-colors ${
                    btn.active ? 'bg-accent text-white' : 'text-muted hover:bg-surface-hover hover:text-ink'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </button>
              );
            })}

            <button
              type="button"
              aria-label="Chèn liên kết"
              aria-pressed={toolbarState.link || linkPopoverOpen}
              title="Chèn liên kết"
              onMouseDown={(e) => e.preventDefault()}
              onClick={openLinkPopover}
              className={`inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-md text-sm transition-colors ${
                toolbarState.link || linkPopoverOpen
                  ? 'bg-accent text-white'
                  : 'text-muted hover:bg-surface-hover hover:text-ink'
              }`}
            >
              <Link2 className="h-4 w-4" />
            </button>

            <span className="mx-1 h-4 w-px bg-line" aria-hidden="true" />

            <button
              type="button"
              aria-label="Hoàn tác"
              title="Hoàn tác"
              disabled={!toolbarState.canUndo}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().undo().run()}
              className="inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-md text-sm text-muted transition-colors hover:bg-surface-hover hover:text-ink disabled:opacity-35"
            >
              <Undo2 className="h-4 w-4" />
            </button>

            <button
              type="button"
              aria-label="Làm lại"
              title="Làm lại"
              disabled={!toolbarState.canRedo}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().redo().run()}
              className="inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-md text-sm text-muted transition-colors hover:bg-surface-hover hover:text-ink disabled:opacity-35"
            >
              <Redo2 className="h-4 w-4" />
            </button>

            <button
              type="button"
              aria-label="Sao chép Markdown"
              title="Sao chép Markdown"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void handleCopyMarkdown()}
              className="ml-1 inline-flex h-9 sm:h-8 items-center gap-1 rounded-md px-2.5 sm:px-2 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              {copiedMarkdown ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">{copiedMarkdown ? 'Đã chép' : 'Markdown'}</span>
            </button>

            <span className="ml-auto hidden px-2 text-xs text-muted sm:inline">Gõ / để chèn khối</span>
          </div>

          {copyError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs font-medium text-danger"
            >
              <span className="flex items-center gap-2">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>{copyError}</span>
              </span>
              <button
                type="button"
                onClick={() => setCopyError(null)}
                aria-label="Đóng thông báo lỗi sao chép"
                className="shrink-0 rounded p-0.5 hover:bg-bg/60"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {linkPopoverOpen && (
            <form
              noValidate
              onSubmit={applyLink}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setLinkPopoverOpen(false);
                }
              }}
              className="flex max-w-[calc(100vw-2rem)] flex-wrap items-center gap-2 rounded-lg border border-line bg-bg p-2 shadow-md"
            >
              <input
                autoFocus
                type="url"
                value={linkUrlInput}
                onChange={(e) => {
                  setLinkUrlInput(e.target.value);
                  if (linkError) setLinkError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setLinkPopoverOpen(false);
                  }
                }}
                placeholder="https://..."
                aria-label="URL liên kết"
                className="min-w-[200px] flex-1 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
              />
              <button
                type="submit"
                className="min-h-[36px] sm:min-h-0 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:bg-accent-hover"
              >
                Áp dụng
              </button>
              {editor.isActive('link') && (
                <button
                  type="button"
                  onClick={() => {
                    editor.chain().focus().unsetLink().run();
                    setLinkPopoverOpen(false);
                  }}
                  className="min-h-[36px] sm:min-h-0 rounded-md border border-line px-2.5 py-1.5 text-xs font-medium text-muted hover:bg-surface-hover hover:text-ink"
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

          {isBlockquoteActive && (
            <div
              role="group"
              aria-label="Kiểu Callout"
              className="flex flex-wrap items-center gap-1 rounded-lg border border-line bg-surface/70 px-2 py-1"
            >
              <span className="mr-1 text-[11px] font-semibold text-muted">Kiểu Callout:</span>
              {CALLOUT_VARIANT_OPTIONS.map((opt) => {
                const selected = activeCalloutVariant === opt.value;
                return (
                  <button
                    key={opt.label}
                    type="button"
                    aria-pressed={selected}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() =>
                      editor.chain().focus().updateAttributes('blockquote', { calloutVariant: opt.value }).run()
                    }
                    className={`min-h-[36px] sm:min-h-0 rounded px-2.5 sm:px-2 py-1.5 sm:py-0.5 text-[11px] font-medium transition-colors ${
                      selected
                        ? 'bg-accent text-white'
                        : 'border border-line bg-bg text-muted hover:bg-surface-hover hover:text-ink'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <div className="teamdesk-editor rounded-lg">
        <EditorContent editor={editor} />
      </div>

      {slash.open && !readOnly && (
        <div
          ref={menuRef}
          role="listbox"
          aria-label="Slash Command Menu"
          style={{
            left: `${slashPos.left}px`,
            top: `${slashPos.top}px`,
            width: `${slashPos.width}px`,
            maxHeight: `${slashPos.maxHeight}px`
          }}
          className="fixed z-50 flex flex-col overflow-hidden rounded-xl border border-line bg-bg shadow-lg"
        >
          <div className="shrink-0 border-b border-line bg-surface px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
            Chèn khối nội dung {slash.query ? `— "${slash.query}"` : ''}
          </div>
          {filteredCommands.length === 0 ? (
            <div className="px-3 py-3 text-xs text-muted">Không tìm thấy khối phù hợp.</div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto p-1">
              {filteredCommands.map((cmd, idx) => {
                const Icon = cmd.icon;
                const isSelected = idx === slash.selectedIndex;
                return (
                  <button
                    key={cmd.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseDown={(ev) => {
                      ev.preventDefault();
                      executeSlashCommand(cmd);
                    }}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                      isSelected ? 'bg-accent-soft text-accent' : 'text-ink hover:bg-surface-hover'
                    }`}
                  >
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line bg-bg">
                      <Icon className="h-4 w-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{cmd.label}</span>
                      <span className="block truncate text-xs text-muted">{cmd.description}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
