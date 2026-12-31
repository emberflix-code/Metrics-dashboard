import { query } from './db';
import { decrypt } from './crypto';
import { resolveResultsFromActions, isGoogleOnlyClient } from './meta';
import { computePhash } from './phash';
import sharp from 'sharp';
import { fetchMetaKpiSheetRows, type MetaKpiSheetRow } from './metaKpiSheet';
import { SheetError } from './sheets';
import { parseOfferFromCampaignName } from './offers';
import { refreshCampaignAttribution } from './marketerScope';
import { extractGeoRows, geoKeyQuery } from './targetingGeo';
import { resolveGeoKeys } from './geocode';
import { extractCopy, copyHash, normalizeCopyText, type CopyKind } from './adCopy';
import { usesAdsManagerBasis } from './resultsBasis';

// Session-free Meta → Postgres sync for the DB-backed dashboard cache.
// Mirrors getClientConnection()'s token resolution but without a session —
// this runs as a background admin action (see /api/admin/clients/[id]/sync),
// not a request bound to a logged-in client. See migration
// 011_meta_cache.sql for the schema this writes into and the plan doc for
// the full design rationale (storage is per ad-account, not per-client;
// campaign_filter is applied at read time, not sync time).

const GRAPH = 'https://graph.facebook.com/v22.0';
const ALL_STATUSES = ['ACTIVE','PAUSED','DELETED','PENDING_REVIEW','DISAPPROVED','PREAPPROVED','PENDING_BILLING_INFO','CAMPAIGN_PAUSED','ARCHIVED','ADSET_PAUSED','IN_PROCESS','WITH_ISSUES'];
const ATTRIBUTION_WINDOWS = '["7d_click","1d_view","1d_ev"]';
const BACKFILL_MONTHS = 37; // matches the dashboard's own "Maximum" preset cap
const CHUNK_DAYS = 3; // smallest chunk size already proven safe against Omega's row-cap failures
const SYNC_CONCURRENCY = 2; // lower than the client's 4 — one sync run issues far more total requests than a single page load
// Insights' month-by-month backfill loop used to have no time limit of its
// own — on a huge account (Omega: ~8,000 campaigns) each month can take
// several minutes, so insights alone could consume an entire "Sync now"
// request and creatives (separate assets/thumbnails/DCO metrics) never got
// a turn, even after the fix that lets each step fail independently — a
// long-running loop that never throws isn't caught by that fix. Capping
// insights' own wall-clock budget guarantees creatives runs every "Sync
// now" click, at the cost of insights sometimes doing less backfill work
// per click on the very largest accounts (it resumes exactly where it left
// off next time, same as any other interrupted month).
const INSIGHTS_BACKFILL_BUDGET_MS = 3 * 60_000;
// syncEntities runs FIRST in syncAccount, ahead of insights/creatives — on
// a huge account its own paginated campaign/adset/ad fetches can hit the
// same rate-limit wall and, without a budget of its own, consume the
// entire sync run before the other two steps ever get a turn (this
// actually happened: 18+ minutes with zero creatives progress, traced to
// a single stuck /adsets page retry). Kept shorter than the insights/
// creatives budget since entity data is small next to daily insight rows
// and doesn't need as much room.
const ENTITIES_BUDGET_MS = 90_000;
// Creatives-only sync (admin-triggered, no entities/insights sharing the
// request) can afford a much larger budget than the 3-minute slice it gets
// inside the combined "Sync now" — it's the only thing running.
const CREATIVES_ONLY_BUDGET_MS = 10 * 60_000;
// Combined thumbnail-bytes + perceptual-hash backfill (see
// 027_creative_asset_bytes.sql and 014_creative_asset_phash.sql) — capped
// and time-boxed like AD_METADATA_BACKFILL_*. Competes for the same run's
// budget as everything else in syncCreatives, but the candidate query
// naturally shrinks each sync as rows get filled in, so a small bite every
// run converges without ever dominating one.
//
// Lower than the old phash-only limit (300) because each row now also
// transfers real image bytes into memory and into a bytea UPDATE, not just
// a hash computation over already-fetched bytes.
//
// Raised from 200/45s after auditing Alloy Ops (a 60+ location shared
// account, ~2,900 creative assets): the backlog was large enough that the
// original budget couldn't keep pace with new staleness accruing between
// syncs — some rows sat 30+ days without ever getting bytes. Same class of
// scale-tuning as Omega's STALE_THUMBNAIL_BACKFILL_LIMIT bump (500→1500).
const THUMBNAIL_BYTES_BACKFILL_LIMIT = 500;
const THUMBNAIL_BYTES_BACKFILL_BUDGET_MS = 120_000;
// Bytes, once downloaded, don't expire the way a signed Meta CDN URL does
// (~4 days) — so this window is much longer than THUMBNAIL_STALE_DAYS
// (which only refreshes the URL itself). Re-fetching this rarely is purely
// to pick up the rare case where Meta's underlying creative image changes
// under a still-running ad.
const THUMBNAIL_BYTES_STALE_DAYS = 30;
// End-of-syncCreatives pass for running ads' creatives that have no stored
// preview at all (see storeActivePreviews). Deliberately small: it only
// covers what the backfill above didn't get to, and adds at most this much
// time to an account's nightly sync.
const ACTIVE_PREVIEW_PASS_LIMIT = 200;
const ACTIVE_PREVIEW_PASS_BUDGET_MS = 60_000;
// Late pass for preview rows the backfill didn't reach (see
// storeBackfillLeftovers). Adds at most this much per account per sync.
const THUMBNAIL_BYTES_LATE_BUDGET_MS = 90_000;
// Meta's own link-preview/creative thumbnail URLs (link_data.picture, a
// video's poster `picture` field) are frequently tiny — 64x64 for images,
// 160-360px for video posters — because they're built for Ads Manager's
// list view, not for a full-size crop. deriveAssets() has no way to know
// this in advance (Meta doesn't expose width/height on those fields), so
// this block re-resolves anything that comes back narrower than this via
// adimages (images) or /{video}/thumbnails (videos), the same fix
// _preview_upgrade.ts applies as a one-off backfill — folded in here so a
// newly-synced creative never lands low-res in the first place instead of
// needing that script re-run periodically.
const THUMBNAIL_MIN_WIDTH = 600;

export interface SyncAccountResult {
  accountId: string;
  entitiesUpserted: number;
  daysSynced: number;
  newEarliestDate: string | null;
  error: string | null;
}

interface BmConnectionRow {
  token_enc: string;
  account_ids: string[];
}

async function tokenForAccountId(accountId: string): Promise<string> {
  const rows = await query<BmConnectionRow>(
    `SELECT token_enc, account_ids FROM agency_bm_connections WHERE $1 = ANY(account_ids) LIMIT 1`,
    [accountId]
  );
  if (rows.length === 0) throw new Error(`No Meta connection found for ad account ${accountId}`);
  return decrypt(rows[0].token_enc);
}

// Meta's "too many rows" row-cap error (error_subcode 1487534) and its
// "request timed out" error (error_subcode 1504018, error_user_msg "Please
// try a smaller date range, fetch less data, or use async jobs") are both
// NOT transient (Meta marks is_transient: false) — retrying with backoff
// never helps, the only fix is a narrower request. Both surface the same
// underlying problem (one request asking for too much at once) and share
// the same fix (halve the campaign batch), so both are classified together
// here. Callers that can retry with a smaller batch (see
// fetchInsightsChunkWithRowCapFallback) catch this specifically; everything
// else just fails the sync run same as any other hard error.
const TOO_MUCH_DATA_SUBCODES = new Set([1487534, 1504018]);
// A THIRD shape of the same underlying problem: plain code:1 with no
// subcode at all, message "Please reduce the amount of data you're asking
// for, then retry your request" — seen live on AF Regional Omega's DCO
// breakdown fetch (no campaign-batching existed on that path until this
// fix), where it failed identically on every retry across many separate
// "Sync now"/range-sync attempts because the request was genuinely too
// large every single time, not rate-limited. Detected by message text
// since there's no subcode to key off; classified as a RowCapError the
// same as the subcode-based variants above so it gets the same
// halve-and-retry treatment instead of being blindly retried unchanged.
const TOO_MUCH_DATA_MESSAGE = /reduce the amount of data/i;
class RowCapError extends Error {
  constructor(message: string) { super(message); this.name = 'RowCapError'; }
}

// ── Retry/paging helper — base policy matches fetchAll() in creatives/route.ts
// and the inline loop in asset-breakdown/route.ts (3 attempts, transient-code
// detection, 800ms×attempt backoff). Additionally, since this is a patient
// background job (not a request a user is staring at), rate-limit errors
// (code 17 — "Ad Account Has Too Many API Calls"/"User request limit
// reached") get a longer, more patient retry: Meta's own guidance is "wait a
// bit and try again," and the live dashboard's humanizeMetaError() already
// documents code 17 as "recoverable, retryable" — this sync module can
// afford to actually wait instead of surfacing it to a user immediately.
// Per-attempt cap on a single fetch() call. Meta normally responds in
// seconds even for huge accounts (the multi-minute cost on Omega-sized
// accounts comes from PAGE COUNT, not any one page hanging) — this exists
// to catch a connection that never resolves at all (seen in prod: a sync
// run sat at "running" for 20+ minutes with zero progress, zero logged
// error, because the bare fetch() below has no timeout and Meta
// occasionally accepts a connection without ever completing the response).
// A hung request now aborts and falls into the same networkErr retry path
// as any other transient failure, instead of blocking the sync forever.
const FETCH_TIMEOUT_MS = 30_000;

async function fetchMetaWithRetry<T>(url: URL | string, followPaging = true, deadline?: number): Promise<T[]> {
  const out: T[] = [];
  let next: string | null = url.toString();
  let safety = 50;
  let isFirstPage = true;
  while (next && safety-- > 0) {
    // A single page's own rate-limit retry can burn up to ~5 minutes (6
    // attempts, 20s×attempt backoff) — on a huge account's paginated
    // /adsets or /ads call, dozens of pages hitting this back-to-back can
    // consume an entire sync run before syncInsights/syncCreatives ever
    // get a turn. Stop paginating (keep what's collected) once the
    // deadline passes, same posture as any other mid-pagination failure.
    if (deadline !== undefined && Date.now() > deadline && !isFirstPage) break;
    let json: { data?: T[]; error?: { message?: string; code?: number; error_subcode?: number; error_user_title?: string }; paging?: { next?: string } } | undefined;
    let networkErr: unknown;
    const MAX_ATTEMPTS = 6;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      networkErr = undefined;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(next, { signal: controller.signal });
        json = await res.json();
      } catch (e) {
        // Network failure, timeout abort, or a non-JSON/truncated body (e.g.
        // a dropped connection on a very large response) — not a Meta-shaped
        // error, so it wouldn't otherwise hit the retry logic below. Treat
        // as transient (a timeout here is presumptively a hung connection,
        // not a slow-but-alive one — see FETCH_TIMEOUT_MS above).
        networkErr = e;
        json = undefined;
        if (attempt < MAX_ATTEMPTS - 1) { await new Promise(r => setTimeout(r, 800 * (attempt + 1))); continue; }
        break;
      } finally {
        clearTimeout(timer);
      }
      const err = json?.error;
      if (!err) break;
      const title = (err.error_user_title || '').toLowerCase();
      // code 17 = "Ad Account Has Too Many API Calls" / "User request limit
      // reached"; code 4 = "Application request limit reached" (app-wide
      // budget, distinct from the per-account 17/80004 limits — confirmed
      // live 2026-09-01 with is_transient:true in Meta's own response, yet
      // previously NOT in this transient set at all, so it hard-failed on
      // the very first attempt with zero backoff); code 80004 (error_subcode
      // 2446079) = "There have been too many calls to this ad-account" —
      // same family as 17 in effect, just a different code Meta uses for it
      // on some endpoints (seen live on /ads during a creatives sync).
      const rateLimited = err.code === 17 || err.code === 4 || err.code === 80004;
      // A code:1 "reduce the amount of data" response will fail identically
      // no matter how many times the SAME request is retried — it's not
      // rate limiting, the payload is genuinely too large. Don't burn
      // retry attempts on it here; let it fall through to the RowCapError
      // classification below immediately so a caller that can shrink the
      // request (fetchInsightsChunkWithRowCapFallback and the DCO
      // breakdown fetch) gets the chance to, instead of 6 identical
      // attempts guaranteeing 6 identical failures.
      const tooMuchData = err.code === 1 && TOO_MUCH_DATA_MESSAGE.test(err.message || '');
      const transient = !tooMuchData && (err.code === 1 || err.code === 2 || rateLimited || title.includes('unknown error') || title.includes('temporarily'));
      if (!transient || attempt === MAX_ATTEMPTS - 1) break;
      await new Promise(r => setTimeout(r, rateLimited ? 20_000 * (attempt + 1) : 800 * (attempt + 1)));
    }
    if (networkErr && !json) {
      const scrubbed = String(next).replace(/access_token=[^&]+/, 'access_token=REDACTED');
      const msg = networkErr instanceof Error ? networkErr.message : 'Network error';
      console.error('[META-SYNC-ERR]', JSON.stringify({ url: scrubbed, error: { message: msg }, page: isFirstPage ? 'first' : 'mid' }));
      if (isFirstPage) throw new Error(msg);
      return out; // mid-pagination failure: keep what we have
    }
    if (json?.error) {
      const scrubbed = String(next).replace(/access_token=[^&]+/, 'access_token=REDACTED');
      console.error('[META-SYNC-ERR]', JSON.stringify({ url: scrubbed, error: json.error, page: isFirstPage ? 'first' : 'mid' }));
      if (isFirstPage) {
        const isSubcodeRowCap = json.error.error_subcode !== undefined && TOO_MUCH_DATA_SUBCODES.has(json.error.error_subcode);
        const isMessageRowCap = json.error.code === 1 && TOO_MUCH_DATA_MESSAGE.test(json.error.message || '');
        if (isSubcodeRowCap || isMessageRowCap) {
          throw new RowCapError(json.error.message || 'Too many rows');
        }
        throw new Error(json.error.message || 'Meta API error');
      }
      return out; // mid-pagination failure: keep what we have, same posture as the live routes
    }
    if (Array.isArray(json?.data)) out.push(...json!.data!);
    next = followPaging ? (json?.paging?.next || null) : null;
    isFirstPage = false;
  }
  return out;
}

function fmtDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return fmtDate(dt);
}

function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

// Yesterday in the account's own timezone — same "floor at yesterday"
// convention used everywhere else in this codebase.
async function yesterdayForAccount(accountId: string, token: string): Promise<string> {
  let timezone = 'UTC';
  try {
    const u = new URL(`${GRAPH}/act_${accountId}`);
    u.searchParams.set('fields', 'timezone_name');
    u.searchParams.set('access_token', token);
    // This runs first, ahead of everything else in a sync — a hang here
    // (not just a rejection) would block the whole run before it starts.
    // Same FETCH_TIMEOUT_MS guard as fetchMetaWithRetry.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(u.toString(), { signal: controller.signal });
      const json = await res.json() as { timezone_name?: string };
      if (json.timezone_name) timezone = json.timezone_name;
    } finally {
      clearTimeout(timer);
    }
  } catch { /* fall back to UTC */ }
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const y = Number(parts.find(p => p.type === 'year')?.value);
  const m = Number(parts.find(p => p.type === 'month')?.value);
  const d = Number(parts.find(p => p.type === 'day')?.value);
  const today = new Date(y, m - 1, d);
  today.setDate(today.getDate() - 1);
  return fmtDate(today);
}

function floorDateFrom(yesterday: string): string {
  const [y, m, d] = yesterday.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  // Uses the same setMonth() call as the live dashboard's "Maximum" preset
  // (DashboardClient.tsx, _dpPresetRange('maximum')) so cached mode's oldest
  // available day is meant to match what "Maximum" already shows live today.
  dt.setMonth(dt.getMonth() - BACKFILL_MONTHS);
  // Meta rejects an insights time_range whose `since` sits exactly 37 months
  // back with "(#3018) start date ... cannot be beyond 37 months" — Meta
  // measures the 37-month boundary from *today*, not from yesterday, so a
  // request built from yesterday - 37mo lands exactly on (or past) the edge.
  // Pad one extra day inside the boundary; negligible versus 37 months of
  // history, and far simpler than trying to replicate Meta's exact boundary
  // arithmetic (which the live route also implicitly avoids by only ever
  // chunking a narrower window per request, never hitting this edge).
  dt.setDate(dt.getDate() + 1);
  return fmtDate(dt);
}

function monthStart(dateStr: string): string {
  const [y, m] = dateStr.split('-').map(Number);
  return `${y}-${String(m).padStart(2, '0')}-01`;
}

// Total whole-plus-partial calendar months spanned by [floorDate, yesterday]
// — the fixed denominator for "N of M months backfilled" progress display.
// Pure date math, no query: recomputed the same way on every read, so it
// can never drift from what the backfill loop below is actually walking.
function monthsInRange(floorDate: string, yesterday: string): number {
  const [fy, fm] = floorDate.split('-').map(Number);
  const [yy, ym] = yesterday.split('-').map(Number);
  return (yy - fy) * 12 + (ym - fm) + 1;
}

function chunkRange(since: string, until: string, chunkDays: number): { since: string; until: string }[] {
  const chunks: { since: string; until: string }[] = [];
  let cursor = since;
  while (daysBetween(cursor, until) >= 0) {
    const chunkEndCandidate = addDays(cursor, chunkDays - 1);
    // Use the candidate end unless it would overshoot past `until`.
    const chunkEnd = daysBetween(chunkEndCandidate, until) < 0 ? until : chunkEndCandidate;
    chunks.push({ since: cursor, until: chunkEnd });
    cursor = addDays(chunkEnd, 1);
  }
  return chunks;
}

// Bounded-concurrency runner — same shape as runPooled() in DashboardClient.tsx.
// `deadline` (epoch ms) lets a caller with a time budget stop PICKING UP new
// items once it passes — in-flight work still finishes, so no partial write
// is left dangling, but no new (potentially very slow) unit starts. Needed
// because a single unit here can itself be an expensive multi-minute call
// on a huge account (see fetchInsightsChunkWithRowCapFallback's per-batch
// rate-limit retries) — checking a time budget only BETWEEN whole months
// (see syncInsights/syncCreatives) isn't fine-grained enough to bound a
// month whose own chunks are individually slow.
async function runPooled<T>(items: T[], limit: number, worker: (item: T) => Promise<void>, deadline?: number): Promise<void> {
  let idx = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      if (deadline !== undefined && Date.now() > deadline) return;
      const my = idx++;
      await worker(items[my]);
      await new Promise(r => setTimeout(r, 250));
    }
  });
  await Promise.all(runners);
}

// ── Concurrency guard ────────────────────────────────────────────────────
async function claimSync(accountId: string): Promise<boolean> {
  const rows = await query<{ account_id: string }>(
    `INSERT INTO agency_meta_sync_state (account_id, status, last_run_started_at)
     VALUES ($1, 'running', now())
     ON CONFLICT (account_id) DO UPDATE
       SET status = 'running', last_run_started_at = now()
       WHERE agency_meta_sync_state.status != 'running'
          OR agency_meta_sync_state.last_run_started_at < now() - interval '30 minutes'
     RETURNING account_id`,
    [accountId]
  );
  return rows.length > 0;
}

async function finishSync(accountId: string, opts: { success: boolean; error?: string }): Promise<void> {
  if (opts.success) {
    await query(
      `UPDATE agency_meta_sync_state SET status = 'idle', last_synced_at = now(), last_error = NULL, updated_at = now() WHERE account_id = $1`,
      [accountId]
    );
  } else {
    await query(
      `UPDATE agency_meta_sync_state SET status = 'error', last_error = $2, updated_at = now() WHERE account_id = $1`,
      [accountId, opts.error || 'Unknown error']
    );
  }
}

// ── Step 1: entity refresh (campaigns/adsets/ads) ───────────────────────
interface EntityRow { id: string; name?: string; effective_status?: string; campaign?: { id?: string; name?: string }; adset?: { id?: string; name?: string }; created_time?: string; optimization_goal?: string }

// Batch size for unnest()-array upserts. Large enough to collapse thousands
// of rows into a handful of round-trips, small enough to keep each query's
// parameter arrays and payload reasonable. Postgres has no hard row-count
// limit here (unlike Meta's API), this is purely about keeping individual
// statements a sane size.
const DB_BATCH_SIZE = 500;

function chunkArrayGeneric<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export async function syncEntities(accountId: string, token: string): Promise<number> {
  let upserted = 0;
  const deadline = Date.now() + ENTITIES_BUDGET_MS;
  const levels: { level: 'campaign' | 'adset' | 'ad'; path: string; fields: string }[] = [
    { level: 'campaign', path: 'campaigns', fields: 'id,name,effective_status,created_time' },
    { level: 'adset', path: 'adsets', fields: 'id,name,effective_status,campaign{id,name},optimization_goal' },
    { level: 'ad', path: 'ads', fields: 'id,name,effective_status,campaign{id,name},adset{id,name}' },
  ];
  // TEMP-DIAG: checkpoint logging to pinpoint an intermittent stall on
  // large accounts (Omega: ~8k campaigns) — status stays "running" for
  // 20-45+ min with no DB writes and no error, even with the fetch and DB
  // timeouts in place. Remove once the stall's location is confirmed.
  console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncEntities:start' }));
  for (const lvl of levels) {
    const u = new URL(`${GRAPH}/act_${accountId}/${lvl.path}`);
    u.searchParams.set('fields', lvl.fields);
    u.searchParams.set('limit', '500');
    u.searchParams.set('filtering', JSON.stringify([{ field: 'effective_status', operator: 'IN', value: ALL_STATUSES }]));
    u.searchParams.set('access_token', token);
    console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncEntities:fetch:start', level: lvl.level }));
    const rows = await fetchMetaWithRetry<EntityRow>(u, true, deadline);
    console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncEntities:fetch:done', level: lvl.level, rows: rows.length }));
    const valid = rows.filter(r => !!r.id);

    // Batched upsert via unnest() — one round-trip per DB_BATCH_SIZE rows
    // instead of one per row. On large accounts (Omega alone has ~58k
    // entities) row-by-row upserts generate enough Postgres log/checkpoint
    // activity to trip Railway's per-second log-rate cap; batching collapses
    // that by 2-3 orders of magnitude.
    let batchNum = 0;
    for (const batch of chunkArrayGeneric(valid, DB_BATCH_SIZE)) {
      batchNum++;
      const entityIds = batch.map(r => r.id);
      const names = batch.map(r => r.name || '');
      const campaignIds = batch.map(r => lvl.level === 'campaign' ? r.id : (r.campaign?.id || null));
      const campaignNames = batch.map(r => lvl.level === 'campaign' ? (r.name || '') : (r.campaign?.name || null));
      const adsetIds = batch.map(r => lvl.level === 'ad' ? (r.adset?.id || null) : (lvl.level === 'adset' ? r.id : null));
      const adsetNames = batch.map(r => lvl.level === 'ad' ? (r.adset?.name || null) : (lvl.level === 'adset' ? (r.name || '') : null));
      const statuses = batch.map(r => r.effective_status || 'UNKNOWN');
      const createdTimes = batch.map(r => lvl.level === 'campaign' ? (r.created_time || null) : null);
      const optimizationGoals = batch.map(r => lvl.level === 'adset' ? (r.optimization_goal || null) : null);
      // Marketer module: offer token parsed from the campaign name (pure
      // string work, see lib/offers.ts). Null for non-convention names.
      const offerTokens = batch.map(r => lvl.level === 'campaign' ? parseOfferFromCampaignName(r.name || '') : null);

      console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncEntities:upsert:start', level: lvl.level, batchNum, batchSize: batch.length }));
      await query(
        `INSERT INTO meta_entities (account_id, level, entity_id, name, campaign_id, campaign_name, adset_id, adset_name, effective_status, created_time, optimization_goal, offer_token, updated_at)
         SELECT $1, $2, entity_id, name, campaign_id, campaign_name, adset_id, adset_name, effective_status, created_time::timestamptz, optimization_goal, offer_token, now()
         FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[], $11::text[], $12::text[])
           AS t(entity_id, name, campaign_id, campaign_name, adset_id, adset_name, effective_status, created_time, optimization_goal, offer_token)
         ON CONFLICT (account_id, level, entity_id) DO UPDATE SET
           name = EXCLUDED.name, campaign_id = EXCLUDED.campaign_id, campaign_name = EXCLUDED.campaign_name,
           adset_id = EXCLUDED.adset_id, adset_name = EXCLUDED.adset_name,
           effective_status = EXCLUDED.effective_status,
           created_time = COALESCE(EXCLUDED.created_time, meta_entities.created_time),
           optimization_goal = COALESCE(EXCLUDED.optimization_goal, meta_entities.optimization_goal),
           offer_token = COALESCE(EXCLUDED.offer_token, meta_entities.offer_token),
           updated_at = now()`,
        [accountId, lvl.level, entityIds, names, campaignIds, campaignNames, adsetIds, adsetNames, statuses, createdTimes, optimizationGoals, offerTokens]
      );
      console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncEntities:upsert:done', level: lvl.level, batchNum }));
      upserted += batch.length;
    }
  }
  console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncEntities:done', upserted }));
  invalidateResultsRules(accountId);
  // Marketer module: campaign -> client attribution depends on the campaign
  // names just written. Best-effort — a failure here must never fail the
  // entity sync itself.
  try {
    await refreshCampaignAttribution(accountId);
  } catch (err) {
    console.error('[META-SYNC-ERR]', JSON.stringify({ accountId, step: 'attribution', error: err instanceof Error ? err.message : String(err) }));
  }
  return upserted;
}

// ── Ads Manager "Results" rule ─────────────────────────────────────────
// For these accounts the cached `results` reproduce Ads Manager's Results
// column campaign for campaign, instead of the pixel-or-form heuristic in
// resolveResultsFromActions: Results = Meta's combined `lead` action
// (pixel + form). Scoped by account because it changes every Meta-sourced
// Leads/CPL figure and needs a full results re-sync when an account is
// added; the user's instruction was Omega + the other Anytime Fitness
// accounts, not the Canada ones and not Alloy / non-AF.
//
// There used to be a second branch here: campaigns whose ad sets all
// optimise for LEAD_GENERATION and that were created on/after
// FORM_ONLY_CREATED_CUTOFF stored onsite_conversion.lead_grouped only
// ("Leads (form)"), dropping the campaign's pixel leads. Reverse-engineered
// 2026-09-22 from one Omega export and WITHDRAWN 2026-10-19: it is wrong,
// and badly so. Measured against the user's own five Ads Manager exports
// for Sep 1–30 2026, per campaign across all 186 Omega campaigns, Results
// equals combined `lead` for 183 and onsite-only for 2. The branch was
// tagging 208 of Omega's 217 campaigns 'form' and discarding 2,371 pixel
// leads, so the Anytime Fitness Corporate dashboard read 4,000 leads where
// the exports totalled 6,195 — the whole 2,195 gap. The other four
// accounts matched only because they had no pixel leads that month
// (lead == onsite), which is also why the original reverse-engineering
// looked clean. No date cutoff can rescue it: the affected campaigns are
// all LEAD_GENERATION and were created after any plausible cutoff.
//
// So every campaign in scope resolves to 'lead' unless a row in
// meta_campaign_results_override names it. Five candidate discriminators were
// tested against the user's Sep 2026 exports (the `Result type` column is
// ground truth) and every one of them fails on the same 182 campaigns:
//   optimization_goal  — the "Leads" cohort is all LEAD_GENERATION too
//   created_time       — form 07-31..09-28 vs "Leads" 08-27..09-15, overlapping
//   objective          — OUTCOME_LEADS for all 197
//   destination_type   — ON_AD for 12/12 form AND 182/184 "Leads"
//   promoted_object    — page for 12/12 form AND 182/184 "Leads"
// The two groups are configured identically, so Ads Manager's label is simply
// not derivable here. Do not reintroduce a heuristic; add an override row.
// The account list lives in lib/resultsBasis.ts because the read path shares it.
type ResultsRule = 'form' | 'lead';
interface ResultsRules { byCampaign: Map<string, ResultsRule>; byAd: Map<string, ResultsRule> }
const RESULTS_RULES_TTL_MS = 15 * 60_000;
const _resultsRulesCache = new Map<string, { expires: number; rules: ResultsRules }>();

