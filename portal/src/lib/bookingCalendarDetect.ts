// Which GHL calendar(s) count as a club's bookings — detection, review state
// and counting. Reads ONLY the GHL cache (ghl_calendars / ghl_appointments /
// ghl_contacts, lib/ghlCache.ts): no GHL API calls.
//
// Alloy locations take their calendar from the marketing team's tracker sheet
// (lib/bookingCalendars.ts, source 'sheet'). Every other GHL club gets a
// suggestion here that an admin confirms on /admin/booking-calendars (source
// 'detected'). US Anytime Fitness, Workout Anytime, CycleBar and Omega are out
// of scope: we have no access to their CRM (user, 2026-12-23).
//
// Counting rule (same as the Alloy report since 2026-12-12): one booking per
// person per month across the client's calendars; cancelled and invalid
// appointments don't count, no-shows do.
import { query } from './db';
import { leadRule, classifyLead, scoreCalendars, type LeadInfo, scopeStatus, SCOPE_LABEL, type DetectionResult, type CalendarRow, type EventRow, type ScopeStatus } from './bookingCalendarScore';
import { loadPaidFlags } from './paidBooking';
import { pgTimezone } from './pgTimezone';
export * from './bookingCalendarScore';

/** For each contact: is it our ad lead (lib/paidBooking.ts; with no tag set, a tracked campaign)? */
export async function loadLeadFlags(locationId: string, contactIds: string[], leadsTag: string): Promise<Map<string, LeadInfo>> {
  const out = new Map<string, LeadInfo>();
  if (!contactIds.length) return out;
  const rule = leadRule(leadsTag);
  const [paid, rows] = await Promise.all([loadPaidFlags(locationId, leadsTag, { contactIds }), query<{ contact_id: string; tags: string[]; has_campaign: boolean }>(
    `SELECT contact_id, tags,
            (COALESCE(attribution->>'campaign', '') <> '' OR COALESCE(last_attribution->>'campaign', '') <> ''
             OR COALESCE(attribution->>'campaignId', '') <> '' OR COALESCE(last_attribution->>'campaignId', '') <> '') AS has_campaign
       FROM ghl_contacts WHERE location_id = $1 AND contact_id = ANY($2)`,
    [locationId, contactIds])]);
  for (const r of rows) {
    const info = classifyLead(rule, r.tags || [], r.has_campaign);
    out.set(r.contact_id, { ...info, lead: paid?.get(r.contact_id) ?? info.lead });
  }
  return out;
}

export async function detectBookingCalendars(
  client: { ghl_location_id: string; ghl_leads_tag: string },
  opts: { days?: number } = {},
): Promise<DetectionResult> {
  const days = opts.days ?? 90;
  const locationId = (client.ghl_location_id || '').trim();
  const empty: DetectionResult = { locationId, days, calendars: [], suggestedIds: [], confidence: 'low', note: '', leadsTag: client.ghl_leads_tag || '' };
  if (!locationId) return { ...empty, note: 'No GHL location connected.' };

  const [cals, events] = await Promise.all([
    query<CalendarRow>(
      `SELECT calendar_id, name, is_active, (missing_in_ghl_at IS NOT NULL) AS missing FROM ghl_calendars WHERE location_id = $1`, [locationId]),
    query<EventRow>(
      `SELECT calendar_id, contact_id, title, status, to_char(start_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS start_time,
              EXTRACT(EPOCH FROM (end_time - start_time)) / 60 AS minutes
         FROM ghl_appointments
        WHERE location_id = $1 AND NOT deleted AND missing_in_ghl_at IS NULL
          AND start_time >= NOW() - make_interval(days => $2) AND start_time < NOW() + INTERVAL '1 day'`,
      [locationId, days]),
  ]);
  if (!cals.length) return { ...empty, note: 'The GHL cache has no calendars for this location yet (token may lack the Calendars scope).' };

  const lead = await loadLeadFlags(locationId, Array.from(new Set(events.map(e => e.contact_id).filter(Boolean))), client.ghl_leads_tag);
  return scoreCalendars(locationId, days, cals, events, lead, client.ghl_leads_tag || '');
}

