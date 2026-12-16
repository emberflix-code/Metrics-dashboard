// Blurry / missing creative previews: find them per ad account and repair them
// from Meta. Used by the admin "Blurry previews" page (/admin/previews).
//
// A stored preview (meta_creative_assets.thumbnail_bytes) is "blurry" when it
// decodes narrower than MIN_WIDTH — usually Meta's 64×64 list-view placeholder
// or a 160–588px video poster, which the dashboard then stretches to card size.
// "Missing" = no stored bytes at all (the card falls back to an expiring link).
//
// Repair = the same lookups as the one-off portal/_preview_upgrade.ts script:
//   images  → act_X/adimages by hash (returns the original upload)
//   videos  → /{id}/thumbnails (widest frame) → /{id}?fields=picture →
//             act_X/advideos/{id} → an ad that uses the video (its own
//             full-size thumbnail), keeping whichever is widest.
// Anything wider than 800px is shrunk to an 800px JPEG (q82) to keep the DB
// small, phash is recomputed, and a preview is NEVER replaced by a narrower
// one. Every attempt is written to preview_repair_log so the page can show
// "Meta no longer serves this" instead of offering the same dead fix forever.

import sharp from 'sharp';
import { query } from './db';
import { decrypt } from './crypto';
import { computePhash } from './phash';

const GRAPH = 'https://graph.facebook.com/v22.0';
export const MIN_WIDTH = 600;
const STORE_MAX_WIDTH = 800;
// A 600px JPEG is ~40 KB+, so only rows under this size can be blurry; this
// keeps the scan from decoding every sharp preview on a big account.
const MAX_BLURRY_BYTES = 80_000;

export type RepairResult = 'fixed' | 'no_larger' | 'unavailable' | 'error';

export interface PreviewRow {
  assetKey: string;
  type: 'image' | 'video';
  width: number;              // 0 = no stored preview
  spend: number;              // all-time, from the creative breakdown
  spend30: number;            // last 30 days
  active: boolean;            // used by an ad that is running now
  lastAttempt: { result: RepairResult; at: string; widthAfter: number | null; by: string } | null;
}

export async function tokenForAccount(accountId: string): Promise<string> {
  const [row] = await query<{ token_enc: string }>(
    `SELECT token_enc FROM agency_bm_connections WHERE $1 = ANY(account_ids) LIMIT 1`, [accountId]);
  if (!row) throw new Error(`No Meta connection for ad account ${accountId}`);
  return decrypt(row.token_enc);
}

/** Every agency ad account with its name, for the account picker. */
export async function listAgencyAccounts(): Promise<{ id: string; name: string }[]> {
  const rows = await query<{ account_ids: string[] | null; accounts_json: { id: string; name?: string }[] | null }>(
    `SELECT account_ids, accounts_json FROM agency_bm_connections ORDER BY sort_order, label`);
  const out = new Map<string, string>();
  for (const r of rows) {
    const names = new Map((r.accounts_json || []).map(a => [a.id, a.name || ''] as const));
    for (const id of r.account_ids || []) if (!out.has(id)) out.set(id, names.get(id) || '');
  }
  return Array.from(out, ([id, name]) => ({ id, name })).sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
}

/** Blurry and missing previews for one account, running ads first, then by spend. */
export async function listBlurryPreviews(accountId: string): Promise<PreviewRow[]> {
  const rows = await query<{
    asset_key: string; thumbnail_bytes: Buffer | null; spend: string; spend30: string; active: boolean;
    last_result: RepairResult | null; last_at: string | null; last_width_after: number | null; last_by: string | null;
  }>(
    `SELECT a.asset_key, a.thumbnail_bytes,
            COALESCE(s.spend, 0) AS spend, COALESCE(s.spend30, 0) AS spend30,
            EXISTS (
              SELECT 1 FROM meta_creative_asset_ad_map m
              JOIN meta_entities e ON e.account_id = m.account_id AND e.level = 'ad' AND e.entity_id = m.ad_id AND e.effective_status = 'ACTIVE'
              WHERE m.account_id = a.account_id AND m.asset_key = a.asset_key
            ) AS active,
            l.result AS last_result, l.at AS last_at, l.width_after AS last_width_after, l.actor_email AS last_by
       FROM meta_creative_assets a
       LEFT JOIN (
         SELECT asset_key, SUM(spend) AS spend,
                SUM(spend) FILTER (WHERE date >= CURRENT_DATE - 30) AS spend30
           FROM meta_asset_breakdown_daily WHERE account_id = $1 GROUP BY asset_key
       ) s ON s.asset_key = a.asset_key
       LEFT JOIN LATERAL (
         SELECT result, at, width_after, actor_email FROM preview_repair_log
          WHERE account_id = a.account_id AND asset_key = a.asset_key ORDER BY at DESC LIMIT 1
       ) l ON true
      WHERE a.account_id = $1
        AND (a.asset_key LIKE 'image:%' OR a.asset_key LIKE 'video:%')
        AND (a.thumbnail_bytes IS NULL OR octet_length(a.thumbnail_bytes) < ${MAX_BLURRY_BYTES})`,
    [accountId]
  );
  const out: PreviewRow[] = [];
  for (const r of rows) {
    const width = r.thumbnail_bytes ? (await sharp(r.thumbnail_bytes).metadata().catch(() => null))?.width || 0 : 0;
    if (r.thumbnail_bytes && width >= MIN_WIDTH) continue;
    out.push({
      assetKey: r.asset_key,
      type: r.asset_key.startsWith('video:') ? 'video' : 'image',
      width,
      spend: Number(r.spend) || 0,
      spend30: Number(r.spend30) || 0,
      active: r.active,
      lastAttempt: r.last_result ? { result: r.last_result, at: r.last_at!, widthAfter: r.last_width_after, by: r.last_by || '' } : null,
    });
  }
  out.sort((a, b) => Number(b.active) - Number(a.active) || b.spend30 - a.spend30 || b.spend - a.spend);
  return out;
}

