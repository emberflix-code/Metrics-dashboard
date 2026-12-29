// QA problems, worked out after every check:
//   setup      — the club's GHL differs from the standard (standard.ts);
//   change     — a risky change someone should look at;
//   connection — a Facebook/Instagram connection GHL reports as off, expired,
//                missing permissions, or gone;
//   leads      — Meta counted leads on the last 3 full days (ET) and none
//                reached GHL (Piper Laine: 81 days before anyone noticed, while
//                GHL could still show the connection as fine).
// A problem closes itself once it's gone. What staff do with it is in qa.ts.
import { query } from '@/lib/db';
import { parseLeadsTags } from '@/lib/ghl';
import { checkSetup, risky, undone, type SetItem } from './standard';
import type { CheckKey, Severity, TechEvent } from './shared';

const LEAD_DAYS = 3;
const MIN_META_LEADS = 3;

interface Open { location_id: string; client_id: string; club: string; check_key: CheckKey; item_key: string; severity: Severity; title: string; message: string; since_at: string | null }
const ACTIVE = `active AND NOT is_rollup AND COALESCE(ghl_token_enc, '') <> '' AND btrim(COALESCE(ghl_location_id, '')) <> ''`;

async function connectionProblems(): Promise<Open[]> {
  const rows = await query<{ location_id: string; client_id: string; club: string; item_id: string; name: string; data: Record<string, string | string[]>; missing_at: Date | null; leads_ok: boolean }>(
    `SELECT i.location_id, s.client_id, s.club, i.item_id, i.name, i.data, i.missing_at,
            EXISTS (SELECT 1 FROM ghl_form_submissions f WHERE f.location_id = i.location_id AND f.created_at > NOW() - INTERVAL '3 days') AS leads_ok
       FROM ghl_config_items i JOIN ghl_config_state s USING (location_id)
      WHERE i.kind = 'connection' AND i.data->>'_platform' IN ('facebook', 'instagram')
        AND EXISTS (SELECT 1 FROM clients c WHERE btrim(c.ghl_location_id) = i.location_id AND ${ACTIVE})`);
  const good = (r: typeof rows[number]) => !r.missing_at && r.data.Active === 'Yes' && r.data.Expired !== 'Yes';
  const out: Open[] = [];
  for (const r of rows) {
    const scopes = Array.isArray(r.data['Missing permissions']) ? r.data['Missing permissions'] : [];
    let why = '';
    if (r.missing_at) {
      // Replaced by another working one on the same platform: not a problem.
      if (!rows.some(o => o.location_id === r.location_id && o.data._platform === r.data._platform && good(o))) why = 'was removed from GHL and nothing replaced it';
    } else if (r.data.Expired === 'Yes') {
      const at = Date.parse(String(r.data._expires || ''));
      why = `expired${at < Date.now() ? ` on ${new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })}` : ''}. Reconnect it in GHL`;
    }
    else if (r.data.Active !== 'Yes') why = 'is turned off in GHL';
    else if (scopes.length) why = `is missing permissions (${scopes.join(', ')}). Reconnect it in GHL`;
    if (why) out.push({ location_id: r.location_id, client_id: r.client_id, club: r.club, check_key: 'connection', item_key: `connection:${r.item_id}`, severity: 'high', since_at: null, title: `${r.data._platform === 'instagram' ? 'Instagram' : 'Facebook'} needs reconnecting`, message: `${r.name} ${why}.${r.leads_ok ? ' Form leads are still reaching GHL.' : ''}` });
  }
  return out;
}

