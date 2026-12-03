import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setQueryCacheClearer, setUnauthorizedHandler, type AuthSession } from '../src/lib/api';
import { LoginPage, sanitizeReturnTo, validateEmailFormat } from '../src/pages/LoginPage';
import { useWorkspaceStore } from '../src/store/useWorkspaceStore';

const ADMIN_SESSION: AuthSession = {
  user: {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'admin@teamdesk.local',
    displayName: 'Quang Thanh',
    avatarUrl: null
  },
  workspace: {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'TeamDesk HQ',
    slug: 'teamdesk-hq'
  },
  role: 'admin'
};

/**
 * Hardcoded light-only Notion literals that would break `:root[data-theme="dark"]`
 * contrast. Brand-colored Google mark fills (#4285F4 etc.) are intentionally allowed.
 */
const LIGHT_ONLY_COLOR_PATTERN =
  /#ffffff|#fff\b|#37352f|#787774|#a19e99|#f7f7f5|#fbfbfa|#2383e2|#0b6bcb|#d9483b|#fdf2f2|bg-white|rgba\(55,\s*53,\s*47/i;

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function renderLogin(initialEntry = '/login') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/" element={<div>Workspace Home</div>} />
        <Route path="/pages/:pageId" element={<div>Target Page View</div>} />
      </Routes>
    </MemoryRouter>
  );
}

function expectNoLightOnlyColors(container: HTMLElement) {
  const offending = container.innerHTML.match(LIGHT_ONLY_COLOR_PATTERN);
  expect(offending).toBeNull();
}

beforeEach(() => {
  useWorkspaceStore.setState({
    session: null,
    authChecked: true,
    isLoggingOut: false,
    activeSpaceId: null,
    sidePeekPageId: null,
    sidebarOpen: true,
    mobileDrawerOpen: false,
    commandPaletteOpen: false,
    wsConnected: false,
    presenceByRoom: {}
  });
  setUnauthorizedHandler(null);
  setQueryCacheClearer(null);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  delete document.documentElement.dataset.theme;
});

