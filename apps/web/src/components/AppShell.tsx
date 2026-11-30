import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Code2,
  Copy,
  Edit3,
  FileText,
  Folder,
  FolderInput,
  Globe,
  Kanban,
  KeyRound,
  Layers,
  LayoutTemplate,
  Lock,
  LogOut,
  Menu,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Rocket,
  Search,
  Shield,
  Sparkles,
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
  type SpaceDto
} from '../lib/api';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { Badge, getInitials } from './Badge';
import { CommandPalette } from './CommandPalette';
import { TemplateGalleryModal } from './TemplateGalleryModal';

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
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[#2f2d28]/35 p-4"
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
                className="inline-flex items-center gap-1.5 rounded-lg border border-danger/30 bg-danger-soft px-3 py-1.5 text-xs font-semibold text-danger hover:bg-red-100"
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

export function AppShell() {
  const session = useWorkspaceStore((s) => s.session);
  const setSession = useWorkspaceStore((s) => s.setSession);
  const activeSpaceId = useWorkspaceStore((s) => s.activeSpaceId);
  const setActiveSpaceId = useWorkspaceStore((s) => s.setActiveSpaceId);
  const sidePeekPageId = useWorkspaceStore((s) => s.sidePeekPageId);
  const sidebarOpen = useWorkspaceStore((s) => s.sidebarOpen);
  const toggleSidebar = useWorkspaceStore((s) => s.toggleSidebar);
  const mobileDrawerOpen = useWorkspaceStore((s) => s.mobileDrawerOpen);
  const setMobileDrawerOpen = useWorkspaceStore((s) => s.setMobileDrawerOpen);
  const setCommandPaletteOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const wsConnected = useWorkspaceStore((s) => s.wsConnected);
  const resetWorkspaceState = useWorkspaceStore((s) => s.resetWorkspaceState);
  const resetRoomPresence = useWorkspaceStore((s) => s.resetRoomPresence);

  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams();
  const queryClient = useQueryClient();

  const canWrite = session?.role === 'admin' || session?.role === 'member';
  const [expandedPages, setExpandedPages] = useState<Record<string, boolean>>({});
  const [creatingModal, setCreatingModal] = useState<'space' | 'database' | null>(null);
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

  // Rename & Move page modal state
  const [renamingNode, setRenamingNode] = useState<PageNode | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);

  const [movingNode, setMovingNode] = useState<PageNode | null>(null);
  const [moveTargetSpaceId, setMoveTargetSpaceId] = useState<string>('');
  const [moveTargetParentId, setMoveTargetParentId] = useState<string>('');
  const [moveError, setMoveError] = useState<string | null>(null);

  const mobileDrawerRef = useRef<HTMLElement | null>(null);
  const createDbModalRef = useRef<HTMLFormElement | null>(null);
  const renameModalRef = useRef<HTMLFormElement | null>(null);
  const moveModalRef = useRef<HTMLFormElement | null>(null);

  // Connect live WebSocket + subscribe to active page room (full page OR open SidePeek drawer)
  useRealtimeConnection(params.pageId ?? sidePeekPageId ?? null);

  useFocusTrap(mobileDrawerRef, {
    isOpen: mobileDrawerOpen,
    onEscape: () => setMobileDrawerOpen(false),
    ignoreEscapeWhen: () =>
      useWorkspaceStore.getState().commandPaletteOpen ||
      templateGalleryOpen ||
      Boolean(creatingModal || renamingNode || movingNode),
    captureEscape: true
  });

  useFocusTrap(createDbModalRef, {
    isOpen: creatingModal === 'database',
    onEscape: () => {
      setCreatingModal(null);
      setNewName('');
      setModalError(null);
    },
    ignoreEscapeWhen: () => useWorkspaceStore.getState().commandPaletteOpen,
    captureEscape: true
  });

  useFocusTrap(renameModalRef, {
    isOpen: Boolean(renamingNode),
    onEscape: () => {
      setRenamingNode(null);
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
  }, [location.pathname, location.search, setMobileDrawerOpen]);

  // Escape & outside click for node context menu & workspace menu
  useEffect(() => {
    if (!openNodeMenu && !wsMenuOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (e.defaultPrevented || useWorkspaceStore.getState().commandPaletteOpen) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        e.stopPropagation();
        setOpenNodeMenu(null);
        setWsMenuOpen(false);
      }
    }
    function onMouseDown(e: MouseEvent) {
      const target = e.target as Node;
      const targetEl = e.target as Element | null;
      const isNodeMenuTrigger = Boolean(targetEl?.closest?.('[data-node-menu-trigger]'));
      if (openNodeMenu && nodeMenuRef.current && !nodeMenuRef.current.contains(target) && !isNodeMenuTrigger) {
        setOpenNodeMenu(null);
      }
      if (wsMenuOpen && wsMenuRef.current && !wsMenuRef.current.contains(target)) {
        setWsMenuOpen(false);
      }
    }
    window.addEventListener('keydown', onKeyDown, { capture: true });
    window.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
      window.removeEventListener('mousedown', onMouseDown);
    };
  }, [openNodeMenu, wsMenuOpen]);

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

  const spaces = spacesQuery.data?.items ?? [];
  const workspaces = workspacesQuery.data?.items ?? [];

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

  useEffect(() => {
    const pageSpaceId = cachedPageQuery.data?.page.spaceId;
    if (
      params.pageId &&
      pageSpaceId &&
      pageSpaceId !== effectiveSpaceId &&
      spaces.some((sp) => sp.id === pageSpaceId)
    ) {
      setActiveSpaceId(pageSpaceId);
    }
  }, [params.pageId, cachedPageQuery.data?.page.spaceId, effectiveSpaceId, spaces, setActiveSpaceId]);

  const treeQuery = useQuery({
    queryKey: ['space-tree', effectiveSpaceId],
    queryFn: () => api.getSpaceTree(effectiveSpaceId!),
    enabled: Boolean(effectiveSpaceId)
  });

  // Auto-expand ancestors when navigating to /pages/:pageId
  useEffect(() => {
    const currentPageId = params.pageId;
    const flatPages = treeQuery.data?.pages;
    if (!currentPageId || !flatPages || flatPages.length === 0) return;

    const byId = new Map<string, SidebarPageDto>();
    for (const p of flatPages) {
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
  }, [params.pageId, treeQuery.data?.pages]);

  const pageTree = useMemo(() => buildPageTree(treeQuery.data?.pages ?? []), [treeQuery.data?.pages]);
  const databases = treeQuery.data?.databases ?? [];

  const moveTargetTreeQuery = useQuery({
    queryKey: ['space-tree', moveTargetSpaceId],
    queryFn: () => api.getSpaceTree(moveTargetSpaceId),
    enabled: Boolean(movingNode && moveTargetSpaceId && moveTargetSpaceId !== effectiveSpaceId)
  });

  const createPageMutation = useMutation({
    mutationFn: (parentPageId: string | null) =>
      api.createPage({
        spaceId: effectiveSpaceId!,
        parentPageId,
        title: 'Trang mới'
      }),
    onSuccess: (data, parentPageId) => {
      setSidebarError(null);
      if (parentPageId) {
        setExpandedPages((prev) => ({ ...prev, [parentPageId]: true }));
      }
      void queryClient.invalidateQueries({ queryKey: ['space-tree', effectiveSpaceId] });
      navigate(`/pages/${data.page.id}`);
    },
    onError: (err) => {
      setSidebarError(err instanceof ApiClientError ? err.message : 'Tạo trang mới thất bại.');
    }
  });

  const createDbMutation = useMutation({
    mutationFn: (name: string) =>
      api.createDatabase({
        spaceId: effectiveSpaceId!,
        name,
        icon: 'kanban',
        description: ''
      }),
    onSuccess: (data) => {
      setModalError(null);
      setCreatingModal(null);
      setNewName('');
      void queryClient.invalidateQueries({ queryKey: ['space-tree', effectiveSpaceId] });
      void queryClient.invalidateQueries({ queryKey: ['all-databases'] });
      navigate(`/databases/${data.database.id}`);
    },
    onError: (err) => {
      setModalError(err instanceof ApiClientError ? err.message : 'Tạo bảng công việc thất bại.');
    }
  });

  const renamePageMutation = useMutation({
    mutationFn: ({ pageId, title, rowVersion }: { pageId: string; title: string; rowVersion: number }) =>
      api.updatePage(pageId, { title, rowVersion }),
    onSuccess: (_res, vars) => {
      setRenameError(null);
      setRenamingNode(null);
      void queryClient.invalidateQueries({ queryKey: ['space-tree', effectiveSpaceId] });
      void queryClient.invalidateQueries({ queryKey: ['page', vars.pageId] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
    },
    onError: (err, vars) => {
      setRenameError(err instanceof ApiClientError ? err.message : 'Đổi tên trang thất bại.');
      void queryClient.invalidateQueries({ queryKey: ['space-tree', effectiveSpaceId] });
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
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      if (vars.spaceId && vars.spaceId !== effectiveSpaceId) {
        setActiveSpaceId(vars.spaceId);
      }
    },
    onError: (err) => {
      setMoveError(err instanceof ApiClientError ? err.message : 'Di chuyển trang thất bại.');
    }
  });

  const duplicatePageMutation = useMutation({
    mutationFn: (pageId: string) => api.duplicatePage(pageId),
    onSuccess: (res) => {
      setSidebarError(null);
      void queryClient.invalidateQueries({ queryKey: ['space-tree', effectiveSpaceId] });
      navigate(`/pages/${res.page.id}`);
    },
    onError: (err) => {
      setSidebarError(err instanceof ApiClientError ? err.message : 'Nhân bản trang thất bại.');
    }
  });

  const deletePageMutation = useMutation({
    mutationFn: (node: PageNode) => api.deletePage(node.id),
    onSuccess: (_res, node) => {
      setSidebarError(null);
      void queryClient.invalidateQueries({ queryKey: ['space-tree', effectiveSpaceId] });
      void queryClient.invalidateQueries({ queryKey: ['trash'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      const descendants = collectDescendantIds(node);
      if (params.pageId && (params.pageId === node.id || descendants.has(params.pageId))) {
        navigate(effectiveSpaceId ? `/spaces/${effectiveSpaceId}` : '/');
      }
    },
    onError: (err) => {
      setSidebarError(err instanceof ApiClientError ? err.message : 'Không thể chuyển trang vào thùng rác.');
    }
  });

  const switchWorkspaceMutation = useMutation({
    mutationFn: (workspaceId: string) => api.switchWorkspace({ workspaceId }),
    onSuccess: (res) => {
      setSidebarError(null);
      setWsMenuOpen(false);
      resetRoomPresence();
      setActiveSpaceId(null);
      setSession({ user: res.user, workspace: res.workspace, role: res.role });
      queryClient.clear();
      navigate('/', { replace: true });
    },
    onError: (err) => {
      setSidebarError(err instanceof ApiClientError ? err.message : 'Chuyển workspace thất bại.');
    }
  });

  async function handleLogout() {
    try {
      await api.logout();
    } catch {
      // Ignore network errors on logout
    }
    resetWorkspaceState();
    queryClient.clear();
    navigate('/login');
  }

  function openNodeActionMenu(e: React.MouseEvent<HTMLButtonElement>, node: PageNode) {
    e.preventDefault();
    e.stopPropagation();
    if (openNodeMenu?.node.id === node.id) {
      setOpenNodeMenu(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const menuWidth = 192;
    const menuHeight = 168;
    const left = Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8));
    const top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - menuHeight - 8));
    setOpenNodeMenu({ node, top, left });
  }

  function renderPageNodes(nodes: PageNode[], depth = 0) {
    return nodes.map((node) => {
      const hasChildren = node.children.length > 0;
      const isExpanded = Boolean(expandedPages[node.id]);
      const isActive = location.pathname === `/pages/${node.id}`;

      return (
        <div key={node.id}>
          <div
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
                  onClick={() => createPageMutation.mutate(node.id)}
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
          {hasChildren && isExpanded && <div>{renderPageNodes(node.children, depth + 1)}</div>}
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
    const targetPages =
      moveTargetSpaceId === effectiveSpaceId
        ? (treeQuery.data?.pages ?? [])
        : (moveTargetTreeQuery.data?.pages ?? []);
    return targetPages.filter((p) => !moveExcludedIds.has(p.id));
  }, [movingNode, moveTargetSpaceId, effectiveSpaceId, treeQuery.data?.pages, moveTargetTreeQuery.data?.pages, moveExcludedIds]);

  const sidebarContent = (
    <div className="flex h-full flex-col bg-surface border-r border-line">
      {/* Workspace Header */}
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
            {workspaces.length >= 2 && (
              <div ref={wsMenuRef} className="relative">
                <button
                  type="button"
                  aria-haspopup="listbox"
                  aria-expanded={wsMenuOpen}
                  aria-label="Chuyển Workspace"
                  title="Chuyển Workspace"
                  onClick={() => setWsMenuOpen((v) => !v)}
                  className="inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-hover hover:text-ink"
                >
                  <ChevronsUpDown className="h-4 w-4" strokeWidth={1.6} />
                </button>

                {wsMenuOpen && (
                  <div
                    role="listbox"
                    aria-label="Danh sách Workspace"
                    className="absolute right-0 top-9 z-50 w-56 rounded-xl border border-line bg-bg p-1.5 shadow-xl"
                  >
                    {workspaces.map((ws) => (
                      <button
                        key={ws.id}
                        type="button"
                        role="option"
                        aria-selected={ws.isCurrent}
                        disabled={switchWorkspaceMutation.isPending}
                        onClick={() => {
                          if (ws.id === session?.workspace.id) {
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

      {/* Space Switcher */}
      <div className="px-3 pt-4">
        <div className="mb-1.5 flex items-center justify-between px-1">
          <span className="text-xs font-medium text-muted">Không gian (Space)</span>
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
          <p role="alert" className="px-1 py-1 text-xs text-danger">
            Không thể tải danh sách không gian.
          </p>
        ) : (
          <div className="flex flex-wrap gap-1">
            {spaces.map((sp) => (
              <button
                key={sp.id}
                type="button"
                onClick={() => {
                  setActiveSpaceId(sp.id);
                  navigate(`/spaces/${sp.id}`);
                }}
                className={`inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-md px-2.5 sm:px-2 py-1.5 sm:py-1 text-xs font-medium transition-colors ${
                  sp.id === effectiveSpaceId
                    ? 'bg-ink text-bg'
                    : 'bg-bg text-ink border border-line hover:bg-surface-hover'
                }`}
              >
                {renderNodeIcon(sp.icon, 'space', 'h-3 w-3 shrink-0')}
                <span>{sp.name}</span>
                {sp.isPrivate && <Lock aria-hidden="true" className="h-3 w-3 shrink-0 opacity-80" />}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Scrollable Navigation Tree */}
      <nav aria-label="Cây tài liệu và bảng task" className="flex-1 overflow-y-auto px-2 py-4 space-y-6">
        {/* Task Databases */}
        <div>
          <div className="mb-1.5 flex items-center justify-between px-2">
            <span className="text-xs font-medium text-muted">Bảng công việc</span>
            {canWrite && effectiveSpaceId && (
              <button
                type="button"
                onClick={() => {
                  setModalError(null);
                  setCreatingModal('database');
                }}
                aria-label="Tạo bảng Task mới"
                title="Tạo bảng Task mới"
                className="inline-flex h-9 w-9 sm:h-7 sm:w-7 items-center justify-center rounded text-muted transition-colors hover:bg-surface-hover hover:text-ink"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.6} />
              </button>
            )}
          </div>
          {databases.length === 0 ? (
            <p className="px-2 py-1 text-xs text-muted">Chưa có bảng công việc.</p>
          ) : (
            <div className="space-y-0.5">
              {databases.map((db) => {
                const active = location.pathname === `/databases/${db.id}`;
                return (
                  <Link
                    key={db.id}
                    to={`/databases/${db.id}`}
                    className={`flex min-h-[36px] sm:min-h-0 items-center gap-2 rounded-md px-2 py-2 sm:py-1.5 text-sm transition-colors ${
                      active ? 'bg-accent-soft font-medium text-accent' : 'text-ink hover:bg-surface-hover'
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

        {/* Hierarchical Pages */}
        <div>
          <div className="mb-1.5 flex items-center justify-between px-2">
            <span className="text-xs font-medium text-muted">Tài liệu</span>
            {canWrite && effectiveSpaceId && (
              <button
                type="button"
                onClick={() => createPageMutation.mutate(null)}
                aria-label="Tạo trang tài liệu mới"
                title="Tạo trang mới"
                className="inline-flex h-9 w-9 sm:h-7 sm:w-7 items-center justify-center rounded text-muted hover:bg-surface-hover hover:text-ink"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {treeQuery.isLoading ? (
            <div className="space-y-1.5 px-2">
              <div className="h-7 animate-pulse rounded bg-surface-hover" />
              <div className="h-7 animate-pulse rounded bg-surface-hover" />
            </div>
          ) : treeQuery.isError ? (
            <p role="alert" className="px-2 py-1 text-xs text-danger">
              Không thể tải cây tài liệu.
            </p>
          ) : pageTree.length === 0 ? (
            <p className="px-2 py-1 text-xs text-muted">Chưa có trang nào.</p>
          ) : (
            <div className="space-y-0.5">{renderPageNodes(pageTree)}</div>
          )}
        </div>

        {/* Utility Links */}
        <div className="border-t border-line pt-3 space-y-0.5">
          <Link
            to="/trash"
            className={`flex min-h-[40px] md:min-h-0 items-center gap-2 rounded-md px-2 py-2 md:py-1.5 text-sm transition-colors ${
              location.pathname === '/trash' ? 'bg-accent-soft font-medium text-accent' : 'text-muted hover:bg-surface-hover hover:text-ink'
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

      {/* Current User Footer */}
      {session && (
        <div className="flex items-center justify-between gap-2 border-t border-line px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#e8e7e3] text-xs font-semibold text-ink">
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

  return (
    <div className="flex h-full w-full overflow-hidden bg-bg text-ink">
      {/* Desktop Collapsible Sidebar */}
      {sidebarOpen && <aside className="hidden h-full w-64 shrink-0 md:block">{sidebarContent}</aside>}

      {/* Mobile Drawer */}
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
          <div className="fixed inset-0 bg-[#2f2d28]/35" aria-hidden="true" onClick={() => setMobileDrawerOpen(false)} />
          <aside ref={mobileDrawerRef} className="relative z-50 h-full w-72 max-w-[85vw]">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Compact Top Bar for Mobile / Collapsed Sidebar */}
        <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-line bg-bg px-3 md:px-4">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              aria-label="Mở menu điều hướng"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-hover md:hidden"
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
            <span className="truncate text-sm font-medium text-muted">
              {treeQuery.data?.space?.name || session?.workspace.name || 'TeamDesk'}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            className="inline-flex min-h-[36px] sm:min-h-0 shrink-0 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-muted transition-colors hover:border-border-ui hover:text-ink"
          >
            <Search className="h-3.5 w-3.5" strokeWidth={1.6} />
            <span className="hidden sm:inline">Tìm kiếm</span>
            <kbd className="font-mono text-[10px]">Ctrl K</kbd>
          </button>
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
              setOpenNodeMenu(null);
              setRenameTitle(target.title);
              setRenameError(null);
              setRenamingNode(target);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Edit3 className="h-3.5 w-3.5 text-muted" />
            <span>Đổi tên</span>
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
              setOpenNodeMenu(null);
              duplicatePageMutation.mutate(targetId);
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
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[#2f2d28]/35 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setCreatingModal(null);
              setNewName('');
              setModalError(null);
            }
          }}
        >
          <form
            ref={createDbModalRef}
            onSubmit={(e) => {
              e.preventDefault();
              if (!newName.trim()) return;
              createDbMutation.mutate(newName.trim());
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
              className="mt-4 w-full rounded-lg border border-border-ui/60 px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setCreatingModal(null);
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

      {/* Rename Page Modal */}
      {renamingNode && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Đổi tên trang"
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[#2f2d28]/35 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setRenamingNode(null);
              setRenameError(null);
            }
          }}
        >
          <form
            ref={renameModalRef}
            onSubmit={(e) => {
              e.preventDefault();
              if (!renameTitle.trim()) return;
              renamePageMutation.mutate({
                pageId: renamingNode.id,
                title: renameTitle.trim(),
                rowVersion: renamingNode.rowVersion
              });
            }}
            className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-xl border border-line bg-bg p-5 shadow-xl space-y-4"
          >
            <h2 className="text-base font-semibold text-ink">Đổi tên trang</h2>
            {renameError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{renameError}</span>
              </div>
            )}
            <input
              autoFocus
              type="text"
              required
              value={renameTitle}
              onChange={(e) => setRenameTitle(e.target.value)}
              placeholder="Nhập tiêu đề trang mới..."
              className="w-full rounded-lg border border-border-ui/60 bg-bg px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setRenamingNode(null);
                  setRenameError(null);
                }}
                className="rounded-lg border border-line px-3.5 py-2 text-sm font-medium text-muted hover:bg-surface-hover"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={!renameTitle.trim() || renamePageMutation.isPending}
                className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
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
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[#2f2d28]/35 p-4"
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

      <CommandPalette />

      <TemplateGalleryModal
        open={templateGalleryOpen}
        defaultSpaceId={effectiveSpaceId}
        onClose={() => setTemplateGalleryOpen(false)}
      />
    </div>
  );
}
