import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  MessageSquare,
  Quote,
  RotateCcw,
  Send,
  Trash2,
  X
} from 'lucide-react';
import { ApiClientError, api, type CommentDto } from '../lib/api';
import { formatDateTimeUtc7, formatRelativeTimeVi } from '../lib/dateTime';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { getInitials } from './Badge';

export interface PendingInlineComment {
  text: string;
  from: number;
  to: number;
}

const DESKTOP_RAIL_MIN_WIDTH = 1024;

export function useIsDesktopInlineRail(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= DESKTOP_RAIL_MIN_WIDTH : true
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const update = () => {
      setIsDesktop(window.innerWidth >= DESKTOP_RAIL_MIN_WIDTH);
    };
    update();
    window.addEventListener('resize', update);

    let mql: MediaQueryList | null = null;
    if (typeof window.matchMedia === 'function') {
      mql = window.matchMedia(`(min-width: ${DESKTOP_RAIL_MIN_WIDTH}px)`);
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', update);
      } else if (typeof mql.addListener === 'function') {
        mql.addListener(update);
      }
    }

    return () => {
      window.removeEventListener('resize', update);
      if (mql) {
        if (typeof mql.removeEventListener === 'function') {
          mql.removeEventListener('change', update);
        } else if (typeof mql.removeListener === 'function') {
          mql.removeListener(update);
        }
      }
    };
  }, []);

  return isDesktop;
}

function collectRepliesChronological(
  rootId: string,
  childrenByParent: Map<string, CommentDto[]>
): CommentDto[] {
  const result: CommentDto[] = [];
  const visited = new Set<string>([rootId]);
  const queue: CommentDto[] = [...(childrenByParent.get(rootId) ?? [])];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    if (visited.has(curr.id)) continue;
    visited.add(curr.id);
    result.push(curr);
    const kids = childrenByParent.get(curr.id);
    if (kids && kids.length > 0) {
      queue.push(...kids);
    }
  }
  result.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  return result;
}

export interface InlineCommentMarginProps {
  pageId: string;
  isDesktop: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  canWriteRole: boolean;
  pendingDraft: PendingInlineComment | null;
  onCancelDraft: () => void;
  onSubmitDraft: (body: string) => Promise<boolean>;
  isSubmittingDraft: boolean;
  draftError: string | null;
  activeAnchorId: string | null;
  onSelectAnchor: (anchorId: string) => void;
  anchoredRoots: CommentDto[];
  childrenByParent: Map<string, CommentDto[]>;
  onDeleteCommentSuccess: (deletedComment: CommentDto) => void;
  showResolved: boolean;
  onToggleShowResolved: () => void;
}

