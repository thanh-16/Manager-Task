import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpDown,
  CalendarRange,
  Check,
  Columns3,
  Filter,
  Layers,
  Plus,
  RotateCcw,
  Search,
  X
} from 'lucide-react';
import type { DatabaseViewType } from '@teamdesk/shared';
import type { DatabaseViewDto } from '../../lib/api';
import { renderViewLayoutIcon } from './ViewSettingsPopover';

export interface DatabaseToolbarProps {
  views: DatabaseViewDto[];
  selectedViewId: string | null;
  activeViewType: DatabaseViewType;
  canWrite: boolean;
  hasTimelineView: boolean;
  isCreatingTimeline?: boolean;
  activeFilterCount: number;
  activeSortCount: number;
  visiblePropertiesCount: number;
  totalPropertiesCount: number;
  activeGroupLabel?: string | null;
  searchText: string;
  isViewDirty: boolean;
  isSavingView?: boolean;
  onSelectView: (view: DatabaseViewDto) => void;
  onOpenViewSettings: (anchorEl: HTMLElement) => void;
  onOpenCreateView: () => void;
  onCreateTimelineView: () => void;
  onToggleFilterPopover: (anchorEl: HTMLElement) => void;
  onToggleSortPopover: (anchorEl: HTMLElement) => void;
  onTogglePropertiesPopover: (anchorEl: HTMLElement) => void;
  onToggleGroupPopover: (anchorEl: HTMLElement) => void;
  onResetManualOrder: () => void;
  onChangeSearchText: (next: string) => void;
  onSaveViewForEveryone: () => void;
  onRevertViewChanges: () => void;
  openPopover: 'view-settings' | 'filter' | 'sort' | 'properties' | 'group' | null;
}

