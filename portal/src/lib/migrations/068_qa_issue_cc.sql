-- CC the reminder's people on "issue raised" emails too (lib/qaIssueEmail.ts). Record only: db.ts runs it.
ALTER TABLE qa_reminder_settings ADD COLUMN IF NOT EXISTS issue_cc BOOLEAN NOT NULL DEFAULT false;
