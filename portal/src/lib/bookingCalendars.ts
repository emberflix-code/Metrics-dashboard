// Syncs the Lead Nurture Playbook Reference sheet (Account Name | Status |
// Calendar Name | Platform | Calendar Link | …) onto clients.booking_calendar_*.
// The sheet covers Alloy and other GHL clubs (Canadian AF, F45, Title Boxing…).
//
// The sheet names locations loosely ("Alloy Middleton", "Alloy NorthPointe",
// "Alloy Personal Training Bonney Lake") while client names are the dashboard
// names ("Alloy Personal Training - Middleton, WI"). Matching is by
// normalized tokens with the brand/“Personal Training” noise and trailing
// state removed, Alloy rows against Alloy dashboards and other rows against
// other dashboards; anything ambiguous is reported, never guessed.
import { query } from './db';
import { scopeStatus } from './bookingCalendarScore';

// Lead Nurture Playbook Reference (replaced the Nurture Team sheet 1JFVzMk… on 2026-12-23).
export const BOOKING_CALENDAR_SHEET_ID = '1RksDsCG3fJ_IAtROvgeKnjVyQsuq-FoFKHzrPJsbAKI';
export const BOOKING_CALENDAR_SHEET_GID = '0';

export interface CalendarSheetRow {
  location: string; calendarName: string; platform: string; link: string;
  /** The sheet's own Status column (ACTIVE / INACTIVE / ''). */
  sheetStatus: string;
  instructions: string; notes: string; timeZone: string; owner: string; lastUpdated: string;
}

// Minimal RFC 4180 CSV parser (gviz output quotes every cell).
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(c => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some(c => c.trim() !== '')) rows.push(row);
  return rows;
}

export async function fetchBookingCalendarSheet(sheetId = BOOKING_CALENDAR_SHEET_ID, gid = BOOKING_CALENDAR_SHEET_GID): Promise<CalendarSheetRow[]> {
  const url = `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv&gid=${gid}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Booking calendar sheet HTTP ${res.status}`);
  const rows = parseCsv(await res.text());
  if (rows.length === 0) return [];
  const header = rows[0].map(h => h.trim().toLowerCase().replace(/\s+/g, ' '));
  const idx = (...names: string[]) => header.findIndex(h => names.includes(h));
  const iLoc = idx('account name', 'location'), iCal = idx('calendar name'), iPlat = idx('platform'), iLink = idx('calendar link');
  const iStatus = idx('status'), iInstr = idx('special booking instructions'), iNotes = idx('lead nurture notes'),
    iTz = idx('time zone', 'timezone'), iOwner = idx('client success owner'), iUpd = idx('last updated');
  if (iLoc < 0 || iCal < 0) throw new Error(`Booking calendar sheet: expected "Account Name" and "Calendar Name" columns, got: ${rows[0].filter(Boolean).join(' | ')}`);
  const cell = (r: string[], i: number) => (i >= 0 ? (r[i] || '').trim() : '');
  return rows.slice(1)
    .map(r => {
      const link = cell(r, iLink);
      return {
        location: cell(r, iLoc), calendarName: cell(r, iCal), platform: cell(r, iPlat), link: /^https?:\/\//i.test(link) ? link : '',
        sheetStatus: cell(r, iStatus).toUpperCase(), instructions: cell(r, iInstr), notes: cell(r, iNotes),
        timeZone: cell(r, iTz), owner: cell(r, iOwner), lastUpdated: cell(r, iUpd),
      };
    })
    // Rows with no calendar at all are still listed (status 'nocalendar'), never synced.
    .filter(r => r.location);
}

const NOISE = new Set(['alloy', 'personal', 'training', 'pt', 'the', 'and', 'of']);
const STATES = new Set(['al','ak','az','ar','ca','co','ct','de','fl','ga','hi','id','il','in','ia','ks','ky','la','me','md','ma','mi','mn','ms','mo','mt','ne','nv','nh','nj','nm','ny','nc','nd','oh','ok','or','pa','ri','sc','sd','tn','tx','ut','vt','va','wa','wv','wi','wy','bc','ab','on','qc']);

/** Location name -> comparable token key ("Alloy Personal Training - Middleton, WI" -> "middleton"). */
export function locationKey(name: string): string {
  const tokens = name.toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim().split(/\s+/)
    .filter(t => t && !NOISE.has(t));
  // Trailing state abbreviation is address noise, not identity.
  while (tokens.length > 1 && STATES.has(tokens[tokens.length - 1])) tokens.pop();
  // "NorthPointe" vs "North Pointe", "St." vs "St" — compare without spaces.
  return tokens.join('');
}

/** Trailing state abbreviation of a location name, if any ("Alloy Rochester, MI" -> "mi"). */
export function locationState(name: string): string | null {
  const tokens = name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/);
  const last = tokens[tokens.length - 1];
  return tokens.length > 1 && STATES.has(last) ? last : null;
}

