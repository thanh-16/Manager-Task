import { McpToolInputSchemas, type TeamDeskMcpToolName } from '@teamdesk/shared';
import type { z } from 'zod';

const DEFAULT_TIMEOUT_MS = 25_000;
const MAX_NON_JSON_ERROR_CHARS = 1_000;
const MAX_REDACT_DEPTH = 16;
const CONTROL_CHAR_PATTERN = /[\r\n\0]/;
const API_KEY_TOKEN_PATTERN = /\btdk_[A-Za-z0-9_-]{8,}\b/g;
const API_KEY_HEADER_PATTERN = /(x-api-key\s*:\s*)[^\s,;'"}\]]+/gi;

export interface TeamDeskApiClientConfig {
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
}

export interface TeamDeskApiResponse {
  ok: boolean;
  status: number;
  data: unknown;
  idempotencyReplayed?: boolean;
}

export type TeamDeskToolArgsMap = {
  [K in TeamDeskMcpToolName]: z.infer<(typeof McpToolInputSchemas)[K]>;
};

interface ToolRouteSpec {
  method: 'GET' | 'POST' | 'PATCH';
  path: string;
  query?: Record<string, string | number | undefined>;
  body?: Record<string, unknown>;
  idempotencyKey?: string;
}

type ToolRouteMapperMap = {
  [K in TeamDeskMcpToolName]: (args: TeamDeskToolArgsMap[K]) => ToolRouteSpec;
};

export class TeamDeskApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TeamDeskApiError';
  }
}

export function sanitizeSensitiveText(input: string, secretKey?: string): string {
  let output = input;
  if (secretKey && secretKey.length > 0) {
    output = output.split(secretKey).join('[REDACTED]');
    const encodedSecret = encodeURIComponent(secretKey);
    if (encodedSecret !== secretKey) {
      output = output.split(encodedSecret).join('[REDACTED]');
    }
  }
  output = output.replace(API_KEY_TOKEN_PATTERN, '[REDACTED]');
  output = output.replace(API_KEY_HEADER_PATTERN, '$1[REDACTED]');
  return output;
}

export function sanitizeSensitiveUnknown(value: unknown, secretKey?: string, depth = 0): unknown {
  if (depth > MAX_REDACT_DEPTH) {
    return '[TRUNCATED]';
  }
  if (typeof value === 'string') {
    return sanitizeSensitiveText(value, secretKey);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeSensitiveUnknown(item, secretKey, depth + 1));
  }
  if (value !== null && typeof value === 'object') {
    const sanitizedRecord = Object.create(null) as Record<string, unknown>;
    for (const [k, v] of Object.entries(value)) {
      sanitizedRecord[sanitizeSensitiveText(k, secretKey)] = sanitizeSensitiveUnknown(v, secretKey, depth + 1);
    }
    return sanitizedRecord;
  }
  return value;
}

function normalizeBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) {
    throw new TeamDeskApiError('baseUrl must start with http:// or https://');
  }
  if (CONTROL_CHAR_PATTERN.test(trimmed)) {
    throw new TeamDeskApiError('baseUrl contains invalid control characters');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new TeamDeskApiError('baseUrl is not a valid URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new TeamDeskApiError('baseUrl protocol must be http: or https:');
  }
  if (parsed.username || parsed.password) {
    throw new TeamDeskApiError('baseUrl must not include embedded credentials');
  }

  return trimmed.replace(/\/+$/, '');
}

const TOOL_ROUTE_MAPPERS: ToolRouteMapperMap = {
  teamdesk_list_spaces: () => ({
    method: 'GET',
    path: '/api/v1/agent/spaces'
  }),
  teamdesk_list_databases: () => ({
    method: 'GET',
    path: '/api/v1/agent/databases'
  }),
  teamdesk_list_tasks: (args) => ({
    method: 'GET',
    path: '/api/v1/agent/tasks',
    query: {
      databaseId: args.databaseId,
      status: args.status,
      priority: args.priority,
      q: args.q,
      limit: args.limit
    }
  }),
  teamdesk_create_task: (args) => {
    const { idempotencyKey, ...body } = args;
    return {
      method: 'POST',
      path: '/api/v1/agent/tasks',
      body,
      idempotencyKey
    };
  },
  teamdesk_update_task: (args) => {
    const { taskId, idempotencyKey, ...body } = args;
    return {
      method: 'PATCH',
      path: `/api/v1/agent/tasks/${encodeURIComponent(taskId)}`,
      body,
      idempotencyKey
    };
  },
  teamdesk_list_pages: (args) => ({
    method: 'GET',
    path: '/api/v1/agent/pages',
    query: {
      spaceId: args.spaceId,
      q: args.q,
      limit: args.limit
    }
  }),
  teamdesk_get_page: (args) => ({
    method: 'GET',
    path: `/api/v1/agent/pages/${encodeURIComponent(args.pageId)}`
  }),
  teamdesk_create_page: (args) => {
    const { idempotencyKey, ...body } = args;
    return {
      method: 'POST',
      path: '/api/v1/agent/pages',
      body,
      idempotencyKey
    };
  },
  teamdesk_update_page: (args) => {
    const { pageId, idempotencyKey, ...body } = args;
    return {
      method: 'PATCH',
      path: `/api/v1/agent/pages/${encodeURIComponent(pageId)}`,
      body,
      idempotencyKey
    };
  },
  teamdesk_add_comment: (args) => {
    const { pageId, idempotencyKey, ...body } = args;
    return {
      method: 'POST',
      path: `/api/v1/agent/pages/${encodeURIComponent(pageId)}/comments`,
      body,
      idempotencyKey
    };
  },
  teamdesk_list_templates: (args) => ({
    method: 'GET',
    path: '/api/v1/agent/templates',
    query: {
      kind: args.kind
    }
  })
};

