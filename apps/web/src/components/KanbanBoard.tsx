import React, { useCallback, useMemo, useState } from 'react';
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
import { Calendar, GripVertical, Info, Lock, MessageSquare, Plus } from 'lucide-react';
import { compareFractionalKeys, extractDateOnlyInput, formatDateOnlyVi } from '@teamdesk/shared';
import type { DatabaseItemSummaryDto, SelectOptionDto } from '../lib/api';
import { Badge, getInitials } from './Badge';

function getLocalTodayYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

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
}

const COLUMN_DOT_COLORS: Record<SelectOptionDto['color'], string> = {
  slate: 'bg-[#8c8980]',
  blue: 'bg-[#2383e2]',
  amber: 'bg-[#d08722]',
  purple: 'bg-[#7c53c2]',
  emerald: 'bg-[#1b7f4d]',
  rose: 'bg-[#d9483b]'
};

const COLUMN_SURFACE_STYLES: Record<SelectOptionDto['color'], string> = {
  slate: 'border-[#e8e7e3] bg-[#f7f7f5]',
  blue: 'border-[#ddeaf7] bg-[#f4f8fc]',
  amber: 'border-[#efe2c6] bg-[#fbf8f0]',
  purple: 'border-[#e6ddf5] bg-[#f8f5fc]',
  emerald: 'border-[#d6ebe0] bg-[#f3faf6]',
  rose: 'border-[#f3dad7] bg-[#fdf5f5]'
};

const COLUMN_PILL_STYLES: Record<SelectOptionDto['color'], string> = {
  slate: 'bg-[#eceae4] text-[#4c4a44]',
  blue: 'bg-[#e3effb] text-[#175ea8]',
  amber: 'bg-[#f7ebd3] text-[#8a4d0e]',
  purple: 'bg-[#ede5fa] text-[#5e349c]',
  emerald: 'bg-[#e1f3e9] text-[#15663d]',
  rose: 'bg-[#fae6e4] text-[#a92f25]'
};

function TaskCardContent({
  item,
  priorityOpt,
  canWrite,
  dndDisabled,
  onSelect,
  dragHandleProps
}: {
  item: DatabaseItemSummaryDto;
  priorityOpt?: SelectOptionDto;
  canWrite: boolean;
  dndDisabled: boolean;
  onSelect?: () => void;
  dragHandleProps?: React.HTMLAttributes<HTMLButtonElement>;
}) {
  const startDisplay = formatDateOnlyVi(item.startDate);
  const dueYmd = extractDateOnlyInput(item.dueDate);
  const dueDisplay = formatDateOnlyVi(item.dueDate);
  const isOverdue = Boolean(dueYmd && item.statusKey !== 'done' && dueYmd < getLocalTodayYmd());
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
      <div className="flex items-start justify-between gap-2">
        {onSelect ? (
          <button
            type="button"
            onClick={onSelect}
            className="min-w-0 flex-1 break-words text-left text-sm font-medium leading-snug text-ink transition-colors hover:text-accent focus:outline-none focus-visible:underline"
          >
            {item.title}
          </button>
        ) : (
          <span className="min-w-0 flex-1 break-words text-sm font-medium leading-snug text-ink">{item.title}</span>
        )}
        <div className="flex shrink-0 items-center gap-1">
          {item.isLocked && <Lock className="h-3.5 w-3.5 text-warning" strokeWidth={1.6} aria-label="Task bị khóa" />}
          {canWrite && !item.isLocked && !dndDisabled && dragHandleProps && (
            <button
              type="button"
              aria-label={`Kéo thẻ ${item.title}`}
              className="inline-flex h-9 w-9 sm:h-6 sm:w-6 items-center justify-center rounded text-muted transition-colors hover:bg-surface-hover hover:text-ink cursor-grab active:cursor-grabbing touch-none"
              {...dragHandleProps}
            >
              <GripVertical className="h-3.5 w-3.5" strokeWidth={1.6} />
            </button>
          )}
        </div>
      </div>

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
    </div>
  );
}

