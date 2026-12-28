// Marketing log sync: copies each ad account's Meta activity log
// (GET /act_<id>/activities) into meta_activity_events, people's changes only
// (see keepEvent). Nightly from syncScheduler.ts; a one-off backfill passes an
// explicit window. Idempotent: events are keyed by a hash of their content
// (Meta gives activities no id), so overlapping windows never duplicate.
import crypto from 'crypto';
import { query } from './db';
import { decrypt } from './crypto';
import { keepEvent, isRuleEvent, RULE_ACTOR } from './metaActivityFormat';
import { normalizeCreative, storeLibraryImages } from './metaCreativeDiff';
import { clubOf } from './marketingTargets';

const GRAPH = 'https://graph.facebook.com/v22.0';
const FIELDS = 'event_type,translated_event_type,event_time,actor_id,actor_name,application_name,object_id,object_name,object_type,extra_data';
// The activity endpoint is slow on busy accounts (500-event pages can take
// over 30 s): wait longer, and shrink the page when a request times out.
const FETCH_TIMEOUT_MS = 60_000;
const MIN_PAGE = 25;
/** First nightly run for an account with no state: this far back (the backfill script goes further). */
const FIRST_RUN_DAYS = 30;
/** Re-read this much before the last stored event, for events Meta records late. */
const OVERLAP_MS = 24 * 60 * 60 * 1000;

interface RawActivity {
  event_type?: string; translated_event_type?: string; event_time?: string;
  actor_id?: string; actor_name?: string; application_name?: string;
  object_id?: string; object_name?: string; object_type?: string; extra_data?: string;
}

async function tokenFor(accountId: string): Promise<string> {
  const [row] = await query<{ token_enc: string }>(
    `SELECT token_enc FROM agency_bm_connections WHERE $1 = ANY(account_ids) OR ('act_' || $1) = ANY(account_ids) LIMIT 1`, [accountId]);
  if (!row) throw new Error(`No Meta connection found for ad account ${accountId}`);
  return decrypt(row.token_enc);
}

/** Same URL with a smaller `limit` (cursor paging keeps working with a different page size). */
function shrinkPage(url: string): string | null {
  const u = new URL(url);
  const cur = Number(u.searchParams.get('limit') || 500);
  if (cur <= MIN_PAGE) return null;
  u.searchParams.set('limit', String(Math.max(MIN_PAGE, Math.floor(cur / 2))));
  return u.toString();
}

/**
 * One page, with the rate-limit patience of the main sync (codes 4 / 17 / 80004).
 * A timeout or "reduce the amount of data" halves the page size and retries.
 * Returns the URL actually used so the caller keeps the smaller size. Throws on failure.
 */