export function invalidateResultsRules(accountId: string): void { _resultsRulesCache.delete(accountId); }

// null = account not in scope, caller keeps resolveResultsFromActions.
// In-scope campaigns resolve to 'lead' (combined pixel + form) unless an
// override row names them — see the withdrawn form-only branch above.
export async function getResultsRules(accountId: string): Promise<ResultsRules | null> {
  if (!usesAdsManagerBasis(accountId)) return null;
  const hit = _resultsRulesCache.get(accountId);
  if (hit && hit.expires > Date.now()) return hit.rules;
  // Only the overridden campaigns go in the maps; every call site resolves a
  // miss to 'lead', which is the default. That keeps this off the three
  // full-table entity scans the old classifier did per sync (~8,400 campaigns
  // + 20,000 ad sets on Omega alone) — an override list is a handful of rows.
  const rules: ResultsRules = { byCampaign: new Map(), byAd: new Map() };
  const overrides = await query<{ campaign_id: string; rule: ResultsRule }>(
    `SELECT campaign_id, rule FROM meta_campaign_results_override WHERE account_id = $1`, [accountId]
  ).catch(() => [] as { campaign_id: string; rule: ResultsRule }[]);
  if (overrides.length) {
    for (const o of overrides) rules.byCampaign.set(o.campaign_id, o.rule);
    // The creatives breakdown resolves by ad id, so fan the campaign's rule
    // out to its ads. Scoped to the overridden campaigns, not the whole account.
    const ads = await query<{ entity_id: string; campaign_id: string | null }>(
      `SELECT entity_id, campaign_id FROM meta_entities
       WHERE account_id = $1 AND level = 'ad' AND campaign_id = ANY($2)`,
      [accountId, overrides.map(o => o.campaign_id)]
    ).catch(() => [] as { entity_id: string; campaign_id: string | null }[]);
    for (const a of ads) {
      const r = a.campaign_id && rules.byCampaign.get(a.campaign_id);
      if (r) rules.byAd.set(a.entity_id, r);
    }
  }
  _resultsRulesCache.set(accountId, { expires: Date.now() + RESULTS_RULES_TTL_MS, rules });
  return rules;
}

export function resultsUnderRule(actions: { action_type: string; value: string }[] | undefined, rule: ResultsRule): number {
  const wanted = rule === 'form' ? ONSITE_LEAD_ACTION : COMBINED_LEAD_ACTION;
  const hit = (actions || []).find(a => a.action_type === wanted);
  return hit ? (parseInt(hit.value || '0', 10) || 0) : 0;
}

// ── Step 2: daily insights backfill + top-up ────────────────────────────
interface InsightRow {
  campaign_id?: string; campaign_name?: string;
  adset_id?: string; adset_name?: string;
  ad_id?: string; ad_name?: string;
  reach?: string; impressions?: string; spend?: string; inline_link_clicks?: string;
  actions?: { action_type: string; value: string }[];
  // Ads Manager's own Results column. `indicator` is the action it chose
  // ("actions:lead", "actions:offsite_conversion.fb_pixel_lead", ...) and
  // matches the `Result type` column of a BM export exactly; `values[0].value`
  // matches its `Results`. Campaign level only — see resultsIndicator below.
  results?: { indicator?: string; values?: { value?: string }[] }[];
  date_start?: string;
}

// The two lead actions this sync can count. `lead` is Meta's combined figure
// (pixel + form) and is what every stored `results` value uses; onsite-only is
// reachable solely through a meta_campaign_results_override row.
const ONSITE_LEAD_ACTION = 'onsite_conversion.lead_grouped';
const COMBINED_LEAD_ACTION = 'lead';

// DISABLED 2026-10-19 — do not switch on without re-reading this.
// `fields=results` reports on Meta's DEFAULT attribution window (its payload
// says so: "attribution_windows":["default"]) and ignores the
// action_attribution_windows=["7d_click","1d_view","1d_ev"] this sync requests
// for `actions`. So its value is drawn from a narrower window than every other
// metric we store, and using it lowered Omega's Sep 21-29 by 44-88 leads a day
// (-604 for the range) against live, while days written by the previous code
// matched exactly. Probing a single campaign unfiltered hid this because that
// probe requested no attribution windows either, so both numbers were
// "default" and agreed (92 == 92).
// To revisit: find out whether `results` can be requested with explicit
// attribution windows. If it cannot, it is unusable here regardless of how
// well its `indicator` matches Ads Manager's Result type, because parity on
// one column is not worth an inconsistent attribution basis.
const USE_META_RESULTS_FIELD = false;

function resultsIndicator(r: InsightRow): string | null {
  return r.results?.[0]?.indicator || null;
}
// "actions:lead" -> "lead". Anything not under the actions: namespace is left
// alone rather than guessed at, so an unfamiliar indicator falls back instead
// of silently resolving to 0.
function indicatorActionType(indicator: string | null): string | null {
  if (!indicator) return null;
  return indicator.startsWith('actions:') ? indicator.slice('actions:'.length) || null : null;
}
function metaResultsValue(r: InsightRow): number | null {
  const raw = r.results?.[0]?.values?.[0]?.value;
  if (raw === undefined || raw === null) return null;
  return parseInt(raw, 10) || 0;
}
function actionValue(actions: InsightRow['actions'], actionType: string): number {
  const hit = (actions || []).find(a => a.action_type === actionType);
  return hit ? (parseInt(hit.value || '0', 10) || 0) : 0;
}

// Campaign IDs for this account, read from meta_entities (populated by
// syncEntities earlier in the same run). Insights requests are batched per
// campaign group (see CAMPAIGN_BATCH_SIZE) rather than fetched account-wide,
// since very large accounts (thousands of campaigns/adsets/ads — the actual
// case that motivated this) can trip Meta's row cap even at a 3-day window
// when every campaign's adsets/ads are requested in one call. Batching by
// campaign directly targets the thing driving the row count, unlike
// splitting by date (which doesn't help when the cap is really "too many
// entities per request", not "too many days").
//
// ARCHIVED-campaign filtering: an account that's been running for years
// accumulates ARCHIVED campaigns that vastly outnumber the ones still worth
// querying (Omega: 7,622 ARCHIVED vs. 149 ACTIVE + 228 PAUSED out of 7,999
// total) — every one of those still gets batched into CAMPAIGN_BATCH_SIZE
// groups and queried on every single sync, which is what made even a
// 16-day range sync take 400+ sequential campaign-batches per chunk.
// meta_entities has no campaign start/end date to filter by relevance
// precisely, so this uses the requested range's year as a coarse proxy:
// a range entirely BEFORE the current year skips ARCHIVED campaigns
// (their historical data, if any, was already captured by an earlier
// sync covering that period) — a range touching the current year (or
// later) still includes everyone, since an archived campaign can easily
// have real spend from earlier this year that hasn't synced yet.
async function campaignIdsForAccount(accountId: string, range?: { since: string; until: string }): Promise<string[]> {
  const currentYear = new Date().getFullYear();
  const rangeIsPastYearsOnly = range ? new Date(range.until + 'T00:00:00').getFullYear() < currentYear : false;
  const rows = rangeIsPastYearsOnly
    ? await query<{ entity_id: string }>(
        `SELECT entity_id FROM meta_entities WHERE account_id = $1 AND level = 'campaign' AND effective_status != 'ARCHIVED'`,
        [accountId]
      )
    : await query<{ entity_id: string }>(
        `SELECT entity_id FROM meta_entities WHERE account_id = $1 AND level = 'campaign'`,
        [accountId]
      );
  return rows.map(r => r.entity_id);
}

// Batches Omega-sized accounts (~159 campaigns) into ~8 requests per chunk
// instead of one unfiltered account-wide call — small enough that the
// campaign.id IN [...] filter's URL stays well under any GET length limit
// even at level=ad (200 campaigns' worth of IDs measured empirically over
// 4KB, which triggered malformed/truncated responses). The halving fallback
// in fetchInsightsChunkWithRowCapFallback shrinks further, per-batch, only
// for accounts that still trip the row cap at this size.
const CAMPAIGN_BATCH_SIZE = 20;

function chunkArray<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function fetchInsightsChunk(accountId: string, token: string, level: 'campaign' | 'adset' | 'ad', since: string, until: string, campaignIds: string[] | null): Promise<InsightRow[]> {
  const fieldsByLevel = {
    // `results` is requested at campaign level only: Meta does not serve it at
    // ad-set or ad level (verified — absent on every row, including form ads
    // with 4 and 18 leads), so those levels inherit the campaign's indicator.
    campaign: 'campaign_id,campaign_name,reach,impressions,spend,inline_link_clicks,actions,results',
    adset: 'adset_id,adset_name,campaign_id,campaign_name,reach,impressions,spend,inline_link_clicks,actions',
    ad: 'ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,reach,impressions,spend,inline_link_clicks,actions',
  };
  const statusField = { campaign: 'campaign.effective_status', adset: 'adset.effective_status', ad: 'ad.effective_status' }[level];

  const filtering: { field: string; operator: string; value: string | string[] }[] = [
    { field: statusField, operator: 'IN', value: ALL_STATUSES },
  ];
  if (campaignIds) filtering.push({ field: 'campaign.id', operator: 'IN', value: campaignIds });

  const u = new URL(`${GRAPH}/act_${accountId}/insights`);
  u.searchParams.set('fields', fieldsByLevel[level]);
  u.searchParams.set('level', level);
  u.searchParams.set('time_range', JSON.stringify({ since, until }));
  u.searchParams.set('time_increment', '1');
  u.searchParams.set('limit', '500');
  u.searchParams.set('action_attribution_windows', ATTRIBUTION_WINDOWS);
  u.searchParams.set('filtering', JSON.stringify(filtering));
  u.searchParams.set('access_token', token);

  return fetchMetaWithRetry<InsightRow>(u);
}

/**
 * One day's campaign numbers straight from Meta, with leads counted as the sync
 * counts them (persistInsightRows), but nothing saved. For "today so far"
 * (lib/liveToday.ts): a part day must not reach meta_daily_insights.
 */
export async function fetchLiveCampaignDay(accountId: string, day: string): Promise<{ campaign: string; spend: number; leads: number }[]> {
  const [token, rules] = await Promise.all([tokenForAccountId(accountId), getResultsRules(accountId)]);
  const rows = await fetchInsightsChunk(accountId, token, 'campaign', day, day, null);
  return rows.map(r => ({
    campaign: r.campaign_name || '', spend: parseFloat(r.spend || '0') || 0,
    leads: rules ? resultsUnderRule(r.actions, rules.byCampaign.get(r.campaign_id || '') ?? 'lead') : resolveResultsFromActions(r.actions, r.campaign_name),
  }));
}

// Batches by campaign group first (CAMPAIGN_BATCH_SIZE at a time); if a
// batch still trips the row cap (error_subcode 1487534 — NOT transient,
// retrying never helps), halve the batch down to single campaigns before
// giving up on that one campaign's data for this chunk. campaignIds is null
// for accounts too small to have any campaigns yet (defensive — shouldn't
// happen since syncEntities always runs first) or when batching is skipped
// entirely for small campaign counts.
// Generic over row shape so fetchBreakdownChunkWithRowCapFallback (below)
// can reuse the same result shape for BreakdownRow instead of InsightRow.
interface RowCapFallbackResult<T> {
  rows: T[];
  /** True if any campaign's data was skipped because the row cap persisted
   * even at single-campaign granularity. Callers must NOT treat the range
   * this chunk belongs to as fully backfilled when this is true. */
  hadGaps: boolean;
}

async function fetchInsightsChunkWithRowCapFallback(accountId: string, token: string, level: 'campaign' | 'adset' | 'ad', since: string, until: string, campaignIds: string[], deadline?: number): Promise<RowCapFallbackResult<InsightRow>> {
  const out: InsightRow[] = [];
  let hadGaps = false;
  const batches = chunkArray(campaignIds, CAMPAIGN_BATCH_SIZE);
  for (const batch of batches) {
    // A huge account can have hundreds of sequential batches per chunk,
    // each potentially burning minutes in fetchMetaWithRetry's own
    // rate-limit backoff — without this check, one chunk on one account
    // could overshoot the caller's time budget by tens of minutes even
    // though runPooled itself stops picking up NEW chunks at the deadline
    // (this loop is a single already-in-flight unit runPooled can't see
    // inside of). Treat whatever's left as a gap, same as any other
    // skipped batch, so it's retried on the next sync.
    if (deadline !== undefined && Date.now() > deadline) { hadGaps = true; break; }
    try {
      out.push(...await fetchInsightsChunk(accountId, token, level, since, until, batch));
    } catch (err) {
      if (err instanceof RowCapError && batch.length > 1) {
        // Halve the batch and retry each half individually.
        const mid = Math.ceil(batch.length / 2);
        const halves = [batch.slice(0, mid), batch.slice(mid)];
        for (const half of halves) {
          const sub = await fetchInsightsChunkWithRowCapFallback(accountId, token, level, since, until, half, deadline);
          out.push(...sub.rows);
          if (sub.hadGaps) hadGaps = true;
        }
        continue;
      }
      // Any other hard failure for this one campaign-batch (row cap that
      // persists down to a single campaign, or a rate-limit/network error
      // that exhausted fetchMetaWithRetry's own retries) — treat as a gap
      // and move on to the next batch, rather than letting it propagate
      // and crash the whole chunk. A single stubborn batch out of hundreds
      // (a huge account like Omega can have 7,900+ campaigns, ~400
      // batches per chunk at CAMPAIGN_BATCH_SIZE=20) used to take down the
      // entire month's watermark-persist progress with it — real data from
      // every other batch in the chunk still landed in the DB via
      // syncInsightsChunk's writes, but the watermark could never advance
      // past a chunk that threw, since the exception killed the runPooled
      // Promise.all before that chunk's persistUpTo ever ran.
      const reason = err instanceof RowCapError ? 'row cap persists at single-campaign granularity' : (err instanceof Error ? err.message : 'unknown error');
      console.error('[META-SYNC-ERR]', JSON.stringify({ accountId, level, since, until, campaignId: batch[0], batchSize: batch.length, error: `skipping batch after failure: ${reason}` }));
      hadGaps = true;
    }
  }
  return { rows: out, hadGaps };
}

// Same campaign-batching + row-cap halving as fetchInsightsChunkWithRowCapFallback
// above, but for the DCO per-asset breakdown fetch (image_asset/video_asset).
// This call previously had NO campaign filtering or batching at all — one
// unbounded request for the account's whole breakdown in a date range — so
// on a large, high-volume window it hit Meta's row cap deterministically on
// every single attempt (confirmed live on AF Regional Omega: July 28-Aug 10
// stayed stuck across many repeated "Sync now"/range-sync retries, always
// the same rows, because retrying an oversized request unchanged can never
// succeed). Mirrors fetchInsightsChunkWithRowCapFallback's shape/behavior
// exactly, just with a different fields list and a `breakdown` dimension
// instead of `level`.
// Marketer module widened this from image/video to the copy-variant
// breakdowns (body_asset / title_asset / description_asset) — same
// endpoint, same row-cap behavior, just a different dimension.
type BreakdownKind = 'image_asset' | 'video_asset' | 'body_asset' | 'title_asset' | 'description_asset';

async function fetchBreakdownChunkWithRowCapFallback(accountId: string, token: string, breakdown: BreakdownKind, since: string, until: string, campaignIds: string[], deadline?: number): Promise<RowCapFallbackResult<BreakdownRow>> {
  const out: BreakdownRow[] = [];
  let hadGaps = false;
  const batches = chunkArray(campaignIds, CAMPAIGN_BATCH_SIZE);
  for (const batch of batches) {
    if (deadline !== undefined && Date.now() > deadline) { hadGaps = true; break; }
    try {
      const u = new URL(`${GRAPH}/act_${accountId}/insights`);
      u.searchParams.set('level', 'ad');
      u.searchParams.set('breakdowns', breakdown);
      // reach added 2026-09-15: confirmed live that Meta's Dynamic Creative
      // breakdowns (image_asset/video_asset) DO return a real per-asset
      // reach value — Meta's own docs list reach as one of the limited
      // fields these breakdowns support, we simply never requested it
      // before. Same day-level imprecision as every other reach number in
      // this app (a deduplicated unique-user count, not additive across
      // days) — left as-is rather than invent a different convention here.
      u.searchParams.set('fields', 'ad_id,campaign_name,spend,impressions,inline_link_clicks,reach,actions');
      u.searchParams.set('time_range', JSON.stringify({ since, until }));
      u.searchParams.set('time_increment', '1');
      u.searchParams.set('limit', '500');
      u.searchParams.set('action_attribution_windows', ATTRIBUTION_WINDOWS);
      u.searchParams.set('filtering', JSON.stringify([{ field: 'campaign.id', operator: 'IN', value: batch }]));
      u.searchParams.set('access_token', token);
      out.push(...await fetchMetaWithRetry<BreakdownRow>(u));
    } catch (err) {
      if (err instanceof RowCapError && batch.length > 1) {
        const mid = Math.ceil(batch.length / 2);
        const halves = [batch.slice(0, mid), batch.slice(mid)];
        for (const half of halves) {
          const sub = await fetchBreakdownChunkWithRowCapFallback(accountId, token, breakdown, since, until, half, deadline);
          out.push(...sub.rows);
          if (sub.hadGaps) hadGaps = true;
        }
        continue;
      }
      const reason = err instanceof RowCapError ? 'row cap persists at single-campaign granularity' : (err instanceof Error ? err.message : 'unknown error');
      console.error('[META-SYNC-ERR]', JSON.stringify({ accountId, breakdown, since, until, campaignId: batch[0], batchSize: batch.length, error: `skipping batch after failure: ${reason}` }));
      hadGaps = true;
    }
  }
  return { rows: out, hadGaps };
}

// A synchronous breakdown result is treated as truncated when it accounts
// for less than this share of the window's real account-level spend. Well
// under 1.0 on purpose: image+video breakdown rows legitimately fall short
// of account spend (ads with no asset rows, non-DCO ads), and each
// breakdown type only covers its own slice. This only needs to catch the
// pathological case — Omega's was 18% of account spend.
const BREAKDOWN_TRUNCATION_RATIO = 0.5;
const ASYNC_JOB_POLL_MS = 4_000;
const ASYNC_JOB_MAX_POLLS = 75;      // ~5 min ceiling per job

// Account-level spend for a window — the ground truth a breakdown result is
// checked against. Cached per (account, window) since several breakdown
// types ask about the same window. null = couldn't determine (never treated
// as evidence of truncation).
const _accountSpendCache = new Map<string, number | null>();
async function accountSpendForWindow(accountId: string, token: string, since: string, until: string, deadline?: number): Promise<number | null> {
  const key = `${accountId}|${since}|${until}`;
  const hit = _accountSpendCache.get(key);
  if (hit !== undefined) return hit;
  if (deadline !== undefined && Date.now() > deadline) return null;
  let value: number | null = null;
  try {
    const u = new URL(`${GRAPH}/act_${accountId}/insights`);
    u.searchParams.set('level', 'account');
    u.searchParams.set('fields', 'spend');
    u.searchParams.set('time_range', JSON.stringify({ since, until }));
    u.searchParams.set('access_token', token);
    const rows = await fetchMetaWithRetry<{ spend?: string }>(u, false, deadline);
    value = rows.length > 0 ? (parseFloat(rows[0].spend || '0') || 0) : 0;
  } catch {
    value = null; // a failed probe must not be read as "no spend"
  }
  if (_accountSpendCache.size > 500) _accountSpendCache.clear();
  _accountSpendCache.set(key, value);
  return value;
}

// Meta's async report jobs: POST the insights query, poll until the job
// completes, then page the finished report. Slower per call than a
// synchronous request, but it is the only way to get a complete result on
// accounts where the synchronous endpoint truncates (see the caller).
// Returns null when the job can't be completed, so the caller can fall
// back to whatever the synchronous path produced.
async function fetchBreakdownViaAsyncJob(accountId: string, token: string, breakdown: BreakdownKind, since: string, until: string, deadline?: number): Promise<BreakdownRow[] | null> {
  try {
    const body = new URLSearchParams({
      level: 'ad',
      breakdowns: breakdown,
      fields: 'ad_id,campaign_name,spend,impressions,inline_link_clicks,reach,actions',
      time_range: JSON.stringify({ since, until }),
      time_increment: '1',
      limit: '500',
      action_attribution_windows: ATTRIBUTION_WINDOWS,
      access_token: token,
    });
    const started = await (await fetch(`${GRAPH}/act_${accountId}/insights`, {
      method: 'POST', body, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })).json() as { report_run_id?: string; error?: { message?: string } };
    if (started.error || !started.report_run_id) {
      console.error('[META-SYNC-ERR]', JSON.stringify({ accountId, breakdown, since, until, error: `async job start failed: ${started.error?.message ?? 'no report_run_id'}` }));
      return null;
    }
    const runId = started.report_run_id;

    const giveUp = (why: string) => {
      console.error('[META-SYNC-ERR]', JSON.stringify({ accountId, breakdown, since, until, error: `async job ${why}` }));
      return null;
    };
    for (let i = 0; i < ASYNC_JOB_MAX_POLLS; i++) {
      if (deadline !== undefined && Date.now() > deadline) return giveUp('abandoned: sync deadline reached');
      await new Promise(r => setTimeout(r, ASYNC_JOB_POLL_MS));
      const u = new URL(`${GRAPH}/${runId}`);
      u.searchParams.set('fields', 'async_status,async_percent_completion');
      u.searchParams.set('access_token', token);
      const st = await (await fetch(u.toString(), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })).json() as { async_status?: string; error?: { message?: string } };
      if (st.error) return giveUp(`status poll failed: ${st.error.message ?? 'unknown'}`);
      if (st.async_status === 'Job Completed') break;
      if (st.async_status === 'Job Failed' || st.async_status === 'Job Skipped') return giveUp(st.async_status);
      if (i === ASYNC_JOB_MAX_POLLS - 1) return giveUp('still running after poll limit');
    }

    const results = new URL(`${GRAPH}/${runId}/insights`);
    results.searchParams.set('limit', '500');
    results.searchParams.set('access_token', token);
    return await fetchMetaWithRetry<BreakdownRow>(results, true, deadline);
  } catch (err) {
    console.error('[META-SYNC-ERR]', JSON.stringify({ accountId, breakdown, since, until, error: `async job failed: ${err instanceof Error ? err.message : String(err)}` }));
    return null;
  }
}

// Covers ARCHIVED campaigns' breakdown data, which fetchBreakdownChunkWithRowCapFallback
// structurally cannot reach: confirmed via direct Graph API testing (2026-08-22) that
// Meta's insights breakdown endpoint silently returns `{data: []}` for an ARCHIVED
// campaign's ad the moment ANY filtering clause is applied — campaign.id IN, ad.id IN,
// even combined with an explicit ad.effective_status filter listing every status
// including ARCHIVED — while the exact same (account, date range) with NO filtering at
// all returns that ad's real spend/impressions/image_asset data correctly. Root cause
// is unclear (undocumented Meta behavior), but the fix is straightforward: campaign.id
// filtering is simply not viable for archived campaigns, so this fetches unfiltered and
// relies on date-window narrowing (not campaign-ID halving, which doesn't apply here)
// as its row-cap defense. On AF Regional Omega, 94% of campaigns (7,737/8,198) are
// ARCHIVED, so this isn't a minor edge case — most historical months' breakdown data
// was silently unreachable until this existed.
// Whether a window needs fetchArchivedBreakdownChunkUnfiltered at all. That
// pass exists only for campaigns that are ARCHIVED now but spent in the
// window; when the stored campaign-level insights show such campaigns
// spent nothing there, the filtered pass already has every ad and the
// unfiltered pass is pure cost. On Omega it is worse than cost: a recent
// single day of video_asset exceeds Meta's row cap even unfiltered (and the
// async job's result paging fails the same way), so the pass errored every
// run and kept the chunk gapped. Campaign insights sync before breakdowns,
// so a window with no campaign rows at all (insights not synced that far
// back) still runs the pass, as before.
async function archivedBreakdownPassNeeded(accountId: string, since: string, until: string): Promise<boolean> {
  const [r] = await query<{ total: string | null; archived: string | null }>(
    `SELECT SUM(i.spend) AS total, SUM(i.spend) FILTER (WHERE e.effective_status = 'ARCHIVED') AS archived
     FROM meta_daily_insights i
     LEFT JOIN meta_entities e ON e.account_id = i.account_id AND e.level = 'campaign' AND e.entity_id = i.entity_id
     WHERE i.account_id = $1 AND i.level = 'campaign' AND i.date BETWEEN $2 AND $3`,
    [accountId, since, until]
  );
  const total = parseFloat(r?.total ?? '0') || 0;
  const archived = parseFloat(r?.archived ?? '0') || 0;
  return total <= 0 || archived > 0;
}

