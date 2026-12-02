import React from 'react';

export type BadgeColor = 'slate' | 'blue' | 'amber' | 'purple' | 'emerald' | 'rose';

const COLOR_STYLES: Record<BadgeColor, string> = {
  slate: 'bg-[var(--badge-slate-bg)] text-[var(--badge-slate-text)] border-[var(--badge-slate-border)]',
  blue: 'bg-[var(--badge-blue-bg)] text-[var(--badge-blue-text)] border-[var(--badge-blue-border)]',
  amber: 'bg-[var(--badge-amber-bg)] text-[var(--badge-amber-text)] border-[var(--badge-amber-border)]',
  purple: 'bg-[var(--badge-purple-bg)] text-[var(--badge-purple-text)] border-[var(--badge-purple-border)]',
  emerald: 'bg-[var(--badge-emerald-bg)] text-[var(--badge-emerald-text)] border-[var(--badge-emerald-border)]',
  rose: 'bg-[var(--badge-rose-bg)] text-[var(--badge-rose-text)] border-[var(--badge-rose-border)]'
};

export function Badge({
  children,
  color = 'slate',
  className = ''
}: {
  children: React.ReactNode;
  color?: BadgeColor;
  className?: string;
}) {
  const colorStyle = COLOR_STYLES[color] ?? COLOR_STYLES.slate;
  return (
    <span
      className={`inline-flex whitespace-nowrap shrink-0 items-center gap-1 rounded border px-2 py-0.5 text-xs font-medium leading-tight ${colorStyle} ${className}`}
    >
      {children}
    </span>
  );
}

export function getInitials(name: string): string {
  const cleaned = name.replace(/\([^)]*\)/g, ' ').trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}
