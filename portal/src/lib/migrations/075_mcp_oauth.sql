-- Migration 075. Per-person sign-in for the Claude connector (lib/mcp/oauth.ts).
-- One grant per "Allow" click; its codes and tokens are stored as SHA-256 only.
-- session_version ties a grant to the login: a password change or a disabled
-- login ends it, like every other session.
-- Record only — src/lib/db.ts runs the same statements idempotently at boot.

CREATE TABLE IF NOT EXISTS mcp_oauth_grants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  app TEXT NOT NULL, session_version INT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), revoked_at TIMESTAMPTZ);

CREATE TABLE IF NOT EXISTS mcp_oauth_tokens (
  token_hash TEXT PRIMARY KEY, grant_id UUID NOT NULL REFERENCES mcp_oauth_grants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('code', 'access', 'refresh')), redirect_uri TEXT, code_challenge TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ);
CREATE INDEX IF NOT EXISTS mcp_oauth_tokens_grant_idx ON mcp_oauth_tokens (grant_id);
