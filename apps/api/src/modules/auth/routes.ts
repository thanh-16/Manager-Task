import { isIP } from 'node:net';
import { and, asc, count, eq, sql } from 'drizzle-orm';
import { type Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import {
  AdminResetPasswordSchema,
  ChangePasswordSchema,
  LoginRequestSchema,
  RegisterUserRequestSchema,
  SwitchWorkspaceSchema,
  UpdateMemberRoleSchema,
  UpdateMemberSchema,
  UpdateProfileSchema,
  UpdateWorkspaceSchema,
  type WorkspaceRole
} from '@teamdesk/shared';
import { users, workspaceMembers, workspaces } from '../../db/schema.js';
import { AppError, parseJsonBody, assertUuid } from '../../lib/errors.js';
import { signAccessToken, verifyAccessToken } from '../../lib/jwt.js';
import { hashPassword, verifyPassword } from '../../lib/password.js';
import {
  AUTH_COOKIE_NAME,
  extractBearerOrCookieToken,
  getAuth,
  requireAuth,
  requireRole
} from '../../middleware/auth.js';
import type { AppDeps, AppEnv } from '../../types.js';

interface RateBucket {
  count: number;
  resetAt: number;
}

// Constant-time scrypt dummy hash used when email does not exist (eliminates account timing enumeration)
const DUMMY_SCRYPT_HASH =
  'scrypt$00112233445566778899aabbccddeeff$' +
  '0000000000000000000000000000000000000000000000000000000000000000' +
  '0000000000000000000000000000000000000000000000000000000000000000';

function normalizeValidIp(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
  return isIP(normalized) !== 0 ? normalized : null;
}

function extractClientIp(c: Context<AppEnv>, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = c.req.header('x-forwarded-for');
    if (xff) {
      const parts = xff.split(',');
      for (let i = parts.length - 1; i >= 0; i--) {
        const ip = normalizeValidIp(parts[i]);
        if (ip) {
          return ip;
        }
      }
    }
    const xRealIp = normalizeValidIp(c.req.header('x-real-ip'));
    if (xRealIp) {
      return xRealIp;
    }
  }

  const remoteAddr = (
    c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined
  )?.incoming?.socket?.remoteAddress;
  const validRemote = normalizeValidIp(typeof remoteAddr === 'string' ? remoteAddr : undefined);
  if (validRemote) {
    return validRemote;
  }
  return '127.0.0.1';
}

