import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig, type AppConfig } from '../src/config.js';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { users, workspaceMembers, workspaces } from '../src/db/schema.js';
import { seedDatabase } from '../src/db/seed.js';
import { createLogger } from '../src/lib/logger.js';
import { hashPassword } from '../src/lib/password.js';
import { RealtimeHub } from '../src/modules/realtime/hub.js';
import { MAX_UPLOAD_FILE_BYTES, sanitizeUploadFilename } from '../src/modules/uploads/routes.js';

const PNG_HEADER = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const JPEG_HEADER = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const GIF87A_HEADER = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x37, 0x61, 0x01, 0x00, 0x01, 0x00, 0x00, 0x3b]);
const GIF89A_HEADER = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x00, 0x3b]);
const WEBP_HEADER = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);

function makeSizedPng(totalBytes: number): Uint8Array {
  const buf = new Uint8Array(totalBytes);
  buf.set(PNG_HEADER, 0);
  return buf;
}

describe('Image Uploads API Suite (0007_uploads.sql, Real PG16)', () => {
  let config: AppConfig;
  let conn: DbConnection;
  let realtime: RealtimeHub;
  let server: HttpServer;
  let baseUrl: string;
  let adminToken: string;
  let adminCookie: string;
  let memberToken: string;
  let viewerToken: string;
  let tenantBToken: string;

  async function apiJson(reqPath: string, init?: RequestInit & { token?: string; cookie?: string }) {
    const headers = new Headers(init?.headers);
    if (init?.token) headers.set('Authorization', `Bearer ${init.token}`);
    if (init?.cookie) headers.set('Cookie', init.cookie);
    if (init?.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const res = await fetch(`${baseUrl}${reqPath}`, { ...init, headers });
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, text, json };
  }

  async function uploadRaw(
    bytes: Uint8Array,
    filename: string,
    clientMime: string,
    opts?: { token?: string; cookie?: string; origin?: string }
  ) {
    const form = new FormData();
    form.append('file', new File([Buffer.from(bytes)], filename, { type: clientMime }));
    const headers = new Headers();
    if (opts?.token) headers.set('Authorization', `Bearer ${opts.token}`);
    if (opts?.cookie) headers.set('Cookie', opts.cookie);
    if (opts?.origin) headers.set('Origin', opts.origin);
    const res = await fetch(`${baseUrl}/api/v1/uploads`, {
      method: 'POST',
      headers,
      body: form
    });
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, text, json };
  }

  beforeAll(async () => {
    process.env.VITEST = 'true';
    config = loadConfig();
    await runMigrations(config.testDatabaseUrl);
    conn = createDbConnection(config.testDatabaseUrl);

    await conn.pool.query(
      'TRUNCATE TABLE uploads, user_favorites, templates, agent_idempotency_records, agent_api_keys, comments, database_item_values, database_items, database_views, database_properties, task_databases, pages, space_members, spaces, workspace_members, workspaces, users CASCADE;'
    );
    await seedDatabase(conn.db);

    const logger = createLogger(true);
    realtime = new RealtimeHub({
      jwtSecret: config.jwtSecret,
      db: conn.db,
      logger,
      allowedOrigins: ['http://localhost:5173']
    });

    const app = createApp({
      config: { ...config, databaseUrl: config.testDatabaseUrl },
      db: conn.db,
      pool: conn.pool,
      logger,
      realtime
    });

    await new Promise<void>((resolve) => {
      server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve()) as unknown as HttpServer;
      realtime.attach(server);
    });

    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const loginAdmin = await apiJson('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
    });
    expect(loginAdmin.status).toBe(200);
    adminToken = loginAdmin.json?.token as string;
    adminCookie = (loginAdmin.headers.get('set-cookie') || '').split(';')[0] || '';

    const loginMember = await apiJson('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'member@teamdesk.local', password: 'Member@123456' })
    });
    expect(loginMember.status).toBe(200);
    memberToken = loginMember.json?.token as string;

    const loginViewer = await apiJson('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'viewer@teamdesk.local', password: 'Viewer@123456' })
    });
    expect(loginViewer.status).toBe(200);
    viewerToken = loginViewer.json?.token as string;

    // Create isolated Tenant B workspace + admin for cross-workspace isolation tests
    const [wsB] = await conn.db.insert(workspaces).values({ name: 'Tenant B Uploads', slug: 'tenant-b-uploads' }).returning();
    const [userB] = await conn.db
      .insert(users)
      .values({
        email: 'tenant-b-uploads@teamdesk.local',
        passwordHash: await hashPassword('TenantB@123456'),
        displayName: 'Tenant B Admin'
      })
      .returning();
    await conn.db.insert(workspaceMembers).values({
      workspaceId: wsB!.id,
      userId: userB!.id,
      role: 'admin',
      isActive: true
    });

    const loginTenantB = await apiJson('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: 'tenant-b-uploads@teamdesk.local',
        password: 'TenantB@123456',
        workspaceSlug: 'tenant-b-uploads'
      })
    });
    expect(loginTenantB.status).toBe(200);
    tenantBToken = loginTenantB.json?.token as string;
  });

  afterAll(async () => {
    await realtime?.close();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    await conn?.close();
  });

  it('1. verifies 0007_uploads.sql migration idempotency, schema columns, indexes, and CHECK constraints', async () => {
    const rerun = await runMigrations(config.testDatabaseUrl);
    expect(rerun).toEqual([]);

    const colsRes = await conn.pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'uploads' ORDER BY ordinal_position`
    );
    expect(colsRes.rows.map((r) => r.column_name)).toEqual([
      'id',
      'workspace_id',
      'uploaded_by_id',
      'filename',
      'mime_type',
      'size_bytes',
      'data',
      'created_at'
    ]);

    const idxRes = await conn.pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'uploads'`
    );
    const idxNames = idxRes.rows.map((r) => r.indexname);
    expect(idxNames).toContain('ix_uploads_workspace_id');
    expect(idxNames).toContain('ix_uploads_uploaded_by_id');

    const chkRes = await conn.pool.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint WHERE conrelid = 'uploads'::regclass AND contype = 'c'`
    );
    const chkNames = chkRes.rows.map((r) => r.conname);
    expect(chkNames).toContain('chk_uploads_mime_type');
    expect(chkNames).toContain('chk_uploads_size_bytes');
  });

  it('2. uploads PNG/JPEG/GIF87a/GIF89a/WebP and round-trips exact raw binary bytes with security headers', async () => {
    const cases: Array<{ name: string; bytes: Uint8Array; expectedMime: string; token: string }> = [
      { name: 'shot.png', bytes: PNG_HEADER, expectedMime: 'image/png', token: adminToken },
      { name: 'photo.jpg', bytes: JPEG_HEADER, expectedMime: 'image/jpeg', token: memberToken },
      { name: 'anim87.gif', bytes: GIF87A_HEADER, expectedMime: 'image/gif', token: adminToken },
      { name: 'anim89.gif', bytes: GIF89A_HEADER, expectedMime: 'image/gif', token: memberToken },
      { name: 'hero.webp', bytes: WEBP_HEADER, expectedMime: 'image/webp', token: adminToken }
    ];

    for (const tc of cases) {
      const uploaded = await uploadRaw(tc.bytes, tc.name, tc.expectedMime, { token: tc.token });
      expect(uploaded.status).toBe(201);
      const upload = uploaded.json?.upload as Record<string, unknown>;
      expect(upload.id).toMatch(/^[0-9a-f-]{36}$/i);
      expect(upload.url).toBe(`/api/v1/uploads/${upload.id}`);
      expect(upload.mimeType).toBe(tc.expectedMime);
      expect(upload.sizeBytes).toBe(tc.bytes.byteLength);
      expect(upload.filename).toBe(tc.name);

      // Fetch via Bearer token (viewer allowed to read workspace images)
      const fetchedViewer = await fetch(`${baseUrl}${upload.url}`, {
        headers: { Authorization: `Bearer ${viewerToken}` }
      });
      expect(fetchedViewer.status).toBe(200);
      expect(fetchedViewer.headers.get('content-type')).toBe(tc.expectedMime);
      expect(fetchedViewer.headers.get('x-content-type-options')).toBe('nosniff');
      expect(fetchedViewer.headers.get('cache-control')).toBe('private, max-age=86400');
      expect(fetchedViewer.headers.get('content-length')).toBe(String(tc.bytes.byteLength));
      expect(fetchedViewer.headers.get('content-security-policy')).toContain("default-src 'none'");
      const rawBuf = Buffer.from(await fetchedViewer.arrayBuffer());
      expect(Buffer.compare(rawBuf, Buffer.from(tc.bytes))).toBe(0);

      // Fetch via HttpOnly cookie (browser <img src="/api/v1/uploads/..."> path)
      const fetchedCookie = await fetch(`${baseUrl}${upload.url}`, {
        headers: { Cookie: adminCookie }
      });
      expect(fetchedCookie.status).toBe(200);
      expect(Buffer.compare(Buffer.from(await fetchedCookie.arrayBuffer()), Buffer.from(tc.bytes))).toBe(0);
    }
  });

  it('3. ignores spoofed client MIME types and sanitizes dangerous/oversized filenames', async () => {
    const spoofed = await uploadRaw(PNG_HEADER, '../../evil\r\n<script>;alert.svg', 'text/html', { token: adminToken });
    expect(spoofed.status).toBe(201);
    const upload = spoofed.json?.upload as Record<string, unknown>;
    expect(upload.mimeType).toBe('image/png');
    expect(String(upload.filename)).not.toMatch(/[/\\<>;"\r\n]/);
    expect(String(upload.filename).length).toBeLessThanOrEqual(255);

    const fetched = await fetch(`${baseUrl}${upload.url}`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get('content-type')).toBe('image/png');
    expect(fetched.headers.get('x-content-type-options')).toBe('nosniff');

    const longName = `${'a'.repeat(300)}.png`;
    const uploadedLong = await uploadRaw(PNG_HEADER, longName, 'image/png', { token: adminToken });
    expect(uploadedLong.status).toBe(201);
    const longUpload = uploadedLong.json?.upload as Record<string, unknown>;
    expect(String(longUpload.filename).length).toBeLessThanOrEqual(255);
    expect(String(longUpload.filename).endsWith('.png')).toBe(true);

    // Leading dots interspersed with whitespace must be stripped cleanly
    expect(sanitizeUploadFilename('..   foo', 'image/png')).toBe('foo');
    expect(sanitizeUploadFilename('.   .', 'image/png')).toBe('image.png');
    const uploadedDotSpaces = await uploadRaw(PNG_HEADER, '..   foo', 'image/png', { token: adminToken });
    expect(uploadedDotSpaces.status).toBe(201);
    expect((uploadedDotSpaces.json?.upload as Record<string, unknown>)?.filename).toBe('foo');

    const uploadedOnlyDotsSpaces = await uploadRaw(PNG_HEADER, '.   .', 'image/png', { token: adminToken });
    expect(uploadedOnlyDotsSpaces.status).toBe(201);
    expect((uploadedOnlyDotsSpaces.json?.upload as Record<string, unknown>)?.filename).toBe('image.png');
  });

  it('4. strictly rejects SVG, HTML, spoofed extensions, truncated/non-WebP RIFF, empty, missing, and non-multipart payloads', async () => {
    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const resSvg = await uploadRaw(svgBytes, 'xss.svg', 'image/svg+xml', { token: adminToken });
    expect(resSvg.status).toBe(400);
    expect(resSvg.json?.errorCode).toBe('UNSUPPORTED_FILE_TYPE');

    const resDisguisedSvg = await uploadRaw(svgBytes, 'evil.png', 'image/png', { token: adminToken });
    expect(resDisguisedSvg.status).toBe(400);
    expect(resDisguisedSvg.json?.errorCode).toBe('UNSUPPORTED_FILE_TYPE');

    const htmlBytes = new TextEncoder().encode('<!DOCTYPE html><html><script>alert(1)</script></html>');
    const resHtml = await uploadRaw(htmlBytes, 'page.html', 'text/html', { token: adminToken });
    expect(resHtml.status).toBe(400);
    expect(resHtml.json?.errorCode).toBe('UNSUPPORTED_FILE_TYPE');

    const aviRiff = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x41, 0x56, 0x49, 0x20]);
    const resAvi = await uploadRaw(aviRiff, 'clip.webp', 'image/webp', { token: adminToken });
    expect(resAvi.status).toBe(400);
    expect(resAvi.json?.errorCode).toBe('UNSUPPORTED_FILE_TYPE');

    const resTruncated = await uploadRaw(Uint8Array.from([0x89, 0x50]), 'short.png', 'image/png', { token: adminToken });
    expect(resTruncated.status).toBe(400);
    expect(resTruncated.json?.errorCode).toBe('UNSUPPORTED_FILE_TYPE');

    const resEmpty = await uploadRaw(new Uint8Array(0), 'empty.png', 'image/png', { token: adminToken });
    expect(resEmpty.status).toBe(400);
    expect(resEmpty.json?.errorCode).toBe('EMPTY_FILE');

    // Missing 'file' field (or plain string field)
    const emptyForm = new FormData();
    emptyForm.append('file', 'not-a-file');
    const resMissing = await apiJson('/api/v1/uploads', { method: 'POST', token: adminToken, body: emptyForm });
    expect(resMissing.status).toBe(400);
    expect(resMissing.json?.errorCode).toBe('MISSING_FILE');

    // Non-multipart Content-Type
    const resJson = await apiJson('/api/v1/uploads', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ file: 'abc' })
    });
    expect(resJson.status).toBe(400);
    expect(resJson.json?.errorCode).toBe('INVALID_CONTENT_TYPE');

    // Malformed multipart payload
    const resMalformed = await apiJson('/api/v1/uploads', {
      method: 'POST',
      token: adminToken,
      headers: { 'Content-Type': 'multipart/form-data; boundary=broken-boundary' },
      body: 'not-valid-multipart-bytes'
    });
    expect(resMalformed.status).toBe(400);
    expect(resMalformed.json?.errorCode).toBe('INVALID_MULTIPART');
  });

  it('5. allows 3 MiB and exact 5 MiB uploads, rejects 5 MiB+1 and >5 MiB+64 KiB with 413, and preserves global 2 MiB limit elsewhere', async () => {
    // 3 MiB upload succeeds (proves global 2 MiB limit does NOT block POST /api/v1/uploads)
    const threeMib = makeSizedPng(3 * 1024 * 1024);
    const res3 = await uploadRaw(threeMib, 'three.png', 'image/png', { token: adminToken });
    expect(res3.status).toBe(201);
    expect((res3.json?.upload as Record<string, unknown>)?.sizeBytes).toBe(3 * 1024 * 1024);

    // Exact 5 MiB upload succeeds
    const exactFive = makeSizedPng(MAX_UPLOAD_FILE_BYTES);
    const resExact = await uploadRaw(exactFive, 'five.png', 'image/png', { token: adminToken });
    expect(resExact.status).toBe(201);
    expect((resExact.json?.upload as Record<string, unknown>)?.sizeBytes).toBe(MAX_UPLOAD_FILE_BYTES);

    // 5 MiB + 1 byte (fits inside +64 KiB multipart headroom, caught by exact binary check in handler)
    const fivePlusOne = makeSizedPng(MAX_UPLOAD_FILE_BYTES + 1);
    const resPlusOne = await uploadRaw(fivePlusOne, 'five-plus-one.png', 'image/png', { token: adminToken });
    expect(resPlusOne.status).toBe(413);
    expect(resPlusOne.json?.errorCode).toBe('PAYLOAD_TOO_LARGE');

    // 5 MiB + 128 KiB (caught early by uploadBodyLimit middleware with RFC 7807 traceId)
    const overHeadroom = makeSizedPng(MAX_UPLOAD_FILE_BYTES + 128 * 1024);
    const resOver = await uploadRaw(overHeadroom, 'huge.png', 'image/png', { token: adminToken });
    expect(resOver.status).toBe(413);
    expect(resOver.json?.errorCode).toBe('PAYLOAD_TOO_LARGE');
    expect(typeof resOver.json?.traceId).toBe('string');

    // Global 2 MiB body limit remains strictly enforced on every other endpoint
    const hugeJson = JSON.stringify({ displayName: 'x'.repeat(2 * 1024 * 1024 + 512) });
    const resOther = await apiJson('/api/v1/auth/me', {
      method: 'PATCH',
      token: adminToken,
      body: hugeJson
    });
    expect(resOther.status).toBe(413);
    expect(resOther.json?.errorCode).toBe('PAYLOAD_TOO_LARGE');
  });

  it('6. enforces auth, RBAC, CSRF origin guard, UUID validation, and strict cross-workspace isolation', async () => {
    // Unauthenticated POST & GET -> 401
    const unauthPost = await uploadRaw(PNG_HEADER, 'unauth.png', 'image/png');
    expect(unauthPost.status).toBe(401);

    const created = await uploadRaw(PNG_HEADER, 'scoped.png', 'image/png', { token: adminToken });
    expect(created.status).toBe(201);
    const uploadId = (created.json?.upload as Record<string, unknown>).id as string;

    const unauthGet = await fetch(`${baseUrl}/api/v1/uploads/${uploadId}`);
    expect(unauthGet.status).toBe(401);

    // Viewer cannot upload (403), can view (200)
    const viewerPost = await uploadRaw(PNG_HEADER, 'viewer.png', 'image/png', { token: viewerToken });
    expect(viewerPost.status).toBe(403);
    const viewerGet = await fetch(`${baseUrl}/api/v1/uploads/${uploadId}`, {
      headers: { Authorization: `Bearer ${viewerToken}` }
    });
    expect(viewerGet.status).toBe(200);

    // CSRF guard blocks foreign Origin on cookie-authenticated POST, allows trusted origin
    const evilOrigin = await uploadRaw(PNG_HEADER, 'csrf.png', 'image/png', {
      cookie: adminCookie,
      origin: 'https://evil.example'
    });
    expect(evilOrigin.status).toBe(403);
    expect(evilOrigin.json?.errorCode).toBe('CSRF_FORBIDDEN');

    const trustedOrigin = await uploadRaw(PNG_HEADER, 'ok-cookie.png', 'image/png', {
      cookie: adminCookie,
      origin: 'http://localhost:5173'
    });
    expect(trustedOrigin.status).toBe(201);

    // Invalid UUID -> 400; Non-existent UUID -> 404
    const badUuid = await apiJson('/api/v1/uploads/not-a-uuid', { token: adminToken });
    expect(badUuid.status).toBe(400);
    expect(badUuid.json?.errorCode).toBe('INVALID_UUID');

    const missingUuid = await apiJson('/api/v1/uploads/00000000-0000-0000-0000-000000000000', { token: adminToken });
    expect(missingUuid.status).toBe(404);
    expect(missingUuid.json?.errorCode).toBe('UPLOAD_NOT_FOUND');

    // Cross-workspace isolation: Tenant B receives 404
    const crossTenant = await apiJson(`/api/v1/uploads/${uploadId}`, { token: tenantBToken });
    expect(crossTenant.status).toBe(404);
    expect(crossTenant.json?.errorCode).toBe('UPLOAD_NOT_FOUND');
  });

  it('7. documents both upload endpoints in OpenAPI 3.1 spec', async () => {
    const spec = await apiJson('/openapi.json');
    expect(spec.status).toBe(200);
    const paths = spec.json?.paths as Record<string, Record<string, unknown>>;
    expect(paths['/api/v1/uploads']?.post).toBeDefined();
    expect(paths['/api/v1/uploads/{uploadId}']?.get).toBeDefined();
  });
});
