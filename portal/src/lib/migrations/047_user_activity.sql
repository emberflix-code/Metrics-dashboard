-- Admin "Activity" page: who is signed in, which page they are on right now,
-- and every page they open. Written by POST /api/activity (sent by
-- ActivityTracker in app/providers.tsx for every signed-in tab); read by
-- /admin/activity (users.manage only). Paths only, never query strings, so
-- auto-login tokens never land here. Events older than 30 days are pruned
-- by lib/activity.ts.

-- One row per page opened.
CREATE TABLE IF NOT EXISTS user_activity (
  id            BIGSERIAL PRIMARY KEY,
  user_id       TEXT NOT NULL,
  email         TEXT NOT NULL,
  role          TEXT NOT NULL,
  client_id     TEXT,
  acting_email  TEXT,            -- staff login that opened this client dashboard ("View as client")
  path          TEXT NOT NULL,
  ip            TEXT,
  user_agent    TEXT,
  at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS user_activity_at_idx ON user_activity (at DESC);
CREATE INDEX IF NOT EXISTS user_activity_email_idx ON user_activity (email, at DESC);

-- Latest state per person + device: where they are now and since when.
CREATE TABLE IF NOT EXISTS user_presence (
  presence_key   TEXT PRIMARY KEY, -- user_id|acting_email|ip
  user_id        TEXT NOT NULL,
  email          TEXT NOT NULL,
  role           TEXT NOT NULL,
  client_id      TEXT,
  acting_email   TEXT,
  path           TEXT NOT NULL,
  path_since     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ip             TEXT,
  user_agent     TEXT,
  first_seen     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS user_presence_last_seen_idx ON user_presence (last_seen DESC);