function SortableTaskCard({
  item,
  priorityOpt,
  canWrite,
  dndDisabled,
  onSelect
}: {
  item: DatabaseItemSummaryDto;
  priorityOpt?: SelectOptionDto;
  canWrite: boolean;
  dndDisabled: boolean;
  onSelect: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
    disabled: !canWrite || item.isLocked || dndDisabled
  });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-testid={`kanban-card-${item.id}`}
      className="rounded-lg border border-line/90 bg-bg p-3 shadow-[0_1px_2px_rgba(47,45,40,0.06)] transition-colors transition-shadow hover:border-border-ui hover:shadow-[0_2px_6px_rgba(47,45,40,0.08)]"
    >
      <TaskCardContent
        item={item}
        priorityOpt={priorityOpt}
        canWrite={canWrite}
        dndDisabled={dndDisabled}
        onSelect={onSelect}
        dragHandleProps={canWrite && !item.isLocked && !dndDisabled ? { ...attributes, ...listeners } : undefined}
      />
    </div>
  );
}

function EmptyColumnDropTarget({
  status,
  canWrite,
  dndDisabled
}: {
  status: SelectOptionDto;
  canWrite: boolean;
  dndDisabled: boolean;
}) {
  const { setNodeRef, isOver } = useSortable({
    id: `empty:${status.key}`,
    disabled: !canWrite || dndDisabled
  });

  return (
    <div
      ref={setNodeRef}
      tabIndex={canWrite && !dndDisabled ? 0 : undefined}
      role="region"
      aria-label={`Vùng thả trống cột ${status.label}`}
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
  status,
  columnItems,
  priorityMap,
  canWrite,
  dndDisabled,
  onSelectItem,
  onQuickCreate
}: {
  status: SelectOptionDto;
  columnItems: DatabaseItemSummaryDto[];
  priorityMap: Map<string, SelectOptionDto>;
  canWrite: boolean;
  dndDisabled: boolean;
  onSelectItem: (itemId: string) => void;
  onQuickCreate: (title: string, statusKey: string) => Promise<void>;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `col:${status.key}` });
  const [adding, setAdding] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    const title = draftTitle.trim();
    if (!title) return;
    setSubmitting(true);
    try {
      await onQuickCreate(title, status.key);
      setDraftTitle('');
      setAdding(false);
    } catch {
      // Error surfaced cleanly via parent boardError alert
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      ref={setNodeRef}
      data-testid={`kanban-col-${status.key}`}
      className={`flex w-72 shrink-0 flex-col rounded-xl border p-2.5 transition-colors ${
        isOver
          ? 'border-accent bg-accent-soft/60'
          : (COLUMN_SURFACE_STYLES[status.color] ?? COLUMN_SURFACE_STYLES.slate)
      }`}
    >
      <div className="mb-2.5 flex items-center justify-between px-1">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium ${
              COLUMN_PILL_STYLES[status.color] ?? COLUMN_PILL_STYLES.slate
            }`}
          >
            <span className={`h-2 w-2 shrink-0 rounded-full ${COLUMN_DOT_COLORS[status.color]}`} />
            <h3 className="truncate">{status.label}</h3>
          </span>
          <span className="text-xs font-medium text-muted tabular-nums">
            {columnItems.length}
          </span>
        </div>
        {canWrite && (
          <button
            type="button"
            aria-label={`Thêm task vào cột ${status.label}`}
            onClick={() => setAdding(true)}
            className="inline-flex h-9 w-9 sm:h-7 sm:w-7 items-center justify-center rounded text-muted transition-colors hover:bg-bg/80 hover:text-ink"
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
              ? [`empty:${status.key}`]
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
              canWrite={canWrite}
              dndDisabled={dndDisabled}
              onSelect={() => onSelectItem(item.id)}
            />
          ))}

          {columnItems.length === 0 && !adding && (
            <EmptyColumnDropTarget
              status={status}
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
                className="w-full text-sm text-ink placeholder:text-muted focus:outline-none"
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
  itemStatusMap: ReadonlyMap<string, string>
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
        const targetStatusKey = extractColumnKey(String(colHit.id))!;
        const itemHits = pointerCollisions.filter((c) => {
          const idStr = String(c.id);
          return extractColumnKey(idStr) === null && itemStatusMap.get(idStr) === targetStatusKey;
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
  onMoveItem
}: KanbanBoardProps) {
  const [activeId, setActiveId] = useState<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const priorityMap = useMemo(() => new Map(priorityOptions.map((o) => [o.key, o])), [priorityOptions]);

  const itemStatusMap = useMemo(() => new Map(items.map((i) => [i.id, i.statusKey])), [items]);
  const collisionDetection = useMemo(
    () => createKanbanCollisionDetection(itemStatusMap),
    [itemStatusMap]
  );

  const grouped = useMemo(() => {
    const map = new Map<string, DatabaseItemSummaryDto[]>();
    for (const s of statusOptions) {
      map.set(s.key, []);
    }
    for (const item of items) {
      const bucket = map.get(item.statusKey);
      if (bucket) bucket.push(item);
      else {
        const firstKey = statusOptions[0]?.key;
        if (firstKey) map.get(firstKey)?.push(item);
      }
    }
    if (!dndDisabled) {
      for (const bucket of map.values()) {
        bucket.sort((a, b) => compareFractionalKeys(a.position, b.position));
      }
    }
    return map;
  }, [items, statusOptions, dndDisabled]);

  const activeItem = useMemo(() => items.find((i) => i.id === activeId) ?? null, [items, activeId]);

  function handleDragStart(event: DragStartEvent) {
    if (dndDisabled) return;
    setActiveId(String(event.active.id));
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveId(null);
    if (dndDisabled) return;
    const { active, over } = event;
    if (!over) return;

    const draggedId = String(active.id);
    const overId = String(over.id);
    if (draggedId === overId) return;

    const draggedItem = items.find((i) => i.id === draggedId);
    if (!draggedItem || draggedItem.isLocked) return;

    let targetStatusKey: string;
    let beforeItemId: string | null = null;
    let afterItemId: string | null = null;

    if (overId.startsWith('col:') || overId.startsWith('empty:')) {
      targetStatusKey = overId.startsWith('col:') ? overId.slice(4) : overId.slice(6);
      const colItems = (grouped.get(targetStatusKey) ?? []).filter((i) => i.id !== draggedId);
      beforeItemId = colItems.length > 0 ? colItems[colItems.length - 1]!.id : null;
      afterItemId = null;
    } else {
      const overItem = items.find((i) => i.id === overId);
      if (!overItem) return;
      targetStatusKey = overItem.statusKey;
      const fullCol = grouped.get(targetStatusKey) ?? [];
      const originalDraggedIdx = fullCol.findIndex((i) => i.id === draggedId);
      const originalOverIdx = fullCol.findIndex((i) => i.id === overId);
      const colWithoutDragged = fullCol.filter((i) => i.id !== draggedId);
      const overIdx = colWithoutDragged.findIndex((i) => i.id === overId);

      if (overIdx === -1) {
        beforeItemId = colWithoutDragged.length > 0 ? colWithoutDragged[colWithoutDragged.length - 1]!.id : null;
      } else if (originalDraggedIdx !== -1 && originalDraggedIdx < originalOverIdx) {
        // Dragging downward inside the same column -> place AFTER overItem (allows dropping at column bottom)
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

    onMoveItem({ itemId: draggedId, statusKey: targetStatusKey, beforeItemId, afterItemId });
  }

  return (
    <div className="space-y-3">
      {dndDisabled && sortHint && (
        <div className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-xs text-muted">
          <Info className="h-3.5 w-3.5 shrink-0 text-accent" />
          <span>{sortHint}</span>
        </div>
      )}

      <DndContext
        sensors={sensors}
        collisionDetection={collisionDetection}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
      >
        <div className="flex gap-4 overflow-x-auto pb-4">
          {statusOptions.map((status) => (
            <KanbanColumn
              key={status.key}
              status={status}
              columnItems={grouped.get(status.key) ?? []}
              priorityMap={priorityMap}
              canWrite={canWrite}
              dndDisabled={dndDisabled}
              onSelectItem={onSelectItem}
              onQuickCreate={onQuickCreate}
            />
          ))}
        </div>

        <DragOverlay>
          {activeItem ? (
            <div className="w-72 rounded-xl border-2 border-accent bg-bg p-3 shadow-xl">
              <TaskCardContent
                item={activeItem}
                priorityOpt={priorityMap.get(activeItem.priorityKey)}
                canWrite={false}
                dndDisabled={true}
              />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
    </div>
  );
}