async function fetchArchivedBreakdownChunkUnfiltered(accountId: string, token: string, breakdown: BreakdownKind, since: string, until: string, deadline?: number): Promise<RowCapFallbackResult<BreakdownRow>> {
  const out: BreakdownRow[] = [];
  let hadGaps = false;
  if (deadline !== undefined && Date.now() > deadline) return { rows: out, hadGaps: true };
  try {
    const u = new URL(`${GRAPH}/act_${accountId}/insights`);
    u.searchParams.set('level', 'ad');
    u.searchParams.set('breakdowns', breakdown);
    // Same field list as the filtered path above (reach included) so rows
    // from either fetch merge without one source missing a column.
    u.searchParams.set('fields', 'ad_id,campaign_name,spend,impressions,inline_link_clicks,reach,actions');
    u.searchParams.set('time_range', JSON.stringify({ since, until }));
    u.searchParams.set('time_increment', '1');
    u.searchParams.set('limit', '500');
    u.searchParams.set('action_attribution_windows', ATTRIBUTION_WINDOWS);
    u.searchParams.set('access_token', token);
    const sync = await fetchMetaWithRetry<BreakdownRow>(u);

    // Synchronous paging silently TRUNCATES on very large accounts: Meta
    // stops returning a `paging.next` long before the data is exhausted,
    // with no error at all, so the caller records a successful sync over a
    // partial month. Confirmed live 2026-09-25 on AF Regional Omega, Jan
    // 1-7 image_asset: this path returned 500 rows / $4,479 while an async
    // report job returned 3,295 rows / $23,190 against $24,789 of real
    // account spend. Same failure the Apps Script "Meta Pull" sheet hit,
    // and the same fix — see project memory "Creatives Metrics sheet".
    //
    // Cross-check the synchronous result against account-level spend for
    // the window; when it's materially short, re-run the window as an
    // async report job and prefer that. Accounts that already return
    // complete data (every account except Omega, verified) never trip
    // this and keep the cheaper synchronous path.
    const truthSpend = await accountSpendForWindow(accountId, token, since, until, deadline);
    if (truthSpend !== null && truthSpend > 0) {
      const syncSpend = sync.reduce((s, r) => s + (parseFloat(r.spend || '0') || 0), 0);
      if (syncSpend < truthSpend * BREAKDOWN_TRUNCATION_RATIO) {
        console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'breakdown:truncationSuspected', breakdown, since, until, syncRows: sync.length, syncSpend: Number(syncSpend.toFixed(2)), accountSpend: Number(truthSpend.toFixed(2)) }));
        const viaJob = await fetchBreakdownViaAsyncJob(accountId, token, breakdown, since, until, deadline);
        if (viaJob && viaJob.length > sync.length) {
          console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'breakdown:asyncJobRecovered', breakdown, since, until, syncRows: sync.length, jobRows: viaJob.length }));
          return { rows: viaJob, hadGaps: false };
        }
        // A completed job that returns no more than the sync did confirms
        // the sync was complete — the shortfall is real, not truncation.
        // Typical for video_asset on Omega, where videos carry only ~5-14% of
        // spend (checked live 2026-10-26: job and sync both 321 rows /
        // $1,697 for Oct 24-25). Only a failed job leaves the chunk gapped.
        console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: viaJob ? 'breakdown:asyncJobConfirmedSync' : 'breakdown:asyncJobUnavailable', breakdown, since, until, syncRows: sync.length, jobRows: viaJob ? viaJob.length : null }));
        if (!viaJob) hadGaps = true;
      }
    }
    out.push(...sync);
  } catch (err) {
    if (err instanceof RowCapError && daysBetween(since, until) > 0) {
      // Narrow by date instead of campaign ID (no campaign filter to halve
      // here) — split the window in half and recurse, same halving shape as
      // the campaign-batched fallback.
      const mid = addDays(since, Math.floor(daysBetween(since, until) / 2));
      const halves: [string, string][] = [[since, mid], [addDays(mid, 1), until]];
      for (const [halfSince, halfUntil] of halves) {
        const sub = await fetchArchivedBreakdownChunkUnfiltered(accountId, token, breakdown, halfSince, halfUntil, deadline);
        out.push(...sub.rows);
        if (sub.hadGaps) hadGaps = true;
      }
    } else {
      const reason = err instanceof RowCapError ? 'row cap persists at single-day granularity' : (err instanceof Error ? err.message : 'unknown error');
      console.error('[META-SYNC-ERR]', JSON.stringify({ accountId, breakdown, since, until, error: `skipping unfiltered archived-campaign fetch after failure: ${reason}` }));
      hadGaps = true;
    }
  }
  // Returns EVERY ad's rows for this window, not just ARCHIVED campaigns' —
  // there's no cheap way to filter server-side (that's the whole problem
  // this function works around) or client-side (would need a full ad_id ->
  // campaign_id lookup for every row). The caller MUST drop rows for any
  // ad_id already covered by the filtered ACTIVE/PAUSED-only fetch before
  // merging (see runBreakdownRange) — the two fetches' rows get summed
  // in-memory on (asset_key, ad_id, date) collision before the upsert ever
  // runs, so an uncovered overlap silently doubles spend/impressions/etc for
  // every non-archived ad, not a harmless idempotent overwrite as this
  // comment used to (incorrectly) claim. Confirmed on a real account: the
  // breakdown table's total came out at exactly 2x true campaign spend.
  return { rows: out, hadGaps };
}

async function syncInsightsChunk(accountId: string, token: string, level: 'campaign' | 'adset' | 'ad', since: string, until: string, campaignIds: string[], deadline?: number): Promise<{ written: number; hadGaps: boolean }> {
  const { rows, hadGaps } = await fetchInsightsChunkWithRowCapFallback(accountId, token, level, since, until, campaignIds, deadline);
  await repairZeroDeliveryDays(token, level, rows, deadline);
  const written = await persistInsightRows(accountId, level, rows);
  return { written, hadGaps };
}

// Meta occasionally serves the time_increment=1 breakdown with spend 0 and
// impressions 0 on days that really delivered, while clicks and leads still
// come through — impossible for real delivery. Hit Alloy BM2
// (3023829647843614) account-wide for Oct 12-20 2026: 93 campaigns cached
// at $0 for nine days while Ads Manager showed ~$36k; querying a single day
// on its own returned the real figures. Re-query just those entity-days one
// day at a time and swap the real spend/impressions/reach in, keeping each
// row's own date, ids, clicks and results. Capped (and deadline-aware) so a
// genuine zero-delivery edge case can't balloon one chunk; anything past the
// cap is retried by the next sync's 7-day top-up.
const ZERO_DELIVERY_REPAIR_CAP = 300;
async function repairZeroDeliveryDays(token: string, level: 'campaign' | 'adset' | 'ad', rows: InsightRow[], deadline?: number): Promise<void> {
  const idField = ({ campaign: 'campaign_id', adset: 'adset_id', ad: 'ad_id' } as const)[level];
  const suspect = rows.filter(r =>
    r[idField] && r.date_start &&
    !(parseFloat(r.spend || '0') > 0) && !(parseInt(r.impressions || '0', 10) > 0) &&
    parseInt(r.inline_link_clicks || '0', 10) > 0
  ).slice(0, ZERO_DELIVERY_REPAIR_CAP);
  for (const r of suspect) {
    if (deadline !== undefined && Date.now() > deadline) return;
    const u = new URL(`${GRAPH}/${r[idField]}/insights`);
    u.searchParams.set('fields', 'reach,impressions,spend');
    u.searchParams.set('time_range', JSON.stringify({ since: r.date_start, until: r.date_start }));
    u.searchParams.set('action_attribution_windows', ATTRIBUTION_WINDOWS);
    u.searchParams.set('access_token', token);
    try {
      const [fixed] = await fetchMetaWithRetry<InsightRow>(u);
      if (fixed && parseFloat(fixed.spend || '0') > 0) {
        console.log(`[sync] zero-delivery repair ${level} ${r[idField]} ${r.date_start}: spend 0 -> ${fixed.spend}`);
        r.spend = fixed.spend;
        r.impressions = fixed.impressions;
        r.reach = fixed.reach;
      }
    } catch {
      // Leave the row as Meta served it; the next sync's 7-day top-up retries.
    }
  }
}

// Dedupes + batch-upserts raw insight rows into meta_daily_insights. Split
// out of syncInsightsChunk so the marketer module's recent ad-set/ad pull
// (syncRecentInsightsLevel, unfiltered windows rather than campaign
// batches) writes through the exact same path — same results rule, same
// collapse-on-collision, same columns.
async function persistInsightRows(accountId: string, level: 'campaign' | 'adset' | 'ad', rows: InsightRow[]): Promise<number> {
  const resultsRules = await getResultsRules(accountId);

  interface Prepared {
    entityId: string; date: string; campaignId: string; campaignName: string;
    adsetId: string; adsetName: string; adName: string;
    reach: number; impressions: number; spend: number; linkClicks: number; results: number;
    resultsIndicator: string | null;
  }

  // Ad-set and ad rows carry no `results` field of their own, so they take the
  // action their CAMPAIGN used — read from the campaign rows written earlier in
  // this same sync (syncInsights walks campaign -> adset -> ad). Rows with no
  // results that day store NULL, so IS NOT NULL picks the campaign's real
  // indicator rather than a zero-result day's blank.
  const indicatorByCampaign = new Map<string, string>();
  if (level !== 'campaign' && resultsRules) {
    const dates = Array.from(new Set(rows.map(r => r.date_start).filter(Boolean))) as string[];
    if (dates.length) {
      const found = await query<{ campaign_id: string; results_indicator: string }>(
        `SELECT DISTINCT campaign_id, results_indicator FROM meta_daily_insights
         WHERE account_id = $1 AND level = 'campaign' AND date = ANY($2::date[])
           AND results_indicator IS NOT NULL`,
        [accountId, dates]
      ).catch(() => [] as { campaign_id: string; results_indicator: string }[]);
      for (const f of found) indicatorByCampaign.set(f.campaign_id, f.results_indicator);
    }
  }

  // Precedence: a manual override row wins (normally there are none — it is an
  // escape hatch), then Meta's own Results figure, then onsite as the fallback
  // the form-only campaigns need.
  const resolveResults = (r: InsightRow): number => {
    if (!resultsRules) return resolveResultsFromActions(r.actions, r.campaign_name);
    const override = r.campaign_id ? resultsRules.byCampaign.get(r.campaign_id) : undefined;
    if (override) return resultsUnderRule(r.actions, override);
    if (USE_META_RESULTS_FIELD) {
      if (level === 'campaign') {
        const direct = metaResultsValue(r);
        if (direct !== null) return direct;
        return actionValue(r.actions, COMBINED_LEAD_ACTION);
      }
      const inherited = indicatorActionType(indicatorByCampaign.get(r.campaign_id || '') || null);
      return actionValue(r.actions, inherited || COMBINED_LEAD_ACTION);
    }
    return actionValue(r.actions, COMBINED_LEAD_ACTION);
  };
  // Keyed by `${entityId}|${date}` and summed on collision — the row-cap
  // fallback can halve a campaign batch and re-fetch, and campaign batches
  // are not guaranteed disjoint across retries, so the same (entity, day)
  // can plausibly appear twice within one chunk's rows. A batched multi-row
  // upsert can't touch the same conflict target twice in one statement, so
  // any duplicate must be collapsed before building the batch (unlike the
  // old row-by-row loop, where each write was its own statement).
  const preparedByKey = new Map<string, Prepared>();
  for (const r of rows) {
    const entityId = level === 'campaign' ? r.campaign_id : level === 'adset' ? r.adset_id : r.ad_id;
    if (!entityId || !r.date_start) continue;
    const key = `${entityId}|${r.date_start}`;
    const reach = parseInt(r.reach || '0', 10) || 0;
    const impressions = parseInt(r.impressions || '0', 10) || 0;
    const spend = parseFloat(r.spend || '0') || 0;
    const linkClicks = parseInt(r.inline_link_clicks || '0', 10) || 0;
    const results = resolveResults(r);
    const indicator = level === 'campaign' ? resultsIndicator(r) : null;
    const existing = preparedByKey.get(key);
    if (existing) {
      existing.reach += reach;
      existing.impressions += impressions;
      existing.spend += spend;
      existing.linkClicks += linkClicks;
      existing.results += results;
      // Same (entity, day) twice only happens via the row-cap retry path, where
      // both copies describe the same campaign — keep whichever carries one.
      existing.resultsIndicator = existing.resultsIndicator || indicator;
    } else {
      preparedByKey.set(key, {
        entityId, date: r.date_start,
        campaignId: r.campaign_id || '', campaignName: r.campaign_name || '',
        adsetId: r.adset_id || '', adsetName: r.adset_name || '',
        adName: r.ad_name || '',
        reach, impressions, spend, linkClicks, results,
        resultsIndicator: indicator,
      });
    }
  }
  const prepared = Array.from(preparedByKey.values());

  // Batched upsert via unnest() — same rationale as syncEntities: row-by-row
  // writes on a wide account (thousands of rows per chunk × hundreds of
  // chunks) generate enough Postgres activity to trip Railway's log-rate cap.
  for (const batch of chunkArrayGeneric(prepared, DB_BATCH_SIZE)) {
    await query(
      `INSERT INTO meta_daily_insights (account_id, level, entity_id, date, campaign_id, campaign_name, adset_id, adset_name, ad_name, reach, impressions, spend, link_clicks, results, results_indicator, synced_at)
       SELECT $1, $2, entity_id, date::date, campaign_id, campaign_name, adset_id, adset_name, ad_name, reach, impressions, spend, link_clicks, results, results_indicator, now()
       FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::bigint[], $11::bigint[], $12::numeric[], $13::bigint[], $14::bigint[], $15::text[])
         AS t(entity_id, date, campaign_id, campaign_name, adset_id, adset_name, ad_name, reach, impressions, spend, link_clicks, results, results_indicator)
       ON CONFLICT (account_id, level, entity_id, date) DO UPDATE SET
         campaign_id = EXCLUDED.campaign_id, campaign_name = EXCLUDED.campaign_name,
         adset_id = EXCLUDED.adset_id, adset_name = EXCLUDED.adset_name, ad_name = EXCLUDED.ad_name,
         reach = EXCLUDED.reach, impressions = EXCLUDED.impressions, spend = EXCLUDED.spend,
         link_clicks = EXCLUDED.link_clicks, results = EXCLUDED.results,
         results_indicator = EXCLUDED.results_indicator, synced_at = now()`,
      [
        accountId, level,
        batch.map(p => p.entityId), batch.map(p => p.date),
        batch.map(p => p.campaignId), batch.map(p => p.campaignName),
        batch.map(p => p.adsetId), batch.map(p => p.adsetName), batch.map(p => p.adName),
        batch.map(p => p.reach), batch.map(p => p.impressions),
        batch.map(p => p.spend), batch.map(p => p.linkClicks), batch.map(p => p.results),
        batch.map(p => p.resultsIndicator),
      ]
    );
  }

  return prepared.length;
}

interface SyncState {
  earliest_synced: string | null;
  last_success_until: string | null;
  backfill_complete: boolean;
  newest_synced: string | null;
  creatives_earliest_synced: string | null;
  creatives_backfill_complete: boolean;
  creatives_newest_synced: string | null;
}

// Builds the top-up (recent days, every run) / backfill range split
// syncInsights uses, generalized so syncCreatives's independent creatives_*
// watermark can reuse it.
//
// Backfill walks BACKWARD from `newestSynced` (defaulting to `yesterday` on
// a fresh account) down toward `floorDate`, one calendar month at a time —
// recent history becomes usable almost immediately instead of a 37-month
// account sitting for hours with only ancient history synced and nothing
// current (the actual failure mode this replaced: an account interrupted
// repeatedly by rate limits/timeouts had ~9 months of 2023-2024 data and
// nothing from the last two years, because the old oldest-first walk from
// floorDate never got far before crashing again).
//
// Only ONE month is returned per call — the caller persists newestSynced
// after each month completes and calls this again for the next one, so a
// crash mid-account loses at most the current month's progress. `earliest_synced`/
// `backfillComplete` keep their existing meaning (oldest point reached; whether
// floorDate was reached) since the walk still eventually covers the same
// [floorDate, yesterday] span — only the arrival order changes.
function buildSyncRanges(
  floorDate: string, yesterday: string,
  lastSuccessUntil: string | null, newestSynced: string | null, earliestSynced: string | null, backfillComplete: boolean
): { since: string; until: string; kind: 'topup' | 'backfill' }[] {
  const ranges: { since: string; until: string; kind: 'topup' | 'backfill' }[] = [];
  // A stored watermark ahead of yesterday should never happen (this run owns
  // that value end-to-end), but a stale/bad write from before this clamp
  // existed — or a future clock/timezone glitch — can leave one sitting in
  // the DB indefinitely, since nothing else here ever corrects it going
  // forward. Clamp defensively rather than trust the stored value: a
  // request built from it is what produced Meta's "(#100) since cannot be
  // in the future" on AF Regional Omega's account (last_success_until had
  // been persisted as 2026-08-31).
  const clampedLastSuccessUntil = lastSuccessUntil && daysBetween(lastSuccessUntil, yesterday) < 0 ? yesterday : lastSuccessUntil;
  const topUpSince = clampedLastSuccessUntil
    ? (daysBetween(floorDate, addDays(clampedLastSuccessUntil, -7)) > 0 ? addDays(clampedLastSuccessUntil, -7) : floorDate)
    : floorDate;
  if (daysBetween(topUpSince, yesterday) >= 0) ranges.push({ since: topUpSince, until: yesterday, kind: 'topup' });

  if (!backfillComplete) {
    // Frontier: the newest day not yet confirmed backfilled.
    //   - Fresh account (both null): start at yesterday itself (whole
    //     current partial month first).
    //   - Legacy account transitioning from the old oldest-first model
    //     (newestSynced null, earliestSynced set): the old model's chunk
    //     loop already walks its remaining range newest-first internally
    //     (see the `.reverse()` in runRangeToCompletion), so
    //     [earliestSynced, yesterday] is already synced — resume the new
    //     cursor from there rather than restarting and re-fetching it.
    //   - Steady state (newestSynced set): resume one day older than it.
    const effectiveNewest = newestSynced ?? earliestSynced;
    const frontier = effectiveNewest ? addDays(effectiveNewest, -1) : yesterday;
    if (daysBetween(floorDate, frontier) >= 0) {
      const monthSince = monthStart(frontier);
      // Clamp the month's start to floorDate for the oldest bucket, which
      // is a partial month (floorDateFrom pads a day inside the 37-month
      // boundary, so it rarely lands on the 1st).
      const since = daysBetween(floorDate, monthSince) > 0 ? monthSince : floorDate;
      ranges.push({ since, until: frontier, kind: 'backfill' });
    }
  }
  return ranges;
}

// Runs one "range" (a top-up span, or a single backfill month) through the
// existing chunk/persist machinery: chunks it at CHUNK_DAYS, fetches each
// chunk × level with bounded concurrency, and advances the persisted
// watermark past the longest completed, gap-free PREFIX only — a mid-run
// crash loses at most a few chunks, never the whole range (previously the
// watermark was only written after every chunk in the whole 37-month range
// had completed). Returns the new watermark value reached (or null if
// nothing persisted) and whether the range's oldest chunk was reached
// without any gap — i.e. whether this range can be considered fully done.
async function runRangeToCompletion(
  accountId: string, token: string, range: { since: string; until: string; kind: 'topup' | 'backfill' },
  levels: ('campaign' | 'adset' | 'ad')[], campaignIds: string[],
  onDaysSynced: (n: number) => void, deadline?: number
): Promise<{ persisted: string | null; reachedSince: boolean }> {
  // Chunks are processed oldest-to-newest for backfill (walking the
  // watermark backward within this one month) and in natural order for
  // top-up; either way the chunk list must be sorted so "contiguous prefix
  // completed" has a well-defined meaning under concurrent (out-of-order-
  // finishing) execution.
  const chunksAscending = chunkRange(range.since, range.until, CHUNK_DAYS);
  const chunks = range.kind === 'backfill' ? [...chunksAscending].reverse() : chunksAscending;

  // gapped[i] marks a chunk that completed but had a campaign silently
  // skipped due to a persistent row cap (see
  // fetchInsightsChunkWithRowCapFallback). The persisted prefix must stop AT
  // (not past) the first gapped chunk, so the next sync's range restarts
  // from there and retries it.
  const completed = new Array(chunks.length).fill(false);
  const gapped = new Array(chunks.length).fill(false);
  let persistedIdx = -1;
  let persistedValue: string | null = null;
  let stoppedAtGap = false;

  const persistUpTo = async (idx: number) => {
    if (idx <= persistedIdx) return;
    persistedIdx = idx;
    const frontier = chunks[idx]; // the oldest (backfill) or newest (top-up) fully-completed chunk so far
    persistedValue = range.kind === 'topup' ? frontier.until : frontier.since;
    const column = range.kind === 'topup' ? 'last_success_until' : 'earliest_synced';
    await query(`UPDATE agency_meta_sync_state SET ${column} = $2, updated_at = now() WHERE account_id = $1`, [accountId, persistedValue]);
  };

  const units: { level: 'campaign' | 'adset' | 'ad'; chunkIdx: number; chunk: { since: string; until: string } }[] = [];
  for (let i = 0; i < chunks.length; i++) for (const level of levels) units.push({ level, chunkIdx: i, chunk: chunks[i] });
  const levelsRemaining = new Array(chunks.length).fill(levels.length);

  await runPooled(units, SYNC_CONCURRENCY, async ({ level, chunkIdx, chunk }) => {
    const { hadGaps } = await syncInsightsChunk(accountId, token, level, chunk.since, chunk.until, campaignIds, deadline);
    if (hadGaps) gapped[chunkIdx] = true;
    if (level === 'campaign') onDaysSynced(daysBetween(chunk.since, chunk.until) + 1);
    levelsRemaining[chunkIdx]--;
    if (levelsRemaining[chunkIdx] === 0) {
      completed[chunkIdx] = true;
      let cursor = persistedIdx + 1;
      while (cursor < completed.length && completed[cursor] && !gapped[cursor]) cursor++;
      if (cursor > persistedIdx + 1) await persistUpTo(cursor - 1);
      if (cursor < completed.length && completed[cursor] && gapped[cursor]) stoppedAtGap = true;
    }
  }, deadline);

  if (!stoppedAtGap && chunks.length > 0) {
    let cursor = persistedIdx + 1;
    while (cursor < completed.length && completed[cursor] && !gapped[cursor]) cursor++;
    if (cursor > persistedIdx + 1) await persistUpTo(cursor - 1);
  }

  return { persisted: persistedValue, reachedSince: chunks.length > 0 && !stoppedAtGap && completed.every(c => c) };
}

async function syncInsights(accountId: string, token: string): Promise<{ daysSynced: number; newEarliestDate: string | null }> {
  const [state] = await query<SyncState>(
    `SELECT earliest_synced, last_success_until, backfill_complete, newest_synced, creatives_earliest_synced, creatives_backfill_complete, creatives_newest_synced FROM agency_meta_sync_state WHERE account_id = $1`,
    [accountId]
  );

  const yesterday = await yesterdayForAccount(accountId, token);
  const floorDate = floorDateFrom(yesterday);
  // campaign-only: every dashboard read of meta_daily_insights (KPI totals,
  // level=account, the Campaigns tab) already filters to level='campaign'
  // exclusively — adset/ad rows here only ever fed the Adset Sets/Ads tabs,
  // which are hidden for every client by default (hide_adset_ad_tabs).
  // Campaign-ID batching repeats identically at each level regardless of
  // date range (~400 batches for an 8k-campaign account), so fetching
  // adset+ad on top of campaign was tripling insights' API call volume for
  // data nothing reads — a real contributor to hitting Meta's app-level
  // rate limit on large accounts.
  const levels: ('campaign' | 'adset' | 'ad')[] = ['campaign'];

  let daysSynced = 0;
  let newEarliest = state?.earliest_synced || null;
  let newestSynced = state?.newest_synced || null;
  let backfillComplete = state?.backfill_complete ?? false;
  let topUpDone = false;

  // Forward top-up: re-pull the last 7 days (or from floorDate on first run)
  // through yesterday, ONCE per sync run — Meta's attribution windows
  // mutate recent days for up to 7 days after the fact, so cached numbers
  // must not freeze before that window closes.
  //
  // Backward backfill walks ONE calendar month at a time, newest month
  // first (see buildSyncRanges), looping here until the whole remaining
  // history is covered (or a gap stops it) — still a single "Sync now"
  // click's worth of work, just checkpointed at month boundaries instead of
  // only ever at the very end, so admin-panel progress and a mid-run crash
  // both resolve to "N of M months" instead of an opaque multi-hour black box.
  let guard = BACKFILL_MONTHS + 2; // safety cap: at most this many month-iterations per call
  const deadline = Date.now() + INSIGHTS_BACKFILL_BUDGET_MS;
  while (guard-- > 0) {
    const ranges = buildSyncRanges(floorDate, yesterday, state?.last_success_until ?? null, newestSynced, newEarliest, backfillComplete);
    const topUp = !topUpDone ? ranges.find(r => r.kind === 'topup') : undefined;
    const backfill = ranges.find(r => r.kind === 'backfill');
    if (!topUp && !backfill) break;

    if (topUp) {
      topUpDone = true;
      const topUpCampaignIds = await campaignIdsForAccount(accountId, topUp);
      await runRangeToCompletion(accountId, token, topUp, levels, topUpCampaignIds, n => { daysSynced += n; });
    }
    if (!backfill) continue; // nothing left to backfill this run
    // Stop backfilling (after top-up, which always gets to run first) once
    // the time budget is spent — leaves creatives room to run in the same
    // "Sync now" click instead of insights alone eating the whole request.
    // The deadline is also passed INTO the range call below (not just
    // checked here between months) — on a huge account a single month's
    // own chunks can each take minutes (hundreds of campaign-batches,
    // each potentially burning through rate-limit retries), so checking
    // only between whole months isn't fine-grained enough to actually
    // bound one that's already running long.
    if (Date.now() > deadline) break;
    const backfillCampaignIds = await campaignIdsForAccount(accountId, backfill);
    const result = await runRangeToCompletion(accountId, token, backfill, levels, backfillCampaignIds, n => { daysSynced += n; }, deadline);
    if (result.persisted) newEarliest = result.persisted;

    // A month only counts as backfilled (newest_synced advances past it) if
    // it completed with NO gaps — otherwise the next sync must retry this
    // same month from its own gap point, not silently skip past it.
    if (result.reachedSince) {
      newestSynced = backfill.since === floorDate ? floorDate : addDays(backfill.since, -1);
      await query(`UPDATE agency_meta_sync_state SET newest_synced = $2, updated_at = now() WHERE account_id = $1`, [accountId, newestSynced]);
      if (backfill.since === floorDate) {
        backfillComplete = true;
        newEarliest = floorDate;
        await query(`UPDATE agency_meta_sync_state SET backfill_complete = true, earliest_synced = $2, updated_at = now() WHERE account_id = $1`, [accountId, floorDate]);
      }
    } else {
      break; // gap or time-budget cutoff — stop here, retry/resume this month on the next sync
    }
  }

  return { daysSynced, newEarliestDate: newEarliest };
}

// ── Step 3: creative sync (static assets + DCO breakdown) ───────────────
interface AdCreativeResp {
  id?: string;
  effective_status?: string;
  creative?: {
    id?: string;
    image_url?: string; image_hash?: string; thumbnail_url?: string; video_id?: string;
    body?: string; title?: string;
    object_story_spec?: {
      link_data?: { picture?: string; message?: string; name?: string; child_attachments?: { image_hash?: string; picture?: string; name?: string; description?: string }[] };
      video_data?: { image_url?: string; video_id?: string; title?: string; message?: string };
    };
  };
}

interface AssetDerived {
  assetKey: string;
  type: 'image' | 'video' | 'carousel-slide' | 'unknown';
  thumbnail: string | null;
  videoId: string | null;
  body: string | null;
  title: string | null;
  adId: string;
  weight: number;
}

// Same CASE 1-5 derivation as /api/meta/creatives — ported (not shared) since
// it operates on a differently-shaped context here (no per-request insight
// row, just the ad's creative payload). See lib/meta.ts comment on
// resolveResultsFromActions for why this one isn't merged too.
function deriveAssets(adId: string, creative: AdCreativeResp['creative']): AssetDerived[] {
  const linkData = creative?.object_story_spec?.link_data;
  const videoData = creative?.object_story_spec?.video_data;
  const carouselSlides = linkData?.child_attachments;
  const adBody = videoData?.message || linkData?.message || creative?.body || null;
  const adTitle = videoData?.title || linkData?.name || creative?.title || null;

  if (carouselSlides && carouselSlides.length > 0) {
    const weight = 1 / carouselSlides.length;
    return carouselSlides.map((slide, i) => ({
      // Matches the live route's key exactly (bare image_hash, no "image:"
      // prefix) — see creatives/route.ts CASE 1 — so a carousel slide's
      // asset identity is identical between live and cached mode.
      assetKey: slide.image_hash || `${creative?.id || adId}#slide${i}`,
      type: 'carousel-slide' as const,
      thumbnail: slide.picture || null,
      videoId: null,
      body: slide.description || adBody,
      title: slide.name || adTitle,
      adId, weight,
    }));
  }

  const sourceVideoId = videoData?.video_id || creative?.video_id;
  if (sourceVideoId) {
    return [{
      assetKey: `video:${sourceVideoId}`,
      type: 'video' as const,
      thumbnail: videoData?.image_url || creative?.thumbnail_url || creative?.image_url || null,
      videoId: sourceVideoId,
      body: adBody, title: adTitle, adId, weight: 1,
    }];
  }

  if (creative?.image_hash || creative?.image_url || linkData?.picture) {
    const hash = creative?.image_hash;
    return [{
      assetKey: hash ? `image:${hash}` : `creative:${creative?.id || adId}`,
      type: 'image' as const,
      thumbnail: linkData?.picture || creative?.image_url || creative?.thumbnail_url || null,
      videoId: null, body: adBody, title: adTitle, adId, weight: 1,
    }];
  }

  if (creative?.thumbnail_url) {
    let key = creative.thumbnail_url;
    try { const u = new URL(creative.thumbnail_url); key = `thumb:${u.pathname}`; } catch { /* keep raw */ }
    return [{
      assetKey: key, type: 'image' as const, thumbnail: creative.thumbnail_url,
      videoId: null, body: adBody, title: adTitle, adId, weight: 1,
    }];
  }

  return [{
    assetKey: `creative:${creative?.id || adId}`, type: 'unknown' as const, thumbnail: null,
    videoId: null, body: adBody, title: adTitle, adId, weight: 1,
  }];
}

