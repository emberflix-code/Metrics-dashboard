-- Outgoing email (lib/mailer.ts, lib/passwordEmail.ts).
-- Record only: the boot DDL in src/lib/db.ts is what runs.
-- contact_email: where mail for this login goes; NULL = the login email itself
-- (many client logins are made-up usernames, not real inboxes).
ALTER TABLE users ADD COLUMN IF NOT EXISTS contact_email TEXT;

CREATE TABLE IF NOT EXISTS email_settings (
  id INT PRIMARY KEY CHECK (id = 1),
  enabled BOOLEAN NOT NULL DEFAULT false,
  host TEXT NOT NULL DEFAULT '', port INT NOT NULL DEFAULT 465,
  username TEXT NOT NULL DEFAULT '', password_enc TEXT NOT NULL DEFAULT '',
  from_name TEXT NOT NULL DEFAULT '', from_email TEXT NOT NULL DEFAULT '', reply_to TEXT NOT NULL DEFAULT '',
  blocked_domains TEXT NOT NULL DEFAULT 'gmn.com',
  updated_by TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());

-- Only the SHA-256 of a link's token is stored. pw_fp ties the link to the
-- password it was issued against: any password change kills older links.
CREATE TABLE IF NOT EXISTS password_reset_tokens (
  token_hash TEXT PRIMARY KEY, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, pw_fp TEXT NOT NULL, by_staff BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ);
CREATE INDEX IF NOT EXISTS password_reset_tokens_user_idx ON password_reset_tokens (user_id, created_at DESC);

-- What was sent, never the contents.
CREATE TABLE IF NOT EXISTS email_log (
  id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT NOW(), kind TEXT NOT NULL,
  to_email TEXT NOT NULL, login_email TEXT NOT NULL DEFAULT '', actor_email TEXT NOT NULL DEFAULT '',
  ok BOOLEAN NOT NULL, error TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS email_log_at_idx ON email_log (at DESC);
