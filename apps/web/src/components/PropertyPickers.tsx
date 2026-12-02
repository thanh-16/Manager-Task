import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Search, X } from 'lucide-react';
import { extractDateOnlyInput, normalizeDateOnlyToIso } from '@teamdesk/shared';
import type { MemberDto, SelectOptionDto } from '../lib/api';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { Badge, getInitials } from './Badge';

const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/;

export function isSafeHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_REGEX.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function getLocalDateYmd(offsetDays = 0): string {
  const now = new Date();
  now.setDate(now.getDate() + offsetDays);
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export interface AnchoredPopoverProps {
  anchorEl: HTMLElement | null;
  onClose: () => void;
  width?: number;
  maxHeight?: number;
  align?: 'left' | 'right';
  className?: string;
  children: React.ReactNode;
}

export function AnchoredPopover({
  anchorEl,
  onClose,
  width = 240,
  maxHeight = 280,
  align = 'left',
  className = '',
  children
}: AnchoredPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const [pos, setPos] = useState<{ top: number; left: number; maxWidth: number }>({
    top: 0,
    left: 0,
    maxWidth: width
  });

  useLayoutEffect(() => {
    if (!anchorEl) return;

    const updatePosition = () => {
      const rect = anchorEl.getBoundingClientRect();
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
      const margin = 8;
      const effectiveWidth = Math.min(width, Math.max(180, vw - margin * 2));
      const popHeight = popoverRef.current?.offsetHeight || Math.min(maxHeight, 220);

      let left = align === 'right' ? rect.right - effectiveWidth : rect.left;
      left = Math.max(margin, Math.min(left, vw - effectiveWidth - margin));

      let top = rect.bottom + 6;
      if (top + popHeight > vh - margin && rect.top - popHeight - 6 >= margin) {
        top = rect.top - popHeight - 6;
      } else if (top + popHeight > vh - margin) {
        top = Math.max(margin, vh - popHeight - margin);
      }

      setPos({ top, left, maxWidth: effectiveWidth });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [anchorEl, width, maxHeight, align]);

  useEffect(() => {
    if (!anchorEl) return;

    function handleMouseDown(e: MouseEvent) {
      const target = e.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (anchorEl?.contains(target)) return;
      onCloseRef.current();
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      if (e.defaultPrevented || useWorkspaceStore.getState().commandPaletteOpen) return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
      anchorEl?.focus();
    }

    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [anchorEl]);

  if (!anchorEl || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={popoverRef}
      style={{
        position: 'fixed',
        top: `${pos.top}px`,
        left: `${pos.left}px`,
        width: `${pos.maxWidth}px`,
        maxWidth: 'calc(100vw - 16px)'
      }}
      className={`z-[55] rounded-xl border border-line bg-bg p-1.5 text-ink shadow-xl ${className}`}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    document.body
  );
}

export interface SelectOptionPopoverProps {
  anchorEl: HTMLElement | null;
  options: SelectOptionDto[];
  value: string | null;
  allowClear?: boolean;
  ariaLabel: string;
  onSelect: (key: string | null) => void;
  onClose: () => void;
}

export function SelectOptionPopover({
  anchorEl,
  options,
  value,
  allowClear = false,
  ariaLabel,
  onSelect,
  onClose
}: SelectOptionPopoverProps) {
  const listRef = useRef<HTMLDivElement | null>(null);

  const handleListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []
    );
    if (items.length === 0) return;
    const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = items[(currentIdx + 1) % items.length];
      next?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = items[(currentIdx - 1 + items.length) % items.length];
      prev?.focus();
    } else if (e.key === 'Tab') {
      onClose();
    }
  };

  return (
    <AnchoredPopover anchorEl={anchorEl} onClose={onClose} width={224}>
      <div
        ref={listRef}
        role="listbox"
        aria-label={ariaLabel}
        onKeyDown={handleListKeyDown}
        className="max-h-60 space-y-0.5 overflow-y-auto"
      >
        {options.length === 0 ? (
          <p className="px-2.5 py-2 text-xs text-muted">Chưa có tùy chọn</p>
        ) : (
          options.map((opt) => {
            const active = opt.key === value;
            return (
              <button
                key={opt.key}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  onSelect(opt.key);
                  onClose();
                }}
                className={`flex min-h-[36px] sm:min-h-[30px] w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-surface-hover focus:bg-surface-hover focus:outline-none ${
                  active ? 'bg-surface-hover/70' : ''
                }`}
              >
                <Badge color={opt.color}>{opt.label}</Badge>
                {active && <Check className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={2} />}
              </button>
            );
          })
        )}

        {allowClear && (
          <div className="mt-1 border-t border-line pt-1">
            <button
              type="button"
              role="option"
              aria-selected={!value}
              onClick={() => {
                onSelect(null);
                onClose();
              }}
              className="flex min-h-[36px] sm:min-h-[30px] w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs text-muted transition-colors hover:bg-surface-hover hover:text-ink focus:bg-surface-hover focus:outline-none"
            >
              <X className="h-3.5 w-3.5 shrink-0" />
              <span>Xóa chọn</span>
            </button>
          </div>
        )}
      </div>
    </AnchoredPopover>
  );
}

