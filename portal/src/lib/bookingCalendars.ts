// Syncs the marketing team's booking-calendar sheet (Location | Calendar
// Name | Platform | Calendar Link) onto clients.booking_calendar_*.
//
// The sheet names locations loosely ("Alloy Middleton", "Alloy NorthPointe",
// "Alloy Personal Training Bonney Lake") while client names are the dashboard
// names ("Alloy Personal Training - Middleton, WI"). Matching is by
// normalized tokens with the brand/“Personal Training” noise and trailing
// state removed; anything ambiguous is reported, never guessed.
import { query } from './db';

export const BOOKING_CALENDAR_SHEET_ID = '1JFVzMkEBqWsY157j3UsUk0mvbhde2h_Gx4_Auy0fURM';
export const BOOKING_CALENDAR_SHEET_GID = '0';

export interface CalendarSheetRow { location: string; calendarName: string; platform: string; link: string }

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
  const header = rows[0].map(h => h.trim().toLowerCase());
  const idx = (name: string) => header.findIndex(h => h === name);
  const iLoc = idx('location'), iCal = idx('calendar name'), iPlat = idx('platform'), iLink = idx('calendar link');
  if (iLoc < 0 || iCal < 0) throw new Error(`Booking calendar sheet: expected "Location" and "Calendar Name" columns, got: ${rows[0].filter(Boolean).join(' | ')}`);
  return rows.slice(1)
    .map(r => ({ location: (r[iLoc] || '').trim(), calendarName: (r[iCal] || '').trim(), platform: iPlat >= 0 ? (r[iPlat] || '').trim() : '', link: iLink >= 0 && /^https?:\/\//i.test((r[iLink] || '').trim()) ? (r[iLink] || '').trim() : '' }))
    .filter(r => r.location && r.calendarName);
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
  matched: { client: string; location: string; calendar: string; platform: string }[];
  unmatched: string[];
  ambiguous: { location: string; candidates: string[] }[];
  /** Matched clients left alone because their calendars were confirmed in admin. */
  protected: string[];
  /** Sheet rows whose dashboard is an inactive client: left alone. */
  inactive: string[];
  updated: number;
}

const PROTECTED_SOURCES = new Set(['detected', 'manual', 'skipped']);

/** GHL calendar ID at the end of a booking widget link (".../widget/booking/<id>"), or ''. */
export function calendarIdFromLink(link: string): string {
  return /\/booking\/([A-Za-z0-9]+)/.exec(link || '')?.[1] ?? '';
}

/** Calendar ID for a tracker link: ".../widget/booking/<id>", or ".../widget/bookings/<slug>" looked up in the GHL cache. */
async function resolveCalendarId(clientId: string, link: string): Promise<string> {
  const id = calendarIdFromLink(link);
  if (id) return id;
  const slug = /\/bookings\/([^/?#]+)/.exec(link || '')?.[1] ?? '';
  if (!slug) return '';
  const [row] = await query<{ calendar_id: string }>(
    `SELECT g.calendar_id FROM ghl_calendars g JOIN clients c ON c.ghl_location_id = g.location_id
      WHERE c.id = $1 AND g.widget_slug = $2 AND g.missing_in_ghl_at IS NULL LIMIT 1`, [clientId, slug]);
  return row?.calendar_id ?? '';
}

/** One tracker-sheet row and the dashboard location it matched (shown on /admin/booking-calendars). */
export interface TrackerRowMatch extends CalendarSheetRow {
  status: 'matched' | 'protected' | 'unmatched' | 'ambiguous' | 'duplicate';
  clientId: string | null;
  clientName: string | null;
  /** Whether the matched dashboard is an active client (inactive ones are shown, never synced). */
  clientActive: boolean | null;
  candidates: string[];
}

/** Reads the tracker sheet and matches each row to an Alloy client, active or not (no writes). */
export async function matchTrackerSheet(): Promise<TrackerRowMatch[]> {
  const [sheet, clients] = await Promise.all([
    fetchBookingCalendarSheet(),
    // Alloy only: the tracker sheet lists Alloy locations, and its loose name
    // match could otherwise land on another brand's club in the same city.
    // Inactive Alloy dashboards too, so a sheet row for a paused/ended client is
    // labelled as such instead of "no match"; the sync only writes active ones.
    query<{ id: string; name: string; booking_calendar_source: string; active: boolean }>(
      `SELECT id, name, booking_calendar_source, active FROM clients WHERE is_rollup = false AND name ILIKE 'alloy%'`),
  ]);
  const byKey = new Map<string, { id: string; name: string; booking_calendar_source: string; active: boolean }[]>();
  for (const c of clients) {
    const k = locationKey(c.name);
    const arr = byKey.get(k) ?? [];
    arr.push(c);
    byKey.set(k, arr);
  }
  const seenClient = new Set<string>();
  const out: TrackerRowMatch[] = [];
  for (const row of sheet) {
    const k = locationKey(row.location);
    let candidates = byKey.get(k) ?? [];
    // Loose match: the sheet key is contained in a client key or the other way
    // round ("westlosangeles" vs "westla" won't match; "tanqueverde" ⊂ "tanqueverdetuscon" will).
    const loose = () => clients.filter(c => { const ck = locationKey(c.name); return ck.includes(k) || k.includes(ck); });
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
    // A pick confirmed in admin (Booking calendars page) wins over the sheet.
    out.push({ ...base, status: PROTECTED_SOURCES.has(c.booking_calendar_source) ? 'protected' : 'matched', clientId: c.id, clientName: c.name, clientActive: c.active });
  }
  return out;
}

/** Matches sheet rows to active Alloy clients and (unless dry) writes the calendar columns. */
export async function syncBookingCalendars(opts: { dry?: boolean } = {}): Promise<CalendarSyncReport> {
  const report: CalendarSyncReport = { matched: [], unmatched: [], ambiguous: [], protected: [], inactive: [], updated: 0 };
  for (const m of await matchTrackerSheet()) {
    if (m.status === 'unmatched') { report.unmatched.push(m.location); continue; }
    if (m.status === 'ambiguous') { report.ambiguous.push({ location: m.location, candidates: m.candidates }); continue; }
    if (m.status === 'duplicate') { report.ambiguous.push({ location: m.location, candidates: [`${m.clientName} (already matched by another row)`] }); continue; }
    if (m.status === 'protected') { report.protected.push(m.clientName!); continue; }
    if (!m.clientActive) { report.inactive.push(m.clientName!); continue; }
    report.matched.push({ client: m.clientName!, location: m.location, calendar: m.calendarName, platform: m.platform });
    if (!opts.dry) {
      const calId = await resolveCalendarId(m.clientId!, m.link);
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
