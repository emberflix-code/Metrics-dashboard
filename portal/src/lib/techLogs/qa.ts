// The QA side of Tech logs: problems with an owner and a status, the setup
// check, what a change did to the numbers, and the weekly review.
import { query } from '@/lib/db';
import { classifyLead, leadRule } from '@/lib/bookingCalendarScore';
import { EMAIL_RE } from '@/lib/mailer';
import { unreadChecks } from './alerts';
import type { CheckKey, FlagStatus, Impact, QaPage, QaSettings, Severity, Staff, TechAlert, WeekReview, WeekStats } from './shared';

export class QaError extends Error {}
const DAY_MS = 86_400_000;
const LIVE = `c.active AND NOT c.is_rollup AND COALESCE(c.ghl_token_enc, '') <> ''`;

interface Row { id: string; location_id: string; client_id: string | null; club: string; check_key: CheckKey; severity: Severity; title: string; message: string; status: FlagStatus; status_at: Date | null; owner_id: string | null; opened_at: Date; closed_at: Date | null; since_at: Date | null; note: string; by_email: string; notes: number }
const toAlert = (a: Row): TechAlert => ({ id: a.id, locationId: a.location_id, clientId: a.client_id, club: a.club, check: a.check_key, severity: a.severity, title: a.title, message: a.message, status: a.status, ownerId: a.owner_id, openedAt: a.opened_at.toISOString(), closedAt: a.closed_at?.toISOString() ?? null, sinceAt: a.since_at?.toISOString() ?? null, note: a.note, by: a.by_email, notes: a.notes });
/** Clubs that left keep their history but not their open problems. */
const ALERTS = `SELECT a.*, (SELECT COUNT(*)::int FROM ghl_config_alert_log l WHERE l.alert_id = a.id) AS notes FROM ghl_config_alerts a WHERE EXISTS (SELECT 1 FROM clients c WHERE btrim(c.ghl_location_id) = a.location_id AND ${LIVE})`;

/** Staff logins a problem can be given to. */
export async function loadOwners(): Promise<(Staff & { email: string; contact: string | null })[]> {
  const rows = await query<{ id: string; email: string; contact_email: string | null }>(`SELECT id, email, contact_email FROM users WHERE role IN ('admin', 'marketer') AND disabled_at IS NULL ORDER BY email`);
  return rows.map(u => ({ id: u.id, name: u.email.split('@')[0], email: u.email, contact: u.contact_email }));
}
export async function loadSettings(): Promise<QaSettings & { lastRemindEt: string | null; lastWeekEt: string | null }> {
  const [[r], left] = await Promise.all([
    query<{ owner_id: string | null; remind: boolean; remind_days: number; weekly: boolean; cc_emails: string[]; last_result: string; last_remind_et: string | null; last_week_et: string | null }>(`SELECT * FROM ghl_config_qa WHERE id = 1`),
    query<{ email: string }>(`SELECT email FROM ghl_config_left ORDER BY email`)]);
  return { ownerId: r?.owner_id ?? null, remind: r?.remind ?? false, remindDays: r?.remind_days ?? 3, weekly: r?.weekly ?? false, cc: r?.cc_emails ?? [], lastResult: r?.last_result ?? '', left: left.map(l => l.email), lastRemindEt: r?.last_remind_et ?? null, lastWeekEt: r?.last_week_et ?? null };
}
export async function loadQa(): Promise<QaPage> {
  const [alerts, clubs, owners, s] = await Promise.all([
    query<Row>(`${ALERTS} AND (a.closed_at IS NULL OR a.closed_at > NOW() - INTERVAL '14 days') ORDER BY (a.severity = 'high') DESC, a.opened_at DESC, a.club`),
    query<{ location_id: string; client_id: string | null; club: string; errors: Record<string, string> }>(`SELECT location_id, client_id, club, errors FROM ghl_config_state s WHERE checked_at IS NOT NULL AND EXISTS (SELECT 1 FROM clients c WHERE btrim(c.ghl_location_id) = s.location_id AND ${LIVE}) ORDER BY club`),
    loadOwners(), loadSettings()]);
  return { alerts: alerts.map(toAlert), clubs: clubs.map(c => ({ locationId: c.location_id, clientId: c.client_id, club: c.club, unread: c.errors.token || c.errors.location ? [...unreadChecks(c.errors), 'leads' as const] : unreadChecks(c.errors) })), staff: owners.map(({ id, name }) => ({ id, name })), settings: { ownerId: s.ownerId, remind: s.remind, remindDays: s.remindDays, weekly: s.weekly, cc: s.cc, lastResult: s.lastResult, left: s.left } };
}

