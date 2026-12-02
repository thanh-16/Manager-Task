import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { AgentRateLimiter, type TrustedMcpDispatchContext } from './lib/agentRateLimit.js';
import { problemResponse } from './lib/errors.js';
import { createStaticSpaMiddleware } from './lib/staticSpa.js';
import { csrfOriginGuard } from './middleware/auth.js';
import { createGlobalErrorHandler, requestContextMiddleware } from './middleware/errorHandler.js';
import { createAgentRouter } from './modules/agent/routes.js';
import { createAuthRouter } from './modules/auth/routes.js';
import { createCommentsRouter } from './modules/comments/routes.js';
import { createDatabasesRouter } from './modules/databases/routes.js';
import { createFavoritesRouter } from './modules/favorites/routes.js';
import { createIntegrationsRouter } from './modules/integrations/routes.js';
import { createMcpRouter } from './modules/mcp/routes.js';
import { createNotificationsRouter } from './modules/notifications/routes.js';
import { createPagesRouter } from './modules/pages/routes.js';
import { createSearchRouter } from './modules/search/routes.js';
import { createSpacesRouter } from './modules/spaces/routes.js';
import { createTemplatesRouter } from './modules/templates/routes.js';
import { createUploadsRouter, MAX_UPLOAD_FILE_BYTES } from './modules/uploads/routes.js';
import { buildOpenApiSpec } from './openapi.js';
import type { AppDeps, AppEnv } from './types.js';

export interface AppMountOptions {
  extraV1Routers?: Array<Hono<AppEnv>>;
}

const MAX_REQUEST_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB
const MAX_UPLOAD_REQUEST_BYTES = MAX_UPLOAD_FILE_BYTES + 64 * 1024; // 5 MiB + 64 KiB multipart framing headroom

export function createApp(deps: AppDeps, options?: AppMountOptions): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  const allowedOrigins = deps.config.corsOrigin
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  // CORS MUST come before routes & handlers
  app.use(
    '*',
    cors({
      origin: (origin) => {
        if (!origin) return '';
        if (allowedOrigins.includes(origin)) return origin;
        return '';
      },
      credentials: true,
      allowMethods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
      allowHeaders: [
        'Content-Type',
        'Authorization',
        'X-API-Key',
        'Idempotency-Key',
        'X-Trace-Id',
        'X-Client-Id',
        'Mcp-Session-Id',
        'MCP-Protocol-Version'
      ],
      exposeHeaders: ['X-Trace-Id', 'Retry-After', 'X-Idempotency-Replayed', 'Mcp-Session-Id', 'MCP-Protocol-Version']
    })
  );

  app.use('*', requestContextMiddleware(deps.logger, { cookieSecure: deps.config.cookieSecure }));

  const defaultBodyLimit = bodyLimit({
    maxSize: MAX_REQUEST_BODY_BYTES,
    onError: (c) => {
      c.header('Connection', 'close');
      return problemResponse(c, {
        status: 413,
        title: 'Payload Too Large',
        detail: 'Request body exceeds the 2 MiB maximum size limit.',
        errorCode: 'PAYLOAD_TOO_LARGE'
      });
    }
  });

  const uploadBodyLimit = bodyLimit({
    maxSize: MAX_UPLOAD_REQUEST_BYTES,
    onError: (c) => {
      c.header('Connection', 'close');
      return problemResponse(c, {
        status: 413,
        title: 'Payload Too Large',
        detail: 'Upload exceeds the 5 MiB maximum file size limit.',
        errorCode: 'PAYLOAD_TOO_LARGE'
      });
    }
  });

  // Request body size guard: 5 MiB (+64 KiB multipart framing) ONLY on POST /api/v1/uploads; 2 MiB everywhere else
  app.use('*', (c, next) => {
    if (c.req.method.toUpperCase() === 'POST' && c.req.path === '/api/v1/uploads') {
      return uploadBodyLimit(c, next);
    }
    return defaultBodyLimit(c, next);
  });

  // Defense-in-depth CSRF Origin/Referer guard on cookie-authenticated API mutations
  app.use('/api/v1/*', csrfOriginGuard(deps));

  app.onError(createGlobalErrorHandler(deps.logger));

  // Healthcheck (verifies real PostgreSQL connection)
  app.get('/health', async (c) => {
    try {
      await deps.pool.query('SELECT 1');
      return c.json({ status: 'ok', db: 'connected', timestamp: new Date().toISOString() });
    } catch {
      return problemResponse(c, {
        status: 503,
        title: 'Service Unavailable',
        detail: 'Database connection check failed.',
        errorCode: 'DB_UNAVAILABLE'
      });
    }
  });

  // OpenAPI 3.1 Specification (disabled by default in production unless ENABLE_OPENAPI=true)
  const openApiEnabled =
    deps.config.enableOpenApi ??
    (process.env.NODE_ENV === 'production' ? process.env.ENABLE_OPENAPI === 'true' : true);
  if (openApiEnabled) {
    app.get('/openapi.json', (c) => {
      const host = c.req.header('host')?.trim();
      const proto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim() || 'http';
      const dynamicServerUrl =
        process.env.NODE_ENV === 'production' ? (host ? `${proto}://${host}` : '/') : undefined;
      return c.json(buildOpenApiSpec(dynamicServerUrl));
    });
  }

  // Core v1 API Routes (share one rateLimiter + trusted dispatch WeakMap across /api/v1/agent/* and /mcp)
  const agentRateLimiter = new AgentRateLimiter(deps.config.agentMaxPerMinute ?? 120);
  const trustedMcpDispatches = new WeakMap<Request, TrustedMcpDispatchContext>();
  const agentRouter = createAgentRouter(deps, {
    rateLimiter: agentRateLimiter,
    trustedMcpDispatches
  });
  app.route('/api/v1', createAuthRouter(deps));
  app.route('/api/v1', createSpacesRouter(deps));
  app.route('/api/v1', createPagesRouter(deps));
  app.route('/api/v1', createFavoritesRouter(deps));
  app.route('/api/v1', createUploadsRouter(deps));
  app.route('/api/v1', createDatabasesRouter(deps));
  app.route('/api/v1', createTemplatesRouter(deps));
  app.route('/api/v1', createSearchRouter(deps));
  app.route('/api/v1', createCommentsRouter(deps));
  app.route('/api/v1', createNotificationsRouter(deps));
  app.route('/api/v1', createIntegrationsRouter(deps));
  app.route('/api/v1', agentRouter);
  app.route('/mcp', createMcpRouter(deps, agentRouter, { rateLimiter: agentRateLimiter, trustedMcpDispatches }));

  if (options?.extraV1Routers) {
    for (const extra of options.extraV1Routers) {
      app.route('/api/v1', extra);
    }
  }

  // Optional same-origin React SPA serving (enabled in single-container cloud deploys via STATIC_WEB_DIR)
  if (deps.config.staticWebDir) {
    app.use('*', createStaticSpaMiddleware(deps.config.staticWebDir, { cookieSecure: deps.config.cookieSecure }));
  }

  app.notFound((c) =>
    problemResponse(c, {
      status: 404,
      title: 'Route Not Found',
      detail: `Endpoint ${c.req.method} ${c.req.path} does not exist.`,
      errorCode: 'NOT_FOUND'
    })
  );

  return app;
}
