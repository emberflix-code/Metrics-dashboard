-- QA reminder email (lib/qaReminder.ts). Record only: the boot DDL in src/lib/db.ts is what runs.
CREATE TABLE IF NOT EXISTS qa_reminder_settings (
  id INT PRIMARY KEY CHECK (id = 1), enabled BOOLEAN NOT NULL DEFAULT false,
  send_time TEXT NOT NULL DEFAULT '16:00', weekdays_only BOOLEAN NOT NULL DEFAULT true,
  cc_emails TEXT[] NOT NULL DEFAULT '{}', last_run_et_date TEXT, last_run_at TIMESTAMPTZ,
  last_result TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
