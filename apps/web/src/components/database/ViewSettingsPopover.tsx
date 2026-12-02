import React, { useEffect, useState } from 'react';
import {
  CalendarDays,
  CalendarRange,
  Check,
  Copy,
  Kanban,
  LayoutGrid,
  List as ListIcon,
  Table2,
  Trash2
} from 'lucide-react';
import type { DatabaseViewType } from '@teamdesk/shared';
import type { DatabaseViewDto } from '../../lib/api';
import { AnchoredPopover } from '../PropertyPickers';
import { ALL_VIEW_LAYOUTS } from './viewUtils';

export interface ViewSettingsPopoverProps {
  anchorEl: HTMLElement | null;
  view: DatabaseViewDto | null;
  activeLayout: DatabaseViewType;
  canWrite: boolean;
  canDelete: boolean;
  isSaving?: boolean;
  onRename: (nextName: string) => void;
  onDuplicate: () => void;
  onChangeLayout: (nextLayout: DatabaseViewType) => void;
  onRequestDelete: () => void;
  onClose: () => void;
}

export function renderViewLayoutIcon(type: DatabaseViewType, className = 'h-3.5 w-3.5') {
  switch (type) {
    case 'board':
      return <Kanban className={className} aria-hidden="true" />;
    case 'table':
      return <Table2 className={className} aria-hidden="true" />;
    case 'list':
      return <ListIcon className={className} aria-hidden="true" />;
    case 'timeline':
      return <CalendarRange className={className} aria-hidden="true" />;
    case 'calendar':
      return <CalendarDays className={className} aria-hidden="true" />;
    case 'gallery':
      return <LayoutGrid className={className} aria-hidden="true" />;
  }
}

export function ViewSettingsPopover({
  anchorEl,
  view,
  activeLayout,
  canWrite,
  canDelete,
  isSaving = false,
  onRename,
  onDuplicate,
  onChangeLayout,
  onRequestDelete,
  onClose
}: ViewSettingsPopoverProps) {
  const [nameDraft, setNameDraft] = useState(view?.name ?? '');

  useEffect(() => {
    setNameDraft(view?.name ?? '');
  }, [view?.id, view?.name, anchorEl]);

  if (!anchorEl || !view) return null;

  const trimmed = nameDraft.trim();
  const nameChanged = Boolean(trimmed) && trimmed !== view.name;

  const handleRenameSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWrite || !nameChanged || isSaving) return;
    onRename(trimmed);
  };

  return (
    <AnchoredPopover
      anchorEl={anchorEl}
      onClose={onClose}
      width={272}
      maxHeight={420}
      className="p-2"
    >
      <div
        role="dialog"
        aria-label={`Cài đặt chế độ xem ${view.name}`}
        data-testid="view-settings-popover"
        className="space-y-2.5 text-xs text-ink"
      >
        {/* Inline Rename */}
        <div>
          <p className="mb-1 px-1 text-[11px] font-medium text-muted">Tên chế độ xem</p>
          {canWrite ? (
            <form onSubmit={handleRenameSubmit} className="flex items-center gap-1.5">
              <input
                type="text"
                aria-label="Đổi tên chế độ xem"
                value={nameDraft}
                maxLength={80}
                onChange={(e) => setNameDraft(e.target.value)}
                className="min-w-0 flex-1 rounded-md border border-line bg-surface px-2 py-1.5 text-xs text-ink outline-none focus:border-accent"
              />
              <button
                type="submit"
                disabled={!nameChanged || isSaving}
                className="inline-flex min-h-[30px] shrink-0 items-center rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-40"
              >
                Lưu
              </button>
            </form>
          ) : (
            <p className="rounded-md bg-surface px-2 py-1.5 font-medium text-ink">{view.name}</p>
          )}
        </div>

        {/* Layout Switcher (all 6 layouts) */}
        <div className="border-t border-line pt-2">
          <p className="mb-1.5 px-1 text-[11px] font-medium text-muted">Bố cục (Layout)</p>
          <div className="grid grid-cols-2 gap-1" role="radiogroup" aria-label="Chọn bố cục chế độ xem">
            {ALL_VIEW_LAYOUTS.map((layout) => {
              const selected = activeLayout === layout.type;
              return (
                <button
                  key={layout.type}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={!canWrite || isSaving}
                  onClick={() => {
                    if (!canWrite) return;
                    onChangeLayout(layout.type);
                  }}
                  className={`flex min-h-[34px] items-center justify-between gap-1.5 rounded-lg border px-2 py-1.5 text-left transition-colors ${
                    selected
                      ? 'border-accent bg-accent-soft text-accent font-medium'
                      : 'border-line bg-bg text-ink hover:bg-surface-hover'
                  } disabled:cursor-not-allowed disabled:opacity-60`}
                >
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    {renderViewLayoutIcon(layout.type, 'h-3.5 w-3.5 shrink-0')}
                    <span className="truncate">{layout.label}</span>
                  </span>
                  {selected && <Check className="h-3 w-3 shrink-0" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
          {!canWrite && (
            <p className="mt-1.5 px-1 text-[11px] text-muted">
              Chế độ chỉ đọc — không thể chỉnh sửa cấu hình chế độ xem.
            </p>
          )}
        </div>

        {/* Actions: Duplicate & Delete */}
        {canWrite && (
          <div className="space-y-1 border-t border-line pt-2">
            <button
              type="button"
              disabled={isSaving}
              onClick={() => {
                onDuplicate();
                onClose();
              }}
              className="flex min-h-[34px] w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-ink hover:bg-surface-hover disabled:opacity-50"
            >
              <Copy className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
              <span>Nhân bản chế độ xem</span>
            </button>
            <button
              type="button"
              disabled={!canDelete || isSaving}
              onClick={() => {
                if (!canDelete) return;
                onClose();
                onRequestDelete();
              }}
              className="flex min-h-[34px] w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-danger hover:bg-danger-soft disabled:cursor-not-allowed disabled:opacity-40"
              title={!canDelete ? 'Cần giữ lại ít nhất 1 chế độ xem' : undefined}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Xóa chế độ xem</span>
            </button>
          </div>
        )}
      </div>
    </AnchoredPopover>
  );
}