export async function leadProblems(): Promise<{ found: Open[]; unsure: string[] }> {
  const clubs = await query<{ id: string; name: string; loc: string; tag: string; meta: number; fresh: boolean }>(
    `WITH d AS (SELECT (NOW() AT TIME ZONE 'America/New_York')::date AS today)
     SELECT c.id, c.name, btrim(c.ghl_location_id) AS loc, c.ghl_leads_tag AS tag,
            COALESCE((SELECT SUM(m.results) FROM meta_daily_insights m
               JOIN marketer_campaign_client a ON a.account_id = m.account_id AND a.campaign_id = m.entity_id AND a.is_primary AND a.client_id = c.id
              WHERE m.level = 'campaign' AND m.date BETWEEN d.today - $1::int AND d.today - 1), 0)::int AS meta,
            COALESCE(g.contacts_synced_at >= d.today::timestamp AT TIME ZONE 'America/New_York' AND g.forms_synced_at >= d.today::timestamp AT TIME ZONE 'America/New_York', false) AS fresh
       FROM clients c CROSS JOIN d LEFT JOIN ghl_cache_state g ON g.location_id = btrim(c.ghl_location_id)
      WHERE ${ACTIVE.replace(/\b(active|is_rollup|ghl_token_enc|ghl_location_id)\b/g, 'c.$1')}`, [LEAD_DAYS]);
  const found: Open[] = [], unsure: string[] = [];
  for (const c of clubs) {
    // Today's copy of the club's GHL contacts isn't in yet: leave its alert as it is.
    if (!c.fresh) { unsure.push(c.loc); continue; }
    if (c.meta < MIN_META_LEADS) continue;
    const tags = parseLeadsTags(c.tag || '');
    // Contacts created with the club's lead tag, plus any form a returning contact filled in.
    const [{ n, last }] = await query<{ n: number; last: Date | null }>(
      `WITH d AS (SELECT ((NOW() AT TIME ZONE 'America/New_York')::date - $2::int)::timestamp AT TIME ZONE 'America/New_York' AS since),
       x AS (SELECT date_added AS at FROM ghl_contacts WHERE location_id = $1 AND (cardinality($3::text[]) = 0 OR EXISTS (SELECT 1 FROM unnest(tags) t WHERE lower(btrim(t)) = ANY($3::text[])))
             UNION ALL SELECT created_at FROM ghl_form_submissions WHERE location_id = $1)
       SELECT COUNT(*) FILTER (WHERE at >= d.since)::int AS n, MAX(at) AS last FROM x CROSS JOIN d`, [c.loc, LEAD_DAYS, tags]);
    if (n > 0) continue;
    const when = last ? `The last one in GHL came ${last.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })}.` : 'GHL has none on record.';
    found.push({ location_id: c.loc, client_id: c.id, club: c.name, check_key: 'leads', item_key: 'leads', severity: 'high', since_at: last?.toISOString() ?? null, title: 'Leads aren’t reaching GHL', message: `Meta counted ${c.meta} leads in the last ${LEAD_DAYS} full days, but no leads reached GHL. ${when}` });
  }
  return { found, unsure };
}

/** Which area each check reads: when the last read failed, its problems are left as they are. */
const AREA_OF: Partial<Record<CheckKey, string>> = { workflows: 'workflow', calendar: 'calendar', connection: 'connection', form: 'form', tag: 'tag', pipeline: 'pipeline', details: 'custom_value', logins: 'user' };
export const unreadChecks = (errors: Record<string, string>): CheckKey[] =>
  (Object.keys(AREA_OF) as CheckKey[]).filter(c => errors.token || errors.location || errors[AREA_OF[c]!]);
const NO_ACCESS = /recycled|allowed|can’t be read/;

