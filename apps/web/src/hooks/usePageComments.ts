import { useMemo } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { api, type CommentDto } from '../lib/api';

export const COMMENTS_PAGE_SIZE = 50;

export interface PageCommentsData {
  query: ReturnType<typeof useInfiniteQuery>;
  allComments: CommentDto[];
  commentById: Map<string, CommentDto>;
  childrenByParent: Map<string, CommentDto[]>;
  roots: CommentDto[];
  openCount: number;
  resolvedRootCount: number;
  anchoredRoots: CommentDto[];
  resolvedAnchorIds: ReadonlySet<string>;
}

export function usePageComments(pageId: string | undefined) {
  const query = useInfiniteQuery({
    queryKey: ['comments', pageId],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      api.listComments(pageId!, { limit: COMMENTS_PAGE_SIZE, offset: pageParam }),
    getNextPageParam: (lastPage, allPages) => {
      const lastItems = Array.isArray(lastPage?.items) ? lastPage.items : [];
      if (!lastPage?.hasMore || lastItems.length === 0) return undefined;
      return allPages.reduce((sum, p) => sum + (Array.isArray(p?.items) ? p.items.length : 0), 0);
    },
    enabled: Boolean(pageId)
  });

  const allComments = useMemo(() => {
    const pages = query.data?.pages ?? [];
    const seen = new Set<string>();
    const merged: CommentDto[] = [];
    for (const page of pages) {
      const pageItems = Array.isArray(page?.items) ? page.items : [];
      for (const c of pageItems) {
        if (c && typeof c.id === 'string' && !seen.has(c.id)) {
          seen.add(c.id);
          merged.push(c);
        }
      }
    }
    return merged;
  }, [query.data?.pages]);

  const derived = useMemo(() => {
    const byId = new Map<string, CommentDto>(allComments.map((c) => [c.id, c]));
    const childrenMap = new Map<string, CommentDto[]>();
    const rootList: CommentDto[] = [];

    for (const c of allComments) {
      if (c.parentCommentId && byId.has(c.parentCommentId)) {
        const list = childrenMap.get(c.parentCommentId);
        if (list) list.push(c);
        else childrenMap.set(c.parentCommentId, [c]);
      } else {
        rootList.push(c);
      }
    }

    const reachable = new Set<string>();
    const markReachable = (start: CommentDto) => {
      const stack: CommentDto[] = [start];
      while (stack.length > 0) {
        const curr = stack.pop()!;
        if (reachable.has(curr.id)) continue;
        reachable.add(curr.id);
        const kids = childrenMap.get(curr.id);
        if (kids) {
          for (const k of kids) {
            if (!reachable.has(k.id)) stack.push(k);
          }
        }
      }
    };

    for (const root of rootList) {
      markReachable(root);
    }
    for (const c of allComments) {
      if (!c.isResolved && !reachable.has(c.id)) {
        rootList.push(c);
        markReachable(c);
      }
    }
    for (const c of allComments) {
      if (!reachable.has(c.id)) {
        rootList.push(c);
        markReachable(c);
      }
    }

    const openCount = rootList.filter((r) => !r.isResolved).length;
    const resolvedRootCount = rootList.filter((r) => r.isResolved).length;

    const anchoredRoots = rootList
      .filter((r) => typeof r.anchorId === 'string' && r.anchorId.trim().length > 0)
      .slice()
      .sort((a, b) => {
        const posA = typeof a.anchorFrom === 'number' ? a.anchorFrom : Number.MAX_SAFE_INTEGER;
        const posB = typeof b.anchorFrom === 'number' ? b.anchorFrom : Number.MAX_SAFE_INTEGER;
        if (posA !== posB) return posA - posB;
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      });

    // An anchorId is marked visually resolved iff at least one comment references it and NONE are open.
    const anchorHasOpen = new Map<string, boolean>();
    for (const c of allComments) {
      const aid = typeof c.anchorId === 'string' && c.anchorId.trim() ? c.anchorId.trim() : null;
      if (!aid) continue;
      const prev = anchorHasOpen.get(aid) ?? false;
      anchorHasOpen.set(aid, prev || !c.isResolved);
    }
    const resolvedAnchorIds = new Set<string>();
    for (const [aid, hasOpen] of anchorHasOpen.entries()) {
      if (!hasOpen) {
        resolvedAnchorIds.add(aid);
      }
    }

    return {
      commentById: byId,
      childrenByParent: childrenMap,
      roots: rootList,
      openCount,
      resolvedRootCount,
      anchoredRoots,
      resolvedAnchorIds: resolvedAnchorIds as ReadonlySet<string>
    };
  }, [allComments]);

  return {
    query,
    allComments,
    ...derived
  };
}
