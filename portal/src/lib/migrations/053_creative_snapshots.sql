-- Marketing log: "Ad updated" before → after (lib/metaCreativeDiff.ts).
-- Record only: the boot DDL in src/lib/db.ts is what runs.
CREATE TABLE IF NOT EXISTS meta_creative_snapshots (
  creative_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, ok BOOLEAN NOT NULL,
  data JSONB NOT NULL, fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE TABLE IF NOT EXISTS meta_activity_asset_thumbs (
  account_id TEXT NOT NULL, asset_key TEXT NOT NULL, bytes BYTEA NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'image/jpeg', fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, asset_key));
