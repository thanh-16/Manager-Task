import React from 'react';
import { ArrowDown, ArrowUp, Eye, EyeOff, Lock, SlidersHorizontal } from 'lucide-react';
import type { DatabasePropertyDto, SelectOptionDto } from '../../lib/api';
import { AnchoredPopover } from '../PropertyPickers';
import {
  getToggleableProperties,
  resolveVisiblePropertyKeys,
  serializeVisiblePropertyKeys
} from './viewUtils';

export interface PropertiesVisibilityPopoverProps {
  anchorEl: HTMLElement | null;
  properties: DatabasePropertyDto[];
  statusOptions: SelectOptionDto[];
  priorityOptions: SelectOptionDto[];
  visiblePropertyKeys: string[];
  canWrite: boolean;
  onChangeVisibleKeys: (nextKeys: string[]) => void;
  onOpenManageProperties?: () => void;
  onClose: () => void;
}

export function PropertiesVisibilityPopover({
  anchorEl,
  properties,
  statusOptions,
  priorityOptions,
  visiblePropertyKeys,
  canWrite,
  onChangeVisibleKeys,
  onOpenManageProperties,
  onClose
}: PropertiesVisibilityPopoverProps) {
  if (!anchorEl) return null;

  const toggleables = getToggleableProperties(properties, statusOptions, priorityOptions);
  const resolvedVisible = resolveVisiblePropertyKeys(visiblePropertyKeys, properties);
  const visibleSet = new Set(resolvedVisible);

  // Order list: visible items first (in their exact order), then hidden items
  const toggleableMap = new Map(toggleables.map((t) => [t.key, t]));
  const visibleItems = resolvedVisible
    .map((k) => toggleableMap.get(k))
    .filter((x): x is NonNullable<typeof x> => Boolean(x));
  const hiddenItems = toggleables.filter((t) => !visibleSet.has(t.key));

  const commit = (nextVisibleNonTitle: string[]) => {
    onChangeVisibleKeys(serializeVisiblePropertyKeys(nextVisibleNonTitle, properties));
  };

  const handleToggle = (key: string) => {
    if (visibleSet.has(key)) {
      commit(resolvedVisible.filter((k) => k !== key));
    } else {
      commit([...resolvedVisible, key]);
    }
  };

  const handleMove = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= resolvedVisible.length) return;
    const next = [...resolvedVisible];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(target, 0, moved);
    commit(next);
  };

  const handleShowAll = () => {
    commit(toggleables.map((t) => t.key));
  };

  const handleHideAll = () => {
    commit([]);
  };

  return (
    <AnchoredPopover
      anchorEl={anchorEl}
      onClose={onClose}
      width={284}
      maxHeight={420}
      align="right"
      className="p-2"
    >
      <div
        role="dialog"
        aria-label="Hiển thị thuộc tính"
        data-testid="properties-visibility-popover"
        className="space-y-2 text-xs text-ink"
      >
        <div className="flex items-center justify-between gap-2 px-1">
          <span className="font-semibold text-ink">
            Thuộc tính ({resolvedVisible.length + 1}/{toggleables.length + 1})
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleShowAll}
              className="rounded px-1.5 py-0.5 text-[11px] font-medium text-accent hover:bg-accent-soft"
            >
              Hiện tất cả
            </button>
            <button
              type="button"
              onClick={handleHideAll}
              className="rounded px-1.5 py-0.5 text-[11px] font-medium text-muted hover:bg-surface-hover hover:text-ink"
            >
              Ẩn tất cả
            </button>
          </div>
        </div>

        <div className="max-h-64 space-y-1 overflow-y-auto pr-0.5">
          {/* Pinned Title property */}
          <div className="flex items-center justify-between gap-2 rounded-lg bg-surface/60 px-2 py-1.5 text-ink">
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              <Lock className="h-3 w-3 shrink-0 text-muted" aria-hidden="true" />
              <span className="truncate">Tên công việc</span>
            </span>
            <span className="text-[10px] text-muted">Luôn hiện</span>
          </div>

          {/* Visible properties (reorderable) */}
          {visibleItems.map((prop, idx) => (
            <div
              key={prop.key}
              data-testid={`prop-visibility-row-${prop.key}`}
              className="flex items-center justify-between gap-1.5 rounded-lg border border-transparent px-2 py-1 hover:bg-surface-hover"
            >
              <span className="min-w-0 flex-1 truncate font-medium text-ink">{prop.label}</span>
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  aria-label={`Di chuyển ${prop.label} lên`}
                  disabled={idx === 0}
                  onClick={() => handleMove(idx, -1)}
                  className="inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-bg hover:text-ink disabled:opacity-30"
                >
                  <ArrowUp className="h-3 w-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label={`Di chuyển ${prop.label} xuống`}
                  disabled={idx === visibleItems.length - 1}
                  onClick={() => handleMove(idx, 1)}
                  className="inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-bg hover:text-ink disabled:opacity-30"
                >
                  <ArrowDown className="h-3 w-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={true}
                  aria-label={`Ẩn thuộc tính ${prop.label}`}
                  onClick={() => handleToggle(prop.key)}
                  className="inline-flex h-6 w-6 items-center justify-center rounded text-accent hover:bg-accent-soft"
                  title="Đang hiện — bấm để ẩn"
                >
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}

          {/* Hidden properties */}
          {hiddenItems.length > 0 && (
            <div className="border-t border-line pt-1.5">
              <p className="mb-1 px-2 text-[10px] font-medium uppercase tracking-wider text-muted">
                Đang ẩn ({hiddenItems.length})
              </p>
              {hiddenItems.map((prop) => (
                <div
                  key={prop.key}
                  data-testid={`prop-visibility-row-${prop.key}`}
                  className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-muted hover:bg-surface-hover hover:text-ink"
                >
                  <span className="min-w-0 flex-1 truncate">{prop.label}</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={false}
                    aria-label={`Hiện thuộc tính ${prop.label}`}
                    onClick={() => handleToggle(prop.key)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-bg hover:text-ink"
                    title="Đang ẩn — bấm để hiện"
                  >
                    <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {canWrite && onOpenManageProperties && (
          <div className="border-t border-line pt-1.5">
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenManageProperties();
              }}
              className="flex min-h-[32px] w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left font-medium text-ink hover:bg-surface-hover"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
              <span>Quản lý thuộc tính</span>
            </button>
          </div>
        )}
      </div>
    </AnchoredPopover>
  );
}
