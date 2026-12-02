import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  LayoutTemplate,
  Loader2,
  Lock,
  Maximize2,
  MessageSquare,
  PanelRight,
  RefreshCw,
  Trash2,
  Unlock,
  X
} from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  tipTapDocToMarkdown,
  type CustomPropertyValue,
  type CustomValuesMap,
  type TipTapDoc,
  type UpdateDatabaseItemRequest,
  type UpdatePageRequest
} from '@teamdesk/shared';
import { useFocusTrap } from '../hooks/useFocusTrap';
import {
  ApiClientError,
  api,
  type DatabasePropertyDto,
  type MemberDto,
  type PageDetailDto,
  type SelectOptionDto
} from '../lib/api';
import {
  SIDE_PEEK_WIDTH_DEFAULT,
  SIDE_PEEK_WIDTH_MAX,
  SIDE_PEEK_WIDTH_MIN,
  clampSidePeekWidth,
  useWorkspaceStore,
  type PresenceUser,
  type SidePeekMode
} from '../store/useWorkspaceStore';
import { ActivityLogPanel } from './ActivityLogPanel';
import { getInitials } from './Badge';
import { BlockEditor } from './BlockEditor';
import { CommentThread } from './CommentThread';
import { PropertiesList } from './PropertiesList';
import { isSafeHttpUrl } from './PropertyPickers';
import { SaveAsTemplateModal } from './TemplateGalleryModal';

const EMPTY_PRESENCE: PresenceUser[] = [];
const EMPTY_PROPERTIES: DatabasePropertyDto[] = [];

interface SidePeekDrawerProps {
  databaseId: string;
  itemId: string;
  statusOptions: SelectOptionDto[];
  priorityOptions: SelectOptionDto[];
  members: MemberDto[];
  properties?: DatabasePropertyDto[];
  canWrite: boolean;
  onClose: () => void;
  orderedItemIds?: string[];
  prevItemId?: string | null;
  nextItemId?: string | null;
  onSelectItem?: (nextItemId: string) => void;
  onAddProperty?: () => void;
  externalModalOpen?: boolean;
}

type ItemPatchPayload = Omit<UpdateDatabaseItemRequest, 'rowVersion'>;

export function extractCustomValuesMap(
  raw: unknown,
  properties: DatabasePropertyDto[] = []
): CustomValuesMap {
  if (!raw) return {};
  if (Array.isArray(raw)) {
    const byId = new Map(properties.map((p) => [p.id, p]));
    const mapped: CustomValuesMap = {};
    for (const row of raw) {
      if (!row || typeof row !== 'object') continue;
      const r = row as Record<string, unknown>;
      const prop = typeof r.propertyId === 'string' ? byId.get(r.propertyId) : undefined;
      if (!prop) continue;
      const val = r.valueText ?? r.valueNumber ?? r.valueBoolean ?? r.valueDate ?? r.valueJson ?? null;
      mapped[prop.key] = val as CustomPropertyValue;
    }
    return mapped;
  }
  if (typeof raw === 'object') {
    return { ...(raw as CustomValuesMap) };
  }
  return {};
}

