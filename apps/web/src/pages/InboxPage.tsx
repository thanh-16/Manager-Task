import React, { useMemo, useState } from 'react';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  AtSign,
  Bell,
  CalendarClock,
  Check,
  CheckCheck,
  Inbox,
  MailOpen,
  MessageSquareReply,
  UserCheck
} from 'lucide-react';
import {
  ApiClientError,
  api,
  type NotificationDto,
  type NotificationType
} from '../lib/api';
import { formatDateTimeUtc7, formatRelativeTimeVi } from '../lib/dateTime';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { Badge, getInitials, type BadgeColor } from '../components/Badge';
import { TopBarPortal } from '../components/TopBarContext';

const NOTIFICATIONS_PAGE_SIZE = 30;

const NOTIFICATION_TYPE_META: Record<
  NotificationType,
  {
    label: string;
    color: BadgeColor;
    icon: React.ComponentType<{ className?: string }>;
  }
> = {
  mention: { label: '@Nhắc đến', color: 'blue', icon: AtSign },
  task_assigned: { label: 'Giao việc', color: 'purple', icon: UserCheck },
  comment_reply: { label: 'Trả lời bình luận', color: 'emerald', icon: MessageSquareReply },
  due_soon: { label: 'Sắp đến hạn', color: 'amber', icon: CalendarClock }
};

const TYPE_FILTER_OPTIONS: Array<{ value: NotificationType | null; label: string }> = [
  { value: null, label: 'Tất cả' },
  { value: 'mention', label: '@Nhắc đến' },
  { value: 'task_assigned', label: 'Giao việc' },
  { value: 'comment_reply', label: 'Trả lời bình luận' },
  { value: 'due_soon', label: 'Sắp đến hạn' }
];

export function getNotificationTargetUrl(n: NotificationDto): string | null {
  if (n.databaseId && n.itemId) {
    return n.commentId
      ? `/databases/${n.databaseId}?item=${encodeURIComponent(n.itemId)}&comment=${encodeURIComponent(n.commentId)}`
      : `/databases/${n.databaseId}?item=${encodeURIComponent(n.itemId)}`;
  }
  if (n.pageId) {
    return n.commentId
      ? `/pages/${n.pageId}?comment=${encodeURIComponent(n.commentId)}`
      : `/pages/${n.pageId}`;
  }
  if (n.databaseId) {
    return `/databases/${n.databaseId}`;
  }
  return null;
}