export function createAuthRouter(deps: AppDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  const loginAttempts = new Map<string, RateBucket>();
  const inFlightLogins = new Map<string, number>();
  const passwordChangeAttempts = new Map<string, RateBucket>();
  const maxPerIpEmail = deps.config.loginMaxPerIpEmail ?? 10;
  const maxPerIp = deps.config.loginMaxPerIp ?? 30;
  const maxInFlightPerIpEmail = 5;
  const maxInFlightPerIp = 15;
  const windowMs = 60_000;
  const passwordWindowMs = 15 * 60_000;
  const maxPasswordChangesPerWindow = 10;
  const maxBuckets = 10_000;

  function pruneExpiredMap(map: Map<string, RateBucket>, now: number): void {
    for (const [k, b] of map.entries()) {
      if (now > b.resetAt) map.delete(k);
    }
    while (map.size >= maxBuckets) {
      const oldestKey = map.keys().next().value;
      if (!oldestKey) break;
      map.delete(oldestKey);
    }
  }

  function assertLoginAllowed(c: Context<AppEnv>, ip: string, emailNormalized: string): void {
    const now = Date.now();
    const ipEmailKey = `ipEmail:${ip}:${emailNormalized}`;
    const ipKey = `ip:${ip}`;

    const ipEmailBucket = loginAttempts.get(ipEmailKey);
    if (ipEmailBucket && now <= ipEmailBucket.resetAt && ipEmailBucket.count >= maxPerIpEmail) {
      c.header('Retry-After', String(Math.max(1, Math.ceil((ipEmailBucket.resetAt - now) / 1000))));
      throw new AppError({
        status: 429,
        title: 'Too Many Login Attempts',
        detail: 'Too many failed login attempts for this account from your IP. Please try again shortly.',
        errorCode: 'RATE_LIMITED'
      });
    }

    const ipBucket = loginAttempts.get(ipKey);
    if (ipBucket && now <= ipBucket.resetAt && ipBucket.count >= maxPerIp) {
      c.header('Retry-After', String(Math.max(1, Math.ceil((ipBucket.resetAt - now) / 1000))));
      throw new AppError({
        status: 429,
        title: 'Too Many Login Attempts',
        detail: 'Too many failed login attempts from your IP address. Please wait before trying again.',
        errorCode: 'RATE_LIMITED'
      });
    }
  }

  function assertPasswordChangeAllowed(c: Context<AppEnv>, userId: string, ip: string): void {
    const now = Date.now();
    if (passwordChangeAttempts.size > 500) {
      pruneExpiredMap(passwordChangeAttempts, now);
    }
    const keys = [`user:${userId}`, `ip:${ip}`];
    for (const key of keys) {
      const bucket = passwordChangeAttempts.get(key);
      if (bucket && now <= bucket.resetAt && bucket.count >= maxPasswordChangesPerWindow) {
        c.header('Retry-After', String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
        throw new AppError({
          status: 429,
          title: 'Too Many Password Change Attempts',
          detail: 'Too many password change attempts. Please wait before trying again.',
          errorCode: 'RATE_LIMITED'
        });
      }
    }
    for (const key of keys) {
      const existing = passwordChangeAttempts.get(key);
      if (!existing || now > existing.resetAt) {
        passwordChangeAttempts.set(key, { count: 1, resetAt: now + passwordWindowMs });
      } else {
        existing.count += 1;
      }
    }
  }

  function incrementBucket(key: string, now: number): void {
    const existing = loginAttempts.get(key);
    if (!existing || now > existing.resetAt) {
      loginAttempts.set(key, { count: 1, resetAt: now + windowMs });
      return;
    }
    existing.count += 1;
  }

  function recordLoginFailure(ip: string, emailNormalized: string): void {
    const now = Date.now();
    if (loginAttempts.size > 500) {
      pruneExpiredMap(loginAttempts, now);
    }
    incrementBucket(`ipEmail:${ip}:${emailNormalized}`, now);
    incrementBucket(`ip:${ip}`, now);
  }

  function acquireLoginInFlightSlot(c: Context<AppEnv>, ip: string, emailNormalized: string): () => void {
    const ipEmailKey = `ipEmail:${ip}:${emailNormalized}`;
    const ipKey = `ip:${ip}`;
    const curIpEmail = inFlightLogins.get(ipEmailKey) ?? 0;
    const curIp = inFlightLogins.get(ipKey) ?? 0;
    if (curIpEmail >= maxInFlightPerIpEmail || curIp >= maxInFlightPerIp) {
      c.header('Retry-After', '1');
      throw new AppError({
        status: 429,
        title: 'Too Many Concurrent Login Attempts',
        detail: 'Too many simultaneous login requests. Please retry momentarily.',
        errorCode: 'RATE_LIMITED'
      });
    }
    inFlightLogins.set(ipEmailKey, curIpEmail + 1);
    inFlightLogins.set(ipKey, curIp + 1);
    return () => {
      const nextIpEmail = (inFlightLogins.get(ipEmailKey) ?? 1) - 1;
      if (nextIpEmail <= 0) inFlightLogins.delete(ipEmailKey);
      else inFlightLogins.set(ipEmailKey, nextIpEmail);
      const nextIp = (inFlightLogins.get(ipKey) ?? 1) - 1;
      if (nextIp <= 0) inFlightLogins.delete(ipKey);
      else inFlightLogins.set(ipKey, nextIp);
    };
  }

  function setSessionCookie(c: Context<AppEnv>, token: string): void {
    setCookie(c, AUTH_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: deps.config.cookieSecure,
      path: '/',
      maxAge: 60 * 60 * 24 * 7
    });
  }

  // POST /api/v1/auth/login
  router.post('/auth/login', async (c) => {
    const body = await parseJsonBody(c, LoginRequestSchema);
    const emailNormalized = body.email.toLowerCase();
    const clientIp = extractClientIp(c, deps.config.trustProxy);

    assertLoginAllowed(c, clientIp, emailNormalized);
    const releaseSlot = acquireLoginInFlightSlot(c, clientIp, emailNormalized);

    let user:
      | {
          userId: string;
          email: string;
          passwordHash: string;
          displayName: string;
          avatarUrl: string | null;
          isActive: boolean;
          tokenVersion: number;
        }
      | undefined;

    try {
      const userRows = await deps.db
        .select({
          userId: users.id,
          email: users.email,
          passwordHash: users.passwordHash,
          displayName: users.displayName,
          avatarUrl: users.avatarUrl,
          isActive: users.isActive,
          tokenVersion: users.tokenVersion
        })
        .from(users)
        .where(eq(users.email, emailNormalized))
        .limit(1);

      user = userRows[0];
      if (!user || !user.isActive) {
        await verifyPassword(body.password, DUMMY_SCRYPT_HASH);
        recordLoginFailure(clientIp, emailNormalized);
        throw new AppError({
          status: 401,
          title: 'Invalid Credentials',
          detail: 'Email or password is incorrect.',
          errorCode: 'INVALID_CREDENTIALS'
        });
      }

      const passwordOk = await verifyPassword(body.password, user.passwordHash);
      if (!passwordOk) {
        recordLoginFailure(clientIp, emailNormalized);
        throw new AppError({
          status: 401,
          title: 'Invalid Credentials',
          detail: 'Email or password is incorrect.',
          errorCode: 'INVALID_CREDENTIALS'
        });
      }
    } finally {
      releaseSlot();
    }

    // Credentials verified: clear per-(ip, email) failure bucket (keep per-IP ceiling intact against spraying)
    loginAttempts.delete(`ipEmail:${clientIp}:${emailNormalized}`);

    let membership:
      | {
          workspaceId: string;
          workspaceName: string;
          workspaceSlug: string;
          role: string;
          memberIsActive: boolean;
        }
      | undefined;

    if (body.workspaceSlug) {
      const membershipRows = await deps.db
        .select({
          workspaceId: workspaces.id,
          workspaceName: workspaces.name,
          workspaceSlug: workspaces.slug,
          role: workspaceMembers.role,
          memberIsActive: workspaceMembers.isActive
        })
        .from(workspaceMembers)
        .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
        .where(and(eq(workspaceMembers.userId, user.userId), eq(workspaces.slug, body.workspaceSlug)))
        .limit(1);

      const requested = membershipRows[0];
      if (!requested) {
        throw new AppError({
          status: 404,
          title: 'Workspace Not Found',
          detail: `Workspace '${body.workspaceSlug}' was not found or you are not a member.`,
          errorCode: 'WORKSPACE_NOT_FOUND'
        });
      }
      if (!requested.memberIsActive) {
        throw new AppError({
          status: 403,
          title: 'Account Deactivated',
          detail: `Your membership in workspace '${body.workspaceSlug}' has been deactivated.`,
          errorCode: 'ACCOUNT_DEACTIVATED'
        });
      }
      membership = requested;
    } else {
      const membershipRows = await deps.db
        .select({
          workspaceId: workspaces.id,
          workspaceName: workspaces.name,
          workspaceSlug: workspaces.slug,
          role: workspaceMembers.role,
          memberIsActive: workspaceMembers.isActive
        })
        .from(workspaceMembers)
        .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
        .where(eq(workspaceMembers.userId, user.userId))
        .orderBy(asc(workspaceMembers.joinedAt), asc(workspaces.id));

      if (membershipRows.length === 0) {
        throw new AppError({
          status: 401,
          title: 'Invalid Credentials',
          detail: 'Email or password is incorrect.',
          errorCode: 'INVALID_CREDENTIALS'
        });
      }

      const activeMembership = membershipRows.find((m) => m.memberIsActive);
      if (!activeMembership) {
        throw new AppError({
          status: 403,
          title: 'Account Deactivated',
          detail: 'Your workspace membership has been deactivated.',
          errorCode: 'ACCOUNT_DEACTIVATED'
        });
      }
      membership = activeMembership;
    }

    const token = await signAccessToken(
      {
        sub: user.userId,
        email: user.email,
        displayName: user.displayName,
        workspaceId: membership.workspaceId,
        role: membership.role as WorkspaceRole,
        tokenVersion: user.tokenVersion
      },
      deps.config.jwtSecret
    );

    setSessionCookie(c, token);
    c.header('Cache-Control', 'no-store');

    return c.json({
      token,
      user: {
        id: user.userId,
        email: user.email,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl
      },
      workspace: {
        id: membership.workspaceId,
        name: membership.workspaceName,
        slug: membership.workspaceSlug
      },
      role: membership.role
    });
  });

  // POST /api/v1/auth/logout (increments token_version to revoke active JWTs + clears cookie)
  router.post('/auth/logout', async (c) => {
    const token = extractBearerOrCookieToken(c.req.header('authorization'), getCookie(c, AUTH_COOKIE_NAME));
    if (token) {
      const claims = await verifyAccessToken(token, deps.config.jwtSecret);
      if (claims) {
        const updated = await deps.db
          .update(users)
          .set({
            tokenVersion: sql`${users.tokenVersion} + 1`,
            updatedAt: new Date()
          })
          .where(and(eq(users.id, claims.sub), eq(users.tokenVersion, claims.tokenVersion)))
          .returning({ tokenVersion: users.tokenVersion });
        if (updated[0]) {
          deps.realtime.revokeUserTokenVersion?.(claims.sub, updated[0].tokenVersion);
        }
      }
    }
    deleteCookie(c, AUTH_COOKIE_NAME, { path: '/' });
    return c.json({ ok: true });
  });

  // GET /api/v1/auth/session (Silent browser bootstrap check — returns 200 authenticated:false instead of noisy 401)
  router.get('/auth/session', async (c) => {
    const token = extractBearerOrCookieToken(c.req.header('authorization'), getCookie(c, AUTH_COOKIE_NAME));
    if (!token) {
      return c.json({ authenticated: false, session: null });
    }
    const claims = await verifyAccessToken(token, deps.config.jwtSecret);
    if (!claims) {
      return c.json({ authenticated: false, session: null });
    }
    const rows = await deps.db
      .select({
        userId: users.id,
        email: users.email,
        displayName: users.displayName,
        avatarUrl: users.avatarUrl,
        userIsActive: users.isActive,
        memberIsActive: workspaceMembers.isActive,
        tokenVersion: users.tokenVersion,
        workspaceId: workspaces.id,
        workspaceName: workspaces.name,
        workspaceSlug: workspaces.slug,
        role: workspaceMembers.role
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(and(eq(workspaceMembers.userId, claims.sub), eq(workspaceMembers.workspaceId, claims.workspaceId)))
      .limit(1);

    const m = rows[0];
    if (!m || !m.userIsActive || !m.memberIsActive || m.tokenVersion !== claims.tokenVersion) {
      return c.json({ authenticated: false, session: null });
    }
    return c.json({
      authenticated: true,
      session: {
        user: { id: m.userId, email: m.email, displayName: m.displayName, avatarUrl: m.avatarUrl },
        workspace: { id: m.workspaceId, name: m.workspaceName, slug: m.workspaceSlug },
        role: m.role
      }
    });
  });

  // GET /api/v1/auth/me
  router.get('/auth/me', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const ws = await deps.db
      .select({ id: workspaces.id, name: workspaces.name, slug: workspaces.slug })
      .from(workspaces)
      .where(eq(workspaces.id, auth.workspaceId))
      .limit(1);

    return c.json({
      user: {
        id: auth.userId,
        email: auth.email,
        displayName: auth.displayName,
        avatarUrl: auth.avatarUrl ?? null
      },
      workspace: ws[0] ?? { id: auth.workspaceId, name: 'Workspace', slug: 'workspace' },
      role: auth.role
    });
  });

  // PATCH /api/v1/auth/me
  router.patch('/auth/me', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const body = await parseJsonBody(c, UpdateProfileSchema);
    const updated = await deps.db
      .update(users)
      .set({ displayName: body.displayName, updatedAt: new Date() })
      .where(eq(users.id, auth.userId))
      .returning({
        id: users.id,
        email: users.email,
        displayName: users.displayName,
        avatarUrl: users.avatarUrl
      });

    return c.json({ user: updated[0]! });
  });

  // PATCH /api/v1/auth/password
  router.patch('/auth/password', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const clientIp = extractClientIp(c, deps.config.trustProxy);
    assertPasswordChangeAllowed(c, auth.userId, clientIp);
    const body = await parseJsonBody(c, ChangePasswordSchema);

    const existing = await deps.db
      .select({
        id: users.id,
        email: users.email,
        displayName: users.displayName,
        passwordHash: users.passwordHash
      })
      .from(users)
      .where(eq(users.id, auth.userId))
      .limit(1);

    const user = existing[0];
    if (!user) {
      throw new AppError({
        status: 401,
        title: 'Session Revoked',
        detail: 'Account no longer exists.',
        errorCode: 'SESSION_REVOKED'
      });
    }

    const currentOk = await verifyPassword(body.currentPassword, user.passwordHash);
    if (!currentOk) {
      throw new AppError({
        status: 401,
        title: 'Invalid Credentials',
        detail: 'Current password is incorrect.',
        errorCode: 'INVALID_CREDENTIALS'
      });
    }

    const newHash = await hashPassword(body.newPassword);
    const updated = await deps.db
      .update(users)
      .set({
        passwordHash: newHash,
        tokenVersion: sql`${users.tokenVersion} + 1`,
        updatedAt: new Date()
      })
      .where(and(eq(users.id, auth.userId), eq(users.tokenVersion, auth.tokenVersion), eq(users.isActive, true)))
      .returning({ tokenVersion: users.tokenVersion });

    if (updated.length === 0) {
      throw new AppError({
        status: 401,
        title: 'Session Revoked',
        detail: 'Phiên đăng nhập đã bị thu hồi.',
        errorCode: 'SESSION_REVOKED'
      });
    }

    const newTokenVersion = updated[0]!.tokenVersion;
    deps.realtime.revokeUserTokenVersion?.(auth.userId, newTokenVersion, 'Session rotated');
    const token = await signAccessToken(
      {
        sub: user.id,
        email: user.email,
        displayName: user.displayName,
        workspaceId: auth.workspaceId,
        role: auth.role,
        tokenVersion: newTokenVersion
      },
      deps.config.jwtSecret
    );

    setSessionCookie(c, token);
    c.header('Cache-Control', 'no-store');
    return c.json({ ok: true, token });
  });

  // GET /api/v1/auth/workspaces
  router.get('/auth/workspaces', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const rows = await deps.db
      .select({
        id: workspaces.id,
        name: workspaces.name,
        slug: workspaces.slug,
        role: workspaceMembers.role,
        joinedAt: workspaceMembers.joinedAt
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(and(eq(workspaceMembers.userId, auth.userId), eq(workspaceMembers.isActive, true)))
      .orderBy(asc(workspaceMembers.joinedAt), asc(workspaces.name));

    return c.json({
      items: rows.map((r) => ({
        ...r,
        isCurrent: r.id === auth.workspaceId
      }))
    });
  });

  // POST /api/v1/auth/switch-workspace
  router.post('/auth/switch-workspace', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const body = await parseJsonBody(c, SwitchWorkspaceSchema);

    const wsFilter = body.workspaceId
      ? eq(workspaces.id, body.workspaceId)
      : eq(workspaces.slug, body.workspaceSlug!);

    const rows = await deps.db
      .select({
        userId: users.id,
        email: users.email,
        displayName: users.displayName,
        avatarUrl: users.avatarUrl,
        userIsActive: users.isActive,
        memberIsActive: workspaceMembers.isActive,
        tokenVersion: users.tokenVersion,
        workspaceId: workspaces.id,
        workspaceName: workspaces.name,
        workspaceSlug: workspaces.slug,
        role: workspaceMembers.role
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(and(eq(workspaceMembers.userId, auth.userId), wsFilter))
      .limit(1);

    const target = rows[0];
    if (!target) {
      throw new AppError({
        status: 404,
        title: 'Workspace Not Found',
        detail: 'Target workspace does not exist or you are not a member.',
        errorCode: 'WORKSPACE_NOT_FOUND'
      });
    }
    if (!target.userIsActive) {
      throw new AppError({
        status: 401,
        title: 'Session Revoked',
        detail: 'Account is inactive.',
        errorCode: 'SESSION_REVOKED'
      });
    }
    if (!target.memberIsActive) {
      throw new AppError({
        status: 403,
        title: 'Account Deactivated',
        detail: 'Your membership in the target workspace has been deactivated.',
        errorCode: 'ACCOUNT_DEACTIVATED'
      });
    }

    const token = await signAccessToken(
      {
        sub: target.userId,
        email: target.email,
        displayName: target.displayName,
        workspaceId: target.workspaceId,
        role: target.role as WorkspaceRole,
        tokenVersion: target.tokenVersion
      },
      deps.config.jwtSecret
    );

    setSessionCookie(c, token);
    c.header('Cache-Control', 'no-store');

    return c.json({
      token,
      user: {
        id: target.userId,
        email: target.email,
        displayName: target.displayName,
        avatarUrl: target.avatarUrl
      },
      workspace: {
        id: target.workspaceId,
        name: target.workspaceName,
        slug: target.workspaceSlug
      },
      role: target.role
    });
  });

  // GET /api/v1/members?limit=100&offset=0&q=&includeInactive=true
  router.get('/members', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const rawLimit = Number(c.req.query('limit') || 100);
    const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.trunc(rawLimit))) : 100;
    const rawOffset = Number(c.req.query('offset') || 0);
    const offset = Number.isFinite(rawOffset) ? Math.min(100_000, Math.max(0, Math.trunc(rawOffset))) : 0;
    const q = (c.req.query('q') || '').trim();
    const includeInactiveParam = c.req.query('includeInactive')?.trim().toLowerCase();
    const includeInactive = includeInactiveParam !== 'false';

    const conditions = [eq(workspaceMembers.workspaceId, auth.workspaceId)];
    if (!includeInactive) {
      conditions.push(eq(users.isActive, true));
      conditions.push(eq(workspaceMembers.isActive, true));
    }
    if (q) {
      const normRes = await deps.pool.query<{ unaccented: string }>('SELECT public.immutable_unaccent($1) AS unaccented', [
        q
      ]);
      const unaccentQ = (normRes.rows[0]?.unaccented ?? q).trim() || q;
      const escapedQ = unaccentQ.replace(/[\\%_]/g, (ch) => `\\${ch}`);
      const pattern = `%${escapedQ}%`;
      conditions.push(
        sql`(public.immutable_unaccent(${users.displayName}) ILIKE ${pattern} ESCAPE '\\' OR public.immutable_unaccent(${users.email}) ILIKE ${pattern} ESCAPE '\\')`
      );
    }

    const whereClause = and(...conditions);

    const [totalRows, rows] = await Promise.all([
      deps.db
        .select({ total: count() })
        .from(workspaceMembers)
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(whereClause),
      deps.db
        .select({
          userId: users.id,
          email: users.email,
          displayName: users.displayName,
          avatarUrl: users.avatarUrl,
          userIsActive: users.isActive,
          memberIsActive: workspaceMembers.isActive,
          role: workspaceMembers.role,
          joinedAt: workspaceMembers.joinedAt
        })
        .from(workspaceMembers)
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(whereClause)
        .orderBy(asc(users.displayName), asc(users.id))
        .limit(limit)
        .offset(offset)
    ]);

    const total = Number(totalRows[0]?.total ?? 0);

    return c.json({
      items: rows.map((r) => ({
        userId: r.userId,
        email: r.email,
        displayName: r.displayName,
        avatarUrl: r.avatarUrl,
        isActive: r.userIsActive && r.memberIsActive,
        role: r.role,
        joinedAt: r.joinedAt
      })),
      total,
      limit,
      offset,
      hasMore: offset + rows.length < total
    });
  });

  // POST /api/v1/members (Admin adds existing multi-workspace user OR creates new internal team member)
  router.post('/members', requireAuth(deps), requireRole('admin'), async (c) => {
    const auth = getAuth(c);
    const body = await parseJsonBody(c, RegisterUserRequestSchema);
    const emailNormalized = body.email.toLowerCase();

    const existingUsers = await deps.db
      .select({
        userId: users.id,
        email: users.email,
        displayName: users.displayName,
        avatarUrl: users.avatarUrl,
        isActive: users.isActive
      })
      .from(users)
      .where(eq(users.email, emailNormalized))
      .limit(1);

    const existingUser = existingUsers[0];
    if (existingUser) {
      if (!existingUser.isActive) {
        throw new AppError({
          status: 409,
          title: 'User Account Inactive',
          detail: `User '${emailNormalized}' is globally deactivated and cannot be added to this workspace.`,
          errorCode: 'USER_INACTIVE'
        });
      }
      const existingMembership = await deps.db
        .select({ userId: workspaceMembers.userId, isActive: workspaceMembers.isActive })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, auth.workspaceId), eq(workspaceMembers.userId, existingUser.userId)))
        .limit(1);

      if (existingMembership[0]) {
        if (existingMembership[0].isActive) {
          throw new AppError({
            status: 409,
            title: 'Member Already Exists',
            detail: `User '${emailNormalized}' is already a member of this workspace.`,
            errorCode: 'EMAIL_ALREADY_EXISTS'
          });
        }

        const reactivated = await deps.db
          .update(workspaceMembers)
          .set({ isActive: true, role: body.role })
          .where(
            and(
              eq(workspaceMembers.workspaceId, auth.workspaceId),
              eq(workspaceMembers.userId, existingUser.userId),
              eq(workspaceMembers.isActive, false)
            )
          )
          .returning({
            role: workspaceMembers.role,
            isActive: workspaceMembers.isActive,
            joinedAt: workspaceMembers.joinedAt
          });

        if (reactivated.length === 0) {
          throw new AppError({
            status: 409,
            title: 'Member Already Exists',
            detail: `User '${emailNormalized}' is already a member of this workspace.`,
            errorCode: 'EMAIL_ALREADY_EXISTS'
          });
        }

        return c.json(
          {
            member: {
              ...existingUser,
              isActive: existingUser.isActive && reactivated[0]!.isActive,
              role: reactivated[0]!.role,
              joinedAt: reactivated[0]!.joinedAt
            },
            existingUserAdded: true
          },
          201
        );
      }

      const insertedMember = await deps.db
        .insert(workspaceMembers)
        .values({
          workspaceId: auth.workspaceId,
          userId: existingUser.userId,
          role: body.role,
          isActive: true
        })
        .onConflictDoNothing()
        .returning({
          role: workspaceMembers.role,
          isActive: workspaceMembers.isActive,
          joinedAt: workspaceMembers.joinedAt
        });

      if (!insertedMember[0]) {
        throw new AppError({
          status: 409,
          title: 'Member Already Exists',
          detail: `User '${emailNormalized}' is already a member of this workspace.`,
          errorCode: 'EMAIL_ALREADY_EXISTS'
        });
      }

      return c.json(
        {
          member: {
            ...existingUser,
            isActive: existingUser.isActive && insertedMember[0].isActive,
            role: insertedMember[0].role,
            joinedAt: insertedMember[0].joinedAt
          },
          existingUserAdded: true
        },
        201
      );
    }

    const fieldErrors: Record<string, string[]> = {};
    if (!body.password) {
      fieldErrors.password = ['Password is required when creating a new user.'];
    }
    if (!body.displayName) {
      fieldErrors.displayName = ['Display name is required when creating a new user.'];
    }
    if (Object.keys(fieldErrors).length > 0) {
      throw new AppError({
        status: 422,
        title: 'Validation Failed',
        detail: 'Password and displayName are required for a new user.',
        errorCode: 'VALIDATION_ERROR',
        errors: fieldErrors
      });
    }

    const passwordHash = await hashPassword(body.password!);
    let created;
    try {
      created = await deps.db.transaction(async (tx) => {
        const inserted = await tx
          .insert(users)
          .values({
            email: emailNormalized,
            passwordHash,
            displayName: body.displayName!
          })
          .returning({
            userId: users.id,
            email: users.email,
            displayName: users.displayName,
            avatarUrl: users.avatarUrl,
            isActive: users.isActive
          });

        const user = inserted[0]!;
        const member = await tx
          .insert(workspaceMembers)
          .values({
            workspaceId: auth.workspaceId,
            userId: user.userId,
            role: body.role
          })
          .returning({ role: workspaceMembers.role, joinedAt: workspaceMembers.joinedAt });

        return { ...user, role: member[0]!.role, joinedAt: member[0]!.joinedAt };
      });
    } catch (err) {
      const pgCode =
        (err as { code?: string; cause?: { code?: string } })?.code ||
        (err as { cause?: { code?: string } })?.cause?.code;
      if (pgCode === '23505') {
        throw new AppError({
          status: 409,
          title: 'User Already Exists',
          detail: `A user with email '${emailNormalized}' already exists.`,
          errorCode: 'EMAIL_ALREADY_EXISTS'
        });
      }
      throw err;
    }

    return c.json({ member: created }, 201);
  });

  // PATCH /api/v1/members/:userId (Admin only — update role and/or isActive with self-deactivation & active last-admin guard)
  router.patch('/members/:userId', requireAuth(deps), requireRole('admin'), async (c) => {
    const auth = getAuth(c);
    const targetUserId = assertUuid(c.req.param('userId'), 'userId');
    const body = await parseJsonBody(c, UpdateMemberSchema);

    if (body.isActive === false && targetUserId === auth.userId) {
      throw new AppError({
        status: 409,
        title: 'Self Deactivation Forbidden',
        detail: 'Cannot deactivate your own account.',
        errorCode: 'SELF_DEACTIVATION_FORBIDDEN'
      });
    }

    const updatedMember = await deps.db.transaction(async (tx) => {
      const lockedMembers = await tx
        .select({
          userId: workspaceMembers.userId,
          role: workspaceMembers.role,
          memberIsActive: workspaceMembers.isActive,
          joinedAt: workspaceMembers.joinedAt,
          email: users.email,
          displayName: users.displayName,
          avatarUrl: users.avatarUrl,
          userIsActive: users.isActive
        })
        .from(workspaceMembers)
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(eq(workspaceMembers.workspaceId, auth.workspaceId))
        .orderBy(asc(workspaceMembers.userId))
        .for('update');

      const existing = lockedMembers.find((m) => m.userId === targetUserId);
      if (!existing) {
        throw new AppError({
          status: 404,
          title: 'Member Not Found',
          detail: 'Target user is not a member of this workspace.',
          errorCode: 'MEMBER_NOT_FOUND'
        });
      }

      const effectiveExistingActive = existing.userIsActive && existing.memberIsActive;
      const nextRole = body.role ?? (existing.role as WorkspaceRole);
      const nextMemberActive = body.isActive ?? existing.memberIsActive;
      const nextEffectiveActive = existing.userIsActive && nextMemberActive;
      const activeAdminCount = lockedMembers.filter(
        (m) => m.role === 'admin' && m.userIsActive && m.memberIsActive
      ).length;

      if (
        existing.role === 'admin' &&
        effectiveExistingActive &&
        (nextRole !== 'admin' || !nextEffectiveActive) &&
        activeAdminCount <= 1
      ) {
        throw new AppError({
          status: 409,
          title: 'Last Admin Protected',
          detail: 'Cannot demote or deactivate the last active admin in the workspace.',
          errorCode: 'LAST_ADMIN_REQUIRED'
        });
      }

      const memberUpdates: Partial<{ role: WorkspaceRole; isActive: boolean }> = {};
      if (body.role !== undefined && body.role !== existing.role) {
        memberUpdates.role = body.role;
      }
      if (body.isActive !== undefined && body.isActive !== existing.memberIsActive) {
        memberUpdates.isActive = body.isActive;
      }

      if (Object.keys(memberUpdates).length > 0) {
        await tx
          .update(workspaceMembers)
          .set(memberUpdates)
          .where(and(eq(workspaceMembers.workspaceId, auth.workspaceId), eq(workspaceMembers.userId, targetUserId)));
      }

      return {
        userId: existing.userId,
        email: existing.email,
        displayName: existing.displayName,
        avatarUrl: existing.avatarUrl,
        isActive: nextEffectiveActive,
        role: nextRole,
        joinedAt: existing.joinedAt
      };
    });

    if (body.isActive === false) {
      await deps.realtime.syncUserAccess?.(auth.workspaceId, targetUserId, { disconnectWorkspaceOnly: true });
    } else if (body.role !== undefined) {
      await deps.realtime.syncUserAccess?.(auth.workspaceId, targetUserId);
    }

    return c.json({ member: updatedMember });
  });

  // PATCH /api/v1/members/:userId/role (Admin only — serialized inside transaction with FOR UPDATE)
  router.patch('/members/:userId/role', requireAuth(deps), requireRole('admin'), async (c) => {
    const auth = getAuth(c);
    const targetUserId = assertUuid(c.req.param('userId'), 'userId');
    const body = await parseJsonBody(c, UpdateMemberRoleSchema);

    await deps.db.transaction(async (tx) => {
      const lockedMembers = await tx
        .select({
          userId: workspaceMembers.userId,
          role: workspaceMembers.role,
          memberIsActive: workspaceMembers.isActive,
          userIsActive: users.isActive
        })
        .from(workspaceMembers)
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(eq(workspaceMembers.workspaceId, auth.workspaceId))
        .orderBy(asc(workspaceMembers.userId))
        .for('update');

      const existing = lockedMembers.find((m) => m.userId === targetUserId);
      if (!existing) {
        throw new AppError({
          status: 404,
          title: 'Member Not Found',
          detail: 'Target user is not a member of this workspace.',
          errorCode: 'MEMBER_NOT_FOUND'
        });
      }

      if (existing.role === 'admin' && existing.userIsActive && existing.memberIsActive && body.role !== 'admin') {
        const activeAdminCount = lockedMembers.filter(
          (m) => m.role === 'admin' && m.userIsActive && m.memberIsActive
        ).length;
        if (activeAdminCount <= 1) {
          throw new AppError({
            status: 409,
            title: 'Last Admin Protected',
            detail: 'Cannot demote the last active admin in the workspace.',
            errorCode: 'LAST_ADMIN_REQUIRED'
          });
        }
      }

      await tx
        .update(workspaceMembers)
        .set({ role: body.role })
        .where(and(eq(workspaceMembers.workspaceId, auth.workspaceId), eq(workspaceMembers.userId, targetUserId)));
    });

    await deps.realtime.syncUserAccess?.(auth.workspaceId, targetUserId);

    return c.json({ userId: targetUserId, role: body.role });
  });

  // POST /api/v1/members/:userId/reset-password (Admin-only password reset with cross-tenant isolation & immediate WS revocation)
  router.post('/members/:userId/reset-password', requireAuth(deps), requireRole('admin'), async (c) => {
    const auth = getAuth(c);
    const targetUserId = assertUuid(c.req.param('userId'), 'userId');
    const body = await parseJsonBody(c, AdminResetPasswordSchema);

    // Pre-validate membership & single-workspace isolation before spending scrypt CPU
    const preMemberships = await deps.db
      .select({
        workspaceId: workspaceMembers.workspaceId,
        memberIsActive: workspaceMembers.isActive,
        userIsActive: users.isActive
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(eq(workspaceMembers.userId, targetUserId));

    const preCurrent = preMemberships.find((m) => m.workspaceId === auth.workspaceId);
    if (!preCurrent) {
      throw new AppError({
        status: 404,
        title: 'Member Not Found',
        detail: 'Target user is not a member of this workspace.',
        errorCode: 'MEMBER_NOT_FOUND'
      });
    }
    if (!preCurrent.userIsActive || !preCurrent.memberIsActive) {
      throw new AppError({
        status: 403,
        title: 'Member Inactive',
        detail: 'Target user must be active in this workspace to reset their password.',
        errorCode: 'MEMBER_INACTIVE'
      });
    }
    if (preMemberships.some((m) => m.workspaceId !== auth.workspaceId)) {
      throw new AppError({
        status: 403,
        title: 'Cross-Workspace Password Reset Forbidden',
        detail: 'Workspace admins cannot directly reset passwords for users who belong to multiple workspaces.',
        errorCode: 'MULTI_WORKSPACE_PASSWORD_RESET_FORBIDDEN'
      });
    }

    const newHash = await hashPassword(body.newPassword);

    // Re-verify atomically under FOR UPDATE locks (users -> workspace_members ordered by workspaceId ASC)
    const nextTokenVersion = await deps.db.transaction(async (tx) => {
      const userRows = await tx
        .select({ id: users.id, isActive: users.isActive })
        .from(users)
        .where(eq(users.id, targetUserId))
        .for('update')
        .limit(1);

      const targetUser = userRows[0];
      if (!targetUser) {
        throw new AppError({
          status: 404,
          title: 'Member Not Found',
          detail: 'Target user no longer exists.',
          errorCode: 'MEMBER_NOT_FOUND'
        });
      }

      const lockedMemberships = await tx
        .select({
          workspaceId: workspaceMembers.workspaceId,
          isActive: workspaceMembers.isActive
        })
        .from(workspaceMembers)
        .where(eq(workspaceMembers.userId, targetUserId))
        .orderBy(asc(workspaceMembers.workspaceId))
        .for('update');

      const currentMembership = lockedMemberships.find((m) => m.workspaceId === auth.workspaceId);
      if (!currentMembership) {
        throw new AppError({
          status: 404,
          title: 'Member Not Found',
          detail: 'Target user is not a member of this workspace.',
          errorCode: 'MEMBER_NOT_FOUND'
        });
      }
      if (!targetUser.isActive || !currentMembership.isActive) {
        throw new AppError({
          status: 403,
          title: 'Member Inactive',
          detail: 'Target user must be active in this workspace to reset their password.',
          errorCode: 'MEMBER_INACTIVE'
        });
      }
      if (lockedMemberships.some((m) => m.workspaceId !== auth.workspaceId)) {
        throw new AppError({
          status: 403,
          title: 'Cross-Workspace Password Reset Forbidden',
          detail: 'Workspace admins cannot directly reset passwords for users who belong to multiple workspaces.',
          errorCode: 'MULTI_WORKSPACE_PASSWORD_RESET_FORBIDDEN'
        });
      }

      const updated = await tx
        .update(users)
        .set({
          passwordHash: newHash,
          tokenVersion: sql`${users.tokenVersion} + 1`,
          updatedAt: new Date()
        })
        .where(eq(users.id, targetUserId))
        .returning({ tokenVersion: users.tokenVersion });

      return updated[0]!.tokenVersion;
    });

    deps.realtime.revokeUserTokenVersion?.(targetUserId, nextTokenVersion, 'Password reset');
    c.header('Cache-Control', 'no-store');
    return c.json({ ok: true, userId: targetUserId });
  });

  // PATCH /api/v1/workspace (Admin only)
  router.patch('/workspace', requireAuth(deps), requireRole('admin'), async (c) => {
    const auth = getAuth(c);
    const body = await parseJsonBody(c, UpdateWorkspaceSchema);

    const updated = await deps.db
      .update(workspaces)
      .set({ name: body.name, updatedAt: new Date() })
      .where(eq(workspaces.id, auth.workspaceId))
      .returning({ id: workspaces.id, name: workspaces.name, slug: workspaces.slug });

    return c.json({ workspace: updated[0]! });
  });

  return router;
}
