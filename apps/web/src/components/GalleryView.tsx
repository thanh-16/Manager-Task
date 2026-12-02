import React, { useMemo, useRef, useState } from 'react';
import { Calendar, Image, LayoutGrid, Lock, MessageSquare, Plus, User, X } from 'lucide-react';
import { formatDateOnlyVi, type DatabaseViewGalleryCover } from '@teamdesk/shared';
import type {
  DatabaseItemSummaryDto,
  DatabasePropertyDto,
  MemberDto,
  SelectOptionDto
} from '../lib/api';
import { renderNodeIcon } from './AppShell';
import { PropertyValueChip } from './database/PropertyValueChip';

export interface GalleryViewProps {
  items: DatabaseItemSummaryDto[];
  properties: DatabasePropertyDto[];
  statusOptions: SelectOptionDto[];
  priorityOptions: SelectOptionDto[];
  members: MemberDto[];
  visiblePropertyKeys: string[];
  canWrite: boolean;
  galleryCover?: DatabaseViewGalleryCover;
  onChangeGalleryCover?: (cover: DatabaseViewGalleryCover) => void;
  onSelectItem: (itemId: string) => void;
  onQuickCreate?: (title: string) => Promise<unknown> | void;
}

const COVER_BG_STYLES: Record<SelectOptionDto['color'], string> = {
  slate: 'bg-[var(--timeline-slate-bg)] text-[var(--timeline-slate-text)]',
  blue: 'bg-[var(--timeline-blue-bg)] text-[var(--timeline-blue-text)]',
  amber: 'bg-[var(--timeline-amber-bg)] text-[var(--timeline-amber-text)]',
  purple: 'bg-[var(--timeline-purple-bg)] text-[var(--timeline-purple-text)]',
  emerald: 'bg-[var(--timeline-emerald-bg)] text-[var(--timeline-emerald-text)]',
  rose: 'bg-[var(--timeline-rose-bg)] text-[var(--timeline-rose-text)]'
};

const DOT_STYLES: Record<SelectOptionDto['color'], string> = {
  slate: 'bg-[var(--kanban-slate-dot)]',
  blue: 'bg-[var(--kanban-blue-dot)]',
  amber: 'bg-[var(--kanban-amber-dot)]',
  purple: 'bg-[var(--kanban-purple-dot)]',
  emerald: 'bg-[var(--kanban-emerald-dot)]',
  rose: 'bg-[var(--kanban-rose-dot)]'
};

const COVER_MODE_OPTIONS: Array<{ value: DatabaseViewGalleryCover; label: string }> = [
  { value: 'none', label: 'Không có' },
  { value: 'cover', label: 'Ảnh bìa' },
  { value: 'content', label: 'Nội dung' }
];