const STATUS_TEXT: Record<FlagStatus, string> = { open: 'Reopened', fixing: 'Marked fixed', ok: 'Marked not a problem' };
export async function updateAlert(id: string, patch: { status?: unknown; ownerId?: unknown; note?: unknown }, email: string): Promise<void> {
  if (!/^\d{1,18}$/.test(id)) throw new QaError('That problem isn’t here any more. Reload the page.');
  const [a] = await query<Row>(`SELECT * FROM ghl_config_alerts WHERE id = $1`, [id]);
  if (!a) throw new QaError('That problem isn’t here any more. Reload the page.');
  if (a.closed_at && patch.status !== undefined) throw new QaError('This one has already closed. Reload the page.');
  const log: string[] = [], note = typeof patch.note === 'string' ? patch.note.trim().slice(0, 500) : '';
  let { status, owner_id: owner } = a, close = false;
  if (patch.ownerId !== undefined && patch.ownerId !== owner) {
    const to = patch.ownerId === null ? null : (await loadOwners()).find(o => o.id === patch.ownerId);
    if (to === undefined) throw new QaError('That login isn’t available any more. Reload the page.');
    owner = to?.id ?? null; log.push(to ? `Given to ${to.name}` : 'Given back to the tech team');
  }
  if (patch.status !== undefined && patch.status !== status) {
    if (patch.status !== 'open' && patch.status !== 'fixing' && patch.status !== 'ok') throw new QaError('Pick a status.');
    if (patch.status === 'ok' && !note) throw new QaError('Say why it isn’t a problem, so the next person knows.');
    status = patch.status; log.push(STATUS_TEXT[status]);
    // Nothing to check again for a one-off change: "fixed" ends it.
    close = a.check_key === 'change' && status !== 'open';
  }
  if (note) log.push(`Note: ${note}`);
  if (!log.length) return;
  await query(
    `WITH u AS (UPDATE ghl_config_alerts SET owner_id = $2, status = $3, status_at = CASE WHEN status <> $3 THEN NOW() ELSE status_at END, note = CASE WHEN $4 <> '' THEN $4 ELSE note END, by_email = $5, closed_at = CASE WHEN $6 THEN NOW() ELSE closed_at END, updated_at = NOW() WHERE id = $1 RETURNING id)
     INSERT INTO ghl_config_alert_log (alert_id, by_email, what) SELECT u.id, $5, x FROM u, unnest($7::text[]) x`, [id, owner, status, note, email, close, log]);
}
export async function loadAlertLog(id: string): Promise<{ at: string; by: string; what: string }[]> {
  if (!/^\d{1,18}$/.test(id)) return [];
  return (await query<{ at: Date; by_email: string; what: string }>(`SELECT at, by_email, what FROM ghl_config_alert_log WHERE alert_id = $1 ORDER BY at DESC, id DESC LIMIT 50`, [id])).map(l => ({ at: l.at.toISOString(), by: l.by_email, what: l.what }));
}

export async function saveSettings(b: Record<string, unknown>, email: string): Promise<void> {
  const emails = (v: unknown, what: string) => {
    const l = Array.from(new Set((Array.isArray(v) ? v : []).map(e => String(e).trim().toLowerCase()).filter(Boolean)));
    if (l.length > 200) throw new QaError(`Too many ${what}.`);
    for (const e of l) if (!EMAIL_RE.test(e)) throw new QaError(`“${e.slice(0, 80)}” isn’t a valid email address.`);
    return l;
  };
  const cc = emails(b.cc, 'CC addresses'), left = emails(b.left, 'people'), days = Number(b.remindDays);
  if (cc.length > 10) throw new QaError('At most 10 CC addresses.');
  if (!Number.isInteger(days) || days < 1 || days > 30) throw new QaError('Pick 1 to 30 days.');
  const owner = b.ownerId ? String(b.ownerId) : null;
  if (owner && !(await loadOwners()).some(o => o.id === owner)) throw new QaError('That login isn’t available any more. Reload the page.');
  if ((b.remind || b.weekly) && !owner) throw new QaError('Pick who on the tech team gets the emails.');
  await query(
    `INSERT INTO ghl_config_qa (id, owner_id, remind, remind_days, weekly, cc_emails) VALUES (1, $1, $2, $3, $4, $5)
     ON CONFLICT (id) DO UPDATE SET owner_id = $1, remind = $2, remind_days = $3, weekly = $4, cc_emails = $5`, [owner, b.remind === true, days, b.weekly === true, cc]);
  await query(`DELETE FROM ghl_config_left WHERE NOT (email = ANY($1))`, [left]);
  await query(`INSERT INTO ghl_config_left (email, by_email) SELECT x, $2 FROM unnest($1::text[]) x ON CONFLICT (email) DO NOTHING`, [left, email]);
}

