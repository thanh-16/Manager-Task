import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent
} from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Eye,
  GripVertical,
  Info,
  Link2,
  Lock,
  MessageSquare,
  MoreHorizontal,
  Plus,
  Trash2
} from 'lucide-react';
import {
  compareFractionalKeys,
  extractDateOnlyInput,
  formatDateOnlyVi,
  getTodayDateOnlyUtc7
} from '@teamdesk/shared';
import type {
  DatabaseItemSummaryDto,
  DatabasePropertyDto,
  MemberDto,
  SelectOptionDto
} from '../lib/api';
import { Badge, getInitials } from './Badge';
import { AnchoredPopover } from './PropertyPickers';
import { PropertyValueChip } from './database/PropertyValueChip';
import {
  groupItemsByDescriptor,
  type ActiveGroupByDescriptor,
  type GroupBucketDescriptor
} from './database/viewUtils';

export interface KanbanMovePayload {
  itemId: string;
  statusKey: string;
  beforeItemId: string | null;
  afterItemId: string | null;
}

interface KanbanBoardProps {
  items: DatabaseItemSummaryDto[];
  statusOptions: SelectOptionDto[];
  priorityOptions: SelectOptionDto[];
  canWrite: boolean;
  dndDisabled?: boolean;
  sortHint?: string;
  onSelectItem: (itemId: string) => void;
  onQuickCreate: (title: string, statusKey: string) => Promise<void>;
  onMoveItem: (payload: KanbanMovePayload) => void;
  onOpenFullPage?: (item: DatabaseItemSummaryDto) => void;
  onChangeStatus?: (item: DatabaseItemSummaryDto, nextStatusKey: string) => void;
  onCopyLink?: (item: DatabaseItemSummaryDto) => void;
  onDeleteItem?: (item: DatabaseItemSummaryDto) => void;
  // M3b F26 & F28 optional props (100% backward compatible)
  properties?: DatabasePropertyDto[];
  members?: MemberDto[];
  visiblePropertyKeys?: string[];
  activeGroupBy?: ActiveGroupByDescriptor | null;
  collapsedGroups?: string[];
  hideEmptyGroups?: boolean;
  onToggleGroupCollapse?: (groupKey: string) => void;
  onShowEmptyGroups?: () => void;
  onMoveToGroup?: (item: DatabaseItemSummaryDto, targetBucket: GroupBucketDescriptor) => void;
  onQuickCreateInBucket?: (title: string, bucket: GroupBucketDescriptor) => Promise<void>;
}

const COLUMN_DOT_COLORS: Record<SelectOptionDto['color'], string> = {
  slate: 'bg-[var(--kanban-slate-dot)]',
  blue: 'bg-[var(--kanban-blue-dot)]',
  amber: 'bg-[var(--kanban-amber-dot)]',
  purple: 'bg-[var(--kanban-purple-dot)]',
  emerald: 'bg-[var(--kanban-emerald-dot)]',
  rose: 'bg-[var(--kanban-rose-dot)]'
};

const COLUMN_SURFACE_STYLES: Record<SelectOptionDto['color'], string> = {
  slate: 'border-[var(--kanban-slate-col-border)] bg-[var(--kanban-slate-col-bg)]',
  blue: 'border-[var(--kanban-blue-col-border)] bg-[var(--kanban-blue-col-bg)]',
  amber: 'border-[var(--kanban-amber-col-border)] bg-[var(--kanban-amber-col-bg)]',
  purple: 'border-[var(--kanban-purple-col-border)] bg-[var(--kanban-purple-col-bg)]',
  emerald: 'border-[var(--kanban-emerald-col-border)] bg-[var(--kanban-emerald-col-bg)]',
  rose: 'border-[var(--kanban-rose-col-border)] bg-[var(--kanban-rose-col-bg)]'
};

const COLUMN_PILL_STYLES: Record<SelectOptionDto['color'], string> = {
  slate: 'bg-[var(--kanban-slate-pill-bg)] text-[var(--kanban-slate-pill-text)]',
  blue: 'bg-[var(--kanban-blue-pill-bg)] text-[var(--kanban-blue-pill-text)]',
  amber: 'bg-[var(--kanban-amber-pill-bg)] text-[var(--kanban-amber-pill-text)]',
  purple: 'bg-[var(--kanban-purple-pill-bg)] text-[var(--kanban-purple-pill-text)]',
  emerald: 'bg-[var(--kanban-emerald-pill-bg)] text-[var(--kanban-emerald-pill-text)]',
  rose: 'bg-[var(--kanban-rose-pill-bg)] text-[var(--kanban-rose-pill-text)]'
};