export function DatabaseToolbar({
  views,
  selectedViewId,
  activeViewType,
  canWrite,
  hasTimelineView,
  isCreatingTimeline = false,
  activeFilterCount,
  activeSortCount,
  visiblePropertiesCount,
  totalPropertiesCount,
  activeGroupLabel,
  searchText,
  isViewDirty,
  isSavingView = false,
  onSelectView,
  onOpenViewSettings,
  onOpenCreateView,
  onCreateTimelineView,
  onToggleFilterPopover,
  onToggleSortPopover,
  onTogglePropertiesPopover,
  onToggleGroupPopover,
  onResetManualOrder,
  onChangeSearchText,
  onSaveViewForEveryone,
  onRevertViewChanges,
  openPopover
}: DatabaseToolbarProps) {
  const [searchOpen, setSearchOpen] = useState(Boolean(searchText));
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (searchText && !searchOpen) {
      setSearchOpen(true);
    }
  }, [searchText, searchOpen]);

  const showGroupButton = activeViewType === 'board' || activeViewType === 'list';

  return (
    <div className="mb-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2.5">
        {/* Left: View tabs strip + compact + button */}
        <div
          className="flex min-w-0 flex-wrap items-center gap-1"
          role="tablist"
          aria-label="Chế độ xem"
        >
          {views.map((view) => {
            const isSelected = view.id === selectedViewId;
            return (
              <button
                key={view.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                aria-haspopup={isSelected ? 'dialog' : undefined}
                aria-expanded={isSelected && openPopover === 'view-settings' ? true : undefined}
                onClick={(e) => {
                  if (isSelected) {
                    onOpenViewSettings(e.currentTarget);
                  } else {
                    onSelectView(view);
                  }
                }}
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors sm:min-h-0 ${
                  isSelected
                    ? 'bg-accent-soft text-accent ring-1 ring-accent/25'
                    : 'text-muted hover:bg-surface-hover hover:text-ink'
                }`}
                title={isSelected ? 'Bấm để cài đặt chế độ xem' : view.name}
              >
                {renderViewLayoutIcon(isSelected ? activeViewType : view.type)}
                <span>{view.name}</span>
              </button>
            );
          })}

          {canWrite && (
            <button
              type="button"
              aria-label="Tạo view"
              title="Tạo chế độ xem mới"
              onClick={onOpenCreateView}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-dashed border-line text-muted hover:border-accent/50 hover:bg-surface-hover hover:text-ink sm:h-8 sm:w-8"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}

          {canWrite && !hasTimelineView && (
            <button
              type="button"
              onClick={onCreateTimelineView}
              disabled={isCreatingTimeline}
              className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-dashed border-line px-2 py-1 text-xs font-medium text-muted hover:border-accent/50 hover:bg-surface-hover hover:text-ink disabled:opacity-50 sm:min-h-[32px]"
            >
              <CalendarRange className="h-3.5 w-3.5" aria-hidden="true" />
              <span>+ Timeline</span>
            </button>
          )}
        </div>

        {/* Right: Compact Notion toolbar controls */}
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {/* Filter trigger */}
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={openPopover === 'filter'}
            data-testid="toolbar-filter-btn"
            onClick={(e) => onToggleFilterPopover(e.currentTarget)}
            className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors sm:min-h-0 ${
              activeFilterCount > 0 || openPopover === 'filter'
                ? 'border-accent/40 bg-accent-soft text-accent'
                : 'border-line bg-bg text-ink hover:bg-surface-hover'
            }`}
          >
            <Filter className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Bộ lọc</span>
            {activeFilterCount > 0 && (
              <span
                data-testid="filter-count-badge"
                className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-white tabular-nums"
              >
                {activeFilterCount}
              </span>
            )}
          </button>

          {/* Sort trigger */}
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={openPopover === 'sort'}
            data-testid="toolbar-sort-btn"
            onClick={(e) => onToggleSortPopover(e.currentTarget)}
            className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors sm:min-h-0 ${
              activeSortCount > 0 || openPopover === 'sort'
                ? 'border-accent/40 bg-accent-soft text-accent'
                : 'border-line bg-bg text-ink hover:bg-surface-hover'
            }`}
          >
            <ArrowUpDown className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Sắp xếp</span>
            {activeSortCount > 0 && (
              <span
                data-testid="sort-count-badge"
                className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-white tabular-nums"
              >
                {activeSortCount}
              </span>
            )}
          </button>

          {/* Board 1-click unlock DnD when sorted */}
          {activeViewType === 'board' && activeSortCount > 0 && (
            <button
              type="button"
              onClick={onResetManualOrder}
              className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-line bg-surface px-2 py-1 text-xs font-medium text-accent hover:bg-accent-soft sm:min-h-0"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              <span>Về thứ tự cột</span>
            </button>
          )}

          {/* Properties visibility trigger */}
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={openPopover === 'properties'}
            data-testid="toolbar-properties-btn"
            onClick={(e) => onTogglePropertiesPopover(e.currentTarget)}
            className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors sm:min-h-0 ${
              openPopover === 'properties'
                ? 'border-accent/40 bg-accent-soft text-accent'
                : 'border-line bg-bg text-ink hover:bg-surface-hover'
            }`}
          >
            <Columns3 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Thuộc tính</span>
            <span className="text-[11px] text-muted tabular-nums">
              {visiblePropertiesCount}/{totalPropertiesCount}
            </span>
          </button>

          {/* Group By trigger (Board & List) */}
          {showGroupButton && (
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={openPopover === 'group'}
              data-testid="toolbar-group-btn"
              onClick={(e) => onToggleGroupPopover(e.currentTarget)}
              className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors sm:min-h-0 ${
                openPopover === 'group' || (activeViewType === 'list' && activeGroupLabel)
                  ? 'border-accent/40 bg-accent-soft text-accent'
                  : 'border-line bg-bg text-ink hover:bg-surface-hover'
              }`}
            >
              <Layers className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Nhóm</span>
              {activeGroupLabel && (
                <span className="hidden max-w-[90px] truncate text-[11px] opacity-80 sm:inline">
                  · {activeGroupLabel}
                </span>
              )}
            </button>
          )}

          {/* Expandable Search */}
          {searchOpen ? (
            <div className="flex min-w-0 items-center gap-1 rounded-lg border border-accent/50 bg-bg px-2 py-1">
              <Search className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="search"
                aria-label="Lọc task theo từ khóa"
                value={searchText}
                onChange={(e) => onChangeSearchText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    onChangeSearchText('');
                    setSearchOpen(false);
                  }
                }}
                placeholder="Tìm công việc..."
                className="w-32 bg-transparent text-xs text-ink outline-none placeholder:text-muted sm:w-44"
              />
              <button
                type="button"
                aria-label="Đóng tìm kiếm"
                onClick={() => {
                  onChangeSearchText('');
                  setSearchOpen(false);
                }}
                className="inline-flex h-5 w-5 items-center justify-center rounded text-muted hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              aria-label="Mở tìm kiếm"
              title="Tìm công việc"
              data-testid="toolbar-search-toggle"
              onClick={() => {
                setSearchOpen(true);
                window.setTimeout(() => searchInputRef.current?.focus(), 0);
              }}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-bg text-muted hover:bg-surface-hover hover:text-ink sm:h-8 sm:w-8"
            >
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Unsaved-View Banner */}
      {isViewDirty && (
        <div
          role="status"
          data-testid="unsaved-view-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/30 bg-accent-soft/60 px-3 py-1.5 text-xs text-ink"
        >
          <span className="text-ink">
            {canWrite
              ? 'Chế độ xem đang có thay đổi chưa lưu cho nhóm.'
              : 'Đang xem với bộ lọc/tùy chỉnh tạm thời (chế độ chỉ đọc).'}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onRevertViewChanges}
              disabled={isSavingView}
              className="inline-flex min-h-[36px] items-center gap-1 rounded-md border border-line bg-bg px-2.5 py-1 text-xs font-medium text-ink hover:bg-surface-hover disabled:opacity-50 sm:min-h-[28px]"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              <span>Hoàn tác</span>
            </button>
            {canWrite && (
              <button
                type="button"
                onClick={onSaveViewForEveryone}
                disabled={isSavingView}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50 sm:min-h-[28px]"
              >
                <Check className="h-3 w-3" aria-hidden="true" />
                <span>{isSavingView ? 'Đang lưu...' : 'Lưu cho mọi người'}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
