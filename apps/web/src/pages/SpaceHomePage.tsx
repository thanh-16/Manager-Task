import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowRight,
  Globe,
  KeyRound,
  LayoutTemplate,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Settings2
} from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { BUILTIN_TEMPLATES, type WorkspaceTemplateDto } from '@teamdesk/shared';
import { SpaceFormModal, renderNodeIcon } from '../components/AppShell';
import { Badge } from '../components/Badge';
import { TemplateGalleryModal } from '../components/TemplateGalleryModal';
import { ApiClientError, api, extractAppliedPageId } from '../lib/api';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

const PAGE_STARTER_TEMPLATES = BUILTIN_TEMPLATES.filter((t) => t.kind === 'page').slice(0, 4);

export function SpaceHomePage() {
  const { spaceId } = useParams();
  const session = useWorkspaceStore((s) => s.session);
  const activeSpaceId = useWorkspaceStore((s) => s.activeSpaceId);
  const setActiveSpaceId = useWorkspaceStore((s) => s.setActiveSpaceId);
  const setCommandPaletteOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);

  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const canWrite = session?.role === 'admin' || session?.role === 'member';
  const isAdmin = session?.role === 'admin';

  const [pageError, setPageError] = useState<string | null>(null);
  const [editSpaceOpen, setEditSpaceOpen] = useState(false);
  const [templateGalleryOpen, setTemplateGalleryOpen] = useState(false);
  const [applyingTemplateId, setApplyingTemplateId] = useState<string | null>(null);

  const spacesQuery = useQuery({
    queryKey: ['spaces'],
    queryFn: () => api.listSpaces()
  });

  const spaces = spacesQuery.data?.items ?? [];
  const validActiveSpaceId =
    activeSpaceId && (spaces.length === 0 || spaces.some((s) => s.id === activeSpaceId))
      ? activeSpaceId
      : (spaces[0]?.id ?? null);
  const targetSpaceId = spaceId || validActiveSpaceId;

  useEffect(() => {
    if (!spaceId || spaceId === activeSpaceId) return;
    if (spacesQuery.isSuccess && !spaces.some((s) => s.id === spaceId)) {
      return;
    }
    setActiveSpaceId(spaceId);
  }, [spaceId, activeSpaceId, spacesQuery.isSuccess, spaces, setActiveSpaceId]);

  const treeQuery = useQuery({
    queryKey: ['space-tree', targetSpaceId],
    queryFn: () => api.getSpaceTree(targetSpaceId!),
    enabled: Boolean(targetSpaceId)
  });

  const space = treeQuery.data?.space;
  const spaceMemberUserIds = treeQuery.data?.memberUserIds;
  const editInitialSpace = useMemo(() => {
    if (!space) return undefined;
    return { ...space, memberUserIds: spaceMemberUserIds };
  }, [space, spaceMemberUserIds]);

  const createPageMutation = useMutation({
    mutationFn: () =>
      api.createPage({ spaceId: targetSpaceId!, title: 'Tài liệu mới' }),
    onSuccess: (data) => {
      setPageError(null);
      void queryClient.invalidateQueries({ queryKey: ['space-tree', targetSpaceId] });
      navigate(`/pages/${data.page.id}`);
    },
    onError: (err) => {
      setPageError(err instanceof ApiClientError ? err.message : 'Tạo trang mới thất bại.');
    }
  });

  const applyStarterMutation = useMutation({
    mutationFn: (tpl: WorkspaceTemplateDto) =>
      api.applyTemplate(tpl.id, { spaceId: targetSpaceId! }),
    onMutate: (tpl) => {
      setPageError(null);
      setApplyingTemplateId(tpl.id);
    },
    onSuccess: (res) => {
      setPageError(null);
      void queryClient.invalidateQueries({ queryKey: ['space-tree', targetSpaceId] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      const newPageId = extractAppliedPageId(res);
      if (newPageId) {
        navigate(`/pages/${newPageId}`);
      }
    },
    onError: (err) => {
      setPageError(err instanceof ApiClientError ? err.message : 'Khởi tạo từ mẫu thất bại.');
    },
    onSettled: () => {
      setApplyingTemplateId(null);
    }
  });

  if (spacesQuery.isLoading || (Boolean(targetSpaceId) && treeQuery.isLoading)) {
    return (
      <div className="mx-auto max-w-5xl px-6 py-10 space-y-6">
        <div className="h-9 w-64 animate-pulse rounded-lg bg-surface" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div className="h-28 animate-pulse rounded-xl bg-surface" />
          <div className="h-28 animate-pulse rounded-xl bg-surface" />
          <div className="h-28 animate-pulse rounded-xl bg-surface" />
        </div>
      </div>
    );
  }

  if (spacesQuery.isError || treeQuery.isError) {
    const err = treeQuery.error || spacesQuery.error;
    const message =
      err instanceof ApiClientError
        ? err.message
        : 'Không thể tải dữ liệu không gian làm việc.';
    return (
      <div className="mx-auto max-w-lg px-6 py-16">
        <div
          role="alert"
          className="rounded-xl border border-danger/30 bg-danger-soft p-6 text-center space-y-3"
        >
          <AlertCircle className="mx-auto h-8 w-8 text-danger" />
          <h1 className="text-lg font-semibold text-ink">Không thể mở không gian này</h1>
          <p className="text-sm text-danger">{message}</p>
          <div className="flex flex-wrap justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => {
                void spacesQuery.refetch();
                if (targetSpaceId) void treeQuery.refetch();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-bg px-3.5 py-2 text-xs font-semibold text-ink hover:bg-surface"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Thử lại</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveSpaceId(null);
                navigate('/');
              }}
              className="rounded-lg bg-accent px-3.5 py-2 text-xs font-semibold text-white hover:bg-accent-hover"
            >
              Về không gian mặc định
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!targetSpaceId) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-8">
        <div className="rounded-xl border border-dashed border-line bg-surface p-8 text-center space-y-2">
          <h1 className="text-xl font-bold text-ink">{session?.workspace.name || 'TeamDesk'}</h1>
          <p className="text-sm text-muted">
            Workspace hiện chưa có không gian (Space) nào. Bấm nút dấu + ở mục Không gian (Space) bên thanh bên để tạo mới.
          </p>
        </div>
      </div>
    );
  }

  const pages = treeQuery.data?.pages ?? [];
  const databases = treeQuery.data?.databases ?? [];

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-8">
      <div className="mb-8 flex flex-wrap items-start justify-between gap-4 border-b border-line pb-6">
        <div className="min-w-0">
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs font-medium text-muted">
            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-line bg-surface text-ink">
              {renderNodeIcon(space?.icon, 'space', 'h-3.5 w-3.5 shrink-0')}
            </span>
            <span>Không gian làm việc</span>
            {space && (
              <Badge color={space.isPrivate ? 'amber' : 'slate'}>
                {space.isPrivate ? (
                  <>
                    <Lock aria-hidden="true" className="h-3 w-3" />
                    <span>Riêng tư</span>
                  </>
                ) : (
                  <>
                    <Globe aria-hidden="true" className="h-3 w-3" />
                    <span>Công khai</span>
                  </>
                )}
              </Badge>
            )}
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">{space?.name || 'TeamDesk HQ'}</h1>
          <p className="mt-1 text-sm text-muted">
            Tài liệu phân cấp, Kanban &amp; Timeline công việc và tích hợp Agent / MCP cho Antigravity.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            className="inline-flex min-h-[40px] sm:min-h-0 items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 py-2 text-sm font-medium text-ink transition-colors hover:bg-surface-hover"
          >
            <Search className="h-4 w-4 text-muted" strokeWidth={1.6} />
            <span>Tìm nhanh</span>
          </button>
          {isAdmin && space && (
            <button
              type="button"
              onClick={() => setEditSpaceOpen(true)}
              className="inline-flex min-h-[40px] sm:min-h-0 items-center gap-1.5 rounded-lg border border-line bg-bg px-3.5 py-2 text-sm font-medium text-ink transition-colors hover:bg-surface-hover"
            >
              <Settings2 className="h-4 w-4 text-muted" strokeWidth={1.6} />
              <span>Chỉnh sửa Space</span>
            </button>
          )}
          {canWrite && targetSpaceId && (
            <button
              type="button"
              onClick={() => createPageMutation.mutate()}
              disabled={createPageMutation.isPending}
              className="inline-flex min-h-[40px] sm:min-h-0 items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-50"
            >
              <Plus className="h-4 w-4" strokeWidth={1.75} />
              <span>Tạo trang mới</span>
            </button>
          )}
        </div>
      </div>

      {pageError && (
        <div
          role="alert"
          className="mb-6 flex items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{pageError}</span>
        </div>
      )}

      {/* Quick Start From Templates Section */}
      <section className="mb-8">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-muted">Khởi tạo nhanh từ mẫu</h2>
          <button
            type="button"
            onClick={() => setTemplateGalleryOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink"
          >
            <LayoutTemplate className="h-3.5 w-3.5" strokeWidth={1.6} />
            <span>Mở kho mẫu</span>
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {PAGE_STARTER_TEMPLATES.map((tpl) => {
            const isApplying = applyingTemplateId === tpl.id;
            return (
              <button
                key={tpl.id}
                type="button"
                disabled={!canWrite || applyStarterMutation.isPending}
                onClick={() => applyStarterMutation.mutate(tpl)}
                className="group flex min-w-0 flex-col justify-between rounded-xl border border-line bg-bg p-4 text-left shadow-[0_1px_2px_rgba(47,45,40,0.04)] transition-colors transition-shadow hover:border-border-ui hover:bg-surface/40 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <div>
                  <div className="mb-2.5 flex items-center justify-between gap-2">
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-surface text-ink">
                      {renderNodeIcon(tpl.icon, 'page', 'h-4 w-4')}
                    </span>
                    <ArrowRight
                      aria-hidden="true"
                      className="h-3.5 w-3.5 text-muted opacity-0 transition-opacity group-hover:opacity-100"
                      strokeWidth={1.6}
                    />
                  </div>
                  <h3 className="text-sm font-medium text-ink group-hover:text-accent">
                    {isApplying ? 'Đang khởi tạo...' : tpl.name}
                  </h3>
                  <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted">
                    {tpl.description}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Task Databases Section */}
      <section className="mb-8">
        <h2 className="mb-3 text-sm font-medium text-muted">
          Bảng công việc (Kanban / Table / List / Timeline)
        </h2>
        {databases.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line bg-surface p-6 text-center text-sm text-muted">
            Chưa có bảng công việc trong Space này. Bấm dấu + ở mục Bảng công việc trên thanh bên để tạo mới.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {databases.map((db) => (
              <Link
                key={db.id}
                to={`/databases/${db.id}`}
                className="group min-w-0 rounded-xl border border-line bg-bg p-5 shadow-[0_1px_2px_rgba(47,45,40,0.04)] transition-colors transition-shadow hover:border-border-ui hover:shadow-[0_2px_6px_rgba(47,45,40,0.07)]"
              >
                <div className="mb-3 flex items-center gap-2.5">
                  <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-line bg-surface text-accent">
                    {renderNodeIcon(db.icon, 'database', 'h-4.5 w-4.5')}
                  </span>
                  <h3 className="truncate text-base font-medium text-ink transition-colors group-hover:text-accent">{db.name}</h3>
                </div>
                <p className="line-clamp-2 text-xs leading-relaxed text-muted">
                  {db.description || 'Bảng quản lý task hỗ trợ Kanban, Table, List, Timeline và Antigravity Agent Push.'}
                </p>
              </Link>
            ))}
          </div>
        )}
      </section>

      {/* Documents Section */}
      <section className="mb-8">
        <h2 className="mb-3 text-sm font-medium text-muted tabular-nums">
          Tài liệu trong không gian ({pages.length})
        </h2>
        {pages.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line bg-surface p-6 text-center text-sm text-muted">
            Chưa có tài liệu nào. Nhấn &ldquo;Tạo trang mới&rdquo; để bắt đầu viết đặc tả.
          </div>
        ) : (
          <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-bg">
            {pages.map((p) => (
              <Link
                key={p.id}
                to={`/pages/${p.id}`}
                className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-surface"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  {renderNodeIcon(p.icon, 'page', 'h-4 w-4 shrink-0 text-muted')}
                  <span className="truncate text-sm font-medium text-ink">{p.title}</span>
                  {p.isLocked && <Lock aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-warning" />}
                </div>
                <span className="shrink-0 text-xs text-muted tabular-nums">
                  {new Date(p.updatedAt).toLocaleDateString('vi-VN')}
                </span>
              </Link>
            ))}
          </div>
        )}
      </section>

      {/* Antigravity Agent Shortcut Card */}
      <section className="rounded-xl border border-line bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-ink text-bg">
              <KeyRound className="h-4 w-4" strokeWidth={1.6} />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-ink">Tích hợp đẩy Task tự động từ Antigravity &amp; MCP</h3>
              <p className="mt-0.5 text-xs text-muted">
                Tạo API Key phân quyền theo scope hoặc kết nối MCP Server để Antigravity đẩy đặc tả Markdown &amp; task thẳng vào Workspace theo thời gian thực.
              </p>
            </div>
          </div>
          <Link
            to="/settings/integrations"
            className="inline-flex min-h-[40px] sm:min-h-0 items-center rounded-lg border border-border-ui/70 bg-bg px-3.5 py-2 text-xs font-medium text-ink transition-colors hover:border-accent hover:text-accent"
          >
            Mở cài đặt Agent Keys
          </Link>
        </div>
      </section>

      {space && (
        <SpaceFormModal
          open={editSpaceOpen}
          mode="edit"
          initialSpace={editInitialSpace}
          onClose={() => setEditSpaceOpen(false)}
        />
      )}

      <TemplateGalleryModal
        open={templateGalleryOpen}
        initialKind="page"
        defaultSpaceId={targetSpaceId}
        onClose={() => setTemplateGalleryOpen(false)}
      />
    </div>
  );
}
