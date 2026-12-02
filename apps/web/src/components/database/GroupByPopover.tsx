import React from 'react';
import { Check, EyeOff, Layers } from 'lucide-react';
import type { DatabaseViewType } from '@teamdesk/shared';
import type { DatabasePropertyDto } from '../../lib/api';
import { AnchoredPopover } from '../PropertyPickers';
import { getGroupableProperties } from './viewUtils';

export interface GroupByPopoverProps {
  anchorEl: HTMLElement | null;
  viewType: DatabaseViewType;
  properties: DatabasePropertyDto[];
  groupByPropertyId: string | null;
  hideEmptyGroups: boolean;
  hasCollapsedGroups: boolean;
  onChangeGroupBy: (propertyId: string | null) => void;
  onToggleHideEmptyGroups: (next: boolean) => void;
  onExpandAllGroups?: () => void;
  onCollapseAllGroups?: () => void;
  onClose: () => void;
}

export function GroupByPopover({
  anchorEl,
  viewType,
  properties,
  groupByPropertyId,
  hideEmptyGroups,
  hasCollapsedGroups,
  onChangeGroupBy,
  onToggleHideEmptyGroups,
  onExpandAllGroups,
  onCollapseAllGroups,
  onClose
}: GroupByPopoverProps) {
  if (!anchorEl) return null;

  const groupable = getGroupableProperties(properties);
  const statusProp = properties.find((p) => p.isSystem && p.key === 'status') ?? null;
  const effectiveSelectedId =
    groupByPropertyId ?? (viewType === 'board' ? (statusProp?.id ?? null) : null);

  return (
    <AnchoredPopover
      anchorEl={anchorEl}
      onClose={onClose}
      width={256}
      maxHeight={380}
      align="right"
      className="p-2"
    >
      <div
        role="dialog"
        aria-label="Nhóm theo"
        data-testid="group-by-popover"
        className="space-y-2.5 text-xs text-ink"
      >
        <div className="flex items-center gap-1.5 px-1">
          <Layers className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
          <span className="font-semibold text-ink">Nhóm theo</span>
        </div>

        <div className="max-h-52 space-y-0.5 overflow-y-auto" role="listbox" aria-label="Chọn thuộc tính nhóm">
          {viewType === 'list' && (
            <button
              type="button"
              role="option"
              aria-selected={effectiveSelectedId === null}
              onClick={() => onChangeGroupBy(null)}
              className={`flex min-h-[32px] w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                effectiveSelectedId === null
                  ? 'bg-accent-soft font-medium text-accent'
                  : 'text-ink hover:bg-surface-hover'
              }`}
            >
              <span>Không nhóm</span>
              {effectiveSelectedId === null && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
            </button>
          )}

          {groupable.map((prop) => {
            const selected = effectiveSelectedId === prop.id;
            return (
              <button
                key={prop.id}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => onChangeGroupBy(prop.id)}
                className={`flex min-h-[32px] w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                  selected
                    ? 'bg-accent-soft font-medium text-accent'
                    : 'text-ink hover:bg-surface-hover'
                }`}
              >
                <span className="min-w-0 truncate">{prop.name}</span>
                {selected && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
              </button>
            );
          })}
        </div>

        {(viewType === 'board' || effectiveSelectedId !== null) && (
          <div className="space-y-1.5 border-t border-line pt-2">
            <button
              type="button"
              role="switch"
              aria-checked={hideEmptyGroups}
              onClick={() => onToggleHideEmptyGroups(!hideEmptyGroups)}
              className="flex min-h-[32px] w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-ink hover:bg-surface-hover"
            >
              <span className="inline-flex items-center gap-2">
                <EyeOff className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                <span>Ẩn nhóm trống</span>
              </span>
              <span
                className={`inline-flex h-4 w-7 items-center rounded-full p-0.5 transition-colors ${
                  hideEmptyGroups ? 'bg-accent justify-end' : 'bg-line justify-start'
                }`}
              >
                <span className="h-3 w-3 rounded-full bg-bg shadow-xs" />
              </span>
            </button>

            {(onExpandAllGroups || onCollapseAllGroups) && (
              <div className="flex items-center justify-between gap-1 px-1 pt-0.5">
                {onCollapseAllGroups && (
                  <button
                    type="button"
                    onClick={onCollapseAllGroups}
                    className="rounded px-1.5 py-1 text-[11px] text-muted hover:bg-surface-hover hover:text-ink"
                  >
                    Thu gọn tất cả
                  </button>
                )}
                {onExpandAllGroups && (
                  <button
                    type="button"
                    disabled={!hasCollapsedGroups}
                    onClick={onExpandAllGroups}
                    className="rounded px-1.5 py-1 text-[11px] font-medium text-accent hover:bg-accent-soft disabled:opacity-40"
                  >
                    Mở rộng tất cả
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </AnchoredPopover>
  );
}
