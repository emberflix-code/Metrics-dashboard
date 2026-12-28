-- Marketing logs: possible-mistake tags staff hid ("not a mistake" / dealt
-- with), per change and tag. Applied at boot by lib/db.ts.
CREATE TABLE IF NOT EXISTS meta_activity_flag_hidden (
  account_id TEXT NOT NULL, event_key TEXT NOT NULL, code TEXT NOT NULL,
  hidden_by UUID, hidden_email TEXT NOT NULL DEFAULT '', hidden_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, event_key, code));
