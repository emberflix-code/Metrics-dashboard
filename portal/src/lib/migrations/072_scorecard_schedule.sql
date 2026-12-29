-- Migration 072. Weekly scorecard week and send settings, at two levels:
--   scope 'coach'  — a coach's default for all their clubs (key = coach name, lower case)
--   scope 'client' — one club's override (key = client id); a NULL column
--                    means "use the coach's default" for that setting.
-- week_start: 0 = Sunday … 6 = Saturday (Friday when nothing is set).
-- send_day / send_time: when the email should go out (club's time zone);
-- stored for automatic sending, which isn't built yet.
-- Record only — src/lib/db.ts runs the same statement idempotently at boot.

CREATE TABLE IF NOT EXISTS scorecard_schedule (
  scope       TEXT NOT NULL CHECK (scope IN ('coach', 'client')),
  key         TEXT NOT NULL,
  week_start  SMALLINT CHECK (week_start BETWEEN 0 AND 6),
  send_day    SMALLINT CHECK (send_day BETWEEN 0 AND 6),
  send_time   TEXT CHECK (send_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  updated_by  TEXT NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (scope, key)
);
