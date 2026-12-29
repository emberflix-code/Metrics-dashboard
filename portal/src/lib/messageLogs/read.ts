import { query } from '@/lib/db';
import { decrypt } from '@/lib/crypto';
import { classifyLead, leadRule } from '@/lib/bookingCalendarScore';
import { read as ghlRead } from '@/lib/techLogs/sync';
import { answeredCall, normalize, type Msg } from './normalize';
import { firstContact, median, replies, type Ev } from './measure';
import { KEEP_DAYS } from './sync';
import { CHANNELS, KINDS, type Channel, type ClubScore, type MsgGroup, type MsgKind, type MsgRow, type MsgScores, type MsgStatus, type MsgSummary, type PersonCount, type PersonScore, type Thread, type WaitingRow } from './shared';

export interface MsgFilter { club: string; since: string; until: string; who: string; q: string; channels: string[]; kinds: string[] }
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ROWS_MAX = 500;
const WAITING_DAYS = 14;
export const NO_NAME = 'Name not given by GHL';

interface Person { id: string; name: string; team: boolean }
/** Our own team: GHL logins on our email domain. Everyone else is the club's staff. */
async function loadPeople(): Promise<Map<string, Person>> {
  const rows = await query<Person>(
    `SELECT p.id, p.name, EXISTS (SELECT 1 FROM ghl_config_items i WHERE i.kind = 'user' AND i.item_id = p.id AND lower(i.data->>'Email') LIKE '%@gym-members-now.com') AS team FROM ghl_config_people p`);
  return new Map(rows.map(r => [r.id, r]));
}
const person = (people: Map<string, Person>, id: string): Person => people.get(id) ?? { id, name: NO_NAME, team: false };
const CONTACT = `COALESCE(NULLIF(btrim(c.first_name || ' ' || c.last_name), ''), NULLIF(c.email, ''), NULLIF(m.peer, ''), 'Unnamed contact')`;
/** The nightly contact copy, plus people newer than it (sync.ts, readNewContacts). */
const CONTACTS = `(SELECT location_id, contact_id, first_name, last_name, email, tags, date_added, attribution, last_attribution FROM ghl_contacts
  UNION ALL SELECT x.location_id, x.contact_id, x.first_name, x.last_name, x.email, x.tags, x.date_added, x.attribution, x.last_attribution FROM ghl_message_contacts x WHERE NOT EXISTS (SELECT 1 FROM ghl_contacts g WHERE g.location_id = x.location_id AND g.contact_id = x.contact_id))`;
const ACTIVE = `SELECT DISTINCT ON (btrim(ghl_location_id)) id, name, btrim(ghl_location_id) AS loc, COALESCE(ghl_leads_tag, '') AS tag FROM clients
  WHERE active AND NOT is_rollup AND btrim(COALESCE(ghl_location_id, '')) <> '' ORDER BY btrim(ghl_location_id), name`;

/** Dates are Eastern days, both ends included. */
function where(f: Pick<MsgFilter, 'club' | 'since' | 'until' | 'who' | 'q'>, people: Map<string, Person>, p: unknown[]): string {
  const w = [`m.location_id IN (SELECT loc FROM (${ACTIVE}) a)`];
  const add = (sql: string, v: unknown) => { p.push(v); w.push(sql.replace(/\?/g, `$${p.length}`)); };
  if (f.club) add('m.location_id = ?', f.club);
  if (DAY.test(f.since)) add(`m.at >= (?::date)::timestamp AT TIME ZONE 'America/New_York'`, f.since);
  if (DAY.test(f.until)) add(`m.at < (?::date + 1)::timestamp AT TIME ZONE 'America/New_York'`, f.until);
  const team = Array.from(people.values()).filter(x => x.team).map(x => x.id);
  if (f.who === 'team') add('m.user_id = ANY(?)', team);
  else if (f.who === 'club') add(`m.user_id <> '' AND NOT (m.user_id = ANY(?))`, team);
  else if (f.who) add('m.user_id = ?', f.who);
  if (f.q) {
    const like = `%${f.q.replace(/[\\%_]/g, '\\$&')}%`, digits = f.q.replace(/\D/g, '');
    add(`(m.preview ILIKE ? OR m.peer ILIKE ? OR EXISTS (SELECT 1 FROM ${CONTACTS} c WHERE c.location_id = m.location_id AND c.contact_id = m.contact_id AND (c.first_name || ' ' || c.last_name ILIKE ? OR c.email ILIKE ?))${digits.length >= 7 && /^[\d\s()+.-]+$/.test(f.q) ? ` OR m.peer LIKE '%${digits.slice(-10)}%'` : ''})`, like);
  }
  return w.join(' AND ');
}
const picked = <T extends string>(all: readonly T[], v: string[]): T[] => { const s = all.filter(x => v.includes(x)); return s.length ? s : [...all]; };

