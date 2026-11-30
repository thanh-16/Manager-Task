import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Calendar,
  Check,
  ExternalLink,
  Flag,
  Layers,
  LayoutTemplate,
  Loader2,
  Lock,
  RefreshCw,
  Trash2,
  Unlock,
  User,
  X
} from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import {
  extractDateOnlyInput,
  normalizeDateOnlyToIso,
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
import { useWorkspaceStore, type PresenceUser } from '../store/useWorkspaceStore';
import { getInitials } from './Badge';
import { BlockEditor } from './BlockEditor';
import { CommentThread } from './CommentThread';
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
  onClose
}: SidePeekDrawerProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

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
  const [dateError, setDateError] = useState<string | null>(null);
  const [openingFullPage, setOpeningFullPage] = useState(false);
  const [customDrafts, setCustomDrafts] = useState<Record<string, string>>({});

  const setSidePeekPageId = useWorkspaceStore((s) => s.setSidePeekPageId);
  const drawerPanelRef = useRef<HTMLDivElement | null>(null);
  const confirmDeleteRef = useRef<HTMLDivElement | null>(null);
  const lastFailedDirectPatchRef = useRef<ItemPatchPayload | null>(null);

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
  const isReadOnlyRef = useRef(false);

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
    };
  }, []);

  useEffect(() => {
    isDeletingRef.current = false;
    setIsDeleting(false);
    setConfirmDeleteTask(false);
    setSaveTemplateOpen(false);
    setTemplateSavedNotice(null);
    setDateError(null);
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
  isReadOnlyRef.current = isReadOnly;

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
    isOpen: true,
    autoFocus: false,
    ignoreEscapeWhen: () =>
      confirmDeleteTask || saveTemplateOpen || useWorkspaceStore.getState().commandPaletteOpen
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

  const patchPropertyMutation = useMutation({
    mutationFn: (patch: ItemPatchPayload) => enqueueItemPatch(patch),
    onError: (err) => {
      const errTargetItemId = (err as { __targetItemId?: string })?.__targetItemId;
      if (!mountedRef.current || (errTargetItemId && activeItemIdRef.current !== errTargetItemId)) {
        return;
      }
      const conflict = err instanceof ApiClientError && err.status === 409;
      isConflictRef.current = conflict;
      setSaveState('error');
      setIsConflict(conflict);
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Cập nhật thuộc tính thất bại.');
    }
  });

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
      if (isReadOnlyRef.current || isDeletingRef.current) {
        pendingTitleRef.current = null;
        pendingBodyRef.current = null;
        dirtyCustomKeysRef.current.clear();
        pendingCustomValuesRef.current = {};
        return true;
      }
      if (isConflictRef.current) {
        return false;
      }

      const targetItemId = itemId;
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
      dirtyCustomKeysRef.current.clear();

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
    [enqueueItemPatch, itemId, saveBody]
  );

  const handleClose = useCallback(() => {
    void flushSaves(true);
    onCloseRef.current();
  }, [flushSaves]);

  const handleRetrySave = useCallback(async () => {
    if (isReadOnlyRef.current || isDeletingRef.current || isConflictRef.current) return;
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
  }, [enqueueItemPatch, flushSaves]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !e.defaultPrevented && !confirmDeleteTask && !saveTemplateOpen) {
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
      if (hasUnsaved && !isReadOnlyRef.current && !isDeletingRef.current) {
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
  }, [handleClose, flushSaves, confirmDeleteTask, saveTemplateOpen]);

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
      onCloseRef.current();
      queryClient.removeQueries({ queryKey: ['database-item', databaseId, itemId] });
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
      void queryClient.invalidateQueries({ queryKey: ['space-tree'] });
      void queryClient.invalidateQueries({ queryKey: ['trash'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
    },
    onError: (err) => {
      isDeletingRef.current = false;
      setIsDeleting(false);
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Xóa task thất bại.');
    }
  });

  function commitCustomValue(prop: DatabasePropertyDto, nextVal: CustomPropertyValue) {
    customKeyEditEpochRef.current.set(
      prop.key,
      (customKeyEditEpochRef.current.get(prop.key) ?? 0) + 1
    );
    patchPropertyMutation.mutate({
      customValues: {
        [prop.key]: nextVal
      }
    });
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Chi tiết công việc"
      className="fixed inset-0 z-50 flex justify-end bg-[#2f2d28]/35"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        ref={drawerPanelRef}
        className="flex h-full w-full max-w-2xl flex-col bg-bg shadow-2xl border-l border-line"
      >
        {/* Drawer Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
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
                    if (val.trim()) patchPropertyMutation.mutate({ title: val.trim() });
                  }, 500);
                }}
                className="w-full min-w-0 resize-none overflow-hidden bg-transparent text-2xl font-bold leading-snug tracking-tight text-ink focus:outline-none break-words"
              />

              {/* Notion-style Property Grid */}
              <div className="grid grid-cols-1 gap-3 rounded-xl border border-line bg-surface p-4 text-sm sm:grid-cols-2">
                <label className="flex min-w-0 flex-col gap-1">
                  <span className="flex items-center gap-1.5 text-xs font-medium text-muted">
                    <Layers className="h-3.5 w-3.5" />
                    Trạng thái
                  </span>
                  <select
                    aria-label="Trạng thái"
                    disabled={isReadOnly}
                    value={item.statusKey}
                    onChange={(e) => patchPropertyMutation.mutate({ statusKey: e.target.value })}
                    className="w-full min-w-0 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-sm text-ink focus:border-accent focus:outline-none disabled:opacity-60"
                  >
                    {statusOptions.map((opt) => (
                      <option key={opt.key} value={opt.key}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex min-w-0 flex-col gap-1">
                  <span className="flex items-center gap-1.5 text-xs font-medium text-muted">
                    <Flag className="h-3.5 w-3.5" />
                    Độ ưu tiên
                  </span>
                  <select
                    aria-label="Độ ưu tiên"
                    disabled={isReadOnly}
                    value={item.priorityKey}
                    onChange={(e) => patchPropertyMutation.mutate({ priorityKey: e.target.value })}
                    className="w-full min-w-0 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-sm text-ink focus:border-accent focus:outline-none disabled:opacity-60"
                  >
                    {priorityOptions.map((opt) => (
                      <option key={opt.key} value={opt.key}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex min-w-0 flex-col gap-1">
                  <span className="flex items-center gap-1.5 text-xs font-medium text-muted">
                    <User className="h-3.5 w-3.5" />
                    Người phụ trách
                  </span>
                  <select
                    aria-label="Người phụ trách"
                    disabled={isReadOnly}
                    value={item.assigneeId || ''}
                    onChange={(e) =>
                      patchPropertyMutation.mutate({ assigneeId: e.target.value ? e.target.value : null })
                    }
                    className="w-full min-w-0 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-sm text-ink focus:border-accent focus:outline-none disabled:opacity-60"
                  >
                    <option value="">Chưa gán</option>
                    {members.map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.displayName}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex min-w-0 flex-col gap-1">
                  <span className="flex items-center gap-1.5 text-xs font-medium text-muted">
                    <Calendar className="h-3.5 w-3.5" strokeWidth={1.6} />
                    Ngày bắt đầu
                  </span>
                  <input
                    type="date"
                    aria-label="Ngày bắt đầu"
                    disabled={isReadOnly}
                    value={extractDateOnlyInput(item.startDate)}
                    onChange={(e) => {
                      const nextStart = normalizeDateOnlyToIso(e.target.value);
                      if (nextStart && item.dueDate && Date.parse(nextStart) > Date.parse(item.dueDate)) {
                        setDateError('Ngày bắt đầu không thể sau hạn hoàn thành.');
                        return;
                      }
                      setDateError(null);
                      patchPropertyMutation.mutate({ startDate: nextStart });
                    }}
                    className="w-full min-w-0 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-sm text-ink tabular-nums focus:border-accent focus:outline-none disabled:opacity-60"
                  />
                </label>

                <label className="flex min-w-0 flex-col gap-1">
                  <span className="flex items-center gap-1.5 text-xs font-medium text-muted">
                    <Calendar className="h-3.5 w-3.5" strokeWidth={1.6} />
                    Hạn hoàn thành
                  </span>
                  <input
                    type="date"
                    aria-label="Hạn hoàn thành"
                    disabled={isReadOnly}
                    value={extractDateOnlyInput(item.dueDate)}
                    onChange={(e) => {
                      const nextDue = normalizeDateOnlyToIso(e.target.value);
                      if (nextDue && item.startDate && Date.parse(item.startDate) > Date.parse(nextDue)) {
                        setDateError('Hạn hoàn thành phải từ ngày bắt đầu trở đi.');
                        return;
                      }
                      setDateError(null);
                      patchPropertyMutation.mutate({ dueDate: nextDue });
                    }}
                    className="w-full min-w-0 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-sm text-ink tabular-nums focus:border-accent focus:outline-none disabled:opacity-60"
                  />
                </label>

                {dateError && (
                  <p role="alert" className="text-xs font-medium text-danger sm:col-span-2">
                    {dateError}
                  </p>
                )}

                {/* Dynamic Custom Properties */}
                {customProps.map((prop) => {
                  const val = itemCustomMap[prop.key];
                  if (prop.type === 'checkbox') {
                    return (
                      <label key={prop.id} className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-line bg-bg px-3 py-2">
                        <span className="truncate text-xs font-medium text-muted">{prop.name}</span>
                        <input
                          type="checkbox"
                          aria-label={prop.name}
                          disabled={isReadOnly}
                          checked={Boolean(val)}
                          onChange={(e) => commitCustomValue(prop, e.target.checked)}
                          className="h-4 w-4 shrink-0 accent-accent"
                        />
                      </label>
                    );
                  }

                  if (prop.type === 'select' || prop.type === 'status') {
                    const opts = prop.configJson.options ?? [];
                    return (
                      <label key={prop.id} className="flex min-w-0 flex-col gap-1">
                        <span className="truncate text-xs font-medium text-muted">{prop.name}</span>
                        <select
                          aria-label={prop.name}
                          disabled={isReadOnly}
                          value={typeof val === 'string' ? val : ''}
                          onChange={(e) => commitCustomValue(prop, e.target.value || null)}
                          className="w-full min-w-0 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-sm text-ink focus:border-accent focus:outline-none disabled:opacity-60"
                        >
                          <option value="">—</option>
                          {opts.map((opt) => (
                            <option key={opt.key} value={opt.key}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  }

                  if (prop.type === 'multi_select') {
                    const opts = prop.configJson.options ?? [];
                    const selected = Array.isArray(val) ? val : [];
                    return (
                      <div key={prop.id} className="flex min-w-0 flex-col gap-1 sm:col-span-2">
                        <span className="text-xs font-medium text-muted">{prop.name}</span>
                        <div className="flex flex-wrap gap-1.5">
                          {opts.length === 0 ? (
                            <span className="text-xs text-muted">Chưa có tùy chọn</span>
                          ) : (
                            opts.map((opt) => {
                              const active = selected.includes(opt.key);
                              return (
                                <button
                                  key={opt.key}
                                  type="button"
                                  disabled={isReadOnly}
                                  aria-pressed={active}
                                  onClick={() => {
                                    const next = active
                                      ? selected.filter((k) => k !== opt.key)
                                      : [...selected, opt.key];
                                    commitCustomValue(prop, next);
                                  }}
                                  className={`min-h-[36px] sm:min-h-0 rounded-full border px-2.5 py-1.5 sm:py-0.5 text-xs font-medium transition-colors ${
                                    active
                                      ? 'border-accent bg-accent-soft text-accent'
                                      : 'border-line bg-bg text-muted hover:text-ink'
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              );
                            })
                          )}
                        </div>
                      </div>
                    );
                  }

                  if (prop.type === 'person') {
                    return (
                      <label key={prop.id} className="flex min-w-0 flex-col gap-1">
                        <span className="truncate text-xs font-medium text-muted">{prop.name}</span>
                        <select
                          aria-label={prop.name}
                          disabled={isReadOnly}
                          value={typeof val === 'string' ? val : ''}
                          onChange={(e) => commitCustomValue(prop, e.target.value || null)}
                          className="w-full min-w-0 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-sm text-ink focus:border-accent focus:outline-none disabled:opacity-60"
                        >
                          <option value="">Chưa gán</option>
                          {members.map((m) => (
                            <option key={m.userId} value={m.userId}>
                              {m.displayName}
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  }

                  if (prop.type === 'date') {
                    return (
                      <label key={prop.id} className="flex min-w-0 flex-col gap-1">
                        <span className="truncate text-xs font-medium text-muted">{prop.name}</span>
                        <input
                          type="date"
                          aria-label={prop.name}
                          disabled={isReadOnly}
                          value={typeof val === 'string' ? extractDateOnlyInput(val) : ''}
                          onChange={(e) =>
                            commitCustomValue(
                              prop,
                              normalizeDateOnlyToIso(e.target.value)
                            )
                          }
                          className="w-full min-w-0 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-sm text-ink focus:border-accent focus:outline-none disabled:opacity-60"
                        />
                      </label>
                    );
                  }

                  // text, number, url
                  const draft = customDrafts[prop.key] ?? '';
                  return (
                    <label key={prop.id} className="flex min-w-0 flex-col gap-1">
                      <span className="truncate text-xs font-medium text-muted">{prop.name}</span>
                      <input
                        type={prop.type === 'number' ? 'number' : prop.type === 'url' ? 'url' : 'text'}
                        aria-label={prop.name}
                        disabled={isReadOnly}
                        value={draft}
                        onChange={(e) => {
                          const nextRaw = e.target.value;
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
                          } else {
                            pendingCustomValuesRef.current[prop.key] = trimmed || null;
                          }
                        }}
                        onBlur={() => {
                          delete pendingCustomValuesRef.current[prop.key];
                          const trimmed = draft.trim();
                          const prevStr = val === null || val === undefined ? '' : String(val);
                          const isEquivalentNumeric =
                            prop.type === 'number' &&
                            trimmed !== '' &&
                            prevStr !== '' &&
                            Number.isFinite(Number(trimmed)) &&
                            Number.isFinite(Number(prevStr)) &&
                            Number(trimmed) === Number(prevStr);
                          if (trimmed === prevStr || isEquivalentNumeric) {
                            dirtyCustomKeysRef.current.delete(prop.key);
                            if (isEquivalentNumeric) {
                              setCustomDrafts((prev) => ({ ...prev, [prop.key]: prevStr }));
                            }
                            return;
                          }
                          if (prop.type === 'number') {
                            if (!trimmed) {
                              commitCustomValue(prop, null);
                            } else {
                              const num = Number(trimmed);
                              if (!Number.isFinite(num)) {
                                setErrorMsg(`Giá trị "${prop.name}" phải là số hợp lệ.`);
                                return;
                              }
                              commitCustomValue(prop, num);
                            }
                          } else {
                            commitCustomValue(prop, trimmed || null);
                          }
                        }}
                        className="w-full min-w-0 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-sm text-ink focus:border-accent focus:outline-none disabled:opacity-60"
                      />
                    </label>
                  );
                })}
              </div>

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

              {/* Comments Thread */}
              <CommentThread key={item.pageId} pageId={item.pageId} />
            </div>
          )}
        </div>
      </div>

      {confirmDeleteTask && item && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Xác nhận xóa công việc"
          className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-[#2f2d28]/45 p-4"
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
    </div>
  );
}
