-- Every repair attempt from the admin "Blurry previews" page (lib/previewRepair.ts).
-- The latest row per creative tells the page whether Meta could serve a larger
-- copy, so creatives Meta no longer serves stop being offered as fixable.
CREATE TABLE IF NOT EXISTS preview_repair_log (
  id            BIGSERIAL PRIMARY KEY,
  account_id    TEXT NOT NULL,
  asset_key     TEXT NOT NULL,
  result        TEXT NOT NULL,          -- fixed | no_larger | unavailable | error
  width_before  INT,
  width_after   INT,
  actor_email   TEXT NOT NULL DEFAULT '',
  detail        TEXT NOT NULL DEFAULT '',
  at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS preview_repair_log_asset_idx ON preview_repair_log (account_id, asset_key, at DESC);
