import React from 'react';
import { Calendar, CheckSquare, Square } from 'lucide-react';
import { extractDateOnlyInput, formatDateOnlyVi, getTodayDateOnlyUtc7 } from '@teamdesk/shared';
import type {
  DatabaseItemSummaryDto,
  DatabasePropertyDto,
  MemberDto,
  SelectOptionDto
} from '../../lib/api';
import { Badge, getInitials } from '../Badge';

export interface PropertyValueChipProps {
  item: DatabaseItemSummaryDto;
  propertyKey: string;
  properties: DatabasePropertyDto[];
  statusOptions: SelectOptionDto[];
  priorityOptions: SelectOptionDto[];
  members?: MemberDto[];
  /** Compact variant used in Timeline / narrow inline views */
  compact?: boolean;
  /** Whether to show assignee display name next to initials */
  showAssigneeName?: boolean;
}

export function PropertyValueChip({
  item,
  propertyKey,
  properties,
  statusOptions,
  priorityOptions,
  members = [],
  compact = false,
  showAssigneeName = false
}: PropertyValueChipProps) {
  if (propertyKey === 'status') {
    const opt = statusOptions.find((o) => o.key === item.statusKey);
    if (!opt && !item.statusKey) return null;
    return (
      <Badge color={opt?.color ?? 'slate'} className={compact ? 'text-[10px]' : undefined}>
        {opt?.label ?? item.statusKey}
      </Badge>
    );
  }

  if (propertyKey === 'priority') {
    const opt = priorityOptions.find((o) => o.key === item.priorityKey);
    if (!opt && !item.priorityKey) return null;
    return (
      <Badge color={opt?.color ?? 'slate'} className={compact ? 'text-[10px]' : undefined}>
        {opt?.label ?? item.priorityKey}
      </Badge>
    );
  }

  if (propertyKey === 'assignee') {
    if (!item.assignee) return null;
    return (
      <span
        className="inline-flex items-center gap-1.5 text-[11px] text-muted"
        title={item.assignee.displayName}
      >
        <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface text-[10px] font-semibold text-ink ring-1 ring-line">
          {getInitials(item.assignee.displayName)}
        </span>
        {showAssigneeName && (
          <span className="max-w-[110px] truncate text-ink">{item.assignee.displayName}</span>
        )}
      </span>
    );
  }

  if (propertyKey === 'start_date') {
    const formatted = formatDateOnlyVi(item.startDate);
    if (!formatted) return null;
    return (
      <span
        className="inline-flex items-center gap-1 text-[11px] text-muted tabular-nums"
        title={`Bắt đầu: ${formatted}`}
      >
        <Calendar className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>{formatted}</span>
      </span>
    );
  }

  if (propertyKey === 'due_date') {
    const dueYmd = extractDateOnlyInput(item.dueDate);
    const formatted = formatDateOnlyVi(item.dueDate);
    if (!formatted) return null;
    const isOverdue = Boolean(dueYmd && item.statusKey !== 'done' && dueYmd < getTodayDateOnlyUtc7());
    return (
      <span
        className={`inline-flex items-center gap-1 text-[11px] tabular-nums ${
          isOverdue ? 'font-medium text-danger' : 'text-muted'
        }`}
        title={`Hạn: ${formatted}`}
      >
        <Calendar className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>{formatted}</span>
      </span>
    );
  }

  const prop = properties.find((p) => p.key === propertyKey);
  if (!prop) return null;
  const raw = item.customValues?.[prop.key];

  if (prop.type === 'checkbox') {
    const checked = raw === true;
    return (
      <span
        className={`inline-flex items-center gap-1 rounded-md border border-line bg-surface px-1.5 py-0.5 text-[11px] ${
          checked ? 'text-accent' : 'text-muted'
        }`}
        title={`${prop.name}: ${checked ? 'Đã chọn' : 'Chưa chọn'}`}
      >
        {checked ? (
          <CheckSquare className="h-3 w-3 shrink-0" aria-hidden="true" />
        ) : (
          <Square className="h-3 w-3 shrink-0" aria-hidden="true" />
        )}
        <span className="max-w-[100px] truncate">{prop.name}</span>
      </span>
    );
  }

  if (raw === null || raw === undefined || raw === '') return null;

  if (prop.type === 'select' || prop.type === 'status') {
    if (typeof raw !== 'string') return null;
    const opt = (prop.configJson?.options ?? []).find((o) => o.key === raw);
    return (
      <Badge color={opt?.color ?? 'slate'} className={compact ? 'text-[10px]' : undefined}>
        {opt?.label ?? raw}
      </Badge>
    );
  }

  if (prop.type === 'multi_select') {
    if (!Array.isArray(raw) || raw.length === 0) return null;
    const opts = prop.configJson?.options ?? [];
    return (
      <span className="inline-flex flex-wrap items-center gap-1">
        {raw.slice(0, compact ? 2 : 4).map((val) => {
          const opt = opts.find((o) => o.key === val);
          return (
            <Badge
              key={String(val)}
              color={opt?.color ?? 'slate'}
              className={compact ? 'text-[10px]' : undefined}
            >
              {opt?.label ?? String(val)}
            </Badge>
          );
        })}
      </span>
    );
  }

  if (prop.type === 'person') {
    if (typeof raw !== 'string') return null;
    const member = members.find((m) => m.userId === raw);
    const label = member?.displayName ?? 'Thành viên';
    return (
      <span
        className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-1.5 py-0.5 text-[11px] text-ink"
        title={`${prop.name}: ${label}`}
      >
        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-bg text-[9px] font-semibold">
          {getInitials(label)}
        </span>
        <span className="max-w-[96px] truncate">{label}</span>
      </span>
    );
  }

  if (prop.type === 'date') {
    if (typeof raw !== 'string') return null;
    const formatted = formatDateOnlyVi(raw);
    if (!formatted) return null;
    return (
      <span
        className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-1.5 py-0.5 text-[11px] text-muted tabular-nums"
        title={`${prop.name}: ${formatted}`}
      >
        <Calendar className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>{formatted}</span>
      </span>
    );
  }

  if (prop.type === 'number') {
    const text = typeof raw === 'number' ? String(raw) : String(raw);
    return (
      <span
        className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-1.5 py-0.5 text-[11px] text-ink tabular-nums"
        title={`${prop.name}: ${text}`}
      >
        <span className="text-muted">{prop.name}:</span>
        <span className="font-medium">{text}</span>
      </span>
    );
  }

  // text / url / fallback
  const textVal = String(raw).trim();
  if (!textVal) return null;
  return (
    <span
      className="inline-flex max-w-[160px] items-center gap-1 truncate rounded-md border border-line bg-surface px-1.5 py-0.5 text-[11px] text-ink"
      title={`${prop.name}: ${textVal}`}
    >
      <span className="shrink-0 text-muted">{prop.name}:</span>
      <span className="truncate">{textVal}</span>
    </span>
  );
}
