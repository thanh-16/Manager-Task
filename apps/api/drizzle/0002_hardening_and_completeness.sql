-- TeamDesk Hardening & Completeness Migration (0002_hardening_and_completeness.sql)
-- Forward-only migration: JWT token_version revocation, 3NF private space_members,
-- pg_trgm + unaccent Vietnamese/prefix GIN trigram search, and agent idempotency TTL.

-- 1. Auth JWT revocation version on users
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_token_version_positive'
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT chk_users_token_version_positive CHECK (token_version >= 1);
  END IF;
END $$;

-- 2. Private Teamspace Membership (3NF)
CREATE TABLE IF NOT EXISTS space_members (
  space_id UUID NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (space_id, user_id)
);
CREATE INDEX IF NOT EXISTS ix_space_members_user_id ON space_members (user_id);
CREATE INDEX IF NOT EXISTS ix_space_members_added_by_user_id ON space_members (added_by_user_id);

-- 3. Vietnamese accent-insensitive + prefix/substring trigram search
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

CREATE OR REPLACE FUNCTION public.immutable_unaccent(text)
RETURNS text
LANGUAGE sql
IMMUTABLE PARALLEL SAFE STRICT
AS $$
  SELECT public.unaccent('public.unaccent'::regdictionary, $1);
$$;

CREATE INDEX IF NOT EXISTS ix_pages_title_unaccent_trgm
  ON pages USING GIN (public.immutable_unaccent(title) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS ix_pages_plain_text_unaccent_trgm
  ON pages USING GIN (public.immutable_unaccent(plain_text) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS ix_task_databases_name_unaccent_trgm
  ON task_databases USING GIN (public.immutable_unaccent(name) gin_trgm_ops);

-- 4. Agent idempotency TTL & cleanup index
ALTER TABLE agent_idempotency_records
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days');

CREATE INDEX IF NOT EXISTS ix_agent_idempotency_records_expires_at
  ON agent_idempotency_records (expires_at);
