-- Record only: the table is created at startup in src/lib/db.ts.
-- Lead counts per club and period for the GMN Fulfillment dashboard
-- (src/lib/gmnFulfillment/savedLeads.ts). `settings` is where the leads were
-- counted; when a club's leads source or tag changes, its rows no longer apply.
CREATE TABLE IF NOT EXISTS fulfillment_leads (
  client_id  UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  since      DATE NOT NULL,
  until      DATE NOT NULL,
  settings   TEXT NOT NULL,
  counts     JSONB NOT NULL,
  counted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (client_id, since, until)
);
