-- Marketing logs notes, QA checks and QA issues per client or campaign and ET day, not per change
-- (lib/marketingTargets.ts). Record only: db.ts runs it. Replaces meta_activity_notes, meta_activity_qa and
-- meta_activity_qa_issues, which were empty on live (2026-12-29) and are no longer read.
-- campaign_id '' = the whole client, 'none' = changes with no campaign.
CREATE TABLE IF NOT EXISTS marketing_log_notes (
  scope TEXT NOT NULL, day DATE NOT NULL, note TEXT NOT NULL,
  author_id UUID, author_email TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (scope, day));
CREATE TABLE IF NOT EXISTS marketing_qa_checks (
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE, author_key TEXT NOT NULL, qa_day DATE NOT NULL, campaign_id TEXT NOT NULL DEFAULT '',
  checked_by UUID, checked_email TEXT NOT NULL DEFAULT '', checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  checked_through TIMESTAMPTZ NOT NULL, comment TEXT NOT NULL DEFAULT '', PRIMARY KEY (client_id, author_key, qa_day, campaign_id));
CREATE TABLE IF NOT EXISTS marketing_qa_issues (
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE, author_key TEXT NOT NULL, qa_day DATE NOT NULL, campaign_id TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL, raised_by UUID, raised_email TEXT NOT NULL DEFAULT '', raised_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  fixed_by UUID, fixed_email TEXT, fixed_at TIMESTAMPTZ, fix_note TEXT NOT NULL DEFAULT '', PRIMARY KEY (client_id, author_key, qa_day, campaign_id));
