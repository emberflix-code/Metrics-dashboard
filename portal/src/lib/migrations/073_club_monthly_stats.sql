-- Migration 073. Seasonality phase 1: one row per club per calendar month, counted
-- with the weekly scorecard's rules (src/lib/seasonality/monthly.ts):
--   spend         Meta (campaign filter) + Google API, from the ad cache
--   leads         the club's dashboard Leads source (Meta results / leads sheet / GHL)
--                 + Google Ads conversions for Google API clubs; whole leads
--   bookings      the dashboard's Bookings rule (Total and Paid)
--   sales         Won rows on the CPA tracker tab (Alloy clubs with a tab)
-- NULL = the source couldn't be read or doesn't exist for that club/month
-- (e.g. GHL months before the club's launch date: recycled sub-accounts).
-- complete = the month has ended and the ad cache reaches its last day.
-- Internal only (superadmin page / coach forecast later); never shown to clients.
-- Record only — src/lib/db.ts runs the same statements idempotently at boot.

CREATE TABLE IF NOT EXISTS club_monthly_stats (
  client_id       UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  month           DATE NOT NULL,
  until_day       DATE NOT NULL,
  spend           NUMERIC(12,2) NOT NULL DEFAULT 0,
  meta_spend      NUMERIC(12,2),
  google_spend    NUMERIC(12,2),
  leads           INTEGER,
  meta_leads      INTEGER,
  google_leads    INTEGER,
  bookings_total  INTEGER,
  bookings_paid   INTEGER,
  sales           INTEGER,
  leads_source    TEXT NOT NULL DEFAULT '',
  complete        BOOLEAN NOT NULL DEFAULT false,
  warnings        TEXT[] NOT NULL DEFAULT '{}',
  computed_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (client_id, month)
);
CREATE INDEX IF NOT EXISTS idx_club_monthly_stats_month ON club_monthly_stats (month);

-- Last refresh of the table (single row), so a deploy neither skips nor repeats the nightly run.
CREATE TABLE IF NOT EXISTS club_monthly_run (
  id           SMALLINT PRIMARY KEY CHECK (id = 1),
  scope        TEXT NOT NULL DEFAULT '',
  started_at   TIMESTAMPTZ,
  finished_at  TIMESTAMPTZ,
  clubs        INTEGER NOT NULL DEFAULT 0,
  failed       INTEGER NOT NULL DEFAULT 0,
  started_by   TEXT NOT NULL DEFAULT ''
);