// ── Counting ────────────────────────────────────────────────────────────────

export interface CalendarBookingCount { total: number; paid: number; byMonth: { month: string; total: number; paid: number }[] }

/**
 * Bookings on the given calendars with the appointment's day in [since, until]
 * (YYYY-MM-DD, in `timezone`): one per person per month, cancelled/invalid
 * excluded, no-shows included. Paid = the person is our ad lead.
 */
export async function countCalendarBookings(
  client: { ghl_location_id: string; ghl_leads_tag: string; booking_calendar_ids: string[] },
  since: string, until: string, timezone: string,
): Promise<CalendarBookingCount> {
  const ids = (client.booking_calendar_ids || []).filter(Boolean);
  const loc = (client.ghl_location_id || '').trim();
  if (!ids.length || !loc) return { total: 0, paid: 0, byMonth: [] };
  const rows = await query<{ contact_id: string; month: string }>(
    `SELECT DISTINCT contact_id, to_char(start_time AT TIME ZONE $4, 'YYYY-MM') AS month
       FROM ghl_appointments
      WHERE location_id = $1 AND calendar_id = ANY($2) AND NOT deleted AND missing_in_ghl_at IS NULL
        AND contact_id <> '' AND status NOT IN ('cancelled', 'invalid')
        AND (start_time AT TIME ZONE $4)::date BETWEEN $3::date AND $5::date`,
    [loc, ids, since, pgTimezone(timezone), until]);
  const lead = await loadLeadFlags(loc, Array.from(new Set(rows.map(r => r.contact_id))), client.ghl_leads_tag);
  const months = new Map<string, { total: number; paid: number }>();
  for (const r of rows) {
    const m = months.get(r.month) ?? { total: 0, paid: 0 };
    m.total++; if (lead.get(r.contact_id)?.lead) m.paid++;
    months.set(r.month, m);
  }
  const byMonth = Array.from(months.entries()).sort().map(([month, v]) => ({ month, ...v }));
  return { total: byMonth.reduce((s, m) => s + m.total, 0), paid: byMonth.reduce((s, m) => s + m.paid, 0), byMonth };
}

// ── Health of a saved pick (shown on the admin page) ────────────────────────

export interface SavedHealth { ok: boolean; problems: string[]; names: string[] }

/** Flags a confirmed pick whose calendar went inactive, was deleted in GHL, or had no appointments for 30 days. */
export async function savedCalendarHealth(locationId: string, ids: string[]): Promise<SavedHealth> {
  if (!ids.length || !locationId) return { ok: true, problems: [], names: [] };
  const rows = await query<{ calendar_id: string; name: string; is_active: boolean | null; missing: boolean; last_event: string | null }>(
    `SELECT c.calendar_id, c.name, c.is_active, (c.missing_in_ghl_at IS NOT NULL) AS missing,
            (SELECT to_char(MAX(start_time) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM ghl_appointments a
              WHERE a.location_id = c.location_id AND a.calendar_id = c.calendar_id AND NOT a.deleted
                AND a.status NOT IN ('cancelled', 'invalid') AND a.start_time < NOW()) AS last_event
       FROM ghl_calendars c WHERE c.location_id = $1 AND c.calendar_id = ANY($2)`,
    [locationId, ids]);
  const problems: string[] = [];
  for (const id of ids) {
    const r = rows.find(x => x.calendar_id === id);
    if (!r) { problems.push(`${id}: not in this GHL location`); continue; }
    if (r.missing) problems.push(`${r.name}: deleted in GHL`);
    else if (r.is_active === false) problems.push(`${r.name}: inactive in GHL`);
    else if (!r.last_event || Date.now() - Date.parse(r.last_event) > 30 * 86400000) problems.push(`${r.name}: no appointments in 30 days`);
  }
  return { ok: problems.length === 0, problems, names: rows.map(r => r.name) };
}

// ── Admin page rows ─────────────────────────────────────────────────────────

