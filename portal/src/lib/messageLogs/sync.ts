// Messaging logs: copies each active club's messages from GHL. Only reads GHL.
// The first run takes the last 30 days; after that each run re-reads the last
// day, because a text's status and a call's length arrive after the message.
import { pool, query } from '@/lib/db';
import { decrypt } from '@/lib/crypto';
import { getTechTargets, read, type TechTarget } from '@/lib/techLogs/sync';
import { normalize, type Msg } from './normalize';

const PARALLEL = 4;
const RUN_STALE_MINUTES = 60;
const FIRST_DAYS = 30;
const OVERLAP_HOURS = 24;
export const KEEP_DAYS = 90;
const PREVIEW = 300;
const PAGE = 1000;
const MAX_PAGES = 200;
const NEW_CONTACTS_MAX = 60;

export interface MsgResult { club: string; locationId: string; read: number; error: string }

export async function saveMessages(locationId: string, rows: Msg[]): Promise<void> {
  if (!rows.length) return;
  const unique = Array.from(new Map(rows.map(r => [r.id, r])).values());
  // Automatic and bulk texts are the same words for everyone: their text isn't kept.
  const data = unique.map(r => ({ ...r, text: r.kind === 'auto' || r.kind === 'bulk' ? '' : Array.from(r.text.replace(/\u0000/g, '')).slice(0, PREVIEW).join('') }));
  await pool.query(
    `INSERT INTO ghl_messages (message_id, location_id, contact_id, conversation_id, at, channel, kind, user_id, app, status, error, seconds, peer, preview, closing)
     SELECT x.id, $1, x."contactId", x."conversationId", x.at, x.channel, x.kind, x."userId", x.app, x.status, x.error, x.seconds, x.peer, x.text, x.closing
       FROM jsonb_to_recordset($2::jsonb) AS x(id text, "contactId" text, "conversationId" text, at timestamptz, channel text, kind text, "userId" text, app text, status text, error text, seconds int, peer text, text text, closing boolean)
     ON CONFLICT (message_id) DO UPDATE SET status = EXCLUDED.status, error = EXCLUDED.error, seconds = EXCLUDED.seconds, user_id = EXCLUDED.user_id, kind = EXCLUDED.kind
     WHERE (ghl_messages.status, ghl_messages.error, ghl_messages.seconds, ghl_messages.user_id, ghl_messages.kind) IS DISTINCT FROM (EXCLUDED.status, EXCLUDED.error, EXCLUDED.seconds, EXCLUDED.user_id, EXCLUDED.kind)`,
    [locationId, JSON.stringify(data)]);
}

/**
 * Contacts are copied once a night (ghlCache.ts), so someone who wrote today would
 * show as a bare phone number. Their name and tags are read here until that copy has them.
 */
async function readNewContacts(locationId: string, token: string): Promise<void> {
  await query(`DELETE FROM ghl_message_contacts x WHERE x.location_id = $1 AND EXISTS (SELECT 1 FROM ghl_contacts c WHERE c.location_id = x.location_id AND c.contact_id = x.contact_id)`, [locationId]);
  // Read again after an hour: a workflow can add the lead tag a little later.
  const ids = (await query<{ id: string }>(
    `SELECT m.contact_id AS id FROM ghl_messages m WHERE m.location_id = $1 AND m.at > NOW() - INTERVAL '3 days'
        AND NOT EXISTS (SELECT 1 FROM ghl_contacts c WHERE c.location_id = $1 AND c.contact_id = m.contact_id)
        AND NOT EXISTS (SELECT 1 FROM ghl_message_contacts x WHERE x.location_id = $1 AND x.contact_id = m.contact_id AND x.checked_at > NOW() - INTERVAL '1 hour')
      GROUP BY 1 ORDER BY MAX(m.at) DESC LIMIT ${NEW_CONTACTS_MAX}`, [locationId])).map(r => r.id);
  const s = (v: unknown) => (typeof v === 'string' ? v : ''), campaign = (v: unknown) => { const a = v as { campaign?: unknown; campaignId?: unknown } | null; return a && (a.campaign || a.campaignId) ? JSON.stringify({ campaign: s(a.campaign), campaignId: s(a.campaignId) }) : null; };
  for (let i = 0; i < ids.length; i += 4) await Promise.all(ids.slice(i, i + 4).map(async id => {
    // Deleted in GHL since: saved without a name, so it isn't asked for on every run.
    const c = ((await read(`/contacts/${encodeURIComponent(id)}`, token).catch(() => ({}))) as { contact?: Record<string, unknown> }).contact ?? {};
    await query(
      `INSERT INTO ghl_message_contacts (location_id, contact_id, first_name, last_name, email, tags, date_added, attribution, last_attribution) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb)
       ON CONFLICT (location_id, contact_id) DO UPDATE SET first_name = EXCLUDED.first_name, last_name = EXCLUDED.last_name, email = EXCLUDED.email, tags = EXCLUDED.tags, date_added = EXCLUDED.date_added, attribution = EXCLUDED.attribution, last_attribution = EXCLUDED.last_attribution, checked_at = NOW()`,
      [locationId, id, s(c.firstName), s(c.lastName), s(c.email), Array.isArray(c.tags) ? c.tags.filter(t => typeof t === 'string') : [], s(c.dateAdded) || null, campaign(c.attributionSource), campaign(c.lastAttributionSource)]);
  }));
}

