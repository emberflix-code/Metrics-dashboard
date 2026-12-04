-- Staff access control (see src/lib/permissions.ts).
-- permissions NULL = the role's defaults (admin: every permission, coach:
-- coach board, marketer: marketer module). disabled_at set = no sign-in.
ALTER TABLE users ADD COLUMN IF NOT EXISTS permissions TEXT[];
ALTER TABLE users ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS access_audit (
  id            BIGSERIAL PRIMARY KEY,
  actor_id      UUID NOT NULL,
  actor_email   TEXT NOT NULL,
  target_id     UUID,
  target_email  TEXT NOT NULL DEFAULT '',
  action        TEXT NOT NULL,
  detail        JSONB NOT NULL DEFAULT '{}',
  at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS access_audit_at_idx ON access_audit (at DESC);
