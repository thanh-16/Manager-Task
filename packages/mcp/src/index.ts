#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { sanitizeSensitiveText, TeamDeskApiClient } from './apiClient.js';
import { createTeamDeskMcpServer } from './server.js';

function readRequiredEnv(): { baseUrl: string; apiKey: string; timeoutMs?: number } {
  const baseUrl = (process.env.TEAMDESK_API_URL ?? '').trim();
  const apiKey = (process.env.TEAMDESK_AGENT_API_KEY ?? '').trim();
  const rawTimeout = (process.env.TEAMDESK_API_TIMEOUT_MS ?? '').trim();

  const missing: string[] = [];
  if (!baseUrl) {
    missing.push('TEAMDESK_API_URL (e.g. https://teamdesk-workspace.onrender.com)');
  }
  if (!apiKey) {
    missing.push('TEAMDESK_AGENT_API_KEY (Agent API key starting with tdk_)');
  }

  if (missing.length > 0) {
    console.error(
      `[teamdesk-mcp] Missing required environment variable(s):\n  - ${missing.join('\n  - ')}`
    );
    process.exit(1);
  }

  let timeoutMs: number | undefined;
  if (rawTimeout.length > 0) {
    const parsedTimeout = Number(rawTimeout);
    if (!Number.isFinite(parsedTimeout) || parsedTimeout <= 0) {
      console.error(
        `[teamdesk-mcp] Invalid TEAMDESK_API_TIMEOUT_MS value: expected a positive number in milliseconds.`
      );
      process.exit(1);
    }
    timeoutMs = Math.trunc(parsedTimeout);
  }

  return { baseUrl, apiKey, timeoutMs };
}

async function main(): Promise<void> {
  const envConfig = readRequiredEnv();
  const client = new TeamDeskApiClient(envConfig);
  const server = createTeamDeskMcpServer(client);
  const transport = new StdioServerTransport();

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.error(`[teamdesk-mcp] Received ${signal}, shutting down stdio server.`);
    try {
      await server.close();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[teamdesk-mcp] Error during shutdown: ${sanitizeSensitiveText(msg, envConfig.apiKey)}`);
    }
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  await server.connect(transport);
  console.error(`[teamdesk-mcp] Connected on stdio -> ${client.baseUrl}`);
}

main().catch((err: unknown) => {
  const rawMessage = err instanceof Error ? err.message : String(err);
  console.error(
    `[teamdesk-mcp] Fatal startup error: ${sanitizeSensitiveText(rawMessage, process.env.TEAMDESK_AGENT_API_KEY)}`
  );
  process.exit(1);
});