// Re-resolves a low-res asset's thumbnail URL to the largest copy Meta
// actually has — images via adimages (returns the original upload),
// videos via /{id}/thumbnails (picks the widest frame Meta offers,
// falling back to the plain `picture` field for a cross-account video
// where /thumbnails 403s). Returns null when Meta has nothing larger than
// what's already stored, so the caller keeps the original URL. Same
// sources _preview_upgrade.ts uses for its one-off backfill.
//
// thumb:/creative: keys (DCO/Advantage+ ads whose top-level creative
// exposes no image_hash — see the asset_feed_spec promotion comment a few
// hundred lines below, same root cause) can't be looked up by hash at
// all, so this walks a representative ad_id back to its creative and
// pulls the real hash from asset_feed_spec.images[] instead, then
// re-runs the image: lookup with that recovered hash. Only reachable
// here for OLD rows written before that promotion existed — a currently
// syncing ad now gets promoted to image:<hash> before this function is
// ever called for it (see thumbOnlyCreativeIds below).
async function resolveFullResThumbnail(
  accountId: string, token: string, assetKey: string, currentWidth: number
): Promise<string | null> {
  return resolveFullResThumbnailImpl(accountId, token, assetKey, currentWidth);
}

/** True when a Meta CDN link's oe= expiry has passed (or is within an hour). Links without one never expire this way. */
export function metaCdnUrlExpired(url: string, now = Date.now()): boolean {
  const m = /[?&]oe=([0-9a-f]{6,10})(?:&|$)/i.exec(url);
  if (!m) return false;
  return parseInt(m[1], 16) * 1000 < now + 3600_000;
}

async function resolveFullResThumbnailImpl(
  accountId: string, token: string, assetKey: string, currentWidth: number
): Promise<string | null> {
  if (assetKey.startsWith('image:')) {
    const hash = assetKey.slice(6);
    const u = `${GRAPH}/act_${accountId}/adimages?fields=hash,url,width&hashes=${encodeURIComponent(JSON.stringify([hash]))}&access_token=${token}`;
    const json = await (await fetch(u)).json() as { data?: { hash?: string; url?: string; width?: number }[]; error?: unknown };
    const hit = json.data?.find(d => d.hash === hash);
    if (hit?.url && (hit.width || 0) > currentWidth) return hit.url;
    return null;
  }
  if (assetKey.startsWith('video:')) {
    const videoId = assetKey.slice(6);
    const t = await (await fetch(`${GRAPH}/${videoId}/thumbnails?fields=uri,width&access_token=${token}`)).json() as { data?: { uri?: string; width?: number }[]; error?: unknown };
    let best: { uri: string; width: number } | null = null;
    for (const th of t.data || []) if (th.uri && (th.width || 0) > (best?.width || 0)) best = { uri: th.uri, width: th.width || 0 };
    if (best && best.width > currentWidth) return best.uri;
    return null;
  }
  if (assetKey.startsWith('thumb:') || assetKey.startsWith('creative:')) {
    // meta_creative_asset_ad_map, not meta_asset_breakdown_daily — the
    // breakdown table only has a row once an ad has recorded DCO
    // breakdown spend in some synced window, while the ad-map is written
    // for every asset deriveAssets() ever produces (see the ad-map upsert
    // further down in this file), so it's the one guaranteed to have this
    // asset's ad_id even for a low/no-spend or older ad.
    const adRow = await query<{ ad_id: string }>(
      `SELECT ad_id FROM meta_creative_asset_ad_map WHERE account_id = $1 AND asset_key = $2 LIMIT 1`,
      [accountId, assetKey]
    );
    const adId = adRow[0]?.ad_id;
    if (!adId) return null;
    const adJson = await (await fetch(`${GRAPH}/${adId}?fields=creative{id}&access_token=${token}`)).json() as { creative?: { id?: string }; error?: unknown };
    const creativeId = adJson.creative?.id;
    if (!creativeId) return null;
    const feedJson = await (await fetch(`${GRAPH}/${creativeId}?fields=asset_feed_spec&access_token=${token}`)).json() as { asset_feed_spec?: { images?: { hash?: string }[] } };
    const hash = feedJson.asset_feed_spec?.images?.[0]?.hash;
    if (!hash || !/^[a-f0-9]{20,}$/i.test(hash)) return null;
    return resolveFullResThumbnailImpl(accountId, token, `image:${hash}`, currentWidth);
  }
  return null;
}

interface BreakdownRow {
  ad_id?: string; date_start?: string; spend?: string; impressions?: string; inline_link_clicks?: string; reach?: string;
  campaign_name?: string;
  actions?: { action_type: string; value: string }[];
  // Meta sends the asset's own preview link inside every breakdown row (a
  // full-size image url, or a video's poster thumbnail_url). Kept so the
  // creative gets a meta_creative_assets row even when the per-ad creative
  // lookup never succeeds for it (deleted/old ads) — see the upsert after
  // the breakdown write below.
  image_asset?: { hash?: string; url?: string }; video_asset?: { video_id?: string; thumbnail_url?: string };
  // Copy-variant breakdowns (marketer module): Meta returns the variant's
  // text plus an asset id; we key on a hash of the text so the same copy
  // reused across ads/accounts collapses to one row.
  body_asset?: { id?: string; text?: string }; title_asset?: { id?: string; text?: string }; description_asset?: { id?: string; text?: string };
}

