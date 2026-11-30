import React from 'react';

export type BadgeColor = 'slate' | 'blue' | 'amber' | 'purple' | 'emerald' | 'rose';

const COLOR_STYLES: Record<BadgeColor, string> = {
  slate: 'bg-[#f1efe9] text-[#4c4a44] border-[#e2dfd7]',
  blue: 'bg-[#e8f2fc] text-[#175ea8] border-[#cfe3f7]',
  amber: 'bg-[#faf1df] text-[#8a4d0e] border-[#edd9b4]',
  purple: 'bg-[#f3eefc] text-[#5e349c] border-[#dfd4f5]',
  emerald: 'bg-[#e8f5ee] text-[#15663d] border-[#cae6d6]',
  rose: 'bg-[#fceeed] text-[#a92f25] border-[#f4d2cf]'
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
