import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  LayoutTemplate,
  Link2,
  Loader2,
  Plus,
  Settings,
  SlidersHorizontal,
  Star,
  Trash2,
  X
} from 'lucide-react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  compareFractionalKeys,
  extractDateOnlyInput,
  generateKeyBetween,
  type CustomPropertyValue,
  type CustomValuesMap,
  type DatabaseColumnCalculation,
  type DatabasePropertyType,
  type DatabaseViewConfig,
  type DatabaseViewFilter,
  type DatabaseViewSort,
  type DatabaseViewType,
  type UpdateViewRequest
} from '@teamdesk/shared';
import { renderNodeIcon } from '../components/AppShell';
import { Badge } from '../components/Badge';
import { CalendarView } from '../components/CalendarView';
import { GalleryView } from '../components/GalleryView';
import { KanbanBoard, type KanbanMovePayload } from '../components/KanbanBoard';
import {
  AnchoredPopover,
  DatePopover,
  MultiSelectPopover,
  PersonPopover,
  SelectOptionPopover
} from '../components/PropertyPickers';
import { SidePeekDrawer, extractCustomValuesMap } from '../components/SidePeekDrawer';
import { TemplateGalleryModal } from '../components/TemplateGalleryModal';
import { TimelineView } from '../components/TimelineView';
import { TopBarPortal } from '../components/TopBarContext';
import { DatabaseListView } from '../components/database/DatabaseListView';
import { DatabaseTableView } from '../components/database/DatabaseTableView';
import { DatabaseToolbar } from '../components/database/DatabaseToolbar';
import { FilterBuilderPopover } from '../components/database/FilterBuilderPopover';
import { GroupByPopover } from '../components/database/GroupByPopover';
import { PropertiesVisibilityPopover } from '../components/database/PropertiesVisibilityPopover';
import { SortBuilderPopover } from '../components/database/SortBuilderPopover';
import { ViewSettingsPopover } from '../components/database/ViewSettingsPopover';
import {
  buildGroupPatchForDrop,
  buildQuickCreatePayloadForBucket,
  clampColumnWidth,
  getToggleableProperties,
  groupItemsByDescriptor,
  isViewStateDirty,
  normalizeCorePropertyKey,
  resolveActiveGroupBy,
  resolveVisiblePropertyKeys,
  sanitizeCompleteFilters,
  sanitizeSorts,
  sanitizeViewConfig,
  serializeVisiblePropertyKeys
} from '../components/database/viewUtils';
import { useFocusTrap } from '../hooks/useFocusTrap';
import {
  ApiClientError,
  api,
  type DatabaseItemSummaryDto,
  type DatabasePayloadDto,
  type DatabasePropertyDto,
  type DatabaseViewDto,
  type SelectOptionDto,
  type SpaceDto,
  type WorkspaceTemplateDto
} from '../lib/api';
import { copyTextToClipboard } from '../lib/pageAppearance';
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