// ── Meta lookups ─────────────────────────────────────────────────────────────

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function graph(url: string): Promise<Json> {
  // Short retries only: this runs inside a web request, not a nightly job.
  for (let i = 0; ; i++) {
    let j: Json;
    try {
      j = await (await fetch(url, { signal: AbortSignal.timeout(20_000) })).json();
    } catch (e) {
      j = { error: { code: -1, message: `network: ${e instanceof Error ? e.message : String(e)}` } };
    }
    if (j.error && [4, 17, 80000, 80004, 2, -1].includes(j.error.code) && i < 2) { await sleep(2000 * (i + 1)); continue; }
    return j;
  }
}

async function download(url: string): Promise<{ bytes: Buffer; type: string; width: number } | null> {
  try {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20_000) });
    const type = res.headers.get('content-type') || '';
    if (!res.ok || !type.startsWith('image/')) return null;
    let bytes: Buffer = Buffer.from(await res.arrayBuffer());
    if (bytes.length < 1000) return null;
    const width = (await sharp(bytes).metadata().catch(() => null))?.width || 0;
    if (width > STORE_MAX_WIDTH) {
      bytes = await sharp(bytes).resize({ width: STORE_MAX_WIDTH, withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
      return { bytes, type: 'image/jpeg', width: STORE_MAX_WIDTH };
    }
    return { bytes, type, width };
  } catch {
    return null;
  }
}

async function imageUrl(accountId: string, token: string, hash: string): Promise<string | null> {
  const j = await graph(`${GRAPH}/act_${accountId}/adimages?fields=hash,url,permalink_url,width&hashes=${encodeURIComponent(JSON.stringify([hash]))}&access_token=${encodeURIComponent(token)}`);
  const hit = (j.data || []).find((d: Json) => d.hash === hash) || (j.data || [])[0];
  return hit?.url || hit?.permalink_url || null;
}

// Videos owned by a Page or another account answer (#10) / (#100/33) to the ad
// account's token; an ad that uses the video can still give its thumbnail.
async function videoUrlViaAd(accountId: string, token: string, videoId: string): Promise<string | null> {
  const ads = await query<{ ad_id: string }>(
    `SELECT DISTINCT ad_id FROM meta_creative_asset_ad_map WHERE account_id = $1 AND asset_key = $2 LIMIT 3`,
    [accountId, `video:${videoId}`]);
  for (const { ad_id } of ads) {
    const j = await graph(`${GRAPH}/${ad_id}?fields=creative{id,object_story_spec{video_data{video_id,image_url,image_hash}},asset_feed_spec{videos}}&access_token=${encodeURIComponent(token)}`);
    const cr = j.creative;
    if (!cr) continue;
    const vd = cr.object_story_spec?.video_data;
    // Single-video ad: its one video is this asset (the ad map says so).
    if (vd && !cr.asset_feed_spec && vd.image_url) return vd.image_url;
    const fv = (cr.asset_feed_spec?.videos || []).find((v: Json) => String(v.video_id) === videoId);
    const hash = fv?.thumbnail_hash || (vd && String(vd.video_id) === videoId ? vd.image_hash : null);
    if (hash) { const u = await imageUrl(accountId, token, hash); if (u) return u; }
    if (!cr.asset_feed_spec && vd) {
      const t = await graph(`${GRAPH}/${cr.id}?fields=thumbnail_url&thumbnail_width=1080&thumbnail_height=1080&access_token=${encodeURIComponent(token)}`);
      if (t.thumbnail_url) return t.thumbnail_url;
    }
  }
  return null;
}

