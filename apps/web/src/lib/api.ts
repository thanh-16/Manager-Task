import type {
  ActivityEntityType,
  ActivityListResponse,
  ActivityLogDto,
  AddFavoriteRequest,
  AdminResetPasswordRequest,
  ApplyTemplateRequest,
  BulkDeleteItemsRequest,
  BulkDeleteItemsResponse,
  BulkUpdateItemsRequest,
  BulkUpdateItemsResponse,
  ChangePasswordRequest,
  CreateApiKeyRequest,
  CreateCommentRequest,
  CreateDatabaseItemRequest,
  CreateDatabaseRequest,
  CreatePageRequest,
  CreatePageVersionRequest,
  CreatePropertyRequest,
  CreateSpaceRequest,
  CreateTemplateRequest,
  CreateViewRequest,
  CustomValuesMap,
  DatabaseColumnCalculation,
  DatabasePropertyType,
  DatabaseViewConfig,
  DatabaseViewFilter,
  DatabaseViewSort,
  DatabaseViewType,
  FavoriteItemDto,
  FavoriteTargetType,
  LockPageRequest,
  LoginRequest,
  MarkAllNotificationsReadResponse,
  MarkNotificationReadRequest,
  MoveDatabaseItemRequest,
  MovePageRequest,
  NotificationActorDto,
  NotificationDto,
  NotificationType,
  NotificationsListResponse,
  PageFontFamily,
  PageVersionDetailDto,
  PageVersionSnapshotReason,
  PageVersionSummaryDto,
  PageVersionsListResponse,
  ProblemDetails,
  RegisterUserRequest,
  ResolveCommentRequest,
  RestorePageVersionResponse,
  SearchKind,
  SwitchWorkspaceRequest,
  TemplateKind,
  TipTapDoc,
  UnreadCountResponse,
  UpdateCommentRequest,
  UpdateDatabaseItemRequest,
  UpdateDatabaseRequest,
  UpdateMemberRequest,
  UpdatePageRequest,
  UpdateProfileRequest,
  UpdatePropertyRequest,
  UpdateSpaceRequest,
  UpdateViewRequest,
  UpdateWorkspaceRequest,
  UploadDto,
  WorkspaceRole,
  WorkspaceTemplateDto
} from '@teamdesk/shared';
export type { UploadDto };
import { useWorkspaceStore } from '../store/useWorkspaceStore';

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MUTATING_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

const TAB_CLIENT_ID: string =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export function getTabClientId(): string {
  return TAB_CLIENT_ID;
}

function isUnauthorizedExempt(reqPath: string, method: string, errorCode?: string): boolean {
  if (
    reqPath === '/api/v1/auth/login' ||
    reqPath === '/api/v1/auth/session' ||
    reqPath === '/api/v1/auth/logout'
  ) {
    return true;
  }
  if (reqPath === '/api/v1/auth/me' && method === 'GET') {
    return true;
  }
  // Wrong current password on PATCH /api/v1/auth/password returns 401 INVALID_CREDENTIALS and must surface inline instead of logging the user out
  if (reqPath === '/api/v1/auth/password' && method === 'PATCH' && errorCode === 'INVALID_CREDENTIALS') {
    return true;
  }
  return false;
}

function buildRequestSignal(callerSignal?: AbortSignal | null): AbortSignal | undefined {
  if (typeof AbortSignal === 'undefined' || typeof AbortSignal.timeout !== 'function') {
    return callerSignal ?? undefined;
  }
  const timeoutSignal = AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS);
  if (!callerSignal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([callerSignal, timeoutSignal]);
  }
  const controller = new AbortController();
  const forward = (src: AbortSignal) => {
    if (!controller.signal.aborted) {
      controller.abort(src.reason);
    }
  };
  if (callerSignal.aborted) {
    forward(callerSignal);
    return controller.signal;
  }
  callerSignal.addEventListener('abort', () => forward(callerSignal), { once: true });
  timeoutSignal.addEventListener('abort', () => forward(timeoutSignal), { once: true });
  return controller.signal;
}

