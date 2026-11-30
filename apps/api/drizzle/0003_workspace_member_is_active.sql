-- TeamDesk Per-Workspace Member Active Status (0003_workspace_member_is_active.sql)
-- Separates per-workspace membership suspension (workspace_members.is_active)
-- from global account active status (users.is_active) in 3NF.

ALTER TABLE workspace_members
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

CREATE INDEX IF NOT EXISTS ix_workspace_members_ws_active
  ON workspace_members (workspace_id, is_active);