export function InlineCommentMargin({
  pageId,
  isDesktop,
  mobileOpen,
  onCloseMobile,
  canWriteRole,
  pendingDraft,
  onCancelDraft,
  onSubmitDraft,
  isSubmittingDraft,
  draftError,
  activeAnchorId,
  onSelectAnchor,
  anchoredRoots,
  childrenByParent,
  onDeleteCommentSuccess,
  showResolved,
  onToggleShowResolved
}: InlineCommentMarginProps) {
  const session = useWorkspaceStore((s) => s.session);
  const queryClient = useQueryClient();

  const [draftBody, setDraftBody] = useState('');
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mobileDialogRef = useRef<HTMLDivElement | null>(null);
  const draftTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const currentPageIdRef = useRef(pageId);
  currentPageIdRef.current = pageId;
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setDraftBody('');
    setReplyDrafts({});
    setConfirmDeleteId(null);
    setInlineError(null);
  }, [pageId]);

  useEffect(() => {
    if (!pendingDraft) {
      setDraftBody('');
      return;
    }
    window.requestAnimationFrame(() => {
      draftTextareaRef.current?.focus();
    });
  }, [pendingDraft]);

  const openAnchoredRoots = useMemo(
    () => anchoredRoots.filter((r) => !r.isResolved),
    [anchoredRoots]
  );
  const resolvedAnchoredRoots = useMemo(
    () => anchoredRoots.filter((r) => r.isResolved),
    [anchoredRoots]
  );
  const visibleRoots = useMemo(
    () => (showResolved ? anchoredRoots : openAnchoredRoots),
    [anchoredRoots, openAnchoredRoots, showResolved]
  );

  // Scroll active card into view when highlight is clicked in editor
  useEffect(() => {
    if (!activeAnchorId) return;
    const rootEl = containerRef.current;
    if (!rootEl) return;
    const cards = rootEl.querySelectorAll<HTMLElement>('[data-anchor-id]');
    for (const card of cards) {
      if (card.getAttribute('data-anchor-id') === activeAnchorId) {
        card.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        break;
      }
    }
  }, [activeAnchorId, visibleRoots.length, mobileOpen]);

  const invalidateTargets = (targetPageId: string) => {
    void queryClient.invalidateQueries({ queryKey: ['comments', targetPageId] });
    void queryClient.invalidateQueries({ queryKey: ['database'] });
    void queryClient.invalidateQueries({ queryKey: ['database-item'] });
    void queryClient.invalidateQueries({ queryKey: ['activity'] });
  };

  const replyMutation = useMutation({
    mutationFn: ({
      targetPageId,
      parentCommentId,
      body
    }: {
      targetPageId: string;
      parentCommentId: string;
      body: string;
    }) =>
      api.createComment(targetPageId, {
        body,
        parentCommentId
      }),
    onSuccess: (_res, vars) => {
      invalidateTargets(vars.targetPageId);
      if (!mountedRef.current || currentPageIdRef.current !== vars.targetPageId) return;
      setReplyDrafts((prev) => ({ ...prev, [vars.parentCommentId]: '' }));
      setInlineError(null);
    },
    onError: (err, vars) => {
      if (!mountedRef.current || currentPageIdRef.current !== vars.targetPageId) return;
      setInlineError(err instanceof ApiClientError ? err.message : 'Không thể gửi câu trả lời.');
    }
  });

  const resolveMutation = useMutation({
    mutationFn: ({
      id,
      isResolved
    }: {
      id: string;
      isResolved: boolean;
      targetPageId: string;
    }) => api.resolveComment(id, { isResolved }),
    onSuccess: (_res, vars) => {
      invalidateTargets(vars.targetPageId);
      if (!mountedRef.current || currentPageIdRef.current !== vars.targetPageId) return;
      setInlineError(null);
    },
    onError: (err, vars) => {
      if (!mountedRef.current || currentPageIdRef.current !== vars.targetPageId) return;
      setInlineError(
        err instanceof ApiClientError ? err.message : 'Không thể cập nhật trạng thái bình luận.'
      );
    }
  });

  const deleteMutation = useMutation({
    mutationFn: ({ id }: { id: string; comment: CommentDto; targetPageId: string }) =>
      api.deleteComment(id),
    onSuccess: (_res, vars) => {
      invalidateTargets(vars.targetPageId);
      if (!mountedRef.current || currentPageIdRef.current !== vars.targetPageId) return;
      onDeleteCommentSuccess(vars.comment);
      setConfirmDeleteId(null);
      setInlineError(null);
    },
    onError: (err, vars) => {
      if (!mountedRef.current || currentPageIdRef.current !== vars.targetPageId) return;
      setInlineError(err instanceof ApiClientError ? err.message : 'Không thể xóa bình luận.');
    }
  });

  const showMobileDrawer = !isDesktop && (mobileOpen || pendingDraft !== null);

  useFocusTrap(mobileDialogRef, {
    isOpen: showMobileDrawer,
    onEscape: () => {
      if (pendingDraft) {
        onCancelDraft();
      } else {
        onCloseMobile();
      }
    },
    ignoreEscapeWhen: () => useWorkspaceStore.getState().commandPaletteOpen,
    captureEscape: true,
    autoFocus: !pendingDraft
  });

  async function handleDraftSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = draftBody.trim();
    if (!trimmed || isSubmittingDraft) return;
    const ok = await onSubmitDraft(trimmed);
    if (ok && mountedRef.current) {
      setDraftBody('');
    }
  }

  const content = (
    <div ref={containerRef} className="space-y-3">
      {/* Header bar */}
      <div className="flex items-center justify-between gap-2 px-0.5">
        <div className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-ink">
          <MessageSquare className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
          <span className="truncate">Bình luận nội tuyến ({openAnchoredRoots.length})</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {resolvedAnchoredRoots.length > 0 && (
            <button
              type="button"
              onClick={onToggleShowResolved}
              className="rounded px-1.5 py-0.5 text-[11px] font-medium text-accent transition-colors hover:bg-accent-soft"
            >
              {showResolved
                ? 'Ẩn đã giải quyết'
                : `Đã giải quyết (${resolvedAnchoredRoots.length})`}
            </button>
          )}
          {!isDesktop && (
            <button
              type="button"
              onClick={() => {
                if (pendingDraft) onCancelDraft();
                onCloseMobile();
              }}
              aria-label="Đóng bình luận nội tuyến"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {inlineError && (
        <div
          role="alert"
          className="flex items-start justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft px-2.5 py-2 text-xs text-danger"
        >
          <span className="flex min-w-0 items-start gap-1.5 font-medium">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-words">{inlineError}</span>
          </span>
          <button
            type="button"
            onClick={() => setInlineError(null)}
            aria-label="Đóng lỗi bình luận nội tuyến"
            className="shrink-0 rounded p-0.5 hover:bg-bg/60"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Pending Inline Comment Composer */}
      {pendingDraft && canWriteRole && (
        <form
          data-testid="inline-comment-composer"
          onSubmit={(e) => void handleDraftSubmit(e)}
          className="rounded-xl border border-warning/70 bg-bg p-3 space-y-2.5"
          style={{ boxShadow: 'var(--comment-card-shadow)' }}
        >
          <div className="flex items-start gap-1.5 rounded-md border-l-2 border-warning bg-surface px-2 py-1.5 text-xs text-muted">
            <Quote className="mt-0.5 h-3 w-3 shrink-0 text-warning" aria-hidden="true" />
            <span className="line-clamp-2 break-words italic">
              {pendingDraft.text || 'Đoạn văn bản đã chọn'}
            </span>
          </div>

          {draftError && (
            <div
              role="alert"
              className="flex items-start gap-1.5 rounded-md border border-danger/30 bg-danger-soft px-2 py-1.5 text-xs text-danger"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="break-words">{draftError}</span>
            </div>
          )}

          <textarea
            ref={draftTextareaRef}
            rows={3}
            value={draftBody}
            onChange={(e) => setDraftBody(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                onCancelDraft();
              } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                if (draftBody.trim() && !isSubmittingDraft) {
                  void handleDraftSubmit(e);
                }
              }
            }}
            placeholder="Viết bình luận cho đoạn chọn..."
            className="w-full resize-none rounded-lg border border-border-ui/50 bg-bg px-2.5 py-2 text-xs text-ink placeholder:text-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
          />

          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              disabled={isSubmittingDraft}
              onClick={onCancelDraft}
              className="inline-flex min-h-[34px] sm:min-h-0 items-center rounded-md border border-line px-2.5 py-1 text-xs font-medium text-muted hover:bg-surface-hover hover:text-ink disabled:opacity-50"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={isSubmittingDraft || !draftBody.trim()}
              className="inline-flex min-h-[34px] sm:min-h-0 items-center gap-1 rounded-md bg-accent px-3 py-1 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
            >
              <Send className="h-3 w-3" aria-hidden="true" />
              <span>{isSubmittingDraft ? 'Đang gửi...' : 'Gửi bình luận'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Anchored Inline Thread Cards */}
      {visibleRoots.length === 0 && !pendingDraft ? (
        <div className="rounded-xl border border-line bg-surface px-3 py-4 text-center text-xs text-muted">
          Chưa có bình luận nội tuyến nào đang mở.
        </div>
      ) : (
        <div className="space-y-2.5">
          {visibleRoots.map((root) => {
            const anchorId = root.anchorId!;
            const isActive = activeAnchorId === anchorId;
            const replies = collectRepliesChronological(root.id, childrenByParent);
            const canDeleteRoot =
              canWriteRole &&
              Boolean(session && (root.author.id === session.user.id || session.role === 'admin'));
            const replyText = replyDrafts[root.id] ?? '';

            return (
              <article
                key={root.id}
                data-testid="inline-comment-card"
                data-anchor-id={anchorId}
                data-comment-resolved={root.isResolved ? 'true' : 'false'}
                onClick={() => onSelectAnchor(anchorId)}
                className={`cursor-pointer rounded-xl border bg-bg p-3 transition-all ${
                  root.isResolved ? 'opacity-70' : ''
                } ${
                  isActive
                    ? 'border-warning ring-2 ring-[var(--comment-card-active-ring)]'
                    : 'border-line hover:border-border-ui'
                }`}
                style={{ boxShadow: 'var(--comment-card-shadow)' }}
              >
                {/* Quoted Text */}
                <div className="mb-2 flex items-start gap-1.5 rounded-md border-l-2 border-warning bg-surface px-2 py-1 text-[11px] text-muted">
                  <Quote className="mt-0.5 h-3 w-3 shrink-0 text-warning" aria-hidden="true" />
                  <span className="line-clamp-2 break-words italic">
                    {root.anchorText || 'Đoạn văn bản đã neo'}
                  </span>
                </div>

                {/* Root Comment Header */}
                <div className="mb-1.5 flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[10px] font-semibold text-accent">
                      {getInitials(root.author.displayName)}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-ink">
                        {root.author.displayName}
                      </div>
                      <time
                        dateTime={root.createdAt}
                        title={formatDateTimeUtc7(root.createdAt)}
                        className="block text-[10px] text-muted"
                      >
                        {formatRelativeTimeVi(root.createdAt)}
                      </time>
                    </div>
                  </div>

                  {canWriteRole && (
                    <div
                      className="flex shrink-0 items-center gap-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        data-testid="inline-resolve-btn"
                        disabled={resolveMutation.isPending}
                        onClick={() =>
                          resolveMutation.mutate({
                            id: root.id,
                            isResolved: !root.isResolved,
                            targetPageId: pageId
                          })
                        }
                        title={root.isResolved ? 'Mở lại thảo luận' : 'Giải quyết thảo luận'}
                        className="inline-flex min-h-[30px] sm:min-h-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-muted hover:bg-surface-hover hover:text-ink disabled:opacity-50"
                      >
                        {root.isResolved ? (
                          <>
                            <RotateCcw className="h-3 w-3" aria-hidden="true" />
                            <span>Mở lại</span>
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="h-3 w-3 text-success" aria-hidden="true" />
                            <span>Giải quyết</span>
                          </>
                        )}
                      </button>

                      {canDeleteRoot &&
                        (confirmDeleteId === root.id ? (
                          <span className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={deleteMutation.isPending}
                              onClick={() =>
                                deleteMutation.mutate({
                                  id: root.id,
                                  comment: root,
                                  targetPageId: pageId
                                })
                              }
                              className="rounded bg-danger px-1.5 py-0.5 text-[10px] font-semibold text-white hover:opacity-90 disabled:opacity-50"
                            >
                              Xóa
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="text-[10px] text-muted hover:text-ink"
                            >
                              Hủy
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            aria-label="Xóa bình luận nội tuyến"
                            title="Xóa bình luận"
                            onClick={() => setConfirmDeleteId(root.id)}
                            className="inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-danger-soft hover:text-danger"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                          </button>
                        ))}
                    </div>
                  )}
                </div>

                {/* Root Body */}
                <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-xs leading-relaxed text-ink">
                  {root.body}
                </p>

                {/* Replies */}
                {replies.length > 0 && (
                  <div className="mt-2.5 space-y-2 border-t border-line pt-2">
                    {replies.map((reply) => {
                      const canDeleteReply =
                        canWriteRole &&
                        Boolean(
                          session && (reply.author.id === session.user.id || session.role === 'admin')
                        );
                      return (
                        <div key={reply.id} className="space-y-1 pl-2 border-l-2 border-line">
                          <div className="flex items-center justify-between gap-1.5">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-surface-hover text-[9px] font-semibold text-ink">
                                {getInitials(reply.author.displayName)}
                              </span>
                              <span className="truncate text-[11px] font-semibold text-ink">
                                {reply.author.displayName}
                              </span>
                              <time
                                dateTime={reply.createdAt}
                                title={formatDateTimeUtc7(reply.createdAt)}
                                className="shrink-0 text-[10px] text-muted"
                              >
                                {formatRelativeTimeVi(reply.createdAt)}
                              </time>
                            </div>
                            {canDeleteReply && (
                              <button
                                type="button"
                                aria-label="Xóa câu trả lời"
                                disabled={deleteMutation.isPending}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  deleteMutation.mutate({
                                    id: reply.id,
                                    comment: reply,
                                    targetPageId: pageId
                                  });
                                }}
                                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted hover:bg-danger-soft hover:text-danger"
                              >
                                <Trash2 className="h-3 w-3" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                          <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-xs text-ink">
                            {reply.body}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Inline Reply Form */}
                {canWriteRole && !root.isResolved && (
                  <form
                    onClick={(e) => e.stopPropagation()}
                    onSubmit={(e) => {
                      e.preventDefault();
                      const trimmed = replyText.trim();
                      if (!trimmed || replyMutation.isPending) return;
                      replyMutation.mutate({
                        targetPageId: pageId,
                        parentCommentId: root.id,
                        body: trimmed
                      });
                    }}
                    className="mt-2.5 flex items-center gap-1.5 border-t border-line pt-2"
                  >
                    <input
                      type="text"
                      value={replyText}
                      onChange={(e) =>
                        setReplyDrafts((prev) => ({ ...prev, [root.id]: e.target.value }))
                      }
                      placeholder="Viết câu trả lời..."
                      className="min-w-0 flex-1 rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink placeholder:text-muted focus:border-accent focus:bg-bg focus:outline-none"
                    />
                    <button
                      type="submit"
                      aria-label="Gửi câu trả lời"
                      disabled={replyMutation.isPending || !replyText.trim()}
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-accent text-white hover:bg-accent-hover disabled:opacity-45"
                    >
                      <Send className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </form>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );

  // Single-mount architecture: desktop renders ONLY <aside>, mobile renders ONLY bottom-sheet dialog
  if (isDesktop) {
    return (
      <aside
        aria-label="Bình luận nội tuyến"
        data-testid="inline-comments-panel"
        data-print-hide="true"
        className="w-[280px] xl:w-[304px] shrink-0 sticky top-4 max-h-[calc(100dvh-5.5rem)] overflow-y-auto pb-4"
      >
        {content}
      </aside>
    );
  }

  if (!showMobileDrawer) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-40 flex items-end bg-[var(--color-backdrop)]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          if (pendingDraft) onCancelDraft();
          onCloseMobile();
        }
      }}
    >
      <div
        ref={mobileDialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Bình luận nội tuyến"
        data-testid="inline-comments-drawer"
        className="max-h-[75dvh] w-full max-w-full overflow-x-hidden overflow-y-auto rounded-t-2xl border-t border-line bg-bg p-4 shadow-2xl"
      >
        {content}
      </div>
    </div>
  );
}
