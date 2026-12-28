// Marketing log: what an "Ad updated" (update_ad_creative) change actually did.
// Meta's activity log only records the old and new creative ids; this module
// fetches both creatives once, stores a normalized snapshot plus small
// thumbnails (Meta's CDN URLs expire), and diffs them: images / videos
// removed and added, and text (primary text, headlines, descriptions, links)
// before → after. Staff-only data (served by /api/marketer/log/creative).
import { query } from './db';
import { decrypt } from './crypto';

const GRAPH = 'https://graph.facebook.com/v22.0';
const FETCH_TIMEOUT_MS = 30_000;
const CREATIVE_FIELDS = 'id,name,body,title,image_hash,video_id,call_to_action_type,object_story_spec,asset_feed_spec';
/** Max creatives prefetched per account per nightly run (the rest load on first view). */
const PREFETCH_LIMIT = 150;

export interface CreativeSnapshot {
  ok: boolean;
  name: string;
  images: string[];   // image hashes
  videos: string[];   // video ids
  bodies: string[];
  titles: string[];
  descriptions: string[];
  links: string[];
  /** Video id -> thumbnail URL as the creative gives it (used once, when thumbnails are saved; Meta's URLs expire). */
  videoThumbs?: Record<string, string>;
}

export interface AssetRef { key: string; kind: 'image' | 'video'; id: string; hasThumb: boolean }
export interface TextDiff { field: string; before: string[]; after: string[]; changed: boolean }
export interface CreativeDiff {
  oldId: string | null; newId: string | null;
  oldOk: boolean; newOk: boolean;
  removed: AssetRef[]; added: AssetRef[]; kept: AssetRef[];
  text: TextDiff[];
}

/** Old/new creative ids from the raw extra_data text (ids exceed 2^53, so read from the string). */
export function creativeIdsFromExtra(raw: string | null | undefined): { oldId: string | null; newId: string | null } {
  if (!raw) return { oldId: null, newId: null };
  const pick = (key: string) => {
    const m = new RegExp(`"${key}"\\s*:\\s*\\[([^\\]]*)\\]`).exec(raw);
    if (!m) return null;
    const ids = m[1].match(/"?(\d{9,20})"?/g)?.map(s => s.replace(/"/g, '')) ?? [];
    return ids.length ? ids[ids.length - 1] : null;
  };
  return { oldId: pick('old_value'), newId: pick('new_value') };
}

async function tokenFor(accountId: string): Promise<string> {
  const [row] = await query<{ token_enc: string }>(
    `SELECT token_enc FROM agency_bm_connections WHERE $1 = ANY(account_ids) OR ('act_' || $1) = ANY(account_ids) LIMIT 1`, [accountId]);
  if (!row) throw new Error(`No Meta connection found for ad account ${accountId}`);
  return decrypt(row.token_enc);
}

async function getJson<T>(url: string): Promise<T & { error?: { message?: string } }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { signal: controller.signal }).then(r => r.json());
  } finally { clearTimeout(timer); }
}

const uniq = (xs: (string | null | undefined)[]) => Array.from(new Set(xs.filter((x): x is string => !!x && !!x.trim())));