export async function syncLocation(t: TechTarget, tokenOverride?: string): Promise<MsgResult> {
  const r: MsgResult = { club: t.club, locationId: t.locationId, read: 0, error: '' };
  const started = new Date();
  const [state] = await query<{ since: Date | null; synced_through: Date | null }>(`SELECT since, synced_through FROM ghl_message_state WHERE location_id = $1`, [t.locationId]);
  const from = state?.synced_through ? new Date(state.synced_through.getTime() - OVERLAP_HOURS * 3_600_000) : new Date(started.getTime() - FIRST_DAYS * 86_400_000);
  try {
    let token = tokenOverride ?? '';
    if (!token) try { token = decrypt(t.tokenEnc).trim(); } catch { throw new Error('the saved token can’t be read'); }
    const loc = encodeURIComponent(t.locationId);
    // A recycled GHL account can belong to another business now (see techLogs/sync.ts).
    const place = (await read(`/locations/${loc}`, token)).location as { name?: string } | undefined;
    if (/^available to use\b/i.test(String(place?.name ?? '').trim())) throw new Error('this GHL account was emptied and recycled; connect the right one');
    // Emails are left out of the default list and need their own read.
    for (const channel of ['', '&channel=Email']) {
      let cursor = '';
      for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) throw new Error('too many messages to read in one go');
        const j = await read(`/conversations/messages/export?locationId=${loc}&limit=${PAGE}&startDate=${from.toISOString()}${channel}${cursor && `&cursor=${encodeURIComponent(cursor)}`}`, token, '2021-04-15');
        if (!Array.isArray(j.messages)) throw new Error('GHL’s reply had no messages list');
        const rows = (j.messages as Record<string, unknown>[]).map(normalize).filter((m): m is Msg => !!m);
        await saveMessages(t.locationId, rows);
        r.read += rows.length;
        const next = typeof j.nextCursor === 'string' ? j.nextCursor : '';
        if (!next || next === cursor || !j.messages.length) break;
        cursor = next;
      }
    }
    // Names are a nicety: failing to read them never fails the copy.
    await readNewContacts(t.locationId, token).catch(err => console.error('[MESSAGE-LOGS] new contacts', t.club, err instanceof Error ? err.message : err));
  } catch (err) { r.error = (err instanceof Error ? err.message : String(err)).slice(0, 200); }
  // A failed read keeps the old mark, so the next run starts from the same place.
  await query(
    `INSERT INTO ghl_message_state (location_id, client_id, club, since, synced_through, checked_at, error) VALUES ($1, $2::uuid, $3, $4, $5, NOW(), $6)
     ON CONFLICT (location_id) DO UPDATE SET client_id = EXCLUDED.client_id, club = EXCLUDED.club, since = COALESCE(ghl_message_state.since, EXCLUDED.since),
       synced_through = COALESCE(EXCLUDED.synced_through, ghl_message_state.synced_through), checked_at = NOW(), error = EXCLUDED.error`,
    [t.locationId, t.clientId, t.club, r.error ? null : from, r.error ? null : started, r.error]);
  return r;
}

/** Copies every club's new messages. Returns null when another run is going. */
export async function runMessageLogs(): Promise<MsgResult[] | null> {
  const lock = await query(
    `INSERT INTO ghl_message_run (id, started_at, running) VALUES (1, NOW(), true)
     ON CONFLICT (id) DO UPDATE SET started_at = NOW(), running = true WHERE NOT ghl_message_run.running OR ghl_message_run.started_at < NOW() - make_interval(mins => $1)
     RETURNING id`, [RUN_STALE_MINUTES]);
  if (!lock.length) return null;
  const out: MsgResult[] = [];
  let ok = false;
  try {
    const queue = await getTechTargets();
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      for (let t = queue.shift(); t; t = queue.shift()) {
        const club = t.club, locationId = t.locationId;
        out.push(await syncLocation(t).catch((err): MsgResult => ({ club, locationId, read: 0, error: err instanceof Error ? err.message : String(err) })));
      }
    }));
    await query(`DELETE FROM ghl_messages WHERE at < NOW() - make_interval(days => $1)`, [KEEP_DAYS]);
    ok = true;
  } finally {
    await query(`UPDATE ghl_message_run SET running = false, finished_at = CASE WHEN $1 THEN NOW() ELSE finished_at END WHERE id = 1`, [ok]).catch(() => {});
  }
  return out;
}