function extractFirstTextPreview(
  item: DatabaseItemSummaryDto,
  textProperties: DatabasePropertyDto[]
): string | null {
  if (!item.customValues) return null;
  for (const prop of textProperties) {
    const val = item.customValues[prop.key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

export function GalleryView({
  items,
  properties,
  statusOptions,
  priorityOptions,
  members,
  visiblePropertyKeys,
  canWrite,
  galleryCover,
  onChangeGalleryCover,
  onSelectItem,
  onQuickCreate
}: GalleryViewProps) {
  const [uncontrolledCover, setUncontrolledCover] = useState<DatabaseViewGalleryCover>('cover');
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [creatingPending, setCreatingPending] = useState(false);
  const creatingPendingRef = useRef(false);
  const addCardBtnRef = useRef<HTMLButtonElement | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);

  const coverMode = galleryCover ?? uncontrolledCover;

  const statusMap = useMemo(() => new Map(statusOptions.map((o) => [o.key, o])), [statusOptions]);
  const priorityMap = useMemo(() => new Map(priorityOptions.map((o) => [o.key, o])), [priorityOptions]);
  const textProperties = useMemo(
    () => properties.filter((p) => !p.isSystem && p.type === 'text'),
    [properties]
  );

  const handleChangeCover = (next: DatabaseViewGalleryCover) => {
    if (galleryCover === undefined) {
      setUncontrolledCover(next);
    }
    onChangeGalleryCover?.(next);
  };

  const handleCancelCreate = (restoreFocus = false) => {
    if (creatingPendingRef.current || creatingPending) return;
    setCreating(false);
    setNewTitle('');
    if (restoreFocus) {
      window.requestAnimationFrame(() => addCardBtnRef.current?.focus());
    }
  };

  const handleSubmitCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWrite || !onQuickCreate || creatingPendingRef.current || creatingPending) return;
    const trimmed = newTitle.trim();
    if (!trimmed) return;
    creatingPendingRef.current = true;
    setCreatingPending(true);
    setCreateError(null);
    try {
      await onQuickCreate(trimmed);
      setNewTitle('');
      setCreating(false);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Không thể tạo công việc mới.');
    } finally {
      creatingPendingRef.current = false;
      setCreatingPending(false);
    }
  };

  return (
    <div data-testid="gallery-view" className="min-w-0 max-w-full space-y-4">
      {createError && (
        <div
          role="alert"
          className="rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-2 text-xs font-medium text-danger"
        >
          {createError}
        </div>
      )}

      {/* Gallery Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface px-4 py-2.5">
        <div className="inline-flex items-center gap-2 text-xs font-medium text-muted">
          <LayoutGrid className="h-4 w-4 text-muted" strokeWidth={1.6} aria-hidden="true" />
          <span className="rounded border border-line bg-bg px-2 py-0.5 font-medium text-ink tabular-nums">
            {items.length} mục
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 text-xs text-muted">
            <Image className="h-3.5 w-3.5" strokeWidth={1.6} aria-hidden="true" />
            <span>Bìa thẻ:</span>
          </span>
          <div
            role="group"
            aria-label="Hiển thị ảnh bìa thẻ"
            className="inline-flex items-center rounded-md border border-line bg-bg p-0.5"
          >
            {COVER_MODE_OPTIONS.map((opt) => {
              const active = coverMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  data-testid={`gallery-cover-${opt.value}`}
                  aria-pressed={active}
                  onClick={() => handleChangeCover(opt.value)}
                  className={`min-h-[30px] sm:min-h-0 rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                    active
                      ? 'bg-accent-soft text-accent'
                      : 'text-muted hover:bg-surface-hover hover:text-ink'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Empty State + Responsive Card Grid */}
      {items.length === 0 && (!canWrite || !onQuickCreate) ? (
        <div className="rounded-xl border border-dashed border-line bg-bg px-4 py-10 text-center text-sm text-muted">
          Không có công việc nào khớp bộ lọc hiện tại.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((item) => {
            const statusOpt = statusMap.get(item.statusKey);
            const priorityOpt = priorityMap.get(item.priorityKey);
            const statusColor = statusOpt?.color ?? 'slate';
            const priorityColor = priorityOpt?.color ?? 'slate';
            const customTextPreview =
              coverMode === 'content' ? extractFirstTextPreview(item, textProperties) : null;
            const startVi = formatDateOnlyVi(item.startDate);
            const dueVi = formatDateOnlyVi(item.dueDate);
            const dateSummary =
              startVi && dueVi && startVi !== dueVi
                ? `${startVi} → ${dueVi}`
                : dueVi || startVi || null;

            return (
              <button
                key={item.id}
                type="button"
                data-testid={`gallery-card-${item.id}`}
                onClick={() => onSelectItem(item.id)}
                className="group flex min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-bg text-left transition-colors hover:border-accent/50 hover:bg-surface-hover/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              >
                {/* Cover Mode: 'cover' */}
                {coverMode === 'cover' && (
                  <div
                    data-testid={`gallery-card-cover-${item.id}`}
                    className={`relative flex h-24 w-full items-center justify-center border-b border-line ${COVER_BG_STYLES[statusColor]}`}
                  >
                    <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-line/60 bg-bg/85 text-ink shadow-xs">
                      {renderNodeIcon(item.icon, 'page', 'h-6 w-6')}
                    </span>
                    {priorityOpt && (
                      <span
                        title={`Ưu tiên: ${priorityOpt.label}`}
                        className="absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-full border border-line bg-bg/90 px-2 py-0.5 text-[10px] font-medium text-ink"
                      >
                        <span
                          aria-hidden="true"
                          className={`h-1.5 w-1.5 rounded-full ${DOT_STYLES[priorityColor]}`}
                        />
                        <span>{priorityOpt.label}</span>
                      </span>
                    )}
                  </div>
                )}

                {/* Cover Mode: 'content' */}
                {coverMode === 'content' && (
                  <div
                    data-testid={`gallery-card-content-${item.id}`}
                    className="flex h-24 w-full flex-col justify-between overflow-hidden border-b border-line bg-surface/70 p-3 text-[11px] text-muted"
                  >
                    {customTextPreview ? (
                      <p className="line-clamp-3 break-words leading-relaxed text-ink/90">
                        {customTextPreview}
                      </p>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="flex items-center gap-1.5 text-ink/90">
                          <span
                            aria-hidden="true"
                            className={`h-2 w-2 shrink-0 rounded-full ${DOT_STYLES[statusColor]}`}
                          />
                          <span className="truncate font-medium">
                            {statusOpt?.label ?? item.statusKey}
                          </span>
                        </div>
                        {dateSummary && (
                          <div className="flex items-center gap-1.5 tabular-nums">
                            <Calendar className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span className="truncate">{dateSummary}</span>
                          </div>
                        )}
                        {item.assignee && (
                          <div className="flex items-center gap-1.5">
                            <User className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span className="truncate">{item.assignee.displayName}</span>
                          </div>
                        )}
                        {!dateSummary && !item.assignee && (
                          <p className="italic text-muted">Mở thẻ để xem và chỉnh sửa nội dung chi tiết...</p>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Card Body */}
                <div className="flex min-w-0 flex-1 flex-col gap-2 p-3">
                  <div className="flex min-w-0 items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-1 items-start gap-1.5">
                      {item.icon && (
                        <span className="mt-0.5 shrink-0 text-muted">
                          {renderNodeIcon(item.icon, 'page', 'h-4 w-4')}
                        </span>
                      )}
                      <span className="min-w-0 flex-1 break-words text-sm font-medium text-ink group-hover:text-accent">
                        {item.title}
                      </span>
                    </div>
                    {item.isLocked && (
                      <Lock
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning"
                        strokeWidth={1.6}
                        aria-label="Task bị khóa"
                      />
                    )}
                  </div>

                  {visiblePropertyKeys.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {visiblePropertyKeys.map((key) => (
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
                  )}

                  {(item.openCommentCount ?? 0) > 0 && (
                    <div className="mt-auto flex items-center gap-1 pt-1 text-[11px] text-muted tabular-nums">
                      <MessageSquare className="h-3 w-3" aria-hidden="true" />
                      <span>{item.openCommentCount} bình luận</span>
                    </div>
                  )}
                </div>
              </button>
            );
          })}

          {/* "+ Tạo mới" Card (Viewer Gated) */}
          {canWrite && onQuickCreate && (
            <div className="flex min-w-0 flex-col">
              {creating ? (
                <form
                  data-testid="gallery-add-form"
                  onSubmit={(e) => void handleSubmitCreate(e)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      handleCancelCreate(true);
                    }
                  }}
                  className="flex h-full min-h-[124px] flex-col justify-between gap-3 rounded-xl border border-accent bg-bg p-3 shadow-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-ink">Tạo công việc mới</span>
                    <button
                      type="button"
                      aria-label="Hủy tạo mới"
                      disabled={creatingPending}
                      onClick={() => handleCancelCreate(false)}
                      className="inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-surface-hover hover:text-ink disabled:opacity-50"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                  <input
                    autoFocus
                    type="text"
                    aria-label="Tiêu đề công việc mới"
                    placeholder="Nhập tiêu đề công việc..."
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      disabled={creatingPending}
                      onClick={() => handleCancelCreate(false)}
                      className="rounded-md border border-line bg-bg px-2.5 py-1 text-xs font-medium text-muted hover:bg-surface-hover hover:text-ink disabled:opacity-50"
                    >
                      Hủy
                    </button>
                    <button
                      type="submit"
                      disabled={!newTitle.trim() || creatingPending}
                      className="rounded-md bg-accent px-2.5 py-1 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
                    >
                      {creatingPending ? 'Đang thêm...' : 'Thêm'}
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  ref={addCardBtnRef}
                  type="button"
                  data-testid="gallery-add-card"
                  onClick={() => {
                    setCreateError(null);
                    setCreating(true);
                  }}
                  className="flex h-full min-h-[124px] w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-line bg-surface/40 p-4 text-xs font-medium text-muted transition-colors hover:border-accent hover:bg-accent-soft/40 hover:text-accent"
                >
                  <Plus className="h-5 w-5" strokeWidth={1.7} aria-hidden="true" />
                  <span>Tạo mới</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