function TaskCardContent({
  item,
  priorityOpt,
  statusOptions,
  priorityOptions,
  properties,
  members,
  visiblePropertyKeys,
  groupedPropertyKey,
  canWrite,
  dndDisabled,
  onSelect,
  dragHandleProps,
  isMenuOpen = false,
  onToggleMenu
}: {
  item: DatabaseItemSummaryDto;
  priorityOpt?: SelectOptionDto;
  statusOptions: SelectOptionDto[];
  priorityOptions: SelectOptionDto[];
  properties: DatabasePropertyDto[];
  members: MemberDto[];
  visiblePropertyKeys?: string[];
  groupedPropertyKey: string;
  canWrite: boolean;
  dndDisabled: boolean;
  onSelect?: () => void;
  dragHandleProps?: React.HTMLAttributes<HTMLButtonElement>;
  isMenuOpen?: boolean;
  onToggleMenu?: (anchorEl: HTMLElement) => void;
}) {
  const useCustomVisibleKeys = visiblePropertyKeys !== undefined;
  const cardVisibleKeys = useMemo(() => {
    if (!visiblePropertyKeys) return [];
    return visiblePropertyKeys.filter((k) => k !== groupedPropertyKey);
  }, [visiblePropertyKeys, groupedPropertyKey]);

  const startDisplay = formatDateOnlyVi(item.startDate);
  const dueYmd = extractDateOnlyInput(item.dueDate);
  const dueDisplay = formatDateOnlyVi(item.dueDate);
  const isOverdue = Boolean(dueYmd && item.statusKey !== 'done' && dueYmd < getTodayDateOnlyUtc7());
  const dateChipText =
    startDisplay && dueDisplay
      ? `${startDisplay} → ${dueDisplay}`
      : dueDisplay
        ? dueDisplay
        : startDisplay
          ? `Từ ${startDisplay}`
          : '';

  return (
    <div className="space-y-2.5">
      <div className="flex items-start justify-between gap-1.5">
        {onSelect ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelect();
            }}
            className="min-w-0 flex-1 break-words text-left text-sm font-medium leading-snug text-ink transition-colors hover:text-accent focus:outline-none focus-visible:underline"
          >
            {item.title}
          </button>
        ) : (
          <span className="min-w-0 flex-1 break-words text-sm font-medium leading-snug text-ink">{item.title}</span>
        )}
        <div className="flex shrink-0 items-center gap-0.5">
          {item.isLocked && <Lock className="h-3.5 w-3.5 text-warning" strokeWidth={1.6} aria-label="Task bị khóa" />}
          {onToggleMenu && (
            <button
              type="button"
              aria-label={`Thao tác nhanh cho ${item.title}`}
              aria-haspopup="menu"
              aria-expanded={isMenuOpen}
              data-open={isMenuOpen ? 'true' : undefined}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onToggleMenu(e.currentTarget);
              }}
              className="inline-flex h-9 w-9 sm:h-6 sm:w-6 items-center justify-center rounded text-muted transition-opacity transition-colors hover:bg-surface-hover hover:text-ink opacity-100 sm:opacity-0 sm:group-hover/card:opacity-100 sm:focus-visible:opacity-100 data-[open=true]:opacity-100"
            >
              <MoreHorizontal className="h-3.5 w-3.5" strokeWidth={1.6} />
            </button>
          )}
          {canWrite && !item.isLocked && !dndDisabled && dragHandleProps && (
            <button
              type="button"
              aria-label={`Kéo thẻ ${item.title}`}
              onClick={(e) => e.stopPropagation()}
              className="inline-flex h-9 w-9 sm:h-6 sm:w-6 items-center justify-center rounded text-muted/70 transition-colors hover:bg-surface-hover hover:text-ink group-hover/card:text-ink cursor-grab active:cursor-grabbing touch-none"
              {...dragHandleProps}
            >
              <GripVertical className="h-3.5 w-3.5" strokeWidth={1.6} />
            </button>
          )}
        </div>
      </div>

      {useCustomVisibleKeys ? (
        (cardVisibleKeys.length > 0 || item.openCommentCount > 0) && (
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {cardVisibleKeys.map((key) => (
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
            </div>
            {item.openCommentCount > 0 && (
              <span
                className="inline-flex items-center gap-0.5 text-[11px] text-muted tabular-nums"
                title="Bình luận đang mở"
              >
                <MessageSquare className="h-3 w-3" strokeWidth={1.6} />
                {item.openCommentCount}
              </span>
            )}
          </div>
        )
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {priorityOpt && <Badge color={priorityOpt.color}>{priorityOpt.label}</Badge>}
            {dateChipText && (
              <span
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium tabular-nums ${
                  isOverdue ? 'bg-danger-soft text-danger' : 'bg-surface text-muted'
                }`}
              >
                <Calendar className="h-3 w-3 shrink-0" strokeWidth={1.6} />
                <span>{dateChipText}</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {item.openCommentCount > 0 && (
              <span className="inline-flex items-center gap-0.5 text-[11px] text-muted tabular-nums" title="Bình luận đang mở">
                <MessageSquare className="h-3 w-3" strokeWidth={1.6} />
                {item.openCommentCount}
              </span>
            )}
            {item.assignee && (
              <span
                title={item.assignee.displayName}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[10px] font-semibold text-accent"
              >
                {getInitials(item.assignee.displayName)}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function SortableTaskCard({
  item,
  priorityOpt,
  statusOptions,
  priorityOptions,
  properties,
  members,
  visiblePropertyKeys,
  groupedPropertyKey,
  canWrite,
  dndDisabled,
  onSelect,
  wasRecentlyDragged,
  isMenuOpen,
  onToggleMenu
}: {
  item: DatabaseItemSummaryDto;
  priorityOpt?: SelectOptionDto;
  statusOptions: SelectOptionDto[];
  priorityOptions: SelectOptionDto[];
  properties: DatabasePropertyDto[];
  members: MemberDto[];
  visiblePropertyKeys?: string[];
  groupedPropertyKey: string;
  canWrite: boolean;
  dndDisabled: boolean;
  onSelect: () => void;
  wasRecentlyDragged: () => boolean;
  isMenuOpen: boolean;
  onToggleMenu: (anchorEl: HTMLElement) => void;
}) {
  const canDrag = canWrite && !item.isLocked && !dndDisabled;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
    disabled: !canDrag
  });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1
  };

  const cardPointerDown = canDrag
    ? (listeners?.onPointerDown as React.PointerEventHandler<HTMLDivElement> | undefined)
    : undefined;
  const handleKeyDown = canDrag
    ? (listeners?.onKeyDown as React.KeyboardEventHandler<HTMLButtonElement> | undefined)
    : undefined;

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-testid={`kanban-card-${item.id}`}
      onPointerDown={cardPointerDown}
      onClick={(e) => {
        if (isDragging || wasRecentlyDragged()) return;
        if (
          (e.target as HTMLElement).closest(
            'button, a, input, select, textarea, [role="menu"], [role="menuitem"]'
          )
        ) {
          return;
        }
        onSelect();
      }}
      className={`group/card cursor-pointer rounded-lg border border-line/90 bg-bg p-3 shadow-xs transition-colors transition-shadow hover:border-border-ui hover:shadow-sm ${
        isDragging ? 'active:cursor-grabbing' : ''
      }`}
    >
      <TaskCardContent
        item={item}
        priorityOpt={priorityOpt}
        statusOptions={statusOptions}
        priorityOptions={priorityOptions}
        properties={properties}
        members={members}
        visiblePropertyKeys={visiblePropertyKeys}
        groupedPropertyKey={groupedPropertyKey}
        canWrite={canWrite}
        dndDisabled={dndDisabled}
        onSelect={() => {
          if (!wasRecentlyDragged()) onSelect();
        }}
        dragHandleProps={
          canDrag
            ? {
                ...attributes,
                onKeyDown: handleKeyDown
              }
            : undefined
        }
        isMenuOpen={isMenuOpen}
        onToggleMenu={onToggleMenu}
      />
    </div>
  );
}

function EmptyColumnDropTarget({
  bucket,
  canWrite,
  dndDisabled
}: {
  bucket: GroupBucketDescriptor;
  canWrite: boolean;
  dndDisabled: boolean;
}) {
  const { setNodeRef, isOver } = useSortable({
    id: `empty:${bucket.key}`,
    disabled: !canWrite || dndDisabled
  });

  return (
    <div
      ref={setNodeRef}
      tabIndex={canWrite && !dndDisabled ? 0 : undefined}
      role="region"
      aria-label={`Vùng thả trống cột ${bucket.label}`}
      className={`flex flex-1 items-center justify-center rounded-lg border border-dashed px-3 py-6 text-center text-xs transition-colors focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 ${
        isOver
          ? 'border-accent bg-accent-soft/60 text-accent font-medium'
          : 'border-line/80 text-muted'
      }`}
    >
      Kéo thả thẻ vào đây
    </div>
  );
}

function KanbanColumn({
  bucket,
  columnItems,
  priorityMap,
  statusOptions,
  priorityOptions,
  properties,
  members,
  visiblePropertyKeys,
  groupedPropertyKey,
  isCollapsed,
  onToggleCollapse,
  canWrite,
  dndDisabled,
  onSelectItem,
  onQuickCreate,
  wasRecentlyDragged,
  openMenuItemId,
  onToggleCardMenu
}: {
  bucket: GroupBucketDescriptor;
  columnItems: DatabaseItemSummaryDto[];
  priorityMap: Map<string, SelectOptionDto>;
  statusOptions: SelectOptionDto[];
  priorityOptions: SelectOptionDto[];
  properties: DatabasePropertyDto[];
  members: MemberDto[];
  visiblePropertyKeys?: string[];
  groupedPropertyKey: string;
  isCollapsed: boolean;
  onToggleCollapse?: () => void;
  canWrite: boolean;
  dndDisabled: boolean;
  onSelectItem: (itemId: string) => void;
  onQuickCreate: (title: string, bucket: GroupBucketDescriptor) => Promise<void>;
  wasRecentlyDragged: () => boolean;
  openMenuItemId: string | null;
  onToggleCardMenu: (item: DatabaseItemSummaryDto, anchorEl: HTMLElement) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `col:${bucket.key}` });
  const [adding, setAdding] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    const title = draftTitle.trim();
    if (!title) return;
    setSubmitting(true);
    try {
      await onQuickCreate(title, bucket);
      setDraftTitle('');
      setAdding(false);
    } catch {
      // Error surfaced cleanly via parent boardError alert
    } finally {
      setSubmitting(false);
    }
  }

  if (isCollapsed) {
    return (
      <div
        ref={setNodeRef}
        data-testid={`kanban-col-${bucket.key}`}
        data-collapsed="true"
        className={`flex w-12 shrink-0 flex-col items-center gap-2.5 rounded-xl border p-2 transition-colors ${
          isOver
            ? 'border-accent bg-accent-soft/60'
            : (COLUMN_SURFACE_STYLES[bucket.color] ?? COLUMN_SURFACE_STYLES.slate)
        }`}
      >
        {onToggleCollapse && (
          <button
            type="button"
            aria-expanded={false}
            aria-label={`Mở rộng nhóm ${bucket.label}`}
            title={`Mở rộng ${bucket.label}`}
            onClick={onToggleCollapse}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-bg/80 hover:text-ink"
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
        <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${COLUMN_DOT_COLORS[bucket.color]}`} />
        <span className="rounded-full bg-bg px-1.5 py-0.5 text-[11px] font-semibold text-muted ring-1 ring-line tabular-nums">
          {columnItems.length}
        </span>
        <span
          className="max-h-40 truncate text-xs font-medium text-ink [writing-mode:vertical-rl]"
          title={bucket.label}
        >
          {bucket.label}
        </span>
      </div>
    );
  }

  return (
    <div
      ref={setNodeRef}
      data-testid={`kanban-col-${bucket.key}`}
      className={`flex w-72 shrink-0 flex-col rounded-xl border p-2.5 transition-colors ${
        isOver
          ? 'border-accent bg-accent-soft/60'
          : (COLUMN_SURFACE_STYLES[bucket.color] ?? COLUMN_SURFACE_STYLES.slate)
      }`}
    >
      <div className="mb-2.5 flex items-center justify-between gap-1 px-1">
        <div className="flex min-w-0 items-center gap-1.5">
          {onToggleCollapse && (
            <button
              type="button"
              aria-expanded={true}
              aria-label={`Thu gọn nhóm ${bucket.label}`}
              title={`Thu gọn ${bucket.label}`}
              onClick={onToggleCollapse}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted hover:bg-bg/80 hover:text-ink"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
          <span
            className={`inline-flex min-w-0 items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium ${
              COLUMN_PILL_STYLES[bucket.color] ?? COLUMN_PILL_STYLES.slate
            }`}
          >
            {bucket.avatarInitials ? (
              <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-bg/90 text-[9px] font-semibold text-ink">
                {bucket.avatarInitials}
              </span>
            ) : (
              <span className={`h-2 w-2 shrink-0 rounded-full ${COLUMN_DOT_COLORS[bucket.color]}`} />
            )}
            <h3 className="truncate">{bucket.label}</h3>
          </span>
          <span className="text-xs font-medium text-muted tabular-nums">
            {columnItems.length}
          </span>
        </div>
        {canWrite && (
          <button
            type="button"
            aria-label={`Thêm task vào cột ${bucket.label}`}
            onClick={() => setAdding(true)}
            className="inline-flex h-9 w-9 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-bg/80 hover:text-ink"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.6} />
          </button>
        )}
      </div>

      <SortableContext
        items={
          columnItems.length > 0
            ? columnItems.map((i) => i.id)
            : !adding
              ? [`empty:${bucket.key}`]
              : []
        }
        strategy={verticalListSortingStrategy}
      >
        <div className="flex min-h-[120px] flex-1 flex-col gap-2">
          {columnItems.map((item) => (
            <SortableTaskCard
              key={item.id}
              item={item}
              priorityOpt={priorityMap.get(item.priorityKey)}
              statusOptions={statusOptions}
              priorityOptions={priorityOptions}
              properties={properties}
              members={members}
              visiblePropertyKeys={visiblePropertyKeys}
              groupedPropertyKey={groupedPropertyKey}
              canWrite={canWrite}
              dndDisabled={dndDisabled}
              onSelect={() => onSelectItem(item.id)}
              wasRecentlyDragged={wasRecentlyDragged}
              isMenuOpen={openMenuItemId === item.id}
              onToggleMenu={(anchorEl) => onToggleCardMenu(item, anchorEl)}
            />
          ))}

          {columnItems.length === 0 && !adding && (
            <EmptyColumnDropTarget
              bucket={bucket}
              canWrite={canWrite}
              dndDisabled={dndDisabled}
            />
          )}
        </div>
      </SortableContext>

      {canWrite && (
        <div className="mt-2">
          {adding ? (
            <form
              onSubmit={handleAdd}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setAdding(false);
                  setDraftTitle('');
                }
              }}
              className="rounded-lg border border-accent bg-bg p-2 shadow-xs space-y-2"
            >
              <input
                autoFocus
                type="text"
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder="Nhập tiêu đề task..."
                className="w-full bg-transparent text-sm text-ink placeholder:text-muted focus:outline-none"
              />
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setAdding(false);
                    setDraftTitle('');
                  }}
                  className="min-h-[36px] sm:min-h-0 rounded px-2.5 sm:px-2 py-1.5 sm:py-1 text-xs text-muted hover:bg-surface-hover"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={submitting || !draftTitle.trim()}
                  className="min-h-[36px] sm:min-h-0 rounded bg-accent px-3 sm:px-2.5 py-1.5 sm:py-1 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  Thêm
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="flex min-h-[36px] sm:min-h-0 w-full items-center gap-1.5 rounded-md px-2 py-2 sm:py-1.5 text-xs font-medium text-muted transition-colors hover:bg-bg/75 hover:text-ink"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.6} />
              <span>Thêm task</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function createKanbanCollisionDetection(
  itemGroupMap: ReadonlyMap<string, string>
): CollisionDetection {
  const extractColumnKey = (idStr: string): string | null => {
    if (idStr.startsWith('col:')) return idStr.slice(4);
    if (idStr.startsWith('empty:')) return idStr.slice(6);
    return null;
  };
  return (args) => {
    const pointerCollisions = pointerWithin(args);
    if (pointerCollisions.length > 0) {
      const colHit = pointerCollisions.find((c) => extractColumnKey(String(c.id)) !== null);
      if (colHit) {
        const targetGroupKey = extractColumnKey(String(colHit.id))!;
        const itemHits = pointerCollisions.filter((c) => {
          const idStr = String(c.id);
          return extractColumnKey(idStr) === null && itemGroupMap.get(idStr) === targetGroupKey;
        });
        return itemHits.length > 0 ? itemHits : [colHit];
      }
      return pointerCollisions;
    }
    return closestCorners(args);
  };
}

export function KanbanBoard({
  items,
  statusOptions,
  priorityOptions,
  canWrite,
  dndDisabled = false,
  sortHint,
  onSelectItem,
  onQuickCreate,
  onMoveItem,
  onOpenFullPage,
  onChangeStatus,
  onCopyLink,
  onDeleteItem,
  properties = [],
  members = [],
  visiblePropertyKeys,
  activeGroupBy,
  collapsedGroups = [],
  hideEmptyGroups = false,
  onToggleGroupCollapse,
  onShowEmptyGroups,
  onMoveToGroup,
  onQuickCreateInBucket
}: KanbanBoardProps) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [openCardMenu, setOpenCardMenu] = useState<{
    itemId: string;
    anchorEl: HTMLElement;
  } | null>(null);
  const lastDragEndAtRef = useRef<number>(0);

  const wasRecentlyDragged = useCallback(
    () => Date.now() - lastDragEndAtRef.current < 150,
    []
  );

  const handleToggleCardMenu = useCallback(
    (item: DatabaseItemSummaryDto, anchorEl: HTMLElement) => {
      setOpenCardMenu((prev) =>
        prev?.itemId === item.id ? null : { itemId: item.id, anchorEl }
      );
    },
    []
  );

  const openCardMenuItem = useMemo(
    () => (openCardMenu ? (items.find((i) => i.id === openCardMenu.itemId) ?? null) : null),
    [items, openCardMenu]
  );

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const priorityMap = useMemo(() => new Map(priorityOptions.map((o) => [o.key, o])), [priorityOptions]);

  // Default to system status grouping when activeGroupBy is omitted
  const groupBy = useMemo<ActiveGroupByDescriptor>(() => {
    if (activeGroupBy) return activeGroupBy;
    return {
      propertyId: null,
      propertyKey: 'status',
      propertyName: 'Trạng thái',
      kind: 'status',
      isSystemStatus: true,
      buckets: statusOptions.map((o) => ({
        key: o.key,
        label: o.label,
        color: o.color,
        isEmptyBucket: false,
        patchValue: o.key
      }))
    };
  }, [activeGroupBy, statusOptions]);

  // Cross-group DnD is allowed on non-status groupings even when sorts are active
  const effectiveDndDisabled = groupBy.isSystemStatus ? dndDisabled : false;

  const grouped = useMemo(() => {
    const map = groupItemsByDescriptor(items, groupBy);
    if (groupBy.isSystemStatus && !dndDisabled) {
      for (const bucket of map.values()) {
        bucket.sort((a, b) => compareFractionalKeys(a.position, b.position));
      }
    }
    return map;
  }, [items, groupBy, dndDisabled]);

  const itemGroupMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const [bucketKey, bucketItems] of grouped.entries()) {
      for (const item of bucketItems) {
        map.set(item.id, bucketKey);
      }
    }
    return map;
  }, [grouped]);

  const collisionDetection = useMemo(
    () => createKanbanCollisionDetection(itemGroupMap),
    [itemGroupMap]
  );

  const collapsedSet = useMemo(() => new Set(collapsedGroups), [collapsedGroups]);

  const visibleBuckets = useMemo(() => {
    if (!hideEmptyGroups) return groupBy.buckets;
    return groupBy.buckets.filter((b) => (grouped.get(b.key)?.length ?? 0) > 0);
  }, [groupBy.buckets, hideEmptyGroups, grouped]);

  const activeItem = useMemo(() => items.find((i) => i.id === activeId) ?? null, [items, activeId]);

  const handleColumnQuickCreate = useCallback(
    async (title: string, bucket: GroupBucketDescriptor) => {
      if (onQuickCreateInBucket) {
        await onQuickCreateInBucket(title, bucket);
      } else {
        await onQuickCreate(title, bucket.key);
      }
    },
    [onQuickCreate, onQuickCreateInBucket]
  );

  function handleDragStart(event: DragStartEvent) {
    if (!canWrite || effectiveDndDisabled) return;
    lastDragEndAtRef.current = Number.POSITIVE_INFINITY;
    setOpenCardMenu(null);
    setActiveId(String(event.active.id));
  }

  function handleDragCancel() {
    lastDragEndAtRef.current = Date.now();
    setActiveId(null);
  }

  function handleDragEnd(event: DragEndEvent) {
    lastDragEndAtRef.current = Date.now();
    setActiveId(null);
    if (!canWrite) return;
    if (effectiveDndDisabled) return;
    const { active, over } = event;
    if (!over) return;

    const draggedId = String(active.id);
    const overId = String(over.id);
    if (draggedId === overId) return;

    const draggedItem = items.find((i) => i.id === draggedId);
    if (!draggedItem || draggedItem.isLocked) return;

    let targetBucketKey: string | undefined;
    if (overId.startsWith('col:')) {
      targetBucketKey = overId.slice(4);
    } else if (overId.startsWith('empty:')) {
      targetBucketKey = overId.slice(6);
    } else {
      targetBucketKey = itemGroupMap.get(overId);
    }
    if (!targetBucketKey) return;

    // Non-status dynamic grouping -> cross-group field patch
    if (!groupBy.isSystemStatus) {
      const sourceBucketKey = itemGroupMap.get(draggedId);
      if (sourceBucketKey === targetBucketKey) return;
      const targetBucket = groupBy.buckets.find((b) => b.key === targetBucketKey);
      if (!targetBucket) return;
      onMoveToGroup?.(draggedItem, targetBucket);
      return;
    }

    // System status grouping -> fractional position move
    let beforeItemId: string | null = null;
    let afterItemId: string | null = null;

    if (overId.startsWith('col:') || overId.startsWith('empty:')) {
      const colItems = (grouped.get(targetBucketKey) ?? []).filter((i) => i.id !== draggedId);
      beforeItemId = colItems.length > 0 ? colItems[colItems.length - 1]!.id : null;
      afterItemId = null;
    } else {
      const overItem = items.find((i) => i.id === overId);
      if (!overItem) return;
      const fullCol = grouped.get(targetBucketKey) ?? [];
      const originalDraggedIdx = fullCol.findIndex((i) => i.id === draggedId);
      const originalOverIdx = fullCol.findIndex((i) => i.id === overId);
      const colWithoutDragged = fullCol.filter((i) => i.id !== draggedId);
      const overIdx = colWithoutDragged.findIndex((i) => i.id === overId);

      if (overIdx === -1) {
        beforeItemId = colWithoutDragged.length > 0 ? colWithoutDragged[colWithoutDragged.length - 1]!.id : null;
      } else if (originalDraggedIdx !== -1 && originalDraggedIdx < originalOverIdx) {
        beforeItemId = colWithoutDragged[overIdx]!.id;
        afterItemId = overIdx + 1 < colWithoutDragged.length ? colWithoutDragged[overIdx + 1]!.id : null;
      } else {
        beforeItemId = overIdx > 0 ? colWithoutDragged[overIdx - 1]!.id : null;
        afterItemId = colWithoutDragged[overIdx]!.id;
      }
    }

    if (beforeItemId && afterItemId) {
      const beforeItem = items.find((i) => i.id === beforeItemId);
      const afterItem = items.find((i) => i.id === afterItemId);
      if (beforeItem && afterItem && compareFractionalKeys(beforeItem.position, afterItem.position) >= 0) {
        return;
      }
    }

    onMoveItem({ itemId: draggedId, statusKey: targetBucketKey, beforeItemId, afterItemId });
  }

  return (
    <div className="space-y-3">
      {effectiveDndDisabled && sortHint && (
        <div className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-xs text-muted">
          <Info className="h-3.5 w-3.5 shrink-0 text-accent" />
          <span>{sortHint}</span>
        </div>
      )}

      {visibleBuckets.length === 0 ? (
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
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={collisionDetection}
          onDragStart={handleDragStart}
          onDragCancel={handleDragCancel}
          onDragEnd={handleDragEnd}
        >
          <div className="flex gap-4 overflow-x-auto pb-4">
            {visibleBuckets.map((bucket) => (
              <KanbanColumn
                key={bucket.key}
                bucket={bucket}
                columnItems={grouped.get(bucket.key) ?? []}
                priorityMap={priorityMap}
                statusOptions={statusOptions}
                priorityOptions={priorityOptions}
                properties={properties}
                members={members}
                visiblePropertyKeys={visiblePropertyKeys}
                groupedPropertyKey={groupBy.propertyKey}
                isCollapsed={collapsedSet.has(bucket.key)}
                onToggleCollapse={
                  onToggleGroupCollapse ? () => onToggleGroupCollapse(bucket.key) : undefined
                }
                canWrite={canWrite}
                dndDisabled={effectiveDndDisabled}
                onSelectItem={onSelectItem}
                onQuickCreate={handleColumnQuickCreate}
                wasRecentlyDragged={wasRecentlyDragged}
                openMenuItemId={openCardMenuItem?.id ?? null}
                onToggleCardMenu={handleToggleCardMenu}
              />
            ))}
          </div>

          <DragOverlay>
            {activeItem ? (
              <div className="w-72 rounded-xl border-2 border-accent bg-bg p-3 shadow-xl">
                <TaskCardContent
                  item={activeItem}
                  priorityOpt={priorityMap.get(activeItem.priorityKey)}
                  statusOptions={statusOptions}
                  priorityOptions={priorityOptions}
                  properties={properties}
                  members={members}
                  visiblePropertyKeys={visiblePropertyKeys}
                  groupedPropertyKey={groupBy.propertyKey}
                  canWrite={false}
                  dndDisabled={true}
                />
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      )}

      {openCardMenu && openCardMenuItem && (
        <AnchoredPopover
          anchorEl={openCardMenu.anchorEl}
          onClose={() => setOpenCardMenu(null)}
          width={224}
          align="right"
        >
          <div
            role="menu"
            aria-label={`Menu thao tác ${openCardMenuItem.title}`}
            className="space-y-0.5 text-xs"
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const targetId = openCardMenuItem.id;
                setOpenCardMenu(null);
                onSelectItem(targetId);
              }}
              className="flex min-h-[36px] sm:min-h-[30px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-ink transition-colors hover:bg-surface-hover"
            >
              <Eye className="h-3.5 w-3.5 text-muted" strokeWidth={1.6} />
              <span>Mở xem nhanh</span>
            </button>

            {onOpenFullPage && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = openCardMenuItem;
                  setOpenCardMenu(null);
                  onOpenFullPage(target);
                }}
                className="flex min-h-[36px] sm:min-h-[30px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-ink transition-colors hover:bg-surface-hover"
              >
                <ExternalLink className="h-3.5 w-3.5 text-muted" strokeWidth={1.6} />
                <span>Mở toàn trang</span>
              </button>
            )}

            {onCopyLink && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = openCardMenuItem;
                  setOpenCardMenu(null);
                  onCopyLink(target);
                }}
                className="flex min-h-[36px] sm:min-h-[30px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-ink transition-colors hover:bg-surface-hover"
              >
                <Link2 className="h-3.5 w-3.5 text-muted" strokeWidth={1.6} />
                <span>Sao chép liên kết</span>
              </button>
            )}

            {canWrite && !openCardMenuItem.isLocked && onChangeStatus && (
              <div className="mt-1 border-t border-line pt-1">
                <p className="px-2.5 py-1 text-[11px] font-medium text-muted">
                  Chuyển trạng thái
                </p>
                {statusOptions.map((opt) => {
                  const isCurrent = opt.key === openCardMenuItem.statusKey;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const target = openCardMenuItem;
                        setOpenCardMenu(null);
                        if (!isCurrent) onChangeStatus(target, opt.key);
                      }}
                      className="flex min-h-[36px] sm:min-h-[30px] w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1 text-left text-ink transition-colors hover:bg-surface-hover"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span className={`h-2 w-2 shrink-0 rounded-full ${COLUMN_DOT_COLORS[opt.color]}`} />
                        <span className="truncate">{opt.label}</span>
                      </span>
                      {isCurrent && <Check className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={2} />}
                    </button>
                  );
                })}
              </div>
            )}

            {canWrite && !openCardMenuItem.isLocked && onDeleteItem && (
              <div className="mt-1 border-t border-line pt-1">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const target = openCardMenuItem;
                    setOpenCardMenu(null);
                    onDeleteItem(target);
                  }}
                  className="flex min-h-[36px] sm:min-h-[30px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium text-danger transition-colors hover:bg-danger-soft"
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
                  <span>Chuyển vào thùng rác</span>
                </button>
              </div>
            )}

            {openCardMenuItem.isLocked && (
              <div className="mt-1 flex items-center gap-1.5 border-t border-line px-2.5 py-1.5 text-[11px] text-warning">
                <Lock className="h-3 w-3 shrink-0" />
                <span>Task đang bị khóa</span>
              </div>
            )}
          </div>
        </AnchoredPopover>
      )}
    </div>
  );
}
