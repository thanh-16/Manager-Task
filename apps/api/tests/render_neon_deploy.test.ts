import fs from 'node:fs';
import http, { type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig, type AppConfig } from '../src/config.js';
import { bootstrapInitialAdmin } from '../src/db/bootstrap.js';
import { buildPoolConfig, createDbConnection, type DbConnection } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import {
  databaseItems,
  databaseProperties,
  databaseViews,
  pages,
  spaces,
  taskDatabases,
  users,
  workspaceMembers,
  workspaces
} from '../src/db/schema.js';
import { seedDatabase } from '../src/db/seed.js';
import { createLogger } from '../src/lib/logger.js';
import { noopRealtimePublisher } from '../src/lib/realtimeBus.js';
import { createStaticSpaMiddleware, SPA_CONTENT_SECURITY_POLICY, SPA_CONTENT_SECURITY_POLICY_SECURE } from '../src/lib/staticSpa.js';

describe('Render Free + Neon Free Unified Deployment Suite', () => {
  let conn: DbConnection;
  let baseConfig: AppConfig;
  let tempRoot: string;
  let staticDir: string;
  let outsideSecretPath: string;
  let symlinkCreated = false;

  beforeAll(async () => {
    baseConfig = loadConfig();
    await runMigrations(baseConfig.testDatabaseUrl);
    conn = createDbConnection(baseConfig.testDatabaseUrl);
    await seedDatabase(conn.db);

    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teamdesk-spa-test-'));
    staticDir = path.join(tempRoot, 'dist');
    const assetsDir = path.join(staticDir, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(
      path.join(staticDir, 'index.html'),
      '<!doctype html><html><head><title>TeamDesk</title></head><body><div id="root"></div></body></html>',
      'utf8'
    );
    fs.writeFileSync(path.join(assetsDir, 'app.a1b2c3.js'), 'console.log("teamdesk-bundle");', 'utf8');
    fs.writeFileSync(path.join(staticDir, 'robots.txt'), 'User-agent: *\nAllow: /\n', 'utf8');
    fs.writeFileSync(path.join(staticDir, '.env'), 'SECRET_SHOULD_NEVER_BE_SERVED=1\n', 'utf8');

    outsideSecretPath = path.join(tempRoot, 'outside-secret.txt');
    fs.writeFileSync(outsideSecretPath, 'TOP_SECRET_OUTSIDE_ROOT', 'utf8');
    try {
      fs.symlinkSync(outsideSecretPath, path.join(staticDir, 'escape-link.txt'));
      symlinkCreated = true;
    } catch {
      // Windows without developer mode / symlink privileges may disallow file symlinks
      symlinkCreated = false;
    }
  });

  afterAll(async () => {
    await seedDatabase(conn.db);
    await conn.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  describe('loadConfig() Render & Neon Cloud Defaults', () => {
    function withEnv(overrides: Record<string, string | undefined>, fn: () => void) {
      const saved: Record<string, string | undefined> = {};
      for (const key of Object.keys(overrides)) {
        saved[key] = process.env[key];
        const nextVal = overrides[key];
        if (nextVal === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = nextVal;
        }
      }
      try {
        fn();
      } finally {
        for (const [key, val] of Object.entries(saved)) {
          if (val === undefined) {
            delete process.env[key];
          } else {
            process.env[key] = val;
          }
        }
      }
    }

    it('falls back to PORT when API_PORT is unset and prefers API_PORT when explicitly set', () => {
      withEnv(
        {
          NODE_ENV: 'test',
          API_PORT: undefined,
          PORT: '10000'
        },
        () => {
          expect(loadConfig().apiPort).toBe(10000);
        }
      );

      withEnv(
        {
          NODE_ENV: 'test',
          API_PORT: '4123',
          PORT: '10000'
        },
        () => {
          expect(loadConfig().apiPort).toBe(4123);
        }
      );
    });

    it('uses RENDER_EXTERNAL_URL as default corsOrigin when CORS_ORIGIN is unset', () => {
      withEnv(
        {
          NODE_ENV: 'test',
          CORS_ORIGIN: undefined,
          RENDER_EXTERNAL_URL: 'https://teamdesk-workspace.onrender.com/'
        },
        () => {
          expect(loadConfig().corsOrigin).toBe('https://teamdesk-workspace.onrender.com');
        }
      );

      withEnv(
        {
          NODE_ENV: 'test',
          CORS_ORIGIN: 'https://custom.teamdesk.dev',
          RENDER_EXTERNAL_URL: 'https://teamdesk-workspace.onrender.com'
        },
        () => {
          expect(loadConfig().corsOrigin).toBe('https://custom.teamdesk.dev');
        }
      );
    });

    it('fails closed when only one of BOOTSTRAP_ADMIN_EMAIL or BOOTSTRAP_ADMIN_PASSWORD is set', () => {
      withEnv(
        {
          NODE_ENV: 'test',
          BOOTSTRAP_ADMIN_EMAIL: 'owner@teamdesk.dev',
          BOOTSTRAP_ADMIN_PASSWORD: undefined
        },
        () => {
          expect(() => loadConfig()).toThrow(/BOOTSTRAP_ADMIN_EMAIL.*BOOTSTRAP_ADMIN_PASSWORD/i);
        }
      );

      withEnv(
        {
          NODE_ENV: 'test',
          BOOTSTRAP_ADMIN_EMAIL: undefined,
          BOOTSTRAP_ADMIN_PASSWORD: 'StrongPassword!2026'
        },
        () => {
          expect(() => loadConfig()).toThrow(/BOOTSTRAP_ADMIN_EMAIL.*BOOTSTRAP_ADMIN_PASSWORD/i);
        }
      );
    });
  });

  describe('Same-Origin Static SPA Middleware & CSP Isolation', () => {
    it('fails closed at startup when static directory or index.html is missing', () => {
      expect(() => createStaticSpaMiddleware(path.join(tempRoot, 'does-not-exist'))).toThrow(/does not exist/i);
      const emptyDir = path.join(tempRoot, 'empty-dir');
      fs.mkdirSync(emptyDir, { recursive: true });
      expect(() => createStaticSpaMiddleware(emptyDir)).toThrow(/missing index\.html/i);
    });

    it('serves SPA HTML with SPA CSP, immutable /assets with ETag/304, HEAD, and isolates API CSP & 404s', async () => {
      const app = createApp({
        config: {
          ...baseConfig,
          databaseUrl: baseConfig.testDatabaseUrl,
          staticWebDir: staticDir
        },
        db: conn.db,
        pool: conn.pool,
        logger: createLogger(true),
        realtime: noopRealtimePublisher
      });

      // 1. Root & deep React Router SPA routes serve index.html with SPA CSP and no-store cache
      const rootRes = await app.request('http://teamdesk.test/');
      expect(rootRes.status).toBe(200);
      expect(rootRes.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(rootRes.headers.get('cache-control')).toBe('no-cache, no-store, must-revalidate');
      expect(rootRes.headers.get('content-security-policy')).toBe(SPA_CONTENT_SECURITY_POLICY);
      expect(rootRes.headers.get('permissions-policy')).toBe('camera=(), microphone=(), geolocation=()');
      expect(await rootRes.text()).toContain('<div id="root"></div>');

      const spaFallbackRes = await app.request('http://teamdesk.test/spaces/engineering/databases/123');
      expect(spaFallbackRes.status).toBe(200);
      expect(spaFallbackRes.headers.get('content-security-policy')).toBe(SPA_CONTENT_SECURITY_POLICY);
      expect(await spaFallbackRes.text()).toContain('<div id="root"></div>');

      // 2. HEAD / returns 200 with Content-Length and empty body
      const headRes = await app.request('http://teamdesk.test/', { method: 'HEAD' });
      expect(headRes.status).toBe(200);
      expect(Number(headRes.headers.get('content-length'))).toBeGreaterThan(0);
      expect(await headRes.text()).toBe('');

      // 3. Versioned Vite asset under /assets/ gets immutable caching + ETag + 304 support
      const assetRes = await app.request('http://teamdesk.test/assets/app.a1b2c3.js');
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get('content-type')).toBe('application/javascript; charset=utf-8');
      expect(assetRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
      const etag = assetRes.headers.get('etag');
      expect(etag).toBeTruthy();
      expect(await assetRes.text()).toContain('teamdesk-bundle');

      const notModifiedRes = await app.request('http://teamdesk.test/assets/app.a1b2c3.js', {
        headers: { 'If-None-Match': `"other-tag", ${etag!}` }
      });
      expect(notModifiedRes.status).toBe(304);

      // 3b. Production HTTPS mode (cookieSecure: true) drops insecure ws: from SPA CSP connect-src
      const secureApp = createApp({
        config: {
          ...baseConfig,
          databaseUrl: baseConfig.testDatabaseUrl,
          staticWebDir: staticDir,
          cookieSecure: true
        },
        db: conn.db,
        pool: conn.pool,
        logger: createLogger(true),
        realtime: noopRealtimePublisher
      });
      const secureRootRes = await secureApp.request('https://teamdesk.test/');
      expect(secureRootRes.status).toBe(200);
      expect(secureRootRes.headers.get('content-security-policy')).toBe(SPA_CONTENT_SECURITY_POLICY_SECURE);
      expect(secureRootRes.headers.get('content-security-policy')).not.toContain(' ws:');

      // 4. Static non-assets file works (robots.txt)
      const robotsRes = await app.request('http://teamdesk.test/robots.txt');
      expect(robotsRes.status).toBe(200);
      expect(robotsRes.headers.get('content-type')).toBe('text/plain; charset=utf-8');

      // 5. Missing versioned assets or explicit asset extensions return 404 JSON (NEVER index.html)
      const missingAssetRes = await app.request('http://teamdesk.test/assets/missing.js');
      expect(missingAssetRes.status).toBe(404);
      expect(missingAssetRes.headers.get('content-type')).toContain('application/problem+json');

      const missingFaviconRes = await app.request('http://teamdesk.test/favicon.ico');
      expect(missingFaviconRes.status).toBe(404);
      expect(missingFaviconRes.headers.get('content-type')).toContain('application/problem+json');

      // 6. API routes & /health retain strict API CSP (`default-src 'none'`) and unknown /api/* returns 404 JSON
      const healthRes = await app.request('http://teamdesk.test/health');
      expect(healthRes.status).toBe(200);
      expect(healthRes.headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'");

      const sessionRes = await app.request('http://teamdesk.test/api/v1/auth/session');
      expect(sessionRes.status).toBe(200);
      expect(sessionRes.headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'");

      const unknownApiRes = await app.request('http://teamdesk.test/api/v1/does-not-exist');
      expect(unknownApiRes.status).toBe(404);
      expect(unknownApiRes.headers.get('content-type')).toContain('application/problem+json');
      expect(unknownApiRes.headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'");

      // 7. Non-GET/HEAD requests to unknown non-API paths return 404 JSON
      const postSpaRes = await app.request('http://teamdesk.test/login', { method: 'POST' });
      expect(postSpaRes.status).toBe(404);
      expect(postSpaRes.headers.get('content-type')).toContain('application/problem+json');
    });

    it('blocks path traversal, encoded slashes, dotfiles, malformed encoding, and escaping symlinks over live HTTP', async () => {
      const app = createApp({
        config: {
          ...baseConfig,
          databaseUrl: baseConfig.testDatabaseUrl,
          staticWebDir: staticDir
        },
        db: conn.db,
        pool: conn.pool,
        logger: createLogger(true),
        realtime: noopRealtimePublisher
      });

      const server = serve({
        fetch: app.fetch,
        port: 0,
        hostname: '127.0.0.1'
      }) as unknown as HttpServer;

      await new Promise<void>((resolve) => {
        if (server.listening) resolve();
        else server.once('listening', () => resolve());
      });

      const port = (server.address() as AddressInfo).port;
      const sendRawGet = (rawPath: string) =>
        new Promise<{ status: number; csp: string | undefined; body: string }>((resolve, reject) => {
          const req = http.request(
            {
              host: '127.0.0.1',
              port,
              method: 'GET',
              path: rawPath
            },
            (res) => {
              const chunks: Buffer[] = [];
              res.on('data', (chunk: Buffer) => chunks.push(chunk));
              res.on('end', () => {
                resolve({
                  status: res.statusCode ?? 0,
                  csp: typeof res.headers['content-security-policy'] === 'string' ? res.headers['content-security-policy'] : undefined,
                  body: Buffer.concat(chunks).toString('utf8')
                });
              });
            }
          );
          req.on('error', reject);
          req.end();
        });

      try {
        const attackPaths = [
          '/%2e%2e/outside-secret.txt',
          '/assets/../../outside-secret.txt',
          '/.%2e/outside-secret.txt',
          '/assets/..%2f..%2foutside-secret.txt',
          '/%5coutside-secret.txt',
          '/%00index.html',
          '/%ZZmalformed',
          '/.env',
          '/assets/.hidden',
          `/${'a'.repeat(300)}`
        ];

        for (const attackPath of attackPaths) {
          const res = await sendRawGet(attackPath);
          expect(res.status, `expected 400 for ${attackPath}`).toBe(400);
          expect(res.csp).toBe("default-src 'none'; frame-ancestors 'none'");
          expect(res.body).not.toContain('TOP_SECRET_OUTSIDE_ROOT');
          expect(res.body).not.toContain('SECRET_SHOULD_NEVER_BE_SERVED');
        }

        if (symlinkCreated) {
          const symRes = await sendRawGet('/escape-link.txt');
          expect(symRes.status).toBe(403);
          expect(symRes.body).not.toContain('TOP_SECRET_OUTSIDE_ROOT');
        }
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  describe('Neon-Safe Transactional Migrations & Idempotent Admin Bootstrap (Real PG16)', () => {
    it('omits PgBouncer-incompatible statement_timeout on Neon/Supabase pooled URLs while keeping query_timeout', () => {
      const neonPooled = buildPoolConfig(
        'postgresql://neondb_owner:secret@ep-demo-1234-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require'
      );
      expect(neonPooled.statement_timeout).toBeUndefined();
      expect(neonPooled.query_timeout).toBe(30_000);
      expect(neonPooled.idleTimeoutMillis).toBe(10_000);
      expect(neonPooled.connectionTimeoutMillis).toBe(15_000);

      const localDirect = buildPoolConfig('postgresql://teamdesk:pass@127.0.0.1:5433/teamdesk_test');
      expect(localDirect.statement_timeout).toBe(30_000);
      expect(localDirect.query_timeout).toBe(30_000);
      expect(localDirect.idleTimeoutMillis).toBe(30_000);
    });

    it('runs concurrent transactional pg_advisory_xact_lock migrations cleanly without lock errors', async () => {
      const results = await Promise.all([
        runMigrations(baseConfig.testDatabaseUrl),
        runMigrations(baseConfig.testDatabaseUrl),
        runMigrations(baseConfig.testDatabaseUrl)
      ]);
      expect(results).toHaveLength(3);
      for (const applied of results) {
        expect(Array.isArray(applied)).toBe(true);
      }
    });

    it('skips bootstrap when users already exist (never modifies existing accounts)', async () => {
      const result = await bootstrapInitialAdmin(conn.db, {
        email: 'new-admin@teamdesk.dev',
        password: 'VeryStrong!Password#2026'
      });
      expect(result).toEqual({ bootstrapped: false, reason: 'users_already_exist' });
    });

    it('bootstraps initial Admin + workspace atomically on empty DB, enforces strong password, and supports immediate login', async () => {
      // Wipe users & workspaces in isolated test DB to simulate a brand-new Neon database
      await conn.pool.query('TRUNCATE TABLE users, workspaces CASCADE');

      // 1. Rejects invalid email and weak/short passwords without creating any row
      await expect(
        bootstrapInitialAdmin(conn.db, {
          email: 'not-an-email',
          password: 'StrongPassword!2026'
        })
      ).rejects.toThrow(/valid email/i);

      await expect(
        bootstrapInitialAdmin(conn.db, {
          email: 'founder@teamdesk.dev',
          password: 'short'
        })
      ).rejects.toThrow(/between 10 and 128/i);

      await expect(
        bootstrapInitialAdmin(conn.db, {
          email: 'founder@teamdesk.dev',
          password: 'Admin@123456'
        })
      ).rejects.toThrow(/too weak/i);

      await expect(
        bootstrapInitialAdmin(conn.db, {
          email: 'founder@teamdesk.dev',
          password: '          '
        })
      ).rejects.toThrow(/10 and 128/i);

      await expect(
        bootstrapInitialAdmin(conn.db, {
          email: 'founder@teamdesk.dev',
          password: 'aaaaaaaaaa'
        })
      ).rejects.toThrow(/too weak/i);

      await expect(
        bootstrapInitialAdmin(conn.db, {
          email: 'founder@teamdesk.dev',
          password: 'abcdefghijkl'
        })
      ).rejects.toThrow(/too weak/i);

      expect((await conn.db.select().from(users)).length).toBe(0);

      // 2. Concurrent cold-start bootstrap race -> exactly 1 succeeds, 1 cleanly skips
      const bootstrapPassword = 'Founder!Strong#Pass2026';
      const [r1, r2] = await Promise.all([
        bootstrapInitialAdmin(conn.db, {
          email: 'Founder@TeamDesk.dev',
          password: bootstrapPassword,
          displayName: 'Thanh Nguyen',
          workspaceName: 'TeamDesk Studio'
        }),
        bootstrapInitialAdmin(conn.db, {
          email: 'Founder@TeamDesk.dev',
          password: bootstrapPassword,
          displayName: 'Thanh Nguyen',
          workspaceName: 'TeamDesk Studio'
        })
      ]);

      const succeeded = [r1, r2].filter((r) => r.bootstrapped);
      const skipped = [r1, r2].filter((r) => !r.bootstrapped);
      expect(succeeded).toHaveLength(1);
      expect(skipped).toHaveLength(1);
      expect(skipped[0]?.reason).toBe('users_already_exist');

      // 3. Verify 3NF starter records persisted cleanly (zero demo accounts)
      const allUsers = await conn.db.select().from(users);
      expect(allUsers).toHaveLength(1);
      expect(allUsers[0]?.email).toBe('founder@teamdesk.dev');
      expect(allUsers[0]?.displayName).toBe('Thanh Nguyen');

      const allWorkspaces = await conn.db.select().from(workspaces);
      expect(allWorkspaces).toHaveLength(1);
      expect(allWorkspaces[0]?.name).toBe('TeamDesk Studio');
      expect(allWorkspaces[0]?.slug).toBe('teamdesk-studio');

      const allMembers = await conn.db
        .select()
        .from(workspaceMembers)
        .where(eq(workspaceMembers.workspaceId, allWorkspaces[0]!.id));
      expect(allMembers).toHaveLength(1);
      expect(allMembers[0]?.role).toBe('admin');

      expect((await conn.db.select().from(spaces)).length).toBe(1);
      expect((await conn.db.select().from(taskDatabases)).length).toBe(1);
      expect((await conn.db.select().from(databaseProperties)).length).toBe(4);
      expect((await conn.db.select().from(databaseViews)).length).toBe(3);
      expect((await conn.db.select().from(databaseItems)).length).toBe(1);
      expect((await conn.db.select().from(pages)).length).toBe(2);

      // 4. Verify bootstrapped Admin can immediately authenticate via POST /api/v1/auth/login
      const app = createApp({
        config: {
          ...baseConfig,
          databaseUrl: baseConfig.testDatabaseUrl,
          staticWebDir: staticDir
        },
        db: conn.db,
        pool: conn.pool,
        logger: createLogger(true),
        realtime: noopRealtimePublisher
      });

      const loginRes = await app.request('http://teamdesk.test/api/v1/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://teamdesk.test'
        },
        body: JSON.stringify({
          email: 'founder@teamdesk.dev',
          password: bootstrapPassword
        })
      });
      expect(loginRes.status).toBe(200);
      const loginJson = (await loginRes.json()) as {
        user: { email: string };
        workspace: { slug: string };
        role: string;
      };
      expect(loginJson.user.email).toBe('founder@teamdesk.dev');
      expect(loginJson.workspace.slug).toBe('teamdesk-studio');
      expect(loginJson.role).toBe('admin');
      expect(loginRes.headers.get('set-cookie')).toContain('teamdesk_token=');
    });
  });
});
