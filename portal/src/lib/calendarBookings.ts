// Bookings (intro calls) and SPS (Starting Point Sessions) for the client
// dashboard's two calendar cards. Same counting as the Alloy GMN monthly
// report, so a full month matches the published report:
//   - an appointment counts on its own date (not when the contact was created
//     or when it was booked); cancelled ones count, the booking happened;
//   - one per person per month: a cancel + rebook in the same month is one;
//   - staff / internal calendar entries are left out;
//   - Paid = Leads Tag (or a "<tag> …" variant), our Meta campaign, or one of
//     our ad forms. Total = paid + everyone else.
// Reads ONLY the GHL cache (lib/ghlCache.ts, refreshed nightly): no GHL calls.
import { query } from './db';
import { parseLeadsTags, parseExcludedLeadsTags, parseExcludedContactIds } from './ghl';

const STAFF_EMAIL = /@(teamalloy\.com|alloypersonaltraining\.com|highspeed\.media)$/i;
const INTERNAL = /shift|q&a|quarterly|\bl10\b|last day|meeting|google meet|office|payroll|dentist|review|presentation|coming to visit|interview|check in|webinar|fb access|landshark|oil change|soccer|expo|tabling|chamber|summit|book nothing|buffer|stopping by|unavailable/i;
const SPS_CAL = /start|sps|point/i;
const CALL_CAL = /call|intro|discovery/i;
const SPS_TITLE = /^\s*sps\b|starting point session/i;

/** Is this appointment a Starting Point Session? From the calendar name, or the title on a call calendar that holds both. */
export function isSps(calendarName: string, title: string): boolean {
  if (/starting point session calendar/i.test(calendarName)) return true;
  if (/personal calendar/i.test(calendarName)) return false;
  if (SPS_CAL.test(calendarName)) return true;
  return CALL_CAL.test(calendarName) && SPS_TITLE.test(title);
}

export type SpsCardsMode = 'off' | 'coach' | 'all';
/** 'coach' = only our staff viewing the dashboard as the client, never the client's own login. */
export function canSeeSpsCards(mode: string | null | undefined, viewedByStaff: boolean): boolean {
  return mode === 'all' || (mode === 'coach' && viewedByStaff);
}

export interface CalendarBookingRow {
  name: string; email: string; phone: string;
  day: string;            // YYYY-MM-DD, appointment date
  calendar: string; status: string; cancelled: boolean;
  paid: boolean;
  repeat: boolean;        // same person again in the same month: listed, not counted
}
export interface CalendarBookingSet {
  /** null = nothing to count from: no booking calendar set, or no SPS recorded in these months. */
  paid: number | null; total: number | null;
  rows: CalendarBookingRow[];
}
export interface CalendarBookings {
  /** False until the nightly GHL copy has run once for this location. */
  synced: boolean;
  bookings: CalendarBookingSet; sps: CalendarBookingSet;
}

interface EventRec { contact_id: string; title: string; status: string; day: string; calendar_id: string; cal: string }
interface ContactRec {
  contact_id: string; first_name: string; last_name: string; email: string; phone: string; tags: string[];
  campaigns: string[]; ads: string[]; forms: string[];
}

// Words that never name a person: "Alloy Personal Training Intro Call" is a
// generic title, not a lead (it once collapsed 50 Billings bookings into one).
const GENERIC = /\b(alloy|personal|training|fitness|gym|intro|introduction|introductory|discovery|call|calls|consult|consultation|free|starting|point|session|sps|appointment|booking|booked|book|your|schedule|with|w|a|an|the|and|for|of|at|in|on|to|by|via|phone|zoom|new|lead|client|member)\b/gi;
const namesPerson = (s: string) => /[a-z]{2}/i.test(s.replace(GENERIC, ' '));
const lower = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const noPhone = (s: string) => s.replace(/\(?\+?\d[\d\s().-]{6,}\)?/g, '').trim();
const EMPTY: CalendarBookingSet = { paid: null, total: null, rows: [] };

