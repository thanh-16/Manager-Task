import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { EditorContent, Extension, useEditor, useEditorState, type Editor } from '@tiptap/react';
import Blockquote from '@tiptap/extension-blockquote';
import Collaboration, { isChangeOrigin } from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import Highlight from '@tiptap/extension-highlight';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import { Color, TextStyle } from '@tiptap/extension-text-style';
import StarterKit from '@tiptap/starter-kit';
import type { Awareness } from 'y-protocols/awareness';
import type * as Y from 'yjs';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  Bold,
  Check,
  CheckSquare,
  ChevronRightSquare,
  Code,
  Code2,
  Copy,
  Heading1,
  Heading2,
  Heading3,
  Image as ImageIcon,
  Italic,
  Kanban,
  Link2,
  List,
  ListOrdered,
  Loader2,
  MessageSquareText,
  Minus,
  Quote,
  Redo2,
  SlidersHorizontal,
  Strikethrough,
  Table2,
  Underline as UnderlineIcon,
  Undo2,
  X
} from 'lucide-react';
import {
  isSafeLinkUrl,
  sanitizeCommentAnchorId,
  sanitizeTipTapDoc,
  tipTapDocToMarkdown,
  type TipTapDoc
} from '@teamdesk/shared';
import { api, type SidebarDatabaseDto } from '../lib/api';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { BlockBackgroundColor } from './editor/blockTransforms';
import { BlockHandleGutter } from './editor/BlockHandleGutter';
import { CalloutBlock } from './editor/CalloutBlock';
import { EnhancedCodeBlock } from './editor/CodeBlockView';
import {
  CommentAnchorMark,
  getMappedDraftCommentRange,
  setDraftCommentHighlight,
  syncCommentAnchorVisualState,
  type CommentDraftRange
} from './editor/CommentAnchorMark';
import { EditorBubbleMenu } from './editor/EditorBubbleMenu';
import { ImageBlockExtension, ImageInsertPanel, validateImageFile } from './editor/ImageBlock';
import { LinkedDatabaseBlock } from './editor/LinkedDatabaseBlock';
import { MentionBlock } from './editor/MentionBlock';
import {
  detectMentionTrigger,
  isMentionContextValid,
  MentionSuggestionMenu,
  useMentionCandidates,
  type MentionCandidate,
  type MentionState
} from './editor/MentionSuggestion';
import { createTableExtensions, TableControlsBar } from './editor/TableControlsBar';
import { ToggleContent, ToggleDetails, ToggleSummary } from './editor/ToggleBlock';
import { EditorSessionContext, type EditorSessionContextValue } from './editor/nodeViewUtils';

function RouterSessionProvider({
  epoch,
  getEpoch,
  onNavigate,
  children
}: {
  epoch: number;
  getEpoch: () => number;
  onNavigate?: (to: string) => void;
  children: React.ReactNode;
}) {
  const routerNavigate = useNavigate();
  const navFn = useCallback(
    (to: string) => {
      if (onNavigate) {
        onNavigate(to);
      } else {
        routerNavigate(to);
      }
    },
    [onNavigate, routerNavigate]
  );
  const value = useMemo<EditorSessionContextValue>(
    () => ({ epoch, getEpoch, navigate: navFn }),
    [epoch, getEpoch, navFn]
  );
  return <EditorSessionContext.Provider value={value}>{children}</EditorSessionContext.Provider>;
}

const BlockquoteWithoutInputRule = Blockquote.extend({
  addInputRules() {
    return [];
  }
});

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

function stripNullBlockBg(doc: TipTapDoc): TipTapDoc {
  const cleanNodes = (nodes?: TipTapDoc['content']): TipTapDoc['content'] => {
    if (!Array.isArray(nodes)) return [];
    return nodes.map((node) => {
      let nextAttrs = node.attrs;
      if (nextAttrs && 'backgroundColor' in nextAttrs && nextAttrs.backgroundColor === null) {
        const rest = { ...nextAttrs };
        delete rest.backgroundColor;
        nextAttrs = Object.keys(rest).length > 0 ? rest : undefined;
      }
      const nextContent = Array.isArray(node.content) ? cleanNodes(node.content) : node.content;
      if (nextAttrs === node.attrs && nextContent === node.content) {
        return node;
      }
      const copy = { ...node };
      if (nextAttrs === undefined) {
        delete copy.attrs;
      } else {
        copy.attrs = nextAttrs;
      }
      if (nextContent !== undefined) {
        copy.content = nextContent;
      }
      return copy;
    });
  };
  return { ...doc, content: cleanNodes(doc.content) };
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
  },
  // M2a Content Blocks (appended after the 9 legacy commands to keep indices 0..8 stable)
  {
    id: 'toggle',
    label: 'Toggle',
    description: 'Danh sách ẩn/hiện có thể thu gọn (> )',
    keywords: 'toggle details collapse expand an hien thu gon',
    icon: ChevronRightSquare,
    apply: (chain) => chain.insertToggle()
  },
  {
    id: 'callout',
    label: 'Callout',
    description: 'Khối ghi chú có biểu tượng & màu nền tùy chỉnh',
    keywords: 'callout note box info warning ghi chu noi bat',
    icon: MessageSquareText,
    apply: (chain) => chain.insertCallout()
  },
  {
    id: 'table',
    label: 'Table',
    description: 'Bảng dữ liệu đơn giản (3×3)',
    keywords: 'table bang du lieu grid cot hang',
    icon: Table2,
    apply: (chain) => chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true })
  },
  {
    id: 'image',
    label: 'Image',
    description: 'Tải ảnh lên hoặc chèn từ đường dẫn URL',
    keywords: 'image img photo picture hinh anh upload',
    icon: ImageIcon,
    apply: (chain) => chain
  },
  // M2b F22 Inline Linked Database (appended at index 13; filtered out when onCreateInlineDatabase is omitted)
  {
    id: 'database',
    label: 'Inline Database',
    description: 'Tạo & nhúng bảng công việc trực tiếp trong trang',
    keywords: 'database db linked table board kanban bang cong viec nhung',
    icon: Kanban,
    apply: (chain) => chain
  }
];

