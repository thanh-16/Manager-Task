import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

export interface AppConfig {
  databaseUrl: string;
  directDatabaseUrl?: string;
  testDatabaseUrl: string;
  apiPort: number;
  corsOrigin: string;
  jwtSecret: string;
  cookieSecure: boolean;
  isTest: boolean;
  trustProxy: boolean;
  dbPoolMax?: number;
  enableOpenApi?: boolean;
  loginMaxPerIpEmail?: number;
  loginMaxPerIp?: number;
  agentMaxPerMinute?: number;
  staticWebDir?: string;
  autoMigrate?: boolean;
  bootstrapAdminEmail?: string;
  bootstrapAdminPassword?: string;
  bootstrapAdminName?: string;
  bootstrapWorkspaceName?: string;
}

const WEAK_JWT_SECRET_REGEX = /change_me|changeme|placeholder|replace_me|example_secret|your_secret|default_secret/i;

function parseBoundedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

function resolveDefaultCorsOrigin(): string {
  const explicitCors = process.env.CORS_ORIGIN?.trim();
  if (explicitCors) {
    return explicitCors;
  }
  const renderExternalUrl = process.env.RENDER_EXTERNAL_URL?.trim().replace(/\/+$/, '');
  if (renderExternalUrl) {
    return renderExternalUrl;
  }
  return 'http://localhost:5173,http://127.0.0.1:5173';
}

export function loadConfig(): AppConfig {
  const isProd = process.env.NODE_ENV === 'production';
  const isTest = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
  const databaseUrl = isTest
    ? process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
    : process.env.DATABASE_URL || '';
  const directDatabaseUrl = isTest ? undefined : process.env.DIRECT_DATABASE_URL?.trim() || undefined;
  const testDatabaseUrl = process.env.TEST_DATABASE_URL || databaseUrl;
  const jwtSecret = process.env.JWT_SECRET || '';
  const cookieSecure = process.env.COOKIE_SECURE === 'true';
  const bootstrapAdminEmail = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase() || undefined;
  const bootstrapAdminPassword = process.env.BOOTSTRAP_ADMIN_PASSWORD || undefined;
  const bootstrapAdminName = process.env.BOOTSTRAP_ADMIN_NAME?.trim() || undefined;
  const bootstrapWorkspaceName = process.env.BOOTSTRAP_WORKSPACE_NAME?.trim() || undefined;
  const staticWebDirRaw = process.env.STATIC_WEB_DIR?.trim();
  const staticWebDir = staticWebDirRaw ? path.resolve(staticWebDirRaw) : undefined;

  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is required.');
  }
  if (jwtSecret.length < 32) {
    throw new Error('JWT_SECRET must be set and at least 32 characters long.');
  }
  if (Boolean(bootstrapAdminEmail) !== Boolean(bootstrapAdminPassword)) {
    throw new Error(
      'Both BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD must be set together (or remove BOTH variables to disable bootstrap).'
    );
  }
  if (isProd) {
    if (WEAK_JWT_SECRET_REGEX.test(jwtSecret) || new Set(jwtSecret).size < 8) {
      throw new Error('JWT_SECRET appears to be a weak or placeholder secret in production. Provide a high-entropy secret.');
    }
    if (!cookieSecure && process.env.ALLOW_INSECURE_COOKIES !== 'true') {
      throw new Error('COOKIE_SECURE=true is required in production (or explicitly set ALLOW_INSECURE_COOKIES=true).');
    }
  }

  return {
    databaseUrl,
    directDatabaseUrl,
    testDatabaseUrl,
    apiPort: parseBoundedInt(process.env.API_PORT || process.env.PORT, 4000, 1, 65535),
    corsOrigin: resolveDefaultCorsOrigin(),
    jwtSecret,
    cookieSecure,
    isTest,
    trustProxy: process.env.TRUST_PROXY === 'true',
    dbPoolMax: parseBoundedInt(process.env.DB_POOL_MAX, 20, 5, 50),
    enableOpenApi: isProd ? process.env.ENABLE_OPENAPI === 'true' : process.env.ENABLE_OPENAPI !== 'false',
    agentMaxPerMinute: parseBoundedInt(process.env.AGENT_RATE_LIMIT_PER_MIN, 120, 10, 10_000),
    staticWebDir,
    autoMigrate: process.env.AUTO_MIGRATE === 'true',
    bootstrapAdminEmail,
    bootstrapAdminPassword,
    bootstrapAdminName,
    bootstrapWorkspaceName
  };
}
