import React, { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CheckSquare, FileText, RotateCcw, Trash2 } from 'lucide-react';
import { renderNodeIcon } from '../components/AppShell';
import { Badge } from '../components/Badge';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { ApiClientError, api } from '../lib/api';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

interface ConfirmDeleteTarget {
  kind: 'page' | 'database';
  id: string;
  label: string;
}

export function TrashPage() {
  const session = useWorkspaceStore((s) => s.session);
  const canRestore = session?.role === 'admin' || session?.role === 'member';
  const isAdmin = session?.role === 'admin';
  const queryClient = useQueryClient();

  const [confirmDeleteTarget, setConfirmDeleteTarget] = useState<ConfirmDeleteTarget | null>(null);
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const deleteDialogRef = useRef<HTMLDivElement | null>(null);
  const emptyDialogRef = useRef<HTMLDivElement | null>(null);

  useFocusTrap(deleteDialogRef, {
    isOpen: Boolean(confirmDeleteTarget),
    onEscape: () => {
      setConfirmDeleteTarget(null);
      setErrorMsg(null);
    },
    ignoreEscapeWhen: () => useWorkspaceStore.getState().commandPaletteOpen,
    captureEscape: true
  });

  useFocusTrap(emptyDialogRef, {
    isOpen: confirmEmptyTrash,
    onEscape: () => {
      setConfirmEmptyTrash(false);
      setErrorMsg(null);
    },
    ignoreEscapeWhen: () => useWorkspaceStore.getState().commandPaletteOpen,
    captureEscape: true
  });

  const trashQuery = useQuery({
    queryKey: ['trash'],
    queryFn: () => api.listTrash()
  });

  function invalidateTrashAndContent() {
    void queryClient.invalidateQueries({ queryKey: ['trash'] });
    void queryClient.invalidateQueries({ queryKey: ['space-tree'] });
    void queryClient.invalidateQueries({ queryKey: ['tree'] });
    void queryClient.invalidateQueries({ queryKey: ['search'] });
    void queryClient.invalidateQueries({ queryKey: ['database'] });
    void queryClient.invalidateQueries({ queryKey: ['all-databases'] });
  }

  const restorePageMutation = useMutation({
    mutationFn: (pageId: string) => api.restorePage(pageId),
    onMutate: () => setErrorMsg(null),
    onSuccess: () => {
      setErrorMsg(null);
      invalidateTrashAndContent();
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Khôi phục thất bại.');
    }
  });

  const restoreDatabaseMutation = useMutation({
    mutationFn: (databaseId: string) => api.restoreDatabase(databaseId),
    onMutate: () => setErrorMsg(null),
    onSuccess: () => {
      setErrorMsg(null);
      invalidateTrashAndContent();
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Khôi phục bảng công việc thất bại.');
    }
  });

  const permanentDeleteMutation = useMutation({
    mutationFn: (target: ConfirmDeleteTarget) =>
      target.kind === 'database'
        ? api.permanentDeleteDatabase(target.id)
        : api.permanentDeletePage(target.id),
    onMutate: () => setErrorMsg(null),
    onSuccess: () => {
      setErrorMsg(null);
      setConfirmDeleteTarget(null);
      invalidateTrashAndContent();
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Xóa vĩnh viễn thất bại.');
    }
  });

  const emptyTrashMutation = useMutation({
    mutationFn: () => api.emptyTrash(),
    onMutate: () => setErrorMsg(null),
    onSuccess: () => {
      setErrorMsg(null);
      setConfirmEmptyTrash(false);
      invalidateTrashAndContent();
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Dọn sạch thùng rác thất bại.');
    }
  });

  const items = trashQuery.data?.items ?? [];
  const databases = trashQuery.data?.databases ?? [];
  const totalTrashed = items.length + databases.length;
  const loadErrorMsg = trashQuery.isError
    ? trashQuery.error instanceof ApiClientError
      ? trashQuery.error.message
      : 'Không thể tải danh sách thùng rác.'
    : null;
  const modalOpen = Boolean(confirmDeleteTarget || confirmEmptyTrash);
  const activeAlert = (!modalOpen ? errorMsg : null) || loadErrorMsg;

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-8">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
        <div>
          <div className="flex items-center gap-2">
            <Trash2 className="h-5 w-5 text-muted" />
            <h1 className="text-xl font-bold text-ink">Thùng rác</h1>
          </div>
          <p className="mt-1 text-sm text-muted">
            Tài liệu, Task và Bảng công việc đã xóa mềm được lưu an toàn tại đây. Member có thể khôi phục; chỉ Admin được xóa vĩnh viễn.
          </p>
        </div>

        {isAdmin && totalTrashed > 0 && (
          <button
            type="button"
            onClick={() => {
              setErrorMsg(null);
              setConfirmEmptyTrash(true);
            }}
            disabled={emptyTrashMutation.isPending}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-2 text-xs font-semibold text-danger hover:bg-[var(--color-danger-hover)] disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Dọn sạch thùng rác</span>
          </button>
        )}
      </div>

      {activeAlert && (
        <div
          role="alert"
          className="mb-4 flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{activeAlert}</span>
          </span>
          {loadErrorMsg && (
            <button
              type="button"
              onClick={() => void trashQuery.refetch()}
              className="shrink-0 rounded border border-danger/30 px-2.5 py-1 text-xs font-medium hover:bg-bg"
            >
              Thử lại
            </button>
          )}
        </div>
      )}

      {trashQuery.isLoading ? (
        <div className="space-y-2">
          <div className="h-14 animate-pulse rounded-lg bg-surface" />
          <div className="h-14 animate-pulse rounded-lg bg-surface" />
        </div>
      ) : totalTrashed === 0 ? (
        <div className="rounded-xl border border-dashed border-line bg-surface px-6 py-12 text-center text-sm text-muted">
          Thùng rác đang trống.
        </div>
      ) : (
        <div className="space-y-6">
          {databases.length > 0 && (
            <section aria-label="Bảng công việc đã xóa" className="space-y-2">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">
                Bảng công việc ({databases.length})
              </h2>
              <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-bg">
                {databases.map((db) => (
                  <div key={db.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                    <div className="flex min-w-0 items-center gap-3">
                      {renderNodeIcon(db.icon, 'database', 'h-4 w-4 shrink-0 text-[var(--color-purple)]')}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-ink">{db.name}</span>
                          <Badge color="purple">Bảng công việc</Badge>
                        </div>
                        <p className="text-xs text-muted">
                          Xóa lúc: {new Date(db.deletedAt).toLocaleString('vi-VN')}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {canRestore && (
                        <button
                          type="button"
                          onClick={() => restoreDatabaseMutation.mutate(db.id)}
                          disabled={restoreDatabaseMutation.isPending}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:border-accent hover:text-accent disabled:opacity-50"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>Khôi phục</span>
                        </button>
                      )}
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => {
                            setErrorMsg(null);
                            setConfirmDeleteTarget({ kind: 'database', id: db.id, label: db.name });
                          }}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-danger/30 bg-danger-soft px-3 py-1.5 text-xs font-medium text-danger hover:bg-[var(--color-danger-hover)]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Xóa vĩnh viễn</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {items.length > 0 && (
            <section aria-label="Tài liệu và công việc đã xóa" className="space-y-2">
              {databases.length > 0 && (
                <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">
                  Tài liệu &amp; Task ({items.length})
                </h2>
              )}
              <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-bg">
                {items.map((item) => (
                  <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                    <div className="flex min-w-0 items-center gap-3">
                      {item.databaseItemId ? (
                        <CheckSquare className="h-4 w-4 shrink-0 text-accent" />
                      ) : (
                        <FileText className="h-4 w-4 shrink-0 text-muted" />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-ink">{item.title}</span>
                          <Badge color={item.databaseItemId ? 'blue' : 'slate'}>
                            {item.databaseItemId ? 'Task' : 'Tài liệu'}
                          </Badge>
                        </div>
                        <p className="text-xs text-muted">
                          Xóa lúc: {new Date(item.deletedAt).toLocaleString('vi-VN')}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {canRestore && (
                        <button
                          type="button"
                          onClick={() => restorePageMutation.mutate(item.id)}
                          disabled={restorePageMutation.isPending}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:border-accent hover:text-accent disabled:opacity-50"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>Khôi phục</span>
                        </button>
                      )}
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => {
                            setErrorMsg(null);
                            setConfirmDeleteTarget({ kind: 'page', id: item.id, label: item.title });
                          }}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-danger/30 bg-danger-soft px-3 py-1.5 text-xs font-medium text-danger hover:bg-[var(--color-danger-hover)]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Xóa vĩnh viễn</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {confirmDeleteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Xác nhận xóa vĩnh viễn"
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[var(--color-backdrop)] p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setConfirmDeleteTarget(null);
              setErrorMsg(null);
            }
          }}
        >
          <div
            ref={deleteDialogRef}
            className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-xl border border-line bg-bg p-5 shadow-xl"
          >
            <h2 className="text-base font-semibold text-ink">Xác nhận xóa vĩnh viễn?</h2>
            <p className="mt-1.5 text-sm text-muted">
              {confirmDeleteTarget.kind === 'database'
                ? `Hành động này không thể hoàn tác. Bảng công việc "${confirmDeleteTarget.label}" và toàn bộ task bên trong sẽ bị xóa khỏi PostgreSQL.`
                : 'Hành động này không thể hoàn tác. Dữ liệu tài liệu và bình luận đi kèm sẽ bị xóa khỏi PostgreSQL.'}
            </p>
            {errorMsg && (
              <div
                role="alert"
                className="mt-3 flex items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger"
              >
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setConfirmDeleteTarget(null);
                  setErrorMsg(null);
                }}
                className="rounded-lg border border-line px-3.5 py-2 text-sm font-medium text-muted hover:bg-surface-hover"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={permanentDeleteMutation.isPending}
                onClick={() => permanentDeleteMutation.mutate(confirmDeleteTarget)}
                className="rounded-lg bg-danger px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
              >
                Xóa vĩnh viễn
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmEmptyTrash && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Xác nhận dọn sạch thùng rác"
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[var(--color-backdrop)] p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setConfirmEmptyTrash(false);
              setErrorMsg(null);
            }
          }}
        >
          <div
            ref={emptyDialogRef}
            className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-xl border border-line bg-bg p-5 shadow-xl"
          >
            <h2 className="text-base font-semibold text-ink">Xác nhận dọn sạch thùng rác?</h2>
            <p className="mt-1.5 text-sm text-muted">
              Toàn bộ {totalTrashed} mục trong thùng rác sẽ bị xóa vĩnh viễn khỏi hệ thống và không thể khôi phục.
            </p>
            {errorMsg && (
              <div
                role="alert"
                className="mt-3 flex items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger"
              >
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setConfirmEmptyTrash(false);
                  setErrorMsg(null);
                }}
                className="rounded-lg border border-line px-3.5 py-2 text-sm font-medium text-muted hover:bg-surface-hover"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={emptyTrashMutation.isPending}
                onClick={() => emptyTrashMutation.mutate()}
                className="rounded-lg bg-danger px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
              >
                Dọn sạch thùng rác
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