async function syncCreatives(
  accountId: string, token: string, floorDate: string, yesterday: string,
  budgetMs: number = INSIGHTS_BACKFILL_BUDGET_MS,
  // When set, skips the watermark-driven top-up/backfill walk entirely and
  // syncs the DCO breakdown for exactly this range — used by
  // syncAccountRange for an admin-targeted gap-fill. Does NOT read or
  // write creatives_newest_synced/creatives_earliest_synced/
  // creatives_backfill_complete, same rationale as syncAccountRange's own
  // insights path: a targeted fill can't be confused for normal backfill
  // progress.
  explicitRange?: { since: string; until: string }
): Promise<void> {
  // Function-wide clock, used to guarantee the DCO breakdown fetch (section
  // 3 below — the pass that actually populates campaign_name/spend/results,
  // the whole reason this function is called for a targeted backfill) gets
  // real time left even when the earlier backfill sub-passes (1, 1a, 1b)
  // each hit their own independent cap. Those sub-passes' fixed budgets
  // (45s + up to 60s + up to 180s = up to 285s) were sized assuming they'd
  // rarely all max out together, but on a huge account (Omega: ~8,200
  // campaigns) they reliably do — confirmed in prod: a creatives-only sync
  // completed with zero errors and zero DCO breakdown rows written because
  // sections 1/1a/1b alone consumed the full CREATIVES_ONLY_BUDGET_MS (10
  // min) before section 3 got a chance to run even one unit. Each of
  // sections 1a/1b now clamps its own deadline to whichever is sooner: its
  // own fixed budget, or "stop early enough to leave at least
  // BREAKDOWN_MIN_RESERVE_MS for section 3."
  // Reserve is capped at 40% of the total budget so a caller with a smaller
  // budgetMs (the combined "Sync now" path shares INSIGHTS_BACKFILL_BUDGET_MS,
  // 3 min, across entities+insights+creatives) doesn't get its earlier
  // sub-passes starved to zero every run — those still need SOME chance to
  // run on that path (e.g. picking up newly-DELETED/ARCHIVED ads). On the
  // creatives-only path (CREATIVES_ONLY_BUDGET_MS, 10 min — the one that
  // actually needs this), 4 min is well under 40%, so the fixed floor wins
  // there and the earlier sub-passes get properly capped.
  const syncCreativesStart = Date.now();
  const BREAKDOWN_MIN_RESERVE_MS = Math.min(4 * 60_000, budgetMs * 0.4);
  const reservedDeadline = () => syncCreativesStart + budgetMs - BREAKDOWN_MIN_RESERVE_MS;

  // 1) Ads + their creative metadata — derive asset identity per ad.
  // limit=50 (already 10x smaller than the plain insights calls' limit=500,
  // since object_story_spec is a large nested object per row) still trips
  // Meta's per-page data-size cap on huge accounts (Omega: 25k+ ads) —
  // confirmed in prod via repeated code 1 "reduce the amount of data"
  // errors mid-pagination, which fetchMetaWithRetry treats as transient and
  // eventually gives up on (keeping only what it already had) — so those
  // ads silently never get creative metadata, showing as "NO PREVIEW" in
  // the dashboard even though their spend/leads did sync correctly via the
  // separate breakdown fetch. Halved again to reduce how often a single
  // page trips the cap.
  const adsUrl = new URL(`${GRAPH}/act_${accountId}/ads`);
  adsUrl.searchParams.set('fields', 'id,effective_status,creative{id,image_url,image_hash,thumbnail_url,video_id,body,title,object_story_spec}');
  adsUrl.searchParams.set('limit', '25');
  adsUrl.searchParams.set('filtering', JSON.stringify([{ field: 'effective_status', operator: 'IN', value: ['ACTIVE','PAUSED','CAMPAIGN_PAUSED','ADSET_PAUSED'] }]));
  adsUrl.searchParams.set('access_token', token);
  const ads = await fetchMetaWithRetry<AdCreativeResp>(adsUrl);

  // Zero-cost pass: meta_asset_breakdown_daily already carries the correct
  // (asset_key, ad_id) pair with real Meta-reported spend for every DCO
  // candidate — no Graph API call needed to recover it, just a direct SQL
  // insert, as long as the asset_key already has a meta_creative_assets row
  // (from the breakdown-orphan thumbnail backfill or this same ad's other
  // assets resolving below). Found 2026-10-13: the ad_id-level backfill
  // below only catches an ad with ZERO ad-map rows at all — a DCO ad that
  // already resolved e.g. 1 of its 6 candidate images keeps its other 5
  // invisible forever, since `m.ad_id IS NULL` is false the moment even one
  // asset resolves. Confirmed account-wide: 70,882 (asset_key, ad_id) pairs
  // missing this way across 10 accounts, ~$1.49M spend, mostly 6-asset DCO
  // ads. weight=1 per row matches the existing derivation convention (a
  // non-carousel ad with N mapped assets already carries weight=1.0 on
  // EACH, not a 1/N split), so this reproduces exactly what the API-walking
  // path below would have written had it reached these ads. Unindexed-join
  // cost only (no external call), so no time budget needed — runs to
  // completion every sync.
  await query(
    `INSERT INTO meta_creative_asset_ad_map (account_id, asset_key, ad_id, weight)
     SELECT DISTINCT bd.account_id, bd.asset_key, bd.ad_id, 1
     FROM meta_asset_breakdown_daily bd
     JOIN meta_creative_assets a ON a.account_id = bd.account_id AND a.asset_key = bd.asset_key
     LEFT JOIN meta_creative_asset_ad_map m ON m.account_id = bd.account_id AND m.asset_key = bd.asset_key AND m.ad_id = bd.ad_id
     WHERE bd.account_id = $1 AND m.asset_key IS NULL
     ON CONFLICT (account_id, asset_key, ad_id) DO NOTHING`,
    [accountId]
  );

  // Backfill pass: the ACTIVE/PAUSED/CAMPAIGN_PAUSED/ADSET_PAUSED filter
  // above misses ads that are now DELETED/ARCHIVED — on a long-running
  // account (Omega: running since 2023) that's most of its history, so
  // real spend/leads had no matching thumbnail/title metadata at all
  // (confirmed: 16 of 26 assets with real spend for one client's date
  // range had zero metadata row). Rather than widening the filtered fetch
  // itself (which would re-fetch thousands of ads Meta already returned
  // above, every single sync), look up ONLY the specific ad_ids that
  // already have real breakdown/insight history but no asset-map entry
  // yet, and fetch just those by ID directly (a plain ?ids= lookup has no
  // status filter at all, so DELETED/ARCHIVED ads resolve fine) — a
  // one-time cost per ad, not a growing one every sync.
  // Capped low and time-boxed — this backfill pass competes with the rest
  // of syncCreatives (and, in the combined "Sync now", with entities/
  // insights too) for the same run's budget. The LEFT JOIN naturally
  // shrinks on its own each sync as resolved ads gain a map entry, so a
  // small bite every run converges over time without ever dominating one.
  // ORDER BY spend DESC (added 2026-10-13, alongside the zero-cost pass
  // above): the un-ordered LIMIT let the same un-resolvable ad_ids occupy
  // every run's window — the same "dead items starve good ones" pattern
  // already fixed once for the orphaned-image-hash backfill.
  const AD_METADATA_BACKFILL_LIMIT = 500;
  const AD_METADATA_BACKFILL_BUDGET_MS = 45_000;
  const oldAdIdRows = await query<{ ad_id: string }>(
    `SELECT bd.ad_id, SUM(bd.spend) total_spend
     FROM meta_asset_breakdown_daily bd
     LEFT JOIN meta_creative_asset_ad_map m ON m.account_id = bd.account_id AND m.ad_id = bd.ad_id
     WHERE bd.account_id = $1 AND m.ad_id IS NULL
     GROUP BY bd.ad_id
     ORDER BY total_spend DESC
     LIMIT ${AD_METADATA_BACKFILL_LIMIT}`,
    [accountId]
  );
  const backfillAdIds = oldAdIdRows.map(r => r.ad_id);
  if (backfillAdIds.length > 0) {
    const backfillDeadline = Math.min(Date.now() + AD_METADATA_BACKFILL_BUDGET_MS, reservedDeadline());
    const AD_LOOKUP_CHUNK = 50;
    for (const chunk of chunkArrayGeneric(backfillAdIds, AD_LOOKUP_CHUNK)) {
      if (Date.now() > backfillDeadline) break;
      try {
        const u = new URL(`${GRAPH}/`);
        u.searchParams.set('ids', chunk.join(','));
        u.searchParams.set('fields', 'id,effective_status,creative{id,image_url,image_hash,thumbnail_url,video_id,body,title,object_story_spec}');
        u.searchParams.set('access_token', token);
        const res = await fetch(u.toString());
        const json = await res.json() as Record<string, AdCreativeResp | { error?: unknown }>;
        for (const id of chunk) {
          const entry = json[id];
          if (entry && !('error' in entry) && (entry as AdCreativeResp).id) ads.push(entry as AdCreativeResp);
        }
      } catch { /* leave these ads without metadata this run, retried next sync since they still won't have a map entry */ }
    }
  }

  // Staleness backfill: Meta's thumbnail/image CDN URLs are signed with a
  // short expiry (confirmed empirically: ~4 days from fetch time, via the
  // `oe=` param) — an ad that already HAS a meta_creative_asset_ad_map row
  // is invisible to the "missing metadata" backfill above (its LEFT JOIN
  // only catches ad_ids with no map entry at all), so an asset fetched once
  // and never touched again just silently goes dead a few days later.
  // Re-fetches assets whose thumbnail hasn't been refreshed in over 3 days,
  // via the same by-ID lookup (works for DELETED/ARCHIVED ads too).
  // Time-boxed and capped independently from the missing-metadata pass so
  // one large backlog can't starve the other.
  //
  // Post-bytea (see thumbnail_bytes above): this loop no longer directly
  // determines whether the dashboard shows "NO PREVIEW" — it refreshes the
  // URL so the thumbnail-bytes backfill pass has something current to
  // download from. Still worth keeping: Meta's underlying creative can
  // genuinely change (a new image swapped into a still-running ad), and a
  // URL that's never refreshed means the bytes pass keeps re-downloading
  // the same stale image forever.
  const THUMBNAIL_STALE_DAYS = 3;
  // Raised from 500/45s — a large account's backlog (Omega: 478 of 809
  // images stale after being untouched for a month) took several sync runs
  // to clear at the old cap, each visit only getting through a fraction of
  // even the 500 candidates within 45s. This still competes with everything
  // else in syncCreatives on a combined "Sync now" (entities + insights +
  // creatives sharing one request), but a creatives-only run (the common
  // case for clearing a backlog like this) has CREATIVES_ONLY_BUDGET_MS
  // (10 min) of headroom to spend here.
  const STALE_THUMBNAIL_BACKFILL_LIMIT = 1500;
  const STALE_THUMBNAIL_BACKFILL_BUDGET_MS = 180_000;
  const staleAdIdRows = await query<{ ad_id: string }>(
    `SELECT DISTINCT m.ad_id
     FROM meta_creative_asset_ad_map m
     JOIN meta_creative_assets a ON a.account_id = m.account_id AND a.asset_key = m.asset_key
     WHERE m.account_id = $1
       AND a.type IN ('image', 'video')
       AND (a.thumbnail_fetched_at IS NULL OR a.thumbnail_fetched_at < now() - interval '${THUMBNAIL_STALE_DAYS} days')
     LIMIT ${STALE_THUMBNAIL_BACKFILL_LIMIT}`,
    [accountId]
  );
  const staleAdIds = staleAdIdRows.map(r => r.ad_id);
  console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncCreatives:staleThumbnailBackfill', count: staleAdIds.length }));
  if (staleAdIds.length > 0) {
    const staleDeadline = Math.min(Date.now() + STALE_THUMBNAIL_BACKFILL_BUDGET_MS, reservedDeadline());
    const AD_LOOKUP_CHUNK = 50;
    for (const chunk of chunkArrayGeneric(staleAdIds, AD_LOOKUP_CHUNK)) {
      if (Date.now() > staleDeadline) break;
      try {
        const u = new URL(`${GRAPH}/`);
        u.searchParams.set('ids', chunk.join(','));
        u.searchParams.set('fields', 'id,effective_status,creative{id,image_url,image_hash,thumbnail_url,video_id,body,title,object_story_spec}');
        u.searchParams.set('access_token', token);
        const res = await fetch(u.toString());
        const json = await res.json() as Record<string, AdCreativeResp | { error?: unknown }>;
        for (const id of chunk) {
          const entry = json[id];
          if (entry && !('error' in entry) && (entry as AdCreativeResp).id) ads.push(entry as AdCreativeResp);
        }
      } catch { /* leave these stale, retried next sync — thumbnail_fetched_at unchanged so it stays in the query above */ }
    }
  }

  const assetsByKey = new Map<string, AssetDerived & { thumbnail: string | null }>();
  // Keyed by `${assetKey}|${adId}` — sums weight when the same ad
  // references the same asset more than once (e.g. two carousel slides
  // sharing one image hash within a single ad), rather than the later
  // write silently overwriting the earlier one's weight.
  const adMapByPair = new Map<string, { assetKey: string; adId: string; weight: number }>();
  const derivedByAdId = new Map<string, AssetDerived[]>();
  for (const ad of ads) {
    if (!ad.id) continue;
    derivedByAdId.set(ad.id, deriveAssets(ad.id, ad.creative));
  }

  // Ports the live route's asset_feed_spec promotion (see creatives/route.ts
  // "thumbOnlyRows" handling). CASE 4 thumb:-keyed assets (DCO/Advantage+
  // ads that expose only creative.thumbnail_url, no single image_hash on
  // the parent creative) were previously left on Meta's tiny 64x64 preview
  // permanently -- the /adimages full-res lookup below only ever scanned
  // image:-prefixed and bare-hash (carousel) keys, never thumb: ones, so
  // this whole asset class silently never got a full-res upgrade. Fetching
  // the creative's asset_feed_spec recovers the real image_hash Meta
  // doesn't expose on the top-level creative for these ad types.
  //
  // Also covers `creative:`-keyed (deriveAssets' "unknown" fallback) assets
  // — DCO ads whose top-level creative exposes literally none of
  // image_hash/image_url/thumbnail_url/link_data.picture (only
  // object_story_spec.page_id), so deriveAssets falls all the way through
  // to the last-resort branch with thumbnail: null and no retry path ever
  // revisits them (the bytes/phash backfill only scans thumbnail IS NOT
  // NULL rows). Confirmed via direct Graph API probe on a stuck Alloy Ops
  // sample: every one of these creatives has real hashes sitting in
  // asset_feed_spec.images[], identical to the thumb: case above — same
  // root cause (DCO's real image data lives only in asset_feed_spec), same
  // fix, just a different pre-promotion assetKey prefix to catch.
  //
  // A `thumb:`/`creative:` asset can also turn out to be a video, not an
  // image: an Advantage+ Placements ad whose asset_feed_spec has no
  // `images[]` at all, only `videos[]` — deriveAssets never sees
  // object_story_spec.video_data.video_id for these (that field is unset;
  // the real video only exists inside asset_feed_spec), so it falls
  // through to the thumbnail_url branch and gets stored as a tiny video
  // poster frame mislabeled type='image'. Confirmed on Omega: a low-res
  // "image" row's stored thumbnail_url was byte-identical to
  // asset_feed_spec.videos[0].thumbnail_url. Checked after images[] so an
  // asset_feed_spec that legitimately has both never gets demoted to
  // video — images[] is the more common/intentional case.
  const creativeIdByAdId = new Map<string, string>();
  for (const ad of ads) if (ad.id && ad.creative?.id) creativeIdByAdId.set(ad.id, ad.creative.id);
  const thumbOnlyCreativeIds = new Set<string>();
  for (const [adId, derivedList] of Array.from(derivedByAdId.entries())) {
    if (derivedList.some(d => d.assetKey.startsWith('thumb:') || d.assetKey.startsWith('creative:'))) {
      const cid = creativeIdByAdId.get(adId);
      if (cid) thumbOnlyCreativeIds.add(cid);
    }
  }
  // Old asset_key values a promotion moves ads AWAY from this run — a
  // previous sync (before this fix existed, or before Meta exposed the
  // hash) already wrote a "thumb:..."/"creative:..." row + ad-map entries
  // for these ads. Promoting assetKey in-memory here does NOT touch that
  // old row, so without explicit cleanup the same ad ends up double-mapped
  // to both the stale key and the new image:<hash>/video:<id> key
  // (double-counted spend/leads, and the dashboard groups by whichever row
  // it meets first — the stale one, in practice). Collected here and
  // deleted after the new rows are written below.
  const promotedFromKeys = new Set<string>();
  if (thumbOnlyCreativeIds.size > 0) {
    const promotionByCreativeId = new Map<string, { kind: 'image'; hash: string } | { kind: 'video'; videoId: string; thumbnail: string | null }>();
    await Promise.all(Array.from(thumbOnlyCreativeIds).map(async cid => {
      try {
        const u = `${GRAPH}/${cid}?fields=asset_feed_spec{images,videos}&access_token=${token}`;
        const res = await fetch(u);
        const json = await res.json() as { asset_feed_spec?: { images?: { hash?: string }[]; videos?: { video_id?: string; thumbnail_url?: string }[] } };
        const firstHash = json.asset_feed_spec?.images?.[0]?.hash;
        if (firstHash && /^[a-f0-9]{20,}$/i.test(firstHash)) {
          promotionByCreativeId.set(cid, { kind: 'image', hash: firstHash });
          return;
        }
        const firstVideo = json.asset_feed_spec?.videos?.[0];
        if (firstVideo?.video_id) {
          promotionByCreativeId.set(cid, { kind: 'video', videoId: firstVideo.video_id, thumbnail: firstVideo.thumbnail_url || null });
        }
      } catch { /* leave those ads' assets as thumb:/creative: */ }
    }));
    if (promotionByCreativeId.size > 0) {
      for (const [adId, derivedList] of Array.from(derivedByAdId.entries())) {
        const cid = creativeIdByAdId.get(adId);
        const promotion = cid ? promotionByCreativeId.get(cid) : undefined;
        if (!promotion) continue;
        for (const d of derivedList) {
          if (d.assetKey.startsWith('thumb:') || d.assetKey.startsWith('creative:')) {
            promotedFromKeys.add(d.assetKey);
            if (promotion.kind === 'image') {
              d.assetKey = `image:${promotion.hash}`;
              // thumb: rows were already type 'image' (CASE 4), so this was a
              // no-op for them; creative: rows are type 'unknown' at their
              // deriveAssets source (the last-resort fallback) and must be
              // corrected here too, or they'd upsert as type='unknown' with a
              // real image hash/thumbnail — wrong type breaks anything that
              // branches on `.type === 'image'` downstream (e.g. the
              // phash-eligibility check a few dozen lines below).
              d.type = 'image';
            } else {
              d.assetKey = `video:${promotion.videoId}`;
              d.type = 'video';
              d.videoId = promotion.videoId;
              // Keep whatever thumbnail deriveAssets already found unless
              // asset_feed_spec offers one — the video-enrichment pass and
              // the width-check in the thumbnail-bytes backfill below both
              // upgrade this to a full-res /thumbnails frame regardless, so
              // this only matters for the gap between now and that pass.
              if (promotion.thumbnail) d.thumbnail = promotion.thumbnail;
            }
          }
        }
      }
    }
  }

  for (const derivedList of Array.from(derivedByAdId.values())) {
    for (const derived of derivedList) {
      const existing = assetsByKey.get(derived.assetKey);
      if (!existing) assetsByKey.set(derived.assetKey, derived);
      else if (!existing.thumbnail && derived.thumbnail) existing.thumbnail = derived.thumbnail;
      const pairKey = `${derived.assetKey}|${derived.adId}`;
      const existingPair = adMapByPair.get(pairKey);
      if (existingPair) existingPair.weight += derived.weight;
      else adMapByPair.set(pairKey, { assetKey: derived.assetKey, adId: derived.adId, weight: derived.weight });
    }
  }
  const adMap = Array.from(adMapByPair.values());

  // Batched upserts — same rationale as syncEntities/syncInsightsChunk. A
  // large account can have thousands of distinct assets and tens of
  // thousands of asset-to-ad mappings; one round-trip per row was enough to
  // trip Railway's Postgres log-rate cap.
  const assetList = Array.from(assetsByKey.values());
  for (const batch of chunkArrayGeneric(assetList, DB_BATCH_SIZE)) {
    await query(
      `INSERT INTO meta_creative_assets (account_id, asset_key, type, thumbnail, thumbnail_fetched_at, video_id, body, title, updated_at)
       SELECT $1, asset_key, type, thumbnail,
              CASE WHEN thumbnail IS NOT NULL THEN now() ELSE NULL END,
              video_id, body, title, now()
       FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
         AS t(asset_key, type, thumbnail, video_id, body, title)
       ON CONFLICT (account_id, asset_key) DO UPDATE SET
         type = EXCLUDED.type,
         thumbnail = COALESCE(EXCLUDED.thumbnail, meta_creative_assets.thumbnail),
         thumbnail_fetched_at = CASE WHEN EXCLUDED.thumbnail IS NOT NULL THEN now() ELSE meta_creative_assets.thumbnail_fetched_at END,
         video_id = EXCLUDED.video_id, body = EXCLUDED.body, title = EXCLUDED.title, updated_at = now()`,
      [
        accountId,
        batch.map(a => a.assetKey), batch.map(a => a.type), batch.map(a => a.thumbnail),
        batch.map(a => a.videoId), batch.map(a => a.body), batch.map(a => a.title),
      ]
    );
  }
  for (const batch of chunkArrayGeneric(adMap, DB_BATCH_SIZE)) {
    await query(
      `INSERT INTO meta_creative_asset_ad_map (account_id, asset_key, ad_id, weight)
       SELECT $1, asset_key, ad_id, weight
       FROM unnest($2::text[], $3::text[], $4::numeric[]) AS t(asset_key, ad_id, weight)
       ON CONFLICT (account_id, asset_key, ad_id) DO UPDATE SET weight = EXCLUDED.weight`,
      [accountId, batch.map(m => m.assetKey), batch.map(m => m.adId), batch.map(m => m.weight)]
    );
  }

  // Clean up stale rows left behind by a promotion (see promotedFromKeys
  // above) — an earlier sync run wrote these under the old thumb:/creative:
  // key before this run's asset_feed_spec lookup recovered the real hash.
  // The ad-map's FK ON DELETE CASCADE (meta_creative_asset_ad_map
  // references meta_creative_assets) handles the ad-map rows automatically
  // once the asset row is gone. Without this, the same ad stays double-
  // mapped to both the old key and the new image:<hash> key forever
  // (double-counted spend/leads, dashboard grouping picks the stale row).
  if (promotedFromKeys.size > 0) {
    await query(
      `DELETE FROM meta_creative_assets WHERE account_id = $1 AND asset_key = ANY($2::text[])`,
      [accountId, Array.from(promotedFromKeys)]
    );
  }

  // 2) Image/video full-res enrichment — same batching as the live routes.
  // Two key shapes carry a real Meta image hash: "image:<hash>" (CASE 3,
  // single-image ads) and a bare "<hash>" (carousel slides — deriveAssets
  // uses slide.image_hash directly, unprefixed, to match the live route's
  // asset identity exactly). Both are eligible for the /adimages full-res
  // lookup; without the bare-hash branch, carousel slides were permanently
  // stuck on Meta's blurry ~64x64 slide.picture preview.
  const hashToAssetKey = new Map<string, string>();
  for (const key of Array.from(assetsByKey.keys())) {
    if (key.startsWith('image:')) {
      const hash = key.slice('image:'.length);
      if (/^[a-f0-9]{20,}$/i.test(hash)) hashToAssetKey.set(hash, key);
    } else if (/^[a-f0-9]{20,}$/i.test(key)) {
      hashToAssetKey.set(key, key);
    }
  }
  const imageHashes = Array.from(hashToAssetKey.keys());
  if (imageHashes.length > 0) {
    try {
      const u = new URL(`${GRAPH}/act_${accountId}/adimages`);
      u.searchParams.set('hashes', JSON.stringify(imageHashes));
      u.searchParams.set('fields', 'hash,url,permalink_url');
      u.searchParams.set('access_token', token);
      const res = await fetch(u.toString());
      const json = await res.json() as { data?: { hash?: string; url?: string; permalink_url?: string }[] };
      for (const img of json.data || []) {
        const better = img.url || img.permalink_url;
        const assetKey = img.hash ? hashToAssetKey.get(img.hash) : undefined;
        if (assetKey && better) {
          await query(
            `UPDATE meta_creative_assets SET thumbnail = $3, thumbnail_fetched_at = now(), updated_at = now() WHERE account_id = $1 AND asset_key = $2`,
            [accountId, assetKey, better]
          );
        }
      }
    } catch { /* leave stored thumbnail as-is */ }
  }

  // Time-boxed like every other sub-pass in this function — this loop was
  // previously the one real gap: no deadline check at all, and its
  // per-chunk fallback (one sequential /advideos/<id> request per video
  // whose batched ids= lookup came back without a source, e.g. any
  // cross-account video — see project_meta_cross_account_videos) can run
  // long on an account with many videos. Confirmed in prod as the actual
  // cause of a 14-minute Omega run that still wrote zero DCO breakdown
  // rows: this section had no logging at all, so it was invisible in
  // SYNC-DIAG output even though it was where all the time went — the
  // reservedDeadline() clamps added to sections 1/1a/1b elsewhere in this
  // function didn't touch this one since it predates all of them.
  const videoEnrichmentDeadline = reservedDeadline();
  const videoIds = Array.from(new Set(Array.from(assetsByKey.values()).filter(a => a.type === 'video' && a.videoId).map(a => a.videoId as string)));
  console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncCreatives:videoEnrichment:start', count: videoIds.length }));
  const VIDEO_CHUNK = 50;
  for (let i = 0; i < videoIds.length; i += VIDEO_CHUNK) {
    if (Date.now() > videoEnrichmentDeadline) break;
    const chunk = videoIds.slice(i, i + VIDEO_CHUNK);
    try {
      const u = new URL(`${GRAPH}/`);
      u.searchParams.set('ids', chunk.join(','));
      u.searchParams.set('fields', 'source,picture');
      u.searchParams.set('access_token', token);
      const res = await fetch(u.toString());
      const json = await res.json() as Record<string, { source?: string; picture?: string; error?: { code?: number; error_subcode?: number } }>;
      for (const vid of chunk) {
        if (Date.now() > videoEnrichmentDeadline) break;
        let entry = json[vid];
        const failedAuth = entry?.error?.code === 100 && entry?.error?.error_subcode === 33;
        if ((!entry?.source || failedAuth) ) {
          try {
            const u2 = `${GRAPH}/act_${accountId}/advideos/${vid}?fields=source,picture&access_token=${token}`;
            const res2 = await fetch(u2);
            const json2 = await res2.json() as { source?: string; picture?: string };
            entry = { source: entry?.source || json2.source, picture: entry?.picture || json2.picture };
          } catch { /* keep whatever we had */ }
        }
        if (entry?.source) {
          await query(
            `UPDATE meta_creative_assets SET video_source = $3, video_source_fetched_at = now(), updated_at = now() WHERE account_id = $1 AND asset_key = $2`,
            [accountId, `video:${vid}`, entry.source]
          );
        }
        if (entry?.picture) {
          // Unconditional overwrite, NOT COALESCE(thumbnail, ...) — the
          // earlier /ads pass (deriveAssets) already wrote SOME thumbnail
          // for this video (its own fallback chain lands on
          // creative.thumbnail_url when object_story_spec has no
          // video_data.image_url), but that fallback is Meta's
          // session-authenticated facebook.com/ads/image/?d=... endpoint —
          // it 403s/errors for any browser without an active Meta login, so
          // it renders as a broken image (dashboard's onerror then shows
          // "NO PREVIEW") even though the DB row looks populated. This
          // advideos-sourced `picture` field is a public fbcdn.net CDN URL
          // that works for any viewer, so it must always win over whatever
          // COALESCE would have protected.
          await query(
            `UPDATE meta_creative_assets SET thumbnail = $3, thumbnail_fetched_at = now(), updated_at = now() WHERE account_id = $1 AND asset_key = $2`,
            [accountId, `video:${vid}`, entry.picture]
          );
        }
      }
    } catch { /* leave stored video source as-is */ }
  }
  console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncCreatives:videoEnrichment:done' }));

  // 1a) Orphaned-hash backfill — asset_keys with real breakdown/spend
  // history but NO meta_creative_assets row and, critically, no
  // meta_creative_asset_ad_map entry either (so the AD_METADATA_BACKFILL
  // pass above, which keys off missing ad-map rows, can never reach them —
  // its LEFT JOIN finds zero candidates for these ad_ids since the ad
  // itself already resolved fine, just under a DIFFERENT image_hash).
  //
  // Root cause (confirmed via direct Graph API probe on AF Regional Omega:
  // 208 of 285 card-rendering assets, ~73%, affected): Meta's DCO
  // per-asset breakdown insights (image_asset/video_asset) report the
  // exact image hash that was actually shown for each historical
  // impression, but the /ads creative{image_hash} fetch above only ever
  // returns the ad's CURRENT creative image. When an ad's image was
  // swapped/edited after it already had delivery, the old hash still has
  // real historical spend in meta_asset_breakdown_daily but is permanently
  // invisible to any ad-centric fetch — deriveAssets never produces it, so
  // it has no ad-map entry to backfill from, unlike the DELETED/ARCHIVED-ad
  // case AD_METADATA_BACKFILL_LIMIT above already handles.
  //
  // Fix: resolve these hashes directly via /adimages, which is an
  // ACCOUNT-level image library lookup (not ad-scoped) — confirmed old
  // hashes still resolve there with status: ACTIVE even after no longer
  // being referenced by any current ad creative. No ad_id to attribute a
  // body/title/ad-map row to, so this inserts a metadata-only
  // meta_creative_assets row (thumbnail + type) with no ad-map entry; the
  // asset still renders correctly since the dashboard's card list is
  // driven by meta_asset_breakdown_daily.asset_key, not the ad-map.
  // Time-boxed like every other backfill sub-pass in this function — added
  // after this pass caused Omega's DCO breakdown fetch (the step that
  // actually matters most, since it populates campaign_name/spend/results)
  // to get starved of budget on a creatives-only run: the per-video branch
  // below has no batching (unlike the image branch's single /adimages
  // call), so an unbounded video count could burn the ENTIRE
  // CREATIVES_ONLY_BUDGET_MS (10 min) before the breakdown fetch even
  // starts, on top of AD_METADATA_BACKFILL_BUDGET_MS (45s) and
  // STALE_THUMBNAIL_BACKFILL_BUDGET_MS (3min) already running ahead of it.
  // Images and videos get their own quotas, highest spend first: one
  // unordered LIMIT over both used to let hundreds of unresolvable
  // cross-account videos (see memory: meta blocks cross-account video
  // lookups) fill every slot run after run, starving images that WOULD
  // resolve. Confirmed 2026-09-22 on the old Alloy account: 1,015 video
  // orphans vs 2,755 image orphans, and adimages resolved 300/300 of the
  // images probed.
  const ORPHANED_IMAGE_BACKFILL_LIMIT = 300;
  const ORPHANED_VIDEO_BACKFILL_LIMIT = 40;
  const ORPHANED_HASH_BACKFILL_BUDGET_MS = 60_000;
  // adimages?hashes=[...] caps its response at 25 images unless `limit` is
  // set and paging is followed — one un-paginated call for 150 hashes came
  // back with 25 on every account tested, so the old single call could never
  // recover more than 25 per sync run. Meta also rejects very long hash
  // lists, hence 50 per request.
  const ADIMAGES_HASHES_PER_CALL = 50;
  // Two distinct ways a breakdown-referenced asset_key can still need this
  // lookup: (a) no meta_creative_assets row at all yet (a.asset_key IS NULL
  // — the original case this pass covered), or (b) a row DOES exist but was
  // created from deriveAssets()'s thumb:/creative: CASE-4 fallback for a
  // DIFFERENT ad using the same visual asset, so it's stuck on a stale
  // placeholder URL with thumbnail_fetched_at never set — a real DCO ad can
  // reference several image hashes via asset_feed_spec.images[], but the
  // thumbOnlyCreativeIds promotion above only ever recovers images[0], so
  // every OTHER hash the breakdown sync's own image_asset.hash attribution
  // writes a row for is invisible to the per-run assetsByKey enrichment loop
  // above forever (deriveAssets() never emits that exact key again).
  // Confirmed on a real account: /adimages returns a genuine full-resolution
  // image for one of these "existing but never enriched" rows.
  const orphanedRows = await query<{ asset_key: string }>(
    `(SELECT bd.asset_key, SUM(bd.spend) AS spend
      FROM meta_asset_breakdown_daily bd
      LEFT JOIN meta_creative_assets a ON a.account_id = bd.account_id AND a.asset_key = bd.asset_key
      WHERE bd.account_id = $1 AND bd.asset_key LIKE 'image:%'
        AND (a.asset_key IS NULL OR a.thumbnail_fetched_at IS NULL)
      GROUP BY bd.asset_key ORDER BY spend DESC LIMIT ${ORPHANED_IMAGE_BACKFILL_LIMIT})
     UNION ALL
     (SELECT bd.asset_key, SUM(bd.spend) AS spend
      FROM meta_asset_breakdown_daily bd
      LEFT JOIN meta_creative_assets a ON a.account_id = bd.account_id AND a.asset_key = bd.asset_key
      WHERE bd.account_id = $1 AND bd.asset_key LIKE 'video:%'
        AND (a.asset_key IS NULL OR a.thumbnail_fetched_at IS NULL)
      GROUP BY bd.asset_key ORDER BY spend DESC LIMIT ${ORPHANED_VIDEO_BACKFILL_LIMIT})`,
    [accountId]
  );
  console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncCreatives:orphanedHashBackfill', count: orphanedRows.length }));
  if (orphanedRows.length > 0) {
    const orphanedHashDeadline = Math.min(Date.now() + ORPHANED_HASH_BACKFILL_BUDGET_MS, reservedDeadline());
    const orphanedImageHashes: string[] = [];
    const orphanedVideoIds: string[] = [];
    for (const r of orphanedRows) {
      if (r.asset_key.startsWith('image:')) orphanedImageHashes.push(r.asset_key.slice('image:'.length));
      else orphanedVideoIds.push(r.asset_key.slice('video:'.length));
    }
    if (orphanedImageHashes.length > 0) {
      try {
        // Chunked + paginated (see ADIMAGES_HASHES_PER_CALL above).
        const resolved: { hash?: string; url?: string; permalink_url?: string }[] = [];
        for (const hashChunk of chunkArrayGeneric(orphanedImageHashes, ADIMAGES_HASHES_PER_CALL)) {
          if (Date.now() > orphanedHashDeadline) break;
          const u = new URL(`${GRAPH}/act_${accountId}/adimages`);
          u.searchParams.set('hashes', JSON.stringify(hashChunk));
          u.searchParams.set('fields', 'hash,url,permalink_url');
          u.searchParams.set('limit', '100');
          u.searchParams.set('access_token', token);
          let next: string | null = u.toString();
          while (next) {
            const res = await fetch(next);
            const json = await res.json() as { data?: { hash?: string; url?: string; permalink_url?: string }[]; paging?: { next?: string } };
            resolved.push(...(json.data || []));
            next = json.paging?.next || null;
          }
        }
        for (const img of resolved) {
          const url = img.url || img.permalink_url;
          if (!img.hash || !url) continue;
          await query(
            `INSERT INTO meta_creative_assets (account_id, asset_key, type, thumbnail, thumbnail_fetched_at, updated_at)
             VALUES ($1, $2, 'image', $3, now(), now())
             ON CONFLICT (account_id, asset_key) DO UPDATE SET
               thumbnail = CASE WHEN meta_creative_assets.thumbnail_fetched_at IS NULL THEN EXCLUDED.thumbnail ELSE meta_creative_assets.thumbnail END,
               thumbnail_fetched_at = CASE WHEN meta_creative_assets.thumbnail_fetched_at IS NULL THEN now() ELSE meta_creative_assets.thumbnail_fetched_at END,
               updated_at = now()`,
            [accountId, `image:${img.hash}`, url]
          );
        }
      } catch { /* leave these asset_keys without metadata this run, retried next sync */ }
    }
    if (orphanedVideoIds.length > 0) {
      // Same account-level-lookup rationale as the image case, but videos
      // have no /adimages equivalent — reuse the existing ids= video lookup
      // (source+picture) the enrichment pass above already does per ad;
      // here there's no ad to key off of, so look the video up directly by
      // its own id, same fallback to /advideos for cross-account cases.
      for (const vid of orphanedVideoIds) {
        if (Date.now() > orphanedHashDeadline) break;
        try {
          const u = `${GRAPH}/${vid}?fields=source,picture&access_token=${token}`;
          const res = await fetch(u);
          const json = await res.json() as { source?: string; picture?: string; error?: unknown };
          let picture = !('error' in json) ? json.picture : undefined;
          let source = !('error' in json) ? json.source : undefined;
          if (!picture) {
            try {
              const u2 = `${GRAPH}/act_${accountId}/advideos/${vid}?fields=source,picture&access_token=${token}`;
              const res2 = await fetch(u2);
              const json2 = await res2.json() as { source?: string; picture?: string };
              picture = picture || json2.picture;
              source = source || json2.source;
            } catch { /* leave as-is */ }
          }
          if (picture) {
            await query(
              `INSERT INTO meta_creative_assets (account_id, asset_key, type, thumbnail, thumbnail_fetched_at, video_id, video_source, video_source_fetched_at, updated_at)
               VALUES ($1, $2, 'video', $3, now(), $4, $5, CASE WHEN $5::text IS NOT NULL THEN now() ELSE NULL END, now())
               ON CONFLICT (account_id, asset_key) DO UPDATE SET
                 thumbnail = CASE WHEN meta_creative_assets.thumbnail_fetched_at IS NULL THEN EXCLUDED.thumbnail ELSE meta_creative_assets.thumbnail END,
                 thumbnail_fetched_at = CASE WHEN meta_creative_assets.thumbnail_fetched_at IS NULL THEN now() ELSE meta_creative_assets.thumbnail_fetched_at END,
                 video_source = COALESCE(meta_creative_assets.video_source, EXCLUDED.video_source),
                 updated_at = now()`,
              [accountId, `video:${vid}`, picture, vid, source || null]
            );
          }
        } catch { /* leave this asset_key without metadata this run, retried next sync */ }
      }
    }
  }

  // 1b) Thumbnail-bytes + perceptual-hash backfill. Downloads the actual
  // image bytes behind the stored `thumbnail` URL and persists them
  // (thumbnail_bytes/thumbnail_content_type) so the dashboard never shows
  // "NO PREVIEW" again once a row has been through this pass — Meta's CDN
  // URLs expire (~4 days via the `oe=` param), some are session-gated
  // facebook.com/ads/image/?d=... links that 403 without an active Meta
  // login, and cross-account video lookups fail outright, but a
  // downloaded byte never expires (see 027_creative_asset_bytes.sql).
  // Covers both image and video assets, since videos have a poster
  // thumbnail too — this is a strict superset of the old phash-only query,
  // which only ever ran for type = 'image'.
  //
  // Perceptual-hash computation (lets read-time grouping merge two
  // asset_key rows that are the same visual photo uploaded twice under
  // different Meta image_hash values, since Meta hashes uploaded file
  // bytes, not pixel content; see 014_creative_asset_phash.sql) rides
  // along on the SAME fetch for image assets only — a real consolidation,
  // since both used to fetch the same bytes independently (this block, and
  // separately lib/phash.ts's live-route equivalent, which is unaffected).
  // Runs after the full-res thumbnail enrichment above so it always
  // downloads the best available image, not a stale low-res one. try/catch
  // per row: one broken or unreachable thumbnail URL must not abort the
  // batch or the rest of the sync.
  // Ordered by total spend (highest first), not left to whatever arbitrary
  // scan order Postgres happens to return — a large account's backlog
  // takes several syncs to fully clear (limited per run below), and
  // without this the exact assets an admin/client is most likely to be
  // looking at (highest-spend, top-of-list when sorted by CPL/spend) could
  // sit unbackfilled indefinitely if they simply weren't early in whatever
  // order an unordered scan happened to return. COALESCE to 0 so an asset
  // with no matching breakdown row yet (spend not aggregated there) still
  // gets backfilled, just after everything with known spend.
  const thumbnailBytesCandidates = await query<{ asset_key: string; thumbnail: string; type: string }>(
    `SELECT a.asset_key, a.thumbnail, a.type
     FROM meta_creative_assets a
     LEFT JOIN (
       SELECT asset_key, SUM(spend) AS total_spend
       FROM meta_asset_breakdown_daily WHERE account_id = $1 GROUP BY asset_key
     ) s ON s.asset_key = a.asset_key
     WHERE a.account_id = $1 AND a.thumbnail IS NOT NULL
       AND (
         a.thumbnail_bytes IS NULL
         OR a.thumbnail_bytes_fetched_at < now() - interval '${THUMBNAIL_BYTES_STALE_DAYS} days'
         OR a.phash IS NULL
       )
     -- Creatives of ads running now first (what the coach board / client
     -- dashboards are showing today), never-stored before refreshes, then
     -- by spend. A new account backlog otherwise left running ads blank for weeks.
     ORDER BY EXISTS (
                SELECT 1 FROM meta_creative_asset_ad_map m
                JOIN meta_entities e ON e.account_id = m.account_id AND e.level = 'ad' AND e.entity_id = m.ad_id AND e.effective_status = 'ACTIVE'
                WHERE m.account_id = a.account_id AND m.asset_key = a.asset_key
              ) DESC,
              (a.thumbnail_bytes IS NULL) DESC,
              COALESCE(s.total_spend, 0) DESC
     LIMIT ${THUMBNAIL_BYTES_BACKFILL_LIMIT}`,
    [accountId]
  );
  console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncCreatives:thumbnailBytesBackfill', count: thumbnailBytesCandidates.length }));
  // Download + store preview bytes for the given rows until `deadline`.
  // Shared by the backfill right below and by the running-ads pass at the end
  // of syncCreatives (storeActivePreviews). Returns how many rows it tried and
  // how many it actually stored, for the SYNC-DIAG lines.
  const storeThumbnailBytes = async (
    candidates: { asset_key: string; thumbnail: string; type: string }[],
    deadline: number,
  ): Promise<{ attempted: number; stored: number }> => {
    let attempted = 0;
    let stored = 0;
    for (const row of candidates) {
      if (Date.now() > deadline) break;
      attempted++;
      try {
        let sourceUrl = row.thumbnail;
        // Meta CDN links carry their expiry (oe=<hex unix time>); don't spend
        // the time budget downloading one that's known dead.
        let res = metaCdnUrlExpired(sourceUrl) ? null : await fetch(sourceUrl);
        if (!res || !res.ok) {
          // Expired / blocked link. Images can be looked up fresh by hash in
          // this account; a video's fresh link only arrives with the next
          // breakdown sync (see the preview upsert), so skip it until then.
          if (!row.asset_key.startsWith('image:')) continue;
          const fresh = await resolveFullResThumbnail(accountId, token, row.asset_key, 0).catch(() => null);
          if (!fresh || fresh === sourceUrl) continue;
          sourceUrl = fresh;
          res = await fetch(sourceUrl);
          if (!res.ok) continue;
        }
        let bytes = Buffer.from(await res.arrayBuffer());
        let contentType = res.headers.get('content-type') || 'image/jpeg';

        // If what we just downloaded is narrower than THUMBNAIL_MIN_WIDTH,
        // it's almost certainly Meta's small list-view preview (see
        // THUMBNAIL_MIN_WIDTH's comment) rather than a genuinely tiny ad
        // creative — try to swap in the largest copy Meta has before this
        // row's bytes get persisted, so a freshly-synced creative doesn't
        // land low-res the way it did before this check existed.
        const width = (await sharp(bytes).metadata().catch(() => null))?.width || 0;
        let finalWidth = width;
        if (width > 0 && width < THUMBNAIL_MIN_WIDTH) {
          const larger = await resolveFullResThumbnail(accountId, token, row.asset_key, width).catch(() => null);
          if (larger) {
            const res2 = await fetch(larger);
            if (res2.ok) {
              const bytes2 = Buffer.from(await res2.arrayBuffer());
              const width2 = (await sharp(bytes2).metadata().catch(() => null))?.width || 0;
              if (width2 > width) {
                sourceUrl = larger;
                bytes = bytes2;
                contentType = res2.headers.get('content-type') || contentType;
                finalWidth = width2;
              }
            }
          }
        }

        // Never shrink a stored preview. The 30-day refresh re-downloads every
        // preview; on older accounts the full-res lookup above often fails and
        // only Meta's 64×64 list placeholder comes back, which used to overwrite
        // a sharp preview (Rob Moffett went from 57 to 276 blurry images in Nov
        // 2026). When the stored bytes are wider than what we just got, keep
        // them and only mark the row as checked (filling phash if it's missing).
        if (finalWidth < THUMBNAIL_MIN_WIDTH) {
          const [stored] = await query<{ thumbnail_bytes: Buffer | null }>(
            `SELECT thumbnail_bytes FROM meta_creative_assets WHERE account_id = $1 AND asset_key = $2`,
            [accountId, row.asset_key]
          );
          const storedBytes = stored?.thumbnail_bytes;
          const storedWidth = storedBytes ? (await sharp(storedBytes).metadata().catch(() => null))?.width || 0 : 0;
          if (storedBytes && storedWidth > finalWidth) {
            const storedHash = await computePhash(storedBytes).catch(() => null);
            await query(
              `UPDATE meta_creative_assets
               SET thumbnail_bytes_fetched_at = now(), phash = COALESCE(phash, $3)
               WHERE account_id = $1 AND asset_key = $2`,
              [accountId, row.asset_key, storedHash]
            );
            continue;
          }
        }

        // Compute a phash for videos too, from the downloaded poster/thumbnail
        // frame — hashes the poster IMAGE, not the video stream itself, so
        // this only merges two video uploads when Meta auto-selected a
        // visually similar poster frame for both (common for a re-uploaded
        // identical file, not guaranteed). Was image-only before; clustering
        // itself (clusterByPerceptualHash) already treats any row with a
        // phash the same regardless of type, so no change needed there.
        const hash = await computePhash(bytes);
        await query(
          `UPDATE meta_creative_assets
           SET thumbnail = $3, thumbnail_bytes = $4, thumbnail_content_type = $5, thumbnail_bytes_fetched_at = now(),
               phash = COALESCE($6, phash)
           WHERE account_id = $1 AND asset_key = $2`,
          [accountId, row.asset_key, sourceUrl, bytes, contentType, hash]
        );
        stored++;
      } catch { /* leave bytes/phash as-is, retried next sync */ }
    }
    return { attempted, stored };
  };

  // Rows the backfill below doesn't reach get a second, late pass at the end
  // of syncCreatives (storeBackfillLeftovers), once the breakdown is done.
  let thumbnailBytesLeftovers: typeof thumbnailBytesCandidates = [];
  if (thumbnailBytesCandidates.length > 0) {
    const thumbnailBytesStart = Date.now();
    const thumbnailBytesDeadline = Math.min(thumbnailBytesStart + THUMBNAIL_BYTES_BACKFILL_BUDGET_MS, reservedDeadline());
    const { attempted, stored } = await storeThumbnailBytes(thumbnailBytesCandidates, thumbnailBytesDeadline);
    thumbnailBytesLeftovers = thumbnailBytesCandidates.slice(attempted);
    // msAvailable <= 0 means the earlier steps already used up this step's
    // share of the budget (found 2026-12-04: Canada AF / Omega / Alloy BM2
    // logged count 500 every night yet stored nothing for 10-15 days;
    // confirmed again 2026-12-16 on Omega: msAvailable -6770, attempted 0).
    console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncCreatives:thumbnailBytesBackfill:done', msAvailable: thumbnailBytesDeadline - thumbnailBytesStart, attempted, stored }));
  }

  // Late pass for whatever the backfill above didn't reach. It runs after the
  // breakdown step, so it can't take time from it, and has its own budget
  // instead of reservedDeadline() — which on the big accounts has already
  // passed before the backfill starts, so their previews were never stored
  // or upgraded (blurry 64px placeholders stayed for weeks).
  const storeBackfillLeftovers = async () => {
    if (thumbnailBytesLeftovers.length === 0) return;
    try {
      const { attempted, stored } = await storeThumbnailBytes(thumbnailBytesLeftovers, Date.now() + THUMBNAIL_BYTES_LATE_BUDGET_MS);
      console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncCreatives:thumbnailBytesBackfill:late:done', candidates: thumbnailBytesLeftovers.length, attempted, stored }));
    } catch (err) {
      console.error('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncCreatives:thumbnailBytesBackfill:late:error', error: err instanceof Error ? err.message : String(err) }));
    }
  };

  // Running-ads preview pass, run LAST in syncCreatives (after the breakdown
  // step has just refreshed every running creative's preview link). Own small
  // budget, not clamped to reservedDeadline(): the backfill above can be
  // starved on big accounts, which left a brand-new club (AF Yorkton, Dec
  // 2026) with no images on its dashboard. Only rows with NO stored bytes on
  // ACTIVE ads, so it's usually a handful of downloads.
  const storeActivePreviews = async () => {
    try {
      const rows = await query<{ asset_key: string; thumbnail: string; type: string }>(
        `SELECT a.asset_key, a.thumbnail, a.type
         FROM meta_creative_assets a
         WHERE a.account_id = $1 AND a.thumbnail IS NOT NULL AND a.thumbnail_bytes IS NULL
           AND EXISTS (
             SELECT 1 FROM meta_creative_asset_ad_map m
             JOIN meta_entities e ON e.account_id = m.account_id AND e.level = 'ad' AND e.entity_id = m.ad_id AND e.effective_status = 'ACTIVE'
             WHERE m.account_id = a.account_id AND m.asset_key = a.asset_key
           )
         ORDER BY a.thumbnail_fetched_at DESC NULLS LAST
         LIMIT ${ACTIVE_PREVIEW_PASS_LIMIT}`,
        [accountId]
      );
      if (rows.length === 0) return;
      const { attempted, stored } = await storeThumbnailBytes(rows, Date.now() + ACTIVE_PREVIEW_PASS_BUDGET_MS);
      console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncCreatives:activePreviews:done', candidates: rows.length, attempted, stored }));
    } catch (err) {
      console.error('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncCreatives:activePreviews:error', error: err instanceof Error ? err.message : String(err) }));
    }
  };

  // 3) DCO per-asset-per-day breakdown (image_asset / video_asset). Walks
  // the same top-up (recent days, every run) / month-chunked recent-first
  // backfill split as syncInsights (see buildSyncRanges / runRangeToCompletion) —
  // repeat "Sync now" clicks used to always re-walk the full 37-month range
  // here, which is both slow and needlessly overwrote already-final days.
  const breakdownTypes: ('image_asset' | 'video_asset')[] = ['image_asset', 'video_asset'];

  // Same per-campaign Results rule as syncInsightsChunk (see
  // ADS_MANAGER_RESULTS_ACCOUNTS), looked up by ad id here since breakdown
  // rows carry ad_id but not campaign_id. null = account not in scope.
  const breakdownResultsRules = await getResultsRules(accountId);
  const runBreakdownRange = async (range: { since: string; until: string; kind: 'topup' | 'backfill' }, deadline?: number): Promise<{ persisted: string | null; reachedSince: boolean }> => {
    const chunksAscending = chunkRange(range.since, range.until, CHUNK_DAYS);
    const chunks = range.kind === 'backfill' ? [...chunksAscending].reverse() : chunksAscending;
    console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'runBreakdownRange:chunks', chunkCount: chunks.length, kind: range.kind, since: range.since, until: range.until }));
    if (chunks.length === 0) return { persisted: null, reachedSince: false };

    // completed[i] flips true once BOTH breakdown types finish for chunk i;
    // the persisted watermark only advances past a gap-free completed
    // prefix, same rationale as syncInsights (a mid-run crash loses at most
    // a few chunks, not the whole range). gapped[i] marks a chunk that
    // completed but had at least one campaign-batch silently skipped after
    // exhausting the row-cap fallback (see fetchBreakdownChunkWithRowCapFallback)
    // — the watermark must stop AT, not past, the first gapped chunk so the
    // next sync retries it, same as syncInsights's own gapped tracking.
    // Previously this function had no such tracking at all, meaning a
    // partially-failed chunk could get marked fully done and never revisited.
    const completed = new Array(chunks.length).fill(false);
    const gapped = new Array(chunks.length).fill(false);
    const typesRemaining = new Array(chunks.length).fill(breakdownTypes.length);
    let persistedIdx = -1;
    let persistedValue: string | null = null;

    const persistUpTo = async (idx: number) => {
      if (idx <= persistedIdx) return;
      persistedIdx = idx;
      if (range.kind === 'backfill') {
        persistedValue = chunks[idx].since;
        await query(`UPDATE agency_meta_sync_state SET creatives_earliest_synced = $2, updated_at = now() WHERE account_id = $1`, [accountId, persistedValue]);
      }
    };

    const units: { breakdown: 'image_asset' | 'video_asset'; chunkIdx: number; chunk: { since: string; until: string } }[] = [];
    for (let i = 0; i < chunks.length; i++) for (const b of breakdownTypes) units.push({ breakdown: b, chunkIdx: i, chunk: chunks[i] });

    // Campaign IDs to batch this range's breakdown requests by (see
    // fetchBreakdownChunkWithRowCapFallback) — resolved once per range,
    // not per chunk/unit, since it's the same account-wide list either way.
    //
    // ARCHIVED campaigns are deliberately excluded here — confirmed via
    // direct Graph API testing that Meta's breakdown endpoint silently
    // returns {data: []} the moment ANY filtering clause touches an
    // ARCHIVED campaign's ad (campaign.id IN, ad.id IN, even combined with
    // an explicit effective_status filter), while the identical request
    // with NO filtering returns that ad's real data correctly. Batching
    // ARCHIVED IDs into campaign.id filters was therefore pure wasted
    // effort — every such batch always came back empty. This is scoped to
    // ONLY the breakdown path (not campaignIdsForAccount itself, which
    // also feeds the plain insights sync — unconfirmed whether that
    // endpoint has the same bug, so left untouched there). ARCHIVED
    // campaigns' breakdown data is instead covered by
    // fetchArchivedBreakdownChunkUnfiltered below.
    const allRangeCampaignIds = await campaignIdsForAccount(accountId, { since: range.since, until: range.until });
    const archivedCampaignIdSet = new Set(
      (await query<{ entity_id: string }>(
        `SELECT entity_id FROM meta_entities WHERE account_id = $1 AND level = 'campaign' AND effective_status = 'ARCHIVED'`,
        [accountId]
      )).map(r => r.entity_id)
    );
    const rangeCampaignIds = allRangeCampaignIds.filter(id => !archivedCampaignIdSet.has(id));
    console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'runBreakdownRange:campaignIds', totalCount: allRangeCampaignIds.length, nonArchivedCount: rangeCampaignIds.length, unitCount: units.length }));

    await runPooled(units, SYNC_CONCURRENCY, async ({ breakdown, chunkIdx, chunk }) => {
      // Previously one unbounded request for the whole account's breakdown
      // in this 3-day window — on a high-volume window that deterministically
      // exceeds Meta's row cap, retrying the SAME oversized request (as
      // fetchMetaWithRetry alone would) can never succeed. Batching by
      // campaign ID with automatic halving on a row-cap error (same
      // machinery syncInsights already uses) actually shrinks the request
      // until it fits.
      const { rows, hadGaps: chunkHadGaps } = await fetchBreakdownChunkWithRowCapFallback(accountId, token, breakdown, chunk.since, chunk.until, rangeCampaignIds, deadline);
      if (chunkHadGaps) gapped[chunkIdx] = true;

      // Second pass to cover ARCHIVED campaigns (excluded from
      // rangeCampaignIds above — see the comment there). Only run when this
      // account actually has archived campaigns, so accounts without any
      // (the common case) pay zero extra API cost.
      if (archivedCampaignIdSet.size > 0 && await archivedBreakdownPassNeeded(accountId, chunk.since, chunk.until)) {
        const archivedResult = await fetchArchivedBreakdownChunkUnfiltered(accountId, token, breakdown, chunk.since, chunk.until, deadline);
        console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'runBreakdownRange:unit:archivedDone', breakdown, chunkIdx, rowCount: archivedResult.rows.length, hadGaps: archivedResult.hadGaps }));
        // fetchArchivedBreakdownChunkUnfiltered returns EVERY ad's rows for
        // this window (no server-side way to filter to just archived
        // campaigns' ads), so it necessarily re-includes every ad already
        // covered by the filtered fetch above. Merging both sets additively
        // (as preparedByKey below does on key collision) would double that
        // overlap's spend/impressions/etc — confirmed on a real account
        // (216024513873696, 90% archived) where the breakdown table's total
        // came out at exactly 2x true campaign-level spend. Drop any
        // already-covered ad_id here so only genuinely-archived-campaign ads
        // contribute rows from this unfiltered fetch.
        const alreadyCoveredAdIds = new Set(rows.map(r => r.ad_id).filter(Boolean));
        const archivedOnlyRows = archivedResult.rows.filter(r => r.ad_id && !alreadyCoveredAdIds.has(r.ad_id));
        rows.push(...archivedOnlyRows);
        if (archivedResult.hadGaps) gapped[chunkIdx] = true;
      }

      interface PreparedBreakdown { assetKey: string; adId: string; date: string; spend: number; impressions: number; linkClicks: number; results: number; reach: number; campaignName: string }
      // Keyed by `${assetKey}|${adId}|${date}` and summed on collision — Meta
      // can return the same (asset, ad, day) combination more than once within
      // a single breakdown fetch (e.g. across attribution-window buckets), and
      // a batched multi-row upsert can't touch the same conflict target twice
      // in one statement ("ON CONFLICT DO UPDATE command cannot affect row a
      // second time"), unlike the old row-by-row loop where each write was its
      // own statement and simply overwrote the previous one.
      const preparedByKey = new Map<string, PreparedBreakdown>();
      for (const r of rows) {
        const assetHash = breakdown === 'image_asset' ? r.image_asset?.hash : r.video_asset?.video_id;
        const assetKey = breakdown === 'image_asset' ? (assetHash ? `image:${assetHash}` : null) : (assetHash ? `video:${assetHash}` : null);
        if (!assetKey || !r.ad_id || !r.date_start) continue;
        const key = `${assetKey}|${r.ad_id}|${r.date_start}`;
        const spend = parseFloat(r.spend || '0') || 0;
        const impressions = parseInt(r.impressions || '0', 10) || 0;
        const linkClicks = parseInt(r.inline_link_clicks || '0', 10) || 0;
        const campaignName = r.campaign_name || '';
        const results = breakdownResultsRules
          ? resultsUnderRule(r.actions, breakdownResultsRules.byAd.get(r.ad_id) || 'lead')
          : resolveResultsFromActions(r.actions, campaignName);
        const reach = parseInt(r.reach || '0', 10) || 0;
        const existing = preparedByKey.get(key);
        if (existing) {
          existing.spend += spend;
          existing.impressions += impressions;
          existing.linkClicks += linkClicks;
          existing.results += results;
          // Reach is a deduplicated unique-user count — summing it across
          // duplicate rows for the SAME (asset, ad, day) the way spend/
          // impressions are summed would double-count reached users. Meta
          // returns the same reach value on every duplicate row for one
          // entity+day (they only differ by attribution-window bucket, which
          // reach doesn't vary by), so max is the correct collapse here, not sum.
          existing.reach = Math.max(existing.reach, reach);
          // campaignName isn't part of the aggregation key and Meta returns
          // the same name for the same ad+day across attribution buckets —
          // first-seen value is fine, no need to overwrite on collision.
        } else {
          preparedByKey.set(key, { assetKey, adId: r.ad_id, date: r.date_start, spend, impressions, linkClicks, results, reach, campaignName });
        }
      }
      const prepared = Array.from(preparedByKey.values());

      // Preview link per asset_key from the same rows — free, no extra Graph
      // calls. Without this, a creative whose ad-level lookup fails (the
      // common case for deleted/old ads) never gets a meta_creative_assets
      // row at all, so the dashboard shows "NO PREVIEW" and the Theme
      // Breakdown page could not even count its spend before v1.0.55.
      // Confirmed 2026-09-22: 37% of the old Alloy account's breakdown spend
      // ($280k) had no row or no bytes while Meta still served every image.
      const previewByKey = new Map<string, string>();
      for (const r of rows) {
        const assetHash = breakdown === 'image_asset' ? r.image_asset?.hash : r.video_asset?.video_id;
        const previewUrl = breakdown === 'image_asset' ? r.image_asset?.url : r.video_asset?.thumbnail_url;
        if (assetHash && previewUrl && /^https?:\/\//.test(previewUrl)) previewByKey.set(`${breakdown === 'image_asset' ? 'image' : 'video'}:${assetHash}`, previewUrl);
      }

      // Batched upsert — this is the highest-volume write in the whole sync
      // (per asset × per ad × per day), the main source of the row-by-row
      // Postgres log flood this batching pass fixes.
      for (const batch of chunkArrayGeneric(prepared, DB_BATCH_SIZE)) {
        await query(
          `INSERT INTO meta_asset_breakdown_daily (account_id, asset_key, ad_id, date, spend, impressions, link_clicks, results, reach, campaign_name)
           SELECT $1, asset_key, ad_id, date::date, spend, impressions, link_clicks, results, reach, campaign_name
           FROM unnest($2::text[], $3::text[], $4::text[], $5::numeric[], $6::bigint[], $7::bigint[], $8::bigint[], $9::bigint[], $10::text[])
             AS t(asset_key, ad_id, date, spend, impressions, link_clicks, results, reach, campaign_name)
           ON CONFLICT (account_id, asset_key, ad_id, date) DO UPDATE SET
             spend = EXCLUDED.spend, impressions = EXCLUDED.impressions, link_clicks = EXCLUDED.link_clicks, results = EXCLUDED.results,
             reach = EXCLUDED.reach, campaign_name = EXCLUDED.campaign_name`,
          [
            accountId,
            batch.map(p => p.assetKey), batch.map(p => p.adId), batch.map(p => p.date),
            batch.map(p => p.spend), batch.map(p => p.impressions), batch.map(p => p.linkClicks), batch.map(p => p.results), batch.map(p => p.reach),
            batch.map(p => p.campaignName),
          ]
        );
      }

      // Create the asset row (or fill in a missing thumbnail) from the
      // breakdown row's own link. Only ever fills gaps: a row that already
      // has a fetched thumbnail keeps it, since the per-ad creative lookup
      // above is the richer source (body/title/video source). The 1b bytes
      // backfill then downloads these like any other thumbnail URL.
      const previewEntries = Array.from(previewByKey.entries());
      for (const batch of chunkArrayGeneric(previewEntries, DB_BATCH_SIZE)) {
        await query(
          `INSERT INTO meta_creative_assets (account_id, asset_key, type, thumbnail, thumbnail_fetched_at, video_id, updated_at)
           SELECT $1, asset_key, CASE WHEN asset_key LIKE 'video:%' THEN 'video' ELSE 'image' END, url, now(),
                  CASE WHEN asset_key LIKE 'video:%' THEN substr(asset_key, 7) END, now()
           FROM unnest($2::text[], $3::text[]) AS t(asset_key, url)
           ON CONFLICT (account_id, asset_key) DO UPDATE SET
             -- Also replace the link while no image bytes are stored yet: Meta CDN
             -- links expire in ~4 days, and for videos this breakdown row is the
             -- only source we may read (the video itself can belong to another
             -- account/Page — /{video_id} returns code 10), so an expired link
             -- kept here meant the image could never be stored.
             thumbnail = CASE WHEN meta_creative_assets.thumbnail IS NULL OR meta_creative_assets.thumbnail_fetched_at IS NULL OR meta_creative_assets.thumbnail_bytes IS NULL THEN EXCLUDED.thumbnail ELSE meta_creative_assets.thumbnail END,
             thumbnail_fetched_at = CASE WHEN meta_creative_assets.thumbnail IS NULL OR meta_creative_assets.thumbnail_fetched_at IS NULL OR meta_creative_assets.thumbnail_bytes IS NULL THEN now() ELSE meta_creative_assets.thumbnail_fetched_at END,
             video_id = COALESCE(meta_creative_assets.video_id, EXCLUDED.video_id),
             updated_at = now()`,
          [accountId, batch.map(([k]) => k), batch.map(([, u]) => u)]
        );
      }

      typesRemaining[chunkIdx]--;
      if (typesRemaining[chunkIdx] === 0) {
        completed[chunkIdx] = true;
        let cursor = persistedIdx + 1;
        while (cursor < completed.length && completed[cursor] && !gapped[cursor]) cursor++;
        if (cursor > persistedIdx + 1) await persistUpTo(cursor - 1);
      }
    }, deadline);

    return { persisted: persistedValue, reachedSince: chunks.length > 0 && completed.every(c => c) && gapped.every(g => !g) };
  };

  if (explicitRange) {
    // 'topup' kind: chunks process in natural (ascending) order and
    // persistUpTo never fires for it — exactly what an admin-targeted
    // range needs (no watermark writes, order doesn't matter for a single
    // explicit range).
    //
    // Deadline anchored to syncCreativesStart (not Date.now() here) — this
    // runs after sections 1/1/a/1b/2 already spent part of budgetMs, so
    // `Date.now() + budgetMs` at THIS point would silently extend the total
    // past the caller's actual budget by however long those sections took.
    console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncCreatives:breakdown:start', since: explicitRange.since, until: explicitRange.until, remainingMs: syncCreativesStart + budgetMs - Date.now() }));
    await runBreakdownRange({ since: explicitRange.since, until: explicitRange.until, kind: 'topup' }, syncCreativesStart + budgetMs);
    console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncCreatives:breakdown:done' }));
    await storeActivePreviews();
    await storeBackfillLeftovers();
    return;
  }

  const [creativesState] = await query<{ creatives_earliest_synced: string | null; creatives_backfill_complete: boolean; creatives_newest_synced: string | null; last_success_until: string | null }>(
    `SELECT creatives_earliest_synced, creatives_backfill_complete, creatives_newest_synced, last_success_until FROM agency_meta_sync_state WHERE account_id = $1`,
    [accountId]
  );
  let creativesEarliest = creativesState?.creatives_earliest_synced ?? null;
  let creativesNewest = creativesState?.creatives_newest_synced ?? null;
  let creativesBackfillComplete = creativesState?.creatives_backfill_complete ?? false;
  let topUpDone = false;

  // Same month-at-a-time, recent-first loop as syncInsights (see there for
  // full rationale, including the time-budget cap) — own watermark
  // (creatives_*), since creatives hit a different Meta endpoint and can
  // finish backfilling at a different pace.
  let guard = BACKFILL_MONTHS + 2;
  // Anchored to syncCreativesStart, not Date.now() — same fix as the
  // explicitRange branch above; sections 1/1a/1b/2 already ran by this
  // point and consumed part of budgetMs, so measuring "from now" here would
  // silently let the total run longer than the caller's actual budget.
  const deadline = syncCreativesStart + budgetMs;
  while (guard-- > 0) {
    const ranges = buildSyncRanges(floorDate, yesterday, creativesState?.last_success_until ?? null, creativesNewest, creativesEarliest, creativesBackfillComplete);
    const topUp = !topUpDone ? ranges.find(r => r.kind === 'topup') : undefined;
    const backfill = ranges.find(r => r.kind === 'backfill');
    if (!topUp && !backfill) break;

    if (topUp) {
      topUpDone = true;
      await runBreakdownRange(topUp);
    }
    if (!backfill) continue;
    // Deadline passed into the range call itself, not just checked between
    // months — see syncInsights's identical comment for why that matters
    // on a huge account.
    if (Date.now() > deadline) break;
    const result = await runBreakdownRange(backfill, deadline);
    if (result.persisted) creativesEarliest = result.persisted;

    if (result.reachedSince) {
      creativesNewest = backfill.since === floorDate ? floorDate : addDays(backfill.since, -1);
      await query(`UPDATE agency_meta_sync_state SET creatives_newest_synced = $2, updated_at = now() WHERE account_id = $1`, [accountId, creativesNewest]);
      if (backfill.since === floorDate) {
        creativesBackfillComplete = true;
        creativesEarliest = floorDate;
        await query(`UPDATE agency_meta_sync_state SET creatives_backfill_complete = true, creatives_earliest_synced = $2, updated_at = now() WHERE account_id = $1`, [accountId, floorDate]);
      }
    } else {
      break; // gap or time-budget cutoff — stop here, retry/resume this month on the next sync
    }
  }

  await storeActivePreviews();
  await storeBackfillLeftovers();
}