export interface MultiSelectPopoverProps {
  anchorEl: HTMLElement | null;
  options: SelectOptionDto[];
  values: string[];
  ariaLabel: string;
  disabled?: boolean;
  onToggle: (key: string) => void;
  onClose: () => void;
}

export function MultiSelectPopover({
  anchorEl,
  options,
  values,
  ariaLabel,
  disabled = false,
  onToggle,
  onClose
}: MultiSelectPopoverProps) {
  const listRef = useRef<HTMLDivElement | null>(null);

  const handleListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []
    );
    if (items.length === 0) return;
    const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(currentIdx + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(currentIdx - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Tab') {
      onClose();
    }
  };

  return (
    <AnchoredPopover anchorEl={anchorEl} onClose={onClose} width={236}>
      <div
        ref={listRef}
        role="listbox"
        aria-multiselectable="true"
        aria-label={ariaLabel}
        onKeyDown={handleListKeyDown}
        className="max-h-60 space-y-0.5 overflow-y-auto"
      >
        {options.length === 0 ? (
          <p className="px-2.5 py-2 text-xs text-muted">Chưa có tùy chọn</p>
        ) : (
          options.map((opt) => {
            const active = values.includes(opt.key);
            return (
              <button
                key={opt.key}
                type="button"
                role="option"
                aria-selected={active}
                disabled={disabled}
                onClick={() => {
                  if (!disabled) onToggle(opt.key);
                }}
                className={`flex min-h-[36px] sm:min-h-[30px] w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-surface-hover focus:bg-surface-hover focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${
                  active ? 'bg-surface-hover/70' : ''
                }`}
              >
                <Badge color={opt.color}>{opt.label}</Badge>
                {active && <Check className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={2} />}
              </button>
            );
          })
        )}
      </div>
    </AnchoredPopover>
  );
}

export interface PersonPopoverProps {
  anchorEl: HTMLElement | null;
  members: MemberDto[];
  value: string | null;
  ariaLabel: string;
  onSelect: (userId: string | null) => void;
  onClose: () => void;
}

