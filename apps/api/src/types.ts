import type { Pool } from 'pg';
import type { AgentScope, WorkspaceRole } from '@teamdesk/shared';
import type { AppConfig } from './config.js';
import type { Database } from './db/client.js';
import type { AppLogger } from './lib/logger.js';
import type { RealtimePublisher } from './lib/realtimeBus.js';

export interface AuthContext {
  userId: string;
  email: string;
  displayName: string;
  avatarUrl?: string | null;
  workspaceId: string;
  role: WorkspaceRole;
  tokenVersion: number;
}

export interface AgentKeyContext {
  apiKeyId: string;
  workspaceId: string;
  name: string;
  scopes: AgentScope[];
  createdById: string;
  creatorRole?: WorkspaceRole;
}

export interface AppDeps {
  config: AppConfig;
  db: Database;
  pool: Pool;
  logger: AppLogger;
  realtime: RealtimePublisher;
}

export interface AppEnv {
  Variables: {
    traceId: string;
    auth?: AuthContext;
    agentKey?: AgentKeyContext;
  };
}
