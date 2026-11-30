import crypto from 'node:crypto';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { ZodError } from 'zod';
import type { ProblemDetails } from '@teamdesk/shared';

export class AppError extends Error {
  public readonly status: ContentfulStatusCode;
  public readonly errorCode: string;
  public readonly title: string;
  public readonly errors?: Record<string, string[]>;
  public readonly meta?: Record<string, unknown>;

  constructor(params: {
    status: ContentfulStatusCode;
    errorCode: string;
    title: string;
    detail: string;
    errors?: Record<string, string[]>;
    meta?: Record<string, unknown>;
  }) {
    super(params.detail);
    this.name = 'AppError';
    this.status = params.status;
    this.errorCode = params.errorCode;
    this.title = params.title;
    this.errors = params.errors;
    this.meta = params.meta;
  }
}

export function generateTraceId(): string {
  return crypto.randomUUID();
}

export function formatZodErrors(err: ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of err.issues) {
    const key = issue.path.length > 0 ? issue.path.join('.') : '_root';
    if (!out[key]) {
      out[key] = [];
    }
    out[key]!.push(issue.message);
  }
  return out;
}

export function problemResponse(
  c: Context,
  params: {
    status: ContentfulStatusCode;
    title: string;
    detail: string;
    errorCode: string;
    errors?: Record<string, string[]>;
    meta?: Record<string, unknown>;
  }
): Response {
  const traceId = (c.get('traceId') as string | undefined) || generateTraceId();
  const payload: ProblemDetails & Record<string, unknown> = {
    type: 'about:blank',
    title: params.title,
    status: params.status,
    detail: params.detail,
    errorCode: params.errorCode,
    traceId,
    ...(params.errors ? { errors: params.errors } : {}),
    ...(params.meta ? params.meta : {})
  };
  return c.json(payload, params.status, {
    'Content-Type': 'application/problem+json; charset=utf-8'
  });
}

export async function parseJsonBody<T>(c: Context, parser: { safeParse: (input: unknown) => { success: true; data: T } | { success: false; error: ZodError } }): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new AppError({
      status: 400,
      title: 'Invalid JSON Body',
      detail: 'Request body must be valid JSON.',
      errorCode: 'INVALID_JSON'
    });
  }
  const result = parser.safeParse(raw);
  if (!result.success) {
    throw new AppError({
      status: 422,
      title: 'Validation Failed',
      detail: 'One or more request fields failed validation.',
      errorCode: 'VALIDATION_ERROR',
      errors: formatZodErrors(result.error)
    });
  }
  return result.data;
}

export function assertUuid(value: string, fieldName: string): string {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(value)) {
    throw new AppError({
      status: 400,
      title: 'Invalid Identifier',
      detail: `Parameter '${fieldName}' must be a valid UUID.`,
      errorCode: 'INVALID_UUID'
    });
  }
  return value;
}
