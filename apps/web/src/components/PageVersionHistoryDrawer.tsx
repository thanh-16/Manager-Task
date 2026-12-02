import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  Eye,
  FileDiff,
  History,
  Lock,
  Plus,
  RotateCcw,
  X
} from 'lucide-react';
import { sanitizeTipTapDoc, tipTapDocToMarkdown, type TipTapDoc } from '@teamdesk/shared';
import {
  ApiClientError,
  api,
  type PageVersionSnapshotReason,
  type PageVersionSummaryDto,
  type RestorePageVersionResponse
} from '../lib/api';
import { formatDateTimeUtc7, formatRelativeTimeVi } from '../lib/dateTime';
import { computeLineDiff } from '../lib/lineDiff';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { Badge, type BadgeColor } from './Badge';

export interface PageVersionHistoryDrawerProps {
  open: boolean;
  pageId: string;
  currentTitle: string;
  currentContentJson: TipTapDoc;
  canWriteRole: boolean;
  isLocked: boolean;
  onClose: () => void;
  onBeforeCreateSnapshot?: () => Promise<void>;
  onBeforeRestore?: () => Promise<void>;
  onRestored: (res: RestorePageVersionResponse) => void;
}

const VERSIONS_PAGE_SIZE = 30;

const REASON_META: Record<PageVersionSnapshotReason, { label: string; color: BadgeColor }> = {
  manual: { label: 'Thủ công', color: 'blue' },
  auto: { label: 'Tự động', color: 'slate' },
  pre_restore: { label: 'Trước khôi phục', color: 'amber' }
};

