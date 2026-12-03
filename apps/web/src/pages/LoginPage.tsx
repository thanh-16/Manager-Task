import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Building2,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Loader2,
  ShieldCheck,
  X
} from 'lucide-react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { NotionAuthShell } from '../components/NotionAuthShell';
import { ApiClientError, api, clearAppQueryCache } from '../lib/api';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

const DEMO_ACCOUNTS = [
  { label: 'Admin', email: 'admin@teamdesk.local', pass: 'Admin@123456' },
  { label: 'Member', email: 'member@teamdesk.local', pass: 'Member@123456' },
  { label: 'Viewer', email: 'viewer@teamdesk.local', pass: 'Viewer@123456' }
] as const;

const EMAIL_FORMAT_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const SELF_HOSTED_SSO_MESSAGE =
  'Máy chủ TeamDesk Self-Hosted hiện xác thực bằng Email & Mật khẩu nội bộ. Liên hệ quản trị viên để cấu hình SSO/OIDC.';

const PRIMARY_BUTTON_CLASS =
  'flex h-10 w-full items-center justify-center gap-2 rounded-[6px] bg-accent px-4 text-[14px] font-medium text-white shadow-[0_1px_2px_var(--color-card-shadow)] transition-colors hover:bg-accent-hover active:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:ring-offset-1 focus-visible:ring-offset-bg disabled:cursor-not-allowed disabled:opacity-60';

const TEXT_INPUT_CLASS =
  'h-10 w-full rounded-[6px] border border-border-ui/70 bg-bg px-3 text-[15px] text-ink placeholder:text-[var(--color-placeholder)] transition-colors focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20';

const FIELD_LABEL_CLASS = 'block text-[12px] font-medium text-muted';

type AuthMode = 'login' | 'onboarding';
type LoginStep = 'email' | 'password';
type SsoProviderKey = 'google' | 'passkey' | 'sso';

function GoogleMarkIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path
        d="M17.64 9.205c0-.639-.057-1.252-.164-1.841H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615Z"
        fill="#4285F4"
      />
      <path
        d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18Z"
        fill="#34A853"
      />
      <path
        d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332Z"
        fill="#FBBC05"
      />
      <path
        d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58Z"
        fill="#EA4335"
      />
    </svg>
  );
}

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

