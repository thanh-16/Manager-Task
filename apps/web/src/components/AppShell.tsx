import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent
} from '@dnd-kit/core';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Clock,
  Code2,
  Copy,
  Edit3,
  FileText,
  Folder,
  FolderInput,
  Globe,
  GripVertical,
  Inbox,
  Kanban,
  KeyRound,
  Layers,
  LayoutTemplate,
  Link2,
  Lock,
  LogOut,
  Menu,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Rocket,
  Search,
  Shield,
  Sparkles,
  Star,
  Sun,
  Terminal,
  Trash2,
  Wifi,
  WifiOff,
  X,
  type LucideIcon
} from 'lucide-react';
import { Link, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useRealtimeConnection } from '../hooks/useRealtime';
import {
  ApiClientError,
  api,
  type PageDetailDto,
  type SidebarPageDto,
  type SpaceDto,
  type SpaceTreeDto
} from '../lib/api';
import { copyTextToClipboard } from '../lib/pageAppearance';
import {
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  makeRecentsKey,
  useWorkspaceStore,
  type RecentItem
} from '../store/useWorkspaceStore';
import { Badge, getInitials } from './Badge';
import { CommandPalette } from './CommandPalette';
import { EmojiIconPicker } from './EmojiIconPicker';
import { TemplateGalleryModal } from './TemplateGalleryModal';
import { ToastViewport } from './ToastViewport';
import { TopBarProvider, useTopBarContext } from './TopBarContext';
import {
  applyOptimisticPageMove,
  createSidebarCollisionDetection,
  makeDropAfterId,
  makeDropBeforeId,
  makeDropInsideId,
  makeDropSpaceId,
  makeDropSpaceTailId,
  makePageDragId,
  parsePageDragId,
  resolveSidebarDropPlan,
  sidebarKeyboardCoordinateGetter,
  type SidebarDropPlan,
  type SidebarMovePlan
} from './sidebarDnd';

const LUCIDE_ICON_MAP: Record<string, LucideIcon> = {
  'file-text': FileText,
  'book-open': BookOpen,
  code: Code2,
  rocket: Rocket,
  kanban: Kanban,
  'check-square': CheckSquare,
  folder: Folder,
  shield: Shield,
  layers: Layers,
  terminal: Terminal,
  sparkles: Sparkles,
  globe: Globe,
  lock: Lock
};

const SPACE_ICON_CHOICES = ['folder', 'code', 'rocket', 'book-open', 'kanban', 'shield'] as const;

export function renderNodeIcon(
  icon: string | null | undefined,
  fallback: 'page' | 'space' | 'database',
  className = 'h-4 w-4 shrink-0'
): React.ReactNode {
  const trimmed = icon?.trim() ?? '';
  if (trimmed) {
    const slug = trimmed.toLowerCase();
    const IconComp = LUCIDE_ICON_MAP[slug];
    if (IconComp) {
      return <IconComp aria-hidden="true" className={className} />;
    }
    if (!/^[a-z0-9-]+$/i.test(trimmed)) {
      return (
        <span aria-hidden="true" className={`inline-flex items-center justify-center leading-none ${className}`}>
          {trimmed}
        </span>
      );
    }
  }
  if (fallback === 'space') return <Folder aria-hidden="true" className={className} />;
  if (fallback === 'database') return <Kanban aria-hidden="true" className={className} />;
  return <FileText aria-hidden="true" className={className} />;
}

interface PageNode extends SidebarPageDto {
  children: PageNode[];
}

