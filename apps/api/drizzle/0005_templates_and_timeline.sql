-- TeamDesk Templates & Timeline View Migration (0005_templates_and_timeline.sql)
-- Forward-only 3NF migration:
-- 1. Adds start_date on database_items with strict date-order CHECK and partial ESR index for Timeline Gantt view.
-- 2. Expands database_views.type CHECK constraint to support 'timeline'.
-- 3. Adds 3NF `templates` table for reusable workspace Page & Task templates.

-- 1. Timeline start_date on database_items
ALTER TABLE database_items
  ADD COLUMN IF NOT EXISTS start_date TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_database_items_date_order'
  ) THEN
    ALTER TABLE database_items
      ADD CONSTRAINT chk_database_items_date_order
      CHECK (start_date IS NULL OR due_date IS NULL OR start_date <= due_date);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS ix_database_items_db_dates
  ON database_items (database_id, start_date, due_date)
  WHERE deleted_at IS NULL;

-- 2. Expand database_views.type CHECK to allow 'timeline'
DO $$
DECLARE
  c_name TEXT;
BEGIN
  SELECT conname INTO c_name
  FROM pg_constraint
  WHERE conrelid = 'database_views'::regclass
    AND contype = 'c'
    AND conname <> 'chk_database_views_type'
    AND pg_get_constraintdef(oid) LIKE '%table%board%list%';
  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE database_views DROP CONSTRAINT %I', c_name);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'database_views'::regclass
      AND conname = 'chk_database_views_type'
  ) THEN
    ALTER TABLE database_views
      ADD CONSTRAINT chk_database_views_type
      CHECK (type IN ('table', 'board', 'list', 'timeline'));
  END IF;
END $$;

-- 3. 3NF Workspace Templates table (custom reusable Page & Task templates)
CREATE TABLE IF NOT EXISTS templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind VARCHAR(16) NOT NULL CONSTRAINT chk_templates_kind CHECK (kind IN ('page', 'task')),
  category VARCHAR(40) NOT NULL DEFAULT 'general' CONSTRAINT chk_templates_category CHECK (category IN ('engineering', 'product', 'meetings', 'operations', 'general')),
  name VARCHAR(120) NOT NULL,
  description VARCHAR(300) NOT NULL DEFAULT '',
  icon VARCHAR(32) NOT NULL DEFAULT 'file-text',
  default_title VARCHAR(200) NOT NULL DEFAULT 'Untitled',
  markdown TEXT NOT NULL DEFAULT '',
  default_status_key VARCHAR(40),
  default_priority_key VARCHAR(40),
  created_by_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_templates_workspace_kind
  ON templates (workspace_id, kind, category);

CREATE INDEX IF NOT EXISTS ix_templates_created_by_id
  ON templates (created_by_id);
