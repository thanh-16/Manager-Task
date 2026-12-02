import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Pool, type PoolClient } from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_LOCK_KEY = 'teamdesk_schema_migrations';

function resolveMigrationsDir(): string {
  const candidates = [
    path.resolve(__dirname, '../../drizzle'),
    path.resolve(__dirname, '../../../drizzle'),
    path.resolve(process.cwd(), 'apps/api/drizzle'),
    path.resolve(process.cwd(), 'drizzle')
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      return dir;
    }
  }
  return candidates[0]!;
}

const MIGRATIONS_DIR = resolveMigrationsDir();

export async function runMigrations(connectionString: string): Promise<string[]> {
  const pool = new Pool({
    connectionString,
    max: 3,
    connectionTimeoutMillis: 15_000,
    idleTimeoutMillis: 10_000
  });
  pool.on('error', (err) => {
    process.stderr.write(`[db:migrate] Idle pool client error: ${err.message}\n`);
  });
  const appliedNow: string[] = [];
  let lockClient: PoolClient | null = null;
  let hadError = false;
  try {
    const client = await pool.connect();
    lockClient = client;
    // Transaction-scoped advisory lock works reliably over BOTH direct PostgreSQL
    // and PgBouncer transaction-mode poolers (e.g. Neon -pooler endpoints),
    // and automatically releases on COMMIT/ROLLBACK or container crash.
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [MIGRATION_LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS _schema_migrations (
        filename VARCHAR(255) PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const existing = await client.query('SELECT filename FROM _schema_migrations WHERE filename = $1', [file]);
      if (existing.rowCount && existing.rowCount > 0) {
        continue;
      }
      const sqlText = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      await client.query(sqlText);
      await client.query('INSERT INTO _schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
      appliedNow.push(file);
    }

    await client.query('COMMIT');
    return appliedNow;
  } catch (err) {
    hadError = true;
    if (lockClient) {
      await lockClient.query('ROLLBACK').catch(() => {});
    }
    throw err;
  } finally {
    lockClient?.release(hadError);
    await pool.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });
  dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
  const isTest = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
  const databaseUrl = isTest
    ? process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
    : process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL || '';
  if (!databaseUrl) {
    console.error('[db:migrate] FAILED: DATABASE_URL environment variable is required.');
    process.exit(1);
  }
  runMigrations(databaseUrl)
    .then((applied) => {
      console.log(`[db:migrate] Applied ${applied.length} migration(s): ${applied.join(', ') || '(already up to date)'}`);
      process.exit(0);
    })
    .catch((err) => {
      console.error('[db:migrate] FAILED:', err);
      process.exit(1);
    });
}
