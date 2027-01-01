-- Migration 076. Who sees the Revenue page, person by person
-- (src/lib/revenue/access.ts). access is company (everyone's numbers) or own
-- (a coach's own clients); no row = no access. Superadmins always see it.
-- Record only — src/lib/db.ts runs the same statement idempotently at boot.

CREATE TABLE IF NOT EXISTS revenue_access (
  user_id     UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  access      TEXT NOT NULL CHECK (access IN ('company', 'own')),
  updated_by  TEXT NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Shared "Reached out" / "Talked" check-offs on the coach scorecards' call list
-- (src/lib/revenue/calls.ts). id = "<last month on the tracker> <client key>".
CREATE TABLE IF NOT EXISTS revenue_calls (
  id          TEXT PRIMARY KEY,
  client      TEXT NOT NULL,
  reached_at  TIMESTAMPTZ,
  talked_at   TIMESTAMPTZ,
  updated_by  TEXT NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
