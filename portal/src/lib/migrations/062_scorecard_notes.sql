-- Migration 062. Coach notes on the weekly scorecard: one note per club per
-- Friday → Thursday week (week_since = the Friday), shown at the top of the
-- owner email under the greeting. Written in the scorecard modal on the coach
-- board; an empty note deletes the row. updated_by = the email of the login
-- that last saved it.
-- Record only — src/lib/db.ts runs the same statement idempotently at boot.

CREATE TABLE IF NOT EXISTS scorecard_notes (
  client_id   UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  week_since  DATE NOT NULL,
  note        TEXT NOT NULL,
  updated_by  TEXT NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (client_id, week_since)
);
