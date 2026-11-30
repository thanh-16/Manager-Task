import React from 'react';

export type BadgeColor = 'slate' | 'blue' | 'amber' | 'purple' | 'emerald' | 'rose';

const COLOR_STYLES: Record<BadgeColor, string> = {
  slate: 'bg-slate-100 text-slate-700 border-slate-300',
  blue: 'bg-blue-50 text-blue-800 border-blue-200',
  amber: 'bg-amber-50 text-amber-800 border-amber-200',
  purple: 'bg-purple-50 text-purple-800 border-purple-200',
  emerald: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  rose: 'bg-rose-50 text-rose-800 border-rose-200'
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
      className={`inline-flex whitespace-nowrap shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium leading-tight ${colorStyle} ${className}`}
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
