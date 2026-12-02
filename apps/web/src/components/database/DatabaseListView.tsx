import React from 'react';
import { ChevronDown, ChevronRight, Lock, MessageSquare } from 'lucide-react';
import type {
  DatabaseItemSummaryDto,
  DatabasePropertyDto,
  MemberDto,
  SelectOptionDto
} from '../../lib/api';
import { Badge } from '../Badge';
import { PropertyValueChip } from './PropertyValueChip';
import {
  groupItemsByDescriptor,
  type ActiveGroupByDescriptor
} from './viewUtils';

export interface DatabaseListViewProps {
  items: DatabaseItemSummaryDto[];
  properties: DatabasePropertyDto[];
  statusOptions: SelectOptionDto[];
  priorityOptions: SelectOptionDto[];
  members: MemberDto[];
  visiblePropertyKeys: string[];
  activeGroupBy: ActiveGroupByDescriptor | null;
  collapsedGroups: string[];
  hideEmptyGroups: boolean;
  onToggleGroupCollapse: (groupKey: string) => void;
  onShowEmptyGroups?: () => void;
  onSelectItem: (itemId: string) => void;
}

function ListItemRow({
  item,
  properties,
  statusOptions,
  priorityOptions,
  members,
  visiblePropertyKeys,
  onSelectItem
}: {
  item: DatabaseItemSummaryDto;
  properties: DatabasePropertyDto[];
  statusOptions: SelectOptionDto[];
  priorityOptions: SelectOptionDto[];
  members: MemberDto[];
  visiblePropertyKeys: string[];
  onSelectItem: (itemId: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelectItem(item.id)}
      className="flex w-full flex-wrap items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-surface"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="truncate text-sm font-medium text-ink">{item.title}</span>
        {item.isLocked && <Lock className="h-3.5 w-3.5 shrink-0 text-warning" aria-label="Đang khóa" />}
      </div>
      <div className="flex flex-wrap items-center gap-2.5 text-xs text-muted tabular-nums">
        {visiblePropertyKeys.map((key) => (
          <PropertyValueChip
            key={key}
            item={item}
            propertyKey={key}
            properties={properties}
            statusOptions={statusOptions}
            priorityOptions={priorityOptions}
            members={members}
          />
        ))}
        <span className="inline-flex items-center gap-1" title="Bình luận đang mở">
          <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.6} aria-hidden="true" />
          {item.openCommentCount}
        </span>
      </div>
    </button>
  );
}

export function DatabaseListView({
  items,
  properties,
  statusOptions,
  priorityOptions,
  members,
  visiblePropertyKeys,
  activeGroupBy,
  collapsedGroups,
  hideEmptyGroups,
  onToggleGroupCollapse,
  onShowEmptyGroups,
  onSelectItem
}: DatabaseListViewProps) {
  if (!activeGroupBy) {
    return (
      <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-bg">
        {items.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-muted">Chưa có task nào.</div>
        ) : (
          items.map((item) => (
            <ListItemRow
              key={item.id}
              item={item}
              properties={properties}
              statusOptions={statusOptions}
              priorityOptions={priorityOptions}
              members={members}
              visiblePropertyKeys={visiblePropertyKeys}
              onSelectItem={onSelectItem}
            />
          ))
        )}
      </div>
    );
  }

  const grouped = groupItemsByDescriptor(items, activeGroupBy);
  const collapsedSet = new Set(collapsedGroups);
  const visibleBuckets = hideEmptyGroups
    ? activeGroupBy.buckets.filter((b) => (grouped.get(b.key)?.length ?? 0) > 0)
    : activeGroupBy.buckets;

  if (visibleBuckets.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-line bg-bg px-4 py-10 text-center text-sm text-muted">
        <p className="mb-2">Tất cả các nhóm hiện đang trống.</p>
        {hideEmptyGroups && onShowEmptyGroups && (
          <button
            type="button"
            onClick={onShowEmptyGroups}
            className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover"
          >
            Hiện nhóm trống
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {visibleBuckets.map((bucket) => {
        const bucketItems = grouped.get(bucket.key) ?? [];
        const isCollapsed = collapsedSet.has(bucket.key);

        return (
          <section
            key={bucket.key}
            data-testid={`list-group-${bucket.key}`}
            className="overflow-hidden rounded-xl border border-line bg-bg"
          >
            <button
              type="button"
              aria-expanded={!isCollapsed}
              onClick={() => onToggleGroupCollapse(bucket.key)}
              className="flex w-full items-center justify-between gap-2 bg-surface/70 px-3.5 py-2.5 text-left transition-colors hover:bg-surface-hover"
            >
              <div className="flex min-w-0 items-center gap-2">
                {isCollapsed ? (
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                )}
                {bucket.avatarInitials ? (
                  <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[10px] font-semibold text-accent">
                    {bucket.avatarInitials}
                  </span>
                ) : null}
                {bucket.avatarInitials || bucket.isEmptyBucket ? (
                  <span className="truncate text-xs font-semibold text-ink">{bucket.label}</span>
                ) : (
                  <Badge color={bucket.color}>{bucket.label}</Badge>
                )}
                <span className="rounded-full bg-bg px-2 py-0.5 text-[11px] font-medium text-muted ring-1 ring-line tabular-nums">
                  {bucketItems.length}
                </span>
              </div>
            </button>

            {!isCollapsed && (
              <div className="divide-y divide-line border-t border-line">
                {bucketItems.length === 0 ? (
                  <div className="px-4 py-4 text-xs text-muted">Không có công việc nào trong nhóm này.</div>
                ) : (
                  bucketItems.map((item) => (
                    <ListItemRow
                      key={item.id}
                      item={item}
                      properties={properties}
                      statusOptions={statusOptions}
                      priorityOptions={priorityOptions}
                      members={members}
                      visiblePropertyKeys={visiblePropertyKeys}
                      onSelectItem={onSelectItem}
                    />
                  ))
                )}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
