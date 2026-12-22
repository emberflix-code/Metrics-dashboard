-- Where the Google Ads dashboard's Leads card counts from (same boot DDL in db.ts):
--   'google' (default) = Google Ads' own lead-form conversions
--   'ghl'              = GoHighLevel leads (Leads Tag / Ad Form rule) whose first or
--                        last touch came from Google Ads (gclid/gbraid/wbraid or a
--                        Google utm_source) — for clubs whose GHL funnel has no
--                        Google conversion tag (Beyond Measure, Dec 2026).
ALTER TABLE clients ADD COLUMN IF NOT EXISTS google_leads_source TEXT NOT NULL DEFAULT 'google';
