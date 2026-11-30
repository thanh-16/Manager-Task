import React, { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { AlertCircle, CheckSquare, FileText, Kanban, Search, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { ApiClientError, api, type SearchHitDto } from '../lib/api';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { Badge } from './Badge';

export function CommandPalette() {
  const open = useWorkspaceStore((s) => s.commandPaletteOpen);
  const setOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const navigate = useNavigate();

  const [input, setInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const trimmedInput = input.trim();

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
      setSelectedIndex(0);
    }
  }, [open]);

  const searchQuery = useQuery({
    queryKey: ['search', debouncedQuery],
    queryFn: () => api.search(debouncedQuery, 15),
    enabled: open,
    placeholderData: keepPreviousData,
    staleTime: 0
  });

  const hits = searchQuery.data?.items ?? [];
  const activeResultQuery = searchQuery.isPlaceholderData
    ? (searchQuery.data?.query ?? '')
    : debouncedQuery;

  useEffect(() => {
    setSelectedIndex((prev) => {
      if (hits.length === 0) return 0;
      return Math.min(prev, hits.length - 1);
    });
  }, [hits.length]);

  useEffect(() => {
    if (!open || hits.length === 0) return;
    itemRefs.current[selectedIndex]?.scrollIntoView?.({ block: 'nearest' });
  }, [open, selectedIndex, hits.length]);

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
    } else if (e.key === 'ArrowDown' && hits.length > 0) {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % hits.length);
    } else if (e.key === 'ArrowUp' && hits.length > 0) {
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + hits.length) % hits.length);
    } else if (e.key === 'Enter' && hits.length > 0) {
      const targetHit = hits[Math.min(selectedIndex, hits.length - 1)];
      if (targetHit) {
        e.preventDefault();
        openHit(targetHit);
      }
    }
  }

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Tìm kiếm nhanh tài liệu và task"
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/40 px-4 pb-4 pt-4 sm:pt-20 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        ref={dialogRef}
        className="flex max-h-[calc(100dvh-2rem)] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-line bg-bg shadow-2xl"
        onKeyDown={handleKeyDown}
      >
        <div className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-muted" />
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
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 max-h-96 flex-1 overflow-y-auto p-2">
          <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
            {searchQuery.data && activeResultQuery ? `Kết quả cho "${activeResultQuery}"` : 'Cập nhật gần đây'}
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
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>
                  {searchQuery.error instanceof ApiClientError
                    ? searchQuery.error.message
                    : 'Không thể tải kết quả tìm kiếm.'}
                </span>
              </span>
              <button
                type="button"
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
                          <Kanban className="h-4 w-4 text-purple-600" />
                        ) : hit.kind === 'task' ? (
                          <CheckSquare className="h-4 w-4 text-accent" />
                        ) : (
                          <FileText className="h-4 w-4" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-ink">{hit.title}</span>
                          {hit.kind === 'database' ? (
                            <Badge color="purple">Bảng task</Badge>
                          ) : hit.kind === 'task' ? (
                            <Badge color="blue">{hit.statusKey || 'Task'}</Badge>
                          ) : (
                            <Badge color="slate">Tài liệu</Badge>
                          )}
                        </span>
                        {hit.snippet && (
                          <span className="mt-0.5 block truncate text-xs text-muted">{hit.snippet}</span>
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