/* eslint-disable @typescript-eslint/no-explicit-any */
export function normalizeCreative(c: any): CreativeSnapshot {
  const oss = c?.object_story_spec ?? {};
  const ld = oss.link_data ?? {}; const vd = oss.video_data ?? {}; const pd = oss.photo_data ?? {};
  const af = c?.asset_feed_spec ?? {};
  const kids: any[] = ld.child_attachments ?? [];
  return {
    ok: !!c?.id,
    name: c?.name ?? '',
    images: uniq([c?.image_hash, ld.image_hash, pd.image_hash, ...kids.map(k => k.image_hash), ...(af.images ?? []).map((i: any) => i.hash)]),
    videos: uniq([c?.video_id, vd.video_id, ...kids.map(k => k.video_id), ...(af.videos ?? []).map((v: any) => v.video_id)]),
    bodies: uniq([...(af.bodies ?? []).map((b: any) => b.text), ld.message, vd.message, pd.caption, c?.body]),
    titles: uniq([...(af.titles ?? []).map((t: any) => t.text), ld.name, vd.title, c?.title, ...kids.map(k => k.name)]),
    descriptions: uniq([...(af.descriptions ?? []).map((d: any) => d.text), ld.description, vd.link_description, ...kids.map(k => k.description)]),
    links: uniq([...(af.link_urls ?? []).map((l: any) => l.website_url), ld.link, vd.call_to_action?.value?.link, ...kids.map(k => k.link)]),
    videoThumbs: Object.fromEntries([
      ...(af.videos ?? []).map((v: any) => [v.video_id, v.thumbnail_url]),
      ...kids.map(k => [k.video_id, k.picture]),
      [vd.video_id, vd.image_url],
    ].filter(([id, u]) => id && u)),
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/**
 * Make sure snapshots (and thumbnails) exist for these creative ids. One
 * ?ids= call per 50 creatives, one adimages call per 50 image hashes, one
 * ?ids= call per 50 videos. A creative Meta no longer returns is stored as
 * ok=false so it isn't retried on every view.
 */
export async function ensureSnapshots(accountId: string, creativeIds: string[]): Promise<void> {
  const ids = uniq(creativeIds);
  if (!ids.length) return;
  const have = await query<{ creative_id: string }>(`SELECT creative_id FROM meta_creative_snapshots WHERE creative_id = ANY($1)`, [ids]);
  const missing = ids.filter(id => !have.some(h => h.creative_id === id));
  if (!missing.length) return;
  let tok: string | null = null;
  const getToken = async () => (tok ??= encodeURIComponent(await tokenFor(accountId)));
  const token = await getToken();
  const snaps = new Map<string, CreativeSnapshot>();
  for (let i = 0; i < missing.length; i += 50) {
    const batch = missing.slice(i, i + 50);
    const j = await getJson<Record<string, unknown>>(`${GRAPH}/?ids=${batch.join(',')}&fields=${CREATIVE_FIELDS}&access_token=${token}`).catch(() => null);
    if (j && !j.error) {
      for (const id of batch) snaps.set(id, normalizeCreative(j[id]));
      continue;
    }
    // One deleted id fails the whole batch: fall back to one at a time. Only a
    // definite refusal is stored as "gone"; network / rate-limit errors are
    // skipped so the next view or nightly run tries again.
    for (const id of batch) {
      const one = await getJson<{ id?: string; error?: { code?: number } }>(`${GRAPH}/${id}?fields=${CREATIVE_FIELDS}&access_token=${token}`).catch(() => null);
      if (!one) continue;
      if (one.error && [1, 2, 4, 17, 32, 80004, 190].includes(Number(one.error.code))) continue;
      snaps.set(id, normalizeCreative(one.error ? null : one));
    }
  }
  if (!snaps.size) return;
  await query(
    `INSERT INTO meta_creative_snapshots (creative_id, account_id, ok, data)
     SELECT * FROM unnest($1::text[], $2::text[], $3::boolean[], $4::jsonb[])
     ON CONFLICT (creative_id) DO NOTHING`,
    [Array.from(snaps.keys()), Array.from(snaps.keys()).map(() => accountId), Array.from(snaps.values()).map(s => s.ok),
      Array.from(snaps.values()).map(s => JSON.stringify({ ...s, videoThumbs: undefined }))]);
  await ensureThumbs(accountId, getToken, uniq(Array.from(snaps.values()).flatMap(s => s.images)), uniq(Array.from(snaps.values()).flatMap(s => s.videos)),
    Object.assign({}, ...Array.from(snaps.values()).map(s => s.videoThumbs ?? {})));
}

/** Meta's image CDNs only: never fetch a stored URL that points anywhere else. */
function metaImageUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (/(^|\.)fbcdn\.net$/i.test(u.hostname) || /(^|\.)facebook\.com$/i.test(u.hostname) || /(^|\.)cdninstagram\.com$/i.test(u.hostname));
  } catch { return false; }
}

/** Download one image (Meta CDN only, ≤ 4 MB, image/* only). */
async function fetchImage(url: string): Promise<{ buf: Buffer; type: string } | null> {
  if (!metaImageUrl(url)) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    const res = await fetch(url, { signal: controller.signal, redirect: 'error' }).finally(() => clearTimeout(timer));
    const type = (res.headers.get('content-type') || '').split(';')[0].trim();
    if (!res.ok || !/^image\/(jpeg|png|gif|webp)$/i.test(type)) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length && buf.length <= 4_000_000 ? { buf, type } : null;
  } catch { return null; }
}

async function saveThumb(accountId: string, key: string, img: { buf: Buffer; type: string }): Promise<void> {
  // A bigger copy replaces a smaller one (early copies were 128 px).
  await query(
    `INSERT INTO meta_activity_asset_thumbs (account_id, asset_key, bytes, content_type) VALUES ($1, $2, $3, $4)
     ON CONFLICT (account_id, asset_key) DO UPDATE SET bytes = EXCLUDED.bytes, content_type = EXCLUDED.content_type, fetched_at = now()
       WHERE length(EXCLUDED.bytes) > length(meta_activity_asset_thumbs.bytes)`,
    [accountId, key, img.buf, img.type]);
}

