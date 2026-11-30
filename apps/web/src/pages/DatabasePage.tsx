import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Calendar,
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  Edit3,
  Filter,
  Kanban,
  LayoutTemplate,
  List,
  Lock,
  MessageSquare,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
  Table2,
  Trash2,
  X
} from 'lucide-react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  compareFractionalKeys,
  extractDateOnlyInput,
  formatDateOnlyVi,
  generateKeyBetween,
  isSafeLinkUrl,
  normalizeDateOnlyToIso,
  type CustomPropertyValue,
  type CustomValuesMap,
  type DatabasePropertyType,
  type DatabaseViewFilter,
  type DatabaseViewSort,
  type DatabaseViewType
} from '@teamdesk/shared';
import { renderNodeIcon } from '../components/AppShell';
import { Badge, getInitials } from '../components/Badge';
import { KanbanBoard, type KanbanMovePayload } from '../components/KanbanBoard';
import { SidePeekDrawer, extractCustomValuesMap } from '../components/SidePeekDrawer';
import { TemplateGalleryModal } from '../components/TemplateGalleryModal';
import { TimelineView } from '../components/TimelineView';
import { useFocusTrap } from '../hooks/useFocusTrap';
import {
  ApiClientError,
  api,
  type DatabaseItemSummaryDto,
  type DatabasePayloadDto,
  type DatabasePropertyDto,
  type DatabaseViewDto,
  type SelectOptionDto
} from '../lib/api';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

const PAGE_SIZE = 50;

const FALLBACK_STATUSES: SelectOptionDto[] = [
  { key: 'backlog', label: 'Backlog', color: 'slate' },
  { key: 'todo', label: 'Todo', color: 'blue' },
  { key: 'in_progress', label: 'In Progress', color: 'amber' },
  { key: 'review', label: 'In Review', color: 'purple' },
  { key: 'done', label: 'Done', color: 'emerald' }
];

const FALLBACK_PRIORITIES: SelectOptionDto[] = [
  { key: 'low', label: 'Low', color: 'slate' },
  { key: 'medium', label: 'Medium', color: 'blue' },
  { key: 'high', label: 'High', color: 'amber' },
  { key: 'urgent', label: 'Urgent', color: 'rose' }
];

const PROPERTY_TYPE_LABELS: Record<DatabasePropertyType, string> = {
  text: 'Văn bản',
  number: 'Số',
  select: 'Chọn một',
  multi_select: 'Chọn nhiều',
  date: 'Ngày',
  checkbox: 'Checkbox',
  url: 'URL',
  person: 'Thành viên',
  status: 'Trạng thái'
};

const DB_ICON_CHOICES = ['kanban', 'folder', 'check-square', 'rocket', 'layers', 'code', 'book-open'] as const;

const OPTION_COLOR_CHOICES: Array<{ value: SelectOptionDto['color']; label: string }> = [
  { value: 'slate', label: 'Xám' },
  { value: 'blue', label: 'Xanh dương' },
  { value: 'amber', label: 'Vàng cam' },
  { value: 'purple', label: 'Tím' },
  { value: 'emerald', label: 'Xanh lá' },
  { value: 'rose', label: 'Đỏ hồng' }
];

function getDefaultSortDir(sortKey: string): 'asc' | 'desc' {
  if (sortKey === 'updatedAt' || sortKey === 'priority') return 'desc';
  return 'asc';
}

function slugifyPropertyKey(name: string): string {
  const ascii = name
    .replace(/[đĐ]/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!ascii) return 'custom_field';
  return /^[a-z]/.test(ascii) ? ascii.slice(0, 64) : `prop_${ascii}`.slice(0, 64);
}

function makeUniqueOptionKey(label: string, usedKeys: Set<string>): string {
  const baseKey = slugifyPropertyKey(label).slice(0, 40);
  let candidate = baseKey;
  let suffix = 2;
  while (usedKeys.has(candidate)) {
    const suffixStr = `_${suffix}`;
    candidate = `${baseKey.slice(0, Math.max(1, 40 - suffixStr.length))}${suffixStr}`;
    suffix += 1;
  }
  usedKeys.add(candidate);
  return candidate;
}

function parseOptionsInput(raw: string): SelectOptionDto[] {
  const colors: SelectOptionDto['color'][] = ['blue', 'emerald', 'amber', 'purple', 'rose', 'slate'];
  const usedKeys = new Set<string>();
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((label, idx) => ({
      key: makeUniqueOptionKey(label, usedKeys),
      label: label.slice(0, 60),
      color: colors[idx % colors.length]!
    }));
}

function TableCustomInputCell({
  item,
  prop,
  initialStr,
  rowDisabled,
  onCommit,
  onValidationError
}: {
  item: DatabaseItemSummaryDto;
  prop: DatabasePropertyDto;
  initialStr: string;
  rowDisabled: boolean;
  onCommit: (nextVal: CustomPropertyValue) => Promise<unknown> | void;
  onValidationError: (msg: string) => void;
}) {
  const [draft, setDraft] = useState(initialStr);
  const [isFocused, setIsFocused] = useState(false);
  const isFocusedRef = useRef(false);
  const isDirtyRef = useRef(false);
  const latestInitialRef = useRef(initialStr);
  latestInitialRef.current = initialStr;
  const lastSyncedInitialRef = useRef(initialStr);
  const pendingCommitStrRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (initialStr !== lastSyncedInitialRef.current) {
      lastSyncedInitialRef.current = initialStr;
      pendingCommitStrRef.current = null;
    }
    if (!isFocused && !isDirtyRef.current && pendingCommitStrRef.current === null) {
      setDraft(initialStr);
    }
  }, [initialStr, isFocused]);

  return (
    <input
      type={prop.type === 'number' ? 'number' : prop.type === 'url' ? 'url' : 'text'}
      aria-label={`${prop.name} cho ${item.title}`}
      disabled={rowDisabled}
      value={draft}
      onFocus={() => {
        isFocusedRef.current = true;
        setIsFocused(true);
      }}
      onChange={(e) => {
        isDirtyRef.current = true;
        pendingCommitStrRef.current = null;
        setDraft(e.target.value);
      }}
      onBlur={() => {
        isFocusedRef.current = false;
        setIsFocused(false);
        const raw = draft.trim();
        const isEquivalentNumeric =
          prop.type === 'number' &&
          raw !== '' &&
          initialStr !== '' &&
          Number.isFinite(Number(raw)) &&
          Number.isFinite(Number(initialStr)) &&
          Number(raw) === Number(initialStr);
        if (raw === initialStr || isEquivalentNumeric) {
          isDirtyRef.current = false;
          pendingCommitStrRef.current = null;
          setDraft(initialStr);
          return;
        }
        let nextVal: CustomPropertyValue;
        if (prop.type === 'number') {
          if (!raw) {
            nextVal = null;
          } else {
            const num = Number(raw);
            if (!Number.isFinite(num)) {
              onValidationError(`Giá trị "${prop.name}" phải là số hợp lệ.`);
              return;
            }
            nextVal = num;
          }
        } else {
          nextVal = raw || null;
        }
        const canonicalStr =
          nextVal === null ? '' : typeof nextVal === 'number' ? String(nextVal) : raw;
        isDirtyRef.current = false;
        pendingCommitStrRef.current = raw;
        setDraft(raw);
        Promise.resolve(onCommit(nextVal)).then(
          () => {
            if (
              pendingCommitStrRef.current === raw &&
              latestInitialRef.current === canonicalStr
            ) {
              pendingCommitStrRef.current = null;
              if (mountedRef.current && !isFocusedRef.current && !isDirtyRef.current) {
                setDraft(latestInitialRef.current);
              }
            }
          },
          () => {
            pendingCommitStrRef.current = null;
            if (mountedRef.current && !isFocusedRef.current && !isDirtyRef.current) {
              setDraft(latestInitialRef.current);
            }
          }
        );
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          (e.target as HTMLInputElement).blur();
        }
      }}
      className="w-28 rounded border border-line bg-bg px-2 py-1 text-xs text-ink disabled:opacity-50"
    />
  );
}

