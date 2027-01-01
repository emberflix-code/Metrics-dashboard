-- Migration 078. Notifications (lib/notices): clubs with no dashboard, ads that
-- no dashboard shows, and ads still on for a club monday says is off.
--   client_notices     one row per problem; closed_at once it's gone, hidden_at when someone hides it
--   client_notice_run  one row: the run lock, the last finish time and what couldn't be read
-- Record only — src/lib/db.ts runs the same statements idempotently at boot.
CREATE TABLE IF NOT EXISTS client_notices (
  key TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', client_id UUID, href TEXT NOT NULL DEFAULT '', action TEXT NOT NULL DEFAULT '',
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), closed_at TIMESTAMPTZ, hidden_at TIMESTAMPTZ, hidden_by TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS client_notice_run (id INT PRIMARY KEY CHECK (id = 1), started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, running BOOLEAN NOT NULL DEFAULT false, problems TEXT[] NOT NULL DEFAULT '{}');