/** Images under this size were saved as 128 px previews: fetch the full image instead. */
const SMALL_IMAGE_BYTES = 12_000;

async function ensureThumbs(accountId: string, getToken: () => Promise<string>, hashes: string[], videoIds: string[], videoThumbs: Record<string, string>): Promise<void> {
  const keys = [...hashes.map(h => `image:${h}`), ...videoIds.map(v => `video:${v}`)];
  if (!keys.length) return;
  const have = new Set((await query<{ asset_key: string }>(
    `SELECT asset_key FROM meta_activity_asset_thumbs WHERE account_id = $1 AND asset_key = ANY($2)
        AND (asset_key LIKE 'video:%' OR length(bytes) >= ${SMALL_IMAGE_BYTES})`, [accountId, keys])).map(r => r.asset_key));
  const needH = hashes.filter(h => !have.has(`image:${h}`));
  const needVAll = videoIds.filter(v => !have.has(`video:${v}`));
  if (!needH.length && !needVAll.length) return;
  const urls = new Map<string, string>();
  // Videos: the creative's own thumbnail first (works for Page / other-account
  // videos, which refuse a direct lookup with code 10), then the video's picture.
  for (const v of needVAll) if (videoThumbs[v]) urls.set(`video:${v}`, videoThumbs[v]);
  const needV = needVAll.filter(v => !videoThumbs[v]);
  const token = needH.length || needV.length ? await getToken() : '';
  for (let i = 0; i < needH.length; i += 50) {
    const j = await getJson<{ data?: { hash: string; url_128?: string; url?: string }[] }>(
      `${GRAPH}/act_${accountId}/adimages?hashes=${encodeURIComponent(JSON.stringify(needH.slice(i, i + 50)))}&fields=hash,url_128,url&access_token=${token}`).catch(() => null);
    for (const im of j?.data ?? []) if (im.url || im.url_128) urls.set(`image:${im.hash}`, (im.url || im.url_128)!);
  }
  for (let i = 0; i < needV.length; i += 50) {
    const batch = needV.slice(i, i + 50);
    let j = await getJson<Record<string, { picture?: string }>>(`${GRAPH}/?ids=${batch.join(',')}&fields=picture&access_token=${token}`).catch(() => null);
    if (!j || (j as { error?: unknown }).error) {
      j = {};
      for (const id of batch) {
        const one = await getJson<{ picture?: string }>(`${GRAPH}/${id}?fields=picture&access_token=${token}`).catch(() => null);
        if (one?.picture) j[id] = one;
      }
    }
    for (const id of batch) { const pic = j[id]?.picture; if (pic) urls.set(`video:${id}`, pic); }
  }
  for (const [key, url] of Array.from(urls.entries())) {
    const img = await fetchImage(url);
    if (img) await saveThumb(accountId, key, img).catch(() => {});
  }
}

/** Library uploads / edits (add_images, edit_images): keep a copy of each image, keyed by the event. */
export async function storeLibraryImages(accountId: string, items: { eventKey: string; url: string }[], deadline = Date.now() + 60_000): Promise<number> {
  if (!items.length) return 0;
  const keys = items.map(i => `event:${i.eventKey}`);
  const have = new Set((await query<{ asset_key: string }>(
    `SELECT asset_key FROM meta_activity_asset_thumbs WHERE account_id = $1 AND asset_key = ANY($2)`, [accountId, keys])).map(r => r.asset_key));
  let saved = 0;
  for (const it of items.slice(0, 200)) {
    if (Date.now() > deadline) break;
    if (have.has(`event:${it.eventKey}`)) continue;
    const img = await fetchImage(it.url);
    if (img) { await saveThumb(accountId, `event:${it.eventKey}`, img).catch(() => {}); saved++; }
  }
  return saved;
}

/** On first view of a library event with no saved copy: try its link once more (works for a few days after the change). */
export async function libraryImageFallback(accountId: string, eventKey: string): Promise<boolean> {
  const [ev] = await query<{ u: string | null }>(
    `SELECT extra_data->>'image_url' AS u FROM meta_activity_events WHERE account_id = $1 AND event_key = $2 AND event_type IN ('add_images', 'edit_images')`, [accountId, eventKey]);
  if (!ev?.u) return false;
  return (await storeLibraryImages(accountId, [{ eventKey, url: ev.u }])) > 0;
}

