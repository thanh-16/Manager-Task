import { and, eq, sql } from 'drizzle-orm';
import type { MiddlewareHandler } from 'hono';
import type { AgentScope, WorkspaceRole } from '@teamdesk/shared';
import { agentApiKeys, users, workspaceMembers } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { sha256Hex, timingSafeHexEquals } from '../lib/password.js';
import type { AgentKeyContext, AppDeps, AppEnv } from '../types.js';

const LAST_USED_THROTTLE_MS = 60_000;
const AGENT_WRITE_SCOPES = new Set<AgentScope>(['pages:write', 'tasks:write', 'comments:write']);

export function extractAgentApiKey(
  getHeader: (name: string) => string | undefined,
  allowBearerApiKey = false
): string {
  const xApiKey = (getHeader('x-api-key') || '').trim();
  if (xApiKey) {
    return xApiKey;
  }
  if (allowBearerApiKey) {
    const authHeader = (getHeader('authorization') || '').trim();
    if (/^Bearer\s+/i.test(authHeader)) {
      const token = authHeader.replace(/^Bearer\s+/i, '').trim();
      // Only accept TeamDesk API keys (tdk_...); never accept user session JWTs
      if (token.startsWith('tdk_')) {
        return token;
      }
    }
  }
  return '';
}

export function requireAgentKey(
  deps: AppDeps,
  options?: { allowBearerApiKey?: boolean }
): MiddlewareHandler<AppEnv> {
  const allowBearerApiKey = options?.allowBearerApiKey ?? false;
  return async (c, next) => {
    const rawKey = extractAgentApiKey((name) => c.req.header(name), allowBearerApiKey);
    if (!rawKey || !rawKey.startsWith('tdk_') || rawKey.length < 20) {
      throw new AppError({
        status: 401,
        title: 'Missing API Key',
        detail: allowBearerApiKey
          ? 'Provide a valid TeamDesk Agent API key in X-API-Key or Authorization: Bearer tdk_... header.'
          : 'Provide a valid TeamDesk Agent API key in the X-API-Key header.',
        errorCode: 'INVALID_API_KEY'
      });
    }

    const prefix = rawKey.slice(0, 12);
    const candidateHash = sha256Hex(rawKey);

    const candidates = await deps.db
      .select()
      .from(agentApiKeys)
      .where(eq(agentApiKeys.keyPrefix, prefix));

    const matched = candidates.find((row) => timingSafeHexEquals(row.keyHash, candidateHash));
    if (!matched) {
      throw new AppError({
        status: 401,
        title: 'Invalid API Key',
        detail: 'The provided X-API-Key is invalid.',
        errorCode: 'INVALID_API_KEY'
      });
    }

    if (matched.revokedAt) {
      throw new AppError({
        status: 401,
        title: 'API Key Revoked',
        detail: 'This Agent API key has been revoked by a workspace admin.',
        errorCode: 'API_KEY_REVOKED'
      });
    }

    if (matched.expiresAt && matched.expiresAt.getTime() < Date.now()) {
      throw new AppError({
        status: 401,
        title: 'API Key Expired',
        detail: 'This Agent API key has expired.',
        errorCode: 'API_KEY_EXPIRED'
      });
    }

    // Verify API key creator is still globally active and an active member of this workspace
    const creatorRows = await deps.db
      .select({
        userIsActive: users.isActive,
        memberIsActive: workspaceMembers.isActive,
        role: workspaceMembers.role
      })
      .from(users)
      .leftJoin(
        workspaceMembers,
        and(eq(workspaceMembers.workspaceId, matched.workspaceId), eq(workspaceMembers.userId, users.id))
      )
      .where(eq(users.id, matched.createdById))
      .limit(1);

    const creator = creatorRows[0];
    if (!creator || !creator.userIsActive || !creator.memberIsActive || !creator.role) {
      throw new AppError({
        status: 401,
        title: 'API Key Creator Inactive',
        detail: 'The creator of this Agent API key is no longer active in this workspace.',
        errorCode: 'API_KEY_CREATOR_INACTIVE'
      });
    }

    // Throttle last_used_at updates to at most once every 60 seconds to prevent write amplification
    if (!matched.lastUsedAt || Date.now() - matched.lastUsedAt.getTime() >= LAST_USED_THROTTLE_MS) {
      await deps.db
        .update(agentApiKeys)
        .set({ lastUsedAt: sql`NOW()` })
        .where(
          and(
            eq(agentApiKeys.id, matched.id),
            sql`(${agentApiKeys.lastUsedAt} IS NULL OR ${agentApiKeys.lastUsedAt} < NOW() - INTERVAL '60 seconds')`
          )
        );
    }

    const ctx: AgentKeyContext = {
      apiKeyId: matched.id,
      workspaceId: matched.workspaceId,
      name: matched.name,
      scopes: matched.scopes as AgentScope[],
      createdById: matched.createdById,
      creatorRole: creator.role as WorkspaceRole
    };
    c.set('agentKey', ctx);
    await next();
  };
}

export function requireAgentScope(scope: AgentScope): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const key = c.get('agentKey');
    if (!key) {
      throw new AppError({
        status: 401,
        title: 'Agent Authentication Required',
        detail: 'Missing Agent API key context.',
        errorCode: 'INVALID_API_KEY'
      });
    }
    if (!key.scopes.includes(scope)) {
      throw new AppError({
        status: 403,
        title: 'Insufficient API Key Scope',
        detail: `This API key lacks required scope '${scope}'.`,
        errorCode: 'INSUFFICIENT_SCOPE'
      });
    }
    if (AGENT_WRITE_SCOPES.has(scope) && key.creatorRole === 'viewer') {
      throw new AppError({
        status: 403,
        title: 'API Key Creator Forbidden',
        detail: 'The creator of this API key has a read-only role and cannot perform write operations.',
        errorCode: 'API_KEY_CREATOR_FORBIDDEN'
      });
    }
    await next();
  };
}

export function getAgentKey(c: { get: (k: 'agentKey') => AgentKeyContext | undefined }): AgentKeyContext {
  const key = c.get('agentKey');
  if (!key) {
    throw new AppError({
      status: 401,
      title: 'Agent Authentication Required',
      detail: 'Missing Agent API key context.',
      errorCode: 'INVALID_API_KEY'
    });
  }
  return key;
}
