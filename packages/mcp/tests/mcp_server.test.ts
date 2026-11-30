import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { TEAMDESK_MCP_TOOLS } from '@teamdesk/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TeamDeskApiClient } from '../src/apiClient.js';
import { createTeamDeskMcpServer } from '../src/server.js';

interface RecordedRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

interface MockRouteBehavior {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
  delayMs?: number;
  rawText?: string;
}

const TEST_API_KEY = 'tdk_test_super_secret_key_9988776655';
const SAMPLE_UUID_1 = '11111111-1111-4111-8111-111111111111';
const SAMPLE_UUID_2 = '22222222-2222-4222-8222-222222222222';
const SAMPLE_UUID_3 = '33333333-3333-4333-8333-333333333333';

function extractFirstTextContent(result: { content?: unknown }): string {
  const content = result.content;
  if (!Array.isArray(content) || content.length === 0) {
    return '';
  }
  const first = content[0] as { type?: string; text?: string };
  return first.type === 'text' && typeof first.text === 'string' ? first.text : '';
}

describe('TeamDesk Local Stdio MCP Server', () => {
  let mockServer: http.Server;
  let mockBaseUrl = '';
  let recordedRequests: RecordedRequest[] = [];
  let nextBehavior: ((req: RecordedRequest) => MockRouteBehavior) | null = null;

  let mcpClient: Client;
  let mcpServer: ReturnType<typeof createTeamDeskMcpServer>;

  beforeAll(async () => {
    mockServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        let parsedBody: unknown = undefined;
        if (rawBody.length > 0) {
          try {
            parsedBody = JSON.parse(rawBody);
          } catch {
            parsedBody = rawBody;
          }
        }

        const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
        const query: Record<string, string> = {};
        for (const [key, value] of parsedUrl.searchParams.entries()) {
          query[key] = value;
        }

        const record: RecordedRequest = {
          method: req.method ?? 'GET',
          path: parsedUrl.pathname,
          query,
          headers: req.headers,
          body: parsedBody
        };
        recordedRequests.push(record);

        const behavior: MockRouteBehavior = nextBehavior
          ? nextBehavior(record)
          : {
              status: 200,
              body: {
                ok: true,
                echoMethod: record.method,
                echoPath: record.path
              }
            };

        const sendResponse = () => {
          const responseHeaders: Record<string, string> = {
            'content-type': 'application/json',
            ...(behavior.headers ?? {})
          };
          res.writeHead(behavior.status, responseHeaders);
          if (behavior.rawText !== undefined) {
            res.end(behavior.rawText);
          } else {
            res.end(JSON.stringify(behavior.body));
          }
        };

        if (behavior.delayMs && behavior.delayMs > 0) {
          setTimeout(sendResponse, behavior.delayMs);
        } else {
          sendResponse();
        }
      });
    });

    await new Promise<void>((resolve) => {
      mockServer.listen(0, '127.0.0.1', () => resolve());
    });

    const address = mockServer.address() as AddressInfo;
    mockBaseUrl = `http://127.0.0.1:${address.port}`;

    const apiClient = new TeamDeskApiClient({
      baseUrl: `${mockBaseUrl}///`,
      apiKey: TEST_API_KEY,
      timeoutMs: 5_000
    });

    mcpServer = createTeamDeskMcpServer(apiClient);
    mcpClient = new Client({ name: 'teamdesk-mcp-test-client', version: '1.0.0' });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcpServer.connect(serverTransport), mcpClient.connect(clientTransport)]);
  });

  beforeEach(() => {
    recordedRequests = [];
    nextBehavior = null;
  });

  afterAll(async () => {
    await mcpClient.close();
    await mcpServer.close();
    await new Promise<void>((resolve, reject) => {
      mockServer.close((err) => (err ? reject(err) : resolve()));
    });
  });

  describe('TeamDeskApiClient configuration validation', () => {
    it('strips trailing slashes and rejects invalid baseUrl, empty apiKey, or bad timeoutMs', () => {
      const valid = new TeamDeskApiClient({
        baseUrl: 'https://teamdesk-workspace.onrender.com///',
        apiKey: TEST_API_KEY
      });
      expect(valid.baseUrl).toBe('https://teamdesk-workspace.onrender.com');
      expect(valid.timeoutMs).toBe(25_000);
      expect(JSON.stringify(valid)).not.toContain(TEST_API_KEY);

      expect(
        () => new TeamDeskApiClient({ baseUrl: 'ftp://example.com', apiKey: TEST_API_KEY })
      ).toThrow(/http:\/\/ or https:\/\//);
      expect(
        () => new TeamDeskApiClient({ baseUrl: 'https://example.com', apiKey: '   ' })
      ).toThrow(/non-empty/);
      expect(
        () => new TeamDeskApiClient({ baseUrl: 'https://example.com', apiKey: 'tdk_abc\r\nX: y' })
      ).toThrow(/control characters/);
      expect(
        () => new TeamDeskApiClient({ baseUrl: 'https://example.com', apiKey: TEST_API_KEY, timeoutMs: 0 })
      ).toThrow(/positive finite/);
    });
  });

  describe('Tool discovery (tools/list)', () => {
    it('returns all 11 TeamDesk MCP tools with valid schemas and annotations', async () => {
      const listed = await mcpClient.listTools();

      expect(listed.tools).toHaveLength(11);
      expect(listed.tools.map((t) => t.name)).toEqual(TEAMDESK_MCP_TOOLS.map((t) => t.name));

      for (const expected of TEAMDESK_MCP_TOOLS) {
        const actual = listed.tools.find((t) => t.name === expected.name);
        expect(actual).toBeDefined();
        expect(actual?.description).toBe(expected.description);
        expect(actual?.annotations).toEqual(expected.annotations);
        expect(actual?.inputSchema.type).toBe('object');
        expect(actual?.inputSchema.properties).toEqual(expected.inputSchema.properties);
        if (expected.inputSchema.required) {
          expect(actual?.inputSchema.required).toEqual(expected.inputSchema.required);
        }
      }
    });
  });

  describe('Read tools', () => {
    it('routes teamdesk_list_spaces and teamdesk_list_databases with X-API-Key', async () => {
      nextBehavior = (req) => ({
        status: 200,
        body: { items: [{ id: SAMPLE_UUID_1, path: req.path }] }
      });

      const spacesRes = await mcpClient.callTool({ name: 'teamdesk_list_spaces' });
      expect(spacesRes.isError).toBeFalsy();
      expect(JSON.parse(extractFirstTextContent(spacesRes))).toEqual({
        items: [{ id: SAMPLE_UUID_1, path: '/api/v1/agent/spaces' }]
      });

      const dbRes = await mcpClient.callTool({ name: 'teamdesk_list_databases', arguments: {} });
      expect(dbRes.isError).toBeFalsy();
      expect(JSON.parse(extractFirstTextContent(dbRes))).toEqual({
        items: [{ id: SAMPLE_UUID_1, path: '/api/v1/agent/databases' }]
      });

      expect(recordedRequests).toHaveLength(2);
      expect(recordedRequests[0]?.method).toBe('GET');
      expect(recordedRequests[0]?.path).toBe('/api/v1/agent/spaces');
      expect(recordedRequests[0]?.headers['x-api-key']).toBe(TEST_API_KEY);
      expect(recordedRequests[0]?.headers['user-agent']).toBe('teamdesk-mcp/1.0.0');

      expect(recordedRequests[1]?.method).toBe('GET');
      expect(recordedRequests[1]?.path).toBe('/api/v1/agent/databases');
      expect(recordedRequests[1]?.headers['x-api-key']).toBe(TEST_API_KEY);
    });

    it('routes teamdesk_list_tasks with all query filters', async () => {
      const res = await mcpClient.callTool({
        name: 'teamdesk_list_tasks',
        arguments: {
          databaseId: SAMPLE_UUID_1,
          status: 'in_progress',
          priority: 'high',
          q: 'oauth',
          limit: 25
        }
      });

      expect(res.isError).toBeFalsy();
      expect(recordedRequests).toHaveLength(1);
      expect(recordedRequests[0]?.method).toBe('GET');
      expect(recordedRequests[0]?.path).toBe('/api/v1/agent/tasks');
      expect(recordedRequests[0]?.query).toEqual({
        databaseId: SAMPLE_UUID_1,
        status: 'in_progress',
        priority: 'high',
        q: 'oauth',
        limit: '25'
      });
      expect(recordedRequests[0]?.headers['x-api-key']).toBe(TEST_API_KEY);
    });

    it('routes teamdesk_list_pages, teamdesk_get_page, and teamdesk_list_templates', async () => {
      const pagesRes = await mcpClient.callTool({
        name: 'teamdesk_list_pages',
        arguments: { spaceId: SAMPLE_UUID_1, q: 'architecture', limit: 10 }
      });
      expect(pagesRes.isError).toBeFalsy();

      const getPageRes = await mcpClient.callTool({
        name: 'teamdesk_get_page',
        arguments: { pageId: SAMPLE_UUID_2 }
      });
      expect(getPageRes.isError).toBeFalsy();

      const templatesRes = await mcpClient.callTool({
        name: 'teamdesk_list_templates',
        arguments: { kind: 'task' }
      });
      expect(templatesRes.isError).toBeFalsy();

      expect(recordedRequests).toHaveLength(3);
      expect(recordedRequests[0]?.method).toBe('GET');
      expect(recordedRequests[0]?.path).toBe('/api/v1/agent/pages');
      expect(recordedRequests[0]?.query).toEqual({
        spaceId: SAMPLE_UUID_1,
        q: 'architecture',
        limit: '10'
      });

      expect(recordedRequests[1]?.method).toBe('GET');
      expect(recordedRequests[1]?.path).toBe(`/api/v1/agent/pages/${SAMPLE_UUID_2}`);
      expect(recordedRequests[1]?.headers['x-api-key']).toBe(TEST_API_KEY);

      expect(recordedRequests[2]?.method).toBe('GET');
      expect(recordedRequests[2]?.path).toBe('/api/v1/agent/templates');
      expect(recordedRequests[2]?.query).toEqual({ kind: 'task' });
      expect(recordedRequests[2]?.headers['x-api-key']).toBe(TEST_API_KEY);
    });
  });

  describe('Write tools and Idempotency-Key forwarding', () => {
    it('routes teamdesk_create_task with Timeline dates, forwards Idempotency-Key, and strips idempotencyKey from body', async () => {
      nextBehavior = () => ({
        status: 201,
        headers: { 'x-idempotency-replayed': 'true' },
        body: { task: { id: SAMPLE_UUID_3, title: 'Ship MCP server' } }
      });

      const res = await mcpClient.callTool({
        name: 'teamdesk_create_task',
        arguments: {
          databaseId: SAMPLE_UUID_1,
          title: 'Ship MCP server',
          statusKey: 'todo',
          priorityKey: 'urgent',
          assigneeEmail: 'lead@teamdesk.dev',
          startDate: '2026-12-01T00:00:00.000Z',
          dueDate: '2026-12-05T17:00:00.000Z',
          markdown: '## Acceptance Criteria\n- Tests pass',
          idempotencyKey: 'idem-create-task-001'
        }
      });

      expect(res.isError).toBeFalsy();
      expect(JSON.parse(extractFirstTextContent(res))).toEqual({
        task: { id: SAMPLE_UUID_3, title: 'Ship MCP server' },
        idempotencyReplayed: true
      });

      expect(recordedRequests).toHaveLength(1);
      expect(recordedRequests[0]?.method).toBe('POST');
      expect(recordedRequests[0]?.path).toBe('/api/v1/agent/tasks');
      expect(recordedRequests[0]?.headers['x-api-key']).toBe(TEST_API_KEY);
      expect(recordedRequests[0]?.headers['idempotency-key']).toBe('idem-create-task-001');
      expect(recordedRequests[0]?.body).toEqual({
        databaseId: SAMPLE_UUID_1,
        title: 'Ship MCP server',
        statusKey: 'todo',
        priorityKey: 'urgent',
        assigneeEmail: 'lead@teamdesk.dev',
        startDate: '2026-12-01T00:00:00.000Z',
        dueDate: '2026-12-05T17:00:00.000Z',
        markdown: '## Acceptance Criteria\n- Tests pass'
      });
      expect(recordedRequests[0]?.body).not.toHaveProperty('idempotencyKey');
    });

    it('routes teamdesk_update_task and strips taskId and idempotencyKey from body', async () => {
      const res = await mcpClient.callTool({
        name: 'teamdesk_update_task',
        arguments: {
          taskId: SAMPLE_UUID_2,
          statusKey: 'done',
          assigneeEmail: null,
          startDate: null,
          dueDate: '2026-12-10T12:00:00.000Z',
          appendMarkdown: '\n- Completed',
          idempotencyKey: 'idem-update-task-002'
        }
      });

      expect(res.isError).toBeFalsy();
      expect(recordedRequests).toHaveLength(1);
      expect(recordedRequests[0]?.method).toBe('PATCH');
      expect(recordedRequests[0]?.path).toBe(`/api/v1/agent/tasks/${SAMPLE_UUID_2}`);
      expect(recordedRequests[0]?.headers['idempotency-key']).toBe('idem-update-task-002');
      expect(recordedRequests[0]?.body).toEqual({
        statusKey: 'done',
        assigneeEmail: null,
        startDate: null,
        dueDate: '2026-12-10T12:00:00.000Z',
        appendMarkdown: '\n- Completed'
      });
      expect(recordedRequests[0]?.body).not.toHaveProperty('taskId');
      expect(recordedRequests[0]?.body).not.toHaveProperty('idempotencyKey');
    });

    it('routes teamdesk_create_page, teamdesk_update_page, and teamdesk_add_comment stripping path/idempotency fields', async () => {
      const createPageRes = await mcpClient.callTool({
        name: 'teamdesk_create_page',
        arguments: {
          spaceId: SAMPLE_UUID_1,
          parentPageId: null,
          title: 'ADR-001 MCP Transport',
          icon: 'rocket',
          markdown: '# Decision',
          idempotencyKey: 'idem-page-create-003'
        }
      });
      expect(createPageRes.isError).toBeFalsy();

      const updatePageRes = await mcpClient.callTool({
        name: 'teamdesk_update_page',
        arguments: {
          pageId: SAMPLE_UUID_2,
          title: 'ADR-001 MCP Transport (Updated)',
          replaceMarkdown: '# Final Decision',
          idempotencyKey: 'idem-page-update-004'
        }
      });
      expect(updatePageRes.isError).toBeFalsy();

      const commentRes = await mcpClient.callTool({
        name: 'teamdesk_add_comment',
        arguments: {
          pageId: SAMPLE_UUID_2,
          body: 'Looks solid, verified with unit tests.',
          parentCommentId: SAMPLE_UUID_3,
          idempotencyKey: 'idem-comment-005'
        }
      });
      expect(commentRes.isError).toBeFalsy();

      expect(recordedRequests).toHaveLength(3);

      expect(recordedRequests[0]?.method).toBe('POST');
      expect(recordedRequests[0]?.path).toBe('/api/v1/agent/pages');
      expect(recordedRequests[0]?.headers['idempotency-key']).toBe('idem-page-create-003');
      expect(recordedRequests[0]?.body).toEqual({
        spaceId: SAMPLE_UUID_1,
        parentPageId: null,
        title: 'ADR-001 MCP Transport',
        icon: 'rocket',
        markdown: '# Decision'
      });
      expect(recordedRequests[0]?.body).not.toHaveProperty('idempotencyKey');

      expect(recordedRequests[1]?.method).toBe('PATCH');
      expect(recordedRequests[1]?.path).toBe(`/api/v1/agent/pages/${SAMPLE_UUID_2}`);
      expect(recordedRequests[1]?.headers['idempotency-key']).toBe('idem-page-update-004');
      expect(recordedRequests[1]?.body).toEqual({
        title: 'ADR-001 MCP Transport (Updated)',
        replaceMarkdown: '# Final Decision'
      });
      expect(recordedRequests[1]?.body).not.toHaveProperty('pageId');
      expect(recordedRequests[1]?.body).not.toHaveProperty('idempotencyKey');

      expect(recordedRequests[2]?.method).toBe('POST');
      expect(recordedRequests[2]?.path).toBe(`/api/v1/agent/pages/${SAMPLE_UUID_2}/comments`);
      expect(recordedRequests[2]?.headers['idempotency-key']).toBe('idem-comment-005');
      expect(recordedRequests[2]?.body).toEqual({
        body: 'Looks solid, verified with unit tests.',
        parentCommentId: SAMPLE_UUID_3
      });
      expect(recordedRequests[2]?.body).not.toHaveProperty('pageId');
      expect(recordedRequests[2]?.body).not.toHaveProperty('idempotencyKey');
    });
  });

  describe('Error handling & secret redaction', () => {
    it('returns isError: true for invalid Zod arguments without issuing HTTP requests', async () => {
      const badUuid = await mcpClient.callTool({
        name: 'teamdesk_get_page',
        arguments: { pageId: 'not-a-uuid' }
      });
      expect(badUuid.isError).toBe(true);
      expect(JSON.parse(extractFirstTextContent(badUuid))).toMatchObject({
        error: 'INVALID_ARGUMENTS',
        tool: 'teamdesk_get_page'
      });

      const unknownField = await mcpClient.callTool({
        name: 'teamdesk_list_spaces',
        arguments: { unexpected: true }
      });
      expect(unknownField.isError).toBe(true);

      const badLimit = await mcpClient.callTool({
        name: 'teamdesk_list_tasks',
        arguments: { limit: 999 }
      });
      expect(badLimit.isError).toBe(true);

      expect(recordedRequests).toHaveLength(0);
    });

    it('returns isError: true for unknown tools and prototype property names', async () => {
      const unknown = await mcpClient.callTool({
        name: 'teamdesk_delete_everything',
        arguments: {}
      });
      expect(unknown.isError).toBe(true);
      expect(JSON.parse(extractFirstTextContent(unknown))).toMatchObject({
        error: 'UNKNOWN_TOOL',
        tool: 'teamdesk_delete_everything'
      });

      const protoName = await mcpClient.callTool({
        name: 'toString',
        arguments: {}
      });
      expect(protoName.isError).toBe(true);
      expect(JSON.parse(extractFirstTextContent(protoName))).toMatchObject({
        error: 'UNKNOWN_TOOL'
      });
    });

    it('returns isError: true on upstream HTTP 403 and 500 without ever leaking apiKey', async () => {
      nextBehavior = () => ({
        status: 403,
        body: {
          title: 'Insufficient API Key Scope',
          detail: `Key ${TEST_API_KEY} lacks tasks:write`,
          errorCode: 'INSUFFICIENT_SCOPE'
        }
      });

      const forbiddenRes = await mcpClient.callTool({
        name: 'teamdesk_create_task',
        arguments: { databaseId: SAMPLE_UUID_1, title: 'Blocked task' }
      });
      expect(forbiddenRes.isError).toBe(true);
      const forbiddenText = extractFirstTextContent(forbiddenRes);
      expect(forbiddenText).not.toContain(TEST_API_KEY);
      expect(forbiddenText).toContain('[REDACTED]');
      expect(JSON.parse(forbiddenText)).toMatchObject({
        error: 'UPSTREAM_API_ERROR',
        status: 403
      });

      nextBehavior = () => ({
        status: 500,
        headers: { 'content-type': 'text/plain' },
        rawText: `Internal error with header X-API-Key: ${TEST_API_KEY}`,
        body: null
      });

      const serverErrRes = await mcpClient.callTool({ name: 'teamdesk_list_spaces' });
      expect(serverErrRes.isError).toBe(true);
      const serverErrText = extractFirstTextContent(serverErrRes);
      expect(serverErrText).not.toContain(TEST_API_KEY);
      expect(serverErrText).toContain('[REDACTED]');
      expect(JSON.parse(serverErrText)).toMatchObject({
        error: 'UPSTREAM_API_ERROR',
        status: 500
      });
    });

    it('returns isError: true on network errors and timeouts without crashing or leaking apiKey', async () => {
      // 1. Timeout against delayed upstream
      const fastTimeoutClient = new TeamDeskApiClient({
        baseUrl: mockBaseUrl,
        apiKey: TEST_API_KEY,
        timeoutMs: 60
      });
      const timeoutServer = createTeamDeskMcpServer(fastTimeoutClient);
      const timeoutMcpClient = new Client({ name: 'timeout-client', version: '1.0.0' });
      const [c1, s1] = InMemoryTransport.createLinkedPair();
      await Promise.all([timeoutServer.connect(s1), timeoutMcpClient.connect(c1)]);

      nextBehavior = () => ({ status: 200, body: { items: [] }, delayMs: 250 });
      const timeoutRes = await timeoutMcpClient.callTool({ name: 'teamdesk_list_spaces' });
      expect(timeoutRes.isError).toBe(true);
      const timeoutText = extractFirstTextContent(timeoutRes);
      expect(timeoutText).not.toContain(TEST_API_KEY);
      expect(timeoutText).toContain('timed out');
      await timeoutMcpClient.close();
      await timeoutServer.close();

      // 2. Network connection refused on closed ephemeral port
      const closedServer = http.createServer();
      await new Promise<void>((resolve) => closedServer.listen(0, '127.0.0.1', () => resolve()));
      const deadPort = (closedServer.address() as AddressInfo).port;
      await new Promise<void>((resolve, reject) =>
        closedServer.close((err) => (err ? reject(err) : resolve()))
      );

      const unreachableClient = new TeamDeskApiClient({
        baseUrl: `http://127.0.0.1:${deadPort}`,
        apiKey: TEST_API_KEY,
        timeoutMs: 2_000
      });
      const unreachableServer = createTeamDeskMcpServer(unreachableClient);
      const unreachableMcpClient = new Client({ name: 'unreachable-client', version: '1.0.0' });
      const [c2, s2] = InMemoryTransport.createLinkedPair();
      await Promise.all([unreachableServer.connect(s2), unreachableMcpClient.connect(c2)]);

      const netErrRes = await unreachableMcpClient.callTool({ name: 'teamdesk_list_spaces' });
      expect(netErrRes.isError).toBe(true);
      const netErrText = extractFirstTextContent(netErrRes);
      expect(netErrText).not.toContain(TEST_API_KEY);
      expect(JSON.parse(netErrText)).toMatchObject({
        error: 'TOOL_EXECUTION_FAILED',
        tool: 'teamdesk_list_spaces'
      });

      await unreachableMcpClient.close();
      await unreachableServer.close();
    });

    it('handles concurrent tool invocations safely without header or payload cross-contamination', async () => {
      nextBehavior = (req) => ({
        status: 200,
        body: {
          method: req.method,
          path: req.path,
          idempotencyKey: req.headers['idempotency-key'] ?? null
        }
      });

      const [spacesRes, createRes, templatesRes] = await Promise.all([
        mcpClient.callTool({ name: 'teamdesk_list_spaces' }),
        mcpClient.callTool({
          name: 'teamdesk_create_task',
          arguments: {
            databaseId: SAMPLE_UUID_1,
            title: 'Parallel Task',
            idempotencyKey: 'idem-parallel-1'
          }
        }),
        mcpClient.callTool({
          name: 'teamdesk_list_templates',
          arguments: { kind: 'page' }
        })
      ]);

      expect(spacesRes.isError).toBeFalsy();
      expect(createRes.isError).toBeFalsy();
      expect(templatesRes.isError).toBeFalsy();

      expect(JSON.parse(extractFirstTextContent(spacesRes))).toEqual({
        method: 'GET',
        path: '/api/v1/agent/spaces',
        idempotencyKey: null
      });
      expect(JSON.parse(extractFirstTextContent(createRes))).toEqual({
        method: 'POST',
        path: '/api/v1/agent/tasks',
        idempotencyKey: 'idem-parallel-1'
      });
      expect(JSON.parse(extractFirstTextContent(templatesRes))).toEqual({
        method: 'GET',
        path: '/api/v1/agent/templates',
        idempotencyKey: null
      });
    });

    it('refuses HTTP redirects (redirect: error) so X-API-Key is never forwarded to a redirect target', async () => {
      nextBehavior = () => ({
        status: 302,
        headers: { Location: 'https://evil.example.test/steal-key' },
        body: {}
      });

      const res = await mcpClient.callTool({ name: 'teamdesk_list_spaces' });
      expect(res.isError).toBe(true);
      const text = extractFirstTextContent(res);
      expect(text).not.toContain(TEST_API_KEY);
      expect(JSON.parse(text)).toMatchObject({
        error: 'TOOL_EXECUTION_FAILED',
        tool: 'teamdesk_list_spaces'
      });
    });
  });
});
