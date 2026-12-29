// Tech logs: compares each active club's GHL settings with the last check and
// saves what changed. Only reads GHL. Runs every few hours (scheduler.ts).
//
// The first check of an area only takes the snapshot: nothing is logged as
// "added". Workflows and funnels edited shortly before that are listed once as
// "last edited", so the history doesn't start empty.
import { pool, query } from '@/lib/db';
import { decrypt } from '@/lib/crypto';
import { compare, EDITS_DATED, list, NORMALIZE, type Held, type Item } from './normalize';
import type { Action, Change, Kind } from './shared';
import { refreshAlerts } from './alerts';

const GHL = 'https://services.leadconnectorhq.com';
const PARALLEL = 3;
const RUN_STALE_MINUTES = 45;
const LAST_EDIT_DAYS = 60;
// An item must be absent from two checks in a row before it is logged as
// removed: GHL sometimes returns a short list.
const MISSES_TO_REMOVE = 2;

export interface TechTarget { clientId: string; club: string; locationId: string; tokenEnc: string }
export interface TechResult { club: string; locationId: string; events: number; errors: Record<string, string> }

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
type Json = Record<string, unknown>;

export async function read(path: string, token: string, version = '2021-07-28'): Promise<Json> {
  for (let attempt = 1; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${GHL}${path}`, { headers: { Authorization: `Bearer ${token}`, Version: version, Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(30_000) });
    } catch (err) {
      if (attempt < 3) { await sleep(2000 * attempt); continue; }
      throw new Error(`no answer from GHL (${err instanceof Error ? err.name : 'network'})`);
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 4) { await sleep(4000 * attempt); continue; }
    const json = (await res.json().catch(() => null)) as Json | null;
    if (res.ok && !json) { // the reply was cut short
      if (attempt < 4) { await sleep(2000 * attempt); continue; }
      throw new Error('GHL’s reply was cut short');
    }
    if (!res.ok || !json) throw new Error(res.status === 401 || res.status === 403 ? `the token isn’t allowed to read this (${res.status})` : `GHL answered ${res.status}`);
    return json;
  }
}

/** Every page of a skip/limit list. */
async function paged(path: string, key: string, token: string, step: number, param: string): Promise<Json[]> {
  const out: Json[] = [];
  for (let page = 0; page < 40; page++) {
    const j = await read(`${path}&limit=${step}&${param}=${page * step}`, token);
    const rows = expect(j, key);
    out.push(...rows);
    if (rows.length < step) return out;
  }
  return out;
}
/** A reply without its list is a failed read, never "everything was deleted". */
function expect(j: Json | undefined, key: string): Json[] {
  if (!j || !Array.isArray(j[key])) throw new Error('GHL’s reply had no list');
  return list(j[key]);
}

/** Forms and surveys: the list has only names; the details add the fields, the last editor and every saved version. */
async function withDetails(kind: 'form' | 'survey', loc: string, token: string): Promise<Json[]> {
  const rows = await paged(`/${kind}s/?locationId=${loc}`, `${kind}s`, token, 50, 'skip');
  const out: Json[] = [];
  for (let i = 0; i < rows.length; i += 4) {
    out.push(...await Promise.all(rows.slice(i, i + 4).map(async r => {
      // GHL can list one it won't open ("Survey does not exist"): keep its name.
      const d = await read(`/${kind}s/${encodeURIComponent(String(r.id))}?locationId=${loc}`, token).then(j => j[kind] as Json | undefined, () => undefined);
      return d && typeof d === 'object' ? { ...d, id: r.id, name: r.name } : r;
    })));
  }
  return out;
}

const READERS: [Kind, (loc: string, token: string) => Promise<Json[]>][] = [
  ['user', async (l, t) => expect(await read(`/users/?locationId=${l}`, t), 'users')],
  ['connection', async (l, t) => expect((await read(`/social-media-posting/${l}/accounts`, t)).results as Json, 'accounts')],
  ['workflow', async (l, t) => expect(await read(`/workflows/?locationId=${l}`, t), 'workflows')],
  ['calendar', async (l, t) => expect(await read(`/calendars/?locationId=${l}`, t, '2021-04-15'), 'calendars')],
  ['funnel', (l, t) => paged(`/funnels/funnel/list?locationId=${l}`, 'funnels', t, 50, 'offset')],
  ['pipeline', async (l, t) => expect(await read(`/opportunities/pipelines?locationId=${l}`, t), 'pipelines')],
  ['form', (l, t) => withDetails('form', l, t)],
  ['survey', (l, t) => withDetails('survey', l, t)],
  ['custom_field', async (l, t) => expect(await read(`/locations/${l}/customFields`, t), 'customFields')],
  ['custom_value', async (l, t) => expect(await read(`/locations/${l}/customValues`, t), 'customValues')],
  ['tag', async (l, t) => expect(await read(`/locations/${l}/tags`, t), 'tags')],
];

interface NewEvent { item_id: string; item_name: string; action: Action; changes: Change[]; at: string; exact: boolean; after_check: string | null; by_id: string; by_name: string; saves: number | null; note: string }
interface HeldRow extends Held { misses: number; missing: boolean }

/** A version and the item's own date are stamped a moment apart. */
const sameSave = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && Math.abs(Date.parse(a) - Date.parse(b)) < 5_000;

/** Compares one area and saves the snapshot and its events in one transaction. */
export async function saveKind(t: Pick<TechTarget, 'locationId' | 'clientId' | 'club'>, kind: Kind, items: Item[], firstTime: boolean, lastCheck: string | null, userNames: Map<string, string>): Promise<number> {
  const now = new Date().toISOString();
  const rows = await query<{ item_id: string; name: string; data: Held['data']; source_updated_at: Date | null; misses: number; missing_at: Date | null }>(
    `SELECT item_id, name, data, source_updated_at, misses, missing_at FROM ghl_config_items WHERE location_id = $1 AND kind = $2`, [t.locationId, kind]);
  const held = new Map<string, HeldRow>(rows.map(r => [r.item_id, { id: r.item_id, name: r.name, data: r.data, updatedAt: r.source_updated_at?.toISOString() ?? null, misses: r.misses, missing: !!r.missing_at }]));
  const byId = new Map(items.filter(i => i.id).map(i => [i.id, i]));
  const named = (v: string) => (v.startsWith('uid:') ? userNames.get(v.slice(4)) ?? 'a GHL user we can’t name' : v);
  const events: NewEvent[] = [];
  // GHL's time is only believed when it falls inside this gap; older or later means "sometime since the last check".
  const push = (i: { id: string; name: string }, action: Action, o: { changes?: Change[]; changedAt?: string | null; saves?: number | null; by?: string; note?: string } = {}) => {
    const c = o.changedAt && Date.parse(o.changedAt) <= Date.parse(now) + 60_000 && (action === 'last_edit' || !lastCheck || Date.parse(o.changedAt) >= Date.parse(lastCheck) - 3_600_000) ? o.changedAt : null;
    events.push({
      item_id: i.id, item_name: i.name, action, at: c ?? now, exact: !!c, after_check: c ? null : lastCheck, by_id: o.by?.slice(4) ?? '', by_name: userNames.get(o.by?.slice(4) ?? '') ?? '', saves: o.saves ?? null, note: o.note ?? '',
      changes: (o.changes ?? []).map(x => ({ ...x, ...(x.added && { added: x.added.map(named) }), ...(x.removed && { removed: x.removed.map(named) }) })),
    });
  };

  for (const i of Array.from(byId.values())) {
    const was = held.get(i.id);
    if (firstTime) {
      const versions = i.history ?? [];
      for (const v of versions) if (Date.now() - Date.parse(v.at) < LAST_EDIT_DAYS * 86_400_000) push(i, 'last_edit', { changedAt: v.at, by: `uid:${v.byId}` });
      const when = kind === 'connection' ? i.createdAt : EDITS_DATED.includes(kind) ? i.updatedAt : null;
      if (when && !sameSave(versions[0]?.at, when) && Date.now() - Date.parse(when) < LAST_EDIT_DAYS * 86_400_000) push(i, 'last_edit', { changedAt: when, by: i.by });
    } else if (!was || was.missing) push(i, 'added', { changedAt: i.createdAt, by: i.by, note: was ? 'It had been removed before' : '' });
    else {
      const d = compare(kind, was, i);
      // Saved more than once since the last check: each earlier save is its own entry, with who made it.
      for (const v of i.history ?? []) if (was.updatedAt && v.at > was.updatedAt && !sameSave(v.at, was.updatedAt) && !sameSave(v.at, i.updatedAt)) push(i, 'edited', { changedAt: v.at, by: `uid:${v.byId}` });
      if (d) push(i, d.action, d);
    }
  }
  const missed: string[] = [], gone: string[] = [];
  for (const h of Array.from(held.values())) {
    if (byId.has(h.id) || h.missing) continue;
    if (h.misses + 1 >= MISSES_TO_REMOVE) { gone.push(h.id); push(h, 'removed'); } else missed.push(h.id);
  }

  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (byId.size) await c.query(
      `INSERT INTO ghl_config_items (location_id, kind, item_id, name, data, source_updated_at)
       SELECT $1, $2, x.id, x.name, x.data, x."updatedAt" FROM jsonb_to_recordset($3::jsonb) AS x(id text, name text, data jsonb, "updatedAt" timestamptz)
       ON CONFLICT (location_id, kind, item_id) DO UPDATE SET name = EXCLUDED.name, data = ghl_config_items.data || EXCLUDED.data, source_updated_at = COALESCE(EXCLUDED.source_updated_at, ghl_config_items.source_updated_at), last_seen_at = NOW(), misses = 0, missing_at = NULL`,
      [t.locationId, kind, JSON.stringify(Array.from(byId.values()))]);
    if (missed.length) await c.query(`UPDATE ghl_config_items SET misses = misses + 1 WHERE location_id = $1 AND kind = $2 AND item_id = ANY($3)`, [t.locationId, kind, missed]);
    if (gone.length) await c.query(`UPDATE ghl_config_items SET misses = misses + 1, missing_at = NOW() WHERE location_id = $1 AND kind = $2 AND item_id = ANY($3)`, [t.locationId, kind, gone]);
    if (events.length) await c.query(
      `INSERT INTO ghl_config_events (location_id, client_id, club, kind, item_id, item_name, action, changes, at, exact, after_check, by_id, by_name, saves, note)
       SELECT $1, $2::uuid, $3, $4, x.item_id, x.item_name, x.action, x.changes, x.at, x.exact, x.after_check, x.by_id, x.by_name, x.saves, x.note
         FROM jsonb_to_recordset($5::jsonb) AS x(item_id text, item_name text, action text, changes jsonb, at timestamptz, exact boolean, after_check timestamptz, by_id text, by_name text, saves int, note text)`,
      [t.locationId, t.clientId, t.club, kind, JSON.stringify(events)]);
    await c.query(
      `INSERT INTO ghl_config_state (location_id, client_id, club, kinds) VALUES ($1, $2::uuid, $3, jsonb_build_object($4::text, $5::text))
       ON CONFLICT (location_id) DO UPDATE SET client_id = EXCLUDED.client_id, club = EXCLUDED.club, kinds = ghl_config_state.kinds || EXCLUDED.kinds`,
      [t.locationId, t.clientId, t.club, kind, now]);
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { c.release(); }
  return events.length;
}

/** GHL user ids are the same in every sub-account, so a name learned at one club names that person everywhere. */
export async function savePeople(people: Map<string, string>): Promise<void> {
  // Sorted: clubs are checked side by side and must lock shared people in the same order.
  const rows = Array.from(people.entries()).filter(([id, name]) => id && name).map(([id, name]) => ({ id, name })).sort((a, b) => a.id.localeCompare(b.id));
  if (rows.length) await query(
    `INSERT INTO ghl_config_people (id, name) SELECT id, name FROM jsonb_to_recordset($1::jsonb) AS x(id text, name text) ORDER BY id
     ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, seen_at = NOW() WHERE ghl_config_people.name <> EXCLUDED.name OR ghl_config_people.seen_at < NOW() - INTERVAL '1 day'`, [JSON.stringify(rows)]);
}
/** Fills in people we only had an id for when the change was saved. */
export async function namePeople(): Promise<void> {
  await query(`UPDATE ghl_config_events e SET by_name = p.name FROM ghl_config_people p WHERE e.by_name = '' AND e.by_id <> '' AND p.id = e.by_id`);
}

export async function getTechTargets(only?: string[]): Promise<TechTarget[]> {
  const rows = await query<{ id: string; name: string; loc: string; ghl_token_enc: string }>(
    `SELECT DISTINCT ON (btrim(ghl_location_id)) id, name, btrim(ghl_location_id) AS loc, ghl_token_enc FROM clients
      WHERE active AND NOT is_rollup AND COALESCE(ghl_token_enc, '') <> '' AND btrim(COALESCE(ghl_location_id, '')) <> ''
      ORDER BY btrim(ghl_location_id), name`);
  return rows.filter(r => !only?.length || only.includes(r.loc)).map(r => ({ clientId: r.id, club: r.name, locationId: r.loc, tokenEnc: r.ghl_token_enc }));
}

export async function checkLocation(t: TechTarget, tokenOverride?: string): Promise<TechResult> {
  const r: TechResult = { club: t.club, locationId: t.locationId, events: 0, errors: {} };
  let token = tokenOverride ?? '';
  if (!token) try { token = decrypt(t.tokenEnc).trim(); } catch { r.errors.token = 'the saved token can’t be read'; }
  const loc = encodeURIComponent(t.locationId);
  const [state] = await query<{ kinds: Record<string, string> }>(`SELECT kinds FROM ghl_config_state WHERE location_id = $1`, [t.locationId]);
  const kinds = state?.kinds ?? {};
  const users = new Map((await query<{ id: string; name: string }>(`SELECT id, name FROM ghl_config_people`)).map(u => [u.id, u.name]));
  const step = async (kind: Kind, rows: () => Promise<Json[]>) => {
    try {
      const items = (await rows()).map(NORMALIZE[kind]).filter((i): i is Item => !!i);
      const seen = new Map(kind === 'user' ? items.map(u => [u.id, u.name] as const) : items.flatMap(i => (i.history ?? []).filter(v => v.byId && v.byName).map(v => [v.byId, v.byName] as const)));
      if (seen.size) {
        seen.forEach((name, id) => users.set(id, name));
        await savePeople(seen);
      }
      r.events += await saveKind(t, kind, items, !kinds[kind], kinds[kind] ?? null, users);
    } catch (err) { r.errors[kind] = (err instanceof Error ? err.message : String(err)).slice(0, 200); }
  };
  if (token) {
    let place: Json | null = null;
    try { place = (await read(`/locations/${loc}`, token)).location as Json; } catch (err) { r.errors.location = err instanceof Error ? err.message : 'failed'; }
    // GHL renames an emptied sub-account "available to use NN" and may hand it
    // to another business (see ghlCache.ts): don't log that business's changes.
    if (/^available to use\b/i.test(String(place?.name ?? '').trim())) r.errors.location = 'this GHL account was emptied and recycled; connect the right one';
    else {
      if (place) await step('location', async () => [place as Json]);
      for (const [kind, reader] of READERS) await step(kind, () => reader(loc, token));
    }
  }
  await query(
    `INSERT INTO ghl_config_state (location_id, client_id, club, errors, checked_at) VALUES ($1, $2::uuid, $3, $4::jsonb, NOW())
     ON CONFLICT (location_id) DO UPDATE SET client_id = EXCLUDED.client_id, club = EXCLUDED.club, errors = EXCLUDED.errors, checked_at = NOW()`,
    [t.locationId, t.clientId, t.club, JSON.stringify(r.errors)]);
  return r;
}

/** Checks every club. Returns null when another check is already running. */
export async function runTechLogs(opts: { only?: string[]; log?: (r: TechResult) => void } = {}): Promise<TechResult[] | null> {
  const lock = await query(
    `INSERT INTO ghl_config_run (id, started_at, running) VALUES (1, NOW(), true)
     ON CONFLICT (id) DO UPDATE SET started_at = NOW(), running = true WHERE NOT ghl_config_run.running OR ghl_config_run.started_at < NOW() - make_interval(mins => $1)
     RETURNING id`, [RUN_STALE_MINUTES]);
  if (!lock.length) return null;
  const out: TechResult[] = [];
  let ok = false;
  try {
    const queue = await getTechTargets(opts.only);
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      for (let t = queue.shift(); t; t = queue.shift()) {
        const r = await checkLocation(t).catch((err): TechResult => ({ club: t!.club, locationId: t!.locationId, events: 0, errors: { check: err instanceof Error ? err.message : String(err) } }));
        out.push(r); opts.log?.(r);
      }
    }));
    await namePeople();
    await refreshAlerts();
    ok = true;
  } finally {
    await query(`UPDATE ghl_config_run SET running = false, finished_at = CASE WHEN $1 THEN NOW() ELSE finished_at END WHERE id = 1`, [ok]).catch(() => {});
  }
  return out;
}
