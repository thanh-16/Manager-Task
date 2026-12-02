-- TeamDesk Image Uploads Migration (0007_uploads.sql)
-- Forward-only 3NF migration:
-- Adds workspace-scoped `uploads` BYTEA table for PNG/JPEG/GIF/WebP images (max 5 MiB).

CREATE TABLE IF NOT EXISTS uploads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  uploaded_by_id UUID REFERENCES users(id) ON DELETE SET NULL,
  filename VARCHAR(255) NOT NULL,
  mime_type VARCHAR(64) NOT NULL CONSTRAINT chk_uploads_mime_type CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp')),
  size_bytes INTEGER NOT NULL CONSTRAINT chk_uploads_size_bytes CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  data BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_uploads_workspace_id
  ON uploads (workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_uploads_uploaded_by_id
  ON uploads (uploaded_by_id);
