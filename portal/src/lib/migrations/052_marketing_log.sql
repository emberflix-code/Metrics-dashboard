-- Marketing log: every change people make in Meta (ad account activity log), per marketer.
-- Record only: the boot DDL in src/lib/db.ts is what runs.
CREATE TABLE IF NOT EXISTS meta_activity_events (
  account_id TEXT NOT NULL, event_key TEXT NOT NULL, event_time TIMESTAMPTZ NOT NULL,
  event_type TEXT NOT NULL DEFAULT '', translated_event_type TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL DEFAULT '', actor_name TEXT NOT NULL DEFAULT '', application_name TEXT NOT NULL DEFAULT '',
  object_type TEXT NOT NULL DEFAULT '', object_id TEXT NOT NULL DEFAULT '', object_name TEXT NOT NULL DEFAULT '',
  campaign_id TEXT, extra_data JSONB, first_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, event_key));
ALTER TABLE meta_activity_events ADD COLUMN IF NOT EXISTS adset_id TEXT;
ALTER TABLE meta_activity_events ADD COLUMN IF NOT EXISTS campaign_name TEXT;
CREATE INDEX IF NOT EXISTS idx_meta_activity_time ON meta_activity_events (event_time DESC);
CREATE INDEX IF NOT EXISTS idx_meta_activity_account_time ON meta_activity_events (account_id, event_time DESC);
CREATE INDEX IF NOT EXISTS idx_meta_activity_actor_time ON meta_activity_events (actor_id, event_time DESC);
CREATE TABLE IF NOT EXISTS meta_activity_state (
  account_id TEXT PRIMARY KEY, synced_until TIMESTAMPTZ, backfilled_from TIMESTAMPTZ,
  last_run_at TIMESTAMPTZ, last_error TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE TABLE IF NOT EXISTS marketer_meta_actors (
  actor_id TEXT PRIMARY KEY, actor_name TEXT NOT NULL DEFAULT '',
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'person', set_by UUID, set_at TIMESTAMPTZ);
CREATE TABLE IF NOT EXISTS meta_activity_notes (
  account_id TEXT NOT NULL, event_key TEXT NOT NULL, note TEXT NOT NULL,
  author_id UUID, author_email TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, event_key));
CREATE TABLE IF NOT EXISTS meta_activity_client_view (
  account_id TEXT NOT NULL, event_key TEXT NOT NULL, client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  decision TEXT NOT NULL, client_text TEXT NOT NULL DEFAULT '',
  decided_by UUID, decided_email TEXT NOT NULL DEFAULT '', decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, event_key, client_id));
CREATE INDEX IF NOT EXISTS idx_meta_activity_client_view_client ON meta_activity_client_view (client_id, decision);
ALTER TABLE clients ADD COLUMN IF NOT EXISTS show_marketing_changes BOOLEAN NOT NULL DEFAULT false;
