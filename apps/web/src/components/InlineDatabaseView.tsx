import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { QueryClientContext, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useInRouterContext } from 'react-router-dom';
import {
  AlertCircle,
  CalendarDays,
  CalendarRange,
  ExternalLink,
  Kanban,
  LayoutGrid,
  List,
  MessageSquare,
  Plus,
  RefreshCw,
  Table2,
  Trash2,
  X
} from 'lucide-react';
import type {
  DatabaseViewCalendarMode,
  DatabaseViewGalleryCover,
  DatabaseViewType
} from '@teamdesk/shared';
import {
  ApiClientError,
  api,
  type DatabasePayloadDto,
  type DatabasePropertyDto,
  type DatabaseViewDto,
  type MemberDto,
  type SelectOptionDto,
  type SidebarDatabaseDto
} from '../lib/api';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { renderNodeIcon } from './AppShell';
import { Badge, type BadgeColor } from './Badge';
import { CalendarView, type CalendarReschedulePatch } from './CalendarView';
import { GalleryView } from './GalleryView';
import { SidePeekDrawer } from './SidePeekDrawer';
import { TimelineView } from './TimelineView';
import { PropertyValueChip } from './database/PropertyValueChip';
import { CORE_PROPERTY_LABELS, resolveVisiblePropertyKeys } from './database/viewUtils';

type InlineDatabaseItem = DatabasePayloadDto['items'][number];

type InlineLayout = DatabaseViewType;

export interface InlineDatabaseViewProps {
  databaseId: string;
  initialViewId?: string | null;
  fallbackDatabase?: Pick<SidebarDatabaseDto, 'id' | 'name' | 'icon'>;
  editable?: boolean;
  onRemove?: () => void;
  onSelectViewId?: (viewId: string) => void;
  onNavigate?: (path: string) => void;
}

const DEFAULT_STATUS_OPTIONS: SelectOptionDto[] = [
  { key: 'todo', label: 'Cần làm', color: 'slate' },
  { key: 'in_progress', label: 'Đang làm', color: 'blue' },
  { key: 'in_review', label: 'Chờ duyệt', color: 'amber' },
  { key: 'done', label: 'Hoàn thành', color: 'emerald' }
];

const DEFAULT_PRIORITY_OPTIONS: SelectOptionDto[] = [
  { key: 'low', label: 'Thấp', color: 'slate' },
  { key: 'medium', label: 'Trung bình', color: 'blue' },
  { key: 'high', label: 'Cao', color: 'amber' },
  { key: 'urgent', label: 'Khẩn cấp', color: 'rose' }
];

const VALID_BADGE_COLORS = new Set<string>(['slate', 'blue', 'amber', 'purple', 'emerald', 'rose']);

function toBadgeColor(color: string | undefined): BadgeColor {
  return color && VALID_BADGE_COLORS.has(color) ? (color as BadgeColor) : 'slate';
}

const SAFE_DATABASE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

function isSafeDatabaseId(id: unknown): id is string {
  return typeof id === 'string' && SAFE_DATABASE_ID_REGEX.test(id);
}

function DatabaseTitleLink({
  databaseId,
  name,
  icon,
  inRouter,
  onNavigate
}: {
  databaseId: string;
  name: string;
  icon: string | null | undefined;
  inRouter: boolean;
  onNavigate?: (path: string) => void;
}) {
  const path = `/databases/${encodeURIComponent(databaseId)}`;
  const content = (
    <>
      <span aria-hidden="true" className="shrink-0 text-accent">
        {renderNodeIcon(icon, 'database', 'h-4 w-4 shrink-0 text-accent') ?? (
          <Kanban className="h-4 w-4 shrink-0 text-accent" />
        )}
      </span>
      <span className="truncate">{name}</span>
    </>
  );

  if (inRouter) {
    return (
      <Link
        to={path}
        className="inline-flex min-w-0 items-center gap-2 text-sm font-semibold text-ink transition-colors hover:text-accent"
      >
        {content}
      </Link>
    );
  }

  return (
    <a
      href={path}
      onClick={(e) => {
        if (onNavigate) {
          e.preventDefault();
          onNavigate(path);
        }
      }}
      className="inline-flex min-w-0 items-center gap-2 text-sm font-semibold text-ink transition-colors hover:text-accent"
    >
      {content}
    </a>
  );
}

