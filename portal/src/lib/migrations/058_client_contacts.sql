-- Migration 058. Owner and gym contact details from the marketing sheet ("Owner's Email",
-- "Owner's Phone", "Gym's Email", "Gym's Phone"), shown as optional coach
-- board columns and in the Reactivations & Reviews section. Filled by the
-- marketing-sheet sync, matched by name AND location address (different
-- clubs share a name). Not shown on client dashboards.
-- Record only — src/lib/db.ts runs the same statements idempotently at boot.

ALTER TABLE clients ADD COLUMN IF NOT EXISTS owner_email TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS owner_phone TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS gym_email TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS gym_phone TEXT NOT NULL DEFAULT '';

ALTER TABLE reactivation_clubs ADD COLUMN IF NOT EXISTS owner_email TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS owner_phone TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS gym_email TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS gym_phone TEXT NOT NULL DEFAULT '';
