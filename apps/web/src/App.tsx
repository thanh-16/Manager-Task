import React, { Suspense, lazy, useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AlertTriangle, Home, RefreshCw } from 'lucide-react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import {
  ApiClientError,
  api,
  setQueryCacheClearer,
  setUnauthorizedHandler
} from './lib/api';
import { InboxPage } from './pages/InboxPage';
import { LoginPage } from './pages/LoginPage';
import { SpaceHomePage } from './pages/SpaceHomePage';
import { TrashPage } from './pages/TrashPage';
import { useWorkspaceStore } from './store/useWorkspaceStore';

const PageEditorPage = lazy(() =>
  import('./pages/PageEditorPage').then((m) => ({ default: m.PageEditorPage }))
);
const DatabasePage = lazy(() =>
  import('./pages/DatabasePage').then((m) => ({ default: m.DatabasePage }))
);
const SettingsIntegrationsPage = lazy(() =>
  import('./pages/SettingsIntegrationsPage').then((m) => ({ default: m.SettingsIntegrationsPage }))
);

const NON_RETRYABLE_STATUSES = new Set([400, 401, 403, 404, 409, 422]);

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: (failureCount, error) => {
        if (error instanceof ApiClientError && NON_RETRYABLE_STATUSES.has(error.status)) {
          return false;
        }
        return failureCount < 1;
      }
    }
  }
});

function handleGlobalUnauthorized() {
  useWorkspaceStore.getState().resetWorkspaceState();
  queryClient.clear();
}

setUnauthorizedHandler(handleGlobalUnauthorized);
setQueryCacheClearer(() => queryClient.clear());

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || 'Lỗi không xác định khi hiển thị giao diện.'
    };
  }

  override componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('TeamDesk UI ErrorBoundary caught error:', error, info);
  }

  private handleReset = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  override render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="flex min-h-full items-center justify-center bg-surface px-4 py-12"
        >
          <div className="w-full max-w-md rounded-2xl border border-danger/30 bg-bg p-6 shadow-sm">
            <div className="flex items-start gap-3">
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-danger-soft text-danger">
                <AlertTriangle className="h-5 w-5" />
              </span>
              <div className="min-w-0 flex-1">
                <h1 className="text-base font-bold text-ink">Đã xảy ra lỗi hiển thị</h1>
                <p className="mt-1 text-sm text-muted">
                  Ứng dụng gặp sự cố ngoài ý muốn. Bạn có thể thử khôi phục giao diện hoặc tải lại trang.
                </p>
                {this.state.errorMessage && (
                  <p className="mt-2 rounded-lg border border-line bg-surface px-3 py-2 font-mono text-xs text-danger break-words">
                    {this.state.errorMessage}
                  </p>
                )}
              </div>
            </div>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={this.handleReset}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 py-2 text-xs font-semibold text-ink hover:bg-surface-hover"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Thử lại</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  this.handleReset();
                  window.location.assign('/');
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-bg px-3.5 py-2 text-xs font-semibold text-ink hover:bg-surface-hover"
              >
                <Home className="h-3.5 w-3.5" />
                <span>Về trang chủ</span>
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-xs font-semibold text-white hover:bg-accent-hover"
              >
                <span>Tải lại trang</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

function AuthBootstrap({ children }: { children: React.ReactNode }) {
  const authChecked = useWorkspaceStore((s) => s.authChecked);
  const setSession = useWorkspaceStore((s) => s.setSession);
  const setAuthChecked = useWorkspaceStore((s) => s.setAuthChecked);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    let active = true;
    setBootstrapError(null);
    api
      .getSession()
      .then((data) => {
        if (!active) return;
        if (data.authenticated && data.session) {
          setSession(data.session);
        } else {
          setSession(null);
        }
        setBootstrapError(null);
        setAuthChecked(true);
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
          setSession(null);
          setBootstrapError(null);
          setAuthChecked(true);
          return;
        }
        setBootstrapError(
          err instanceof ApiClientError
            ? err.message
            : 'Không thể kết nối tới máy chủ TeamDesk API. Vui lòng kiểm tra kết nối mạng và thử lại.'
        );
      });
    return () => {
      active = false;
    };
  }, [setSession, setAuthChecked, retryNonce]);

  if (bootstrapError && !authChecked) {
    return (
      <div
        role="alert"
        className="flex min-h-full items-center justify-center bg-surface px-4 py-12"
      >
        <div className="w-full max-w-md rounded-2xl border border-danger/30 bg-bg p-6 shadow-sm space-y-4">
          <div className="flex items-start gap-3">
            <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-danger-soft text-danger">
              <AlertTriangle className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <h1 className="text-base font-bold text-ink">Không thể kết nối tới TeamDesk</h1>
              <p className="mt-1 text-sm text-muted">{bootstrapError}</p>
            </div>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setRetryNonce((n) => n + 1)}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Thử lại</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!authChecked) {
    return (
      <div className="flex h-full items-center justify-center bg-bg text-sm text-muted">
        Đang khởi động TeamDesk...
      </div>
    );
  }

  return <>{children}</>;
}

export function RequireAuthGuard({ children }: { children: React.ReactNode }) {
  const session = useWorkspaceStore((s) => s.session);
  const isLoggingOut = useWorkspaceStore((s) => s.isLoggingOut);
  const location = useLocation();
  if (!session) {
    if (isLoggingOut) {
      return <Navigate to="/login" replace />;
    }
    const currentPath = `${location.pathname}${location.search}`;
    if (
      currentPath &&
      currentPath !== '/' &&
      !currentPath.startsWith('/login')
    ) {
      return <Navigate to={`/login?returnTo=${encodeURIComponent(currentPath)}`} replace />;
    }
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

export function App() {
  useEffect(() => {
    setUnauthorizedHandler(handleGlobalUnauthorized);
    setQueryCacheClearer(() => queryClient.clear());
  }, []);

  return (
    <AppErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AuthBootstrap>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route
                path="/"
                element={
                  <RequireAuthGuard>
                    <AppShell />
                  </RequireAuthGuard>
                }
              >
                <Route index element={<SpaceHomePage />} />
                <Route path="spaces/:spaceId" element={<SpaceHomePage />} />
                <Route
                  path="pages/:pageId"
                  element={
                    <Suspense fallback={<div className="p-8 text-sm text-muted">Đang tải tài liệu...</div>}>
                      <PageEditorPage />
                    </Suspense>
                  }
                />
                <Route
                  path="databases/:databaseId"
                  element={
                    <Suspense fallback={<div className="p-8 text-sm text-muted">Đang tải bảng công việc...</div>}>
                      <DatabasePage />
                    </Suspense>
                  }
                />
                <Route
                  path="settings/integrations"
                  element={
                    <Suspense fallback={<div className="p-8 text-sm text-muted">Đang tải cài đặt...</div>}>
                      <SettingsIntegrationsPage />
                    </Suspense>
                  }
                />
                <Route path="inbox" element={<InboxPage />} />
                <Route path="trash" element={<TrashPage />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Route>
            </Routes>
          </AuthBootstrap>
        </BrowserRouter>
      </QueryClientProvider>
    </AppErrorBoundary>
  );
}
