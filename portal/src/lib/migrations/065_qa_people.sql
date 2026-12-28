-- QA checks: who checks, and whose changes need no check (lib/marketingQa.ts). Record only: db.ts runs it.
-- NULL = the defaults in marketingQa.ts.
ALTER TABLE qa_reminder_settings ADD COLUMN IF NOT EXISTS checker_ids UUID[], ADD COLUMN IF NOT EXISTS exempt_ids UUID[];