export function PageVersionHistoryDrawer({
  open,
  pageId,
  currentTitle,
  currentContentJson,
  canWriteRole,
  isLocked,
  onClose,
  onBeforeCreateSnapshot,
  onBeforeRestore,
  onRestored
}: PageVersionHistoryDrawerProps) {
  const queryClient = useQueryClient();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const creatingSnapshotRef = useRef(false);
  const restoringRef = useRef(false);
  const mountedRef = useRef(true);

  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'diff' | 'preview'>('diff');
  const [diffBaseline, setDiffBaseline] = useState<'current' | 'previous'>('current');
  const [confirmRestoreOpen, setConfirmRestoreOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const canMutate = canWriteRole && !isLocked;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reset transient state when closing or switching pages
  useEffect(() => {
    if (!open) {
      setConfirmRestoreOpen(false);
      setActionError(null);
      return;
    }
    setSelectedVersionId(null);
    setViewMode('diff');
    setDiffBaseline('current');
    setConfirmRestoreOpen(false);
    setActionError(null);
  }, [open, pageId]);

  const versionsQuery = useInfiniteQuery({
    queryKey: ['page-versions', pageId],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      api.listPageVersions(pageId, { limit: VERSIONS_PAGE_SIZE, offset: pageParam }),
    getNextPageParam: (lastPage, allPages) => {
      const lastItems = Array.isArray(lastPage?.versions) ? lastPage.versions : [];
      if (!lastPage?.hasMore || lastItems.length === 0) return undefined;
      return allPages.reduce(
        (sum, p) => sum + (Array.isArray(p?.versions) ? p.versions.length : 0),
        0
      );
    },
    enabled: open && Boolean(pageId)
  });

  const versions = useMemo(() => {
    const pages = versionsQuery.data?.pages ?? [];
    const seen = new Set<string>();
    const list: PageVersionSummaryDto[] = [];
    for (const page of pages) {
      const items = Array.isArray(page?.versions) ? page.versions : [];
      for (const v of items) {
        if (v && typeof v.id === 'string' && !seen.has(v.id)) {
          seen.add(v.id);
          list.push(v);
        }
      }
    }
    return list;
  }, [versionsQuery.data?.pages]);

  const totalVersions = useMemo(() => {
    const firstTotal = versionsQuery.data?.pages?.[0]?.total;
    return typeof firstTotal === 'number' && Number.isFinite(firstTotal)
      ? firstTotal
      : versions.length;
  }, [versionsQuery.data?.pages, versions.length]);

  // Auto-select latest version when list loads
  useEffect(() => {
    if (!open) return;
    if (versions.length === 0) {
      if (selectedVersionId !== null) setSelectedVersionId(null);
      return;
    }
    if (!selectedVersionId || !versions.some((v) => v.id === selectedVersionId)) {
      setSelectedVersionId(versions[0]!.id);
    }
  }, [open, versions, selectedVersionId]);

  const selectedIndex = useMemo(
    () => versions.findIndex((v) => v.id === selectedVersionId),
    [versions, selectedVersionId]
  );
  const selectedSummary = selectedIndex >= 0 ? versions[selectedIndex]! : null;
  const previousSummary =
    selectedIndex >= 0 && selectedIndex + 1 < versions.length
      ? versions[selectedIndex + 1]!
      : null;

  // Fall back to 'current' baseline if selected version is the oldest one
  useEffect(() => {
    if (diffBaseline === 'previous' && !previousSummary) {
      setDiffBaseline('current');
    }
  }, [diffBaseline, previousSummary]);

  const selectedDetailQuery = useQuery({
    queryKey: ['page-version', pageId, selectedVersionId],
    queryFn: () => api.getPageVersion(pageId, selectedVersionId!),
    enabled: open && Boolean(pageId && selectedVersionId)
  });

  const previousDetailQuery = useQuery({
    queryKey: ['page-version', pageId, previousSummary?.id],
    queryFn: () => api.getPageVersion(pageId, previousSummary!.id),
    enabled:
      open &&
      viewMode === 'diff' &&
      diffBaseline === 'previous' &&
      Boolean(pageId && previousSummary?.id)
  });

  const createVersionMutation = useMutation({
    mutationFn: async () => {
      if (creatingSnapshotRef.current) {
        throw new Error('SNAPSHOT_IN_FLIGHT');
      }
      creatingSnapshotRef.current = true;
      try {
        if (onBeforeCreateSnapshot) {
          await onBeforeCreateSnapshot();
        }
        return await api.createPageVersion(pageId, { snapshotReason: 'manual' });
      } finally {
        creatingSnapshotRef.current = false;
      }
    },
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['page-versions', pageId] });
      void queryClient.invalidateQueries({ queryKey: ['activity'] });
      if (!mountedRef.current) return;
      setActionError(null);
      setSelectedVersionId(res.version.id);
      useWorkspaceStore.getState().pushToast({
        message: `Đã lưu phiên bản v${res.version.versionNumber}`,
        variant: 'success'
      });
    },
    onError: (err) => {
      if (err instanceof Error && err.message === 'SNAPSHOT_IN_FLIGHT') return;
      if (!mountedRef.current) return;
      setActionError(
        err instanceof ApiClientError ? err.message : 'Không thể lưu phiên bản mới.'
      );
    }
  });

  const restoreVersionMutation = useMutation({
    mutationFn: async (versionId: string) => {
      if (restoringRef.current) {
        throw new Error('RESTORE_IN_FLIGHT');
      }
      restoringRef.current = true;
      try {
        if (onBeforeRestore) {
          await onBeforeRestore();
        }
        return await api.restorePageVersion(pageId, versionId);
      } finally {
        restoringRef.current = false;
      }
    },
    onSuccess: (res) => {
      if (!mountedRef.current) return;
      setConfirmRestoreOpen(false);
      setActionError(null);
      onRestored(res);
      onClose();
    },
    onError: (err) => {
      if (err instanceof Error && err.message === 'RESTORE_IN_FLIGHT') return;
      if (!mountedRef.current) return;
      setActionError(
        err instanceof ApiClientError ? err.message : 'Không thể khôi phục phiên bản này.'
      );
    }
  });

  const isBusyRestoring = restoreVersionMutation.isPending;

  useFocusTrap(panelRef, {
    isOpen: open,
    onEscape: () => {
      if (isBusyRestoring) return;
      onClose();
    },
    ignoreEscapeWhen: () =>
      confirmRestoreOpen || useWorkspaceStore.getState().commandPaletteOpen,
    captureEscape: true
  });

  // Escape closes inline restore confirmation first without closing the drawer
  useEffect(() => {
    if (!open || !confirmRestoreOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (e.defaultPrevented || useWorkspaceStore.getState().commandPaletteOpen) return;
      if (isBusyRestoring) return;
      e.preventDefault();
      e.stopPropagation();
      setConfirmRestoreOpen(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, confirmRestoreOpen, isBusyRestoring]);

  const currentMarkdown = useMemo(
    () => tipTapDocToMarkdown(sanitizeTipTapDoc(currentContentJson)),
    [currentContentJson]
  );

  const selectedDetail = selectedDetailQuery.data?.version ?? null;
  const previousDetail = previousDetailQuery.data?.version ?? null;

  const diffData = useMemo(() => {
    if (!selectedDetail || viewMode !== 'diff') return null;
    if (diffBaseline === 'previous') {
      if (!previousDetail) return null;
      return {
        baselineTitle: previousDetail.title,
        targetTitle: selectedDetail.title,
        caption: `So sánh v${previousDetail.versionNumber} → v${selectedDetail.versionNumber}`,
        result: computeLineDiff(previousDetail.contentMarkdown, selectedDetail.contentMarkdown)
      };
    }
    return {
      baselineTitle: currentTitle,
      targetTitle: selectedDetail.title,
      caption: `Thay đổi so với bản hiện tại → v${selectedDetail.versionNumber}`,
      result: computeLineDiff(currentMarkdown, selectedDetail.contentMarkdown)
    };
  }, [selectedDetail, previousDetail, viewMode, diffBaseline, currentTitle, currentMarkdown]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex justify-end bg-[var(--color-backdrop)]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isBusyRestoring) {
          onClose();
        }
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Lịch sử phiên bản"
        data-testid="page-version-history-drawer"
        className="flex h-full w-full max-w-4xl flex-col overflow-hidden border-l border-line bg-bg shadow-2xl"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <History className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <h2 className="truncate text-sm font-semibold text-ink">Lịch sử phiên bản</h2>
            {totalVersions > 0 && (
              <span className="rounded-full bg-surface-hover px-2 py-0.5 text-[11px] font-medium text-muted tabular-nums">
                {totalVersions}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {canMutate && (
              <button
                type="button"
                disabled={createVersionMutation.isPending || isBusyRestoring}
                onClick={() => createVersionMutation.mutate()}
                className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-accent-hover disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {createVersionMutation.isPending ? 'Đang lưu...' : 'Lưu phiên bản'}
                </span>
              </button>
            )}
            <button
              type="button"
              disabled={isBusyRestoring}
              onClick={onClose}
              aria-label="Đóng lịch sử phiên bản"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-hover hover:text-ink disabled:opacity-50"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Role / Lock notice */}
        {!canWriteRole ? (
          <div className="border-b border-line bg-surface px-4 py-2 text-xs text-muted">
            Tài khoản Viewer chỉ có quyền xem và so sánh lịch sử phiên bản.
          </div>
        ) : isLocked ? (
          <div className="flex items-center gap-2 border-b border-warning/30 bg-warning-soft px-4 py-2 text-xs font-medium text-warning">
            <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Trang đang bị khóa — mở khóa trang để lưu hoặc khôi phục phiên bản.</span>
          </div>
        ) : null}

        {/* Mutation error banner */}
        {actionError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 border-b border-danger/30 bg-danger-soft px-4 py-2 text-xs text-danger"
          >
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span className="break-words">{actionError}</span>
            </span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              aria-label="Đóng thông báo lỗi phiên bản"
              className="shrink-0 rounded p-0.5 hover:bg-bg/60"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Split Pane Body: stacked on <md, side-by-side on md+ */}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Left Pane: Version Timeline */}
          <div
            aria-label="Danh sách phiên bản"
            className="max-h-[34dvh] shrink-0 overflow-y-auto border-b border-line bg-surface/40 p-2 md:max-h-none md:w-72 md:border-b-0 md:border-r"
          >
            {versionsQuery.isLoading ? (
              <div className="space-y-2 p-1">
                <div className="h-16 animate-pulse rounded-lg bg-surface" />
                <div className="h-16 animate-pulse rounded-lg bg-surface" />
                <div className="h-16 animate-pulse rounded-lg bg-surface" />
              </div>
            ) : versionsQuery.isError ? (
              <div
                role="alert"
                className="m-1 space-y-2 rounded-lg border border-danger/30 bg-danger-soft p-3 text-xs text-danger"
              >
                <p className="font-medium">Không tải được danh sách phiên bản.</p>
                <button
                  type="button"
                  onClick={() => void versionsQuery.refetch()}
                  className="rounded bg-danger px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90"
                >
                  Thử lại
                </button>
              </div>
            ) : versions.length === 0 ? (
              <div className="px-3 py-8 text-center text-xs text-muted space-y-2">
                <History className="mx-auto h-6 w-6 opacity-50" aria-hidden="true" />
                <p>Chưa có phiên bản nào được lưu.</p>
                {canMutate && (
                  <p className="text-[11px]">
                    Nhấn &ldquo;Lưu phiên bản&rdquo; để tạo bản chụp đầu tiên.
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-1.5">
                {versions.map((ver) => {
                  const isSelected = ver.id === selectedVersionId;
                  const reasonMeta = REASON_META[ver.snapshotReason] ?? {
                    label: ver.snapshotReason,
                    color: 'slate' as BadgeColor
                  };
                  return (
                    <button
                      key={ver.id}
                      type="button"
                      data-testid="version-history-item"
                      data-version-number={ver.versionNumber}
                      aria-current={isSelected ? 'true' : undefined}
                      onClick={() => {
                        setSelectedVersionId(ver.id);
                        setConfirmRestoreOpen(false);
                        setActionError(null);
                      }}
                      className={`w-full rounded-lg border px-3 py-2.5 text-left transition-colors ${
                        isSelected
                          ? 'border-accent bg-accent-soft/60'
                          : 'border-transparent bg-bg hover:border-line hover:bg-surface-hover'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-xs font-semibold text-ink tabular-nums">
                          v{ver.versionNumber}
                        </span>
                        <Badge color={reasonMeta.color}>{reasonMeta.label}</Badge>
                      </div>
                      <div className="mt-1 truncate text-xs font-medium text-ink">
                        {ver.title || 'Trang chưa có tiêu đề'}
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-muted">
                        <span className="truncate">
                          {ver.createdBy?.displayName ?? 'Hệ thống'}
                        </span>
                        <time
                          dateTime={ver.createdAt}
                          title={formatDateTimeUtc7(ver.createdAt)}
                          className="shrink-0"
                        >
                          {formatRelativeTimeVi(ver.createdAt)}
                        </time>
                      </div>
                    </button>
                  );
                })}

                {versionsQuery.hasNextPage && (
                  <div className="pt-2 text-center">
                    <button
                      type="button"
                      disabled={versionsQuery.isFetchingNextPage}
                      onClick={() => void versionsQuery.fetchNextPage()}
                      className="inline-flex min-h-[36px] sm:min-h-0 items-center rounded-lg border border-line bg-bg px-3 py-1.5 text-xs font-medium text-ink hover:border-accent hover:text-accent disabled:opacity-50"
                    >
                      {versionsQuery.isFetchingNextPage
                        ? 'Đang tải...'
                        : 'Tải thêm phiên bản'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right Pane: Preview & Diff */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {!selectedSummary ? (
              <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-muted">
                Chọn một phiên bản để xem chi tiết hoặc so sánh thay đổi.
              </div>
            ) : (
              <>
                {/* Detail Toolbar */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <div
                      role="group"
                      aria-label="Chế độ xem phiên bản"
                      className="inline-flex rounded-lg border border-line bg-surface p-0.5"
                    >
                      <button
                        type="button"
                        aria-pressed={viewMode === 'diff'}
                        onClick={() => setViewMode('diff')}
                        className={`inline-flex min-h-[32px] sm:min-h-0 items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                          viewMode === 'diff'
                            ? 'bg-bg text-ink shadow-xs'
                            : 'text-muted hover:text-ink'
                        }`}
                      >
                        <FileDiff className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>So sánh (Diff)</span>
                      </button>
                      <button
                        type="button"
                        aria-pressed={viewMode === 'preview'}
                        onClick={() => setViewMode('preview')}
                        className={`inline-flex min-h-[32px] sm:min-h-0 items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                          viewMode === 'preview'
                            ? 'bg-bg text-ink shadow-xs'
                            : 'text-muted hover:text-ink'
                        }`}
                      >
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Xem trước</span>
                      </button>
                    </div>

                    {viewMode === 'diff' && (
                      <div className="inline-flex rounded-lg border border-line bg-surface p-0.5">
                        <button
                          type="button"
                          aria-pressed={diffBaseline === 'current'}
                          onClick={() => setDiffBaseline('current')}
                          className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                            diffBaseline === 'current'
                              ? 'bg-bg text-ink shadow-xs'
                              : 'text-muted hover:text-ink'
                          }`}
                        >
                          So với bản hiện tại
                        </button>
                        {previousSummary && (
                          <button
                            type="button"
                            aria-pressed={diffBaseline === 'previous'}
                            onClick={() => setDiffBaseline('previous')}
                            className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                              diffBaseline === 'previous'
                                ? 'bg-bg text-ink shadow-xs'
                                : 'text-muted hover:text-ink'
                            }`}
                          >
                            So với v{previousSummary.versionNumber}
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {canMutate && !confirmRestoreOpen && (
                    <button
                      type="button"
                      disabled={isBusyRestoring || selectedDetailQuery.isLoading}
                      onClick={() => {
                        setActionError(null);
                        setConfirmRestoreOpen(true);
                      }}
                      className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-lg border border-accent bg-accent-soft px-3 py-1.5 text-xs font-semibold text-accent transition-colors hover:bg-accent hover:text-white disabled:opacity-50"
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Khôi phục phiên bản này</span>
                    </button>
                  )}
                </div>

                {/* Inline Restore Confirmation Bar */}
                {canMutate && confirmRestoreOpen && (
                  <div
                    data-testid="version-restore-confirm"
                    className="flex flex-wrap items-center justify-between gap-2 border-b border-warning/40 bg-warning-soft px-4 py-2.5 text-xs text-warning"
                  >
                    <div className="flex min-w-0 items-center gap-2 font-medium">
                      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span className="break-words">
                        Khôi phục về phiên bản v{selectedSummary.versionNumber}? Bản hiện tại sẽ
                        được tự động sao lưu trước khi khôi phục.
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusyRestoring}
                        onClick={() => setConfirmRestoreOpen(false)}
                        className="inline-flex min-h-[34px] sm:min-h-0 items-center rounded-md border border-line bg-bg px-2.5 py-1 text-xs font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
                      >
                        Hủy
                      </button>
                      <button
                        type="button"
                        disabled={isBusyRestoring}
                        onClick={() => restoreVersionMutation.mutate(selectedSummary.id)}
                        className="inline-flex min-h-[34px] sm:min-h-0 items-center gap-1 rounded-md bg-accent px-3 py-1 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {isBusyRestoring ? 'Đang khôi phục...' : 'Xác nhận khôi phục'}
                        </span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Detail Body */}
                <div className="min-h-0 flex-1 overflow-y-auto p-4">
                  {selectedDetailQuery.isLoading ||
                  (viewMode === 'diff' &&
                    diffBaseline === 'previous' &&
                    previousDetailQuery.isLoading) ? (
                    <div className="space-y-2.5">
                      <div className="h-6 w-2/3 animate-pulse rounded bg-surface" />
                      <div className="h-24 animate-pulse rounded-lg bg-surface" />
                    </div>
                  ) : selectedDetailQuery.isError ? (
                    <div
                      role="alert"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2.5 text-xs text-danger"
                    >
                      <span className="font-medium">
                        Không tải được chi tiết phiên bản v{selectedSummary.versionNumber}.
                      </span>
                      <button
                        type="button"
                        onClick={() => void selectedDetailQuery.refetch()}
                        className="rounded bg-danger px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90"
                      >
                        Thử lại
                      </button>
                    </div>
                  ) : !selectedDetail ? null : viewMode === 'preview' ? (
                    <div className="space-y-3" data-testid="version-preview-pane">
                      <div className="border-b border-line pb-3">
                        <div className="text-xs text-muted">
                          Phiên bản v{selectedDetail.versionNumber} ·{' '}
                          {selectedDetail.createdBy?.displayName ?? 'Hệ thống'} ·{' '}
                          {formatDateTimeUtc7(selectedDetail.createdAt)}
                        </div>
                        <h3 className="mt-1 break-words text-lg font-semibold text-ink">
                          {selectedDetail.title || 'Trang chưa có tiêu đề'}
                        </h3>
                      </div>
                      <pre className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] rounded-lg border border-line bg-surface p-3.5 font-mono text-xs leading-relaxed text-ink">
                        {selectedDetail.contentMarkdown || '(Trang trống)'}
                      </pre>
                    </div>
                  ) : diffData ? (
                    <div className="space-y-3" data-testid="version-diff-pane">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-muted">{diffData.caption}</span>
                        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                          <span className="rounded bg-success-soft px-1.5 py-0.5 font-semibold text-success">
                            +{diffData.result.addedCount}
                          </span>
                          <span className="rounded bg-danger-soft px-1.5 py-0.5 font-semibold text-danger">
                            -{diffData.result.removedCount}
                          </span>
                        </div>
                      </div>

                      {diffData.baselineTitle !== diffData.targetTitle && (
                        <div className="space-y-1 rounded-lg border border-line bg-surface p-2.5 text-xs">
                          <div className="text-[11px] font-semibold text-muted">
                            Thay đổi tiêu đề
                          </div>
                          <div className="rounded bg-[var(--hljs-deletion-bg)] px-2 py-1 text-danger break-words">
                            - {diffData.baselineTitle || '(Trống)'}
                          </div>
                          <div className="rounded bg-[var(--hljs-addition-bg)] px-2 py-1 text-success break-words">
                            + {diffData.targetTitle || '(Trống)'}
                          </div>
                        </div>
                      )}

                      {diffData.result.truncatedFallback && (
                        <div className="rounded-md border border-line bg-surface px-3 py-1.5 text-[11px] text-muted">
                          Tài liệu lớn — đang hiển thị so sánh nhanh theo dòng.
                        </div>
                      )}

                      {diffData.result.addedCount === 0 &&
                      diffData.result.removedCount === 0 &&
                      diffData.baselineTitle === diffData.targetTitle ? (
                        <div className="rounded-lg border border-line bg-surface px-4 py-6 text-center text-xs text-muted">
                          Nội dung giống hệt phiên bản đang so sánh.
                        </div>
                      ) : (
                        <div className="overflow-hidden rounded-lg border border-line font-mono text-xs leading-relaxed">
                          {diffData.result.lines.map((line, idx) => {
                            const rowClass =
                              line.type === 'added'
                                ? 'bg-[var(--hljs-addition-bg)] border-l-2 border-success text-ink'
                                : line.type === 'removed'
                                  ? 'bg-[var(--hljs-deletion-bg)] border-l-2 border-danger text-ink'
                                  : 'bg-bg text-muted';
                            const sign =
                              line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' ';
                            const signClass =
                              line.type === 'added'
                                ? 'text-success font-bold'
                                : line.type === 'removed'
                                  ? 'text-danger font-bold'
                                  : 'text-muted';

                            return (
                              <div
                                key={`${idx}-${line.type}`}
                                data-diff-type={line.type}
                                className={`flex min-w-0 items-start gap-2 px-2.5 py-0.5 ${rowClass}`}
                              >
                                <span
                                  aria-hidden="true"
                                  className="w-7 shrink-0 select-none text-right text-[10px] text-muted tabular-nums"
                                >
                                  {line.oldLine ?? ''}
                                </span>
                                <span
                                  aria-hidden="true"
                                  className="w-7 shrink-0 select-none text-right text-[10px] text-muted tabular-nums"
                                >
                                  {line.newLine ?? ''}
                                </span>
                                <span
                                  aria-hidden="true"
                                  className={`w-3 shrink-0 select-none text-center ${signClass}`}
                                >
                                  {sign}
                                </span>
                                <span className="min-w-0 flex-1 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                                  {line.text || '\u00A0'}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