function buildPageTree(flat: SidebarPageDto[]): PageNode[] {
  const byId = new Map<string, PageNode>();
  for (const p of flat) {
    byId.set(p.id, { ...p, children: [] });
  }
  const roots: PageNode[] = [];
  for (const node of byId.values()) {
    if (node.parentPageId && byId.has(node.parentPageId)) {
      byId.get(node.parentPageId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

function collectDescendantIds(node: PageNode): Set<string> {
  const result = new Set<string>();
  const stack = [...node.children];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (result.has(cur.id)) continue;
    result.add(cur.id);
    for (const child of cur.children) {
      stack.push(child);
    }
  }
  return result;
}

export interface SpaceFormModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  initialSpace?: SpaceDto & { memberUserIds?: string[] };
  onClose: () => void;
}

export function SpaceFormModal({ open, mode, initialSpace, onClose }: SpaceFormModalProps) {
  const session = useWorkspaceStore((s) => s.session);
  const activeSpaceId = useWorkspaceStore((s) => s.activeSpaceId);
  const setActiveSpaceId = useWorkspaceStore((s) => s.setActiveSpaceId);
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const isAdmin = session?.role === 'admin';
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('folder');
  const [isPrivate, setIsPrivate] = useState(false);
  const [memberUserIds, setMemberUserIds] = useState<string[]>([]);
  const [membersDirty, setMembersDirty] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const initialSpaceRef = useRef(initialSpace);
  initialSpaceRef.current = initialSpace;
  const prevInitKeyRef = useRef<string | null>(null);
  const modalRef = useRef<HTMLFormElement | null>(null);

  useFocusTrap(modalRef, {
    isOpen: open,
    onEscape: onClose,
    ignoreEscapeWhen: () => useWorkspaceStore.getState().commandPaletteOpen,
    captureEscape: true
  });

  useEffect(() => {
    if (!open) {
      prevInitKeyRef.current = null;
      return;
    }
    const initKey = mode === 'edit' ? `edit:${initialSpace?.id ?? ''}` : 'create';
    if (prevInitKeyRef.current === initKey) {
      return;
    }
    prevInitKeyRef.current = initKey;
    const currentInitial = initialSpaceRef.current;

    setErrorMsg(null);
    setConfirmDelete(false);
    setMembersDirty(false);
    if (mode === 'edit' && currentInitial) {
      setName(currentInitial.name);
      setIcon(currentInitial.icon || 'folder');
      setIsPrivate(Boolean(currentInitial.isPrivate));
      if (currentInitial.memberUserIds && currentInitial.memberUserIds.length > 0) {
        setMemberUserIds(currentInitial.memberUserIds);
      } else if (currentInitial.isPrivate && currentInitial.memberUserIds !== undefined) {
        setMemberUserIds(currentInitial.memberUserIds);
      } else if (session?.user.id) {
        setMemberUserIds([session.user.id]);
      } else {
        setMemberUserIds([]);
      }
    } else {
      setName('');
      setIcon('folder');
      setIsPrivate(false);
      setMemberUserIds(session?.user.id ? [session.user.id] : []);
    }
  }, [open, mode, initialSpace?.id, session?.user.id]);

  const membersQuery = useQuery({
    queryKey: ['members'],
    queryFn: () => api.listMembers(),
    enabled: open && isPrivate
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      const trimmedName = name.trim();
      const trimmedIcon = icon.trim() || 'folder';
      if (mode === 'create') {
        return api.createSpace({
          name: trimmedName,
          icon: trimmedIcon,
          isPrivate,
          ...(isPrivate ? { memberUserIds } : {})
        });
      }
      if (!initialSpace) throw new Error('Thiếu thông tin không gian.');
      const shouldSendMembers =
        isPrivate && (membersDirty || !initialSpace.isPrivate || initialSpace.memberUserIds !== undefined);
      return api.updateSpace(initialSpace.id, {
        name: trimmedName,
        icon: trimmedIcon,
        isPrivate,
        ...(shouldSendMembers ? { memberUserIds } : {})
      });
    },
    onSuccess: (res) => {
      setErrorMsg(null);
      void queryClient.invalidateQueries({ queryKey: ['spaces'] });
      if (mode === 'create') {
        setActiveSpaceId(res.space.id);
        onClose();
        navigate(`/spaces/${res.space.id}`);
      } else {
        void queryClient.invalidateQueries({ queryKey: ['space-tree', res.space.id] });
        onClose();
      }
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Lưu không gian thất bại.');
    }
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      if (!initialSpace) throw new Error('Thiếu thông tin không gian.');
      return api.deleteSpace(initialSpace.id);
    },
    onSuccess: () => {
      setErrorMsg(null);
      if (initialSpace && activeSpaceId === initialSpace.id) {
        setActiveSpaceId(null);
      }
      void queryClient.invalidateQueries({ queryKey: ['spaces'] });
      void queryClient.invalidateQueries({ queryKey: ['space-tree'] });
      void queryClient.invalidateQueries({ queryKey: ['all-databases'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      void queryClient.invalidateQueries({ queryKey: ['trash'] });
      onClose();
      navigate('/');
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Xóa không gian thất bại.');
    }
  });

  if (!open) return null;

  const activeMembers = (membersQuery.data?.items ?? []).filter((m) => m.isActive);

  function toggleMember(userId: string) {
    setMembersDirty(true);
    setMemberUserIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'create' ? 'Tạo không gian (Space) mới' : 'Chỉnh sửa không gian'}
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[var(--color-backdrop)] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        ref={modalRef}
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          saveMutation.mutate();
        }}
        className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-xl border border-line bg-bg p-5 shadow-xl space-y-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-ink">
              {mode === 'create' ? 'Tạo không gian (Space) mới' : 'Chỉnh sửa không gian'}
            </h2>
            <p className="mt-0.5 text-xs text-muted">
              {mode === 'create'
                ? 'Phân nhóm tài liệu và bảng task theo phòng ban hoặc dự án.'
                : 'Cập nhật tên, biểu tượng và quyền truy cập của không gian.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng hộp thoại"
            className="inline-flex h-9 w-9 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded p-1 text-muted hover:bg-surface-hover hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div>
          <label htmlFor="space-name-input" className="mb-1 block text-xs font-semibold text-ink">
            Tên không gian
          </label>
          <input
            id="space-name-input"
            autoFocus
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={mode === 'create' ? 'Ví dụ: Product, Backend...' : 'Tên không gian'}
            className="w-full rounded-lg border border-border-ui/60 bg-bg px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
          />
        </div>

        <div>
          <span className="mb-1.5 block text-xs font-semibold text-ink">Biểu tượng</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {SPACE_ICON_CHOICES.map((choice) => (
              <button
                key={choice}
                type="button"
                onClick={() => setIcon(choice)}
                aria-label={`Biểu tượng ${choice}`}
                className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
                  icon === choice
                    ? 'border-accent bg-accent-soft text-accent'
                    : 'border-line bg-surface text-muted hover:text-ink'
                }`}
              >
                {renderNodeIcon(choice, 'space', 'h-4 w-4')}
              </button>
            ))}
          </div>
        </div>

        <label className="flex items-center gap-2 text-xs font-medium text-ink">
          <input
            type="checkbox"
            checked={isPrivate}
            onChange={(e) => {
              const checked = e.target.checked;
              setMembersDirty(true);
              setIsPrivate(checked);
              if (checked && memberUserIds.length === 0 && session?.user.id) {
                setMemberUserIds([session.user.id]);
              }
            }}
            className="h-4 w-4 accent-accent"
          />
          <span>Không gian riêng tư (chỉ thành viên được chọn mới thấy)</span>
        </label>

        {isPrivate && (
          <div className="rounded-lg border border-line bg-surface p-3 space-y-2">
            <span className="block text-xs font-medium text-muted">
              Thành viên được phép truy cập
            </span>
            {membersQuery.isLoading ? (
              <p className="text-xs text-muted">Đang tải danh sách thành viên...</p>
            ) : activeMembers.length === 0 ? (
              <p className="text-xs text-muted">Không có thành viên khả dụng.</p>
            ) : (
              <div className="max-h-36 space-y-1.5 overflow-y-auto pr-1">
                {activeMembers.map((m) => (
                  <label key={m.userId} className="flex items-center gap-2 text-xs text-ink">
                    <input
                      type="checkbox"
                      checked={memberUserIds.includes(m.userId)}
                      onChange={() => toggleMember(m.userId)}
                      className="h-3.5 w-3.5 accent-accent"
                    />
                    <span className="truncate font-medium">{m.displayName}</span>
                    <span className="text-[11px] text-muted">({m.role})</span>
                  </label>
                ))}
              </div>
            )}
          </div>
        )}

        {mode === 'edit' && isAdmin && initialSpace && (
          <div className="border-t border-line pt-3">
            {!confirmDelete ? (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-danger/30 bg-danger-soft px-3 py-1.5 text-xs font-semibold text-danger hover:bg-[var(--color-danger-hover)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Xóa không gian</span>
              </button>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft p-2.5">
                <span className="text-xs font-medium text-danger">Xác nhận xóa không gian này?</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="rounded border border-line bg-bg px-2.5 py-1 text-xs font-medium text-muted hover:text-ink"
                  >
                    Hủy
                  </button>
                  <button
                    type="button"
                    disabled={deleteMutation.isPending}
                    onClick={() => deleteMutation.mutate()}
                    className="rounded bg-danger px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
                  >
                    Xác nhận xóa
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-line px-3.5 py-2 text-sm font-medium text-muted hover:bg-surface-hover"
          >
            Hủy
          </button>
          <button
            type="submit"
            disabled={!name.trim() || saveMutation.isPending}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {mode === 'create' ? 'Tạo ngay' : 'Lưu thay đổi'}
          </button>
        </div>
      </form>
    </div>
  );
}

type SpaceTreeData = Awaited<ReturnType<typeof api.getSpaceTree>>;

function SidebarDropLine({
  position,
  indicator,
  depth
}: {
  position: 'top' | 'bottom';
  indicator: 'before' | 'after' | 'space-tail';
  depth?: number;
}) {
  const clampedDepth = depth !== undefined ? Math.min(depth, 5) : 0;
  return (
    <div
      aria-hidden="true"
      data-drop-indicator={indicator}
      style={
        depth !== undefined
          ? ({ '--tree-depth': clampedDepth } as React.CSSProperties)
          : undefined
      }
      className={`pointer-events-none absolute right-2 z-30 flex items-center ${
        position === 'top' ? '-top-[1px]' : '-bottom-[1px]'
      } ${
        depth !== undefined
          ? 'left-[calc(8px+var(--tree-depth)*6px)] md:left-[calc(8px+var(--tree-depth)*12px)]'
          : 'left-2'
      }`}
    >
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
      <span className="h-0.5 flex-1 rounded-full bg-accent" />
    </div>
  );
}

function DroppableSpaceHeader({
  spaceId,
  isHighlighted,
  className,
  children
}: {
  spaceId: string;
  isHighlighted: boolean;
  className: string;
  children: React.ReactNode;
}) {
  const { setNodeRef } = useDroppable({
    id: makeDropSpaceId(spaceId)
  });
  return (
    <div
      ref={setNodeRef}
      data-drop-indicator={isHighlighted ? 'space-root' : undefined}
      className={`${className} ${
        isHighlighted ? 'rounded-md bg-accent-soft/80 ring-2 ring-inset ring-accent/70' : ''
      }`}
    >
      {children}
    </div>
  );
}

function DroppableSpaceTail({
  spaceId,
  isHighlighted
}: {
  spaceId: string;
  isHighlighted: boolean;
}) {
  const { setNodeRef } = useDroppable({
    id: makeDropSpaceTailId(spaceId)
  });
  return (
    <div
      ref={setNodeRef}
      aria-hidden="true"
      className="relative h-2.5 w-full"
    >
      {isHighlighted && <SidebarDropLine position="bottom" indicator="space-tail" />}
    </div>
  );
}

interface DraggableSidebarPageRowProps {
  node: PageNode;
  nodeSpaceId: string;
  depth: number;
  hasChildren: boolean;
  isExpanded: boolean;
  isActive: boolean;
  isMenuOpen: boolean;
  activeDropId: string | null;
  activeDropPlan: SidebarDropPlan | null;
  wasRecentlyDragged: () => boolean;
  onToggleExpand: () => void;
  onCreateSubpage: () => void;
  onOpenNodeMenu: (e: React.MouseEvent<HTMLButtonElement>) => void;
  children?: React.ReactNode;
}

function DraggableSidebarPageRow({
  node,
  nodeSpaceId,
  depth,
  hasChildren,
  isExpanded,
  isActive,
  isMenuOpen,
  activeDropId,
  activeDropPlan,
  wasRecentlyDragged,
  onToggleExpand,
  onCreateSubpage,
  onOpenNodeMenu,
  children
}: DraggableSidebarPageRowProps) {
  const canDrag = !node.isLocked;
  const beforeId = makeDropBeforeId(nodeSpaceId, node.id);
  const insideId = makeDropInsideId(nodeSpaceId, node.id);
  const afterId = makeDropAfterId(nodeSpaceId, node.id);
  const showAfterDropZone = !(hasChildren && isExpanded);

  const { attributes, listeners, setNodeRef: setDragNodeRef, isDragging } = useDraggable({
    id: makePageDragId(node.id),
    disabled: !canDrag
  });
  const { setNodeRef: setBeforeRef } = useDroppable({ id: beforeId });
  const { setNodeRef: setInsideRef } = useDroppable({ id: insideId });
  const { setNodeRef: setAfterRef } = useDroppable({
    id: afterId,
    disabled: !showAfterDropZone
  });

  const setRowRef = useCallback(
    (el: HTMLDivElement | null) => {
      setDragNodeRef(el);
      setInsideRef(el);
    },
    [setDragNodeRef, setInsideRef]
  );

  const isValidMove = activeDropPlan?.kind === 'move';
  const isBeforeHighlight = isValidMove && activeDropId === beforeId;
  const isInsideHighlight = isValidMove && activeDropId === insideId;
  const isAfterHighlight = isValidMove && showAfterDropZone && activeDropId === afterId;

  const rowPointerDownHandler = canDrag
    ? (e: React.PointerEvent<HTMLElement>) => {
        const fn = listeners?.onPointerDown as React.PointerEventHandler<HTMLElement> | undefined;
        fn?.(e);
      }
    : undefined;

  return (
    <div>
      <div
        ref={setRowRef}
        data-testid={`sidebar-page-${node.id}`}
        data-page-id={node.id}
        data-drop-indicator={isInsideHighlight ? 'inside' : undefined}
        style={{ '--tree-depth': Math.min(depth, 5) } as React.CSSProperties}
        onPointerDown={rowPointerDownHandler}
        className={`group relative flex items-center gap-1 rounded-md py-1.5 sm:py-1 pr-1.5 pl-[calc(8px+var(--tree-depth)*6px)] md:pl-[calc(8px+var(--tree-depth)*12px)] text-sm transition-colors ${
          isInsideHighlight
            ? 'bg-accent-soft text-accent ring-2 ring-inset ring-accent/70'
            : isActive
              ? 'bg-accent-soft font-medium text-accent'
              : 'text-ink hover:bg-surface-hover'
        } ${isDragging ? 'opacity-40' : ''}`}
      >
        {/* Top edge droppable strip (drop before sibling) */}
        <div
          ref={setBeforeRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 z-10 h-[7px]"
        />
        {isBeforeHighlight && (
          <SidebarDropLine position="top" indicator="before" depth={depth} />
        )}

        {/* Bottom edge droppable strip (drop after sibling, omitted on expanded parents) */}
        {showAfterDropZone && (
          <div
            ref={setAfterRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-[7px]"
          />
        )}
        {isAfterHighlight && (
          <SidebarDropLine position="bottom" indicator="after" depth={depth} />
        )}

        {canDrag && (
          <button
            type="button"
            aria-label={`Kéo thả trang ${node.title}`}
            title="Kéo thả để sắp xếp hoặc lồng trang"
            {...attributes}
            {...listeners}
            onPointerDown={(e) => {
              e.stopPropagation();
              rowPointerDownHandler?.(e);
            }}
            className="hidden sm:inline-flex h-5 w-4 shrink-0 cursor-grab items-center justify-center rounded text-muted opacity-0 transition-opacity hover:text-ink group-hover:opacity-100 focus-visible:opacity-100 active:cursor-grabbing touch-none"
          >
            <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}

        <button
          type="button"
          aria-label={isExpanded ? 'Thu gọn trang con' : 'Mở rộng trang con'}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onToggleExpand}
          className={`inline-flex h-9 w-9 sm:h-5 sm:w-5 shrink-0 items-center justify-center rounded hover:bg-line/60 ${
            hasChildren ? 'text-muted' : 'opacity-40 sm:opacity-0 sm:group-hover:opacity-40'
          }`}
        >
          {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </button>

        <Link
          to={`/pages/${node.id}`}
          draggable={canDrag ? false : undefined}
          onClick={(e) => {
            if (isDragging || wasRecentlyDragged()) {
              e.preventDefault();
            }
          }}
          className="flex min-w-0 flex-1 items-center gap-1.5 min-h-[36px] sm:min-h-0 truncate"
        >
          {renderNodeIcon(node.icon, 'page', 'h-4 w-4 shrink-0 text-muted')}
          <span className="truncate">{node.title}</span>
          {node.isLocked && (
            <span title="Trang đã khóa" aria-hidden="true" className="inline-flex shrink-0 items-center">
              <Lock aria-hidden="true" className="h-3 w-3 text-warning" />
            </span>
          )}
        </Link>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            aria-label={`Thêm trang con trong ${node.title}`}
            title="Thêm trang con"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={onCreateSubpage}
            className="inline-flex h-9 w-9 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded text-muted opacity-100 sm:opacity-0 hover:bg-line/70 hover:text-ink sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 sm:focus:opacity-100"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-node-menu-trigger={node.id}
            aria-label={`Tùy chọn cho ${node.title}`}
            aria-haspopup="menu"
            aria-expanded={isMenuOpen}
            title="Tùy chọn trang"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={onOpenNodeMenu}
            className="inline-flex h-9 w-9 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded text-muted opacity-100 sm:opacity-0 hover:bg-line/70 hover:text-ink sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 sm:focus:opacity-100"
          >
            <MoreHorizontal className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      {children}
    </div>
  );
}

export function AppShell() {
  return (
    <TopBarProvider>
      <AppShellInner />
    </TopBarProvider>
  );
}

function AppShellInner() {
  const session = useWorkspaceStore((s) => s.session);
  const setSession = useWorkspaceStore((s) => s.setSession);
  const activeSpaceId = useWorkspaceStore((s) => s.activeSpaceId);
  const setActiveSpaceId = useWorkspaceStore((s) => s.setActiveSpaceId);
  const sidePeekPageId = useWorkspaceStore((s) => s.sidePeekPageId);
  const sidebarOpen = useWorkspaceStore((s) => s.sidebarOpen);
  const sidebarWidth = useWorkspaceStore((s) => s.sidebarWidth);
  const setSidebarWidth = useWorkspaceStore((s) => s.setSidebarWidth);
  const toggleSidebar = useWorkspaceStore((s) => s.toggleSidebar);
  const mobileDrawerOpen = useWorkspaceStore((s) => s.mobileDrawerOpen);
  const setMobileDrawerOpen = useWorkspaceStore((s) => s.setMobileDrawerOpen);
  const setCommandPaletteOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const wsConnected = useWorkspaceStore((s) => s.wsConnected);
  const theme = useWorkspaceStore((s) => s.theme);
  const toggleTheme = useWorkspaceStore((s) => s.toggleTheme);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const recentsByWorkspace = useWorkspaceStore((s) => s.recentsByWorkspace);
  const loadRecentsForWorkspace = useWorkspaceStore((s) => s.loadRecentsForWorkspace);
  const removeRecent = useWorkspaceStore((s) => s.removeRecent);
  const updateRecentMeta = useWorkspaceStore((s) => s.updateRecentMeta);
  const resetWorkspaceState = useWorkspaceStore((s) => s.resetWorkspaceState);
  const resetRoomPresence = useWorkspaceStore((s) => s.resetRoomPresence);
  const setIsLoggingOut = useWorkspaceStore((s) => s.setIsLoggingOut);

  const topBarCtx = useTopBarContext();
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams();
  const queryClient = useQueryClient();

  const workspaceId = session?.workspace.id ?? null;
  const userId = session?.user.id ?? null;
  const recentsKey = workspaceId && userId ? makeRecentsKey(workspaceId, userId) : null;
  const canWrite = session?.role === 'admin' || session?.role === 'member';
  const [expandedPages, setExpandedPages] = useState<Record<string, boolean>>({});
  const [expandedSpaces, setExpandedSpaces] = useState<Record<string, boolean>>({});
  const [creatingModal, setCreatingModal] = useState<'space' | 'database' | null>(null);
  const [creatingDbSpaceId, setCreatingDbSpaceId] = useState<string | null>(null);
  const [templateGalleryOpen, setTemplateGalleryOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [sidebarError, setSidebarError] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);

  // Workspace switcher dropdown state
  const [wsMenuOpen, setWsMenuOpen] = useState(false);
  const wsMenuRef = useRef<HTMLDivElement | null>(null);

  // Per-node "..." menu state
  const [openNodeMenu, setOpenNodeMenu] = useState<{
    node: PageNode;
    top: number;
    left: number;
  } | null>(null);
  const nodeMenuRef = useRef<HTMLDivElement | null>(null);

  // Inline Rename Popover & Move Page modal state
  const [renamingTarget, setRenamingTarget] = useState<{
    node: PageNode;
    top: number;
    left: number;
  } | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [renameIcon, setRenameIcon] = useState<string | null>(null);
  const [renameIconPickerOpen, setRenameIconPickerOpen] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);

  const [movingNode, setMovingNode] = useState<PageNode | null>(null);
  const [moveTargetSpaceId, setMoveTargetSpaceId] = useState<string>('');
  const [moveTargetParentId, setMoveTargetParentId] = useState<string>('');
  const [moveError, setMoveError] = useState<string | null>(null);

  const mobileDrawerRef = useRef<HTMLElement | null>(null);
  const createDbModalRef = useRef<HTMLFormElement | null>(null);
  const renamePopoverRef = useRef<HTMLDivElement | null>(null);
  const renameModalRef = useRef<HTMLFormElement | null>(null);
  const renameIconTriggerRef = useRef<HTMLButtonElement | null>(null);
  const moveModalRef = useRef<HTMLFormElement | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  // Connect live WebSocket + subscribe to active page room (full page OR open SidePeek drawer)
  useRealtimeConnection(params.pageId ?? sidePeekPageId ?? null);

  // Ensure recents are loaded when workspace + user session activates
  useEffect(() => {
    if (workspaceId && userId) {
      loadRecentsForWorkspace(workspaceId, userId);
    }
  }, [workspaceId, userId, loadRecentsForWorkspace]);

  // Clean up any in-flight sidebar pointer resize listener on unmount
  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
    };
  }, []);

  const startSidebarResize = useCallback(
    (startX: number) => {
      resizeCleanupRef.current?.();
      const startWidth = useWorkspaceStore.getState().sidebarWidth;
      const prevUserSelect = document.body.style.userSelect;
      const prevCursor = document.body.style.cursor;
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'col-resize';

      const onMove = (moveEvent: PointerEvent | MouseEvent) => {
        if (typeof moveEvent.clientX !== 'number') return;
        setSidebarWidth(startWidth + (moveEvent.clientX - startX));
      };

      const finish = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', finish);
        document.body.style.userSelect = prevUserSelect;
        document.body.style.cursor = prevCursor;
        resizeCleanupRef.current = null;
      };

      resizeCleanupRef.current = finish;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', finish);
    },
    [setSidebarWidth]
  );

  const handleSidebarResizeStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      startSidebarResize(e.clientX);
    },
    [startSidebarResize]
  );

  const handleSidebarResizeMouseStart = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (resizeCleanupRef.current) return;
      e.preventDefault();
      startSidebarResize(e.clientX);
    },
    [startSidebarResize]
  );

  useFocusTrap(mobileDrawerRef, {
    isOpen: mobileDrawerOpen,
    onEscape: () => setMobileDrawerOpen(false),
    ignoreEscapeWhen: () =>
      useWorkspaceStore.getState().commandPaletteOpen ||
      templateGalleryOpen ||
      Boolean(creatingModal || renamingTarget || movingNode || openNodeMenu || wsMenuOpen),
    captureEscape: true
  });

  useFocusTrap(createDbModalRef, {
    isOpen: creatingModal === 'database',
    onEscape: () => {
      setCreatingModal(null);
      setCreatingDbSpaceId(null);
      setNewName('');
      setModalError(null);
    },
    ignoreEscapeWhen: () => useWorkspaceStore.getState().commandPaletteOpen,
    captureEscape: true
  });

  useFocusTrap(renameModalRef, {
    isOpen: Boolean(renamingTarget),
    onEscape: () => {
      if (renameIconPickerOpen) {
        setRenameIconPickerOpen(false);
        return;
      }
      setRenamingTarget(null);
      setRenameIconPickerOpen(false);
      setRenameError(null);
    },
    ignoreEscapeWhen: () => useWorkspaceStore.getState().commandPaletteOpen,
    captureEscape: true
  });

  useFocusTrap(moveModalRef, {
    isOpen: Boolean(movingNode),
    onEscape: () => {
      setMovingNode(null);
      setMoveError(null);
    },
    ignoreEscapeWhen: () => useWorkspaceStore.getState().commandPaletteOpen,
    captureEscape: true
  });

  // Global keyboard shortcuts: Ctrl+K / Ctrl+P (Search) & Ctrl+\ (Sidebar)
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'k' || e.key.toLowerCase() === 'p')) {
        e.preventDefault();
        setCommandPaletteOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key === '\\') {
        e.preventDefault();
        toggleSidebar();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setCommandPaletteOpen, toggleSidebar]);

  // Close mobile drawer & menus on route change
  useEffect(() => {
    setMobileDrawerOpen(false);
    setOpenNodeMenu(null);
    setWsMenuOpen(false);
    setRenamingTarget(null);
    setRenameIconPickerOpen(false);
  }, [location.pathname, location.search, setMobileDrawerOpen]);

  // Escape & outside click for node context menu, workspace menu, and inline rename popover
  useEffect(() => {
    if (!openNodeMenu && !wsMenuOpen && !renamingTarget) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (e.defaultPrevented || useWorkspaceStore.getState().commandPaletteOpen) return;
        if (openNodeMenu || wsMenuOpen) {
          e.preventDefault();
          e.stopImmediatePropagation();
          e.stopPropagation();
          setOpenNodeMenu(null);
          setWsMenuOpen(false);
        }
      }
    }
    function onMouseDown(e: MouseEvent) {
      if (useWorkspaceStore.getState().commandPaletteOpen) return;
      const target = e.target as Node;
      const targetEl = e.target as Element | null;
      const isNodeMenuTrigger = Boolean(targetEl?.closest?.('[data-node-menu-trigger]'));
      if (openNodeMenu && nodeMenuRef.current && !nodeMenuRef.current.contains(target) && !isNodeMenuTrigger) {
        setOpenNodeMenu(null);
      }
      if (wsMenuOpen && wsMenuRef.current && !wsMenuRef.current.contains(target)) {
        setWsMenuOpen(false);
      }
      if (renamingTarget && renamePopoverRef.current && !renamePopoverRef.current.contains(target)) {
        setRenamingTarget(null);
        setRenameIconPickerOpen(false);
        setRenameError(null);
      }
    }
    window.addEventListener('keydown', onKeyDown, { capture: true });
    window.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
      window.removeEventListener('mousedown', onMouseDown);
    };
  }, [openNodeMenu, wsMenuOpen, renamingTarget]);

  const workspacesQuery = useQuery({
    queryKey: ['workspaces'],
    queryFn: () => api.listWorkspaces(),
    enabled: Boolean(session)
  });

  const spacesQuery = useQuery({
    queryKey: ['spaces'],
    queryFn: () => api.listSpaces(),
    enabled: Boolean(session)
  });

  const favoritesQuery = useQuery({
    queryKey: ['favorites', workspaceId],
    queryFn: () => api.listFavorites(),
    enabled: Boolean(session)
  });

  const unreadNotificationsQuery = useQuery({
    queryKey: ['notifications', 'unread-count', workspaceId, userId],
    queryFn: () => api.getUnreadNotificationCount(),
    enabled: Boolean(session && workspaceId && userId),
    staleTime: 15_000
  });

  const spaces = spacesQuery.data?.items ?? [];
  const workspaces = workspacesQuery.data?.items ?? [];
  const favorites = Array.isArray(favoritesQuery.data?.favorites)
    ? favoritesQuery.data.favorites
    : [];
  const rawUnreadCount = unreadNotificationsQuery.data?.unreadCount;
  const unreadNotificationCount =
    typeof rawUnreadCount === 'number' && Number.isFinite(rawUnreadCount)
      ? Math.max(0, Math.floor(rawUnreadCount))
      : 0;

  useEffect(() => {
    if (
      spacesQuery.isSuccess &&
      !spacesQuery.isFetching &&
      spaces[0] &&
      (!activeSpaceId || !spaces.some((s) => s.id === activeSpaceId))
    ) {
      setActiveSpaceId(spaces[0].id);
    }
  }, [activeSpaceId, spaces, spacesQuery.isSuccess, spacesQuery.isFetching, setActiveSpaceId]);

  const effectiveSpaceId =
    activeSpaceId && (spaces.length === 0 || spaces.some((s) => s.id === activeSpaceId))
      ? activeSpaceId
      : (spaces[0]?.id ?? null);

  // Observe cached page query (without triggering extra requests) for cross-space deep links
  const cachedPageQuery = useQuery<PageDetailDto>({
    queryKey: ['page', params.pageId],
    queryFn: () => api.getPage(params.pageId!),
    enabled: false
  });

  const lastSyncedPageSpaceKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const pageSpaceId = cachedPageQuery.data?.page.spaceId;
    if (!params.pageId) {
      lastSyncedPageSpaceKeyRef.current = null;
      return;
    }
    if (!pageSpaceId || !spaces.some((sp) => sp.id === pageSpaceId)) return;
    const syncKey = `${params.pageId}:${pageSpaceId}`;
    if (lastSyncedPageSpaceKeyRef.current === syncKey) return;
    lastSyncedPageSpaceKeyRef.current = syncKey;
    if (pageSpaceId !== effectiveSpaceId) {
      setActiveSpaceId(pageSpaceId);
    }
  }, [params.pageId, cachedPageQuery.data?.page.spaceId, effectiveSpaceId, spaces, setActiveSpaceId]);

  // Expand ONLY the active space by default on initial load or when active space switches
  const prevEffectiveSpaceRef = useRef<string | null>(null);
  useEffect(() => {
    if (effectiveSpaceId && effectiveSpaceId !== prevEffectiveSpaceRef.current) {
      prevEffectiveSpaceRef.current = effectiveSpaceId;
      setExpandedSpaces({ [effectiveSpaceId]: true });
    }
  }, [effectiveSpaceId]);

  const expandedSpaceIds = useMemo(() => {
    const ids = Object.keys(expandedSpaces).filter(
      (id) => expandedSpaces[id] && (spaces.length === 0 || spaces.some((s) => s.id === id))
    );
    if (ids.length === 0 && effectiveSpaceId && prevEffectiveSpaceRef.current !== effectiveSpaceId) {
      return [effectiveSpaceId];
    }
    return ids;
  }, [expandedSpaces, spaces, effectiveSpaceId]);

  const spaceTreeQueries = useQueries({
    queries: expandedSpaceIds.map((spaceId) => ({
      queryKey: ['space-tree', spaceId],
      queryFn: () => api.getSpaceTree(spaceId),
      enabled: Boolean(session && spaceId)
    }))
  });

  const treeBySpaceId = useMemo(() => {
    const map = new Map<
      string,
      { data?: SpaceTreeData; isLoading: boolean; isError: boolean }
    >();
    expandedSpaceIds.forEach((spaceId, idx) => {
      const q = spaceTreeQueries[idx];
      if (q) {
        map.set(spaceId, {
          data: q.data,
          isLoading: q.isLoading,
          isError: q.isError
        });
      }
    });
    return map;
  }, [expandedSpaceIds, spaceTreeQueries]);

  const pageTreesBySpaceId = useMemo(() => {
    const map = new Map<string, PageNode[]>();
    for (const [spaceId, entry] of treeBySpaceId.entries()) {
      map.set(spaceId, buildPageTree(entry.data?.pages ?? []));
    }
    return map;
  }, [treeBySpaceId]);

  const activeTreeEntry = effectiveSpaceId ? treeBySpaceId.get(effectiveSpaceId) : undefined;
  const activeSpace = spaces.find((sp) => sp.id === effectiveSpaceId) ?? activeTreeEntry?.data?.space ?? null;

  // Auto-expand ancestors when navigating to /pages/:pageId across any loaded teamspace tree
  const allLoadedFlatPages = useMemo(() => {
    const result: SidebarPageDto[] = [];
    for (const entry of treeBySpaceId.values()) {
      if (entry.data?.pages) {
        result.push(...entry.data.pages);
      }
    }
    return result;
  }, [treeBySpaceId]);

  useEffect(() => {
    const currentPageId = params.pageId;
    if (!currentPageId || allLoadedFlatPages.length === 0) return;

    const byId = new Map<string, SidebarPageDto>();
    for (const p of allLoadedFlatPages) {
      byId.set(p.id, p);
    }
    const target = byId.get(currentPageId);
    if (!target) return;

    const ancestorsToExpand: Record<string, boolean> = {};
    const visited = new Set<string>([currentPageId]);
    let cursor = target.parentPageId;
    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      ancestorsToExpand[cursor] = true;
      cursor = byId.get(cursor)?.parentPageId ?? null;
    }

    if (Object.keys(ancestorsToExpand).length > 0) {
      setExpandedPages((prev) => {
        let changed = false;
        for (const id of Object.keys(ancestorsToExpand)) {
          if (!prev[id]) {
            changed = true;
            break;
          }
        }
        return changed ? { ...prev, ...ancestorsToExpand } : prev;
      });
    }
  }, [params.pageId, allLoadedFlatPages]);

  // Filter workspace+user Recents strictly against verified accessible spaces & live loaded trees
  const rawRecents = recentsKey ? (recentsByWorkspace[recentsKey] ?? []) : [];
  const visibleRecents = useMemo<RecentItem[]>(() => {
    if (rawRecents.length === 0 || !spacesQuery.isSuccess) return [];
    const accessibleSpaceIds = new Set(spaces.map((sp) => sp.id));

    const filtered: RecentItem[] = [];
    for (const item of rawRecents) {
      if (!accessibleSpaceIds.has(item.spaceId)) {
        continue;
      }
      const loadedTree = treeBySpaceId.get(item.spaceId)?.data;
      if (loadedTree) {
        if (item.targetType === 'page') {
          const livePage = loadedTree.pages.find((p) => p.id === item.targetId);
          if (!livePage) continue;
          filtered.push({ ...item, title: livePage.title, icon: livePage.icon });
        } else {
          const liveDb = loadedTree.databases.find((d) => d.id === item.targetId);
          if (!liveDb) continue;
          filtered.push({ ...item, title: liveDb.name, icon: liveDb.icon });
        }
      } else {
        filtered.push(item);
      }
      if (filtered.length >= 5) break;
    }
    return filtered;
  }, [rawRecents, spacesQuery.isSuccess, spaces, treeBySpaceId]);

  const moveTargetTreeQuery = useQuery({
    queryKey: ['space-tree', moveTargetSpaceId],
    queryFn: () => api.getSpaceTree(moveTargetSpaceId),
    enabled: Boolean(movingNode && moveTargetSpaceId && !treeBySpaceId.has(moveTargetSpaceId))
  });

  const removeFavoriteMutation = useMutation({
    mutationFn: ({ targetType, targetId }: { targetType: 'page' | 'database'; targetId: string }) =>
      api.removeFavorite(targetType, targetId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['favorites'] });
    }
  });

  const createPageMutation = useMutation({
    mutationFn: ({ spaceId, parentPageId }: { spaceId: string; parentPageId: string | null }) =>
      api.createPage({
        spaceId,
        parentPageId,
        title: 'Trang mới'
      }),
    onSuccess: (data, vars) => {
      setSidebarError(null);
      setExpandedSpaces((prev) => ({ ...prev, [vars.spaceId]: true }));
      if (vars.parentPageId) {
        setExpandedPages((prev) => ({ ...prev, [vars.parentPageId!]: true }));
      }
      void queryClient.invalidateQueries({ queryKey: ['space-tree', vars.spaceId] });
      navigate(`/pages/${data.page.id}`);
    },
    onError: (err) => {
      const msg = err instanceof ApiClientError ? err.message : 'Tạo trang mới thất bại.';
      setSidebarError(msg);
      pushToast({ message: msg, variant: 'error' });
    }
  });

  const quickCreateTargetSpaceId = effectiveSpaceId ?? spaces[0]?.id ?? null;
  const handleQuickCreatePage = useCallback(() => {
    if (!canWrite || !quickCreateTargetSpaceId) return;
    createPageMutation.mutate({ spaceId: quickCreateTargetSpaceId, parentPageId: null });
  }, [canWrite, quickCreateTargetSpaceId, createPageMutation]);

  const createDbMutation = useMutation({
    mutationFn: ({ spaceId, name }: { spaceId: string; name: string }) =>
      api.createDatabase({
        spaceId,
        name,
        icon: 'kanban',
        description: ''
      }),
    onSuccess: (data, vars) => {
      setModalError(null);
      setCreatingModal(null);
      setCreatingDbSpaceId(null);
      setNewName('');
      setExpandedSpaces((prev) => ({ ...prev, [vars.spaceId]: true }));
      void queryClient.invalidateQueries({ queryKey: ['space-tree', vars.spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['all-databases'] });
      navigate(`/databases/${data.database.id}`);
    },
    onError: (err) => {
      setModalError(err instanceof ApiClientError ? err.message : 'Tạo bảng công việc thất bại.');
    }
  });

  const renamePageMutation = useMutation({
    mutationFn: ({
      pageId,
      title,
      icon,
      rowVersion
    }: {
      pageId: string;
      spaceId: string;
      title: string;
      icon?: string | null;
      rowVersion: number;
    }) => api.updatePage(pageId, { title, ...(icon !== undefined ? { icon } : {}), rowVersion }),
    onSuccess: (_res, vars) => {
      setRenameError(null);
      setRenamingTarget(null);
      setRenameIconPickerOpen(false);
      if (workspaceId && userId) {
        updateRecentMeta(
          workspaceId,
          'page',
          vars.pageId,
          {
            title: vars.title,
            ...(vars.icon !== undefined ? { icon: vars.icon } : {})
          },
          userId
        );
      }
      void queryClient.invalidateQueries({ queryKey: ['space-tree', vars.spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['page', vars.pageId] });
      void queryClient.invalidateQueries({ queryKey: ['favorites'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
    },
    onError: (err, vars) => {
      setRenameError(err instanceof ApiClientError ? err.message : 'Đổi tên trang thất bại.');
      void queryClient.invalidateQueries({ queryKey: ['space-tree', vars.spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['page', vars.pageId] });
    }
  });

  const movePageMutation = useMutation({
    mutationFn: ({
      pageId,
      spaceId,
      parentPageId
    }: {
      pageId: string;
      spaceId?: string;
      parentPageId: string | null;
    }) => api.movePage(pageId, { spaceId, parentPageId }),
    onSuccess: (_res, vars) => {
      setMoveError(null);
      setMovingNode(null);
      void queryClient.invalidateQueries({ queryKey: ['space-tree'] });
      void queryClient.invalidateQueries({ queryKey: ['page'] });
      void queryClient.invalidateQueries({ queryKey: ['favorites'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      if (vars.spaceId && vars.spaceId !== effectiveSpaceId) {
        setActiveSpaceId(vars.spaceId);
      }
    },
    onError: (err) => {
      setMoveError(err instanceof ApiClientError ? err.message : 'Di chuyển trang thất bại.');
    }
  });

  // F32 Sidebar Drag-and-Drop state, sensors, collision detection & optimistic move mutation
  const [activeDragPageId, setActiveDragPageId] = useState<string | null>(null);
  const [activeDropId, setActiveDropId] = useState<string | null>(null);
  const lastDragEndAtRef = useRef<number>(0);

  const wasRecentlyDragged = useCallback(
    () => Date.now() - lastDragEndAtRef.current < 150,
    []
  );

  const sidebarDndSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sidebarKeyboardCoordinateGetter })
  );

  const sidebarCollisionDetection = useMemo(() => createSidebarCollisionDetection(), []);

  const pagesBySpaceId = useMemo(() => {
    const map = new Map<string, readonly SidebarPageDto[]>();
    for (const [spaceId, entry] of treeBySpaceId.entries()) {
      map.set(spaceId, entry.data?.pages ?? []);
    }
    return map;
  }, [treeBySpaceId]);

  const activeDragPage = useMemo(() => {
    if (!activeDragPageId) return null;
    return allLoadedFlatPages.find((p) => p.id === activeDragPageId) ?? null;
  }, [activeDragPageId, allLoadedFlatPages]);

  const activeDropPlan = useMemo<SidebarDropPlan | null>(() => {
    if (!activeDragPageId || !activeDropId) return null;
    return resolveSidebarDropPlan(makePageDragId(activeDragPageId), activeDropId, pagesBySpaceId);
  }, [activeDragPageId, activeDropId, pagesBySpaceId]);

  const dndMovePageMutation = useMutation({
    mutationFn: (plan: SidebarMovePlan) => api.movePage(plan.pageId, plan.payload),
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: ['space-tree'] });
      const prevSource = queryClient.getQueryData<SpaceTreeDto>(['space-tree', vars.sourceSpaceId]);
      const isCrossSpace = vars.sourceSpaceId !== vars.targetSpaceId;
      const prevTarget = isCrossSpace
        ? queryClient.getQueryData<SpaceTreeDto>(['space-tree', vars.targetSpaceId])
        : undefined;

      const { nextSource, nextTarget } = applyOptimisticPageMove(prevSource, prevTarget, vars);
      if (nextSource) {
        queryClient.setQueryData<SpaceTreeDto>(['space-tree', vars.sourceSpaceId], nextSource);
      }
      if (isCrossSpace && nextTarget) {
        queryClient.setQueryData<SpaceTreeDto>(['space-tree', vars.targetSpaceId], nextTarget);
      }
      return { prevSource, prevTarget, isCrossSpace };
    },
    onSuccess: (_res, vars) => {
      setSidebarError(null);
      setExpandedSpaces((prev) =>
        prev[vars.targetSpaceId] ? prev : { ...prev, [vars.targetSpaceId]: true }
      );
      if (vars.payload.parentPageId) {
        const nextParentId = vars.payload.parentPageId;
        setExpandedPages((prev) =>
          prev[nextParentId] ? prev : { ...prev, [nextParentId]: true }
        );
      }
    },
    onError: (err, vars, ctx) => {
      if (ctx?.prevSource) {
        queryClient.setQueryData<SpaceTreeDto>(['space-tree', vars.sourceSpaceId], ctx.prevSource);
      }
      if (ctx?.isCrossSpace && ctx.prevTarget) {
        queryClient.setQueryData<SpaceTreeDto>(['space-tree', vars.targetSpaceId], ctx.prevTarget);
      }
      pushToast({
        message: err instanceof ApiClientError ? err.message : 'Di chuyển trang thất bại.',
        variant: 'error'
      });
    },
    onSettled: (_data, _err, vars) => {
      void queryClient.invalidateQueries({ queryKey: ['space-tree'] });
      void queryClient.invalidateQueries({ queryKey: ['page'] });
      void queryClient.invalidateQueries({ queryKey: ['favorites'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      if (vars.sourceSpaceId !== vars.targetSpaceId) {
        void queryClient.invalidateQueries({ queryKey: ['all-databases'] });
      }
    }
  });

  const handleSidebarDragStart = useCallback(
    (event: DragStartEvent) => {
      if (!canWrite || movingNode || creatingModal || dndMovePageMutation.isPending) return;
      const pageId = parsePageDragId(event.active.id);
      if (!pageId) return;
      const page = allLoadedFlatPages.find((p) => p.id === pageId);
      if (!page || page.isLocked) return;
      setOpenNodeMenu(null);
      setWsMenuOpen(false);
      setRenamingTarget(null);
      setRenameIconPickerOpen(false);
      setActiveDragPageId(pageId);
      setActiveDropId(null);
    },
    [canWrite, movingNode, creatingModal, dndMovePageMutation.isPending, allLoadedFlatPages]
  );

  const handleSidebarDragOver = useCallback(
    (event: DragOverEvent) => {
      if (!canWrite) return;
      setActiveDropId(event.over ? String(event.over.id) : null);
    },
    [canWrite]
  );

  const handleSidebarDragCancel = useCallback(() => {
    setActiveDragPageId(null);
    setActiveDropId(null);
    lastDragEndAtRef.current = Date.now();
  }, []);

  const handleSidebarDragEnd = useCallback(
    (event: DragEndEvent) => {
      setActiveDragPageId(null);
      setActiveDropId(null);
      lastDragEndAtRef.current = Date.now();

      if (!canWrite || dndMovePageMutation.isPending) return;
      const plan = resolveSidebarDropPlan(
        event.active.id,
        event.over ? String(event.over.id) : null,
        pagesBySpaceId
      );
      if (plan.kind !== 'move') return;
      dndMovePageMutation.mutate(plan);
    },
    [canWrite, dndMovePageMutation, pagesBySpaceId]
  );

  const duplicatePageMutation = useMutation({
    mutationFn: ({ pageId }: { pageId: string; spaceId: string }) => api.duplicatePage(pageId),
    onSuccess: (res, vars) => {
      setSidebarError(null);
      void queryClient.invalidateQueries({ queryKey: ['space-tree', vars.spaceId] });
      pushToast({
        message: `Đã nhân bản "${res.page.title}"`,
        variant: 'success'
      });
      navigate(`/pages/${res.page.id}`);
    },
    onError: (err) => {
      setSidebarError(err instanceof ApiClientError ? err.message : 'Nhân bản trang thất bại.');
    }
  });

  const deletePageMutation = useMutation({
    mutationFn: (node: PageNode) => api.deletePage(node.id),
    onSuccess: (_res, node) => {
      const targetSpaceId = node.spaceId || effectiveSpaceId;
      setSidebarError(null);
      if (workspaceId && userId) {
        removeRecent(workspaceId, 'page', node.id, userId);
      }
      void queryClient.invalidateQueries({ queryKey: ['space-tree'] });
      void queryClient.invalidateQueries({ queryKey: ['trash'] });
      void queryClient.invalidateQueries({ queryKey: ['favorites'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      pushToast({
        message: `Đã chuyển "${node.title}" vào thùng rác`,
        variant: 'info',
        action: {
          label: 'Hoàn tác',
          onClick: async () => {
            await api.restorePage(node.id);
            void queryClient.invalidateQueries({ queryKey: ['space-tree'] });
            void queryClient.invalidateQueries({ queryKey: ['trash'] });
            void queryClient.invalidateQueries({ queryKey: ['favorites'] });
            void queryClient.invalidateQueries({ queryKey: ['search'] });
            pushToast({
              message: `Đã khôi phục "${node.title}"`,
              variant: 'success'
            });
          }
        }
      });
      const descendants = collectDescendantIds(node);
      if (params.pageId && (params.pageId === node.id || descendants.has(params.pageId))) {
        navigate(targetSpaceId ? `/spaces/${targetSpaceId}` : '/');
      }
    },
    onError: (err) => {
      setSidebarError(err instanceof ApiClientError ? err.message : 'Không thể chuyển trang vào thùng rác.');
    }
  });

  const switchWorkspaceMutation = useMutation({
    mutationFn: (targetWorkspaceId: string) => api.switchWorkspace({ workspaceId: targetWorkspaceId }),
    onSuccess: (res) => {
      setSidebarError(null);
      setWsMenuOpen(false);
      resetRoomPresence();
      setActiveSpaceId(null);
      setExpandedSpaces({});
      prevEffectiveSpaceRef.current = null;
      setSession({ user: res.user, workspace: res.workspace, role: res.role });
      queryClient.clear();
      navigate('/', { replace: true });
    },
    onError: (err) => {
      setSidebarError(err instanceof ApiClientError ? err.message : 'Chuyển workspace thất bại.');
    }
  });

  async function handleLogout() {
    const outgoingSession = useWorkspaceStore.getState().session;
    setIsLoggingOut(true);
    try {
      await api.logout();
    } catch {
      // Ignore network errors on logout
    }
    const { session: currentSession, isLoggingOut: stillLoggingOut } = useWorkspaceStore.getState();
    if (stillLoggingOut && (!currentSession || currentSession === outgoingSession)) {
      queryClient.clear();
      resetWorkspaceState();
      navigate('/login', { replace: true });
    }
  }

  function openNodeActionMenu(e: React.MouseEvent<HTMLButtonElement>, node: PageNode) {
    e.preventDefault();
    e.stopPropagation();
    if (openNodeMenu?.node.id === node.id) {
      setOpenNodeMenu(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const menuWidth = 196;
    const menuHeight = 204;
    const left = Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8));
    const top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - menuHeight - 8));
    setOpenNodeMenu({ node, top, left });
  }

  function renderPageNodes(nodes: PageNode[], spaceId: string, enableDnd: boolean, depth = 0) {
    return nodes.map((node) => {
      const hasChildren = node.children.length > 0;
      const isExpanded = Boolean(expandedPages[node.id]);
      const isActive = location.pathname === `/pages/${node.id}`;
      const nodeSpaceId = node.spaceId || spaceId;
      const childTree =
        hasChildren && isExpanded ? (
          <div>{renderPageNodes(node.children, nodeSpaceId, enableDnd, depth + 1)}</div>
        ) : null;

      if (enableDnd) {
        return (
          <DraggableSidebarPageRow
            key={node.id}
            node={node}
            nodeSpaceId={nodeSpaceId}
            depth={depth}
            hasChildren={hasChildren}
            isExpanded={isExpanded}
            isActive={isActive}
            isMenuOpen={openNodeMenu?.node.id === node.id}
            activeDropId={activeDropId}
            activeDropPlan={activeDropPlan}
            wasRecentlyDragged={wasRecentlyDragged}
            onToggleExpand={() => setExpandedPages((p) => ({ ...p, [node.id]: !p[node.id] }))}
            onCreateSubpage={() => createPageMutation.mutate({ spaceId: nodeSpaceId, parentPageId: node.id })}
            onOpenNodeMenu={(e) => openNodeActionMenu(e, node)}
          >
            {childTree}
          </DraggableSidebarPageRow>
        );
      }

      return (
        <div key={node.id}>
          <div
            data-testid={`sidebar-page-${node.id}`}
            data-page-id={node.id}
            style={{ '--tree-depth': Math.min(depth, 5) } as React.CSSProperties}
            className={`group flex items-center gap-1 rounded-md py-1.5 sm:py-1 pr-1.5 pl-[calc(8px+var(--tree-depth)*6px)] md:pl-[calc(8px+var(--tree-depth)*12px)] text-sm transition-colors ${
              isActive ? 'bg-accent-soft font-medium text-accent' : 'text-ink hover:bg-surface-hover'
            }`}
          >
            <button
              type="button"
              aria-label={isExpanded ? 'Thu gọn trang con' : 'Mở rộng trang con'}
              onClick={() => setExpandedPages((p) => ({ ...p, [node.id]: !p[node.id] }))}
              className={`inline-flex h-9 w-9 sm:h-5 sm:w-5 shrink-0 items-center justify-center rounded hover:bg-line/60 ${
                hasChildren ? 'text-muted' : 'opacity-40 sm:opacity-0 sm:group-hover:opacity-40'
              }`}
            >
              {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            </button>

            <Link
              to={`/pages/${node.id}`}
              className="flex min-w-0 flex-1 items-center gap-1.5 min-h-[36px] sm:min-h-0 truncate"
            >
              {renderNodeIcon(node.icon, 'page', 'h-4 w-4 shrink-0 text-muted')}
              <span className="truncate">{node.title}</span>
              {node.isLocked && (
                <span title="Trang đã khóa" aria-hidden="true" className="inline-flex shrink-0 items-center">
                  <Lock aria-hidden="true" className="h-3 w-3 text-warning" />
                </span>
              )}
            </Link>

            {canWrite && (
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  aria-label={`Thêm trang con trong ${node.title}`}
                  title="Thêm trang con"
                  onClick={() => createPageMutation.mutate({ spaceId: nodeSpaceId, parentPageId: node.id })}
                  className="inline-flex h-9 w-9 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded text-muted opacity-100 sm:opacity-0 hover:bg-line/70 hover:text-ink sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 sm:focus:opacity-100"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  data-node-menu-trigger={node.id}
                  aria-label={`Tùy chọn cho ${node.title}`}
                  aria-haspopup="menu"
                  aria-expanded={openNodeMenu?.node.id === node.id}
                  title="Tùy chọn trang"
                  onClick={(e) => openNodeActionMenu(e, node)}
                  className="inline-flex h-9 w-9 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded text-muted opacity-100 sm:opacity-0 hover:bg-line/70 hover:text-ink sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 sm:focus:opacity-100"
                >
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
          {childTree}
        </div>
      );
    });
  }

  const moveExcludedIds = useMemo(() => {
    if (!movingNode) return new Set<string>();
    const set = collectDescendantIds(movingNode);
    set.add(movingNode.id);
    return set;
  }, [movingNode]);

  const moveParentOptions = useMemo(() => {
    if (!movingNode) return [];
    const loadedTarget = treeBySpaceId.get(moveTargetSpaceId)?.data?.pages;
    const targetPages = loadedTarget ?? moveTargetTreeQuery.data?.pages ?? [];
    return targetPages.filter((p) => !moveExcludedIds.has(p.id));
  }, [movingNode, moveTargetSpaceId, treeBySpaceId, moveTargetTreeQuery.data?.pages, moveExcludedIds]);

  const workspaceMenuItems = useMemo(() => {
    if (workspaces.length > 0) return workspaces;
    if (!session) return [];
    return [
      {
        id: session.workspace.id,
        name: session.workspace.name,
        slug: session.workspace.slug,
        role: session.role,
        isCurrent: true
      }
    ];
  }, [workspaces, session]);

  function renderSidebarContent(isMobileDrawer: boolean) {
    const enableDnd = canWrite && !isMobileDrawer;
    const teamspacesTreeList = (
      <div className="space-y-1">
        {spaces.map((sp) => {
          const isSpaceExpanded = expandedSpaceIds.includes(sp.id);
          const isSpaceActive = sp.id === effectiveSpaceId;
          const treeEntry = treeBySpaceId.get(sp.id);
          const spaceDbs = treeEntry?.data?.databases ?? [];
          const spacePageTree = pageTreesBySpaceId.get(sp.id) ?? [];
          const isSpaceDropHighlighted =
            enableDnd &&
            activeDropPlan?.kind === 'move' &&
            activeDropId === makeDropSpaceId(sp.id);
          const isSpaceTailHighlighted =
            enableDnd &&
            activeDropPlan?.kind === 'move' &&
            activeDropId === makeDropSpaceTailId(sp.id);

          const spaceHeaderClassName = `group flex items-center gap-1 rounded-md px-1 py-1 transition-colors ${
            isSpaceActive ? 'bg-surface-hover/80 text-ink' : 'text-ink hover:bg-surface-hover'
          }`;

          const spaceHeaderChildren = (
            <>
              <button
                type="button"
                data-space-toggle={sp.id}
                aria-expanded={isSpaceExpanded}
                aria-label={isSpaceExpanded ? 'Thu gọn không gian' : 'Mở rộng không gian'}
                title={isSpaceExpanded ? `Thu gọn ${sp.name}` : `Mở rộng ${sp.name}`}
                onClick={() =>
                  setExpandedSpaces((prev) => ({
                    ...prev,
                    [sp.id]: !isSpaceExpanded
                  }))
                }
                className="inline-flex h-8 w-8 sm:h-5 sm:w-5 shrink-0 items-center justify-center rounded text-muted hover:bg-line/60 hover:text-ink"
              >
                {isSpaceExpanded ? (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>

              {/* Accessible name strictly sp.name (icons aria-hidden) to preserve T1-05-02 & T3-14 */}
              <button
                type="button"
                onClick={() => {
                  prevEffectiveSpaceRef.current = sp.id;
                  setActiveSpaceId(sp.id);
                  setExpandedSpaces({ [sp.id]: true });
                  navigate(`/spaces/${sp.id}`);
                }}
                className={`flex min-w-0 flex-1 items-center gap-1.5 rounded py-1 text-left text-xs font-semibold transition-colors ${
                  isSpaceActive ? 'text-ink' : 'text-muted hover:text-ink'
                }`}
              >
                {renderNodeIcon(sp.icon, 'space', 'h-3.5 w-3.5 shrink-0')}
                <span className="truncate">{sp.name}</span>
                {sp.isPrivate && (
                  <Lock aria-hidden="true" className="h-3 w-3 shrink-0 opacity-80" />
                )}
              </button>
            </>
          );

          return (
            <div key={sp.id} className="space-y-1">
              {enableDnd ? (
                <DroppableSpaceHeader
                  spaceId={sp.id}
                  isHighlighted={isSpaceDropHighlighted}
                  className={spaceHeaderClassName}
                >
                  {spaceHeaderChildren}
                </DroppableSpaceHeader>
              ) : (
                <div className={spaceHeaderClassName}>{spaceHeaderChildren}</div>
              )}

              {isSpaceExpanded && (
                <div className="space-y-3 pl-3">
                  {/* Task Databases in this Space */}
                  <div>
                    <div className="mb-1 flex items-center justify-between px-2">
                      <span className="text-[11px] font-medium text-muted">Bảng công việc</span>
                      {canWrite && (
                        <button
                          type="button"
                          onClick={() => {
                            setModalError(null);
                            setCreatingDbSpaceId(sp.id);
                            setCreatingModal('database');
                          }}
                          aria-label="Tạo bảng Task mới"
                          title="Tạo bảng Task mới"
                          className="inline-flex h-8 w-8 sm:h-6 sm:w-6 items-center justify-center rounded text-muted transition-colors hover:bg-surface-hover hover:text-ink"
                        >
                          <Plus className="h-3.5 w-3.5" strokeWidth={1.6} />
                        </button>
                      )}
                    </div>
                    {spaceDbs.length === 0 ? (
                      <p className="px-2 py-0.5 text-xs text-muted">Chưa có bảng công việc.</p>
                    ) : (
                      <div className="space-y-0.5">
                        {spaceDbs.map((db) => {
                          const active = location.pathname === `/databases/${db.id}`;
                          return (
                            <Link
                              key={db.id}
                              to={`/databases/${db.id}`}
                              className={`flex min-h-[36px] sm:min-h-0 items-center gap-2 rounded-md px-2 py-2 sm:py-1.5 text-sm transition-colors ${
                                active
                                  ? 'bg-accent-soft font-medium text-accent'
                                  : 'text-ink hover:bg-surface-hover'
                              }`}
                            >
                              {renderNodeIcon(db.icon, 'database', 'h-4 w-4 shrink-0 text-accent')}
                              <span className="truncate">{db.name}</span>
                            </Link>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Hierarchical Pages in this Space */}
                  <div>
                    <div className="mb-1 flex items-center justify-between px-2">
                      <span className="text-[11px] font-medium text-muted">Tài liệu</span>
                      {canWrite && (
                        <button
                          type="button"
                          onClick={() =>
                            createPageMutation.mutate({ spaceId: sp.id, parentPageId: null })
                          }
                          aria-label="Tạo trang tài liệu mới"
                          title="Tạo trang mới"
                          className="inline-flex h-8 w-8 sm:h-6 sm:w-6 items-center justify-center rounded text-muted hover:bg-surface-hover hover:text-ink"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                    {treeEntry?.isLoading ? (
                      <div className="space-y-1.5 px-2">
                        <div className="h-7 animate-pulse rounded bg-surface-hover" />
                        <div className="h-7 animate-pulse rounded bg-surface-hover" />
                      </div>
                    ) : treeEntry?.isError ? (
                      <p role="alert" className="px-2 py-1 text-xs text-danger">
                        Không thể tải cây tài liệu.
                      </p>
                    ) : spacePageTree.length === 0 ? (
                      <p className="px-2 py-0.5 text-xs text-muted">Chưa có trang nào.</p>
                    ) : (
                      <div className="space-y-0.5">
                        {renderPageNodes(spacePageTree, sp.id, enableDnd)}
                        {enableDnd && (
                          <DroppableSpaceTail
                            spaceId={sp.id}
                            isHighlighted={isSpaceTailHighlighted}
                          />
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    );

    return (
      <div className="flex h-full flex-col bg-surface border-r border-line">
      {/* Workspace Header — FIRST focusable MUST remain Workspace <Link> for Mobile Drawer focus trap */}
      <div className="border-b border-line px-3 py-3">
        <div className="flex items-center justify-between gap-2">
          <Link
            to={effectiveSpaceId ? `/spaces/${effectiveSpaceId}` : '/'}
            className="flex min-w-0 flex-1 items-center gap-2.5"
          >
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-ink text-xs font-semibold text-bg">
              TD
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-ink">
                {session?.workspace.name || 'TeamDesk'}
              </span>
              <span className="flex items-center gap-1 text-[11px] text-muted">
                {wsConnected ? (
                  <>
                    <Wifi className="h-3 w-3 text-success" strokeWidth={1.6} />
                    <span>Realtime</span>
                  </>
                ) : (
                  <>
                    <WifiOff className="h-3 w-3 text-muted" strokeWidth={1.6} />
                    <span>Đang nối...</span>
                  </>
                )}
              </span>
            </span>
          </Link>

          <div className="flex shrink-0 items-center gap-1">
            {session && (
              <div ref={wsMenuRef} className="relative">
                <button
                  type="button"
                  aria-haspopup="listbox"
                  aria-expanded={wsMenuOpen}
                  aria-label="Chuyển Workspace"
                  title="Workspace & Giao diện"
                  onClick={() => setWsMenuOpen((v) => !v)}
                  className="inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-hover hover:text-ink"
                >
                  <ChevronsUpDown className="h-4 w-4" strokeWidth={1.6} />
                </button>

                {wsMenuOpen && (
                  <div className="absolute right-0 top-9 z-50 w-60 max-w-[calc(100vw-2rem)] rounded-xl border border-line bg-bg p-1.5 shadow-xl">
                    <div role="listbox" aria-label="Danh sách Workspace" className="space-y-0.5">
                      {workspaceMenuItems.map((ws) => (
                        <button
                          key={ws.id}
                          type="button"
                          role="option"
                          aria-selected={ws.isCurrent}
                          disabled={switchWorkspaceMutation.isPending}
                          onClick={() => {
                            if (ws.id === session.workspace.id) {
                              setWsMenuOpen(false);
                              return;
                            }
                            switchWorkspaceMutation.mutate(ws.id);
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                            ws.isCurrent ? 'bg-accent-soft font-semibold text-accent' : 'text-ink hover:bg-surface-hover'
                          }`}
                        >
                          <span className="min-w-0 flex-1 truncate">{ws.name}</span>
                          <span className="flex shrink-0 items-center gap-1">
                            <Badge color={ws.role === 'admin' ? 'blue' : ws.role === 'member' ? 'emerald' : 'slate'}>
                              {ws.role}
                            </Badge>
                            {ws.isCurrent && <Check className="h-3.5 w-3.5 text-accent" />}
                          </span>
                        </button>
                      ))}
                    </div>

                    <div className="my-1.5 border-t border-line" />

                    <button
                      type="button"
                      onClick={() => {
                        toggleTheme();
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink transition-colors hover:bg-surface-hover"
                    >
                      <span className="flex items-center gap-2">
                        {theme === 'dark' ? (
                          <Sun className="h-3.5 w-3.5 text-warning" aria-hidden="true" />
                        ) : (
                          <Moon className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                        )}
                        <span>{theme === 'dark' ? 'Chuyển giao diện Sáng' : 'Chuyển giao diện Tối'}</span>
                      </span>
                      <span className="rounded border border-line bg-surface px-1.5 py-0.5 text-[10px] text-muted">
                        {theme === 'dark' ? 'Tối' : 'Sáng'}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={toggleSidebar}
              aria-label="Thu gọn thanh bên"
              title="Thu gọn Sidebar (Ctrl+\)"
              className="hidden h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-hover hover:text-ink md:inline-flex"
            >
              <PanelLeftClose className="h-4 w-4" strokeWidth={1.6} />
            </button>
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(false)}
              aria-label="Đóng menu"
              className="inline-flex h-9 w-9 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-hover md:hidden"
            >
              <X className="h-4 w-4" strokeWidth={1.6} />
            </button>
          </div>
        </div>
      </div>

      {sidebarError && (
        <div
          role="alert"
          className="mx-3 mt-2 flex items-start justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft px-2.5 py-2 text-xs text-danger"
        >
          <span className="min-w-0 flex-1">{sidebarError}</span>
          <button
            type="button"
            onClick={() => setSidebarError(null)}
            aria-label="Đóng thông báo lỗi"
            className="shrink-0 rounded p-0.5 hover:bg-bg"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Quick Actions: Search & Template Gallery */}
      <div className="space-y-1.5 px-3 pt-3">
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="flex w-full items-center justify-between rounded-md border border-line bg-bg px-2.5 py-1.5 text-sm text-muted transition-colors hover:border-border-ui hover:text-ink"
        >
          <span className="flex items-center gap-2">
            <Search className="h-3.5 w-3.5" strokeWidth={1.6} />
            <span>Tìm nhanh...</span>
          </span>
          <kbd className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted tabular-nums">
            Ctrl K
          </kbd>
        </button>

        <Link
          to="/inbox"
          data-testid="sidebar-inbox-link"
          aria-current={location.pathname === '/inbox' ? 'page' : undefined}
          className={`flex min-h-[40px] md:min-h-0 w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-sm transition-colors ${
            location.pathname === '/inbox'
              ? 'bg-accent-soft font-medium text-accent'
              : 'text-muted hover:bg-surface-hover hover:text-ink'
          }`}
        >
          <span className="flex min-w-0 items-center gap-2">
            <Inbox className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} aria-hidden="true" />
            <span className="truncate">Hộp thư đến</span>
          </span>
          {unreadNotificationCount > 0 && (
            <span
              data-testid="inbox-unread-badge"
              aria-label={`${unreadNotificationCount} thông báo chưa đọc`}
              className="inline-flex min-w-[18px] shrink-0 items-center justify-center rounded-full bg-danger px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white tabular-nums"
            >
              {unreadNotificationCount > 99 ? '99+' : String(unreadNotificationCount)}
            </span>
          )}
        </Link>

        <button
          type="button"
          onClick={() => setTemplateGalleryOpen(true)}
          className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-sm text-muted transition-colors hover:bg-surface-hover hover:text-ink"
        >
          <span className="flex items-center gap-2">
            <LayoutTemplate className="h-3.5 w-3.5" strokeWidth={1.6} />
            <span>Kho mẫu</span>
          </span>
        </button>
      </div>

      {/* Scrollable Navigation Tree: Favorites -> Recents -> Collapsible Teamspaces -> Utilities */}
      <nav aria-label="Cây tài liệu và bảng task" className="flex-1 overflow-y-auto overflow-x-hidden px-2 py-3 space-y-5">
        {/* DB-Backed Favorites (rendered as buttons to prevent Playwright strict-mode link collisions with Teamspace tree) */}
        {favorites.length > 0 && (
          <section aria-label="Yêu thích" className="space-y-1">
            <div className="flex items-center gap-1.5 px-2 text-xs font-medium text-muted">
              <Star className="h-3.5 w-3.5 text-warning" strokeWidth={1.7} aria-hidden="true" />
              <span>Yêu thích</span>
            </div>
            <div className="space-y-0.5">
              {favorites.map((fav) => {
                const targetUrl =
                  fav.targetType === 'database'
                    ? `/databases/${fav.targetId}`
                    : `/pages/${fav.targetId}`;
                const active = location.pathname === targetUrl;
                return (
                  <div
                    key={`${fav.targetType}-${fav.targetId}`}
                    className={`group flex items-center gap-1 rounded-md px-2 py-1 text-sm transition-colors ${
                      active ? 'bg-accent-soft font-medium text-accent' : 'text-ink hover:bg-surface-hover'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveSpaceId(fav.spaceId);
                        navigate(targetUrl);
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2 py-0.5 text-left"
                    >
                      {renderNodeIcon(
                        fav.icon,
                        fav.targetType === 'database' ? 'database' : 'page',
                        `h-3.5 w-3.5 shrink-0 ${fav.targetType === 'database' ? 'text-accent' : 'text-muted'}`
                      )}
                      <span className="truncate">{fav.title}</span>
                    </button>
                    <button
                      type="button"
                      aria-label={`Bỏ yêu thích ${fav.title}`}
                      title="Bỏ yêu thích"
                      disabled={removeFavoriteMutation.isPending}
                      onClick={(e) => {
                        e.stopPropagation();
                        removeFavoriteMutation.mutate({
                          targetType: fav.targetType,
                          targetId: fav.targetId
                        });
                      }}
                      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-warning opacity-100 sm:opacity-0 transition-opacity hover:bg-line/60 sm:group-hover:opacity-100 sm:focus:opacity-100"
                    >
                      <Star className="h-3 w-3" fill="currentColor" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Workspace-Scoped Recents (rendered as buttons to prevent strict-mode link collisions) */}
        {visibleRecents.length > 0 && (
          <section aria-label="Gần đây" className="space-y-1">
            <div className="flex items-center gap-1.5 px-2 text-xs font-medium text-muted">
              <Clock className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden="true" />
              <span>Gần đây</span>
            </div>
            <div className="space-y-0.5">
              {visibleRecents.map((item) => {
                const targetUrl =
                  item.targetType === 'database'
                    ? `/databases/${item.targetId}`
                    : `/pages/${item.targetId}`;
                const active = location.pathname === targetUrl;
                return (
                  <button
                    key={`${item.targetType}-${item.targetId}`}
                    type="button"
                    onClick={() => {
                      setActiveSpaceId(item.spaceId);
                      navigate(targetUrl);
                    }}
                    className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors ${
                      active ? 'bg-accent-soft font-medium text-accent' : 'text-ink hover:bg-surface-hover'
                    }`}
                  >
                    {renderNodeIcon(
                      item.icon,
                      item.targetType === 'database' ? 'database' : 'page',
                      `h-3.5 w-3.5 shrink-0 ${item.targetType === 'database' ? 'text-accent' : 'text-muted'}`
                    )}
                    <span className="truncate">{item.title}</span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Collapsible Teamspaces Tree */}
        <section aria-label="Không gian (Teamspaces)" className="space-y-1.5">
          <div className="flex items-center justify-between px-2">
            <span className="text-xs font-medium text-muted">Không gian</span>
            {canWrite && (
              <button
                type="button"
                onClick={() => setCreatingModal('space')}
                aria-label="Tạo Space mới"
                title="Tạo Space mới"
                className="inline-flex h-9 w-9 sm:h-7 sm:w-7 items-center justify-center rounded text-muted transition-colors hover:bg-surface-hover hover:text-ink"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.6} />
              </button>
            )}
          </div>

          {spacesQuery.isError ? (
            <p role="alert" className="px-2 py-1 text-xs text-danger">
              Không thể tải danh sách không gian.
            </p>
          ) : enableDnd ? (
            <DndContext
              sensors={sidebarDndSensors}
              collisionDetection={sidebarCollisionDetection}
              onDragStart={handleSidebarDragStart}
              onDragOver={handleSidebarDragOver}
              onDragCancel={handleSidebarDragCancel}
              onDragEnd={handleSidebarDragEnd}
            >
              {teamspacesTreeList}
              <DragOverlay dropAnimation={null}>
                {activeDragPage ? (
                  <div className="pointer-events-none flex max-w-[240px] items-center gap-1.5 rounded-md border border-accent/60 bg-bg px-2.5 py-1.5 text-sm font-medium text-ink shadow-lg">
                    {renderNodeIcon(activeDragPage.icon, 'page', 'h-4 w-4 shrink-0 text-muted')}
                    <span className="truncate">{activeDragPage.title}</span>
                  </div>
                ) : null}
              </DragOverlay>
            </DndContext>
          ) : (
            teamspacesTreeList
          )}
        </section>

        {/* Utility Links */}
        <div className="border-t border-line pt-3 space-y-0.5">
          <Link
            to="/trash"
            className={`flex min-h-[40px] md:min-h-0 items-center gap-2 rounded-md px-2 py-2 md:py-1.5 text-sm transition-colors ${
              location.pathname === '/trash'
                ? 'bg-accent-soft font-medium text-accent'
                : 'text-muted hover:bg-surface-hover hover:text-ink'
            }`}
          >
            <Trash2 className="h-4 w-4 shrink-0" />
            <span>Thùng rác</span>
          </Link>
          <Link
            to="/settings/integrations"
            className={`flex min-h-[40px] md:min-h-0 items-center gap-2 rounded-md px-2 py-2 md:py-1.5 text-sm transition-colors ${
              location.pathname === '/settings/integrations'
                ? 'bg-accent-soft font-medium text-accent'
                : 'text-muted hover:bg-surface-hover hover:text-ink'
            }`}
          >
            <KeyRound className="h-4 w-4 shrink-0" />
            <span>Team &amp; Agent Keys</span>
          </Link>
        </div>
      </nav>

      {/* Current User Footer — LAST focusable MUST remain Đăng xuất button for Mobile Drawer focus trap */}
      {session && (
        <div className="flex items-center justify-between gap-2 border-t border-line px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--color-avatar-bg)] text-xs font-semibold text-ink">
              {getInitials(session.user.displayName)}
            </span>
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-ink">{session.user.displayName}</p>
              <Badge color={session.role === 'admin' ? 'blue' : session.role === 'member' ? 'emerald' : 'slate'}>
                {session.role}
              </Badge>
            </div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            aria-label="Đăng xuất"
            title="Đăng xuất"
            className="inline-flex h-9 w-9 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-hover hover:text-danger"
          >
            <LogOut className="h-4 w-4" strokeWidth={1.6} />
          </button>
        </div>
      )}
      </div>
    );
  }

  const hasTopBarPortal = (topBarCtx?.activePortalCount ?? 0) > 0;

  return (
    <div className="flex h-full w-full overflow-hidden bg-bg text-ink">
      {/* Desktop Collapsible & Resizable Sidebar (200–420px) */}
      {sidebarOpen && (
        <aside
          style={{ width: `${sidebarWidth}px` }}
          className="relative hidden h-full shrink-0 md:block"
        >
          {renderSidebarContent(false)}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Thay đổi độ rộng thanh bên"
            aria-valuemin={SIDEBAR_WIDTH_MIN}
            aria-valuemax={SIDEBAR_WIDTH_MAX}
            aria-valuenow={sidebarWidth}
            onPointerDown={handleSidebarResizeStart}
            onMouseDown={handleSidebarResizeMouseStart}
            onDoubleClick={() => setSidebarWidth(SIDEBAR_WIDTH_DEFAULT)}
            className="absolute right-0 top-0 z-20 h-full w-1.5 cursor-col-resize transition-colors hover:bg-accent/40 active:bg-accent/60"
          />
        </aside>
      )}

      {/* Mobile Drawer (no resize handle, no DnD context to prevent dual-mount ID collisions) */}
      {mobileDrawerOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Menu điều hướng"
          className="fixed inset-0 z-40 flex md:hidden"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setMobileDrawerOpen(false);
          }}
        >
          <div
            className="fixed inset-0 bg-[var(--color-backdrop)]"
            aria-hidden="true"
            onClick={() => setMobileDrawerOpen(false)}
          />
          <aside ref={mobileDrawerRef} className="relative z-50 h-full w-72 max-w-[85vw]">
            {renderSidebarContent(true)}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Single Unified 44px (h-11) Top Bar — NO overflow-hidden on outer header so Page ••• dropdown never clips */}
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-line bg-bg px-3 md:px-4">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              aria-label="Mở menu điều hướng"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-hover md:hidden"
            >
              <Menu className="h-5 w-5" strokeWidth={1.6} />
            </button>
            {!sidebarOpen && (
              <button
                type="button"
                onClick={toggleSidebar}
                aria-label="Mở thanh bên"
                title="Mở Sidebar (Ctrl+\)"
                className="hidden h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-muted transition-colors hover:bg-surface-hover hover:text-ink md:inline-flex"
              >
                <PanelLeftOpen className="h-4 w-4" strokeWidth={1.6} />
                <kbd className="rounded border border-line bg-surface px-1 py-0.5 font-mono text-[10px] text-muted">
                  Ctrl \
                </kbd>
              </button>
            )}

            <div
              ref={topBarCtx?.setLeftSlot}
              className={hasTopBarPortal ? 'flex min-w-0 flex-1 items-center gap-2' : 'hidden'}
            />

            {!hasTopBarPortal && (
              <div className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-ink">
                {location.pathname === '/inbox' ? (
                  <>
                    <Inbox className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                    <span className="truncate">Hộp thư đến</span>
                  </>
                ) : location.pathname === '/trash' ? (
                  <>
                    <Trash2 className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                    <span className="truncate">Thùng rác</span>
                  </>
                ) : location.pathname === '/settings/integrations' ? (
                  <>
                    <KeyRound className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                    <span className="truncate">Team &amp; Agent Keys</span>
                  </>
                ) : (
                  <>
                    {renderNodeIcon(activeSpace?.icon, 'space', 'h-3.5 w-3.5 shrink-0 text-muted')}
                    <span className="truncate">
                      {activeSpace?.name || session?.workspace.name || 'TeamDesk'}
                    </span>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <div
              ref={topBarCtx?.setRightSlot}
              className={hasTopBarPortal ? 'flex shrink-0 items-center gap-1.5' : 'hidden'}
            />

            {!hasTopBarPortal && (
              <button
                type="button"
                onClick={() => setCommandPaletteOpen(true)}
                className="inline-flex min-h-[36px] sm:min-h-0 shrink-0 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1 text-xs font-medium text-muted transition-colors hover:border-border-ui hover:text-ink"
              >
                <Search className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span className="hidden sm:inline">Tìm kiếm</span>
                <kbd className="font-mono text-[10px]">Ctrl K</kbd>
              </button>
            )}
          </div>
        </header>

        <main className="min-w-0 flex-1 overflow-y-auto">
          <Outlet />
        </main>
      </div>

      {/* Per-node Context Action Menu */}
      {openNodeMenu && (
        <div
          ref={nodeMenuRef}
          role="menu"
          aria-label={`Tùy chọn cho ${openNodeMenu.node.title}`}
          style={{ top: `${openNodeMenu.top}px`, left: `${openNodeMenu.left}px` }}
          className="fixed z-50 w-48 rounded-xl border border-line bg-bg p-1 shadow-xl"
        >
          <button
            type="button"
            role="menuitem"
            disabled={openNodeMenu.node.isLocked}
            title={openNodeMenu.node.isLocked ? 'Trang đã khóa' : undefined}
            onClick={() => {
              const target = openNodeMenu.node;
              const popoverWidth = 320;
              const popoverHeight = 160;
              const left = Math.max(8, Math.min(openNodeMenu.left, window.innerWidth - popoverWidth - 8));
              const top = Math.max(8, Math.min(openNodeMenu.top, window.innerHeight - popoverHeight - 8));
              setOpenNodeMenu(null);
              setRenameTitle(target.title);
              setRenameIcon(target.icon ?? null);
              setRenameIconPickerOpen(false);
              setRenameError(null);
              setRenamingTarget({ node: target, top, left });
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Edit3 className="h-3.5 w-3.5 text-muted" />
            <span>Đổi tên</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={async () => {
              const target = openNodeMenu.node;
              setOpenNodeMenu(null);
              const url = `${window.location.origin}/pages/${target.id}`;
              const ok = await copyTextToClipboard(url);
              pushToast({
                message: ok ? 'Đã sao chép liên kết' : 'Không thể sao chép liên kết',
                variant: ok ? 'success' : 'error'
              });
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink hover:bg-surface-hover"
          >
            <Link2 className="h-3.5 w-3.5 text-muted" />
            <span>Sao chép liên kết</span>
          </button>

          <button
            type="button"
            role="menuitem"
            disabled={openNodeMenu.node.isLocked}
            title={openNodeMenu.node.isLocked ? 'Trang đã khóa' : undefined}
            onClick={() => {
              const target = openNodeMenu.node;
              setOpenNodeMenu(null);
              setMoveTargetSpaceId(target.spaceId || effectiveSpaceId || '');
              setMoveTargetParentId(target.parentPageId || '');
              setMoveError(null);
              setMovingNode(target);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
          >
            <FolderInput className="h-3.5 w-3.5 text-muted" />
            <span>Di chuyển</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const targetId = openNodeMenu.node.id;
              const targetSpaceId = openNodeMenu.node.spaceId || effectiveSpaceId || '';
              setOpenNodeMenu(null);
              duplicatePageMutation.mutate({ pageId: targetId, spaceId: targetSpaceId });
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink hover:bg-surface-hover"
          >
            <Copy className="h-3.5 w-3.5 text-muted" />
            <span>Nhân bản</span>
          </button>

          <div className="my-1 border-t border-line" />

          <button
            type="button"
            role="menuitem"
            disabled={openNodeMenu.node.isLocked}
            title={openNodeMenu.node.isLocked ? 'Trang đã khóa' : undefined}
            onClick={() => {
              const target = openNodeMenu.node;
              setOpenNodeMenu(null);
              deletePageMutation.mutate(target);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-danger hover:bg-danger-soft disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Chuyển vào thùng rác</span>
          </button>
        </div>
      )}

      {/* Create Space Modal */}
      <SpaceFormModal
        open={creatingModal === 'space'}
        mode="create"
        onClose={() => setCreatingModal(null)}
      />

      {/* Create Database Modal */}
      {creatingModal === 'database' && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Tạo bảng công việc mới"
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[var(--color-backdrop)] p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setCreatingModal(null);
              setCreatingDbSpaceId(null);
              setNewName('');
              setModalError(null);
            }
          }}
        >
          <form
            ref={createDbModalRef}
            onSubmit={(e) => {
              e.preventDefault();
              const targetSpaceId = creatingDbSpaceId || effectiveSpaceId;
              if (!newName.trim() || !targetSpaceId) return;
              createDbMutation.mutate({ spaceId: targetSpaceId, name: newName.trim() });
            }}
            className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-xl border border-line bg-bg p-5 shadow-xl"
          >
            <h2 className="text-base font-semibold text-ink">Tạo bảng công việc mới</h2>
            <p className="mt-1 text-xs text-muted">
              Tự động tạo đủ 3 chế độ xem: Kanban Board, Bảng chi tiết và Danh sách.
            </p>
            {modalError && (
              <div
                role="alert"
                className="mt-3 flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{modalError}</span>
              </div>
            )}
            <input
              autoFocus
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Ví dụ: Sprint 02 Tasks..."
              className="mt-4 w-full rounded-lg border border-border-ui/60 bg-bg px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setCreatingModal(null);
                  setCreatingDbSpaceId(null);
                  setNewName('');
                  setModalError(null);
                }}
                className="rounded-lg border border-line px-3.5 py-2 text-sm font-medium text-muted hover:bg-surface-hover"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={!newName.trim() || createDbMutation.isPending}
                className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
              >
                Tạo ngay
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Anchored Inline Rename Popover (Icon + Title) */}
      {renamingTarget && (
        <div
          ref={renamePopoverRef}
          role="dialog"
          aria-modal="false"
          aria-label="Đổi tên trang"
          style={{ top: `${renamingTarget.top}px`, left: `${renamingTarget.left}px` }}
          className="fixed z-50 w-80 max-w-[calc(100vw-1rem)] rounded-xl border border-line bg-bg p-3 shadow-xl"
        >
          <form
            ref={renameModalRef}
            onSubmit={(e) => {
              e.preventDefault();
              if (!renameTitle.trim()) return;
              renamePageMutation.mutate({
                pageId: renamingTarget.node.id,
                spaceId: renamingTarget.node.spaceId || effectiveSpaceId || '',
                title: renameTitle.trim(),
                icon: renameIcon,
                rowVersion: renamingTarget.node.rowVersion
              });
            }}
            className="space-y-3"
          >
            {renameError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-soft px-2.5 py-2 text-xs text-danger"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{renameError}</span>
              </div>
            )}

            <div className="relative flex items-center gap-2">
              <button
                ref={renameIconTriggerRef}
                type="button"
                aria-label="Chọn biểu tượng trang"
                aria-expanded={renameIconPickerOpen}
                onClick={() => setRenameIconPickerOpen((open) => !open)}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-line bg-surface text-base text-ink transition-colors hover:bg-surface-hover"
              >
                {renderNodeIcon(renameIcon, 'page', 'h-4 w-4 shrink-0')}
              </button>
              <input
                autoFocus
                type="text"
                required
                maxLength={200}
                value={renameTitle}
                onChange={(e) => setRenameTitle(e.target.value)}
                placeholder="Nhập tiêu đề trang mới..."
                className="min-w-0 flex-1 rounded-lg border border-border-ui/60 bg-bg px-3 py-1.5 text-sm text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
              />
              <EmojiIconPicker
                open={renameIconPickerOpen}
                value={renameIcon}
                triggerRef={renameIconTriggerRef}
                onSelect={(emoji) => setRenameIcon(emoji)}
                onClose={() => setRenameIconPickerOpen(false)}
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setRenamingTarget(null);
                  setRenameIconPickerOpen(false);
                  setRenameError(null);
                }}
                className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-muted hover:bg-surface-hover"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={!renameTitle.trim() || renamePageMutation.isPending}
                className="rounded-lg bg-accent px-3.5 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
              >
                Lưu tên
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Move / Reparent Page Modal */}
      {movingNode && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Di chuyển trang"
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[var(--color-backdrop)] p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setMovingNode(null);
              setMoveError(null);
            }
          }}
        >
          <form
            ref={moveModalRef}
            onSubmit={(e) => {
              e.preventDefault();
              movePageMutation.mutate({
                pageId: movingNode.id,
                spaceId: moveTargetSpaceId || undefined,
                parentPageId: moveTargetParentId ? moveTargetParentId : null
              });
            }}
            className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-xl border border-line bg-bg p-5 shadow-xl space-y-4"
          >
            <div>
              <h2 className="text-base font-semibold text-ink">Di chuyển &ldquo;{movingNode.title}&rdquo;</h2>
              <p className="mt-0.5 text-xs text-muted">Chọn không gian đích và trang cha mới.</p>
            </div>

            {moveError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{moveError}</span>
              </div>
            )}

            <div>
              <label htmlFor="move-space-select" className="mb-1 block text-xs font-semibold text-ink">
                Không gian đích
              </label>
              <select
                id="move-space-select"
                value={moveTargetSpaceId}
                onChange={(e) => {
                  setMoveTargetSpaceId(e.target.value);
                  setMoveTargetParentId('');
                }}
                className="w-full rounded-lg border border-border-ui/60 bg-bg px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
              >
                {spaces.map((sp) => (
                  <option key={sp.id} value={sp.id}>
                    {sp.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="move-parent-select" className="mb-1 block text-xs font-semibold text-ink">
                Trang cha
              </label>
              <select
                id="move-parent-select"
                value={moveTargetParentId}
                onChange={(e) => setMoveTargetParentId(e.target.value)}
                className="w-full rounded-lg border border-border-ui/60 bg-bg px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
              >
                <option value="">Gốc không gian (Root)</option>
                {moveParentOptions.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setMovingNode(null);
                  setMoveError(null);
                }}
                className="rounded-lg border border-line px-3.5 py-2 text-sm font-medium text-muted hover:bg-surface-hover"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={movePageMutation.isPending}
                className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
              >
                Di chuyển ngay
              </button>
            </div>
          </form>
        </div>
      )}

      <CommandPalette
        spaces={spaces}
        activeSpaceId={effectiveSpaceId}
        canWrite={canWrite}
        onCreatePage={canWrite && quickCreateTargetSpaceId ? handleQuickCreatePage : undefined}
        onOpenTemplates={() => setTemplateGalleryOpen(true)}
        onOpenTrash={() => navigate('/trash')}
        onToggleTheme={toggleTheme}
      />

      <TemplateGalleryModal
        open={templateGalleryOpen}
        defaultSpaceId={effectiveSpaceId}
        onClose={() => setTemplateGalleryOpen(false)}
      />

      <ToastViewport />
    </div>
  );
}
