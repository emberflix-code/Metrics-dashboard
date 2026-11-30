-- Credentials sign-in attempts: brute-force throttle (lib/loginThrottle.ts)
-- and a 30-day login log. Also created at startup in lib/db.ts.
CREATE TABLE IF NOT EXISTS login_attempts (
  id       BIGSERIAL PRIMARY KEY,
  email    TEXT NOT NULL,
  ip       TEXT NOT NULL DEFAULT '',
  success  BOOLEAN NOT NULL,
  at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS login_attempts_email_idx ON login_attempts (email, at DESC);
CREATE INDEX IF NOT EXISTS login_attempts_ip_idx ON login_attempts (ip, at DESC);
