import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import {
  ArrowLeft,
  ChevronRight,
  Copy,
  GripVertical,
  Palette,
  Plus,
  Repeat2,
  Trash2
} from 'lucide-react';
import { sanitizeBlockBgColor, sanitizeCalloutColor } from '@teamdesk/shared';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import {
  BLOCK_BG_COLOR_OPTIONS,
  BLOCK_TURN_INTO_OPTIONS,
  COLORABLE_BLOCK_TYPES,
  CONVERTIBLE_BLOCK_TYPES,
  deleteTopLevelBlock,
  duplicateTopLevelBlock,
  getTopLevelBlocks,
  insertEmptyParagraphBelow,
  moveTopLevelBlock,
  setTopLevelBlockBackground,
  turnBlockInto
} from './blockTransforms';
import { useEditorSession } from './nodeViewUtils';

export interface BlockHandleGutterProps {
  editor: Editor;
  readOnly: boolean;
  editorCanvasRef: React.RefObject<HTMLDivElement | null>;
  onPlusInsert: (newCaretPos: number) => void;
}

interface TrackedBlock {
  index: number;
  pos: number;
  typeName: string;
  top: number;
  height: number;
}

interface DragState {
  sourceIndex: number;
  dropIndex: number;
  indicatorTop: number;
}

type BlockMenuView = 'main' | 'turnInto' | 'color';

