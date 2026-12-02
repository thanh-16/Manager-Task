import {
  closestCenter,
  pointerWithin,
  type CollisionDetection,
  type KeyboardCoordinateGetter
} from '@dnd-kit/core';
import {
  compareFractionalKeys,
  generateKeyBetween,
  type MovePageRequest
} from '@teamdesk/shared';
import type { SidebarPageDto, SpaceTreeDto } from '../lib/api';

export const PAGE_DRAG_PREFIX = 'page:';
export const DROP_BEFORE_PREFIX = 'drop:before:';
export const DROP_INSIDE_PREFIX = 'drop:inside:';
export const DROP_AFTER_PREFIX = 'drop:after:';
export const DROP_SPACE_PREFIX = 'drop:space:';
export const DROP_SPACE_TAIL_PREFIX = 'drop:space-tail:';

export function makePageDragId(pageId: string): string {
  return `${PAGE_DRAG_PREFIX}${pageId}`;
}

export function parsePageDragId(id: string | number | null | undefined): string | null {
  if (id === null || id === undefined) return null;
  const str = String(id);
  if (!str.startsWith(PAGE_DRAG_PREFIX)) return null;
  const pageId = str.slice(PAGE_DRAG_PREFIX.length);
  return pageId.length > 0 ? pageId : null;
}

export function makeDropBeforeId(spaceId: string, pageId: string): string {
  return `${DROP_BEFORE_PREFIX}${spaceId}:${pageId}`;
}

export function makeDropInsideId(spaceId: string, pageId: string): string {
  return `${DROP_INSIDE_PREFIX}${spaceId}:${pageId}`;
}

export function makeDropAfterId(spaceId: string, pageId: string): string {
  return `${DROP_AFTER_PREFIX}${spaceId}:${pageId}`;
}

export function makeDropSpaceId(spaceId: string): string {
  return `${DROP_SPACE_PREFIX}${spaceId}`;
}

export function makeDropSpaceTailId(spaceId: string): string {
  return `${DROP_SPACE_TAIL_PREFIX}${spaceId}`;
}

export type ParsedSidebarDropTarget =
  | { mode: 'before'; spaceId: string; targetPageId: string }
  | { mode: 'inside'; spaceId: string; targetPageId: string }
  | { mode: 'after'; spaceId: string; targetPageId: string }
  | { mode: 'space'; spaceId: string }
  | { mode: 'space-tail'; spaceId: string };

export function parseSidebarDropId(
  id: string | number | null | undefined
): ParsedSidebarDropTarget | null {
  if (id === null || id === undefined) return null;
  const str = String(id);

  if (str.startsWith(DROP_BEFORE_PREFIX)) {
    const rest = str.slice(DROP_BEFORE_PREFIX.length);
    const sep = rest.indexOf(':');
    if (sep <= 0 || sep === rest.length - 1) return null;
    return { mode: 'before', spaceId: rest.slice(0, sep), targetPageId: rest.slice(sep + 1) };
  }
  if (str.startsWith(DROP_INSIDE_PREFIX)) {
    const rest = str.slice(DROP_INSIDE_PREFIX.length);
    const sep = rest.indexOf(':');
    if (sep <= 0 || sep === rest.length - 1) return null;
    return { mode: 'inside', spaceId: rest.slice(0, sep), targetPageId: rest.slice(sep + 1) };
  }
  if (str.startsWith(DROP_AFTER_PREFIX)) {
    const rest = str.slice(DROP_AFTER_PREFIX.length);
    const sep = rest.indexOf(':');
    if (sep <= 0 || sep === rest.length - 1) return null;
    return { mode: 'after', spaceId: rest.slice(0, sep), targetPageId: rest.slice(sep + 1) };
  }
  if (str.startsWith(DROP_SPACE_TAIL_PREFIX)) {
    const spaceId = str.slice(DROP_SPACE_TAIL_PREFIX.length);
    return spaceId.length > 0 ? { mode: 'space-tail', spaceId } : null;
  }
  if (str.startsWith(DROP_SPACE_PREFIX)) {
    const spaceId = str.slice(DROP_SPACE_PREFIX.length);
    return spaceId.length > 0 ? { mode: 'space', spaceId } : null;
  }
  return null;
}

export function isSelfOrDescendant(
  ancestorId: string,
  candidateId: string | null,
  pagesById: ReadonlyMap<string, Pick<SidebarPageDto, 'id' | 'parentPageId'>>
): boolean {
  if (!candidateId) return false;
  if (candidateId === ancestorId) return true;
  const visited = new Set<string>();
  let cursor: string | null = candidateId;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    if (cursor === ancestorId) return true;
    cursor = pagesById.get(cursor)?.parentPageId ?? null;
  }
  return false;
}

