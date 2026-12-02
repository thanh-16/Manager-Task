import { create } from 'zustand';
import type { AuthSession } from '../lib/api';

export interface PresenceUser {
  userId: string;
  displayName: string;
}

export type ThemeMode = 'light' | 'dark';
export type SidePeekMode = 'side' | 'center';

export type ToastVariant = 'default' | 'info' | 'success' | 'error';

export interface ToastAction {
  label: string;
  onClick: () => void | Promise<void>;
}

export interface ToastItem {
  id: string;
  message: string;
  variant?: ToastVariant;
  action?: ToastAction;
  durationMs?: number;
}

export interface RecentItem {
  targetType: 'page' | 'database';
  targetId: string;
  spaceId: string;
  title: string;
  icon: string | null;
  visitedAt: number;
}

export const THEME_STORAGE_KEY = 'teamdesk:theme';
export const SIDEBAR_WIDTH_STORAGE_KEY = 'teamdesk:sidebar-width';
export const SIDEBAR_WIDTH_MIN = 200;
export const SIDEBAR_WIDTH_MAX = 420;
export const SIDEBAR_WIDTH_DEFAULT = 256;
export const SIDE_PEEK_MODE_STORAGE_KEY = 'teamdesk:side-peek-mode';
export const SIDE_PEEK_WIDTH_STORAGE_KEY = 'teamdesk:side-peek-width';
export const SIDE_PEEK_WIDTH_MIN = 420;
export const SIDE_PEEK_WIDTH_MAX = 860;
export const SIDE_PEEK_WIDTH_DEFAULT = 640;
const RECENTS_STORAGE_PREFIX = 'teamdesk:recents:';
const MAX_RECENTS_PER_WORKSPACE = 8;
const MAX_TOASTS = 4;

export function applyThemeToDocument(theme: ThemeMode): void {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = theme;
  }
}

function readInitialTheme(): ThemeMode {
  let theme: ThemeMode = 'light';
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (stored === 'dark' || stored === 'light') {
        theme = stored;
      }
    }
  } catch {
    // Ignore storage access failures in restricted environments
  }
  applyThemeToDocument(theme);
  return theme;
}

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_WIDTH_DEFAULT;
  return Math.max(SIDEBAR_WIDTH_MIN, Math.min(SIDEBAR_WIDTH_MAX, Math.round(width)));
}

function readInitialSidebarWidth(): number {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
      if (raw !== null && raw.trim() !== '') {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) {
          return clampSidebarWidth(parsed);
        }
      }
    }
  } catch {
    // Ignore storage errors
  }
  return SIDEBAR_WIDTH_DEFAULT;
}

export function clampSidePeekWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDE_PEEK_WIDTH_DEFAULT;
  return Math.max(SIDE_PEEK_WIDTH_MIN, Math.min(SIDE_PEEK_WIDTH_MAX, Math.round(width)));
}

function readInitialSidePeekMode(): SidePeekMode {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const stored = window.localStorage.getItem(SIDE_PEEK_MODE_STORAGE_KEY);
      if (stored === 'side' || stored === 'center') {
        return stored;
      }
    }
  } catch {
    // Ignore storage errors
  }
  return 'side';
}

function readInitialSidePeekWidth(): number {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(SIDE_PEEK_WIDTH_STORAGE_KEY);
      if (raw !== null && raw.trim() !== '') {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) {
          return clampSidePeekWidth(parsed);
        }
      }
    }
  } catch {
    // Ignore storage errors
  }
  return SIDE_PEEK_WIDTH_DEFAULT;
}

export function makeRecentsKey(workspaceId: string, userId: string): string {
  return `${workspaceId}:${userId}`;
}

export function readWorkspaceRecents(workspaceId: string, userId: string): RecentItem[] {
  if (!workspaceId || !userId) return [];
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(
      `${RECENTS_STORAGE_PREFIX}${makeRecentsKey(workspaceId, userId)}`
    );
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is RecentItem =>
          Boolean(item) &&
          typeof item === 'object' &&
          (item.targetType === 'page' || item.targetType === 'database') &&
          typeof item.targetId === 'string' &&
          item.targetId.length > 0 &&
          typeof item.spaceId === 'string' &&
          item.spaceId.length > 0 &&
          typeof item.title === 'string' &&
          (typeof item.icon === 'string' || item.icon === null) &&
          typeof item.visitedAt === 'number'
      )
      .slice(0, MAX_RECENTS_PER_WORKSPACE);
  } catch {
    return [];
  }
}

function writeWorkspaceRecents(workspaceId: string, userId: string, items: RecentItem[]): void {
  if (!workspaceId || !userId) return;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(
        `${RECENTS_STORAGE_PREFIX}${makeRecentsKey(workspaceId, userId)}`,
        JSON.stringify(items.slice(0, MAX_RECENTS_PER_WORKSPACE))
      );
    }
  } catch {
    // Ignore storage quota/access errors
  }
}

let toastSeq = 0;