async function loadContacts(loc: string): Promise<ContactRec[]> {
  return query<ContactRec>(
    `SELECT c.contact_id, c.first_name, c.last_name, c.email, c.phone, c.tags,
            array_remove(ARRAY[c.attribution->>'campaignId', c.attribution->>'campaign', c.last_attribution->>'campaignId', c.last_attribution->>'campaign'], NULL) AS campaigns,
            array_remove(ARRAY[c.attribution->>'adId', c.last_attribution->>'adId'], NULL) AS ads,
            array_remove(ARRAY[c.attribution->>'mediumId', c.last_attribution->>'mediumId'] || COALESCE(s.forms, '{}'), NULL) AS forms
       FROM ghl_contacts c
       LEFT JOIN (SELECT contact_id, array_agg(DISTINCT form_id) AS forms FROM ghl_form_submissions
                   WHERE location_id = $1 AND form_id <> '' GROUP BY 1) s ON s.contact_id = c.contact_id
      WHERE c.location_id = $1`, [loc]);
}

/** Which of these Meta campaign / ad ids are ours (present in the synced insights of any agency account). */
async function ourMetaIds(campaigns: string[], ads: string[]): Promise<{ campaigns: Set<string>; ads: Set<string> }> {
  const accounts = `ARRAY(SELECT account_id FROM agency_meta_sync_state)`;
  const [c, a] = await Promise.all([
    campaigns.length ? query<{ id: string }>(`SELECT DISTINCT campaign_id AS id FROM meta_daily_insights WHERE account_id = ANY(${accounts}) AND campaign_id = ANY($1)`, [campaigns]) : [],
    ads.length ? query<{ id: string }>(`SELECT DISTINCT entity_id AS id FROM meta_daily_insights WHERE account_id = ANY(${accounts}) AND level = 'ad' AND entity_id = ANY($1)`, [ads]) : [],
  ]);
  return { campaigns: new Set(c.map(r => r.id)), ads: new Set(a.map(r => r.id)) };
}

