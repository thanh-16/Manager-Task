import type { Context, MiddlewareHandler } from 'hono';
import { ZodError } from 'zod';
import { AppError, formatZodErrors, generateTraceId, problemResponse } from '../lib/errors.js';
import type { AppLogger } from '../lib/logger.js';
import type { AppEnv } from '../types.js';

const SAFE_TRACE_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const SAFE_CLIENT_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export function extractClientId(c: Context): string | null {
  const incoming = c.req.header('x-client-id')?.trim();
  if (!incoming || !SAFE_CLIENT_ID_REGEX.test(incoming)) {
    return null;
  }
  return incoming;
}

export function requestContextMiddleware(
  logger: AppLogger,
  options?: { cookieSecure?: boolean }
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const incomingTrace = c.req.header('x-trace-id');
    const traceId = incomingTrace && SAFE_TRACE_ID_REGEX.test(incomingTrace) ? incomingTrace : generateTraceId();
    c.set('traceId', traceId);
    c.header('X-Trace-Id', traceId);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    if (options?.cookieSecure === true) {
      c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    const startedAt = Date.now();
    await next();
    const durationMs = Date.now() - startedAt;
    logger.info(
      {
        traceId,
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        durationMs
      },
      'http_request'
    );
  };
}

export function createGlobalErrorHandler(logger: AppLogger) {
  return (err: Error, c: Context<AppEnv>): Response => {
    const traceId = c.get('traceId') || generateTraceId();

    if (err instanceof AppError) {
      return problemResponse(c, {
        status: err.status,
        title: err.title,
        detail: err.message,
        errorCode: err.errorCode,
        errors: err.errors,
        meta: err.meta
      });
    }

    if (err instanceof ZodError) {
      return problemResponse(c, {
        status: 422,
        title: 'Validation Failed',
        detail: 'Request payload failed validation.',
        errorCode: 'VALIDATION_ERROR',
        errors: formatZodErrors(err)
      });
    }

    logger.error({ traceId, err: err.message, stack: err.stack }, 'unhandled_api_error');
    return problemResponse(c, {
      status: 500,
      title: 'Internal Server Error',
      detail: 'An unexpected error occurred. Reference the traceId for diagnostics.',
      errorCode: 'INTERNAL_SERVER_ERROR'
    });
  };
}
