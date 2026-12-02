-- TeamDesk Page Appearance & User Favorites Migration (0006_page_appearance_and_favorites.sql)
-- Forward-only 3NF migration:
-- 1. Adds 5 appearance/layout columns on `pages` (cover_image, cover_position, full_width, small_text, font_family) with named CHECK constraints.
-- 2. Adds 3NF `user_favorites` table with workspace+user ordering index.

-- 1. Page appearance & display preference columns on pages
ALTER TABLE pages
  ADD COLUMN IF NOT EXISTS cover_image VARCHAR(500),
  ADD COLUMN IF NOT EXISTS cover_position SMALLINT NOT NULL DEFAULT 50,
  ADD COLUMN IF NOT EXISTS full_width BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS small_text BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS font_family VARCHAR(16) NOT NULL DEFAULT 'sans';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'pages'::regclass
      AND conname = 'chk_pages_cover_position_range'
  ) THEN
    ALTER TABLE pages
      ADD CONSTRAINT chk_pages_cover_position_range
      CHECK (cover_position >= 0 AND cover_position <= 100);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'pages'::regclass
      AND conname = 'chk_pages_font_family'
  ) THEN
    ALTER TABLE pages
      ADD CONSTRAINT chk_pages_font_family
      CHECK (font_family IN ('sans', 'serif', 'mono'));
  END IF;
END $$;

-- 2. 3NF User Favorites table (cross-device starred pages & databases per user/workspace)
CREATE TABLE IF NOT EXISTS user_favorites (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  target_type VARCHAR(16) NOT NULL CONSTRAINT chk_user_favorites_target_type CHECK (target_type IN ('page', 'database')),
  target_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, workspace_id, target_type, target_id)
);

CREATE INDEX IF NOT EXISTS ix_user_favorites_ws_user
  ON user_favorites (workspace_id, user_id, created_at DESC);