export function DatabasePage() {
  const { databaseId } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();

  const session = useWorkspaceStore((s) => s.session);
  const activeSpaceId = useWorkspaceStore((s) => s.activeSpaceId);
  const setActiveSpaceId = useWorkspaceStore((s) => s.setActiveSpaceId);
  const canWrite = session?.role === 'admin' || session?.role === 'member';

  const [activeView, setActiveView] = useState<DatabaseViewType>('board');
  const [searchText, setSearchText] = useState('');
  const [debouncedSearchText, setDebouncedSearchText] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [assigneeFilter, setAssigneeFilter] = useState('');
  const [sortBy, setSortBy] = useState('position');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [offset, setOffset] = useState(0);
  const [currentCursor, setCurrentCursor] = useState<string | undefined>(undefined);
  const [cursorStack, setCursorStack] = useState<string[]>([]);

  const [boardError, setBoardError] = useState<string | null>(null);
  const [pendingItemIds, setPendingItemIds] = useState<Set<string>>(() => new Set());
  const [editingTitleItemId, setEditingTitleItemId] = useState<string | null>(null);
  const [editingTitleDraft, setEditingTitleDraft] = useState('');
  const [showTemplateGallery, setShowTemplateGallery] = useState(false);

  // Create Task modal state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createModalError, setCreateModalError] = useState<string | null>(null);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskStatus, setNewTaskStatus] = useState('todo');
  const [newTaskPriority, setNewTaskPriority] = useState('medium');
  const [newTaskAssignee, setNewTaskAssignee] = useState('');
  const [newTaskStartDate, setNewTaskStartDate] = useState('');
  const [newTaskDueDate, setNewTaskDueDate] = useState('');
  const [newTaskMarkdown, setNewTaskMarkdown] = useState('');

  // Create View modal state & delete confirmation
  const [showCreateViewModal, setShowCreateViewModal] = useState(false);
  const [viewModalError, setViewModalError] = useState<string | null>(null);
  const [newViewName, setNewViewName] = useState('');
  const [newViewType, setNewViewType] = useState<DatabaseViewType>('table');
  const [confirmDeleteView, setConfirmDeleteView] = useState<DatabaseViewDto | null>(null);

  // Properties CRUD modal state & options editor
  const [showPropsModal, setShowPropsModal] = useState(false);
  const [propsModalError, setPropsModalError] = useState<string | null>(null);
  const [newPropName, setNewPropName] = useState('');
  const [newPropKey, setNewPropKey] = useState('');
  const [newPropType, setNewPropType] = useState<DatabasePropertyType>('text');
  const [newPropOptionsText, setNewPropOptionsText] = useState('');
  const [propRenameDrafts, setPropRenameDrafts] = useState<Record<string, string>>({});
  const [editingOptionsPropId, setEditingOptionsPropId] = useState<string | null>(null);
  const [optionDrafts, setOptionDrafts] = useState<SelectOptionDto[]>([]);
  const [newOptionLabel, setNewOptionLabel] = useState('');
  const [newOptionColor, setNewOptionColor] = useState<SelectOptionDto['color']>('blue');
  const [confirmDeleteProp, setConfirmDeleteProp] = useState<DatabasePropertyDto | null>(null);

  // Database Settings modal state
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [settingsModalError, setSettingsModalError] = useState<string | null>(null);
  const [dbNameDraft, setDbNameDraft] = useState('');
  const [dbIconDraft, setDbIconDraft] = useState('kanban');
  const [dbDescDraft, setDbDescDraft] = useState('');
  const [confirmDeleteDb, setConfirmDeleteDb] = useState(false);

  const createModalRef = useRef<HTMLFormElement | null>(null);
  const createViewModalRef = useRef<HTMLFormElement | null>(null);
  const propsModalRef = useRef<HTMLDivElement | null>(null);
  const settingsModalRef = useRef<HTMLFormElement | null>(null);
  const confirmDeleteViewRef = useRef<HTMLDivElement | null>(null);
  const confirmDeletePropRef = useRef<HTMLDivElement | null>(null);

  useFocusTrap(createModalRef, {
    isOpen: showCreateModal,
    onEscape: () => setShowCreateModal(false),
    ignoreEscapeWhen: () => useWorkspaceStore.getState().commandPaletteOpen,
    captureEscape: true
  });

  useFocusTrap(createViewModalRef, {
    isOpen: showCreateViewModal,
    onEscape: () => setShowCreateViewModal(false),
    ignoreEscapeWhen: () => useWorkspaceStore.getState().commandPaletteOpen,
    captureEscape: true
  });

  useFocusTrap(propsModalRef, {
    isOpen: showPropsModal,
    onEscape: () => {
      setShowPropsModal(false);
      setEditingOptionsPropId(null);
    },
    ignoreEscapeWhen: () =>
      Boolean(confirmDeleteProp) || useWorkspaceStore.getState().commandPaletteOpen,
    captureEscape: true
  });

  useFocusTrap(settingsModalRef, {
    isOpen: showSettingsModal,
    onEscape: () => {
      setShowSettingsModal(false);
      setConfirmDeleteDb(false);
    },
    ignoreEscapeWhen: () => useWorkspaceStore.getState().commandPaletteOpen,
    captureEscape: true
  });

  useFocusTrap(confirmDeleteViewRef, {
    isOpen: Boolean(confirmDeleteView),
    onEscape: () => setConfirmDeleteView(null),
    ignoreEscapeWhen: () => useWorkspaceStore.getState().commandPaletteOpen,
    captureEscape: true
  });

  useFocusTrap(confirmDeletePropRef, {
    isOpen: Boolean(confirmDeleteProp),
    onEscape: () => setConfirmDeleteProp(null),
    ignoreEscapeWhen: () => useWorkspaceStore.getState().commandPaletteOpen,
    captureEscape: true
  });

  useEffect(() => {
    if (searchText === debouncedSearchText) return;
    const timer = window.setTimeout(() => {
      setDebouncedSearchText(searchText);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchText, debouncedSearchText]);

  const selectedItemId = searchParams.get('item');
  const viewIdParam = searchParams.get('view');
  const [pendingView, setPendingView] = useState<{
    dbId: string | undefined;
    viewId: string;
  } | null>(null);
  const lastAppliedViewRef = useRef<{ dbId: string | undefined; viewId: string | null }>({
    dbId: undefined,
    viewId: null
  });

  const resetPagination = useCallback(() => {
    setOffset(0);
    setCurrentCursor(undefined);
    setCursorStack([]);
  }, []);

  const applyViewState = useCallback(
    (view: DatabaseViewDto) => {
      setActiveView(view.type);
      setSearchText('');
      setDebouncedSearchText('');
      const filters = view.filtersJson ?? [];
      const stFilter = filters.find((f) => f.propertyKey === 'status')?.value;
      const prFilter = filters.find((f) => f.propertyKey === 'priority')?.value;
      const asFilter = filters.find((f) => f.propertyKey === 'assignee')?.value;
      setStatusFilter(typeof stFilter === 'string' ? stFilter : '');
      setPriorityFilter(typeof prFilter === 'string' ? prFilter : '');
      setAssigneeFilter(typeof asFilter === 'string' ? asFilter : '');
      const firstSort = view.sortsJson?.[0];
      const allowedSortKeys = new Set(['position', 'title', 'startDate', 'dueDate', 'updatedAt', 'priority']);
      const rawSortKey = firstSort?.propertyKey === 'start_date'
        ? 'startDate'
        : firstSort?.propertyKey === 'due_date'
          ? 'dueDate'
          : firstSort?.propertyKey;
      const nextSortBy = rawSortKey && allowedSortKeys.has(rawSortKey) ? rawSortKey : 'position';
      setSortBy(nextSortBy);
      setSortDir(firstSort?.direction ?? getDefaultSortDir(nextSortBy));
      resetPagination();
    },
    [resetPagination]
  );

  const queryString = useMemo(() => {
    const p = new URLSearchParams();
    if (statusFilter) p.set('status', statusFilter);
    if (priorityFilter) p.set('priority', priorityFilter);
    if (assigneeFilter) p.set('assigneeId', assigneeFilter);
    if (debouncedSearchText.trim()) p.set('q', debouncedSearchText.trim());
    if (sortBy !== 'position') {
      p.set('sortBy', sortBy);
      p.set('sortDir', sortDir);
    }
    if (offset > 0 || currentCursor) {
      p.set('limit', String(PAGE_SIZE));
      if (currentCursor) p.set('cursor', currentCursor);
      else p.set('offset', String(offset));
    }
    return p.toString();
  }, [statusFilter, priorityFilter, assigneeFilter, debouncedSearchText, sortBy, sortDir, offset, currentCursor]);

  const activeQueryKey = useMemo(
    () => ['database', databaseId, queryString] as const,
    [databaseId, queryString]
  );

  const dbQuery = useQuery({
    queryKey: activeQueryKey,
    placeholderData: keepPreviousData,
    queryFn: () =>
      api.getDatabase(databaseId!, {
        status: statusFilter || undefined,
        priority: priorityFilter || undefined,
        assigneeId: assigneeFilter || undefined,
        q: debouncedSearchText.trim() || undefined,
        sortBy: sortBy !== 'position' ? sortBy : undefined,
        sortDir: sortBy !== 'position' ? sortDir : undefined,
        limit: offset > 0 || currentCursor ? PAGE_SIZE : undefined,
        offset: offset > 0 && !currentCursor ? offset : undefined,
        cursor: currentCursor
      }),
    enabled: Boolean(databaseId)
  });

  // Sync sidebar active space when opening a database directly or across spaces
  useEffect(() => {
    const dbSpaceId = dbQuery.data?.database.spaceId;
    if (dbSpaceId && dbSpaceId !== activeSpaceId) {
      setActiveSpaceId(dbSpaceId);
    }
  }, [dbQuery.data?.database.spaceId, activeSpaceId, setActiveSpaceId]);

  const membersQuery = useQuery({
    queryKey: ['members'],
    queryFn: () => api.listMembers()
  });

  const views = dbQuery.data?.views ?? [];
  const activePendingViewId =
    pendingView && pendingView.dbId === databaseId ? pendingView.viewId : null;
  const selectedViewObj: DatabaseViewDto | null =
    views.length === 0
      ? null
      : (activePendingViewId
          ? views.find((v) => v.id === activePendingViewId)
          : undefined) ??
        (viewIdParam ? views.find((v) => v.id === viewIdParam) : undefined) ??
        views[0] ??
        null;

  useEffect(() => {
    if (!selectedViewObj) return;
    if (pendingView) {
      if (
        pendingView.dbId !== databaseId ||
        !views.some((v) => v.id === pendingView.viewId)
      ) {
        setPendingView(null);
        return;
      }
      if (viewIdParam === pendingView.viewId) {
        setPendingView(null);
      } else if (lastAppliedViewRef.current.dbId === databaseId) {
        return;
      }
    }
    if (
      lastAppliedViewRef.current.dbId !== databaseId ||
      lastAppliedViewRef.current.viewId !== selectedViewObj.id
    ) {
      lastAppliedViewRef.current = { dbId: databaseId, viewId: selectedViewObj.id };
      applyViewState(selectedViewObj);
    }
  }, [databaseId, viewIdParam, selectedViewObj, pendingView, views, applyViewState]);

  // Reset pagination and pending view when database changes
  useEffect(() => {
    setPendingView((prev) => (prev && prev.dbId !== databaseId ? null : prev));
    resetPagination();
  }, [databaseId, resetPagination]);

  const properties = dbQuery.data?.properties ?? [];
  const customProps = useMemo(() => properties.filter((p) => !p.isSystem), [properties]);

  const statusOptions = useMemo(() => {
    const prop = properties.find((p) => p.key === 'status');
    return prop?.configJson.options?.length ? prop.configJson.options : FALLBACK_STATUSES;
  }, [properties]);

  const priorityOptions = useMemo(() => {
    const prop = properties.find((p) => p.key === 'priority');
    return prop?.configJson.options?.length ? prop.configJson.options : FALLBACK_PRIORITIES;
  }, [properties]);

  const statusMap = useMemo(() => new Map(statusOptions.map((o) => [o.key, o])), [statusOptions]);
  const priorityMap = useMemo(() => new Map(priorityOptions.map((o) => [o.key, o])), [priorityOptions]);

  const createItemMutation = useMutation({
    mutationFn: (payload: {
      title: string;
      statusKey: string;
      priorityKey?: string;
      assigneeId?: string | null;
      startDate?: string | null;
      dueDate?: string | null;
      markdown?: string;
    }) =>
      api.createDatabaseItem(databaseId!, {
        ...payload,
        priorityKey: payload.priorityKey ?? 'medium'
      }),
    onSuccess: () => {
      setBoardError(null);
      setCreateModalError(null);
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
    },
    onError: (err) => {
      const msg = err instanceof ApiClientError ? err.message : 'Tạo task thất bại.';
      setBoardError(msg);
      setCreateModalError(msg);
    }
  });

  const moveItemMutation = useMutation({
    mutationFn: (payload: KanbanMovePayload) =>
      api.moveDatabaseItem(payload.itemId, {
        statusKey: payload.statusKey,
        beforeItemId: payload.beforeItemId,
        afterItemId: payload.afterItemId
      }),
    onMutate: async (payload) => {
      setBoardError(null);
      await queryClient.cancelQueries({ queryKey: activeQueryKey });
      const prev = queryClient.getQueryData<DatabasePayloadDto>(activeQueryKey);
      if (prev) {
        const beforeItem = payload.beforeItemId
          ? prev.items.find((i) => i.id === payload.beforeItemId)
          : undefined;
        const afterItem = payload.afterItemId
          ? prev.items.find((i) => i.id === payload.afterItemId)
          : undefined;
        let lowerPos: string | null = beforeItem?.position ?? null;
        const upperPos: string | null = afterItem?.position ?? null;
        if (!beforeItem && !afterItem) {
          const colItems = prev.items
            .filter((i) => i.statusKey === payload.statusKey && i.id !== payload.itemId)
            .sort((a, b) => compareFractionalKeys(a.position, b.position));
          lowerPos = colItems.length > 0 ? colItems[colItems.length - 1]!.position : null;
        }
        let nextPos: string | undefined;
        try {
          nextPos = generateKeyBetween(lowerPos, upperPos);
        } catch {
          nextPos = undefined;
        }
        const updatedItems = prev.items.map((it) =>
          it.id === payload.itemId
            ? { ...it, statusKey: payload.statusKey, ...(nextPos ? { position: nextPos } : {}) }
            : it
        );
        if (sortBy === 'position') {
          updatedItems.sort((a, b) => compareFractionalKeys(a.position, b.position));
        }
        queryClient.setQueryData<DatabasePayloadDto>(activeQueryKey, {
          ...prev,
          items: updatedItems
        });
      }
      return { prev, queryKey: activeQueryKey };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) {
        queryClient.setQueryData(ctx.queryKey, ctx.prev);
      }
      setBoardError(err instanceof ApiClientError ? err.message : 'Không thể di chuyển thẻ Kanban.');
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
    }
  });

  const inlinePatchMutation = useMutation({
    mutationFn: (payload: {
      itemId: string;
      rowVersion: number;
      title?: string;
      statusKey?: string;
      priorityKey?: string;
      assigneeId?: string | null;
      startDate?: string | null;
      dueDate?: string | null;
      customValues?: CustomValuesMap;
    }) => {
      const { itemId, ...body } = payload;
      return api.updateDatabaseItem(databaseId!, itemId, body);
    },
    onMutate: (vars) => {
      setBoardError(null);
      setPendingItemIds((prev) => {
        const next = new Set(prev);
        next.add(vars.itemId);
        return next;
      });
    },
    onSuccess: (res, vars) => {
      queryClient.setQueryData<DatabasePayloadDto>(activeQueryKey, (old) => {
        if (!old) return old;
        return {
          ...old,
          items: old.items.map((it) => (it.id === vars.itemId ? { ...it, ...res.item } : it))
        };
      });
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
      void queryClient.invalidateQueries({ queryKey: ['database-item', databaseId, vars.itemId] });
      if (vars.title !== undefined) {
        void queryClient.invalidateQueries({ queryKey: ['search'] });
      }
    },
    onError: (err) => {
      setBoardError(err instanceof ApiClientError ? err.message : 'Cập nhật task thất bại.');
    },
    onSettled: (_data, _err, vars) => {
      setPendingItemIds((prev) => {
        const next = new Set(prev);
        next.delete(vars.itemId);
        return next;
      });
    }
  });

  const createViewMutation = useMutation({
    mutationFn: (payload: { name: string; type: DatabaseViewType }) =>
      api.createView(databaseId!, {
        name: payload.name,
        type: payload.type,
        filtersJson: [],
        sortsJson: [],
        visiblePropertyKeys: ['status', 'priority', 'assignee', 'due_date']
      }),
    onSuccess: (res) => {
      setViewModalError(null);
      setNewViewName('');
      setShowCreateViewModal(false);
      setPendingView({ dbId: databaseId, viewId: res.view.id });
      lastAppliedViewRef.current = { dbId: databaseId, viewId: res.view.id };
      applyViewState(res.view);
      queryClient.setQueriesData<DatabasePayloadDto>(
        { queryKey: ['database', databaseId] },
        (old) =>
          old && !old.views.some((v) => v.id === res.view.id)
            ? { ...old, views: [...old.views, res.view] }
            : old
      );
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.set('view', res.view.id);
        return next;
      });
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
    },
    onError: (err) => {
      setViewModalError(err instanceof ApiClientError ? err.message : 'Tạo chế độ xem thất bại.');
    }
  });

  const updateViewMutation = useMutation({
    mutationFn: (view: DatabaseViewDto) => {
      const filtersJson: DatabaseViewFilter[] = [];
      if (statusFilter) filtersJson.push({ propertyKey: 'status', operator: 'eq', value: statusFilter });
      if (priorityFilter) filtersJson.push({ propertyKey: 'priority', operator: 'eq', value: priorityFilter });
      if (assigneeFilter) filtersJson.push({ propertyKey: 'assignee', operator: 'eq', value: assigneeFilter });
      const sortsJson: DatabaseViewSort[] =
        sortBy !== 'position' ? [{ propertyKey: sortBy, direction: sortDir }] : [];
      return api.updateView(databaseId!, view.id, {
        type: activeView,
        filtersJson,
        sortsJson
      });
    },
    onSuccess: () => {
      setBoardError(null);
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
    },
    onError: (err) => {
      setBoardError(err instanceof ApiClientError ? err.message : 'Lưu chế độ xem thất bại.');
    }
  });

  const deleteViewMutation = useMutation({
    mutationFn: (viewId: string) => api.deleteView(databaseId!, viewId),
    onSuccess: (_res, deletedViewId) => {
      setBoardError(null);
      setConfirmDeleteView(null);
      const hadUrlViewParam = searchParams.get('view') === deletedViewId;
      const wasPendingDeleted = activePendingViewId === deletedViewId;
      const hasNewerPendingSwitch = Boolean(
        activePendingViewId &&
          activePendingViewId !== deletedViewId &&
          views.some((v) => v.id === activePendingViewId)
      );
      const wasSelectedImplicitOrExplicit =
        !hasNewerPendingSwitch && (hadUrlViewParam || selectedViewObj?.id === deletedViewId);
      if (lastAppliedViewRef.current.viewId === deletedViewId) {
        lastAppliedViewRef.current = { dbId: databaseId, viewId: null };
      }
      queryClient.setQueriesData<DatabasePayloadDto>(
        { queryKey: ['database', databaseId] },
        (old) => (old ? { ...old, views: old.views.filter((v) => v.id !== deletedViewId) } : old)
      );
      if (hasNewerPendingSwitch) {
        if (hadUrlViewParam && activePendingViewId) {
          setSearchParams((prev) => {
            const next = new URLSearchParams(prev);
            next.set('view', activePendingViewId);
            return next;
          });
        }
      } else if (wasSelectedImplicitOrExplicit) {
        const remaining = views.find((v) => v.id !== deletedViewId);
        if (hadUrlViewParam || wasPendingDeleted) {
          setSearchParams((prev) => {
            const next = new URLSearchParams(prev);
            if (remaining) {
              next.set('view', remaining.id);
            } else {
              next.delete('view');
            }
            return next;
          });
          setPendingView(remaining ? { dbId: databaseId, viewId: remaining.id } : null);
        } else {
          setPendingView((prev) => (prev?.viewId === deletedViewId ? null : prev));
        }
        if (remaining) {
          lastAppliedViewRef.current = { dbId: databaseId, viewId: remaining.id };
          applyViewState(remaining);
        }
      } else {
        setPendingView((prev) => (prev?.viewId === deletedViewId ? null : prev));
      }
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
    },
    onError: (err) => {
      setBoardError(err instanceof ApiClientError ? err.message : 'Xóa chế độ xem thất bại.');
    }
  });

  const createPropertyMutation = useMutation({
    mutationFn: () => {
      const trimmedName = newPropName.trim();
      const key = newPropKey.trim() || slugifyPropertyKey(trimmedName);
      const needsOptions = newPropType === 'select' || newPropType === 'multi_select' || newPropType === 'status';
      const options = needsOptions ? parseOptionsInput(newPropOptionsText) : undefined;
      return api.createProperty(databaseId!, {
        name: trimmedName,
        key,
        type: newPropType,
        configJson: options && options.length > 0 ? { options } : {}
      });
    },
    onSuccess: () => {
      setPropsModalError(null);
      setNewPropName('');
      setNewPropKey('');
      setNewPropOptionsText('');
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
    },
    onError: (err) => {
      setPropsModalError(err instanceof ApiClientError ? err.message : 'Tạo thuộc tính thất bại.');
    }
  });

  const updatePropertyMutation = useMutation({
    mutationFn: ({
      propertyId,
      name,
      configJson
    }: {
      propertyId: string;
      name?: string;
      configJson?: { options?: SelectOptionDto[] };
    }) =>
      api.updateProperty(databaseId!, propertyId, {
        ...(name !== undefined ? { name } : {}),
        ...(configJson !== undefined ? { configJson } : {})
      }),
    onSuccess: (_res, vars) => {
      setPropsModalError(null);
      if (vars.configJson && editingOptionsPropId === vars.propertyId) {
        setEditingOptionsPropId(null);
      }
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
    },
    onError: (err) => {
      if (err instanceof ApiClientError && err.errorCode === 'OPTION_IN_USE') {
        setPropsModalError(
          'Không thể xóa tùy chọn đang được sử dụng bởi một hoặc nhiều công việc. Hãy chuyển các công việc đó sang giá trị khác trước khi xóa.'
        );
        return;
      }
      setPropsModalError(err instanceof ApiClientError ? err.message : 'Cập nhật thuộc tính thất bại.');
    }
  });

  const deletePropertyMutation = useMutation({
    mutationFn: (propertyId: string) => api.deleteProperty(databaseId!, propertyId),
    onSuccess: (_res, deletedPropId) => {
      setPropsModalError(null);
      setConfirmDeleteProp(null);
      if (editingOptionsPropId === deletedPropId) {
        setEditingOptionsPropId(null);
      }
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
    },
    onError: (err) => {
      setConfirmDeleteProp(null);
      setPropsModalError(err instanceof ApiClientError ? err.message : 'Xóa thuộc tính thất bại.');
    }
  });

  const updateDatabaseMutation = useMutation({
    mutationFn: () =>
      api.updateDatabase(databaseId!, {
        name: dbNameDraft.trim(),
        icon: dbIconDraft.trim() || 'kanban',
        description: dbDescDraft.trim()
      }),
    onSuccess: (res) => {
      setSettingsModalError(null);
      setShowSettingsModal(false);
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
      void queryClient.invalidateQueries({ queryKey: ['space-tree', res.database.spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['all-databases'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
    },
    onError: (err) => {
      setSettingsModalError(err instanceof ApiClientError ? err.message : 'Cập nhật bảng thất bại.');
    }
  });

  const deleteDatabaseMutation = useMutation({
    mutationFn: () => api.deleteDatabase(databaseId!),
    onSuccess: () => {
      const spaceId = dbQuery.data?.database.spaceId;
      setShowSettingsModal(false);
      setConfirmDeleteDb(false);
      void queryClient.invalidateQueries({ queryKey: ['space-tree'] });
      void queryClient.invalidateQueries({ queryKey: ['all-databases'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      navigate(spaceId ? `/spaces/${spaceId}` : '/', { replace: true });
    },
    onError: (err) => {
      setSettingsModalError(err instanceof ApiClientError ? err.message : 'Xóa bảng công việc thất bại.');
    }
  });

  const openSidePeek = useCallback(
    (itemId: string) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.set('item', itemId);
        return next;
      });
    },
    [setSearchParams]
  );

  const closeSidePeek = useCallback(() => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('item');
      return next;
    });
  }, [setSearchParams]);

  function handleSelectView(view: DatabaseViewDto) {
    setPendingView({ dbId: databaseId, viewId: view.id });
    lastAppliedViewRef.current = { dbId: databaseId, viewId: view.id };
    applyViewState(view);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('view', view.id);
      return next;
    });
  }

  async function handleModalCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    const startIso = normalizeDateOnlyToIso(newTaskStartDate);
    const dueIso = normalizeDateOnlyToIso(newTaskDueDate);
    if (startIso && dueIso && Date.parse(startIso) > Date.parse(dueIso)) {
      setCreateModalError('Ngày bắt đầu không thể sau hạn hoàn thành.');
      return;
    }
    try {
      await createItemMutation.mutateAsync({
        title: newTaskTitle.trim(),
        statusKey: newTaskStatus,
        priorityKey: newTaskPriority,
        assigneeId: newTaskAssignee || null,
        ...(startIso ? { startDate: startIso } : {}),
        ...(dueIso ? { dueDate: dueIso } : {}),
        markdown: newTaskMarkdown.trim() || undefined
      });
      setNewTaskTitle('');
      setNewTaskStartDate('');
      setNewTaskDueDate('');
      setNewTaskMarkdown('');
      setCreateModalError(null);
      setShowCreateModal(false);
    } catch {
      // Error banner already updated in mutation onError
    }
  }

  function commitInlineTitle(item: DatabaseItemSummaryDto) {
    const trimmed = editingTitleDraft.trim();
    setEditingTitleItemId(null);
    if (!trimmed || trimmed === item.title) return;
    inlinePatchMutation.mutate({
      itemId: item.id,
      rowVersion: item.rowVersion,
      title: trimmed
    });
  }

  function commitTableCustomValue(
    item: DatabaseItemSummaryDto,
    prop: DatabasePropertyDto,
    nextVal: CustomPropertyValue
  ) {
    return inlinePatchMutation.mutateAsync({
      itemId: item.id,
      rowVersion: item.rowVersion,
      customValues: {
        [prop.key]: nextVal
      }
    });
  }

  const hasFilters = Boolean(statusFilter || priorityFilter || assigneeFilter || searchText.trim());
  const items = dbQuery.data?.items ?? [];
  const members = membersQuery.data?.items ?? [];
  const memberMap = useMemo(() => new Map(members.map((m) => [m.userId, m])), [members]);
  const totalItems = dbQuery.data?.total ?? items.length;
  const hasPagination =
    Boolean(dbQuery.data?.hasMore) ||
    Boolean(dbQuery.data?.nextCursor) ||
    offset > 0 ||
    cursorStack.length > 0 ||
    totalItems > items.length;

  if (dbQuery.isLoading) {
    return (
      <div className="px-6 py-8 space-y-5">
        <div className="h-9 w-64 animate-pulse rounded-lg bg-surface" />
        <div className="flex gap-4 overflow-hidden">
          <div className="h-96 w-72 shrink-0 animate-pulse rounded-xl bg-surface" />
          <div className="h-96 w-72 shrink-0 animate-pulse rounded-xl bg-surface" />
          <div className="h-96 w-72 shrink-0 animate-pulse rounded-xl bg-surface" />
        </div>
      </div>
    );
  }

  if (dbQuery.isError || !dbQuery.data) {
    return (
      <div className="mx-auto max-w-lg px-6 py-16 text-center">
        <h1 className="text-lg font-semibold text-ink">Không tải được bảng công việc</h1>
        <p className="mt-1 text-sm text-muted">Bảng có thể không tồn tại hoặc bạn không thuộc workspace này.</p>
      </div>
    );
  }

  const { database } = dbQuery.data;

  const hasTimelineView = views.some((v) => v.type === 'timeline');
  const isViewerTimelinePreview = !hasTimelineView && activeView === 'timeline';

  const viewTabs =
    views.length > 0
      ? views.map((v) => ({
          key: v.id,
          label: v.name,
          type: v.type,
          active: !isViewerTimelinePreview && selectedViewObj?.id === v.id,
          onClick: () => handleSelectView(v)
        }))
      : [
          {
            key: 'board',
            label: 'Kanban Board',
            type: 'board' as DatabaseViewType,
            active: activeView === 'board',
            onClick: () => setActiveView('board')
          },
          {
            key: 'table',
            label: 'Bảng chi tiết',
            type: 'table' as DatabaseViewType,
            active: activeView === 'table',
            onClick: () => setActiveView('table')
          },
          {
            key: 'list',
            label: 'Danh sách',
            type: 'list' as DatabaseViewType,
            active: activeView === 'list',
            onClick: () => setActiveView('list')
          },
          {
            key: 'timeline',
            label: 'Timeline',
            type: 'timeline' as DatabaseViewType,
            active: activeView === 'timeline',
            onClick: () => setActiveView('timeline')
          }
        ];

  return (
    <div className="flex min-h-full flex-col px-4 py-6 sm:px-8">
      {/* Header */}
      <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-surface text-ink">
              {renderNodeIcon(database.icon, 'database', 'h-4 w-4 shrink-0')}
            </span>
            <h1 className="truncate text-2xl font-semibold tracking-tight text-ink">{database.name}</h1>
          </div>
          {database.description && <p className="mt-1.5 text-sm text-muted">{database.description}</p>}
        </div>

        {canWrite && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowTemplateGallery(true)}
              className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-lg border border-line bg-bg px-3 py-2 text-xs font-medium text-ink transition-colors hover:bg-surface-hover"
            >
              <LayoutTemplate className="h-3.5 w-3.5 text-muted" strokeWidth={1.6} />
              <span>Dùng mẫu</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setPropsModalError(null);
                setEditingOptionsPropId(null);
                const drafts: Record<string, string> = {};
                for (const p of customProps) drafts[p.key] = p.name;
                setPropRenameDrafts(drafts);
                setShowPropsModal(true);
              }}
              className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-lg border border-line bg-bg px-3 py-2 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.6} />
              <span>Thuộc tính</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setSettingsModalError(null);
                setConfirmDeleteDb(false);
                setDbNameDraft(database.name);
                setDbIconDraft(database.icon);
                setDbDescDraft(database.description ?? '');
                setShowSettingsModal(true);
              }}
              className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-lg border border-line bg-bg px-3 py-2 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <Settings className="h-3.5 w-3.5" strokeWidth={1.6} />
              <span>Cài đặt</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setCreateModalError(null);
                setNewTaskStartDate('');
                setNewTaskDueDate('');
                setShowCreateModal(true);
              }}
              className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-accent-hover"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Tạo Task mới</span>
            </button>
          </div>
        )}
      </div>

      {/* View Switcher + Filter Bar */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-line pb-2">
        <div className="flex flex-wrap items-center gap-2">
          <div role="tablist" aria-label="Chế độ xem bảng công việc" className="inline-flex flex-wrap items-center gap-1">
            {viewTabs.map((tab) => {
              const Icon =
                tab.type === 'board'
                  ? Kanban
                  : tab.type === 'table'
                    ? Table2
                    : tab.type === 'timeline'
                      ? CalendarRange
                      : List;
              return (
                <button
                  key={tab.key}
                  role="tab"
                  type="button"
                  aria-selected={tab.active}
                  onClick={tab.onClick}
                  className={`inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition-colors ${
                    tab.active
                      ? 'border-ink text-ink'
                      : 'border-transparent text-muted hover:bg-surface hover:text-ink rounded-t-md'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" strokeWidth={1.6} />
                  <span>{tab.label}</span>
                </button>
              );
            })}
            {isViewerTimelinePreview && (
              <span className="inline-flex items-center gap-1.5 border-b-2 border-ink px-3 py-2 text-xs font-medium text-ink">
                <CalendarRange className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span>Timeline (Xem trước)</span>
              </span>
            )}
          </div>

          {views.length > 0 && !hasTimelineView && !isViewerTimelinePreview && (
            <button
              type="button"
              disabled={canWrite && createViewMutation.isPending}
              onClick={() => {
                if (canWrite) {
                  createViewMutation.mutate({ name: 'Timeline', type: 'timeline' });
                } else {
                  setActiveView('timeline');
                }
              }}
              className="inline-flex min-h-[32px] sm:min-h-0 items-center gap-1 rounded-md border border-dashed border-border-ui/70 bg-surface px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:border-accent hover:bg-accent-soft hover:text-accent disabled:opacity-50"
            >
              <CalendarRange className="h-3.5 w-3.5" strokeWidth={1.6} />
              <span>+ Timeline</span>
            </button>
          )}

          {canWrite && (
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setViewModalError(null);
                  setShowCreateViewModal(true);
                }}
                className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1 rounded-md border border-line px-2.5 sm:px-2 py-1.5 sm:py-1 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink"
              >
                <Plus className="h-3 w-3" strokeWidth={1.6} />
                <span>Tạo view</span>
              </button>
              {selectedViewObj && (
                <>
                  <button
                    type="button"
                    disabled={updateViewMutation.isPending}
                    onClick={() => updateViewMutation.mutate(selectedViewObj)}
                    className="inline-flex min-h-[36px] sm:min-h-0 items-center rounded-md border border-line px-2.5 sm:px-2 py-1.5 sm:py-1 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink disabled:opacity-40"
                  >
                    Lưu view
                  </button>
                  <button
                    type="button"
                    disabled={views.length <= 1 || deleteViewMutation.isPending}
                    onClick={() => setConfirmDeleteView(selectedViewObj)}
                    className="inline-flex min-h-[36px] sm:min-h-0 items-center rounded-md border border-line px-2.5 sm:px-2 py-1.5 sm:py-1 text-xs font-medium text-muted transition-colors hover:border-danger/40 hover:text-danger disabled:opacity-40"
                  >
                    Xóa view
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative max-w-full">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
            <input
              type="text"
              aria-label="Lọc task theo từ khóa"
              value={searchText}
              onChange={(e) => {
                resetPagination();
                setSearchText(e.target.value);
              }}
              placeholder="Lọc nhanh..."
              className="min-h-[36px] sm:min-h-0 w-40 max-w-full rounded-lg border border-line bg-bg py-1.5 pl-8 pr-2.5 text-xs text-ink placeholder:text-muted focus:border-accent focus:outline-none sm:w-48"
            />
          </div>

          <select
            aria-label="Lọc theo trạng thái"
            value={statusFilter}
            onChange={(e) => {
              resetPagination();
              setStatusFilter(e.target.value);
            }}
            className="min-h-[36px] sm:min-h-0 max-w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
          >
            <option value="">Tất cả trạng thái</option>
            {statusOptions.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Lọc theo độ ưu tiên"
            value={priorityFilter}
            onChange={(e) => {
              resetPagination();
              setPriorityFilter(e.target.value);
            }}
            className="min-h-[36px] sm:min-h-0 max-w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
          >
            <option value="">Tất cả ưu tiên</option>
            {priorityOptions.map((p) => (
              <option key={p.key} value={p.key}>
                {p.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Lọc theo người phụ trách"
            value={assigneeFilter}
            onChange={(e) => {
              resetPagination();
              setAssigneeFilter(e.target.value);
            }}
            className="min-h-[36px] sm:min-h-0 max-w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
          >
            <option value="">Tất cả thành viên</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.displayName}
              </option>
            ))}
          </select>

          <select
            aria-label="Sắp xếp"
            value={sortBy}
            onChange={(e) => {
              const nextSort = e.target.value;
              resetPagination();
              setSortBy(nextSort);
              setSortDir(getDefaultSortDir(nextSort));
            }}
            className="min-h-[36px] sm:min-h-0 max-w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
          >
            <option value="position">Thứ tự cột</option>
            <option value="updatedAt">Cập nhật gần nhất</option>
            <option value="priority">Độ ưu tiên</option>
            <option value="title">Tiêu đề A-Z</option>
            <option value="dueDate">Hạn hoàn thành</option>
          </select>

          {sortBy !== 'position' && (
            <button
              type="button"
              aria-label="Đảo chiều sắp xếp"
              title={sortDir === 'desc' ? 'Đang giảm dần — nhấn để tăng dần' : 'Đang tăng dần — nhấn để giảm dần'}
              onClick={() => {
                resetPagination();
                setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
              }}
              className="inline-flex h-9 w-9 sm:h-7 sm:w-7 items-center justify-center rounded-lg border border-line bg-bg text-muted hover:bg-surface-hover hover:text-ink"
            >
              {sortDir === 'desc' ? <ArrowDown className="h-3.5 w-3.5" /> : <ArrowUp className="h-3.5 w-3.5" />}
            </button>
          )}

          {activeView === 'board' && sortBy !== 'position' && (
            <button
              type="button"
              onClick={() => {
                resetPagination();
                setSortBy('position');
                setSortDir('asc');
              }}
              className="rounded-lg border border-accent/40 bg-accent-soft px-2.5 py-1.5 text-xs font-semibold text-accent hover:bg-accent hover:text-white"
            >
              Về thứ tự cột
            </button>
          )}

          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                resetPagination();
                setSearchText('');
                setDebouncedSearchText('');
                setStatusFilter('');
                setPriorityFilter('');
                setAssigneeFilter('');
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-line px-2 py-1.5 text-xs font-medium text-muted hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
              <span>Xóa lọc</span>
            </button>
          )}
        </div>
      </div>

      {boardError && (
        <div role="alert" className="mb-4 flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-2 text-xs text-danger">
          <span className="flex items-center gap-2 font-medium">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {boardError}
          </span>
          <button type="button" onClick={() => setBoardError(null)} aria-label="Đóng thông báo lỗi">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Active View Renderer */}
      <div className="min-h-0 flex-1">
        {activeView === 'board' && (
          <KanbanBoard
            items={items}
            statusOptions={statusOptions}
            priorityOptions={priorityOptions}
            canWrite={canWrite}
            dndDisabled={sortBy !== 'position'}
            sortHint={
              sortBy !== 'position'
                ? 'Kéo thả Kanban tạm khóa khi sắp xếp theo tiêu chí khác. Chọn "Về thứ tự cột" để bật lại.'
                : undefined
            }
            onSelectItem={openSidePeek}
            onQuickCreate={async (title, statusKey) => {
              await createItemMutation.mutateAsync({ title, statusKey, priorityKey: 'medium' });
            }}
            onMoveItem={(payload) => moveItemMutation.mutate(payload)}
          />
        )}

        {activeView === 'timeline' && (
          <TimelineView
            items={items}
            statusOptions={statusOptions}
            priorityOptions={priorityOptions}
            canWrite={canWrite}
            onSelectItem={openSidePeek}
            onScheduleItem={
              canWrite
                ? (item, startDate, dueDate) =>
                    inlinePatchMutation.mutateAsync({
                      itemId: item.id,
                      rowVersion: item.rowVersion,
                      startDate,
                      dueDate
                    })
                : undefined
            }
          />
        )}

        {activeView === 'table' && (
          <div className="overflow-x-auto rounded-xl border border-line bg-bg">
            <table className="w-full min-w-[780px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-line bg-surface text-xs font-medium text-muted">
                  <th className="px-4 py-3">Tên công việc</th>
                  <th className="px-4 py-3">Trạng thái</th>
                  <th className="px-4 py-3">Độ ưu tiên</th>
                  <th className="px-4 py-3">Người phụ trách</th>
                  <th className="px-4 py-3">Ngày bắt đầu</th>
                  <th className="px-4 py-3">Hạn hoàn thành</th>
                  {customProps.map((prop) => (
                    <th key={prop.id} className="px-4 py-3">
                      {prop.name}
                    </th>
                  ))}
                  <th className="px-4 py-3 text-right">Thảo luận</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={7 + customProps.length} className="px-4 py-10 text-center text-sm text-muted">
                      <Filter className="mx-auto mb-2 h-5 w-5 opacity-50" />
                      Không có task nào phù hợp bộ lọc hiện tại.
                    </td>
                  </tr>
                ) : (
                  items.map((item) => {
                    const st = statusMap.get(item.statusKey);
                    const pr = priorityMap.get(item.priorityKey);
                    const isRowPending = pendingItemIds.has(item.id);
                    const rowDisabled = item.isLocked || isRowPending;
                    const customMap = extractCustomValuesMap(item.customValues, properties);

                    return (
                      <tr key={item.id} className="hover:bg-surface/80">
                        <td className="px-4 py-3">
                          {editingTitleItemId === item.id ? (
                            <input
                              autoFocus
                              type="text"
                              aria-label={`Nhập tiêu đề cho ${item.title}`}
                              value={editingTitleDraft}
                              onChange={(e) => setEditingTitleDraft(e.target.value)}
                              onBlur={() => commitInlineTitle(item)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  commitInlineTitle(item);
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  setEditingTitleItemId(null);
                                }
                              }}
                              className="w-full rounded border border-accent bg-bg px-2 py-1 text-sm font-medium text-ink focus:outline-none"
                            />
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openSidePeek(item.id)}
                                onDoubleClick={() => {
                                  if (canWrite && !rowDisabled) {
                                    setEditingTitleItemId(item.id);
                                    setEditingTitleDraft(item.title);
                                  }
                                }}
                                className="flex items-center gap-2 text-left font-medium text-ink hover:text-accent"
                              >
                                <span>{item.title}</span>
                                {item.isLocked && <Lock className="h-3.5 w-3.5 text-warning" />}
                              </button>
                              {canWrite && !rowDisabled && (
                                <button
                                  type="button"
                                  aria-label={`Sửa tiêu đề cho ${item.title}`}
                                  onClick={() => {
                                    setEditingTitleItemId(item.id);
                                    setEditingTitleDraft(item.title);
                                  }}
                                  className="inline-flex h-9 w-9 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded text-muted hover:bg-surface-hover hover:text-ink"
                                >
                                  <Edit3 className="h-3 w-3" />
                                </button>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="px-4 py-3">
                          {canWrite && !item.isLocked ? (
                            <select
                              aria-label={`Đổi trạng thái cho ${item.title}`}
                              disabled={rowDisabled}
                              value={item.statusKey}
                              onChange={(e) =>
                                inlinePatchMutation.mutate({
                                  itemId: item.id,
                                  rowVersion: item.rowVersion,
                                  statusKey: e.target.value
                                })
                              }
                              className="rounded border border-line bg-bg px-2 py-1 text-xs text-ink disabled:opacity-50"
                            >
                              {statusOptions.map((opt) => (
                                <option key={opt.key} value={opt.key}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <Badge color={st?.color ?? 'slate'}>{st?.label ?? item.statusKey}</Badge>
                          )}
                        </td>

                        <td className="px-4 py-3">
                          {canWrite && !item.isLocked ? (
                            <select
                              aria-label={`Đổi ưu tiên cho ${item.title}`}
                              disabled={rowDisabled}
                              value={item.priorityKey}
                              onChange={(e) =>
                                inlinePatchMutation.mutate({
                                  itemId: item.id,
                                  rowVersion: item.rowVersion,
                                  priorityKey: e.target.value
                                })
                              }
                              className="rounded border border-line bg-bg px-2 py-1 text-xs text-ink disabled:opacity-50"
                            >
                              {priorityOptions.map((opt) => (
                                <option key={opt.key} value={opt.key}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <Badge color={pr?.color ?? 'slate'}>{pr?.label ?? item.priorityKey}</Badge>
                          )}
                        </td>

                        <td className="px-4 py-3 text-xs text-ink">
                          {canWrite && !item.isLocked ? (
                            <select
                              aria-label={`Đổi người phụ trách cho ${item.title}`}
                              disabled={rowDisabled}
                              value={item.assigneeId ?? ''}
                              onChange={(e) =>
                                inlinePatchMutation.mutate({
                                  itemId: item.id,
                                  rowVersion: item.rowVersion,
                                  assigneeId: e.target.value ? e.target.value : null
                                })
                              }
                              className="rounded border border-line bg-bg px-2 py-1 text-xs text-ink disabled:opacity-50"
                            >
                              <option value="">Chưa gán</option>
                              {members.map((m) => (
                                <option key={m.userId} value={m.userId}>
                                  {m.displayName}
                                </option>
                              ))}
                            </select>
                          ) : item.assignee ? (
                            <span className="inline-flex items-center gap-1.5">
                              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[10px] font-semibold text-accent">
                                {getInitials(item.assignee.displayName)}
                              </span>
                              <span>{item.assignee.displayName}</span>
                            </span>
                          ) : (
                            <span className="text-muted">—</span>
                          )}
                        </td>

                        <td className="px-4 py-3 text-xs text-muted tabular-nums">
                          {canWrite && !item.isLocked ? (
                            <input
                              type="date"
                              aria-label={`Đổi ngày bắt đầu cho ${item.title}`}
                              disabled={rowDisabled}
                              value={extractDateOnlyInput(item.startDate)}
                              onChange={(e) => {
                                const nextStart = normalizeDateOnlyToIso(e.target.value);
                                if (nextStart && item.dueDate && Date.parse(nextStart) > Date.parse(item.dueDate)) {
                                  setBoardError('Ngày bắt đầu không thể sau hạn hoàn thành.');
                                  return;
                                }
                                setBoardError(null);
                                inlinePatchMutation.mutate({
                                  itemId: item.id,
                                  rowVersion: item.rowVersion,
                                  startDate: nextStart
                                });
                              }}
                              className="rounded border border-line bg-bg px-2 py-1 text-xs text-ink disabled:opacity-50"
                            />
                          ) : item.startDate ? (
                            formatDateOnlyVi(item.startDate)
                          ) : (
                            '—'
                          )}
                        </td>

                        <td className="px-4 py-3 text-xs text-muted tabular-nums">
                          {canWrite && !item.isLocked ? (
                            <input
                              type="date"
                              aria-label={`Đổi hạn hoàn thành cho ${item.title}`}
                              disabled={rowDisabled}
                              value={extractDateOnlyInput(item.dueDate)}
                              onChange={(e) => {
                                const nextDue = normalizeDateOnlyToIso(e.target.value);
                                if (nextDue && item.startDate && Date.parse(item.startDate) > Date.parse(nextDue)) {
                                  setBoardError('Hạn hoàn thành phải từ ngày bắt đầu trở đi.');
                                  return;
                                }
                                setBoardError(null);
                                inlinePatchMutation.mutate({
                                  itemId: item.id,
                                  rowVersion: item.rowVersion,
                                  dueDate: nextDue
                                });
                              }}
                              className="rounded border border-line bg-bg px-2 py-1 text-xs text-ink disabled:opacity-50"
                            />
                          ) : item.dueDate ? (
                            formatDateOnlyVi(item.dueDate)
                          ) : (
                            '—'
                          )}
                        </td>

                        {customProps.map((prop) => {
                          const val = customMap[prop.key];
                          if (!canWrite || item.isLocked) {
                            if (prop.type === 'checkbox') {
                              return (
                                <td key={prop.id} className="px-4 py-3 text-xs text-muted">
                                  {val ? 'Có' : 'Không'}
                                </td>
                              );
                            }
                            if (prop.type === 'person') {
                              const person = typeof val === 'string' ? memberMap.get(val) : undefined;
                              return (
                                <td key={prop.id} className="px-4 py-3 text-xs text-ink">
                                  {person ? (
                                    <span className="inline-flex items-center gap-1.5">
                                      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[10px] font-semibold text-accent">
                                        {getInitials(person.displayName)}
                                      </span>
                                      <span>{person.displayName}</span>
                                    </span>
                                  ) : (
                                    <span className="text-muted">—</span>
                                  )}
                                </td>
                              );
                            }
                            if (prop.type === 'select' || prop.type === 'status') {
                              const opts = prop.configJson.options ?? [];
                              const matched = typeof val === 'string' ? opts.find((o) => o.key === val) : undefined;
                              return (
                                <td key={prop.id} className="px-4 py-3 text-xs">
                                  {matched ? (
                                    <Badge color={matched.color}>{matched.label}</Badge>
                                  ) : typeof val === 'string' && val ? (
                                    <Badge color="slate">{val}</Badge>
                                  ) : (
                                    <span className="text-muted">—</span>
                                  )}
                                </td>
                              );
                            }
                            if (prop.type === 'multi_select') {
                              const opts = prop.configJson.options ?? [];
                              const selectedKeys = Array.isArray(val) ? val : [];
                              return (
                                <td key={prop.id} className="px-4 py-3 text-xs">
                                  {selectedKeys.length === 0 ? (
                                    <span className="text-muted">—</span>
                                  ) : (
                                    <div className="flex flex-wrap gap-1">
                                      {selectedKeys.map((k) => {
                                        const opt = opts.find((o) => o.key === k);
                                        return (
                                          <Badge key={k} color={opt?.color ?? 'slate'}>
                                            {opt?.label ?? k}
                                          </Badge>
                                        );
                                      })}
                                    </div>
                                  )}
                                </td>
                              );
                            }
                            if (prop.type === 'date') {
                              const formatted = typeof val === 'string' ? formatDateOnlyVi(val) : '';
                              return (
                                <td key={prop.id} className="px-4 py-3 text-xs text-muted">
                                  {formatted || '—'}
                                </td>
                              );
                            }
                            if (prop.type === 'url' && typeof val === 'string' && val && isSafeLinkUrl(val)) {
                              return (
                                <td key={prop.id} className="px-4 py-3 text-xs">
                                  <a
                                    href={val}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-accent underline hover:opacity-80"
                                  >
                                    {val}
                                  </a>
                                </td>
                              );
                            }
                            const display =
                              val !== null && val !== undefined && val !== '' ? String(val) : '—';
                            return (
                              <td key={prop.id} className="px-4 py-3 text-xs text-muted">
                                {display}
                              </td>
                            );
                          }

                          if (prop.type === 'checkbox') {
                            return (
                              <td key={prop.id} className="px-4 py-3">
                                <input
                                  type="checkbox"
                                  aria-label={`${prop.name} cho ${item.title}`}
                                  disabled={rowDisabled}
                                  checked={Boolean(val)}
                                  onChange={(e) => commitTableCustomValue(item, prop, e.target.checked)}
                                  className="h-4 w-4 accent-accent"
                                />
                              </td>
                            );
                          }

                          if (prop.type === 'select' || prop.type === 'status') {
                            const opts = prop.configJson.options ?? [];
                            return (
                              <td key={prop.id} className="px-4 py-3">
                                <select
                                  aria-label={`${prop.name} cho ${item.title}`}
                                  disabled={rowDisabled}
                                  value={typeof val === 'string' ? val : ''}
                                  onChange={(e) => commitTableCustomValue(item, prop, e.target.value || null)}
                                  className="rounded border border-line bg-bg px-2 py-1 text-xs text-ink disabled:opacity-50"
                                >
                                  <option value="">—</option>
                                  {opts.map((opt) => (
                                    <option key={opt.key} value={opt.key}>
                                      {opt.label}
                                    </option>
                                  ))}
                                </select>
                              </td>
                            );
                          }

                          if (prop.type === 'multi_select') {
                            const opts = prop.configJson.options ?? [];
                            const selected = Array.isArray(val) ? val : [];
                            return (
                              <td key={prop.id} className="px-4 py-3">
                                <div className="flex flex-wrap gap-1">
                                  {opts.map((opt) => {
                                    const active = selected.includes(opt.key);
                                    return (
                                      <button
                                        key={opt.key}
                                        type="button"
                                        disabled={rowDisabled}
                                        aria-pressed={active}
                                        onClick={() => {
                                          const next = active
                                            ? selected.filter((k) => k !== opt.key)
                                            : [...selected, opt.key];
                                          commitTableCustomValue(item, prop, next);
                                        }}
                                        className={`rounded-full border px-2 py-0.5 text-[11px] ${
                                          active
                                            ? 'border-accent bg-accent-soft text-accent'
                                            : 'border-line bg-bg text-muted'
                                        }`}
                                      >
                                        {opt.label}
                                      </button>
                                    );
                                  })}
                                </div>
                              </td>
                            );
                          }

                          if (prop.type === 'person') {
                            return (
                              <td key={prop.id} className="px-4 py-3">
                                <select
                                  aria-label={`${prop.name} cho ${item.title}`}
                                  disabled={rowDisabled}
                                  value={typeof val === 'string' ? val : ''}
                                  onChange={(e) => commitTableCustomValue(item, prop, e.target.value || null)}
                                  className="rounded border border-line bg-bg px-2 py-1 text-xs text-ink disabled:opacity-50"
                                >
                                  <option value="">—</option>
                                  {members.map((m) => (
                                    <option key={m.userId} value={m.userId}>
                                      {m.displayName}
                                    </option>
                                  ))}
                                </select>
                              </td>
                            );
                          }

                          if (prop.type === 'date') {
                            return (
                              <td key={prop.id} className="px-4 py-3">
                                <input
                                  type="date"
                                  aria-label={`${prop.name} cho ${item.title}`}
                                  disabled={rowDisabled}
                                  value={typeof val === 'string' ? extractDateOnlyInput(val) : ''}
                                  onChange={(e) =>
                                    commitTableCustomValue(
                                      item,
                                      prop,
                                      normalizeDateOnlyToIso(e.target.value)
                                    )
                                  }
                                  className="rounded border border-line bg-bg px-2 py-1 text-xs text-ink disabled:opacity-50"
                                />
                              </td>
                            );
                          }

                          const initialStr = val === null || val === undefined ? '' : String(val);
                          return (
                            <td key={prop.id} className="px-4 py-3">
                              <TableCustomInputCell
                                key={`${item.id}-${prop.key}`}
                                item={item}
                                prop={prop}
                                initialStr={initialStr}
                                rowDisabled={rowDisabled}
                                onCommit={(nextVal) => commitTableCustomValue(item, prop, nextVal)}
                                onValidationError={(msg) => setBoardError(msg)}
                              />
                            </td>
                          );
                        })}

                        <td className="px-4 py-3 text-right text-xs text-muted">
                          <span className="inline-flex items-center gap-1">
                            <MessageSquare className="h-3.5 w-3.5" />
                            {item.openCommentCount}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {activeView === 'list' && (
          <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-bg">
            {items.length === 0 ? (
              <div className="px-4 py-10 text-center text-sm text-muted">Chưa có task nào.</div>
            ) : (
              items.map((item) => {
                const st = statusMap.get(item.statusKey);
                const pr = priorityMap.get(item.priorityKey);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => openSidePeek(item.id)}
                    className="flex w-full flex-wrap items-center justify-between gap-3 px-4 py-3 text-left hover:bg-surface"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Badge color={st?.color ?? 'slate'}>{st?.label ?? item.statusKey}</Badge>
                      <span className="truncate text-sm font-medium text-ink">{item.title}</span>
                      {item.isLocked && <Lock className="h-3.5 w-3.5 shrink-0 text-warning" />}
                    </div>
                    <div className="flex items-center gap-3 text-xs text-muted tabular-nums">
                      <Badge color={pr?.color ?? 'slate'}>{pr?.label ?? item.priorityKey}</Badge>
                      {(item.startDate || item.dueDate) && (
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="h-3.5 w-3.5" strokeWidth={1.6} />
                          {item.startDate && item.dueDate
                            ? `${formatDateOnlyVi(item.startDate)} → ${formatDateOnlyVi(item.dueDate)}`
                            : formatDateOnlyVi(item.dueDate || item.startDate)}
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1" title="Bình luận đang mở">
                        <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.6} />
                        {item.openCommentCount}
                      </span>
                      {item.assignee && (
                        <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[10px] font-semibold text-accent">
                          {getInitials(item.assignee.displayName)}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        )}

        {/* Pagination Bar */}
        {hasPagination && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3 text-xs text-muted">
            <span>
              Hiển thị {items.length} / {totalItems} task
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={dbQuery.isPlaceholderData || (offset === 0 && cursorStack.length === 0)}
                onClick={() => {
                  if (cursorStack.length > 0) {
                    const prevStack = [...cursorStack];
                    const prevCursor = prevStack.pop();
                    setCursorStack(prevStack);
                    setCurrentCursor(prevCursor || undefined);
                  } else {
                    setOffset((o) => Math.max(0, o - (dbQuery.data?.limit ?? PAGE_SIZE)));
                  }
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-line bg-bg px-2.5 py-1.5 font-medium text-ink hover:bg-surface-hover disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>Trang trước</span>
              </button>
              <button
                type="button"
                disabled={dbQuery.isPlaceholderData || (!dbQuery.data?.hasMore && !dbQuery.data?.nextCursor)}
                onClick={() => {
                  if (dbQuery.data?.nextCursor) {
                    setCursorStack((s) => [...s, currentCursor ?? '']);
                    setCurrentCursor(dbQuery.data.nextCursor);
                  } else {
                    setOffset((o) => o + (dbQuery.data?.limit ?? PAGE_SIZE));
                  }
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-line bg-bg px-2.5 py-1.5 font-medium text-ink hover:bg-surface-hover disabled:opacity-40"
              >
                <span>Trang sau</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Create Task Modal */}
      {showCreateModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Tạo Task mới"
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[#2f2d28]/35 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowCreateModal(false);
          }}
        >
          <form
            ref={createModalRef}
            onSubmit={handleModalCreate}
            className="max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto rounded-xl border border-line bg-bg p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-ink">Tạo Task mới</h2>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                aria-label="Đóng"
                className="inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-md hover:bg-surface-hover"
              >
                <X className="h-4 w-4 text-muted" />
              </button>
            </div>

            {createModalError && (
              <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
                {createModalError}
              </div>
            )}

            <div>
              <label htmlFor="create-task-title" className="mb-1 block text-xs font-semibold text-ink">
                Tiêu đề Task
              </label>
              <input
                id="create-task-title"
                autoFocus
                required
                type="text"
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                placeholder="Ví dụ: Hoàn thiện API đồng bộ WebSocket..."
                className="w-full rounded-lg border border-border-ui/60 px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="create-task-status" className="mb-1 block text-xs font-semibold text-ink">
                  Trạng thái
                </label>
                <select
                  id="create-task-status"
                  value={newTaskStatus}
                  onChange={(e) => setNewTaskStatus(e.target.value)}
                  className="w-full rounded-lg border border-line bg-bg px-2.5 py-2 text-xs text-ink"
                >
                  {statusOptions.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="create-task-priority" className="mb-1 block text-xs font-semibold text-ink">
                  Độ ưu tiên
                </label>
                <select
                  id="create-task-priority"
                  value={newTaskPriority}
                  onChange={(e) => setNewTaskPriority(e.target.value)}
                  className="w-full rounded-lg border border-line bg-bg px-2.5 py-2 text-xs text-ink"
                >
                  {priorityOptions.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="create-task-assignee" className="mb-1 block text-xs font-semibold text-ink">
                  Người phụ trách
                </label>
                <select
                  id="create-task-assignee"
                  value={newTaskAssignee}
                  onChange={(e) => setNewTaskAssignee(e.target.value)}
                  className="w-full rounded-lg border border-line bg-bg px-2.5 py-2 text-xs text-ink"
                >
                  <option value="">Chưa gán</option>
                  {members.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.displayName}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="create-task-start-date" className="mb-1 block text-xs font-semibold text-ink">
                  Ngày bắt đầu (tùy chọn)
                </label>
                <input
                  id="create-task-start-date"
                  type="date"
                  value={newTaskStartDate}
                  onChange={(e) => setNewTaskStartDate(e.target.value)}
                  className="w-full rounded-lg border border-line bg-bg px-2.5 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="create-task-due-date" className="mb-1 block text-xs font-semibold text-ink">
                  Hạn hoàn thành (tùy chọn)
                </label>
                <input
                  id="create-task-due-date"
                  type="date"
                  value={newTaskDueDate}
                  onChange={(e) => setNewTaskDueDate(e.target.value)}
                  className="w-full rounded-lg border border-line bg-bg px-2.5 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label htmlFor="create-task-markdown" className="mb-1 block text-xs font-semibold text-ink">
                Đặc tả nhanh (hỗ trợ Markdown)
              </label>
              <textarea
                id="create-task-markdown"
                rows={4}
                value={newTaskMarkdown}
                onChange={(e) => setNewTaskMarkdown(e.target.value)}
                placeholder={'## Mục tiêu\n- [ ] Checklist 1\n- [ ] Checklist 2'}
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="rounded-lg border border-line px-3.5 py-2 text-sm font-medium text-muted hover:bg-surface-hover"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={createItemMutation.isPending || !newTaskTitle.trim()}
                className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
              >
                Tạo Task
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create View Modal */}
      {showCreateViewModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Tạo chế độ xem mới"
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[#2f2d28]/35 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowCreateViewModal(false);
          }}
        >
          <form
            ref={createViewModalRef}
            onSubmit={(e) => {
              e.preventDefault();
              if (!newViewName.trim()) return;
              createViewMutation.mutate({ name: newViewName.trim(), type: newViewType });
            }}
            className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-xl border border-line bg-bg p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-ink">Tạo chế độ xem mới</h2>
              <button
                type="button"
                onClick={() => setShowCreateViewModal(false)}
                aria-label="Đóng"
                className="inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-md hover:bg-surface-hover"
              >
                <X className="h-4 w-4 text-muted" />
              </button>
            </div>

            {viewModalError && (
              <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
                {viewModalError}
              </div>
            )}

            <div>
              <label htmlFor="create-view-name" className="mb-1 block text-xs font-semibold text-ink">
                Tên chế độ xem
              </label>
              <input
                id="create-view-name"
                autoFocus
                required
                type="text"
                value={newViewName}
                onChange={(e) => setNewViewName(e.target.value)}
                placeholder="Ví dụ: Sprint hiện tại"
                className="w-full rounded-lg border border-border-ui/60 px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="create-view-type" className="mb-1 block text-xs font-semibold text-ink">
                Loại hiển thị
              </label>
              <select
                id="create-view-type"
                value={newViewType}
                onChange={(e) => setNewViewType(e.target.value as DatabaseViewType)}
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink"
              >
                <option value="board">Kanban Board</option>
                <option value="table">Bảng chi tiết</option>
                <option value="list">Danh sách</option>
                <option value="timeline">Timeline (Gantt)</option>
              </select>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateViewModal(false)}
                className="rounded-lg border border-line px-3.5 py-2 text-sm font-medium text-muted hover:bg-surface-hover"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={createViewMutation.isPending || !newViewName.trim()}
                className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
              >
                Tạo chế độ xem
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Properties CRUD Modal */}
      {showPropsModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Quản lý thuộc tính"
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[#2f2d28]/35 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setShowPropsModal(false);
              setEditingOptionsPropId(null);
            }
          }}
        >
          <div
            ref={propsModalRef}
            className="max-h-[calc(100dvh-2rem)] w-full max-w-xl overflow-y-auto rounded-xl border border-line bg-bg p-6 shadow-xl space-y-5"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-ink">Quản lý thuộc tính bảng</h2>
              <button
                type="button"
                onClick={() => {
                  setShowPropsModal(false);
                  setEditingOptionsPropId(null);
                }}
                aria-label="Đóng"
                className="inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-md hover:bg-surface-hover"
              >
                <X className="h-4 w-4 text-muted" />
              </button>
            </div>

            {propsModalError && (
              <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
                {propsModalError}
              </div>
            )}

            <div className="space-y-2">
              {properties.map((prop) => {
                const supportsOptions =
                  prop.type === 'status' || prop.type === 'select' || prop.type === 'multi_select';
                const currentOptions = prop.configJson.options ?? [];
                const isEditingOptions = editingOptionsPropId === prop.id;

                return (
                  <div key={prop.id} className="rounded-lg border border-line bg-surface px-3 py-2 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        {prop.isSystem ? (
                          <span className="truncate text-sm font-medium text-ink">{prop.name}</span>
                        ) : (
                          <input
                            type="text"
                            aria-label={`Tên thuộc tính ${prop.key}`}
                            value={propRenameDrafts[prop.key] ?? prop.name}
                            onChange={(e) =>
                              setPropRenameDrafts((prev) => ({ ...prev, [prop.key]: e.target.value }))
                            }
                            className="min-w-[140px] flex-1 rounded border border-line bg-bg px-2 py-1 text-xs text-ink"
                          />
                        )}
                        <Badge color="slate">{PROPERTY_TYPE_LABELS[prop.type] ?? prop.type}</Badge>
                        {prop.isSystem && <Badge color="blue">Hệ thống</Badge>}
                      </div>
                      <div className="flex items-center gap-1.5">
                        {supportsOptions && (
                          <button
                            type="button"
                            onClick={() => {
                              setPropsModalError(null);
                              if (isEditingOptions) {
                                setEditingOptionsPropId(null);
                              } else {
                                setEditingOptionsPropId(prop.id);
                                setOptionDrafts(currentOptions.map((o) => ({ ...o })));
                                setNewOptionLabel('');
                                setNewOptionColor('blue');
                              }
                            }}
                            className="min-h-[36px] sm:min-h-0 rounded border border-line bg-bg px-2.5 sm:px-2 py-1 text-xs font-medium text-accent hover:bg-accent-soft"
                          >
                            {isEditingOptions ? 'Đóng tùy chọn' : `Tùy chọn (${currentOptions.length})`}
                          </button>
                        )}
                        {!prop.isSystem && (
                          <>
                            <button
                              type="button"
                              disabled={updatePropertyMutation.isPending}
                              onClick={() => {
                                const nextName = (propRenameDrafts[prop.key] ?? prop.name).trim();
                                if (nextName) updatePropertyMutation.mutate({ propertyId: prop.id, name: nextName });
                              }}
                              className="min-h-[36px] sm:min-h-0 rounded border border-line bg-bg px-2.5 sm:px-2 py-1 text-xs font-medium text-ink hover:bg-surface-hover"
                            >
                              Lưu
                            </button>
                            <button
                              type="button"
                              disabled={deletePropertyMutation.isPending}
                              aria-label={`Xóa thuộc tính ${prop.name}`}
                              onClick={() => setConfirmDeleteProp(prop)}
                              className="inline-flex h-9 w-9 sm:h-7 sm:w-7 items-center justify-center rounded border border-line bg-bg text-muted hover:border-danger/40 hover:text-danger"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {isEditingOptions && (
                      <div className="space-y-2 border-t border-line pt-2">
                        <p className="text-[11px] font-medium text-muted">
                          Chỉnh sửa nhãn, màu sắc hoặc thêm/xóa các tùy chọn cho &ldquo;{prop.name}&rdquo;:
                        </p>
                        <div className="space-y-1.5">
                          {optionDrafts.map((opt, idx) => (
                            <div key={opt.key} className="flex flex-wrap items-center gap-1.5">
                              <input
                                type="text"
                                aria-label={`Nhãn tùy chọn ${opt.key}`}
                                value={opt.label}
                                maxLength={60}
                                onChange={(e) => {
                                  const nextLabel = e.target.value;
                                  setOptionDrafts((prev) =>
                                    prev.map((item, i) => (i === idx ? { ...item, label: nextLabel } : item))
                                  );
                                }}
                                className="min-w-[120px] flex-1 rounded border border-line bg-bg px-2 py-1 text-xs text-ink"
                              />
                              <select
                                aria-label={`Màu tùy chọn ${opt.key}`}
                                value={opt.color}
                                onChange={(e) => {
                                  const nextColor = e.target.value as SelectOptionDto['color'];
                                  setOptionDrafts((prev) =>
                                    prev.map((item, i) => (i === idx ? { ...item, color: nextColor } : item))
                                  );
                                }}
                                className="rounded border border-line bg-bg px-2 py-1 text-xs text-ink"
                              >
                                {OPTION_COLOR_CHOICES.map((c) => (
                                  <option key={c.value} value={c.value}>
                                    {c.label}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                aria-label={`Xóa tùy chọn ${opt.label}`}
                                disabled={prop.type === 'status' && optionDrafts.length <= 1}
                                onClick={() =>
                                  setOptionDrafts((prev) => prev.filter((_, i) => i !== idx))
                                }
                                className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded border border-line bg-bg text-muted hover:border-danger/40 hover:text-danger disabled:opacity-40"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          ))}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <input
                            type="text"
                            aria-label="Tên tùy chọn mới"
                            value={newOptionLabel}
                            maxLength={60}
                            onChange={(e) => setNewOptionLabel(e.target.value)}
                            placeholder="Thêm tùy chọn mới..."
                            className="min-w-[140px] flex-1 rounded border border-line bg-bg px-2 py-1 text-xs text-ink"
                          />
                          <select
                            aria-label="Màu tùy chọn mới"
                            value={newOptionColor}
                            onChange={(e) => setNewOptionColor(e.target.value as SelectOptionDto['color'])}
                            className="rounded border border-line bg-bg px-2 py-1 text-xs text-ink"
                          >
                            {OPTION_COLOR_CHOICES.map((c) => (
                              <option key={c.value} value={c.value}>
                                {c.label}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={!newOptionLabel.trim()}
                            onClick={() => {
                              const trimmed = newOptionLabel.trim();
                              if (!trimmed) return;
                              const used = new Set(optionDrafts.map((o) => o.key));
                              const nextKey = makeUniqueOptionKey(trimmed, used);
                              setOptionDrafts((prev) => [
                                ...prev,
                                { key: nextKey, label: trimmed.slice(0, 60), color: newOptionColor }
                              ]);
                              setNewOptionLabel('');
                            }}
                            className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1 rounded border border-line bg-bg px-2.5 py-1 text-xs font-medium text-ink hover:bg-surface-hover disabled:opacity-40"
                          >
                            <Plus className="h-3 w-3" />
                            <span>Thêm</span>
                          </button>
                        </div>

                        <div className="flex justify-end gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => setEditingOptionsPropId(null)}
                            className="rounded border border-line bg-bg px-2.5 py-1 text-xs text-muted hover:text-ink"
                          >
                            Hủy
                          </button>
                          <button
                            type="button"
                            disabled={
                              updatePropertyMutation.isPending ||
                              optionDrafts.some((o) => !o.label.trim()) ||
                              (prop.type === 'status' && optionDrafts.length === 0)
                            }
                            onClick={() =>
                              updatePropertyMutation.mutate({
                                propertyId: prop.id,
                                configJson: {
                                  options: optionDrafts.map((o) => ({
                                    ...o,
                                    label: o.label.trim()
                                  }))
                                }
                              })
                            }
                            className="rounded bg-accent px-3 py-1 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
                          >
                            Lưu tùy chọn
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!newPropName.trim()) return;
                createPropertyMutation.mutate();
              }}
              className="space-y-3 border-t border-line pt-4"
            >
              <h3 className="text-xs font-medium text-muted">Thêm thuộc tính tùy chỉnh</h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="new-prop-name" className="mb-1 block text-xs font-semibold text-ink">
                    Tên thuộc tính
                  </label>
                  <input
                    id="new-prop-name"
                    required
                    type="text"
                    value={newPropName}
                    onChange={(e) => setNewPropName(e.target.value)}
                    placeholder="Ví dụ: Story Points"
                    className="w-full rounded-lg border border-line bg-bg px-3 py-1.5 text-xs text-ink"
                  />
                </div>
                <div>
                  <label htmlFor="new-prop-type" className="mb-1 block text-xs font-semibold text-ink">
                    Loại dữ liệu
                  </label>
                  <select
                    id="new-prop-type"
                    aria-label="Loại thuộc tính"
                    value={newPropType}
                    onChange={(e) => setNewPropType(e.target.value as DatabasePropertyType)}
                    className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs text-ink"
                  >
                    <option value="text">Văn bản</option>
                    <option value="number">Số</option>
                    <option value="select">Chọn một</option>
                    <option value="multi_select">Chọn nhiều</option>
                    <option value="date">Ngày</option>
                    <option value="checkbox">Checkbox</option>
                    <option value="url">URL</option>
                    <option value="person">Thành viên</option>
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="new-prop-key" className="mb-1 block text-xs font-semibold text-ink">
                  Mã key (tùy chọn)
                </label>
                <input
                  id="new-prop-key"
                  type="text"
                  value={newPropKey}
                  onChange={(e) => setNewPropKey(e.target.value)}
                  placeholder="story_points"
                  className="w-full rounded-lg border border-line bg-bg px-3 py-1.5 font-mono text-xs text-ink"
                />
              </div>

              {(newPropType === 'select' || newPropType === 'multi_select') && (
                <div>
                  <label htmlFor="new-prop-options" className="mb-1 block text-xs font-semibold text-ink">
                    Danh sách tùy chọn (phân tách dấu phẩy)
                  </label>
                  <input
                    id="new-prop-options"
                    type="text"
                    value={newPropOptionsText}
                    onChange={(e) => setNewPropOptionsText(e.target.value)}
                    placeholder="Frontend, Backend, DevOps"
                    className="w-full rounded-lg border border-line bg-bg px-3 py-1.5 text-xs text-ink"
                  />
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={createPropertyMutation.isPending || !newPropName.trim()}
                  className="rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  Thêm thuộc tính
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Database Settings Modal */}
      {showSettingsModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Cài đặt bảng công việc"
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[#2f2d28]/35 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setShowSettingsModal(false);
              setConfirmDeleteDb(false);
            }
          }}
        >
          <form
            ref={settingsModalRef}
            onSubmit={(e) => {
              e.preventDefault();
              if (!dbNameDraft.trim()) return;
              updateDatabaseMutation.mutate();
            }}
            className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-xl border border-line bg-bg p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-ink">Cài đặt bảng công việc</h2>
              <button
                type="button"
                onClick={() => {
                  setShowSettingsModal(false);
                  setConfirmDeleteDb(false);
                }}
                aria-label="Đóng"
                className="inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-md hover:bg-surface-hover"
              >
                <X className="h-4 w-4 text-muted" />
              </button>
            </div>

            {settingsModalError && (
              <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
                {settingsModalError}
              </div>
            )}

            <div>
              <label htmlFor="db-settings-name" className="mb-1 block text-xs font-semibold text-ink">
                Tên bảng
              </label>
              <input
                id="db-settings-name"
                required
                type="text"
                value={dbNameDraft}
                onChange={(e) => setDbNameDraft(e.target.value)}
                className="w-full rounded-lg border border-border-ui/60 px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="db-settings-icon" className="mb-1 block text-xs font-semibold text-ink">
                Icon
              </label>
              <input
                id="db-settings-icon"
                type="text"
                value={dbIconDraft}
                onChange={(e) => setDbIconDraft(e.target.value)}
                className="w-full rounded-lg border border-line px-3 py-2 text-sm text-ink"
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {DB_ICON_CHOICES.map((choice) => (
                  <button
                    key={choice}
                    type="button"
                    onClick={() => setDbIconDraft(choice)}
                    aria-label={`Chọn icon ${choice}`}
                    aria-pressed={dbIconDraft === choice}
                    className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
                      dbIconDraft === choice
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-line bg-surface text-muted hover:text-ink'
                    }`}
                  >
                    {renderNodeIcon(choice, 'database', 'h-4 w-4')}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="db-settings-desc" className="mb-1 block text-xs font-semibold text-ink">
                Mô tả
              </label>
              <textarea
                id="db-settings-desc"
                rows={3}
                value={dbDescDraft}
                onChange={(e) => setDbDescDraft(e.target.value)}
                className="w-full rounded-lg border border-line px-3 py-2 text-xs text-ink"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
              {confirmDeleteDb ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={deleteDatabaseMutation.isPending}
                    onClick={() => deleteDatabaseMutation.mutate()}
                    className="rounded-lg bg-danger px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
                  >
                    Xác nhận xóa bảng
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteDb(false)}
                    className="text-xs text-muted hover:text-ink"
                  >
                    Hủy
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteDb(true)}
                  className="rounded-lg border border-danger/40 px-3 py-1.5 text-xs font-semibold text-danger hover:bg-danger-soft"
                >
                  Xóa bảng công việc
                </button>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowSettingsModal(false);
                    setConfirmDeleteDb(false);
                  }}
                  className="rounded-lg border border-line px-3.5 py-2 text-xs font-medium text-muted hover:bg-surface-hover"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={updateDatabaseMutation.isPending || !dbNameDraft.trim()}
                  className="rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  Lưu thay đổi
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Confirm Delete Saved View Modal */}
      {confirmDeleteView && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Xác nhận xóa chế độ xem"
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[#2f2d28]/35 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setConfirmDeleteView(null);
          }}
        >
          <div
            ref={confirmDeleteViewRef}
            className="w-full max-w-md rounded-xl border border-line bg-bg p-5 shadow-xl space-y-4"
          >
            <h2 className="text-base font-semibold text-ink">Xác nhận xóa chế độ xem?</h2>
            <p className="text-sm text-muted">
              Chế độ xem &ldquo;{confirmDeleteView.name}&rdquo; (cùng bộ lọc và sắp xếp đã lưu) sẽ bị xóa khỏi bảng công việc này.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteView(null)}
                className="min-h-[36px] sm:min-h-0 rounded-lg border border-line px-3.5 py-2 text-xs font-medium text-muted hover:bg-surface-hover"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={deleteViewMutation.isPending}
                onClick={() => deleteViewMutation.mutate(confirmDeleteView.id)}
                className="min-h-[36px] sm:min-h-0 rounded-lg bg-danger px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
              >
                Xác nhận xóa
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Delete Custom Property Modal */}
      {confirmDeleteProp && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Xác nhận xóa thuộc tính"
          className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-slate-900/50 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setConfirmDeleteProp(null);
          }}
        >
          <div
            ref={confirmDeletePropRef}
            className="w-full max-w-md rounded-xl border border-line bg-bg p-5 shadow-xl space-y-4"
          >
            <h2 className="text-base font-semibold text-ink">Xác nhận xóa thuộc tính?</h2>
            <p className="text-sm text-muted">
              Thuộc tính tùy chỉnh &ldquo;{confirmDeleteProp.name}&rdquo; và toàn bộ giá trị đã nhập trên các task sẽ bị xóa vĩnh viễn.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteProp(null)}
                className="min-h-[36px] sm:min-h-0 rounded-lg border border-line px-3.5 py-2 text-xs font-medium text-muted hover:bg-surface-hover"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={deletePropertyMutation.isPending}
                onClick={() => deletePropertyMutation.mutate(confirmDeleteProp.id)}
                className="min-h-[36px] sm:min-h-0 rounded-lg bg-danger px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
              >
                Xác nhận xóa
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 1-to-1 Side-Peek Drawer */}
      {databaseId && selectedItemId && (
        <SidePeekDrawer
          key={`${databaseId}-${selectedItemId}`}
          databaseId={databaseId}
          itemId={selectedItemId}
          statusOptions={statusOptions}
          priorityOptions={priorityOptions}
          members={members}
          properties={properties}
          canWrite={canWrite}
          onClose={closeSidePeek}
        />
      )}

      {/* Task Template Gallery Modal */}
      <TemplateGalleryModal
        open={showTemplateGallery}
        initialKind="task"
        defaultSpaceId={database.spaceId}
        defaultDatabaseId={databaseId ?? null}
        onClose={() => setShowTemplateGallery(false)}
      />
    </div>
  );
}
