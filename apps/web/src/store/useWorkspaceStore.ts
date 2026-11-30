import { create } from 'zustand';
import type { AuthSession } from '../lib/api';

export interface PresenceUser {
  userId: string;
  displayName: string;
}

interface WorkspaceState {
  session: AuthSession | null;
  authChecked: boolean;
  activeSpaceId: string | null;
  sidePeekPageId: string | null;
  sidebarOpen: boolean;
  mobileDrawerOpen: boolean;
  commandPaletteOpen: boolean;
  wsConnected: boolean;
  presenceByRoom: Record<string, PresenceUser[]>;

  setSession: (session: AuthSession | null) => void;
  setAuthChecked: (checked: boolean) => void;
  setActiveSpaceId: (spaceId: string | null) => void;
  setSidePeekPageId: (pageId: string | null) => void;
  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;
  setMobileDrawerOpen: (open: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setWsConnected: (connected: boolean) => void;
  setRoomPresence: (roomId: string, users: PresenceUser[]) => void;
  resetRoomPresence: () => void;
  resetWorkspaceState: () => void;
}

export const useWorkspaceStore = create<WorkspaceState>((set) => ({
  session: null,
  authChecked: false,
  activeSpaceId: null,
  sidePeekPageId: null,
  sidebarOpen: true,
  mobileDrawerOpen: false,
  commandPaletteOpen: false,
  wsConnected: false,
  presenceByRoom: {},

  setSession: (session) => set({ session }),
  setAuthChecked: (authChecked) => set({ authChecked }),
  setActiveSpaceId: (activeSpaceId) => set({ activeSpaceId }),
  setSidePeekPageId: (sidePeekPageId) => set({ sidePeekPageId }),
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  setMobileDrawerOpen: (mobileDrawerOpen) => set({ mobileDrawerOpen }),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  setWsConnected: (wsConnected) => set({ wsConnected }),
  setRoomPresence: (roomId, users) =>
    set((s) => ({
      presenceByRoom: { ...s.presenceByRoom, [roomId]: users }
    })),
  resetRoomPresence: () => set({ presenceByRoom: {} }),
  resetWorkspaceState: () =>
    set({
      session: null,
      activeSpaceId: null,
      sidePeekPageId: null,
      mobileDrawerOpen: false,
      commandPaletteOpen: false,
      wsConnected: false,
      presenceByRoom: {}
    })
}));