describe('Notion-style Login Flow & Onboarding UX', () => {
  it('renders Step 1 email-first landing cleanly and advances to Step 2 with zero API calls (anti-enumeration)', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    renderLogin();

    expect(screen.getByRole('heading', { name: 'Nghĩ là làm.' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Đăng nhập vào tài khoản TeamDesk' })
    ).toBeInTheDocument();

    const emailInput = screen.getByLabelText('Email nội bộ') as HTMLInputElement;
    expect(emailInput.value).toBe('');
    expect(emailInput.placeholder).toBe('Nhập địa chỉ email của bạn...');
    expect(screen.getByText('Sử dụng email tổ chức để cộng tác cùng đội ngũ')).toBeInTheDocument();

    // Step 1 must hide password field until email is confirmed
    expect(screen.queryByLabelText('Mật khẩu')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tiếp tục' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Google' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Passkey' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'SSO' })).toBeInTheDocument();

    // Advance via form submit (Enter key equivalent)
    fireEvent.change(emailInput, { target: { value: '  admin@teamdesk.local  ' } });
    fireEvent.submit(emailInput.closest('form')!);

    // Zero network probes allowed during email -> password reveal
    expect(fetchSpy).not.toHaveBeenCalled();

    const step2Email = screen.getByLabelText('Email nội bộ') as HTMLInputElement;
    expect(step2Email.value).toBe('admin@teamdesk.local');
    expect(step2Email).toHaveAttribute('readonly');

    const passwordInput = screen.getByLabelText('Mật khẩu') as HTMLInputElement;
    expect(passwordInput).toBeInTheDocument();
    expect(document.activeElement).toBe(passwordInput);
    expect(screen.getByLabelText(/Workspace Slug/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Đăng nhập vào Workspace' })).toBeInTheDocument();
  });

  it('validates empty and malformed emails on Step 1 without advancing or calling API', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    renderLogin();

    const emailInput = screen.getByLabelText('Email nội bộ');
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục' }));

    expect(screen.getByRole('alert')).toHaveTextContent('Vui lòng nhập địa chỉ email của bạn.');
    expect(emailInput).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByLabelText('Mật khẩu')).not.toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();

    fireEvent.change(emailInput, { target: { value: 'invalid-email-format' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    fireEvent.submit(emailInput.closest('form')!);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Địa chỉ email chưa đúng định dạng. Ví dụ: name@teamdesk.local'
    );
    expect(screen.queryByLabelText('Mật khẩu')).not.toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();

    expect(validateEmailFormat('x'.repeat(250) + '@teamdesk.local')).not.toBeNull();
    expect(validateEmailFormat('user@teamdesk.local')).toBeNull();
  });

  it('supports editing email back from Step 2, clears password/error, preserves email, and refocuses email input', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse(
        {
          type: 'about:blank',
          title: 'Unauthorized',
          status: 401,
          detail: 'Email or password is incorrect.',
          errorCode: 'INVALID_CREDENTIALS',
          traceId: 'trace-edit-back'
        },
        401
      )
    );

    renderLogin();

    fireEvent.change(screen.getByLabelText('Email nội bộ'), {
      target: { value: 'wrong-user@teamdesk.local' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục' }));

    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'WrongSecret99' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập vào Workspace' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Email or password is incorrect.');
    });

    // Step back via "Đổi email"
    fireEvent.click(screen.getByRole('button', { name: 'Đổi email' }));

    const emailInputAgain = screen.getByLabelText('Email nội bộ') as HTMLInputElement;
    expect(emailInputAgain.value).toBe('wrong-user@teamdesk.local');
    expect(emailInputAgain).not.toHaveAttribute('readonly');
    expect(document.activeElement).toBe(emailInputAgain);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Mật khẩu')).not.toBeInTheDocument();

    // Advancing again must have an empty password field (never retain stale secret)
    fireEvent.change(emailInputAgain, { target: { value: 'admin@teamdesk.local' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục' }));
    expect((screen.getByLabelText('Mật khẩu') as HTMLInputElement).value).toBe('');
  });

  it('toggles password visibility accessibly and requires non-empty password before network call', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    renderLogin();
    fireEvent.change(screen.getByLabelText('Email nội bộ'), {
      target: { value: 'admin@teamdesk.local' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục' }));

    const passwordInput = screen.getByLabelText('Mật khẩu') as HTMLInputElement;
    expect(passwordInput.type).toBe('password');

    const toggleBtn = screen.getByRole('button', { name: 'Hiện mật khẩu' });
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggleBtn);

    expect(passwordInput.type).toBe('text');
    const hideBtn = screen.getByRole('button', { name: 'Ẩn mật khẩu' });
    expect(hideBtn).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(hideBtn);
    expect(passwordInput.type).toBe('password');

    // Submitting blank password surfaces inline error and fires 0 requests
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập vào Workspace' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Vui lòng nhập mật khẩu của bạn.');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('submits Step 2 login, prevents double-submit while in flight, clears cache, and redirects to sanitized returnTo', async () => {
    const clearSpy = vi.fn();
    setQueryCacheClearer(clearSpy);

    let resolveLogin!: (res: Response) => void;
    const loginPromise = new Promise<Response>((resolve) => {
      resolveLogin = resolve;
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockReturnValue(loginPromise);

    renderLogin('/login?returnTo=%2Fpages%2Fpg-42');

    fireEvent.change(screen.getByLabelText('Email nội bộ'), {
      target: { value: 'admin@teamdesk.local' }
    });
    fireEvent.submit(screen.getByLabelText('Email nội bộ').closest('form')!);

    const passwordInput = screen.getByLabelText('Mật khẩu');
    fireEvent.change(passwordInput, { target: { value: 'Admin@123456' } });

    const form = passwordInput.closest('form')!;
    fireEvent.submit(form);
    // Immediate second submit while in flight must be ignored
    fireEvent.submit(form);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Đang đăng nhập/i })).toBeDisabled();

    resolveLogin(jsonResponse(ADMIN_SESSION, 200));

    await waitFor(() => {
      expect(screen.getByText('Target Page View')).toBeInTheDocument();
    });

    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(useWorkspaceStore.getState().session).toEqual(ADMIN_SESSION);

    // Verify open-redirect protection
    expect(sanitizeReturnTo('//evil.com')).toBe('/');
    expect(sanitizeReturnTo('/\\evil.com')).toBe('/');
    expect(sanitizeReturnTo('/login?next=/')).toBe('/');
    expect(sanitizeReturnTo('/pages/abc')).toBe('/pages/abc');
  });

  it('displays honest self-hosted guidance when clicking SSO/OAuth tiles with zero fake OAuth requests', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    renderLogin();

    for (const provider of ['Google', 'Passkey', 'SSO']) {
      const tile = screen.getByRole('button', { name: provider });
      fireEvent.click(tile);
      expect(tile).toHaveAttribute('aria-pressed', 'true');
      const status = screen.getByRole('status');
      expect(status).toHaveTextContent(
        'Máy chủ TeamDesk Self-Hosted hiện xác thực bằng Email & Mật khẩu nội bộ.'
      );
    }

    fireEvent.click(screen.getByRole('button', { name: 'Đóng thông báo SSO' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('switches cleanly to honest invite-only onboarding mode (zero /api/v1/auth/register calls) and returns to login', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    renderLogin();

    fireEvent.change(screen.getByLabelText('Email nội bộ'), {
      target: { value: 'newbie@teamdesk.local' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tham gia Workspace' }));

    expect(
      screen.getByRole('heading', { name: 'Tham gia Workspace nội bộ' })
    ).toBeInTheDocument();
    expect(screen.getByText(/Workspace nội bộ theo lời mời/i)).toBeInTheDocument();
    expect(screen.getByText('POST /api/v1/members')).toBeInTheDocument();
    expect(screen.getByText('newbie@teamdesk.local')).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Quay lại đăng nhập' }));

    expect(
      screen.getByRole('heading', { name: 'Đăng nhập vào tài khoản TeamDesk' })
    ).toBeInTheDocument();
    expect((screen.getByLabelText('Email nội bộ') as HTMLInputElement).value).toBe(
      'newbie@teamdesk.local'
    );
  });

  it('jumps directly to Step 2 on DEV demo quick-fill and hides demo strip when disabled in production', () => {
    renderLogin();

    fireEvent.click(screen.getByRole('button', { name: 'Admin' }));
    expect((screen.getByLabelText('Email nội bộ') as HTMLInputElement).value).toBe(
      'admin@teamdesk.local'
    );
    expect((screen.getByLabelText('Mật khẩu') as HTMLInputElement).value).toBe('Admin@123456');
    expect(screen.getByRole('button', { name: 'Đăng nhập vào Workspace' })).toBeInTheDocument();

    cleanup();
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_ENABLE_DEMO_ACCOUNTS', 'false');

    renderLogin();
    expect(screen.queryByRole('button', { name: 'Admin' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Member' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Viewer' })).not.toBeInTheDocument();
  });

  it('surfaces rate-limit (429) and network offline errors cleanly without exposing internals', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse(
          {
            type: 'about:blank',
            title: 'Too Many Login Attempts',
            status: 429,
            detail: 'Too many failed login attempts for this account from your IP.',
            errorCode: 'RATE_LIMITED',
            traceId: 'trace-429'
          },
          429
        )
      )
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));

    renderLogin();

    fireEvent.change(screen.getByLabelText('Email nội bộ'), {
      target: { value: 'admin@teamdesk.local' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục' }));
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'WrongPass99' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập vào Workspace' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Too many failed login attempts for this account from your IP.'
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập vào Workspace' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Không thể kết nối tới máy chủ TeamDesk API.'
      );
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('resets a stale isLoggingOut flag on mount so the next login cycle is never blocked, without any network call', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    useWorkspaceStore.setState({ isLoggingOut: true });

    renderLogin();

    expect(useWorkspaceStore.getState().isLoggingOut).toBe(false);
    expect(useWorkspaceStore.getState().session).toBeNull();
    expect(screen.getByRole('button', { name: 'Tiếp tục' })).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('also resets a stale isLoggingOut flag when an authenticated session is redirected to sanitized returnTo', () => {
    useWorkspaceStore.setState({ session: ADMIN_SESSION, isLoggingOut: true });

    renderLogin('/login?returnTo=%2Fpages%2Fpg-7');

    expect(screen.getByText('Target Page View')).toBeInTheDocument();
    expect(useWorkspaceStore.getState().isLoggingOut).toBe(false);
    expect(useWorkspaceStore.getState().session).toEqual(ADMIN_SESSION);
  });

  it('binds every login state to semantic theme tokens under [data-theme="dark"] with zero hardcoded light-only colors', () => {
    document.documentElement.dataset.theme = 'dark';
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const { container } = renderLogin();

    const shell = screen.getByTestId('notion-auth-shell');
    expect(shell).toHaveClass('bg-bg', 'text-ink');
    expect(shell).not.toHaveClass('bg-white');

    const cubeMarks = screen.getAllByTestId('teamdesk-cube-mark');
    expect(cubeMarks).toHaveLength(2);
    for (const mark of cubeMarks) {
      expect(mark.getAttribute('class')).toContain('text-ink');
      const strokes = Array.from(mark.querySelectorAll('path')).map((p) => p.getAttribute('stroke'));
      expect(strokes.length).toBeGreaterThan(0);
      expect(strokes.every((stroke) => stroke === 'currentColor')).toBe(true);
      expect(mark.querySelector('path')?.getAttribute('class')).toBe('fill-bg');
    }

    expect(screen.getByRole('heading', { name: 'Nghĩ là làm.' })).toHaveClass('text-ink');
    expect(screen.getByRole('button', { name: 'Tiếp tục' })).toHaveClass('bg-accent', 'text-white');
    expect(screen.getByLabelText('Email nội bộ')).toHaveClass('bg-bg', 'text-ink');

    // Step 1 + SSO honesty notice + validation alert
    expectNoLightOnlyColors(container);
    fireEvent.click(screen.getByRole('button', { name: 'Google' }));
    expect(screen.getByRole('button', { name: 'Google' })).toHaveClass('bg-accent-soft');
    expect(screen.getByRole('status')).toHaveClass('bg-surface', 'border-line');
    expectNoLightOnlyColors(container);
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục' }));
    expect(screen.getByRole('alert')).toHaveClass('bg-danger-soft', 'text-danger');
    expectNoLightOnlyColors(container);

    // Step 2 password reveal
    fireEvent.change(screen.getByLabelText('Email nội bộ'), {
      target: { value: 'admin@teamdesk.local' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục' }));
    expect(screen.getByLabelText('Email nội bộ')).toHaveClass('bg-surface', 'text-ink');
    expect(screen.getByLabelText('Mật khẩu')).toHaveClass('bg-bg', 'text-ink');
    expect(screen.getByRole('button', { name: 'Đăng nhập vào Workspace' })).toHaveClass('bg-accent');
    expectNoLightOnlyColors(container);

    // Invite-only onboarding panel
    fireEvent.click(screen.getByRole('button', { name: 'Tham gia Workspace' }));
    expect(screen.getByRole('region', { name: 'Hướng dẫn tham gia Workspace nội bộ' })).toHaveClass(
      'bg-surface',
      'border-line'
    );
    expectNoLightOnlyColors(container);

    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