/** The same numbers for up to 7 days before and after a moment. Whole days on both sides, so weekends fall equally in full windows. */
export async function loadImpact(loc: string, atIso: string): Promise<Impact | null> {
  const at = Date.parse(atIso);
  if (!Number.isFinite(at)) return null;
  const [s] = await query<{ since: Date | null; msgs: Date | null; copy: Date | null; tag: string }>(
    `SELECT (SELECT since FROM ghl_message_state WHERE location_id = $1) AS since, (SELECT synced_through FROM ghl_message_state WHERE location_id = $1) AS msgs, (SELECT LEAST(contacts_synced_at, appointments_synced_at) FROM ghl_cache_state WHERE location_id = $1) AS copy,
            (SELECT COALESCE(ghl_leads_tag, '') FROM clients c WHERE btrim(c.ghl_location_id) = $1 AND ${LIVE} ORDER BY name LIMIT 1) AS tag`, [loc]);
  if (!s?.since || !s.msgs || !s.copy) return null;
  const days = (ms: number) => Math.max(0, Math.min(7, Math.floor(ms / DAY_MS)));
  const beforeDays = days(at - s.since.getTime()), afterDays = days(Math.min(s.msgs.getTime(), s.copy.getTime()) - at);
  if (!beforeDays || !afterDays) return { beforeDays, afterDays, rows: [] };
  const p = [loc, new Date(at - beforeDays * DAY_MS).toISOString(), new Date(at).toISOString(), new Date(at + afterDays * DAY_MS).toISOString()];
  const [msgs, leads, books] = await Promise.all([
    query<{ late: boolean; auto: number; person: number; received: number }>(`SELECT at >= $3::timestamptz AS late, COUNT(*) FILTER (WHERE kind = 'auto')::int AS auto, COUNT(*) FILTER (WHERE kind = 'person')::int AS person, COUNT(*) FILTER (WHERE kind = 'received')::int AS received FROM ghl_messages WHERE location_id = $1 AND at >= $2 AND at < $4 GROUP BY 1`, p),
    query<{ late: boolean; tags: string[]; camp: boolean }>(`SELECT date_added >= $3::timestamptz AS late, tags, (COALESCE(attribution->>'campaign', '') <> '' OR COALESCE(last_attribution->>'campaign', '') <> '') AS camp FROM ghl_contacts WHERE location_id = $1 AND date_added >= $2 AND date_added < $4`, p),
    query<{ late: boolean; n: number }>(`SELECT date_added >= $3::timestamptz AS late, COUNT(DISTINCT contact_id)::int AS n FROM ghl_appointments WHERE location_id = $1 AND date_added >= $2 AND date_added < $4 AND NOT deleted GROUP BY 1`, p)]);
  const rule = leadRule(s.tag ?? ''), lead = leads.filter(l => classifyLead(rule, l.tags ?? [], l.camp).lead);
  const m = (late: boolean, k: 'auto' | 'person' | 'received') => msgs.find(x => x.late === late)?.[k] ?? 0, b = (late: boolean) => books.find(x => x.late === late)?.n ?? 0;
  return { beforeDays, afterDays, rows: [
    { label: 'New ad leads', before: lead.filter(l => !l.late).length, after: lead.filter(l => l.late).length },
    { label: 'People who booked', before: b(false), after: b(true) },
    { label: 'Automatic messages sent', before: m(false, 'auto'), after: m(true, 'auto') },
    { label: 'Messages sent by people', before: m(false, 'person'), after: m(true, 'person') },
    { label: 'Messages received', before: m(false, 'received'), after: m(true, 'received') },
  ] };
}