export interface CalendarSyncReport {
  /** calendarId '' = the sheet's calendar wasn't found in the GHL cache (detection takes over). */
  matched: { client: string; location: string; calendar: string; platform: string; calendarId: string }[];
  unmatched: string[];
  ambiguous: { location: string; candidates: string[] }[];
  /** Matched clients left alone because their calendars were confirmed in admin. */
  protected: string[];
  /** Sheet rows whose dashboard is an inactive client: left alone. */
  inactive: string[];
  /** Sheet rows with no calendar name or link yet. */
  noCalendar: string[];
  updated: number;
}

const PROTECTED_SOURCES = new Set(['detected', 'manual', 'skipped']);

/** GHL calendar ID at the end of a booking widget link (".../widget/booking/<id>"), or ''. */
export function calendarIdFromLink(link: string): string {
  return /\/booking\/([A-Za-z0-9]+)/.exec(link || '')?.[1] ?? '';
}

const calNameKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * Calendar ID for a tracker row: ".../widget/booking/<id>", ".../widget/bookings/<slug>"
 * looked up in the GHL cache, or (rows with no link, as most non-Alloy rows are)
 * the location's one calendar whose name is the sheet's calendar name.
 */
async function resolveCalendarId(clientId: string, link: string, calendarName: string): Promise<string> {
  const id = calendarIdFromLink(link);
  if (id) return id;
  const slug = /\/bookings\/([^/?#]+)/.exec(link || '')?.[1] ?? '';
  if (slug) {
    const [row] = await query<{ calendar_id: string }>(
      `SELECT g.calendar_id FROM ghl_calendars g JOIN clients c ON c.ghl_location_id = g.location_id
        WHERE c.id = $1 AND g.widget_slug = $2 AND g.missing_in_ghl_at IS NULL LIMIT 1`, [clientId, slug]);
    return row?.calendar_id ?? '';
  }
  const want = calNameKey(calendarName);
  if (!want) return '';
  const cals = await query<{ calendar_id: string; name: string; is_active: boolean | null }>(
    `SELECT g.calendar_id, g.name, g.is_active FROM ghl_calendars g JOIN clients c ON c.ghl_location_id = g.location_id
      WHERE c.id = $1 AND g.missing_in_ghl_at IS NULL`, [clientId]);
  let hits = cals.filter(c => calNameKey(c.name) === want);
  if (hits.length > 1) hits = hits.filter(c => c.is_active !== false);
  // Two calendars with the same name: don't guess, leave it to detection / admin.
  return hits.length === 1 ? hits[0].calendar_id : '';
}

/** One tracker-sheet row and the dashboard location it matched (shown on /admin/booking-calendars). */
export interface TrackerRowMatch extends CalendarSheetRow {
  /** nocalendar = the sheet row has no calendar name or link yet: shown, never synced. */
  status: 'matched' | 'protected' | 'unmatched' | 'ambiguous' | 'duplicate' | 'nocalendar';
  clientId: string | null;
  clientName: string | null;
  /** Whether the matched dashboard is an active client (inactive ones are shown, never synced). */
  clientActive: boolean | null;
  candidates: string[];
}

type MatchClient = { id: string; name: string; booking_calendar_source: string; active: boolean };
const isAlloyName = (n: string) => /^\s*alloy\b/i.test(n);

/** Reads the tracker sheet and matches each row to a dashboard client, active or not (no writes). */
export async function matchTrackerSheet(): Promise<TrackerRowMatch[]> {
  const [sheet, all] = await Promise.all([
    fetchBookingCalendarSheet(),
    // Inactive dashboards too, so a sheet row for a paused/ended client is
    // labelled as such instead of "no match"; the sync only writes active ones.
    // Clubs we have no CRM access to (US AF, Workout Anytime, CycleBar, Omega)
    // and rollups are never matched.
    query<MatchClient & { is_rollup: boolean; ghl_location_id: string }>(
      `SELECT id, name, booking_calendar_source, active, is_rollup, COALESCE(ghl_location_id, '') AS ghl_location_id FROM clients WHERE is_rollup = false`),
  ]);
  const eligible = all.filter(c => { const s = scopeStatus(c); return s === 'alloy' || s === 'in_scope' || s === 'no_ghl'; });
  // Alloy rows only match Alloy dashboards and other rows only other dashboards:
  // locationKey drops the "Alloy" brand, so "Title Boxing Columbia" must never
  // loosely land on "Alloy Columbia" (or the other way round).
  const pools = { alloy: eligible.filter(c => isAlloyName(c.name)), other: eligible.filter(c => !isAlloyName(c.name)) };
  const keyed = { alloy: new Map<string, MatchClient[]>(), other: new Map<string, MatchClient[]>() };
  for (const p of ['alloy', 'other'] as const) {
    for (const c of pools[p]) {
      const k = locationKey(c.name);
      const arr = keyed[p].get(k) ?? [];
      arr.push(c);
      keyed[p].set(k, arr);
    }
  }
  const seenClient = new Set<string>();
  const out: TrackerRowMatch[] = [];
  for (const row of sheet) {
    const pool = isAlloyName(row.location) ? 'alloy' : 'other';
    const clients = pools[pool];
    const k = locationKey(row.location);
    // A key this short ("fit", "pt") would loosely match half the client list.
    const looseOk = k.length >= 4;
    let candidates = keyed[pool].get(k) ?? [];
    // Loose match: the sheet key is contained in a client key or the other way
    // round ("westlosangeles" vs "westla" won't match; "tanqueverde" ⊂ "tanqueverdetuscon" will).
    const loose = () => (looseOk ? clients.filter(c => { const ck = locationKey(c.name); return ck.length >= 4 && (ck.includes(k) || k.includes(ck)); }) : []);
    if (candidates.length === 0) candidates = loose();
    else if (!candidates.some(c => c.active)) {
      // Only an old inactive dashboard has the exact name: a live dashboard that
      // matches loosely is the one the row is about.
      const liveLoose = loose().filter(c => c.active);
      if (liveLoose.length === 1) candidates = liveLoose;
    }
    if (candidates.length > 1) {
      // Same city in two states ("Alloy Rochester, NY" vs "Alloy Rochester, MI"): the state
      // is identity here, so keep only the client in the row's state when that leaves one.
      const st = locationState(row.location);
      const sameState = st ? candidates.filter(c => locationState(c.name) === st) : [];
      if (sameState.length === 1) candidates = sameState;
    }
    // An old inactive dashboard with the same name as the live one: the live one wins.
    if (candidates.length > 1) {
      const live = candidates.filter(c => c.active);
      if (live.length === 1) candidates = live;
    }
    // Several old dashboards, none active: the row is about an inactive client either way.
    const allInactive = candidates.length > 1 && candidates.every(c => !c.active);
    const base = { ...row, clientId: null, clientName: null, clientActive: allInactive ? false : null, candidates: candidates.map(c => c.name) };
    if (candidates.length === 0) { out.push({ ...base, status: 'unmatched' }); continue; }
    if (candidates.length > 1) { out.push({ ...base, status: 'ambiguous' }); continue; }
    const c = candidates[0];
    if (seenClient.has(c.id)) { out.push({ ...base, status: 'duplicate', clientId: c.id, clientName: c.name, clientActive: c.active }); continue; }
    seenClient.add(c.id);
    const matched = { ...base, clientId: c.id, clientName: c.name, clientActive: c.active };
    if (!row.calendarName && !row.link) { out.push({ ...matched, status: 'nocalendar' }); continue; }
    // A pick confirmed in admin (Booking calendars page) wins over the sheet.
    out.push({ ...matched, status: PROTECTED_SOURCES.has(c.booking_calendar_source) ? 'protected' : 'matched' });
  }
  return out;
}

/** Matches sheet rows to active clients and (unless dry) writes the calendar columns. */
export async function syncBookingCalendars(opts: { dry?: boolean } = {}): Promise<CalendarSyncReport> {
  const report: CalendarSyncReport = { matched: [], unmatched: [], ambiguous: [], protected: [], inactive: [], noCalendar: [], updated: 0 };
  for (const m of await matchTrackerSheet()) {
    if (m.status === 'nocalendar') { report.noCalendar.push(m.location); continue; }
    if (m.status === 'unmatched') { report.unmatched.push(m.location); continue; }
    if (m.status === 'ambiguous') { report.ambiguous.push({ location: m.location, candidates: m.candidates }); continue; }
    if (m.status === 'duplicate') { report.ambiguous.push({ location: m.location, candidates: [`${m.clientName} (already matched by another row)`] }); continue; }
    if (m.status === 'protected') { report.protected.push(m.clientName!); continue; }
    if (!m.clientActive) { report.inactive.push(m.clientName!); continue; }
    const calId = await resolveCalendarId(m.clientId!, m.link, m.calendarName);
    report.matched.push({ client: m.clientName!, location: m.location, calendar: m.calendarName, platform: m.platform, calendarId: calId });
    if (!opts.dry) {
      await query(
        `UPDATE clients SET booking_calendar_name = $2, booking_platform = $3, booking_calendar_link = $4, booking_calendar_synced_at = now(),
                booking_calendar_ids = CASE WHEN $5 = '' THEN '{}'::text[] ELSE ARRAY[$5] END, booking_calendar_source = 'sheet'
          WHERE id = $1`,
        [m.clientId, m.calendarName, m.platform, m.link, calId]
      );
      report.updated++;
    }
  }
  return report;
}