function InlineDatabaseViewInner({
  databaseId,
  initialViewId,
  fallbackDatabase,
  editable = false,
  onRemove,
  onSelectViewId,
  onNavigate,
  inRouter
}: InlineDatabaseViewProps & { inRouter: boolean }) {
  const queryClient = useQueryClient();
  const session = useWorkspaceStore((s) => s.session);
  const canWriteRole = session?.role === 'admin' || session?.role === 'member';

  const [activeLayout, setActiveLayout] = useState<InlineLayout>('table');
  const [activeViewId, setActiveViewId] = useState<string | null>(initialViewId ?? null);
  const hasHydratedInitialViewRef = useRef(false);
  const lastInitialViewIdPropRef = useRef<string | null | undefined>(undefined);
  const pendingEchoViewIdsRef = useRef<string[]>([]);
  const echoEpochRef = useRef<number>(0);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [creatingTask, setCreatingTask] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [scopedOverrides, setScopedOverrides] = useState<{
    scopeKey: string;
    timelineShowTable?: boolean;
    calendarMode?: DatabaseViewCalendarMode;
    galleryCover?: DatabaseViewGalleryCover;
  }>({ scopeKey: '' });

  const dbQuery = useQuery({
    queryKey: ['database', databaseId, 'inline'],
    queryFn: () => api.getDatabase(databaseId, { limit: 50 }),
    enabled: isSafeDatabaseId(databaseId),
    retry: false
  });

  const db = dbQuery.data?.database ?? null;
  const dbName = db?.name || fallbackDatabase?.name || 'Bảng công việc';
  const dbIcon = db?.icon ?? fallbackDatabase?.icon ?? 'kanban';

  const properties: DatabasePropertyDto[] = Array.isArray(dbQuery.data?.properties)
    ? dbQuery.data.properties
    : [];
  const views: DatabaseViewDto[] = Array.isArray(dbQuery.data?.views) ? dbQuery.data.views : [];
  const items: InlineDatabaseItem[] = Array.isArray(dbQuery.data?.items) ? dbQuery.data.items : [];

  const normalizedInitialViewId = initialViewId ?? null;

  useEffect(() => {
    if (views.length === 0) return;

    const isInitialHydration = !hasHydratedInitialViewRef.current;
    const initialViewPropChanged = normalizedInitialViewId !== lastInitialViewIdPropRef.current;

    if (!isInitialHydration && !initialViewPropChanged) return;

    // Ignore our own viewId(s) echoed back from parent (e.g., LinkedDatabaseBlock.updateAttributes via TipTap queueMicrotask)
    const echoIdx =
      normalizedInitialViewId !== null
        ? pendingEchoViewIdsRef.current.lastIndexOf(normalizedInitialViewId)
        : -1;
    if (!isInitialHydration && echoIdx !== -1) {
      pendingEchoViewIdsRef.current.splice(0, echoIdx + 1);
      lastInitialViewIdPropRef.current = normalizedInitialViewId;
      return;
    }

    pendingEchoViewIdsRef.current = [];
    echoEpochRef.current += 1;

    const matched = normalizedInitialViewId
      ? views.find((v) => v.id === normalizedInitialViewId)
      : undefined;

    if (matched) {
      setActiveViewId(matched.id);
      setActiveLayout(matched.type);
    } else {
      const fallbackView = views.find((v) => v.type === 'table') ?? views[0] ?? null;
      setActiveViewId(fallbackView ? fallbackView.id : null);
      setActiveLayout(fallbackView ? fallbackView.type : 'table');
    }

    setScopedOverrides({ scopeKey: '' });

    hasHydratedInitialViewRef.current = true;
    lastInitialViewIdPropRef.current = normalizedInitialViewId;
  }, [normalizedInitialViewId, views]);

  const activeViewObj = useMemo(() => {
    if (activeViewId) {
      const exact = views.find((v) => v.id === activeViewId);
      if (exact && exact.type === activeLayout) return exact;
    }
    return null;
  }, [views, activeViewId, activeLayout]);

  const overrideScopeKey = `${databaseId}:${activeViewObj?.id ?? ''}:${activeLayout}`;
  const activeOverrides =
    scopedOverrides.scopeKey === overrideScopeKey ? scopedOverrides : null;

  const resolvedTimelineShowTable =
    activeOverrides?.timelineShowTable ?? activeViewObj?.configJson?.timelineShowTable ?? true;
  const resolvedCalendarMode: DatabaseViewCalendarMode =
    activeOverrides?.calendarMode ?? activeViewObj?.configJson?.calendarMode ?? 'month';
  const resolvedGalleryCover: DatabaseViewGalleryCover =
    activeOverrides?.galleryCover ?? activeViewObj?.configJson?.galleryCover ?? 'cover';

  const visibleKeys = useMemo(
    () =>
      resolveVisiblePropertyKeys(activeViewObj?.visiblePropertyKeys, properties, {
        defaultKeys: ['status', 'priority', 'assignee', 'due_date']
      }),
    [activeViewObj?.visiblePropertyKeys, properties]
  );

  const hasVisibleCustomPersonProp = useMemo(
    () =>
      visibleKeys.some((k) => {
        const prop = properties.find((p) => !p.isSystem && p.key === k);
        return prop?.type === 'person';
      }),
    [visibleKeys, properties]
  );

  // Lazy load members when SidePeekDrawer is opened OR when a custom person column is visible
  const membersQuery = useQuery({
    queryKey: ['members'],
    queryFn: () => api.listMembers(),
    enabled: Boolean(selectedItemId) || hasVisibleCustomPersonProp
  });
  const members: MemberDto[] = Array.isArray(membersQuery.data?.items) ? membersQuery.data.items : [];

  const propByKey = useMemo(() => new Map(properties.map((p) => [p.key, p])), [properties]);

  const statusOptions = useMemo<SelectOptionDto[]>(() => {
    const prop = properties.find((p) => p.key === 'status' || p.type === 'status');
    const opts = prop?.configJson?.options;
    return Array.isArray(opts) && opts.length > 0 ? opts : DEFAULT_STATUS_OPTIONS;
  }, [properties]);

  const priorityOptions = useMemo<SelectOptionDto[]>(() => {
    const prop = properties.find((p) => p.key === 'priority');
    const opts = prop?.configJson?.options;
    return Array.isArray(opts) && opts.length > 0 ? opts : DEFAULT_PRIORITY_OPTIONS;
  }, [properties]);

  const createItemMutation = useMutation({
    mutationFn: (payload: string | { title: string; startDate?: string; dueDate?: string }) => {
      const title = typeof payload === 'string' ? payload : payload.title;
      const startDate = typeof payload === 'string' ? undefined : payload.startDate;
      const dueDate = typeof payload === 'string' ? undefined : payload.dueDate;
      return api.createDatabaseItem(databaseId, {
        title,
        statusKey: statusOptions[0]?.key ?? 'todo',
        priorityKey: priorityOptions[1]?.key ?? priorityOptions[0]?.key ?? 'medium',
        ...(startDate !== undefined ? { startDate } : {}),
        ...(dueDate !== undefined ? { dueDate } : {})
      });
    },
    onSuccess: (res) => {
      setNewTaskTitle('');
      setCreatingTask(false);
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      if (inRouter && res?.item?.id) {
        setSelectedItemId(res.item.id);
      }
    },
    onError: (err) => {
      useWorkspaceStore.getState().pushToast({
        message: err instanceof ApiClientError ? err.message : 'Không thể tạo công việc mới.',
        variant: 'error'
      });
    }
  });

  const rescheduleItemMutation = useMutation({
    mutationFn: ({
      item,
      patch
    }: {
      item: InlineDatabaseItem;
      patch: CalendarReschedulePatch;
    }) =>
      api.updateDatabaseItem(databaseId, item.id, {
        rowVersion: item.rowVersion,
        ...(patch.startDate !== undefined ? { startDate: patch.startDate } : {}),
        ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {})
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
    },
    onError: (err) => {
      useWorkspaceStore.getState().pushToast({
        message: err instanceof ApiClientError ? err.message : 'Không thể cập nhật lịch công việc.',
        variant: 'error'
      });
    }
  });

  const handleLayoutChange = (layout: InlineLayout) => {
    if (layout === activeLayout) return;
    setActiveLayout(layout);
    const matched = views.find((v) => v.type === layout);
    setActiveViewId(matched ? matched.id : null);
    setScopedOverrides({ scopeKey: '' });
    if (matched && editable && onSelectViewId) {
      const queue = pendingEchoViewIdsRef.current;
      const lastExpected =
        queue.length > 0 ? queue[queue.length - 1] : lastInitialViewIdPropRef.current;
      if (matched.id !== lastExpected) {
        queue.push(matched.id);
        if (queue.length > 16) queue.shift();
        echoEpochRef.current += 1;
        if (matched.id === lastInitialViewIdPropRef.current) {
          const epoch = echoEpochRef.current;
          const settledViewId = matched.id;
          queueMicrotask(() => {
            if (
              echoEpochRef.current === epoch &&
              lastInitialViewIdPropRef.current === settledViewId
            ) {
              pendingEchoViewIdsRef.current = [];
            }
          });
        }
      }
      onSelectViewId(matched.id);
    }
  };

  const handleOpenItem = (item: InlineDatabaseItem) => {
    if (inRouter) {
      setSelectedItemId(item.id);
    } else if (onNavigate && item.pageId) {
      onNavigate(`/pages/${item.pageId}`);
    }
  };

  const handleQuickCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newTaskTitle.trim();
    if (!trimmed || createItemMutation.isPending) return;
    createItemMutation.mutate(trimmed);
  };

  const errorStatus = dbQuery.error instanceof ApiClientError ? dbQuery.error.status : null;
  const orderedItemIds = useMemo(() => items.map((i) => i.id), [items]);

  return (
    <div
      data-testid="inline-database-view"
      data-database-id={databaseId}
      className="min-w-0 max-w-full overflow-hidden rounded-xl border border-line bg-bg shadow-xs"
    >
      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface/70 px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <DatabaseTitleLink
            databaseId={databaseId}
            name={dbName}
            icon={dbIcon}
            inRouter={inRouter}
            onNavigate={onNavigate}
          />
          {!dbQuery.isLoading && !dbQuery.isError && (
            <span className="shrink-0 rounded-full bg-surface px-1.5 py-0.5 text-[11px] font-medium text-muted tabular-nums">
              {items.length}
            </span>
          )}
        </div>

        <div className="flex max-w-full flex-wrap items-center gap-1">
          {/* 6-Layout Switcher (Table / Board / List / Timeline / Calendar / Gallery) */}
          <div
            role="tablist"
            aria-label="Chế độ xem bảng nhúng"
            className="inline-flex max-w-full items-center overflow-x-auto rounded-lg border border-line bg-bg p-0.5"
          >
            {(
              [
                { id: 'table', label: 'Bảng', icon: Table2 },
                { id: 'board', label: 'Kanban', icon: Kanban },
                { id: 'list', label: 'Danh sách', icon: List },
                { id: 'timeline', label: 'Timeline', icon: CalendarRange },
                { id: 'calendar', label: 'Lịch', icon: CalendarDays },
                { id: 'gallery', label: 'Thư viện', icon: LayoutGrid }
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = activeLayout === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-label={tab.label}
                  title={tab.label}
                  aria-selected={active}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleLayoutChange(tab.id)}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                    active
                      ? 'bg-accent-soft text-accent'
                      : 'text-muted hover:bg-surface-hover hover:text-ink'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="hidden sm:inline">{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Quick Create Task trigger */}
          {canWriteRole && Boolean(db) && !dbQuery.isError && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setCreatingTask((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md bg-accent px-2 py-1 text-xs font-medium text-white transition-colors hover:bg-accent-hover"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Tạo mới</span>
            </button>
          )}

          {/* Open full database page */}
          {inRouter ? (
            <Link
              to={`/databases/${encodeURIComponent(databaseId)}`}
              aria-label="Mở bảng đầy đủ"
              title="Mở bảng đầy đủ"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          ) : (
            <a
              href={`/databases/${encodeURIComponent(databaseId)}`}
              aria-label="Mở bảng đầy đủ"
              title="Mở bảng đầy đủ"
              onClick={(e) => {
                if (onNavigate) {
                  e.preventDefault();
                  onNavigate(`/databases/${encodeURIComponent(databaseId)}`);
                }
              }}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          )}

          {/* Remove embed button (editable linkedDatabase blocks only) */}
          {editable && onRemove && (
            <button
              type="button"
              aria-label="Gỡ bảng nhúng"
              title="Gỡ bảng nhúng"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onRemove}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-danger-soft hover:text-danger"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Inline quick-create bar */}
      {creatingTask && canWriteRole && Boolean(db) && (
        <form
          onSubmit={handleQuickCreateSubmit}
          className="flex flex-wrap items-center gap-2 border-b border-line bg-surface/40 px-3 py-2"
        >
          <input
            autoFocus
            type="text"
            value={newTaskTitle}
            onChange={(e) => setNewTaskTitle(e.target.value)}
            placeholder="Nhập tiêu đề công việc mới..."
            aria-label="Tiêu đề công việc mới"
            className="min-w-[160px] flex-1 rounded-md border border-line bg-bg px-2.5 py-1 text-xs text-ink focus:border-accent focus:outline-none"
          />
          <button
            type="submit"
            disabled={!newTaskTitle.trim() || createItemMutation.isPending}
            className="rounded-md bg-accent px-2.5 py-1 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {createItemMutation.isPending ? 'Đang tạo...' : 'Thêm'}
          </button>
          <button
            type="button"
            aria-label="Hủy tạo công việc"
            onClick={() => {
              setCreatingTask(false);
              setNewTaskTitle('');
            }}
            className="inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-surface-hover hover:text-ink"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </form>
      )}

      {/* Body */}
      {dbQuery.isLoading ? (
        <div className="space-y-2 p-3" aria-busy="true">
          <div className="h-6 w-full animate-pulse rounded bg-surface" />
          <div className="h-6 w-5/6 animate-pulse rounded bg-surface" />
          <div className="h-6 w-2/3 animate-pulse rounded bg-surface" />
        </div>
      ) : dbQuery.isError ? (
        <div className="flex flex-wrap items-center justify-between gap-2 p-4 text-xs text-muted">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
            <span>
              {errorStatus === 404
                ? 'Bảng công việc này đã bị xóa hoặc không tồn tại.'
                : errorStatus === 403
                  ? 'Bạn không có quyền xem bảng công việc này.'
                  : 'Không thể tải bảng công việc.'}
            </span>
          </div>
          {errorStatus !== 404 && errorStatus !== 403 && (
            <button
              type="button"
              onClick={() => void dbQuery.refetch()}
              className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink hover:bg-surface-hover"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              <span>Thử lại</span>
            </button>
          )}
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-5 text-xs text-muted">
          <span>Chưa có công việc nào trong bảng này.</span>
          {canWriteRole && Boolean(db) && !creatingTask && (
            <button
              type="button"
              onClick={() => setCreatingTask(true)}
              className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink hover:bg-surface-hover"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Tạo công việc đầu tiên</span>
            </button>
          )}
        </div>
      ) : activeLayout === 'table' ? (
        <div className="max-w-full overflow-x-auto">
          <table className="w-full min-w-[420px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-line bg-surface/50 text-[11px] font-semibold text-muted">
                <th className="px-3 py-2">Công việc</th>
                {visibleKeys.map((key) => {
                  const prop = propByKey.get(key);
                  const colLabel = prop?.name || CORE_PROPERTY_LABELS[key] || key;
                  return (
                    <th key={key} data-col-key={key} className="whitespace-nowrap px-3 py-2">
                      {colLabel}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {items.map((item) => (
                <tr
                  key={item.id}
                  className="transition-colors hover:bg-surface-hover/60"
                >
                  <td className="max-w-[260px] px-3 py-2 font-medium text-ink">
                    <button
                      type="button"
                      onClick={() => handleOpenItem(item)}
                      className="block w-full truncate text-left text-ink transition-colors hover:text-accent"
                    >
                      {item.title}
                    </button>
                  </td>
                  {visibleKeys.map((key) => (
                    <td key={key} className="px-3 py-2">
                      <PropertyValueChip
                        item={item}
                        propertyKey={key}
                        properties={properties}
                        statusOptions={statusOptions}
                        priorityOptions={priorityOptions}
                        members={members}
                        showAssigneeName
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : activeLayout === 'board' ? (
        <div className="flex max-w-full gap-2.5 overflow-x-auto p-3">
          {statusOptions.map((col) => {
            const colColor = toBadgeColor(col.color);
            const colItems = items.filter((item) => item.statusKey === col.key);
            const boardCardKeys = visibleKeys.filter((k) => k !== 'status');
            return (
              <div
                key={col.key}
                className="flex w-56 shrink-0 flex-col rounded-lg border border-line bg-surface/60"
              >
                <div className="flex items-center justify-between gap-2 border-b border-line px-2.5 py-2">
                  <Badge color={colColor}>{col.label}</Badge>
                  <span className="text-[11px] font-medium text-muted tabular-nums">{colItems.length}</span>
                </div>
                <div className="space-y-1.5 p-2">
                  {colItems.length === 0 ? (
                    <div className="py-3 text-center text-[11px] text-muted">Trống</div>
                  ) : (
                    colItems.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleOpenItem(item)}
                        className="w-full rounded-lg border border-line bg-bg p-2.5 text-left transition-colors hover:border-border-ui hover:bg-surface-hover/50"
                      >
                        <div className="line-clamp-2 text-xs font-medium text-ink">{item.title}</div>
                        {(boardCardKeys.length > 0 || (item.openCommentCount ?? 0) > 0) && (
                          <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {boardCardKeys.map((key) => (
                                <PropertyValueChip
                                  key={key}
                                  item={item}
                                  propertyKey={key}
                                  properties={properties}
                                  statusOptions={statusOptions}
                                  priorityOptions={priorityOptions}
                                  members={members}
                                  compact
                                />
                              ))}
                            </div>
                            {(item.openCommentCount ?? 0) > 0 && (
                              <span className="inline-flex items-center gap-0.5 text-[11px] text-muted tabular-nums">
                                <MessageSquare className="h-3 w-3" aria-hidden="true" />
                                {item.openCommentCount}
                              </span>
                            )}
                          </div>
                        )}
                      </button>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : activeLayout === 'list' ? (
        <div className="divide-y divide-line">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => handleOpenItem(item)}
              className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-surface-hover/60"
            >
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-ink">{item.title}</span>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-[11px] text-muted">
                {visibleKeys.map((key) => (
                  <PropertyValueChip
                    key={key}
                    item={item}
                    propertyKey={key}
                    properties={properties}
                    statusOptions={statusOptions}
                    priorityOptions={priorityOptions}
                    members={members}
                    compact
                  />
                ))}
              </div>
            </button>
          ))}
        </div>
      ) : activeLayout === 'timeline' ? (
        <div className="p-2">
          <TimelineView
            items={items}
            statusOptions={statusOptions}
            priorityOptions={priorityOptions}
            properties={properties}
            members={members}
            visiblePropertyKeys={visibleKeys}
            canWrite={canWriteRole}
            showTable={resolvedTimelineShowTable}
            onToggleShowTable={(next) =>
              setScopedOverrides((prev) => ({
                ...(prev.scopeKey === overrideScopeKey ? prev : { scopeKey: overrideScopeKey }),
                timelineShowTable: next
              }))
            }
            onSelectItem={(itemId) => {
              const found = items.find((i) => i.id === itemId);
              if (found) handleOpenItem(found);
            }}
            onScheduleItem={
              canWriteRole
                ? (item, startDate, dueDate) =>
                    rescheduleItemMutation.mutateAsync({
                      item,
                      patch: { startDate, dueDate }
                    })
                : undefined
            }
          />
        </div>
      ) : activeLayout === 'calendar' ? (
        <div className="p-2">
          <CalendarView
            items={items}
            properties={properties}
            statusOptions={statusOptions}
            priorityOptions={priorityOptions}
            members={members}
            visiblePropertyKeys={visibleKeys}
            canWrite={canWriteRole}
            calendarMode={resolvedCalendarMode}
            onChangeCalendarMode={(next) =>
              setScopedOverrides((prev) => ({
                ...(prev.scopeKey === overrideScopeKey ? prev : { scopeKey: overrideScopeKey }),
                calendarMode: next
              }))
            }
            onSelectItem={(itemId) => {
              const found = items.find((i) => i.id === itemId);
              if (found) handleOpenItem(found);
            }}
            onRescheduleItem={
              canWriteRole
                ? (item, patch) => rescheduleItemMutation.mutateAsync({ item, patch })
                : undefined
            }
            onQuickCreateOnDate={
              canWriteRole
                ? (title, dateIso) =>
                    createItemMutation.mutateAsync({
                      title,
                      startDate: dateIso,
                      dueDate: dateIso
                    })
                : undefined
            }
          />
        </div>
      ) : (
        <div className="p-3">
          <GalleryView
            items={items}
            properties={properties}
            statusOptions={statusOptions}
            priorityOptions={priorityOptions}
            members={members}
            visiblePropertyKeys={visibleKeys}
            canWrite={canWriteRole}
            galleryCover={resolvedGalleryCover}
            onChangeGalleryCover={(next) =>
              setScopedOverrides((prev) => ({
                ...(prev.scopeKey === overrideScopeKey ? prev : { scopeKey: overrideScopeKey }),
                galleryCover: next
              }))
            }
            onSelectItem={(itemId) => {
              const found = items.find((i) => i.id === itemId);
              if (found) handleOpenItem(found);
            }}
            onQuickCreate={
              canWriteRole
                ? (title) => createItemMutation.mutateAsync(title)
                : undefined
            }
          />
        </div>
      )}

      {/* Portaled SidePeekDrawer so host ProseMirror never intercepts drawer input/Escape */}
      {selectedItemId &&
        inRouter &&
        typeof document !== 'undefined' &&
        createPortal(
          <SidePeekDrawer
            databaseId={databaseId}
            itemId={selectedItemId}
            statusOptions={statusOptions}
            priorityOptions={priorityOptions}
            members={members}
            properties={properties}
            canWrite={canWriteRole}
            orderedItemIds={orderedItemIds}
            onSelectItem={(nextId) => setSelectedItemId(nextId)}
            onClose={() => setSelectedItemId(null)}
          />,
          document.body
        )}
    </div>
  );
}

export function InlineDatabaseView(props: InlineDatabaseViewProps) {
  const queryClient = useContext(QueryClientContext);
  const inRouter = useInRouterContext();

  // Fail closed on empty, non-string, path-traversal, or malformed databaseId (zero links & zero API fetch)
  if (!isSafeDatabaseId(props.databaseId)) {
    return (
      <div
        data-testid="inline-database-view"
        className="flex min-w-0 max-w-full items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3 py-2.5 text-xs text-muted"
      >
        <span className="flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          <span>Khối bảng công việc nhúng không hợp lệ.</span>
        </span>
        {props.editable && props.onRemove && (
          <button
            type="button"
            aria-label="Gỡ bảng nhúng"
            title="Gỡ bảng nhúng"
            onMouseDown={(e) => e.preventDefault()}
            onClick={props.onRemove}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-danger-soft hover:text-danger"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
    );
  }

  // Standalone <BlockEditor> renders without QueryClientProvider degrade cleanly to a static header card
  if (!queryClient) {
    const dbName = props.fallbackDatabase?.name || 'Bảng công việc';
    return (
      <div
        data-testid="inline-database-view"
        data-database-id={props.databaseId}
        className="flex min-w-0 max-w-full items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3 py-2.5"
      >
        <DatabaseTitleLink
          databaseId={props.databaseId}
          name={dbName}
          icon={props.fallbackDatabase?.icon}
          inRouter={inRouter}
          onNavigate={props.onNavigate}
        />
        {props.editable && props.onRemove && (
          <button
            type="button"
            aria-label="Gỡ bảng nhúng"
            title="Gỡ bảng nhúng"
            onMouseDown={(e) => e.preventDefault()}
            onClick={props.onRemove}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-danger-soft hover:text-danger"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
    );
  }

  return <InlineDatabaseViewInner key={props.databaseId} {...props} inRouter={inRouter} />;
}