async function setupProblems(): Promise<{ found: Open[]; unsure: string[]; items: Map<string, SetItem[]>; bookings: Map<string, string[]> }> {
  const clubs = await query<{ loc: string; client_id: string; club: string; errors: Record<string, string>; kinds: Record<string, string>; tags: string[]; cals: string[][] | null; social: boolean }>(
    `SELECT s.location_id AS loc, s.client_id, s.club, s.errors, s.kinds, array_agg(COALESCE(c.ghl_leads_tag, '')) AS tags, json_agg(c.booking_calendar_ids) AS cals,
            EXISTS (SELECT 1 FROM ghl_messages m WHERE m.location_id = s.location_id AND m.kind = 'received' AND m.channel IN ('facebook', 'instagram') AND m.at > NOW() - INTERVAL '30 days') AS social
       FROM ghl_config_state s JOIN clients c ON btrim(c.ghl_location_id) = s.location_id AND ${ACTIVE.replace(/\b(active|is_rollup|ghl_token_enc|ghl_location_id)\b/g, 'c.$1')}
      WHERE s.checked_at IS NOT NULL GROUP BY 1`);
  const rows = await query<{ location_id: string; kind: string; item_id: string; name: string; data: SetItem['data']; updated: Date | null }>(
    `SELECT location_id, kind, item_id, name, source_updated_at AS updated,
            jsonb_strip_nulls(jsonb_build_object('Status', data->'Status', 'Active', data->'Active', 'Type', data->'Type', 'Team members', data->'Team members', 'Value', data->'Value', 'Role', data->'Role', 'Email', data->'Email', 'Fields', data->'Fields', '_platform', data->'_platform')) AS data
       FROM ghl_config_items WHERE missing_at IS NULL AND kind = ANY($1)`, [[...Object.values(AREA_OF), 'funnel']]);
  const items = new Map<string, SetItem[]>(), bookings = new Map<string, string[]>();
  for (const r of rows) { const l = items.get(r.location_id) ?? []; l.push({ kind: r.kind, id: r.item_id, name: r.name, data: r.data, updatedAt: r.updated?.toISOString() ?? null }); items.set(r.location_id, l); }
  const left = (await query<{ email: string }>(`SELECT email FROM ghl_config_left`)).map(x => x.email);
  const found: Open[] = [], unsure: string[] = [];
  for (const c of clubs) {
    const unread = new Set(unreadChecks(c.errors)), who = { location_id: c.loc, client_id: c.client_id, club: c.club };
    unread.forEach(k => unsure.push(`${c.loc}|${k}`));
    const access = c.errors.token || c.errors.location;
    if (access && NO_ACCESS.test(access)) found.push({ ...who, check_key: 'access', item_key: 'setup:access', severity: 'high', title: 'We can’t read this GHL account', message: `${access[0].toUpperCase()}${access.slice(1)}.`, since_at: null });
    else if (access) unsure.push(`${c.loc}|access`);
    const cals = Array.from(new Set((c.cals ?? []).flat().filter(Boolean)));
    bookings.set(c.loc, cals);
    const read = new Set((Object.keys(AREA_OF) as CheckKey[]).filter(k => !unread.has(k) && c.kinds[AREA_OF[k]!]).map(k => AREA_OF[k]!));
    for (const f of checkSetup({ locationId: c.loc, leadsTags: Array.from(new Set(c.tags.flatMap(parseLeadsTags))), bookingIds: cals, left, social: c.social, items: items.get(c.loc) ?? [], read })) {
      found.push({ ...who, check_key: f.check, item_key: f.key, severity: f.severity, title: f.title, message: f.message, since_at: f.since });
    }
  }
  return { found, unsure, items, bookings };
}