export async function getCalendarBookings(
  client: { locationId: string; leadsTag: string; bookingCalendarIds: string[] },
  since: string, until: string, timezone: string,
): Promise<CalendarBookings> {
  const loc = client.locationId.trim();
  const [state] = loc ? await query<{ ok: boolean }>(
    `SELECT appointments_synced_at IS NOT NULL AS ok FROM ghl_cache_state WHERE location_id = $1`, [loc]) : [];
  if (!state?.ok) return { synced: false, bookings: EMPTY, sps: EMPTY };

  // Whole calendar months around the range: tells "0 in these days" apart from
  // "this club records no SPS" (N/A).
  const events = await query<EventRec>(
    `SELECT a.contact_id, a.title, a.status, a.calendar_id, COALESCE(k.name, '') AS cal,
            to_char(a.start_time AT TIME ZONE $4, 'YYYY-MM-DD') AS day
       FROM ghl_appointments a
       LEFT JOIN ghl_calendars k ON k.location_id = a.location_id AND k.calendar_id = a.calendar_id
      WHERE a.location_id = $1 AND NOT a.deleted
        AND a.start_time >= (date_trunc('month', $2::date)::timestamp AT TIME ZONE $4)
        AND a.start_time <  ((date_trunc('month', $3::date) + INTERVAL '1 month')::timestamp AT TIME ZONE $4)
      ORDER BY a.start_time, a.event_id`, [loc, since, until, timezone]);

  const calendarIds = new Set(client.bookingCalendarIds.filter(Boolean));
  const spsEvents = events.filter(e => isSps(e.cal, e.title || ''));
  const callEvents = events.filter(e => calendarIds.has(e.calendar_id) && !isSps(e.cal, e.title || ''));
  if (!spsEvents.length && !callEvents.length) {
    return { synced: true, bookings: calendarIds.size ? { paid: 0, total: 0, rows: [] } : EMPTY, sps: EMPTY };
  }

  const [contacts, calendars] = await Promise.all([
    loadContacts(loc),
    query<{ calendar_id: string }>(`SELECT calendar_id FROM ghl_calendars WHERE location_id = $1`, [loc]),
  ]);
  // GHL stores a booking widget's CALENDAR id in the same field as a form id, so
  // a calendar mostly used by our leads passes as "our form" (as in the report).
  const allCalendars = new Set(calendars.map(c => c.calendar_id));
  for (const c of contacts) c.forms = c.forms.filter(Boolean);
  const byId = new Map(contacts.map(c => [c.contact_id, c]));
  const uniq = (l: string[]) => Array.from(new Set(l.filter(x => /^\d{10,}$/.test(x))));
  const ours = await ourMetaIds(uniq(contacts.flatMap(c => c.campaigns)), uniq(contacts.flatMap(c => c.ads)));

  const include = parseLeadsTags(client.leadsTag), exclude = parseExcludedLeadsTags(client.leadsTag);
  const excludedIds = parseExcludedContactIds(client.leadsTag);
  const isTagged = (c: ContactRec) => c.tags.some(t => { const l = t.toLowerCase().trim(); return include.some(b => l === b || l.startsWith(`${b} `)); });
  const hasOurCampaign = (c: ContactRec) => c.campaigns.some(x => ours.campaigns.has(x)) || c.ads.some(x => ours.ads.has(x));

  // Our ad forms: at least 3 people, 60%+ of them tagged or from our campaigns.
  const forms = new Map<string, { people: number; tagged: number; ours: number }>();
  for (const c of contacts) for (const f of Array.from(new Set(c.forms))) {
    const x = forms.get(f) ?? { people: 0, tagged: 0, ours: 0 };
    x.people++; if (isTagged(c)) x.tagged++; if (c.campaigns.some(y => ours.campaigns.has(y))) x.ours++;
    forms.set(f, x);
  }
  const isOurForm = (f: string) => { const x = forms.get(f); return !!x && x.people >= 3 && Math.max(x.tagged, x.ours) / x.people >= 0.6; };
  const isExcluded = (c: ContactRec) => excludedIds.has(c.contact_id) || c.tags.some(t => exclude.includes(t.toLowerCase().trim()));
  // …but it can't claim someone who came in through another agency's campaign
  // (Fox Valley and Towson also run "GMM" ads into the same calendar).
  const otherCampaign = (c: ContactRec) => c.campaigns.some(x => x && !ours.campaigns.has(x)) || c.tags.some(t => /^gmm\b/i.test(t.trim()));
  const isPaid = (c: ContactRec) => !isExcluded(c) && (isTagged(c) || hasOurCampaign(c)
    || c.forms.some(f => isOurForm(f) && !(allCalendars.has(f) && otherCampaign(c))));

  // Coaches sometimes book the slot on themselves and name the lead in the title.
  const named = contacts
    .filter(c => c.first_name.trim().length > 1 && c.last_name.trim().length > 1)
    .map(c => ({ c, key: `${c.first_name.trim()} ${c.last_name.trim()}`.toLowerCase() }))
    .sort((a, b) => b.key.length - a.key.length);

  const resolve = (e: EventRec): Omit<CalendarBookingRow, 'repeat'> | null => {
    const title = (e.title || '').trim(), t = title.toLowerCase();
    const base = { day: e.day, calendar: e.cal || 'Unknown calendar', status: e.status, cancelled: e.status === 'cancelled' || e.status === 'invalid' };
    let c = byId.get(e.contact_id);
    const first = (c?.first_name || '').trim().toLowerCase();
    if (title && !INTERNAL.test(title) && (!first || !t.includes(first))) {
      const match = named.find(n => t.includes(n.key));
      if (match) c = match.c;
      else if (first && /\b(w\/|with|sps|call)\b/i.test(title)) {
        const person = noPhone(title.replace(/^.*?\b(?:w\/|\/w|with)\s*/i, '').replace(/^\s*sps\s*[-:]?\s*/i, ''));
        // Named lead isn't a GHL contact: a real booking, but nothing ties it to our ads.
        if (namesPerson(person) && !person.toLowerCase().includes(first)) return { ...base, name: person, email: '', phone: '', paid: false };
      }
    }
    if (c && isExcluded(c)) return null;
    const paid = !!c && isPaid(c);
    const name = c ? `${c.first_name} ${c.last_name}`.trim() : '';
    const staff = !name || STAFF_EMAIL.test(c?.email || '') || !!c?.tags.some(x => x.toLowerCase() === 'exclude') || INTERNAL.test(title);
    if (!paid && staff) return null;
    return { ...base, name: name || title || 'Unknown', email: c?.email || '', phone: c?.phone || '', paid };
  };

  const build = (list: EventRec[]): CalendarBookingSet => {
    const people = new Map<string, boolean>();
    const rows: CalendarBookingRow[] = [];
    for (const e of list) {
      if (e.day < since || e.day > until) continue;
      const r = resolve(e);
      if (!r) continue;
      const key = `${e.day.slice(0, 7)}|${lower(r.name)}`;
      rows.push({ ...r, repeat: people.has(key) });
      people.set(key, (people.get(key) ?? false) || r.paid);
    }
    return { total: people.size, paid: Array.from(people.values()).filter(Boolean).length, rows: rows.reverse() };
  };

  return {
    synced: true,
    bookings: calendarIds.size ? build(callEvents) : EMPTY,
    sps: spsEvents.length ? build(spsEvents) : EMPTY,
  };
}
