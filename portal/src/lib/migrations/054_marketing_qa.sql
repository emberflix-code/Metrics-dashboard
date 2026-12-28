-- Marketing logs QA (lib/marketingQa.ts): a marketer checks another marketer's changes,
-- one client x author x ET day at a time; issues are raised on single changes.
-- Record only: the boot DDL in src/lib/db.ts is what runs.
CREATE TABLE IF NOT EXISTS meta_activity_qa (
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE, author_key TEXT NOT NULL, qa_day DATE NOT NULL,
  checked_by UUID, checked_email TEXT NOT NULL DEFAULT '', checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  checked_through TIMESTAMPTZ NOT NULL, comment TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (client_id, author_key, qa_day));
CREATE TABLE IF NOT EXISTS meta_activity_qa_issues (
  account_id TEXT NOT NULL, event_key TEXT NOT NULL, client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  note TEXT NOT NULL, raised_by UUID, raised_email TEXT NOT NULL DEFAULT '', raised_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  fixed_by UUID, fixed_email TEXT, fixed_at TIMESTAMPTZ, fix_note TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (account_id, event_key, client_id));
