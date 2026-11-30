#!/usr/bin/env node
/**
 * One-command local launcher for TeamDesk (honors .env API_PORT/WEB_PORT and auto-builds @teamdesk/shared).
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const isWin = process.platform === 'win32';
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const children = new Set();
const killedPids = new Set();
let shuttingDown = false;

function loadDotEnvDefaults(envPath) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '');
  for (const rawLine of content.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) {
      line = line.slice(7).trim();
    }
    const eqIdx = line.indexOf('=');
    if (eqIdx < 1) continue;

    const key = line.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (Object.prototype.hasOwnProperty.call(process.env, key)) continue;

    let value = line.slice(eqIdx + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    } else if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    process.env[key] = value;
  }
}

function parsePort(raw, fallback) {
  const num = Number(raw);
  return Number.isInteger(num) && num >= 1 && num <= 65535 ? num : fallback;
}

function ensureSharedBuilt() {
  const sharedEntry = path.join(rootDir, 'packages', 'shared', 'dist', 'index.js');
  if (fs.existsSync(sharedEntry)) return;

  console.log('[TeamDesk] packages/shared/dist/index.js not found — building @teamdesk/shared...');
  const cmd = isWin ? 'cmd.exe' : 'npm';
  const cmdArgs = isWin
    ? ['/d', '/c', 'npm.cmd', 'run', 'build', '-w', 'packages/shared']
    : ['run', 'build', '-w', 'packages/shared'];

  const result = spawnSync(cmd, cmdArgs, {
    cwd: rootDir,
    stdio: 'inherit',
    windowsHide: true
  });

  if (result.error) {
    console.error('[TeamDesk] Failed to build @teamdesk/shared:', result.error);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`[TeamDesk] @teamdesk/shared build failed with exit code ${result.status ?? 1}.`);
    process.exit(result.status ?? 1);
  }
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (killedPids.has(child.pid)) return;
  killedPids.add(child.pid);

  try {
    if (isWin) {
      spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' });
    } else {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        child.kill('SIGTERM');
      }
    }
  } catch {
    // Ignore ESRCH / already-exited races during shutdown
  }
}

function cleanupAll() {
  for (const child of children) {
    killProcessTree(child);
  }
}

function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  cleanupAll();
  process.exit(exitCode);
}

function launch(label, args, envOverrides = {}) {
  const cmd = isWin ? 'cmd.exe' : 'npm';
  const cmdArgs = isWin ? ['/d', '/c', 'npm.cmd', ...args] : args;
  const child = spawn(cmd, cmdArgs, {
    cwd: rootDir,
    env: { ...process.env, ...envOverrides },
    stdio: ['ignore', 'inherit', 'inherit'],
    detached: !isWin,
    windowsHide: true
  });
  children.add(child);

  child.on('error', (err) => {
    console.error(`[${label}] failed to start:`, err);
    if (!shuttingDown) {
      shutdown(1);
    }
  });

  child.on('exit', (code, signal) => {
    children.delete(child);
    if (shuttingDown) return;
    if (code && code !== 0) {
      console.error(`[${label}] exited with code ${code}`);
    } else if (signal) {
      console.error(`[${label}] terminated by signal ${signal}`);
    }
    shutdown(code ?? 1);
  });

  return child;
}

loadDotEnvDefaults(path.join(rootDir, '.env'));
ensureSharedBuilt();

const apiPort = parsePort(process.env.API_PORT, 4000);
const webPort = parsePort(process.env.WEB_PORT, 5173);
const proxyTarget = process.env.VITE_PROXY_TARGET || `http://127.0.0.1:${apiPort}`;

console.log(`[TeamDesk] Starting API (http://127.0.0.1:${apiPort}) and Web (http://localhost:${webPort})...`);
launch('api', ['run', 'dev:api'], { API_PORT: String(apiPort) });
launch('web', ['run', 'dev', '-w', 'apps/web', '--', '--port', String(webPort)], {
  WEB_PORT: String(webPort),
  VITE_PROXY_TARGET: proxyTarget
});

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
if (isWin) {
  process.on('SIGBREAK', () => shutdown(0));
} else {
  process.on('SIGHUP', () => shutdown(0));
}
process.on('exit', cleanupAll);
