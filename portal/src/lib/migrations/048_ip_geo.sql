-- Approximate location per visitor IP for the admin Activity page
-- (lib/ipGeo.ts). Looked up once at ipinfo.io (only the IP is sent), cached
-- 30 days; failed lookups (ok=false) are retried after a day.
CREATE TABLE IF NOT EXISTS ip_geo (
  ip            TEXT PRIMARY KEY,
  ok            BOOLEAN NOT NULL DEFAULT false,
  city          TEXT NOT NULL DEFAULT '',
  region        TEXT NOT NULL DEFAULT '',
  country       TEXT NOT NULL DEFAULT '',
  org           TEXT NOT NULL DEFAULT '',
  hostname      TEXT NOT NULL DEFAULT '',
  looked_up_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
