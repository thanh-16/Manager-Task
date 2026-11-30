import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Calendar,
  Check,
  ChevronRight,
  Copy,
  FileText,
  Flag,
  Kanban,
  Layers,
  LayoutTemplate,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Trash2,
  Unlock,
  User,
  X
} from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  extractDateOnlyInput,
  normalizeDateOnlyToIso,
  tipTapDocToMarkdown,
  type CustomPropertyValue,
  type CustomValuesMap,
  type TipTapDoc,
  type UpdatePageRequest
} from '@teamdesk/shared';
import { renderNodeIcon } from '../components/AppShell';
import { Badge, getInitials } from '../components/Badge';
import { BlockEditor } from '../components/BlockEditor';
import { CommentThread } from '../components/CommentThread';
import { extractCustomValuesMap } from '../components/SidePeekDrawer';
import { SaveAsTemplateModal } from '../components/TemplateGalleryModal';
import {
  ApiClientError,
  api,
  type DatabasePropertyDto,
  type PageDetailDto,
  type SelectOptionDto
} from '../lib/api';
import { useWorkspaceStore, type PresenceUser } from '../store/useWorkspaceStore';

type SaveStatus = 'idle' | 'saving' | 'saved' | 'conflict' | 'error';
const EMPTY_PRESENCE: PresenceUser[] = [];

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

export function PageEditorPage() {
  const { pageId } = useParams();
  return <PageEditorContent key={pageId ?? 'empty'} pageId={pageId} />;
}