export class TeamDeskApiClient {
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly #apiKey: string;

  constructor(config: TeamDeskApiClientConfig) {
    this.baseUrl = normalizeBaseUrl(config.baseUrl);

    const trimmedKey = config.apiKey.trim();
    if (!trimmedKey) {
      throw new TeamDeskApiError('apiKey must be a non-empty string');
    }
    if (CONTROL_CHAR_PATTERN.test(trimmedKey)) {
      throw new TeamDeskApiError('apiKey contains invalid control characters');
    }
    this.#apiKey = trimmedKey;

    const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new TeamDeskApiError('timeoutMs must be a positive finite number');
    }
    this.timeoutMs = Math.trunc(timeoutMs);
  }

  async callTool<TName extends TeamDeskMcpToolName>(
    toolName: TName,
    args: TeamDeskToolArgsMap[TName]
  ): Promise<TeamDeskApiResponse> {
    if (!Object.prototype.hasOwnProperty.call(TOOL_ROUTE_MAPPERS, toolName)) {
      throw new TeamDeskApiError(`Unknown TeamDesk MCP tool: ${String(toolName)}`);
    }
    const mapper = TOOL_ROUTE_MAPPERS[toolName] as (
      input: TeamDeskToolArgsMap[TName]
    ) => ToolRouteSpec;
    const spec = mapper(args);
    return this.executeRequest(spec);
  }

  private buildUrl(path: string, query?: Record<string, string | number | undefined>): string {
    const base = `${this.baseUrl}${path}`;
    if (!query) {
      return base;
    }

    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) {
        continue;
      }
      if (typeof value === 'string') {
        if (value.length === 0) {
          continue;
        }
        params.set(key, value);
      } else {
        params.set(key, String(value));
      }
    }

    const queryString = params.toString();
    return queryString.length > 0 ? `${base}?${queryString}` : base;
  }

  private redactUnknown(value: unknown): unknown {
    return sanitizeSensitiveUnknown(value, this.#apiKey);
  }

  private formatNetworkError(spec: ToolRouteSpec, err: unknown): TeamDeskApiError {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      return new TeamDeskApiError(
        `Request to ${spec.method} ${spec.path} timed out after ${this.timeoutMs}ms`
      );
    }

    const parts: string[] = [];
    if (err instanceof Error) {
      if (err.message) {
        parts.push(err.message);
      }
      const cause = (err as Error & { cause?: unknown }).cause;
      if (cause instanceof Error && cause.message) {
        parts.push(cause.message);
      } else if (typeof cause === 'string' && cause.length > 0) {
        parts.push(cause);
      }
    } else {
      parts.push(String(err));
    }

    const safeDetail = sanitizeSensitiveText(parts.join(': ') || 'Unknown network error', this.#apiKey);
    return new TeamDeskApiError(`Network error calling ${spec.method} ${spec.path}: ${safeDetail}`);
  }

  private async executeRequest(spec: ToolRouteSpec): Promise<TeamDeskApiResponse> {
    const url = this.buildUrl(spec.path, spec.query);
    const headers: Record<string, string> = {
      'X-API-Key': this.#apiKey,
      Accept: 'application/json',
      'User-Agent': 'teamdesk-mcp/1.0.0'
    };

    if (spec.idempotencyKey !== undefined && spec.idempotencyKey.trim().length > 0) {
      const cleanIdemKey = spec.idempotencyKey.trim();
      if (CONTROL_CHAR_PATTERN.test(cleanIdemKey)) {
        throw new TeamDeskApiError('idempotencyKey contains invalid control characters');
      }
      headers['Idempotency-Key'] = cleanIdemKey;
    }

    const init: RequestInit = {
      method: spec.method,
      headers,
      // Never follow redirects automatically so X-API-Key can never be forwarded to a foreign origin
      redirect: 'error',
      signal: AbortSignal.timeout(this.timeoutMs)
    };

    if (spec.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(spec.body);
    }

    let response: Response;
    try {
      response = await fetch(url, init);
    } catch (err: unknown) {
      throw this.formatNetworkError(spec, err);
    }

    let rawText: string;
    try {
      rawText = await response.text();
    } catch (err: unknown) {
      throw this.formatNetworkError(spec, err);
    }

    let parsedData: unknown = null;
    if (rawText.trim().length > 0) {
      try {
        parsedData = JSON.parse(rawText);
      } catch {
        parsedData = {
          message: sanitizeSensitiveText(rawText.slice(0, MAX_NON_JSON_ERROR_CHARS), this.#apiKey)
        };
      }
    }

    const replayedHeader = response.headers.get('x-idempotency-replayed');
    const result: TeamDeskApiResponse = {
      ok: response.ok,
      status: response.status,
      data: response.ok ? parsedData : this.redactUnknown(parsedData)
    };

    if (replayedHeader?.toLowerCase() === 'true') {
      result.idempotencyReplayed = true;
    }

    return result;
  }
}