async function videoUrl(accountId: string, token: string, videoId: string): Promise<string | null> {
  const t = await graph(`${GRAPH}/${videoId}/thumbnails?fields=uri,width&access_token=${encodeURIComponent(token)}`);
  let best: { uri: string; width: number } | null = null;
  for (const th of t.data || []) if (th.uri && (!best || (th.width || 0) > best.width)) best = { uri: th.uri, width: th.width || 0 };
  if (best) return best.uri;
  let j = await graph(`${GRAPH}/${videoId}?fields=picture&access_token=${encodeURIComponent(token)}`);
  if (j.error || !j.picture) j = await graph(`${GRAPH}/act_${accountId}/advideos/${videoId}?fields=picture&access_token=${encodeURIComponent(token)}`);
  return j.picture || null;
}

async function log(accountId: string, assetKey: string, result: RepairResult, widthBefore: number, widthAfter: number | null, actorEmail: string, detail = '') {
  await query(
    `INSERT INTO preview_repair_log (account_id, asset_key, result, width_before, width_after, actor_email, detail)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [accountId, assetKey, result, widthBefore, widthAfter, actorEmail, detail.slice(0, 300)]);
}

/** Repairs one preview. Never stores anything narrower than what is already there. */
export async function repairPreview(accountId: string, assetKey: string, token: string, actorEmail: string)
  : Promise<{ assetKey: string; result: RepairResult; widthBefore: number; widthAfter: number | null }> {
  const [row] = await query<{ thumbnail_bytes: Buffer | null }>(
    `SELECT thumbnail_bytes FROM meta_creative_assets WHERE account_id = $1 AND asset_key = $2`, [accountId, assetKey]);
  if (!row) throw new Error('Unknown creative');
  const widthBefore = row.thumbnail_bytes ? (await sharp(row.thumbnail_bytes).metadata().catch(() => null))?.width || 0 : 0;

  try {
    let url: string | null = null;
    let got: Awaited<ReturnType<typeof download>> = null;
    if (assetKey.startsWith('image:')) {
      url = await imageUrl(accountId, token, assetKey.slice(6));
      got = url ? await download(url) : null;
    } else if (assetKey.startsWith('video:')) {
      const videoId = assetKey.slice(6);
      url = await videoUrl(accountId, token, videoId);
      got = url ? await download(url) : null;
      // /thumbnails often tops out at a 360–588px poster for portrait videos
      // while the ad's own thumbnail is 720×1280: when the direct copy isn't
      // larger than what's stored, try the ad route and keep the bigger one.
      if (!got || got.width <= widthBefore) {
        const alt = await videoUrlViaAd(accountId, token, videoId);
        const altGot = alt ? await download(alt) : null;
        if (altGot && altGot.width > (got?.width || 0)) { got = altGot; url = alt; }
      }
    } else {
      throw new Error('Only image: and video: creatives can be repaired here');
    }

    if (!got || !url) {
      await log(accountId, assetKey, 'unavailable', widthBefore, null, actorEmail, 'Meta returned no copy of this creative');
      return { assetKey, result: 'unavailable', widthBefore, widthAfter: null };
    }
    if (got.width <= widthBefore) {
      await log(accountId, assetKey, 'no_larger', widthBefore, got.width, actorEmail, 'Meta only has this size');
      return { assetKey, result: 'no_larger', widthBefore, widthAfter: got.width };
    }
    const hash = await computePhash(got.bytes).catch(() => null);
    await query(
      `UPDATE meta_creative_assets
          SET thumbnail = $3, thumbnail_fetched_at = now(), thumbnail_bytes = $4, thumbnail_content_type = $5,
              thumbnail_bytes_fetched_at = now(), phash = COALESCE($6, phash), updated_at = now()
        WHERE account_id = $1 AND asset_key = $2`,
      [accountId, assetKey, url, got.bytes, got.type, hash]);
    await log(accountId, assetKey, 'fixed', widthBefore, got.width, actorEmail);
    return { assetKey, result: 'fixed', widthBefore, widthAfter: got.width };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await log(accountId, assetKey, 'error', widthBefore, null, actorEmail, msg).catch(() => {});
    return { assetKey, result: 'error', widthBefore, widthAfter: null };
  }
}
