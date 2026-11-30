import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool
} from '@modelcontextprotocol/sdk/types.js';
import {
  McpToolInputSchemas,
  TEAMDESK_MCP_TOOLS,
  TEAMDESK_MCP_TOOL_NAMES,
  type TeamDeskMcpToolName
} from '@teamdesk/shared';
import {
  sanitizeSensitiveText,
  sanitizeSensitiveUnknown,
  type TeamDeskApiClient,
  type TeamDeskToolArgsMap
} from './apiClient.js';

const KNOWN_TOOL_NAMES = new Set<string>(TEAMDESK_MCP_TOOL_NAMES);

function isKnownToolName(name: string): name is TeamDeskMcpToolName {
  return KNOWN_TOOL_NAMES.has(name);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function buildErrorResult(payload: Record<string, unknown>): CallToolResult {
  const sanitizedPayload = sanitizeSensitiveUnknown(payload);
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(sanitizedPayload, null, 2) }]
  };
}

async function executeValidatedTool<TName extends TeamDeskMcpToolName>(
  client: TeamDeskApiClient,
  toolName: TName,
  rawArgs: unknown
): Promise<CallToolResult> {
  const schema = McpToolInputSchemas[toolName];
  const parsed = schema.safeParse(rawArgs);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
      code: issue.code
    }));
    return buildErrorResult({
      error: 'INVALID_ARGUMENTS',
      tool: toolName,
      message: `Invalid arguments for ${toolName}`,
      issues
    });
  }

  try {
    const response = await client.callTool(toolName, parsed.data as TeamDeskToolArgsMap[TName]);
    if (!response.ok) {
      return buildErrorResult({
        error: 'UPSTREAM_API_ERROR',
        tool: toolName,
        status: response.status,
        detail: response.data
      });
    }

    const outputPayload = response.idempotencyReplayed
      ? isPlainRecord(response.data)
        ? { ...response.data, idempotencyReplayed: true }
        : { data: response.data, idempotencyReplayed: true }
      : response.data;

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(outputPayload, null, 2)
        }
      ]
    };
  } catch (err: unknown) {
    const rawMessage = err instanceof Error ? err.message : String(err);
    return buildErrorResult({
      error: 'TOOL_EXECUTION_FAILED',
      tool: toolName,
      message: sanitizeSensitiveText(rawMessage)
    });
  }
}

function toMcpToolList(): Tool[] {
  return TEAMDESK_MCP_TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    annotations: {
      readOnlyHint: tool.annotations.readOnlyHint,
      destructiveHint: tool.annotations.destructiveHint,
      idempotentHint: tool.annotations.idempotentHint,
      openWorldHint: tool.annotations.openWorldHint
    },
    inputSchema: {
      type: tool.inputSchema.type,
      properties: tool.inputSchema.properties,
      ...(tool.inputSchema.required ? { required: [...tool.inputSchema.required] } : {}),
      ...(tool.inputSchema.additionalProperties !== undefined
        ? { additionalProperties: tool.inputSchema.additionalProperties }
        : {})
    }
  }));
}

export function createTeamDeskMcpServer(client: TeamDeskApiClient): Server {
  const server = new Server(
    {
      name: 'teamdesk-mcp',
      version: '1.0.0'
    },
    {
      capabilities: {
        tools: {}
      }
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: toMcpToolList()
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = request.params.name;
    if (!isKnownToolName(toolName)) {
      return buildErrorResult({
        error: 'UNKNOWN_TOOL',
        tool: toolName,
        message: `Unknown TeamDesk MCP tool: ${toolName}`
      });
    }

    const rawArgs = request.params.arguments ?? {};
    return executeValidatedTool(client, toolName, rawArgs);
  });

  return server;
}