export interface BookingCalendarClientRow {
  id: string; name: string; scope: ScopeStatus;
  ghl_location_id: string; ghl_leads_tag: string; ghl_token_enc: string;
  booking_calendar_ids: string[]; booking_calendar_source: string;
  booking_calendar_name: string; booking_calendar_link: string;
  booking_platform: string; booking_calendar_synced_at: string | null;
}

export interface BookingCalendarOverview {
  id: string; name: string; scope: ScopeStatus; scopeLabel: string;
  source: string;
  /** Calendar comes from the tracker sheet (Lead Nurture Playbook Reference): shown, not editable here. */
  fromSheet: boolean;
  /** Sheet row whose calendar isn't among what detection would pick from the GHL cache (worth a look). */
  sheetDisagrees: boolean;
  editable: boolean;
  saved: { ids: string[]; names: string[] };
  health: SavedHealth | null;
  detection: DetectionResult | null;
  status: 'confirmed' | 'needs_review' | 'low_confidence' | 'stale' | 'skipped' | 'sheet' | 'out_of_scope';
  lastMonth: { month: string; total: number; paid: number; basis: 'saved' | 'suggested' } | null;
  timezone: string | null;
  /** What the tracker sheet last wrote to this client (empty when it isn't on the sheet). */
  tracker: { calendarName: string; platform: string; link: string; syncedAt: string | null } | null;
}

const SCOPE_STATUSES: ScopeStatus[] = ['in_scope', 'alloy', 'no_ghl', 'us_af', 'workout_anytime', 'cyclebar', 'omega', 'rollup'];

export async function loadBookingCalendarClients(clientId?: string): Promise<BookingCalendarClientRow[]> {
  const rows = await query<Omit<BookingCalendarClientRow, 'scope'> & { is_rollup: boolean }>(
    `SELECT id, name, is_rollup, COALESCE(ghl_location_id, '') AS ghl_location_id, COALESCE(ghl_leads_tag, '') AS ghl_leads_tag,
            COALESCE(ghl_token_enc, '') AS ghl_token_enc, booking_calendar_ids, booking_calendar_source,
            booking_calendar_name, booking_calendar_link, booking_platform,
            to_char(booking_calendar_synced_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS booking_calendar_synced_at
       FROM clients WHERE active = true ${clientId ? 'AND id = $1' : ''} ORDER BY name`,
    clientId ? [clientId] : []);
  return rows.map(r => ({ ...r, scope: scopeStatus(r) }));
}

/** Previous calendar month (YYYY-MM, first day, last day) in `tz`. */
function previousMonth(tz: string): { month: string; since: string; until: string } {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  let [y, m] = today.split('-').map(Number);
  m -= 1; if (m === 0) { m = 12; y -= 1; }
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, '0');
  return { month: `${y}-${mm}`, since: `${y}-${mm}-01`, until: `${y}-${mm}-${String(last).padStart(2, '0')}` };
}

/**
 * One client's row for the Booking calendars page. `resolveTz` returns the
 * GHL location's timezone (or null); detection itself needs no timezone.
 */
