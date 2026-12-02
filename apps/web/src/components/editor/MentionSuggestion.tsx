import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { formatDateOnlyVi } from '@teamdesk/shared';
import { Calendar, CheckSquare, FileText, Loader2, User } from 'lucide-react';
import { api, type MemberDto, type SearchHitDto } from '../../lib/api';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { getLocalDateYmd } from '../PropertyPickers';
import type { MentionType } from './MentionBlock';

export type MentionTriggerMode = 'at' | 'wikilink';

export interface MentionTriggerMatch {
  mode: MentionTriggerMode;
  query: string;
  rangeFrom: number;
  rangeTo: number;
}

export interface MentionState {
  open: boolean;
  mode: MentionTriggerMode;
  query: string;
  rangeFrom: number;
  rangeTo: number;
  selectedIndex: number;
}

export interface MentionCandidate {
  key: string;
  id: string;
  label: string;
  mentionType: MentionType;
  group: 'user' | 'content' | 'date';
  subtitle?: string;
}

const WIKILINK_TRIGGER_REGEX = /\[\[([^\[\]\0\n\r]{0,60})$/u;
const AT_TRIGGER_REGEX = /(?:^|[\s(\[{\0])@([^\s@\[\]/\0\n\r][^\n\r@\[\]/\0]{0,31})?$/u;
const ISO_DATE_EXACT_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function normalizeMentionSearch(input: string): string {
  return input
    .replace(/[đĐ]/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function detectMentionTrigger(state: Editor['state']): MentionTriggerMatch | null {
  const { from, empty, $from } = state.selection;
  if (!empty) return null;
  if ($from.parent.type.name === 'codeBlock') return null;

  const textBefore = $from.parent.textBetween(0, $from.parentOffset, '\0', '\0');

  const wikiMatch = textBefore.match(WIKILINK_TRIGGER_REGEX);
  if (wikiMatch) {
    const query = wikiMatch[1] ?? '';
    return {
      mode: 'wikilink',
      query,
      rangeFrom: from - (query.length + 2),
      rangeTo: from
    };
  }

  const atMatch = textBefore.match(AT_TRIGGER_REGEX);
  if (atMatch) {
    const query = atMatch[1] ?? '';
    // Auto-dismiss normal sentences typed after an unmatched '@'
    const spaceCount = (query.match(/\s/g) ?? []).length;
    if (spaceCount > 2) return null;
    return {
      mode: 'at',
      query,
      rangeFrom: from - (query.length + 1),
      rangeTo: from
    };
  }

  return null;
}

export function isMentionContextValid(state: Editor['state'], activeMention: MentionState): boolean {
  if (!activeMention.open) return false;
  const detected = detectMentionTrigger(state);
  if (!detected) return false;
  return detected.mode === activeMention.mode && detected.rangeFrom === activeMention.rangeFrom;
}

export function buildQuickDateCandidates(query: string): MentionCandidate[] {
  const today = getLocalDateYmd(0);
  const tomorrow = getLocalDateYmd(1);
  const nextWeek = getLocalDateYmd(7);

  const presets: Array<{ id: string; label: string; subtitle: string; keywords: string[] }> = [
    {
      id: today,
      label: `Hôm nay (${formatDateOnlyVi(today)})`,
      subtitle: today,
      keywords: ['hom nay', 'today', today, formatDateOnlyVi(today)]
    },
    {
      id: tomorrow,
      label: `Ngày mai (${formatDateOnlyVi(tomorrow)})`,
      subtitle: tomorrow,
      keywords: ['ngay mai', 'tomorrow', tomorrow, formatDateOnlyVi(tomorrow)]
    },
    {
      id: nextWeek,
      label: `Tuần sau (${formatDateOnlyVi(nextWeek)})`,
      subtitle: nextWeek,
      keywords: ['tuan sau', 'next week', nextWeek, formatDateOnlyVi(nextWeek)]
    }
  ];

  const qNorm = normalizeMentionSearch(query);
  const results: MentionCandidate[] = [];

  for (const preset of presets) {
    if (
      !qNorm ||
      normalizeMentionSearch(preset.label).includes(qNorm) ||
      preset.keywords.some((kw) => normalizeMentionSearch(kw).includes(qNorm))
    ) {
      results.push({
        key: `date:${preset.id}:${preset.label}`,
        id: preset.id,
        label: preset.label,
        mentionType: 'date',
        group: 'date',
        subtitle: preset.subtitle
      });
    }
  }

  const trimmed = query.trim();
  if (ISO_DATE_EXACT_REGEX.test(trimmed)) {
    const formatted = formatDateOnlyVi(trimmed);
    if (formatted && !results.some((r) => r.id === trimmed)) {
      results.push({
        key: `date:custom:${trimmed}`,
        id: trimmed,
        label: formatted,
        mentionType: 'date',
        group: 'date',
        subtitle: trimmed
      });
    }
  }

  return results;
}

// Per-workspace lazy cache for workspace members (30s TTL) so opening `@` is instant without eager PageEditorPage fetches
const membersCache: { workspaceId: string | null; fetchedAt: number; items: MemberDto[] } = {
  workspaceId: null,
  fetchedAt: 0,
  items: []
};
const MEMBERS_CACHE_TTL_MS = 30_000;

export function clearMentionMembersCache(): void {
  membersCache.workspaceId = null;
  membersCache.fetchedAt = 0;
  membersCache.items = [];
}

export function useMentionCandidates({
  open,
  mode,
  query,
  getEpoch
}: {
  open: boolean;
  mode: MentionTriggerMode;
  query: string;
  getEpoch: () => number;
}) {
  const workspaceId = useWorkspaceStore((s) => s.session?.workspace.id ?? null);
  const [members, setMembers] = useState<MemberDto[]>([]);
  const [searchHits, setSearchHits] = useState<SearchHitDto[]>([]);
  const [loading, setLoading] = useState(false);

  const searchSeqRef = useRef(0);
  const membersSeqRef = useRef(0);
  const prevModeRef = useRef<MentionTriggerMode>(mode);

  // Lazy load workspace members when '@' popup opens
  useEffect(() => {
    if (!open || mode !== 'at') {
      membersSeqRef.current += 1;
      return;
    }
    const now = Date.now();
    if (
      membersCache.workspaceId === workspaceId &&
      membersCache.fetchedAt > 0 &&
      now - membersCache.fetchedAt < MEMBERS_CACHE_TTL_MS
    ) {
      setMembers(membersCache.items);
      return;
    }

    const seq = ++membersSeqRef.current;
    const capturedEpoch = getEpoch();
    void api
      .listMembers({ includeInactive: false, limit: 100 })
      .then((res) => {
        if (seq !== membersSeqRef.current || getEpoch() !== capturedEpoch) return;
        const items = Array.isArray(res?.items) ? res.items : [];
        membersCache.workspaceId = workspaceId;
        membersCache.fetchedAt = Date.now();
        membersCache.items = items;
        setMembers(items);
      })
      .catch(() => {
        if (seq !== membersSeqRef.current || getEpoch() !== capturedEpoch) return;
        setMembers([]);
      });

    return () => {
      membersSeqRef.current += 1;
    };
  }, [open, mode, workspaceId, getEpoch]);

  // Debounced search for pages & tasks (immediate when query is empty)
  useEffect(() => {
    if (!open) {
      searchSeqRef.current += 1;
      setSearchHits([]);
      setLoading(false);
      prevModeRef.current = mode;
      return;
    }

    if (prevModeRef.current !== mode) {
      prevModeRef.current = mode;
      setSearchHits([]);
    }

    const seq = ++searchSeqRef.current;
    const capturedEpoch = getEpoch();
    const delayMs = query.trim().length === 0 ? 0 : 150;
    setLoading(true);

    const timer = window.setTimeout(() => {
      void api
        .search(query.trim(), 15)
        .then((res) => {
          if (seq !== searchSeqRef.current || getEpoch() !== capturedEpoch) return;
          const items = Array.isArray(res?.items) ? res.items : [];
          setSearchHits(items.filter((h) => (h.kind === 'page' || h.kind === 'task') && Boolean(h.pageId)));
          setLoading(false);
        })
        .catch(() => {
          if (seq !== searchSeqRef.current || getEpoch() !== capturedEpoch) return;
          setSearchHits([]);
          setLoading(false);
        });
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
      searchSeqRef.current += 1;
    };
  }, [open, mode, query, getEpoch]);

  const candidates = useMemo<MentionCandidate[]>(() => {
    if (!open) return [];
    const qNorm = normalizeMentionSearch(query);
    const list: MentionCandidate[] = [];

    if (mode === 'at') {
      const matchedMembers = members
        .filter((m) => {
          if (!qNorm) return true;
          return (
            normalizeMentionSearch(m.displayName).includes(qNorm) ||
            normalizeMentionSearch(m.email).includes(qNorm)
          );
        })
        .slice(0, 6);

      for (const m of matchedMembers) {
        list.push({
          key: `user:${m.userId}`,
          id: m.userId,
          label: m.displayName,
          mentionType: 'user',
          group: 'user',
          subtitle: m.email
        });
      }
    }

    const contentHits = searchHits.slice(0, mode === 'wikilink' ? 12 : 6);
    for (const hit of contentHits) {
      if (!hit.pageId) continue;
      list.push({
        key: `${hit.kind}:${hit.pageId}`,
        id: hit.pageId,
        label: hit.title,
        mentionType: hit.kind === 'task' ? 'task' : 'page',
        group: 'content',
        subtitle: hit.kind === 'task' ? hit.statusKey ?? 'Task' : 'Trang'
      });
    }

    if (mode === 'at') {
      list.push(...buildQuickDateCandidates(query));
    }

    return list;
  }, [open, mode, query, members, searchHits]);

  return { candidates, loading };
}

export interface MentionSuggestionMenuProps {
  menuRef: React.RefObject<HTMLDivElement | null>;
  mode: MentionTriggerMode;
  query: string;
  position: { left: number; top: number; width: number; maxHeight: number };
  candidates: MentionCandidate[];
  selectedIndex: number;
  loading: boolean;
  onSelect: (candidate: MentionCandidate) => void;
  onHoverIndex: (index: number) => void;
}

const GROUP_LABELS: Record<MentionCandidate['group'], string> = {
  user: 'Thành viên',
  content: 'Trang & Công việc',
  date: 'Ngày tháng'
};

export function MentionSuggestionMenu({
  menuRef,
  mode,
  query,
  position,
  candidates,
  selectedIndex,
  loading,
  onSelect,
  onHoverIndex
}: MentionSuggestionMenuProps) {
  const sections = useMemo(() => {
    const groups: Array<{ group: MentionCandidate['group']; items: Array<{ item: MentionCandidate; flatIndex: number }> }> = [];
    const byGroup = new Map<MentionCandidate['group'], Array<{ item: MentionCandidate; flatIndex: number }>>();

    candidates.forEach((item, flatIndex) => {
      let bucket = byGroup.get(item.group);
      if (!bucket) {
        bucket = [];
        byGroup.set(item.group, bucket);
        groups.push({ group: item.group, items: bucket });
      }
      bucket.push({ item, flatIndex });
    });

    return groups;
  }, [candidates]);

  return (
    <div
      ref={menuRef}
      role="listbox"
      aria-label={mode === 'wikilink' ? 'Gợi ý liên kết trang' : 'Gợi ý đề cập'}
      data-testid="mention-suggestion-menu"
      style={{
        left: `${position.left}px`,
        top: `${position.top}px`,
        width: `${position.width}px`,
        maxHeight: `${position.maxHeight}px`
      }}
      className="fixed z-50 flex max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-xl border border-line bg-bg shadow-xl"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-line bg-surface px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
        <span className="truncate">
          {mode === 'wikilink' ? 'Liên kết trang / công việc' : 'Đề cập thành viên, trang, ngày'}
          {query ? ` — "${query}"` : ''}
        </span>
        {loading && <Loader2 className="h-3 w-3 shrink-0 animate-spin text-accent" aria-hidden="true" />}
      </div>

      {candidates.length === 0 ? (
        <div className="px-3 py-3 text-xs text-muted">
          {loading ? 'Đang tìm kiếm...' : 'Không tìm thấy gợi ý phù hợp.'}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-1">
          {sections.map((section) => (
            <div key={section.group} className="mb-1 last:mb-0">
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-muted">
                {GROUP_LABELS[section.group]}
              </div>
              {section.items.map(({ item, flatIndex }) => {
                const selected = flatIndex === selectedIndex;
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      onSelect(item);
                    }}
                    onMouseEnter={() => onHoverIndex(flatIndex)}
                    className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                      selected ? 'bg-accent-soft text-accent' : 'text-ink hover:bg-surface-hover'
                    }`}
                  >
                    <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-line bg-surface text-muted">
                      {item.mentionType === 'user' ? (
                        <User className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : item.mentionType === 'task' ? (
                        <CheckSquare className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : item.mentionType === 'date' ? (
                        <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium">{item.label}</span>
                      {item.subtitle && (
                        <span className="block truncate text-[11px] text-muted">{item.subtitle}</span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