interface WorkspaceState {
  session: AuthSession | null;
  authChecked: boolean;
  isLoggingOut: boolean;
  activeSpaceId: string | null;
  sidePeekPageId: string | null;
  sidePeekMode: SidePeekMode;
  sidePeekWidth: number;
  sidebarOpen: boolean;
  sidebarWidth: number;
  mobileDrawerOpen: boolean;
  commandPaletteOpen: boolean;
  wsConnected: boolean;
  presenceByRoom: Record<string, PresenceUser[]>;
  theme: ThemeMode;
  toasts: ToastItem[];
  recentsByWorkspace: Record<string, RecentItem[]>;

  setSession: (session: AuthSession | null) => void;
  setAuthChecked: (checked: boolean) => void;
  setIsLoggingOut: (isLoggingOut: boolean) => void;
  setActiveSpaceId: (spaceId: string | null) => void;
  setSidePeekPageId: (pageId: string | null) => void;
  setSidePeekMode: (mode: SidePeekMode) => void;
  setSidePeekWidth: (width: number) => void;
  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;
  setSidebarWidth: (width: number) => void;
  setMobileDrawerOpen: (open: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setWsConnected: (connected: boolean) => void;
  setRoomPresence: (roomId: string, users: PresenceUser[]) => void;
  resetRoomPresence: () => void;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  pushToast: (toast: Omit<ToastItem, 'id'>) => string;
  dismissToast: (id: string) => void;
  clearToasts: () => void;
  loadRecentsForWorkspace: (workspaceId: string, userId?: string) => void;
  recordRecent: (workspaceId: string, item: Omit<RecentItem, 'visitedAt'>, userId?: string) => void;
  removeRecent: (
    workspaceId: string,
    targetType: 'page' | 'database',
    targetId: string,
    userId?: string
  ) => void;
  updateRecentMeta: (
    workspaceId: string,
    targetType: 'page' | 'database',
    targetId: string,
    patch: { title?: string; icon?: string | null },
    userId?: string
  ) => void;
  pruneRecents: (
    workspaceId: string,
    predicate: (item: RecentItem) => boolean,
    userId?: string
  ) => void;
  resetWorkspaceState: () => void;
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  session: null,
  authChecked: false,
  isLoggingOut: false,
  activeSpaceId: null,
  sidePeekPageId: null,
  sidePeekMode: readInitialSidePeekMode(),
  sidePeekWidth: readInitialSidePeekWidth(),
  sidebarOpen: true,
  sidebarWidth: readInitialSidebarWidth(),
  mobileDrawerOpen: false,
  commandPaletteOpen: false,
  wsConnected: false,
  presenceByRoom: {},
  theme: readInitialTheme(),
  toasts: [],
  recentsByWorkspace: {},

  setSession: (session) => {
    const wsId = session?.workspace.id;
    const uid = session?.user.id;
    if (session && wsId && uid) {
      const recentsKey = makeRecentsKey(wsId, uid);
      if (!get().recentsByWorkspace[recentsKey]) {
        const stored = readWorkspaceRecents(wsId, uid);
        set((s) => ({
          session,
          isLoggingOut: false,
          recentsByWorkspace: { ...s.recentsByWorkspace, [recentsKey]: stored }
        }));
        return;
      }
      set({ session, isLoggingOut: false });
      return;
    }
    set({ session });
  },
  setAuthChecked: (authChecked) => set({ authChecked }),
  setIsLoggingOut: (isLoggingOut) => set({ isLoggingOut }),
  setActiveSpaceId: (activeSpaceId) => set({ activeSpaceId }),
  setSidePeekPageId: (sidePeekPageId) => set({ sidePeekPageId }),
  setSidePeekMode: (mode) => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(SIDE_PEEK_MODE_STORAGE_KEY, mode);
      }
    } catch {
      // Ignore storage errors
    }
    set({ sidePeekMode: mode });
  },
  setSidePeekWidth: (width) => {
    const clamped = clampSidePeekWidth(width);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(SIDE_PEEK_WIDTH_STORAGE_KEY, String(clamped));
      }
    } catch {
      // Ignore storage errors
    }
    set({ sidePeekWidth: clamped });
  },
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  setSidebarWidth: (width) => {
    const clamped = clampSidebarWidth(width);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(clamped));
      }
    } catch {
      // Ignore storage errors
    }
    set({ sidebarWidth: clamped });
  },
  setMobileDrawerOpen: (mobileDrawerOpen) => set({ mobileDrawerOpen }),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  setWsConnected: (wsConnected) => set({ wsConnected }),
  setRoomPresence: (roomId, users) =>
    set((s) => ({
      presenceByRoom: { ...s.presenceByRoom, [roomId]: users }
    })),
  resetRoomPresence: () => set({ presenceByRoom: {} }),

  setTheme: (theme) => {
    applyThemeToDocument(theme);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(THEME_STORAGE_KEY, theme);
      }
    } catch {
      // Ignore storage errors
    }
    set({ theme });
  },
  toggleTheme: () => {
    const next: ThemeMode = get().theme === 'dark' ? 'light' : 'dark';
    get().setTheme(next);
  },

  pushToast: (toast) => {
    toastSeq += 1;
    const id = `toast-${Date.now()}-${toastSeq}`;
    const item: ToastItem = { ...toast, id };
    set((s) => ({
      toasts: [...s.toasts, item].slice(-MAX_TOASTS)
    }));
    return id;
  },
  dismissToast: (id) =>
    set((s) => ({
      toasts: s.toasts.filter((t) => t.id !== id)
    })),
  clearToasts: () => set({ toasts: [] }),

  loadRecentsForWorkspace: (workspaceId, userId) => {
    const resolvedUserId = userId ?? get().session?.user.id;
    if (!workspaceId || !resolvedUserId) return;
    const recentsKey = makeRecentsKey(workspaceId, resolvedUserId);
    const stored = readWorkspaceRecents(workspaceId, resolvedUserId);
    set((s) => ({
      recentsByWorkspace: { ...s.recentsByWorkspace, [recentsKey]: stored }
    }));
  },
  recordRecent: (workspaceId, item, userId) => {
    const resolvedUserId = userId ?? get().session?.user.id;
    if (!workspaceId || !resolvedUserId || !item.targetId || !item.spaceId) return;
    const recentsKey = makeRecentsKey(workspaceId, resolvedUserId);
    set((s) => {
      const current = s.recentsByWorkspace[recentsKey] ?? readWorkspaceRecents(workspaceId, resolvedUserId);
      const filtered = current.filter(
        (existing) => !(existing.targetType === item.targetType && existing.targetId === item.targetId)
      );
      const next: RecentItem[] = [
        { ...item, visitedAt: Date.now() },
        ...filtered
      ].slice(0, MAX_RECENTS_PER_WORKSPACE);
      writeWorkspaceRecents(workspaceId, resolvedUserId, next);
      return {
        recentsByWorkspace: { ...s.recentsByWorkspace, [recentsKey]: next }
      };
    });
  },
  removeRecent: (workspaceId, targetType, targetId, userId) => {
    const resolvedUserId = userId ?? get().session?.user.id;
    if (!workspaceId || !resolvedUserId || !targetId) return;
    const recentsKey = makeRecentsKey(workspaceId, resolvedUserId);
    set((s) => {
      const current = s.recentsByWorkspace[recentsKey] ?? readWorkspaceRecents(workspaceId, resolvedUserId);
      const next = current.filter(
        (item) => !(item.targetType === targetType && item.targetId === targetId)
      );
      if (next.length === current.length) return s;
      writeWorkspaceRecents(workspaceId, resolvedUserId, next);
      return {
        recentsByWorkspace: { ...s.recentsByWorkspace, [recentsKey]: next }
      };
    });
  },
  updateRecentMeta: (workspaceId, targetType, targetId, patch, userId) => {
    const resolvedUserId = userId ?? get().session?.user.id;
    if (!workspaceId || !resolvedUserId || !targetId) return;
    const recentsKey = makeRecentsKey(workspaceId, resolvedUserId);
    set((s) => {
      const current = s.recentsByWorkspace[recentsKey] ?? readWorkspaceRecents(workspaceId, resolvedUserId);
      let changed = false;
      const next = current.map((item) => {
        if (item.targetType !== targetType || item.targetId !== targetId) return item;
        const nextTitle = patch.title !== undefined ? patch.title : item.title;
        const nextIcon = patch.icon !== undefined ? patch.icon : item.icon;
        if (nextTitle === item.title && nextIcon === item.icon) return item;
        changed = true;
        return { ...item, title: nextTitle, icon: nextIcon };
      });
      if (!changed) return s;
      writeWorkspaceRecents(workspaceId, resolvedUserId, next);
      return {
        recentsByWorkspace: { ...s.recentsByWorkspace, [recentsKey]: next }
      };
    });
  },
  pruneRecents: (workspaceId, predicate, userId) => {
    const resolvedUserId = userId ?? get().session?.user.id;
    if (!workspaceId || !resolvedUserId) return;
    const recentsKey = makeRecentsKey(workspaceId, resolvedUserId);
    set((s) => {
      const current = s.recentsByWorkspace[recentsKey] ?? readWorkspaceRecents(workspaceId, resolvedUserId);
      const next = current.filter(predicate);
      if (next.length === current.length) return s;
      writeWorkspaceRecents(workspaceId, resolvedUserId, next);
      return {
        recentsByWorkspace: { ...s.recentsByWorkspace, [recentsKey]: next }
      };
    });
  },

  resetWorkspaceState: () =>
    set({
      session: null,
      activeSpaceId: null,
      sidePeekPageId: null,
      mobileDrawerOpen: false,
      commandPaletteOpen: false,
      wsConnected: false,
      presenceByRoom: {},
      toasts: [],
      recentsByWorkspace: {}
    })
}));
