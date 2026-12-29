-- Migration 070. Tech logs (lib/techLogs): what changed in each club's GHL
-- sub-account, found by comparing its settings with the last check.
--   ghl_config_items   latest snapshot of every workflow, calendar, user…
--   ghl_config_events  the history (never edited, never deleted)
--   ghl_config_state   per location: which areas have a first snapshot, errors
--   ghl_config_alerts  QA problems: failed setup checks, risky changes, broken connections, leads not arriving
--   ghl_config_alert_log / _left / _qa  who did what on a problem; people who left; owner and email settings
--   ghl_config_people  GHL user id -> name, across every club
--   ghl_config_run     one row: the run lock and the last finish time
-- Record only — src/lib/db.ts runs the same statements idempotently at boot.
CREATE TABLE IF NOT EXISTS ghl_config_items (
  location_id TEXT NOT NULL, kind TEXT NOT NULL, item_id TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', data JSONB NOT NULL DEFAULT '{}',
  source_updated_at TIMESTAMPTZ, first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  misses INT NOT NULL DEFAULT 0, missing_at TIMESTAMPTZ,
  PRIMARY KEY (location_id, kind, item_id));
CREATE TABLE IF NOT EXISTS ghl_config_events (
  id BIGSERIAL PRIMARY KEY, location_id TEXT NOT NULL, client_id UUID, club TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL, item_id TEXT NOT NULL DEFAULT '',
  item_name TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, changes JSONB NOT NULL DEFAULT '[]', at TIMESTAMPTZ NOT NULL, exact BOOLEAN NOT NULL DEFAULT false,
  after_check TIMESTAMPTZ, by_id TEXT NOT NULL DEFAULT '', by_name TEXT NOT NULL DEFAULT '', saves INT, source TEXT NOT NULL DEFAULT 'check', note TEXT NOT NULL DEFAULT '',
  import_key TEXT, detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE INDEX IF NOT EXISTS idx_ghl_config_events_at ON ghl_config_events (at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_ghl_config_events_item ON ghl_config_events (location_id, kind, item_id, at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ghl_config_events_import ON ghl_config_events (import_key) WHERE import_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS ghl_config_state (
  location_id TEXT PRIMARY KEY, client_id UUID, club TEXT NOT NULL DEFAULT '', kinds JSONB NOT NULL DEFAULT '{}', errors JSONB NOT NULL DEFAULT '{}',
  checked_at TIMESTAMPTZ);
CREATE TABLE IF NOT EXISTS ghl_config_alerts (
  id BIGSERIAL PRIMARY KEY, location_id TEXT NOT NULL, client_id UUID, club TEXT NOT NULL DEFAULT '', check_key TEXT NOT NULL, item_key TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'high', title TEXT NOT NULL, message TEXT NOT NULL, since_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'open', status_at TIMESTAMPTZ, owner_id UUID, note TEXT NOT NULL DEFAULT '', by_email TEXT NOT NULL DEFAULT '',
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), closed_at TIMESTAMPTZ);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ghl_config_alerts_open ON ghl_config_alerts (location_id, item_key) WHERE closed_at IS NULL;
CREATE TABLE IF NOT EXISTS ghl_config_alert_log (id BIGSERIAL PRIMARY KEY, alert_id BIGINT NOT NULL REFERENCES ghl_config_alerts(id) ON DELETE CASCADE, at TIMESTAMPTZ NOT NULL DEFAULT NOW(), by_email TEXT NOT NULL DEFAULT '', what TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_ghl_config_alert_log ON ghl_config_alert_log (alert_id, at);
CREATE TABLE IF NOT EXISTS ghl_config_left (email TEXT PRIMARY KEY, by_email TEXT NOT NULL DEFAULT '', at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE TABLE IF NOT EXISTS ghl_config_qa (id INT PRIMARY KEY CHECK (id = 1), owner_id UUID, remind BOOLEAN NOT NULL DEFAULT false, remind_days INT NOT NULL DEFAULT 3, weekly BOOLEAN NOT NULL DEFAULT false, cc_emails TEXT[] NOT NULL DEFAULT '{}', last_remind_et TEXT, last_week_et TEXT, last_result TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS ghl_config_people (id TEXT PRIMARY KEY, name TEXT NOT NULL, seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE TABLE IF NOT EXISTS ghl_config_run (id INT PRIMARY KEY CHECK (id = 1), started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, running BOOLEAN NOT NULL DEFAULT false);
