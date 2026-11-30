import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Context, MiddlewareHandler } from 'hono';
import { problemResponse } from './errors.js';
import type { AppEnv } from '../types.js';

export const SPA_CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: https:; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self';";

export const SPA_CONTENT_SECURITY_POLICY_SECURE =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: https:; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self' wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self';";

export interface StaticSpaOptions {
  cookieSecure?: boolean;
}

const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=()';
const MAX_PATH_SEGMENT_BYTES = 255;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.map': 'application/json; charset=utf-8'
};

const STATIC_ASSET_EXT_REGEX =
  /\.(js|mjs|cjs|css|map|json|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|txt|xml|webmanifest)$/i;

const RESERVED_API_PREFIXES = ['/api', '/ws', '/health', '/openapi.json', '/mcp'] as const;

function isReservedServerPath(pathname: string): boolean {
  for (const prefix of RESERVED_API_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  return false;
}

function stripOriginAndQuery(rawTarget: string): string {
  const withoutOrigin = rawTarget.replace(/^https?:\/\/[^/?#]+/i, '');
  const qIdx = withoutOrigin.search(/[?#]/);
  const cleaned = qIdx >= 0 ? withoutOrigin.slice(0, qIdx) : withoutOrigin;
  return cleaned || '/';
}

function extractRawUrlPath(c: Context<AppEnv>): string {
  const incomingUrl = (c.env as { incoming?: { url?: string } } | undefined)?.incoming?.url;
  if (typeof incomingUrl === 'string' && incomingUrl.length > 0) {
    return stripOriginAndQuery(incomingUrl);
  }
  const match = c.req.url.match(/^https?:\/\/[^/?#]+([^?#]*)/i);
  if (match && match[1]) {
    return match[1];
  }
  return c.req.path;
}

function hasUnsafeRawPathSequence(rawPath: string): boolean {
  if (rawPath.includes('\0') || rawPath.includes('\\')) return true;
  if (/%00|%2e%2e|%2f|%5c/i.test(rawPath)) return true;
  if (/(^|\/)\.\.(\/|$)/.test(rawPath)) return true;
  return false;
}

function isInsideRoot(realRootDir: string, targetPath: string): boolean {
  return targetPath === realRootDir || targetPath.startsWith(`${realRootDir}${path.sep}`);
}

function computeWeakEtag(stat: fs.Stats): string {
  return `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
}

function matchesIfNoneMatch(headerValue: string | undefined, etag: string): boolean {
  if (!headerValue) return false;
  const trimmed = headerValue.trim();
  if (trimmed === '*') return true;
  const normalizeWeak = (tag: string) => tag.trim().replace(/^W\//, '');
  const target = normalizeWeak(etag);
  for (const part of trimmed.split(',')) {
    if (normalizeWeak(part) === target) {
      return true;
    }
  }
  return false;
}

async function sendFileResponse(
  c: Context<AppEnv>,
  filePath: string,
  options: { isHtml: boolean; isImmutableAsset: boolean; method: string; csp: string }
): Promise<Response> {
  const stat = await fsp.stat(filePath);
  const etag = computeWeakEtag(stat);
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  const cacheControl = options.isHtml
    ? 'no-cache, no-store, must-revalidate'
    : options.isImmutableAsset
      ? 'public, max-age=31536000, immutable'
      : 'public, max-age=300';

  if (matchesIfNoneMatch(c.req.header('if-none-match'), etag)) {
    c.header('Content-Type', contentType);
    c.header('ETag', etag);
    c.header('Permissions-Policy', PERMISSIONS_POLICY);
    c.header('Cache-Control', cacheControl);
    c.header('Content-Security-Policy', options.csp);
    return c.body(null, 304);
  }

  if (options.method === 'HEAD') {
    c.header('Content-Type', contentType);
    c.header('ETag', etag);
    c.header('Permissions-Policy', PERMISSIONS_POLICY);
    c.header('Cache-Control', cacheControl);
    c.header('Content-Security-Policy', options.csp);
    c.header('Content-Length', String(stat.size));
    return c.body(null, 200);
  }

  // Read file BEFORE overwriting response CSP/Cache headers so any I/O error keeps strict API error headers
  const fileBuf = await fsp.readFile(filePath);
  c.header('Content-Type', contentType);
  c.header('ETag', etag);
  c.header('Permissions-Policy', PERMISSIONS_POLICY);
  c.header('Cache-Control', cacheControl);
  c.header('Content-Security-Policy', options.csp);
  c.header('Content-Length', String(fileBuf.byteLength));
  return c.body(new Uint8Array(fileBuf.buffer, fileBuf.byteOffset, fileBuf.byteLength), 200);
}

/**
 * Hardened Same-Origin Static SPA middleware for single-container deployments (e.g. Render Free).
 * - Serves Vite build output alongside /api/v1/* and /ws on one origin (preserving SameSite=Lax cookies & CSRF guard).
 * - Strictly isolates API CSP (`default-src 'none'`) from SPA CSP (`SPA_CONTENT_SECURITY_POLICY`).
 * - Blocks raw/encoded path traversal, dotfiles, overlong segments, and symlinks escaping `staticDir`.
 */
export function createStaticSpaMiddleware(
  staticDir: string,
  options?: StaticSpaOptions
): MiddlewareHandler<AppEnv> {
  if (!fs.existsSync(staticDir)) {
    throw new Error(`STATIC_WEB_DIR does not exist: ${staticDir}`);
  }
  const realRootDir = fs.realpathSync(staticDir);
  const indexPath = path.join(realRootDir, 'index.html');
  if (!fs.existsSync(indexPath) || !fs.statSync(indexPath).isFile()) {
    throw new Error(`STATIC_WEB_DIR is missing index.html: ${indexPath}`);
  }
  const realIndexPath = fs.realpathSync(indexPath);
  if (!isInsideRoot(realRootDir, realIndexPath)) {
    throw new Error('STATIC_WEB_DIR index.html resolves outside root directory.');
  }
  const spaCsp = options?.cookieSecure === true ? SPA_CONTENT_SECURITY_POLICY_SECURE : SPA_CONTENT_SECURITY_POLICY;

  return async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      await next();
      return;
    }

    const reqPath = c.req.path;
    if (isReservedServerPath(reqPath)) {
      await next();
      return;
    }

    const rawPath = extractRawUrlPath(c);
    if (hasUnsafeRawPathSequence(rawPath)) {
      return problemResponse(c, {
        status: 400,
        title: 'Invalid Path',
        detail: 'Request path contains disallowed traversal or control characters.',
        errorCode: 'INVALID_PATH'
      });
    }

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch {
      return problemResponse(c, {
        status: 400,
        title: 'Invalid Path',
        detail: 'Request path contains malformed percent-encoding.',
        errorCode: 'INVALID_PATH'
      });
    }

    if (isReservedServerPath(decodedPath)) {
      await next();
      return;
    }

    const rawSegments = decodedPath.split('/').filter((seg) => seg.length > 0);
    for (const segment of rawSegments) {
      if (
        segment === '.' ||
        segment === '..' ||
        segment.startsWith('.') ||
        segment.includes('\0') ||
        segment.includes('\\') ||
        Buffer.byteLength(segment, 'utf8') > MAX_PATH_SEGMENT_BYTES
      ) {
        return problemResponse(c, {
          status: 400,
          title: 'Invalid Path',
          detail: 'Request path contains disallowed path segment.',
          errorCode: 'INVALID_PATH'
        });
      }
    }

    if (rawSegments.length === 0 || (rawSegments.length === 1 && rawSegments[0] === 'index.html')) {
      return sendFileResponse(c, realIndexPath, {
        isHtml: true,
        isImmutableAsset: false,
        method,
        csp: spaCsp
      });
    }

    const candidatePath = path.resolve(realRootDir, ...rawSegments);
    if (!isInsideRoot(realRootDir, candidatePath)) {
      return problemResponse(c, {
        status: 400,
        title: 'Invalid Path',
        detail: 'Resolved path escapes static root.',
        errorCode: 'INVALID_PATH'
      });
    }

    try {
      const realCandidate = await fsp.realpath(candidatePath);
      if (!isInsideRoot(realRootDir, realCandidate)) {
        return problemResponse(c, {
          status: 403,
          title: 'Forbidden',
          detail: 'Access outside static directory is denied.',
          errorCode: 'FORBIDDEN'
        });
      }
      const stat = await fsp.stat(realCandidate);
      if (stat.isFile()) {
        const isHtml = path.extname(realCandidate).toLowerCase() === '.html';
        const isImmutableAsset = rawSegments[0] === 'assets';
        return sendFileResponse(c, realCandidate, { isHtml, isImmutableAsset, method, csp: spaCsp });
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENAMETOOLONG' || code === 'EINVAL') {
        return problemResponse(c, {
          status: 400,
          title: 'Invalid Path',
          detail: 'Request path is invalid or exceeds filesystem path limits.',
          errorCode: 'INVALID_PATH'
        });
      }
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw err;
      }
    }

    // Never return index.html for missing versioned assets or explicit static file extensions
    if (rawSegments[0] === 'assets' || STATIC_ASSET_EXT_REGEX.test(decodedPath)) {
      return problemResponse(c, {
        status: 404,
        title: 'Asset Not Found',
        detail: `Static asset ${decodedPath} does not exist.`,
        errorCode: 'NOT_FOUND'
      });
    }

    // React Router SPA fallback
    return sendFileResponse(c, realIndexPath, {
      isHtml: true,
      isImmutableAsset: false,
      method,
      csp: spaCsp
    });
  };
}