async function fetchPage(url: string): Promise<{ data: RawActivity[]; next: string | null; used: string }> {
  let lastErr = 'Meta API error';
  let cur = url;
  for (let attempt = 0; attempt < 8; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(cur, { signal: controller.signal });
      const j = await res.json() as { data?: RawActivity[]; paging?: { next?: string }; error?: { code?: number; message?: string } };
      if (!j.error) return { data: j.data ?? [], next: j.paging?.next ?? null, used: cur };
      lastErr = j.error.message || lastErr;
      if (j.error.code === 1 && /reduce the amount of data/i.test(j.error.message || '')) {
        const smaller = shrinkPage(cur);
        if (!smaller) break;
        cur = smaller;
        continue;
      }
      const rateLimited = j.error.code === 4 || j.error.code === 17 || j.error.code === 80004;
      const transient = rateLimited || j.error.code === 1 || j.error.code === 2;
      if (!transient) break;
      await new Promise(r => setTimeout(r, rateLimited ? 20_000 * (attempt + 1) : 1_000 * (attempt + 1)));
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e);
      // Timeout / dropped connection: ask for less next time.
      cur = shrinkPage(cur) ?? cur;
      await new Promise(r => setTimeout(r, 1_000 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(lastErr);
}

/**
 * Ad set id from the raw extra_data TEXT. The activity log uses Meta's legacy
 * names: its "campaign_id" is the AD SET (and object_type CAMPAIGN = ad set,
 * CAMPAIGN_GROUP = campaign). Meta ids exceed 2^53, so they are read from the
 * string, never from JSON.parse'd numbers.
 */
export function adsetIdFromExtra(raw: string | undefined): string | null {
  if (!raw) return null;
  const m = /"campaign_id"\s*:\s*(?:\{[^}]*?"new"\s*:\s*)?"?(\d{6,})/.exec(raw);
  return m ? m[1] : null;
}

/**
 * Stable id for an event. Image/creative events carry signed CDN URLs whose
 * query string (tokens, expiry, gid) changes on every fetch, so URL query
 * strings are dropped before hashing — otherwise each run re-inserts them.
 */
export function eventKey(e: RawActivity): string {
  const extra = (e.extra_data ?? '').replace(/(https?:[^"?\s]*)\?[^"\s]*/g, '$1');
  return crypto.createHash('sha1')
    .update([e.event_time, e.event_type, e.object_id, e.actor_id, extra].map(v => v ?? '').join('|'))
    .digest('hex');
}

/** image_url from a library event's raw extra_data. */
export function imageUrlOf(raw: string | undefined | null): string | null {
  if (!raw) return null;
  try { const x = JSON.parse(raw); return typeof x?.image_url === 'string' && /^https:\/\//.test(x.image_url) ? x.image_url : null; } catch { return null; }
}

export interface ActivitySyncResult { accountId: string; fetched: number; kept: number; inserted: number; pages: number; complete: boolean; error?: string }

/**
 * Sync one account's activity log. Without `since`, continues from the stored
 * watermark (minus a day of overlap) or the last FIRST_RUN_DAYS. The watermark
 * only advances when the whole window was read.
 */
export async function syncAccountActivity(
  accountId: string,
  opts: { since?: Date; until?: Date; deadlineMs?: number; dry?: boolean } = {},
): Promise<ActivitySyncResult> {
  const id = accountId.replace(/^act_/, '');
  const result: ActivitySyncResult = { accountId: id, fetched: 0, kept: 0, inserted: 0, pages: 0, complete: false };
  const runStart = new Date();
  const deadline = Date.now() + (opts.deadlineMs ?? 4 * 60_000);
  try {
    const token = await tokenFor(id);
    let since = opts.since;
    if (!since) {
      const [st] = await query<{ synced_until: string | null }>(`SELECT synced_until FROM meta_activity_state WHERE account_id = $1`, [id]);
      since = st?.synced_until ? new Date(new Date(st.synced_until).getTime() - OVERLAP_MS) : new Date(Date.now() - FIRST_RUN_DAYS * 86_400_000);
    }
    const until = opts.until ?? runStart;
    const url = new URL(`${GRAPH}/act_${id}/activities`);
    url.searchParams.set('fields', FIELDS);
    url.searchParams.set('since', String(Math.floor(since.getTime() / 1000)));
    url.searchParams.set('until', String(Math.floor(until.getTime() / 1000)));
    url.searchParams.set('limit', '500');
    url.searchParams.set('access_token', token);

    let next: string | null = url.toString();
    while (next) {
      if (Date.now() > deadline) break;
      const page: { data: RawActivity[]; next: string | null; used: string } = await fetchPage(next);
      result.pages++;
      result.fetched += page.data.length;
      const keep = page.data.filter(e => e.event_time && keepEvent(e)).map(e => (isRuleEvent(e) ? { ...e, actor_name: RULE_ACTOR } : e));
      result.kept += keep.length;
      if (keep.length && !opts.dry) {
        result.inserted += await insertEvents(id, keep);
        // Library uploads: keep a copy now, Meta's signed image links expire within days.
        const lib = keep.filter(e => /^(add|edit)_images$/.test(e.event_type ?? ''))
          .map(e => ({ eventKey: eventKey(e), url: imageUrlOf(e.extra_data) })).filter((x): x is { eventKey: string; url: string } => !!x.url);
        if (lib.length && Date.now() < deadline) await storeLibraryImages(id, lib, deadline).catch(() => {});
      }
      // Keep a page size that worked (Meta's next link carries the original limit).
      const usedLimit = new URL(page.used).searchParams.get('limit');
      if (page.next && usedLimit) { const n = new URL(page.next); n.searchParams.set('limit', usedLimit); next = n.toString(); }
      else next = page.next;
    }
    result.complete = !next;
    if (!opts.dry) {
      // Every run, so rows for objects the entity sync hadn't seen yet fill in later.
      await resolveCampaigns(id, token, deadline + 60_000);
      // A partial read keeps the old watermark so the next run re-reads the gap.
      await query(
        `INSERT INTO meta_activity_state (account_id, synced_until, backfilled_from, last_run_at, last_error, updated_at)
         VALUES ($1, $2, $3, now(), NULL, now())
         ON CONFLICT (account_id) DO UPDATE SET
           synced_until = CASE WHEN $4 AND (meta_activity_state.synced_until IS NULL OR $2 > meta_activity_state.synced_until) THEN $2 ELSE meta_activity_state.synced_until END,
           backfilled_from = CASE WHEN $4 AND (meta_activity_state.backfilled_from IS NULL OR $3 < meta_activity_state.backfilled_from) THEN $3 ELSE meta_activity_state.backfilled_from END,
           last_run_at = now(), last_error = NULL, updated_at = now()`,
        [id, result.complete ? until.toISOString() : null, result.complete ? since.toISOString() : null, result.complete]);
    }
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
    if (!opts.dry) {
      await query(
        `INSERT INTO meta_activity_state (account_id, last_run_at, last_error, updated_at) VALUES ($1, now(), $2, now())
         ON CONFLICT (account_id) DO UPDATE SET last_run_at = now(), last_error = $2, updated_at = now()`, [id, result.error]).catch(() => {});
    }
  }
  return result;
}

const REFRESH_MIN_INTERVAL_MS = 10 * 60_000;
const REFRESH_BUDGET_MS = 2 * 60_000;
export type ActivityRefresh = { skipped: true; lastRunAt: string } | { skipped: false; accounts: number; done: number; inserted: number; errors: number; unread: number };

/**
 * Every in-use ad account's activity since its last run, so today's changes show
 * before the nightly sync. At most once every 10 minutes for everyone.
 * `unread` = accounts that failed, were cut short or weren't reached in time.
 */
export async function refreshAllActivity(): Promise<ActivityRefresh> {
  const [last] = await query<{ last: string | null }>(`SELECT MAX(last_run_at)::text AS last FROM meta_activity_state`);
  if (last?.last && Date.now() - new Date(last.last).getTime() < REFRESH_MIN_INTERVAL_MS) return { skipped: true, lastRunAt: last.last };
  const rows = await query<{ ad_account_ids: string[] | null }>(
    `SELECT ad_account_ids FROM clients WHERE ad_account_ids IS NOT NULL AND array_length(ad_account_ids, 1) > 0`);
  const accounts = Array.from(new Set(rows.flatMap(r => r.ad_account_ids || [])));
  const started = Date.now();
  let inserted = 0, errors = 0, done = 0, read = 0;
  for (const accountId of accounts) {
    const left = REFRESH_BUDGET_MS - (Date.now() - started);
    if (left < 5_000) break;
    const r = await syncAccountActivity(accountId, { deadlineMs: Math.min(30_000, left) });
    inserted += r.inserted;
    if (r.error) errors++; else if (r.complete) read++;
    done++;
  }
  return { skipped: false, accounts: accounts.length, done, inserted, errors, unread: accounts.length - read };
}

async function insertEvents(accountId: string, events: RawActivity[]): Promise<number> {
  const keys: string[] = [], times: string[] = [], types: string[] = [], ttypes: string[] = [], actorIds: string[] = [], actorNames: string[] = [];
  const apps: string[] = [], objTypes: string[] = [], objIds: string[] = [], objNames: string[] = [], camps: (string | null)[] = [], extras: (string | null)[] = [];
  const adsets: (string | null)[] = [];
  for (const e of events) {
    keys.push(eventKey(e));
    times.push(new Date(e.event_time!).toISOString());
    types.push(e.event_type ?? ''); ttypes.push(e.translated_event_type ?? '');
    actorIds.push(String(e.actor_id ?? '')); actorNames.push(e.actor_name ?? '');
    apps.push(e.application_name ?? '');
    objTypes.push(e.object_type ?? ''); objIds.push(String(e.object_id ?? '')); objNames.push(e.object_name ?? '');
    camps.push(e.object_type === 'CAMPAIGN_GROUP' && e.object_id ? String(e.object_id) : null);
    adsets.push(e.object_type === 'CAMPAIGN' && e.object_id ? String(e.object_id) : e.object_type === 'ADGROUP' ? adsetIdFromExtra(e.extra_data) : null);
    // Keep the raw text: jsonb keeps big numbers exactly.
    let extra: string | null = e.extra_data ?? null;
    if (extra) { try { JSON.parse(extra); } catch { extra = JSON.stringify({ raw: extra }); } }
    extras.push(extra);
  }
  const rows = await query<{ event_key: string }>(
    `INSERT INTO meta_activity_events (account_id, event_key, event_time, event_type, translated_event_type, actor_id, actor_name,
            application_name, object_type, object_id, object_name, campaign_id, extra_data, adset_id)
     SELECT $1, t.k, t.tm, t.ty, t.tt, t.ai, t.an, t.ap, t.ot, t.oi, t.onm, t.ci, t.ex::jsonb, t.asid
       FROM unnest($2::text[], $3::timestamptz[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[], $11::text[], $12::text[], $13::text[], $14::text[])
            AS t(k, tm, ty, tt, ai, an, ap, ot, oi, onm, ci, ex, asid)
     ON CONFLICT (account_id, event_key) DO NOTHING
     RETURNING event_key`,
    [accountId, keys, times, types, ttypes, actorIds, actorNames, apps, objTypes, objIds, objNames, camps, extras, adsets]);
  // Every person/tool seen, for the admin "Meta people" mapping (name kept current).
  const seen = new Map<string, string>();
  for (const e of events) if (e.actor_id && e.actor_name) seen.set(String(e.actor_id), e.actor_name);
  if (seen.size) {
    await query(
      `INSERT INTO marketer_meta_actors (actor_id, actor_name)
       SELECT * FROM unnest($1::text[], $2::text[])
       ON CONFLICT (actor_id) DO UPDATE SET actor_name = EXCLUDED.actor_name`,
      [Array.from(seen.keys()), Array.from(seen.values())]);
    // Rule runs are automation unless someone already chose otherwise.
    await query(`UPDATE marketer_meta_actors SET kind = 'automation' WHERE actor_name = $1 AND set_by IS NULL AND kind <> 'automation'`, [RULE_ACTOR]);
  }
  return rows.length;
}

/** Most extra calls one lookup may spend splitting failed batches. */
const MAX_SPLITS = 60;
/** GET /?ids=a,b,c (max 50) — one call per batch. One bad id (deleted, wrong type) fails its whole batch, so a failed batch is split until the bad ones are alone. */
async function lookupIds<T>(ids: string[], fields: string, token: string, deadline: number): Promise<Map<string, T>> {
  const out = new Map<string, T>();
  const queue: string[][] = [];
  for (let i = 0; i < ids.length; i += 50) queue.push(ids.slice(i, i + 50));
  let splits = 0;
  while (queue.length && Date.now() < deadline) {
    const batch = queue.shift()!;
    try {
      const u = `${GRAPH}/?ids=${batch.join(',')}&fields=${encodeURIComponent(fields)}&access_token=${token}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      const j = await fetch(u, { signal: controller.signal }).then(r => r.json()).finally(() => clearTimeout(timer)) as Record<string, T> & { error?: { code?: number; message?: string } };
      if (j.error) {
        // 100 / 803 = an id in the batch doesn't exist or isn't that kind of object.
        if ((j.error.code === 100 || j.error.code === 803) && batch.length > 1 && splits < MAX_SPLITS) {
          splits += 2;
          const mid = Math.ceil(batch.length / 2);
          queue.push(batch.slice(0, mid), batch.slice(mid));
        } else console.warn('[MARKETING-LOG]', JSON.stringify({ step: 'lookupIds', error: j.error.message, ids: batch.length }));
        continue;
      }
      for (const [k, v] of Object.entries(j)) out.set(k, v as T);
    } catch (err) {
      console.warn('[MARKETING-LOG]', JSON.stringify({ step: 'lookupIds', error: err instanceof Error ? err.message : String(err) }));
    }
  }
  return out;
}

const IMAGE_MATCH_DAYS = 7;
const MAX_AD_PAGES = 10;
/** File name in a Meta image link: the same for one image however the link is signed or sized. */
export const imageFile = (url: string | null | undefined): string | null => /\/([^/?]+\.(?:png|jpe?g|webp|gif))(?:\?|$)/i.exec(url ?? '')?.[1] ?? null;

/**
 * Library uploads name no campaign. Find the ads changed since then that use the
 * image, and give the upload their campaign, but only when those ads are all for
 * one club (an image shared by many clubs stays uncategorized). Images uploaded
 * together (same person, same second) follow the ones that were matched.
 */
async function matchLibraryImages(accountId: string, token: string, deadline: number): Promise<void> {
  const events = await query<{ event_key: string; batch: string; url: string | null; t: string }>(
    `SELECT event_key, actor_id || '|' || event_time::text AS batch, extra_data->>'image_url' AS url, extract(epoch FROM event_time)::bigint::text AS t FROM meta_activity_events
      WHERE account_id = $1 AND campaign_id IS NULL AND event_type IN ('add_images', 'edit_images') AND event_time > now() - interval '${IMAGE_MATCH_DAYS} days'`, [accountId]);
  if (!events.length || Date.now() > deadline) return;
  const getJson = async <T>(u: string): Promise<T | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const j = await fetch(u, { signal: controller.signal }).then(r => r.json()) as T & { error?: { message?: string } };
      if (j.error) { console.warn('[MARKETING-LOG]', JSON.stringify({ step: 'matchLibraryImages', accountId, error: j.error.message })); return null; }
      return j;
    } catch (err) {
      console.warn('[MARKETING-LOG]', JSON.stringify({ step: 'matchLibraryImages', accountId, error: err instanceof Error ? err.name : 'error' }));
      return null;
    } finally { clearTimeout(timer); }
  };
  const first = Math.min(...events.map(e => Number(e.t)));
  const filtering = encodeURIComponent(JSON.stringify([{ field: 'ad.updated_time', operator: 'GREATER_THAN', value: first }]));
  const fields = encodeURIComponent('campaign{id,name},creative{image_hash,asset_feed_spec{images{hash}},object_story_spec}');
  type AdPage = { data?: { campaign?: { id: string; name?: string }; creative?: unknown }[]; paging?: { next?: string } };
  const usedBy = new Map<string, Map<string, string>>(); // image hash -> campaign id -> name
  let next: string | undefined = `${GRAPH}/act_${accountId}/ads?filtering=${filtering}&fields=${fields}&limit=100&access_token=${token}`;
  for (let page = 0; next; page++) {
    // Not every ad read: an image could be used by a club we didn't see, so don't guess.
    if (page >= MAX_AD_PAGES || Date.now() > deadline) return;
    const j: AdPage | null = await getJson<AdPage>(next);
    if (!j) return;
    for (const ad of j.data ?? []) if (ad.campaign?.id && ad.campaign.name) for (const h of normalizeCreative(ad.creative).images) {
      const m = usedBy.get(h) ?? new Map<string, string>();
      m.set(ad.campaign.id, ad.campaign.name); usedBy.set(h, m);
    }
    next = j.paging?.next;
  }
  const hashes = Array.from(usedBy.keys()), byFile = new Map<string, { id: string; name: string }>();
  for (let i = 0; i < hashes.length && Date.now() < deadline; i += 50) {
    const j = await getJson<{ data?: { hash: string; url?: string }[] }>(
      `${GRAPH}/act_${accountId}/adimages?hashes=${encodeURIComponent(JSON.stringify(hashes.slice(i, i + 50)))}&fields=hash,url&limit=50&access_token=${token}`);
    for (const im of j?.data ?? []) {
      const file = imageFile(im.url), camps = Array.from(usedBy.get(im.hash) ?? []);
      if (file && camps.length && new Set(camps.map(([, name]) => clubOf(name).key)).size === 1) byFile.set(file, { id: camps[0][0], name: camps[0][1] });
    }
  }
  const matchOf = (e: { url: string | null }) => byFile.get(imageFile(e.url) ?? '');
  const batches = new Map<string, { id: string; name: string }[]>();
  for (const e of events) { const c = matchOf(e); if (c) batches.set(e.batch, [...(batches.get(e.batch) ?? []), c]); }
  const hits = events.flatMap(e => {
    const together = batches.get(e.batch) ?? [];
    const c = matchOf(e) ?? (new Set(together.map(x => clubOf(x.name).key)).size === 1 ? together[0] : undefined);
    return c ? [{ k: e.event_key, ...c }] : [];
  });
  if (hits.length) await query(
    `UPDATE meta_activity_events e SET campaign_id = t.c, campaign_name = t.n FROM unnest($2::text[], $3::text[], $4::text[]) AS t(k, c, n)
      WHERE e.account_id = $1 AND e.event_key = t.k AND e.campaign_id IS NULL`, [accountId, hits.map(h => h.k), hits.map(h => h.id), hits.map(h => h.name)]);
}

/** Max ids looked up from Meta per account per run (the rest wait for the next run). */
const MAX_LOOKUPS_PER_RUN = 500;
/** Ids Meta still doesn't know after a week are deleted for good: stop asking on every run. */
const STILL_WORTH_ASKING = `(event_time > now() - interval '7 days' OR first_synced_at > now() - interval '1 day')`;

/**
 * Fill campaign_id / campaign_name: from the entity cache first, then a
 * batched Meta lookup for ad sets, ads and campaigns the cache doesn't have
 * (deleted or never-delivered builds are missing from the cache).
 */
async function resolveCampaigns(accountId: string, token: string, deadline: number): Promise<void> {
  // 1. Ad set / ad -> campaign from the entity cache.
  await query(
    `UPDATE meta_activity_events e SET campaign_id = m.campaign_id
       FROM meta_entities m
      WHERE e.account_id = $1 AND e.campaign_id IS NULL AND e.adset_id IS NOT NULL
        AND m.account_id = e.account_id AND m.level = 'adset' AND m.entity_id = e.adset_id AND m.campaign_id IS NOT NULL`, [accountId]);
  await query(
    `UPDATE meta_activity_events e SET campaign_id = m.campaign_id, adset_id = COALESCE(e.adset_id, m.adset_id)
       FROM meta_entities m
      WHERE e.account_id = $1 AND e.campaign_id IS NULL AND e.object_type = 'ADGROUP' AND e.object_id <> ''
        AND m.account_id = e.account_id AND m.level = 'ad' AND m.entity_id = e.object_id AND m.campaign_id IS NOT NULL`, [accountId]);
  // 2. Ad sets still unresolved: ask Meta which campaign each belongs to.
  const missingAdsets = await query<{ adset_id: string }>(
    `SELECT DISTINCT adset_id FROM meta_activity_events WHERE account_id = $1 AND campaign_id IS NULL AND adset_id IS NOT NULL AND ${STILL_WORTH_ASKING} LIMIT ${MAX_LOOKUPS_PER_RUN}`, [accountId]);
  if (missingAdsets.length) {
    const found = await lookupIds<{ campaign?: { id: string; name?: string } }>(missingAdsets.map(r => r.adset_id), 'campaign{id,name}', token, deadline);
    const ids: string[] = [], camps: string[] = [], names: string[] = [];
    found.forEach((v, k) => { if (v.campaign?.id) { ids.push(k); camps.push(v.campaign.id); names.push(v.campaign.name ?? ''); } });
    if (ids.length) {
      await query(
        `UPDATE meta_activity_events e SET campaign_id = t.c, campaign_name = NULLIF(t.n, '')
           FROM unnest($2::text[], $3::text[], $4::text[]) AS t(a, c, n)
          WHERE e.account_id = $1 AND e.campaign_id IS NULL AND e.adset_id = t.a`, [accountId, ids, camps, names]);
    }
  }
  // 2b. Ads with no ad set in their data and unknown to the cache: ask Meta.
  const missingAds = await query<{ object_id: string }>(
    `SELECT DISTINCT object_id FROM meta_activity_events
      WHERE account_id = $1 AND campaign_id IS NULL AND adset_id IS NULL AND object_type = 'ADGROUP' AND object_id <> '' AND ${STILL_WORTH_ASKING} LIMIT ${MAX_LOOKUPS_PER_RUN}`, [accountId]);
  if (missingAds.length && Date.now() < deadline) {
    const found = await lookupIds<{ adset_id?: string; campaign?: { id: string; name?: string } }>(missingAds.map(r => r.object_id), 'adset_id,campaign{id,name}', token, deadline);
    const ids: string[] = [], adsets: string[] = [], camps: string[] = [], names: string[] = [];
    found.forEach((v, k) => { if (v.campaign?.id) { ids.push(k); adsets.push(v.adset_id ?? ''); camps.push(v.campaign.id); names.push(v.campaign.name ?? ''); } });
    if (ids.length) {
      await query(
        `UPDATE meta_activity_events e SET campaign_id = t.c, campaign_name = NULLIF(t.n, ''), adset_id = NULLIF(t.s, '')
           FROM unnest($2::text[], $3::text[], $4::text[], $5::text[]) AS t(o, s, c, n)
          WHERE e.account_id = $1 AND e.campaign_id IS NULL AND e.object_type = 'ADGROUP' AND e.object_id = t.o`, [accountId, ids, adsets, camps, names]);
    }
  }
  await matchLibraryImages(accountId, token, deadline);
  // 3. Campaign names: entity cache, then Meta for the rest.
  await query(
    `UPDATE meta_activity_events e SET campaign_name = m.name
       FROM meta_entities m
      WHERE e.account_id = $1 AND e.campaign_id IS NOT NULL AND e.campaign_name IS NULL
        AND m.account_id = e.account_id AND m.level = 'campaign' AND m.entity_id = e.campaign_id`, [accountId]);
  await query(
    `UPDATE meta_activity_events SET campaign_name = object_name
      WHERE account_id = $1 AND campaign_name IS NULL AND object_type = 'CAMPAIGN_GROUP' AND object_name <> ''`, [accountId]);
  const missingNames = await query<{ campaign_id: string }>(
    `SELECT DISTINCT campaign_id FROM meta_activity_events WHERE account_id = $1 AND campaign_id IS NOT NULL AND campaign_name IS NULL LIMIT ${MAX_LOOKUPS_PER_RUN}`, [accountId]);
  if (missingNames.length) {
    const found = await lookupIds<{ name?: string }>(missingNames.map(r => r.campaign_id), 'name', token, deadline);
    const ids: string[] = [], names: string[] = [];
    found.forEach((v, k) => { if (v.name) { ids.push(k); names.push(v.name); } });
    if (ids.length) {
      await query(
        `UPDATE meta_activity_events e SET campaign_name = t.n FROM unnest($2::text[], $3::text[]) AS t(c, n)
          WHERE e.account_id = $1 AND e.campaign_id = t.c AND e.campaign_name IS NULL`, [accountId, ids, names]);
    }
  }
}
