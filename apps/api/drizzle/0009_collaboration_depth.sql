-- TeamDesk Collaboration Depth Migration (0009_collaboration_depth.sql)
-- Forward-only idempotent 3NF migration:
-- 1. Adds inline text-anchor columns, range CHECKs, and partial index on `comments`.
-- 2. Adds `notifications` table with idempotent dedupe unique index & unread ESR index.
-- 3. Adds `activity_logs` table for page, database item, and comment audit timelines.
-- 4. Adds `page_versions` table for manual/auto/pre_restore page snapshots.

-- 1. Inline comment anchor columns on comments
ALTER TABLE comments
  ADD COLUMN IF NOT EXISTS anchor_id VARCHAR(64),
  ADD COLUMN IF NOT EXISTS anchor_text TEXT,
  ADD COLUMN IF NOT EXISTS anchor_from INTEGER,
  ADD COLUMN IF NOT EXISTS anchor_to INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'comments'::regclass
      AND conname = 'chk_comments_anchor_from_nonneg'
  ) THEN
    ALTER TABLE comments
      ADD CONSTRAINT chk_comments_anchor_from_nonneg
      CHECK (anchor_from IS NULL OR anchor_from >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'comments'::regclass
      AND conname = 'chk_comments_anchor_to_gte_from'
  ) THEN
    ALTER TABLE comments
      ADD CONSTRAINT chk_comments_anchor_to_gte_from
      CHECK (
        (anchor_from IS NULL AND anchor_to IS NULL)
        OR (anchor_from IS NOT NULL AND anchor_to IS NOT NULL AND anchor_to >= anchor_from)
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS ix_comments_page_anchor
  ON comments (page_id, anchor_id)
  WHERE anchor_id IS NOT NULL;

-- 2. Notifications (Inbox)
CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  recipient_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  type VARCHAR(32) NOT NULL CONSTRAINT chk_notifications_type CHECK (type IN ('mention', 'task_assigned', 'comment_reply', 'due_soon')),
  title VARCHAR(300) NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  page_id UUID REFERENCES pages(id) ON DELETE CASCADE,
  database_id UUID REFERENCES task_databases(id) ON DELETE CASCADE,
  item_id UUID REFERENCES database_items(id) ON DELETE CASCADE,
  comment_id UUID REFERENCES comments(id) ON DELETE CASCADE,
  dedupe_key VARCHAR(200),
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uix_notifications_dedupe
  ON notifications (recipient_user_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_notifications_recipient_unread
  ON notifications (workspace_id, recipient_user_id, is_read, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_notifications_recipient_user_id ON notifications (recipient_user_id);
CREATE INDEX IF NOT EXISTS ix_notifications_actor_user_id ON notifications (actor_user_id);
CREATE INDEX IF NOT EXISTS ix_notifications_page_id ON notifications (page_id);
CREATE INDEX IF NOT EXISTS ix_notifications_database_id ON notifications (database_id);
CREATE INDEX IF NOT EXISTS ix_notifications_item_id ON notifications (item_id);
CREATE INDEX IF NOT EXISTS ix_notifications_comment_id ON notifications (comment_id);

-- 3. Activity Logs (Page, Database Item, Comment timeline)
CREATE TABLE IF NOT EXISTS activity_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  entity_type VARCHAR(24) NOT NULL CONSTRAINT chk_activity_logs_entity_type CHECK (entity_type IN ('page', 'database_item', 'comment')),
  page_id UUID REFERENCES pages(id) ON DELETE CASCADE,
  database_id UUID REFERENCES task_databases(id) ON DELETE CASCADE,
  item_id UUID REFERENCES database_items(id) ON DELETE CASCADE,
  action VARCHAR(48) NOT NULL,
  summary TEXT NOT NULL,
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_activity_logs_page_created
  ON activity_logs (page_id, created_at DESC)
  WHERE page_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_activity_logs_item_created
  ON activity_logs (item_id, created_at DESC)
  WHERE item_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_activity_logs_workspace_created
  ON activity_logs (workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_activity_logs_actor_user_id ON activity_logs (actor_user_id);
CREATE INDEX IF NOT EXISTS ix_activity_logs_database_id ON activity_logs (database_id);

-- 4. Page Versions (Snapshot History & Restore)
CREATE TABLE IF NOT EXISTS page_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  page_id UUID NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CONSTRAINT chk_page_versions_num_positive CHECK (version_number > 0),
  title VARCHAR(200) NOT NULL,
  content_json JSONB NOT NULL,
  content_markdown TEXT NOT NULL DEFAULT '',
  snapshot_reason VARCHAR(24) NOT NULL DEFAULT 'auto' CONSTRAINT chk_page_versions_reason CHECK (snapshot_reason IN ('manual', 'auto', 'pre_restore')),
  created_by_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uix_page_versions_page_num
  ON page_versions (page_id, version_number);

CREATE INDEX IF NOT EXISTS ix_page_versions_page_created
  ON page_versions (page_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_page_versions_workspace_id ON page_versions (workspace_id);
CREATE INDEX IF NOT EXISTS ix_page_versions_created_by_id ON page_versions (created_by_id);
