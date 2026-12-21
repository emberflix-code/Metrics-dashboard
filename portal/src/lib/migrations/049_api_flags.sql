-- Requests the app itself never makes (a staff login calling client-only Meta
-- data addresses, addresses that don't exist, API calls the login has no
-- permission for). One row per request, retries included, with what the
-- browser was shown. Read by the admin Activity page (lib/apiFlags.ts).
-- 30-day retention.
CREATE TABLE IF NOT EXISTS api_flags (
  id          BIGSERIAL PRIMARY KEY,
  at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  user_id     TEXT NOT NULL,
  email       TEXT NOT NULL,
  role        TEXT NOT NULL DEFAULT '',
  method      TEXT NOT NULL DEFAULT 'GET',
  path        TEXT NOT NULL,
  account_id  TEXT,
  reason      TEXT NOT NULL,
  shown_status INT NOT NULL,
  shown_message TEXT NOT NULL DEFAULT '',
  on_page     TEXT,
  ip          TEXT,
  user_agent  TEXT,
  source      TEXT NOT NULL DEFAULT 'live'
);
CREATE INDEX IF NOT EXISTS api_flags_at_idx ON api_flags (at DESC);
CREATE INDEX IF NOT EXISTS api_flags_email_idx ON api_flags (email, at DESC);