export function validateEmailFormat(rawEmail: string): string | null {
  const trimmed = rawEmail.trim();
  if (!trimmed) {
    return 'Vui lòng nhập địa chỉ email của bạn.';
  }
  if (trimmed.length > 255 || !EMAIL_FORMAT_REGEX.test(trimmed)) {
    return 'Địa chỉ email chưa đúng định dạng. Ví dụ: name@teamdesk.local';
  }
  return null;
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

  const [mode, setMode] = useState<AuthMode>('login');
  const [step, setStep] = useState<LoginStep>('email');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [workspaceSlug, setWorkspaceSlug] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [ssoProviderNotice, setSsoProviderNotice] = useState<SsoProviderKey | null>(null);

  const emailInputRef = useRef<HTMLInputElement | null>(null);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);
  const hasInteractedStepRef = useRef(false);

  // Landing on /login (logout, WS 1008 revoke, 401 expiry) ends any in-flight logout cycle
  useEffect(() => {
    if (useWorkspaceStore.getState().isLoggingOut) {
      useWorkspaceStore.getState().setIsLoggingOut(false);
    }
  }, []);

  useEffect(() => {
    if (mode !== 'login' || !hasInteractedStepRef.current) return;
    if (step === 'password') {
      passwordInputRef.current?.focus();
    } else {
      emailInputRef.current?.focus();
    }
  }, [step, mode]);

  if (session) {
    return <Navigate to={returnTo} replace />;
  }

  function handleContinueWithEmail(e: React.FormEvent) {
    e.preventDefault();
    setSsoProviderNotice(null);
    const validationError = validateEmailFormat(email);
    if (validationError) {
      setErrorMsg(validationError);
      emailInputRef.current?.focus();
      return;
    }
    // Client-side format validation only — zero unauthenticated email-existence API probe (OWASP)
    setEmail((prev) => prev.trim());
    setErrorMsg(null);
    hasInteractedStepRef.current = true;
    setStep('password');
  }

  function handleEditEmail() {
    if (submitting) return;
    setPassword('');
    setShowPassword(false);
    setErrorMsg(null);
    setSsoProviderNotice(null);
    hasInteractedStepRef.current = true;
    setStep('email');
  }

  async function handleLoginSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;

    const emailError = validateEmailFormat(email);
    if (emailError) {
      setErrorMsg(emailError);
      hasInteractedStepRef.current = true;
      setStep('email');
      return;
    }
    if (!password) {
      setErrorMsg('Vui lòng nhập mật khẩu của bạn.');
      passwordInputRef.current?.focus();
      return;
    }

    setErrorMsg(null);
    setSsoProviderNotice(null);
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

  function handleQuickFill(account: (typeof DEMO_ACCOUNTS)[number]) {
    if (submitting) return;
    setMode('login');
    setEmail(account.email);
    setPassword(account.pass);
    setShowPassword(false);
    setErrorMsg(null);
    setSsoProviderNotice(null);
    hasInteractedStepRef.current = true;
    setStep('password');
  }

  function handleSwitchMode(nextMode: AuthMode) {
    if (submitting) return;
    setMode(nextMode);
    setErrorMsg(null);
    setSsoProviderNotice(null);
    if (nextMode === 'login') {
      setPassword('');
      setShowPassword(false);
      hasInteractedStepRef.current = true;
      setStep('email');
    }
  }

  const ssoTiles: Array<{ key: SsoProviderKey; label: string; icon: React.ReactNode }> = [
    { key: 'google', label: 'Google', icon: <GoogleMarkIcon /> },
    {
      key: 'passkey',
      label: 'Passkey',
      icon: <KeyRound className="h-[18px] w-[18px] text-ink" strokeWidth={1.7} aria-hidden="true" />
    },
    {
      key: 'sso',
      label: 'SSO',
      icon: <Building2 className="h-[18px] w-[18px] text-ink" strokeWidth={1.7} aria-hidden="true" />
    }
  ];

  const subtitle =
    mode === 'onboarding' ? 'Tham gia Workspace nội bộ' : 'Đăng nhập vào tài khoản TeamDesk';

  const stepBadgeClass =
    'inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-hover text-[11px] font-semibold text-ink';

  return (
    <NotionAuthShell headline="Nghĩ là làm." subtitle={subtitle}>
      {mode === 'onboarding' ? (
        <section
          aria-label="Hướng dẫn tham gia Workspace nội bộ"
          className="space-y-4 rounded-[8px] border border-line bg-surface p-5"
        >
          <div className="flex items-start gap-2.5">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" strokeWidth={1.8} aria-hidden="true" />
            <div className="space-y-1 text-[13px] leading-[19px] text-ink">
              <p className="font-medium">Workspace nội bộ theo lời mời (Invite-Only)</p>
              <p className="text-muted">
                TeamDesk Self-Hosted không mở đăng ký công khai tự do để bảo vệ dữ liệu nhóm.
                Tài khoản thành viên được cấp trực tiếp bởi Quản trị viên Workspace.
              </p>
            </div>
          </div>

          <ol className="space-y-2 border-t border-line pt-3.5 text-[13px] leading-[19px] text-ink">
            <li className="flex gap-2.5">
              <span className={stepBadgeClass}>1</span>
              <span>
                Gửi địa chỉ email nội bộ của bạn cho Quản trị viên Workspace
                {email.trim() ? (
                  <>
                    {' '}
                    (
                    <span className="font-medium text-ink">{email.trim()}</span>
                    )
                  </>
                ) : null}
                .
              </span>
            </li>
            <li className="flex gap-2.5">
              <span className={stepBadgeClass}>2</span>
              <span>
                Quản trị viên mở mục <strong>Team &amp; Agent Keys</strong> để thêm thành viên mới
                qua{' '}
                <code className="rounded-[3px] bg-[var(--color-code-bg)] px-1 py-0.5 font-mono text-[11.5px] text-[var(--color-code-ink)]">
                  POST /api/v1/members
                </code>
                .
              </span>
            </li>
            <li className="flex gap-2.5">
              <span className={stepBadgeClass}>3</span>
              <span>Quay lại màn hình này và đăng nhập bằng email cùng mật khẩu đã được cấp.</span>
            </li>
          </ol>

          <button type="button" onClick={() => handleSwitchMode('login')} className={PRIMARY_BUTTON_CLASS}>
            <ArrowLeft className="h-4 w-4" strokeWidth={1.7} aria-hidden="true" />
            <span>Quay lại đăng nhập</span>
          </button>
        </section>
      ) : (
        <>
          {errorMsg && (
            <div
              id="login-form-error"
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-[6px] border border-danger/30 bg-danger-soft px-3 py-2.5 text-[13px] leading-[18px] text-danger"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}

          {step === 'email' ? (
            <form onSubmit={handleContinueWithEmail} noValidate className="space-y-4">
              <div>
                <label htmlFor="login-email" className={`mb-1.5 ${FIELD_LABEL_CLASS}`}>
                  Email nội bộ
                </label>
                <input
                  ref={emailInputRef}
                  id="login-email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                    if (ssoProviderNotice) setSsoProviderNotice(null);
                  }}
                  placeholder="Nhập địa chỉ email của bạn..."
                  aria-invalid={Boolean(errorMsg)}
                  aria-describedby={errorMsg ? 'login-form-error login-email-hint' : 'login-email-hint'}
                  className={TEXT_INPUT_CLASS}
                />
                <p id="login-email-hint" className="mt-1.5 text-[12px] leading-[16px] text-muted">
                  Sử dụng email tổ chức để cộng tác cùng đội ngũ
                </p>
              </div>

              <button type="submit" className={PRIMARY_BUTTON_CLASS}>
                Tiếp tục
              </button>
            </form>
          ) : (
            <form onSubmit={handleLoginSubmit} noValidate className="space-y-3.5">
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label htmlFor="login-email" className={FIELD_LABEL_CLASS}>
                    Email nội bộ
                  </label>
                  <button
                    type="button"
                    onClick={handleEditEmail}
                    disabled={submitting}
                    className="rounded-[3px] text-[12px] font-medium text-accent transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 disabled:opacity-50"
                  >
                    Đổi email
                  </button>
                </div>
                <input
                  id="login-email"
                  type="email"
                  autoComplete="username"
                  readOnly
                  value={email}
                  className="h-10 w-full rounded-[6px] border border-line bg-surface px-3 text-[14px] text-ink focus:border-border-ui focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="login-password" className={`mb-1.5 ${FIELD_LABEL_CLASS}`}>
                  Mật khẩu
                </label>
                <div className="relative">
                  <input
                    ref={passwordInputRef}
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (errorMsg) setErrorMsg(null);
                    }}
                    placeholder="Nhập mật khẩu của bạn..."
                    aria-invalid={Boolean(errorMsg)}
                    aria-describedby={errorMsg ? 'login-form-error' : undefined}
                    className={`${TEXT_INPUT_CLASS} pr-10`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                    aria-pressed={showPassword}
                    className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-[4px] text-muted transition-colors hover:bg-surface-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" strokeWidth={1.7} aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" strokeWidth={1.7} aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="login-workspace-slug" className={`mb-1.5 ${FIELD_LABEL_CLASS}`}>
                  Workspace Slug <span className="font-normal text-[var(--color-placeholder)]">(tùy chọn)</span>
                </label>
                <input
                  id="login-workspace-slug"
                  type="text"
                  autoComplete="organization"
                  value={workspaceSlug}
                  onChange={(e) => setWorkspaceSlug(e.target.value)}
                  placeholder="Để trống để vào workspace mặc định"
                  className="h-9 w-full rounded-[6px] border border-line bg-bg px-3 text-[13.5px] text-ink placeholder:text-[var(--color-placeholder)] transition-colors focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
                />
              </div>

              <button type="submit" disabled={submitting} className={`mt-1 ${PRIMARY_BUTTON_CLASS}`}>
                {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                <span>{submitting ? 'Đang đăng nhập...' : 'Đăng nhập vào Workspace'}</span>
              </button>
            </form>
          )}

          {/* Hairline divider + honest self-hosted SSO tile stack on Step 1 */}
          {step === 'email' && (
            <div className="mt-6">
              <div className="mb-4 flex items-center gap-3">
                <span className="h-px flex-1 bg-line" aria-hidden="true" />
                <span className="text-[12px] text-muted">hoặc tiếp tục với</span>
                <span className="h-px flex-1 bg-line" aria-hidden="true" />
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                {ssoTiles.map((tile) => {
                  const isActive = ssoProviderNotice === tile.key;
                  return (
                    <button
                      key={tile.key}
                      type="button"
                      onClick={() => {
                        setErrorMsg(null);
                        setSsoProviderNotice(tile.key);
                      }}
                      aria-pressed={isActive}
                      className={`flex h-[68px] flex-col items-center justify-center gap-1.5 rounded-[6px] border px-2 text-[13px] font-medium text-ink shadow-[0_1px_3px_var(--color-card-shadow)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
                        isActive
                          ? 'border-accent/50 bg-accent-soft'
                          : 'border-line bg-bg hover:bg-surface-hover active:bg-surface'
                      }`}
                    >
                      {tile.icon}
                      <span>{tile.label}</span>
                    </button>
                  );
                })}
              </div>

              {ssoProviderNotice && (
                <div
                  role="status"
                  aria-live="polite"
                  className="mt-3 flex items-start gap-2 rounded-[6px] border border-line bg-surface px-3 py-2.5 text-[12px] leading-[17px] text-ink"
                >
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={1.8} aria-hidden="true" />
                  <span className="flex-1 text-muted">{SELF_HOSTED_SSO_MESSAGE}</span>
                  <button
                    type="button"
                    onClick={() => setSsoProviderNotice(null)}
                    aria-label="Đóng thông báo SSO"
                    className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-muted transition-colors hover:bg-surface-hover hover:text-ink"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Account mode toggle */}
          <div className="mt-6 text-center text-[13px] text-muted">
            <span>Chưa có tài khoản? </span>
            <button
              type="button"
              onClick={() => handleSwitchMode('onboarding')}
              disabled={submitting}
              className="rounded-[3px] font-medium text-ink underline decoration-border-ui underline-offset-2 transition-colors hover:text-accent hover:decoration-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 disabled:opacity-50"
            >
              Tham gia Workspace
            </button>
          </div>
        </>
      )}

      {/* DEV / Demo quick-fill bar — strictly gated off in production */}
      {showDemoAccounts && (
        <div className="mt-6 rounded-[6px] border border-line bg-surface p-3">
          <div className="mb-2 flex items-center gap-1.5 text-[11.5px] font-medium text-muted">
            <ShieldCheck className="h-3.5 w-3.5 text-accent" strokeWidth={1.7} aria-hidden="true" />
            <span>Điền nhanh tài khoản thử nghiệm theo vai trò:</span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {DEMO_ACCOUNTS.map((acc) => (
              <button
                key={acc.label}
                type="button"
                disabled={submitting}
                onClick={() => handleQuickFill(acc)}
                className="min-h-[34px] rounded-[5px] border border-line bg-bg px-2 py-1.5 text-[12px] font-medium text-ink transition-colors hover:bg-surface-hover active:bg-surface disabled:opacity-50"
              >
                {acc.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </NotionAuthShell>
  );
}
