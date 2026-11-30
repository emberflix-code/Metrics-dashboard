// Campaign-level scoping for creative assets and ads. Many clients share one
// Meta ad account, so "this account is in the client's scope" is not enough —
// the asset/ad must also belong to a campaign that passes the client's
// campaign_filter (same rule every KPI card and table applies).
import { query } from './db';
import { matchesCampaignFilter } from './meta';

/** True when at least one ad using this asset is in a campaign the client can see. */
export async function assetVisibleToClient(accountId: string, assetKey: string, campaignFilter: string): Promise<boolean> {
  if (!campaignFilter) return true; // unfiltered client: the whole (already-checked) account is theirs
  const rows = await query<{ campaign_name: string | null }>(
    `SELECT DISTINCT e.campaign_name
     FROM meta_creative_asset_ad_map m
     JOIN meta_entities e ON e.account_id = m.account_id AND e.level = 'ad' AND e.entity_id = m.ad_id
     WHERE m.account_id = $1 AND m.asset_key = $2`,
    [accountId, assetKey]
  );
  return rows.some(r => matchesCampaignFilter(r.campaign_name || '', campaignFilter, accountId));
}

/** True when the ad exists on this account and its campaign passes the client's filter. */
export async function adVisibleToClient(accountId: string, adId: string, campaignFilter: string): Promise<boolean> {
  const [row] = await query<{ campaign_name: string | null }>(
    `SELECT campaign_name FROM meta_entities WHERE account_id = $1 AND level = 'ad' AND entity_id = $2`,
    [accountId, adId]
  );
  if (!row) return false;
  return matchesCampaignFilter(row.campaign_name || '', campaignFilter, accountId);
}

/**
 * True when assetKey may be written from adId: the asset is mapped to that ad,
 * or (for the few assets with no ad mapping at all) it at least exists.
 */
export async function assetBelongsToAd(accountId: string, assetKey: string, adId: string): Promise<boolean> {
  const [row] = await query<{ mapped_to_ad: boolean; mapped_any: boolean; exists: boolean }>(
    `SELECT
       EXISTS (SELECT 1 FROM meta_creative_asset_ad_map WHERE account_id = $1 AND asset_key = $2 AND ad_id = $3) AS mapped_to_ad,
       EXISTS (SELECT 1 FROM meta_creative_asset_ad_map WHERE account_id = $1 AND asset_key = $2) AS mapped_any,
       EXISTS (SELECT 1 FROM meta_creative_assets WHERE account_id = $1 AND asset_key = $2) AS exists`,
    [accountId, assetKey, adId]
  );
  if (!row) return false;
  return row.mapped_to_ad || (!row.mapped_any && row.exists);
}
