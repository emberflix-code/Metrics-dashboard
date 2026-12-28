-- Agency monday.com API token (one row), set in Admin > Settings. Used
-- read-only by the Fulfillment sheet page (lib/monday.ts). Applied at boot by lib/db.ts.
CREATE TABLE IF NOT EXISTS agency_monday_token (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  token_enc    TEXT,
  account_name TEXT NOT NULL DEFAULT '',
  user_name    TEXT NOT NULL DEFAULT '',
  updated_by   TEXT NOT NULL DEFAULT '',
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Pages kept to superadmins until one of them turns the page on for the team
-- (lib/staffFeatures.ts). No row = off.
CREATE TABLE IF NOT EXISTS staff_features (
  key        TEXT PRIMARY KEY,
  enabled    BOOLEAN NOT NULL DEFAULT false,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