let unauthorizedHandler: (() => void) | null = null;
let queryCacheClearer: (() => void) | null = null;
let handling401 = false;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export function setQueryCacheClearer(clearer: (() => void) | null): void {
  queryCacheClearer = clearer;
}

export function clearAppQueryCache(): void {
  queryCacheClearer?.();
}

function extractRequestPathname(path: string): string {
  if (/^https?:\/\//i.test(path)) {
    try {
      return new URL(path).pathname;
    } catch {
      return path.split('?')[0] ?? path;
    }
  }
  return path.split('?')[0] ?? path;
}

function triggerGlobalUnauthorized(): void {
  if (handling401) return;
  handling401 = true;
  try {
    if (unauthorizedHandler) {
      unauthorizedHandler();
    } else {
      useWorkspaceStore.getState().resetWorkspaceState();
      queryCacheClearer?.();
    }
  } finally {
    void Promise.resolve().then(() => {
      handling401 = false;
    });
  }
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly errorCode: string;
  public readonly traceId?: string;
  public readonly problem?: ProblemDetails & { currentRowVersion?: number };

  constructor(
    status: number,
    message: string,
    errorCode: string,
    problem?: ProblemDetails & { currentRowVersion?: number }
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.errorCode = errorCode;
    this.traceId = problem?.traceId;
    this.problem = problem;
  }
}

export async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const headers = new Headers(init?.headers);
  const isFormData = typeof FormData !== 'undefined' && init?.body instanceof FormData;
  if (init?.body && !isFormData && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (MUTATING_METHODS.has(method) && !headers.has('X-Client-Id')) {
    headers.set('X-Client-Id', TAB_CLIENT_ID);
  }

  const signal = buildRequestSignal(init?.signal);

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
    ...(signal ? { signal } : {}),
    credentials: 'include'
  });

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!res.ok) {
    const problem = parsed as (ProblemDetails & { currentRowVersion?: number }) | null;
    if (res.status === 401) {
      const reqPath = extractRequestPathname(path);
      if (!isUnauthorizedExempt(reqPath, method, problem?.errorCode)) {
        triggerGlobalUnauthorized();
      }
    }

    throw new ApiClientError(
      res.status,
      problem?.detail || `Request failed with status ${res.status}`,
      problem?.errorCode || 'HTTP_ERROR',
      problem || undefined
    );
  }

  return parsed as T;
}

// ---- Typed DTO Interfaces ----
export interface AuthSession {
  token?: string;
  user: {
    id: string;
    email: string;
    displayName: string;
    avatarUrl?: string | null;
  };
  workspace: {
    id: string;
    name: string;
    slug: string;
  };
  role: WorkspaceRole;
}

export interface WorkspaceSummaryDto {
  id: string;
  name: string;
  slug: string;
  role: WorkspaceRole;
  joinedAt: string;
  isCurrent: boolean;
}

export interface SpaceDto {
  id: string;
  workspaceId: string;
  name: string;
  slug: string;
  icon: string;
  isPrivate: boolean;
  position: string;
  createdAt?: string;
  memberUserIds?: string[];
}

export interface SidebarPageDto {
  id: string;
  spaceId: string;
  parentPageId: string | null;
  title: string;
  icon: string | null;
  position: string;
  isLocked: boolean;
  rowVersion: number;
  updatedAt: string;
}

export interface SidebarDatabaseDto {
  id: string;
  workspaceId?: string;
  spaceId: string;
  hostPageId: string | null;
  name: string;
  icon: string;
  description?: string;
  position: string;
  updatedAt?: string;
}