async function loadStatus(): Promise<MsgStatus> {
  const [run] = await query<{ running: boolean; finished_at: Date | null }>(`SELECT running AND started_at > NOW() - INTERVAL '60 minutes' AS running, finished_at FROM ghl_message_run WHERE id = 1`);
  const st = await query<{ club: string; error: string; since: Date | null }>(`SELECT s.club, s.error, s.since FROM ghl_message_state s JOIN (${ACTIVE}) a ON a.loc = s.location_id ORDER BY s.club`);
  const since = st.map(s => s.since?.getTime()).filter((x): x is number => !!x);
  return { running: !!run?.running, lastFinishedAt: run?.finished_at?.toISOString() ?? null, clubs: st.length, failed: st.filter(s => s.error).map(s => ({ club: s.club, error: s.error })), since: since.length ? new Date(Math.min(...since)).toISOString() : null, keepDays: KEEP_DAYS };
}

export async function loadSummary(f: MsgFilter): Promise<MsgSummary> {
  const people = await loadPeople(), p: unknown[] = [], cond = where(f, people, p);
  const [rows, clubs, status] = await Promise.all([
    query<{ day: string; loc: string; channel: Channel; kind: MsgKind; user_id: string; n: number; seconds: number; first: Date; last: Date }>(
      `SELECT to_char(m.at AT TIME ZONE 'America/New_York', 'YYYY-MM-DD') AS day, m.location_id AS loc, m.channel, m.kind, m.user_id, COUNT(*)::int AS n, COALESCE(SUM(m.seconds), 0)::int AS seconds, MIN(m.at) AS first, MAX(m.at) AS last
         FROM ghl_messages m WHERE ${cond} GROUP BY 1, 2, 3, 4, 5`, p),
    query<{ id: string; name: string; loc: string }>(ACTIVE), loadStatus()]);
  const kinds = new Set(picked(KINDS, f.kinds)), channels = new Set(picked(CHANNELS, f.channels));
  const clubOf = new Map(clubs.map(c => [c.loc, c]));
  const out: MsgSummary = { groups: [], people: [], kinds: {}, channels: {}, status, clubs: clubs.map(c => ({ id: c.loc, name: c.name })).sort((a, b) => a.name.localeCompare(b.name)), senders: [] };
  const groups = new Map<string, MsgGroup>(), counts = new Map<string, PersonCount & { at: Set<string> }>(), senders = new Map<string, Person>();
  for (const r of rows) {
    // Each chip counts what turning it on would show, given the other row of chips.
    if (channels.has(r.channel)) out.kinds[r.kind] = (out.kinds[r.kind] ?? 0) + r.n;
    if (kinds.has(r.kind)) out.channels[r.channel] = (out.channels[r.channel] ?? 0) + r.n;
    const who = r.user_id && r.kind === 'person' ? person(people, r.user_id) : null;
    if (who) senders.set(who.id, who);
    if (!channels.has(r.channel) || !kinds.has(r.kind)) continue;
    const key = `${r.day}|${r.loc}`, club = clubOf.get(r.loc), first = r.first.toISOString(), last = r.last.toISOString();
    let g = groups.get(key);
    if (!g) { g = { day: r.day, locationId: r.loc, clientId: club?.id ?? null, club: club?.name ?? '', total: 0, first, last, channels: {}, received: 0, seconds: 0, people: [] }; groups.set(key, g); }
    g.total += r.n; g.seconds += r.seconds;
    if (r.kind === 'received') g.received += r.n; else g.channels[r.channel] = (g.channels[r.channel] ?? 0) + r.n;
    if (first < g.first) g.first = first;
    if (last > g.last) g.last = last;
    if (!who) continue;
    if (!g.people.includes(who.name)) g.people.push(who.name);
    const c = counts.get(who.id) ?? { ...who, texts: 0, calls: 0, seconds: 0, other: 0, clubs: 0, at: new Set<string>() };
    if (r.channel === 'sms') c.texts += r.n; else if (r.channel === 'call') { c.calls += r.n; c.seconds += r.seconds; } else c.other += r.n;
    c.at.add(r.loc); counts.set(who.id, c);
  }
  out.groups = Array.from(groups.values()).sort((a, b) => b.day.localeCompare(a.day) || b.last.localeCompare(a.last));
  out.people = Array.from(counts.values()).map(({ at, ...c }) => ({ ...c, clubs: at.size })).sort((a, b) => Number(b.team) - Number(a.team) || b.texts + b.calls + b.other - (a.texts + a.calls + a.other)).slice(0, 15);
  out.senders = Array.from(senders.values()).sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

interface Saved { message_id: string; at: Date; contact_id: string; contact: string; conversation_id: string; channel: Channel; kind: MsgKind; user_id: string; app: string; status: string; error: string; seconds: number | null; preview: string }
const SAVED = `m.message_id, m.at, m.contact_id, ${CONTACT} AS contact, m.conversation_id, m.channel, m.kind, m.user_id, m.app, m.status, m.error, m.seconds, m.preview`;
const FROM = `ghl_messages m LEFT JOIN ${CONTACTS} c ON c.location_id = m.location_id AND c.contact_id = m.contact_id`;
function toRow(r: Saved, people: Map<string, Person>): MsgRow {
  // A workflow or bulk send can carry the contact owner's id: that isn't who sent it.
  const who = r.user_id && r.kind !== 'auto' && r.kind !== 'bulk' ? person(people, r.user_id) : null;
  return { id: r.message_id, at: r.at.toISOString(), contactId: r.contact_id, contact: r.contact, conversationId: r.conversation_id, channel: r.channel, kind: r.kind, by: who?.name ?? (r.kind === 'person' ? NO_NAME : ''), team: !!who?.team, app: r.app, status: r.status, error: r.error, seconds: r.seconds, text: r.preview };
}

/** One club's messages, newest first. */
export async function loadRows(f: MsgFilter): Promise<{ rows: MsgRow[]; truncated: boolean }> {
  const people = await loadPeople(), p: unknown[] = [], cond = where(f, people, p);
  p.push(picked(KINDS, f.kinds), picked(CHANNELS, f.channels));
  const rows = await query<Saved>(`SELECT ${SAVED} FROM ${FROM} WHERE ${cond} AND m.kind = ANY($${p.length - 1}) AND m.channel = ANY($${p.length}) ORDER BY m.at DESC, m.message_id LIMIT ${ROWS_MAX + 1}`, p);
  return { rows: rows.slice(0, ROWS_MAX).map(r => toRow(r, people)), truncated: rows.length > ROWS_MAX };
}

/** Contacts who carry each club's Leads Tag (or, with no tag set, came from a tracked campaign). */
const HAS_CAMPAIGN = `(COALESCE(c.attribution->>'campaign', '') <> '' OR COALESCE(c.last_attribution->>'campaign', '') <> '' OR COALESCE(c.attribution->>'campaignId', '') <> '' OR COALESCE(c.last_attribution->>'campaignId', '') <> '')`;

/** Conversations whose last word is the lead's, with no text or call from a person or assistant since. */
export async function loadWaiting(club = ''): Promise<WaitingRow[]> {
  const answered = `(m.channel = 'call' AND m.status IN ('completed', 'answered'))`;
  const rows = await query<{ loc: string; client_id: string; club: string; tag: string; contact_id: string; contact: string; conversation_id: string; channel: Channel; preview: string; n: number; at: Date; tags: string[] | null; has_campaign: boolean }>(
    `WITH act AS (${ACTIVE}),
     ev AS (SELECT m.*, (m.kind IN ('person', 'app') OR ${answered}) AS reply FROM ghl_messages m WHERE m.at > NOW() - INTERVAL '${WAITING_DAYS} days' AND m.kind IN ('person', 'app', 'received') AND ($1 = '' OR m.location_id = $1)),
     lr AS (SELECT location_id, contact_id, MAX(at) FILTER (WHERE reply) AS replied FROM ev GROUP BY 1, 2),
     open AS (SELECT ev.*, COUNT(*) OVER w AS n, ROW_NUMBER() OVER (PARTITION BY ev.location_id, ev.contact_id ORDER BY ev.at DESC, ev.message_id) AS rn
                FROM ev JOIN lr USING (location_id, contact_id) WHERE NOT ev.reply AND (lr.replied IS NULL OR ev.at > lr.replied) WINDOW w AS (PARTITION BY ev.location_id, ev.contact_id))
     SELECT act.loc, act.id AS client_id, act.name AS club, act.tag, m.contact_id, ${CONTACT} AS contact, m.conversation_id, m.channel, m.preview, m.n::int, m.at, c.tags, ${HAS_CAMPAIGN} AS has_campaign
       FROM open m JOIN act ON act.loc = m.location_id LEFT JOIN ${CONTACTS} c ON c.location_id = m.location_id AND c.contact_id = m.contact_id
      WHERE m.rn = 1 AND NOT m.closing AND NOT EXISTS (SELECT 1 FROM ghl_message_done d WHERE d.location_id = m.location_id AND d.contact_id = m.contact_id AND d.until_at >= m.at)
      ORDER BY m.at DESC`, [club]);
  return rows.map(r => ({ locationId: r.loc, clientId: r.client_id, club: r.club, contactId: r.contact_id, contact: r.contact, conversationId: r.conversation_id, channel: r.channel, text: r.preview, missedCall: r.channel === 'call', count: r.n, at: r.at.toISOString(), adLead: !!r.tags && classifyLead(leadRule(r.tag), r.tags, r.has_campaign).lead }));
}

export async function markDone(locationId: string, contactId: string, until: string | null, email: string): Promise<void> {
  if (!until) await query(`DELETE FROM ghl_message_done WHERE location_id = $1 AND contact_id = $2`, [locationId, contactId]);
  else await query(
    `INSERT INTO ghl_message_done (location_id, contact_id, until_at, by_email) SELECT $1, $2, $3, $4 WHERE EXISTS (SELECT 1 FROM ghl_messages WHERE location_id = $1 AND contact_id = $2)
     ON CONFLICT (location_id, contact_id) DO UPDATE SET until_at = EXCLUDED.until_at, by_email = EXCLUDED.by_email, at = NOW()`, [locationId, contactId, until, email]);
}

export async function loadScores(f: Pick<MsgFilter, 'club' | 'since' | 'until'>): Promise<MsgScores> {
  const people = await loadPeople(), p: unknown[] = [], cond = where({ ...f, who: '', q: '' }, people, p);
  const range = [f.club, DAY.test(f.since) ? f.since : null, DAY.test(f.until) ? f.until : null];
  const [events, leads, clubs, waiting] = await Promise.all([
    query<{ loc: string; contact_id: string; at: Date; channel: string; kind: Ev['kind']; user_id: string; status: string; closing: boolean; seconds: number | null }>(
      `SELECT m.location_id AS loc, m.contact_id, m.at, m.channel, m.kind, m.user_id, m.status, m.closing, m.seconds FROM ghl_messages m WHERE ${cond} AND m.kind IN ('person', 'app', 'received') ORDER BY m.location_id, m.contact_id, m.at, m.message_id`, p),
    // Only leads that arrived after we began copying that club's messages.
    query<{ loc: string; contact_id: string; at: Date; tags: string[]; tag: string; has_campaign: boolean }>(
      `SELECT act.loc, c.contact_id, c.date_added AS at, c.tags, act.tag, ${HAS_CAMPAIGN} AS has_campaign FROM ${CONTACTS} c JOIN (${ACTIVE}) act ON act.loc = c.location_id JOIN ghl_message_state s ON s.location_id = c.location_id AND s.since <= c.date_added
        WHERE ($1 = '' OR c.location_id = $1) AND ($2::date IS NULL OR c.date_added >= ($2::date)::timestamp AT TIME ZONE 'America/New_York') AND ($3::date IS NULL OR c.date_added < ($3::date + 1)::timestamp AT TIME ZONE 'America/New_York')`, range),
    query<{ id: string; name: string; loc: string }>(ACTIVE), loadWaiting(f.club)]);

  const byContact = new Map<string, Ev[]>(), evs: Ev[] = [];
  const cs = new Map<string, ClubScore & { first: number[]; rep: number[] }>(), ps = new Map<string, PersonScore & { at: Set<string>; rep: number[] }>();
  for (const c of clubs) if (!f.club || f.club === c.loc) cs.set(c.loc, { locationId: c.loc, clientId: c.id, club: c.name, newLeads: 0, contacted: 0, firstMin: null, received: 0, replies: 0, replyMin: null, texts: 0, calls: 0, seconds: 0, waiting: 0, first: [], rep: [] });
  const one = (id: string) => { let x = ps.get(id); if (!x) { x = { ...person(people, id), clubs: 0, texts: 0, calls: 0, answered: 0, seconds: 0, other: 0, replies: 0, replyMin: null, at: new Set(), rep: [] }; ps.set(id, x); } return x; };
  for (const r of events) {
    const e: Ev = { locationId: r.loc, contactId: r.contact_id, at: r.at.getTime(), channel: r.channel, kind: r.kind, userId: r.kind === 'app' ? '' : r.user_id, status: r.status, closing: r.closing }; // an assistant's reply is nobody's
    evs.push(e);
    const k = `${r.loc}|${r.contact_id}`, list = byContact.get(k);
    if (list) list.push(e); else byContact.set(k, [e]);
    const c = cs.get(r.loc);
    if (!c) continue;
    if (r.kind === 'received') { c.received++; continue; }
    if (r.kind !== 'person') continue;
    const who = r.user_id ? one(r.user_id) : null;
    who?.at.add(r.loc);
    if (r.channel === 'sms') { c.texts++; if (who) who.texts++; }
    else if (r.channel === 'call') { c.calls++; c.seconds += r.seconds ?? 0; if (who) { who.calls++; who.seconds += r.seconds ?? 0; if (answeredCall(r.status)) who.answered++; } }
    else if (who) who.other++;
  }
  const allRep: number[] = [], allFirst: number[] = [];
  for (const r of replies(evs)) { cs.get(r.locationId)?.rep.push(r.minutes); allRep.push(r.minutes); if (r.userId) one(r.userId).rep.push(r.minutes); }
  // First contact can fall after the range (a lead at 11 PM on the last day), so it looks past it.
  const lead = leads.filter(l => classifyLead(leadRule(l.tag), l.tags ?? [], l.has_campaign).lead);
  const later = lead.length ? await query<{ loc: string; contact_id: string; at: Date; channel: string; kind: Ev['kind']; status: string }>(
    `SELECT DISTINCT ON (m.location_id, m.contact_id) m.location_id AS loc, m.contact_id, m.at, m.channel, m.kind, m.status FROM ghl_messages m JOIN unnest($1::text[], $2::text[], $3::timestamptz[]) AS l(loc, id, at) ON l.loc = m.location_id AND l.id = m.contact_id
      WHERE m.at >= l.at - INTERVAL '5 minutes' AND (m.kind IN ('person', 'app') OR (m.channel = 'call' AND m.status IN ('completed', 'answered') AND m.kind = 'received')) ORDER BY m.location_id, m.contact_id, m.at`,
    [lead.map(l => l.loc), lead.map(l => l.contact_id), lead.map(l => l.at.toISOString())]) : [];
  const firstOf = new Map(later.map(r => [`${r.loc}|${r.contact_id}`, [{ locationId: r.loc, contactId: r.contact_id, at: r.at.getTime(), channel: r.channel, kind: r.kind, userId: '', status: r.status, closing: false } as Ev]]));
  for (const l of lead) {
    const c = cs.get(l.loc);
    if (!c) continue;
    c.newLeads++;
    const min = firstContact(l.at.getTime(), firstOf.get(`${l.loc}|${l.contact_id}`));
    if (min !== null) { c.contacted++; c.first.push(min); allFirst.push(min); }
  }
  for (const w of waiting) { const c = cs.get(w.locationId); if (c) c.waiting++; }
  const clubRows = Array.from(cs.values()).map(({ first, rep, ...c }) => ({ ...c, firstMin: median(first), replies: rep.length, replyMin: median(rep) }));
  return {
    clubs: clubRows.filter(c => c.newLeads || c.received || c.texts || c.calls || c.waiting).sort((a, b) => a.club.localeCompare(b.club)),
    people: Array.from(ps.values()).map(({ at, rep, ...x }) => ({ ...x, clubs: at.size, replies: rep.length, replyMin: median(rep) })).sort((a, b) => Number(b.team) - Number(a.team) || b.texts + b.calls + b.other - (a.texts + a.calls + a.other)),
    all: { newLeads: lead.length, contacted: allFirst.length, firstMin: median(allFirst), replies: allRep.length, replyMin: median(allRep), waiting: waiting.length },
  };
}

/** The whole conversation, read live from GHL with full texts; our saved copy when GHL doesn't answer. */
export async function loadThread(locationId: string, conversationId: string): Promise<Thread | null> {
  const people = await loadPeople();
  const saved = await query<Saved>(`SELECT ${SAVED} FROM ${FROM} WHERE m.location_id = $1 AND m.conversation_id = $2 ORDER BY m.at DESC LIMIT 100`, [locationId, conversationId]);
  if (!saved.length) return null;
  const mine = saved.map(r => toRow(r, people)).reverse();
  try {
    const [c] = await query<{ ghl_token_enc: string }>(`SELECT ghl_token_enc FROM clients WHERE active AND NOT is_rollup AND btrim(ghl_location_id) = $1 AND COALESCE(ghl_token_enc, '') <> '' ORDER BY name LIMIT 1`, [locationId]);
    if (!c) return { live: false, messages: mine };
    const j = await ghlRead(`/conversations/${encodeURIComponent(conversationId)}/messages?limit=100`, decrypt(c.ghl_token_enc).trim(), '2021-04-15');
    const list = (j.messages as { messages?: Record<string, unknown>[] } | undefined)?.messages;
    if (!Array.isArray(list)) return { live: false, messages: mine };
    const have = new Map(saved.map(r => [r.message_id, r]));
    const live = list.map(normalize).filter((m): m is Msg => !!m).map((m): MsgRow => {
      const was = have.get(m.id);
      // The conversation read leaves some details out (an email's subject, a call's length): keep ours.
      return toRow({ message_id: m.id, at: new Date(m.at), contact_id: m.contactId, contact: saved[0].contact, conversation_id: conversationId, channel: m.channel, kind: was?.kind ?? m.kind, user_id: m.userId || was?.user_id || '', app: m.app || was?.app || '', status: m.status || was?.status || '', error: m.error || was?.error || '', seconds: m.seconds ?? was?.seconds ?? null, preview: m.text || was?.preview || '' }, people);
    });
    const ids = new Set(live.map(m => m.id));
    return { live: true, messages: [...live, ...mine.filter(m => !ids.has(m.id) && (!live.length || m.at > live.reduce((a, b) => (a < b.at ? a : b.at), live[0].at)))].sort((a, b) => a.at.localeCompare(b.at)) };
  } catch { return { live: false, messages: mine }; }
}
