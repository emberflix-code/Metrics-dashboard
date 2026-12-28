-- Coach board "Reactivations & Reviews" section: the marketing sheet's
-- "Google Reviews & Reactivations" group, one row per club. Many of these
-- clubs are also ads clients (client_id set, they keep their own group on
-- the board); the rest are clients with no dashboard (client_id NULL).
-- Filled by the marketing-sheet sync (sheet wins: the whole list is replaced).
-- Record only — src/lib/db.ts runs the same statement idempotently at boot.

CREATE TABLE IF NOT EXISTS reactivation_clubs (
  name                 TEXT PRIMARY KEY,
  client_id            UUID REFERENCES clients(id) ON DELETE SET NULL,
  coach_name           TEXT NOT NULL DEFAULT '',
  build_status         TEXT NOT NULL DEFAULT '',
  offer                TEXT NOT NULL DEFAULT '',
  offer_details        TEXT NOT NULL DEFAULT '',
  reactivation_status  TEXT NOT NULL DEFAULT '',
  reviews_status       TEXT NOT NULL DEFAULT '',
  task                 TEXT NOT NULL DEFAULT '',
  launch_date          DATE,
  sort_order           INTEGER NOT NULL DEFAULT 0,
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
