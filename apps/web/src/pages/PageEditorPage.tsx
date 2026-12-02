import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  Check,
  ChevronRight,
  Copy,
  FileCode2,
  FileText,
  History,
  Image as ImageIcon,
  Kanban,
  LayoutTemplate,
  Link2,
  Loader2,
  Lock,
  MessageSquare,
  MoreHorizontal,
  MoveVertical,
  Plus,
  Printer,
  RefreshCw,
  Smile,
  Star,
  Trash2,
  Unlock,
  X
} from 'lucide-react';
import type { Editor } from '@tiptap/react';
import { yUndoPluginKey } from '@tiptap/y-tiptap';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  extractPlainTextFromTipTap,
  isValidCoverImage,
  markdownToTipTapDoc,
  sanitizeTipTapDoc,
  tipTapDocToMarkdown,
  type CustomPropertyValue,
  type CustomValuesMap,
  type PageFontFamily,
  type TipTapDoc,
  type TipTapNode,
  type UpdatePageRequest,
  type YjsResetMessage
} from '@teamdesk/shared';
import { ActivityLogPanel } from '../components/ActivityLogPanel';
import { renderNodeIcon } from '../components/AppShell';
import { getInitials } from '../components/Badge';
import {
  BlockEditor,
  type BlockEditorHandle,
  type BlockEditorYjsConfig
} from '../components/BlockEditor';
import { CommentThread } from '../components/CommentThread';
import { generateCommentAnchorId } from '../components/editor/CommentAnchorMark';
import { EmojiIconPicker } from '../components/EmojiIconPicker';
import {
  EmptyPageStarter,
  isTipTapDocEmpty,
  type QuickPageTemplate
} from '../components/EmptyPageStarter';
import {
  InlineCommentMargin,
  useIsDesktopInlineRail,
  type PendingInlineComment
} from '../components/InlineCommentMargin';
import { InlineDatabaseView } from '../components/InlineDatabaseView';
import { PageVersionHistoryDrawer } from '../components/PageVersionHistoryDrawer';
import { PropertiesList } from '../components/PropertiesList';
import { extractCustomValuesMap } from '../components/SidePeekDrawer';
import { SaveAsTemplateModal, TemplateGalleryModal } from '../components/TemplateGalleryModal';
import { TopBarPortal } from '../components/TopBarContext';
import { usePageComments } from '../hooks/usePageComments';
import {
  ApiClientError,
  api,
  type CommentDto,
  type DatabasePropertyDto,
  type PageDetailDto,
  type RestorePageVersionResponse,
  type SelectOptionDto,
  type SpaceDto
} from '../lib/api';
import {
  COVER_GRADIENT_PRESETS,
  DEFAULT_COVER_PRESET_ID,
  copyTextToClipboard,
  findCoverPreset
} from '../lib/pageAppearance';
import { realtimeTransport } from '../hooks/useRealtime';
import {
  TeamDeskYjsProvider,
  getCollaboratorColor,
  type TeamDeskYjsProviderState
} from '../lib/yjsProvider';
import { useWorkspaceStore, type PresenceUser } from '../store/useWorkspaceStore';

type SaveStatus = 'idle' | 'saving' | 'saved' | 'conflict' | 'error';
const EMPTY_PRESENCE: PresenceUser[] = [];

interface PendingPageMetaPatch {
  icon?: string | null;
  coverImage?: string | null;
  coverPosition?: number;
  fullWidth?: boolean;
  smallText?: boolean;
  fontFamily?: PageFontFamily;
}

const FALLBACK_STATUSES: SelectOptionDto[] = [
  { key: 'backlog', label: 'Backlog', color: 'slate' },
  { key: 'todo', label: 'Todo', color: 'blue' },
  { key: 'in_progress', label: 'In Progress', color: 'amber' },
  { key: 'review', label: 'In Review', color: 'purple' },
  { key: 'done', label: 'Done', color: 'emerald' }
];

const FALLBACK_PRIORITIES: SelectOptionDto[] = [
  { key: 'low', label: 'Low', color: 'slate' },
  { key: 'medium', label: 'Medium', color: 'blue' },
  { key: 'high', label: 'High', color: 'amber' },
  { key: 'urgent', label: 'Urgent', color: 'rose' }
];

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/u).filter(Boolean).length;
}

function isEmojiIcon(icon: string | null | undefined): boolean {
  const trimmed = icon?.trim() ?? '';
  return Boolean(trimmed) && !/^[a-z0-9-]+$/i.test(trimmed);
}

function extractEmbeddedDatabaseIds(doc: TipTapDoc | null | undefined): Set<string> {
  const ids = new Set<string>();
  const walk = (nodes?: TipTapNode[]) => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      if (node.type === 'linkedDatabase') {
        const dbId = typeof node.attrs?.databaseId === 'string' ? node.attrs.databaseId.trim().toLowerCase() : '';
        if (dbId) ids.add(dbId);
      }
      if (Array.isArray(node.content)) {
        walk(node.content);
      }
    }
  };
  walk(doc?.content);
  return ids;
}

const GENERIC_EMPTY_TITLES = new Set(['', 'untitled', 'trang mới', 'trang con mới']);
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INITIAL_YJS_STATE: TeamDeskYjsProviderState = {
  synced: false,
  resyncing: false,
  epoch: null,
  isSeeded: false,
  shouldSeed: false,
  canWrite: false,
  isLocked: false,
  syncedRowVersion: 1
};

export function PageEditorPage() {
  const { pageId } = useParams();
  return <PageEditorContent key={pageId ?? 'empty'} pageId={pageId} />;
}

