-- TeamDesk 3NF Schema Migration (0000_init.sql)
-- PostgreSQL 16 — All FKs indexed, ESR composite indexes, ASCII COLLATE "C" fractional positions,
-- Vietnamese/English 'simple' tsvector GIN full-text search, and reserved ydoc bytea for future CRDT.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Users
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name VARCHAR(120) NOT NULL,
  avatar_url TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Workspaces
CREATE TABLE IF NOT EXISTS workspaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(120) NOT NULL,
  slug VARCHAR(80) NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Workspace Members
CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role VARCHAR(16) NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member', 'viewer')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX IF NOT EXISTS ix_workspace_members_user_id ON workspace_members (user_id);

-- 4. Spaces
CREATE TABLE IF NOT EXISTS spaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name VARCHAR(80) NOT NULL,
  slug VARCHAR(80) NOT NULL,
  icon VARCHAR(32) NOT NULL DEFAULT 'folder',
  is_private BOOLEAN NOT NULL DEFAULT FALSE,
  position VARCHAR(128) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uix_spaces_workspace_slug ON spaces (workspace_id, slug);
CREATE INDEX IF NOT EXISTS ix_spaces_workspace_pos ON spaces (workspace_id, position COLLATE "C");

-- 5. Pages
CREATE TABLE IF NOT EXISTS pages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  space_id UUID NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  parent_page_id UUID REFERENCES pages(id) ON DELETE SET NULL,
  title VARCHAR(200) NOT NULL DEFAULT 'Untitled',
  icon VARCHAR(32),
  position VARCHAR(128) NOT NULL,
  content_json JSONB NOT NULL DEFAULT '{"type":"doc","content":[{"type":"paragraph"}]}'::jsonb,
  ydoc BYTEA,
  plain_text TEXT NOT NULL DEFAULT '',
  search_tsv TSVECTOR GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(plain_text, '')), 'B')
  ) STORED,
  is_locked BOOLEAN NOT NULL DEFAULT FALSE,
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version >= 1),
  created_by_id UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by_id UUID REFERENCES users(id) ON DELETE SET NULL,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_pages_space_parent_pos ON pages (space_id, parent_page_id, position COLLATE "C") WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_pages_workspace_deleted ON pages (workspace_id, deleted_at);
CREATE INDEX IF NOT EXISTS ix_pages_parent_page_id ON pages (parent_page_id);
CREATE INDEX IF NOT EXISTS ix_pages_search_tsv ON pages USING GIN (search_tsv);

-- 6. Task Databases
CREATE TABLE IF NOT EXISTS task_databases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  space_id UUID NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  host_page_id UUID REFERENCES pages(id) ON DELETE SET NULL,
  name VARCHAR(120) NOT NULL,
  icon VARCHAR(32) NOT NULL DEFAULT 'kanban',
  description TEXT NOT NULL DEFAULT '',
  position VARCHAR(128) NOT NULL,
  created_by_id UUID REFERENCES users(id) ON DELETE SET NULL,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_task_databases_space_pos ON task_databases (space_id, position COLLATE "C") WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_task_databases_workspace_id ON task_databases (workspace_id);
CREATE INDEX IF NOT EXISTS ix_task_databases_host_page_id ON task_databases (host_page_id);

-- 7. Database Properties
CREATE TABLE IF NOT EXISTS database_properties (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  database_id UUID NOT NULL REFERENCES task_databases(id) ON DELETE CASCADE,
  key VARCHAR(64) NOT NULL,
  name VARCHAR(80) NOT NULL,
  type VARCHAR(24) NOT NULL CHECK (type IN ('status','select','multi_select','person','date','number','checkbox','url','text')),
  config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  position VARCHAR(128) NOT NULL,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uix_database_properties_db_key ON database_properties (database_id, key);
CREATE INDEX IF NOT EXISTS ix_database_properties_db_pos ON database_properties (database_id, position COLLATE "C");

-- 8. Database Views
CREATE TABLE IF NOT EXISTS database_views (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  database_id UUID NOT NULL REFERENCES task_databases(id) ON DELETE CASCADE,
  name VARCHAR(80) NOT NULL,
  type VARCHAR(16) NOT NULL CHECK (type IN ('table','board','list')),
  group_by_property_id UUID REFERENCES database_properties(id) ON DELETE SET NULL,
  filters_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  sorts_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  visible_property_keys JSONB NOT NULL DEFAULT '[]'::jsonb,
  position VARCHAR(128) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_database_views_db_pos ON database_views (database_id, position COLLATE "C");
CREATE INDEX IF NOT EXISTS ix_database_views_group_prop ON database_views (group_by_property_id);

-- 9. Database Items (1-to-1 with pages)
CREATE TABLE IF NOT EXISTS database_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  database_id UUID NOT NULL REFERENCES task_databases(id) ON DELETE CASCADE,
  page_id UUID NOT NULL UNIQUE REFERENCES pages(id) ON DELETE CASCADE,
  status_key VARCHAR(40) NOT NULL DEFAULT 'todo',
  priority_key VARCHAR(40) NOT NULL DEFAULT 'medium',
  assignee_id UUID REFERENCES users(id) ON DELETE SET NULL,
  due_date TIMESTAMPTZ,
  position VARCHAR(128) NOT NULL,
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version >= 1),
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_database_items_db_status_pos ON database_items (database_id, status_key, position COLLATE "C") WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_database_items_assignee_due ON database_items (assignee_id, due_date) WHERE deleted_at IS NULL;

-- 10. Database Item Custom Property Values
CREATE TABLE IF NOT EXISTS database_item_values (
  item_id UUID NOT NULL REFERENCES database_items(id) ON DELETE CASCADE,
  property_id UUID NOT NULL REFERENCES database_properties(id) ON DELETE CASCADE,
  value_text TEXT,
  value_number DOUBLE PRECISION,
  value_bool BOOLEAN,
  value_date TIMESTAMPTZ,
  value_json JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (item_id, property_id)
);
CREATE INDEX IF NOT EXISTS ix_database_item_values_prop_id ON database_item_values (property_id);

-- 11. Comments
CREATE TABLE IF NOT EXISTS comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id UUID NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  parent_comment_id UUID REFERENCES comments(id) ON DELETE CASCADE,
  author_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  body TEXT NOT NULL,
  is_resolved BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_comments_page_created ON comments (page_id, created_at);
CREATE INDEX IF NOT EXISTS ix_comments_parent_id ON comments (parent_comment_id);
CREATE INDEX IF NOT EXISTS ix_comments_author_id ON comments (author_id);

-- 12. Agent API Keys
CREATE TABLE IF NOT EXISTS agent_api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  key_prefix VARCHAR(16) NOT NULL,
  key_hash VARCHAR(64) NOT NULL UNIQUE,
  scopes JSONB NOT NULL,
  created_by_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  last_used_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_agent_api_keys_workspace_id ON agent_api_keys (workspace_id);
CREATE INDEX IF NOT EXISTS ix_agent_api_keys_created_by_id ON agent_api_keys (created_by_id);

-- 13. Agent Idempotency Records
CREATE TABLE IF NOT EXISTS agent_idempotency_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  api_key_id UUID NOT NULL REFERENCES agent_api_keys(id) ON DELETE CASCADE,
  idempotency_key VARCHAR(128) NOT NULL,
  request_hash VARCHAR(64) NOT NULL,
  status_code INTEGER NOT NULL,
  response_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uix_agent_idem_key ON agent_idempotency_records (api_key_id, idempotency_key);

-- Migration tracking table
CREATE TABLE IF NOT EXISTS _schema_migrations (
  filename VARCHAR(255) PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