export interface PageDetailDto {
  page: {
    id: string;
    workspaceId: string;
    spaceId: string;
    parentPageId: string | null;
    title: string;
    icon: string | null;
    coverImage?: string | null;
    coverPosition?: number;
    fullWidth?: boolean;
    smallText?: boolean;
    fontFamily?: PageFontFamily;
    position: string;
    contentJson: TipTapDoc;
    plainText: string;
    isLocked: boolean;
    rowVersion: number;
    deletedAt?: string | null;
    updatedAt: string;
    createdAt: string;
  };
  breadcrumbs: Array<{ id: string; title: string; icon: string | null }>;
  children: Array<{ id: string; title: string; icon: string | null; position: string }>;
  hostedDatabases?: SidebarDatabaseDto[];
  databaseItem: {
    id: string;
    databaseId: string;
    statusKey: string;
    priorityKey: string;
    assigneeId: string | null;
    startDate?: string | null;
    dueDate: string | null;
    rowVersion: number;
    customValues?: CustomValuesMap;
  } | null;
  databaseProperties?: DatabasePropertyDto[];
}

export interface SelectOptionDto {
  key: string;
  label: string;
  color: 'slate' | 'blue' | 'amber' | 'purple' | 'emerald' | 'rose';
}

export interface DatabasePropertyDto {
  id: string;
  databaseId: string;
  key: string;
  name: string;
  type: DatabasePropertyType;
  configJson: { options?: SelectOptionDto[]; [key: string]: unknown };
  position: string;
  isSystem: boolean;
}

export interface DatabaseViewDto {
  id: string;
  databaseId: string;
  name: string;
  type: DatabaseViewType;
  groupByPropertyId?: string | null;
  filtersJson?: DatabaseViewFilter[];
  sortsJson?: DatabaseViewSort[];
  visiblePropertyKeys?: string[];
  configJson?: DatabaseViewConfig;
  position: string;
}

export interface DatabaseItemSummaryDto {
  id: string;
  databaseId: string;
  pageId: string;
  title: string;
  icon: string | null;
  isLocked: boolean;
  pageRowVersion: number;
  statusKey: string;
  priorityKey: string;
  assigneeId: string | null;
  assignee: { id: string; displayName: string; email: string } | null;
  startDate?: string | null;
  dueDate: string | null;
  position: string;
  rowVersion: number;
  openCommentCount: number;
  customValues?: CustomValuesMap;
  createdAt: string;
  updatedAt: string;
}

export type AppliedPagePayload = PageDetailDto['page'] | PageDetailDto;

export type ApplyTemplateResponse =
  | { kind: 'page'; page: AppliedPagePayload }
  | { kind: 'task'; item: DatabaseItemSummaryDto; page: AppliedPagePayload };

export function extractAppliedPageId(res: ApplyTemplateResponse): string | null {
  const raw = res.page;
  if (!raw || typeof raw !== 'object') return null;
  if ('id' in raw && typeof raw.id === 'string') return raw.id;
  if ('page' in raw && raw.page && typeof raw.page.id === 'string') return raw.page.id;
  return null;
}

export type {
  WorkspaceTemplateDto,
  TemplateKind,
  DatabaseViewType,
  DatabaseViewConfig,
  DatabaseColumnCalculation,
  SearchKind,
  BulkUpdateItemsRequest,
  BulkUpdateItemsResponse,
  BulkDeleteItemsRequest,
  BulkDeleteItemsResponse,
  FavoriteItemDto,
  FavoriteTargetType,
  PageFontFamily,
  NotificationType,
  NotificationActorDto,
  NotificationDto,
  NotificationsListResponse,
  UnreadCountResponse,
  MarkNotificationReadRequest,
  MarkAllNotificationsReadResponse,
  ActivityEntityType,
  ActivityLogDto,
  ActivityListResponse,
  PageVersionSnapshotReason,
  CreatePageVersionRequest,
  PageVersionSummaryDto,
  PageVersionDetailDto,
  PageVersionsListResponse,
  RestorePageVersionResponse
};

export interface DatabasePayloadDto {
  database: SidebarDatabaseDto;
  properties: DatabasePropertyDto[];
  views: DatabaseViewDto[];
  items: DatabaseItemSummaryDto[];
  total?: number;
  limit?: number;
  offset?: number;
  nextCursor?: string | null;
  hasMore?: boolean;
}

