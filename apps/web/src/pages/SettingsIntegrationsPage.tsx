import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Building2,
  Check,
  Copy,
  KeyRound,
  Lock,
  Plug,
  Plus,
  RotateCcw,
  Shield,
  Terminal,
  Trash2,
  User,
  UserPlus,
  Users,
  X
} from 'lucide-react';
import type { AgentScope, WorkspaceRole } from '@teamdesk/shared';
import { Badge, getInitials } from '../components/Badge';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { ApiClientError, api, type ApiKeyDto, type MemberDto } from '../lib/api';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

const PAGE_LIMIT = 50;

function isApiKeyExpired(k: ApiKeyDto): boolean {
  if (!k.expiresAt) return false;
  const ts = new Date(k.expiresAt).getTime();
  return Number.isFinite(ts) && ts < Date.now();
}

const ALL_SCOPES: Array<{ scope: AgentScope; label: string }> = [
  { scope: 'tasks:read', label: 'tasks:read — Đọc bảng & danh sách Task' },
  { scope: 'tasks:write', label: 'tasks:write — Đẩy & cập nhật Task' },
  { scope: 'pages:read', label: 'pages:read — Đọc danh sách Space/Trang' },
  { scope: 'pages:write', label: 'pages:write — Đẩy tài liệu Markdown' },
  { scope: 'comments:write', label: 'comments:write — Ghi bình luận' }
];

