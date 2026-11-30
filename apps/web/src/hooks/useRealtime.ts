import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { RealtimeEvent } from '@teamdesk/shared';
import { ApiClientError, api, clearAppQueryCache, getTabClientId } from '../lib/api';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

const MAX_SESSION_RETRY_ATTEMPTS = 6;

function buildWsUrl(): string {
  const envUrl = (import.meta.env.VITE_WS_URL as string | undefined)?.trim();
  if (envUrl) return envUrl;
  const apiUrl = (import.meta.env.VITE_API_URL as string | undefined)?.trim();
  if (apiUrl && /^https?:\/\//i.test(apiUrl)) {
    try {
      const parsed = new URL(apiUrl);
      const proto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${parsed.host}/ws`;
    } catch {
      // Fall back to current browser origin
    }
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

function isSameTabUserEvent(event: {
  source?: 'user' | 'agent';
  clientId?: string | null;
}): boolean {
  return (
    event.source !== 'agent' &&
    Boolean(event.clientId) &&
    event.clientId === getTabClientId()
  );
}

export function useRealtimeConnection(activePageId: string | null) {
  const userId = useWorkspaceStore((s) => s.session?.user.id ?? null);
  const workspaceId = useWorkspaceStore((s) => s.session?.workspace.id ?? null);
  const setWsConnected = useWorkspaceStore((s) => s.setWsConnected);
  const setRoomPresence = useWorkspaceStore((s) => s.setRoomPresence);
  const queryClient = useQueryClient();

  const wsRef = useRef<WebSocket | null>(null);
  const joinedPageRef = useRef<string | null>(null);
  const activePageIdRef = useRef<string | null>(activePageId);
  activePageIdRef.current = activePageId;

  useEffect(() => {
    if (!userId || !workspaceId) {
      setWsConnected(false);
      return;
    }

    let disposed = false;
    let hasConnectedBefore = false;
    let initialConnectTimer: number | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;
    let rateLimitAttempt = 0;
    let sessionRetryAttempt = 0;
    let pausedForNetwork: 'none' | 'session' = 'none';

    function scheduleSessionCheck(delayMs: number) {
      if (disposed) return;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        if (disposed) return;
        void api
          .getSession()
          .then((res) => {
            if (disposed) return;
            if (res && res.authenticated) {
              sessionRetryAttempt = 0;
              pausedForNetwork = 'none';
              if (res.session) {
                const nextWorkspaceId = res.session.workspace.id;
                const nextUserId = res.session.user.id;
                useWorkspaceStore.getState().setSession(res.session);
                if (nextWorkspaceId !== workspaceId || nextUserId !== userId) {
                  disposed = true;
                  return;
                }
              }
              attempt = 0;
              connect();
            } else {
              disposed = true;
              useWorkspaceStore.getState().resetWorkspaceState();
              clearAppQueryCache();
            }
          })
          .catch((err) => {
            if (disposed) return;
            if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
              disposed = true;
              useWorkspaceStore.getState().resetWorkspaceState();
              clearAppQueryCache();
              return;
            }
            if (sessionRetryAttempt < MAX_SESSION_RETRY_ATTEMPTS) {
              const retryDelay = Math.min(10_000, 500 * Math.pow(2, sessionRetryAttempt));
              sessionRetryAttempt += 1;
              scheduleSessionCheck(retryDelay);
            } else {
              // Pause timer loop after consecutive failures; window 'online' listener resumes automatically
              pausedForNetwork = 'session';
            }
          });
      }, delayMs);
    }

    function connect() {
      if (disposed) return;
      const ws = new WebSocket(buildWsUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed || wsRef.current !== ws) return;
        const isReconnect = hasConnectedBefore;
        hasConnectedBefore = true;
        attempt = 0;
        rateLimitAttempt = 0;
        sessionRetryAttempt = 0;
        pausedForNetwork = 'none';
        setWsConnected(true);
        if (activePageIdRef.current) {
          ws.send(JSON.stringify({ type: 'join_page', pageId: activePageIdRef.current }));
          joinedPageRef.current = activePageIdRef.current;
        }
        if (isReconnect) {
          void queryClient.invalidateQueries({ queryKey: ['spaces'] });
          void queryClient.invalidateQueries({ queryKey: ['space-tree'] });
          void queryClient.invalidateQueries({ queryKey: ['database'] });
          void queryClient.invalidateQueries({ queryKey: ['page'] });
          void queryClient.invalidateQueries({ queryKey: ['database-item'] });
          void queryClient.invalidateQueries({ queryKey: ['comments'] });
        }
      };

      ws.onmessage = (ev) => {
        if (disposed || wsRef.current !== ws) return;
        try {
          const event = JSON.parse(String(ev.data)) as RealtimeEvent;
          if (event.type === 'presence:update') {
            setRoomPresence(event.roomId, event.users);
            return;
          }

          if (event.type === 'kanban:item_moved' || event.type === 'item:upserted') {
            if (isSameTabUserEvent(event)) {
              return;
            }
            void queryClient.invalidateQueries({ queryKey: ['database', event.databaseId] });
            void queryClient.invalidateQueries({
              queryKey: ['database-item', event.databaseId, event.itemId]
            });
            if (event.type === 'item:upserted') {
              void queryClient.invalidateQueries({ queryKey: ['search'] });
            }
            return;
          }

          if (event.type === 'item:deleted') {
            if (!isSameTabUserEvent(event)) {
              void queryClient.invalidateQueries({
                queryKey: ['database-item', event.databaseId, event.itemId]
              });
            }
            void queryClient.invalidateQueries({ queryKey: ['database', event.databaseId] });
            void queryClient.invalidateQueries({ queryKey: ['trash'] });
            void queryClient.invalidateQueries({ queryKey: ['search'] });
            return;
          }

          if (event.type === 'tree:changed') {
            void queryClient.invalidateQueries({ queryKey: ['spaces'] });
            void queryClient.invalidateQueries({ queryKey: ['space-tree', event.spaceId] });
            void queryClient.invalidateQueries({ queryKey: ['all-databases'] });
            void queryClient.invalidateQueries({ queryKey: ['database'] });
            void queryClient.invalidateQueries({ queryKey: ['page'] });
            void queryClient.invalidateQueries({ queryKey: ['trash'] });
            void queryClient.invalidateQueries({ queryKey: ['search'] });
            return;
          }

          if (event.type === 'page:updated') {
            if (isSameTabUserEvent(event)) {
              return;
            }
            void queryClient.invalidateQueries({ queryKey: ['page', event.pageId] });
            void queryClient.invalidateQueries({ queryKey: ['database-item'] });
            return;
          }

          if (event.type === 'comment:created' || event.type === 'comment:updated') {
            void queryClient.invalidateQueries({ queryKey: ['comments', event.pageId] });
            void queryClient.invalidateQueries({ queryKey: ['database'] });
          }
        } catch {
          // Ignore invalid payloads
        }
      };

      ws.onclose = (ev) => {
        if (disposed || wsRef.current !== ws) return;
        wsRef.current = null;
        joinedPageRef.current = null;
        setWsConnected(false);
        if (ev.code === 1008) {
          if (ev.reason === 'Account deactivated' || ev.reason === 'Session revoked') {
            disposed = true;
            useWorkspaceStore.getState().resetWorkspaceState();
            clearAppQueryCache();
            return;
          }
          if (/rate\s*limit/i.test(ev.reason || '')) {
            const baseDelay = Math.min(30_000, 2000 * Math.pow(2, rateLimitAttempt));
            const jitter = Math.floor(Math.random() * Math.min(1000, Math.max(250, baseDelay * 0.2)));
            rateLimitAttempt += 1;
            reconnectTimer = window.setTimeout(connect, Math.min(30_000, baseDelay + jitter));
            return;
          }
          sessionRetryAttempt = 0;
          scheduleSessionCheck(150);
          return;
        }
        if (!disposed) {
          const baseDelay = Math.min(30_000, 1000 * Math.pow(1.6, attempt));
          const jitter = Math.floor(Math.random() * 400);
          attempt += 1;
          reconnectTimer = window.setTimeout(connect, Math.min(30_000, baseDelay + jitter));
        }
      };

      ws.onerror = () => {
        if (disposed || wsRef.current !== ws) return;
        if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) {
          ws.close();
        }
      };
    }

    function handleOnline() {
      if (disposed) return;
      const cur = wsRef.current;
      if (cur && (cur.readyState === WebSocket.OPEN || cur.readyState === WebSocket.CONNECTING)) {
        return;
      }
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      const mode = pausedForNetwork;
      pausedForNetwork = 'none';
      attempt = 0;
      rateLimitAttempt = 0;
      sessionRetryAttempt = 0;
      if (mode === 'session') {
        scheduleSessionCheck(0);
      } else {
        connect();
      }
    }

    window.addEventListener('online', handleOnline);

    // Defer initial WebSocket open out of synchronous React.StrictMode mount->unmount cycle
    initialConnectTimer = window.setTimeout(() => {
      initialConnectTimer = null;
      connect();
    }, 0);

    return () => {
      disposed = true;
      window.removeEventListener('online', handleOnline);
      if (initialConnectTimer !== null) {
        window.clearTimeout(initialConnectTimer);
        initialConnectTimer = null;
      }
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      joinedPageRef.current = null;
      const currentWs = wsRef.current;
      wsRef.current = null;
      if (currentWs) {
        currentWs.onopen = null;
        currentWs.onmessage = null;
        currentWs.onerror = null;
        currentWs.onclose = null;
        if (currentWs.readyState === WebSocket.OPEN || currentWs.readyState === WebSocket.CONNECTING) {
          currentWs.close();
        }
      }
      setWsConnected(false);
    };
  }, [userId, workspaceId, queryClient, setWsConnected, setRoomPresence]);

  // Manage page room presence subscription when route or side-peek changes
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    const prev = joinedPageRef.current;
    if (prev && prev !== activePageId) {
      ws.send(JSON.stringify({ type: 'leave_page', pageId: prev }));
      joinedPageRef.current = null;
    }
    if (activePageId && activePageId !== prev) {
      ws.send(JSON.stringify({ type: 'join_page', pageId: activePageId }));
      joinedPageRef.current = activePageId;
    }
  }, [activePageId]);
}