export function PersonPopover({
  anchorEl,
  members,
  value,
  ariaLabel,
  onSelect,
  onClose
}: PersonPopoverProps) {
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);

  const filteredMembers = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return members;
    return members.filter(
      (m) =>
        m.displayName.toLowerCase().includes(q) ||
        (m.email && m.email.toLowerCase().includes(q))
    );
  }, [members, query]);

  const handleListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    const items = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []
    );
    if (items.length === 0) return;
    const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(currentIdx + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(currentIdx - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Tab') {
      onClose();
    }
  };

  return (
    <AnchoredPopover anchorEl={anchorEl} onClose={onClose} width={252}>
      {members.length > 4 && (
        <div className="mb-1.5 flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2 py-1">
          <Search className="h-3.5 w-3.5 shrink-0 text-muted" />
          <input
            type="text"
            aria-label="Tìm thành viên"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Tìm thành viên..."
            className="w-full bg-transparent text-xs text-ink placeholder:text-[var(--color-placeholder)] focus:outline-none"
          />
        </div>
      )}

      <div
        ref={listRef}
        role="listbox"
        aria-label={ariaLabel}
        onKeyDown={handleListKeyDown}
        className="max-h-60 space-y-0.5 overflow-y-auto"
      >
        <button
          type="button"
          role="option"
          aria-selected={!value}
          onClick={() => {
            onSelect(null);
            onClose();
          }}
          className={`flex min-h-[36px] sm:min-h-[30px] w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-muted transition-colors hover:bg-surface-hover hover:text-ink focus:bg-surface-hover focus:outline-none ${
            !value ? 'bg-surface-hover/70 text-ink' : ''
          }`}
        >
          <span>Chưa gán</span>
          {!value && <Check className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={2} />}
        </button>

        {filteredMembers.length === 0 ? (
          <p className="px-2.5 py-2 text-xs text-muted">Không tìm thấy thành viên</p>
        ) : (
          filteredMembers.map((member) => {
            const active = member.userId === value;
            return (
              <button
                key={member.userId}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  onSelect(member.userId);
                  onClose();
                }}
                className={`flex min-h-[36px] sm:min-h-[30px] w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-ink transition-colors hover:bg-surface-hover focus:bg-surface-hover focus:outline-none ${
                  active ? 'bg-surface-hover/70' : ''
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[10px] font-semibold text-accent">
                    {getInitials(member.displayName)}
                  </span>
                  <span className="truncate">{member.displayName}</span>
                </span>
                {active && <Check className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={2} />}
              </button>
            );
          })
        )}
      </div>
    </AnchoredPopover>
  );
}

export interface DatePopoverProps {
  anchorEl: HTMLElement | null;
  value: string | null | undefined;
  ariaLabel: string;
  error?: string | null;
  /** Return false to keep popover open when parent validation fails (e.g., startDate > dueDate). */
  onChange: (isoOrNull: string | null) => boolean | void;
  onClose: () => void;
}

export function DatePopover({
  anchorEl,
  value,
  ariaLabel,
  error,
  onChange,
  onClose
}: DatePopoverProps) {
  const [localInput, setLocalInput] = useState(() => extractDateOnlyInput(value));

  useEffect(() => {
    setLocalInput(extractDateOnlyInput(value));
  }, [value]);

  const commitDateString = (rawYmd: string, closeOnSuccess = true) => {
    setLocalInput(rawYmd);
    const iso = normalizeDateOnlyToIso(rawYmd);
    const ok = onChange(iso);
    if (ok !== false && closeOnSuccess) {
      onClose();
    }
  };

  return (
    <AnchoredPopover anchorEl={anchorEl} onClose={onClose} width={256}>
      <div
        data-testid="date-property-popover"
        role="group"
        aria-label={ariaLabel}
        className="space-y-2 p-1"
      >
        <input
          type="date"
          autoFocus
          aria-label="Chọn ngày"
          value={localInput}
          onChange={(e) => commitDateString(e.target.value, true)}
          className="min-h-[36px] sm:min-h-0 w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs text-ink tabular-nums focus:border-accent focus:outline-none"
        />

        {error && (
          <p role="alert" className="text-[11px] font-medium text-danger">
            {error}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <button
            type="button"
            onClick={() => commitDateString(getLocalDateYmd(0), true)}
            className="min-h-[36px] sm:min-h-0 rounded-md border border-line bg-surface px-2 py-1 text-[11px] font-medium text-ink transition-colors hover:bg-surface-hover"
          >
            Hôm nay
          </button>
          <button
            type="button"
            onClick={() => commitDateString(getLocalDateYmd(1), true)}
            className="min-h-[36px] sm:min-h-0 rounded-md border border-line bg-surface px-2 py-1 text-[11px] font-medium text-ink transition-colors hover:bg-surface-hover"
          >
            Ngày mai
          </button>
          <button
            type="button"
            onClick={() => commitDateString('', true)}
            className="ml-auto min-h-[36px] sm:min-h-0 rounded-md px-2 py-1 text-[11px] font-medium text-muted transition-colors hover:bg-surface-hover hover:text-danger"
          >
            Xóa ngày
          </button>
        </div>
      </div>
    </AnchoredPopover>
  );
}