function PageEditorContent({ pageId }: { pageId: string | undefined }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const session = useWorkspaceStore((s) => s.session);
  const presenceUsers = useWorkspaceStore((s) =>
    pageId ? (s.presenceByRoom[`page:${pageId}`] ?? EMPTY_PRESENCE) : EMPTY_PRESENCE
  );
  const canWriteRole = session?.role === 'admin' || session?.role === 'member';

  const [title, setTitle] = useState('');
  const [rowVersion, setRowVersion] = useState(1);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [hasDirtyDraft, setHasDirtyDraft] = useState(false);
  const [editorReloadNonce, setEditorReloadNonce] = useState(0);
  const [customDrafts, setCustomDrafts] = useState<Record<string, string>>({});
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false);
  const [templateSavedNotice, setTemplateSavedNotice] = useState<string | null>(null);
  const [dateError, setDateError] = useState<string | null>(null);
  const dirtyCustomKeysRef = useRef<Set<string>>(new Set());

  const mountedRef = useRef(true);
  const titleTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingContentRef = useRef<TipTapDoc | null>(null);
  const titleRef = useRef(title);
  titleRef.current = title;
  const rowVersionRef = useRef(rowVersion);
  rowVersionRef.current = rowVersion;
  const debounceTimerRef = useRef<number | null>(null);

  const syncedPageIdRef = useRef<string | null>(null);
  const forceReloadRef = useRef(false);
  const hasDirtyDraftRef = useRef(false);
  const hasPendingSaveRef = useRef(false);
  const isDeletingRef = useRef(false);
  const isLockedRef = useRef(false);
  const canWriteRef = useRef(canWriteRole);
  canWriteRef.current = canWriteRole;
  const saveStatusRef = useRef<SaveStatus>('idle');
  saveStatusRef.current = saveStatus;
  const editEpochRef = useRef(0);
  const inFlightSaveRef = useRef(false);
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

  const pageQuery = useQuery({
    queryKey: ['page', pageId],
    queryFn: () => api.getPage(pageId!),
    enabled: Boolean(pageId) && !isDeleting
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

  // Guarded sync: only reset local editor/title state on new page, explicit forceReload, or clean remote updates
  useLayoutEffect(() => {
    const p = pageQuery.data?.page;
    if (!p || p.id !== pageId) return;
    isLockedRef.current = Boolean(p.isLocked);
    pageMetaRef.current = {
      pageId: p.id,
      spaceId: p.spaceId,
      databaseId: dbItem?.databaseId,
      itemId: dbItem?.id
    };
    const isNewPage = syncedPageIdRef.current !== p.id;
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
    pendingContentRef.current = p.contentJson;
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
      setDateError(null);
      setTemplateSavedNotice(null);
    }
  }, [pageId]);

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

      if (inFlightSaveRef.current) {
        if (keepalive && hasPendingSaveRef.current && activeSavePromiseRef.current) {
          const snapshotTitle = titleRef.current.trim() || 'Untitled';
          const snapshotContent = pendingContentRef.current ?? undefined;
          const snapshotRowVersion = rowVersionRef.current;
          const snapshotDbId = pageMetaRef.current.databaseId;
          const snapshotItemId = pageMetaRef.current.itemId;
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
              void api
                .updatePage(
                  targetPageId,
                  {
                    title: snapshotTitle,
                    contentJson: snapshotContent as unknown as UpdatePageRequest['contentJson'],
                    rowVersion: nextVersion
                  },
                  { keepalive: true }
                )
                .then((res) => {
                  if (activeRoutePageIdRef.current === targetPageId) {
                    rowVersionRef.current = res.page.rowVersion;
                  }
                  void queryClient.invalidateQueries({ queryKey: ['page', targetPageId] });
                  void queryClient.invalidateQueries({ queryKey: ['space-tree', res.page.spaceId] });
                  void queryClient.invalidateQueries({ queryKey: ['search'] });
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

      const snapshotEpoch = editEpochRef.current;
      const snapshotTitle = titleRef.current.trim() || 'Untitled';
      const snapshotContent = pendingContentRef.current ?? undefined;
      const snapshotRowVersion = rowVersionRef.current;
      const snapshotDbId = pageMetaRef.current.databaseId;
      const snapshotItemId = pageMetaRef.current.itemId;
      hasPendingSaveRef.current = false;

      if (keepalive) {
        void api
          .updatePage(
            targetPageId,
            {
              title: snapshotTitle,
              contentJson: snapshotContent as unknown as UpdatePageRequest['contentJson'],
              rowVersion: snapshotRowVersion
            },
            { keepalive: true }
          )
          .then((res) => {
            if (activeRoutePageIdRef.current === targetPageId) {
              rowVersionRef.current = res.page.rowVersion;
              if (editEpochRef.current === snapshotEpoch) {
                hasDirtyDraftRef.current = false;
              }
            }
            queryClient.setQueryData<PageDetailDto>(['page', targetPageId], (old) =>
              old ? { ...old, page: res.page } : old
            );
            void queryClient.invalidateQueries({ queryKey: ['page', targetPageId] });
            void queryClient.invalidateQueries({ queryKey: ['space-tree', res.page.spaceId] });
            void queryClient.invalidateQueries({ queryKey: ['search'] });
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
          const res = await api.updatePage(targetPageId, {
            title: snapshotTitle,
            contentJson: snapshotContent as unknown as UpdatePageRequest['contentJson'],
            rowVersion: snapshotRowVersion
          });
          if (activeRoutePageIdRef.current === targetPageId) {
            rowVersionRef.current = res.page.rowVersion;
            const isLatestClean =
              editEpochRef.current === snapshotEpoch && !hasPendingSaveRef.current;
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
          void queryClient.invalidateQueries({ queryKey: ['space-tree', res.page.spaceId] });
          void queryClient.invalidateQueries({ queryKey: ['search'] });
          if (snapshotDbId) {
            void queryClient.invalidateQueries({ queryKey: ['database', snapshotDbId] });
            if (snapshotItemId) {
              void queryClient.invalidateQueries({ queryKey: ['database-item', snapshotDbId, snapshotItemId] });
            }
          }
          return { ok: true, rowVersion: res.page.rowVersion };
        } catch (err) {
          const isConflictErr = err instanceof ApiClientError && err.status === 409;
          if (activeRoutePageIdRef.current === targetPageId) {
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

  const handleReloadLatest = useCallback(async () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    hasPendingSaveRef.current = false;
    hasDirtyDraftRef.current = false;
    setHasDirtyDraft(false);
    forceReloadRef.current = true;
    setSaveStatus('idle');
    saveStatusRef.current = 'idle';
    setSaveError(null);
    const res = await pageQuery.refetch();
    const fresh = res.data?.page;
    if (fresh) {
      syncedPageIdRef.current = fresh.id;
      forceReloadRef.current = false;
      setTitle(fresh.title);
      titleRef.current = fresh.title;
      setRowVersion(fresh.rowVersion);
      rowVersionRef.current = fresh.rowVersion;
      pendingContentRef.current = fresh.contentJson;
      setEditorReloadNonce((n) => n + 1);
    }
  }, [pageQuery]);

  const lockMutation = useMutation({
    mutationFn: (isLocked: boolean) => api.lockPage(pageId!, { isLocked }),
    onSuccess: (res) => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ['page', pageId] });
      void queryClient.invalidateQueries({ queryKey: ['space-tree', res.page.spaceId] });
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
      const spaceId = pageQuery.data?.page.spaceId;
      const databaseId = dbItem?.databaseId;
      navigate(spaceId ? `/spaces/${spaceId}` : '/', { replace: true });
      queryClient.removeQueries({ queryKey: ['page', pageId] });
      void queryClient.invalidateQueries({ queryKey: ['space-tree', spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['trash'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      if (databaseId) {
        void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
      }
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

  useLayoutEffect(() => {
    const el = titleTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [title, pageId]);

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
  const isReadOnly = !canWriteRole || page.isLocked;
  const members = membersQuery.data?.items ?? [];

  return (
    <div className="min-h-full pb-12">
      {/* Warm Stone Editorial Top Ribbon */}
      <div className="border-b border-line bg-gradient-to-b from-[#f7f7f5] to-[#efefec]/55">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-8">
          <nav aria-label="Breadcrumb" className="flex min-w-0 flex-wrap items-center gap-1 text-xs text-muted">
            <Link to={`/spaces/${page.spaceId}`} className="transition-colors hover:text-ink hover:underline">
              Không gian
            </Link>
            {breadcrumbs.map((crumb) => (
              <React.Fragment key={crumb.id}>
                <ChevronRight className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
                <Link to={`/pages/${crumb.id}`} className="max-w-[140px] truncate transition-colors hover:text-ink hover:underline">
                  {crumb.title}
                </Link>
              </React.Fragment>
            ))}
            <ChevronRight className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
            <span className="max-w-[180px] truncate font-medium text-ink">{title || page.title}</span>
          </nav>

          <div className="flex flex-wrap items-center gap-2">
            {/* Live Presence Avatars */}
            {presenceUsers.length > 0 && (
              <div className="flex items-center -space-x-1.5 mr-1" title="Đang xem cùng trang này">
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
            <span className="inline-flex items-center gap-1 text-xs text-muted" aria-live="polite">
              {saveStatus === 'saving' && (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                  <span>Đang lưu...</span>
                </>
              )}
              {saveStatus === 'saved' && (
                <>
                  <Check className="h-3.5 w-3.5 text-success" />
                  <span className="text-success">Đã lưu</span>
                </>
              )}
            </span>

            {databaseItem && (
              <Link
                to={`/databases/${databaseItem.databaseId}?item=${databaseItem.id}`}
                className="inline-flex min-h-[36px] sm:min-h-0 items-center rounded-md border border-line bg-bg px-2.5 py-1.5 sm:py-1 text-xs font-medium text-accent transition-colors hover:bg-accent-soft"
              >
                Mở trong Bảng Task
              </Link>
            )}

            {canWriteRole && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setTemplateSavedNotice(null);
                    setSaveTemplateOpen(true);
                  }}
                  className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1 rounded-md border border-line bg-bg px-2.5 py-1.5 sm:py-1 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink"
                >
                  <LayoutTemplate className="h-3.5 w-3.5" strokeWidth={1.6} />
                  <span>Lưu thành mẫu</span>
                </button>

                <button
                  type="button"
                  onClick={() => duplicateMutation.mutate()}
                  disabled={duplicateMutation.isPending}
                  className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1 rounded-md border border-line bg-bg px-2.5 py-1.5 sm:py-1 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink disabled:opacity-40"
                >
                  <Copy className="h-3.5 w-3.5" strokeWidth={1.6} />
                  <span>Nhân bản</span>
                </button>

                <button
                  type="button"
                  onClick={() => lockMutation.mutate(!page.isLocked)}
                  disabled={lockMutation.isPending}
                  className={`inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-md border px-2.5 py-1.5 sm:py-1 text-xs font-medium transition-colors ${
                    page.isLocked
                      ? 'border-warning/40 bg-warning-soft text-warning hover:bg-[#f7ead0]'
                      : 'border-line bg-bg text-muted hover:bg-surface-hover hover:text-ink'
                  }`}
                >
                  {page.isLocked ? <Unlock className="h-3.5 w-3.5" strokeWidth={1.6} /> : <Lock className="h-3.5 w-3.5" strokeWidth={1.6} />}
                  <span>{page.isLocked ? 'Mở khóa' : 'Khóa trang'}</span>
                </button>

                <button
                  type="button"
                  aria-label="Xóa"
                  onClick={() => deleteMutation.mutate()}
                  disabled={page.isLocked || deleteMutation.isPending}
                  title={page.isLocked ? 'Mở khóa trang trước khi xóa' : 'Chuyển vào Thùng rác'}
                  className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1 rounded-md border border-line bg-bg px-2.5 py-1.5 sm:py-1 text-xs font-medium text-muted transition-colors hover:border-danger/40 hover:bg-danger-soft hover:text-danger disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
                  <span className="hidden sm:inline">Xóa</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-3xl px-4 pt-8 sm:px-8">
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

      {/* Editable Page Title */}
      <div className="mb-6">
        <div className="mb-3 inline-flex h-10 w-10 items-center justify-center rounded-lg border border-line bg-surface text-muted">
          {renderNodeIcon(page.icon, 'page', 'h-5 w-5')}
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
            if (e.key === 'Enter') {
              e.preventDefault();
            }
          }}
          onChange={(e) => {
            const nextTitle = e.target.value.replace(/[\r\n]+/g, ' ');
            setTitle(nextTitle);
            titleRef.current = nextTitle;
            scheduleAutoSave();
          }}
          placeholder="Tiêu đề trang..."
          className="w-full min-w-0 resize-none overflow-hidden bg-transparent text-3xl font-semibold leading-tight tracking-tight text-ink placeholder:text-[#8c8980] focus:outline-none break-words"
        />
        <div className="mt-2.5 flex flex-wrap items-center gap-2.5 text-xs text-muted tabular-nums">
          <Badge color="slate">Phiên bản v{rowVersion}</Badge>
          <span>Cập nhật: {new Date(page.updatedAt).toLocaleString('vi-VN')}</span>
        </div>
      </div>

      {/* Inline Task Properties Bar when this page backs a database item */}
      {databaseItem && (
        <section
          aria-label="Thuộc tính công việc"
          className="mb-6 grid grid-cols-1 gap-3 rounded-xl border border-line bg-surface p-4 text-xs sm:grid-cols-2 lg:grid-cols-4"
        >
          <label className="flex min-w-0 flex-col gap-1">
            <span className="flex items-center gap-1 font-medium text-muted">
              <Layers className="h-3.5 w-3.5" />
              Trạng thái
            </span>
            <select
              aria-label="Trạng thái công việc"
              disabled={isReadOnly || patchTaskPropMutation.isPending}
              value={databaseItem.statusKey}
              onChange={(e) => patchTaskPropMutation.mutate({ statusKey: e.target.value })}
              className="w-full min-w-0 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none disabled:opacity-60"
            >
              {statusOptions.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex min-w-0 flex-col gap-1">
            <span className="flex items-center gap-1 font-medium text-muted">
              <Flag className="h-3.5 w-3.5" />
              Độ ưu tiên
            </span>
            <select
              aria-label="Độ ưu tiên công việc"
              disabled={isReadOnly || patchTaskPropMutation.isPending}
              value={databaseItem.priorityKey}
              onChange={(e) => patchTaskPropMutation.mutate({ priorityKey: e.target.value })}
              className="w-full min-w-0 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none disabled:opacity-60"
            >
              {priorityOptions.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex min-w-0 flex-col gap-1">
            <span className="flex items-center gap-1 font-medium text-muted">
              <User className="h-3.5 w-3.5" />
              Người phụ trách
            </span>
            <select
              aria-label="Người phụ trách công việc"
              disabled={isReadOnly || patchTaskPropMutation.isPending}
              value={databaseItem.assigneeId ?? ''}
              onChange={(e) =>
                patchTaskPropMutation.mutate({ assigneeId: e.target.value ? e.target.value : null })
              }
              className="w-full min-w-0 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none disabled:opacity-60"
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
            <span className="flex items-center gap-1 font-medium text-muted">
              <Calendar className="h-3.5 w-3.5" strokeWidth={1.6} />
              Ngày bắt đầu
            </span>
            <input
              type="date"
              aria-label="Ngày bắt đầu công việc"
              disabled={isReadOnly || patchTaskPropMutation.isPending}
              value={extractDateOnlyInput(databaseItem.startDate)}
              onChange={(e) => {
                const nextStart = normalizeDateOnlyToIso(e.target.value);
                if (nextStart && databaseItem.dueDate && Date.parse(nextStart) > Date.parse(databaseItem.dueDate)) {
                  setDateError('Ngày bắt đầu không thể sau hạn hoàn thành.');
                  return;
                }
                setDateError(null);
                patchTaskPropMutation.mutate({ startDate: nextStart });
              }}
              className="w-full min-w-0 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs text-ink tabular-nums focus:border-accent focus:outline-none disabled:opacity-60"
            />
          </label>

          <label className="flex min-w-0 flex-col gap-1">
            <span className="flex items-center gap-1 font-medium text-muted">
              <Calendar className="h-3.5 w-3.5" strokeWidth={1.6} />
              Hạn hoàn thành
            </span>
            <input
              type="date"
              aria-label="Hạn hoàn thành công việc"
              disabled={isReadOnly || patchTaskPropMutation.isPending}
              value={extractDateOnlyInput(databaseItem.dueDate)}
              onChange={(e) => {
                const nextDue = normalizeDateOnlyToIso(e.target.value);
                if (nextDue && databaseItem.startDate && Date.parse(databaseItem.startDate) > Date.parse(nextDue)) {
                  setDateError('Hạn hoàn thành phải từ ngày bắt đầu trở đi.');
                  return;
                }
                setDateError(null);
                patchTaskPropMutation.mutate({ dueDate: nextDue });
              }}
              className="w-full min-w-0 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs text-ink tabular-nums focus:border-accent focus:outline-none disabled:opacity-60"
            />
          </label>

          {dateError && (
            <p role="alert" className="text-xs font-medium text-danger sm:col-span-2 lg:col-span-4">
              {dateError}
            </p>
          )}

          {/* Dynamic Custom Properties */}
          {customProps.map((prop) => {
            const val = itemCustomMap[prop.key];
            if (prop.type === 'checkbox') {
              return (
                <label
                  key={prop.id}
                  className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-line bg-bg px-3 py-2"
                >
                  <span className="truncate font-medium text-muted">{prop.name}</span>
                  <input
                    type="checkbox"
                    aria-label={prop.name}
                    disabled={isReadOnly || patchTaskPropMutation.isPending}
                    checked={Boolean(val)}
                    onChange={(e) => commitTaskCustomValue(prop, e.target.checked)}
                    className="h-4 w-4 shrink-0 accent-accent"
                  />
                </label>
              );
            }

            if (prop.type === 'select' || prop.type === 'status') {
              const opts = prop.configJson.options ?? [];
              return (
                <label key={prop.id} className="flex min-w-0 flex-col gap-1">
                  <span className="truncate font-medium text-muted">{prop.name}</span>
                  <select
                    aria-label={prop.name}
                    disabled={isReadOnly || patchTaskPropMutation.isPending}
                    value={typeof val === 'string' ? val : ''}
                    onChange={(e) => commitTaskCustomValue(prop, e.target.value || null)}
                    className="w-full min-w-0 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none disabled:opacity-60"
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
                  <span className="font-medium text-muted">{prop.name}</span>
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
                            disabled={isReadOnly || patchTaskPropMutation.isPending}
                            aria-pressed={active}
                            onClick={() => {
                              const next = active
                                ? selected.filter((k) => k !== opt.key)
                                : [...selected, opt.key];
                              commitTaskCustomValue(prop, next);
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
                  <span className="truncate font-medium text-muted">{prop.name}</span>
                  <select
                    aria-label={prop.name}
                    disabled={isReadOnly || patchTaskPropMutation.isPending}
                    value={typeof val === 'string' ? val : ''}
                    onChange={(e) => commitTaskCustomValue(prop, e.target.value || null)}
                    className="w-full min-w-0 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none disabled:opacity-60"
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
                  <span className="truncate font-medium text-muted">{prop.name}</span>
                  <input
                    type="date"
                    aria-label={prop.name}
                    disabled={isReadOnly || patchTaskPropMutation.isPending}
                    value={typeof val === 'string' ? extractDateOnlyInput(val) : ''}
                    onChange={(e) => commitTaskCustomValue(prop, normalizeDateOnlyToIso(e.target.value))}
                    className="w-full min-w-0 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none disabled:opacity-60"
                  />
                </label>
              );
            }

            const draft = customDrafts[prop.key] ?? '';
            return (
              <label key={prop.id} className="flex min-w-0 flex-col gap-1">
                <span className="truncate font-medium text-muted">{prop.name}</span>
                <input
                  type={prop.type === 'number' ? 'number' : prop.type === 'url' ? 'url' : 'text'}
                  aria-label={prop.name}
                  disabled={isReadOnly || patchTaskPropMutation.isPending}
                  value={draft}
                  onChange={(e) => {
                    dirtyCustomKeysRef.current.add(prop.key);
                    setCustomDrafts((prev) => ({ ...prev, [prop.key]: e.target.value }));
                  }}
                  onBlur={() => {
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
                        commitTaskCustomValue(prop, null);
                      } else {
                        const num = Number(trimmed);
                        if (!Number.isFinite(num)) {
                          setActionError(`Giá trị "${prop.name}" phải là số hợp lệ.`);
                          return;
                        }
                        commitTaskCustomValue(prop, num);
                      }
                    } else {
                      commitTaskCustomValue(prop, trimmed || null);
                    }
                  }}
                  className="w-full min-w-0 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none disabled:opacity-60"
                />
              </label>
            );
          })}
        </section>
      )}

      {/* Block Editor (TipTap) */}
      <div className="mb-8">
        <BlockEditor
          documentId={page.id}
          reloadNonce={editorReloadNonce}
          hasUnsavedChanges={hasDirtyDraft}
          initialContent={page.contentJson}
          readOnly={isReadOnly}
          onChange={(doc) => {
            pendingContentRef.current = doc;
            scheduleAutoSave();
          }}
        />
      </div>

      {/* Hosted Databases Section */}
      {hostedDatabases.length > 0 && (
        <section aria-label="Bảng công việc liên kết" className="mb-8 border-t border-line pt-5">
          <h2 className="mb-3 text-xs font-medium text-muted tabular-nums">
            Bảng công việc liên kết ({hostedDatabases.length})
          </h2>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {hostedDatabases.map((db) => (
              <Link
                key={db.id}
                to={`/databases/${db.id}`}
                className="flex min-w-0 items-center gap-2.5 rounded-lg border border-line bg-surface px-3 py-2.5 text-sm font-medium text-ink transition-colors hover:border-border-ui hover:text-accent"
              >
                {renderNodeIcon(db.icon, 'database', 'h-4 w-4 shrink-0 text-accent') ?? (
                  <Kanban className="h-4 w-4 shrink-0 text-accent" />
                )}
                <span className="truncate">{db.name}</span>
              </Link>
            ))}
          </div>
        </section>
      )}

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

      {/* Threaded Comments */}
      <CommentThread key={page.id} pageId={page.id} />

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
      </div>
    </div>
  );
}
