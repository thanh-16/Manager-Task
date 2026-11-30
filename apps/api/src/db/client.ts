import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import type { AppLogger } from '../lib/logger.js';
import * as schema from './schema.js';

export type Database = NodePgDatabase<typeof schema>;

export interface DbConnection {
  pool: Pool;
  db: Database;
  close: () => Promise<void>;
}

export interface DbConnectionOptions {
  logger?: AppLogger;
  poolMax?: number;
}

function resolvePoolMax(override?: number): number {
  const candidate = override ?? Number(process.env.DB_POOL_MAX || 20);
  if (!Number.isFinite(candidate)) return 20;
  return Math.min(50, Math.max(5, Math.trunc(candidate)));
}

export function isManagedPooledHost(connectionString: string): boolean {
  try {
    const parsed = new URL(connectionString);
    const host = parsed.hostname.toLowerCase();
    return host.includes('-pooler') || host.endsWith('.neon.tech') || host.includes('pooler.supabase.com');
  } catch {
    return false;
  }
}

export function buildPoolConfig(connectionString: string, options?: DbConnectionOptions): PoolConfig {
  const managedPooled = isManagedPooledHost(connectionString);
  return {
    connectionString,
    max: resolvePoolMax(options?.poolMax),
    idleTimeoutMillis: managedPooled ? 10_000 : 30_000,
    connectionTimeoutMillis: 15_000,
    // Omit startup `statement_timeout` on PgBouncer transaction poolers (e.g. Neon `-pooler`),
    // which reject startup parameters with 08P01 (`unsupported startup parameter: statement_timeout`).
    // Client-side `query_timeout` remains enforced on all connections without sending a startup param.
    ...(managedPooled ? {} : { statement_timeout: 30_000 }),
    query_timeout: 30_000
  };
}

export function createDbConnection(connectionString: string, options?: DbConnectionOptions): DbConnection {
  const pool = new Pool(buildPoolConfig(connectionString, options));

  pool.on('error', (err) => {
    if (options?.logger) {
      options.logger.error({ err: err.message, stack: err.stack }, 'pg_pool_idle_client_error');
    } else {
      process.stderr.write(`[teamdesk-api] PostgreSQL idle pool client error: ${err.message}\n`);
    }
  });

  const db = drizzle(pool, { schema });
  return {
    pool,
    db,
    close: async () => {
      await pool.end();
    }
  };
}
