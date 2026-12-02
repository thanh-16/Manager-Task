import React, { useEffect, useState } from 'react';
import { AlertCircle, ArrowRight, ShieldCheck } from 'lucide-react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiClientError, api, clearAppQueryCache } from '../lib/api';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

const DEMO_ACCOUNTS = [
  { label: 'Admin', email: 'admin@teamdesk.local', pass: 'Admin@123456' },
  { label: 'Member', email: 'member@teamdesk.local', pass: 'Member@123456' },
  { label: 'Viewer', email: 'viewer@teamdesk.local', pass: 'Viewer@123456' }
] as const;

export function sanitizeReturnTo(raw: string | null | undefined): string {
  if (!raw) return '/';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return '/';
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return '/';
  if (
    trimmed === '/login' ||
    trimmed.startsWith('/login?') ||
    trimmed.startsWith('/login/') ||
    trimmed.startsWith('/login#')
  ) {
    return '/';
  }
  return trimmed;
}

export function LoginPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const returnTo = sanitizeReturnTo(searchParams.get('returnTo'));
  const session = useWorkspaceStore((s) => s.session);
  const setSession = useWorkspaceStore((s) => s.setSession);
  const setAuthChecked = useWorkspaceStore((s) => s.setAuthChecked);
  const setActiveSpaceId = useWorkspaceStore((s) => s.setActiveSpaceId);
  const resetRoomPresence = useWorkspaceStore((s) => s.resetRoomPresence);

  const showDemoAccounts =
    import.meta.env.DEV || import.meta.env.VITE_ENABLE_DEMO_ACCOUNTS === 'true';

  const [email, setEmail] = useState(showDemoAccounts ? 'admin@teamdesk.local' : '');
  const [password, setPassword] = useState('');
  const [workspaceSlug, setWorkspaceSlug] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (useWorkspaceStore.getState().isLoggingOut) {
      useWorkspaceStore.getState().setIsLoggingOut(false);
    }
  }, []);

  if (session) {
    return <Navigate to={returnTo} replace />;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const slug = workspaceSlug.trim();
      const data = await api.login({
        email: email.trim(),
        password,
        ...(slug ? { workspaceSlug: slug } : {})
      });
      clearAppQueryCache();
      setActiveSpaceId(null);
      resetRoomPresence();
      setSession({ user: data.user, workspace: data.workspace, role: data.role });
      setAuthChecked(true);
      navigate(returnTo, { replace: true });
    } catch (err) {
      if (err instanceof ApiClientError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg('Không thể kết nối tới máy chủ TeamDesk API.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-surface px-4 py-12">
      <div className="w-full max-w-md rounded-2xl border border-line bg-bg p-8 shadow-[0_2px_10px_rgba(47,45,40,0.06)]">
        <div className="mb-6 flex items-center gap-3">
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-ink text-sm font-semibold text-bg">
            TD
          </span>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-ink">TeamDesk</h1>
            <p className="text-xs text-muted">Không gian tài liệu &amp; quản lý Task nội bộ</p>
          </div>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="mb-4 flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="login-email" className="mb-1.5 block text-xs font-medium text-ink">
              Email nội bộ
            </label>
            <input
              id="login-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@teamdesk.local"
              className="w-full rounded-lg border border-border-ui/70 bg-bg px-3.5 py-2.5 text-sm text-ink placeholder:text-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
            />
          </div>

          <div>
            <label htmlFor="login-password" className="mb-1.5 block text-xs font-medium text-ink">
              Mật khẩu
            </label>
            <input
              id="login-password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Nhập mật khẩu"
              className="w-full rounded-lg border border-border-ui/70 bg-bg px-3.5 py-2.5 text-sm text-ink placeholder:text-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
            />
          </div>

          <div>
            <label htmlFor="login-workspace-slug" className="mb-1.5 block text-xs font-medium text-muted">
              Workspace Slug <span className="font-normal">(tùy chọn)</span>
            </label>
            <input
              id="login-workspace-slug"
              type="text"
              autoComplete="organization"
              value={workspaceSlug}
              onChange={(e) => setWorkspaceSlug(e.target.value)}
              placeholder="Để trống để vào workspace mặc định"
              className="w-full rounded-lg border border-line bg-bg px-3.5 py-2 text-sm text-ink placeholder:text-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-60"
          >
            <span>{submitting ? 'Đang đăng nhập...' : 'Đăng nhập vào Workspace'}</span>
            <ArrowRight className="h-4 w-4" strokeWidth={1.6} />
          </button>
        </form>

        {showDemoAccounts && (
          <div className="mt-6 border-t border-line pt-5">
            <div className="mb-2.5 flex items-center gap-1.5 text-xs font-medium text-muted">
              <ShieldCheck className="h-3.5 w-3.5 text-accent" strokeWidth={1.6} />
              <span>Điền nhanh tài khoản thử nghiệm theo vai trò:</span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {DEMO_ACCOUNTS.map((acc) => (
                <button
                  key={acc.label}
                  type="button"
                  onClick={() => {
                    setEmail(acc.email);
                    setPassword(acc.pass);
                    setErrorMsg(null);
                  }}
                  className="min-h-[36px] sm:min-h-0 rounded-lg border border-line bg-surface px-2.5 py-2 sm:py-1.5 text-xs font-medium text-ink transition-colors hover:border-border-ui hover:bg-surface-hover"
                >
                  {acc.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
