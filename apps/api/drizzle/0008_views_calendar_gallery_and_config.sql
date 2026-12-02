-- TeamDesk Views Calendar/Gallery & Config Migration (0008_views_calendar_gallery_and_config.sql)
-- Forward-only idempotent 3NF migration:
-- 1. Adds `config_json` JSONB column on `database_views` for per-view UI/table/group/calendar/gallery preferences.
-- 2. Replaces `chk_database_views_type` to allow ('table', 'board', 'list', 'timeline', 'calendar', 'gallery').

-- 1. Per-view configuration JSONB column
ALTER TABLE database_views
  ADD COLUMN IF NOT EXISTS config_json JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 2. Expand database_views.type CHECK to allow 'calendar' and 'gallery'
DO $$
DECLARE
  c_record RECORD;
BEGIN
  FOR c_record IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'database_views'::regclass
      AND contype = 'c'
      AND (
        conname = 'chk_database_views_type'
        OR pg_get_constraintdef(oid) LIKE '%table%board%list%'
      )
  LOOP
    EXECUTE format('ALTER TABLE database_views DROP CONSTRAINT IF EXISTS %I', c_record.conname);
  END LOOP;

  ALTER TABLE database_views
    ADD CONSTRAINT chk_database_views_type
    CHECK (type IN ('table', 'board', 'list', 'timeline', 'calendar', 'gallery'));
END $$;
