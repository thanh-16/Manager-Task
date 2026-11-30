-- TeamDesk Supplementary Performance & FK Coverage Indexes (0001_indexes.sql)
-- Eliminates full-table scan on Agent API key prefix lookups and covers all non-partial FKs.

CREATE INDEX IF NOT EXISTS ix_agent_api_keys_key_prefix ON agent_api_keys (key_prefix);
CREATE INDEX IF NOT EXISTS ix_pages_space_id ON pages (space_id);
CREATE INDEX IF NOT EXISTS ix_pages_created_by_id ON pages (created_by_id);
CREATE INDEX IF NOT EXISTS ix_pages_updated_by_id ON pages (updated_by_id);
CREATE INDEX IF NOT EXISTS ix_task_databases_space_id ON task_databases (space_id);
CREATE INDEX IF NOT EXISTS ix_task_databases_created_by_id ON task_databases (created_by_id);
CREATE INDEX IF NOT EXISTS ix_database_items_database_id ON database_items (database_id);
CREATE INDEX IF NOT EXISTS ix_database_items_assignee_id ON database_items (assignee_id);