export function DatabasePage() {
  const { databaseId } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();

  const session = useWorkspaceStore((s) => s.session);
  const activeSpaceId = useWorkspaceStore((s) => s.activeSpaceId);
  const setActiveSpaceId = useWorkspaceStore((s) => s.setActiveSpaceId);
  const canWrite = session?.role === 'admin' || session?.role === 'member';

  // M3b full local view state (hydrated from selected view, compared for Unsaved-View Banner)
  const [activeView, setActiveView] = useState<DatabaseViewType>('board');
  const [localGroupByPropertyId, setLocalGroupByPropertyId] = useState<string | null>(null);
  const [localFilters, setLocalFilters] = useState<DatabaseViewFilter[]>([]);
  const [localSorts, setLocalSorts] = useState<DatabaseViewSort[]>([]);
  const [localVisiblePropertyKeys, setLocalVisiblePropertyKeys] = useState<string[]>([]);
  const [localConfigJson, setLocalConfigJson] = useState<DatabaseViewConfig>({});

  const [searchText, setSearchText] = useState('');
  const [debouncedSearchText, setDebouncedSearchText] = useState('');
  const [offset, setOffset] = useState(0);
  const [currentCursor, setCurrentCursor] = useState<string | undefined>(undefined);
  const [cursorStack, setCursorStack] = useState<string[]>([]);

  // M3b toolbar popover state
  const [toolbarPopover, setToolbarPopover] = useState<{
    kind: 'view-settings' | 'filter' | 'sort' | 'properties' | 'group';
    anchorEl: HTMLElement;
  } | null>(null);

  // M3b F29 Bulk selection & delete confirmation state
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(() => new Set());
  const [confirmBulkDeleteIds, setConfirmBulkDeleteIds] = useState<string[] | null>(null);

  const [boardError, setBoardError] = useState<string | null>(null);
  const [pendingItemIds, setPendingItemIds] = useState<Set<string>>(() => new Set());
  const pendingItemIdsRef = useRef<Set<string>>(new Set());
  const [editingTitleItemId, setEditingTitleItemId] = useState<string | null>(null);
  const [editingTitleDraft, setEditingTitleDraft] = useState('');
  const [showTemplateGallery, setShowTemplateGallery] = useState(false);

  // F12 Split "Tạo mới ▾" menu state
  const [createMenuAnchor, setCreateMenuAnchor] = useState<HTMLElement | null>(null);
  const createMenuOpen = Boolean(createMenuAnchor);

  // F10 Flat Table View popover & inline bottom creation row state
  const [activeTableCell, setActiveTableCell] = useState<{
    itemId: string;
    colKey: string;
    anchorEl: HTMLElement;
  } | null>(null);
  const [tableAddingRow, setTableAddingRow] = useState(false);
  const [tableNewTitle, setTableNewTitle] = useState('');
  const tableCreateGuardRef = useRef(false);

  // Create View modal state & delete confirmation
  const [showCreateViewModal, setShowCreateViewModal] = useState(false);
  const showCreateViewModalRef = useRef(false);
  showCreateViewModalRef.current = showCreateViewModal;
  const [viewModalError, setViewModalError] = useState<string | null>(null);
  const [newViewName, setNewViewName] = useState('');
  const [newViewType, setNewViewType] = useState<DatabaseViewType>('table');
  const [confirmDeleteView, setConfirmDeleteView] = useState<DatabaseViewDto | null>(null);

  // Properties CRUD modal state & options editor
  const [showPropsModal, setShowPropsModal] = useState(false);
  const showPropsModalRef = useRef(false);
  showPropsModalRef.current = showPropsModal;
  const localFiltersRef = useRef(localFilters);
  localFiltersRef.current = localFilters;
  const localSortsRef = useRef(localSorts);
  localSortsRef.current = localSorts;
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

  const createViewModalRef = useRef<HTMLFormElement | null>(null);
  const propsModalRef = useRef<HTMLDivElement | null>(null);
  const newPropNameInputRef = useRef<HTMLInputElement | null>(null);
  const settingsModalRef = useRef<HTMLFormElement | null>(null);
  const confirmDeleteViewRef = useRef<HTMLDivElement | null>(null);
  const confirmDeletePropRef = useRef<HTMLDivElement | null>(null);
  const confirmBulkDeleteRef = useRef<HTMLDivElement | null>(null);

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

  useFocusTrap(confirmBulkDeleteRef, {
    isOpen: Boolean(confirmBulkDeleteIds),
    onEscape: () => setConfirmBulkDeleteIds(null),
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
      setLocalGroupByPropertyId(view.groupByPropertyId ?? null);
      setLocalFilters(
        Array.isArray(view.filtersJson)
          ? view.filtersJson.map((f) => ({
              ...f,
              propertyKey: normalizeCorePropertyKey(f.propertyKey)
            }))
          : []
      );
      setLocalSorts(
        Array.isArray(view.sortsJson)
          ? view.sortsJson.map((s) => ({
              ...s,
              propertyKey: normalizeCorePropertyKey(s.propertyKey)
            }))
          : []
      );
      setLocalVisiblePropertyKeys(
        Array.isArray(view.visiblePropertyKeys) ? [...view.visiblePropertyKeys] : []
      );
      setLocalConfigJson(view.configJson ? { ...view.configJson } : {});
      setSearchText('');
      setDebouncedSearchText('');
      setToolbarPopover(null);
      setSelectedRowIds(new Set());
      resetPagination();
    },
    [resetPagination]
  );

  // Cached schema snapshot used to sanitize draft filters/sorts before issuing GET /databases/:id
  const [knownProperties, setKnownProperties] = useState<DatabasePropertyDto[]>([]);
  const knownStatusOptions = useMemo(() => {
    const prop = knownProperties.find((p) => p.key === 'status');
    return prop?.configJson.options?.length ? prop.configJson.options : FALLBACK_STATUSES;
  }, [knownProperties]);
  const knownPriorityOptions = useMemo(() => {
    const prop = knownProperties.find((p) => p.key === 'priority');
    return prop?.configJson.options?.length ? prop.configJson.options : FALLBACK_PRIORITIES;
  }, [knownProperties]);

  const activeCompleteFilters = useMemo(
    () =>
      sanitizeCompleteFilters(
        localFilters,
        knownProperties,
        knownStatusOptions,
        knownPriorityOptions
      ),
    [localFilters, knownProperties, knownStatusOptions, knownPriorityOptions]
  );

  const activeSorts = useMemo(
    () => sanitizeSorts(localSorts, knownProperties, knownStatusOptions, knownPriorityOptions),
    [localSorts, knownProperties, knownStatusOptions, knownPriorityOptions]
  );

  const queryString = useMemo(() => {
    const p = new URLSearchParams();
    if (activeCompleteFilters.length > 0) p.set('filters', JSON.stringify(activeCompleteFilters));
    if (activeSorts.length > 0) p.set('sorts', JSON.stringify(activeSorts));
    if (debouncedSearchText.trim()) p.set('q', debouncedSearchText.trim());
    if (offset > 0 || currentCursor) {
      p.set('limit', String(PAGE_SIZE));
      if (currentCursor) p.set('cursor', currentCursor);
      else p.set('offset', String(offset));
    }
    return p.toString();
  }, [activeCompleteFilters, activeSorts, debouncedSearchText, offset, currentCursor]);

  const activeQueryKey = useMemo(
    () => ['database', databaseId, queryString] as const,
    [databaseId, queryString]
  );

  const dbQuery = useQuery({
    queryKey: activeQueryKey,
    placeholderData: keepPreviousData,
    queryFn: () =>
      api.getDatabase(databaseId!, {
        filters: activeCompleteFilters.length > 0 ? activeCompleteFilters : undefined,
        sorts: activeSorts.length > 0 ? activeSorts : undefined,
        q: debouncedSearchText.trim() || undefined,
        limit: offset > 0 || currentCursor ? PAGE_SIZE : undefined,
        offset: offset > 0 && !currentCursor ? offset : undefined,
        cursor: currentCursor
      }),
    enabled: Boolean(databaseId)
  });

  useEffect(() => {
    if (dbQuery.data?.properties) {
      setKnownProperties(dbQuery.data.properties);
    }
  }, [dbQuery.data?.properties]);

  // Sync sidebar active space when opening a database directly or across spaces
  useEffect(() => {
    const dbSpaceId = dbQuery.data?.database.spaceId;
    if (dbSpaceId && dbSpaceId !== activeSpaceId) {
      setActiveSpaceId(dbSpaceId);
    }
  }, [dbQuery.data?.database.spaceId, activeSpaceId, setActiveSpaceId]);

  const workspaceId = session?.workspace.id ?? null;
  const userId = session?.user.id ?? null;

  // Passively subscribe to AppShell's cached ['spaces'] query (zero extra requests in standalone renders)
  const cachedSpacesQuery = useQuery<{ items: SpaceDto[] }>({
    queryKey: ['spaces'],
    queryFn: () => api.listSpaces(),
    enabled: false
  });

  useEffect(() => {
    const loadedDb = dbQuery.data?.database;
    if (!workspaceId || !userId || !loadedDb) return;
    useWorkspaceStore.getState().recordRecent(
      workspaceId,
      {
        targetType: 'database',
        targetId: loadedDb.id,
        spaceId: loadedDb.spaceId,
        title: loadedDb.name,
        icon: loadedDb.icon
      },
      userId
    );
  }, [
    workspaceId,
    userId,
    dbQuery.data?.database.id,
    dbQuery.data?.database.name,
    dbQuery.data?.database.icon,
    dbQuery.data?.database.spaceId
  ]);

  const favoritesQuery = useQuery({
    queryKey: ['favorites', workspaceId],
    queryFn: () => api.listFavorites(),
    enabled: Boolean(session)
  });
  const favoritesList = Array.isArray(favoritesQuery.data?.favorites)
    ? favoritesQuery.data.favorites
    : [];
  const isFavorited = Boolean(
    databaseId &&
      favoritesList.some((fav) => fav.targetType === 'database' && fav.targetId === databaseId)
  );

  const toggleFavoriteMutation = useMutation({
    mutationFn: async (currentlyFavorited: boolean) => {
      if (!databaseId) return;
      if (currentlyFavorited) {
        await api.removeFavorite('database', databaseId);
      } else {
        await api.addFavorite({ targetType: 'database', targetId: databaseId });
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['favorites'] });
    },
    onError: (err) => {
      useWorkspaceStore.getState().pushToast({
        message: err instanceof ApiClientError ? err.message : 'Không thể cập nhật mục yêu thích.',
        variant: 'error'
      });
    }
  });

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

  // Reset pagination, selection, and pending view when database changes
  useEffect(() => {
    setPendingView((prev) => (prev && prev.dbId !== databaseId ? null : prev));
    setSelectedRowIds(new Set());
    setConfirmBulkDeleteIds(null);
    setToolbarPopover(null);
    setKnownProperties([]);
    resetPagination();
  }, [databaseId, resetPagination]);

  const properties = dbQuery.data?.properties ?? [];
  const propertiesRef = useRef(properties);
  propertiesRef.current = properties;
  const customProps = useMemo(() => properties.filter((p) => !p.isSystem), [properties]);

  const statusOptions = useMemo(() => {
    const prop = properties.find((p) => p.key === 'status');
    return prop?.configJson.options?.length ? prop.configJson.options : FALLBACK_STATUSES;
  }, [properties]);

  const priorityOptions = useMemo(() => {
    const prop = properties.find((p) => p.key === 'priority');
    return prop?.configJson.options?.length ? prop.configJson.options : FALLBACK_PRIORITIES;
  }, [properties]);

  const defaultStatusFromFilter = useMemo(() => {
    const f = activeCompleteFilters.find(
      (r) => r.propertyKey === 'status' && r.operator === 'eq' && typeof r.value === 'string'
    );
    return typeof f?.value === 'string' ? f.value : '';
  }, [activeCompleteFilters]);

  const defaultPriorityFromFilter = useMemo(() => {
    const f = activeCompleteFilters.find(
      (r) => r.propertyKey === 'priority' && r.operator === 'eq' && typeof r.value === 'string'
    );
    return typeof f?.value === 'string' ? f.value : '';
  }, [activeCompleteFilters]);

  const defaultAssigneeFromFilter = useMemo(() => {
    const f = activeCompleteFilters.find(
      (r) => r.propertyKey === 'assignee' && r.operator === 'eq' && typeof r.value === 'string'
    );
    return typeof f?.value === 'string' ? f.value : '';
  }, [activeCompleteFilters]);

  const taskTemplatesQuery = useQuery({
    queryKey: ['templates', 'task'],
    queryFn: () => api.listTemplates('task'),
    enabled: canWrite && createMenuOpen
  });

  const createItemMutation = useMutation({
    mutationFn: (payload: {
      title: string;
      statusKey: string;
      priorityKey?: string;
      assigneeId?: string | null;
      startDate?: string | null;
      dueDate?: string | null;
      markdown?: string;
      customValues?: CustomValuesMap;
    }) =>
      api.createDatabaseItem(databaseId!, {
        ...payload,
        priorityKey: payload.priorityKey ?? 'medium'
      }),
    onSuccess: () => {
      setBoardError(null);
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
    },
    onError: (err) => {
      const msg = err instanceof ApiClientError ? err.message : 'Tạo task thất bại.';
      setBoardError(msg);
    }
  });

  const applyTaskTemplateMutation = useMutation({
    mutationFn: (tpl: WorkspaceTemplateDto) =>
      api.applyTemplate(tpl.id, {
        databaseId: databaseId!,
        spaceId: dbQuery.data?.database.spaceId,
        ...(defaultStatusFromFilter ? { statusKey: defaultStatusFromFilter } : {}),
        ...(defaultPriorityFromFilter ? { priorityKey: defaultPriorityFromFilter } : {})
      }),
    onSuccess: (res) => {
      setCreateMenuAnchor(null);
      setBoardError(null);
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
      void queryClient.invalidateQueries({ queryKey: ['space-tree'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      if (res.kind === 'task') {
        openSidePeek(res.item.id);
      }
    },
    onError: (err) => {
      const msg = err instanceof ApiClientError ? err.message : 'Không thể áp dụng mẫu công việc.';
      setBoardError(msg);
      useWorkspaceStore.getState().pushToast({ message: msg, variant: 'error' });
    }
  });

  const deleteItemMutation = useMutation({
    mutationFn: (item: DatabaseItemSummaryDto) => api.deleteDatabaseItem(databaseId!, item.id),
    onSuccess: (_res, item) => {
      setBoardError(null);
      if (selectedItemId === item.id) {
        closeSidePeek();
      }
      const currentSession = useWorkspaceStore.getState().session;
      const wsId = currentSession?.workspace.id;
      const uid = currentSession?.user.id;
      if (wsId && uid) {
        useWorkspaceStore.getState().removeRecent(wsId, 'page', item.pageId, uid);
      }
      queryClient.removeQueries({ queryKey: ['database-item', databaseId, item.id] });
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
      void queryClient.invalidateQueries({ queryKey: ['space-tree'] });
      void queryClient.invalidateQueries({ queryKey: ['trash'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      void queryClient.invalidateQueries({ queryKey: ['favorites'] });
      useWorkspaceStore.getState().pushToast({
        message: `Đã chuyển "${item.title}" vào thùng rác`,
        variant: 'info',
        action: {
          label: 'Hoàn tác',
          onClick: async () => {
            await api.restorePage(item.pageId);
            void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
            void queryClient.invalidateQueries({ queryKey: ['space-tree'] });
            void queryClient.invalidateQueries({ queryKey: ['trash'] });
            void queryClient.invalidateQueries({ queryKey: ['search'] });
            void queryClient.invalidateQueries({ queryKey: ['favorites'] });
            useWorkspaceStore.getState().pushToast({
              message: `Đã khôi phục "${item.title}"`,
              variant: 'success'
            });
          }
        }
      });
    },
    onError: (err) => {
      const msg = err instanceof ApiClientError ? err.message : 'Xóa task thất bại.';
      setBoardError(msg);
      useWorkspaceStore.getState().pushToast({ message: msg, variant: 'error' });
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
        if (activeSorts.length === 0) {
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
      pendingItemIdsRef.current.add(vars.itemId);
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
      pendingItemIdsRef.current.delete(vars.itemId);
      setPendingItemIds((prev) => {
        const next = new Set(prev);
        next.delete(vars.itemId);
        return next;
      });
    }
  });

  const bulkUpdateMutation = useMutation({
    mutationFn: (body: {
      itemIds: string[];
      statusKey?: string;
      priorityKey?: string;
      assigneeId?: string | null;
    }) => api.bulkUpdateDatabaseItems(databaseId!, body),
    onSuccess: (res) => {
      setBoardError(null);
      setSelectedRowIds(new Set());
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
      void queryClient.invalidateQueries({ queryKey: ['database-item', databaseId] });
      const updated = res.updatedIds.length;
      const skipped = res.skippedLockedIds.length;
      if (skipped > 0 && updated > 0) {
        useWorkspaceStore.getState().pushToast({
          message: `Đã cập nhật ${updated} mục (bỏ qua ${skipped} mục đang bị khóa).`,
          variant: 'info'
        });
      } else if (skipped > 0 && updated === 0) {
        useWorkspaceStore.getState().pushToast({
          message: `Không thể cập nhật: ${skipped} mục đã chọn đang bị khóa.`,
          variant: 'info'
        });
      } else {
        useWorkspaceStore.getState().pushToast({
          message: `Đã cập nhật ${updated} mục.`,
          variant: 'success'
        });
      }
    },
    onError: (err) => {
      const msg = err instanceof ApiClientError ? err.message : 'Cập nhật hàng loạt thất bại.';
      setBoardError(msg);
      useWorkspaceStore.getState().pushToast({ message: msg, variant: 'error' });
    }
  });

  const bulkDeleteMutation = useMutation({
    mutationFn: (itemIds: string[]) => api.bulkDeleteDatabaseItems(databaseId!, { itemIds }),
    onSuccess: (res) => {
      setBoardError(null);
      setConfirmBulkDeleteIds(null);
      setSelectedRowIds(new Set());
      if (selectedItemId && res.deletedIds.includes(selectedItemId)) {
        closeSidePeek();
      }
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
      void queryClient.invalidateQueries({ queryKey: ['database-item', databaseId] });
      void queryClient.invalidateQueries({ queryKey: ['space-tree'] });
      void queryClient.invalidateQueries({ queryKey: ['trash'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      void queryClient.invalidateQueries({ queryKey: ['favorites'] });
      const deleted = res.deletedIds.length;
      const skipped = res.skippedLockedIds.length;
      if (skipped > 0 && deleted > 0) {
        useWorkspaceStore.getState().pushToast({
          message: `Đã chuyển ${deleted} mục vào thùng rác (bỏ qua ${skipped} mục đang bị khóa).`,
          variant: 'info'
        });
      } else if (skipped > 0 && deleted === 0) {
        useWorkspaceStore.getState().pushToast({
          message: `Không thể xóa: ${skipped} mục đã chọn đang bị khóa.`,
          variant: 'info'
        });
      } else {
        useWorkspaceStore.getState().pushToast({
          message: `Đã chuyển ${deleted} mục vào thùng rác.`,
          variant: 'success'
        });
      }
    },
    onError: (err) => {
      setConfirmBulkDeleteIds(null);
      const msg = err instanceof ApiClientError ? err.message : 'Xóa hàng loạt thất bại.';
      setBoardError(msg);
      useWorkspaceStore.getState().pushToast({ message: msg, variant: 'error' });
    }
  });

  const createViewMutation = useMutation({
    mutationFn: (payload: {
      name: string;
      type: DatabaseViewType;
      groupByPropertyId?: string | null;
      filtersJson?: DatabaseViewFilter[];
      sortsJson?: DatabaseViewSort[];
      visiblePropertyKeys?: string[];
      configJson?: DatabaseViewConfig;
    }) =>
      api.createView(databaseId!, {
        name: payload.name,
        type: payload.type,
        ...(payload.groupByPropertyId !== undefined
          ? { groupByPropertyId: payload.groupByPropertyId }
          : {}),
        filtersJson: payload.filtersJson ?? [],
        sortsJson: payload.sortsJson ?? [],
        visiblePropertyKeys: payload.visiblePropertyKeys ?? ['status', 'priority', 'assignee', 'due_date'],
        ...(payload.configJson !== undefined ? { configJson: payload.configJson } : {})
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
      const msg = err instanceof ApiClientError ? err.message : 'Tạo chế độ xem thất bại.';
      setViewModalError(msg);
      if (!showCreateViewModalRef.current) {
        setBoardError(msg);
        useWorkspaceStore.getState().pushToast({ message: msg, variant: 'error' });
      }
    }
  });

  const updateViewMutation = useMutation({
    mutationFn: ({
      viewId,
      body
    }: {
      viewId: string;
      body: UpdateViewRequest;
      toastMessage?: string;
    }) => api.updateView(databaseId!, viewId, body),
    onSuccess: (res, vars) => {
      setBoardError(null);
      queryClient.setQueriesData<DatabasePayloadDto>(
        { queryKey: ['database', databaseId] },
        (old) =>
          old
            ? { ...old, views: old.views.map((v) => (v.id === res.view.id ? res.view : v)) }
            : old
      );
      if (vars.toastMessage) {
        useWorkspaceStore.getState().pushToast({
          message: vars.toastMessage,
          variant: 'success'
        });
      }
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
    },
    onError: (err) => {
      const msg = err instanceof ApiClientError ? err.message : 'Lưu chế độ xem thất bại.';
      setBoardError(msg);
      useWorkspaceStore.getState().pushToast({ message: msg, variant: 'error' });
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
    onSuccess: (res) => {
      setPropsModalError(null);
      setNewPropName('');
      setNewPropKey('');
      setNewPropOptionsText('');
      // Immediately surface newly created custom column in active view if visiblePropertyKeys is non-empty
      if (res?.property?.key) {
        const newKey = res.property.key;
        setLocalVisiblePropertyKeys((prev) => {
          if (prev.length === 0) return prev;
          const withoutTitle = prev.filter((k) => k !== 'title');
          if (withoutTitle.includes(newKey)) return prev;
          return [...withoutTitle, newKey];
        });
      }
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
      setBoardError(null);
      if (vars.configJson && editingOptionsPropId === vars.propertyId) {
        setEditingOptionsPropId(null);
      }
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
    },
    onError: (err) => {
      const msg =
        err instanceof ApiClientError && err.errorCode === 'OPTION_IN_USE'
          ? 'Không thể xóa tùy chọn đang được sử dụng bởi một hoặc nhiều công việc. Hãy chuyển các công việc đó sang giá trị khác trước khi xóa.'
          : err instanceof ApiClientError
            ? err.message
            : 'Cập nhật thuộc tính thất bại.';
      setPropsModalError(msg);
      if (!showPropsModalRef.current) {
        setBoardError(msg);
        useWorkspaceStore.getState().pushToast({ message: msg, variant: 'error' });
      }
    }
  });

  const deletePropertyMutation = useMutation({
    mutationFn: (propertyId: string) => api.deleteProperty(databaseId!, propertyId),
    onSuccess: (_res, deletedPropId) => {
      setPropsModalError(null);
      setBoardError(null);
      setConfirmDeleteProp(null);
      if (editingOptionsPropId === deletedPropId) {
        setEditingOptionsPropId(null);
      }
      const deletedProp = propertiesRef.current.find((p) => p.id === deletedPropId);
      if (deletedProp) {
        const delKey = deletedProp.key;
        const hadFilter = localFiltersRef.current.some(
          (f) => normalizeCorePropertyKey(f.propertyKey) === delKey
        );
        const hadSort = localSortsRef.current.some(
          (s) => normalizeCorePropertyKey(s.propertyKey) === delKey
        );
        if (hadFilter || hadSort) {
          resetPagination();
        }
        setLocalFilters((prev) => prev.filter((f) => normalizeCorePropertyKey(f.propertyKey) !== delKey));
        setLocalSorts((prev) => prev.filter((s) => normalizeCorePropertyKey(s.propertyKey) !== delKey));
        setLocalVisiblePropertyKeys((prev) => prev.filter((k) => k !== delKey));
        setLocalConfigJson((prev) => {
          const nextWidths = prev.columnWidths ? { ...prev.columnWidths } : undefined;
          if (nextWidths) delete nextWidths[delKey];
          const nextCalcs = prev.columnCalculations ? { ...prev.columnCalculations } : undefined;
          if (nextCalcs) delete nextCalcs[delKey];
          return {
            ...prev,
            ...(nextWidths ? { columnWidths: nextWidths } : {}),
            ...(nextCalcs ? { columnCalculations: nextCalcs } : {})
          };
        });
      }
      if (localGroupByPropertyId === deletedPropId) {
        setLocalGroupByPropertyId(null);
      }
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
    },
    onError: (err) => {
      setConfirmDeleteProp(null);
      const msg = err instanceof ApiClientError ? err.message : 'Xóa thuộc tính thất bại.';
      setPropsModalError(msg);
      if (!showPropsModalRef.current) {
        setBoardError(msg);
        useWorkspaceStore.getState().pushToast({ message: msg, variant: 'error' });
      }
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
      if (workspaceId && userId) {
        useWorkspaceStore.getState().updateRecentMeta(
          workspaceId,
          'database',
          res.database.id,
          {
            title: res.database.name,
            icon: res.database.icon
          },
          userId
        );
      }
      void queryClient.invalidateQueries({ queryKey: ['database', databaseId] });
      void queryClient.invalidateQueries({ queryKey: ['space-tree', res.database.spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['all-databases'] });
      void queryClient.invalidateQueries({ queryKey: ['favorites'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
    },
    onError: (err) => {
      setSettingsModalError(err instanceof ApiClientError ? err.message : 'Cập nhật bảng thất bại.');
    }
  });

  const deleteDatabaseMutation = useMutation({
    mutationFn: () => api.deleteDatabase(databaseId!),
    onSuccess: () => {
      const deletedDbId = databaseId!;
      const deletedName = dbQuery.data?.database.name ?? 'Bảng công việc';
      const spaceId = dbQuery.data?.database.spaceId;
      if (workspaceId && userId) {
        useWorkspaceStore.getState().removeRecent(workspaceId, 'database', deletedDbId, userId);
      }
      setShowSettingsModal(false);
      setConfirmDeleteDb(false);
      void queryClient.invalidateQueries({ queryKey: ['space-tree'] });
      void queryClient.invalidateQueries({ queryKey: ['all-databases'] });
      void queryClient.invalidateQueries({ queryKey: ['trash'] });
      void queryClient.invalidateQueries({ queryKey: ['favorites'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      useWorkspaceStore.getState().pushToast({
        message: `Đã chuyển bảng "${deletedName}" vào thùng rác`,
        variant: 'info',
        action: {
          label: 'Hoàn tác',
          onClick: async () => {
            await api.restoreDatabase(deletedDbId);
            void queryClient.invalidateQueries({ queryKey: ['space-tree'] });
            void queryClient.invalidateQueries({ queryKey: ['all-databases'] });
            void queryClient.invalidateQueries({ queryKey: ['trash'] });
            void queryClient.invalidateQueries({ queryKey: ['favorites'] });
            void queryClient.invalidateQueries({ queryKey: ['search'] });
            useWorkspaceStore.getState().pushToast({
              message: `Đã khôi phục bảng "${deletedName}"`,
              variant: 'success'
            });
          }
        }
      });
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
        next.delete('comment');
        return next;
      });
    },
    [setSearchParams]
  );

  const closeSidePeek = useCallback(() => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('item');
      next.delete('comment');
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

  function openPropertiesModal(focusAddInput = false) {
    setPropsModalError(null);
    setEditingOptionsPropId(null);
    const drafts: Record<string, string> = {};
    for (const p of customProps) drafts[p.key] = p.name;
    setPropRenameDrafts(drafts);
    setShowPropsModal(true);
    if (focusAddInput) {
      window.requestAnimationFrame(() => {
        newPropNameInputRef.current?.focus();
      });
    }
  }

  function resolveCreateDefaults() {
    const defaultStatusKey =
      defaultStatusFromFilter ||
      (statusOptions.some((o) => o.key === 'todo')
        ? 'todo'
        : (statusOptions[0]?.key ?? 'todo'));
    const defaultPriorityKey =
      defaultPriorityFromFilter ||
      (priorityOptions.some((o) => o.key === 'medium')
        ? 'medium'
        : (priorityOptions[0]?.key ?? 'medium'));
    return {
      statusKey: defaultStatusKey,
      priorityKey: defaultPriorityKey,
      assigneeId: defaultAssigneeFromFilter || null
    };
  }

  async function handleInstantCreateTask() {
    if (!canWrite || !databaseId || createItemMutation.isPending || applyTaskTemplateMutation.isPending) {
      return;
    }
    setCreateMenuAnchor(null);
    const defaults = resolveCreateDefaults();
    try {
      const res = await createItemMutation.mutateAsync({
        title: 'Công việc mới',
        statusKey: defaults.statusKey,
        priorityKey: defaults.priorityKey,
        assigneeId: defaults.assigneeId
      });
      if (res?.item?.id) {
        queryClient.setQueryData(['database-item', databaseId, res.item.id], { item: res.item });
        openSidePeek(res.item.id);
      }
    } catch {
      // Error surfaced via boardError in mutation onError
    }
  }

  async function commitTableInlineCreate() {
    if (tableCreateGuardRef.current) return;
    const trimmed = tableNewTitle.trim();
    if (!trimmed) {
      setTableAddingRow(false);
      setTableNewTitle('');
      return;
    }
    tableCreateGuardRef.current = true;
    const defaults = resolveCreateDefaults();
    try {
      await createItemMutation.mutateAsync({
        title: trimmed,
        statusKey: defaults.statusKey,
        priorityKey: defaults.priorityKey,
        assigneeId: defaults.assigneeId
      });
      setTableNewTitle('');
      setTableAddingRow(false);
    } catch {
      // Error surfaced via boardError
    } finally {
      tableCreateGuardRef.current = false;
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

  const handleCopyItemLink = useCallback(async (item: DatabaseItemSummaryDto) => {
    const url = `${window.location.origin}/databases/${item.databaseId}?item=${item.id}`;
    const ok = await copyTextToClipboard(url);
    useWorkspaceStore.getState().pushToast({
      message: ok ? 'Đã sao chép liên kết' : 'Không thể sao chép liên kết',
      variant: ok ? 'success' : 'error'
    });
  }, []);

  const items = dbQuery.data?.items ?? [];
  const members = membersQuery.data?.items ?? [];
  const totalItems = dbQuery.data?.total ?? items.length;
  const hasPagination =
    Boolean(dbQuery.data?.hasMore) ||
    Boolean(dbQuery.data?.nextCursor) ||
    offset > 0 ||
    cursorStack.length > 0 ||
    totalItems > items.length;

  // Prune bulk selection when filtered/paginated/deleted items disappear
  useEffect(() => {
    const visibleIds = new Set(items.map((i) => i.id));
    setSelectedRowIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (visibleIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [items]);

  const resolvedVisibleKeys = useMemo(
    () => resolveVisiblePropertyKeys(localVisiblePropertyKeys, properties),
    [localVisiblePropertyKeys, properties]
  );

  const toggleablePropsCount = useMemo(
    () => getToggleableProperties(properties, statusOptions, priorityOptions).length,
    [properties, statusOptions, priorityOptions]
  );

  const activeGroupBy = useMemo(
    () =>
      resolveActiveGroupBy({
        viewType: activeView,
        groupByPropertyId: localGroupByPropertyId,
        properties,
        statusOptions,
        priorityOptions,
        members,
        items
      }),
    [activeView, localGroupByPropertyId, properties, statusOptions, priorityOptions, members, items]
  );

  const isViewDirty = useMemo(
    () =>
      isViewStateDirty(
        {
          type: activeView,
          groupByPropertyId: localGroupByPropertyId,
          filtersJson: localFilters,
          sortsJson: localSorts,
          visiblePropertyKeys: localVisiblePropertyKeys,
          configJson: localConfigJson
        },
        selectedViewObj,
        properties,
        statusOptions,
        priorityOptions
      ),
    [
      activeView,
      localGroupByPropertyId,
      localFilters,
      localSorts,
      localVisiblePropertyKeys,
      localConfigJson,
      selectedViewObj,
      properties,
      statusOptions,
      priorityOptions
    ]
  );

  const handleSaveViewForEveryone = useCallback(() => {
    if (!canWrite || !selectedViewObj) return;
    const validConfigKeys = new Set<string>([
      'title',
      'status',
      'priority',
      'assignee',
      'start_date',
      'due_date',
      ...properties.map((p) => p.key)
    ]);
    const cleanConfig = sanitizeViewConfig(localConfigJson, validConfigKeys);
    const serializedVisible = serializeVisiblePropertyKeys(resolvedVisibleKeys, properties);
    updateViewMutation.mutate({
      viewId: selectedViewObj.id,
      body: {
        type: activeView,
        groupByPropertyId: localGroupByPropertyId,
        filtersJson: activeCompleteFilters,
        sortsJson: activeSorts,
        visiblePropertyKeys: serializedVisible,
        configJson: cleanConfig
      },
      toastMessage: `Đã lưu chế độ xem "${selectedViewObj.name}" cho mọi người`
    });
  }, [
    canWrite,
    selectedViewObj,
    properties,
    localConfigJson,
    resolvedVisibleKeys,
    activeView,
    localGroupByPropertyId,
    activeCompleteFilters,
    activeSorts,
    updateViewMutation
  ]);

  const handleRevertViewChanges = useCallback(() => {
    if (!selectedViewObj) return;
    applyViewState(selectedViewObj);
  }, [selectedViewObj, applyViewState]);

  const handleDuplicateActiveView = useCallback(() => {
    if (!canWrite || !selectedViewObj) return;
    const validConfigKeys = new Set<string>([
      'title',
      'status',
      'priority',
      'assignee',
      'start_date',
      'due_date',
      ...properties.map((p) => p.key)
    ]);
    const baseName = `${selectedViewObj.name} (bản sao)`.slice(0, 80);
    createViewMutation.mutate({
      name: baseName,
      type: activeView,
      groupByPropertyId: localGroupByPropertyId,
      filtersJson: activeCompleteFilters,
      sortsJson: activeSorts,
      visiblePropertyKeys: serializeVisiblePropertyKeys(resolvedVisibleKeys, properties),
      configJson: sanitizeViewConfig(localConfigJson, validConfigKeys)
    });
  }, [
    canWrite,
    selectedViewObj,
    properties,
    activeView,
    localGroupByPropertyId,
    activeCompleteFilters,
    activeSorts,
    resolvedVisibleKeys,
    localConfigJson,
    createViewMutation
  ]);

  const handleToggleGroupCollapse = useCallback((groupKey: string) => {
    if (!groupKey.trim()) return;
    setLocalConfigJson((prev) => {
      const current = Array.isArray(prev.collapsedGroups) ? prev.collapsedGroups : [];
      const exists = current.includes(groupKey);
      const next = exists ? current.filter((k) => k !== groupKey) : [...current, groupKey];
      return { ...prev, collapsedGroups: next };
    });
  }, []);

  useEffect(() => {
    if (!activeTableCell) return;
    const target = items.find((i) => i.id === activeTableCell.itemId);
    if (!target || target.isLocked || !canWrite) {
      setActiveTableCell(null);
    }
  }, [activeTableCell, items, canWrite]);

  const orderedVisibleItemIds = useMemo(() => {
    if ((activeView === 'board' || activeView === 'list') && activeGroupBy) {
      const grouped = groupItemsByDescriptor(items, activeGroupBy);
      const ordered: string[] = [];
      for (const bucket of activeGroupBy.buckets) {
        const list = grouped.get(bucket.key) ?? [];
        if (activeView === 'board' && activeGroupBy.isSystemStatus && activeSorts.length === 0) {
          list.sort((a, b) => compareFractionalKeys(a.position, b.position));
        }
        for (const it of list) ordered.push(it.id);
      }
      return ordered;
    }
    if (activeView === 'timeline') {
      const scheduled: Array<{ id: string; startYmd: string; endYmd: string }> = [];
      const unscheduled: string[] = [];
      for (const it of items) {
        const s = extractDateOnlyInput(it.startDate);
        const d = extractDateOnlyInput(it.dueDate);
        if (!s && !d) {
          unscheduled.push(it.id);
          continue;
        }
        const startYmd = s || d;
        const rawEnd = d || s;
        const endYmd = rawEnd >= startYmd ? rawEnd : startYmd;
        scheduled.push({ id: it.id, startYmd, endYmd });
      }
      scheduled.sort((a, b) => a.startYmd.localeCompare(b.startYmd) || a.endYmd.localeCompare(b.endYmd));
      return [...scheduled.map((x) => x.id), ...unscheduled];
    }
    return items.map((i) => i.id);
  }, [activeView, activeGroupBy, items, activeSorts.length]);

  const taskTemplatesList = useMemo(
    () => (taskTemplatesQuery.data?.items ?? []).filter((t) => t.kind === 'task'),
    [taskTemplatesQuery.data?.items]
  );
  const customTaskTemplates = useMemo(
    () => taskTemplatesList.filter((t) => !t.isSystem),
    [taskTemplatesList]
  );
  const systemTaskTemplates = useMemo(
    () => taskTemplatesList.filter((t) => t.isSystem),
    [taskTemplatesList]
  );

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
  const fallbackViews: DatabaseViewDto[] =
    views.length > 0
      ? views
      : [
          {
            id: 'fallback-board',
            databaseId: database.id,
            name: 'Kanban Board',
            type: 'board',
            groupByPropertyId: null,
            filtersJson: [],
            sortsJson: [],
            visiblePropertyKeys: [],
            configJson: {},
            position: 'a0'
          },
          {
            id: 'fallback-table',
            databaseId: database.id,
            name: 'Bảng chi tiết',
            type: 'table',
            groupByPropertyId: null,
            filtersJson: [],
            sortsJson: [],
            visiblePropertyKeys: [],
            configJson: {},
            position: 'a1'
          },
          {
            id: 'fallback-list',
            databaseId: database.id,
            name: 'Danh sách',
            type: 'list',
            groupByPropertyId: null,
            filtersJson: [],
            sortsJson: [],
            visiblePropertyKeys: [],
            configJson: {},
            position: 'a2'
          }
        ];

  const parentSpaceName =
    cachedSpacesQuery.data?.items?.find((sp) => sp.id === database.spaceId)?.name ?? 'Không gian';

  const handleCopyDatabaseLink = async () => {
    const ok = await copyTextToClipboard(window.location.href);
    useWorkspaceStore.getState().pushToast({
      message: ok ? 'Đã sao chép liên kết' : 'Không thể sao chép liên kết',
      variant: ok ? 'success' : 'error'
    });
  };

  return (
    <div className="flex min-h-full min-w-0 flex-col">
      <TopBarPortal
        left={
          <nav
            aria-label="Breadcrumb"
            className="flex min-w-0 items-center gap-1 overflow-hidden text-xs text-muted"
          >
            <Link
              to={`/spaces/${database.spaceId}`}
              className="max-w-[90px] sm:max-w-[160px] truncate hover:text-ink hover:underline"
            >
              {parentSpaceName}
            </Link>
            <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-ink">
              {renderNodeIcon(database.icon, 'database', 'h-3.5 w-3.5 shrink-0 text-accent')}
              <span className="truncate">{database.name}</span>
            </span>
          </nav>
        }
        right={
          <>
            <button
              type="button"
              aria-label={isFavorited ? 'Bỏ yêu thích' : 'Thêm vào yêu thích'}
              aria-pressed={isFavorited}
              title={isFavorited ? 'Bỏ yêu thích' : 'Thêm vào yêu thích'}
              disabled={toggleFavoriteMutation.isPending}
              onClick={() => toggleFavoriteMutation.mutate(isFavorited)}
              className={`inline-flex h-9 w-9 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-surface-hover ${
                isFavorited ? 'text-warning' : 'text-muted hover:text-ink'
              }`}
            >
              <Star
                className="h-4 w-4"
                strokeWidth={1.7}
                fill={isFavorited ? 'currentColor' : 'none'}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              aria-label="Sao chép liên kết"
              title="Sao chép liên kết"
              onClick={() => void handleCopyDatabaseLink()}
              className="inline-flex h-9 w-9 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <Link2 className="h-4 w-4" strokeWidth={1.7} aria-hidden="true" />
            </button>
          </>
        }
      />

      <div className="flex min-w-0 flex-1 flex-col px-4 py-6 sm:px-8">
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
              onClick={() => openPropertiesModal(false)}
              className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-lg border border-line bg-bg px-3 py-2 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.6} />
              <span>Quản lý thuộc tính</span>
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

            {/* F12 Split Button: "Tạo mới ▾" */}
            <div className="inline-flex items-stretch rounded-lg bg-accent text-white shadow-xs">
              <button
                type="button"
                disabled={createItemMutation.isPending || applyTaskTemplateMutation.isPending}
                onClick={() => void handleInstantCreateTask()}
                className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-l-lg px-3 py-2 text-xs font-semibold transition-colors hover:bg-accent-hover disabled:opacity-60"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                <span>Tạo mới</span>
              </button>
              <button
                type="button"
                aria-label="Tạo mới từ mẫu"
                aria-haspopup="menu"
                aria-expanded={createMenuOpen}
                onClick={(e) => {
                  const target = e.currentTarget;
                  setCreateMenuAnchor((prev) => (prev ? null : target));
                }}
                className="inline-flex min-h-[36px] sm:min-h-0 items-center justify-center rounded-r-lg border-l border-white/20 px-2 py-2 transition-colors hover:bg-accent-hover"
              >
                <ChevronDown className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* M3b F25 Clean Database Toolbar + Unsaved-View Banner */}
      <DatabaseToolbar
        views={fallbackViews}
        selectedViewId={selectedViewObj?.id ?? `fallback-${activeView}`}
        activeViewType={activeView}
        canWrite={canWrite}
        hasTimelineView={hasTimelineView}
        isCreatingTimeline={createViewMutation.isPending}
        activeFilterCount={activeCompleteFilters.length}
        activeSortCount={activeSorts.length}
        visiblePropertiesCount={resolvedVisibleKeys.length + 1}
        totalPropertiesCount={toggleablePropsCount + 1}
        activeGroupLabel={activeGroupBy?.propertyName ?? null}
        searchText={searchText}
        isViewDirty={isViewDirty}
        isSavingView={updateViewMutation.isPending}
        openPopover={toolbarPopover?.kind ?? null}
        onSelectView={(view) => {
          setToolbarPopover(null);
          if (views.length > 0) {
            handleSelectView(view);
          } else {
            setActiveView(view.type);
          }
        }}
        onOpenViewSettings={(anchorEl) => {
          if (!selectedViewObj) return;
          setToolbarPopover((prev) =>
            prev?.kind === 'view-settings' ? null : { kind: 'view-settings', anchorEl }
          );
        }}
        onOpenCreateView={() => {
          setToolbarPopover(null);
          setViewModalError(null);
          setShowCreateViewModal(true);
        }}
        onCreateTimelineView={() => {
          if (canWrite) {
            createViewMutation.mutate({ name: 'Timeline', type: 'timeline' });
          } else {
            setActiveView('timeline');
          }
        }}
        onToggleFilterPopover={(anchorEl) =>
          setToolbarPopover((prev) => (prev?.kind === 'filter' ? null : { kind: 'filter', anchorEl }))
        }
        onToggleSortPopover={(anchorEl) =>
          setToolbarPopover((prev) => (prev?.kind === 'sort' ? null : { kind: 'sort', anchorEl }))
        }
        onTogglePropertiesPopover={(anchorEl) =>
          setToolbarPopover((prev) =>
            prev?.kind === 'properties' ? null : { kind: 'properties', anchorEl }
          )
        }
        onToggleGroupPopover={(anchorEl) =>
          setToolbarPopover((prev) => (prev?.kind === 'group' ? null : { kind: 'group', anchorEl }))
        }
        onResetManualOrder={() => {
          resetPagination();
          setLocalSorts([]);
        }}
        onChangeSearchText={(next) => {
          resetPagination();
          setSearchText(next);
        }}
        onSaveViewForEveryone={handleSaveViewForEveryone}
        onRevertViewChanges={handleRevertViewChanges}
      />

      {/* M3b Toolbar Popovers */}
      {toolbarPopover?.kind === 'view-settings' && selectedViewObj && (
        <ViewSettingsPopover
          anchorEl={toolbarPopover.anchorEl}
          view={selectedViewObj}
          activeLayout={activeView}
          canWrite={canWrite}
          canDelete={views.length > 1}
          isSaving={updateViewMutation.isPending || createViewMutation.isPending}
          onRename={(nextName) => {
            if (!canWrite) return;
            updateViewMutation.mutate(
              {
                viewId: selectedViewObj.id,
                body: { name: nextName },
                toastMessage: `Đã đổi tên chế độ xem thành "${nextName}"`
              },
              { onSuccess: () => setToolbarPopover(null) }
            );
          }}
          onDuplicate={handleDuplicateActiveView}
          onChangeLayout={(nextLayout) => {
            if (!canWrite) return;
            setActiveView(nextLayout);
            updateViewMutation.mutate({
              viewId: selectedViewObj.id,
              body: { type: nextLayout }
            });
            setToolbarPopover(null);
          }}
          onRequestDelete={() => {
            if (!canWrite) return;
            setConfirmDeleteView(selectedViewObj);
          }}
          onClose={() => setToolbarPopover(null)}
        />
      )}

      {toolbarPopover?.kind === 'filter' && (
        <FilterBuilderPopover
          anchorEl={toolbarPopover.anchorEl}
          filters={localFilters}
          properties={properties}
          statusOptions={statusOptions}
          priorityOptions={priorityOptions}
          members={members}
          onChangeFilters={(nextFilters) => {
            resetPagination();
            setLocalFilters(nextFilters);
          }}
          onClearFilters={() => {
            resetPagination();
            setLocalFilters([]);
          }}
          onClose={() => setToolbarPopover(null)}
        />
      )}

      {toolbarPopover?.kind === 'sort' && (
        <SortBuilderPopover
          anchorEl={toolbarPopover.anchorEl}
          sorts={localSorts}
          properties={properties}
          statusOptions={statusOptions}
          priorityOptions={priorityOptions}
          onChangeSorts={(nextSorts) => {
            resetPagination();
            setLocalSorts(nextSorts);
          }}
          onResetManualOrder={() => {
            resetPagination();
            setLocalSorts([]);
          }}
          onClose={() => setToolbarPopover(null)}
        />
      )}

      {toolbarPopover?.kind === 'properties' && (
        <PropertiesVisibilityPopover
          anchorEl={toolbarPopover.anchorEl}
          properties={properties}
          statusOptions={statusOptions}
          priorityOptions={priorityOptions}
          visiblePropertyKeys={localVisiblePropertyKeys}
          canWrite={canWrite}
          onChangeVisibleKeys={(nextKeys) => setLocalVisiblePropertyKeys(nextKeys)}
          onOpenManageProperties={canWrite ? () => openPropertiesModal(false) : undefined}
          onClose={() => setToolbarPopover(null)}
        />
      )}

      {toolbarPopover?.kind === 'group' && (
        <GroupByPopover
          anchorEl={toolbarPopover.anchorEl}
          viewType={activeView}
          properties={properties}
          groupByPropertyId={localGroupByPropertyId}
          hideEmptyGroups={Boolean(localConfigJson.hideEmptyGroups)}
          hasCollapsedGroups={(localConfigJson.collapsedGroups?.length ?? 0) > 0}
          onChangeGroupBy={(nextPropId) => {
            setLocalGroupByPropertyId(nextPropId);
            setLocalConfigJson((prev) => ({ ...prev, collapsedGroups: [] }));
          }}
          onToggleHideEmptyGroups={(next) => {
            setLocalConfigJson((prev) => ({ ...prev, hideEmptyGroups: next }));
          }}
          onCollapseAllGroups={
            activeGroupBy
              ? () => {
                  setLocalConfigJson((prev) => ({
                    ...prev,
                    collapsedGroups: activeGroupBy.buckets.map((b) => b.key)
                  }));
                }
              : undefined
          }
          onExpandAllGroups={() => {
            setLocalConfigJson((prev) => ({ ...prev, collapsedGroups: [] }));
          }}
          onClose={() => setToolbarPopover(null)}
        />
      )}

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
      <div className="min-h-0 min-w-0 flex-1">
        {activeView === 'board' && (
          <KanbanBoard
            items={items}
            statusOptions={statusOptions}
            priorityOptions={priorityOptions}
            properties={properties}
            members={members}
            visiblePropertyKeys={resolvedVisibleKeys}
            activeGroupBy={activeGroupBy}
            collapsedGroups={localConfigJson.collapsedGroups ?? []}
            hideEmptyGroups={Boolean(localConfigJson.hideEmptyGroups)}
            onToggleGroupCollapse={handleToggleGroupCollapse}
            onShowEmptyGroups={() =>
              setLocalConfigJson((prev) => ({ ...prev, hideEmptyGroups: false }))
            }
            canWrite={canWrite}
            dndDisabled={activeSorts.length > 0}
            sortHint={
              activeSorts.length > 0
                ? 'Kéo thả Kanban tạm khóa khi sắp xếp theo tiêu chí khác. Chọn "Về thứ tự cột" để bật lại.'
                : undefined
            }
            onSelectItem={openSidePeek}
            onQuickCreate={async (title, statusKey) => {
              await createItemMutation.mutateAsync({ title, statusKey, priorityKey: 'medium' });
            }}
            onQuickCreateInBucket={async (title, bucket) => {
              if (!activeGroupBy) {
                await createItemMutation.mutateAsync({
                  title,
                  statusKey: bucket.key,
                  priorityKey: 'medium'
                });
                return;
              }
              const defaults = resolveCreateDefaults();
              const payload = buildQuickCreatePayloadForBucket(
                title,
                activeGroupBy,
                bucket,
                defaults.statusKey,
                defaults.priorityKey
              );
              await createItemMutation.mutateAsync(payload);
            }}
            onMoveItem={(payload) => moveItemMutation.mutate(payload)}
            onMoveToGroup={(item, targetBucket) => {
              if (!activeGroupBy) return;
              const patch = buildGroupPatchForDrop(item, activeGroupBy, targetBucket);
              if (!patch) return;
              inlinePatchMutation.mutate({ itemId: item.id, ...patch });
            }}
            onOpenFullPage={(item) => navigate(`/pages/${item.pageId}`)}
            onChangeStatus={(item, nextStatusKey) =>
              moveItemMutation.mutate({
                itemId: item.id,
                statusKey: nextStatusKey,
                beforeItemId: null,
                afterItemId: null
              })
            }
            onCopyLink={(item) => void handleCopyItemLink(item)}
            onDeleteItem={(item) => deleteItemMutation.mutate(item)}
          />
        )}

        {activeView === 'timeline' && (
          <TimelineView
            items={items}
            statusOptions={statusOptions}
            priorityOptions={priorityOptions}
            properties={properties}
            members={members}
            visiblePropertyKeys={resolvedVisibleKeys}
            canWrite={canWrite}
            showTable={localConfigJson.timelineShowTable ?? true}
            onToggleShowTable={(next) =>
              setLocalConfigJson((prev) => ({ ...prev, timelineShowTable: next }))
            }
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
          <DatabaseTableView
            databaseId={database.id}
            items={items}
            properties={properties}
            statusOptions={statusOptions}
            priorityOptions={priorityOptions}
            members={members}
            visiblePropertyKeys={resolvedVisibleKeys}
            sorts={activeSorts}
            columnWidths={localConfigJson.columnWidths ?? {}}
            columnCalculations={localConfigJson.columnCalculations ?? {}}
            canWrite={canWrite}
            pendingItemIds={pendingItemIds}
            activeTableCell={activeTableCell}
            onToggleCellPopover={(itemId, colKey, anchorEl) => {
              setActiveTableCell((prev) =>
                prev?.itemId === itemId && prev?.colKey === colKey
                  ? null
                  : { itemId, colKey, anchorEl }
              );
            }}
            editingTitleItemId={editingTitleItemId}
            editingTitleDraft={editingTitleDraft}
            onStartEditTitle={(item) => {
              setEditingTitleItemId(item.id);
              setEditingTitleDraft(item.title);
            }}
            onChangeTitleDraft={setEditingTitleDraft}
            onCommitInlineTitle={commitInlineTitle}
            onCancelInlineTitle={() => setEditingTitleItemId(null)}
            onCommitCustomValue={commitTableCustomValue}
            onValidationError={(msg) => setBoardError(msg)}
            onSelectItem={openSidePeek}
            onOpenAddProperty={() => openPropertiesModal(true)}
            tableAddingRow={tableAddingRow}
            tableNewTitle={tableNewTitle}
            onStartTableInlineCreate={() => {
              tableCreateGuardRef.current = false;
              setTableNewTitle('');
              setTableAddingRow(true);
            }}
            onChangeTableNewTitle={setTableNewTitle}
            onCommitTableInlineCreate={commitTableInlineCreate}
            onCancelTableInlineCreate={() => {
              tableCreateGuardRef.current = true;
              setTableAddingRow(false);
              setTableNewTitle('');
              queueMicrotask(() => {
                tableCreateGuardRef.current = false;
              });
            }}
            onChangeColumnWidth={(colKey, widthPx) => {
              setLocalConfigJson((prev) => ({
                ...prev,
                columnWidths: {
                  ...(prev.columnWidths ?? {}),
                  [colKey]: clampColumnWidth(widthPx)
                }
              }));
            }}
            onResetColumnWidth={(colKey) => {
              setLocalConfigJson((prev) => {
                if (!prev.columnWidths || !(colKey in prev.columnWidths)) return prev;
                const nextWidths = { ...prev.columnWidths };
                delete nextWidths[colKey];
                return { ...prev, columnWidths: nextWidths };
              });
            }}
            onChangeColumnCalculation={(colKey, mode: DatabaseColumnCalculation) => {
              setLocalConfigJson((prev) => {
                const nextCalcs = { ...(prev.columnCalculations ?? {}) };
                if (mode === 'none') {
                  delete nextCalcs[colKey];
                } else {
                  nextCalcs[colKey] = mode;
                }
                return { ...prev, columnCalculations: nextCalcs };
              });
            }}
            onSortColumn={(colKey, direction) => {
              resetPagination();
              setLocalSorts([{ propertyKey: colKey, direction }]);
            }}
            onHideColumn={(colKey) => {
              const nextVisible = resolvedVisibleKeys.filter((k) => k !== colKey);
              setLocalVisiblePropertyKeys(serializeVisiblePropertyKeys(nextVisible, properties));
            }}
            onRenameProperty={(propertyId, nextName) => {
              if (!canWrite) return;
              return updatePropertyMutation.mutateAsync({ propertyId, name: nextName });
            }}
            onRequestDeleteProperty={(prop) => {
              if (!canWrite) return;
              setConfirmDeleteProp(prop);
            }}
            selectedRowIds={selectedRowIds}
            onChangeSelectedRowIds={setSelectedRowIds}
            onBulkUpdateStatus={(itemIds, statusKey) => {
              if (!canWrite) return;
              bulkUpdateMutation.mutate({ itemIds, statusKey });
            }}
            onBulkUpdatePriority={(itemIds, priorityKey) => {
              if (!canWrite) return;
              bulkUpdateMutation.mutate({ itemIds, priorityKey });
            }}
            onBulkUpdateAssignee={(itemIds, assigneeId) => {
              if (!canWrite) return;
              bulkUpdateMutation.mutate({ itemIds, assigneeId });
            }}
            onRequestBulkDelete={(itemIds) => {
              if (!canWrite) return;
              setConfirmBulkDeleteIds(itemIds);
            }}
            isBulkPending={bulkUpdateMutation.isPending || bulkDeleteMutation.isPending}
          />
        )}

        {activeView === 'list' && (
          <DatabaseListView
            items={items}
            properties={properties}
            statusOptions={statusOptions}
            priorityOptions={priorityOptions}
            members={members}
            visiblePropertyKeys={resolvedVisibleKeys}
            activeGroupBy={activeGroupBy}
            collapsedGroups={localConfigJson.collapsedGroups ?? []}
            hideEmptyGroups={Boolean(localConfigJson.hideEmptyGroups)}
            onToggleGroupCollapse={handleToggleGroupCollapse}
            onShowEmptyGroups={() =>
              setLocalConfigJson((prev) => ({ ...prev, hideEmptyGroups: false }))
            }
            onSelectItem={openSidePeek}
          />
        )}

        {activeView === 'calendar' && (
          <CalendarView
            items={items}
            properties={properties}
            statusOptions={statusOptions}
            priorityOptions={priorityOptions}
            members={members}
            visiblePropertyKeys={resolvedVisibleKeys}
            canWrite={canWrite}
            calendarMode={localConfigJson.calendarMode ?? 'month'}
            onChangeCalendarMode={(nextMode) =>
              setLocalConfigJson((prev) => ({ ...prev, calendarMode: nextMode }))
            }
            onSelectItem={openSidePeek}
            onRescheduleItem={
              canWrite
                ? (item, patch) =>
                    inlinePatchMutation.mutateAsync({
                      itemId: item.id,
                      rowVersion: item.rowVersion,
                      ...(patch.startDate !== undefined ? { startDate: patch.startDate } : {}),
                      ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {})
                    })
                : undefined
            }
            onQuickCreateOnDate={
              canWrite
                ? async (title, dateIso) => {
                    const defaults = resolveCreateDefaults();
                    await createItemMutation.mutateAsync({
                      title,
                      statusKey: defaults.statusKey,
                      priorityKey: defaults.priorityKey,
                      assigneeId: defaults.assigneeId,
                      startDate: dateIso,
                      dueDate: dateIso
                    });
                  }
                : undefined
            }
          />
        )}

        {activeView === 'gallery' && (
          <GalleryView
            items={items}
            properties={properties}
            statusOptions={statusOptions}
            priorityOptions={priorityOptions}
            members={members}
            visiblePropertyKeys={resolvedVisibleKeys}
            canWrite={canWrite}
            galleryCover={localConfigJson.galleryCover ?? 'cover'}
            onChangeGalleryCover={(nextCover) =>
              setLocalConfigJson((prev) => ({ ...prev, galleryCover: nextCover }))
            }
            onSelectItem={openSidePeek}
            onQuickCreate={
              canWrite
                ? async (title) => {
                    const defaults = resolveCreateDefaults();
                    await createItemMutation.mutateAsync({
                      title,
                      statusKey: defaults.statusKey,
                      priorityKey: defaults.priorityKey,
                      assigneeId: defaults.assigneeId
                    });
                  }
                : undefined
            }
          />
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

      {/* F12 Split "Tạo mới ▾" Task Template Menu */}
      {canWrite && createMenuAnchor && (
        <AnchoredPopover
          anchorEl={createMenuAnchor}
          onClose={() => setCreateMenuAnchor(null)}
          width={272}
          align="right"
        >
          <div role="menu" aria-label="Tạo mới từ mẫu" className="space-y-1 text-xs">
            {taskTemplatesQuery.isLoading ? (
              <div className="flex items-center gap-2 px-2.5 py-2 text-muted">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                <span>Đang tải mẫu công việc...</span>
              </div>
            ) : taskTemplatesList.length === 0 ? (
              <p className="px-2.5 py-2 text-muted">Chưa có mẫu công việc nào.</p>
            ) : (
              <div className="max-h-64 space-y-1 overflow-y-auto">
                {customTaskTemplates.length > 0 && (
                  <div className="space-y-0.5">
                    <p className="px-2.5 pt-1 text-[11px] font-medium text-muted">
                      Mẫu của Workspace
                    </p>
                    {customTaskTemplates.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        role="menuitem"
                        disabled={applyTaskTemplateMutation.isPending}
                        onClick={() => applyTaskTemplateMutation.mutate(tpl)}
                        className="flex min-h-[36px] sm:min-h-[30px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-ink transition-colors hover:bg-surface-hover disabled:opacity-50"
                      >
                        <LayoutTemplate className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={1.6} />
                        <span className="truncate font-medium">{tpl.name}</span>
                      </button>
                    ))}
                  </div>
                )}

                {systemTaskTemplates.length > 0 && (
                  <div className="space-y-0.5">
                    <p className="px-2.5 pt-1 text-[11px] font-medium text-muted">
                      Mẫu chuẩn hệ thống
                    </p>
                    {systemTaskTemplates.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        role="menuitem"
                        disabled={applyTaskTemplateMutation.isPending}
                        onClick={() => applyTaskTemplateMutation.mutate(tpl)}
                        className="flex min-h-[36px] sm:min-h-[30px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-ink transition-colors hover:bg-surface-hover disabled:opacity-50"
                      >
                        <LayoutTemplate className="h-3.5 w-3.5 shrink-0 text-muted" strokeWidth={1.6} />
                        <span className="truncate font-medium">{tpl.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="border-t border-line pt-1">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setCreateMenuAnchor(null);
                  setShowTemplateGallery(true);
                }}
                className="flex min-h-[36px] sm:min-h-[30px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium text-accent transition-colors hover:bg-surface-hover"
              >
                <LayoutTemplate className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
                <span>Mở kho mẫu</span>
              </button>
            </div>
          </div>
        </AnchoredPopover>
      )}

      {/* F10 Active Table Cell Portal Popover */}
      {activeView === 'table' && activeTableCell && (() => {
        const targetItem = items.find((i) => i.id === activeTableCell.itemId);
        if (!targetItem || !canWrite || targetItem.isLocked) return null;
        const closeTablePopover = () => setActiveTableCell(null);

        if (activeTableCell.colKey === 'status') {
          return (
            <SelectOptionPopover
              anchorEl={activeTableCell.anchorEl}
              options={statusOptions}
              value={targetItem.statusKey}
              allowClear={false}
              ariaLabel={`Chọn trạng thái cho ${targetItem.title}`}
              onSelect={(key) => {
                if (!key) return;
                inlinePatchMutation.mutate({
                  itemId: targetItem.id,
                  rowVersion: targetItem.rowVersion,
                  statusKey: key
                });
              }}
              onClose={closeTablePopover}
            />
          );
        }

        if (activeTableCell.colKey === 'priority') {
          return (
            <SelectOptionPopover
              anchorEl={activeTableCell.anchorEl}
              options={priorityOptions}
              value={targetItem.priorityKey}
              allowClear={false}
              ariaLabel={`Chọn độ ưu tiên cho ${targetItem.title}`}
              onSelect={(key) => {
                if (!key) return;
                inlinePatchMutation.mutate({
                  itemId: targetItem.id,
                  rowVersion: targetItem.rowVersion,
                  priorityKey: key
                });
              }}
              onClose={closeTablePopover}
            />
          );
        }

        if (activeTableCell.colKey === 'assignee') {
          return (
            <PersonPopover
              anchorEl={activeTableCell.anchorEl}
              members={members}
              value={targetItem.assigneeId ?? null}
              ariaLabel={`Chọn người phụ trách cho ${targetItem.title}`}
              onSelect={(userId) =>
                inlinePatchMutation.mutate({
                  itemId: targetItem.id,
                  rowVersion: targetItem.rowVersion,
                  assigneeId: userId
                })
              }
              onClose={closeTablePopover}
            />
          );
        }

        if (activeTableCell.colKey === 'startDate') {
          return (
            <DatePopover
              anchorEl={activeTableCell.anchorEl}
              value={targetItem.startDate ?? null}
              ariaLabel={`Chọn ngày bắt đầu cho ${targetItem.title}`}
              onChange={(nextStart) => {
                if (nextStart && targetItem.dueDate && Date.parse(nextStart) > Date.parse(targetItem.dueDate)) {
                  setBoardError('Ngày bắt đầu không thể sau hạn hoàn thành.');
                  return false;
                }
                setBoardError(null);
                inlinePatchMutation.mutate({
                  itemId: targetItem.id,
                  rowVersion: targetItem.rowVersion,
                  startDate: nextStart
                });
                return true;
              }}
              onClose={closeTablePopover}
            />
          );
        }

        if (activeTableCell.colKey === 'dueDate') {
          return (
            <DatePopover
              anchorEl={activeTableCell.anchorEl}
              value={targetItem.dueDate ?? null}
              ariaLabel={`Chọn hạn hoàn thành cho ${targetItem.title}`}
              onChange={(nextDue) => {
                if (nextDue && targetItem.startDate && Date.parse(targetItem.startDate) > Date.parse(nextDue)) {
                  setBoardError('Hạn hoàn thành phải từ ngày bắt đầu trở đi.');
                  return false;
                }
                setBoardError(null);
                inlinePatchMutation.mutate({
                  itemId: targetItem.id,
                  rowVersion: targetItem.rowVersion,
                  dueDate: nextDue
                });
                return true;
              }}
              onClose={closeTablePopover}
            />
          );
        }

        if (activeTableCell.colKey.startsWith('custom:')) {
          const propKey = activeTableCell.colKey.slice('custom:'.length);
          const prop = customProps.find((p) => p.key === propKey);
          if (!prop) return null;
          const customMap = extractCustomValuesMap(targetItem.customValues, properties);
          const val = customMap[prop.key];

          if (prop.type === 'select' || prop.type === 'status') {
            return (
              <SelectOptionPopover
                anchorEl={activeTableCell.anchorEl}
                options={prop.configJson.options ?? []}
                value={typeof val === 'string' ? val : null}
                allowClear={true}
                ariaLabel={`Chọn ${prop.name} cho ${targetItem.title}`}
                onSelect={(key) => void commitTableCustomValue(targetItem, prop, key).catch(() => undefined)}
                onClose={closeTablePopover}
              />
            );
          }

          if (prop.type === 'multi_select') {
            const selected = Array.isArray(val) ? (val as string[]) : [];
            const isRowBusyOrLocked = pendingItemIds.has(targetItem.id) || targetItem.isLocked;
            return (
              <MultiSelectPopover
                anchorEl={activeTableCell.anchorEl}
                options={prop.configJson.options ?? []}
                values={selected}
                ariaLabel={`Chọn ${prop.name} cho ${targetItem.title}`}
                disabled={isRowBusyOrLocked}
                onToggle={(key) => {
                  if (
                    pendingItemIds.has(targetItem.id) ||
                    pendingItemIdsRef.current.has(targetItem.id) ||
                    targetItem.isLocked
                  ) {
                    return;
                  }
                  pendingItemIdsRef.current.add(targetItem.id);
                  const next = selected.includes(key)
                    ? selected.filter((k) => k !== key)
                    : [...selected, key];
                  void commitTableCustomValue(targetItem, prop, next).catch(() => undefined);
                }}
                onClose={closeTablePopover}
              />
            );
          }

          if (prop.type === 'person') {
            return (
              <PersonPopover
                anchorEl={activeTableCell.anchorEl}
                members={members}
                value={typeof val === 'string' ? val : null}
                ariaLabel={`Chọn ${prop.name} cho ${targetItem.title}`}
                onSelect={(userId) => void commitTableCustomValue(targetItem, prop, userId).catch(() => undefined)}
                onClose={closeTablePopover}
              />
            );
          }

          if (prop.type === 'date') {
            return (
              <DatePopover
                anchorEl={activeTableCell.anchorEl}
                value={typeof val === 'string' ? val : null}
                ariaLabel={`Chọn ${prop.name} cho ${targetItem.title}`}
                onChange={(nextIso) => {
                  void commitTableCustomValue(targetItem, prop, nextIso).catch(() => undefined);
                  return true;
                }}
                onClose={closeTablePopover}
              />
            );
          }
        }

        return null;
      })()}

      {/* Create View Modal */}
      {showCreateViewModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Tạo chế độ xem mới"
          className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-[var(--color-backdrop)] p-4"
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
                <option value="calendar">Lịch (Calendar)</option>
                <option value="gallery">Thư viện (Gallery)</option>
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
          className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-[var(--color-backdrop)] p-4"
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
                    ref={newPropNameInputRef}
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
          className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-[var(--color-backdrop)] p-4"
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
          className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-[var(--color-backdrop)] p-4"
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
          className="fixed inset-0 z-[65] flex items-center justify-center overflow-y-auto bg-[var(--color-backdrop)] p-4"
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

      {/* Confirm Bulk Delete Modal */}
      {confirmBulkDeleteIds && confirmBulkDeleteIds.length > 0 && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Xác nhận xóa hàng loạt"
          className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-[var(--color-backdrop)] p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setConfirmBulkDeleteIds(null);
          }}
        >
          <div
            ref={confirmBulkDeleteRef}
            className="w-full max-w-md rounded-xl border border-line bg-bg p-5 shadow-xl space-y-4"
          >
            <h2 className="text-base font-semibold text-ink">
              Chuyển {confirmBulkDeleteIds.length} mục vào thùng rác?
            </h2>
            <p className="text-sm text-muted">
              Các công việc không bị khóa sẽ được chuyển vào thùng rác. Bạn vẫn có thể khôi phục chúng trong mục Thùng rác.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmBulkDeleteIds(null)}
                className="min-h-[36px] sm:min-h-0 rounded-lg border border-line px-3.5 py-2 text-xs font-medium text-muted hover:bg-surface-hover"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={bulkDeleteMutation.isPending}
                onClick={() => bulkDeleteMutation.mutate(confirmBulkDeleteIds)}
                className="min-h-[36px] sm:min-h-0 rounded-lg bg-danger px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
              >
                {bulkDeleteMutation.isPending ? 'Đang xóa...' : 'Xác nhận xóa'}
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
          orderedItemIds={orderedVisibleItemIds}
          onSelectItem={openSidePeek}
          onAddProperty={canWrite ? () => openPropertiesModal(true) : undefined}
          externalModalOpen={
            showPropsModal ||
            showCreateViewModal ||
            showSettingsModal ||
            Boolean(confirmDeleteView) ||
            Boolean(confirmDeleteProp) ||
            Boolean(confirmBulkDeleteIds) ||
            showTemplateGallery
          }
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
    </div>
  );
}
