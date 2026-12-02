import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { uploads } from '../../db/schema.js';
import { AppError, assertUuid } from '../../lib/errors.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import type { AppDeps, AppEnv } from '../../types.js';

export const MAX_UPLOAD_FILE_BYTES = 5 * 1024 * 1024; // 5 MiB exact binary cap

export type AllowedImageMimeType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

const MIME_TO_EXT: Record<AllowedImageMimeType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp'
};

/**
 * Strictly detects raster image format from raw binary magic bytes ONLY.
 * Never trusts client-supplied Content-Type or filename extension.
 * Rejects SVG, HTML, text, PDF, truncated/unknown payloads by returning null.
 */
export function detectImageMimeType(bytes: Uint8Array): AllowedImageMimeType | null {
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // GIF: GIF87a (47 49 46 38 37 61) or GIF89a (47 49 46 38 39 61)
  if (
    bytes.byteLength >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }
  // WebP: RIFF (52 49 46 46) at 0..3 AND WEBP (57 45 42 50) at 8..11
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

export function sanitizeUploadFilename(rawName: unknown, detectedMime: AllowedImageMimeType): string {
  const fallback = `image.${MIME_TO_EXT[detectedMime]}`;
  if (typeof rawName !== 'string' || !rawName.trim()) {
    return fallback;
  }
  // 1. Strip directory prefixes (both POSIX '/' and Windows '\')
  const normalized = rawName.replace(/\\/g, '/');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  // 2. Strip null bytes, ASCII/C1 control chars, BiDi/zero-width chars, and unsafe header/path chars
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/[<>:"|?*;]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+/, '')
    .trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallback;
  }
  if (cleaned.length <= 255) {
    return cleaned;
  }
  const lastDot = cleaned.lastIndexOf('.');
  if (lastDot > 0 && cleaned.length - lastDot <= 12) {
    const ext = cleaned.slice(lastDot);
    return `${cleaned.slice(0, 255 - ext.length)}${ext}`;
  }
  return cleaned.slice(0, 255);
}

export function createUploadsRouter(deps: AppDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  // POST /api/v1/uploads
  router.post('/uploads', requireAuth(deps), requireRole('admin', 'member'), async (c) => {
    const auth = c.get('auth')!;
    const contentType = (c.req.header('content-type') || '').toLowerCase();
    if (!contentType.includes('multipart/form-data')) {
      throw new AppError({
        status: 400,
        title: 'Invalid Content-Type',
        detail: 'Upload requests must use multipart/form-data.',
        errorCode: 'INVALID_CONTENT_TYPE'
      });
    }

    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      throw new AppError({
        status: 400,
        title: 'Invalid Multipart Body',
        detail: 'Request body must be a valid multipart/form-data payload.',
        errorCode: 'INVALID_MULTIPART'
      });
    }

    const fileEntry = formData.get('file');
    if (!(fileEntry instanceof File)) {
      throw new AppError({
        status: 400,
        title: 'Missing File',
        detail: "Multipart field 'file' is required.",
        errorCode: 'MISSING_FILE'
      });
    }

    if (fileEntry.size === 0) {
      throw new AppError({
        status: 400,
        title: 'Empty File',
        detail: 'Uploaded file cannot be empty.',
        errorCode: 'EMPTY_FILE'
      });
    }

    if (fileEntry.size > MAX_UPLOAD_FILE_BYTES) {
      throw new AppError({
        status: 413,
        title: 'Payload Too Large',
        detail: 'Image file exceeds the 5 MiB maximum size limit.',
        errorCode: 'PAYLOAD_TOO_LARGE'
      });
    }

    const arrayBuf = await fileEntry.arrayBuffer();
    const bytes = new Uint8Array(arrayBuf);
    if (bytes.byteLength === 0) {
      throw new AppError({
        status: 400,
        title: 'Empty File',
        detail: 'Uploaded file cannot be empty.',
        errorCode: 'EMPTY_FILE'
      });
    }
    if (bytes.byteLength > MAX_UPLOAD_FILE_BYTES) {
      throw new AppError({
        status: 413,
        title: 'Payload Too Large',
        detail: 'Image file exceeds the 5 MiB maximum size limit.',
        errorCode: 'PAYLOAD_TOO_LARGE'
      });
    }

    const detectedMime = detectImageMimeType(bytes);
    if (!detectedMime) {
      throw new AppError({
        status: 400,
        title: 'Unsupported File Type',
        detail: 'Only PNG, JPEG, GIF, and WebP images are allowed.',
        errorCode: 'UNSUPPORTED_FILE_TYPE'
      });
    }

    const filename = sanitizeUploadFilename(fileEntry.name, detectedMime);

    const [inserted] = await deps.db
      .insert(uploads)
      .values({
        workspaceId: auth.workspaceId,
        uploadedById: auth.userId,
        filename,
        mimeType: detectedMime,
        sizeBytes: bytes.byteLength,
        data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      })
      .returning({
        id: uploads.id,
        filename: uploads.filename,
        mimeType: uploads.mimeType,
        sizeBytes: uploads.sizeBytes
      });

    return c.json(
      {
        upload: {
          id: inserted!.id,
          url: `/api/v1/uploads/${inserted!.id}`,
          mimeType: inserted!.mimeType,
          sizeBytes: inserted!.sizeBytes,
          filename: inserted!.filename
        }
      },
      201
    );
  });

  // GET /api/v1/uploads/:uploadId
  router.get('/uploads/:uploadId', requireAuth(deps), async (c) => {
    const auth = c.get('auth')!;
    const uploadId = assertUuid(c.req.param('uploadId'), 'uploadId');

    const [row] = await deps.db
      .select({
        mimeType: uploads.mimeType,
        sizeBytes: uploads.sizeBytes,
        data: uploads.data
      })
      .from(uploads)
      .where(and(eq(uploads.id, uploadId), eq(uploads.workspaceId, auth.workspaceId)))
      .limit(1);

    if (!row) {
      throw new AppError({
        status: 404,
        title: 'Upload Not Found',
        detail: 'Image upload does not exist.',
        errorCode: 'UPLOAD_NOT_FOUND'
      });
    }

    c.header('Content-Type', row.mimeType);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Cache-Control', 'private, max-age=86400');
    c.header('Content-Length', String(row.data.byteLength));
    return c.body(new Uint8Array(row.data), 200);
  });

  return router;
}