// ── Marketer module sync steps ──────────────────────────────────────────
// Three additional, independent steps feeding /marketer (see migrations
// 031-033): ad set targeting + recent ad-set/ad insights (targeting overlap
// map), per-ad copy (asset library), and per-copy-variant breakdowns.
// Each has its own wall-clock budget and try/catch in syncAccount, exactly
// like entities/insights/creatives, so a slow one can't starve the others.
const TARGETING_BUDGET_MS = 60_000;
const TARGETING_ONLY_BUDGET_MS = 10 * 60_000;
// Ad-level recent insights get their own budget, separate from
// TARGETING_BUDGET_MS below — found 2026-10-13: both 'adset' and 'ad'
// syncRecentInsightsLevel calls shared that one 60s window ahead of
// syncAdsetTargeting, so on a large account 'adset' alone could burn the
// whole budget and leave 'ad' no time to advance its watermark at all.
// Confirmed in prod: Alloy BM2's ad-level data sat 53+ days stale while
// campaign-level insights stayed current, because Creatives v3 (ad-level
// dependent) isn't part of the marketer-module features this budget was
// originally sized for. Runs first, before the shared-budget block, so it
// can never be starved by the others.
const AD_LEVEL_INSIGHTS_BUDGET_MS = 90_000;
const COPY_BUDGET_MS = 60_000;
// 4 min: at 90s a large account (Alloy BM2) advanced ~one 3-day chunk per daily run and never caught up.
const COPY_BREAKDOWN_BUDGET_MS = 4 * 60_000;
const COPY_ONLY_BUDGET_MS = 10 * 60_000;
// Per the 2026-09-23 decision: active entities + the last 90 days of spend.
// Older copy performance is low value and each extra breakdown kind is
// another full pass over an account's campaigns.
const MARKETER_HISTORY_DAYS = 90;
const RECENT_INSIGHTS_WINDOW_DAYS = 7;
const IDS_BATCH_START = 25;

// One Graph request with the same transient/rate-limit classification as
// fetchMetaWithRetry, but for endpoints whose response isn't a paged
// `{data: []}` list (the `?ids=` batch endpoint returns an object keyed by
// id). Throws RowCapError on Meta's "reduce the amount of data" reply so
// callers can shrink the batch.
async function fetchGraphJson<T>(url: URL, deadline?: number): Promise<T> {
  const MAX_ATTEMPTS = 6;
  let lastErr: unknown;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (deadline !== undefined && Date.now() > deadline && attempt > 0) break;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let json: { error?: { message?: string; code?: number; error_subcode?: number; error_user_title?: string } } | undefined;
    try {
      const res = await fetch(url.toString(), { signal: controller.signal });
      json = await res.json();
    } catch (e) {
      lastErr = e;
      clearTimeout(timer);
      await new Promise(r => setTimeout(r, 800 * (attempt + 1)));
      continue;
    } finally {
      clearTimeout(timer);
    }
    const err = json?.error;
    if (!err) return json as T;
    const scrubbed = url.toString().replace(/access_token=[^&]+/, 'access_token=REDACTED');
    console.error('[META-SYNC-ERR]', JSON.stringify({ url: scrubbed.slice(0, 300), error: err }));
    const isRowCap = (err.error_subcode !== undefined && TOO_MUCH_DATA_SUBCODES.has(err.error_subcode)) || (err.code === 1 && TOO_MUCH_DATA_MESSAGE.test(err.message || ''));
    if (isRowCap) throw new RowCapError(err.message || 'Too many rows');
    const title = (err.error_user_title || '').toLowerCase();
    const rateLimited = err.code === 17 || err.code === 4 || err.code === 80004;
    const transient = err.code === 1 || err.code === 2 || rateLimited || title.includes('unknown error') || title.includes('temporarily');
    lastErr = new Error(err.message || 'Meta API error');
    if (!transient) throw lastErr;
    await new Promise(r => setTimeout(r, rateLimited ? 20_000 * (attempt + 1) : 800 * (attempt + 1)));
  }
  throw lastErr instanceof Error ? lastErr : new Error('Meta API error');
}

// `GET /?ids=a,b,c&fields=...` — one round-trip per batch (Meta caps at 50
// ids; we start at 25 because targeting / creative specs are large). Any
// error halves the batch: a row cap because the payload is too big, and
// the "unsupported get request" Meta returns for the WHOLE batch when one
// id is deleted/inaccessible — halving isolates the bad id, which is then
// skipped at batch size 1. Returns the objects that came back, in no
// particular order.
async function fetchIdsBatched<T extends { id?: string }>(ids: string[], fields: string, token: string, deadline?: number, startBatch = IDS_BATCH_START): Promise<{ rows: T[]; skipped: string[] }> {
  const rows: T[] = [];
  const skipped: string[] = [];
  let batchSize = Math.max(1, Math.min(50, startBatch));
  let i = 0;
  while (i < ids.length) {
    if (deadline !== undefined && Date.now() > deadline) break;
    const batch = ids.slice(i, i + batchSize);
    const u = new URL(`${GRAPH}/`);
    u.searchParams.set('ids', batch.join(','));
    u.searchParams.set('fields', fields);
    u.searchParams.set('access_token', token);
    try {
      const json = await fetchGraphJson<Record<string, T & { error?: unknown }>>(u, deadline);
      for (const id of batch) {
        const obj = json[id];
        if (obj && !obj.error) rows.push({ ...obj, id: obj.id ?? id });
        else skipped.push(id);
      }
      i += batch.length;
      // Recover batch size gradually after a halving.
      if (batchSize < startBatch) batchSize = Math.min(startBatch, batchSize * 2);
    } catch (err) {
      if (batchSize > 1) { batchSize = Math.max(1, Math.floor(batchSize / 2)); continue; }
      console.error('[META-SYNC-ERR]', JSON.stringify({ step: 'fetchIdsBatched:skip', id: batch[0], error: err instanceof Error ? err.message : String(err) }));
      skipped.push(batch[0]);
      i += 1;
    }
    await new Promise(r => setTimeout(r, 150));
  }
  return { rows, skipped };
}

// ── Targeting (ad set geo) ──────────────────────────────────────────────
interface AdsetTargetingResp { id?: string; targeting?: unknown; daily_budget?: string; lifetime_budget?: string; start_time?: string; end_time?: string }

interface GeoMetaEntry { name?: string; primaryCity?: string; region?: string; countryCode?: string; countryName?: string; lat?: number | null; lng?: number | null }

// GET /search?type=adgeolocationmeta&zips=[..]&cities=[..]&places=[..]&regions=[..]
// Returns Meta's own metadata for targeting keys: a zip's primary city and
// region, a city's region, a place's coordinates. Batched (50 keys per
// kind per call); failures degrade to an empty map, never fail the sync.
async function fetchGeoMeta(token: string, keys: { kind: string; key: string }[], deadline?: number): Promise<Map<string, GeoMetaEntry>> {
  const out = new Map<string, GeoMetaEntry>();
  const PARAM: Record<string, string> = { zip: 'zips', city: 'cities', place: 'places', region: 'regions', geo_market: 'geo_markets' };
  const byKind = new Map<string, string[]>();
  for (const k of keys) {
    const p = PARAM[k.kind];
    if (!p) continue;
    const arr = byKind.get(k.kind) ?? [];
    if (!arr.includes(k.key)) arr.push(k.key);
    byKind.set(k.kind, arr);
  }
  for (const [kind, all] of Array.from(byKind.entries())) {
    for (let i = 0; i < all.length; i += 50) {
      if (deadline !== undefined && Date.now() > deadline) return out;
      const batch = all.slice(i, i + 50);
      try {
        const u = new URL(`${GRAPH}/search`);
        u.searchParams.set('type', 'adgeolocationmeta');
        u.searchParams.set(PARAM[kind], JSON.stringify(batch));
        u.searchParams.set('access_token', token);
        const json = await fetchGraphJson<{ data?: Record<string, Record<string, { key?: string; name?: string; primary_city?: string; region?: string; country_code?: string; country_name?: string; latitude?: number; longitude?: number }>> }>(u, deadline);
        for (const group of Object.values(json.data ?? {})) {
          for (const [key, v] of Object.entries(group ?? {})) {
            out.set(`${kind}:${key}`, {
              name: v.name, primaryCity: v.primary_city, region: v.region, countryCode: v.country_code, countryName: v.country_name,
              lat: typeof v.latitude === 'number' ? v.latitude : null, lng: typeof v.longitude === 'number' ? v.longitude : null,
            });
          }
        }
      } catch (err) {
        console.error('[META-SYNC-ERR]', JSON.stringify({ step: 'adgeolocationmeta', kind, count: batch.length, error: err instanceof Error ? err.message : String(err) }));
      }
    }
  }
  // A "place" is a Facebook Page's location (e.g. the client's own studio).
  // adgeolocationmeta returns no coordinates for it, but the Page node
  // does when the token can read it.
  const placeKeys = (byKind.get('place') ?? []).filter(k => { const m = out.get(`place:${k}`); return !m || m.lat === null || m.lat === undefined; });
  for (let i = 0; i < placeKeys.length; i += 50) {
    if (deadline !== undefined && Date.now() > deadline) break;
    const batch = placeKeys.slice(i, i + 50);
    try {
      const u = new URL(`${GRAPH}/`);
      u.searchParams.set('ids', batch.join(','));
      u.searchParams.set('fields', 'name,location{latitude,longitude,city,state,country}');
      u.searchParams.set('access_token', token);
      const json = await fetchGraphJson<Record<string, { name?: string; location?: { latitude?: number; longitude?: number; city?: string; state?: string; country?: string }; error?: unknown }>>(u, deadline);
      for (const key of batch) {
        const v = json[key];
        if (!v || v.error) continue;
        const prev = out.get(`place:${key}`) ?? {};
        out.set(`place:${key}`, {
          ...prev, name: prev.name ?? v.name, region: prev.region ?? v.location?.state, countryName: prev.countryName ?? v.location?.country,
          lat: typeof v.location?.latitude === 'number' ? v.location.latitude : prev.lat ?? null,
          lng: typeof v.location?.longitude === 'number' ? v.location.longitude : prev.lng ?? null,
        });
      }
    } catch (err) {
      console.error('[META-SYNC-ERR]', JSON.stringify({ step: 'placeLocation', count: batch.length, error: err instanceof Error ? err.message : String(err) }));
    }
  }
  return out;
}