function PageEditorContent({ pageId }: { pageId: string | undefined }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const highlightedCommentId = searchParams.get('comment');
  const queryClient = useQueryClient();
  const isDesktopInlineRail = useIsDesktopInlineRail();

  const session = useWorkspaceStore((s) => s.session);
  const wsConnected = useWorkspaceStore((s) => s.wsConnected);
  const workspaceId = session?.workspace.id ?? null;
  const userId = session?.user.id ?? null;
  const displayName = session?.user.displayName ?? 'Thành viên';
  const collaboratorColor = useMemo(() => getCollaboratorColor(userId ?? 'anonymous'), [userId]);
  const presenceUsers = useWorkspaceStore((s) =>
    pageId ? (s.presenceByRoom[`page:${pageId}`] ?? EMPTY_PRESENCE) : EMPTY_PRESENCE
  );
  const canWriteRole = session?.role === 'admin' || session?.role === 'member';

  const [title, setTitle] = useState('');
  const [rowVersion, setRowVersion] = useState(1);
  const [pageIcon, setPageIcon] = useState<string | null>('file-text');
  const [coverImage, setCoverImage] = useState<string | null>(null);
  const [coverPosition, setCoverPosition] = useState<number>(50);
  const [fullWidth, setFullWidth] = useState<boolean>(false);
  const [smallText, setSmallText] = useState<boolean>(false);
  const [fontFamily, setFontFamily] = useState<PageFontFamily>('sans');
  const [bodyTextForCount, setBodyTextForCount] = useState('');
  const [isEmptyBody, setIsEmptyBody] = useState(false);
  const [embeddedDbIds, setEmbeddedDbIds] = useState<Set<string>>(() => new Set());
  const [templateGalleryOpen, setTemplateGalleryOpen] = useState(false);
  const [creatingInlineDb, setCreatingInlineDb] = useState(false);

  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [hasDirtyDraft, setHasDirtyDraft] = useState(false);
  const [editorReloadNonce, setEditorReloadNonce] = useState(0);
  const [customDrafts, setCustomDrafts] = useState<Record<string, string>>({});
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false);
  const [templateSavedNotice, setTemplateSavedNotice] = useState<string | null>(null);

  // Realtime Yjs CRDT session state
  const [yjsSessionNonce, setYjsSessionNonce] = useState(0);
  const [activeYjsProvider, setActiveYjsProvider] = useState<TeamDeskYjsProvider | null>(null);
  const [yjsState, setYjsState] = useState<TeamDeskYjsProviderState>(INITIAL_YJS_STATE);

  // Page header & top-bar popover states
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);
  const [coverPickerTab, setCoverPickerTab] = useState<'gallery' | 'link'>('gallery');
  const [coverUrlDraft, setCoverUrlDraft] = useState('');
  const [coverUrlError, setCoverUrlError] = useState<string | null>(null);
  const [coverRepositioning, setCoverRepositioning] = useState(false);
  const [coverImgBroken, setCoverImgBroken] = useState(false);
  const [pageMenuOpen, setPageMenuOpen] = useState(false);

  // M4c Collaboration states (F35 Inline Comments, F37 Activity Log, F39 Version History)
  const [pendingInlineComment, setPendingInlineComment] = useState<PendingInlineComment | null>(null);
  const [isSubmittingInlineComment, setIsSubmittingInlineComment] = useState(false);
  const [inlineCommentDraftError, setInlineCommentDraftError] = useState<string | null>(null);
  const [activeCommentAnchorId, setActiveCommentAnchorId] = useState<string | null>(null);
  const [showResolvedInline, setShowResolvedInline] = useState(false);
  const [mobileInlineOpen, setMobileInlineOpen] = useState(false);
  const [discussionTab, setDiscussionTab] = useState<'comments' | 'activity'>('comments');
  const [versionHistoryOpen, setVersionHistoryOpen] = useState(false);

  const pendingInlineCommentRef = useRef<PendingInlineComment | null>(null);
  pendingInlineCommentRef.current = pendingInlineComment;
  const submittingInlineCommentRef = useRef(false);
  const lastDeepLinkedCommentRef = useRef<string | null>(null);

  const {
    allComments,
    commentById,
    childrenByParent,
    anchoredRoots,
    resolvedAnchorIds
  } = usePageComments(pageId);
  const allCommentsRef = useRef<CommentDto[]>(allComments);
  allCommentsRef.current = allComments;
  const prevResolvedAnchorIdsRef = useRef<ReadonlySet<string>>(resolvedAnchorIds);

  useEffect(() => {
    const prev = prevResolvedAnchorIdsRef.current;
    prevResolvedAnchorIdsRef.current = resolvedAnchorIds;
    if (
      activeCommentAnchorId &&
      !prev.has(activeCommentAnchorId) &&
      resolvedAnchorIds.has(activeCommentAnchorId)
    ) {
      setActiveCommentAnchorId(null);
    }
  }, [activeCommentAnchorId, resolvedAnchorIds]);

  const dirtyCustomKeysRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const titleTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const blockEditorRef = useRef<BlockEditorHandle | null>(null);
  const commentsContainerRef = useRef<HTMLDivElement | null>(null);
  const coverPickerRef = useRef<HTMLDivElement | null>(null);
  const coverPickerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const iconPickerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const pageMenuRef = useRef<HTMLDivElement | null>(null);

  const pendingContentRef = useRef<TipTapDoc | null>(null);
  const pendingMetaPatchRef = useRef<PendingPageMetaPatch>({});
  const dirtyTitleRef = useRef<boolean>(false);
  const dirtyBodyRef = useRef<boolean>(false);
  const titleRef = useRef(title);
  titleRef.current = title;
  const rowVersionRef = useRef(rowVersion);
  rowVersionRef.current = rowVersion;
  const debounceTimerRef = useRef<number | null>(null);

  const yjsProviderRef = useRef<TeamDeskYjsProvider | null>(null);
  const yjsStateRef = useRef<TeamDeskYjsProviderState>(yjsState);
  yjsStateRef.current = yjsState;
  const yjsResetSeqRef = useRef(0);
  const minRequiredRowVersionRef = useRef(1);
  const seededYjsEditorRef = useRef<WeakSet<Editor>>(new WeakSet());
  const loadedPageRef = useRef<PageDetailDto['page'] | null>(null);

  const syncedPageIdRef = useRef<string | null>(null);
  const forceReloadRef = useRef(false);
  const hasDirtyDraftRef = useRef(false);
  const hasPendingSaveRef = useRef(false);
  const isDeletingRef = useRef(false);
  const isLockedRef = useRef(false);
  const prevRestLockedRef = useRef<boolean | null>(null);
  const canWriteRef = useRef(canWriteRole);
  canWriteRef.current = canWriteRole && !(yjsState.synced && !yjsState.canWrite);
  const saveStatusRef = useRef<SaveStatus>('idle');
  saveStatusRef.current = saveStatus;
  const editEpochRef = useRef(0);
  const inFlightSaveRef = useRef(false);
  const creatingInlineDbRef = useRef(false);
  const activeSavePromiseRef = useRef<Promise<{ ok: boolean; rowVersion?: number; conflict?: boolean }> | null>(null);
  const queuedFlushRef = useRef(false);
  const itemRowVersionRef = useRef(1);

  const activeRoutePageIdRef = useRef<string | undefined>(pageId);
  activeRoutePageIdRef.current = pageId;
  const pageMetaRef = useRef<{
    pageId: string | undefined;
    spaceId: string | undefined;
    databaseId: string | undefined;
    itemId: string | undefined;
  }>({
    pageId: undefined,
    spaceId: undefined,
    databaseId: undefined,
    itemId: undefined
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setCoverImgBroken(false);
  }, [coverImage]);

  // Dismiss cover picker & page ••• menu on outside click or Escape
  useEffect(() => {
    if (!coverPickerOpen && !pageMenuOpen) return;
    function onMouseDown(e: MouseEvent) {
      const target = e.target as Node;
      const targetEl = e.target as Element | null;
      const isCoverPickerTrigger = Boolean(
        coverPickerTriggerRef.current?.contains(target) ||
          targetEl?.closest?.('[data-cover-picker-trigger]')
      );
      if (
        coverPickerOpen &&
        coverPickerRef.current &&
        !coverPickerRef.current.contains(target) &&
        !isCoverPickerTrigger
      ) {
        setCoverPickerOpen(false);
        setCoverUrlError(null);
      }
      if (pageMenuOpen && pageMenuRef.current && !pageMenuRef.current.contains(target)) {
        setPageMenuOpen(false);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (e.defaultPrevented || useWorkspaceStore.getState().commandPaletteOpen) return;
        e.preventDefault();
        e.stopPropagation();
        setCoverPickerOpen(false);
        setCoverUrlError(null);
        setPageMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [coverPickerOpen, pageMenuOpen]);

  const pageQuery = useQuery({
    queryKey: ['page', pageId],
    queryFn: () => api.getPage(pageId!),
    enabled: Boolean(pageId) && !isDeleting
  });

  const favoritesQuery = useQuery({
    queryKey: ['favorites', workspaceId],
    queryFn: () => api.listFavorites(),
    enabled: Boolean(session)
  });

  const favoritesList = Array.isArray(favoritesQuery.data?.favorites)
    ? favoritesQuery.data.favorites
    : [];
  const isFavorited = Boolean(
    pageId && favoritesList.some((fav) => fav.targetType === 'page' && fav.targetId === pageId)
  );

  const toggleFavoriteMutation = useMutation({
    mutationFn: async (currentlyFavorited: boolean) => {
      if (!pageId) return;
      if (currentlyFavorited) {
        await api.removeFavorite('page', pageId);
      } else {
        await api.addFavorite({ targetType: 'page', targetId: pageId });
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['favorites'] });
    },
    onError: (err) => {
      useWorkspaceStore.getState().pushToast({
        message: err instanceof ApiClientError ? err.message : 'Không thể cập nhật mục yêu thích.',
        variant: 'error'
      });
    }
  });

  const dbItem = pageQuery.data?.databaseItem ?? null;

  const taskDbQuery = useQuery({
    queryKey: ['database', dbItem?.databaseId, 'meta'],
    queryFn: () => api.getDatabase(dbItem!.databaseId, { limit: 1 }),
    enabled: Boolean(dbItem?.databaseId) && !pageQuery.data?.databaseProperties
  });

  const membersQuery = useQuery({
    queryKey: ['members'],
    queryFn: () => api.listMembers(),
    enabled: Boolean(dbItem)
  });

  // Passively subscribe to AppShell's cached ['spaces'] query (zero extra requests in standalone renders)
  const cachedSpacesQuery = useQuery<{ items: SpaceDto[] }>({
    queryKey: ['spaces'],
    queryFn: () => api.listSpaces(),
    enabled: false
  });

  // Record in workspace+user-scoped Recents whenever a live page is opened
  useEffect(() => {
    const loadedPage = pageQuery.data?.page;
    if (!workspaceId || !userId || !loadedPage || isDeleting) return;
    useWorkspaceStore.getState().recordRecent(
      workspaceId,
      {
        targetType: 'page',
        targetId: loadedPage.id,
        spaceId: loadedPage.spaceId,
        title: loadedPage.title,
        icon: loadedPage.icon ?? null
      },
      userId
    );
  }, [
    workspaceId,
    userId,
    isDeleting,
    pageQuery.data?.page.id,
    pageQuery.data?.page.title,
    pageQuery.data?.page.icon,
    pageQuery.data?.page.spaceId
  ]);

  const taskProperties = useMemo<DatabasePropertyDto[]>(
    () => pageQuery.data?.databaseProperties ?? taskDbQuery.data?.properties ?? [],
    [pageQuery.data?.databaseProperties, taskDbQuery.data?.properties]
  );

  const customProps = useMemo(
    () => taskProperties.filter((p) => !p.isSystem),
    [taskProperties]
  );

  const itemCustomMap = useMemo(
    () => extractCustomValuesMap(dbItem?.customValues, taskProperties),
    [dbItem?.customValues, taskProperties]
  );

  useEffect(() => {
    if (!dbItem) {
      dirtyCustomKeysRef.current.clear();
      setCustomDrafts({});
      return;
    }
    setCustomDrafts((prev) => {
      const next: Record<string, string> = {};
      for (const prop of customProps) {
        if (prop.type === 'text' || prop.type === 'number' || prop.type === 'url') {
          if (dirtyCustomKeysRef.current.has(prop.key)) {
            next[prop.key] = prev[prop.key] ?? '';
          } else {
            const val = itemCustomMap[prop.key];
            next[prop.key] = val === null || val === undefined ? '' : String(val);
          }
        }
      }
      return next;
    });
  }, [dbItem?.id, customProps, itemCustomMap]);

  useEffect(() => {
    if (dbItem) {
      itemRowVersionRef.current = dbItem.rowVersion;
    }
  }, [dbItem?.id, dbItem?.rowVersion]);

  const pageQueryRef = useRef(pageQuery);
  pageQueryRef.current = pageQuery;

  const yjsActiveForEditor = Boolean(
    activeYjsProvider &&
      yjsState.synced &&
      (yjsState.isSeeded || yjsState.shouldSeed)
  );
  const yjsActiveForEditorRef = useRef(yjsActiveForEditor);
  yjsActiveForEditorRef.current = yjsActiveForEditor;

  const trySeedBoundEditor = useCallback((editor: Editor | null) => {
    const provider = yjsProviderRef.current;
    const loadedPage = loadedPageRef.current;
    if (!editor || editor.isDestroyed || !provider || !loadedPage) return;
    if (loadedPage.id !== activeRoutePageIdRef.current) return;
    if (!canWriteRef.current || isLockedRef.current) return;
    if (!provider.synced || !provider.shouldSeed || provider.isSeeded) return;
    const minVer = Math.max(provider.syncedRowVersion, minRequiredRowVersionRef.current);
    if (loadedPage.rowVersion < minVer) return;
    if (seededYjsEditorRef.current.has(editor)) return;
    if (provider.doc.getXmlFragment('default').length > 0) return;

    seededYjsEditorRef.current.add(editor);
    const sanitized = sanitizeTipTapDoc(loadedPage.contentJson);
    provider.runSeedTransaction(() => {
      editor.commands.setContent(sanitized, { emitUpdate: false });
      provider.ensureSeededFragment();
    });
    try {
      const undoState = yUndoPluginKey.getState(editor.state) as
        | { undoManager?: { clear?: () => void } }
        | undefined;
      undoState?.undoManager?.clear?.();
    } catch {
      // Ignore if undoManager unavailable
    }
    pendingContentRef.current = sanitized;
    setBodyTextForCount(extractPlainTextFromTipTap(sanitized));
    setIsEmptyBody(isTipTapDocEmpty(sanitized));
    setEmbeddedDbIds(extractEmbeddedDatabaseIds(sanitized));
  }, []);

  // Latch Yjs activation per mounted page once WS connects so transient disconnects keep
  // TeamDeskYjsProvider and BlockEditor alive for offline edits + stateVector reconnect catchup.
  const [yjsActivated, setYjsActivated] = useState(() => wsConnected);
  useEffect(() => {
    if (wsConnected) {
      setYjsActivated(true);
    }
  }, [wsConnected]);

  const yjsEnabled = Boolean(pageId && UUID_REGEX.test(pageId) && yjsActivated && !isDeleting);
  useEffect(() => {
    if (!yjsEnabled || !pageId) {
      yjsProviderRef.current = null;
      setActiveYjsProvider(null);
      setYjsState(INITIAL_YJS_STATE);
      return;
    }

    const provider = new TeamDeskYjsProvider({
      pageId,
      readOnly: !canWriteRef.current || isLockedRef.current,
      onStateChange: (nextState) => {
        if (!mountedRef.current || yjsProviderRef.current !== provider) return;
        setYjsState(nextState);
      },
      onReset: (event: YjsResetMessage) => {
        if (!mountedRef.current || yjsProviderRef.current !== provider) return;
        const resetStartEditEpoch = editEpochRef.current;
        if (debounceTimerRef.current !== null) {
          window.clearTimeout(debounceTimerRef.current);
          debounceTimerRef.current = null;
        }
        dirtyBodyRef.current = false;
        if (!dirtyTitleRef.current && Object.keys(pendingMetaPatchRef.current).length === 0) {
          hasPendingSaveRef.current = false;
          hasDirtyDraftRef.current = false;
          setHasDirtyDraft(false);
        }
        if (saveStatusRef.current === 'conflict') {
          setSaveStatus('idle');
          saveStatusRef.current = 'idle';
          setSaveError(null);
        }

        minRequiredRowVersionRef.current = Math.max(
          minRequiredRowVersionRef.current,
          event.rowVersion
        );
        forceReloadRef.current = true;

        const seq = ++yjsResetSeqRef.current;
        void (async () => {
          try {
            let fresh = (await pageQueryRef.current.refetch()).data?.page;
            if (
              mountedRef.current &&
              seq === yjsResetSeqRef.current &&
              fresh &&
              fresh.rowVersion < event.rowVersion
            ) {
              fresh = (await pageQueryRef.current.refetch()).data?.page;
            }
            if (!mountedRef.current || seq !== yjsResetSeqRef.current) return;
            if (fresh) {
              loadedPageRef.current = fresh;
              syncedPageIdRef.current = fresh.id;
              forceReloadRef.current = false;
              if (editEpochRef.current === resetStartEditEpoch) {
                setTitle(fresh.title);
                titleRef.current = fresh.title;
                dirtyTitleRef.current = false;
                pendingMetaPatchRef.current = {};
                hasPendingSaveRef.current = false;
                hasDirtyDraftRef.current = false;
                setHasDirtyDraft(false);
              }
              setRowVersion(fresh.rowVersion);
              rowVersionRef.current = fresh.rowVersion;
              setPageIcon(fresh.icon ?? null);
              setCoverImage(fresh.coverImage ?? null);
              setCoverPosition(typeof fresh.coverPosition === 'number' ? fresh.coverPosition : 50);
              setFullWidth(Boolean(fresh.fullWidth));
              setSmallText(Boolean(fresh.smallText));
              setFontFamily((fresh.fontFamily ?? 'sans') as PageFontFamily);
              pendingContentRef.current = fresh.contentJson;
              const sanitizedFresh = sanitizeTipTapDoc(fresh.contentJson);
              setBodyTextForCount(extractPlainTextFromTipTap(sanitizedFresh));
              setIsEmptyBody(isTipTapDocEmpty(sanitizedFresh));
              setEmbeddedDbIds(extractEmbeddedDatabaseIds(sanitizedFresh));
            }
          } finally {
            if (mountedRef.current && seq === yjsResetSeqRef.current) {
              setYjsSessionNonce((n) => n + 1);
            }
          }
        })();
      }
    });

    yjsProviderRef.current = provider;
    setActiveYjsProvider(provider);
    setYjsState(provider.getState());

    return () => {
      if (yjsProviderRef.current === provider) {
        yjsProviderRef.current = null;
      }
      provider.destroy();
    };
  }, [pageId, yjsEnabled, yjsSessionNonce]);

  const yjsServerReadOnly = Boolean(yjsState.synced && (!yjsState.canWrite || yjsState.isLocked));
  const loadedPageIsLocked = Boolean(pageQuery.data?.page.isLocked || (yjsState.synced && yjsState.isLocked));
  const effectiveReadOnly = !canWriteRole || loadedPageIsLocked || yjsServerReadOnly;
  useEffect(() => {
    isLockedRef.current = loadedPageIsLocked;
    activeYjsProvider?.setReadOnly(effectiveReadOnly);
    if (effectiveReadOnly && debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, [activeYjsProvider, effectiveReadOnly, loadedPageIsLocked]);

  // Refresh authoritative Yjs { canWrite, isLocked } whenever REST page.isLocked transitions true -> false
  useEffect(() => {
    const currentPage = pageQuery.data?.page;
    const nextRestLocked =
      currentPage && currentPage.id === pageId ? Boolean(currentPage.isLocked) : null;
    const prevRestLocked = prevRestLockedRef.current;
    prevRestLockedRef.current = nextRestLocked;
    if (prevRestLocked === true && nextRestLocked === false) {
      yjsProviderRef.current?.requestSync();
    }
  }, [pageId, pageQuery.data?.page]);

  // Trigger cold-start seeding once both pageQuery data and elected seeder state are ready (and refetch if cached page is older than syncedRowVersion)
  useEffect(() => {
    const p = pageQuery.data?.page;
    if (!p || p.id !== pageId) return;
    loadedPageRef.current = p;
    if (
      !effectiveReadOnly &&
      activeYjsProvider &&
      yjsState.synced &&
      yjsState.shouldSeed &&
      !yjsState.isSeeded
    ) {
      const minVer = Math.max(yjsState.syncedRowVersion, minRequiredRowVersionRef.current);
      if (p.rowVersion < minVer) {
        if (!pageQuery.isFetching) {
          void pageQuery.refetch();
        }
        return;
      }
      trySeedBoundEditor(blockEditorRef.current?.getEditor() ?? null);
    }
  }, [
    pageId,
    pageQuery.data?.page,
    pageQuery.isFetching,
    effectiveReadOnly,
    activeYjsProvider,
    yjsState.synced,
    yjsState.shouldSeed,
    yjsState.isSeeded,
    yjsState.syncedRowVersion,
    trySeedBoundEditor
  ]);

  const blockEditorYjsConfig = useMemo<BlockEditorYjsConfig | undefined>(() => {
    if (!yjsActiveForEditor || !activeYjsProvider) return undefined;
    return {
      doc: activeYjsProvider.doc,
      provider: activeYjsProvider,
      field: 'default',
      user: {
        name: displayName,
        color: collaboratorColor
      },
      onBound: (ed) => {
        const wasAlreadySeeded = activeYjsProvider.isSeeded;
        trySeedBoundEditor(ed);
        if (wasAlreadySeeded && !ed.isDestroyed) {
          const liveDoc = sanitizeTipTapDoc(ed.getJSON() as TipTapDoc);
          pendingContentRef.current = liveDoc;
          setBodyTextForCount(extractPlainTextFromTipTap(liveDoc));
          setIsEmptyBody(isTipTapDocEmpty(liveDoc));
          setEmbeddedDbIds(extractEmbeddedDatabaseIds(liveDoc));
        }
      }
    };
  }, [yjsActiveForEditor, activeYjsProvider, displayName, collaboratorColor, trySeedBoundEditor]);

  // Guarded sync: only reset local editor/title/appearance state on new page, explicit forceReload, or clean remote updates
  useLayoutEffect(() => {
    const p = pageQuery.data?.page;
    if (!p || p.id !== pageId) return;
    loadedPageRef.current = p;
    isLockedRef.current = Boolean(p.isLocked || (yjsStateRef.current.synced && yjsStateRef.current.isLocked));
    pageMetaRef.current = {
      pageId: p.id,
      spaceId: p.spaceId,
      databaseId: dbItem?.databaseId,
      itemId: dbItem?.id
    };
    const isNewPage = syncedPageIdRef.current !== p.id;
    if (!isNewPage && !forceReloadRef.current && yjsActiveForEditorRef.current) {
      // In active Yjs mode, sync fresh title/rowVersion/appearance metadata without clobbering live Yjs body state
      if (
        !dirtyTitleRef.current &&
        Object.keys(pendingMetaPatchRef.current).length === 0 &&
        saveStatusRef.current !== 'conflict' &&
        p.rowVersion > rowVersionRef.current
      ) {
        setTitle(p.title);
        titleRef.current = p.title;
        setRowVersion(p.rowVersion);
        rowVersionRef.current = p.rowVersion;
        setPageIcon(p.icon ?? null);
        setCoverImage(p.coverImage ?? null);
        setCoverPosition(typeof p.coverPosition === 'number' ? p.coverPosition : 50);
        setFullWidth(Boolean(p.fullWidth));
        setSmallText(Boolean(p.smallText));
        setFontFamily((p.fontFamily ?? 'sans') as PageFontFamily);
      }
      return;
    }
    if (
      !isNewPage &&
      !forceReloadRef.current &&
      (hasDirtyDraftRef.current || saveStatusRef.current === 'conflict' || p.rowVersion === rowVersionRef.current)
    ) {
      return;
    }
    syncedPageIdRef.current = p.id;
    forceReloadRef.current = false;
    setTitle(p.title);
    titleRef.current = p.title;
    setRowVersion(p.rowVersion);
    rowVersionRef.current = p.rowVersion;
    setPageIcon(p.icon ?? null);
    setCoverImage(p.coverImage ?? null);
    setCoverPosition(typeof p.coverPosition === 'number' ? p.coverPosition : 50);
    setFullWidth(Boolean(p.fullWidth));
    setSmallText(Boolean(p.smallText));
    setFontFamily((p.fontFamily ?? 'sans') as PageFontFamily);
    pendingContentRef.current = p.contentJson;
    const sanitizedLoaded = sanitizeTipTapDoc(p.contentJson);
    setBodyTextForCount(extractPlainTextFromTipTap(sanitizedLoaded));
    setIsEmptyBody(isTipTapDocEmpty(sanitizedLoaded));
    setEmbeddedDbIds(extractEmbeddedDatabaseIds(sanitizedLoaded));
    pendingMetaPatchRef.current = {};
    dirtyTitleRef.current = false;
    dirtyBodyRef.current = false;
    hasDirtyDraftRef.current = false;
    hasPendingSaveRef.current = false;
    setHasDirtyDraft(false);
    setSaveStatus('idle');
    saveStatusRef.current = 'idle';
    setSaveError(null);
    if (isNewPage) {
      setActionError(null);
    }
  }, [pageQuery.data, pageId, dbItem?.databaseId, dbItem?.id]);

  useLayoutEffect(() => {
    if (pageQuery.data?.page.id !== pageId) {
      setHasDirtyDraft(false);
      setSaveStatus('idle');
      saveStatusRef.current = 'idle';
      setSaveError(null);
      setActionError(null);
      setTemplateSavedNotice(null);
      setIconPickerOpen(false);
      setCoverPickerOpen(false);
      setCoverRepositioning(false);
      setPageMenuOpen(false);
      setTemplateGalleryOpen(false);
      setCreatingInlineDb(false);
      setPendingInlineComment(null);
      setIsSubmittingInlineComment(false);
      submittingInlineCommentRef.current = false;
      setInlineCommentDraftError(null);
      setActiveCommentAnchorId(null);
      setShowResolvedInline(false);
      setMobileInlineOpen(false);
      setDiscussionTab('comments');
      setVersionHistoryOpen(false);
      lastDeepLinkedCommentRef.current = null;
    }
  }, [pageId]);

  // Deep-link ?comment=<commentId> support from Inbox notifications
  useEffect(() => {
    if (!highlightedCommentId) return;
    if (lastDeepLinkedCommentRef.current === highlightedCommentId) return;
    const target = commentById.get(highlightedCommentId);
    if (!target) return;

    lastDeepLinkedCommentRef.current = highlightedCommentId;
    setDiscussionTab('comments');

    let root = target;
    const visited = new Set<string>([root.id]);
    while (root.parentCommentId && commentById.has(root.parentCommentId)) {
      const parent = commentById.get(root.parentCommentId)!;
      if (visited.has(parent.id)) break;
      visited.add(parent.id);
      root = parent;
    }

    if (root.anchorId) {
      const targetAnchorId = root.anchorId;
      setActiveCommentAnchorId(targetAnchorId);
      if (root.isResolved) {
        setShowResolvedInline(true);
      }
      if (!isDesktopInlineRail) {
        setMobileInlineOpen(true);
      }
      window.requestAnimationFrame(() => {
        blockEditorRef.current?.scrollToCommentAnchor(targetAnchorId);
      });
    }
  }, [highlightedCommentId, commentById, isDesktopInlineRail]);

  const flushSave = useCallback(
    async (options?: { keepalive?: boolean }) => {
      const keepalive = Boolean(options?.keepalive);
      const targetPageId = pageMetaRef.current.pageId;
      const targetLocked = isLockedRef.current;
      const targetConflict = saveStatusRef.current === 'conflict';
      if (!targetPageId || !canWriteRef.current || targetLocked || isDeletingRef.current) {
        return;
      }
      if (targetConflict) return;

      const getLatestBodyDoc = (): TipTapDoc | undefined => {
        const liveEditor = blockEditorRef.current?.getEditor();
        if (yjsActiveForEditorRef.current && liveEditor && !liveEditor.isDestroyed) {
          return sanitizeTipTapDoc(liveEditor.getJSON() as TipTapDoc);
        }
        return pendingContentRef.current ?? undefined;
      };

      const activeProvider = yjsProviderRef.current;
      const activeYjsEpoch =
        yjsActiveForEditorRef.current &&
        activeProvider &&
        activeProvider.synced &&
        activeProvider.epoch !== null
          ? activeProvider.epoch
          : null;

      if (inFlightSaveRef.current) {
        if (keepalive && hasPendingSaveRef.current && activeSavePromiseRef.current) {
          const snapshotHadTitle = dirtyTitleRef.current;
          const snapshotHadBody = dirtyBodyRef.current;
          const snapshotMeta: PendingPageMetaPatch = { ...pendingMetaPatchRef.current };
          const hasMeta = Object.keys(snapshotMeta).length > 0;
          const isBodyOnlyYjs =
            activeYjsEpoch !== null && snapshotHadBody && !snapshotHadTitle && !hasMeta;
          const snapshotTitle = titleRef.current.trim() || 'Untitled';
          const snapshotContent = getLatestBodyDoc();
          const snapshotRowVersion = rowVersionRef.current;
          const snapshotDbId = pageMetaRef.current.databaseId;
          const snapshotItemId = pageMetaRef.current.itemId;
          dirtyTitleRef.current = false;
          dirtyBodyRef.current = false;
          pendingMetaPatchRef.current = {};
          hasPendingSaveRef.current = false;
          void activeSavePromiseRef.current.then(
            (settled) => {
              const settledObj =
                settled && typeof settled === 'object'
                  ? (settled as { ok?: boolean; rowVersion?: number; conflict?: boolean })
                  : {};
              if (isDeletingRef.current || targetLocked || settledObj.conflict) return;
              const nextVersion =
                settledObj.ok && typeof settledObj.rowVersion === 'number'
                  ? settledObj.rowVersion
                  : snapshotRowVersion;
              const payload: UpdatePageRequest = isBodyOnlyYjs && snapshotContent
                ? {
                    contentJson: snapshotContent as unknown as UpdatePageRequest['contentJson'],
                    rowVersion: nextVersion,
                    yjsSnapshot: true,
                    yjsEpoch: activeYjsEpoch
                  }
                : {
                    ...(snapshotHadTitle ? { title: snapshotTitle } : {}),
                    ...(snapshotHadBody && activeYjsEpoch === null
                      ? { contentJson: snapshotContent as unknown as UpdatePageRequest['contentJson'] }
                      : {}),
                    ...snapshotMeta,
                    rowVersion: nextVersion
                  };
              void api
                .updatePage(targetPageId, payload, { keepalive: true })
                .then((res) => {
                  if (activeRoutePageIdRef.current === targetPageId) {
                    rowVersionRef.current = res.page.rowVersion;
                  }
                  void queryClient.invalidateQueries({ queryKey: ['page', targetPageId] });
                  void queryClient.invalidateQueries({ queryKey: ['space-tree', res.page.spaceId] });
                  void queryClient.invalidateQueries({ queryKey: ['search'] });
                  if (snapshotHadTitle || 'icon' in snapshotMeta) {
                    void queryClient.invalidateQueries({ queryKey: ['favorites'] });
                  }
                  if (snapshotDbId) {
                    void queryClient.invalidateQueries({ queryKey: ['database', snapshotDbId] });
                    if (snapshotItemId) {
                      void queryClient.invalidateQueries({ queryKey: ['database-item', snapshotDbId, snapshotItemId] });
                    }
                  }
                })
                .catch(() => undefined);
            },
            () => undefined
          );
          return;
        }
        queuedFlushRef.current = true;
        return;
      }

      const rawHadTitle = dirtyTitleRef.current;
      const rawHadBody = dirtyBodyRef.current;
      const snapshotMeta: PendingPageMetaPatch = { ...pendingMetaPatchRef.current };
      const hasMeta = Object.keys(snapshotMeta).length > 0;
      if (!rawHadTitle && !rawHadBody && !hasMeta && !hasPendingSaveRef.current) {
        return;
      }

      // In active Yjs mode, never combine metadata/title with yjsSnapshot body in the same PATCH:
      // send title/meta first (without contentJson so Yjs room is never reset), then flush Yjs body snapshot on queued turn.
      const deferYjsBodyAfterMeta = activeYjsEpoch !== null && rawHadBody && (rawHadTitle || hasMeta);
      const snapshotHadTitle = rawHadTitle;
      const snapshotHadBody = deferYjsBodyAfterMeta ? false : rawHadBody;
      const isBodyOnlyYjs =
        activeYjsEpoch !== null && snapshotHadBody && !snapshotHadTitle && !hasMeta;
      const snapshotYjsEpoch = isBodyOnlyYjs ? activeYjsEpoch : null;

      // While WS is transiently disconnected or awaiting reconnect yjs:sync_state in active Yjs mode,
      // defer yjsSnapshot body PATCH until resync completes so offline edits never trigger spurious 409s.
      if (
        !keepalive &&
        isBodyOnlyYjs &&
        (!realtimeTransport.isConnected() || yjsStateRef.current.resyncing || Boolean(activeProvider?.resyncing))
      ) {
        dirtyBodyRef.current = true;
        hasPendingSaveRef.current = true;
        return;
      }

      dirtyTitleRef.current = false;
      if (!deferYjsBodyAfterMeta) {
        dirtyBodyRef.current = false;
      }
      pendingMetaPatchRef.current = {};

      const snapshotEpoch = editEpochRef.current;
      const snapshotTitle = titleRef.current.trim() || 'Untitled';
      const snapshotContent = getLatestBodyDoc();
      const snapshotRowVersion = rowVersionRef.current;
      const snapshotDbId = pageMetaRef.current.databaseId;
      const snapshotItemId = pageMetaRef.current.itemId;
      hasPendingSaveRef.current = deferYjsBodyAfterMeta;
      if (deferYjsBodyAfterMeta) {
        queuedFlushRef.current = true;
      }

      const buildPayload = (version: number, overrideContent?: TipTapDoc): UpdatePageRequest => {
        const contentToSend = overrideContent ?? snapshotContent;
        if (isBodyOnlyYjs && snapshotYjsEpoch !== null && contentToSend) {
          return {
            contentJson: contentToSend as unknown as UpdatePageRequest['contentJson'],
            rowVersion: version,
            yjsSnapshot: true,
            yjsEpoch: snapshotYjsEpoch
          };
        }
        const includeTitleFallback = !snapshotHadTitle && !snapshotHadBody && !hasMeta;
        return {
          ...(snapshotHadTitle || includeTitleFallback ? { title: snapshotTitle } : {}),
          ...(snapshotHadBody && contentToSend
            ? { contentJson: contentToSend as unknown as UpdatePageRequest['contentJson'] }
            : {}),
          ...snapshotMeta,
          rowVersion: version
        };
      };

      if (keepalive) {
        void api
          .updatePage(targetPageId, buildPayload(snapshotRowVersion), { keepalive: true })
          .then((res) => {
            if (activeRoutePageIdRef.current === targetPageId) {
              rowVersionRef.current = res.page.rowVersion;
              if (editEpochRef.current === snapshotEpoch && !dirtyBodyRef.current) {
                hasDirtyDraftRef.current = false;
              }
            }
            queryClient.setQueryData<PageDetailDto>(['page', targetPageId], (old) =>
              old ? { ...old, page: res.page } : old
            );
            void queryClient.invalidateQueries({ queryKey: ['page', targetPageId] });
            void queryClient.invalidateQueries({ queryKey: ['space-tree', res.page.spaceId] });
            void queryClient.invalidateQueries({ queryKey: ['search'] });
            if (snapshotHadTitle || 'icon' in snapshotMeta) {
              void queryClient.invalidateQueries({ queryKey: ['favorites'] });
            }
            if (snapshotDbId) {
              void queryClient.invalidateQueries({ queryKey: ['database', snapshotDbId] });
              if (snapshotItemId) {
                void queryClient.invalidateQueries({ queryKey: ['database-item', snapshotDbId, snapshotItemId] });
              }
            }
          })
          .catch(() => undefined);
        return;
      }

      inFlightSaveRef.current = true;
      if (mountedRef.current && activeRoutePageIdRef.current === targetPageId) {
        setSaveStatus('saving');
        saveStatusRef.current = 'saving';
        setSaveError(null);
      }

      const runPromise = (async () => {
        try {
          let attemptVersion = snapshotRowVersion;
          let attemptContent = snapshotContent;
          let res: { page: PageDetailDto['page'] };

          for (let attempt = 0; ; attempt += 1) {
            try {
              res = await api.updatePage(targetPageId, buildPayload(attemptVersion, attemptContent));
              break;
            } catch (attemptErr) {
              const canSilentRetryYjs =
                isBodyOnlyYjs &&
                snapshotYjsEpoch !== null &&
                attempt < 2 &&
                attemptErr instanceof ApiClientError &&
                attemptErr.status === 409 &&
                typeof attemptErr.problem?.currentRowVersion === 'number' &&
                yjsProviderRef.current?.synced === true &&
                !yjsProviderRef.current?.resyncing &&
                yjsProviderRef.current?.epoch === snapshotYjsEpoch &&
                activeRoutePageIdRef.current === targetPageId;
              if (canSilentRetryYjs) {
                attemptVersion = attemptErr.problem!.currentRowVersion as number;
                rowVersionRef.current = attemptVersion;
                attemptContent = getLatestBodyDoc() ?? attemptContent;
                continue;
              }
              throw attemptErr;
            }
          }

          if (activeRoutePageIdRef.current === targetPageId) {
            rowVersionRef.current = res.page.rowVersion;
            const isLatestClean =
              editEpochRef.current === snapshotEpoch && !hasPendingSaveRef.current && !dirtyBodyRef.current && !dirtyTitleRef.current;
            if (mountedRef.current) {
              setRowVersion(res.page.rowVersion);
              if (isLatestClean) {
                setSaveStatus('saved');
                saveStatusRef.current = 'saved';
                setHasDirtyDraft(false);
              } else if (saveStatusRef.current === 'saving' && !queuedFlushRef.current) {
                setSaveStatus('idle');
                saveStatusRef.current = 'idle';
              }
            }
            if (isLatestClean) {
              hasDirtyDraftRef.current = false;
            }
          }
          queryClient.setQueryData<PageDetailDto>(['page', targetPageId], (old) =>
            old ? { ...old, page: res.page } : old
          );
          if (snapshotHadTitle || 'icon' in snapshotMeta) {
            const currentSession = useWorkspaceStore.getState().session;
            const currentWsId = currentSession?.workspace.id;
            const currentUserId = currentSession?.user.id;
            if (currentWsId && currentUserId) {
              useWorkspaceStore.getState().updateRecentMeta(
                currentWsId,
                'page',
                targetPageId,
                {
                  title: res.page.title,
                  icon: res.page.icon ?? null
                },
                currentUserId
              );
            }
            void queryClient.invalidateQueries({ queryKey: ['favorites'] });
          }
          void queryClient.invalidateQueries({ queryKey: ['space-tree', res.page.spaceId] });
          void queryClient.invalidateQueries({ queryKey: ['search'] });
          void queryClient.invalidateQueries({ queryKey: ['page-versions', targetPageId] });
          void queryClient.invalidateQueries({ queryKey: ['activity'] });
          if (snapshotDbId) {
            void queryClient.invalidateQueries({ queryKey: ['database', snapshotDbId] });
            if (snapshotItemId) {
              void queryClient.invalidateQueries({ queryKey: ['database-item', snapshotDbId, snapshotItemId] });
            }
          }
          return { ok: true, rowVersion: res.page.rowVersion };
        } catch (err) {
          const isConflictErr = err instanceof ApiClientError && err.status === 409;
          queuedFlushRef.current = false;
          if (activeRoutePageIdRef.current === targetPageId) {
            if (snapshotHadTitle) dirtyTitleRef.current = true;
            if (snapshotHadBody) dirtyBodyRef.current = true;
            if (hasMeta) {
              pendingMetaPatchRef.current = { ...snapshotMeta, ...pendingMetaPatchRef.current };
            }
            hasPendingSaveRef.current = true;
            if (mountedRef.current) {
              if (isConflictErr) {
                setSaveStatus('conflict');
                saveStatusRef.current = 'conflict';
                setSaveError(err.message);
              } else if (err instanceof ApiClientError) {
                setSaveStatus('error');
                saveStatusRef.current = 'error';
                setSaveError(err.message);
              } else {
                setSaveStatus('error');
                saveStatusRef.current = 'error';
                setSaveError('Lưu thất bại do lỗi kết nối.');
              }
            }
          }
          return { ok: false, conflict: isConflictErr };
        } finally {
          inFlightSaveRef.current = false;
          activeSavePromiseRef.current = null;
          if (queuedFlushRef.current && mountedRef.current && activeRoutePageIdRef.current === targetPageId) {
            queuedFlushRef.current = false;
            void flushSave();
          } else {
            queuedFlushRef.current = false;
          }
        }
      })();

      activeSavePromiseRef.current = runPromise;
      await runPromise;
    },
    [queryClient]
  );

  // Flush pending debounced edits on unmount, pageId switch, and browser beforeunload
  useLayoutEffect(() => {
    const outgoingPageId = pageId;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      const isDirty =
        (hasDirtyDraftRef.current || hasPendingSaveRef.current || inFlightSaveRef.current) &&
        !isDeletingRef.current &&
        !isLockedRef.current &&
        canWriteRef.current;
      if (hasPendingSaveRef.current && pageMetaRef.current.pageId === outgoingPageId) {
        void flushSave({ keepalive: true });
      }
      if (isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (hasPendingSaveRef.current && pageMetaRef.current.pageId === outgoingPageId) {
        void flushSave({ keepalive: true });
      }
      hasPendingSaveRef.current = false;
      hasDirtyDraftRef.current = false;
      dirtyTitleRef.current = false;
      dirtyBodyRef.current = false;
      pendingMetaPatchRef.current = {};
      syncedPageIdRef.current = null;
      pendingContentRef.current = null;
      queuedFlushRef.current = false;
      forceReloadRef.current = false;
      saveStatusRef.current = 'idle';
      isLockedRef.current = false;
      pageMetaRef.current = {
        pageId: undefined,
        spaceId: undefined,
        databaseId: undefined,
        itemId: undefined
      };
    };
  }, [pageId, flushSave]);

  const scheduleAutoSave = useCallback(() => {
    editEpochRef.current += 1;
    hasDirtyDraftRef.current = true;
    hasPendingSaveRef.current = true;
    setHasDirtyDraft(true);
    if (saveStatusRef.current === 'saved' || saveStatusRef.current === 'error') {
      setSaveStatus('idle');
      saveStatusRef.current = 'idle';
    }
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void flushSave();
    }, 600);
  }, [flushSave]);

  // Flush any deferred Yjs body snapshot once WS reconnects and completes yjs:sync_state
  useEffect(() => {
    if (
      wsConnected &&
      yjsState.synced &&
      !yjsState.resyncing &&
      !effectiveReadOnly &&
      dirtyBodyRef.current &&
      !inFlightSaveRef.current &&
      debounceTimerRef.current === null
    ) {
      scheduleAutoSave();
    }
  }, [wsConnected, yjsState.synced, yjsState.resyncing, effectiveReadOnly, scheduleAutoSave]);

  // Serialize icon, cover, and page display appearance PATCHes through the exact same autosave queue
  const queueMetaSave = useCallback(
    (patch: PendingPageMetaPatch, options?: { immediate?: boolean }) => {
      if (
        !canWriteRef.current ||
        isLockedRef.current ||
        isDeletingRef.current ||
        saveStatusRef.current === 'conflict'
      ) {
        return;
      }
      if ('icon' in patch) setPageIcon(patch.icon ?? null);
      if ('coverImage' in patch) setCoverImage(patch.coverImage ?? null);
      if (typeof patch.coverPosition === 'number') setCoverPosition(patch.coverPosition);
      if (typeof patch.fullWidth === 'boolean') setFullWidth(patch.fullWidth);
      if (typeof patch.smallText === 'boolean') setSmallText(patch.smallText);
      if (patch.fontFamily) setFontFamily(patch.fontFamily);

      pendingMetaPatchRef.current = { ...pendingMetaPatchRef.current, ...patch };
      editEpochRef.current += 1;
      hasDirtyDraftRef.current = true;
      hasPendingSaveRef.current = true;
      setHasDirtyDraft(true);

      if (options?.immediate !== false) {
        if (debounceTimerRef.current !== null) {
          window.clearTimeout(debounceTimerRef.current);
          debounceTimerRef.current = null;
        }
        void flushSave();
      } else {
        scheduleAutoSave();
      }
    },
    [flushSave, scheduleAutoSave]
  );

  const handleReloadLatest = useCallback(async () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    hasPendingSaveRef.current = false;
    hasDirtyDraftRef.current = false;
    dirtyTitleRef.current = false;
    dirtyBodyRef.current = false;
    pendingMetaPatchRef.current = {};
    setHasDirtyDraft(false);
    forceReloadRef.current = true;
    setSaveStatus('idle');
    saveStatusRef.current = 'idle';
    setSaveError(null);
    const res = await pageQuery.refetch();
    const fresh = res.data?.page;
    if (fresh) {
      loadedPageRef.current = fresh;
      syncedPageIdRef.current = fresh.id;
      forceReloadRef.current = false;
      setTitle(fresh.title);
      titleRef.current = fresh.title;
      setRowVersion(fresh.rowVersion);
      rowVersionRef.current = fresh.rowVersion;
      setPageIcon(fresh.icon ?? null);
      setCoverImage(fresh.coverImage ?? null);
      setCoverPosition(typeof fresh.coverPosition === 'number' ? fresh.coverPosition : 50);
      setFullWidth(Boolean(fresh.fullWidth));
      setSmallText(Boolean(fresh.smallText));
      setFontFamily((fresh.fontFamily ?? 'sans') as PageFontFamily);
      pendingContentRef.current = fresh.contentJson;
      const sanitizedFresh = sanitizeTipTapDoc(fresh.contentJson);
      setBodyTextForCount(extractPlainTextFromTipTap(sanitizedFresh));
      setIsEmptyBody(isTipTapDocEmpty(sanitizedFresh));
      setEmbeddedDbIds(extractEmbeddedDatabaseIds(sanitizedFresh));
      setEditorReloadNonce((n) => n + 1);
      if (yjsProviderRef.current) {
        setYjsSessionNonce((n) => n + 1);
      }
    }
  }, [pageQuery]);

  const handleCreateInlineDatabase = useCallback(
    async (options?: { name?: string }) => {
      if (creatingInlineDbRef.current) {
        return null;
      }
      const targetPageId = pageMetaRef.current.pageId;
      const targetSpaceId = pageMetaRef.current.spaceId;
      if (
        !targetPageId ||
        !targetSpaceId ||
        !canWriteRef.current ||
        isLockedRef.current ||
        pageMetaRef.current.itemId
      ) {
        return null;
      }
      creatingInlineDbRef.current = true;
      setCreatingInlineDb(true);
      try {
        const baseTitle = (titleRef.current.trim() || 'Untitled').slice(0, 60);
        const dbName = (options?.name?.trim() || `Bảng công việc — ${baseTitle}`).slice(0, 120);
        const res = await api.createDatabase({
          spaceId: targetSpaceId,
          hostPageId: targetPageId,
          name: dbName,
          icon: 'kanban',
          description: ''
        });
        const tableView = res.views.find((v) => v.type === 'table') ?? res.views[0] ?? null;
        void queryClient.invalidateQueries({ queryKey: ['page', targetPageId] });
        void queryClient.invalidateQueries({ queryKey: ['space-tree', targetSpaceId] });
        void queryClient.invalidateQueries({ queryKey: ['search'] });
        return { databaseId: res.database.id, viewId: tableView?.id ?? null };
      } catch (err) {
        const msg = err instanceof ApiClientError ? err.message : 'Không thể tạo bảng công việc nhúng.';
        useWorkspaceStore.getState().pushToast({ message: msg, variant: 'error' });
        return null;
      } finally {
        creatingInlineDbRef.current = false;
        if (mountedRef.current) {
          setCreatingInlineDb(false);
        }
      }
    },
    [queryClient]
  );

  const handleEmbedDatabaseFromStarter = useCallback(async () => {
    const created = await handleCreateInlineDatabase();
    if (!created?.databaseId || !mountedRef.current) return;
    const ed = blockEditorRef.current?.getEditor();
    if (ed && !ed.isDestroyed && ed.isEditable) {
      ed.chain()
        .focus()
        .insertLinkedDatabase({ databaseId: created.databaseId, viewId: created.viewId ?? null })
        .run();
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      void flushSave();
    }
  }, [handleCreateInlineDatabase, flushSave]);

  const handleApplyQuickTemplate = useCallback(
    (tpl: QuickPageTemplate) => {
      if (!canWriteRef.current || isLockedRef.current || isDeletingRef.current) return;
      const nextDoc = sanitizeTipTapDoc(markdownToTipTapDoc(tpl.markdown));
      const ed = blockEditorRef.current?.getEditor();
      if (ed && !ed.isDestroyed && ed.isEditable) {
        ed.commands.setContent(nextDoc, { emitUpdate: true });
      } else {
        pendingContentRef.current = nextDoc;
        setBodyTextForCount(extractPlainTextFromTipTap(nextDoc));
        setIsEmptyBody(isTipTapDocEmpty(nextDoc));
        setEmbeddedDbIds(extractEmbeddedDatabaseIds(nextDoc));
      }

      const normTitle = titleRef.current.trim().toLowerCase();
      if (GENERIC_EMPTY_TITLES.has(normTitle)) {
        setTitle(tpl.defaultTitle);
        titleRef.current = tpl.defaultTitle;
        dirtyTitleRef.current = true;
      }
      if (!pageIcon || pageIcon === 'file-text') {
        setPageIcon(tpl.icon);
        pendingMetaPatchRef.current = { ...pendingMetaPatchRef.current, icon: tpl.icon };
      }

      dirtyBodyRef.current = true;
      editEpochRef.current += 1;
      hasDirtyDraftRef.current = true;
      hasPendingSaveRef.current = true;
      setHasDirtyDraft(true);
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      void flushSave();
    },
    [flushSave, pageIcon]
  );

  const lockMutation = useMutation({
    mutationFn: (isLocked: boolean) => api.lockPage(pageId!, { isLocked }),
    onSuccess: (res) => {
      setActionError(null);
      if (!res.page.isLocked) {
        prevRestLockedRef.current = false;
        yjsProviderRef.current?.requestSync();
      }
      void queryClient.invalidateQueries({ queryKey: ['page', pageId] });
      void queryClient.invalidateQueries({ queryKey: ['space-tree', res.page.spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['activity'] });
      if (dbItem) {
        void queryClient.invalidateQueries({ queryKey: ['database', dbItem.databaseId] });
        void queryClient.invalidateQueries({ queryKey: ['database-item', dbItem.databaseId, dbItem.id] });
      }
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : 'Không thể thay đổi trạng thái khóa.');
    }
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.deletePage(pageId!),
    onMutate: async () => {
      setActionError(null);
      isDeletingRef.current = true;
      hasPendingSaveRef.current = false;
      setIsDeleting(true);
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      await queryClient.cancelQueries({ queryKey: ['page', pageId] });
    },
    onSuccess: () => {
      const deletedPageId = pageId!;
      const deletedSpaceId = pageQuery.data?.page.spaceId;
      const deletedDatabaseId = dbItem?.databaseId;
      const deletedTitle = title || pageQuery.data?.page.title || 'Trang';
      if (workspaceId && userId) {
        useWorkspaceStore.getState().removeRecent(workspaceId, 'page', deletedPageId, userId);
      }
      navigate(deletedSpaceId ? `/spaces/${deletedSpaceId}` : '/', { replace: true });
      queryClient.removeQueries({ queryKey: ['page', deletedPageId] });
      void queryClient.invalidateQueries({ queryKey: ['space-tree', deletedSpaceId] });
      void queryClient.invalidateQueries({ queryKey: ['trash'] });
      void queryClient.invalidateQueries({ queryKey: ['favorites'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      if (deletedDatabaseId) {
        void queryClient.invalidateQueries({ queryKey: ['database', deletedDatabaseId] });
      }
      useWorkspaceStore.getState().pushToast({
        message: `Đã chuyển "${deletedTitle}" vào thùng rác`,
        variant: 'info',
        action: {
          label: 'Hoàn tác',
          onClick: async () => {
            await api.restorePage(deletedPageId);
            void queryClient.invalidateQueries({ queryKey: ['space-tree'] });
            void queryClient.invalidateQueries({ queryKey: ['trash'] });
            void queryClient.invalidateQueries({ queryKey: ['favorites'] });
            void queryClient.invalidateQueries({ queryKey: ['search'] });
            if (deletedDatabaseId) {
              void queryClient.invalidateQueries({ queryKey: ['database', deletedDatabaseId] });
            }
            useWorkspaceStore.getState().pushToast({
              message: `Đã khôi phục "${deletedTitle}"`,
              variant: 'success'
            });
          }
        }
      });
    },
    onError: (err) => {
      isDeletingRef.current = false;
      setIsDeleting(false);
      setActionError(err instanceof ApiClientError ? err.message : 'Không thể xóa trang này.');
    }
  });

  const duplicateMutation = useMutation({
    mutationFn: () => api.duplicatePage(pageId!),
    onSuccess: (res) => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ['space-tree', res.page.spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      useWorkspaceStore.getState().pushToast({
        message: `Đã nhân bản "${res.page.title}"`,
        variant: 'success'
      });
      navigate(`/pages/${res.page.id}`);
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : 'Không thể nhân bản trang.');
    }
  });

  const createChildMutation = useMutation({
    mutationFn: () =>
      api.createPage({
        spaceId: pageQuery.data!.page.spaceId,
        parentPageId: pageId,
        title: 'Trang con mới'
      }),
    onSuccess: (res) => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ['space-tree', pageQuery.data?.page.spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      navigate(`/pages/${res.page.id}`);
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : 'Không thể tạo trang con.');
    }
  });

  const patchTaskPropMutation = useMutation({
    mutationFn: (patch: {
      statusKey?: string;
      priorityKey?: string;
      assigneeId?: string | null;
      startDate?: string | null;
      dueDate?: string | null;
      customValues?: CustomValuesMap;
    }) =>
      api.updateDatabaseItem(dbItem!.databaseId, dbItem!.id, {
        ...patch,
        rowVersion: itemRowVersionRef.current
      }),
    onSuccess: (res, vars) => {
      setActionError(null);
      itemRowVersionRef.current = res.item.rowVersion;
      if (vars.customValues) {
        for (const key of Object.keys(vars.customValues)) {
          dirtyCustomKeysRef.current.delete(key);
        }
      }
      void queryClient.invalidateQueries({ queryKey: ['page', pageId] });
      void queryClient.invalidateQueries({ queryKey: ['database', dbItem?.databaseId] });
      void queryClient.invalidateQueries({ queryKey: ['database-item', dbItem?.databaseId, dbItem?.id] });
      void queryClient.invalidateQueries({ queryKey: ['activity'] });
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : 'Cập nhật thuộc tính công việc thất bại.');
    }
  });

  function commitTaskCustomValue(prop: DatabasePropertyDto, nextVal: CustomPropertyValue) {
    patchTaskPropMutation.mutate({
      customValues: {
        [prop.key]: nextVal
      }
    });
  }

  const statusOptions = useMemo(() => {
    const prop = taskProperties.find((p) => p.key === 'status');
    return prop?.configJson.options?.length ? prop.configJson.options : FALLBACK_STATUSES;
  }, [taskProperties]);

  const priorityOptions = useMemo(() => {
    const prop = taskProperties.find((p) => p.key === 'priority');
    return prop?.configJson.options?.length ? prop.configJson.options : FALLBACK_PRIORITIES;
  }, [taskProperties]);

  const handleBeforeCreateSnapshot = useCallback(async () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (
      hasPendingSaveRef.current ||
      dirtyTitleRef.current ||
      dirtyBodyRef.current ||
      Object.keys(pendingMetaPatchRef.current).length > 0 ||
      activeSavePromiseRef.current
    ) {
      await flushSave();
    }
  }, [flushSave]);

  const handleBeforeRestore = useCallback(async () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    queuedFlushRef.current = false;
    if (activeSavePromiseRef.current) {
      try {
        await activeSavePromiseRef.current;
      } catch {
        // Ignore stale in-flight save before restoring an authoritative version snapshot
      }
    }
  }, []);

  const handleVersionRestored = useCallback(
    (res: RestorePageVersionResponse) => {
      const restoredPage = res.page;
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      queuedFlushRef.current = false;
      hasPendingSaveRef.current = false;
      hasDirtyDraftRef.current = false;
      dirtyTitleRef.current = false;
      dirtyBodyRef.current = false;
      pendingMetaPatchRef.current = {};
      setHasDirtyDraft(false);
      setSaveStatus('idle');
      saveStatusRef.current = 'idle';
      setSaveError(null);
      setActionError(null);

      const sanitized = sanitizeTipTapDoc(restoredPage.contentJson);
      const normalizedRestoredPage: PageDetailDto['page'] = {
        ...restoredPage,
        contentJson: sanitized
      };

      minRequiredRowVersionRef.current = Math.max(
        minRequiredRowVersionRef.current,
        normalizedRestoredPage.rowVersion
      );
      loadedPageRef.current = normalizedRestoredPage;
      syncedPageIdRef.current = normalizedRestoredPage.id;
      forceReloadRef.current = false;

      setTitle(normalizedRestoredPage.title);
      titleRef.current = normalizedRestoredPage.title;
      setRowVersion(normalizedRestoredPage.rowVersion);
      rowVersionRef.current = normalizedRestoredPage.rowVersion;
      setPageIcon(normalizedRestoredPage.icon ?? null);
      setCoverImage(normalizedRestoredPage.coverImage ?? null);
      setCoverPosition(
        typeof normalizedRestoredPage.coverPosition === 'number'
          ? normalizedRestoredPage.coverPosition
          : 50
      );
      setFullWidth(Boolean(normalizedRestoredPage.fullWidth));
      setSmallText(Boolean(normalizedRestoredPage.smallText));
      setFontFamily((normalizedRestoredPage.fontFamily ?? 'sans') as PageFontFamily);
      pendingContentRef.current = sanitized;

      setBodyTextForCount(extractPlainTextFromTipTap(sanitized));
      setIsEmptyBody(isTipTapDocEmpty(sanitized));
      setEmbeddedDbIds(extractEmbeddedDatabaseIds(sanitized));

      // Merge restored page into cached PageDetailDto (preserving breadcrumbs, children, databaseItem, hostedDatabases)
      queryClient.setQueryData<PageDetailDto>(['page', normalizedRestoredPage.id], (old) =>
        old ? { ...old, page: { ...old.page, ...normalizedRestoredPage } } : old
      );

      // Force non-Yjs BlockEditor to replace content even if localDirtyRef was true
      setEditorReloadNonce((n) => n + 1);

      // Handle transient WS disconnect while Yjs provider is mounted; when WS is connected,
      // backend yjs:reset triggers the single Yjs rebind cleanly without double-rebind.
      if (yjsProviderRef.current && !realtimeTransport.isConnected()) {
        setYjsSessionNonce((n) => n + 1);
      }

      const currentSession = useWorkspaceStore.getState().session;
      const currentWsId = currentSession?.workspace.id;
      const currentUserId = currentSession?.user.id;
      if (currentWsId && currentUserId) {
        useWorkspaceStore.getState().updateRecentMeta(
          currentWsId,
          'page',
          restoredPage.id,
          {
            title: restoredPage.title,
            icon: restoredPage.icon ?? null
          },
          currentUserId
        );
      }

      void queryClient.invalidateQueries({ queryKey: ['page', restoredPage.id] });
      void queryClient.invalidateQueries({ queryKey: ['page-versions', restoredPage.id] });
      void queryClient.invalidateQueries({ queryKey: ['activity'] });
      void queryClient.invalidateQueries({ queryKey: ['space-tree', restoredPage.spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      void queryClient.invalidateQueries({ queryKey: ['favorites'] });
      if (pageMetaRef.current.databaseId) {
        void queryClient.invalidateQueries({
          queryKey: ['database', pageMetaRef.current.databaseId]
        });
        if (pageMetaRef.current.itemId) {
          void queryClient.invalidateQueries({
            queryKey: ['database-item', pageMetaRef.current.databaseId, pageMetaRef.current.itemId]
          });
        }
      }

      useWorkspaceStore.getState().pushToast({
        message: `Đã khôi phục phiên bản v${res.restoredFromVersion.versionNumber}`,
        variant: 'success'
      });
    },
    [queryClient]
  );

  const handleStartInlineComment = useCallback(
    (selection: { text: string; from: number; to: number }) => {
      if (!canWriteRole || effectiveReadOnly) return;
      if (selection.from >= selection.to) return;
      setInlineCommentDraftError(null);
      setPendingInlineComment(selection);
      if (!isDesktopInlineRail) {
        setMobileInlineOpen(true);
      }
    },
    [canWriteRole, effectiveReadOnly, isDesktopInlineRail]
  );

  const handleCancelInlineDraft = useCallback(() => {
    setPendingInlineComment(null);
    setInlineCommentDraftError(null);
    if (anchoredRoots.length === 0) {
      setMobileInlineOpen(false);
    }
  }, [anchoredRoots.length]);

  const handleSubmitInlineComment = useCallback(
    async (body: string): Promise<boolean> => {
      if (submittingInlineCommentRef.current) return false;
      const targetPageId = activeRoutePageIdRef.current;
      const draft = pendingInlineCommentRef.current;
      if (!targetPageId || !draft || !canWriteRole || effectiveReadOnly) return false;

      const anchorId = generateCommentAnchorId();
      const mappedRange = blockEditorRef.current?.getMappedDraftRange() ?? {
        from: draft.from,
        to: draft.to
      };
      const safeFrom = Math.max(0, Math.min(Math.floor(mappedRange.from), 2_147_483_647));
      const safeTo = Math.max(safeFrom, Math.min(Math.floor(mappedRange.to), 2_147_483_647));
      const cleanAnchorText = draft.text.trim().slice(0, 2000);

      submittingInlineCommentRef.current = true;
      setIsSubmittingInlineComment(true);
      setInlineCommentDraftError(null);
      try {
        await api.createComment(targetPageId, {
          body,
          anchorId,
          ...(cleanAnchorText.length > 0 ? { anchorText: cleanAnchorText } : {}),
          anchorFrom: safeFrom,
          anchorTo: safeTo
        });

        if (!mountedRef.current || activeRoutePageIdRef.current !== targetPageId) {
          return true;
        }

        // Apply ProseMirror commentAnchor mark ONLY after API 201 succeeds, then flush save immediately
        const applied = blockEditorRef.current?.applyCommentAnchor(anchorId, {
          from: safeFrom,
          to: safeTo
        });
        if (applied) {
          if (debounceTimerRef.current !== null) {
            window.clearTimeout(debounceTimerRef.current);
            debounceTimerRef.current = null;
          }
          void flushSave();
        }

        setPendingInlineComment(null);
        setInlineCommentDraftError(null);
        setActiveCommentAnchorId(anchorId);

        void queryClient.invalidateQueries({ queryKey: ['comments', targetPageId] });
        void queryClient.invalidateQueries({ queryKey: ['database'] });
        void queryClient.invalidateQueries({ queryKey: ['database-item'] });
        void queryClient.invalidateQueries({ queryKey: ['activity'] });
        return true;
      } catch (err) {
        if (!mountedRef.current || activeRoutePageIdRef.current !== targetPageId) {
          return false;
        }
        setInlineCommentDraftError(
          err instanceof ApiClientError ? err.message : 'Không thể tạo bình luận nội tuyến.'
        );
        return false;
      } finally {
        submittingInlineCommentRef.current = false;
        if (mountedRef.current) {
          setIsSubmittingInlineComment(false);
        }
      }
    },
    [canWriteRole, effectiveReadOnly, flushSave, queryClient]
  );

  const handleSelectCommentAnchor = useCallback(
    (anchorId: string) => {
      setActiveCommentAnchorId(anchorId);
      if (resolvedAnchorIds.has(anchorId)) {
        setShowResolvedInline(true);
      }
      if (!isDesktopInlineRail) {
        setMobileInlineOpen(true);
      }
      blockEditorRef.current?.scrollToCommentAnchor(anchorId);
    },
    [resolvedAnchorIds, isDesktopInlineRail]
  );

  const handleSelectEditorHighlight = useCallback(
    (anchorId: string) => {
      setActiveCommentAnchorId(anchorId);
      if (resolvedAnchorIds.has(anchorId)) {
        setShowResolvedInline(true);
      }
      if (!isDesktopInlineRail) {
        setMobileInlineOpen(true);
      }
    },
    [resolvedAnchorIds, isDesktopInlineRail]
  );

  const handleDeleteCommentSuccess = useCallback(
    (deletedComment: CommentDto) => {
      const aid = deletedComment.anchorId;
      if (!aid) return;
      if (activeCommentAnchorId === aid) {
        setActiveCommentAnchorId(null);
      }
      if (effectiveReadOnly) return;
      const stillReferenced = allCommentsRef.current.some(
        (c) => c.id !== deletedComment.id && c.anchorId === aid
      );
      if (!stillReferenced) {
        const removed = blockEditorRef.current?.removeCommentAnchor(aid);
        if (removed) {
          if (debounceTimerRef.current !== null) {
            window.clearTimeout(debounceTimerRef.current);
            debounceTimerRef.current = null;
          }
          void flushSave();
        }
      }
    },
    [activeCommentAnchorId, effectiveReadOnly, flushSave]
  );

  const wordCount = useMemo(
    () => countWords(`${title} ${bodyTextForCount}`),
    [title, bodyTextForCount]
  );

  useLayoutEffect(() => {
    const el = titleTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [title, pageId, smallText, fullWidth, fontFamily]);

  useEffect(() => {
    const syncHeight = () => {
      const el = titleTextareaRef.current;
      if (!el) return;
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    };
    window.addEventListener('resize', syncHeight);
    return () => window.removeEventListener('resize', syncHeight);
  }, []);

  if (pageQuery.isLoading) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-10 space-y-4">
        <div className="h-5 w-48 animate-pulse rounded bg-surface" />
        <div className="h-10 w-3/4 animate-pulse rounded bg-surface" />
        <div className="h-64 animate-pulse rounded-xl bg-surface" />
      </div>
    );
  }

  if (pageQuery.isError || !pageQuery.data) {
    return (
      <div className="mx-auto max-w-xl px-6 py-16 text-center">
        <h1 className="text-lg font-semibold text-ink">Không tìm thấy trang tài liệu</h1>
        <p className="mt-2 text-sm text-muted">Trang có thể đã được chuyển vào Thùng rác hoặc bạn không có quyền truy cập.</p>
        <Link to="/" className="mt-4 inline-block rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white">
          Về trang chủ
        </Link>
      </div>
    );
  }

  const { page, breadcrumbs, children, databaseItem, hostedDatabases = [] } = pageQuery.data;
  const isReadOnly = !canWriteRole || page.isLocked || yjsServerReadOnly;
  const members = membersQuery.data?.items ?? [];

  const parentSpaceName =
    cachedSpacesQuery.data?.items?.find((sp) => sp.id === page.spaceId)?.name ?? 'Không gian';

  const trimmedCoverImage = coverImage?.trim() || null;
  const coverPreset = findCoverPreset(trimmedCoverImage);
  const isSafeCoverUrl = Boolean(
    trimmedCoverImage &&
      !coverPreset &&
      !trimmedCoverImage.startsWith('gradient:') &&
      isValidCoverImage(trimmedCoverImage)
  );
  const showFallbackCoverGradient = Boolean(
    trimmedCoverImage && !coverPreset && (!isSafeCoverUrl || coverImgBroken)
  );
  const emojiActive = isEmojiIcon(pageIcon);

  const openAnchoredCount = anchoredRoots.filter((r) => !r.isResolved).length;
  const hasDesktopInlineRail =
    isDesktopInlineRail &&
    (pendingInlineComment !== null ||
      openAnchoredCount > 0 ||
      (showResolvedInline && anchoredRoots.length > 0));

  const canvasWidthClass = fullWidth
    ? 'w-full max-w-none px-4 sm:px-10 lg:px-14'
    : 'mx-auto max-w-3xl px-4 sm:px-8';
  const splitOuterWidthClass = fullWidth
    ? 'w-full max-w-none px-4 sm:px-10 flex items-start gap-6'
    : 'mx-auto w-full max-w-[1120px] px-4 sm:px-8 flex items-start gap-6';
  const splitMainColClass = fullWidth ? 'min-w-0 flex-1' : 'min-w-0 flex-1 max-w-3xl';
  const canvasFontClass =
    fontFamily === 'serif' ? 'font-serif' : fontFamily === 'mono' ? 'font-mono' : 'font-sans';

  const handleApplyCoverUrl = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = coverUrlDraft.trim();
    if (!trimmed || !isValidCoverImage(trimmed)) {
      setCoverUrlError('URL ảnh bìa không hợp lệ. Chỉ chấp nhận liên kết https://, http:// hoặc đường dẫn nội bộ.');
      return;
    }
    setCoverUrlError(null);
    setCoverImgBroken(false);
    queueMetaSave({ coverImage: trimmed });
    setCoverPickerOpen(false);
    setCoverUrlDraft('');
  };

  const handleCopyLink = async () => {
    setPageMenuOpen(false);
    const ok = await copyTextToClipboard(window.location.href);
    useWorkspaceStore.getState().pushToast({
      message: ok ? 'Đã sao chép liên kết trang' : 'Không thể sao chép liên kết',
      variant: ok ? 'success' : 'error'
    });
  };

  const handleCopyMarkdown = async () => {
    setPageMenuOpen(false);
    const md = tipTapDocToMarkdown(sanitizeTipTapDoc(pendingContentRef.current ?? page.contentJson));
    const ok = await copyTextToClipboard(md);
    useWorkspaceStore.getState().pushToast({
      message: ok ? 'Đã sao chép Markdown' : 'Không thể sao chép Markdown',
      variant: ok ? 'success' : 'error'
    });
  };

  const handleScrollToComments = () => {
    setDiscussionTab('comments');
    window.requestAnimationFrame(() => {
      const container = commentsContainerRef.current;
      if (!container) return;
      container.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      const textarea = container.querySelector('textarea');
      if (textarea instanceof HTMLTextAreaElement) {
        textarea.focus();
      }
    });
  };

  const handleScrollToActivity = () => {
    setPageMenuOpen(false);
    setDiscussionTab('activity');
    window.requestAnimationFrame(() => {
      commentsContainerRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });
  };

  return (
    <div className={`min-h-full overflow-x-clip pb-12 ${canvasFontClass} ${smallText ? 'teamdesk-page-small' : ''}`}>
      {/* Single Unified 44px Top Bar via TopBarPortal (renders inline fallback when mounted standalone) */}
      <TopBarPortal
        left={
          <nav
            aria-label="Breadcrumb"
            className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-xs text-muted"
          >
            <Link
              to={`/spaces/${page.spaceId}`}
              className="max-w-[72px] sm:max-w-[140px] truncate transition-colors hover:text-ink hover:underline"
            >
              {parentSpaceName}
            </Link>
            {breadcrumbs.map((crumb) => (
              <React.Fragment key={crumb.id}>
                <ChevronRight className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} aria-hidden="true" />
                <Link
                  to={`/pages/${crumb.id}`}
                  className="max-w-[72px] sm:max-w-[140px] truncate transition-colors hover:text-ink hover:underline"
                >
                  {crumb.title}
                </Link>
              </React.Fragment>
            ))}
            <ChevronRight className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} aria-hidden="true" />
            <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-ink">
              {renderNodeIcon(pageIcon, 'page', 'h-3.5 w-3.5 shrink-0')}
              <span className="truncate">{title || page.title}</span>
            </span>
          </nav>
        }
        right={
          <>
            {/* Live Presence Avatars */}
            {presenceUsers.length > 0 && (
              <div className="flex items-center -space-x-1.5 mr-0.5" title="Đang xem cùng trang này">
                {presenceUsers.slice(0, 4).map((u) => (
                  <span
                    key={u.userId}
                    title={u.displayName}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-full border-2 border-bg bg-accent text-[10px] font-semibold text-white"
                  >
                    {getInitials(u.displayName)}
                  </span>
                ))}
              </div>
            )}

            {/* Save Status Indicator */}
            <span
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-muted"
              aria-live="polite"
            >
              {saveStatus === 'saving' && (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" aria-hidden="true" />
                  <span>Đang lưu...</span>
                </>
              )}
              {saveStatus === 'saved' && (
                <>
                  <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                  <span className="text-success">Đã lưu</span>
                </>
              )}
            </span>

            {databaseItem && (
              <Link
                to={`/databases/${databaseItem.databaseId}?item=${databaseItem.id}`}
                className="inline-flex min-h-[36px] sm:min-h-0 shrink-0 items-center whitespace-nowrap rounded-md border border-line bg-bg px-2 py-1 text-xs font-medium text-accent transition-colors hover:bg-accent-soft"
              >
                Mở trong Bảng Task
              </Link>
            )}

            {/* Favorite Star Button */}
            <button
              type="button"
              aria-label={isFavorited ? 'Bỏ yêu thích' : 'Thêm vào yêu thích'}
              aria-pressed={isFavorited}
              title={isFavorited ? 'Bỏ yêu thích' : 'Thêm vào yêu thích'}
              disabled={toggleFavoriteMutation.isPending}
              onClick={() => toggleFavoriteMutation.mutate(isFavorited)}
              className={`inline-flex h-9 w-9 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-surface-hover ${
                isFavorited ? 'text-warning' : 'text-muted hover:text-ink'
              }`}
            >
              <Star
                className="h-4 w-4"
                strokeWidth={1.7}
                fill={isFavorited ? 'currentColor' : 'none'}
                aria-hidden="true"
              />
            </button>

            {/* Page ••• Actions Menu */}
            <div ref={pageMenuRef} className="relative">
              <button
                type="button"
                aria-label="Tùy chọn trang"
                aria-haspopup="menu"
                aria-expanded={pageMenuOpen}
                title="Tùy chọn trang"
                onClick={() => setPageMenuOpen((open) => !open)}
                className="inline-flex h-9 w-9 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-hover hover:text-ink"
              >
                <MoreHorizontal className="h-4 w-4" strokeWidth={1.7} aria-hidden="true" />
              </button>

              {pageMenuOpen && (
                <div
                  role="menu"
                  aria-label="Tùy chọn trang"
                  className="absolute right-0 top-full z-50 mt-1.5 w-64 max-w-[calc(100vw-1rem)] rounded-xl border border-line bg-bg p-1.5 shadow-xl"
                >
                  {/* Typography selector (Sans / Serif / Mono) */}
                  <div className="px-2 py-1.5">
                    <div className="mb-1.5 text-[11px] font-medium text-muted">Kiểu chữ</div>
                    <div className="grid grid-cols-3 gap-1">
                      {(
                        [
                          { id: 'sans', label: 'Sans', sampleClass: 'font-sans' },
                          { id: 'serif', label: 'Serif', sampleClass: 'font-serif' },
                          { id: 'mono', label: 'Mono', sampleClass: 'font-mono' }
                        ] as const
                      ).map((opt) => {
                        const active = fontFamily === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={isReadOnly}
                            aria-pressed={active}
                            onClick={() => queueMetaSave({ fontFamily: opt.id })}
                            className={`flex flex-col items-center justify-center rounded-lg border px-2 py-1.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                              active
                                ? 'border-accent bg-accent-soft font-semibold text-accent'
                                : 'border-line bg-surface text-ink hover:bg-surface-hover'
                            }`}
                          >
                            <span className={`text-sm ${opt.sampleClass}`}>Ag</span>
                            <span className="text-[11px]">{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Display Toggles */}
                  <div className="space-y-0.5 py-0.5">
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={smallText}
                      disabled={isReadOnly}
                      onClick={() => queueMetaSave({ smallText: !smallText })}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <span>Chữ nhỏ</span>
                      <span
                        aria-hidden="true"
                        className={`inline-flex h-4 w-7 items-center rounded-full p-0.5 transition-colors ${
                          smallText ? 'bg-accent' : 'bg-line'
                        }`}
                      >
                        <span
                          className={`h-3 w-3 rounded-full bg-white transition-transform ${
                            smallText ? 'translate-x-3' : 'translate-x-0'
                          }`}
                        />
                      </span>
                    </button>

                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={fullWidth}
                      disabled={isReadOnly}
                      onClick={() => queueMetaSave({ fullWidth: !fullWidth })}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <span>Toàn chiều rộng</span>
                      <span
                        aria-hidden="true"
                        className={`inline-flex h-4 w-7 items-center rounded-full p-0.5 transition-colors ${
                          fullWidth ? 'bg-accent' : 'bg-line'
                        }`}
                      >
                        <span
                          className={`h-3 w-3 rounded-full bg-white transition-transform ${
                            fullWidth ? 'translate-x-3' : 'translate-x-0'
                          }`}
                        />
                      </span>
                    </button>
                  </div>

                  <div className="my-1 border-t border-line" />

                  {/* Utility actions (available to all roles including Viewer) */}
                  <div className="space-y-0.5">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setPageMenuOpen(false);
                        setVersionHistoryOpen(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink transition-colors hover:bg-surface-hover"
                    >
                      <History className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                      <span>Lịch sử phiên bản</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleScrollToActivity}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink transition-colors hover:bg-surface-hover"
                    >
                      <Activity className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                      <span>Lịch sử hoạt động</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void handleCopyLink()}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink transition-colors hover:bg-surface-hover"
                    >
                      <Link2 className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                      <span>Sao chép liên kết</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void handleCopyMarkdown()}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink transition-colors hover:bg-surface-hover"
                    >
                      <FileCode2 className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                      <span>Sao chép Markdown</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setPageMenuOpen(false);
                        window.print();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink transition-colors hover:bg-surface-hover"
                    >
                      <Printer className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                      <span>Xuất / In</span>
                    </button>
                  </div>

                  {/* Write actions (Admin / Member only) */}
                  {canWriteRole && (
                    <>
                      <div className="my-1 border-t border-line" />
                      <div className="space-y-0.5">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setPageMenuOpen(false);
                            setTemplateSavedNotice(null);
                            setSaveTemplateOpen(true);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink transition-colors hover:bg-surface-hover"
                        >
                          <LayoutTemplate className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                          <span>Lưu thành mẫu</span>
                        </button>

                        <button
                          type="button"
                          role="menuitem"
                          disabled={duplicateMutation.isPending}
                          onClick={() => {
                            setPageMenuOpen(false);
                            duplicateMutation.mutate();
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink transition-colors hover:bg-surface-hover disabled:opacity-45"
                        >
                          <Copy className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                          <span>Nhân bản</span>
                        </button>

                        <button
                          type="button"
                          role="menuitem"
                          disabled={lockMutation.isPending}
                          onClick={() => {
                            setPageMenuOpen(false);
                            lockMutation.mutate(!page.isLocked);
                          }}
                          className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors disabled:opacity-45 ${
                            page.isLocked
                              ? 'text-warning hover:bg-[var(--color-warning-hover)]'
                              : 'text-ink hover:bg-surface-hover'
                          }`}
                        >
                          {page.isLocked ? (
                            <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <Lock className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                          )}
                          <span>{page.isLocked ? 'Mở khóa' : 'Khóa trang'}</span>
                        </button>

                        <button
                          type="button"
                          role="menuitem"
                          disabled={page.isLocked || deleteMutation.isPending}
                          title={page.isLocked ? 'Mở khóa trang trước khi xóa' : 'Chuyển vào Thùng rác'}
                          onClick={() => {
                            setPageMenuOpen(false);
                            deleteMutation.mutate();
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-danger transition-colors hover:bg-danger-soft disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Xóa</span>
                        </button>
                      </div>
                    </>
                  )}

                  <div className="my-1 border-t border-line" />

                  {/* Page Metadata Footer */}
                  <div className="space-y-0.5 px-2.5 py-1.5 text-[11px] text-muted tabular-nums">
                    <div>Đếm từ: {wordCount}</div>
                    <div>Phiên bản v{rowVersion}</div>
                    <div>Cập nhật lúc {new Date(page.updatedAt).toLocaleString('vi-VN')}</div>
                  </div>
                </div>
              )}
            </div>
          </>
        }
      />

      {/* Cover Banner */}
      {trimmedCoverImage && (
        <div className="group/cover relative h-36 sm:h-48 w-full border-b border-line bg-surface">
          <div className="h-full w-full overflow-hidden">
            {coverPreset || showFallbackCoverGradient || !isSafeCoverUrl ? (
              <div
                data-testid="page-cover-banner"
                className="h-full w-full"
                style={{
                  backgroundImage: (coverPreset ?? COVER_GRADIENT_PRESETS[1]!).css
                }}
              />
            ) : (
              <img
                data-testid="page-cover-banner"
                src={trimmedCoverImage}
                alt="Ảnh bìa trang"
                className="h-full w-full object-cover"
                style={{ objectPosition: `50% ${coverPosition}%` }}
                onError={() => setCoverImgBroken(true)}
              />
            )}
          </div>

          {/* Cover Action Controls (always touch-accessible on mobile, hover/focus on desktop) */}
          {!isReadOnly && (
            <div
              data-print-hide="true"
              className="absolute bottom-2.5 right-3 z-20 flex flex-wrap items-center justify-end gap-1.5 opacity-100 sm:opacity-0 transition-opacity sm:group-hover/cover:opacity-100 sm:group-focus-within/cover:opacity-100"
            >
              {coverRepositioning ? (
                <div className="flex items-center gap-2 rounded-lg border border-line bg-bg/95 px-2.5 py-1.5 text-xs text-ink shadow-md backdrop-blur-xs">
                  <label htmlFor="cover-position-slider" className="text-[11px] text-muted whitespace-nowrap">
                    Vị trí: {coverPosition}%
                  </label>
                  <input
                    id="cover-position-slider"
                    type="range"
                    min={0}
                    max={100}
                    value={coverPosition}
                    aria-label="Vị trí dọc ảnh bìa"
                    onChange={(e) => {
                      const nextPos = Math.max(0, Math.min(100, Math.round(Number(e.target.value))));
                      queueMetaSave({ coverPosition: nextPos }, { immediate: false });
                    }}
                    className="w-24 accent-accent"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setCoverRepositioning(false);
                      if (hasPendingSaveRef.current) {
                        if (debounceTimerRef.current !== null) {
                          window.clearTimeout(debounceTimerRef.current);
                          debounceTimerRef.current = null;
                        }
                        void flushSave();
                      }
                    }}
                    className="rounded bg-accent px-2 py-0.5 text-[11px] font-medium text-white hover:bg-accent-hover"
                  >
                    Xong
                  </button>
                </div>
              ) : (
                <>
                  <button
                    ref={coverPickerTriggerRef}
                    data-cover-picker-trigger="true"
                    type="button"
                    onClick={() => {
                      setCoverUrlError(null);
                      setCoverPickerOpen((open) => !open);
                    }}
                    className="inline-flex min-h-[32px] items-center gap-1 rounded-md border border-line bg-bg/90 px-2.5 py-1 text-xs font-medium text-ink shadow-xs backdrop-blur-xs transition-colors hover:bg-bg"
                  >
                    <ImageIcon className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                    <span>Đổi ảnh bìa</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCoverPickerOpen(false);
                      setCoverRepositioning(true);
                    }}
                    className="inline-flex min-h-[32px] items-center gap-1 rounded-md border border-line bg-bg/90 px-2.5 py-1 text-xs font-medium text-ink shadow-xs backdrop-blur-xs transition-colors hover:bg-bg"
                  >
                    <MoveVertical className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                    <span>Định vị</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCoverPickerOpen(false);
                      setCoverRepositioning(false);
                      queueMetaSave({ coverImage: null });
                    }}
                    className="inline-flex min-h-[32px] items-center gap-1 rounded-md border border-line bg-bg/90 px-2.5 py-1 text-xs font-medium text-muted shadow-xs backdrop-blur-xs transition-colors hover:border-danger/40 hover:bg-danger-soft hover:text-danger"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Xóa ảnh bìa</span>
                  </button>
                </>
              )}
            </div>
          )}

          {/* Cover Picker Popover */}
          {coverPickerOpen && !isReadOnly && (
            <div
              ref={coverPickerRef}
              role="dialog"
              aria-label="Chọn ảnh bìa"
              className="absolute right-3 top-full z-40 mt-1.5 w-80 max-w-[calc(100vw-1.5rem)] rounded-xl border border-line bg-bg p-3 shadow-xl"
            >
              <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-line pb-2">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setCoverPickerTab('gallery')}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                      coverPickerTab === 'gallery'
                        ? 'bg-accent-soft text-accent'
                        : 'text-muted hover:bg-surface-hover hover:text-ink'
                    }`}
                  >
                    Bộ sưu tập
                  </button>
                  <button
                    type="button"
                    onClick={() => setCoverPickerTab('link')}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                      coverPickerTab === 'link'
                        ? 'bg-accent-soft text-accent'
                        : 'text-muted hover:bg-surface-hover hover:text-ink'
                    }`}
                  >
                    Liên kết
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setCoverPickerOpen(false);
                    queueMetaSave({ coverImage: null });
                  }}
                  className="text-xs text-muted hover:text-danger"
                >
                  Xóa ảnh bìa
                </button>
              </div>

              {coverPickerTab === 'gallery' ? (
                <div className="grid grid-cols-4 gap-2">
                  {COVER_GRADIENT_PRESETS.map((preset) => {
                    const selected = trimmedCoverImage === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        aria-label={preset.label}
                        title={preset.label}
                        onClick={() => {
                          queueMetaSave({ coverImage: preset.id });
                          setCoverPickerOpen(false);
                        }}
                        style={{ backgroundImage: preset.css }}
                        className={`h-11 w-full rounded-lg border transition-transform hover:scale-[1.03] ${
                          selected ? 'border-accent ring-2 ring-accent/40' : 'border-line'
                        }`}
                      />
                    );
                  })}
                </div>
              ) : (
                <form noValidate onSubmit={handleApplyCoverUrl} className="space-y-2">
                  <input
                    type="url"
                    aria-label="URL ảnh bìa"
                    value={coverUrlDraft}
                    onChange={(e) => {
                      setCoverUrlDraft(e.target.value);
                      if (coverUrlError) setCoverUrlError(null);
                    }}
                    placeholder="https://example.com/cover.jpg"
                    className="w-full rounded-lg border border-border-ui/60 bg-bg px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                  />
                  {coverUrlError && (
                    <div
                      role="alert"
                      className="rounded-md border border-danger/30 bg-danger-soft px-2.5 py-1.5 text-[11px] text-danger"
                    >
                      {coverUrlError}
                    </div>
                  )}
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover"
                    >
                      Áp dụng
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
      )}

      <div
        className={`${hasDesktopInlineRail ? splitOuterWidthClass : canvasWidthClass} ${
          coverImage ? 'pt-4' : 'pt-8'
        }`}
      >
        <div className={hasDesktopInlineRail ? splitMainColClass : 'w-full min-w-0'}>
        {templateSavedNotice && (
          <div className="mb-5 flex items-center justify-between gap-2 rounded-lg border border-success/30 bg-success-soft px-4 py-2.5 text-xs font-medium text-success">
            <span>{templateSavedNotice}</span>
            <button
              type="button"
              onClick={() => setTemplateSavedNotice(null)}
              aria-label="Đóng thông báo"
              className="rounded p-0.5 hover:bg-bg/60"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

      {/* Immutability Lock Banner */}
      {page.isLocked && (
        <div
          role="status"
          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/30 bg-warning-soft px-4 py-2.5 text-xs text-warning"
        >
          <div className="flex min-w-0 items-center gap-2 font-medium">
            <Lock className="h-4 w-4 shrink-0" />
            <span>Trang này đang được khóa chống chỉnh sửa nhầm (Immutability Lock).</span>
          </div>
          {canWriteRole && (
            <button
              type="button"
              onClick={() => lockMutation.mutate(false)}
              className="inline-flex min-h-[36px] sm:min-h-0 shrink-0 items-center font-semibold underline hover:no-underline"
            >
              Mở khóa ngay
            </button>
          )}
        </div>
      )}

      {/* Action Errors (lock, delete, duplicate, create child, task inline prop) */}
      {actionError && (
        <div
          role="alert"
          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger/30 bg-danger-soft px-4 py-2.5 text-xs text-danger"
        >
          <div className="flex min-w-0 items-center gap-2 font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            aria-label="Đóng cảnh báo"
            className="inline-flex h-9 w-9 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded hover:bg-bg/60"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Optimistic Concurrency 409 Conflict / Save Error Banner */}
      {(saveStatus === 'conflict' || saveStatus === 'error') && saveError && (
        <div
          role="alert"
          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger/30 bg-danger-soft px-4 py-2.5 text-xs text-danger"
        >
          <div className="flex min-w-0 items-center gap-2 font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{saveError}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {saveStatus === 'error' && (
              <button
                type="button"
                onClick={() => void flushSave()}
                className="inline-flex min-h-[36px] sm:min-h-0 shrink-0 items-center gap-1 rounded bg-danger px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Thử lưu lại</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleReloadLatest()}
              className={`inline-flex min-h-[36px] sm:min-h-0 shrink-0 items-center gap-1 rounded px-2.5 py-1 text-xs font-semibold ${
                saveStatus === 'conflict'
                  ? 'bg-danger text-white hover:opacity-90'
                  : 'border border-danger/40 bg-bg text-danger hover:bg-danger-soft'
              }`}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Tải bản mới nhất</span>
            </button>
          </div>
        </div>
      )}

      {/* Page Header: Interactive Icon, Hover Action Strip & Editable Title */}
      <div className="group/header mb-6">
        {/* Interactive Page Icon */}
        {pageIcon !== null && (
          <div className={`relative mb-2 inline-block ${coverImage ? '-mt-10 z-10' : ''}`}>
            {!isReadOnly ? (
              <button
                ref={iconPickerTriggerRef}
                type="button"
                aria-label="Đổi biểu tượng trang"
                aria-expanded={iconPickerOpen}
                onClick={() => setIconPickerOpen((open) => !open)}
                className={`inline-flex items-center justify-center rounded-xl border border-line bg-bg transition-colors hover:bg-surface-hover ${
                  coverImage ? 'h-14 w-14 shadow-sm' : 'h-11 w-11'
                }`}
              >
                {renderNodeIcon(
                  pageIcon,
                  'page',
                  emojiActive ? 'text-3xl leading-none' : 'h-5 w-5 text-muted'
                )}
              </button>
            ) : (
              <div
                className={`inline-flex items-center justify-center rounded-xl border border-line bg-surface text-muted ${
                  coverImage ? 'h-14 w-14 shadow-sm' : 'h-11 w-11'
                }`}
              >
                {renderNodeIcon(
                  pageIcon,
                  'page',
                  emojiActive ? 'text-3xl leading-none' : 'h-5 w-5 text-muted'
                )}
              </div>
            )}

            {!isReadOnly && (
              <EmojiIconPicker
                open={iconPickerOpen}
                value={pageIcon}
                triggerRef={iconPickerTriggerRef}
                onSelect={(emoji) => queueMetaSave({ icon: emoji })}
                onClose={() => setIconPickerOpen(false)}
              />
            )}
          </div>
        )}

        {/* When icon is removed, anchor EmojiIconPicker cleanly next to the hover strip */}
        {pageIcon === null && !isReadOnly && iconPickerOpen && (
          <div className="relative mb-2 inline-block">
            <EmojiIconPicker
              open={iconPickerOpen}
              value={pageIcon}
              onSelect={(emoji) => queueMetaSave({ icon: emoji })}
              onClose={() => setIconPickerOpen(false)}
            />
          </div>
        )}

        {/* Hover Action Strip above Title (touch-accessible on <640px, hover/focus on desktop) */}
        <div
          data-print-hide="true"
          className="mb-2 flex flex-wrap items-center gap-1 opacity-100 sm:opacity-0 transition-opacity sm:group-hover/header:opacity-100 sm:group-focus-within/header:opacity-100"
        >
          {!isReadOnly && (!pageIcon || pageIcon === 'file-text') && (
            <button
              type="button"
              onClick={() => setIconPickerOpen(true)}
              className="inline-flex min-h-[32px] sm:min-h-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <Smile className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Thêm biểu tượng</span>
            </button>
          )}
          {!isReadOnly && !coverImage && (
            <button
              type="button"
              onClick={() => queueMetaSave({ coverImage: DEFAULT_COVER_PRESET_ID })}
              className="inline-flex min-h-[32px] sm:min-h-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Thêm ảnh bìa</span>
            </button>
          )}
          {/* CRITICAL: Do NOT add aria-label="Bình luận" here — preserves get_by_label("Bình luận") uniqueness on CommentThread */}
          <button
            type="button"
            title="Chuyển tới thảo luận"
            onClick={handleScrollToComments}
            className="inline-flex min-h-[32px] sm:min-h-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink"
          >
            <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Bình luận</span>
          </button>
          {anchoredRoots.length > 0 && (!isDesktopInlineRail || !hasDesktopInlineRail) && (
            <button
              type="button"
              data-testid={
                isDesktopInlineRail
                  ? 'desktop-resolved-inline-trigger'
                  : 'mobile-inline-comments-trigger'
              }
              onClick={() => {
                if (openAnchoredCount === 0) {
                  setShowResolvedInline(true);
                }
                if (!isDesktopInlineRail) {
                  setMobileInlineOpen(true);
                }
              }}
              className="inline-flex min-h-[32px] sm:min-h-0 items-center gap-1 rounded-md border border-warning/40 bg-warning-soft px-2 py-1 text-xs font-medium text-warning transition-colors hover:opacity-90"
            >
              <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {openAnchoredCount > 0
                  ? `Nội tuyến (${openAnchoredCount})`
                  : `Nội tuyến đã giải quyết (${anchoredRoots.length})`}
              </span>
            </button>
          )}
        </div>

        <textarea
          key={page.id}
          ref={titleTextareaRef}
          rows={1}
          maxLength={200}
          aria-label="Tiêu đề trang"
          value={title}
          readOnly={isReadOnly}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              if (!isReadOnly) {
                blockEditorRef.current?.focusStart();
              }
              return;
            }
            if (
              e.key === 'ArrowDown' &&
              !e.shiftKey &&
              !e.altKey &&
              !e.ctrlKey &&
              !e.metaKey
            ) {
              const el = e.currentTarget;
              const atEnd =
                el.selectionStart === el.selectionEnd && el.selectionEnd === el.value.length;
              if (atEnd) {
                e.preventDefault();
                if (!isReadOnly) {
                  blockEditorRef.current?.focusStart();
                }
              }
            }
          }}
          onChange={(e) => {
            const nextTitle = e.target.value.replace(/[\r\n]+/g, ' ');
            setTitle(nextTitle);
            titleRef.current = nextTitle;
            dirtyTitleRef.current = true;
            scheduleAutoSave();
          }}
          placeholder="Tiêu đề trang..."
          className={`w-full min-w-0 resize-none overflow-hidden bg-transparent font-semibold leading-tight tracking-tight text-ink placeholder:text-[var(--color-placeholder)] focus:outline-none break-words ${
            smallText ? 'text-2xl' : 'text-3xl'
          }`}
        />
      </div>

      {/* Inline Task Properties List when this page backs a database item */}
      {databaseItem && (
        <PropertiesList
          key={databaseItem.id}
          values={{
            statusKey: databaseItem.statusKey,
            priorityKey: databaseItem.priorityKey,
            assigneeId: databaseItem.assigneeId ?? null,
            startDate: databaseItem.startDate ?? null,
            dueDate: databaseItem.dueDate ?? null,
            customValues: itemCustomMap
          }}
          statusOptions={statusOptions}
          priorityOptions={priorityOptions}
          members={members}
          properties={taskProperties}
          isReadOnly={isReadOnly}
          disabled={patchTaskPropMutation.isPending}
          customDrafts={customDrafts}
          onCustomDraftChange={(prop, rawValue) => {
            dirtyCustomKeysRef.current.add(prop.key);
            setCustomDrafts((prev) => ({ ...prev, [prop.key]: rawValue }));
          }}
          onCustomDraftDiscard={(propKey, normalizedValue) => {
            dirtyCustomKeysRef.current.delete(propKey);
            setCustomDrafts((prev) => ({ ...prev, [propKey]: normalizedValue }));
          }}
          onPatchCore={(patch) => patchTaskPropMutation.mutate(patch)}
          onCommitCustom={(prop, nextVal) => commitTaskCustomValue(prop, nextVal)}
          className="mb-6"
        />
      )}

      {/* Block Editor (TipTap) + Empty-Page Starter */}
      {(() => {
        const showEmptyPageStarter =
          !isReadOnly && !databaseItem && isEmptyBody && hostedDatabases.length === 0;
        const unembeddedHostedDatabases = hostedDatabases.filter(
          (db) => !embeddedDbIds.has(db.id.toLowerCase())
        );

        return (
          <>
            <div className={`mb-8 ${showEmptyPageStarter ? 'teamdesk-editor-has-starter' : ''}`}>
              <BlockEditor
                ref={blockEditorRef}
                documentId={page.id}
                reloadNonce={editorReloadNonce}
                hasUnsavedChanges={hasDirtyDraft}
                initialContent={page.contentJson}
                readOnly={isReadOnly}
                spaceId={page.spaceId}
                pageId={page.id}
                hostedDatabases={hostedDatabases}
                yjsConfig={blockEditorYjsConfig}
                onCreateInlineDatabase={!isReadOnly && !databaseItem ? handleCreateInlineDatabase : undefined}
                onCreateInlineComment={!isReadOnly ? handleStartInlineComment : undefined}
                activeCommentId={activeCommentAnchorId}
                resolvedCommentAnchorIds={resolvedAnchorIds}
                draftCommentRange={
                  pendingInlineComment
                    ? { from: pendingInlineComment.from, to: pendingInlineComment.to }
                    : null
                }
                onSelectComment={handleSelectEditorHighlight}
                onChange={(doc, meta) => {
                  pendingContentRef.current = doc;
                  const sanitized = sanitizeTipTapDoc(doc);
                  setBodyTextForCount(extractPlainTextFromTipTap(sanitized));
                  setIsEmptyBody(isTipTapDocEmpty(sanitized));
                  setEmbeddedDbIds(extractEmbeddedDatabaseIds(sanitized));
                  if (meta?.isRemote) {
                    return;
                  }
                  dirtyBodyRef.current = true;
                  scheduleAutoSave();
                }}
              />

              {showEmptyPageStarter && (
                <EmptyPageStarter
                  onOpenTemplateGallery={() => setTemplateGalleryOpen(true)}
                  onApplyQuickTemplate={handleApplyQuickTemplate}
                  onEmbedDatabase={() => void handleEmbedDatabaseFromStarter()}
                  onCreateSubpage={() => createChildMutation.mutate()}
                  creatingDatabase={creatingInlineDb}
                  creatingSubpage={createChildMutation.isPending}
                />
              )}
            </div>

            {/* Hosted Databases Section (deduplicated against inline linkedDatabase blocks) */}
            {unembeddedHostedDatabases.length > 0 && (
              <section aria-label="Bảng công việc liên kết" className="mb-8 border-t border-line pt-5">
                <h2 className="mb-3 text-xs font-medium text-muted tabular-nums">
                  Bảng công việc liên kết ({unembeddedHostedDatabases.length})
                </h2>
                <div className="space-y-4">
                  {unembeddedHostedDatabases.map((db) => (
                    <InlineDatabaseView
                      key={db.id}
                      databaseId={db.id}
                      fallbackDatabase={db}
                    />
                  ))}
                </div>
              </section>
            )}
          </>
        );
      })()}

      {/* Subpages Section (hidden on task backing pages unless legacy children exist) */}
      {(!databaseItem || children.length > 0) && (
        <section className="mb-8 border-t border-line pt-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xs font-medium text-muted tabular-nums">Trang con ({children.length})</h2>
            {canWriteRole && !databaseItem && (
              <button
                type="button"
                onClick={() => createChildMutation.mutate()}
                disabled={createChildMutation.isPending}
                className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1 rounded-md px-2 py-1.5 sm:py-1 text-xs font-medium text-accent transition-colors hover:bg-accent-soft"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Thêm trang con</span>
              </button>
            )}
          </div>
          {children.length > 0 && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {children.map((ch) => (
                <Link
                  key={ch.id}
                  to={`/pages/${ch.id}`}
                  className="flex min-w-0 items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm font-medium text-ink transition-colors hover:border-border-ui hover:text-accent"
                >
                  {renderNodeIcon(ch.icon, 'page', 'h-4 w-4 shrink-0 text-muted') ?? (
                    <FileText className="h-4 w-4 shrink-0 text-muted" />
                  )}
                  <span className="truncate">{ch.title}</span>
                </Link>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Threaded Comments & Activity Log Tabs (defaults to Comments so CommentThread stays immediately visible & aria-label="Bình luận" stays unique) */}
      <div ref={commentsContainerRef} className="border-t border-line pt-5">
        <div
          role="tablist"
          aria-label="Thảo luận và hoạt động"
          className="mb-1 flex flex-wrap items-center gap-1 border-b border-line pb-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={discussionTab === 'comments'}
            onClick={() => setDiscussionTab('comments')}
            className={`inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              discussionTab === 'comments'
                ? 'bg-accent-soft text-accent'
                : 'text-muted hover:bg-surface-hover hover:text-ink'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Bình luận</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={discussionTab === 'activity'}
            onClick={() => setDiscussionTab('activity')}
            className={`inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              discussionTab === 'activity'
                ? 'bg-accent-soft text-accent'
                : 'text-muted hover:bg-surface-hover hover:text-ink'
            }`}
          >
            <Activity className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Hoạt động</span>
          </button>
        </div>

        {discussionTab === 'comments' ? (
          <CommentThread
            key={page.id}
            pageId={page.id}
            activeAnchorId={activeCommentAnchorId}
            highlightedCommentId={highlightedCommentId}
            onSelectAnchor={handleSelectCommentAnchor}
            onDeleteCommentSuccess={handleDeleteCommentSuccess}
            hideTopBorder
          />
        ) : (
          <ActivityLogPanel
            key={page.id}
            mode="page"
            pageId={page.id}
            statusOptions={statusOptions}
            priorityOptions={priorityOptions}
            members={members}
            properties={taskProperties}
          />
        )}
      </div>

      <SaveAsTemplateModal
        open={saveTemplateOpen}
        kind={databaseItem ? 'task' : 'page'}
        defaultName={title || page.title}
        defaultTitle={title || page.title}
        markdown={tipTapDocToMarkdown(pendingContentRef.current ?? page.contentJson)}
        defaultStatusKey={databaseItem?.statusKey ?? null}
        defaultPriorityKey={databaseItem?.priorityKey ?? null}
        onClose={() => setSaveTemplateOpen(false)}
        onSaved={(tpl) => setTemplateSavedNotice(`Đã lưu mẫu "${tpl.name}" vào Kho mẫu Workspace.`)}
      />

      <TemplateGalleryModal
        open={templateGalleryOpen}
        initialKind="page"
        defaultSpaceId={page.spaceId}
        onClose={() => setTemplateGalleryOpen(false)}
      />

      <PageVersionHistoryDrawer
        open={versionHistoryOpen}
        pageId={page.id}
        currentTitle={title}
        currentContentJson={pendingContentRef.current ?? page.contentJson}
        canWriteRole={canWriteRole}
        isLocked={page.isLocked || yjsServerReadOnly}
        onClose={() => setVersionHistoryOpen(false)}
        onBeforeCreateSnapshot={handleBeforeCreateSnapshot}
        onBeforeRestore={handleBeforeRestore}
        onRestored={handleVersionRestored}
      />
        </div>

        {/* Single-mount Floating Inline Comments Rail (desktop >= 1024px) or Mobile Bottom Sheet (< 1024px) */}
        {(hasDesktopInlineRail || !isDesktopInlineRail) && (
          <InlineCommentMargin
            pageId={page.id}
            isDesktop={isDesktopInlineRail}
            mobileOpen={mobileInlineOpen}
            onCloseMobile={() => setMobileInlineOpen(false)}
            canWriteRole={canWriteRole}
            pendingDraft={pendingInlineComment}
            onCancelDraft={handleCancelInlineDraft}
            onSubmitDraft={handleSubmitInlineComment}
            isSubmittingDraft={isSubmittingInlineComment}
            draftError={inlineCommentDraftError}
            activeAnchorId={activeCommentAnchorId}
            onSelectAnchor={handleSelectCommentAnchor}
            anchoredRoots={anchoredRoots}
            childrenByParent={childrenByParent}
            onDeleteCommentSuccess={handleDeleteCommentSuccess}
            showResolved={showResolvedInline}
            onToggleShowResolved={() => setShowResolvedInline((v) => !v)}
          />
        )}
      </div>
    </div>
  );
}
