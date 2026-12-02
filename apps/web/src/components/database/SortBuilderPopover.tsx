import React from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Plus, RotateCcw, Trash2 } from 'lucide-react';
import type { DatabaseViewSort } from '@teamdesk/shared';
import type { DatabasePropertyDto, SelectOptionDto } from '../../lib/api';
import { AnchoredPopover } from '../PropertyPickers';
import { getQueryProperties, normalizeCorePropertyKey } from './viewUtils';

export interface SortBuilderPopoverProps {
  anchorEl: HTMLElement | null;
  sorts: DatabaseViewSort[];
  properties: DatabasePropertyDto[];
  statusOptions: SelectOptionDto[];
  priorityOptions: SelectOptionDto[];
  onChangeSorts: (nextSorts: DatabaseViewSort[]) => void;
  onResetManualOrder: () => void;
  onClose: () => void;
}

export function SortBuilderPopover({
  anchorEl,
  sorts,
  properties,
  statusOptions,
  priorityOptions,
  onChangeSorts,
  onResetManualOrder,
  onClose
}: SortBuilderPopoverProps) {
  if (!anchorEl) return null;

  const queryProps = getQueryProperties(properties, statusOptions, priorityOptions);
  const usedKeys = new Set(sorts.map((s) => normalizeCorePropertyKey(s.propertyKey)));

  const handleAddSort = () => {
    if (sorts.length >= 10) return;
    const nextProp = queryProps.find((p) => !usedKeys.has(p.key));
    if (!nextProp) return;
    onChangeSorts([...sorts, { propertyKey: nextProp.key, direction: 'asc' }]);
  };

  const handleUpdateKey = (index: number, nextKey: string) => {
    const next = [...sorts];
    const curr = next[index];
    if (!curr) return;
    next[index] = { ...curr, propertyKey: nextKey };
    onChangeSorts(next);
  };

  const handleUpdateDir = (index: number, direction: 'asc' | 'desc') => {
    const next = [...sorts];
    const curr = next[index];
    if (!curr) return;
    next[index] = { ...curr, direction };
    onChangeSorts(next);
  };

  const handleMove = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= sorts.length) return;
    const next = [...sorts];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(target, 0, moved);
    onChangeSorts(next);
  };

  const handleRemove = (index: number) => {
    onChangeSorts(sorts.filter((_, i) => i !== index));
  };

  return (
    <AnchoredPopover
      anchorEl={anchorEl}
      onClose={onClose}
      width={356}
      maxHeight={400}
      align="right"
      className="p-2.5"
    >
      <div
        role="dialog"
        aria-label="Sắp xếp công việc"
        data-testid="sort-builder-popover"
        className="space-y-2.5 text-xs text-ink"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-semibold text-ink">
            <ArrowUpDown className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
            <span>Sắp xếp nhiều cấp</span>
          </div>
          {sorts.length > 0 && (
            <button
              type="button"
              onClick={onResetManualOrder}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-accent hover:bg-accent-soft"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              <span>Xóa sắp xếp</span>
            </button>
          )}
        </div>

        <div className="max-h-56 space-y-1.5 overflow-y-auto pr-0.5">
          {sorts.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line px-3 py-3 text-center text-muted">
              Đang dùng thứ tự thủ công của cột. Thêm cấp sắp xếp bên dưới.
            </p>
          ) : (
            sorts.map((sort, index) => {
              const currentKey = normalizeCorePropertyKey(sort.propertyKey);
              return (
                <div
                  key={`${index}-${currentKey}`}
                  data-testid={`sort-rule-row-${index}`}
                  className="flex flex-wrap items-center gap-1.5 rounded-lg border border-line bg-bg p-1.5"
                >
                  <select
                    aria-label={`Thuộc tính sắp xếp ${index + 1}`}
                    value={currentKey}
                    onChange={(e) => handleUpdateKey(index, e.target.value)}
                    className="min-w-[115px] flex-1 rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent"
                  >
                    {queryProps.map((p) => {
                      const takenByOther = usedKeys.has(p.key) && p.key !== currentKey;
                      return (
                        <option key={p.key} value={p.key} disabled={takenByOther}>
                          {p.label}
                        </option>
                      );
                    })}
                  </select>

                  <select
                    aria-label={`Chiều sắp xếp ${index + 1}`}
                    value={sort.direction}
                    onChange={(e) => handleUpdateDir(index, e.target.value as 'asc' | 'desc')}
                    className="rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent"
                  >
                    <option value="asc">Tăng dần</option>
                    <option value="desc">Giảm dần</option>
                  </select>

                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      aria-label={`Ưu tiên sắp xếp ${index + 1} lên`}
                      disabled={index === 0}
                      onClick={() => handleMove(index, -1)}
                      className="inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-surface-hover hover:text-ink disabled:opacity-30"
                    >
                      <ArrowUp className="h-3 w-3" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Ưu tiên sắp xếp ${index + 1} xuống`}
                      disabled={index === sorts.length - 1}
                      onClick={() => handleMove(index, 1)}
                      className="inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-surface-hover hover:text-ink disabled:opacity-30"
                    >
                      <ArrowDown className="h-3 w-3" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Xóa sắp xếp ${index + 1}`}
                      onClick={() => handleRemove(index)}
                      className="inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-danger-soft hover:text-danger"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-line pt-2">
          <button
            type="button"
            disabled={sorts.length >= 10 || usedKeys.size >= queryProps.length}
            onClick={handleAddSort}
            className="inline-flex min-h-[30px] items-center gap-1 rounded-md px-2 py-1 font-medium text-accent hover:bg-accent-soft disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Thêm sắp xếp</span>
          </button>
          <span className="text-[11px] text-muted tabular-nums">{sorts.length}/10</span>
        </div>
      </div>
    </AnchoredPopover>
  );
}