export type SidebarMovePlan = {
  kind: 'move';
  pageId: string;
  sourceSpaceId: string;
  targetSpaceId: string;
  mode: ParsedSidebarDropTarget['mode'];
  payload: MovePageRequest;
};

export type SidebarDropPlan =
  | { kind: 'invalid'; reason: 'missing' | 'locked' | 'self' | 'cycle' }
  | { kind: 'noop' }
  | SidebarMovePlan;

export function resolveSidebarDropPlan(
  activeId: string | number | null | undefined,
  overId: string | number | null | undefined,
  pagesBySpaceId: ReadonlyMap<string, readonly SidebarPageDto[]>
): SidebarDropPlan {
  const draggedPageId = parsePageDragId(activeId);
  const target = parseSidebarDropId(overId);
  if (!draggedPageId || !target) {
    return { kind: 'invalid', reason: 'missing' };
  }

  const pagesById = new Map<string, SidebarPageDto>();
  for (const [spaceId, pages] of pagesBySpaceId.entries()) {
    for (const p of pages) {
      pagesById.set(p.id, p.spaceId ? p : { ...p, spaceId });
    }
  }

  const dragged = pagesById.get(draggedPageId);
  if (!dragged) {
    return { kind: 'invalid', reason: 'missing' };
  }
  if (dragged.isLocked) {
    return { kind: 'invalid', reason: 'locked' };
  }

  const sourceSpaceId = dragged.spaceId;
  const targetSpaceId = target.spaceId;
  const targetSpacePages = pagesBySpaceId.get(targetSpaceId) ?? [];

  if (target.mode === 'space') {
    if (sourceSpaceId === targetSpaceId && (dragged.parentPageId ?? null) === null) {
      return { kind: 'noop' };
    }
    return {
      kind: 'move',
      pageId: dragged.id,
      sourceSpaceId,
      targetSpaceId,
      mode: 'space',
      payload: {
        spaceId: targetSpaceId,
        parentPageId: null,
        beforePageId: null,
        afterPageId: null
      }
    };
  }

  if (target.mode === 'space-tail') {
    const currentRoots = targetSpacePages.filter((p) => (p.parentPageId ?? null) === null);
    const rootsWithoutDragged = currentRoots.filter((p) => p.id !== dragged.id);
    const logicalBefore =
      rootsWithoutDragged.length > 0 ? rootsWithoutDragged[rootsWithoutDragged.length - 1]! : null;

    if (sourceSpaceId === targetSpaceId && (dragged.parentPageId ?? null) === null) {
      const curIdx = currentRoots.findIndex((p) => p.id === dragged.id);
      const curBeforeId = curIdx > 0 ? currentRoots[curIdx - 1]!.id : null;
      const curAfterId =
        curIdx >= 0 && curIdx + 1 < currentRoots.length ? currentRoots[curIdx + 1]!.id : null;
      if (curBeforeId === (logicalBefore?.id ?? null) && curAfterId === null) {
        return { kind: 'noop' };
      }
    }

    return {
      kind: 'move',
      pageId: dragged.id,
      sourceSpaceId,
      targetSpaceId,
      mode: 'space-tail',
      payload: {
        spaceId: targetSpaceId,
        parentPageId: null,
        beforePageId: logicalBefore?.id ?? null,
        afterPageId: null
      }
    };
  }

  // Page-targeted drop modes: 'before' | 'after' | 'inside'
  const { targetPageId } = target;
  const targetPage =
    targetSpacePages.find((p) => p.id === targetPageId) ??
    pagesById.get(targetPageId);
  if (!targetPage || (targetPage.spaceId && targetPage.spaceId !== targetSpaceId)) {
    return { kind: 'invalid', reason: 'missing' };
  }

  if (targetPage.id === dragged.id) {
    return { kind: 'invalid', reason: 'self' };
  }

  if (target.mode === 'inside') {
    if (isSelfOrDescendant(dragged.id, targetPage.id, pagesById)) {
      return { kind: 'invalid', reason: 'cycle' };
    }
    if (sourceSpaceId === targetSpaceId && (dragged.parentPageId ?? null) === targetPage.id) {
      return { kind: 'noop' };
    }
    return {
      kind: 'move',
      pageId: dragged.id,
      sourceSpaceId,
      targetSpaceId,
      mode: 'inside',
      payload: {
        spaceId: targetSpaceId,
        parentPageId: targetPage.id,
        beforePageId: null,
        afterPageId: null
      }
    };
  }

  // 'before' or 'after' sibling
  const targetParentPageId = targetPage.parentPageId ?? null;
  if (isSelfOrDescendant(dragged.id, targetParentPageId, pagesById)) {
    return { kind: 'invalid', reason: 'cycle' };
  }

  const currentSiblings = targetSpacePages.filter(
    (p) => (p.parentPageId ?? null) === targetParentPageId
  );
  const siblingsWithoutDragged = currentSiblings.filter((p) => p.id !== dragged.id);
  const targetIdx = siblingsWithoutDragged.findIndex((p) => p.id === targetPage.id);
  if (targetIdx < 0) {
    return { kind: 'invalid', reason: 'missing' };
  }

  const logicalBefore =
    target.mode === 'before'
      ? targetIdx > 0
        ? siblingsWithoutDragged[targetIdx - 1]!
        : null
      : siblingsWithoutDragged[targetIdx]!;

  const logicalAfter =
    target.mode === 'before'
      ? siblingsWithoutDragged[targetIdx]!
      : targetIdx + 1 < siblingsWithoutDragged.length
        ? siblingsWithoutDragged[targetIdx + 1]!
        : null;

  if (sourceSpaceId === targetSpaceId && (dragged.parentPageId ?? null) === targetParentPageId) {
    const curIdx = currentSiblings.findIndex((p) => p.id === dragged.id);
    const curBeforeId = curIdx > 0 ? currentSiblings[curIdx - 1]!.id : null;
    const curAfterId =
      curIdx >= 0 && curIdx + 1 < currentSiblings.length
        ? currentSiblings[curIdx + 1]!.id
        : null;
    if (
      curBeforeId === (logicalBefore?.id ?? null) &&
      curAfterId === (logicalAfter?.id ?? null)
    ) {
      return { kind: 'noop' };
    }
  }

  // Bounds safety: guarantee strictly ascending fractional keys whenever sending both bounds
  let beforePageId: string | null;
  let afterPageId: string | null;
  if (target.mode === 'before') {
    afterPageId = logicalAfter!.id;
    beforePageId =
      logicalBefore &&
      compareFractionalKeys(logicalBefore.position, logicalAfter!.position) < 0
        ? logicalBefore.id
        : null;
  } else {
    beforePageId = logicalBefore!.id;
    afterPageId =
      logicalAfter &&
      compareFractionalKeys(logicalBefore!.position, logicalAfter.position) < 0
        ? logicalAfter.id
        : null;
  }

  return {
    kind: 'move',
    pageId: dragged.id,
    sourceSpaceId,
    targetSpaceId,
    mode: target.mode,
    payload: {
      spaceId: targetSpaceId,
      parentPageId: targetParentPageId,
      beforePageId,
      afterPageId
    }
  };
}