const SLASH_TRIGGER_REGEX = /(?:^|\s)\/([\p{L}\p{N}_-]{0,20})$/u;
const PLUS_QUERY_REGEX = /^[\p{L}\p{N}_-]{0,20}$/u;

interface SlashState {
  open: boolean;
  query: string;
  rangeFrom: number;
  rangeTo: number;
  selectedIndex: number;
  triggerMode: 'slash' | 'plus';
}

function normalizeSlashSearch(input: string): string {
  return input
    .replace(/[đĐ]/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function slashMatchRank(cmd: SlashCommandItem, q: string, qNorm: string): number {
  const labelLower = cmd.label.toLowerCase();
  const labelNorm = normalizeSlashSearch(cmd.label);
  if (labelLower === q || labelNorm === qNorm || cmd.id === q || cmd.id === qNorm) return 0;
  if (labelLower.startsWith(q) || labelNorm.startsWith(qNorm)) return 1;
  if (labelLower.includes(q) || labelNorm.includes(qNorm)) return 2;
  return 3;
}

function filterSlashCommands(query: string, includeDatabase: boolean): SlashCommandItem[] {
  const available = includeDatabase
    ? SLASH_COMMANDS
    : SLASH_COMMANDS.filter((cmd) => cmd.id !== 'database');
  const q = query.trim().toLowerCase();
  if (!q) return available;
  const qNorm = normalizeSlashSearch(q);
  const matched = available.filter(
    (cmd) =>
      cmd.label.toLowerCase().includes(q) ||
      cmd.description.toLowerCase().includes(q) ||
      cmd.keywords.includes(q) ||
      normalizeSlashSearch(cmd.label).includes(qNorm) ||
      normalizeSlashSearch(cmd.description).includes(qNorm) ||
      cmd.keywords.includes(qNorm)
  );
  return matched
    .map((cmd, idx) => ({ cmd, idx, rank: slashMatchRank(cmd, q, qNorm) }))
    .sort((a, b) => a.rank - b.rank || a.idx - b.idx)
    .map((entry) => entry.cmd);
}

function isSlashContextValid(state: Editor['state'], activeSlash: SlashState): boolean {
  if (!activeSlash.open) return false;
  const { from, empty, $from } = state.selection;
  if (!empty) return false;
  if ($from.parent.type.name === 'codeBlock') return false;
  if (from < activeSlash.rangeFrom || from > activeSlash.rangeTo) return false;
  if (activeSlash.triggerMode === 'plus') {
    if ($from.parent.type.name !== 'paragraph') return false;
    const typed = state.doc.textBetween(activeSlash.rangeFrom, from, '\0', '\0');
    return PLUS_QUERY_REGEX.test(typed);
  }
  const textBefore = $from.parent.textBetween(0, $from.parentOffset, '\0', '\0');
  const match = textBefore.match(SLASH_TRIGGER_REGEX);
  if (!match) return false;
  const query = match[1] ?? '';
  const tokenStart = from - (query.length + 1);
  return tokenStart === activeSlash.rangeFrom;
}

export interface BlockEditorYjsConfig {
  doc: Y.Doc;
  provider: { awareness: Awareness };
  field?: string;
  user: {
    name: string;
    color: string;
  };
  onBound?: (editor: Editor) => void;
}

const EMPTY_RESOLVED_ANCHOR_IDS: ReadonlySet<string> = new Set();

export interface BlockEditorHandle {
  focusStart: () => void;
  getEditor: () => Editor | null;
  applyCommentAnchor: (anchorId: string, range?: CommentDraftRange) => boolean;
  removeCommentAnchor: (anchorId: string) => boolean;
  getMappedDraftRange: () => CommentDraftRange | null;
  scrollToCommentAnchor: (anchorId: string) => boolean;
}

export interface BlockEditorProps {
  documentId: string;
  initialContent: TipTapDoc;
  readOnly?: boolean;
  placeholder?: string;
  reloadNonce?: number;
  hasUnsavedChanges?: boolean;
  onChange?: (doc: TipTapDoc, meta?: { isRemote: boolean }) => void;
  spaceId?: string;
  pageId?: string;
  hostedDatabases?: SidebarDatabaseDto[];
  onCreateInlineDatabase?: (options?: {
    name?: string;
  }) => Promise<{ databaseId: string; viewId?: string | null } | null>;
  onCreateInlineComment?: (selection: { text: string; from: number; to: number }) => void;
  activeCommentId?: string | null;
  resolvedCommentAnchorIds?: ReadonlySet<string>;
  draftCommentRange?: CommentDraftRange | null;
  onSelectComment?: (anchorId: string) => void;
  onNavigate?: (path: string) => void;
  yjsConfig?: BlockEditorYjsConfig;
}

export const BlockEditor = React.forwardRef<BlockEditorHandle, BlockEditorProps>(function BlockEditor(
  {
    documentId,
    initialContent,
    readOnly = false,
    placeholder = "Gõ '/' để chèn khối, '@' để đề cập, '[[' để liên kết trang...",
    reloadNonce,
    hasUnsavedChanges,
    onChange,
    onCreateInlineDatabase,
    onCreateInlineComment,
    activeCommentId = null,
    resolvedCommentAnchorIds,
    draftCommentRange = null,
    onSelectComment,
    onNavigate,
    yjsConfig
  },
  ref
) {
  const inRouter = useInRouterContext();
  const isYjsActive = Boolean(yjsConfig);
  const isYjsActiveRef = useRef(isYjsActive);
  isYjsActiveRef.current = isYjsActive;
  const prevIsYjsActiveRef = useRef<boolean>(isYjsActive);
  const yjsOnBoundRef = useRef(yjsConfig?.onBound);
  yjsOnBoundRef.current = yjsConfig?.onBound;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const hasUnsavedChangesRef = useRef(Boolean(hasUnsavedChanges));
  hasUnsavedChangesRef.current = Boolean(hasUnsavedChanges);
  const onCreateInlineDatabaseRef = useRef(onCreateInlineDatabase);
  onCreateInlineDatabaseRef.current = onCreateInlineDatabase;
  const onSelectCommentRef = useRef(onSelectComment);
  onSelectCommentRef.current = onSelectComment;
  const activeCommentIdRef = useRef<string | null>(activeCommentId ?? null);
  activeCommentIdRef.current = activeCommentId ?? null;
  const effectiveResolvedAnchorIds = resolvedCommentAnchorIds ?? EMPTY_RESOLVED_ANCHOR_IDS;
  const resolvedAnchorIdsRef = useRef<ReadonlySet<string>>(effectiveResolvedAnchorIds);
  resolvedAnchorIdsRef.current = effectiveResolvedAnchorIds;
  const includeDatabaseSlash = Boolean(onCreateInlineDatabase);

  const safeInitialContent = useMemo(() => sanitizeTipTapDoc(initialContent), [initialContent]);
  const lastSyncedDocIdRef = useRef<string>(documentId);
  const lastReloadNonceRef = useRef<number | undefined>(reloadNonce);
  const lastServerJsonRef = useRef<string>(JSON.stringify(safeInitialContent));
  const lastCleanPmDocRef = useRef<Editor['state']['doc'] | null>(null);
  const localDirtyRef = useRef<boolean>(false);
  const isEditorReadyRef = useRef<boolean>(false);
  const isApplyingExternalContentRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);
  const docSessionEpochRef = useRef<number>(0);
  const [docSessionEpoch, setDocSessionEpoch] = useState<number>(0);
  const prevReadOnlyRef = useRef<boolean>(readOnly);

  const bumpSessionEpoch = useCallback(() => {
    docSessionEpochRef.current += 1;
    setDocSessionEpoch(docSessionEpochRef.current);
  }, []);

  const getSessionEpoch = useCallback(() => docSessionEpochRef.current, []);

  const standaloneSessionValue = useMemo<EditorSessionContextValue>(
    () => ({ epoch: docSessionEpoch, getEpoch: getSessionEpoch, navigate: onNavigate }),
    [docSessionEpoch, getSessionEpoch, onNavigate]
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  const editorCanvasRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const mentionMenuRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const copyErrorTimerRef = useRef<number | null>(null);

  const [compactToolbarOpen, setCompactToolbarOpen] = useState(false);

  const [slash, setSlash] = useState<SlashState>({
    open: false,
    query: '',
    rangeFrom: 0,
    rangeTo: 0,
    selectedIndex: 0,
    triggerMode: 'slash'
  });
  const [slashPos, setSlashPos] = useState<{ left: number; top: number; width: number; maxHeight: number }>({
    left: 8,
    top: 56,
    width: 288,
    maxHeight: 318
  });

  const [mention, setMention] = useState<MentionState>({
    open: false,
    mode: 'at',
    query: '',
    rangeFrom: 0,
    rangeTo: 0,
    selectedIndex: 0
  });
  const [mentionPos, setMentionPos] = useState<{ left: number; top: number; width: number; maxHeight: number }>({
    left: 8,
    top: 56,
    width: 300,
    maxHeight: 300
  });

  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false);
  const [linkUrlInput, setLinkUrlInput] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [imagePanelOpen, setImagePanelOpen] = useState(false);
  const [uploadingImageCount, setUploadingImageCount] = useState(0);
  const [creatingInlineDb, setCreatingInlineDb] = useState(false);
  const creatingInlineDbRef = useRef(false);
  const [copiedMarkdown, setCopiedMarkdown] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const editorInstanceRef = useRef<Editor | null>(null);
  const handleUploadImageFilesRef = useRef<(files: File[], dropPos?: number) => Promise<void>>(async () => {});

  const filteredCommands = useMemo(
    () => filterSlashCommands(slash.query, includeDatabaseSlash),
    [slash.query, includeDatabaseSlash]
  );

  const { candidates: mentionCandidates, loading: mentionLoading } = useMentionCandidates({
    open: mention.open && !readOnly,
    mode: mention.mode,
    query: mention.query,
    getEpoch: getSessionEpoch
  });

  const slashRef = useRef(slash);
  slashRef.current = slash;
  const slashOpenRef = useRef(slash.open);
  slashOpenRef.current = slash.open;
  const mentionRef = useRef(mention);
  mentionRef.current = mention;
  const mentionOpenRef = useRef(mention.open);
  mentionOpenRef.current = mention.open;
  const mentionCandidatesRef = useRef(mentionCandidates);
  mentionCandidatesRef.current = mentionCandidates;
  const filteredCommandsRef = useRef(filteredCommands);
  filteredCommandsRef.current = filteredCommands;
  const executeSlashCommandRef = useRef<(cmd: SlashCommandItem) => void>(() => {});
  const executeMentionSelectRef = useRef<(candidate: MentionCandidate) => void>(() => {});

  const applySlashState = useCallback((next: SlashState) => {
    slashRef.current = next;
    slashOpenRef.current = next.open;
    filteredCommandsRef.current = filterSlashCommands(next.query, Boolean(onCreateInlineDatabaseRef.current));
    setSlash(next);
  }, []);

  const closeSlashMenu = useCallback(() => {
    if (!slashRef.current.open) return;
    const closed: SlashState = { ...slashRef.current, open: false };
    slashRef.current = closed;
    slashOpenRef.current = false;
    setSlash(closed);
  }, []);

  const applyMentionState = useCallback((next: MentionState) => {
    mentionRef.current = next;
    mentionOpenRef.current = next.open;
    setMention(next);
  }, []);

  const closeMentionMenu = useCallback(() => {
    if (!mentionRef.current.open) return;
    const closed: MentionState = { ...mentionRef.current, open: false };
    mentionRef.current = closed;
    mentionOpenRef.current = false;
    setMention(closed);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      creatingInlineDbRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (copyErrorTimerRef.current !== null) {
        window.clearTimeout(copyErrorTimerRef.current);
      }
    };
  }, []);

  // Clamp mention selectedIndex when async candidates shrink
  useEffect(() => {
    if (!mention.open) return;
    if (mentionCandidates.length === 0 && mention.selectedIndex !== 0) {
      applyMentionState({ ...mentionRef.current, selectedIndex: 0 });
    } else if (mentionCandidates.length > 0 && mention.selectedIndex >= mentionCandidates.length) {
      applyMentionState({ ...mentionRef.current, selectedIndex: 0 });
    }
  }, [mention.open, mention.selectedIndex, mentionCandidates.length, applyMentionState]);

  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          link: false,
          codeBlock: false,
          blockquote: false,
          heading: { levels: [1, 2, 3, 4, 5, 6] },
          ...(isYjsActive ? { undoRedo: false } : {})
        }),
        BlockquoteWithoutInputRule,
        CalloutAttribute,
        BlockBackgroundColor,
        TextStyle,
        Color,
        Highlight.configure({ multicolor: true }),
        CommentAnchorMark,
        ToggleDetails,
        ToggleSummary,
        ToggleContent,
        CalloutBlock,
        ...createTableExtensions(),
        ImageBlockExtension,
        EnhancedCodeBlock,
        MentionBlock,
        LinkedDatabaseBlock,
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
        }),
        ...(yjsConfig
          ? [
              Collaboration.configure({
                document: yjsConfig.doc,
                field: yjsConfig.field ?? 'default'
              }),
              CollaborationCaret.configure({
                provider: yjsConfig.provider,
                user: yjsConfig.user,
                selectionRender: (user) => ({
                  class: 'ProseMirror-yjs-selection',
                  style: `background-color: ${user.color}38`
                })
              })
            ]
          : [])
      ],
      ...(isYjsActive ? {} : { content: safeInitialContent }),
      editable: !readOnly,
      onCreate: ({ editor: ed }) => {
        editorInstanceRef.current = ed;
        lastCleanPmDocRef.current = ed.state.doc;
        isEditorReadyRef.current = true;
        syncCommentAnchorVisualState(ed, activeCommentIdRef.current, resolvedAnchorIdsRef.current);
      },
    editorProps: {
      handleDOMEvents: {
        click: (view, event) => {
          if (!onSelectCommentRef.current) return false;
          if (!view.state.selection.empty) return false;
          if (typeof window !== 'undefined') {
            const domSelection = window.getSelection();
            if (domSelection && !domSelection.isCollapsed) return false;
          }
          const rawTarget = event.target;
          const targetEl =
            rawTarget instanceof Element
              ? rawTarget
              : rawTarget instanceof Node
                ? rawTarget.parentElement
                : null;
          if (!targetEl) return false;
          if (targetEl.closest('a, [data-node-view-chrome="true"]')) return false;

          const anchorIds: string[] = [];
          let cur: Element | null = targetEl;
          while (cur && cur !== view.dom) {
            const rawAnchor = cur.getAttribute('data-comment-anchor');
            const validAnchor = sanitizeCommentAnchorId(rawAnchor);
            if (validAnchor && !anchorIds.includes(validAnchor)) {
              anchorIds.push(validAnchor);
            }
            cur = cur.parentElement;
          }
          if (anchorIds.length === 0) return false;

          const resolvedSet = resolvedAnchorIdsRef.current;
          const chosenAnchorId = anchorIds.find((id) => !resolvedSet.has(id)) ?? anchorIds[0]!;
          onSelectCommentRef.current(chosenAnchorId);
          return false;
        }
      },
      handleKeyDown: (view, event) => {
        if (readOnlyRef.current || useWorkspaceStore.getState().commandPaletteOpen) return false;

        // Priority 1: @mention / [[page link]] suggestion menu
        if (mentionRef.current.open) {
          if (!isMentionContextValid(view.state, mentionRef.current)) {
            closeMentionMenu();
            return false;
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeMentionMenu();
            return true;
          }
          const items = mentionCandidatesRef.current;
          if (items.length === 0) return false;
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            applyMentionState({
              ...mentionRef.current,
              selectedIndex: (mentionRef.current.selectedIndex + 1) % items.length
            });
            return true;
          }
          if (event.key === 'ArrowUp') {
            event.preventDefault();
            applyMentionState({
              ...mentionRef.current,
              selectedIndex: (mentionRef.current.selectedIndex - 1 + items.length) % items.length
            });
            return true;
          }
          if (event.key === 'Enter' || event.key === 'Tab') {
            event.preventDefault();
            const chosen = items[mentionRef.current.selectedIndex] ?? items[0];
            if (chosen) executeMentionSelectRef.current(chosen);
            return true;
          }
          return false;
        }

        // Priority 2: Slash Command Menu
        if (!slashRef.current.open) return false;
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
        const cmds = filterSlashCommands(slashRef.current.query, Boolean(onCreateInlineDatabaseRef.current));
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
      },
      handlePaste: (view, event) => {
        if (readOnlyRef.current || !view.editable) return false;
        const dt = event.clipboardData;
        if (!dt) return false;
        const files: File[] = [];
        if (dt.files && dt.files.length > 0) {
          for (const file of Array.from(dt.files)) {
            if (file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/i.test(file.name)) {
              files.push(file);
            }
          }
        } else if (dt.items && dt.items.length > 0) {
          for (const item of Array.from(dt.items)) {
            if (item.kind === 'file' && item.type.startsWith('image/')) {
              const f = item.getAsFile();
              if (f) files.push(f);
            }
          }
        }
        if (files.length === 0) return false;
        event.preventDefault();
        void handleUploadImageFilesRef.current(files);
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved || readOnlyRef.current || !view.editable) return false;
        const dt = event.dataTransfer;
        if (!dt || !dt.files || dt.files.length === 0) return false;
        const files = Array.from(dt.files).filter(
          (file) => file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/i.test(file.name)
        );
        if (files.length === 0) return false;
        event.preventDefault();
        const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
        void handleUploadImageFilesRef.current(files, coords?.pos);
        return true;
      }
    },
    onSelectionUpdate: ({ editor: ed }) => {
      if (mentionRef.current.open && (readOnlyRef.current || !isMentionContextValid(ed.state, mentionRef.current))) {
        closeMentionMenu();
      }
      if (slashRef.current.open && (readOnlyRef.current || !isSlashContextValid(ed.state, slashRef.current))) {
        closeSlashMenu();
      }
    },
    onBlur: ({ event }) => {
      const related = (event as FocusEvent | undefined)?.relatedTarget;
      if (related instanceof Node && menuRef.current?.contains(related)) {
        return;
      }
      if (related instanceof Node && mentionMenuRef.current?.contains(related)) {
        return;
      }
      closeSlashMenu();
      closeMentionMenu();
    },
    onUpdate: ({ editor: ed, transaction }) => {
      if (!isEditorReadyRef.current || isApplyingExternalContentRef.current) return;
      if (!transaction.docChanged) return;

      const ySyncMeta = isYjsActiveRef.current
        ? (transaction.getMeta(ySyncPluginKey) as { isUndoRedoOperation?: boolean } | undefined)
        : undefined;
      const isUndoRedoYjs = Boolean(ySyncMeta?.isUndoRedoOperation);
      const isRemoteYjs = isYjsActiveRef.current && isChangeOrigin(transaction) && !isUndoRedoYjs;
      if (
        !isRemoteYjs &&
        !isUndoRedoYjs &&
        !localDirtyRef.current &&
        lastCleanPmDocRef.current &&
        ed.state.doc.eq(lastCleanPmDocRef.current)
      ) {
        return;
      }

      const nextDoc = stripNullBlockBg(ed.getJSON() as TipTapDoc);
      if (isRemoteYjs) {
        if (!localDirtyRef.current) {
          lastCleanPmDocRef.current = ed.state.doc;
        }
        onChangeRef.current?.(nextDoc, { isRemote: true });
        if (mentionRef.current.open && !isMentionContextValid(ed.state, mentionRef.current)) {
          closeMentionMenu();
        }
        if (slashRef.current.open && !isSlashContextValid(ed.state, slashRef.current)) {
          closeSlashMenu();
        }
        return;
      }

      localDirtyRef.current = true;
      onChangeRef.current?.(nextDoc, { isRemote: false });

      if (isUndoRedoYjs) {
        if (mentionRef.current.open && !isMentionContextValid(ed.state, mentionRef.current)) {
          closeMentionMenu();
        }
        if (slashRef.current.open && !isSlashContextValid(ed.state, slashRef.current)) {
          closeSlashMenu();
        }
        return;
      }

      const { from, empty } = ed.state.selection;
      if (!empty || readOnlyRef.current) {
        closeSlashMenu();
        closeMentionMenu();
        return;
      }
      const $from = ed.state.selection.$from;
      if ($from.parent.type.name === 'codeBlock') {
        closeSlashMenu();
        closeMentionMenu();
        return;
      }

      // Priority 1: Detect [[page link]] or @mention trigger
      const mentionMatch = detectMentionTrigger(ed.state);
      if (mentionMatch) {
        closeSlashMenu();
        applyMentionState({
          open: true,
          mode: mentionMatch.mode,
          query: mentionMatch.query,
          rangeFrom: mentionMatch.rangeFrom,
          rangeTo: mentionMatch.rangeTo,
          selectedIndex: 0
        });
        return;
      }
      closeMentionMenu();

      // Priority 2: Continue '+' triggered Slash Menu if typing filter query in the new paragraph
      if (
        slashRef.current.open &&
        slashRef.current.triggerMode === 'plus' &&
        $from.parent.type.name === 'paragraph' &&
        from >= slashRef.current.rangeFrom &&
        from <= $from.end()
      ) {
        const typed = ed.state.doc.textBetween(slashRef.current.rangeFrom, from, '\0', '\0');
        if (PLUS_QUERY_REGEX.test(typed)) {
          applySlashState({
            ...slashRef.current,
            query: typed,
            rangeTo: from,
            selectedIndex: 0
          });
          return;
        }
      }

      // Priority 3: Standard trailing '/query' Slash Command Menu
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
          selectedIndex: 0,
          triggerMode: 'slash'
        });
      } else {
        closeSlashMenu();
      }
    }
    },
    [yjsConfig?.doc ?? null, yjsConfig?.provider?.awareness ?? null]
  );

  useImperativeHandle(
    ref,
    () => ({
      focusStart: () => {
        if (!editor || editor.isDestroyed || readOnlyRef.current) return;
        editor.chain().focus('start', { scrollIntoView: false }).run();
      },
      getEditor: () => (editor && !editor.isDestroyed ? editor : null),
      applyCommentAnchor: (anchorId: string, range?: CommentDraftRange) => {
        if (!editor || editor.isDestroyed || readOnlyRef.current) return false;
        const ok = editor.commands.setCommentAnchor({
          anchorId,
          from: range?.from,
          to: range?.to
        });
        if (ok) {
          syncCommentAnchorVisualState(editor, activeCommentIdRef.current, resolvedAnchorIdsRef.current);
        }
        return ok;
      },
      removeCommentAnchor: (anchorId: string) => {
        if (!editor || editor.isDestroyed || readOnlyRef.current) return false;
        return editor.commands.removeCommentAnchor(anchorId);
      },
      getMappedDraftRange: () => {
        if (!editor || editor.isDestroyed) return null;
        return getMappedDraftCommentRange(editor);
      },
      scrollToCommentAnchor: (anchorId: string) => {
        if (!editor || editor.isDestroyed) return false;
        const valid = sanitizeCommentAnchorId(anchorId);
        if (!valid) return false;
        const span = editor.view.dom.querySelector<HTMLElement>(`[data-comment-anchor="${valid}"]`);
        if (!span) return false;
        span.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        return true;
      }
    }),
    [editor]
  );

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    syncCommentAnchorVisualState(editor, activeCommentId ?? null, effectiveResolvedAnchorIds);
  }, [editor, activeCommentId, effectiveResolvedAnchorIds]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    setDraftCommentHighlight(editor, draftCommentRange ?? null);
  }, [editor, draftCommentRange]);

  useEffect(() => {
    if (hasUnsavedChanges === false) {
      localDirtyRef.current = false;
      if (editor && !editor.isDestroyed) {
        lastCleanPmDocRef.current = editor.state.doc;
      }
    }
  }, [hasUnsavedChanges, editor]);

  const prevEditorInstanceRef = useRef<Editor | null>(null);
  useEffect(() => {
    editorInstanceRef.current = editor && !editor.isDestroyed ? editor : null;
    if (!editor || editor.isDestroyed) return;
    const isRecreated = prevEditorInstanceRef.current !== null && prevEditorInstanceRef.current !== editor;
    prevEditorInstanceRef.current = editor;
    if (isRecreated) {
      localDirtyRef.current = false;
      closeSlashMenu();
      closeMentionMenu();
      setLinkPopoverOpen(false);
      setImagePanelOpen(false);
      creatingInlineDbRef.current = false;
      setCreatingInlineDb(false);
      setUploadingImageCount(0);
      bumpSessionEpoch();
    }
    if (isYjsActiveRef.current && !editor.isDestroyed) {
      yjsOnBoundRef.current?.(editor);
    }
  }, [editor, closeSlashMenu, closeMentionMenu, bumpSessionEpoch]);

  useEffect(() => {
    if (!editor || editor.isDestroyed || !yjsConfig) return;
    editor.commands.updateUser(yjsConfig.user);
  }, [editor, yjsConfig?.user.name, yjsConfig?.user.color]);

  handleUploadImageFilesRef.current = async (files: File[], dropPos?: number) => {
    const ed = editorInstanceRef.current;
    if (!mountedRef.current || !ed || ed.isDestroyed || readOnlyRef.current || !ed.isEditable) return;
    const capturedEpoch = docSessionEpochRef.current;

    const isSessionActive = () => {
      const curEd = editorInstanceRef.current;
      return (
        mountedRef.current &&
        docSessionEpochRef.current === capturedEpoch &&
        Boolean(curEd) &&
        !curEd!.isDestroyed &&
        !readOnlyRef.current &&
        curEd!.isEditable
      );
    };

    for (const file of files) {
      if (!isSessionActive()) break;
      const validationErr = validateImageFile(file);
      if (validationErr) {
        useWorkspaceStore.getState().pushToast({ message: validationErr, variant: 'error' });
        continue;
      }
      setUploadingImageCount((c) => c + 1);
      try {
        const res = await api.uploadImage(file);
        if (!isSessionActive()) break;
        const curEd = editorInstanceRef.current!;

        const imgNode = {
          type: 'image',
          attrs: {
            src: res.upload.url,
            alt: res.upload.filename,
            width: null,
            caption: ''
          }
        };
        if (typeof dropPos === 'number' && dropPos >= 0 && dropPos <= curEd.state.doc.content.size) {
          curEd.chain().focus().insertContentAt(dropPos, imgNode).run();
        } else {
          curEd.chain().focus().insertContent(imgNode).run();
        }
      } catch (err) {
        if (!mountedRef.current || docSessionEpochRef.current !== capturedEpoch || readOnlyRef.current) {
          break;
        }
        const msg = err instanceof Error ? err.message : 'Không thể tải ảnh lên.';
        useWorkspaceStore.getState().pushToast({ message: msg, variant: 'error' });
      } finally {
        if (mountedRef.current && docSessionEpochRef.current === capturedEpoch) {
          setUploadingImageCount((c) => Math.max(0, c - 1));
        }
      }
    }
  };

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.setEditable(!readOnly);
    const becameReadOnly = readOnly && !prevReadOnlyRef.current;
    prevReadOnlyRef.current = readOnly;
    if (readOnly) {
      if (becameReadOnly) {
        bumpSessionEpoch();
      }
      setUploadingImageCount(0);
      creatingInlineDbRef.current = false;
      setCreatingInlineDb(false);
      closeSlashMenu();
      closeMentionMenu();
      setLinkPopoverOpen(false);
      setImagePanelOpen(false);
      setCompactToolbarOpen(false);
    }
  }, [editor, readOnly, closeSlashMenu, closeMentionMenu, bumpSessionEpoch]);

  // Document Reset Guard: reset only on document switch, explicit reloadNonce bump, or clean remote update
  useEffect(() => {
    const wasYjsActive = prevIsYjsActiveRef.current;
    prevIsYjsActiveRef.current = isYjsActive;
    if (!editor || editor.isDestroyed) return;
    if (isYjsActive) {
      lastSyncedDocIdRef.current = documentId;
      lastReloadNonceRef.current = reloadNonce;
      return;
    }
    const nextServerJson = JSON.stringify(safeInitialContent);
    if (wasYjsActive) {
      // Skip setContent on the exact commit where isYjsActive transitions true -> false because
      // useEditor destroys the previous Yjs Editor and recreates a fresh non-Yjs Editor with safeInitialContent.
      lastSyncedDocIdRef.current = documentId;
      lastReloadNonceRef.current = reloadNonce;
      lastServerJsonRef.current = nextServerJson;
      localDirtyRef.current = false;
      return;
    }
    const docChanged = lastSyncedDocIdRef.current !== documentId;
    const reloadChanged = lastReloadNonceRef.current !== reloadNonce;

    if (docChanged || reloadChanged) {
      lastSyncedDocIdRef.current = documentId;
      lastReloadNonceRef.current = reloadNonce;
      lastServerJsonRef.current = nextServerJson;
      localDirtyRef.current = false;
      closeSlashMenu();
      closeMentionMenu();
      setImagePanelOpen(false);
      setLinkPopoverOpen(false);
      creatingInlineDbRef.current = false;
      setCreatingInlineDb(false);
      bumpSessionEpoch();
      setUploadingImageCount(0);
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
        bumpSessionEpoch();
        setUploadingImageCount(0);
        creatingInlineDbRef.current = false;
        setCreatingInlineDb(false);
        isApplyingExternalContentRef.current = true;
        try {
          editor.commands.setContent(safeInitialContent, { emitUpdate: false });
          lastCleanPmDocRef.current = editor.state.doc;
        } finally {
          isApplyingExternalContentRef.current = false;
        }
      }
    }
  }, [editor, documentId, reloadNonce, safeInitialContent, isYjsActive, closeSlashMenu, closeMentionMenu, bumpSessionEpoch]);

  // Capture-phase Escape stacking for Mention popup & compact toolbar link popover (respects CommandPalette & isolates SidePeekDrawer)
  useEffect(() => {
    if (!mention.open && !linkPopoverOpen) return;
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      if (ev.defaultPrevented || useWorkspaceStore.getState().commandPaletteOpen) return;
      if (mentionRef.current.open) {
        ev.preventDefault();
        ev.stopPropagation();
        closeMentionMenu();
        return;
      }
      if (linkPopoverOpen) {
        ev.preventDefault();
        ev.stopPropagation();
        setLinkPopoverOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [mention.open, linkPopoverOpen, closeMentionMenu]);

  const computeFloatingMenuPosition = useCallback(
    (ed: Editor, rangeFrom: number, desiredWidth = 288, menuHeight = 310) => {
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
      const menuWidth = Math.min(desiredWidth, Math.max(200, vw - 16));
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
    if (!editor || editor.isDestroyed || !slash.open || readOnly) return;

    const updatePosition = () => {
      if (editor.isDestroyed) return;
      const actualHeight = menuRef.current?.offsetHeight || 310;
      setSlashPos(computeFloatingMenuPosition(editor, slash.rangeFrom, 288, actualHeight));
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
  }, [editor, slash.open, slash.rangeFrom, slash.selectedIndex, filteredCommands.length, readOnly, computeFloatingMenuPosition]);

  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || !mention.open || readOnly) return;

    const updatePosition = () => {
      if (editor.isDestroyed) return;
      const actualHeight = mentionMenuRef.current?.offsetHeight || 300;
      setMentionPos(computeFloatingMenuPosition(editor, mention.rangeFrom, 300, actualHeight));
    };

    updatePosition();

    const selectedEl = mentionMenuRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    selectedEl?.scrollIntoView?.({ block: 'nearest' });

    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [editor, mention.open, mention.rangeFrom, mention.selectedIndex, mentionCandidates.length, readOnly, computeFloatingMenuPosition]);

  const executeMentionSelect = useCallback(
    (candidate: MentionCandidate) => {
      if (!editor || editor.isDestroyed || readOnlyRef.current) return;
      const docSize = editor.state.doc.content.size;
      const from = Math.max(0, Math.min(mentionRef.current.rangeFrom, docSize));
      const to = Math.max(from, Math.min(mentionRef.current.rangeTo, docSize));

      editor
        .chain()
        .focus()
        .deleteRange({ from, to })
        .insertContent([
          {
            type: 'mention',
            attrs: {
              id: candidate.id,
              label: candidate.label,
              mentionType: candidate.mentionType
            }
          },
          { type: 'text', text: ' ' }
        ])
        .run();
      closeMentionMenu();
    },
    [editor, closeMentionMenu]
  );
  executeMentionSelectRef.current = executeMentionSelect;

  const executeSlashCommand = useCallback(
    (cmd: SlashCommandItem) => {
      if (!editor || editor.isDestroyed) return;
      const docSize = editor.state.doc.content.size;
      const from = Math.max(0, Math.min(slashRef.current.rangeFrom, docSize));
      const to = Math.max(from, Math.min(slashRef.current.rangeTo, docSize));
      if (cmd.id === 'image') {
        if (to > from) {
          editor.chain().focus().deleteRange({ from, to }).run();
        }
        applySlashState({ ...slashRef.current, open: false, query: '', selectedIndex: 0 });
        setLinkPopoverOpen(false);
        setImagePanelOpen(true);
        return;
      }
      if (cmd.id === 'database') {
        if (to > from) {
          editor.chain().focus().deleteRange({ from, to }).run();
        }
        applySlashState({ ...slashRef.current, open: false, query: '', selectedIndex: 0 });
        const creator = onCreateInlineDatabaseRef.current;
        if (!creator || creatingInlineDbRef.current) return;
        const capturedEpoch = docSessionEpochRef.current;
        creatingInlineDbRef.current = true;
        setCreatingInlineDb(true);
        void creator()
          .then((result) => {
            if (
              !mountedRef.current ||
              docSessionEpochRef.current !== capturedEpoch ||
              readOnlyRef.current ||
              !editorInstanceRef.current ||
              editorInstanceRef.current.isDestroyed ||
              !editorInstanceRef.current.isEditable
            ) {
              return;
            }
            if (result?.databaseId) {
              editorInstanceRef.current
                .chain()
                .focus()
                .insertLinkedDatabase({
                  databaseId: result.databaseId,
                  viewId: result.viewId ?? null
                })
                .run();
            }
          })
          .catch((err) => {
            if (!mountedRef.current || docSessionEpochRef.current !== capturedEpoch) return;
            const msg = err instanceof Error ? err.message : 'Không thể tạo bảng công việc nhúng.';
            useWorkspaceStore.getState().pushToast({ message: msg, variant: 'error' });
          })
          .finally(() => {
            if (docSessionEpochRef.current === capturedEpoch) {
              creatingInlineDbRef.current = false;
              if (mountedRef.current) {
                setCreatingInlineDb(false);
              }
            }
          });
        return;
      }
      const chain = editor.chain().focus();
      const afterDelete = to > from ? chain.deleteRange({ from, to }) : chain;
      cmd.apply(afterDelete).run();
      applySlashState({ ...slashRef.current, open: false, query: '', selectedIndex: 0 });
    },
    [editor, applySlashState]
  );
  executeSlashCommandRef.current = executeSlashCommand;

  const handlePlusInsert = useCallback(
    (newCaretPos: number) => {
      if (readOnlyRef.current) return;
      closeMentionMenu();
      applySlashState({
        open: true,
        query: '',
        rangeFrom: newCaretPos,
        rangeTo: newCaretPos,
        selectedIndex: 0,
        triggerMode: 'plus'
      });
    },
    [applySlashState, closeMentionMenu]
  );

  function openLinkPopover() {
    if (!editor || editor.isDestroyed) return;
    const existingHref = (editor.getAttributes('link').href as string | undefined) ?? '';
    setLinkUrlInput(existingHref);
    setLinkError(null);
    setLinkPopoverOpen((open) => !open);
  }

  function applyLink(e: React.FormEvent) {
    e.preventDefault();
    if (!editor || editor.isDestroyed) return;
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
    if (!editor || editor.isDestroyed) return;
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
      if (!ed || ed.isDestroyed) {
        return {
          bold: false,
          italic: false,
          underline: false,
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
          inTable: false,
          inTableHeader: false,
          canUndo: false,
          canRedo: false,
          calloutVariant: null as CalloutVariant | null
        };
      }
      return {
        bold: ed.isActive('bold'),
        italic: ed.isActive('italic'),
        underline: ed.isActive('underline'),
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
        inTable: ed.isActive('table'),
        inTableHeader: ed.isActive('tableHeader'),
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
    { label: 'Gạch chân', icon: UnderlineIcon, active: toolbarState.underline, isToggle: true, onClick: () => editor.chain().focus().toggleUnderline().run() },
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

  const editorCanvasContent = (
    <div
      ref={editorCanvasRef}
      className={`teamdesk-editor-canvas relative min-w-0 max-w-full ${readOnly ? 'pl-0' : 'pl-10 sm:pl-12'}`}
    >
      <BlockHandleGutter
        editor={editor}
        readOnly={readOnly}
        editorCanvasRef={editorCanvasRef}
        onPlusInsert={handlePlusInsert}
      />
      <EditorBubbleMenu
        editor={editor}
        readOnly={readOnly}
        slashOpenRef={slashOpenRef}
        mentionOpenRef={mentionOpenRef}
        onCreateInlineComment={onCreateInlineComment}
      />
      <EditorContent editor={editor} />
    </div>
  );

  return (
    <div ref={containerRef} className="relative">
      {!readOnly && (
        <div className="mb-2 space-y-2" data-print-hide="true">
          {/* Minimal Notion-style toggle trigger for optional compact formatting toolbar (mobile & touch friendly) */}
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              data-testid="toggle-compact-toolbar"
              aria-label={compactToolbarOpen ? 'Ẩn thanh định dạng' : 'Hiện thanh định dạng'}
              aria-expanded={compactToolbarOpen}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setCompactToolbarOpen((open) => !open)}
              className={`inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                compactToolbarOpen
                  ? 'bg-accent-soft text-accent'
                  : 'text-muted hover:bg-surface-hover hover:text-ink'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Định dạng</span>
            </button>
            <span className="hidden text-xs text-muted sm:inline">
              Bôi đen để định dạng • Gõ / hoặc @
            </span>
          </div>

          {compactToolbarOpen && (
            <div
              role="toolbar"
              aria-label="Thanh định dạng văn bản"
              className="flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-line bg-surface p-1"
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
            </div>
          )}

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
              {!editor.isDestroyed && editor.isActive('link') && (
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

          {!readOnly && toolbarState.inTable && (
            <TableControlsBar editor={editor} inHeaderRow={toolbarState.inTableHeader} />
          )}

          {!readOnly && imagePanelOpen && (
            <ImageInsertPanel
              key={`${documentId}:${reloadNonce ?? 0}:${docSessionEpoch}`}
              onInsertImage={({ src, alt }) => {
                const targetDocId = documentId;
                const targetReloadNonce = reloadNonce;
                const targetEpoch = docSessionEpoch;
                if (
                  !mountedRef.current ||
                  readOnlyRef.current ||
                  !editor ||
                  editor.isDestroyed ||
                  !editor.isEditable ||
                  lastSyncedDocIdRef.current !== targetDocId ||
                  lastReloadNonceRef.current !== targetReloadNonce ||
                  docSessionEpochRef.current !== targetEpoch
                ) {
                  return;
                }
                editor
                  .chain()
                  .focus()
                  .insertContent({
                    type: 'image',
                    attrs: { src, alt: alt ?? null, width: null, caption: '' }
                  })
                  .run();
              }}
              onClose={() => setImagePanelOpen(false)}
            />
          )}

          {!readOnly && uploadingImageCount > 0 && (
            <div
              role="status"
              aria-live="polite"
              className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-muted"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" aria-hidden="true" />
              <span>Đang tải ảnh lên...</span>
            </div>
          )}

          {!readOnly && creatingInlineDb && (
            <div
              role="status"
              aria-live="polite"
              className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-muted"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" aria-hidden="true" />
              <span>Đang tạo bảng công việc nhúng...</span>
            </div>
          )}
        </div>
      )}

      <div className="teamdesk-editor min-w-0 max-w-full rounded-lg">
        {inRouter ? (
          <RouterSessionProvider
            epoch={docSessionEpoch}
            getEpoch={getSessionEpoch}
            onNavigate={onNavigate}
          >
            {editorCanvasContent}
          </RouterSessionProvider>
        ) : (
          <EditorSessionContext.Provider value={standaloneSessionValue}>
            {editorCanvasContent}
          </EditorSessionContext.Provider>
        )}
      </div>

      {mention.open && !readOnly && (
        <MentionSuggestionMenu
          menuRef={mentionMenuRef}
          mode={mention.mode}
          query={mention.query}
          position={mentionPos}
          candidates={mentionCandidates}
          selectedIndex={mention.selectedIndex}
          loading={mentionLoading}
          onSelect={executeMentionSelect}
          onHoverIndex={(idx) =>
            applyMentionState({
              ...mentionRef.current,
              selectedIndex: idx
            })
          }
        />
      )}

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
});