/** Risky changes found by our own checks. Each is raised once; it closes when someone deals with it or the change is undone. */
async function changeProblems(items: Map<string, SetItem[]>, bookings: Map<string, string[]>): Promise<void> {
  const events = await query<{ id: string; location_id: string; client_id: string; club: string; kind: TechEvent['kind']; item_id: string; item_name: string; action: TechEvent['action']; changes: TechEvent['changes']; at: Date; by_name: string; data: SetItem['data'] | null }>(
    `SELECT e.id, e.location_id, e.client_id, e.club, e.kind, e.item_id, e.item_name, e.action, e.changes, e.at, e.by_name, i.data
       FROM ghl_config_events e LEFT JOIN ghl_config_items i ON i.location_id = e.location_id AND i.kind = e.kind AND i.item_id = e.item_id
      WHERE e.source = 'check' AND e.action IN ('added', 'edited', 'removed') AND e.detected_at > NOW() - INTERVAL '14 days'
        AND NOT EXISTS (SELECT 1 FROM ghl_config_alerts a WHERE a.location_id = e.location_id AND a.item_key = 'change:' || e.id) ORDER BY e.id`);
  const now = (loc: string, kind: string, id: string) => items.get(loc)?.find(i => i.kind === kind && i.id === id);
  const open: Open[] = [];
  for (const e of events) {
    const r = risky({ kind: e.kind, action: e.action, item: e.item_name, changes: e.changes, by: e.by_name }, e.data ? { data: e.data } : undefined, !!bookings.get(e.location_id)?.includes(e.item_id));
    if (r && !undone(e.kind, r.title, now(e.location_id, e.kind, e.item_id))) open.push({ location_id: e.location_id, client_id: e.client_id, club: e.club, check_key: 'change', item_key: `change:${e.id}`, severity: r.severity, title: r.title, message: r.message, since_at: e.at.toISOString() });
  }
  await save(open);
  const held = await query<{ id: string; location_id: string; title: string; kind: string; item_id: string }>(
    `SELECT a.id, a.location_id, a.title, e.kind, e.item_id FROM ghl_config_alerts a JOIN ghl_config_events e ON a.item_key = 'change:' || e.id WHERE a.closed_at IS NULL AND a.check_key = 'change'`);
  // An area we've never read for the club has no items at all: that isn't "undone".
  const back = held.filter(a => (items.get(a.location_id) ?? []).some(i => i.kind === a.kind) && undone(a.kind, a.title, now(a.location_id, a.kind, a.item_id)));
  if (back.length) await query(`UPDATE ghl_config_alerts SET closed_at = NOW() WHERE id = ANY($1::bigint[])`, [back.map(b => b.id)]);
}

async function save(open: Open[]): Promise<void> {
  if (open.length) await query(
    `INSERT INTO ghl_config_alerts (location_id, client_id, club, check_key, item_key, severity, title, message, since_at)
     SELECT location_id, client_id, club, check_key, item_key, severity, title, message, since_at FROM jsonb_to_recordset($1::jsonb) AS x(location_id text, client_id uuid, club text, check_key text, item_key text, severity text, title text, message text, since_at timestamptz)
     ON CONFLICT (location_id, item_key) WHERE closed_at IS NULL DO UPDATE SET title = EXCLUDED.title, message = EXCLUDED.message, severity = EXCLUDED.severity, club = EXCLUDED.club, client_id = EXCLUDED.client_id, updated_at = NOW()`, [JSON.stringify(open)]);
}

export async function refreshAlerts(): Promise<void> {
  const conn = await connectionProblems(), leads = await leadProblems(), setup = await setupProblems();
  const open = [...conn, ...leads.found, ...setup.found];
  await save(open);
  const keys = open.map(o => `${o.location_id}|${o.item_key}`), unsure = [...setup.unsure, ...leads.unsure.map(l => `${l}|leads`)];
  await query(`UPDATE ghl_config_alerts SET closed_at = NOW() WHERE closed_at IS NULL AND check_key <> 'change' AND NOT (location_id || '|' || item_key = ANY($1::text[])) AND NOT (location_id || '|' || check_key = ANY($2::text[]))`, [keys, unsure]);
  // Someone said it was fixed, and a check since then still finds it.
  await query(
    `WITH b AS (UPDATE ghl_config_alerts a SET status = 'open', status_at = NOW() FROM ghl_config_state s
                 WHERE s.location_id = a.location_id AND a.closed_at IS NULL AND a.status = 'fixing' AND a.check_key <> 'change' AND s.checked_at > a.status_at
                   AND a.location_id || '|' || a.item_key = ANY($1::text[]) AND NOT (a.location_id || '|' || a.check_key = ANY($2::text[])) RETURNING a.id)
     INSERT INTO ghl_config_alert_log (alert_id, what) SELECT id, 'Still there at the next check, so it was reopened' FROM b`, [keys, unsure]);
  await changeProblems(setup.items, setup.bookings);
}