export function createSidebarCollisionDetection(): CollisionDetection {
  return (args) => {
    const pointerHits = pointerWithin(args);
    if (pointerHits.length > 0) {
      // 1. Edge insertion strips & tail strip take priority over overlapping row body
      const edgeHits = pointerHits.filter((c) => {
        const id = String(c.id);
        return (
          id.startsWith(DROP_BEFORE_PREFIX) ||
          id.startsWith(DROP_AFTER_PREFIX) ||
          id.startsWith(DROP_SPACE_TAIL_PREFIX)
        );
      });
      if (edgeHits.length > 0) return edgeHits;

      // 2. Row body (nest inside) takes priority over outer space root header
      const insideHits = pointerHits.filter((c) => String(c.id).startsWith(DROP_INSIDE_PREFIX));
      if (insideHits.length > 0) return insideHits;

      // 3. Space root (header or empty list)
      return pointerHits;
    }
    return closestCenter(args);
  };
}

export const sidebarKeyboardCoordinateGetter: KeyboardCoordinateGetter = (
  event,
  { currentCoordinates }
) => {
  const step = 12;
  switch (event.code) {
    case 'ArrowDown':
      return { x: currentCoordinates.x, y: currentCoordinates.y + step };
    case 'ArrowUp':
      return { x: currentCoordinates.x, y: currentCoordinates.y - step };
    case 'ArrowRight':
      return { x: currentCoordinates.x + step, y: currentCoordinates.y };
    case 'ArrowLeft':
      return { x: currentCoordinates.x - step, y: currentCoordinates.y };
    default:
      return undefined;
  }
};