export async function syncAdsetTargeting(accountId: string, token: string, budgetMs: number = TARGETING_BUDGET_MS): Promise<{ fetched: number; geoRows: number; skipped: number }> {
  const deadline = Date.now() + budgetMs;
  // Priority: live ad sets always (targeting can be edited without a status
  // change), paused ones weekly, archived/deleted only when they had spend
  // in the last 90 days and were never fetched. Anything older is never
  // fetched — Omega alone has ~19k archived ad sets nobody will optimize.
  const candidates = await query<{ entity_id: string }>(
    `SELECT e.entity_id
     FROM meta_entities e
     WHERE e.account_id = $1 AND e.level = 'adset' AND (
       e.effective_status IN ('ACTIVE', 'WITH_ISSUES', 'PENDING_REVIEW', 'IN_PROCESS', 'PREAPPROVED')
       OR (e.effective_status IN ('PAUSED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED')
           AND (e.targeting_fetched_at IS NULL OR e.targeting_fetched_at < now() - interval '7 days'))
       OR (e.targeting_fetched_at IS NULL AND EXISTS (
             SELECT 1 FROM meta_daily_insights d
             WHERE d.account_id = e.account_id AND d.level = 'adset' AND d.entity_id = e.entity_id
               AND d.date >= current_date - $2::int AND d.spend > 0))
     )
     ORDER BY CASE WHEN e.effective_status = 'ACTIVE' THEN 0
                   WHEN e.effective_status IN ('WITH_ISSUES', 'PENDING_REVIEW', 'IN_PROCESS', 'PREAPPROVED') THEN 1
                   WHEN e.effective_status IN ('PAUSED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED') THEN 2 ELSE 3 END,
              e.targeting_fetched_at ASC NULLS FIRST
     LIMIT 4000`,
    [accountId, MARKETER_HISTORY_DAYS]
  );
  console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncAdsetTargeting:candidates', count: candidates.length }));
  if (candidates.length === 0) return { fetched: 0, geoRows: 0, skipped: 0 };

  const { rows, skipped } = await fetchIdsBatched<AdsetTargetingResp>(
    candidates.map(c => c.entity_id),
    'id,targeting,daily_budget,lifetime_budget,start_time,end_time',
    token, deadline
  );
  console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncAdsetTargeting:fetched', rows: rows.length, skipped: skipped.length }));

  // Extract geo rows first so the key-resolution pass can run once for the
  // whole batch (geo_key_cache makes repeat keys free).
  const geoByAdset = new Map<string, ReturnType<typeof extractGeoRows>>();
  const keyed: { kind: string; key: string; query: string | null }[] = [];
  for (const r of rows) {
    if (!r.id) continue;
    const geo = extractGeoRows(r.targeting);
    geoByAdset.set(r.id, geo);
    for (const g of geo) {
      if (g.lat !== null || !g.key) continue;
      keyed.push({ kind: g.kind, key: g.key, query: geoKeyQuery(g) });
    }
  }
  // Meta's own geolocation metadata fills in what the targeting spec
  // omits: a postal area's primary city + region (Canadian "V3V" only
  // geocodes as "Surrey, British Columbia, Canada"), a city's region, and a
  // place's coordinates.
  const metaGeo = await fetchGeoMeta(token, keyed.map(k => ({ kind: k.kind, key: k.key })), deadline);
  const placeCoords = new Map<string, { lat: number; lng: number }>();
  const keyQueries: { kind: string; key: string; query: string }[] = [];
  for (const k of keyed) {
    const m = metaGeo.get(`${k.kind}:${k.key}`);
    if (m?.lat !== undefined && m?.lng !== undefined && m.lat !== null && m.lng !== null) { placeCoords.set(`${k.kind}:${k.key}`, { lat: m.lat, lng: m.lng }); continue; }
    let q = k.query;
    if (m) {
      const country = m.countryName || m.countryCode || '';
      if (k.kind === 'zip' && m.primaryCity) q = [m.primaryCity, m.region, country].filter(Boolean).join(', ');
      else if (k.kind === 'city' && m.name) q = [m.name, m.region, country].filter(Boolean).join(', ');
      else if (k.kind === 'region' && m.name) q = [m.name, country].filter(Boolean).join(', ');
    }
    if (q) keyQueries.push({ kind: k.kind, key: k.key, query: q });
  }
  let resolved = new Map<string, { lat: number; lng: number } | null>();
  try {
    resolved = await resolveGeoKeys(keyQueries);
  } catch (err) {
    console.error('[META-SYNC-ERR]', JSON.stringify({ accountId, step: 'syncAdsetTargeting:resolveGeoKeys', error: err instanceof Error ? err.message : String(err) }));
  }
  for (const [k, v] of Array.from(placeCoords.entries())) resolved.set(k, v);

  let geoRows = 0;
  for (const batch of chunkArrayGeneric(rows.filter(r => !!r.id), DB_BATCH_SIZE)) {
    const ids = batch.map(r => r.id!);
    await query(
      `UPDATE meta_entities m SET
         targeting = t.targeting::jsonb, targeting_fetched_at = now(),
         daily_budget = t.daily_budget::bigint, lifetime_budget = t.lifetime_budget::bigint,
         start_time = t.start_time::timestamptz, end_time = t.end_time::timestamptz, updated_at = now()
       FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
         AS t(entity_id, targeting, daily_budget, lifetime_budget, start_time, end_time)
       WHERE m.account_id = $1 AND m.level = 'adset' AND m.entity_id = t.entity_id`,
      [
        accountId, ids,
        batch.map(r => JSON.stringify(r.targeting ?? null)),
        batch.map(r => r.daily_budget ?? null), batch.map(r => r.lifetime_budget ?? null),
        batch.map(r => r.start_time ?? null), batch.map(r => r.end_time ?? null),
      ]
    );

    const adsetIds: string[] = []; const seqs: number[] = []; const kinds: string[] = []; const keys: (string | null)[] = [];
    const names: (string | null)[] = []; const regions: (string | null)[] = []; const countries: (string | null)[] = [];
    const lats: (number | null)[] = []; const lngs: (number | null)[] = []; const radii: (number | null)[] = [];
    const approx: boolean[] = []; const excluded: boolean[] = []; const locTypes: (string | null)[] = [];
    for (const id of ids) {
      for (const g of geoByAdset.get(id) || []) {
        let lat = g.lat, lng = g.lng;
        if (lat === null && g.key) {
          const hit = resolved.get(`${g.kind}:${g.key}`);
          if (hit) { lat = hit.lat; lng = hit.lng; }
        }
        adsetIds.push(id); seqs.push(g.seq); kinds.push(g.kind); keys.push(g.key); names.push(g.name);
        regions.push(g.region); countries.push(g.country); lats.push(lat); lngs.push(lng); radii.push(g.radiusKm);
        approx.push(g.approx); excluded.push(g.excluded); locTypes.push(g.locationTypes ? g.locationTypes.join(',') : null);
      }
    }
    await query(`DELETE FROM meta_adset_geo WHERE account_id = $1 AND adset_id = ANY($2)`, [accountId, ids]);
    if (adsetIds.length > 0) {
      await query(
        `INSERT INTO meta_adset_geo (account_id, adset_id, seq, kind, key, name, region, country, lat, lng, radius_km, approx, excluded, location_types)
         SELECT $1, adset_id, seq, kind, key, name, region, country, lat, lng, radius_km, approx, excluded,
                CASE WHEN location_types IS NULL THEN NULL ELSE string_to_array(location_types, ',') END
         FROM unnest($2::text[], $3::int[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::float8[], $10::float8[], $11::float8[], $12::boolean[], $13::boolean[], $14::text[])
           AS t(adset_id, seq, kind, key, name, region, country, lat, lng, radius_km, approx, excluded, location_types)`,
        [accountId, adsetIds, seqs, kinds, keys, names, regions, countries, lats, lngs, radii, approx, excluded, locTypes]
      );
      geoRows += adsetIds.length;
    }
  }
  await query(`UPDATE agency_meta_sync_state SET targeting_synced_at = now(), updated_at = now() WHERE account_id = $1`, [accountId]).catch(() => {});
  try {
    await resolvePendingGeoRows(accountId, token, deadline);
  } catch (err) {
    console.error('[META-SYNC-ERR]', JSON.stringify({ accountId, step: 'resolvePendingGeoRows', error: err instanceof Error ? err.message : String(err) }));
  }
  console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncAdsetTargeting:done', fetched: rows.length, geoRows }));
  return { fetched: rows.length, geoRows, skipped: skipped.length };
}

// Keyed geo rows (zip/city/place/region) written without coordinates — a
// geocoder miss at the time, or an ad set that isn't due for a targeting
// refetch (paused ones refresh weekly) — get another resolution pass from
// the stored keys alone. No Meta targeting refetch needed; one
// adgeolocationmeta call per 50 keys plus the geocoder for new keys.
export async function resolvePendingGeoRows(accountId: string, token: string, deadline?: number): Promise<{ pending: number; resolved: number }> {
  const pending = await query<{ kind: string; key: string; name: string | null; region: string | null; country: string | null }>(
    `SELECT DISTINCT kind, key, name, region, country FROM meta_adset_geo
     WHERE account_id = $1 AND lat IS NULL AND key IS NOT NULL AND kind IN ('zip', 'city', 'place', 'region', 'geo_market')`,
    [accountId]
  );
  if (pending.length === 0) return { pending: 0, resolved: 0 };
  const metaGeo = await fetchGeoMeta(token, pending.map(p => ({ kind: p.kind, key: p.key })), deadline);
  const direct = new Map<string, { lat: number; lng: number }>();
  const keyQueries: { kind: string; key: string; query: string }[] = [];
  for (const p of pending) {
    const m = metaGeo.get(`${p.kind}:${p.key}`);
    if (m && m.lat !== null && m.lat !== undefined && m.lng !== null && m.lng !== undefined) { direct.set(`${p.kind}:${p.key}`, { lat: m.lat, lng: m.lng }); continue; }
    const country = m?.countryName || m?.countryCode || p.country || '';
    let q: string | null = null;
    if (p.kind === 'zip') q = m?.primaryCity ? [m.primaryCity, m.region, country].filter(Boolean).join(', ') : geoKeyQuery({ kind: 'zip', key: p.key, name: p.name, region: p.region, country: p.country });
    else if (p.kind === 'city') q = [m?.name || p.name, m?.region || p.region, country].filter(Boolean).join(', ');
    else if (p.kind === 'region' || p.kind === 'geo_market') q = [m?.name || p.name, country].filter(Boolean).join(', ');
    else if (p.kind === 'place' && (m?.name || p.name)) q = [m?.name || p.name, m?.region, country].filter(Boolean).join(', ');
    if (q) keyQueries.push({ kind: p.kind, key: p.key, query: q });
  }
  const resolved = keyQueries.length ? await resolveGeoKeys(keyQueries) : new Map<string, { lat: number; lng: number } | null>();
  for (const [k, v] of Array.from(direct.entries())) resolved.set(k, v);
  let n = 0;
  for (const [k, v] of Array.from(resolved.entries())) {
    if (!v) continue;
    const idx = k.indexOf(':');
    const kind = k.slice(0, idx), key = k.slice(idx + 1);
    await query(`UPDATE meta_adset_geo SET lat = $3, lng = $4 WHERE account_id = $1 AND kind = $2 AND key = $5 AND lat IS NULL`, [accountId, kind, v.lat, v.lng, key]);
    n++;
  }
  console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'resolvePendingGeoRows', pending: pending.length, resolved: n, placeMetaWithCoords: Array.from(direct.keys()).filter(k => k.startsWith('place:')).length }));
  return { pending: pending.length, resolved: n };
}

// ── Recent ad-set / ad daily insights (last 90 days) ────────────────────
// syncInsights is campaign-only (see the comment there — adset/ad rows
// tripled the API volume for tabs nobody reads). The marketer module needs
// per-ad-set spend (which circles are live, how much money overlaps) and
// per-ad spend (static ads' copy performance), but only for the recent
// window, so this pulls unfiltered `level=adset|ad` windows and halves a
// window by date on a row cap — no campaign batching, hence far fewer
// calls than the campaign-batched path would need for the same rows.
async function fetchRecentInsightsWindow(accountId: string, token: string, level: 'adset' | 'ad', since: string, until: string, deadline?: number): Promise<{ rows: InsightRow[]; hadGaps: boolean }> {
  if (deadline !== undefined && Date.now() > deadline) return { rows: [], hadGaps: true };
  try {
    const u = new URL(`${GRAPH}/act_${accountId}/insights`);
    u.searchParams.set('level', level);
    u.searchParams.set('fields', level === 'adset'
      ? 'adset_id,adset_name,campaign_id,campaign_name,reach,impressions,spend,inline_link_clicks,actions'
      : 'ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,reach,impressions,spend,inline_link_clicks,actions');
    u.searchParams.set('time_range', JSON.stringify({ since, until }));
    u.searchParams.set('time_increment', '1');
    u.searchParams.set('limit', '500');
    u.searchParams.set('action_attribution_windows', ATTRIBUTION_WINDOWS);
    u.searchParams.set('access_token', token);
    return { rows: await fetchMetaWithRetry<InsightRow>(u, true, deadline), hadGaps: false };
  } catch (err) {
    if (err instanceof RowCapError && daysBetween(since, until) > 0) {
      const mid = addDays(since, Math.floor(daysBetween(since, until) / 2));
      const a = await fetchRecentInsightsWindow(accountId, token, level, since, mid, deadline);
      const b = await fetchRecentInsightsWindow(accountId, token, level, addDays(mid, 1), until, deadline);
      return { rows: [...a.rows, ...b.rows], hadGaps: a.hadGaps || b.hadGaps };
    }
    console.error('[META-SYNC-ERR]', JSON.stringify({ accountId, step: 'recentInsights', level, since, until, error: err instanceof Error ? err.message : String(err) }));
    return { rows: [], hadGaps: true };
  }
}

export async function syncRecentInsightsLevel(accountId: string, token: string, level: 'adset' | 'ad', yesterday: string, deadline?: number): Promise<{ windows: number; rows: number; complete: boolean }> {
  const column = level === 'adset' ? 'adset_insights_until' : 'ad_insights_until';
  const [state] = await query<{ until: string | null }>(`SELECT ${column} AS until FROM agency_meta_sync_state WHERE account_id = $1`, [accountId]);
  const floor = addDays(yesterday, -MARKETER_HISTORY_DAYS);
  // Re-pull the trailing 7 days every run (attribution windows keep
  // mutating recent days) — same posture as syncInsights' top-up.
  const resumeFrom = state?.until && daysBetween(floor, state.until) > 0 ? addDays(state.until, -RECENT_INSIGHTS_WINDOW_DAYS) : floor;
  const since = daysBetween(floor, resumeFrom) > 0 ? resumeFrom : floor;
  if (daysBetween(since, yesterday) < 0) return { windows: 0, rows: 0, complete: true };

  const windows = chunkRange(since, yesterday, RECENT_INSIGHTS_WINDOW_DAYS);
  let rowsWritten = 0;
  for (const w of windows) {
    if (deadline !== undefined && Date.now() > deadline) {
      console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'recentInsights:budget', level, stoppedBefore: w.since }));
      return { windows: windows.indexOf(w), rows: rowsWritten, complete: false };
    }
    const { rows, hadGaps } = await fetchRecentInsightsWindow(accountId, token, level, w.since, w.until, deadline);
    rowsWritten += await persistInsightRows(accountId, level, rows);
    if (hadGaps) return { windows: windows.indexOf(w), rows: rowsWritten, complete: false };
    // Watermark advances per completed window (ascending), so a budget cut
    // resumes from the next window instead of re-pulling everything.
    await query(`UPDATE agency_meta_sync_state SET ${column} = $2, updated_at = now() WHERE account_id = $1`, [accountId, w.until]);
  }
  return { windows: windows.length, rows: rowsWritten, complete: true };
}

// ── Ad copy (asset library) ─────────────────────────────────────────────
interface AdCopyResp { id?: string; campaign?: { id?: string }; adset?: { id?: string }; creative?: { id?: string; asset_feed_spec?: unknown; object_story_spec?: unknown; body?: string; title?: string } }

export async function syncAdCopy(accountId: string, token: string, budgetMs: number = COPY_BUDGET_MS): Promise<{ fetched: number; skipped: number }> {
  const deadline = Date.now() + budgetMs;
  // Candidates: ACTIVE ads without copy first, then ads with recent spend
  // (DCO breakdown rows or ad-level rows) without copy, then ACTIVE ads
  // whose copy is over a week old (creatives get swapped under a running
  // ad). Never archived ads without recent spend.
  const candidates = await query<{ entity_id: string }>(
    `SELECT e.entity_id
     FROM meta_entities e
     LEFT JOIN meta_ad_copy c ON c.account_id = e.account_id AND c.ad_id = e.entity_id
     WHERE e.account_id = $1 AND e.level = 'ad' AND (
       (c.ad_id IS NULL AND (
          e.effective_status = 'ACTIVE'
          OR EXISTS (SELECT 1 FROM meta_asset_breakdown_daily b WHERE b.account_id = e.account_id AND b.ad_id = e.entity_id AND b.date >= current_date - $2::int AND b.spend > 0)
          OR EXISTS (SELECT 1 FROM meta_daily_insights d WHERE d.account_id = e.account_id AND d.level = 'ad' AND d.entity_id = e.entity_id AND d.date >= current_date - $2::int AND d.spend > 0)
       ))
       OR (c.ad_id IS NOT NULL AND e.effective_status = 'ACTIVE' AND c.fetched_at < now() - interval '7 days')
     )
     ORDER BY CASE WHEN c.ad_id IS NULL AND e.effective_status = 'ACTIVE' THEN 0 WHEN c.ad_id IS NULL THEN 1 ELSE 2 END, e.updated_at DESC
     LIMIT 2500`,
    [accountId, MARKETER_HISTORY_DAYS]
  );
  console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncAdCopy:candidates', count: candidates.length }));
  if (candidates.length === 0) return { fetched: 0, skipped: 0 };

  const { rows, skipped } = await fetchIdsBatched<AdCopyResp>(
    candidates.map(c => c.entity_id),
    'id,campaign{id},adset{id},creative{id,asset_feed_spec{bodies,titles,descriptions,link_urls,call_to_action_types},object_story_spec,body,title}',
    token, deadline
  );

  const texts = new Map<string, { kind: CopyKind; hash: string; text: string }>();
  for (const batch of chunkArrayGeneric(rows.filter(r => !!r.id), DB_BATCH_SIZE)) {
    const extracted = batch.map(r => extractCopy(r.creative));
    for (const ex of extracted) {
      for (const v of ex.bodies) texts.set(`body:${v.hash}`, { kind: 'body', hash: v.hash, text: v.text });
      for (const v of ex.titles) texts.set(`title:${v.hash}`, { kind: 'title', hash: v.hash, text: v.text });
      for (const v of ex.descriptions) texts.set(`description:${v.hash}`, { kind: 'description', hash: v.hash, text: v.text });
    }
    await query(
      `INSERT INTO meta_ad_copy (account_id, ad_id, campaign_id, adset_id, creative_id, is_dco, bodies, titles, descriptions, link_urls, cta_types,
                                 primary_body_hash, primary_title_hash, primary_description_hash, fetched_at)
       SELECT $1, ad_id, campaign_id, adset_id, creative_id, is_dco, bodies::jsonb, titles::jsonb, descriptions::jsonb, link_urls::jsonb,
              CASE WHEN cta_types = '' THEN '{}'::text[] ELSE string_to_array(cta_types, ',') END,
              NULLIF(pb, ''), NULLIF(pt, ''), NULLIF(pd, ''), now()
       FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::boolean[], $7::text[], $8::text[], $9::text[], $10::text[], $11::text[], $12::text[], $13::text[], $14::text[])
         AS t(ad_id, campaign_id, adset_id, creative_id, is_dco, bodies, titles, descriptions, link_urls, cta_types, pb, pt, pd)
       ON CONFLICT (account_id, ad_id) DO UPDATE SET
         campaign_id = EXCLUDED.campaign_id, adset_id = EXCLUDED.adset_id, creative_id = EXCLUDED.creative_id, is_dco = EXCLUDED.is_dco,
         bodies = EXCLUDED.bodies, titles = EXCLUDED.titles, descriptions = EXCLUDED.descriptions, link_urls = EXCLUDED.link_urls, cta_types = EXCLUDED.cta_types,
         primary_body_hash = EXCLUDED.primary_body_hash, primary_title_hash = EXCLUDED.primary_title_hash, primary_description_hash = EXCLUDED.primary_description_hash,
         fetched_at = now()`,
      [
        accountId,
        batch.map(r => r.id!), batch.map(r => r.campaign?.id ?? null), batch.map(r => r.adset?.id ?? null), batch.map(r => r.creative?.id ?? null),
        extracted.map(e => e.isDco),
        extracted.map(e => JSON.stringify(e.bodies)), extracted.map(e => JSON.stringify(e.titles)), extracted.map(e => JSON.stringify(e.descriptions)),
        extracted.map(e => JSON.stringify(e.linkUrls)), extracted.map(e => e.ctaTypes.join(',')),
        extracted.map(e => e.bodies[0]?.hash ?? ''), extracted.map(e => e.titles[0]?.hash ?? ''), extracted.map(e => e.descriptions[0]?.hash ?? ''),
      ]
    );
  }
  await upsertCopyTexts(Array.from(texts.values()));
  await query(`UPDATE agency_meta_sync_state SET copy_synced_at = now(), updated_at = now() WHERE account_id = $1`, [accountId]).catch(() => {});
  console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncAdCopy:done', fetched: rows.length, skipped: skipped.length, texts: texts.size }));
  return { fetched: rows.length, skipped: skipped.length };
}

async function upsertCopyTexts(items: { kind: CopyKind; hash: string; text: string }[]): Promise<void> {
  for (const batch of chunkArrayGeneric(items, DB_BATCH_SIZE)) {
    await query(
      `INSERT INTO meta_copy_texts (kind, text_hash, text, first_seen, last_seen)
       SELECT kind, text_hash, text, now(), now() FROM unnest($1::text[], $2::text[], $3::text[]) AS t(kind, text_hash, text)
       ON CONFLICT (kind, text_hash) DO UPDATE SET last_seen = now()`,
      [batch.map(b => b.kind), batch.map(b => b.hash), batch.map(b => b.text)]
    );
  }
}

// ── Copy-variant breakdowns (body_asset / title_asset / description_asset) ─
const COPY_BREAKDOWN_KINDS: { breakdown: BreakdownKind; kind: CopyKind }[] = [
  { breakdown: 'body_asset', kind: 'body' },
  { breakdown: 'title_asset', kind: 'title' },
  { breakdown: 'description_asset', kind: 'description' },
];

