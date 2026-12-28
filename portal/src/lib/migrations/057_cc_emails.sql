-- People copied on email about a login (set on the coach board or the client page).
-- Record only: the boot DDL in src/lib/db.ts is what runs.
ALTER TABLE users ADD COLUMN IF NOT EXISTS cc_emails TEXT[] NOT NULL DEFAULT '{}';