function computeOptimisticPosition(
  targetPages: SidebarPageDto[],
  parentPageId: string | null,
  beforePageId: string | null | undefined,
  afterPageId: string | null | undefined,
  fallbackPosition: string
): string {
  const siblings = targetPages.filter((p) => (p.parentPageId ?? null) === parentPageId);
  let lowerPos: string | null = null;
  let upperPos: string | null = null;

  if (beforePageId && afterPageId) {
    lowerPos = siblings.find((p) => p.id === beforePageId)?.position ?? null;
    upperPos = siblings.find((p) => p.id === afterPageId)?.position ?? null;
  } else if (beforePageId) {
    const idx = siblings.findIndex((p) => p.id === beforePageId);
    if (idx >= 0) {
      lowerPos = siblings[idx]!.position;
      upperPos = idx + 1 < siblings.length ? siblings[idx + 1]!.position : null;
    }
  } else if (afterPageId) {
    const idx = siblings.findIndex((p) => p.id === afterPageId);
    if (idx >= 0) {
      lowerPos = idx > 0 ? siblings[idx - 1]!.position : null;
      upperPos = siblings[idx]!.position;
    }
  } else if (siblings.length > 0) {
    lowerPos = siblings[siblings.length - 1]!.position;
    upperPos = null;
  }

  try {
    return generateKeyBetween(lowerPos, upperPos);
  } catch {
    return fallbackPosition;
  }
}

function insertMovedPagesIntoList(
  basePages: SidebarPageDto[],
  movedRoot: SidebarPageDto,
  movedDescendants: SidebarPageDto[],
  beforePageId: string | null | undefined,
  afterPageId: string | null | undefined
): SidebarPageDto[] {
  const result = [...basePages];
  let insertIdx = result.length;

  if (afterPageId) {
    const afterIdx = result.findIndex((p) => p.id === afterPageId);
    if (afterIdx >= 0) {
      insertIdx = afterIdx;
    }
  } else if (beforePageId) {
    const beforeIdx = result.findIndex((p) => p.id === beforePageId);
    if (beforeIdx >= 0) {
      insertIdx = beforeIdx + 1;
    }
  }

  result.splice(insertIdx, 0, movedRoot, ...movedDescendants);
  return result;
}

export function applyOptimisticPageMove(
  prevSource: SpaceTreeDto | undefined,
  prevTarget: SpaceTreeDto | undefined,
  move: Pick<SidebarMovePlan, 'pageId' | 'sourceSpaceId' | 'targetSpaceId' | 'payload'>
): { nextSource?: SpaceTreeDto; nextTarget?: SpaceTreeDto } {
  if (!prevSource) {
    return { nextSource: prevSource, nextTarget: prevTarget };
  }

  const sameSpace = move.sourceSpaceId === move.targetSpaceId;
  const sourcePages = prevSource.pages;
  const movedPage = sourcePages.find((p) => p.id === move.pageId);
  if (!movedPage) {
    return { nextSource: prevSource, nextTarget: prevTarget };
  }

  const nextParentId = move.payload.parentPageId ?? null;

  if (sameSpace) {
    const remaining = sourcePages.filter((p) => p.id !== move.pageId);
    const nextPosition = computeOptimisticPosition(
      remaining,
      nextParentId,
      move.payload.beforePageId,
      move.payload.afterPageId,
      movedPage.position
    );
    const updatedMoved: SidebarPageDto = {
      ...movedPage,
      parentPageId: nextParentId,
      position: nextPosition
    };
    const nextPages = insertMovedPagesIntoList(
      remaining,
      updatedMoved,
      [],
      move.payload.beforePageId,
      move.payload.afterPageId
    );
    return {
      nextSource: { ...prevSource, pages: nextPages },
      nextTarget: prevTarget
    };
  }

  // Cross-space move: relocate moved root + all active descendants
  const sourceById = new Map(sourcePages.map((p) => [p.id, p]));
  const subtreeIds = new Set<string>([move.pageId]);
  for (const p of sourcePages) {
    if (p.id !== move.pageId && isSelfOrDescendant(move.pageId, p.id, sourceById)) {
      subtreeIds.add(p.id);
    }
  }

  const nextSourcePages = sourcePages.filter((p) => !subtreeIds.has(p.id));
  const nextSource: SpaceTreeDto = { ...prevSource, pages: nextSourcePages };

  if (!prevTarget) {
    return { nextSource, nextTarget: undefined };
  }

  const baseTargetPages = prevTarget.pages.filter((p) => !subtreeIds.has(p.id));
  const nextPosition = computeOptimisticPosition(
    baseTargetPages,
    nextParentId,
    move.payload.beforePageId,
    move.payload.afterPageId,
    movedPage.position
  );
  const updatedRoot: SidebarPageDto = {
    ...movedPage,
    spaceId: move.targetSpaceId,
    parentPageId: nextParentId,
    position: nextPosition
  };
  const movedDescendants: SidebarPageDto[] = sourcePages
    .filter((p) => p.id !== move.pageId && subtreeIds.has(p.id))
    .map((p) => ({ ...p, spaceId: move.targetSpaceId }));

  const nextTargetPages = insertMovedPagesIntoList(
    baseTargetPages,
    updatedRoot,
    movedDescendants,
    move.payload.beforePageId,
    move.payload.afterPageId
  );

  return {
    nextSource,
    nextTarget: { ...prevTarget, pages: nextTargetPages }
  };
}
