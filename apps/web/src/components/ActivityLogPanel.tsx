import React, { useMemo } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  ArrowRightLeft,
  CheckCircle2,
  Edit3,
  FilePlus2,
  History,
  Lock,
  MessageSquare,
  PlusCircle,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Unlock
} from 'lucide-react';
import {
  api,
  type ActivityLogDto,
  type DatabasePropertyDto,
  type MemberDto
} from '../lib/api';
import {
  formatDateOnlyUtc7Safe,
  formatDateTimeUtc7,
  formatRelativeTimeVi
} from '../lib/dateTime';
import { Badge, getInitials, type BadgeColor } from './Badge';

export interface ActivityOptionItem {
  key: string;
  label: string;
  color?: string;
}

export type ActivityLogPanelProps = (
  | { mode: 'page'; pageId: string }
  | { mode: 'item'; databaseId: string; itemId: string }
) & {
  statusOptions?: ActivityOptionItem[];
  priorityOptions?: ActivityOptionItem[];
  members?: MemberDto[];
  properties?: DatabasePropertyDto[];
  className?: string;
};

const ACTIVITY_PAGE_SIZE = 30;

const FIELD_LABELS: Record<string, string> = {
  title: 'Tiêu đề',
  statusKey: 'Trạng thái',
  priorityKey: 'Ưu tiên',
  assigneeId: 'Người phụ trách',
  startDate: 'Ngày bắt đầu',
  dueDate: 'Hạn hoàn thành',
  content: 'Nội dung',
  icon: 'Biểu tượng',
  coverImage: 'Ảnh bìa',
  coverPosition: 'Vị trí ảnh bìa',
  fullWidth: 'Toàn chiều rộng',
  smallText: 'Chữ nhỏ',
  fontFamily: 'Kiểu chữ',
  customValues: 'Thuộc tính tùy chỉnh'
};

const FONT_LABELS: Record<string, string> = {
  sans: 'Sans',
  serif: 'Serif',
  mono: 'Mono'
};

