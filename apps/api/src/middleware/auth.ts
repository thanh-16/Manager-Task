import { and, eq } from 'drizzle-orm';
import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import type { WorkspaceRole } from '@teamdesk/shared';
import { users, workspaceMembers } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { verifyAccessToken } from '../lib/jwt.js';
import type { AppDeps, AppEnv, AuthContext } from '../types.js';

export const AUTH_COOKIE_NAME = 'teamdesk_token';

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function extractBearerOrCookieToken(authHeader: string | undefined, cookieVal: string | undefined): string | null {
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  if (cookieVal && cookieVal.trim()) {
    return cookieVal.trim();
  }
  return null;
}

function isAllowedOriginValue(
  originVal: string,
  allowedOrigins: Set<string>,
  hostHeader: string | undefined
): boolean {
  if (!originVal || originVal === 'null') return false;
  if (allowedOrigins.has(originVal)) return true;
  if (hostHeader && (originVal === `http://${hostHeader}` || originVal === `https://${hostHeader}`)) {
    return true;
  }
  return false;
}

/**
 * Defense-in-depth CSRF guard for cookie-authenticated mutations:
 * - Safe methods (GET/HEAD/OPTIONS), Bearer-token requests, and X-API-Key requests are exempt.
 * - Rejects Sec-Fetch-Site: cross-site, Origin: null, and foreign Origin/Referer with 403 CSRF_FORBIDDEN.
 * - Allows requests where neither Origin nor Referer is sent (non-browser CLI / Vitest app.request).
 */
export function csrfOriginGuard(deps: AppDeps): MiddlewareHandler<AppEnv> {
  const allowedOrigins = new Set(
    deps.config.corsOrigin
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean)
  );

  return async (c, next) => {
    if (SAFE_HTTP_METHODS.has(c.req.method.toUpperCase())) {
      await next();
      return;
    }

    const authHeader = c.req.header('authorization') || '';
    if (authHeader.startsWith('Bearer ') && authHeader.slice(7).trim().length > 0) {
      await next();
      return;
    }

    const cookieToken = getCookie(c, AUTH_COOKIE_NAME);
    const apiKeyHeader = (c.req.header('x-api-key') || '').trim();
    const isAgentPath = c.req.path === '/api/v1/agent' || c.req.path.startsWith('/api/v1/agent/');
    if (apiKeyHeader.length > 0 && (isAgentPath || !cookieToken)) {
      await next();
      return;
    }

    if (!cookieToken) {
      await next();
      return;
    }

    const secFetchSite = (c.req.header('sec-fetch-site') || '').trim().toLowerCase();
    if (secFetchSite === 'cross-site') {
      throw new AppError({
        status: 403,
        title: 'CSRF Forbidden',
        detail: 'Cross-site cookie mutation blocked.',
        errorCode: 'CSRF_FORBIDDEN'
      });
    }

    const hostHeader = c.req.header('host')?.trim();
    const originHeader = c.req.header('origin')?.trim();
    if (originHeader !== undefined) {
      if (!isAllowedOriginValue(originHeader, allowedOrigins, hostHeader)) {
        throw new AppError({
          status: 403,
          title: 'CSRF Forbidden',
          detail: 'Request Origin is not permitted for cookie-authenticated mutations.',
          errorCode: 'CSRF_FORBIDDEN'
        });
      }
      await next();
      return;
    }

    const refererHeader = c.req.header('referer')?.trim();
    if (refererHeader !== undefined) {
      let refOrigin = '';
      try {
        refOrigin = new URL(refererHeader).origin;
      } catch {
        refOrigin = '';
      }
      if (!isAllowedOriginValue(refOrigin, allowedOrigins, hostHeader)) {
        throw new AppError({
          status: 403,
          title: 'CSRF Forbidden',
          detail: 'Request Referer is not permitted for cookie-authenticated mutations.',
          errorCode: 'CSRF_FORBIDDEN'
        });
      }
    }

    await next();
  };
}

export function requireAuth(deps: AppDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const token = extractBearerOrCookieToken(c.req.header('authorization'), getCookie(c, AUTH_COOKIE_NAME));
    if (!token) {
      throw new AppError({
        status: 401,
        title: 'Authentication Required',
        detail: 'Missing or invalid session token.',
        errorCode: 'UNAUTHORIZED'
      });
    }

    const claims = await verifyAccessToken(token, deps.config.jwtSecret);
    if (!claims) {
      throw new AppError({
        status: 401,
        title: 'Invalid Session',
        detail: 'Session token is invalid or expired.',
        errorCode: 'INVALID_TOKEN'
      });
    }

    // Re-validate live membership, active flags (global + per-workspace) & tokenVersion
    const rows = await deps.db
      .select({
        userId: users.id,
        email: users.email,
        displayName: users.displayName,
        avatarUrl: users.avatarUrl,
        userIsActive: users.isActive,
        memberIsActive: workspaceMembers.isActive,
        tokenVersion: users.tokenVersion,
        workspaceId: workspaceMembers.workspaceId,
        role: workspaceMembers.role
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(and(eq(workspaceMembers.userId, claims.sub), eq(workspaceMembers.workspaceId, claims.workspaceId)))
      .limit(1);

    const membership = rows[0];
    if (
      !membership ||
      !membership.userIsActive ||
      !membership.memberIsActive ||
      membership.tokenVersion !== claims.tokenVersion
    ) {
      throw new AppError({
        status: 401,
        title: 'Session Revoked',
        detail: 'Session is revoked, inactive, or removed from workspace.',
        errorCode: 'SESSION_REVOKED'
      });
    }

    const auth: AuthContext = {
      userId: membership.userId,
      email: membership.email,
      displayName: membership.displayName,
      avatarUrl: membership.avatarUrl,
      workspaceId: membership.workspaceId,
      role: membership.role as WorkspaceRole,
      tokenVersion: membership.tokenVersion
    };
    c.set('auth', auth);
    await next();
  };
}

export function requireRole(...allowed: WorkspaceRole[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const auth = c.get('auth');
    if (!auth) {
      throw new AppError({
        status: 401,
        title: 'Authentication Required',
        detail: 'Authentication context missing.',
        errorCode: 'UNAUTHORIZED'
      });
    }
    if (!allowed.includes(auth.role)) {
      throw new AppError({
        status: 403,
        title: 'Forbidden',
        detail: `Role '${auth.role}' is not authorized for this action. Required: ${allowed.join(' or ')}.`,
        errorCode: 'FORBIDDEN'
      });
    }
    await next();
  };
}

export function getAuth(c: { get: (k: 'auth') => AuthContext | undefined }): AuthContext {
  const auth = c.get('auth');
  if (!auth) {
    throw new AppError({
      status: 401,
      title: 'Authentication Required',
      detail: 'Missing authenticated user context.',
      errorCode: 'UNAUTHORIZED'
    });
  }
  return auth;
}
