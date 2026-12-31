// Results per creative (image or video) for one client, by the same rules as the
// dashboard's Creatives tab (/api/meta/db/asset-breakdown + /api/meta/db/creatives):
//   - Dynamic Creative ads: Meta's own per-image / per-video rows
//     (meta_asset_breakdown_daily), never an ad's total split over its creatives;
//   - other ads have one creative, so the ad's own row is that creative's;
//   - the same picture uploaded twice is one creative (lib/phash.ts).
// Leads are Meta's count. Reads saved data only.
// The headline and text stored with a creative are left out on purpose: on a
// shared ad account they come from whichever club's ad was saved first.
import sharp from 'sharp';
import { query } from './db';
import { getAdminClientMetaScope, matchesCampaignFilter } from './meta';
import {
  clusterByPerceptualHash, computeDownsampledGray, computePixelMADFromDownsampled, resolveClusteredThemeAndUgc,
  PHASH_CANDIDATE_THRESHOLD, PHASH_MATCH_THRESHOLD, PIXEL_MAD_MATCH_THRESHOLD,
} from './phash';
import type { CoachClient } from './coach/scope';

export interface CreativeResult {
  /** Meta's id for the image / video ("image:…", "video:…"). */
  id: string;
  type: 'image' | 'video' | 'unknown';
  spend: number; leads: number; impressions: number; linkClicks: number;
  adCount: number; adNames: string[]; campaigns: string[];
  /** At least one of its ads is on right now. */
  running: boolean;
  theme: string | null; ugc: string | null;
  /** A stored picture of it, for creativePicture(). */
  picture: { accountId: string; assetKey: string } | null;
}

/** Above this many creatives (rollups) only sure matches are merged; comparing pixels would take too long. */
const MAX_PIXEL_COMPARE = 400;

interface Asset { account_id: string; asset_key: string; type: string; phash: string | null; theme: string | null; ugc_status: string | null; has_bytes: boolean }

function hashDistance(a: string, b: string): number {
  let x = BigInt('0x' + a) ^ BigInt('0x' + b), n = 0;
  while (x > BigInt(0)) { n += Number(x & BigInt(1)); x >>= BigInt(1); }
  return n;
}

/** asset key → the key of the creative it is a copy of. */
async function mergeCopies(assets: Asset[]): Promise<Map<string, string>> {
  const input = assets.map(a => ({ assetKey: a.asset_key, phash: a.phash, tagged: !!(a.theme || a.ugc_status) }));
  if (assets.length > MAX_PIXEL_COMPARE) return clusterByPerceptualHash(input);
  const unsure = new Map<string, Asset>();
  assets.forEach((a, i) => assets.slice(i + 1).forEach(b => {
    if (!a.phash || !b.phash) return;
    const d = hashDistance(a.phash, b.phash);
    if (d > PHASH_MATCH_THRESHOLD && d <= PHASH_CANDIDATE_THRESHOLD) { unsure.set(a.asset_key, a); unsure.set(b.asset_key, b); }
  }));
  const pixels = new Map<string, Buffer>();
  if (unsure.size) {
    const list = Array.from(unsure.values());
    const rows = await query<{ asset_key: string; thumbnail_bytes: Buffer | null }>(
      `SELECT a.asset_key, a.thumbnail_bytes FROM meta_creative_assets a JOIN unnest($1::text[], $2::text[]) k(acc, key) ON k.acc = a.account_id AND k.key = a.asset_key`,
      [list.map(a => a.account_id), list.map(a => a.asset_key)]);
    await Promise.all(rows.map(async r => { const g = r.thumbnail_bytes && await computeDownsampledGray(r.thumbnail_bytes); if (g) pixels.set(r.asset_key, g); }));
  }
  return clusterByPerceptualHash(input, async (a, b) => {
    const x = pixels.get(a), y = pixels.get(b);
    const diff = x && y ? computePixelMADFromDownsampled(x, y) : null;
    return diff !== null && diff <= PIXEL_MAD_MATCH_THRESHOLD;
  });
}

