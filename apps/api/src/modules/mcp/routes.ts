import { Hono } from 'hono';
import {
  McpToolInputSchemas,
  TEAMDESK_MCP_TOOLS,
  type TeamDeskMcpToolName
} from '@teamdesk/shared';
import { formatZodErrors, generateTraceId, problemResponse } from '../../lib/errors.js';
import { AgentRateLimiter, type TrustedMcpDispatchMap } from '../../lib/agentRateLimit.js';
import { extractAgentApiKey, getAgentKey, requireAgentKey } from '../../middleware/agentAuth.js';
import type { AgentKeyContext, AppDeps, AppEnv } from '../../types.js';

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
const DEFAULT_PROTOCOL_VERSION = '2025-03-26';
const MAX_JSONRPC_BATCH_SIZE = 10;

type JsonRpcId = string | number | null;

interface JsonRpcRequestEnvelope {
  jsonrpc: '2.0';
  id?: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcSuccessResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result: unknown;
}

interface JsonRpcErrorResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
}

type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

interface McpToolCallResult {
  content: Array<{ type: 'text'; text: string }>;
  isError: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidRpcId(value: unknown): value is JsonRpcId {
  if (value === null || typeof value === 'string') return true;
  if (typeof value === 'number' && Number.isFinite(value)) return true;
  return false;
}

function parseJsonRpcEnvelope(raw: unknown): JsonRpcRequestEnvelope | null {
  if (!isPlainObject(raw)) return null;
  if (raw.jsonrpc !== '2.0') return null;
  if (typeof raw.method !== 'string' || raw.method.trim().length === 0) return null;
  if ('id' in raw && raw.id !== undefined && !isValidRpcId(raw.id)) return null;
  if ('params' in raw && raw.params !== undefined && !isPlainObject(raw.params)) return null;

  return {
    jsonrpc: '2.0',
    ...(raw.id !== undefined ? { id: raw.id as JsonRpcId } : {}),
    method: raw.method,
    ...(raw.params !== undefined ? { params: raw.params as Record<string, unknown> } : {})
  };
}

function isKnownMcpToolName(name: string): name is TeamDeskMcpToolName {
  return Object.prototype.hasOwnProperty.call(McpToolInputSchemas, name);
}

function buildQuery(params: Record<string, string | number | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      sp.set(k, String(v));
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

function stripUndefinedFields(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function negotiateProtocolVersion(requested: unknown): string {
  if (
    typeof requested === 'string' &&
    (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
  ) {
    return requested;
  }
  return DEFAULT_PROTOCOL_VERSION;
}

async function dispatchMcpToolToAgentRouter(params: {
  agentRouter: Hono<AppEnv>;
  trustedMcpDispatches: TrustedMcpDispatchMap;
  toolName: TeamDeskMcpToolName;
  rawArgs: unknown;
  rawApiKey: string;
  agentKey: AgentKeyContext;
  traceId: string;
}): Promise<McpToolCallResult> {
  const schema = McpToolInputSchemas[params.toolName];
  const parsed = schema.safeParse(params.rawArgs ?? {});
  if (!parsed.success) {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              errorCode: 'VALIDATION_ERROR',
              detail: `Invalid arguments for tool '${params.toolName}'.`,
              errors: formatZodErrors(parsed.error)
            },
            null,
            2
          )
        }
      ],
      isError: true
    };
  }

  let method: 'GET' | 'POST' | 'PATCH' = 'GET';
  let path = '';
  let body: Record<string, unknown> | undefined;
  let idempotencyKey: string | undefined;

  switch (params.toolName) {
    case 'teamdesk_list_spaces': {
      method = 'GET';
      path = '/agent/spaces';
      break;
    }
    case 'teamdesk_list_databases': {
      method = 'GET';
      path = '/agent/databases';
      break;
    }
    case 'teamdesk_list_tasks': {
      const args = parsed.data as {
        databaseId?: string;
        status?: string;
        priority?: string;
        q?: string;
        limit?: number;
      };
      method = 'GET';
      path = `/agent/tasks${buildQuery({
        databaseId: args.databaseId,
        status: args.status,
        priority: args.priority,
        q: args.q,
        limit: args.limit
      })}`;
      break;
    }
    case 'teamdesk_create_task': {
      const { idempotencyKey: idem, ...rest } = parsed.data as {
        databaseId: string;
        title: string;
        statusKey?: string;
        priorityKey?: string;
        assigneeEmail?: string | null;
        startDate?: string | null;
        dueDate?: string | null;
        markdown?: string;
        idempotencyKey?: string;
      };
      method = 'POST';
      path = '/agent/tasks';
      idempotencyKey = idem;
      body = stripUndefinedFields(rest);
      break;
    }
    case 'teamdesk_update_task': {
      const { taskId, idempotencyKey: idem, ...rest } = parsed.data as {
        taskId: string;
        title?: string;
        statusKey?: string;
        priorityKey?: string;
        assigneeEmail?: string | null;
        startDate?: string | null;
        dueDate?: string | null;
        appendMarkdown?: string;
        replaceMarkdown?: string;
        idempotencyKey?: string;
      };
      method = 'PATCH';
      path = `/agent/tasks/${encodeURIComponent(taskId)}`;
      idempotencyKey = idem;
      body = stripUndefinedFields(rest);
      break;
    }
    case 'teamdesk_list_pages': {
      const args = parsed.data as { spaceId?: string; q?: string; limit?: number };
      method = 'GET';
      path = `/agent/pages${buildQuery({
        spaceId: args.spaceId,
        q: args.q,
        limit: args.limit
      })}`;
      break;
    }
    case 'teamdesk_get_page': {
      const args = parsed.data as { pageId: string };
      method = 'GET';
      path = `/agent/pages/${encodeURIComponent(args.pageId)}`;
      break;
    }
    case 'teamdesk_create_page': {
      const { idempotencyKey: idem, ...rest } = parsed.data as {
        spaceId: string;
        parentPageId?: string | null;
        title: string;
        icon?: string | null;
        markdown?: string;
        idempotencyKey?: string;
      };
      method = 'POST';
      path = '/agent/pages';
      idempotencyKey = idem;
      body = stripUndefinedFields(rest);
      break;
    }
    case 'teamdesk_update_page': {
      const { pageId, idempotencyKey: idem, ...rest } = parsed.data as {
        pageId: string;
        title?: string;
        icon?: string | null;
        appendMarkdown?: string;
        replaceMarkdown?: string;
        idempotencyKey?: string;
      };
      method = 'PATCH';
      path = `/agent/pages/${encodeURIComponent(pageId)}`;
      idempotencyKey = idem;
      body = stripUndefinedFields(rest);
      break;
    }
    case 'teamdesk_add_comment': {
      const { pageId, idempotencyKey: idem, ...rest } = parsed.data as {
        pageId: string;
        body: string;
        parentCommentId?: string | null;
        idempotencyKey?: string;
      };
      method = 'POST';
      path = `/agent/pages/${encodeURIComponent(pageId)}/comments`;
      idempotencyKey = idem;
      body = stripUndefinedFields(rest);
      break;
    }
    case 'teamdesk_list_templates': {
      const args = parsed.data as { kind?: 'page' | 'task' };
      method = 'GET';
      path = `/agent/templates${buildQuery({ kind: args.kind })}`;
      break;
    }
  }

  const headers = new Headers();
  headers.set('X-API-Key', params.rawApiKey);
  headers.set('X-Trace-Id', params.traceId);
  if (idempotencyKey) {
    headers.set('Idempotency-Key', idempotencyKey);
  }
  if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
  }

  const internalRequest = new Request(`http://internal.teamdesk${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  params.trustedMcpDispatches.set(internalRequest, {
    key: params.agentKey,
    traceId: params.traceId
  });

  const res = await params.agentRouter.request(internalRequest);

  const text = await res.text();
  let parsedPayload: unknown;
  try {
    parsedPayload = text ? JSON.parse(text) : {};
  } catch {
    parsedPayload = { status: res.status, detail: text || res.statusText };
  }

  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(parsedPayload, null, 2)
      }
    ],
    isError: !res.ok
  };
}

export interface McpRouterOptions {
  rateLimiter: AgentRateLimiter;
  trustedMcpDispatches: TrustedMcpDispatchMap;
}

export function createMcpRouter(
  deps: AppDeps,
  agentRouter: Hono<AppEnv>,
  options?: McpRouterOptions
): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  const rateLimiter = options?.rateLimiter ?? new AgentRateLimiter(deps.config.agentMaxPerMinute ?? 120);
  const trustedMcpDispatches = options?.trustedMcpDispatches ?? new WeakMap();

  // Stateless Streamable HTTP MCP does not expose server-initiated SSE streams on GET
  router.get('/', (c) => {
    c.header('Allow', 'POST, DELETE');
    return problemResponse(c, {
      status: 405,
      title: 'Method Not Allowed',
      detail: 'TeamDesk Remote MCP operates in stateless Streamable HTTP mode. Use POST /mcp.',
      errorCode: 'METHOD_NOT_ALLOWED'
    });
  });

  // Stateless session termination acknowledgement (authenticated strictly by Agent API key + rate-limited)
  router.delete('/', requireAgentKey(deps, { allowBearerApiKey: true }), (c) => {
    const key = getAgentKey(c);
    rateLimiter.consume(c, key.apiKeyId, 1);
    return c.body(null, 204);
  });

  async function handleRpcRequest(
    envelope: JsonRpcRequestEnvelope,
    rawApiKey: string,
    agentKey: AgentKeyContext,
    traceId: string
  ): Promise<{ response: JsonRpcResponse | null; protocolVersion?: string }> {
    // Notifications (no id) never return a JSON-RPC response object
    if (envelope.id === undefined) {
      return { response: null };
    }

    const id = envelope.id;
    switch (envelope.method) {
      case 'initialize': {
        const protocolVersion = negotiateProtocolVersion(envelope.params?.protocolVersion);
        return {
          protocolVersion,
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion,
              capabilities: {
                tools: { listChanged: false }
              },
              serverInfo: {
                name: 'teamdesk-mcp',
                version: '1.0.0'
              }
            }
          }
        };
      }

      case 'notifications/initialized':
      case 'ping': {
        return {
          response: {
            jsonrpc: '2.0',
            id,
            result: {}
          }
        };
      }

      case 'tools/list': {
        return {
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              tools: TEAMDESK_MCP_TOOLS.map(({ name, description, inputSchema, annotations }) => ({
                name,
                description,
                inputSchema,
                annotations
              }))
            }
          }
        };
      }

      case 'tools/call': {
        const toolName = envelope.params?.name;
        if (typeof toolName !== 'string' || !toolName.trim()) {
          return {
            response: {
              jsonrpc: '2.0',
              id,
              error: {
                code: -32602,
                message: 'Invalid params: tools/call requires a non-empty string tool name.'
              }
            }
          };
        }

        if (!isKnownMcpToolName(toolName)) {
          return {
            response: {
              jsonrpc: '2.0',
              id,
              error: {
                code: -32602,
                message: `Unknown tool: ${toolName}`
              }
            }
          };
        }

        const rawArgs = envelope.params?.arguments;
        if (rawArgs !== undefined && !isPlainObject(rawArgs)) {
          return {
            response: {
              jsonrpc: '2.0',
              id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify(
                      {
                        errorCode: 'VALIDATION_ERROR',
                        detail: "Tool 'arguments' must be a JSON object."
                      },
                      null,
                      2
                    )
                  }
                ],
                isError: true
              }
            }
          };
        }

        const toolResult = await dispatchMcpToolToAgentRouter({
          agentRouter,
          trustedMcpDispatches,
          toolName,
          rawArgs: rawArgs ?? {},
          rawApiKey,
          agentKey,
          traceId
        });

        return {
          response: {
            jsonrpc: '2.0',
            id,
            result: toolResult
          }
        };
      }

      default: {
        return {
          response: {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32601,
              message: `Method not found: ${envelope.method}`
            }
          }
        };
      }
    }
  }

  // POST /mcp — Stateless Streamable HTTP JSON-RPC 2.0 endpoint (API Key ONLY, never cookies/JWT)
  router.post('/', requireAgentKey(deps, { allowBearerApiKey: true }), async (c) => {
    const agentKey = getAgentKey(c);
    // Charge 1 token upfront BEFORE JSON parsing so initialize/ping/tools/list/invalid payloads cannot bypass rate limit
    rateLimiter.consume(c, agentKey.apiKeyId, 1);

    const rawApiKey = extractAgentApiKey((name) => c.req.header(name), true);
    const traceId = c.get('traceId') || generateTraceId();
    const headerProtocol = c.req.header('mcp-protocol-version')?.trim();

    const rawText = await c.req.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return c.json(
        {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32700,
            message: 'Parse error: request body must be valid JSON.'
          }
        },
        400
      );
    }

    if (Array.isArray(parsed)) {
      if (parsed.length === 0) {
        return c.json(
          {
            jsonrpc: '2.0',
            id: null,
            error: {
              code: -32600,
              message: 'Invalid Request: JSON-RPC batch cannot be empty.'
            }
          },
          400
        );
      }

      if (parsed.length > MAX_JSONRPC_BATCH_SIZE) {
        return c.json(
          {
            jsonrpc: '2.0',
            id: null,
            error: {
              code: -32600,
              message: `Invalid Request: JSON-RPC batch cannot exceed ${MAX_JSONRPC_BATCH_SIZE} requests.`
            }
          },
          400
        );
      }

      // Charge remaining batch tokens atomically BEFORE executing any item
      if (parsed.length > 1) {
        rateLimiter.consume(c, agentKey.apiKeyId, parsed.length - 1);
      }

      const responses: JsonRpcResponse[] = [];
      let negotiatedVersion = headerProtocol
        ? negotiateProtocolVersion(headerProtocol)
        : DEFAULT_PROTOCOL_VERSION;

      for (const item of parsed) {
        const envelope = parseJsonRpcEnvelope(item);
        if (!envelope) {
          responses.push({
            jsonrpc: '2.0',
            id: null,
            error: {
              code: -32600,
              message: 'Invalid Request: malformed JSON-RPC 2.0 object in batch.'
            }
          });
          continue;
        }
        const outcome = await handleRpcRequest(envelope, rawApiKey, agentKey, traceId);
        if (outcome.protocolVersion) {
          negotiatedVersion = outcome.protocolVersion;
        }
        if (outcome.response) {
          responses.push(outcome.response);
        }
      }

      c.header('MCP-Protocol-Version', negotiatedVersion);
      if (responses.length === 0) {
        return c.body(null, 202);
      }
      return c.json(responses, 200);
    }

    const envelope = parseJsonRpcEnvelope(parsed);
    if (!envelope) {
      return c.json(
        {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32600,
            message: 'Invalid Request: malformed JSON-RPC 2.0 envelope.'
          }
        },
        400
      );
    }

    const outcome = await handleRpcRequest(envelope, rawApiKey, agentKey, traceId);
    const negotiatedVersion =
      outcome.protocolVersion ??
      (headerProtocol ? negotiateProtocolVersion(headerProtocol) : DEFAULT_PROTOCOL_VERSION);
    c.header('MCP-Protocol-Version', negotiatedVersion);

    if (!outcome.response) {
      return c.body(null, 202);
    }

    return c.json(outcome.response, 200);
  });

  return router;
}
