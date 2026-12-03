import React, { useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckSquare,
  ChevronRight,
  FilePlus2,
  FileText,
  Folder,
  Heading,
  Kanban,
  LayoutTemplate,
  Moon,
  RotateCcw,
  Search,
  Sun,
  Trash2,
  X
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { SearchKind } from '@teamdesk/shared';
import { useFocusTrap } from '../hooks/useFocusTrap';
import {
  ApiClientError,
  api,
  type SearchHitDto,
  type SearchOptions,
  type SpaceDto
} from '../lib/api';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { Badge } from './Badge';

export interface CommandPaletteProps {
  spaces?: SpaceDto[];
  activeSpaceId?: string | null;
  canWrite?: boolean;
  onCreatePage?: () => void;
  onOpenTemplates?: () => void;
  onOpenTrash?: () => void;
  onToggleTheme?: () => void;
}

interface QuickActionItem {
  id: string;
  label: string;
  description: string;
  keywords: string[];
  icon: React.ComponentType<{ className?: string }>;
  run: () => void;
}

const KIND_FILTERS: Array<{ value: SearchKind | null; label: string }> = [
  { value: null, label: 'Tất cả' },
  { value: 'page', label: 'Trang' },
  { value: 'task', label: 'Công việc' },
  { value: 'database', label: 'Bảng' }
];

function foldSegment(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();
}

export function normalizeSearchText(value: string): string {
  return foldSegment(value).trim();
}

/**
 * Safely highlights matched substrings in React nodes using grapheme-cluster NFD index
 * mapping + plain indexOf (ZERO dangerouslySetInnerHTML, ZERO RegExp on user input).
 * Accurately handles Vietnamese diacritics, đ/Đ, and astral emoji surrogate pairs.
 */
export function highlightSearchText(text: string, query: string): React.ReactNode {
  if (!text) return text;
  const foldedQuery = normalizeSearchText(query);
  if (!foldedQuery) return text;

  let normStr = '';
  const origStarts: number[] = [];
  const origEnds: number[] = [];
  let i = 0;

  while (i < text.length) {
    const start = i;
    const cp = text.codePointAt(i)!;
    i += cp > 0xffff ? 2 : 1;
    while (i < text.length) {
      const nextCp = text.codePointAt(i)!;
      if (nextCp >= 0x0300 && nextCp <= 0x036f) {
        i += 1;
      } else {
        break;
      }
    }
    const end = i;
    const folded = foldSegment(text.slice(start, end));
    for (let k = 0; k < folded.length; k += 1) {
      normStr += folded[k];
      origStarts.push(start);
      origEnds.push(end);
    }
  }

  if (!normStr) return text;

  const rawTokens = Array.from(new Set(foldedQuery.split(/\s+/).filter(Boolean))).slice(0, 12);
  if (rawTokens.length === 0) return text;

  const significantTokens =
    rawTokens.length > 1 ? rawTokens.filter((t) => t.length >= 2) : rawTokens;
  const tokenTerms = significantTokens.length > 0 ? significantTokens : rawTokens;
  const terms = rawTokens.length > 1 ? [foldedQuery, ...tokenTerms] : tokenTerms;

  const intervals: Array<[number, number]> = [];
  const MAX_MATCHES_PER_TERM = 32;

  for (const term of terms) {
    if (!term) continue;
    let from = 0;
    let hits = 0;
    while (hits < MAX_MATCHES_PER_TERM && from < normStr.length) {
      const idx = normStr.indexOf(term, from);
      if (idx === -1) break;
      const matchStart = origStarts[idx];
      const matchEnd = origEnds[idx + term.length - 1];
      if (matchStart !== undefined && matchEnd !== undefined && matchEnd > matchStart) {
        intervals.push([matchStart, matchEnd]);
      }
      from = idx + term.length;
      hits += 1;
    }
  }

  if (intervals.length === 0) return text;

  intervals.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Array<[number, number]> = [];
  for (const [start, end] of intervals) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) {
      if (end > last[1]) last[1] = end;
    } else {
      merged.push([start, end]);
    }
  }

  const parts: React.ReactNode[] = [];
  let cursor = 0;
  for (let m = 0; m < merged.length; m += 1) {
    const [start, end] = merged[m]!;
    if (start > cursor) {
      parts.push(text.slice(cursor, start));
    }
    parts.push(
      <mark
        key={`hl-${m}-${start}`}
        className="rounded-sm bg-[var(--editor-highlight-yellow)] px-0.5 text-ink"
      >
        {text.slice(start, end)}
      </mark>
    );
    cursor = end;
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return parts;
}