export function SidePeekDrawer({
  databaseId,
  itemId,
  statusOptions,
  priorityOptions,
  members,
  properties = EMPTY_PROPERTIES,
  canWrite,
  onClose,
  orderedItemIds,
  prevItemId,
  nextItemId,
  onSelectItem,
  onAddProperty,
  externalModalOpen = false
}: SidePeekDrawerProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const highlightedCommentId = searchParams.get('comment');

  const [title, setTitle] = useState('');
  const [itemRowVersion, setItemRowVersion] = useState(1);
  const [pageRowVersion, setPageRowVersion] = useState(1);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isConflict, setIsConflict] = useState(false);
  const [editorReloadEpoch, setEditorReloadEpoch] = useState(0);
  const [hasDirtyBody, setHasDirtyBody] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [confirmDeleteTask, setConfirmDeleteTask] = useState(false);
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false);
  const [templateSavedNotice, setTemplateSavedNotice] = useState<string | null>(null);
  const [openingFullPage, setOpeningFullPage] = useState(false);
  const [isSwitchingItem, setIsSwitchingItem] = useState(false);
  const [propertyPopoverOpen, setPropertyPopoverOpen] = useState(false);
  const [customDrafts, setCustomDrafts] = useState<Record<string, string>>({});
  const [activeFooterTab, setActiveFooterTab] = useState<'comments' | 'activity'>('comments');

  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(max-width: 767px)').matches;
    }
    return false;
  });
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280
  );

  const setSidePeekPageId = useWorkspaceStore((s) => s.setSidePeekPageId);
  const sidePeekMode = useWorkspaceStore((s) => s.sidePeekMode);
  const sidePeekWidth = useWorkspaceStore((s) => s.sidePeekWidth);
  const setSidePeekMode = useWorkspaceStore((s) => s.setSidePeekMode);
  const setSidePeekWidth = useWorkspaceStore((s) => s.setSidePeekWidth);
  const effectivePeekMode: SidePeekMode = isMobile ? 'side' : sidePeekMode;

  const drawerPanelRef = useRef<HTMLDivElement | null>(null);
  const confirmDeleteRef = useRef<HTMLDivElement | null>(null);
  const lastFailedDirectPatchRef = useRef<ItemPatchPayload | null>(null);
  const isSwitchingItemRef = useRef(false);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  const mountedRef = useRef(true);
  const activeDatabaseIdRef = useRef(databaseId);
  activeDatabaseIdRef.current = databaseId;
  const activeItemIdRef = useRef(itemId);
  activeItemIdRef.current = itemId;
  const titleTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const isOpeningFullPageRef = useRef(false);
  const itemPageIdRef = useRef<string | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const pageRowVersionRef = useRef(pageRowVersion);
  pageRowVersionRef.current = pageRowVersion;
  const itemRowVersionRef = useRef(itemRowVersion);
  itemRowVersionRef.current = itemRowVersion;
  const itemRowVersionMapRef = useRef<Map<string, number>>(new Map());
  const pageRowVersionMapRef = useRef<Map<string, number>>(new Map());

  const bodyTimerRef = useRef<number | null>(null);
  const titleTimerRef = useRef<number | null>(null);
  const loadedItemIdRef = useRef<string | null>(null);
  const lastSyncedPageVersionRef = useRef<number>(1);
  const pendingTitleRef = useRef<string | null>(null);
  const pendingBodyRef = useRef<{ pageId: string; doc: TipTapDoc } | null>(null);
  const dirtyCustomKeysRef = useRef<Set<string>>(new Set());
  const pendingCustomValuesRef = useRef<CustomValuesMap>({});
  const hasDirtyBodyRef = useRef(false);
  const isSavingBodyRef = useRef(false);
  const bodyEditEpochRef = useRef(0);
  const titleEditEpochRef = useRef(0);
  const customKeyEditEpochRef = useRef<Map<string, number>>(new Map());
  const isConflictRef = useRef(false);
  isConflictRef.current = isConflict;
  const isDeletingRef = useRef(false);
  const isReadOnlyByItemRef = useRef<Map<string, boolean>>(new Map());

  const patchQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const inFlightTitlePromiseRef = useRef<Promise<unknown> | null>(null);
  const inFlightTitlePromiseByItemRef = useRef<Map<string, Promise<unknown>>>(new Map());
  const inFlightItemPatchCountRef = useRef(0);
  const bodySaveQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const pendingSavePromisesRef = useRef<Set<Promise<boolean>>>(new Set());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleResize = () => {
      setViewportWidth(window.innerWidth);
      if (typeof window.matchMedia === 'function') {
        setIsMobile(window.matchMedia('(max-width: 767px)').matches);
      }
    };
    window.addEventListener('resize', handleResize);
    let mql: MediaQueryList | null = null;
    const handleMediaChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    if (typeof window.matchMedia === 'function') {
      mql = window.matchMedia('(max-width: 767px)');
      setIsMobile(mql.matches);
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', handleMediaChange);
      }
    }
    return () => {
      window.removeEventListener('resize', handleResize);
      if (mql && typeof mql.removeEventListener === 'function') {
        mql.removeEventListener('change', handleMediaChange);
      }
    };
  }, []);

  useEffect(() => {
    if (effectivePeekMode !== 'side' || isMobile) {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
    }
  }, [effectivePeekMode, isMobile]);

  useEffect(() => {
    resizeCleanupRef.current?.();
    resizeCleanupRef.current = null;
    isDeletingRef.current = false;
    setIsDeleting(false);
    setConfirmDeleteTask(false);
    setSaveTemplateOpen(false);
    setTemplateSavedNotice(null);
    setPropertyPopoverOpen(false);
    setActiveFooterTab('comments');
    lastFailedDirectPatchRef.current = null;
    isConflictRef.current = false;
    setIsConflict(false);
    setErrorMsg(null);
    setSaveState('idle');
    inFlightTitlePromiseRef.current = null;
    inFlightItemPatchCountRef.current = 0;
    isSavingBodyRef.current = false;
    patchQueueRef.current = Promise.resolve();
    bodySaveQueueRef.current = Promise.resolve();
    pendingSavePromisesRef.current.clear();
  }, [databaseId, itemId]);

  const itemQuery = useQuery({
    queryKey: ['database-item', databaseId, itemId],
    queryFn: () => api.getDatabaseItem(databaseId, itemId),
    enabled: Boolean(databaseId && itemId) && !isDeleting
  });

  const item = itemQuery.data?.item;
  itemPageIdRef.current = item?.pageId ?? null;
  const isReadOnly = !canWrite || Boolean(item?.isLocked);
  if (item) {
    isReadOnlyByItemRef.current.set(item.id, isReadOnly);
  }

  const presenceUsers = useWorkspaceStore((s) =>
    item?.pageId ? (s.presenceByRoom[`page:${item.pageId}`] ?? EMPTY_PRESENCE) : EMPTY_PRESENCE
  );

  useEffect(() => {
    setSidePeekPageId(item?.pageId ?? null);
    return () => {
      setSidePeekPageId(null);
    };
  }, [item?.pageId, setSidePeekPageId]);

  useFocusTrap(drawerPanelRef, {
    isOpen: (effectivePeekMode === 'center' || isMobile) && !externalModalOpen,
    autoFocus: false,
    ignoreEscapeWhen: () =>
      externalModalOpen ||
      confirmDeleteTask ||
      saveTemplateOpen ||
      propertyPopoverOpen ||
      useWorkspaceStore.getState().commandPaletteOpen
  });

  useFocusTrap(confirmDeleteRef, {
    isOpen: confirmDeleteTask,
    onEscape: () => setConfirmDeleteTask(false),
    ignoreEscapeWhen: () => useWorkspaceStore.getState().commandPaletteOpen,
    captureEscape: true
  });

  useLayoutEffect(() => {
    const el = titleTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [title, item?.id]);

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

  const customProps = useMemo(() => properties.filter((p) => !p.isSystem), [properties]);
  const itemCustomMap = useMemo(
    () => extractCustomValuesMap(item?.customValues, properties),
    [item?.customValues, properties]
  );

  useEffect(() => {
    if (!item) return;
    const isNewItem = loadedItemIdRef.current !== item.id;
    if (isNewItem) {
      loadedItemIdRef.current = item.id;
      setTitle(item.title);
      setSaveState('idle');
      setErrorMsg(null);
      setIsConflict(false);
      isConflictRef.current = false;
      setEditorReloadEpoch(0);
      setHasDirtyBody(false);
      hasDirtyBodyRef.current = false;
      pendingTitleRef.current = null;
      pendingBodyRef.current = null;
      bodyEditEpochRef.current += 1;
      titleEditEpochRef.current += 1;
      customKeyEditEpochRef.current.clear();
      dirtyCustomKeysRef.current.clear();
      pendingCustomValuesRef.current = {};
      itemRowVersionRef.current = item.rowVersion;
      itemRowVersionMapRef.current.set(item.id, item.rowVersion);
      setItemRowVersion(item.rowVersion);
      pageRowVersionRef.current = item.pageRowVersion;
      pageRowVersionMapRef.current.set(item.pageId, item.pageRowVersion);
      setPageRowVersion(item.pageRowVersion);
      lastSyncedPageVersionRef.current = item.pageRowVersion;

      const initialDrafts: Record<string, string> = {};
      for (const prop of customProps) {
        if (prop.type === 'text' || prop.type === 'number' || prop.type === 'url') {
          const val = itemCustomMap[prop.key];
          initialDrafts[prop.key] = val === null || val === undefined ? '' : String(val);
        }
      }
      setCustomDrafts(initialDrafts);
      return;
    } else {
      const isDirtyOrConflicted =
        pendingTitleRef.current !== null ||
        titleTimerRef.current !== null ||
        inFlightTitlePromiseRef.current !== null ||
        inFlightItemPatchCountRef.current > 0 ||
        hasDirtyBodyRef.current ||
        isSavingBodyRef.current ||
        dirtyCustomKeysRef.current.size > 0 ||
        isConflictRef.current;

      if (!isDirtyOrConflicted) {
        setTitle(item.title);
        const nextItemVersion = Math.max(itemRowVersionRef.current, item.rowVersion);
        itemRowVersionRef.current = nextItemVersion;
        itemRowVersionMapRef.current.set(item.id, nextItemVersion);
        setItemRowVersion(nextItemVersion);

        const nextPageVersion = Math.max(pageRowVersionRef.current, item.pageRowVersion);
        pageRowVersionRef.current = nextPageVersion;
        pageRowVersionMapRef.current.set(item.pageId, nextPageVersion);
        setPageRowVersion(nextPageVersion);

        if (
          item.pageRowVersion > lastSyncedPageVersionRef.current &&
          bodyTimerRef.current === null &&
          !isSavingBodyRef.current
        ) {
          lastSyncedPageVersionRef.current = item.pageRowVersion;
        }
      }
    }

    setCustomDrafts((prev) => {
      const nextDrafts: Record<string, string> = {};
      for (const prop of customProps) {
        if (prop.type === 'text' || prop.type === 'number' || prop.type === 'url') {
          if (dirtyCustomKeysRef.current.has(prop.key)) {
            nextDrafts[prop.key] = prev[prop.key] ?? '';
          } else {
            const val = itemCustomMap[prop.key];
            nextDrafts[prop.key] = val === null || val === undefined ? '' : String(val);
          }
        }
      }
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(nextDrafts);
      if (
        prevKeys.length === nextKeys.length &&
        nextKeys.every((k) => prev[k] === nextDrafts[k])
      ) {
        return prev;
      }
      return nextDrafts;
    });
  }, [item, customProps, itemCustomMap]);

  const enqueueItemPatch = useCallback(
    (patch: ItemPatchPayload, options?: { keepalive?: boolean }) => {
      const targetDatabaseId = databaseId;
      const targetItemId = itemId;
      const capturedTitleEpoch = titleEditEpochRef.current;
      const capturedCustomEpochs = new Map<string, number>();
      if (patch.customValues) {
        for (const key of Object.keys(patch.customValues)) {
          capturedCustomEpochs.set(key, customKeyEditEpochRef.current.get(key) ?? 0);
        }
      }
      const isStillActiveItem = () =>
        activeDatabaseIdRef.current === targetDatabaseId && activeItemIdRef.current === targetItemId;

      inFlightItemPatchCountRef.current += 1;
      const run = async () => {
        let res: Awaited<ReturnType<typeof api.updateDatabaseItem>>;
        try {
          if (mountedRef.current && isStillActiveItem()) {
            setSaveState('saving');
            setErrorMsg(null);
            setIsConflict(false);
            isConflictRef.current = false;
          }
          const rowVersionToSend =
            itemRowVersionMapRef.current.get(targetItemId) ?? itemRowVersionRef.current;
          const reqBody: UpdateDatabaseItemRequest = {
            ...patch,
            rowVersion: rowVersionToSend
          };
          res = options?.keepalive
            ? await api.updateDatabaseItem(targetDatabaseId, targetItemId, reqBody, { keepalive: true })
            : await api.updateDatabaseItem(targetDatabaseId, targetItemId, reqBody);
          itemRowVersionMapRef.current.set(targetItemId, res.item.rowVersion);
          if (res.item.pageId && typeof res.item.pageRowVersion === 'number') {
            const prevMapVer = pageRowVersionMapRef.current.get(res.item.pageId) ?? 0;
            pageRowVersionMapRef.current.set(
              res.item.pageId,
              Math.max(prevMapVer, res.item.pageRowVersion)
            );
          }

          if (isStillActiveItem()) {
            lastFailedDirectPatchRef.current = null;
            itemRowVersionRef.current = res.item.rowVersion;
            if (patch.customValues) {
              for (const key of Object.keys(patch.customValues)) {
                if (!(key in pendingCustomValuesRef.current)) {
                  dirtyCustomKeysRef.current.delete(key);
                }
              }
            }
            if (patch.title !== undefined) {
              const nextPageVer = Math.max(
                pageRowVersionRef.current + 1,
                res.item.pageRowVersion ?? 0
              );
              pageRowVersionRef.current = nextPageVer;
              if (res.item.pageId) {
                pageRowVersionMapRef.current.set(
                  res.item.pageId,
                  Math.max(pageRowVersionMapRef.current.get(res.item.pageId) ?? 0, nextPageVer)
                );
              }
              lastSyncedPageVersionRef.current = Math.max(
                lastSyncedPageVersionRef.current,
                nextPageVer
              );
            } else if (
              !hasDirtyBodyRef.current &&
              !isSavingBodyRef.current &&
              typeof res.item.pageRowVersion === 'number'
            ) {
              const nextPageVer = Math.max(pageRowVersionRef.current, res.item.pageRowVersion);
              pageRowVersionRef.current = nextPageVer;
              lastSyncedPageVersionRef.current = Math.max(
                lastSyncedPageVersionRef.current,
                nextPageVer
              );
            }
          }
        } catch (err) {
          const conflict = err instanceof ApiClientError && err.status === 409;
          if (conflict && isStillActiveItem() && patch.customValues) {
            for (const key of Object.keys(patch.customValues)) {
              dirtyCustomKeysRef.current.add(key);
            }
          }
          if (!conflict && isStillActiveItem()) {
            if (
              patch.title !== undefined &&
              titleEditEpochRef.current === capturedTitleEpoch &&
              pendingTitleRef.current === null
            ) {
              pendingTitleRef.current = patch.title;
            }
            if (patch.customValues) {
              for (const [key, val] of Object.entries(patch.customValues)) {
                const currentEpoch = customKeyEditEpochRef.current.get(key) ?? 0;
                const capturedEpoch = capturedCustomEpochs.get(key) ?? 0;
                if (currentEpoch === capturedEpoch && !(key in pendingCustomValuesRef.current)) {
                  pendingCustomValuesRef.current[key] = val;
                  dirtyCustomKeysRef.current.add(key);
                }
              }
            }
            const directFields: ItemPatchPayload = {};
            if (patch.statusKey !== undefined) directFields.statusKey = patch.statusKey;
            if (patch.priorityKey !== undefined) directFields.priorityKey = patch.priorityKey;
            if (patch.assigneeId !== undefined) directFields.assigneeId = patch.assigneeId;
            if (patch.startDate !== undefined) directFields.startDate = patch.startDate;
            if (patch.dueDate !== undefined) directFields.dueDate = patch.dueDate;
            if (Object.keys(directFields).length > 0) {
              lastFailedDirectPatchRef.current = {
                ...(lastFailedDirectPatchRef.current ?? {}),
                ...directFields
              };
            }
          }
          if (err && typeof err === 'object') {
            (err as { __targetItemId?: string }).__targetItemId = targetItemId;
          }
          throw err;
        } finally {
          if (isStillActiveItem()) {
            inFlightItemPatchCountRef.current = Math.max(0, inFlightItemPatchCountRef.current - 1);
          }
        }
        if (mountedRef.current && isStillActiveItem()) {
          setItemRowVersion(res.item.rowVersion);
          setPageRowVersion(pageRowVersionRef.current);
          const hasPendingDebouncedEdits =
            titleTimerRef.current !== null ||
            pendingTitleRef.current !== null ||
            Object.keys(pendingCustomValuesRef.current).length > 0 ||
            inFlightItemPatchCountRef.current > 0 ||
            bodyTimerRef.current !== null ||
            pendingBodyRef.current !== null ||
            hasDirtyBodyRef.current ||
            isSavingBodyRef.current;
          setSaveState(hasPendingDebouncedEdits ? 'idle' : 'saved');
        }
        void queryClient.invalidateQueries({ queryKey: ['database', targetDatabaseId] });
        void queryClient.invalidateQueries({ queryKey: ['database-item', targetDatabaseId, targetItemId] });
        void queryClient.invalidateQueries({ queryKey: ['activity'] });
        const targetPageId = res.item.pageId ?? (isStillActiveItem() ? itemPageIdRef.current : null);
        if (targetPageId) {
          void queryClient.invalidateQueries({ queryKey: ['page', targetPageId] });
        }
        if (patch.title !== undefined) {
          void queryClient.invalidateQueries({ queryKey: ['search'] });
        }
        return res;
      };

      const queued = patchQueueRef.current.then(run, run);
      patchQueueRef.current = queued.catch(() => undefined);
      const tracked = queued.then(
        () => true,
        () => false
      );
      pendingSavePromisesRef.current.add(tracked);
      void tracked.finally(() => {
        pendingSavePromisesRef.current.delete(tracked);
      });
      if (patch.title !== undefined) {
        inFlightTitlePromiseRef.current = queued;
        inFlightTitlePromiseByItemRef.current.set(targetItemId, queued);
        void queued
          .finally(() => {
            if (inFlightTitlePromiseRef.current === queued) {
              inFlightTitlePromiseRef.current = null;
            }
            if (inFlightTitlePromiseByItemRef.current.get(targetItemId) === queued) {
              inFlightTitlePromiseByItemRef.current.delete(targetItemId);
            }
          })
          .catch(() => undefined);
      }
      return queued;
    },
    [databaseId, itemId, queryClient]
  );

  const triggerItemPatch = useCallback(
    (patch: ItemPatchPayload) => {
      const queued = enqueueItemPatch(patch);
      void queued.catch((err) => {
        const errTargetItemId = (err as { __targetItemId?: string })?.__targetItemId;
        if (!mountedRef.current || (errTargetItemId && activeItemIdRef.current !== errTargetItemId)) {
          return;
        }
        const conflict = err instanceof ApiClientError && err.status === 409;
        isConflictRef.current = conflict;
        setSaveState('error');
        setIsConflict(conflict);
        setErrorMsg(err instanceof ApiClientError ? err.message : 'Cập nhật thuộc tính thất bại.');
      });
      return queued;
    },
    [enqueueItemPatch]
  );

  const saveBody = useCallback(
    (pageId: string, doc: TipTapDoc, keepalive = false): Promise<boolean> => {
      const targetDatabaseId = databaseId;
      const targetItemId = itemId;
      const snapshotEpoch = bodyEditEpochRef.current;
      const isStillSamePage = () =>
        activeDatabaseIdRef.current === targetDatabaseId &&
        activeItemIdRef.current === targetItemId &&
        itemPageIdRef.current === pageId;
      const titlePromiseAtSchedule =
        inFlightTitlePromiseByItemRef.current.get(targetItemId) ??
        (isStillSamePage() ? inFlightTitlePromiseRef.current : null);

      const run = async (): Promise<boolean> => {
        const pendingTitlePromise =
          inFlightTitlePromiseByItemRef.current.get(targetItemId) ?? titlePromiseAtSchedule;
        if (pendingTitlePromise) {
          try {
            await pendingTitlePromise;
          } catch {
            // Continue with latest pageRowVersionMapRef/pageRowVersionRef even if title patch errored
          }
        }
        if (isStillSamePage()) {
          isSavingBodyRef.current = true;
          if (mountedRef.current) {
            setSaveState('saving');
            setErrorMsg(null);
            setIsConflict(false);
            isConflictRef.current = false;
          }
        }
        try {
          const rowVersionToSend =
            pageRowVersionMapRef.current.get(pageId) ?? pageRowVersionRef.current;
          const res = await api.updatePage(
            pageId,
            {
              contentJson: doc as unknown as UpdatePageRequest['contentJson'],
              rowVersion: rowVersionToSend
            },
            keepalive ? { keepalive: true } : undefined
          );
          const nextPageVer = Math.max(
            pageRowVersionMapRef.current.get(pageId) ?? 0,
            res.page.rowVersion
          );
          pageRowVersionMapRef.current.set(pageId, nextPageVer);
          if (isStillSamePage()) {
            pageRowVersionRef.current = Math.max(pageRowVersionRef.current, nextPageVer);
            lastSyncedPageVersionRef.current = Math.max(
              lastSyncedPageVersionRef.current,
              pageRowVersionRef.current
            );
            if (bodyEditEpochRef.current === snapshotEpoch) {
              hasDirtyBodyRef.current = false;
              if (mountedRef.current) setHasDirtyBody(false);
            }
            if (mountedRef.current) {
              setPageRowVersion(pageRowVersionRef.current);
              const hasPendingDebouncedEdits =
                titleTimerRef.current !== null ||
                pendingTitleRef.current !== null ||
                Object.keys(pendingCustomValuesRef.current).length > 0 ||
                inFlightItemPatchCountRef.current > 0 ||
                bodyTimerRef.current !== null ||
                pendingBodyRef.current !== null ||
                hasDirtyBodyRef.current;
              setSaveState(hasPendingDebouncedEdits ? 'idle' : 'saved');
            }
          }
          queryClient.setQueryData<PageDetailDto>(['page', pageId], (old) =>
            old ? { ...old, page: res.page } : old
          );
          void queryClient.invalidateQueries({ queryKey: ['database', targetDatabaseId] });
          void queryClient.invalidateQueries({ queryKey: ['database-item', targetDatabaseId, targetItemId] });
          void queryClient.invalidateQueries({ queryKey: ['page', pageId] });
          void queryClient.invalidateQueries({ queryKey: ['activity'] });
          return true;
        } catch (err) {
          const conflict = err instanceof ApiClientError && err.status === 409;
          if (
            !conflict &&
            bodyEditEpochRef.current === snapshotEpoch &&
            pendingBodyRef.current === null &&
            isStillSamePage()
          ) {
            pendingBodyRef.current = { pageId, doc };
          }
          if (mountedRef.current && isStillSamePage()) {
            isConflictRef.current = conflict;
            setSaveState('error');
            setIsConflict(conflict);
            setErrorMsg(err instanceof ApiClientError ? err.message : 'Lưu nội dung đặc tả thất bại.');
          }
          return false;
        } finally {
          if (isStillSamePage()) {
            isSavingBodyRef.current = false;
          }
        }
      };

      const next = bodySaveQueueRef.current.then(run, run);
      bodySaveQueueRef.current = next.catch(() => undefined);
      pendingSavePromisesRef.current.add(next);
      void next.finally(() => {
        pendingSavePromisesRef.current.delete(next);
      });
      return next;
    },
    [databaseId, itemId, queryClient]
  );

  const flushSaves = useCallback(
    async (keepalive = false): Promise<boolean> => {
      if (titleTimerRef.current !== null) {
        window.clearTimeout(titleTimerRef.current);
        titleTimerRef.current = null;
      }
      if (bodyTimerRef.current !== null) {
        window.clearTimeout(bodyTimerRef.current);
        bodyTimerRef.current = null;
      }
      const targetItemId = itemId;
      const isTargetReadOnly = !canWrite || (isReadOnlyByItemRef.current.get(targetItemId) ?? false);
      if (isTargetReadOnly || isDeletingRef.current) {
        pendingTitleRef.current = null;
        pendingBodyRef.current = null;
        dirtyCustomKeysRef.current.clear();
        pendingCustomValuesRef.current = {};
        return true;
      }
      if (isConflictRef.current) {
        return false;
      }

      const inFlightBefore = [...pendingSavePromisesRef.current];

      const capturedTitleEpoch = titleEditEpochRef.current;
      const capturedBodyEpoch = bodyEditEpochRef.current;
      const nextTitle = pendingTitleRef.current;
      pendingTitleRef.current = null;
      const pendingCustomEntries = Object.entries(pendingCustomValuesRef.current);
      const nextCustomValues =
        pendingCustomEntries.length > 0 ? { ...pendingCustomValuesRef.current } : null;
      const capturedCustomEpochs = new Map<string, number>();
      for (const [key] of pendingCustomEntries) {
        capturedCustomEpochs.set(key, customKeyEditEpochRef.current.get(key) ?? 0);
      }
      pendingCustomValuesRef.current = {};
      if (inFlightItemPatchCountRef.current === 0 && !nextCustomValues) {
        dirtyCustomKeysRef.current.clear();
      }

      const itemPatch: ItemPatchPayload = {};
      if (nextTitle && nextTitle.trim()) {
        itemPatch.title = nextTitle.trim();
      }
      if (nextCustomValues) {
        itemPatch.customValues = nextCustomValues;
      }
      let itemFlushPromise: Promise<boolean> | null = null;
      if (itemPatch.title !== undefined || itemPatch.customValues !== undefined) {
        itemFlushPromise = enqueueItemPatch(itemPatch, { keepalive }).then(
          () => true,
          (err) => {
            const conflict = err instanceof ApiClientError && err.status === 409;
            if (activeItemIdRef.current === targetItemId) {
              if (!conflict) {
                if (
                  nextTitle !== null &&
                  titleEditEpochRef.current === capturedTitleEpoch &&
                  pendingTitleRef.current === null
                ) {
                  pendingTitleRef.current = nextTitle;
                }
                if (nextCustomValues) {
                  for (const [key, val] of Object.entries(nextCustomValues)) {
                    const curEpoch = customKeyEditEpochRef.current.get(key) ?? 0;
                    const capEpoch = capturedCustomEpochs.get(key) ?? 0;
                    if (curEpoch === capEpoch && !(key in pendingCustomValuesRef.current)) {
                      pendingCustomValuesRef.current[key] = val;
                      dirtyCustomKeysRef.current.add(key);
                    }
                  }
                }
              }
              if (mountedRef.current) {
                isConflictRef.current = conflict;
                setSaveState('error');
                setIsConflict(conflict);
                setErrorMsg(err instanceof ApiClientError ? err.message : 'Cập nhật thuộc tính thất bại.');
              }
            }
            return false;
          }
        );
      }

      const nextBody = pendingBodyRef.current;
      pendingBodyRef.current = null;
      let bodyFlushPromise: Promise<boolean> | null = null;
      if (nextBody) {
        bodyFlushPromise = saveBody(nextBody.pageId, nextBody.doc, keepalive).then((ok) => {
          if (
            !ok &&
            !isConflictRef.current &&
            bodyEditEpochRef.current === capturedBodyEpoch &&
            activeItemIdRef.current === targetItemId &&
            pendingBodyRef.current === null
          ) {
            pendingBodyRef.current = nextBody;
          }
          return ok;
        });
      }

      const trackedPromises = [
        ...inFlightBefore,
        ...(itemFlushPromise ? [itemFlushPromise] : []),
        ...(bodyFlushPromise ? [bodyFlushPromise] : [])
      ];
      const results = await Promise.all(trackedPromises);
      await Promise.all([patchQueueRef.current, bodySaveQueueRef.current]);
      return !isConflictRef.current && results.every(Boolean);
    },
    [canWrite, enqueueItemPatch, itemId, saveBody]
  );

  const handleClose = useCallback(() => {
    void flushSaves(true);
    onCloseRef.current();
  }, [flushSaves]);

  const handleRetrySave = useCallback(async () => {
    const isCurrentReadOnly = !canWrite || (isReadOnlyByItemRef.current.get(itemId) ?? false);
    if (isCurrentReadOnly || isDeletingRef.current || isConflictRef.current) return;
    const directPatch = lastFailedDirectPatchRef.current;
    lastFailedDirectPatchRef.current = null;
    if (directPatch) {
      try {
        await enqueueItemPatch(directPatch);
      } catch (err) {
        const conflict = err instanceof ApiClientError && err.status === 409;
        if (!conflict) {
          lastFailedDirectPatchRef.current = directPatch;
        }
        if (mountedRef.current) {
          isConflictRef.current = conflict;
          setSaveState('error');
          setIsConflict(conflict);
          setErrorMsg(err instanceof ApiClientError ? err.message : 'Cập nhật thuộc tính thất bại.');
        }
        return;
      }
    }
    await flushSaves(false);
  }, [canWrite, enqueueItemPatch, flushSaves, itemId]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !externalModalOpen &&
        !confirmDeleteTask &&
        !saveTemplateOpen &&
        !propertyPopoverOpen &&
        !useWorkspaceStore.getState().commandPaletteOpen
      ) {
        handleClose();
      }
    }
    function onBeforeUnload(e: BeforeUnloadEvent) {
      const hasUnsaved =
        pendingTitleRef.current !== null ||
        titleTimerRef.current !== null ||
        inFlightTitlePromiseRef.current !== null ||
        inFlightItemPatchCountRef.current > 0 ||
        hasDirtyBodyRef.current ||
        pendingBodyRef.current !== null ||
        bodyTimerRef.current !== null ||
        isSavingBodyRef.current ||
        dirtyCustomKeysRef.current.size > 0 ||
        Object.keys(pendingCustomValuesRef.current).length > 0 ||
        lastFailedDirectPatchRef.current !== null;
      void flushSaves(true);
      const isCurrentReadOnly = !canWrite || (isReadOnlyByItemRef.current.get(itemId) ?? false);
      if (hasUnsaved && !isCurrentReadOnly && !isDeletingRef.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    }
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [canWrite, handleClose, flushSaves, itemId, externalModalOpen, confirmDeleteTask, saveTemplateOpen, propertyPopoverOpen]);

  useEffect(() => {
    return () => {
      void flushSaves(true);
    };
  }, [flushSaves]);

  const handleReloadLatest = useCallback(async () => {
    if (titleTimerRef.current !== null) {
      window.clearTimeout(titleTimerRef.current);
      titleTimerRef.current = null;
    }
    if (bodyTimerRef.current !== null) {
      window.clearTimeout(bodyTimerRef.current);
      bodyTimerRef.current = null;
    }
    pendingTitleRef.current = null;
    pendingBodyRef.current = null;
    lastFailedDirectPatchRef.current = null;
    bodyEditEpochRef.current += 1;
    titleEditEpochRef.current += 1;
    customKeyEditEpochRef.current.clear();
    dirtyCustomKeysRef.current.clear();
    pendingCustomValuesRef.current = {};
    hasDirtyBodyRef.current = false;
    setHasDirtyBody(false);
    setIsConflict(false);
    isConflictRef.current = false;
    setErrorMsg(null);
    setSaveState('idle');

    const res = await itemQuery.refetch();
    const fresh = res.data?.item;
    if (fresh) {
      setTitle(fresh.title);
      itemRowVersionRef.current = fresh.rowVersion;
      itemRowVersionMapRef.current.set(fresh.id, fresh.rowVersion);
      setItemRowVersion(fresh.rowVersion);
      pageRowVersionRef.current = fresh.pageRowVersion;
      pageRowVersionMapRef.current.set(fresh.pageId, fresh.pageRowVersion);
      setPageRowVersion(fresh.pageRowVersion);
      lastSyncedPageVersionRef.current = fresh.pageRowVersion;
      setEditorReloadEpoch((n) => n + 1);
    }
  }, [itemQuery]);

  const lockMutation = useMutation({
    mutationFn: ({ pageId, isLocked }: { pageId: string; isLocked: boolean }) =>
      api.lockPage(pageId, { isLocked }),
    onSuccess: () => {
      setErrorMsg(null);
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
      void queryClient.invalidateQueries({ queryKey: ['database-item', databaseId, itemId] });
      void queryClient.invalidateQueries({ queryKey: ['activity'] });
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Không thể thay đổi trạng thái khóa.');
    }
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.deleteDatabaseItem(databaseId, itemId),
    onMutate: async () => {
      setErrorMsg(null);
      setConfirmDeleteTask(false);
      lastFailedDirectPatchRef.current = null;
      isDeletingRef.current = true;
      setIsDeleting(true);
      pendingTitleRef.current = null;
      pendingBodyRef.current = null;
      bodyEditEpochRef.current += 1;
      titleEditEpochRef.current += 1;
      customKeyEditEpochRef.current.clear();
      dirtyCustomKeysRef.current.clear();
      pendingCustomValuesRef.current = {};
      hasDirtyBodyRef.current = false;
      setHasDirtyBody(false);
      if (titleTimerRef.current !== null) {
        window.clearTimeout(titleTimerRef.current);
        titleTimerRef.current = null;
      }
      if (bodyTimerRef.current !== null) {
        window.clearTimeout(bodyTimerRef.current);
        bodyTimerRef.current = null;
      }
      await queryClient.cancelQueries({ queryKey: ['database-item', databaseId, itemId] });
    },
    onSuccess: () => {
      const backingPageId = itemPageIdRef.current ?? itemQuery.data?.item.pageId ?? null;
      const deletedTitle = title || itemQuery.data?.item.title || 'Công việc';
      const currentSession = useWorkspaceStore.getState().session;
      const workspaceId = currentSession?.workspace.id;
      const userId = currentSession?.user.id;
      if (workspaceId && userId && backingPageId) {
        useWorkspaceStore.getState().removeRecent(workspaceId, 'page', backingPageId, userId);
      }
      onCloseRef.current();
      queryClient.removeQueries({ queryKey: ['database-item', databaseId, itemId] });
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
      void queryClient.invalidateQueries({ queryKey: ['space-tree'] });
      void queryClient.invalidateQueries({ queryKey: ['trash'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      void queryClient.invalidateQueries({ queryKey: ['favorites'] });
      if (backingPageId) {
        useWorkspaceStore.getState().pushToast({
          message: `Đã chuyển "${deletedTitle}" vào thùng rác`,
          variant: 'info',
          action: {
            label: 'Hoàn tác',
            onClick: async () => {
              await api.restorePage(backingPageId);
              void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
              void queryClient.invalidateQueries({ queryKey: ['space-tree'] });
              void queryClient.invalidateQueries({ queryKey: ['trash'] });
              void queryClient.invalidateQueries({ queryKey: ['search'] });
              void queryClient.invalidateQueries({ queryKey: ['favorites'] });
              useWorkspaceStore.getState().pushToast({
                message: `Đã khôi phục "${deletedTitle}"`,
                variant: 'success'
              });
            }
          }
        });
      }
    },
    onError: (err) => {
      isDeletingRef.current = false;
      setIsDeleting(false);
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Xóa task thất bại.');
    }
  });

  function commitCustomValue(prop: DatabasePropertyDto, nextVal: CustomPropertyValue) {
    delete pendingCustomValuesRef.current[prop.key];
    customKeyEditEpochRef.current.set(
      prop.key,
      (customKeyEditEpochRef.current.get(prop.key) ?? 0) + 1
    );
    triggerItemPatch({
      customValues: {
        [prop.key]: nextVal
      }
    });
  }

  const { resolvedPrevItemId, resolvedNextItemId } = useMemo(() => {
    if (orderedItemIds && orderedItemIds.length > 0) {
      const idx = orderedItemIds.indexOf(itemId);
      return {
        resolvedPrevItemId: idx > 0 ? orderedItemIds[idx - 1]! : null,
        resolvedNextItemId: idx >= 0 && idx < orderedItemIds.length - 1 ? orderedItemIds[idx + 1]! : null
      };
    }
    return {
      resolvedPrevItemId: prevItemId ?? null,
      resolvedNextItemId: nextItemId ?? null
    };
  }, [orderedItemIds, itemId, prevItemId, nextItemId]);

  const handleNavigateAdjacent = useCallback(
    async (targetItemId: string | null) => {
      if (!targetItemId || !onSelectItem || isSwitchingItemRef.current) return;
      isSwitchingItemRef.current = true;
      if (mountedRef.current) setIsSwitchingItem(true);
      let flushedOk = false;
      try {
        flushedOk = await flushSaves(false);
      } finally {
        isSwitchingItemRef.current = false;
        if (mountedRef.current) setIsSwitchingItem(false);
      }
      if (flushedOk && mountedRef.current) {
        onSelectItem(targetItemId);
      }
    },
    [flushSaves, onSelectItem]
  );

  const maxViewportWidth = Math.max(
    SIDE_PEEK_WIDTH_MIN,
    Math.min(SIDE_PEEK_WIDTH_MAX, viewportWidth - 48)
  );
  const effectiveWidth = Math.min(sidePeekWidth, maxViewportWidth);

  const handleResizeMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (e.button !== 0 || effectivePeekMode !== 'side' || isMobile) return;
      e.preventDefault();
      resizeCleanupRef.current?.();
      const startX = e.clientX;
      const startWidth = effectiveWidth;
      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      const handleMouseMove = (ev: MouseEvent) => {
        const currentMax = Math.max(
          SIDE_PEEK_WIDTH_MIN,
          Math.min(SIDE_PEEK_WIDTH_MAX, window.innerWidth - 48)
        );
        const rawNext = startWidth + (startX - ev.clientX);
        const clamped = clampSidePeekWidth(Math.min(currentMax, rawNext));
        setSidePeekWidth(clamped);
      };

      const cleanup = () => {
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', cleanup);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        if (resizeCleanupRef.current === cleanup) {
          resizeCleanupRef.current = null;
        }
      };

      resizeCleanupRef.current = cleanup;
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', cleanup);
    },
    [effectivePeekMode, effectiveWidth, isMobile, setSidePeekWidth]
  );

  const handleResizeKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setSidePeekWidth(Math.min(maxViewportWidth, effectiveWidth + 20));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setSidePeekWidth(effectiveWidth - 20);
      }
    },
    [effectiveWidth, maxViewportWidth, setSidePeekWidth]
  );

  const panelContent = (
    <div
      ref={drawerPanelRef}
      role="dialog"
      aria-label="Chi tiết công việc"
      aria-modal={effectivePeekMode === 'center' || isMobile ? 'true' : undefined}
      style={effectivePeekMode === 'side' && !isMobile ? { width: `${effectiveWidth}px` } : undefined}
      className={
        effectivePeekMode === 'side'
          ? 'fixed inset-y-0 right-0 z-50 md:z-40 flex h-full w-full max-w-full flex-col bg-bg shadow-2xl border-l border-line'
          : 'relative flex h-full max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-line bg-bg shadow-2xl'
      }
    >
      {/* Desktop Left-Edge Resize Handle (Side mode only) */}
      {effectivePeekMode === 'side' && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Thay đổi độ rộng bảng chi tiết"
          aria-valuemin={SIDE_PEEK_WIDTH_MIN}
          aria-valuemax={maxViewportWidth}
          aria-valuenow={effectiveWidth}
          tabIndex={0}
          onMouseDown={handleResizeMouseDown}
          onDoubleClick={() => setSidePeekWidth(SIDE_PEEK_WIDTH_DEFAULT)}
          onKeyDown={handleResizeKeyDown}
          className="hidden md:block absolute inset-y-0 left-0 z-20 w-1.5 -translate-x-1/2 cursor-col-resize transition-colors hover:bg-accent/50 active:bg-accent focus:bg-accent/60 focus:outline-none"
        />
      )}

      {/* Drawer Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:gap-2">
          {/* Desktop Peek Mode Switcher (Side / Center) */}
          <div
            role="group"
            aria-label="Chế độ xem bảng chi tiết"
            className="hidden md:inline-flex shrink-0 items-center rounded-md border border-line bg-surface p-0.5"
          >
            <button
              type="button"
              aria-label="Xem dạng bảng bên"
              title="Xem dạng bảng bên"
              aria-pressed={sidePeekMode === 'side'}
              onClick={() => setSidePeekMode('side')}
              className={`inline-flex h-6 w-6 items-center justify-center rounded transition-colors ${
                sidePeekMode === 'side'
                  ? 'bg-bg text-ink shadow-xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <PanelRight className="h-3.5 w-3.5" strokeWidth={1.6} />
            </button>
            <button
              type="button"
              aria-label="Xem dạng cửa sổ giữa"
              title="Xem dạng cửa sổ giữa"
              aria-pressed={sidePeekMode === 'center'}
              onClick={() => setSidePeekMode('center')}
              className={`inline-flex h-6 w-6 items-center justify-center rounded transition-colors ${
                sidePeekMode === 'center'
                  ? 'bg-bg text-ink shadow-xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.6} />
            </button>
          </div>

          {item && (
            <Link
              to={`/pages/${item.pageId}`}
              aria-disabled={openingFullPage || undefined}
              onClick={async (e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                if (isOpeningFullPageRef.current) return;
                isOpeningFullPageRef.current = true;
                if (mountedRef.current) setOpeningFullPage(true);
                const targetPageId = item.pageId;
                let flushedOk = false;
                try {
                  flushedOk = await flushSaves(false);
                  if (flushedOk) {
                    await queryClient.invalidateQueries({ queryKey: ['page', targetPageId] });
                  }
                } finally {
                  isOpeningFullPageRef.current = false;
                  if (mountedRef.current) setOpeningFullPage(false);
                }
                if (flushedOk && mountedRef.current) {
                  navigate(`/pages/${targetPageId}`);
                }
              }}
              className="inline-flex min-h-[36px] sm:min-h-0 shrink-0 items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1.5 sm:py-1 text-xs font-medium text-ink hover:border-accent hover:text-accent"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>Mở toàn trang</span>
            </Link>
          )}

          {onSelectItem && (
            <div className="inline-flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                aria-label="Công việc trước"
                title="Công việc trước"
                disabled={!resolvedPrevItemId || isSwitchingItem}
                onClick={() => void handleNavigateAdjacent(resolvedPrevItemId)}
                className="inline-flex h-9 w-9 sm:h-7 sm:w-7 items-center justify-center rounded-md border border-line bg-bg text-muted transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="Công việc tiếp theo"
                title="Công việc tiếp theo"
                disabled={!resolvedNextItemId || isSwitchingItem}
                onClick={() => void handleNavigateAdjacent(resolvedNextItemId)}
                className="inline-flex h-9 w-9 sm:h-7 sm:w-7 items-center justify-center rounded-md border border-line bg-bg text-muted transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted" aria-live="polite">
            {saveState === 'saving' && (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                <span>Đang lưu...</span>
              </>
            )}
            {saveState === 'saved' && (
              <>
                <Check className="h-3.5 w-3.5 text-success" />
                <span className="text-success">Đã lưu</span>
              </>
            )}
          </span>
        </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {presenceUsers.length > 0 && (
              <div className="mr-1 flex items-center -space-x-1.5" title="Đang xem cùng công việc này">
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
            {canWrite && item && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setTemplateSavedNotice(null);
                    setSaveTemplateOpen(true);
                  }}
                  className="inline-flex min-h-[36px] sm:min-h-0 shrink-0 items-center gap-1 rounded-md border border-line px-2.5 py-1.5 sm:py-1 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink"
                >
                  <LayoutTemplate className="h-3.5 w-3.5" strokeWidth={1.6} />
                  <span>Lưu thành mẫu</span>
                </button>
                <button
                  type="button"
                  disabled={lockMutation.isPending}
                  onClick={() => lockMutation.mutate({ pageId: item.pageId, isLocked: !item.isLocked })}
                  className={`inline-flex min-h-[36px] sm:min-h-0 shrink-0 items-center gap-1 rounded-md border px-2.5 py-1.5 sm:py-1 text-xs font-medium transition-colors ${
                    item.isLocked
                      ? 'border-warning/40 bg-warning-soft text-warning'
                      : 'border-line text-muted hover:bg-surface-hover hover:text-ink'
                  }`}
                >
                  {item.isLocked ? <Unlock className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
                  <span>{item.isLocked ? 'Mở khóa' : 'Khóa'}</span>
                </button>
                <button
                  type="button"
                  disabled={item.isLocked || deleteMutation.isPending}
                  onClick={() => setConfirmDeleteTask(true)}
                  aria-label="Xóa task vào thùng rác"
                  title="Chuyển vào Thùng rác"
                  className="inline-flex h-9 w-9 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-danger-soft hover:text-danger disabled:opacity-40"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={handleClose}
              aria-label="Đóng bảng chi tiết"
              className="inline-flex h-9 w-9 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-8 sm:py-6">
          {itemQuery.isLoading ? (
            <div className="space-y-4">
              <div className="h-9 w-3/4 animate-pulse rounded bg-surface" />
              <div className="h-32 animate-pulse rounded-xl bg-surface" />
              <div className="h-56 animate-pulse rounded-xl bg-surface" />
            </div>
          ) : !item ? (
            <p className="text-sm text-muted">Không tìm thấy công việc này.</p>
          ) : (
            <div className="space-y-6">
              {item.isLocked && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-warning/30 bg-warning-soft px-3.5 py-2 text-xs font-medium text-warning">
                  <Lock className="h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 flex-1">Task này đang bị khóa chỉnh sửa. Mở khóa ở góc trên để sửa.</span>
                </div>
              )}

              {templateSavedNotice && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-success/30 bg-success-soft px-3.5 py-2 text-xs font-medium text-success">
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

              {errorMsg && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-2 text-xs font-medium text-danger"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>{errorMsg}</span>
                  </span>
                  <div className="flex shrink-0 items-center gap-2">
                    {saveState === 'error' && !isConflict && (
                      <button
                        type="button"
                        onClick={() => void handleRetrySave()}
                        className="inline-flex min-h-[36px] sm:min-h-0 shrink-0 items-center gap-1 rounded bg-danger px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90"
                      >
                        <RefreshCw className="h-3 w-3" />
                        <span>Thử lưu lại</span>
                      </button>
                    )}
                    {isConflict && (
                      <button
                        type="button"
                        onClick={() => void handleReloadLatest()}
                        className="inline-flex min-h-[36px] sm:min-h-0 shrink-0 items-center gap-1 rounded bg-danger px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90"
                      >
                        <RefreshCw className="h-3 w-3" />
                        <span>Tải bản mới nhất</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Editable Task Title */}
              <textarea
                ref={titleTextareaRef}
                rows={1}
                maxLength={200}
                aria-label="Tiêu đề Task"
                value={title}
                readOnly={isReadOnly}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                  }
                }}
                onChange={(e) => {
                  const val = e.target.value.replace(/[\r\n]+/g, ' ');
                  setTitle(val);
                  titleEditEpochRef.current += 1;
                  pendingTitleRef.current = val;
                  setSaveState((prev) => (prev === 'saved' || prev === 'error' ? 'idle' : prev));
                  if (titleTimerRef.current !== null) window.clearTimeout(titleTimerRef.current);
                  titleTimerRef.current = window.setTimeout(() => {
                    titleTimerRef.current = null;
                    pendingTitleRef.current = null;
                    if (val.trim()) triggerItemPatch({ title: val.trim() });
                  }, 500);
                }}
                className="w-full min-w-0 resize-none overflow-hidden bg-transparent text-2xl font-bold leading-snug tracking-tight text-ink focus:outline-none break-words"
              />

              {/* Shared Notion-style Vertical Properties List */}
              <PropertiesList
                key={item.id}
                values={{
                  statusKey: item.statusKey,
                  priorityKey: item.priorityKey,
                  assigneeId: item.assigneeId ?? null,
                  startDate: item.startDate ?? null,
                  dueDate: item.dueDate ?? null,
                  customValues: itemCustomMap
                }}
                statusOptions={statusOptions}
                priorityOptions={priorityOptions}
                members={members}
                properties={properties}
                isReadOnly={isReadOnly}
                customDrafts={customDrafts}
                onCustomDraftChange={(prop, nextRaw) => {
                  setCustomDrafts((prev) => ({ ...prev, [prop.key]: nextRaw }));
                  dirtyCustomKeysRef.current.add(prop.key);
                  customKeyEditEpochRef.current.set(
                    prop.key,
                    (customKeyEditEpochRef.current.get(prop.key) ?? 0) + 1
                  );
                  const trimmed = nextRaw.trim();
                  if (prop.type === 'number') {
                    if (!trimmed) {
                      pendingCustomValuesRef.current[prop.key] = null;
                    } else {
                      const num = Number(trimmed);
                      if (Number.isFinite(num)) {
                        pendingCustomValuesRef.current[prop.key] = num;
                      } else {
                        delete pendingCustomValuesRef.current[prop.key];
                      }
                    }
                  } else if (prop.type === 'url') {
                    if (!trimmed) {
                      pendingCustomValuesRef.current[prop.key] = null;
                    } else if (isSafeHttpUrl(trimmed)) {
                      pendingCustomValuesRef.current[prop.key] = trimmed;
                    } else {
                      delete pendingCustomValuesRef.current[prop.key];
                    }
                  } else {
                    pendingCustomValuesRef.current[prop.key] = trimmed || null;
                  }
                }}
                onCustomDraftDiscard={(propKey, normalizedValue) => {
                  delete pendingCustomValuesRef.current[propKey];
                  dirtyCustomKeysRef.current.delete(propKey);
                  setCustomDrafts((prev) => ({ ...prev, [propKey]: normalizedValue }));
                }}
                onPatchCore={(patch) => triggerItemPatch(patch)}
                onCommitCustom={(prop, nextVal) => commitCustomValue(prop, nextVal)}
                onPopoverOpenChange={setPropertyPopoverOpen}
                onAddProperty={onAddProperty}
              />

              {/* Full TipTap Specification Editor */}
              <div>
                <h3 className="mb-2 text-xs font-medium text-muted">
                  Đặc tả công việc (Block Editor)
                </h3>
                <BlockEditor
                  documentId={item.pageId}
                  reloadNonce={editorReloadEpoch}
                  hasUnsavedChanges={hasDirtyBody}
                  initialContent={item.contentJson}
                  readOnly={isReadOnly}
                  placeholder="Viết đặc tả chi tiết, checklist nghiệm thu hoặc gõ '/' để chèn khối..."
                  onChange={(doc) => {
                    bodyEditEpochRef.current += 1;
                    hasDirtyBodyRef.current = true;
                    setHasDirtyBody(true);
                    setSaveState((prev) => (prev === 'saved' || prev === 'error' ? 'idle' : prev));
                    pendingBodyRef.current = { pageId: item.pageId, doc };
                    if (bodyTimerRef.current !== null) window.clearTimeout(bodyTimerRef.current);
                    bodyTimerRef.current = window.setTimeout(() => {
                      bodyTimerRef.current = null;
                      pendingBodyRef.current = null;
                      void saveBody(item.pageId, doc);
                    }, 600);
                  }}
                />
              </div>

              {/* Comments & Activity Tabs (defaults to Comments so CommentThread stays immediately visible & aria-label="Bình luận" stays unique) */}
              <div className="border-t border-line pt-4">
                <div
                  role="tablist"
                  aria-label="Thảo luận và hoạt động"
                  className="mb-1 flex flex-wrap items-center gap-1 border-b border-line pb-2"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeFooterTab === 'comments'}
                    onClick={() => setActiveFooterTab('comments')}
                    className={`inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                      activeFooterTab === 'comments'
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
                    aria-selected={activeFooterTab === 'activity'}
                    onClick={() => setActiveFooterTab('activity')}
                    className={`inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                      activeFooterTab === 'activity'
                        ? 'bg-accent-soft text-accent'
                        : 'text-muted hover:bg-surface-hover hover:text-ink'
                    }`}
                  >
                    <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Hoạt động</span>
                  </button>
                </div>

                {activeFooterTab === 'comments' ? (
                  <CommentThread
                    key={item.pageId}
                    pageId={item.pageId}
                    highlightedCommentId={highlightedCommentId}
                    hideTopBorder
                  />
                ) : (
                  <ActivityLogPanel
                    key={`${databaseId}:${item.id}`}
                    mode="item"
                    databaseId={databaseId}
                    itemId={item.id}
                    statusOptions={statusOptions}
                    priorityOptions={priorityOptions}
                    members={members}
                    properties={properties}
                  />
                )}
              </div>
            </div>
          )}
        </div>
      </div>
  );

  return (
    <>
      {effectivePeekMode === 'side' ? (
        <>
          {/* Mobile-only backdrop so desktop Side-Peek stays 100% non-blocking */}
          <div
            aria-hidden="true"
            data-testid="side-peek-mobile-backdrop"
            className="fixed inset-0 z-40 bg-[var(--color-backdrop)] md:hidden"
            onMouseDown={() => handleClose()}
          />
          {panelContent}
        </>
      ) : (
        <div
          data-testid="side-peek-center-backdrop"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--color-backdrop)] p-3 sm:p-6"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) handleClose();
          }}
        >
          {panelContent}
        </div>
      )}

      {confirmDeleteTask && item && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Xác nhận xóa công việc"
          className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-[var(--color-backdrop)] p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setConfirmDeleteTask(false);
          }}
        >
          <div
            ref={confirmDeleteRef}
            className="w-full max-w-md rounded-xl border border-line bg-bg p-5 shadow-xl space-y-4"
          >
            <h2 className="text-base font-semibold text-ink">Chuyển công việc vào thùng rác?</h2>
            <p className="text-sm text-muted">
              Công việc &ldquo;{item.title}&rdquo; sẽ được chuyển vào Thùng rác. Bạn có thể khôi phục lại bất cứ lúc nào.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteTask(false)}
                className="min-h-[36px] sm:min-h-0 rounded-lg border border-line px-3.5 py-2 text-xs font-medium text-muted hover:bg-surface-hover"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate()}
                className="min-h-[36px] sm:min-h-0 rounded-lg bg-danger px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
              >
                Xác nhận xóa
              </button>
            </div>
          </div>
        </div>
      )}

      {item && (
        <SaveAsTemplateModal
          open={saveTemplateOpen}
          kind="task"
          defaultName={title || item.title}
          defaultTitle={title || item.title}
          markdown={tipTapDocToMarkdown(pendingBodyRef.current?.doc ?? item.contentJson)}
          defaultStatusKey={item.statusKey}
          defaultPriorityKey={item.priorityKey}
          onClose={() => setSaveTemplateOpen(false)}
          onSaved={(tpl) => setTemplateSavedNotice(`Đã lưu mẫu "${tpl.name}" vào Kho mẫu Workspace.`)}
        />
      )}
    </>
  );
}