function textDiff(field: string, before: string[], after: string[]): TextDiff {
  const changed = before.length !== after.length || before.some((b, i) => b !== after[i]);
  return { field, before, after, changed };
}

/** Diff for one update_ad_creative event; fetches anything not yet stored. */
export async function creativeDiff(accountId: string, extraRaw: string | null): Promise<CreativeDiff | null> {
  const { oldId, newId } = creativeIdsFromExtra(extraRaw);
  if (!oldId && !newId) return null;
  await ensureSnapshots(accountId, [oldId, newId].filter((x): x is string => !!x));
  const rows = await query<{ creative_id: string; data: CreativeSnapshot }>(
    `SELECT creative_id, data FROM meta_creative_snapshots WHERE creative_id = ANY($1)`, [[oldId, newId].filter(Boolean)]);
  // A requested id with no stored row = Meta didn't answer (network / rate limit): retry later.
  if ((oldId && !rows.some(r => r.creative_id === oldId)) || (newId && !rows.some(r => r.creative_id === newId))) {
    throw new Error('Meta did not return the creatives (try again in a minute)');
  }
  const empty: CreativeSnapshot ={ ok: false, name: '', images: [], videos: [], bodies: [], titles: [], descriptions: [], links: [] };
  const before = rows.find(r => r.creative_id === oldId)?.data ?? empty;
  const after = rows.find(r => r.creative_id === newId)?.data ?? empty;
  // Thumbnails missing or saved small earlier (videos without one are looked up again too).
  let tok: string | null = null;
  await ensureThumbs(accountId, async () => (tok ??= encodeURIComponent(await tokenFor(accountId))),
    uniq([...before.images, ...after.images]), uniq([...before.videos, ...after.videos]), {}).catch(() => {});
  const keysOf = (s: CreativeSnapshot) => [...s.images.map(h => `image:${h}`), ...s.videos.map(v => `video:${v}`)];
  const bKeys = keysOf(before), aKeys = keysOf(after);
  const thumbs = new Set((await query<{ asset_key: string }>(
    `SELECT asset_key FROM meta_activity_asset_thumbs WHERE account_id = $1 AND asset_key = ANY($2)`, [accountId, uniq([...bKeys, ...aKeys])])).map(r => r.asset_key));
  const ref = (key: string): AssetRef => {
    const [kind, id] = key.split(':') as ['image' | 'video', string];
    return { key, kind, id, hasThumb: thumbs.has(key) };
  };
  // A side Meta couldn't return has no assets: don't call everything "removed"/"added".
  const bothOk = before.ok && after.ok;
  return {
    oldId, newId, oldOk: before.ok, newOk: after.ok,
    removed: bothOk ? bKeys.filter(k => !aKeys.includes(k)).map(ref) : [],
    added: bothOk ? aKeys.filter(k => !bKeys.includes(k)).map(ref) : after.ok && !before.ok ? aKeys.map(ref) : [],
    kept: bothOk ? aKeys.filter(k => bKeys.includes(k)).map(ref) : [],
    text: bothOk ? [
      textDiff('Primary text', before.bodies, after.bodies),
      textDiff('Headline', before.titles, after.titles),
      textDiff('Description', before.descriptions, after.descriptions),
      textDiff('Link', before.links, after.links),
    ] : [],
  };
}

/** Nightly: snapshot the creatives behind recent "Ad updated" changes, so the log opens instantly. */
export async function prefetchCreativeSnapshots(accountId: string): Promise<{ events: number; creatives: number }> {
  const rows = await query<{ x: string }>(
    `SELECT e.extra_data::text AS x FROM meta_activity_events e
      WHERE e.account_id = $1 AND e.event_type = 'update_ad_creative' AND e.event_time > now() - interval '14 days'
      ORDER BY e.event_time DESC LIMIT ${PREFETCH_LIMIT}`, [accountId]);
  const ids = uniq(rows.flatMap(r => { const c = creativeIdsFromExtra(r.x); return [c.oldId, c.newId]; }));
  if (!ids.length) return { events: rows.length, creatives: 0 };
  const have = new Set((await query<{ creative_id: string }>(`SELECT creative_id FROM meta_creative_snapshots WHERE creative_id = ANY($1)`, [ids])).map(r => r.creative_id));
  const todo = ids.filter(id => !have.has(id));
  if (todo.length) await ensureSnapshots(accountId, todo);
  return { events: rows.length, creatives: todo.length };
}
