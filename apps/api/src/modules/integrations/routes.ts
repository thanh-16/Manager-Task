import { and, count, desc, eq, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import { CreateApiKeySchema } from '@teamdesk/shared';
import { agentApiKeys, users } from '../../db/schema.js';
import { AppError, assertUuid, parseJsonBody } from '../../lib/errors.js';
import { generateApiKeySecret } from '../../lib/password.js';
import { getAuth, requireAuth, requireRole } from '../../middleware/auth.js';
import type { AppDeps, AppEnv } from '../../types.js';

export function createIntegrationsRouter(deps: AppDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  // GET /api/v1/integrations/api-keys (Admin only — never exposes keyHash)
  router.get('/integrations/api-keys', requireAuth(deps), requireRole('admin'), async (c) => {
    const auth = getAuth(c);
    const rawLimit = Number(c.req.query('limit') || 100);
    const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.trunc(rawLimit))) : 100;
    const rawOffset = Number(c.req.query('offset') || 0);
    const offset = Number.isFinite(rawOffset) ? Math.min(100_000, Math.max(0, Math.trunc(rawOffset))) : 0;
    const includeRevokedParam = c.req.query('includeRevoked')?.trim().toLowerCase();
    const includeRevoked = includeRevokedParam !== 'false';

    const whereClause = includeRevoked
      ? eq(agentApiKeys.workspaceId, auth.workspaceId)
      : and(eq(agentApiKeys.workspaceId, auth.workspaceId), isNull(agentApiKeys.revokedAt));

    const [totalRows, rows] = await Promise.all([
      deps.db.select({ total: count() }).from(agentApiKeys).where(whereClause),
      deps.db
        .select({
          id: agentApiKeys.id,
          name: agentApiKeys.name,
          keyPrefix: agentApiKeys.keyPrefix,
          scopes: agentApiKeys.scopes,
          lastUsedAt: agentApiKeys.lastUsedAt,
          expiresAt: agentApiKeys.expiresAt,
          revokedAt: agentApiKeys.revokedAt,
          createdAt: agentApiKeys.createdAt,
          createdByName: users.displayName
        })
        .from(agentApiKeys)
        .innerJoin(users, eq(users.id, agentApiKeys.createdById))
        .where(whereClause)
        .orderBy(desc(agentApiKeys.createdAt), desc(agentApiKeys.id))
        .limit(limit)
        .offset(offset)
    ]);

    const total = Number(totalRows[0]?.total ?? 0);

    return c.json({
      items: rows,
      total,
      limit,
      offset,
      hasMore: offset + rows.length < total
    });
  });

  // POST /api/v1/integrations/api-keys (Admin only — returns plaintext key once)
  router.post('/integrations/api-keys', requireAuth(deps), requireRole('admin'), async (c) => {
    const auth = getAuth(c);
    const body = await parseJsonBody(c, CreateApiKeySchema);
    const { rawKey, keyPrefix, keyHash } = generateApiKeySecret();
    const uniqueScopes = [...new Set(body.scopes)];

    const expiresAt = body.expiresInDays
      ? new Date(Date.now() + body.expiresInDays * 24 * 60 * 60 * 1000)
      : null;

    const inserted = await deps.db
      .insert(agentApiKeys)
      .values({
        workspaceId: auth.workspaceId,
        name: body.name,
        keyPrefix,
        keyHash,
        scopes: uniqueScopes,
        createdById: auth.userId,
        expiresAt
      })
      .returning({
        id: agentApiKeys.id,
        name: agentApiKeys.name,
        keyPrefix: agentApiKeys.keyPrefix,
        scopes: agentApiKeys.scopes,
        lastUsedAt: agentApiKeys.lastUsedAt,
        expiresAt: agentApiKeys.expiresAt,
        revokedAt: agentApiKeys.revokedAt,
        createdAt: agentApiKeys.createdAt
      });

    c.header('Cache-Control', 'no-store');
    return c.json(
      {
        apiKey: inserted[0]!,
        plainKey: rawKey
      },
      201
    );
  });

  // DELETE /api/v1/integrations/api-keys/:keyId (Admin revoke)
  router.delete('/integrations/api-keys/:keyId', requireAuth(deps), requireRole('admin'), async (c) => {
    const auth = getAuth(c);
    const keyId = assertUuid(c.req.param('keyId'), 'keyId');

    const updated = await deps.db
      .update(agentApiKeys)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(agentApiKeys.id, keyId),
          eq(agentApiKeys.workspaceId, auth.workspaceId),
          isNull(agentApiKeys.revokedAt)
        )
      )
      .returning({ id: agentApiKeys.id, revokedAt: agentApiKeys.revokedAt });

    if (!updated[0]) {
      throw new AppError({
        status: 404,
        title: 'API Key Not Found',
        detail: 'API key was not found or is already revoked.',
        errorCode: 'API_KEY_NOT_FOUND'
      });
    }

    return c.json({ ok: true, id: keyId, revokedAt: updated[0].revokedAt });
  });

  return router;
}
