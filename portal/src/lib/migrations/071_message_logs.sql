-- Migration 071. Messaging logs (lib/messageLogs): texts, calls, emails and
-- Instagram/Facebook messages between each club and its leads, copied from GHL.
--   ghl_messages       one row per message, kept 90 days. Text is only kept (first
--                      300 characters) for what people wrote, never for automatic sends.
--   ghl_message_state  per location: how far it is copied, last error
--   ghl_message_done   "no reply needed" marks from the Waiting tab
--   ghl_message_contacts  names and tags of contacts newer than the nightly contact copy
--   ghl_message_run    one row: the run lock and the last finish time
-- Record only — src/lib/db.ts runs the same statements idempotently at boot.
CREATE TABLE IF NOT EXISTS ghl_messages (
  message_id TEXT PRIMARY KEY, location_id TEXT NOT NULL, contact_id TEXT NOT NULL, conversation_id TEXT NOT NULL DEFAULT '', at TIMESTAMPTZ NOT NULL,
  channel TEXT NOT NULL, kind TEXT NOT NULL, user_id TEXT NOT NULL DEFAULT '', app TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '',
  seconds INT, peer TEXT NOT NULL DEFAULT '', preview TEXT NOT NULL DEFAULT '', closing BOOLEAN NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS idx_ghl_messages_at ON ghl_messages (at);
CREATE INDEX IF NOT EXISTS idx_ghl_messages_contact ON ghl_messages (location_id, contact_id, at);
CREATE TABLE IF NOT EXISTS ghl_message_state (
  location_id TEXT PRIMARY KEY, client_id UUID, club TEXT NOT NULL DEFAULT '', since TIMESTAMPTZ, synced_through TIMESTAMPTZ, checked_at TIMESTAMPTZ, error TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS ghl_message_done (
  location_id TEXT NOT NULL, contact_id TEXT NOT NULL, until_at TIMESTAMPTZ NOT NULL, by_email TEXT NOT NULL DEFAULT '', at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (location_id, contact_id));
CREATE TABLE IF NOT EXISTS ghl_message_contacts (
  location_id TEXT NOT NULL, contact_id TEXT NOT NULL, first_name TEXT NOT NULL DEFAULT '', last_name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', tags TEXT[] NOT NULL DEFAULT '{}',
  date_added TIMESTAMPTZ, attribution JSONB, last_attribution JSONB, checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (location_id, contact_id));
CREATE TABLE IF NOT EXISTS ghl_message_run (id INT PRIMARY KEY CHECK (id = 1), started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, running BOOLEAN NOT NULL DEFAULT false);
