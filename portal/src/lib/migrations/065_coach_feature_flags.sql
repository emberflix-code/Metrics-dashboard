-- Migration 065. Coach board feature switches, set by superadmins in Admin →
-- Settings → Coach board features (src/lib/coachFeatures.ts). audience is
-- off | superadmin | admins | everyone; a feature with no row uses its default
-- (superadmin).
-- Record only — src/lib/db.ts runs the same statement idempotently at boot.

CREATE TABLE IF NOT EXISTS coach_feature_flags (
  key         TEXT PRIMARY KEY,
  audience    TEXT NOT NULL,
  updated_by  TEXT NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