export interface WeekAlert { id: string; locationId: string; club: string; check: CheckKey; itemKey: string; severity: Severity; title: string; ownerId: string | null; opened: number; closed: number | null; accepted: number | null }
const isOpen = (a: WeekAlert, t: number) => a.opened <= t && (a.closed === null || a.closed > t) && (a.accepted === null || a.accepted > t);
/** Pure: the review of [start, end), as things stood at `asOf` (now, for the current week). */
export function reviewWeek(all: WeekAlert[], clubs: string[], start: number, end: number, asOf: number, overdueDays: number): Omit<WeekReview, 'week' | 'prev' | 'firstWeek'> {
  const t = Math.min(end, asOf), within = (x: number | null) => x !== null && x >= start && x < end;
  const open = all.filter(a => isOpen(a, t)), late = (a: WeekAlert) => t - a.opened > overdueDays * DAY_MS;
  // Accepted problems weren't fixed: counted apart, and left out of the time to fix.
  const closed = all.filter(a => within(a.closed) && a.accepted === null), hours = closed.map(a => (a.closed! - a.opened) / 3_600_000).sort((x, y) => x - y);
  const bad = new Set(open.filter(a => a.severity === 'high' && a.check !== 'change').map(a => a.locationId));
  const group = <T,>(l: WeekAlert[], k: (a: WeekAlert) => string, v: (g: WeekAlert[]) => T) => { const m = new Map<string, WeekAlert[]>(); for (const a of l) { const x = m.get(k(a)); if (x) x.push(a); else m.set(k(a), [a]); } return Array.from(m.values()).map(v); };
  const owners = new Set([...open, ...closed].map(a => a.ownerId));
  return {
    now: { passing: clubs.filter(c => !bad.has(c)).length, clubs: clubs.length, opened: all.filter(a => within(a.opened)).length, closed: closed.length, accepted: all.filter(a => within(a.accepted)).length, open: open.length, overdue: open.filter(a => a.severity === 'high' && late(a)).length, fixHours: hours.length ? hours[hours.length >> 1] : null },
    // Titles can name one club's own calendar or details: grouped by the part before the colon.
    top: group(open, a => a.title.split(': ')[0] + (a.check === 'workflows' ? a.title : ''), g => ({ title: g[0].check === 'workflows' ? g[0].title : g[0].title.split(': ')[0], check: g[0].check, clubs: new Set(g.map(a => a.locationId)).size })).sort((a, b) => b.clubs - a.clubs).slice(0, 8),
    attention: group(open, a => a.locationId, g => ({ locationId: g[0].locationId, club: g[0].club, high: g.filter(a => a.severity === 'high').length, medium: g.filter(a => a.severity !== 'high').length, oldestDays: Math.floor(Math.max(...g.map(a => t - a.opened)) / DAY_MS) })).filter(c => c.high).sort((a, b) => b.high - a.high || b.medium - a.medium || a.club.localeCompare(b.club)).slice(0, 12),
    repeats: group(all.filter(a => a.opened < end && a.opened >= end - 60 * DAY_MS && a.check !== 'change'), a => `${a.locationId}|${a.itemKey}`, g => ({ club: g[0].club, title: g[g.length - 1].title, times: g.length })).filter(r => r.times > 1).sort((a, b) => b.times - a.times).slice(0, 10),
    owners: Array.from(owners).map(o => ({ ownerId: o, open: open.filter(a => a.ownerId === o).length, overdue: open.filter(a => a.ownerId === o && a.severity === 'high' && late(a)).length, closed: closed.filter(a => a.ownerId === o).length })).sort((a, b) => b.open - a.open),
  };
}

/** `week` = any date in it; weeks run Monday to Sunday, Eastern. */
export async function loadWeek(week: string): Promise<WeekReview> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week)) throw new QaError('Pick a week.');
  const [b] = await query<{ monday: string; prev: Date; start: Date; finish: Date }>(
    `WITH m AS (SELECT date_trunc('week', $1::date)::date AS d) SELECT to_char(d, 'YYYY-MM-DD') AS monday, (d - 7)::timestamp AT TIME ZONE 'America/New_York' AS prev, d::timestamp AT TIME ZONE 'America/New_York' AS start, (d + 7)::timestamp AT TIME ZONE 'America/New_York' AS finish FROM m`, [week]);
  const [rows, clubs, settings] = await Promise.all([
    query<Row & { item_key: string }>(`${ALERTS} ORDER BY a.opened_at, a.id`),
    query<{ location_id: string }>(`SELECT location_id FROM ghl_config_state s WHERE checked_at IS NOT NULL AND EXISTS (SELECT 1 FROM clients c WHERE btrim(c.ghl_location_id) = s.location_id AND ${LIVE})`), loadSettings()]);
  const all = rows.map((a): WeekAlert => ({ id: a.id, locationId: a.location_id, club: a.club, check: a.check_key, itemKey: a.item_key, severity: a.severity, title: a.title, ownerId: a.owner_id ?? settings.ownerId, opened: a.opened_at.getTime(), closed: a.closed_at?.getTime() ?? null, accepted: a.status === 'ok' ? a.status_at?.getTime() ?? null : null }));
  const ids = clubs.map(c => c.location_id), now = Date.now(), first = all[0]?.opened ?? now;
  const run = (s: Date, e: Date) => reviewWeek(all, ids, s.getTime(), e.getTime(), now, settings.remindDays);
  return { week: b.monday, ...run(b.start, b.finish), prev: first < b.start.getTime() ? run(b.prev, b.start).now as WeekStats : null, firstWeek: first >= b.start.getTime() && first < b.finish.getTime() };
}