export interface DatabaseItemDetailDto extends DatabaseItemSummaryDto {
  contentJson: TipTapDoc;
}

export interface CommentDto {
  id: string;
  pageId: string;
  parentCommentId: string | null;
  body: string;
  isResolved: boolean;
  anchorId?: string | null;
  anchorText?: string | null;
  anchorFrom?: number | null;
  anchorTo?: number | null;
  createdAt: string;
  updatedAt: string;
  author: {
    id: string;
    displayName: string;
    email: string;
  };
}

export interface MemberDto {
  userId: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  isActive: boolean;
  role: WorkspaceRole;
  joinedAt: string;
}

export interface ApiKeyDto {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  createdByName?: string;
}

export interface SearchHitDto {
  kind: 'page' | 'task' | 'database';
  pageId: string | null;
  spaceId: string;
  spaceName?: string | null;
  itemId: string | null;
  databaseId: string | null;
  databaseName?: string | null;
  statusKey: string | null;
  title: string;
  icon: string | null;
  snippet: string;
  updatedAt: string;
}

export interface TrashItemDto {
  id: string;
  spaceId: string;
  title: string;
  icon: string | null;
  deletedAt: string;
  updatedAt: string;
  databaseItemId: string | null;
  databaseId: string | null;
}

export interface TrashDatabaseDto {
  id: string;
  spaceId: string;
  hostPageId: string | null;
  name: string;
  icon: string;
  description?: string;
  deletedAt: string;
  updatedAt: string;
}

export interface SpaceTreeDto {
  space: SpaceDto;
  pages: SidebarPageDto[];
  databases: SidebarDatabaseDto[];
  memberUserIds?: string[];
}

export interface DatabaseQueryParams {
  status?: string;
  priority?: string;
  assigneeId?: string;
  q?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
  cursor?: string;
  filters?: DatabaseViewFilter[];
  sorts?: DatabaseViewSort[];
  viewId?: string;
}

export interface SearchOptions {
  spaceId?: string;
  kind?: SearchKind;
  titleOnly?: boolean;
}

export interface ListMembersParams {
  limit?: number;
  offset?: number;
  q?: string;
  includeInactive?: boolean;
}

export interface ListApiKeysParams {
  limit?: number;
  offset?: number;
  includeRevoked?: boolean;
}

