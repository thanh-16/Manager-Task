import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2, Edit3, MessageSquare, Quote, RotateCcw, Send, Trash2, X } from 'lucide-react';
import { ApiClientError, api, type CommentDto } from '../lib/api';
import { usePageComments } from '../hooks/usePageComments';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { getInitials } from './Badge';

export interface CommentThreadProps {
  pageId: string;
  activeAnchorId?: string | null;
  highlightedCommentId?: string | null;
  onSelectAnchor?: (anchorId: string) => void;
  onDeleteCommentSuccess?: (deletedComment: CommentDto) => void;
  hideTopBorder?: boolean;
}

export function CommentThread({
  pageId,
  activeAnchorId = null,
  highlightedCommentId = null,
  onSelectAnchor,
  onDeleteCommentSuccess,
  hideTopBorder = false
}: CommentThreadProps) {
  const session = useWorkspaceStore((s) => s.session);
  const canWrite = session?.role === 'admin' || session?.role === 'member';
  const queryClient = useQueryClient();

  const [body, setBody] = useState('');
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [commentError, setCommentError] = useState<string | null>(null);

  const currentPageIdRef = useRef(pageId);
  currentPageIdRef.current = pageId;
  const mountedRef = useRef(true);
  const sectionRef = useRef<HTMLElement | null>(null);
  const lastScrolledHighlightRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setBody('');
    setReplyTo(null);
    setEditingId(null);
    setEditingBody('');
    setConfirmDeleteId(null);
    setCommentError(null);
    lastScrolledHighlightRef.current = null;
  }, [pageId]);

  const {
    query: commentsQuery,
    commentById,
    childrenByParent,
    roots,
    openCount,
    resolvedRootCount
  } = usePageComments(pageId);

  const invalidateCommentTargets = (targetPageId: string) => {
    void queryClient.invalidateQueries({ queryKey: ['comments', targetPageId] });
    void queryClient.invalidateQueries({ queryKey: ['database'] });
    void queryClient.invalidateQueries({ queryKey: ['database-item'] });
    void queryClient.invalidateQueries({ queryKey: ['activity'] });
  };

  const createMutation = useMutation({
    mutationFn: (payload: { pageId: string; body: string; parentCommentId?: string | null }) =>
      api.createComment(payload.pageId, {
        body: payload.body,
        parentCommentId: payload.parentCommentId
      }),
    onMutate: () => {
      setBody('');
      setReplyTo(null);
      setCommentError(null);
    },
    onSuccess: (_res, vars) => {
      invalidateCommentTargets(vars.pageId);
    },
    onError: (err, vars) => {
      if (!mountedRef.current || currentPageIdRef.current !== vars.pageId) {
        return;
      }
      setBody((prev) => (prev ? prev : vars.body));
      if (vars.parentCommentId) {
        setReplyTo((prev) => prev ?? vars.parentCommentId ?? null);
      }
      setCommentError(err instanceof ApiClientError ? err.message : 'Không thể gửi bình luận.');
    }
  });

  const editMutation = useMutation({
    mutationFn: ({ id, nextBody }: { id: string; nextBody: string; targetPageId: string }) =>
      api.updateComment(id, { body: nextBody }),
    onSuccess: (_res, vars) => {
      invalidateCommentTargets(vars.targetPageId);
      if (!mountedRef.current || currentPageIdRef.current !== vars.targetPageId) return;
      setEditingId(null);
      setEditingBody('');
      setCommentError(null);
    },
    onError: (err, vars) => {
      if (!mountedRef.current || currentPageIdRef.current !== vars.targetPageId) return;
      setCommentError(err instanceof ApiClientError ? err.message : 'Không thể sửa bình luận.');
    }
  });

  const deleteMutation = useMutation({
    mutationFn: ({ id }: { id: string; comment: CommentDto; targetPageId: string }) =>
      api.deleteComment(id),
    onSuccess: (_res, vars) => {
      invalidateCommentTargets(vars.targetPageId);
      if (!mountedRef.current || currentPageIdRef.current !== vars.targetPageId) return;
      onDeleteCommentSuccess?.(vars.comment);
      setConfirmDeleteId(null);
      if (replyTo === vars.id) setReplyTo(null);
      if (editingId === vars.id) {
        setEditingId(null);
        setEditingBody('');
      }
      setCommentError(null);
    },
    onError: (err, vars) => {
      if (!mountedRef.current || currentPageIdRef.current !== vars.targetPageId) return;
      setCommentError(err instanceof ApiClientError ? err.message : 'Không thể xóa bình luận.');
    }
  });

  const resolveMutation = useMutation({
    mutationFn: ({ id, isResolved }: { id: string; isResolved: boolean; targetPageId: string }) =>
      api.resolveComment(id, { isResolved }),
    onSuccess: (_res, vars) => {
      invalidateCommentTargets(vars.targetPageId);
      if (!mountedRef.current || currentPageIdRef.current !== vars.targetPageId) return;
      setCommentError(null);
    },
    onError: (err, vars) => {
      if (!mountedRef.current || currentPageIdRef.current !== vars.targetPageId) return;
      setCommentError(err instanceof ApiClientError ? err.message : 'Không thể cập nhật trạng thái bình luận.');
    }
  });

  const visibleRoots = useMemo(
    () => (showResolved ? roots : roots.filter((r) => !r.isResolved)),
    [roots, showResolved]
  );

  // Auto-reveal & scroll to deep-linked comment (e.g. from /inbox notification)
  useEffect(() => {
    if (!highlightedCommentId) return;
    const target = commentById.get(highlightedCommentId);
    if (!target) return;
    if (target.isResolved && !showResolved) {
      setShowResolved(true);
      return;
    }
    if (lastScrolledHighlightRef.current === highlightedCommentId) return;
    lastScrolledHighlightRef.current = highlightedCommentId;
    window.requestAnimationFrame(() => {
      const container = sectionRef.current;
      if (!container) return;
      const cards = container.querySelectorAll<HTMLElement>('[data-comment-id]');
      for (const el of cards) {
        if (el.getAttribute('data-comment-id') === highlightedCommentId) {
          el.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
          break;
        }
      }
    });
  }, [highlightedCommentId, commentById, showResolved]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = body.trim();
    if (!trimmed || !canWrite) return;
    createMutation.mutate({ pageId, body: trimmed, parentCommentId: replyTo });
  }

  function renderCommentNode(c: CommentDto, depth: number, visited: Set<string>): React.ReactNode {
    if (visited.has(c.id)) return null;
    const nextVisited = new Set(visited);
    nextVisited.add(c.id);

    const children = childrenByParent.get(c.id) ?? [];
    const canModify =
      canWrite && Boolean(session && (c.author.id === session.user.id || session.role === 'admin'));
    const isEdited = new Date(c.updatedAt).getTime() - new Date(c.createdAt).getTime() > 1000;
    const isOrphanedReply = Boolean(c.parentCommentId && !commentById.has(c.parentCommentId));
    const indentClass = depth === 0 ? 'bg-bg' : depth === 1 ? 'ml-6 bg-surface' : 'ml-10 bg-surface';

    const isActiveAnchor = Boolean(activeAnchorId && c.anchorId && c.anchorId === activeAnchorId);
    const isHighlighted = Boolean(highlightedCommentId && c.id === highlightedCommentId);

    return (
      <React.Fragment key={c.id}>
        <div
          data-comment-id={c.id}
          className={`rounded-lg border p-3 ${indentClass} ${c.isResolved ? 'opacity-65' : ''} ${
            isActiveAnchor || isHighlighted
              ? 'border-warning ring-2 ring-[var(--comment-card-active-ring)]'
              : 'border-line'
          }`}
        >
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[11px] font-semibold text-accent">
                {getInitials(c.author.displayName)}
              </span>
              <span className="truncate text-xs font-semibold text-ink">{c.author.displayName}</span>
              <span className="text-[11px] text-muted">
                {new Date(c.createdAt).toLocaleString('vi-VN', {
                  hour: '2-digit',
                  minute: '2-digit',
                  day: '2-digit',
                  month: '2-digit'
                })}
              </span>
              {isEdited && <span className="text-[11px] text-muted">(đã sửa)</span>}
              {isOrphanedReply && (
                <span className="rounded bg-surface-hover px-1.5 py-0.5 text-[10px] font-medium text-muted">
                  Trả lời ẩn cha
                </span>
              )}
              {depth > 0 && c.isResolved && (
                <span className="rounded bg-success-soft px-1.5 py-0.5 text-[10px] font-medium text-success">
                  Đã xử lý
                </span>
              )}
            </div>

            {canWrite && (
              <div className="flex flex-wrap items-center gap-2">
                {!c.isResolved && (
                  <button
                    type="button"
                    onClick={() => setReplyTo(c.id)}
                    className="inline-flex min-h-[36px] sm:min-h-0 items-center px-1.5 sm:px-0 text-xs font-medium text-muted hover:text-ink"
                  >
                    Trả lời
                  </button>
                )}

                {canModify && editingId !== c.id && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingId(c.id);
                      setEditingBody(c.body);
                      setConfirmDeleteId(null);
                    }}
                    className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1 px-1.5 sm:px-0 text-xs font-medium text-muted hover:text-ink"
                  >
                    <Edit3 className="h-3 w-3" />
                    <span>Sửa</span>
                  </button>
                )}

                {canModify &&
                  (confirmDeleteId === c.id ? (
                    <span className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        disabled={deleteMutation.isPending}
                        onClick={() => deleteMutation.mutate({ id: c.id, comment: c, targetPageId: pageId })}
                        className="inline-flex min-h-[36px] sm:min-h-0 items-center rounded bg-danger px-2.5 sm:px-2 py-1 sm:py-0.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
                      >
                        Xác nhận xóa
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="inline-flex min-h-[36px] sm:min-h-0 items-center px-1.5 sm:px-0 text-xs text-muted hover:text-ink"
                      >
                        Hủy
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDeleteId(c.id);
                        setEditingId(null);
                      }}
                      className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1 px-1.5 sm:px-0 text-xs font-medium text-muted hover:text-danger"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>Xóa</span>
                    </button>
                  ))}

                <button
                  type="button"
                  disabled={resolveMutation.isPending}
                  onClick={() =>
                    resolveMutation.mutate({ id: c.id, isResolved: !c.isResolved, targetPageId: pageId })
                  }
                  className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1 rounded px-2 sm:px-1.5 py-1 sm:py-0.5 text-xs font-medium text-muted hover:bg-surface-hover hover:text-ink"
                  title={c.isResolved ? 'Mở lại bình luận' : 'Đánh dấu đã xử lý'}
                >
                  {c.isResolved ? (
                    <RotateCcw className="h-3.5 w-3.5" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                  )}
                  <span>{c.isResolved ? 'Mở lại' : 'Resolve'}</span>
                </button>
              </div>
            )}
          </div>

          {c.anchorId && (
            <button
              type="button"
              onClick={() => onSelectAnchor?.(c.anchorId!)}
              className="mb-2 flex max-w-full items-center gap-1.5 rounded-md border-l-2 border-warning bg-surface px-2 py-1 text-left text-xs text-muted transition-colors hover:bg-surface-hover hover:text-ink"
              title="Di chuyển tới đoạn văn bản được neo"
            >
              <Quote className="h-3 w-3 shrink-0 text-warning" aria-hidden="true" />
              <span className="truncate italic">{c.anchorText || 'Đoạn văn bản đã neo'}</span>
            </button>
          )}

          {editingId === c.id ? (
            <div className="space-y-2 pt-1">
              <textarea
                autoFocus
                rows={2}
                aria-label="Chỉnh sửa bình luận"
                value={editingBody}
                onChange={(e) => setEditingBody(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setEditingId(null);
                    setEditingBody('');
                  }
                }}
                className="w-full resize-none rounded-lg border border-border-ui/50 bg-bg px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditingId(null);
                    setEditingBody('');
                  }}
                  className="rounded-md border border-line px-2.5 py-1 text-xs font-medium text-muted hover:bg-surface-hover"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  disabled={editMutation.isPending || !editingBody.trim()}
                  onClick={() =>
                    editMutation.mutate({ id: c.id, nextBody: editingBody.trim(), targetPageId: pageId })
                  }
                  className="rounded-md bg-accent px-3 py-1 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  Lưu
                </button>
              </div>
            </div>
          ) : (
            <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-sm text-ink">{c.body}</p>
          )}
        </div>

        {children.map((child) => renderCommentNode(child, depth + 1, nextVisited))}
      </React.Fragment>
    );
  }

  return (
    <section
      ref={sectionRef}
      aria-label="Bình luận"
      className={hideTopBorder ? 'pt-3' : 'border-t border-line pt-6'}
    >
      <div className="mb-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-ink">
          <MessageSquare className="h-4 w-4 text-muted" />
          <span>Thảo luận ({openCount})</span>
        </div>
        {resolvedRootCount > 0 && (
          <button
            type="button"
            onClick={() => setShowResolved((v) => !v)}
            className="text-xs font-medium text-accent hover:underline"
          >
            {showResolved ? 'Ẩn bình luận đã xong' : `Hiện ${resolvedRootCount} bình luận đã xong`}
          </button>
        )}
      </div>

      {commentError && (
        <div
          role="alert"
          className="mb-4 flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger"
        >
          <span className="flex items-center gap-2 font-medium">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {commentError}
          </span>
          <button type="button" onClick={() => setCommentError(null)} aria-label="Đóng thông báo lỗi bình luận">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {commentsQuery.isLoading ? (
        <div className="space-y-2">
          <div className="h-12 animate-pulse rounded-lg bg-surface" />
        </div>
      ) : commentsQuery.isError ? (
        <div
          role="alert"
          className="mb-4 flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger"
        >
          <span className="flex items-center gap-2 font-medium">
            <AlertCircle className="h-4 w-4 shrink-0" />
            Không tải được danh sách bình luận.
          </span>
          <button
            type="button"
            onClick={() => void commentsQuery.refetch()}
            className="rounded bg-danger px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90"
          >
            Thử lại
          </button>
        </div>
      ) : visibleRoots.length === 0 ? (
        <p className="mb-4 text-sm text-muted">Chưa có bình luận nào. Bắt đầu trao đổi cùng team bên dưới.</p>
      ) : (
        <div className="mb-4 space-y-3">
          {visibleRoots.map((root) => (
            <div key={root.id} className="space-y-2">
              {renderCommentNode(root, 0, new Set())}
            </div>
          ))}
          {commentsQuery.hasNextPage && (
            <div className="pt-1 text-center">
              <button
                type="button"
                disabled={commentsQuery.isFetchingNextPage}
                onClick={() => void commentsQuery.fetchNextPage()}
                className="inline-flex min-h-[36px] sm:min-h-0 items-center rounded-lg border border-line bg-surface px-3.5 py-1.5 text-xs font-medium text-ink hover:border-accent hover:text-accent disabled:opacity-50"
              >
                {commentsQuery.isFetchingNextPage ? 'Đang tải...' : 'Tải thêm bình luận'}
              </button>
            </div>
          )}
        </div>
      )}

      {canWrite ? (
        <form onSubmit={handleSubmit} className="space-y-2">
          {replyTo && (
            <div className="flex items-center justify-between rounded bg-accent-soft px-2.5 py-1 text-xs text-accent">
              <span>Đang trả lời bình luận</span>
              <button type="button" onClick={() => setReplyTo(null)} className="font-semibold hover:underline">
                Hủy
              </button>
            </div>
          )}
          <div className="flex items-end gap-2">
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Viết bình luận hoặc cập nhật tiến độ..."
              rows={2}
              className="min-w-0 flex-1 resize-none rounded-lg border border-border-ui/50 bg-bg px-3 py-2 text-sm text-ink placeholder:text-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
            />
            <button
              type="submit"
              disabled={createMutation.isPending || !body.trim()}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              <Send className="h-4 w-4" />
              <span>Gửi</span>
            </button>
          </div>
        </form>
      ) : (
        <p className="text-xs text-muted">Tài khoản Viewer chỉ có quyền xem thảo luận.</p>
      )}
    </section>
  );
}