export function SettingsIntegrationsPage() {
  const session = useWorkspaceStore((s) => s.session);
  const setSession = useWorkspaceStore((s) => s.setSession);
  const isAdmin = session?.role === 'admin';
  const queryClient = useQueryClient();

  const [createdPlainKey, setCreatedPlainKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [mcpTab, setMcpTab] = useState<'remote' | 'stdio'>('remote');
  const [copiedMcp, setCopiedMcp] = useState(false);
  const keyCopyTimerRef = useRef<number | null>(null);
  const snippetCopyTimerRef = useRef<number | null>(null);
  const mcpCopyTimerRef = useRef<number | null>(null);

  // Scoped section errors & feedback
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [workspaceSaved, setWorkspaceSaved] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSaved, setProfileSaved] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSaved, setPasswordSaved] = useState(false);
  const [apiKeyError, setApiKeyError] = useState<string | null>(null);
  const [memberError, setMemberError] = useState<string | null>(null);
  const [memberSuccess, setMemberSuccess] = useState<string | null>(null);
  const [showRevokedKeys, setShowRevokedKeys] = useState(false);

  // Admin Reset Member Password modal state
  const [resetTargetMember, setResetTargetMember] = useState<MemberDto | null>(null);
  const [resetPasswordInput, setResetPasswordInput] = useState('');
  const [resetPasswordConfirm, setResetPasswordConfirm] = useState('');
  const [resetPasswordError, setResetPasswordError] = useState<string | null>(null);
  const resetModalRef = useRef<HTMLFormElement | null>(null);

  useFocusTrap(resetModalRef, {
    isOpen: Boolean(resetTargetMember),
    onEscape: () => {
      setResetTargetMember(null);
      setResetPasswordInput('');
      setResetPasswordConfirm('');
      setResetPasswordError(null);
    },
    ignoreEscapeWhen: () => useWorkspaceStore.getState().commandPaletteOpen,
    captureEscape: true
  });

  // Workspace & Profile & Password forms
  const [workspaceName, setWorkspaceName] = useState(session?.workspace.name ?? '');
  const [displayName, setDisplayName] = useState(session?.user.displayName ?? '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  // Create API Key form state
  const [keyName, setKeyName] = useState('Antigravity Automation');
  const [expiresInDays, setExpiresInDays] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<AgentScope[]>([
    'tasks:read',
    'tasks:write',
    'pages:read',
    'pages:write'
  ]);

  // Create Member form state
  const [memberName, setMemberName] = useState('');
  const [memberEmail, setMemberEmail] = useState('');
  const [memberPassword, setMemberPassword] = useState('');
  const [memberRole, setMemberRole] = useState<WorkspaceRole>('member');

  useEffect(() => {
    setWorkspaceName(session?.workspace.name ?? '');
  }, [session?.workspace.name]);

  useEffect(() => {
    setDisplayName(session?.user.displayName ?? '');
  }, [session?.user.displayName]);

  useEffect(() => {
    return () => {
      if (keyCopyTimerRef.current !== null) window.clearTimeout(keyCopyTimerRef.current);
      if (snippetCopyTimerRef.current !== null) window.clearTimeout(snippetCopyTimerRef.current);
      if (mcpCopyTimerRef.current !== null) window.clearTimeout(mcpCopyTimerRef.current);
    };
  }, []);

  const membersQuery = useInfiniteQuery({
    queryKey: ['members', 'paginated'],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      pageParam === 0
        ? api.listMembers()
        : api.listMembers({ limit: PAGE_LIMIT, offset: pageParam }),
    getNextPageParam: (lastPage, allPages) => {
      const lastItems = Array.isArray(lastPage?.items) ? lastPage.items : [];
      if (!lastPage?.hasMore || lastItems.length === 0) return undefined;
      return allPages.reduce(
        (sum, page) => sum + (Array.isArray(page?.items) ? page.items.length : 0),
        0
      );
    }
  });

  const keysQuery = useInfiniteQuery({
    queryKey: ['api-keys', showRevokedKeys],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      if (pageParam === 0 && !showRevokedKeys) {
        return api.listApiKeys();
      }
      return api.listApiKeys({
        ...(showRevokedKeys ? { includeRevoked: true } : {}),
        ...(pageParam > 0 ? { limit: PAGE_LIMIT, offset: pageParam } : {})
      });
    },
    getNextPageParam: (lastPage, allPages) => {
      const lastItems = Array.isArray(lastPage?.items) ? lastPage.items : [];
      if (!lastPage?.hasMore || lastItems.length === 0) return undefined;
      return allPages.reduce(
        (sum, page) => sum + (Array.isArray(page?.items) ? page.items.length : 0),
        0
      );
    },
    enabled: isAdmin
  });

  const dbsQuery = useQuery({
    queryKey: ['all-databases'],
    queryFn: () => api.listDatabases(),
    enabled: isAdmin
  });

  const updateWorkspaceMutation = useMutation({
    mutationFn: (name: string) => api.updateWorkspace({ name }),
    onMutate: () => {
      setWorkspaceError(null);
      setWorkspaceSaved(false);
    },
    onSuccess: (res) => {
      setWorkspaceError(null);
      setWorkspaceSaved(true);
      if (session) {
        setSession({ ...session, workspace: res.workspace });
      }
      void queryClient.invalidateQueries({ queryKey: ['spaces'] });
      void queryClient.invalidateQueries({ queryKey: ['workspaces'] });
    },
    onError: (err) => {
      setWorkspaceError(err instanceof ApiClientError ? err.message : 'Cập nhật tên Workspace thất bại.');
    }
  });

  const updateProfileMutation = useMutation({
    mutationFn: (name: string) => api.updateProfile({ displayName: name }),
    onMutate: () => {
      setProfileError(null);
      setProfileSaved(false);
    },
    onSuccess: (res) => {
      setProfileError(null);
      setProfileSaved(true);
      if (session) {
        setSession({
          ...session,
          user: {
            ...session.user,
            displayName: res.user.displayName,
            avatarUrl: res.user.avatarUrl ?? null
          }
        });
      }
      void queryClient.invalidateQueries({ queryKey: ['members'] });
    },
    onError: (err) => {
      setProfileError(err instanceof ApiClientError ? err.message : 'Cập nhật hồ sơ thất bại.');
    }
  });

  const changePasswordMutation = useMutation({
    mutationFn: () => api.changePassword({ currentPassword, newPassword }),
    onMutate: () => {
      setPasswordError(null);
      setPasswordSaved(false);
    },
    onSuccess: () => {
      setPasswordError(null);
      setPasswordSaved(true);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    },
    onError: (err) => {
      setPasswordError(err instanceof ApiClientError ? err.message : 'Đổi mật khẩu thất bại.');
    }
  });

  const updateRoleMutation = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: WorkspaceRole }) =>
      api.updateMemberRole(userId, role),
    onSuccess: (_res, variables) => {
      setMemberError(null);
      if (session && variables.userId === session.user.id) {
        setSession({ ...session, role: variables.role });
        void queryClient.invalidateQueries({ queryKey: ['api-keys'] });
        void queryClient.invalidateQueries({ queryKey: ['spaces'] });
        void queryClient.invalidateQueries({ queryKey: ['all-databases'] });
      }
      void queryClient.invalidateQueries({ queryKey: ['members'] });
    },
    onError: (err) =>
      setMemberError(err instanceof ApiClientError ? err.message : 'Đổi phân quyền thất bại.')
  });

  const toggleMemberActiveMutation = useMutation({
    mutationFn: ({ userId, isActive }: { userId: string; isActive: boolean }) =>
      api.updateMember(userId, { isActive }),
    onSuccess: () => {
      setMemberError(null);
      void queryClient.invalidateQueries({ queryKey: ['members'] });
    },
    onError: (err) =>
      setMemberError(err instanceof ApiClientError ? err.message : 'Cập nhật trạng thái thành viên thất bại.')
  });

  const createMemberMutation = useMutation({
    mutationFn: () => {
      const trimmedName = memberName.trim();
      const trimmedEmail = memberEmail.trim();
      return api.createMember({
        email: trimmedEmail,
        role: memberRole,
        ...(trimmedName ? { displayName: trimmedName } : {}),
        ...(memberPassword ? { password: memberPassword } : {})
      });
    },
    onSuccess: (res) => {
      setMemberName('');
      setMemberEmail('');
      setMemberPassword('');
      setMemberError(null);
      setMemberSuccess(
        res.existingUserAdded
          ? `Đã thêm tài khoản hiện có (${res.member.email}) vào Workspace.`
          : `Đã tạo tài khoản thành viên ${res.member.displayName}.`
      );
      void queryClient.invalidateQueries({ queryKey: ['members'] });
    },
    onError: (err) => {
      setMemberSuccess(null);
      setMemberError(err instanceof ApiClientError ? err.message : 'Thêm thành viên thất bại.');
    }
  });

  const resetMemberPasswordMutation = useMutation({
    mutationFn: ({ userId, nextPassword }: { userId: string; nextPassword: string }) =>
      api.resetMemberPassword(userId, { newPassword: nextPassword }),
    onSuccess: (_res, vars) => {
      const label = resetTargetMember?.displayName ?? vars.userId;
      setResetTargetMember(null);
      setResetPasswordInput('');
      setResetPasswordConfirm('');
      setResetPasswordError(null);
      setMemberError(null);
      setMemberSuccess(`Đã đặt lại mật khẩu cho ${label}.`);
    },
    onError: (err) => {
      setResetPasswordError(
        err instanceof ApiClientError ? err.message : 'Đặt lại mật khẩu thành viên thất bại.'
      );
    }
  });

  const createKeyMutation = useMutation({
    mutationFn: (parsedExpires: number | null) =>
      api.createApiKey({
        name: keyName.trim(),
        scopes: selectedScopes,
        ...(parsedExpires !== null ? { expiresInDays: parsedExpires } : {})
      }),
    onSuccess: (res) => {
      setCreatedPlainKey(res.plainKey);
      setCopiedKey(false);
      setExpiresInDays('');
      setApiKeyError(null);
      void queryClient.invalidateQueries({ queryKey: ['api-keys'] });
    },
    onError: (err) =>
      setApiKeyError(err instanceof ApiClientError ? err.message : 'Tạo API Key thất bại.')
  });

  const revokeKeyMutation = useMutation({
    mutationFn: (keyId: string) => api.revokeApiKey(keyId),
    onSuccess: () => {
      setApiKeyError(null);
      void queryClient.invalidateQueries({ queryKey: ['api-keys'] });
    },
    onError: (err) =>
      setApiKeyError(err instanceof ApiClientError ? err.message : 'Thu hồi API Key thất bại.')
  });

  function toggleScope(scope: AgentScope) {
    setSelectedScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]
    );
  }

  async function copyPlainKey(val: string) {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedKey(true);
      if (keyCopyTimerRef.current !== null) window.clearTimeout(keyCopyTimerRef.current);
      keyCopyTimerRef.current = window.setTimeout(() => setCopiedKey(false), 2000);
    } catch {
      // Clipboard fallback unavailable
    }
  }

  async function copyCliSnippet(val: string) {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedSnippet(true);
      if (snippetCopyTimerRef.current !== null) window.clearTimeout(snippetCopyTimerRef.current);
      snippetCopyTimerRef.current = window.setTimeout(() => setCopiedSnippet(false), 2000);
    } catch {
      // Clipboard fallback unavailable
    }
  }

  async function copyMcpSnippet(val: string) {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedMcp(true);
      if (mcpCopyTimerRef.current !== null) window.clearTimeout(mcpCopyTimerRef.current);
      mcpCopyTimerRef.current = window.setTimeout(() => setCopiedMcp(false), 2000);
    } catch {
      // Clipboard fallback unavailable
    }
  }

  function handleCreateKeySubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!keyName.trim() || selectedScopes.length === 0) return;
    const rawExpires = expiresInDays.trim();
    let parsedExpires: number | null = null;
    if (rawExpires) {
      const n = Number(rawExpires);
      if (!Number.isInteger(n) || n < 1 || n > 365) {
        setApiKeyError('Thời hạn khóa phải là số nguyên từ 1 đến 365 ngày.');
        return;
      }
      parsedExpires = n;
    }
    setApiKeyError(null);
    createKeyMutation.mutate(parsedExpires);
  }

  function handlePasswordSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      setPasswordSaved(false);
      setPasswordError('Mật khẩu xác nhận không khớp.');
      return;
    }
    setPasswordError(null);
    setPasswordSaved(false);
    changePasswordMutation.mutate();
  }

  const members = useMemo(() => {
    const pages = membersQuery.data?.pages ?? [];
    const seen = new Set<string>();
    const merged: MemberDto[] = [];
    for (const p of pages) {
      const pageItems = Array.isArray(p?.items) ? p.items : [];
      for (const m of pageItems) {
        if (!seen.has(m.userId)) {
          seen.add(m.userId);
          merged.push(m);
        }
      }
    }
    return merged;
  }, [membersQuery.data?.pages]);

  const membersTotal = membersQuery.data?.pages[0]?.total ?? members.length;

  const apiKeys = useMemo(() => {
    const pages = keysQuery.data?.pages ?? [];
    const seen = new Set<string>();
    const merged: ApiKeyDto[] = [];
    for (const p of pages) {
      const pageItems = Array.isArray(p?.items) ? p.items : [];
      for (const k of pageItems) {
        if (!seen.has(k.id)) {
          seen.add(k.id);
          if (showRevokedKeys || !k.revokedAt) {
            merged.push(k);
          }
        }
      }
    }
    return merged;
  }, [keysQuery.data?.pages, showRevokedKeys]);

  const defaultDbId = dbsQuery.data?.items[0]?.id || '<DATABASE_UUID>';
  const apiUrlDisplay = (import.meta.env.VITE_API_URL || window.location.origin).replace(/\/+$/, '');
  const mcpKeyPlaceholder = createdPlainKey || '<TEAMDESK_AGENT_API_KEY>';

  const cliSnippet = `TEAMDESK_AGENT_API_KEY="${createdPlainKey || 'tdk_YOUR_API_KEY'}" \\
node scripts/agent_push_task.mjs \\
  --url ${apiUrlDisplay} \\
  --database-id "${defaultDbId}" \\
  --title "Triển khai tính năng mới từ Antigravity" \\
  --status todo \\
  --priority high \\
  --markdown "## Đặc tả\\n- [ ] Hoàn thành backend\\n- [ ] Kiểm thử E2E"`;

  const remoteMcpConfig = JSON.stringify(
    {
      mcpServers: {
        teamdesk: {
          url: `${apiUrlDisplay}/mcp`,
          headers: {
            'X-API-Key': mcpKeyPlaceholder
          }
        }
      }
    },
    null,
    2
  );

  const stdioMcpConfig = JSON.stringify(
    {
      mcpServers: {
        teamdesk: {
          command: 'node',
          args: ['packages/mcp/dist/index.js'],
          env: {
            TEAMDESK_API_URL: apiUrlDisplay,
            TEAMDESK_AGENT_API_KEY: mcpKeyPlaceholder
          }
        }
      }
    },
    null,
    2
  );

  const activeMcpConfig = mcpTab === 'remote' ? remoteMcpConfig : stdioMcpConfig;

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-8 space-y-10">
      <div className="border-b border-line pb-4">
        <h1 className="text-2xl font-bold tracking-tight text-ink">
          Quản trị Team &amp; Tích hợp Antigravity Agent
        </h1>
        <p className="mt-1 text-sm text-muted">
          Quản lý phân quyền nội bộ (
          <code className="rounded bg-surface px-1 py-0.5 font-mono text-xs text-ink">Admin / Member / Viewer</code>
          ) và khóa{' '}
          <code className="rounded bg-surface px-1 py-0.5 font-mono text-xs text-ink">X-API-Key</code>{' '}
          cho phép Antigravity đẩy task/tài liệu Markdown trực tiếp vào Workspace.
        </p>
      </div>

      {/* Section 0: Workspace & Account Settings */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Workspace Name Card */}
        <div className="rounded-xl border border-line bg-surface p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Building2 className="h-5 w-5 text-accent" />
            <h2 className="text-base font-semibold text-ink">Không gian làm việc (Workspace)</h2>
          </div>

          {workspaceError && (
            <div role="alert" className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{workspaceError}</span>
            </div>
          )}
          {workspaceSaved && (
            <p className="text-xs font-medium text-success">Đã cập nhật tên Workspace.</p>
          )}

          {isAdmin ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!workspaceName.trim()) {
                  setWorkspaceSaved(false);
                  setWorkspaceError('Tên Workspace không được để trống.');
                  return;
                }
                setWorkspaceError(null);
                setWorkspaceSaved(false);
                updateWorkspaceMutation.mutate(workspaceName.trim());
              }}
              className="space-y-3"
            >
              <div>
                <label htmlFor="workspace-name-input" className="mb-1 block text-xs font-semibold text-ink">
                  Tên Workspace
                </label>
                <input
                  id="workspace-name-input"
                  type="text"
                  required
                  value={workspaceName}
                  onChange={(e) => setWorkspaceName(e.target.value)}
                  className="w-full rounded-lg border border-border-ui/60 bg-bg px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                <span className="min-w-0 truncate">Slug: {session?.workspace.slug}</span>
                <button
                  type="submit"
                  disabled={updateWorkspaceMutation.isPending || !workspaceName.trim()}
                  className="min-h-[36px] sm:min-h-0 shrink-0 rounded-lg bg-accent px-3.5 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  Lưu tên Workspace
                </button>
              </div>
            </form>
          ) : (
            <div className="text-sm text-ink">
              <p className="font-medium">{session?.workspace.name}</p>
              <p className="mt-0.5 text-xs text-muted">Slug: {session?.workspace.slug}</p>
            </div>
          )}
        </div>

        {/* User Profile & Password Card */}
        <div className="rounded-xl border border-line bg-surface p-5 space-y-5">
          <div className="flex items-center gap-2">
            <User className="h-5 w-5 text-accent" />
            <h2 className="text-base font-semibold text-ink">Tài khoản cá nhân</h2>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (displayName.trim().length < 2) {
                setProfileSaved(false);
                setProfileError('Tên hiển thị phải có ít nhất 2 ký tự.');
                return;
              }
              setProfileError(null);
              setProfileSaved(false);
              updateProfileMutation.mutate(displayName.trim());
            }}
            className="space-y-2.5"
          >
            {profileError && (
              <div role="alert" className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{profileError}</span>
              </div>
            )}
            {profileSaved && (
              <p className="text-xs font-medium text-success">Đã cập nhật tên hiển thị.</p>
            )}
            <label htmlFor="profile-display-name" className="block text-xs font-semibold text-ink">
              Tên hiển thị
            </label>
            <div className="flex gap-2">
              <input
                id="profile-display-name"
                type="text"
                required
                minLength={2}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="min-w-0 flex-1 rounded-lg border border-border-ui/60 bg-bg px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
              />
              <button
                type="submit"
                disabled={updateProfileMutation.isPending}
                className="shrink-0 rounded-lg border border-line bg-bg px-3.5 py-2 text-xs font-semibold text-ink hover:border-accent hover:text-accent disabled:opacity-50"
              >
                Lưu hồ sơ
              </button>
            </div>
          </form>

          <form onSubmit={handlePasswordSubmit} className="space-y-2.5 border-t border-line pt-4">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
              <Lock className="h-3.5 w-3.5 text-muted" />
              <span>Đổi mật khẩu</span>
            </div>
            {passwordError && (
              <div role="alert" className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{passwordError}</span>
              </div>
            )}
            {passwordSaved && (
              <p className="text-xs font-medium text-success">Đổi mật khẩu thành công.</p>
            )}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <input
                type="password"
                required
                aria-label="Mật khẩu hiện tại"
                placeholder="Mật khẩu hiện tại"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="rounded-lg border border-border-ui/60 bg-bg px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
              />
              <input
                type="password"
                required
                minLength={8}
                aria-label="Mật khẩu mới"
                placeholder="Mật khẩu mới (>= 8 ký tự)"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="rounded-lg border border-border-ui/60 bg-bg px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
              />
              <input
                type="password"
                required
                minLength={8}
                aria-label="Xác nhận mật khẩu mới"
                placeholder="Xác nhận mật khẩu mới"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="rounded-lg border border-border-ui/60 bg-bg px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={changePasswordMutation.isPending}
                className="rounded-lg bg-accent px-3.5 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
              >
                Cập nhật mật khẩu
              </button>
            </div>
          </form>
        </div>
      </section>

      {/* Section 1: Agent API Keys */}
      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <KeyRound className="h-5 w-5 text-accent" />
          <h2 className="text-lg font-semibold text-ink">Agent API Keys (Antigravity Task Push)</h2>
        </div>

        {apiKeyError && (
          <div role="alert" className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{apiKeyError}</span>
          </div>
        )}

        {!isAdmin ? (
          <div className="rounded-xl border border-line bg-surface p-5 text-sm text-muted">
            <Shield className="mb-2 h-5 w-5 text-warning" />
            Chỉ quản trị viên (<strong>Admin</strong>) mới có quyền tạo và thu hồi Agent API Keys.
          </div>
        ) : (
          <div className="space-y-5">
            {/* Created Plaintext Key One-Time Banner */}
            {createdPlainKey && (
              <div className="rounded-xl border border-success/40 bg-success-soft p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 text-xs font-bold uppercase tracking-wide text-success">
                    Tạo API Key thành công — Hãy lưu ngay (chỉ hiển thị 1 lần duy nhất)
                  </span>
                  <button
                    type="button"
                    onClick={() => void copyPlainKey(createdPlainKey)}
                    className="inline-flex min-h-[36px] sm:min-h-0 shrink-0 items-center gap-1 rounded-md bg-success px-2.5 py-1.5 sm:py-1 text-xs font-semibold text-white hover:opacity-90"
                  >
                    {copiedKey ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    <span>{copiedKey ? 'Đã chép' : 'Chép Key'}</span>
                  </button>
                </div>
                <code
                  data-testid="created-api-key"
                  className="block overflow-x-auto rounded-lg bg-bg px-3 py-2 font-mono text-xs text-ink border border-success/30"
                >
                  {createdPlainKey}
                </code>
              </div>
            )}

            {/* Create Key Form */}
            <form
              onSubmit={handleCreateKeySubmit}
              className="rounded-xl border border-line bg-surface p-5 space-y-4"
            >
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-3">
                  <div>
                    <label htmlFor="api-key-name" className="mb-1 block text-xs font-semibold text-ink">
                      Tên khóa tích hợp
                    </label>
                    <input
                      id="api-key-name"
                      type="text"
                      required
                      value={keyName}
                      onChange={(e) => setKeyName(e.target.value)}
                      placeholder="Tên khóa tích hợp"
                      className="w-full rounded-lg border border-border-ui/60 bg-bg px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="api-key-expires" className="mb-1 block text-xs font-semibold text-ink">
                      Thời hạn (ngày, tùy chọn)
                    </label>
                    <input
                      id="api-key-expires"
                      name="expiresInDays"
                      type="number"
                      min={1}
                      max={365}
                      value={expiresInDays}
                      onChange={(e) => setExpiresInDays(e.target.value)}
                      placeholder="Không hết hạn (1–365 ngày)"
                      className="w-full rounded-lg border border-border-ui/60 bg-bg px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
                    />
                  </div>
                </div>
                <div>
                  <span className="mb-1 block text-xs font-semibold text-ink">Phạm vi quyền (Scopes)</span>
                  <div className="space-y-1.5">
                    {ALL_SCOPES.map((item) => (
                      <label key={item.scope} className="flex items-center gap-2 text-xs text-ink">
                        <input
                          type="checkbox"
                          checked={selectedScopes.includes(item.scope)}
                          onChange={() => toggleScope(item.scope)}
                          className="h-4 w-4 accent-accent"
                        />
                        <span>{item.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={createKeyMutation.isPending || !keyName.trim() || selectedScopes.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  <Plus className="h-4 w-4" />
                  <span>Tạo Agent API Key</span>
                </button>
              </div>
            </form>

            {/* Existing Keys Table */}
            {keysQuery.isError && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
              >
                <span className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>
                    {keysQuery.error instanceof ApiClientError
                      ? keysQuery.error.message
                      : 'Không thể tải danh sách Agent API Keys.'}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => void keysQuery.refetch()}
                  className="shrink-0 rounded border border-danger/30 px-2.5 py-1 text-xs font-medium hover:bg-bg"
                >
                  Thử lại
                </button>
              </div>
            )}

            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted">
                Danh sách Agent API Keys ({apiKeys.length})
              </span>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-ink">
                <input
                  type="checkbox"
                  checked={showRevokedKeys}
                  onChange={(e) => setShowRevokedKeys(e.target.checked)}
                  className="h-4 w-4 accent-accent"
                />
                <span>Hiện key đã thu hồi</span>
              </label>
            </div>

            <div className="overflow-x-auto rounded-xl border border-line bg-bg">
              <table className="w-full min-w-[740px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-line bg-surface text-xs font-medium text-muted">
                    <th className="px-4 py-2.5">Tên khóa</th>
                    <th className="px-4 py-2.5">Tiền tố</th>
                    <th className="px-4 py-2.5">Scopes</th>
                    <th className="px-4 py-2.5">Dùng gần nhất</th>
                    <th className="px-4 py-2.5">Hết hạn</th>
                    <th className="px-4 py-2.5">Trạng thái</th>
                    <th className="px-4 py-2.5 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {apiKeys.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-6 text-center text-xs text-muted">
                        Chưa có Agent API Key nào. Tạo khóa đầu tiên ở biểu mẫu trên.
                      </td>
                    </tr>
                  ) : (
                    apiKeys.map((k) => {
                      const expired = isApiKeyExpired(k);
                      return (
                        <tr key={k.id}>
                          <td className="px-4 py-3 font-medium text-ink">{k.name}</td>
                          <td className="px-4 py-3 font-mono text-xs text-muted">{k.keyPrefix}...</td>
                          <td className="px-4 py-3">
                            <div className="flex flex-wrap gap-1">
                              {k.scopes.map((sc) => (
                                <Badge key={sc} color="slate">
                                  {sc}
                                </Badge>
                              ))}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-xs text-muted whitespace-nowrap">
                            {k.lastUsedAt
                              ? new Date(k.lastUsedAt).toLocaleString('vi-VN', {
                                  day: '2-digit',
                                  month: '2-digit',
                                  year: 'numeric',
                                  hour: '2-digit',
                                  minute: '2-digit'
                                })
                              : 'Chưa dùng'}
                          </td>
                          <td className="px-4 py-3 text-xs text-muted whitespace-nowrap">
                            {k.expiresAt ? new Date(k.expiresAt).toLocaleDateString('vi-VN') : 'Không hết hạn'}
                          </td>
                          <td className="px-4 py-3">
                            {k.revokedAt ? (
                              <Badge color="rose">Đã thu hồi</Badge>
                            ) : expired ? (
                              <Badge color="amber">Hết hạn</Badge>
                            ) : (
                              <Badge color="emerald">Hoạt động</Badge>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right">
                            {!k.revokedAt && (
                              <button
                                type="button"
                                onClick={() => revokeKeyMutation.mutate(k.id)}
                                className="inline-flex min-h-[36px] sm:min-h-0 shrink-0 whitespace-nowrap items-center gap-1 rounded px-2 py-1 text-xs font-medium text-danger hover:bg-danger-soft"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                <span>Thu hồi</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {keysQuery.hasNextPage && (
              <div className="flex justify-center">
                <button
                  type="button"
                  disabled={keysQuery.isFetchingNextPage}
                  onClick={() => void keysQuery.fetchNextPage()}
                  className="inline-flex min-h-[36px] sm:min-h-0 items-center rounded-lg border border-line bg-surface px-4 py-1.5 text-xs font-semibold text-ink hover:border-accent hover:text-accent disabled:opacity-50"
                >
                  {keysQuery.isFetchingNextPage ? 'Đang tải...' : 'Tải thêm'}
                </button>
              </div>
            )}

            {/* Antigravity Quick CLI / cURL Guide */}
            <div className="rounded-xl border border-line bg-[#262522] p-4 text-[#f7f7f5]">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-[#8ec5fc]">
                  <Terminal className="h-4 w-4 shrink-0" strokeWidth={1.6} />
                  <span className="break-words">Lệnh đẩy Task trực tiếp từ Antigravity (API: {apiUrlDisplay})</span>
                </span>
                <button
                  type="button"
                  onClick={() => void copyCliSnippet(cliSnippet)}
                  className="inline-flex min-h-[36px] sm:min-h-0 shrink-0 items-center gap-1 rounded bg-[#383632] px-2.5 sm:px-2 py-1.5 sm:py-1 text-[11px] font-medium text-[#f7f7f5] transition-colors hover:bg-[#494640]"
                >
                  {copiedSnippet ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  <span>{copiedSnippet ? 'Đã chép lệnh' : 'Chép lệnh'}</span>
                </button>
              </div>
              <pre className="overflow-x-auto font-mono text-xs leading-relaxed text-[#e8e7e3]">
                <code>{cliSnippet}</code>
              </pre>
            </div>
          </div>
        )}
      </section>

      {/* Section 1B: MCP Server Connection Guide */}
      <section aria-label="Kết nối MCP Server" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Plug className="h-5 w-5 text-accent" strokeWidth={1.6} />
            <h2 className="text-lg font-semibold text-ink">
              Kết nối MCP Server (Antigravity / Cursor / Claude)
            </h2>
          </div>

          <div
            role="tablist"
            aria-label="Chế độ kết nối MCP Server"
            className="inline-flex rounded-lg border border-line bg-surface p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mcpTab === 'remote'}
              onClick={() => {
                setMcpTab('remote');
                setCopiedMcp(false);
              }}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                mcpTab === 'remote' ? 'bg-bg text-ink shadow-xs' : 'text-muted hover:text-ink'
              }`}
            >
              Remote HTTP (/mcp)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mcpTab === 'stdio'}
              onClick={() => {
                setMcpTab('stdio');
                setCopiedMcp(false);
              }}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                mcpTab === 'stdio' ? 'bg-bg text-ink shadow-xs' : 'text-muted hover:text-ink'
              }`}
            >
              Local Stdio (packages/mcp)
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-line bg-surface p-4 space-y-3">
          <p className="text-xs leading-relaxed text-muted">
            {mcpTab === 'remote' ? (
              <>
                Kết nối trực tiếp qua Streamable HTTP tại{' '}
                <code className="rounded bg-bg px-1.5 py-0.5 font-mono text-[11px] text-ink border border-line">
                  {apiUrlDisplay}/mcp
                </code>{' '}
                với header{' '}
                <code className="rounded bg-bg px-1.5 py-0.5 font-mono text-[11px] text-ink border border-line">
                  X-API-Key
                </code>
                .
              </>
            ) : (
              <>
                Chạy tiến trình MCP cục bộ qua Stdio bằng{' '}
                <code className="rounded bg-bg px-1.5 py-0.5 font-mono text-[11px] text-ink border border-line">
                  node packages/mcp/dist/index.js
                </code>{' '}
                với biến môi trường{' '}
                <code className="rounded bg-bg px-1.5 py-0.5 font-mono text-[11px] text-ink border border-line">
                  TEAMDESK_API_URL
                </code>{' '}
                và{' '}
                <code className="rounded bg-bg px-1.5 py-0.5 font-mono text-[11px] text-ink border border-line">
                  TEAMDESK_AGENT_API_KEY
                </code>
                .
              </>
            )}
          </p>

          <div className="rounded-lg border border-line bg-[#262522] p-4 text-[#f7f7f5]">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-mono text-[11px] text-[#c7c5be]">
                {mcpTab === 'remote' ? 'mcp_config.json — Remote HTTP' : 'mcp_config.json — Local Stdio'}
              </span>
              <button
                type="button"
                onClick={() => void copyMcpSnippet(activeMcpConfig)}
                className="inline-flex min-h-[36px] sm:min-h-0 shrink-0 items-center gap-1 rounded bg-[#383632] px-2.5 sm:px-2 py-1.5 sm:py-1 text-[11px] font-medium text-[#f7f7f5] transition-colors hover:bg-[#494640]"
              >
                {copiedMcp ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                <span>{copiedMcp ? 'Đã chép cấu hình MCP' : 'Chép cấu hình MCP'}</span>
              </button>
            </div>
            <pre
              data-testid="mcp-config-snippet"
              className="overflow-x-auto font-mono text-xs leading-relaxed text-[#e8e7e3]"
            >
              <code>{activeMcpConfig}</code>
            </pre>
          </div>
        </div>
      </section>

      {/* Section 2: Team Members & RBAC */}
      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <Users className="h-5 w-5 text-accent" />
          <h2 className="text-lg font-semibold text-ink">Thành viên nội bộ ({membersTotal})</h2>
        </div>

        {memberSuccess && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-success/30 bg-success-soft px-4 py-2.5 text-xs font-medium text-success">
            <span>{memberSuccess}</span>
            <button
              type="button"
              onClick={() => setMemberSuccess(null)}
              aria-label="Đóng thông báo"
              className="rounded p-0.5 hover:bg-bg/60"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {memberError && (
          <div role="alert" className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{memberError}</span>
          </div>
        )}

        {membersQuery.isError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
          >
            <span className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>
                {membersQuery.error instanceof ApiClientError
                  ? membersQuery.error.message
                  : 'Không thể tải danh sách thành viên.'}
              </span>
            </span>
            <button
              type="button"
              onClick={() => void membersQuery.refetch()}
              className="shrink-0 rounded border border-danger/30 px-2.5 py-1 text-xs font-medium hover:bg-bg"
            >
              Thử lại
            </button>
          </div>
        )}

        <div className="overflow-x-auto rounded-xl border border-line bg-bg">
          <table className="w-full min-w-[620px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-line bg-surface text-xs font-medium text-muted">
                <th className="px-4 py-2.5">Thành viên</th>
                <th className="px-4 py-2.5">Email</th>
                <th className="px-4 py-2.5">Vai trò</th>
                <th className="px-4 py-2.5">Trạng thái</th>
                {isAdmin && <th className="px-4 py-2.5 text-right">Thao tác</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {members.map((m) => (
                <tr key={m.userId}>
                  <td className="px-4 py-3">
                    <span className="inline-flex items-center gap-2.5 font-medium text-ink">
                      <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent">
                        {getInitials(m.displayName)}
                      </span>
                      {m.displayName}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs text-muted">{m.email}</td>
                  <td className="px-4 py-3">
                    {isAdmin ? (
                      <select
                        aria-label={`Vai trò của ${m.displayName}`}
                        value={m.role}
                        onChange={(e) =>
                          updateRoleMutation.mutate({ userId: m.userId, role: e.target.value as WorkspaceRole })
                        }
                        className="rounded-lg border border-line bg-bg px-2.5 py-1 text-xs font-medium text-ink"
                      >
                        <option value="admin">Admin</option>
                        <option value="member">Member</option>
                        <option value="viewer">Viewer</option>
                      </select>
                    ) : (
                      <Badge color={m.role === 'admin' ? 'blue' : m.role === 'member' ? 'emerald' : 'slate'}>
                        {m.role}
                      </Badge>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <Badge color={m.isActive ? 'emerald' : 'rose'}>
                      {m.isActive ? 'Hoạt động' : 'Đã khóa'}
                    </Badge>
                  </td>
                  {isAdmin && (
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                        <button
                          type="button"
                          aria-label={`Đặt lại mật khẩu cho ${m.displayName}`}
                          onClick={() => {
                            setResetTargetMember(m);
                            setResetPasswordInput('');
                            setResetPasswordConfirm('');
                            setResetPasswordError(null);
                          }}
                          className="inline-flex min-h-[36px] sm:min-h-0 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg border border-line bg-bg px-2.5 py-1 text-xs font-medium text-muted hover:border-accent hover:text-accent"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>Đặt lại mật khẩu</span>
                        </button>
                        <button
                          type="button"
                          aria-label={`${m.isActive ? 'Vô hiệu hóa' : 'Kích hoạt lại'} ${m.displayName}`}
                          disabled={toggleMemberActiveMutation.isPending || m.userId === session?.user.id}
                          onClick={() =>
                            toggleMemberActiveMutation.mutate({
                              userId: m.userId,
                              isActive: !m.isActive
                            })
                          }
                          className="min-h-[36px] sm:min-h-0 shrink-0 whitespace-nowrap rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink hover:border-accent hover:text-accent disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          {m.isActive ? 'Vô hiệu hóa' : 'Kích hoạt lại'}
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {membersQuery.hasNextPage && (
          <div className="flex justify-center">
            <button
              type="button"
              disabled={membersQuery.isFetchingNextPage}
              onClick={() => void membersQuery.fetchNextPage()}
              className="inline-flex min-h-[36px] sm:min-h-0 items-center rounded-lg border border-line bg-surface px-4 py-1.5 text-xs font-semibold text-ink hover:border-accent hover:text-accent disabled:opacity-50"
            >
              {membersQuery.isFetchingNextPage ? 'Đang tải...' : 'Tải thêm'}
            </button>
          </div>
        )}

        {isAdmin && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (memberName.trim() && memberName.trim().length < 2) {
                setMemberError('Tên hiển thị phải có ít nhất 2 ký tự.');
                return;
              }
              if (memberPassword && memberPassword.length < 8) {
                setMemberError('Mật khẩu phải có ít nhất 8 ký tự.');
                return;
              }
              setMemberError(null);
              createMemberMutation.mutate();
            }}
            className="rounded-xl border border-line bg-surface p-5 space-y-3"
          >
            <div className="flex items-center gap-1.5 text-sm font-semibold text-ink">
              <UserPlus className="h-4 w-4 text-accent" />
              <span>Thêm thành viên mới vào team</span>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <input
                type="text"
                aria-label="Họ và tên thành viên mới"
                value={memberName}
                onChange={(e) => setMemberName(e.target.value)}
                placeholder="Họ và tên"
                className="min-w-0 rounded-lg border border-line bg-bg px-3 py-2 text-xs text-ink"
              />
              <input
                required
                type="email"
                aria-label="Email thành viên mới"
                value={memberEmail}
                onChange={(e) => setMemberEmail(e.target.value)}
                placeholder="email@teamdesk.local"
                className="min-w-0 rounded-lg border border-line bg-bg px-3 py-2 text-xs text-ink"
              />
              <input
                type="password"
                aria-label="Mật khẩu thành viên mới"
                value={memberPassword}
                onChange={(e) => setMemberPassword(e.target.value)}
                placeholder="Mật khẩu (>= 8 ký tự)"
                className="min-w-0 rounded-lg border border-line bg-bg px-3 py-2 text-xs text-ink"
              />
              <div className="flex min-w-0 gap-2">
                <select
                  aria-label="Vai trò thành viên mới"
                  value={memberRole}
                  onChange={(e) => setMemberRole(e.target.value as WorkspaceRole)}
                  className="min-w-0 flex-1 rounded-lg border border-line bg-bg px-2.5 py-2 text-xs text-ink"
                >
                  <option value="member">Member</option>
                  <option value="viewer">Viewer</option>
                  <option value="admin">Admin</option>
                </select>
                <button
                  type="submit"
                  disabled={createMemberMutation.isPending}
                  className="min-h-[36px] sm:min-h-0 shrink-0 rounded-lg bg-accent px-3.5 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  Thêm
                </button>
              </div>
            </div>
            <p className="text-[11px] text-muted">
              Để trống mật khẩu nếu email đã có tài khoản trên hệ thống. Với người dùng mới hoàn toàn, hãy nhập họ tên và mật khẩu từ 8 ký tự trở lên.
            </p>
          </form>
        )}
      </section>

      {/* Admin Reset Member Password Modal */}
      {resetTargetMember && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Đặt lại mật khẩu thành viên"
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[var(--color-backdrop)] p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setResetTargetMember(null);
              setResetPasswordInput('');
              setResetPasswordConfirm('');
              setResetPasswordError(null);
            }
          }}
        >
          <form
            ref={resetModalRef}
            onSubmit={(e) => {
              e.preventDefault();
              if (resetPasswordInput.length < 8) {
                setResetPasswordError('Mật khẩu mới phải có ít nhất 8 ký tự.');
                return;
              }
              if (resetPasswordInput !== resetPasswordConfirm) {
                setResetPasswordError('Mật khẩu xác nhận không khớp.');
                return;
              }
              setResetPasswordError(null);
              resetMemberPasswordMutation.mutate({
                userId: resetTargetMember.userId,
                nextPassword: resetPasswordInput
              });
            }}
            className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-xl border border-line bg-bg p-5 shadow-xl space-y-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-ink">Đặt lại mật khẩu thành viên</h2>
                <p className="mt-0.5 text-xs text-muted">
                  {resetTargetMember.displayName} ({resetTargetMember.email})
                </p>
              </div>
              <button
                type="button"
                aria-label="Đóng hộp thoại đặt lại mật khẩu"
                onClick={() => {
                  setResetTargetMember(null);
                  setResetPasswordInput('');
                  setResetPasswordConfirm('');
                  setResetPasswordError(null);
                }}
                className="inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {resetPasswordError && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger"
              >
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{resetPasswordError}</span>
              </div>
            )}

            <div className="space-y-3">
              <div>
                <label htmlFor="admin-reset-password" className="mb-1 block text-xs font-semibold text-ink">
                  Mật khẩu mới
                </label>
                <input
                  id="admin-reset-password"
                  autoFocus
                  type="password"
                  required
                  minLength={8}
                  value={resetPasswordInput}
                  onChange={(e) => setResetPasswordInput(e.target.value)}
                  placeholder="Nhập mật khẩu mới (>= 8 ký tự)"
                  className="w-full rounded-lg border border-border-ui/60 bg-bg px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="admin-reset-password-confirm" className="mb-1 block text-xs font-semibold text-ink">
                  Xác nhận mật khẩu mới
                </label>
                <input
                  id="admin-reset-password-confirm"
                  type="password"
                  required
                  minLength={8}
                  value={resetPasswordConfirm}
                  onChange={(e) => setResetPasswordConfirm(e.target.value)}
                  placeholder="Nhập lại mật khẩu mới"
                  className="w-full rounded-lg border border-border-ui/60 bg-bg px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setResetTargetMember(null);
                  setResetPasswordInput('');
                  setResetPasswordConfirm('');
                  setResetPasswordError(null);
                }}
                className="rounded-lg border border-line px-3.5 py-2 text-xs font-medium text-muted hover:bg-surface-hover"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={resetMemberPasswordMutation.isPending}
                className="rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
              >
                Xác nhận đặt lại
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