export async function buildBookingCalendarOverview(
  c: BookingCalendarClientRow, resolveTz: (c: BookingCalendarClientRow) => Promise<string | null>,
): Promise<BookingCalendarOverview> {
  const tracker = c.booking_calendar_source === 'sheet' || (c.scope === 'alloy' && (c.booking_calendar_name || c.booking_calendar_link))
    ? { calendarName: c.booking_calendar_name, platform: c.booking_platform, link: c.booking_calendar_link, syncedAt: c.booking_calendar_synced_at }
    : null;
  const base = { id: c.id, name: c.name, scope: c.scope, scopeLabel: SCOPE_LABEL[c.scope], source: c.booking_calendar_source || '', tracker };
  const reviewable = c.scope === 'in_scope' || (c.scope === 'alloy' && !!c.ghl_location_id);
  if (!reviewable) {
    return { ...base, fromSheet: false, sheetDisagrees: false, editable: false, saved: { ids: [], names: [] }, health: null, detection: null, status: 'out_of_scope', lastMonth: null, timezone: null };
  }
  const fromSheet = c.booking_calendar_source === 'sheet' && c.booking_calendar_ids.length > 0;
  const savedIds = c.booking_calendar_ids || [];
  const [detection, health] = await Promise.all([
    // Sheet rows too, so a sheet calendar the cache says isn't the booking one gets flagged.
    detectBookingCalendars(c),
    savedIds.length ? savedCalendarHealth(c.ghl_location_id, savedIds) : Promise.resolve(null),
  ]);
  let status: BookingCalendarOverview['status'];
  if (fromSheet) status = health && !health.ok ? 'stale' : 'sheet';
  else if (c.booking_calendar_source === 'skipped') status = 'skipped';
  else if (savedIds.length) status = health && !health.ok ? 'stale' : 'confirmed';
  else status = detection?.confidence === 'high' ? 'needs_review' : 'low_confidence';

  const countIds = savedIds.length ? savedIds : detection?.suggestedIds ?? [];
  let lastMonth: BookingCalendarOverview['lastMonth'] = null;
  let timezone: string | null = null;
  if (countIds.length) {
    timezone = await resolveTz(c).catch(() => null);
    const pm = previousMonth(timezone || 'America/New_York');
    const n = await countCalendarBookings({ ...c, booking_calendar_ids: countIds }, pm.since, pm.until, timezone || 'America/New_York');
    lastMonth = { month: pm.month, total: n.total, paid: n.paid, basis: savedIds.length ? 'saved' : 'suggested' };
  }
  return {
    ...base, fromSheet, editable: !fromSheet,
    sheetDisagrees: fromSheet && !!detection?.suggestedIds.length && !savedIds.some(id => detection.suggestedIds.includes(id)),
    saved: { ids: savedIds, names: health?.names ?? (fromSheet ? [c.booking_calendar_name] : []) },
    health, detection, status, lastMonth, timezone,
  };
}

export function scopeOrder(s: ScopeStatus): number { return SCOPE_STATUSES.indexOf(s); }

/**
 * Saves a reviewed pick. `calendarIds` must belong to the client's GHL location
 * (checked against the cache). Empty list + skip = "reviewed, no booking calendar".
 */
export async function saveBookingCalendars(
  c: BookingCalendarClientRow, input: { calendarIds: string[]; skip?: boolean },
): Promise<{ ok: true; source: string; ids: string[] } | { ok: false; error: string }> {
  if (c.booking_calendar_source === 'sheet' && c.booking_calendar_ids.length) {
    return { ok: false, error: 'This location takes its calendar from the tracker sheet (Lead Nurture Playbook Reference). Change it in the sheet.' };
  }
  if (!(c.scope === 'in_scope' || c.scope === 'alloy')) return { ok: false, error: `Not reviewed here: ${SCOPE_LABEL[c.scope]}.` };
  const ids = Array.from(new Set((input.calendarIds || []).map(s => String(s).trim()).filter(Boolean))).slice(0, 20);
  if (input.skip) {
    await query(`UPDATE clients SET booking_calendar_ids = '{}', booking_calendar_source = 'skipped' WHERE id = $1`, [c.id]);
    return { ok: true, source: 'skipped', ids: [] };
  }
  if (!ids.length) {
    await query(`UPDATE clients SET booking_calendar_ids = '{}', booking_calendar_source = '' WHERE id = $1`, [c.id]);
    return { ok: true, source: '', ids: [] };
  }
  const known = await query<{ calendar_id: string }>(
    `SELECT calendar_id FROM ghl_calendars WHERE location_id = $1 AND calendar_id = ANY($2)`, [c.ghl_location_id, ids]);
  const unknown = ids.filter(id => !known.some(k => k.calendar_id === id));
  if (unknown.length) return { ok: false, error: `Not a calendar of this GHL location: ${unknown.join(', ')}` };
  const detection = await detectBookingCalendars(c);
  const same = detection.suggestedIds.length === ids.length && ids.every(id => detection.suggestedIds.includes(id));
  const source = same ? 'detected' : 'manual';
  await query(`UPDATE clients SET booking_calendar_ids = $2, booking_calendar_source = $3 WHERE id = $1`, [c.id, ids, source]);
  return { ok: true, source, ids };
}