export async function clientCreatives(c: CoachClient, since: string, until: string): Promise<CreativeResult[]> {
  const bm = await query<{ account_ids: string[] }>(`SELECT account_ids FROM agency_bm_connections`);
  const { accountIds, campaignFilter } = await getAdminClientMetaScope(
    { ad_account_ids: c.adAccountIds, campaign_filter: c.campaignFilter, google_data_source: c.googleDataSource },
    Array.from(new Set(bm.flatMap(r => r.account_ids || []))));
  if (!accountIds.length) return [];

  interface Row { account_id: string; ad_id: string; ad_name: string | null; campaign_name: string | null; status: string | null; spend: string; leads: string; impressions: string; clicks: string }
  const SUMS = `SUM(spend)::text AS spend, SUM(results)::text AS leads, SUM(impressions)::text AS impressions, SUM(link_clicks)::text AS clicks`;
  const mine = (r: Row) => matchesCampaignFilter(r.campaign_name || '', campaignFilter, r.account_id);
  // The ads come from the ad list, not the ads' own daily rows: very large
  // accounts (Omega) are saved per campaign, so their ad rows have gaps.
  const [split, ads] = await Promise.all([
    query<Row & { asset_key: string }>(
      `SELECT b.*, e.name AS ad_name, e.campaign_name, e.effective_status AS status
         FROM (SELECT account_id, ad_id, asset_key, ${SUMS} FROM meta_asset_breakdown_daily
                WHERE account_id = ANY($1) AND date BETWEEN $2 AND $3 GROUP BY account_id, ad_id, asset_key) b
         JOIN meta_entities e ON e.account_id = b.account_id AND e.level = 'ad' AND e.entity_id = b.ad_id`, [accountIds, since, until]),
    query<Row>(
      `SELECT i.*, e.effective_status AS status
         FROM (SELECT account_id, entity_id AS ad_id, MAX(ad_name) AS ad_name, campaign_name, ${SUMS} FROM meta_daily_insights d
                WHERE account_id = ANY($1) AND level = 'ad' AND date BETWEEN $2 AND $3
                  AND NOT EXISTS (SELECT 1 FROM meta_asset_breakdown_daily b WHERE b.account_id = d.account_id AND b.ad_id = d.entity_id AND b.date BETWEEN $2 AND $3)
                GROUP BY account_id, entity_id, campaign_name) i
         LEFT JOIN meta_entities e ON e.account_id = i.account_id AND e.level = 'ad' AND e.entity_id = i.ad_id`, [accountIds, since, until]),
  ]);
  const single = ads.filter(mine);
  const map = single.length ? await query<{ ad_id: string; asset_key: string; weight: string }>(
    `SELECT ad_id, asset_key, weight::text AS weight FROM meta_creative_asset_ad_map WHERE account_id = ANY($1) AND ad_id = ANY($2)`,
    [accountIds, Array.from(new Set(single.map(a => a.ad_id)))]) : [];
  const assetsOf = new Map<string, typeof map>();
  for (const m of map) assetsOf.set(m.ad_id, [...(assetsOf.get(m.ad_id) || []), m]);

  // One line per (ad, creative) with the numbers that belong to that pair.
  const n = (v: string | null) => Number(v) || 0;
  const line = (r: Row, key: string, weight: number) => ({
    key, adId: r.ad_id, adName: r.ad_name, campaign: r.campaign_name, running: r.status === 'ACTIVE',
    spend: n(r.spend) * weight, leads: n(r.leads) * weight, impressions: n(r.impressions) * weight, clicks: n(r.clicks) * weight,
  });
  const parts = [
    ...split.filter(mine).map(r => line(r, r.asset_key, 1)),
    ...single.flatMap(a => (assetsOf.get(a.ad_id) || []).map(m => line(a, m.asset_key, Number(m.weight) || 1))),
  ];
  if (!parts.length) return [];

  const found = await query<Asset>(
    `SELECT DISTINCT ON (asset_key) account_id, asset_key, type, phash, theme, ugc_status, (thumbnail_bytes IS NOT NULL) AS has_bytes
       FROM meta_creative_assets WHERE account_id = ANY($1) AND asset_key = ANY($2)
      ORDER BY asset_key, (thumbnail_bytes IS NOT NULL) DESC, (theme IS NOT NULL) DESC`, [accountIds, Array.from(new Set(parts.map(p => p.key)))]);
  const isVideo = (key: string) => key.startsWith('video:');
  const canonical = new Map([
    ...Array.from(await mergeCopies(found.filter(a => !isVideo(a.asset_key)))),
    ...Array.from(await mergeCopies(found.filter(a => isVideo(a.asset_key)))),
  ]);
  const tags = resolveClusteredThemeAndUgc(found.map(a => ({ assetKey: a.asset_key, theme: a.theme, ugcStatus: a.ugc_status })), canonical);
  const pictureOf = new Map<string, CreativeResult['picture']>();
  for (const a of found) {
    const key = canonical.get(a.asset_key) || a.asset_key;
    if (a.has_bytes && (!pictureOf.has(key) || a.asset_key === key)) pictureOf.set(key, { accountId: a.account_id, assetKey: a.asset_key });
  }

  const typeOf = new Map(found.map(a => [a.asset_key, a.type]));
  const rows = new Map<string, CreativeResult & { ads: Set<string> }>();
  for (const p of parts) {
    const key = canonical.get(p.key) || p.key;
    let r = rows.get(key);
    if (!r) {
      const type = isVideo(p.key) ? 'video' : typeOf.get(key) === 'image' || /^(image|thumb):/.test(p.key) ? 'image' : 'unknown';
      r = { id: key, type, spend: 0, leads: 0, impressions: 0, linkClicks: 0, adCount: 0, adNames: [], campaigns: [], running: false,
        theme: tags.get(key)?.theme ?? null, ugc: tags.get(key)?.ugcStatus ?? null, picture: pictureOf.get(key) ?? null, ads: new Set() };
      rows.set(key, r);
    }
    r.spend += p.spend; r.leads += p.leads; r.impressions += p.impressions; r.linkClicks += p.clicks;
    r.ads.add(p.adId);
    if (p.running) r.running = true;
    if (p.adName && !r.adNames.includes(p.adName)) r.adNames.push(p.adName);
    if (p.campaign && !r.campaigns.includes(p.campaign)) r.campaigns.push(p.campaign);
  }
  return Array.from(rows.values()).map(({ ads: used, ...r }) => ({ ...r, adCount: used.size }));
}

/** A small JPEG of a creative (its cover frame for a video), or null. */
export async function creativePicture(p: { accountId: string; assetKey: string }, width = 256): Promise<Buffer | null> {
  const [row] = await query<{ bytes: Buffer | null }>(
    `SELECT thumbnail_bytes AS bytes FROM meta_creative_assets WHERE account_id = $1 AND asset_key = $2`, [p.accountId, p.assetKey]);
  if (!row?.bytes) return null;
  return sharp(row.bytes).resize({ width, height: width * 2, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' }).jpeg({ quality: 70 }).toBuffer().catch(() => null);
}