export function BlockHandleGutter({
  editor,
  readOnly,
  editorCanvasRef,
  onPlusInsert
}: BlockHandleGutterProps) {
  const { epoch, getEpoch } = useEditorSession();
  const mountedRef = useRef(true);

  const [hoveredBlock, setHoveredBlock] = useState<TrackedBlock | null>(null);
  const [focusedBlock, setFocusedBlock] = useState<TrackedBlock | null>(null);
  const [blockMenuOpen, setBlockMenuOpen] = useState(false);
  const [menuView, setMenuView] = useState<BlockMenuView>('main');
  const [menuAnchor, setMenuAnchor] = useState<{ left: number; top: number }>({ left: 8, top: 8 });
  const [menuTargetBlock, setMenuTargetBlock] = useState<TrackedBlock | null>(null);
  const [dragState, setDragState] = useState<DragState | null>(null);

  const dragBtnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const isDraggingRef = useRef(false);
  const suppressNextClickRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const deferredReleaseCleanupRef = useRef<(() => void) | null>(null);
  const clearSuppressTimerRef = useRef<number | null>(null);
  const blockMenuOpenRef = useRef(blockMenuOpen);
  blockMenuOpenRef.current = blockMenuOpen;

  const clearDeferredRelease = useCallback(() => {
    deferredReleaseCleanupRef.current?.();
    deferredReleaseCleanupRef.current = null;
    if (clearSuppressTimerRef.current !== null) {
      window.clearTimeout(clearSuppressTimerRef.current);
      clearSuppressTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      clearDeferredRelease();
    };
  }, [clearDeferredRelease]);

  const abortDrag = useCallback(() => {
    dragCleanupRef.current?.();
    dragCleanupRef.current = null;
    clearDeferredRelease();
    suppressNextClickRef.current = false;
    isDraggingRef.current = false;
    setDragState(null);
  }, [clearDeferredRelease]);

  // Reset menu and abort drag on epoch change or readOnly transition
  useEffect(() => {
    abortDrag();
    setBlockMenuOpen(false);
    setMenuView('main');
    setMenuTargetBlock(null);
    if (readOnly) {
      setHoveredBlock(null);
      setFocusedBlock(null);
    }
  }, [epoch, readOnly, abortDrag]);

  const measureBlock = useCallback(
    (index: number): TrackedBlock | null => {
      const canvasEl = editorCanvasRef.current;
      if (!canvasEl || editor.isDestroyed) return null;
      const blocks = getTopLevelBlocks(editor);
      const b = blocks[index];
      if (!b || !b.dom) return null;
      const canvasRect = canvasEl.getBoundingClientRect();
      const rect = b.dom.getBoundingClientRect();
      return {
        index: b.index,
        pos: b.pos,
        typeName: b.node.type.name,
        top: Math.max(0, rect.top - canvasRect.top),
        height: Math.max(24, rect.height)
      };
    },
    [editor, editorCanvasRef]
  );

  const syncFocusedBlock = useCallback(() => {
    if (readOnly || editor.isDestroyed || !editor.isEditable) {
      setFocusedBlock(null);
      return;
    }
    const { $from } = editor.state.selection;
    if ($from.depth < 1) {
      // NodeSelection on top-level atom block has depth 0 with pos === block.pos
      const blocks = getTopLevelBlocks(editor);
      const matched = blocks.find((b) => b.pos === editor.state.selection.from);
      if (matched) {
        setFocusedBlock(measureBlock(matched.index));
      }
      return;
    }
    const topPos = $from.before(1);
    const blocks = getTopLevelBlocks(editor);
    const matched = blocks.find((b) => b.pos === topPos);
    if (matched) {
      setFocusedBlock(measureBlock(matched.index));
    }
  }, [editor, readOnly, measureBlock]);

  // Track focused block (mobile/touch + keyboard + initial caret)
  useEffect(() => {
    if (readOnly || editor.isDestroyed) return;
    syncFocusedBlock();
    editor.on('selectionUpdate', syncFocusedBlock);
    editor.on('update', syncFocusedBlock);
    editor.on('focus', syncFocusedBlock);
    return () => {
      editor.off('selectionUpdate', syncFocusedBlock);
      editor.off('update', syncFocusedBlock);
      editor.off('focus', syncFocusedBlock);
    };
  }, [editor, readOnly, syncFocusedBlock]);

  // Track hovered block across full canvas + left gutter width (so sliding left onto +/⋮⋮ never drops hover)
  useEffect(() => {
    const canvasEl = editorCanvasRef.current;
    if (!canvasEl || readOnly || editor.isDestroyed) return;

    const handleMouseMove = (ev: MouseEvent) => {
      if (blockMenuOpenRef.current || isDraggingRef.current || editor.isDestroyed) return;
      const canvasRect = canvasEl.getBoundingClientRect();
      const blocks = getTopLevelBlocks(editor);
      if (blocks.length === 0) return;

      let best: TrackedBlock | null = null;
      let bestDist = Number.POSITIVE_INFINITY;

      for (const b of blocks) {
        if (!b.dom) continue;
        const rect = b.dom.getBoundingClientRect();
        if (ev.clientY >= rect.top - 4 && ev.clientY <= rect.bottom + 4) {
          best = {
            index: b.index,
            pos: b.pos,
            typeName: b.node.type.name,
            top: Math.max(0, rect.top - canvasRect.top),
            height: Math.max(24, rect.height)
          };
          break;
        }
        const mid = (rect.top + rect.bottom) / 2;
        const dist = Math.abs(ev.clientY - mid);
        if (dist < bestDist) {
          bestDist = dist;
          best = {
            index: b.index,
            pos: b.pos,
            typeName: b.node.type.name,
            top: Math.max(0, rect.top - canvasRect.top),
            height: Math.max(24, rect.height)
          };
        }
      }

      if (best) {
        setHoveredBlock((prev) =>
          prev &&
          prev.index === best!.index &&
          prev.pos === best!.pos &&
          Math.abs(prev.top - best!.top) < 1
            ? prev
            : best
        );
      }
    };

    const handleMouseLeave = () => {
      if (blockMenuOpenRef.current || isDraggingRef.current) return;
      setHoveredBlock(null);
    };

    canvasEl.addEventListener('mousemove', handleMouseMove);
    canvasEl.addEventListener('mouseleave', handleMouseLeave);
    return () => {
      canvasEl.removeEventListener('mousemove', handleMouseMove);
      canvasEl.removeEventListener('mouseleave', handleMouseLeave);
    };
  }, [editor, readOnly, editorCanvasRef]);

  // Outside click & Capture-phase Escape stacking for Block Action Menu
  useEffect(() => {
    if (!blockMenuOpen) return;

    const handleMouseDown = (ev: MouseEvent) => {
      const target = ev.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target) || dragBtnRef.current?.contains(target)) {
        return;
      }
      setBlockMenuOpen(false);
      setMenuView('main');
    };

    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      if (ev.defaultPrevented || useWorkspaceStore.getState().commandPaletteOpen) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (menuView !== 'main') {
        setMenuView('main');
      } else {
        setBlockMenuOpen(false);
        setMenuView('main');
      }
    };

    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [blockMenuOpen, menuView]);

  const computeMenuPosition = useCallback((anchorEl: HTMLElement | null) => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
    const menuWidth = Math.min(240, Math.max(200, vw - 16));
    const estimatedHeight = 260;

    if (!anchorEl) {
      return { left: 8, top: 64 };
    }
    const rect = anchorEl.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left, vw - menuWidth - 8));
    let top = rect.bottom + 6;
    if (top + estimatedHeight > vh - 8) {
      top = Math.max(8, rect.top - estimatedHeight - 6);
    }
    return { left: Math.round(left), top: Math.round(top) };
  }, []);

  const activeBlock = blockMenuOpen && menuTargetBlock ? menuTargetBlock : hoveredBlock ?? focusedBlock;

  const openMenuForBlock = useCallback(
    (block: TrackedBlock) => {
      setMenuTargetBlock(block);
      setMenuView('main');
      setMenuAnchor(computeMenuPosition(dragBtnRef.current));
      setBlockMenuOpen(true);
    },
    [computeMenuPosition]
  );

  const handlePlusClick = () => {
    if (readOnly || !activeBlock || editor.isDestroyed || !editor.isEditable) return;
    setBlockMenuOpen(false);
    setMenuView('main');
    const newCaretPos = insertEmptyParagraphBelow(editor, activeBlock.index);
    if (newCaretPos !== null) {
      onPlusInsert(newCaretPos);
    }
  };

  const handleDragMouseDown = (ev: React.MouseEvent<HTMLButtonElement>) => {
    if (ev.button !== 0 || readOnly || !activeBlock || editor.isDestroyed || !editor.isEditable) return;
    ev.preventDefault();

    // Clean up any orphaned drag or deferred release listeners before attaching new ones
    dragCleanupRef.current?.();
    clearDeferredRelease();
    suppressNextClickRef.current = false;

    const startX = ev.clientX;
    const startY = ev.clientY;
    const sourceIndex = activeBlock.index;
    const capturedEpoch = getEpoch();
    const canvasEl = editorCanvasRef.current;

    let dragging = false;
    let latestDropIndex = sourceIndex;

    const computeDropTarget = (clientY: number) => {
      const blocks = getTopLevelBlocks(editor);
      if (!canvasEl || blocks.length === 0) {
        return { dropIndex: sourceIndex, indicatorTop: activeBlock.top };
      }
      const canvasRect = canvasEl.getBoundingClientRect();
      let dropIndex = blocks.length;
      let indicatorTop = 0;

      for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i]!;
        const rect = b.dom?.getBoundingClientRect();
        if (!rect) continue;
        const mid = rect.top + rect.height / 2;
        if (clientY < mid) {
          dropIndex = i;
          indicatorTop = Math.max(0, rect.top - canvasRect.top - 1);
          return { dropIndex, indicatorTop };
        }
        indicatorTop = Math.max(0, rect.bottom - canvasRect.top + 1);
      }

      return { dropIndex, indicatorTop };
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('keydown', onEscapeDuringDrag, true);
      dragCleanupRef.current = null;
      isDraggingRef.current = false;
    };

    const onEscapeDuringDrag = (keyEv: KeyboardEvent) => {
      if (keyEv.key !== 'Escape') return;
      if (keyEv.defaultPrevented || useWorkspaceStore.getState().commandPaletteOpen) return;
      keyEv.preventDefault();
      keyEv.stopPropagation();
      dragging = false;
      cleanup();
      setDragState(null);
      suppressNextClickRef.current = true;
      clearDeferredRelease();
      const onDeferredRelease = () => {
        window.removeEventListener('mouseup', onDeferredRelease);
        deferredReleaseCleanupRef.current = null;
        clearSuppressTimerRef.current = window.setTimeout(() => {
          clearSuppressTimerRef.current = null;
          suppressNextClickRef.current = false;
        }, 0);
      };
      window.addEventListener('mouseup', onDeferredRelease);
      deferredReleaseCleanupRef.current = () => {
        window.removeEventListener('mouseup', onDeferredRelease);
      };
    };

    const onMouseMove = (moveEv: MouseEvent) => {
      if (!mountedRef.current || getEpoch() !== capturedEpoch || editor.isDestroyed || !editor.isEditable) {
        cleanup();
        setDragState(null);
        return;
      }
      const dist = Math.hypot(moveEv.clientX - startX, moveEv.clientY - startY);
      if (!dragging && dist >= 5) {
        dragging = true;
        isDraggingRef.current = true;
        setBlockMenuOpen(false);
        setMenuView('main');
      }
      if (dragging) {
        const next = computeDropTarget(moveEv.clientY);
        latestDropIndex = next.dropIndex;
        setDragState({
          sourceIndex,
          dropIndex: next.dropIndex,
          indicatorTop: next.indicatorTop
        });
      }
    };

    const onMouseUp = () => {
      const wasDragging = dragging;
      cleanup();
      setDragState(null);

      if (wasDragging) {
        suppressNextClickRef.current = true;
        clearDeferredRelease();
        clearSuppressTimerRef.current = window.setTimeout(() => {
          clearSuppressTimerRef.current = null;
          suppressNextClickRef.current = false;
        }, 0);
        if (
          mountedRef.current &&
          getEpoch() === capturedEpoch &&
          !editor.isDestroyed &&
          editor.isEditable
        ) {
          const moved = moveTopLevelBlock(editor, sourceIndex, latestDropIndex);
          if (moved) {
            const newIdx = latestDropIndex > sourceIndex ? latestDropIndex - 1 : latestDropIndex;
            const nextMeasured = measureBlock(newIdx);
            if (nextMeasured) {
              setHoveredBlock(nextMeasured);
              setFocusedBlock(nextMeasured);
            }
          }
        }
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    document.addEventListener('keydown', onEscapeDuringDrag, true);
  };

  const handleDragClick = () => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      clearDeferredRelease();
      return;
    }
    if (readOnly || !activeBlock || editor.isDestroyed || !editor.isEditable) return;
    if (blockMenuOpen && menuTargetBlock?.index === activeBlock.index) {
      setBlockMenuOpen(false);
      setMenuView('main');
    } else {
      openMenuForBlock(activeBlock);
    }
  };

  const handleDragKeyDown = (ev: React.KeyboardEvent<HTMLButtonElement>) => {
    if (readOnly || !activeBlock || editor.isDestroyed || !editor.isEditable) return;
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      if (blockMenuOpen) {
        setBlockMenuOpen(false);
        setMenuView('main');
      } else {
        openMenuForBlock(activeBlock);
      }
      return;
    }
    if (ev.altKey && ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (activeBlock.index > 0) {
        const moved = moveTopLevelBlock(editor, activeBlock.index, activeBlock.index - 1);
        if (moved) {
          const nextMeasured = measureBlock(activeBlock.index - 1);
          setHoveredBlock(nextMeasured);
          setFocusedBlock(nextMeasured);
        }
      }
      return;
    }
    if (ev.altKey && ev.key === 'ArrowDown') {
      ev.preventDefault();
      const count = getTopLevelBlocks(editor).length;
      if (activeBlock.index < count - 1) {
        const moved = moveTopLevelBlock(editor, activeBlock.index, activeBlock.index + 2);
        if (moved) {
          const nextMeasured = measureBlock(activeBlock.index + 1);
          setHoveredBlock(nextMeasured);
          setFocusedBlock(nextMeasured);
        }
      }
    }
  };

  const closeBlockMenuAfterAction = () => {
    setBlockMenuOpen(false);
    setMenuView('main');
    setMenuTargetBlock(null);
    setHoveredBlock(null);
    syncFocusedBlock();
  };

  if (readOnly || !editor.isEditable) {
    return null;
  }

  const targetBlockIndex = menuTargetBlock?.index ?? activeBlock?.index ?? 0;
  const targetBlockInfo = getTopLevelBlocks(editor)[targetBlockIndex];
  const targetTypeName = targetBlockInfo?.node.type.name ?? activeBlock?.typeName ?? 'paragraph';
  const canConvert = CONVERTIBLE_BLOCK_TYPES.has(targetTypeName);
  const canColor = COLORABLE_BLOCK_TYPES.has(targetTypeName);
  const currentBgKey =
    targetTypeName === 'callout'
      ? sanitizeCalloutColor(targetBlockInfo?.node.attrs?.color)
      : sanitizeBlockBgColor(targetBlockInfo?.node.attrs?.backgroundColor) ?? 'default';

  const handleTop = activeBlock
    ? Math.max(0, Math.round(activeBlock.top + Math.min(4, Math.max(0, (activeBlock.height - 24) / 2))))
    : 0;

  return (
    <>
      {activeBlock && (
        <div
          data-testid="block-handle-gutter"
          data-print-hide="true"
          style={{ top: `${handleTop}px` }}
          className="absolute left-0 z-20 flex w-9 sm:w-11 items-center justify-start gap-0.5 select-none"
        >
          <button
            type="button"
            data-testid="block-handle-plus"
            aria-label="Thêm khối bên dưới"
            title="Nhấn để thêm khối bên dưới"
            onMouseDown={(e) => e.preventDefault()}
            onClick={handlePlusClick}
            className="inline-flex h-6 w-4 sm:w-5 items-center justify-center rounded text-muted transition-colors hover:bg-surface-hover hover:text-ink"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            ref={dragBtnRef}
            type="button"
            draggable={false}
            data-testid="block-handle-drag"
            aria-label="Kéo để sắp xếp hoặc mở tùy chọn khối"
            aria-haspopup="menu"
            aria-expanded={blockMenuOpen}
            title="Kéo để di chuyển • Nhấn để mở tùy chọn"
            onMouseDown={handleDragMouseDown}
            onClick={handleDragClick}
            onKeyDown={handleDragKeyDown}
            className={`inline-flex h-6 w-4 sm:w-5 items-center justify-center rounded text-muted transition-colors hover:bg-surface-hover hover:text-ink ${
              dragState ? 'cursor-grabbing bg-accent-soft text-accent' : 'cursor-grab'
            }`}
          >
            <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {dragState && (
        <div
          data-testid="block-drop-indicator"
          aria-hidden="true"
          style={{ top: `${dragState.indicatorTop}px` }}
          className="pointer-events-none absolute left-10 right-0 z-30 flex items-center sm:left-12"
        >
          <span className="h-2 w-2 -ml-1 rounded-full bg-accent" />
          <span className="h-0.5 flex-1 rounded-full bg-accent" />
        </div>
      )}

      {blockMenuOpen && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Tùy chọn khối"
          data-testid="block-action-menu"
          style={{ left: `${menuAnchor.left}px`, top: `${menuAnchor.top}px` }}
          className="fixed z-50 w-60 max-w-[calc(100vw-16px)] rounded-xl border border-line bg-bg p-1.5 shadow-xl"
        >
          {menuView === 'main' && (
            <div className="space-y-0.5">
              <button
                type="button"
                role="menuitem"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  deleteTopLevelBlock(editor, targetBlockIndex);
                  closeBlockMenuAfterAction();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-danger transition-colors hover:bg-danger-soft"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Xóa</span>
              </button>

              <button
                type="button"
                role="menuitem"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  duplicateTopLevelBlock(editor, targetBlockIndex);
                  closeBlockMenuAfterAction();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink transition-colors hover:bg-surface-hover"
              >
                <Copy className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                <span>Nhân bản</span>
              </button>

              <div className="my-1 border-t border-line" />

              <button
                type="button"
                role="menuitem"
                disabled={!canConvert}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setMenuView('turnInto')}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
              >
                <span className="flex items-center gap-2">
                  <Repeat2 className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                  <span>Chuyển đổi sang...</span>
                </span>
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
              </button>

              <button
                type="button"
                role="menuitem"
                disabled={!canColor}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setMenuView('color')}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
              >
                <span className="flex items-center gap-2">
                  <Palette className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                  <span>Đổi màu nền</span>
                </span>
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
              </button>
            </div>
          )}

          {menuView === 'turnInto' && (
            <div>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setMenuView('main')}
                className="mb-1 flex w-full items-center gap-1.5 rounded-lg border-b border-line px-2 py-1.5 text-left text-xs font-semibold text-muted hover:bg-surface-hover hover:text-ink"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Chuyển đổi sang</span>
              </button>
              <div className="max-h-60 space-y-0.5 overflow-y-auto">
                {BLOCK_TURN_INTO_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="menuitem"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        turnBlockInto(editor, opt.id, targetBlockIndex);
                        closeBlockMenuAfterAction();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-ink transition-colors hover:bg-surface-hover"
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                      <span className="truncate">{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {menuView === 'color' && (
            <div>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setMenuView('main')}
                className="mb-1.5 flex w-full items-center gap-1.5 rounded-lg border-b border-line px-2 py-1.5 text-left text-xs font-semibold text-muted hover:bg-surface-hover hover:text-ink"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Đổi màu nền</span>
              </button>
              <div className="max-h-60 space-y-0.5 overflow-y-auto">
                {BLOCK_BG_COLOR_OPTIONS.map((opt) => {
                  const selected = currentBgKey === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setTopLevelBlockBackground(editor, targetBlockIndex, opt.key);
                        closeBlockMenuAfterAction();
                      }}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium transition-colors ${
                        selected ? 'bg-accent-soft text-accent' : 'text-ink hover:bg-surface-hover'
                      }`}
                    >
                      <span
                        className="h-4 w-4 shrink-0 rounded border border-line"
                        style={{ backgroundColor: opt.swatchVar }}
                        aria-hidden="true"
                      />
                      <span className="truncate">{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
