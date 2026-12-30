-- Migration 074. Seasonality phase 2: Meta's own results count per club-month
-- (the dashboard's "Meta results" leads, whatever the club's Leads source is).
-- Used only as a secondary, half-weight signal for the season pattern in months
-- before a club's GHL/sheet history starts; never as the club's lead count.
-- Record only — src/lib/db.ts runs the same statement idempotently at boot.

ALTER TABLE club_monthly_stats ADD COLUMN IF NOT EXISTS meta_results INTEGER;