export function InboxPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const session = useWorkspaceStore((s) => s.session);
  const workspaceId = session?.workspace.id ?? null;
  const userId = session?.user.id ?? null;

  const [statusTab, setStatusTab] = useState<'all' | 'unread'>('all');
  const [typeFilter, setTypeFilter] = useState<NotificationType | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const unreadOnly = statusTab === 'unread' ? true : undefined;

  const notificationsQuery = useInfiniteQuery({
    queryKey: ['notifications', 'list', workspaceId, userId, { unreadOnly, type: typeFilter }],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      api.listNotifications({
        ...(unreadOnly ? { unreadOnly: true } : {}),
        ...(typeFilter ? { type: typeFilter } : {}),
        limit: NOTIFICATIONS_PAGE_SIZE,
        offset: pageParam
      }),
    getNextPageParam: (lastPage, allPages) => {
      const lastItems = Array.isArray(lastPage?.notifications) ? lastPage.notifications : [];
      if (!lastPage?.hasMore || lastItems.length === 0) return undefined;
      return allPages.reduce(
        (sum, p) => sum + (Array.isArray(p?.notifications) ? p.notifications.length : 0),
        0
      );
    },
    enabled: Boolean(workspaceId && userId)
  });

  const notifications = useMemo(() => {
    const pages = notificationsQuery.data?.pages ?? [];
    const seen = new Set<string>();
    const list: NotificationDto[] = [];
    for (const page of pages) {
      const items = Array.isArray(page?.notifications) ? page.notifications : [];
      for (const n of items) {
        if (n && typeof n.id === 'string' && !seen.has(n.id)) {
          seen.add(n.id);
          list.push(n);
        }
      }
    }
    return list;
  }, [notificationsQuery.data?.pages]);

  const rawUnreadCount = notificationsQuery.data?.pages?.[0]?.unreadCount;
  const unreadCount =
    typeof rawUnreadCount === 'number' && Number.isFinite(rawUnreadCount)
      ? Math.max(0, Math.floor(rawUnreadCount))
      : notifications.filter((n) => !n.isRead).length;

  const markReadMutation = useMutation({
    mutationFn: ({ id, isRead }: { id: string; isRead: boolean }) =>
      api.markNotificationRead(id, { isRead }),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
    onError: (err) => {
      setActionError(
        err instanceof ApiClientError ? err.message : 'Không thể cập nhật trạng thái thông báo.'
      );
    }
  });

  const markAllReadMutation = useMutation({
    mutationFn: () => api.markAllNotificationsRead(),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
      useWorkspaceStore.getState().pushToast({
        message: 'Đã đánh dấu tất cả thông báo là đã đọc',
        variant: 'success'
      });
    },
    onError: (err) => {
      setActionError(
        err instanceof ApiClientError
          ? err.message
          : 'Không thể đánh dấu tất cả thông báo là đã đọc.'
      );
    }
  });

  function handleOpenNotification(n: NotificationDto) {
    const targetUrl = getNotificationTargetUrl(n);
    if (!n.isRead) {
      if (targetUrl) {
        if (workspaceId && userId) {
          queryClient.setQueryData<{ unreadCount: number }>(
            ['notifications', 'unread-count', workspaceId, userId],
            (prev) =>
              prev && typeof prev.unreadCount === 'number'
                ? { unreadCount: Math.max(0, prev.unreadCount - 1) }
                : prev
          );
        }
        void api
          .markNotificationRead(n.id, { isRead: true })
          .catch(() => undefined)
          .finally(() => {
            void queryClient.invalidateQueries({ queryKey: ['notifications'] });
          });
      } else {
        markReadMutation.mutate({ id: n.id, isRead: true });
      }
    }
    if (targetUrl) {
      navigate(targetUrl);
    }
  }

  return (
    <div className="min-h-full overflow-x-clip pb-12">
      <TopBarPortal
        left={
          <div className="flex min-w-0 items-center gap-2 text-sm font-semibold text-ink">
            <Inbox className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <span className="truncate">Hộp thư đến</span>
            {unreadCount > 0 && (
              <span
                data-testid="inbox-header-unread-count"
                className="hidden sm:inline-flex shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-semibold text-accent tabular-nums"
              >
                {unreadCount} chưa đọc
              </span>
            )}
          </div>
        }
        right={
          <button
            type="button"
            disabled={unreadCount === 0 || markAllReadMutation.isPending}
            onClick={() => markAllReadMutation.mutate()}
            className="inline-flex min-h-[34px] sm:min-h-0 shrink-0 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:border-accent hover:text-accent disabled:cursor-not-allowed disabled:opacity-45"
          >
            <CheckCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="whitespace-nowrap">Đánh dấu tất cả đã đọc</span>
          </button>
        }
      />

      <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-8 space-y-5">
        {/* Page Heading + Filters */}
        <div className="space-y-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-ink">Hộp thư đến</h1>
            <p className="mt-0.5 text-xs text-muted">
              Cập nhật khi bạn được nhắc đến, giao việc, trả lời bình luận hoặc có công việc sắp
              đến hạn.
            </p>
          </div>

          {/* Filter Tabs & Type Chips */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
            <div
              role="tablist"
              aria-label="Bộ lọc trạng thái thông báo"
              className="inline-flex rounded-lg border border-line bg-surface p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={statusTab === 'all'}
                onClick={() => setStatusTab('all')}
                className={`min-h-[34px] sm:min-h-0 rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  statusTab === 'all'
                    ? 'bg-bg text-ink shadow-xs'
                    : 'text-muted hover:text-ink'
                }`}
              >
                Tất cả
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={statusTab === 'unread'}
                onClick={() => setStatusTab('unread')}
                className={`min-h-[34px] sm:min-h-0 rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  statusTab === 'unread'
                    ? 'bg-bg text-ink shadow-xs'
                    : 'text-muted hover:text-ink'
                }`}
              >
                Chưa đọc{unreadCount > 0 ? ` (${unreadCount})` : ''}
              </button>
            </div>

            <div
              role="group"
              aria-label="Lọc theo loại thông báo"
              className="flex flex-wrap items-center gap-1.5"
            >
              {TYPE_FILTER_OPTIONS.map((opt) => {
                const active = typeFilter === opt.value;
                return (
                  <button
                    key={opt.value ?? 'all'}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setTypeFilter(opt.value)}
                    className={`min-h-[32px] sm:min-h-0 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                      active
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-line bg-bg text-muted hover:bg-surface-hover hover:text-ink'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Action Error Banner */}
        {actionError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-xs text-danger"
          >
            <span className="flex min-w-0 items-center gap-2 font-medium">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span className="break-words">{actionError}</span>
            </span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="shrink-0 font-semibold underline hover:no-underline"
            >
              Đóng
            </button>
          </div>
        )}

        {/* Notifications List */}
        {notificationsQuery.isLoading ? (
          <div className="space-y-2.5" aria-label="Đang tải thông báo">
            <div className="h-20 animate-pulse rounded-xl bg-surface" />
            <div className="h-20 animate-pulse rounded-xl bg-surface" />
            <div className="h-20 animate-pulse rounded-xl bg-surface" />
          </div>
        ) : notificationsQuery.isError ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/30 bg-danger-soft p-4 text-xs text-danger"
          >
            <span className="flex min-w-0 items-center gap-2 font-medium">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>Không tải được danh sách thông báo.</span>
            </span>
            <button
              type="button"
              onClick={() => void notificationsQuery.refetch()}
              className="inline-flex min-h-[36px] sm:min-h-0 items-center rounded-lg bg-danger px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90"
            >
              Thử lại
            </button>
          </div>
        ) : notifications.length === 0 ? (
          <div className="rounded-xl border border-line bg-surface/50 px-6 py-12 text-center space-y-2">
            <Bell className="mx-auto h-8 w-8 text-muted opacity-50" aria-hidden="true" />
            <p className="text-sm font-medium text-ink">
              {statusTab === 'unread' && !typeFilter
                ? 'Bạn đã đọc hết tất cả thông báo'
                : 'Chưa có thông báo nào'}
            </p>
            <p className="text-xs text-muted">
              {statusTab === 'unread'
                ? 'Chuyển sang tab "Tất cả" để xem lại các thông báo trước đó.'
                : 'Các thông báo mới về tài liệu và công việc sẽ hiển thị tại đây.'}
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {notifications.map((n) => {
              const typeMeta = NOTIFICATION_TYPE_META[n.type] ?? {
                label: n.type,
                color: 'slate' as BadgeColor,
                icon: Bell
              };
              const TypeIcon = typeMeta.icon;
              const targetUrl = getNotificationTargetUrl(n);

              return (
                <div
                  key={n.id}
                  data-testid="inbox-notification-item"
                  data-notification-id={n.id}
                  data-notification-type={n.type}
                  data-unread={n.isRead ? 'false' : 'true'}
                  className={`group flex min-w-0 items-start gap-3 rounded-xl border p-3.5 transition-colors ${
                    n.isRead
                      ? 'border-line bg-bg hover:bg-surface/60'
                      : 'border-accent/30 bg-accent-soft/35 hover:bg-accent-soft/50'
                  }`}
                >
                  {/* Unread Dot */}
                  <span
                    aria-hidden="true"
                    className={`mt-2 h-2 w-2 shrink-0 rounded-full ${
                      n.isRead ? 'bg-transparent' : 'bg-accent'
                    }`}
                  />

                  {/* Actor Avatar or System Icon */}
                  {n.actor ? (
                    <span
                      aria-hidden="true"
                      className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-hover text-xs font-semibold text-ink"
                    >
                      {getInitials(n.actor.displayName)}
                    </span>
                  ) : (
                    <span
                      aria-hidden="true"
                      className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-warning-soft text-warning"
                    >
                      <CalendarClock className="h-4 w-4" />
                    </span>
                  )}

                  {/* Clickable Body */}
                  <button
                    type="button"
                    onClick={() => handleOpenNotification(n)}
                    disabled={!targetUrl && n.isRead}
                    className="min-w-0 flex-1 text-left focus:outline-none"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge color={typeMeta.color}>
                        <TypeIcon className="h-3 w-3" aria-hidden="true" />
                        <span>{typeMeta.label}</span>
                      </Badge>
                      <span className="truncate text-xs font-medium text-ink">
                        {n.actor?.displayName ?? 'Hệ thống'}
                      </span>
                      <span className="text-[11px] text-muted" aria-hidden="true">
                        ·
                      </span>
                      <time
                        dateTime={n.createdAt}
                        title={formatDateTimeUtc7(n.createdAt)}
                        className="shrink-0 text-[11px] text-muted"
                      >
                        {formatRelativeTimeVi(n.createdAt)}
                      </time>
                    </div>

                    <p
                      className={`mt-1 break-words [overflow-wrap:anywhere] text-sm ${
                        n.isRead ? 'font-normal text-ink' : 'font-semibold text-ink'
                      }`}
                    >
                      {n.title}
                    </p>

                    {n.body && (
                      <p className="mt-0.5 line-clamp-2 break-words [overflow-wrap:anywhere] text-xs text-muted">
                        {n.body}
                      </p>
                    )}
                  </button>

                  {/* Single Mark Read / Unread Toggle */}
                  <button
                    type="button"
                    disabled={markReadMutation.isPending}
                    aria-label={n.isRead ? 'Đánh dấu chưa đọc' : 'Đánh dấu đã đọc'}
                    title={n.isRead ? 'Đánh dấu chưa đọc' : 'Đánh dấu đã đọc'}
                    onClick={(e) => {
                      e.stopPropagation();
                      markReadMutation.mutate({ id: n.id, isRead: !n.isRead });
                    }}
                    className="inline-flex min-h-[34px] sm:min-h-0 shrink-0 items-center gap-1 rounded-md border border-line bg-bg px-2 py-1 text-[11px] font-medium text-muted transition-colors hover:border-accent hover:text-accent disabled:opacity-45"
                  >
                    {n.isRead ? (
                      <>
                        <MailOpen className="h-3.5 w-3.5" aria-hidden="true" />
                        <span className="hidden sm:inline">Chưa đọc</span>
                      </>
                    ) : (
                      <>
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        <span className="hidden sm:inline">Đã đọc</span>
                      </>
                    )}
                  </button>
                </div>
              );
            })}

            {notificationsQuery.hasNextPage && (
              <div className="pt-2 text-center">
                <button
                  type="button"
                  disabled={notificationsQuery.isFetchingNextPage}
                  onClick={() => void notificationsQuery.fetchNextPage()}
                  className="inline-flex min-h-[36px] sm:min-h-0 items-center rounded-lg border border-line bg-surface px-4 py-1.5 text-xs font-medium text-ink hover:border-accent hover:text-accent disabled:opacity-50"
                >
                  {notificationsQuery.isFetchingNextPage ? 'Đang tải...' : 'Tải thêm thông báo'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
