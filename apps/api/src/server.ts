import type { Server as HttpServer } from 'node:http';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { bootstrapInitialAdmin } from './db/bootstrap.js';
import { createDbConnection } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { createLogger } from './lib/logger.js';
import { RealtimeHub } from './modules/realtime/hub.js';

async function main() {
  const config = loadConfig();
  const logger = createLogger(config.isTest);

  if (config.autoMigrate) {
    const migrationUrl = config.directDatabaseUrl || config.databaseUrl;
    const applied = await runMigrations(migrationUrl);
    logger.info({ appliedCount: applied.length, applied }, 'teamdesk_auto_migrations_completed');
  }

  const conn = createDbConnection(config.databaseUrl, { logger, poolMax: config.dbPoolMax });
  let realtime: RealtimeHub | null = null;
  try {
    if (config.bootstrapAdminEmail && config.bootstrapAdminPassword) {
      const bootRes = await bootstrapInitialAdmin(conn.db, {
        email: config.bootstrapAdminEmail,
        password: config.bootstrapAdminPassword,
        displayName: config.bootstrapAdminName,
        workspaceName: config.bootstrapWorkspaceName
      });
      logger.info(
        {
          bootstrapped: bootRes.bootstrapped,
          reason: bootRes.reason,
          workspaceId: bootRes.workspaceId
        },
        'teamdesk_initial_bootstrap_checked'
      );
    }

    const allowedOrigins = config.corsOrigin
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean);
    realtime = new RealtimeHub({ jwtSecret: config.jwtSecret, db: conn.db, logger, allowedOrigins });

    const app = createApp({
      config,
      db: conn.db,
      pool: conn.pool,
      logger,
      realtime
    });

    const server = serve(
      {
        fetch: app.fetch,
        port: config.apiPort,
        hostname: '0.0.0.0'
      },
      (info) => {
        logger.info(
          {
            port: info.port,
            url: `http://127.0.0.1:${info.port}`,
            wsPath: '/ws',
            staticSpaEnabled: Boolean(config.staticWebDir),
            openApiEnabled: config.enableOpenApi ?? true,
            corsOrigin: config.corsOrigin
          },
          'teamdesk_api_started'
        );
      }
    ) as unknown as HttpServer;

    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 66_000;

    realtime.attach(server);

    let isShuttingDown = false;
    const shutdown = async (signal: string) => {
      if (isShuttingDown) return;
      isShuttingDown = true;
      logger.info({ signal }, 'teamdesk_api_shutting_down');
      await realtime?.close();
      const closePromise = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeIdleConnections?.();
      const forceDrainTimer = setTimeout(() => {
        logger.warn({ signal }, 'teamdesk_api_shutdown_drain_timeout_forcing_close');
        server.closeAllConnections?.();
      }, 10_000);
      forceDrainTimer.unref();
      await closePromise;
      clearTimeout(forceDrainTimer);
      await conn.close();
      process.exit(0);
    };

    process.on('SIGINT', () => void shutdown('SIGINT'));
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
  } catch (err) {
    await realtime?.close().catch(() => {});
    await conn.close().catch(() => {});
    throw err;
  }
}

main().catch((err) => {
  const logger = createLogger(false);
  logger.fatal({ err: err instanceof Error ? err.message : String(err), stack: err instanceof Error ? err.stack : undefined }, 'teamdesk_api_fatal_startup_error');
  process.exit(1);
});
