-- QA covers changes no client matches (Omega clubs, brand-new campaigns), kept in their own groups, with a
-- choice of which groups the reminder email includes (lib/marketingTargets.ts). Record only: db.ts runs it.
-- client_id may now hold an ad account's scope id (accountScope()), so it can't reference clients any more.
ALTER TABLE marketing_qa_checks DROP CONSTRAINT IF EXISTS marketing_qa_checks_client_id_fkey;
ALTER TABLE marketing_qa_issues DROP CONSTRAINT IF EXISTS marketing_qa_issues_client_id_fkey;
ALTER TABLE qa_reminder_settings ADD COLUMN IF NOT EXISTS include_omega BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS include_unmatched BOOLEAN NOT NULL DEFAULT false;