export function CommandPalette({
  spaces,
  activeSpaceId,
  canWrite,
  onCreatePage,
  onOpenTemplates,
  onOpenTrash,
  onToggleTheme
}: CommandPaletteProps = {}) {
  const open = useWorkspaceStore((s) => s.commandPaletteOpen);
  const setOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const theme = useWorkspaceStore((s) => s.theme);
  const toggleTheme = useWorkspaceStore((s) => s.toggleTheme);
  const session = useWorkspaceStore((s) => s.session);
  const storeActiveSpaceId = useWorkspaceStore((s) => s.activeSpaceId);
  const navigate = useNavigate();

  const resolvedSpaces = spaces ?? [];
  const resolvedActiveSpaceId =
    activeSpaceId !== undefined ? activeSpaceId : storeActiveSpaceId;
  const resolvedCanWrite =
    canWrite !== undefined
      ? canWrite
      : Boolean(session && (session.role === 'admin' || session.role === 'member'));
  const resolvedToggleTheme = onToggleTheme ?? toggleTheme;
  const resolvedOpenTrash = onOpenTrash ?? (() => navigate('/trash'));

  const [input, setInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(null);
  const [selectedKind, setSelectedKind] = useState<SearchKind | null>(null);
  const [titleOnly, setTitleOnly] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const trimmedInput = input.replace(/\u0000/g, '').trim();

  const spaceNameById = useMemo(
    () => new Map(resolvedSpaces.map((sp) => [sp.id, sp.name])),
    [resolvedSpaces]
  );

  const effectiveSelectedSpaceId =
    selectedSpaceId && resolvedSpaces.some((sp) => sp.id === selectedSpaceId)
      ? selectedSpaceId
      : null;

  const activeSpaceName = resolvedActiveSpaceId
    ? (spaceNameById.get(resolvedActiveSpaceId) ?? null)
    : null;

  const hasActiveFilters = Boolean(effectiveSelectedSpaceId || selectedKind || titleOnly);

  useFocusTrap(dialogRef, {
    isOpen: open,
    onEscape: () => setOpen(false),
    captureEscape: true
  });

  useEffect(() => {
    if (trimmedInput === debouncedQuery) return;
    const timer = window.setTimeout(() => {
      setDebouncedQuery(trimmedInput);
      setSelectedIndex(0);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [trimmedInput, debouncedQuery]);

  useEffect(() => {
    if (!open) {
      setInput('');
      setDebouncedQuery('');
      setSelectedSpaceId(null);
      setSelectedKind(null);
      setTitleOnly(false);
      setSelectedIndex(0);
    }
  }, [open]);

  const searchOptions = useMemo<SearchOptions | undefined>(() => {
    if (!effectiveSelectedSpaceId && !selectedKind && !titleOnly) return undefined;
    return {
      ...(effectiveSelectedSpaceId ? { spaceId: effectiveSelectedSpaceId } : {}),
      ...(selectedKind ? { kind: selectedKind } : {}),
      ...(titleOnly ? { titleOnly: true } : {})
    };
  }, [effectiveSelectedSpaceId, selectedKind, titleOnly]);

  const searchQuery = useQuery({
    queryKey: ['search', debouncedQuery, effectiveSelectedSpaceId, selectedKind, titleOnly],
    queryFn: () => api.search(debouncedQuery, 15, searchOptions),
    enabled: open,
    placeholderData: keepPreviousData,
    staleTime: 0
  });

  const hits = searchQuery.isLoading || searchQuery.isError ? [] : (searchQuery.data?.items ?? []);
  const activeResultQuery = searchQuery.isPlaceholderData
    ? (searchQuery.data?.query ?? '')
    : debouncedQuery;

  const quickActions = useMemo<QuickActionItem[]>(() => {
    const allActions: QuickActionItem[] = [];

    if (resolvedCanWrite && onCreatePage) {
      allActions.push({
        id: 'create-page',
        label: 'Tạo trang mới',
        description: activeSpaceName
          ? `Tạo trang trong ${activeSpaceName}`
          : 'Tạo trang tài liệu mới',
        keywords: ['tao trang', 'trang moi', 'new page', 'create page', 'them trang', 'tai lieu moi'],
        icon: FilePlus2,
        run: () => {
          setOpen(false);
          onCreatePage();
        }
      });
    }

    allActions.push({
      id: 'toggle-theme',
      label: theme === 'dark' ? 'Chuyển giao diện Sáng' : 'Chuyển giao diện Tối',
      description:
        theme === 'dark'
          ? 'Bật chế độ nền sáng (Light Mode)'
          : 'Bật chế độ nền tối (Dark Mode)',
      keywords: ['toi', 'sang', 'dark', 'light', 'theme', 'giao dien', 'doi giao dien', 'nen', 'che do'],
      icon: theme === 'dark' ? Sun : Moon,
      run: () => {
        resolvedToggleTheme();
        setOpen(false);
      }
    });

    if (onOpenTemplates) {
      allActions.push({
        id: 'open-templates',
        label: 'Mở Kho mẫu',
        description: 'Chọn mẫu tài liệu hoặc mẫu công việc có sẵn',
        keywords: ['kho mau', 'mau', 'template', 'templates', 'gallery', 'mo kho mau'],
        icon: LayoutTemplate,
        run: () => {
          setOpen(false);
          onOpenTemplates();
        }
      });
    }

    allActions.push({
      id: 'open-trash',
      label: 'Mở Thùng rác',
      description: 'Xem và khôi phục tài liệu hoặc bảng đã xóa',
      keywords: ['thung rac', 'rac', 'trash', 'khoi phuc', 'restore', 'da xoa', 'mo thung rac'],
      icon: Trash2,
      run: () => {
        setOpen(false);
        resolvedOpenTrash();
      }
    });

    const normalized = normalizeSearchText(trimmedInput);
    if (!normalized) return allActions;
    return allActions.filter(
      (action) =>
        normalizeSearchText(action.label).includes(normalized) ||
        normalizeSearchText(action.description).includes(normalized) ||
        action.keywords.some((kw) => kw.includes(normalized) || normalized.includes(kw))
    );
  }, [
    resolvedCanWrite,
    onCreatePage,
    activeSpaceName,
    theme,
    resolvedToggleTheme,
    onOpenTemplates,
    resolvedOpenTrash,
    setOpen,
    trimmedInput
  ]);

  const totalSelectable = hits.length + quickActions.length;
  itemRefs.current.length = totalSelectable;

  useEffect(() => {
    setSelectedIndex((prev) => {
      if (totalSelectable === 0) return 0;
      return Math.min(prev, totalSelectable - 1);
    });
  }, [totalSelectable]);

  useEffect(() => {
    if (!open || totalSelectable === 0) return;
    itemRefs.current[selectedIndex]?.scrollIntoView?.({ block: 'nearest' });
  }, [open, selectedIndex, totalSelectable]);

  function openHit(hit: SearchHitDto) {
    setOpen(false);
    if (hit.kind === 'task' && hit.databaseId && hit.itemId) {
      navigate(`/databases/${hit.databaseId}?item=${hit.itemId}`);
    } else if (hit.kind === 'database' && hit.databaseId) {
      navigate(`/databases/${hit.databaseId}`);
    } else if (hit.pageId) {
      navigate(`/pages/${hit.pageId}`);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent?.stopImmediatePropagation?.();
      setOpen(false);
    } else if (e.key === 'ArrowDown' && totalSelectable > 0) {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % totalSelectable);
    } else if (e.key === 'ArrowUp' && totalSelectable > 0) {
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + totalSelectable) % totalSelectable);
    } else if (e.key === 'Enter') {
      // Allow Tab-focused buttons (filter chips, close, retry, rows) to handle their own Enter click
      const targetEl = e.target instanceof HTMLElement ? e.target : null;
      if (targetEl?.closest('button')) return;

      if (totalSelectable > 0) {
        const clampedIdx = Math.min(selectedIndex, totalSelectable - 1);
        if (clampedIdx < hits.length) {
          const targetHit = hits[clampedIdx];
          if (targetHit) {
            e.preventDefault();
            openHit(targetHit);
          }
        } else {
          const targetAction = quickActions[clampedIdx - hits.length];
          if (targetAction) {
            e.preventDefault();
            targetAction.run();
          }
        }
      }
    }
  }

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Tìm kiếm nhanh tài liệu và task"
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-[var(--color-backdrop)] px-4 pb-4 pt-4 sm:pt-16 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        ref={dialogRef}
        className="flex max-h-[calc(100dvh-2rem)] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-line bg-bg shadow-2xl"
        onKeyDown={handleKeyDown}
      >
        {/* Search Input Bar — strictly the ONLY <input> inside CommandPalette */}
        <div className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
          <input
            autoFocus
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Tìm tài liệu, đặc tả kỹ thuật hoặc task theo tiêu đề / nội dung..."
            className="min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-muted focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Đóng tìm kiếm"
            className="inline-flex h-9 w-9 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded text-muted hover:bg-surface-hover hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Button-only Filter Bar (Kind chips + Title-only toggle + Space chips) */}
        <div className="shrink-0 space-y-1.5 border-b border-line bg-surface/60 px-3 py-2 sm:px-4">
          <div
            role="group"
            aria-label="Lọc theo loại"
            className="flex min-w-0 flex-wrap items-center gap-1.5"
          >
            {KIND_FILTERS.map((opt) => {
              const active = selectedKind === opt.value;
              return (
                <button
                  key={opt.value ?? 'all'}
                  type="button"
                  aria-pressed={active}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setSelectedKind(opt.value);
                    setSelectedIndex(0);
                  }}
                  className={`inline-flex min-h-[36px] max-w-full items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors sm:min-h-0 ${
                    active
                      ? 'border-accent bg-accent-soft font-medium text-accent'
                      : 'border-line bg-bg text-muted hover:bg-surface-hover hover:text-ink'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}

            <button
              type="button"
              aria-pressed={titleOnly}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setTitleOnly((prev) => !prev);
                setSelectedIndex(0);
              }}
              className={`inline-flex min-h-[36px] max-w-full items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors sm:min-h-0 ${
                titleOnly
                  ? 'border-accent bg-accent-soft font-medium text-accent'
                  : 'border-line bg-bg text-muted hover:bg-surface-hover hover:text-ink'
              }`}
            >
              <Heading className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>Chỉ tiêu đề</span>
            </button>

            {hasActiveFilters && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setSelectedSpaceId(null);
                  setSelectedKind(null);
                  setTitleOnly(false);
                  setSelectedIndex(0);
                }}
                className="ml-auto inline-flex min-h-[36px] items-center gap-1 rounded-full border border-line bg-bg px-2 py-1 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink sm:min-h-0"
              >
                <RotateCcw className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>Đặt lại</span>
              </button>
            )}
          </div>

          {resolvedSpaces.length > 0 && (
            <div
              role="group"
              aria-label="Lọc theo không gian"
              className="flex max-h-24 min-w-0 flex-wrap items-center gap-1.5 overflow-y-auto sm:max-h-20"
            >
              <button
                type="button"
                aria-pressed={effectiveSelectedSpaceId === null}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setSelectedSpaceId(null);
                  setSelectedIndex(0);
                }}
                className={`inline-flex min-h-[36px] max-w-full items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors sm:min-h-0 ${
                  effectiveSelectedSpaceId === null
                    ? 'border-accent bg-accent-soft font-medium text-accent'
                    : 'border-line bg-bg text-muted hover:bg-surface-hover hover:text-ink'
                }`}
              >
                Tất cả không gian
              </button>

              {resolvedSpaces.map((sp) => {
                const active = effectiveSelectedSpaceId === sp.id;
                return (
                  <button
                    key={sp.id}
                    type="button"
                    aria-pressed={active}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setSelectedSpaceId((prev) => (prev === sp.id ? null : sp.id));
                      setSelectedIndex(0);
                    }}
                    className={`inline-flex min-h-[36px] max-w-full items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors sm:min-h-0 ${
                      active
                        ? 'border-accent bg-accent-soft font-medium text-accent'
                        : 'border-line bg-bg text-muted hover:bg-surface-hover hover:text-ink'
                    }`}
                  >
                    <Folder className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="max-w-[140px] truncate">{sp.name}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="min-h-0 max-h-96 flex-1 overflow-y-auto p-2">
          {/* Quick Actions rendered above search results in DOM order while indexed after hits for ArrowDown/Enter */}
          {quickActions.length > 0 && (
            <div className="mb-2 border-b border-line pb-2">
              <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
                Thao tác nhanh
              </div>
              <ul className="space-y-0.5">
                {quickActions.map((action, actionIdx) => {
                  const navIdx = hits.length + actionIdx;
                  const active = navIdx === selectedIndex;
                  const Icon = action.icon;
                  return (
                    <li key={action.id}>
                      <button
                        ref={(el) => {
                          itemRefs.current[navIdx] = el;
                        }}
                        type="button"
                        onClick={() => action.run()}
                        onMouseEnter={() => setSelectedIndex(navIdx)}
                        className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-1.5 text-left transition-colors ${
                          active ? 'bg-accent-soft text-accent' : 'text-ink hover:bg-surface-hover'
                        }`}
                      >
                        <Icon className="h-4 w-4 shrink-0 text-muted" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-ink">
                            {action.label}
                          </span>
                          <span className="hidden truncate text-xs text-muted sm:block">
                            {action.description}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
            <span>
              {searchQuery.data && activeResultQuery
                ? `Kết quả cho "${activeResultQuery}"`
                : 'Cập nhật gần đây'}
            </span>
          </div>

          {searchQuery.isLoading ? (
            <div className="space-y-2 p-2">
              <div className="h-11 animate-pulse rounded-lg bg-surface" />
              <div className="h-11 animate-pulse rounded-lg bg-surface" />
            </div>
          ) : searchQuery.isError ? (
            <div
              role="alert"
              className="m-2 flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2.5 text-sm text-danger"
            >
              <span className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  {searchQuery.error instanceof ApiClientError
                    ? searchQuery.error.message
                    : 'Không thể tải kết quả tìm kiếm.'}
                </span>
              </span>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void searchQuery.refetch()}
                className="shrink-0 rounded border border-danger/30 px-2.5 py-1 text-xs font-medium hover:bg-bg"
              >
                Thử lại
              </button>
            </div>
          ) : hits.length === 0 ? (
            <div className="px-3 py-8 text-center text-sm text-muted">
              Không tìm thấy tài liệu hoặc task khớp với từ khóa này.
            </div>
          ) : (
            <ul className="space-y-1">
              {hits.map((hit, idx) => {
                const active = idx === selectedIndex;
                const hitKey = `${hit.kind}-${hit.itemId ?? hit.databaseId ?? hit.pageId ?? idx}`;
                const resolvedSpaceName =
                  hit.spaceName?.trim() || spaceNameById.get(hit.spaceId) || null;
                const resolvedDatabaseName = hit.databaseName?.trim() || null;

                return (
                  <li key={hitKey}>
                    <button
                      ref={(el) => {
                        itemRefs.current[idx] = el;
                      }}
                      type="button"
                      onClick={() => openHit(hit)}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      className={`flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors ${
                        active ? 'bg-accent-soft text-accent' : 'text-ink hover:bg-surface-hover'
                      }`}
                    >
                      <span className="mt-0.5 shrink-0 text-muted">
                        {hit.kind === 'database' ? (
                          <Kanban className="h-4 w-4 text-[var(--color-purple)]" aria-hidden="true" />
                        ) : hit.kind === 'task' ? (
                          <CheckSquare className="h-4 w-4 text-accent" aria-hidden="true" />
                        ) : (
                          <FileText className="h-4 w-4" aria-hidden="true" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-ink">
                            {highlightSearchText(hit.title, activeResultQuery)}
                          </span>
                          {hit.kind === 'database' ? (
                            <Badge color="purple">Bảng task</Badge>
                          ) : hit.kind === 'task' ? (
                            <Badge color="blue">{hit.statusKey || 'Task'}</Badge>
                          ) : (
                            <Badge color="slate">Tài liệu</Badge>
                          )}
                        </span>
                        {(resolvedSpaceName || resolvedDatabaseName) && (
                          <span
                            data-testid="search-hit-breadcrumb"
                            className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-muted"
                          >
                            {resolvedSpaceName && (
                              <>
                                <Folder className="h-3 w-3 shrink-0 opacity-75" aria-hidden="true" />
                                <span className="truncate">{resolvedSpaceName}</span>
                              </>
                            )}
                            {resolvedSpaceName && resolvedDatabaseName && (
                              <ChevronRight className="h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />
                            )}
                            {resolvedDatabaseName && (
                              <>
                                {!resolvedSpaceName && (
                                  <Kanban className="h-3 w-3 shrink-0 opacity-75" aria-hidden="true" />
                                )}
                                <span className="truncate">{resolvedDatabaseName}</span>
                              </>
                            )}
                          </span>
                        )}
                        {hit.snippet && (
                          <span className="mt-0.5 block truncate text-xs text-muted">
                            {highlightSearchText(hit.snippet, activeResultQuery)}
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line bg-surface px-4 py-2 text-[11px] text-muted">
          <span>↑↓ di chuyển · Enter mở ngay · Esc đóng</span>
          <span>PostgreSQL Full-Text Search</span>
        </div>
      </div>
    </div>
  );
}