export async function syncCopyBreakdowns(accountId: string, token: string, yesterday: string, budgetMs: number = COPY_BREAKDOWN_BUDGET_MS): Promise<void> {
  const start = Date.now();
  const deadline = start + budgetMs;
  const floorDate = addDays(yesterday, -MARKETER_HISTORY_DAYS);
  const resultsRules = await getResultsRules(accountId);

  const runRange = async (range: { since: string; until: string; kind: 'topup' | 'backfill' }): Promise<{ persisted: string | null; reachedSince: boolean }> => {
    const chunksAscending = chunkRange(range.since, range.until, CHUNK_DAYS);
    const chunks = range.kind === 'backfill' ? [...chunksAscending].reverse() : chunksAscending;
    if (chunks.length === 0) return { persisted: null, reachedSince: false };
    const completed = new Array(chunks.length).fill(false);
    const gapped = new Array(chunks.length).fill(false);
    const kindsRemaining = new Array(chunks.length).fill(COPY_BREAKDOWN_KINDS.length);
    let persistedIdx = -1;
    let persistedValue: string | null = null;
    const persistUpTo = async (idx: number) => {
      if (idx <= persistedIdx) return;
      persistedIdx = idx;
      if (range.kind === 'backfill') {
        persistedValue = chunks[idx].since;
        await query(`UPDATE agency_meta_sync_state SET copy_earliest_synced = $2, updated_at = now() WHERE account_id = $1`, [accountId, persistedValue]);
      } else {
        // Top-up persists per completed prefix chunk too (mirrors
        // runRangeToCompletion's last_success_until) — the first run's
        // top-up spans the whole 90-day floor and rarely fits one budget,
        // so without this it restarted from the floor every run.
        persistedValue = chunks[idx].until;
        await query(`UPDATE agency_meta_sync_state SET copy_topup_until = $2, updated_at = now() WHERE account_id = $1`, [accountId, persistedValue]);
      }
    };

    // Same archived-campaign quirk as the image/video breakdowns: a
    // filtered request silently drops ARCHIVED campaigns' ads, so those
    // come from an unfiltered pass with already-covered ads removed.
    const allRangeCampaignIds = await campaignIdsForAccount(accountId, { since: range.since, until: range.until });
    const archivedCampaignIdSet = new Set(
      (await query<{ entity_id: string }>(`SELECT entity_id FROM meta_entities WHERE account_id = $1 AND level = 'campaign' AND effective_status = 'ARCHIVED'`, [accountId])).map(r => r.entity_id)
    );
    const rangeCampaignIds = allRangeCampaignIds.filter(id => !archivedCampaignIdSet.has(id));

    const units: { breakdown: BreakdownKind; kind: CopyKind; chunkIdx: number; chunk: { since: string; until: string } }[] = [];
    for (let i = 0; i < chunks.length; i++) for (const k of COPY_BREAKDOWN_KINDS) units.push({ ...k, chunkIdx: i, chunk: chunks[i] });

    await runPooled(units, SYNC_CONCURRENCY, async ({ breakdown, kind, chunkIdx, chunk }) => {
      const { rows, hadGaps } = await fetchBreakdownChunkWithRowCapFallback(accountId, token, breakdown, chunk.since, chunk.until, rangeCampaignIds, deadline);
      if (hadGaps) gapped[chunkIdx] = true;
      if (archivedCampaignIdSet.size > 0 && await archivedBreakdownPassNeeded(accountId, chunk.since, chunk.until)) {
        const archived = await fetchArchivedBreakdownChunkUnfiltered(accountId, token, breakdown, chunk.since, chunk.until, deadline);
        const covered = new Set(rows.map(r => r.ad_id).filter(Boolean));
        rows.push(...archived.rows.filter(r => r.ad_id && !covered.has(r.ad_id)));
        if (archived.hadGaps) gapped[chunkIdx] = true;
      }

      interface Prepared { hash: string; text: string; adId: string; date: string; spend: number; impressions: number; linkClicks: number; results: number; reach: number; campaignName: string }
      const byKey = new Map<string, Prepared>();
      for (const r of rows) {
        const asset = breakdown === 'body_asset' ? r.body_asset : breakdown === 'title_asset' ? r.title_asset : r.description_asset;
        const text = asset?.text ? normalizeCopyText(asset.text) : '';
        if (!text || !r.ad_id || !r.date_start) continue;
        const hash = copyHash(text);
        const key = `${hash}|${r.ad_id}|${r.date_start}`;
        const spend = parseFloat(r.spend || '0') || 0;
        const impressions = parseInt(r.impressions || '0', 10) || 0;
        const linkClicks = parseInt(r.inline_link_clicks || '0', 10) || 0;
        const campaignName = r.campaign_name || '';
        const results = resultsRules
          ? resultsUnderRule(r.actions, resultsRules.byAd.get(r.ad_id) || 'lead')
          : resolveResultsFromActions(r.actions, campaignName);
        const reach = parseInt(r.reach || '0', 10) || 0;
        const ex = byKey.get(key);
        if (ex) { ex.spend += spend; ex.impressions += impressions; ex.linkClicks += linkClicks; ex.results += results; ex.reach = Math.max(ex.reach, reach); }
        else byKey.set(key, { hash, text, adId: r.ad_id, date: r.date_start, spend, impressions, linkClicks, results, reach, campaignName });
      }
      const prepared = Array.from(byKey.values());
      const textsByHash = new Map<string, string>();
      for (const p of prepared) textsByHash.set(p.hash, p.text);
      await upsertCopyTexts(Array.from(textsByHash.entries()).map(([hash, text]) => ({ kind, hash, text })));
      for (const batch of chunkArrayGeneric(prepared, DB_BATCH_SIZE)) {
        await query(
          `INSERT INTO meta_copy_breakdown_daily (account_id, kind, text_hash, ad_id, date, spend, impressions, link_clicks, results, reach, campaign_name)
           SELECT $1, $2, text_hash, ad_id, date::date, spend, impressions, link_clicks, results, reach, campaign_name
           FROM unnest($3::text[], $4::text[], $5::text[], $6::numeric[], $7::bigint[], $8::bigint[], $9::bigint[], $10::bigint[], $11::text[])
             AS t(text_hash, ad_id, date, spend, impressions, link_clicks, results, reach, campaign_name)
           ON CONFLICT (account_id, kind, text_hash, ad_id, date) DO UPDATE SET
             spend = EXCLUDED.spend, impressions = EXCLUDED.impressions, link_clicks = EXCLUDED.link_clicks, results = EXCLUDED.results,
             reach = EXCLUDED.reach, campaign_name = EXCLUDED.campaign_name`,
          [accountId, kind, batch.map(p => p.hash), batch.map(p => p.adId), batch.map(p => p.date), batch.map(p => p.spend), batch.map(p => p.impressions), batch.map(p => p.linkClicks), batch.map(p => p.results), batch.map(p => p.reach), batch.map(p => p.campaignName)]
        );
      }

      kindsRemaining[chunkIdx]--;
      if (kindsRemaining[chunkIdx] === 0) {
        completed[chunkIdx] = true;
        let cursor = persistedIdx + 1;
        while (cursor < completed.length && completed[cursor] && !gapped[cursor]) cursor++;
        if (cursor > persistedIdx + 1) await persistUpTo(cursor - 1);
      }
    }, deadline);
    return { persisted: persistedValue, reachedSince: chunks.length > 0 && completed.every(c => c) && gapped.every(g => !g) };
  };

  const [state] = await query<{ copy_earliest_synced: string | null; copy_newest_synced: string | null; copy_backfill_complete: boolean; copy_topup_until: string | null }>(
    `SELECT copy_earliest_synced, copy_newest_synced, copy_backfill_complete, copy_topup_until FROM agency_meta_sync_state WHERE account_id = $1`, [accountId]
  );
  let earliest = state?.copy_earliest_synced ?? null;
  let newest = state?.copy_newest_synced ?? null;
  let complete = state?.copy_backfill_complete ?? false;
  // The floor moves forward a day at a time; a backfill that finished
  // against an older floor stays complete (the walk only ever needs to
  // reach the CURRENT floor).
  if (complete && earliest && daysBetween(earliest, floorDate) > 0) earliest = floorDate;
  let topUpDone = false;
  let guard = 8;
  // Top-up only ever covers the last 7 days. A missing or lagging copy_topup_until used to make the top-up span
  // [floor, yesterday] oldest-first, so on a large account the newest days (what the monthly report needs) came last
  // and the 90-day walk never finished. History is the backfill's job, and that walks newest-first, month by month.
  const topupMark = yesterday; // buildSyncRanges tops up from (mark - 7 days)
  while (guard-- > 0) {
    const ranges = buildSyncRanges(floorDate, yesterday, topupMark, newest, earliest, complete);
    const topUp = !topUpDone ? ranges.find(r => r.kind === 'topup') : undefined;
    const backfill = ranges.find(r => r.kind === 'backfill');
    if (!topUp && !backfill) break;
    if (topUp) {
      topUpDone = true;
      await runRange(topUp); // watermark (copy_topup_until) advances per completed chunk inside
    }
    if (!backfill) continue;
    if (Date.now() > deadline) break;
    const result = await runRange(backfill);
    if (result.persisted) earliest = result.persisted;
    if (result.reachedSince) {
      newest = backfill.since === floorDate ? floorDate : addDays(backfill.since, -1);
      await query(`UPDATE agency_meta_sync_state SET copy_newest_synced = $2, updated_at = now() WHERE account_id = $1`, [accountId, newest]);
      if (backfill.since === floorDate) {
        complete = true; earliest = floorDate;
        await query(`UPDATE agency_meta_sync_state SET copy_backfill_complete = true, copy_earliest_synced = $2, updated_at = now() WHERE account_id = $1`, [accountId, floorDate]);
      }
    } else {
      break;
    }
  }
  console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncCopyBreakdowns:done', ms: Date.now() - start, complete, newest, earliest }));
}

// Targeting-only run (admin/marketer backfill button): targeting + recent
// ad-set and ad insights with the whole 10-minute budget.
export async function syncAccountTargetingOnly(accountId: string): Promise<{ error: string | null; fetched?: number }> {
  const claimed = await claimSync(accountId);
  if (!claimed) return { error: 'Sync already in progress' };
  try {
    const token = await tokenForAccountId(accountId);
    const yesterday = await yesterdayForAccount(accountId, token);
    const deadline = Date.now() + TARGETING_ONLY_BUDGET_MS;
    // Insights first: the targeting candidate query uses recent ad-set
    // spend to decide which archived ad sets are still worth fetching.
    await syncRecentInsightsLevel(accountId, token, 'adset', yesterday, deadline);
    await syncRecentInsightsLevel(accountId, token, 'ad', yesterday, deadline);
    const r = await syncAdsetTargeting(accountId, token, Math.max(30_000, deadline - Date.now()));
    await finishSync(accountId, { success: true });
    return { error: null, fetched: r.fetched };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Targeting sync failed';
    await finishSync(accountId, { success: false, error: message });
    return { error: message };
  }
}

// Copy-only run: per-ad copy + copy-variant breakdowns with the whole budget.
export async function syncAccountCopyOnly(accountId: string): Promise<{ error: string | null }> {
  const claimed = await claimSync(accountId);
  if (!claimed) return { error: 'Sync already in progress' };
  try {
    const token = await tokenForAccountId(accountId);
    const yesterday = await yesterdayForAccount(accountId, token);
    const start = Date.now();
    await syncAdCopy(accountId, token, Math.floor(COPY_ONLY_BUDGET_MS * 0.3));
    await syncCopyBreakdowns(accountId, token, yesterday, Math.max(60_000, start + COPY_ONLY_BUDGET_MS - Date.now()));
    await finishSync(accountId, { success: true });
    return { error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Copy sync failed';
    await finishSync(accountId, { success: false, error: message });
    return { error: message };
  }
}

// ── Public entry points ──────────────────────────────────────────────────
export async function syncAccount(accountId: string): Promise<SyncAccountResult> {
  const claimed = await claimSync(accountId);
  if (!claimed) {
    return { accountId, entitiesUpserted: 0, daysSynced: 0, newEarliestDate: null, error: 'Sync already in progress' };
  }

  let entitiesUpserted = 0;
  let daysSynced = 0;
  let newEarliestDate: string | null = null;
  let firstError: string | null = null;

  try {
    console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncAccount:token:start' }));
    const token = await tokenForAccountId(accountId);
    console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncAccount:token:done' }));

    // Each step runs independently — a huge account (Omega: ~58k entities,
    // ~8k campaigns) can exhaust its rate-limit budget partway through
    // insights alone, and insights previously ran to full exhaustion (or a
    // thrown error) before creatives ever got a turn. That left creatives
    // — separate assets/thumbnails/DCO metrics, not derivable from insights
    // — completely unsynced (0 rows) after dozens of "Sync now" clicks, even
    // though insights was making real progress each time. Now every step
    // gets a chance on every run, so a slow account's Creatives tab starts
    // filling in instead of waiting behind an insights backfill that may
    // never fully finish in one sitting.
    try {
      entitiesUpserted = await syncEntities(accountId, token);
    } catch (err: unknown) {
      firstError = firstError ?? (err instanceof Error ? err.message : 'Entity sync failed');
      console.error('[META-SYNC-ERR]', JSON.stringify({ accountId, step: 'entities', error: firstError }));
    }

    // Ad-level recent insights: runs first with its own dedicated budget —
    // Creatives v3's static route depends on it (unlike adset-level, which
    // only ever fed the marketer module) — see AD_LEVEL_INSIGHTS_BUDGET_MS.
    try {
      const yesterday = await yesterdayForAccount(accountId, token);
      const deadline = Date.now() + AD_LEVEL_INSIGHTS_BUDGET_MS;
      await syncRecentInsightsLevel(accountId, token, 'ad', yesterday, deadline);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Ad-level insights sync failed';
      console.error('[META-SYNC-ERR]', JSON.stringify({ accountId, step: 'adLevelInsights', error: message }));
    }

    // Marketer module: ad set targeting + recent ad-set daily rows. Needs
    // the entity rows above; independent of insights/creatives.
    try {
      const yesterday = await yesterdayForAccount(accountId, token);
      const deadline = Date.now() + TARGETING_BUDGET_MS;
      await syncRecentInsightsLevel(accountId, token, 'adset', yesterday, deadline);
      await syncAdsetTargeting(accountId, token, Math.max(20_000, deadline - Date.now()));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Targeting sync failed';
      console.error('[META-SYNC-ERR]', JSON.stringify({ accountId, step: 'targeting', error: message }));
    }

    console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncAccount:insights:start' }));
    try {
      const result = await syncInsights(accountId, token);
      daysSynced = result.daysSynced;
      newEarliestDate = result.newEarliestDate;
    } catch (err: unknown) {
      firstError = firstError ?? (err instanceof Error ? err.message : 'Insights sync failed');
      console.error('[META-SYNC-ERR]', JSON.stringify({ accountId, step: 'insights', error: firstError }));
    }
    console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncAccount:insights:done', daysSynced }));

    try {
      const yesterday = await yesterdayForAccount(accountId, token);
      // Reuse floorDateFrom() rather than a separate `BACKFILL_MONTHS * 30.4
      // days back` calculation — that duplicate arithmetic landed on a date
      // Meta rejects with "(#3018) start date ... cannot be beyond 37 months",
      // the same boundary floorDateFrom() already pads a day inside of.
      const floorDate = floorDateFrom(yesterday);
      console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncAccount:creatives:start' }));
      await syncCreatives(accountId, token, floorDate, yesterday);
      console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncAccount:creatives:done' }));
    } catch (err: unknown) {
      firstError = firstError ?? (err instanceof Error ? err.message : 'Creatives sync failed');
      console.error('[META-SYNC-ERR]', JSON.stringify({ accountId, step: 'creatives', error: firstError }));
    }

    // Marketer module: per-ad copy, then copy-variant breakdowns. Failures
    // here are logged but never fail the run — the core dashboards don't
    // read these tables.
    try {
      await syncAdCopy(accountId, token);
    } catch (err: unknown) {
      console.error('[META-SYNC-ERR]', JSON.stringify({ accountId, step: 'copy', error: err instanceof Error ? err.message : String(err) }));
    }
    try {
      const yesterday = await yesterdayForAccount(accountId, token);
      await syncCopyBreakdowns(accountId, token, yesterday);
    } catch (err: unknown) {
      console.error('[META-SYNC-ERR]', JSON.stringify({ accountId, step: 'copyBreakdowns', error: err instanceof Error ? err.message : String(err) }));
    }

    await finishSync(accountId, { success: !firstError, error: firstError ?? undefined });
    console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncAccount:finished', error: firstError }));
    return { accountId, entitiesUpserted, daysSynced, newEarliestDate, error: firstError };
  } catch (err: unknown) {
    // Only token resolution reaches here now — the three sync steps above
    // catch their own failures so partial progress from earlier steps is
    // never lost, but without a token none of them can run at all.
    const message = err instanceof Error ? err.message : 'Sync failed';
    await finishSync(accountId, { success: false, error: message });
    return { accountId, entitiesUpserted: 0, daysSynced: 0, newEarliestDate: null, error: message };
  }
}

// Creatives-only sync — skips entities and insights entirely so creatives
// gets the ENTIRE run's worth of time instead of only whatever's left over
// after entities (90s budget) and insights (3min budget) have already had
// their turns. Useful when an admin specifically wants the Creatives tab to
// catch up on a large account where the combined "Sync now" keeps letting
// entities/insights eat most of the budget before creatives starts.
export async function syncAccountCreativesOnly(accountId: string): Promise<{ error: string | null }> {
  const claimed = await claimSync(accountId);
  if (!claimed) return { error: 'Sync already in progress' };
  try {
    const token = await tokenForAccountId(accountId);
    const yesterday = await yesterdayForAccount(accountId, token);
    const floorDate = floorDateFrom(yesterday);
    await syncCreatives(accountId, token, floorDate, yesterday, CREATIVES_ONLY_BUDGET_MS);
    await finishSync(accountId, { success: true });
    return { error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Creatives sync failed';
    await finishSync(accountId, { success: false, error: message });
    return { error: message };
  }
}

export interface BackfillProgress {
  monthsTotal: number;
  monthsDone: number;
  complete: boolean;
}

// Admin-panel progress display, combining insights + creatives into one
// number (the slower of the two) so an admin sees a single "N of M months"
// figure rather than two that can disagree — per-type detail isn't needed
// at this altitude, just "how much usable history exists yet." Computed
// from the persisted watermark columns only (no live Meta call), using the
// server's own clock for `yesterday` — a day or two of timezone slop
// doesn't matter for a month-granularity progress bar, unlike the sync
// engine itself which needs the account's exact timezone for date_range
// correctness.
export function computeBackfillProgress(state: {
  newest_synced: string | null; earliest_synced: string | null; backfill_complete: boolean;
  creatives_newest_synced: string | null; creatives_earliest_synced: string | null; creatives_backfill_complete: boolean;
}): BackfillProgress {
  const yesterday = fmtDate(new Date(Date.now() - 86400000));
  const floorDate = floorDateFrom(yesterday);
  const monthsTotal = monthsInRange(floorDate, yesterday);

  const monthsDoneFor = (newestSynced: string | null, earliestSynced: string | null, backfillComplete: boolean): number => {
    if (backfillComplete) return monthsTotal;
    // Steady state (new model): newest_synced walks from yesterday down to
    // floorDate — months strictly newer than its frontier are done.
    if (newestSynced) return Math.min(monthsTotal, monthsInRange(newestSynced, yesterday));
    // Legacy accounts mid-transition: newest_synced hasn't been set yet by
    // a sync run under the new code, but earliest_synced may already
    // reflect real progress from the old oldest-first model. That range
    // ([earliest_synced, yesterday]) is exactly what the old model's chunk
    // loop actually walks newest-first within its remaining span (see the
    // `.reverse()` in runRangeToCompletion) — so it's already the newest N
    // months, safe to count as done until the next sync run initializes
    // newest_synced for real.
    return earliestSynced ? Math.min(monthsTotal, monthsInRange(earliestSynced, yesterday)) : 0;
  };

  const insightsDone = monthsDoneFor(state.newest_synced, state.earliest_synced, state.backfill_complete);
  const creativesDone = monthsDoneFor(state.creatives_newest_synced, state.creatives_earliest_synced, state.creatives_backfill_complete);
  const monthsDone = Math.min(insightsDone, creativesDone);

  return { monthsTotal, monthsDone, complete: state.backfill_complete && state.creatives_backfill_complete };
}

export interface MonthCoverage {
  month: string; // "YYYY-MM"
  since: string; // this month's actual date range within [floorDate, yesterday]
  until: string;
  insightsRows: number;
  creativesRows: number;
}

// Ground-truth coverage, read directly from the fact tables rather than the
// watermark — the watermark only advances past a GAP-FREE month, but a
// gapped month can still have partial real data (see the exception-
// swallows-persist-progress fix), and an admin auditing "what do we
// actually have" should see that partial data, not just "not done yet".
// Used by the admin panel's coverage timeline; not used by the sync engine
// itself (which still relies on the cheaper watermark columns to decide
// where to resume, per computeBackfillProgress's own comment on why).
export async function getMonthlyCoverage(accountId: string): Promise<MonthCoverage[]> {
  const yesterday = fmtDate(new Date(Date.now() - 86400000));
  const floorDate = floorDateFrom(yesterday);
  const months = monthsBackFrom(floorDate, yesterday); // oldest-first for a natural left-to-right timeline

  const [insightsRows, creativesRows] = await Promise.all([
    query<{ month: string; n: string }>(
      `SELECT to_char(date_trunc('month', date), 'YYYY-MM') AS month, count(DISTINCT date)::text AS n
       FROM meta_daily_insights WHERE account_id = $1 AND level = 'campaign' AND date BETWEEN $2 AND $3
       GROUP BY 1`,
      [accountId, floorDate, yesterday]
    ),
    query<{ month: string; n: string }>(
      `SELECT to_char(date_trunc('month', date), 'YYYY-MM') AS month, count(DISTINCT date)::text AS n
       FROM meta_asset_breakdown_daily WHERE account_id = $1 AND date BETWEEN $2 AND $3
       GROUP BY 1`,
      [accountId, floorDate, yesterday]
    ),
  ]);
  const insightsByMonth = new Map(insightsRows.map(r => [r.month, parseInt(r.n, 10)]));
  const creativesByMonth = new Map(creativesRows.map(r => [r.month, parseInt(r.n, 10)]));

  return months.map(({ since, until }) => {
    const month = since.slice(0, 7);
    return { month, since, until, insightsRows: insightsByMonth.get(month) ?? 0, creativesRows: creativesByMonth.get(month) ?? 0 };
  });
}

// Same calendar-month bucketing buildSyncRanges uses internally, exposed
// oldest-first (buildSyncRanges itself only ever needs the single next
// month, newest-first, so this full ordered list lives here instead).
function monthsBackFrom(floorDate: string, yesterday: string): { since: string; until: string }[] {
  const out: { since: string; until: string }[] = [];
  let cursor = yesterday;
  while (daysBetween(floorDate, cursor) >= 0) {
    const rawStart = monthStart(cursor);
    const since = daysBetween(floorDate, rawStart) > 0 ? rawStart : floorDate;
    out.push({ since, until: cursor });
    if (since === floorDate) break;
    cursor = addDays(since, -1);
  }
  return out.reverse();
}

// On-demand sync for an admin-specified date range, independent of the
// watermark-driven sequential walk — lets an admin fill a specific known
// gap (visible in the coverage timeline) without waiting for the normal
// backfill to reach it. Does NOT read or write newest_synced/
// earliest_synced/backfill_complete — those stay owned by the sequential
// walk in syncInsights/syncCreatives, so a targeted gap-fill can't
// interfere with (or be confused for) normal backfill progress.
export async function syncAccountRange(
  accountId: string, since: string, until: string,
  types: { insights?: boolean; creatives?: boolean } = { insights: true }
): Promise<{ daysSynced: number; error: string | null }> {
  const claimed = await claimSync(accountId);
  if (!claimed) return { daysSynced: 0, error: 'Sync already in progress' };
  console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncAccountRange:start', since, until, types }));
  try {
    const token = await tokenForAccountId(accountId);
    let daysSynced = 0;
    if (types.insights) {
      // campaign-only — see the matching comment in syncInsights above.
      const levels: ('campaign' | 'adset' | 'ad')[] = ['campaign'];
      const campaignIds = await campaignIdsForAccount(accountId, { since, until });
      console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncAccountRange:campaignIds', count: campaignIds.length }));
      for (const chunk of chunkRange(since, until, CHUNK_DAYS)) {
        for (const level of levels) {
          console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncAccountRange:chunk:start', level, chunk }));
          const { written } = await syncInsightsChunk(accountId, token, level, chunk.since, chunk.until, campaignIds);
          console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncAccountRange:chunk:done', level, chunk, written }));
          if (level === 'campaign') daysSynced += written > 0 ? daysBetween(chunk.since, chunk.until) + 1 : 0;
        }
      }
    }
    if (types.creatives) {
      const yesterday = await yesterdayForAccount(accountId, token);
      const floorDate = floorDateFrom(yesterday);
      console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncAccountRange:creatives:start' }));
      await syncCreatives(accountId, token, floorDate, yesterday, CREATIVES_ONLY_BUDGET_MS, { since, until });
      console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncAccountRange:creatives:done' }));
    }
    await finishSync(accountId, { success: true });
    console.log('[SYNC-DIAG]', JSON.stringify({ accountId, step: 'syncAccountRange:finished', daysSynced }));
    return { daysSynced, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Range sync failed';
    await finishSync(accountId, { success: false, error: message });
    return { daysSynced: 0, error: message };
  }
}

// Refreshes meta_kpi_sheet_cache for every month this client has a tab
// configured for (client_meta_kpi_sheet_tabs) — the fallback source
// /api/sheets/meta-kpi falls back to when a date range's month has no live
// tab configured, or the live fetch fails. One failed month's fetch doesn't
// block the others; each month is independent, same posture as every other
// step in this file that shouldn't let one bad chunk sink the whole run.
async function syncMetaKpiSheetCache(clientId: string): Promise<void> {
  const [client] = await query<{ meta_kpi_sheet_id: string; show_meta_kpi_sheet: boolean }>(
    `SELECT meta_kpi_sheet_id, show_meta_kpi_sheet FROM clients WHERE id = $1`,
    [clientId]
  );
  if (!client?.show_meta_kpi_sheet || !client.meta_kpi_sheet_id) return;

  const tabRows = await query<{ month: string; tab_name: string }>(
    `SELECT to_char(month, 'YYYY-MM-DD') AS month, tab_name FROM client_meta_kpi_sheet_tabs WHERE client_id = $1`,
    [clientId]
  );
  if (tabRows.length === 0) return;

  for (const { tab_name } of tabRows) {
    try {
      const { rows: rawRows } = await fetchMetaKpiSheetRows(client.meta_kpi_sheet_id, tab_name);
      if (rawRows.length === 0) continue;
      // meta_kpi_sheet_cache is keyed (client_id, day, campaign), but the
      // sheet itself has no such uniqueness guarantee — the same campaign
      // can legitimately appear more than once for the same day (e.g. a
      // duplicated export row). Postgres's ON CONFLICT DO UPDATE errors
      // ("command cannot affect row a second time") if one INSERT batch
      // tries to hit the same conflict target twice, so collapse same-key
      // rows by summing before they ever reach the query.
      const byKey = new Map<string, MetaKpiSheetRow>();
      for (const r of rawRows) {
        const key = `${r.day}|${r.campaign}`;
        const existing = byKey.get(key);
        if (!existing) { byKey.set(key, { ...r }); continue; }
        existing.spend += r.spend;
        existing.results += r.results;
        existing.bookings += r.bookings;
        existing.joins += r.joins;
        // Non-numeric dimensions can't be summed — keep whichever value was
        // seen first, same "first wins" default used elsewhere for
        // cross-source merges (e.g. asset thumbnail fallback in
        // fetchDcoAssets on the client).
      }
      const rows = Array.from(byKey.values());
      for (const batch of chunkArrayGeneric(rows, DB_BATCH_SIZE)) {
        await query(
          `INSERT INTO meta_kpi_sheet_cache
             (client_id, day, campaign, spend, results, bookings, joins, campaign_type, offer, location_name, state, landing_page, synced_at)
           SELECT $1, day::date, campaign, spend, results, bookings, joins, campaign_type, offer, location_name, state, landing_page, now()
           FROM unnest($2::text[], $3::text[], $4::numeric[], $5::int[], $6::int[], $7::int[], $8::text[], $9::text[], $10::text[], $11::text[], $12::text[])
             AS t(day, campaign, spend, results, bookings, joins, campaign_type, offer, location_name, state, landing_page)
           ON CONFLICT (client_id, day, campaign) DO UPDATE SET
             spend = EXCLUDED.spend, results = EXCLUDED.results, bookings = EXCLUDED.bookings, joins = EXCLUDED.joins,
             campaign_type = EXCLUDED.campaign_type, offer = EXCLUDED.offer, location_name = EXCLUDED.location_name,
             state = EXCLUDED.state, landing_page = EXCLUDED.landing_page, synced_at = now()`,
          [
            clientId,
            batch.map(r => r.day), batch.map(r => r.campaign), batch.map(r => r.spend),
            batch.map(r => r.results), batch.map(r => r.bookings), batch.map(r => r.joins),
            batch.map(r => r.campaignType), batch.map(r => r.offer), batch.map(r => r.locationName),
            batch.map(r => r.state), batch.map(r => r.landingPage),
          ]
        );
      }
    } catch (err) {
      // A missing/renamed tab (SheetError) or a transient fetch failure for
      // one month shouldn't stop the others — the admin-side warning
      // (mirroring the existing sheetTabWarning check) is what surfaces
      // this, not this background sync path.
      const message = err instanceof SheetError ? err.message : (err instanceof Error ? err.message : 'Unknown error');
      console.error('[META-SYNC-ERR]', JSON.stringify({ clientId, step: 'metaKpiSheetCache', tab: tab_name, error: message }));
    }
  }
}

export async function syncClientAccounts(clientId: string): Promise<SyncAccountResult[]> {
  const [client] = await query<{ ad_account_ids: string[] | null; google_data_source: string }>(
    `SELECT ad_account_ids, google_data_source FROM clients WHERE id = $1`,
    [clientId]
  );
  let accountIds = client?.ad_account_ids || [];
  if (accountIds.length === 0 && !isGoogleOnlyClient(client)) {
    const rows = await query<{ account_ids: string[] }>(`SELECT account_ids FROM agency_bm_connections`);
    accountIds = Array.from(new Set(rows.flatMap(r => r.account_ids || [])));
  }
  const results: SyncAccountResult[] = [];
  for (const accountId of accountIds) {
    results.push(await syncAccount(accountId));
  }
  // Independent of the Meta account sync above (different data source
  // entirely) — failure here must never affect the returned Meta sync
  // results, so it's awaited but not folded into `results`.
  try {
    await syncMetaKpiSheetCache(clientId);
  } catch (err) {
    console.error('[META-SYNC-ERR]', JSON.stringify({ clientId, step: 'metaKpiSheetCache', error: err instanceof Error ? err.message : 'Unknown error' }));
  }
  return results;
}