function buildQueryString(params?: Record<string, string | number | boolean | undefined>): string {
  if (!params) return '';
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      sp.set(k, String(v));
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

// ---- Typed API Client Methods ----
export const api = {
  // Auth & Workspace & Members
  getSession: () =>
    apiRequest<{ authenticated: boolean; session: AuthSession | null }>('/api/v1/auth/session'),
  login: (body: LoginRequest) =>
    apiRequest<AuthSession>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  logout: () => apiRequest<{ ok: boolean }>('/api/v1/auth/logout', { method: 'POST' }),
  getMe: () => apiRequest<AuthSession>('/api/v1/auth/me'),
  updateProfile: (body: UpdateProfileRequest) =>
    apiRequest<{ user: AuthSession['user'] }>('/api/v1/auth/me', {
      method: 'PATCH',
      body: JSON.stringify(body)
    }),
  changePassword: (body: ChangePasswordRequest) =>
    apiRequest<{ ok: boolean; token?: string }>('/api/v1/auth/password', {
      method: 'PATCH',
      body: JSON.stringify(body)
    }),
  listWorkspaces: () => apiRequest<{ items: WorkspaceSummaryDto[] }>('/api/v1/auth/workspaces'),
  switchWorkspace: (body: SwitchWorkspaceRequest) =>
    apiRequest<AuthSession>('/api/v1/auth/switch-workspace', {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  updateWorkspace: (body: UpdateWorkspaceRequest) =>
    apiRequest<{ workspace: AuthSession['workspace'] }>('/api/v1/workspace', {
      method: 'PATCH',
      body: JSON.stringify(body)
    }),
  listMembers: (params?: ListMembersParams) =>
    apiRequest<{
      items: MemberDto[];
      total?: number;
      limit?: number;
      offset?: number;
      hasMore?: boolean;
    }>(`/api/v1/members${buildQueryString(params as Record<string, string | number | boolean | undefined>)}`),
  createMember: (body: RegisterUserRequest) =>
    apiRequest<{ member: MemberDto; existingUserAdded?: boolean }>('/api/v1/members', {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  updateMember: (userId: string, body: UpdateMemberRequest) =>
    apiRequest<{ member: MemberDto }>(`/api/v1/members/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify(body)
    }),
  updateMemberRole: (userId: string, role: WorkspaceRole) =>
    apiRequest<{ userId: string; role: WorkspaceRole }>(`/api/v1/members/${userId}/role`, {
      method: 'PATCH',
      body: JSON.stringify({ role })
    }),
  resetMemberPassword: (userId: string, body: AdminResetPasswordRequest) =>
    apiRequest<{ ok: boolean; userId?: string }>(`/api/v1/members/${userId}/reset-password`, {
      method: 'POST',
      body: JSON.stringify(body)
    }),

  // Spaces
  listSpaces: () => apiRequest<{ items: SpaceDto[] }>('/api/v1/spaces'),
  createSpace: (body: CreateSpaceRequest) =>
    apiRequest<{ space: SpaceDto }>('/api/v1/spaces', {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  updateSpace: (spaceId: string, body: UpdateSpaceRequest) =>
    apiRequest<{ space: SpaceDto }>(`/api/v1/spaces/${spaceId}`, {
      method: 'PATCH',
      body: JSON.stringify(body)
    }),
  deleteSpace: (spaceId: string) =>
    apiRequest<{ ok: boolean; id?: string }>(`/api/v1/spaces/${spaceId}`, {
      method: 'DELETE'
    }),
  getSpaceTree: (spaceId: string) => apiRequest<SpaceTreeDto>(`/api/v1/spaces/${spaceId}/tree`),

  // Pages & Trash
  createPage: (body: CreatePageRequest) =>
    apiRequest<{ page: PageDetailDto['page'] }>('/api/v1/pages', {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  getPage: (pageId: string) => apiRequest<PageDetailDto>(`/api/v1/pages/${pageId}`),
  updatePage: (pageId: string, body: UpdatePageRequest, init?: Pick<RequestInit, 'keepalive'>) =>
    apiRequest<{ page: PageDetailDto['page'] }>(`/api/v1/pages/${pageId}`, {
      ...init,
      method: 'PATCH',
      body: JSON.stringify(body)
    }),
  lockPage: (pageId: string, body: LockPageRequest) =>
    apiRequest<{ page: PageDetailDto['page'] }>(`/api/v1/pages/${pageId}/lock`, {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  movePage: (pageId: string, body: MovePageRequest) =>
    apiRequest<{ page: PageDetailDto['page'] }>(`/api/v1/pages/${pageId}/move`, {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  duplicatePage: (pageId: string) =>
    apiRequest<{ page: PageDetailDto['page'] }>(`/api/v1/pages/${pageId}/duplicate`, {
      method: 'POST'
    }),
  deletePage: (pageId: string) =>
    apiRequest<{ ok: boolean; id: string; deletedAt: string }>(`/api/v1/pages/${pageId}`, {
      method: 'DELETE'
    }),
  listTrash: () =>
    apiRequest<{ items: TrashItemDto[]; databases?: TrashDatabaseDto[] }>('/api/v1/trash'),
  restorePage: (pageId: string) =>
    apiRequest<{ page: PageDetailDto['page'] }>(`/api/v1/pages/${pageId}/restore`, {
      method: 'POST'
    }),
  permanentDeletePage: (pageId: string) =>
    apiRequest<{ ok: boolean; id: string }>(`/api/v1/pages/${pageId}/permanent`, {
      method: 'DELETE'
    }),
  restoreDatabase: (databaseId: string) =>
    apiRequest<{ database: SidebarDatabaseDto; restoredItemCount?: number }>(
      `/api/v1/databases/${databaseId}/restore`,
      {
        method: 'POST'
      }
    ),
  permanentDeleteDatabase: (databaseId: string) =>
    apiRequest<{ ok: boolean; id: string }>(`/api/v1/databases/${databaseId}/permanent`, {
      method: 'DELETE'
    }),
  emptyTrash: () =>
    apiRequest<{ ok: boolean; deletedCount?: number }>('/api/v1/trash', {
      method: 'DELETE'
    }),

  // Comments
  listComments: (pageId: string, params?: { limit?: number; offset?: number }) =>
    apiRequest<{ items: CommentDto[]; total?: number; hasMore?: boolean }>(
      `/api/v1/pages/${pageId}/comments${buildQueryString(params)}`
    ),
  createComment: (pageId: string, body: CreateCommentRequest) =>
    apiRequest<{ comment: CommentDto }>(`/api/v1/pages/${pageId}/comments`, {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  updateComment: (commentId: string, body: UpdateCommentRequest) =>
    apiRequest<{ comment: CommentDto }>(`/api/v1/comments/${commentId}`, {
      method: 'PATCH',
      body: JSON.stringify(body)
    }),
  deleteComment: (commentId: string) =>
    apiRequest<{ ok: boolean; id: string }>(`/api/v1/comments/${commentId}`, {
      method: 'DELETE'
    }),
  resolveComment: (commentId: string, body: ResolveCommentRequest) =>
    apiRequest<{ comment: CommentDto }>(`/api/v1/comments/${commentId}/resolve`, {
      method: 'PATCH',
      body: JSON.stringify(body)
    }),

  // Databases, Properties, Views & Items
  listDatabases: () => apiRequest<{ items: SidebarDatabaseDto[] }>('/api/v1/databases'),
  createDatabase: (body: CreateDatabaseRequest) =>
    apiRequest<{
      database: SidebarDatabaseDto;
      properties: DatabasePropertyDto[];
      views: DatabaseViewDto[];
    }>('/api/v1/databases', {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  getDatabase: (databaseId: string, params?: DatabaseQueryParams) => {
    const queryObj: Record<string, string | number | boolean | undefined> | undefined = params
      ? {
          status: params.status,
          priority: params.priority,
          assigneeId: params.assigneeId,
          q: params.q,
          sortBy: params.sortBy,
          sortDir: params.sortDir,
          limit: params.limit,
          offset: params.offset,
          cursor: params.cursor,
          viewId: params.viewId,
          filters: params.filters !== undefined ? JSON.stringify(params.filters) : undefined,
          sorts: params.sorts !== undefined ? JSON.stringify(params.sorts) : undefined
        }
      : undefined;
    return apiRequest<DatabasePayloadDto>(`/api/v1/databases/${databaseId}${buildQueryString(queryObj)}`);
  },
  updateDatabase: (databaseId: string, body: UpdateDatabaseRequest) =>
    apiRequest<{ database: SidebarDatabaseDto }>(`/api/v1/databases/${databaseId}`, {
      method: 'PATCH',
      body: JSON.stringify(body)
    }),
  deleteDatabase: (databaseId: string) =>
    apiRequest<{ ok: boolean; id: string }>(`/api/v1/databases/${databaseId}`, {
      method: 'DELETE'
    }),
  createProperty: (databaseId: string, body: CreatePropertyRequest) =>
    apiRequest<{ property: DatabasePropertyDto }>(`/api/v1/databases/${databaseId}/properties`, {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  updateProperty: (databaseId: string, propertyId: string, body: UpdatePropertyRequest) =>
    apiRequest<{ property: DatabasePropertyDto }>(
      `/api/v1/databases/${databaseId}/properties/${propertyId}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body)
      }
    ),
  deleteProperty: (databaseId: string, propertyId: string) =>
    apiRequest<{ ok: boolean; id: string }>(
      `/api/v1/databases/${databaseId}/properties/${propertyId}`,
      {
        method: 'DELETE'
      }
    ),
  createView: (databaseId: string, body: CreateViewRequest) =>
    apiRequest<{ view: DatabaseViewDto }>(`/api/v1/databases/${databaseId}/views`, {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  updateView: (databaseId: string, viewId: string, body: UpdateViewRequest) =>
    apiRequest<{ view: DatabaseViewDto }>(`/api/v1/databases/${databaseId}/views/${viewId}`, {
      method: 'PATCH',
      body: JSON.stringify(body)
    }),
  deleteView: (databaseId: string, viewId: string) =>
    apiRequest<{ ok: boolean; id: string }>(`/api/v1/databases/${databaseId}/views/${viewId}`, {
      method: 'DELETE'
    }),
  createDatabaseItem: (databaseId: string, body: CreateDatabaseItemRequest) =>
    apiRequest<{ item: DatabaseItemDetailDto }>(`/api/v1/databases/${databaseId}/items`, {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  getDatabaseItem: (databaseId: string, itemId: string) =>
    apiRequest<{ item: DatabaseItemDetailDto }>(`/api/v1/databases/${databaseId}/items/${itemId}`),
  updateDatabaseItem: (
    databaseId: string,
    itemId: string,
    body: UpdateDatabaseItemRequest,
    init?: Pick<RequestInit, 'keepalive'>
  ) =>
    apiRequest<{ item: DatabaseItemSummaryDto }>(`/api/v1/databases/${databaseId}/items/${itemId}`, {
      ...init,
      method: 'PATCH',
      body: JSON.stringify(body)
    }),
  deleteDatabaseItem: (databaseId: string, itemId: string) =>
    apiRequest<{ ok: boolean; id: string }>(`/api/v1/databases/${databaseId}/items/${itemId}`, {
      method: 'DELETE'
    }),
  bulkUpdateDatabaseItems: (databaseId: string, body: BulkUpdateItemsRequest) =>
    apiRequest<BulkUpdateItemsResponse>(`/api/v1/databases/${databaseId}/items/bulk-update`, {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  bulkDeleteDatabaseItems: (databaseId: string, body: BulkDeleteItemsRequest) =>
    apiRequest<BulkDeleteItemsResponse>(`/api/v1/databases/${databaseId}/items/bulk-delete`, {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  moveDatabaseItem: (itemId: string, body: MoveDatabaseItemRequest) =>
    apiRequest<{ item: DatabaseItemSummaryDto }>(`/api/v1/items/${itemId}/move`, {
      method: 'POST',
      body: JSON.stringify(body)
    }),

  // Search & Integrations
  search: (q: string, limit = 15, options?: SearchOptions) => {
    const sp = new URLSearchParams();
    sp.set('q', q);
    sp.set('limit', String(limit));
    if (options?.spaceId) sp.set('spaceId', options.spaceId);
    if (options?.kind) sp.set('kind', options.kind);
    if (options?.titleOnly !== undefined) sp.set('titleOnly', options.titleOnly ? 'true' : 'false');
    return apiRequest<{ query: string; items: SearchHitDto[] }>(`/api/v1/search?${sp.toString()}`);
  },
  listApiKeys: (params?: ListApiKeysParams) =>
    apiRequest<{
      items: ApiKeyDto[];
      total?: number;
      limit?: number;
      offset?: number;
      hasMore?: boolean;
    }>(
      `/api/v1/integrations/api-keys${buildQueryString(params as Record<string, string | number | boolean | undefined>)}`
    ),
  createApiKey: (body: CreateApiKeyRequest) =>
    apiRequest<{ apiKey: ApiKeyDto; plainKey: string }>('/api/v1/integrations/api-keys', {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  revokeApiKey: (keyId: string) =>
    apiRequest<{ ok: boolean; id: string; revokedAt: string }>(
      `/api/v1/integrations/api-keys/${keyId}`,
      {
        method: 'DELETE'
      }
    ),

  // Workspace Templates
  listTemplates: (kind?: TemplateKind) =>
    apiRequest<{ items: WorkspaceTemplateDto[] }>(
      `/api/v1/templates${kind ? `?kind=${encodeURIComponent(kind)}` : ''}`
    ),
  createTemplate: (body: CreateTemplateRequest) =>
    apiRequest<{ template: WorkspaceTemplateDto }>('/api/v1/templates', {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  deleteTemplate: (templateId: string) =>
    apiRequest<{ ok: boolean; id: string }>(`/api/v1/templates/${templateId}`, {
      method: 'DELETE'
    }),
  applyTemplate: (templateId: string, body: ApplyTemplateRequest = {}) =>
    apiRequest<ApplyTemplateResponse>(`/api/v1/templates/${templateId}/apply`, {
      method: 'POST',
      body: JSON.stringify(body)
    }),

  // Favorites
  listFavorites: () => apiRequest<{ favorites: FavoriteItemDto[] }>('/api/v1/favorites'),
  addFavorite: (body: AddFavoriteRequest) =>
    apiRequest<{ favorite: FavoriteItemDto }>('/api/v1/favorites', {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  removeFavorite: (targetType: FavoriteTargetType, targetId: string) =>
    apiRequest<{ removed: boolean }>(`/api/v1/favorites/${targetType}/${targetId}`, {
      method: 'DELETE'
    }),

  // Image Uploads
  uploadImage: (file: File, options?: { signal?: AbortSignal }) => {
    const formData = new FormData();
    formData.append('file', file);
    return apiRequest<{ upload: UploadDto }>('/api/v1/uploads', {
      method: 'POST',
      body: formData,
      ...(options?.signal ? { signal: options.signal } : {})
    });
  },

  // Notifications (Inbox)
  listNotifications: (params?: { unreadOnly?: boolean; type?: NotificationType; limit?: number; offset?: number }) =>
    apiRequest<NotificationsListResponse>(`/api/v1/notifications${buildQueryString(params)}`),
  getUnreadNotificationCount: () => apiRequest<UnreadCountResponse>('/api/v1/notifications/unread-count'),
  markNotificationRead: (notificationId: string, body?: MarkNotificationReadRequest) =>
    apiRequest<{ notification: NotificationDto }>(`/api/v1/notifications/${notificationId}/read`, {
      method: 'PATCH',
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    }),
  markAllNotificationsRead: () =>
    apiRequest<MarkAllNotificationsReadResponse>('/api/v1/notifications/read-all', {
      method: 'POST'
    }),

  // Activity Logs
  listPageActivity: (pageId: string, params?: { limit?: number; offset?: number }) =>
    apiRequest<ActivityListResponse>(`/api/v1/pages/${pageId}/activity${buildQueryString(params)}`),
  listDatabaseItemActivity: (databaseId: string, itemId: string, params?: { limit?: number; offset?: number }) =>
    apiRequest<ActivityListResponse>(
      `/api/v1/databases/${databaseId}/items/${itemId}/activity${buildQueryString(params)}`
    ),

  // Page Version History
  listPageVersions: (pageId: string, params?: { limit?: number; offset?: number }) =>
    apiRequest<PageVersionsListResponse>(`/api/v1/pages/${pageId}/versions${buildQueryString(params)}`),
  getPageVersion: (pageId: string, versionId: string) =>
    apiRequest<{ version: PageVersionDetailDto }>(`/api/v1/pages/${pageId}/versions/${versionId}`),
  createPageVersion: (pageId: string, body?: CreatePageVersionRequest) =>
    apiRequest<{ version: PageVersionDetailDto }>(`/api/v1/pages/${pageId}/versions`, {
      method: 'POST',
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    }),
  restorePageVersion: (pageId: string, versionId: string) =>
    apiRequest<RestorePageVersionResponse>(`/api/v1/pages/${pageId}/versions/${versionId}/restore`, {
      method: 'POST'
    })
};