const SNAPSHOT_REASON_META: Record<string, { label: string; color: BadgeColor }> = {
  manual: { label: 'Thủ công', color: 'blue' },
  auto: { label: 'Tự động', color: 'slate' },
  pre_restore: { label: 'Trước khôi phục', color: 'amber' }
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function getActionMeta(action: string): {
  icon: React.ComponentType<{ className?: string }>;
  toneClass: string;
} {
  switch (action) {
    case 'page_created':
      return { icon: FilePlus2, toneClass: 'bg-accent-soft text-accent' };
    case 'page_updated':
      return { icon: Edit3, toneClass: 'bg-accent-soft text-accent' };
    case 'page_locked':
      return { icon: Lock, toneClass: 'bg-warning-soft text-warning' };
    case 'page_unlocked':
      return { icon: Unlock, toneClass: 'bg-success-soft text-success' };
    case 'page_deleted':
    case 'task_deleted':
      return { icon: Trash2, toneClass: 'bg-danger-soft text-danger' };
    case 'page_restored':
      return { icon: RotateCcw, toneClass: 'bg-success-soft text-success' };
    case 'page_version_created':
      return { icon: History, toneClass: 'bg-accent-soft text-accent' };
    case 'page_version_restored':
      return {
        icon: History,
        toneClass: 'bg-[var(--color-purple-soft)] text-[var(--color-purple)]'
      };
    case 'task_created':
      return { icon: PlusCircle, toneClass: 'bg-success-soft text-success' };
    case 'task_updated':
      return { icon: SlidersHorizontal, toneClass: 'bg-accent-soft text-accent' };
    case 'task_moved':
      return {
        icon: ArrowRightLeft,
        toneClass: 'bg-[var(--color-purple-soft)] text-[var(--color-purple)]'
      };
    case 'comment_created':
      return { icon: MessageSquare, toneClass: 'bg-accent-soft text-accent' };
    case 'comment_resolved':
      return { icon: CheckCircle2, toneClass: 'bg-success-soft text-success' };
    case 'comment_reopened':
      return { icon: RotateCcw, toneClass: 'bg-warning-soft text-warning' };
    default:
      return { icon: Activity, toneClass: 'bg-surface-hover text-muted' };
  }
}

interface FieldChangePill {
  id: string;
  label: string;
  fromText?: string;
  toText?: string;
  singleText?: string;
}

export function ActivityLogPanel(props: ActivityLogPanelProps) {
  const {
    statusOptions = [],
    priorityOptions = [],
    members = [],
    properties = [],
    className = ''
  } = props;

  const queryKey =
    props.mode === 'page'
      ? (['activity', 'page', props.pageId] as const)
      : (['activity', 'item', props.databaseId, props.itemId] as const);

  const enabled =
    props.mode === 'page' ? Boolean(props.pageId) : Boolean(props.databaseId && props.itemId);

  const activityQuery = useInfiniteQuery({
    queryKey,
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      props.mode === 'page'
        ? api.listPageActivity(props.pageId, { limit: ACTIVITY_PAGE_SIZE, offset: pageParam })
        : api.listDatabaseItemActivity(props.databaseId, props.itemId, {
            limit: ACTIVITY_PAGE_SIZE,
            offset: pageParam
          }),
    getNextPageParam: (lastPage, allPages) => {
      const lastItems = Array.isArray(lastPage?.activities) ? lastPage.activities : [];
      if (!lastPage?.hasMore || lastItems.length === 0) return undefined;
      return allPages.reduce(
        (sum, p) => sum + (Array.isArray(p?.activities) ? p.activities.length : 0),
        0
      );
    },
    enabled
  });

  const activities = useMemo(() => {
    const pages = activityQuery.data?.pages ?? [];
    const seen = new Set<string>();
    const list: ActivityLogDto[] = [];
    for (const page of pages) {
      const items = Array.isArray(page?.activities) ? page.activities : [];
      for (const item of items) {
        if (item && typeof item.id === 'string' && !seen.has(item.id)) {
          seen.add(item.id);
          list.push(item);
        }
      }
    }
    return list;
  }, [activityQuery.data?.pages]);

  const statusMap = useMemo(
    () => new Map(statusOptions.map((o) => [o.key, o.label])),
    [statusOptions]
  );
  const priorityMap = useMemo(
    () => new Map(priorityOptions.map((o) => [o.key, o.label])),
    [priorityOptions]
  );
  const memberMap = useMemo(
    () => new Map(members.map((m) => [m.userId, m.displayName])),
    [members]
  );
  const propertyMap = useMemo(
    () => new Map(properties.map((p) => [p.key, p])),
    [properties]
  );

  function formatFieldValue(fieldKey: string, value: unknown): string {
    if (value === null || value === undefined || value === '') {
      if (fieldKey === 'assigneeId') return 'Chưa giao';
      return 'Trống';
    }
    if (fieldKey === 'statusKey' && typeof value === 'string') {
      return statusMap.get(value) ?? value;
    }
    if (fieldKey === 'priorityKey' && typeof value === 'string') {
      return priorityMap.get(value) ?? value;
    }
    if (fieldKey === 'assigneeId' && typeof value === 'string') {
      return memberMap.get(value) ?? value.slice(0, 8);
    }
    if ((fieldKey === 'startDate' || fieldKey === 'dueDate') && typeof value === 'string') {
      return formatDateOnlyUtc7Safe(value);
    }
    if (fieldKey === 'fullWidth' || fieldKey === 'smallText') {
      return value ? 'Bật' : 'Tắt';
    }
    if (fieldKey === 'fontFamily' && typeof value === 'string') {
      return FONT_LABELS[value] ?? value;
    }
    if (fieldKey === 'coverPosition' && typeof value === 'number') {
      return `${value}%`;
    }
    if (typeof value === 'boolean') return value ? 'Có' : 'Không';
    if (typeof value === 'number') return String(value);
    if (typeof value === 'string') {
      return value.length > 60 ? `${value.slice(0, 57)}...` : value;
    }
    if (Array.isArray(value)) {
      return value.length === 0 ? 'Trống' : value.map((v) => String(v)).join(', ');
    }
    return String(value);
  }

  function formatCustomPropertyValue(prop: DatabasePropertyDto | undefined, value: unknown): string {
    if (value === null || value === undefined || value === '') return 'Trống';
    if (!prop) {
      if (Array.isArray(value)) return value.length === 0 ? 'Trống' : value.join(', ');
      if (typeof value === 'boolean') return value ? 'Có' : 'Không';
      return String(value);
    }
    if (prop.type === 'checkbox') return value ? 'Đã chọn' : 'Chưa chọn';
    if (prop.type === 'date' && typeof value === 'string') return formatDateOnlyUtc7Safe(value);
    if (prop.type === 'person' && typeof value === 'string') {
      return memberMap.get(value) ?? value.slice(0, 8);
    }
    if (prop.type === 'select' && typeof value === 'string') {
      const opt = prop.configJson.options?.find((o) => o.key === value);
      return opt?.label ?? value;
    }
    if (prop.type === 'multi_select' && Array.isArray(value)) {
      if (value.length === 0) return 'Trống';
      const optMap = new Map((prop.configJson.options ?? []).map((o) => [o.key, o.label]));
      return value.map((v) => optMap.get(String(v)) ?? String(v)).join(', ');
    }
    const str = String(value);
    return str.length > 60 ? `${str.slice(0, 57)}...` : str;
  }

  function extractChangePills(item: ActivityLogDto): FieldChangePill[] {
    const details = isRecord(item.detailsJson) ? item.detailsJson : {};
    const pills: FieldChangePill[] = [];

    if (
      item.action === 'page_updated' ||
      item.action === 'task_updated' ||
      item.action === 'task_moved'
    ) {
      const changes = isRecord(details.changes) ? details.changes : {};
      const fields = Array.isArray(details.fields)
        ? details.fields.filter((f): f is string => typeof f === 'string')
        : Object.keys(changes);

      for (const field of fields) {
        if (field === 'content') {
          pills.push({ id: 'content', label: 'Nội dung', singleText: 'Đã cập nhật nội dung' });
          continue;
        }
        const entry = changes[field];
        if (field === 'customValues' && isRecord(entry)) {
          const fromMap = isRecord(entry.from) ? entry.from : {};
          const toMap = isRecord(entry.to) ? entry.to : {};
          const customKeys = Array.from(new Set([...Object.keys(fromMap), ...Object.keys(toMap)]));
          for (const ck of customKeys) {
            const prop = propertyMap.get(ck);
            const propLabel = prop?.name ?? ck;
            pills.push({
              id: `custom:${ck}`,
              label: propLabel,
              fromText: formatCustomPropertyValue(prop, fromMap[ck]),
              toText: formatCustomPropertyValue(prop, toMap[ck])
            });
          }
          continue;
        }
        if (isRecord(entry) && ('from' in entry || 'to' in entry)) {
          pills.push({
            id: field,
            label: FIELD_LABELS[field] ?? field,
            fromText: formatFieldValue(field, entry.from),
            toText: formatFieldValue(field, entry.to)
          });
        }
      }

      if (details.contentChanged === true && !pills.some((p) => p.id === 'content')) {
        pills.push({ id: 'content', label: 'Nội dung', singleText: 'Đã cập nhật nội dung' });
      }
    }

    if (item.action === 'page_version_restored') {
      const titleFrom = typeof details.titleFrom === 'string' ? details.titleFrom : null;
      const titleTo = typeof details.titleTo === 'string' ? details.titleTo : null;
      if (titleFrom !== null && titleTo !== null && titleFrom !== titleTo) {
        pills.push({
          id: 'title',
          label: 'Tiêu đề',
          fromText: titleFrom,
          toText: titleTo
        });
      }
    }

    return pills;
  }

  return (
    <section
      aria-label="Lịch sử hoạt động"
      data-testid="activity-log-panel"
      className={`pt-3 ${className}`}
    >
      <div className="mb-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-ink">
          <Activity className="h-4 w-4 text-muted" aria-hidden="true" />
          <span>Lịch sử hoạt động</span>
        </div>
      </div>

      {activityQuery.isLoading ? (
        <div className="space-y-2.5" aria-label="Đang tải lịch sử hoạt động">
          <div className="h-14 animate-pulse rounded-lg bg-surface" />
          <div className="h-14 animate-pulse rounded-lg bg-surface" />
          <div className="h-14 animate-pulse rounded-lg bg-surface" />
        </div>
      ) : activityQuery.isError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2.5 text-xs text-danger"
        >
          <span className="flex min-w-0 items-center gap-2 font-medium">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>Không tải được lịch sử hoạt động.</span>
          </span>
          <button
            type="button"
            onClick={() => void activityQuery.refetch()}
            className="inline-flex min-h-[34px] sm:min-h-0 items-center rounded bg-danger px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90"
          >
            Thử lại
          </button>
        </div>
      ) : activities.length === 0 ? (
        <p className="py-4 text-sm text-muted">Chưa có lịch sử hoạt động nào.</p>
      ) : (
        <ol className="space-y-2.5">
          {activities.map((item) => {
            const { icon: ActionIcon, toneClass } = getActionMeta(item.action);
            const details = isRecord(item.detailsJson) ? item.detailsJson : {};
            const changePills = extractChangePills(item);
            const actorName = item.actor?.displayName ?? 'Hệ thống';
            const versionNumber =
              typeof details.versionNumber === 'number' ? details.versionNumber : null;
            const snapshotReason =
              typeof details.snapshotReason === 'string'
                ? SNAPSHOT_REASON_META[details.snapshotReason]
                : undefined;
            const restoredFromNum =
              typeof details.restoredFromVersionNumber === 'number'
                ? details.restoredFromVersionNumber
                : null;
            const preRestoreNum =
              typeof details.preRestoreVersionNumber === 'number'
                ? details.preRestoreVersionNumber
                : null;
            const commentPreview =
              item.action === 'comment_created' && typeof details.bodyPreview === 'string'
                ? details.bodyPreview
                : null;
            const affectedCount =
              (item.action === 'comment_resolved' || item.action === 'comment_reopened') &&
              typeof details.affectedCount === 'number' &&
              details.affectedCount > 1
                ? details.affectedCount
                : null;
            const subtreeCount =
              item.action === 'page_deleted' &&
              typeof details.subtreeCount === 'number' &&
              details.subtreeCount > 1
                ? details.subtreeCount
                : null;

            return (
              <li
                key={item.id}
                data-testid="activity-log-item"
                data-activity-action={item.action}
                className="flex min-w-0 items-start gap-3 rounded-lg border border-line bg-bg p-3"
              >
                <span
                  className={`mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${toneClass}`}
                  aria-hidden="true"
                >
                  <ActionIcon className="h-3.5 w-3.5" />
                </span>

                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-hover text-[10px] font-semibold text-ink">
                        {item.actor ? getInitials(item.actor.displayName) : 'HT'}
                      </span>
                      <span className="truncate text-xs font-semibold text-ink">{actorName}</span>
                    </div>
                    <time
                      dateTime={item.createdAt}
                      title={formatDateTimeUtc7(item.createdAt)}
                      className="shrink-0 text-[11px] text-muted"
                    >
                      {formatRelativeTimeVi(item.createdAt)}
                    </time>
                  </div>

                  <p className="break-words [overflow-wrap:anywhere] text-xs leading-relaxed text-ink">
                    {item.summary}
                  </p>

                  {/* Contextual badges & structured field-change pills */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {details.bulk === true && <Badge color="purple">Hàng loạt</Badge>}
                    {item.action === 'page_created' && Boolean(details.duplicatedFromPageId) && (
                      <Badge color="blue">Nhân bản</Badge>
                    )}
                    {item.action === 'task_created' && typeof details.statusKey === 'string' && (
                      <Badge color="blue">
                        Trạng thái: {formatFieldValue('statusKey', details.statusKey)}
                      </Badge>
                    )}
                    {item.action === 'task_created' && typeof details.priorityKey === 'string' && (
                      <Badge color="amber">
                        Ưu tiên: {formatFieldValue('priorityKey', details.priorityKey)}
                      </Badge>
                    )}
                    {item.action === 'page_version_created' && versionNumber !== null && (
                      <Badge color="slate">v{versionNumber}</Badge>
                    )}
                    {item.action === 'page_version_created' && snapshotReason && (
                      <Badge color={snapshotReason.color}>{snapshotReason.label}</Badge>
                    )}
                    {item.action === 'page_version_restored' && restoredFromNum !== null && (
                      <Badge color="purple">Khôi phục v{restoredFromNum}</Badge>
                    )}
                    {item.action === 'page_version_restored' && preRestoreNum !== null && (
                      <Badge color="amber">Bản sao lưu v{preRestoreNum}</Badge>
                    )}
                    {item.action === 'comment_created' && Boolean(details.anchorId) && (
                      <Badge color="amber">Bình luận nội tuyến</Badge>
                    )}
                    {item.action === 'comment_created' && Boolean(details.parentCommentId) && (
                      <Badge color="slate">Trả lời</Badge>
                    )}
                    {affectedCount !== null && (
                      <Badge color="slate">{affectedCount} bình luận</Badge>
                    )}
                    {subtreeCount !== null && (
                      <Badge color="rose">Bao gồm {subtreeCount - 1} trang con</Badge>
                    )}

                    {changePills.map((pill) => (
                      <span
                        key={pill.id}
                        className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-md border border-line bg-surface px-2 py-0.5 text-[11px] text-ink"
                      >
                        <span className="font-medium text-muted">{pill.label}:</span>
                        {pill.singleText ? (
                          <span className="break-words">{pill.singleText}</span>
                        ) : (
                          <>
                            <span className="break-words text-muted line-through">
                              {pill.fromText}
                            </span>
                            <ArrowRight className="h-3 w-3 shrink-0 text-muted" aria-hidden="true" />
                            <span className="break-words font-medium text-ink">{pill.toText}</span>
                          </>
                        )}
                      </span>
                    ))}
                  </div>

                  {commentPreview && (
                    <p className="rounded-md border-l-2 border-line bg-surface px-2.5 py-1.5 text-xs italic text-muted break-words [overflow-wrap:anywhere]">
                      {commentPreview}
                    </p>
                  )}
                </div>
              </li>
            );
          })}

          {activityQuery.hasNextPage && (
            <li className="pt-1 text-center">
              <button
                type="button"
                disabled={activityQuery.isFetchingNextPage}
                onClick={() => void activityQuery.fetchNextPage()}
                className="inline-flex min-h-[36px] sm:min-h-0 items-center rounded-lg border border-line bg-surface px-3.5 py-1.5 text-xs font-medium text-ink hover:border-accent hover:text-accent disabled:opacity-50"
              >
                {activityQuery.isFetchingNextPage ? 'Đang tải...' : 'Tải thêm hoạt động'}
              </button>
            </li>
          )}
        </ol>
      )}
    </section>
  );
}
