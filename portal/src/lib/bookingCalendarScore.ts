// Pure scoring for booking-calendar detection (no database import, so scripts
// and tests can run it on rows they load themselves). Data loading and saving
// live in lib/bookingCalendarDetect.ts.
import { parseLeadsTags, parseExcludedLeadsTags } from './ghl';

export type BookingCalendarSource = '' | 'sheet' | 'detected' | 'manual' | 'skipped';
export type ScopeStatus = 'in_scope' | 'alloy' | 'no_ghl' | 'us_af' | 'workout_anytime' | 'cyclebar' | 'omega' | 'rollup';

export interface ScopeClient { name: string; is_rollup: boolean; ghl_location_id: string | null }

const US_STATES = 'AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC';
const US_SUFFIX = new RegExp(`(?:,|\\s)\\s*(?:${US_STATES})\\s*$`, 'i');

/** Why a client is (or isn't) reviewed on the Booking calendars page. */
export function scopeStatus(c: ScopeClient): ScopeStatus {
  const n = c.name || '';
  if (c.is_rollup) return 'rollup';
  if (/omega/i.test(n)) return 'omega';
  if (/workout anytime/i.test(n)) return 'workout_anytime';
  if (/cycle\s*bar/i.test(n)) return 'cyclebar';
  // US Anytime Fitness has no GHL; the Canadian clubs (… BC) do and stay in scope.
  if (/anytime fitness|^AF\b/i.test(n) && US_SUFFIX.test(n)) return 'us_af';
  if (/^alloy/i.test(n)) return 'alloy';
  if (!(c.ghl_location_id || '').trim()) return 'no_ghl';
  return 'in_scope';
}

export const SCOPE_LABEL: Record<ScopeStatus, string> = {
  in_scope: 'In scope',
  alloy: 'Alloy (tracker sheet)',
  no_ghl: 'No GHL connection',
  us_af: 'US Anytime Fitness (no CRM access)',
  workout_anytime: 'Workout Anytime (no CRM access)',
  cyclebar: 'CycleBar (no CRM access)',
  omega: 'Omega (no CRM access)',
  rollup: 'Rollup dashboard',
};

// ── Detection ───────────────────────────────────────────────────────────────

const TITLE_BOOKING = /intro|call with|consult|starting point|\bsps\b|free (session|class|workout|trial)|trial|tour|assessment|discovery|first (session|visit|class)|appointment booked/i;
const NAME_STAFF = /do not (use|touch)|\[do not|staff|shift|meeting|internal|coach(ing)?\b|availability|block|team|payroll|admin|integration|class schedule|personal training session|pt session/i;
/**
 * An "In-Person" calendar next to a call calendar is the visit after the call:
 * SPS, not an intro call (Bradley, 2027-01-02, F45 St. Michael Albertville).
 * A club that confirms it as its booking calendar still counts it as bookings.
 */
export const isInPersonCalendar = (name: string) => /\bin[-\s]?person\b/i.test(name);
const STALE_DAYS = 60;
const MIN_PEOPLE = 5;
const MIN_LEAD_SHARE = 0.4;

export interface CalendarScore {
  calendarId: string;
  name: string;
  active: boolean | null;
  missingInGhl: boolean;
  events: number;
  people: number;
  leadPeople: number;
  leadShare: number;          // 0..1
  titleShare: number;         // share of events whose title looks like a booking
  medianMinutes: number | null;
  topContactShare: number;    // share of events on the single busiest contact
  noContactShare: number;     // share of events with no contact (blocked slots)
  lastEvent: string | null;   // ISO
  staffReasons: string[];
  stale: boolean;
  suggested: boolean;
  reason: string;
  sampleTitles: string[];     // names masked to initials
  breakdown: LeadBreakdown;
}

/** Why `leadPeople` is what it is: which Leads Tag variants matched, and what the other people carry. */
export interface LeadBreakdown {
  /** 'tag' = Leads Tag rule; 'campaign' = no tag set, so ad attribution decides. */
  rule: 'tag' | 'campaign';
  matchedTags: { tag: string; people: number }[];
  /** Carried a Leads Tag but also an excluded ("!tag") one. */
  excluded: number;
  notLead: number;
  /** Most common tags among the people who aren't counted as ad leads. */
  notLeadTopTags: { tag: string; people: number }[];
  notLeadNoTags: number;
  /** Not counted, but GHL recorded an ad/campaign touch (possibly another agency's ads, or an untagged lead of ours). */
  notLeadWithCampaign: number;
  /** Booked contacts the GHL cache doesn't have (deleted in GHL, or not synced yet). */
  notInCache: number;
}

export interface DetectionResult {
  locationId: string;
  days: number;
  calendars: CalendarScore[];
  suggestedIds: string[];
  confidence: 'high' | 'low';
  note: string;
  /** The client's Leads Tag setting the ad-lead share was measured with ('' = none set). */
  leadsTag: string;
}

// Words that describe an appointment rather than a person; every other
// capitalised word in a title is treated as part of a name.
const TITLE_WORDS = new Set(('call calls with w intro introduction introductory consult consultation session sessions starting point sps free trial tour ' +
  'assessment discovery first visit class appointment appointments booked booking book meeting new member members personal training pt ' +
  'fitness gym strength workout and the for of at in on by to a an via phone zoom virtual in-person follow up follow-up check-in checkin ' +
  'evaluation eval orientation onboarding demo lesson private group dance studio boot camp bootcamp stretch medical exam email').split(' '));

/**
 * "Call with Jane Smith (555…)" -> "Call with J. S. (phone)"; "Victoria Makortoff" -> "V. M.".
 * Titles are often just the contact's name, so every word that isn't an
 * appointment word is cut to its initial, wherever it sits.
 */
export function maskTitle(title: string): string {
  const L = 'A-Za-z\u00C0-\u024F';
  const edges = new RegExp(`^[^${L}]+|[^${L}]+$`, 'g');
  const word = new RegExp(`^[${L}][${L}'’.-]*$`);
  return (title || '')
    .replace(/\(?\+?\d[\d\s().-]{6,}\d\)?/g, '(phone)')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '(email)')
    .split(/\s+/)
    .map(w => {
      const bare = w.replace(edges, '');
      if (!bare || !word.test(bare) || TITLE_WORDS.has(bare.toLowerCase())) return w;
      return w.replace(bare, `${bare[0].toUpperCase()}.`);
    })
    .join(' ')
    .slice(0, 80);
}

export interface LeadRule { include: string[]; exclude: string[] }
export function leadRule(leadsTag: string): LeadRule {
  return { include: parseLeadsTags(leadsTag || ''), exclude: parseExcludedLeadsTags(leadsTag || '') };
}
/** Our ad lead: carries the Leads Tag (minus "!tag" exclusions); with no tag set, came in through a tracked campaign. */
export function isOurLead(rule: LeadRule, tags: string[], hasCampaign: boolean): boolean {
  const lower = tags.map(t => t.toLowerCase());
  if (rule.exclude.length && lower.some(t => rule.exclude.includes(t))) return false;
  if (rule.include.length) return lower.some(t => rule.include.includes(t));
  return hasCampaign;
}

/** What the GHL cache says about one booked contact, against the client's Leads Tag rule. */
export interface LeadInfo { lead: boolean; matched: string[]; excluded: boolean; tags: string[]; hasCampaign: boolean }
export function classifyLead(rule: LeadRule, tags: string[], hasCampaign: boolean): LeadInfo {
  const lower = tags.map(t => t.toLowerCase());
  const matched = rule.include.filter(t => lower.includes(t));
  const excluded = rule.exclude.length > 0 && lower.some(t => rule.exclude.includes(t));
  return { lead: isOurLead(rule, tags, hasCampaign), matched, excluded: excluded && matched.length > 0, tags, hasCampaign };
}

export interface CalendarRow { calendar_id: string; name: string; is_active: boolean | null; missing: boolean }
export interface EventRow { calendar_id: string; contact_id: string; title: string; status: string; start_time: string; minutes: number | null }

function topCounts(lists: string[][], n: number): { tag: string; people: number }[] {
  const m = new Map<string, number>();
  for (const l of lists) for (const t of Array.from(new Set(l.map(x => x.trim()).filter(Boolean)))) m.set(t, (m.get(t) ?? 0) + 1);
  return Array.from(m.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([tag, people]) => ({ tag, people }));
}

/** Scores every calendar of a location from its recent appointments; `lead` = contact_id -> what the cache knows about that contact. */
export function scoreCalendars(locationId: string, days: number, cals: CalendarRow[], events: EventRow[], lead: Map<string, LeadInfo>, leadsTag = ''): DetectionResult {
  const ruleKind: LeadBreakdown['rule'] = leadRule(leadsTag).include.length ? 'tag' : 'campaign';
  const byCal = new Map<string, EventRow[]>();
  for (const e of events) { const a = byCal.get(e.calendar_id) ?? []; a.push(e); byCal.set(e.calendar_id, a); }
  const now = Date.now();
  const calendars: CalendarScore[] = cals.map(c => {
    const ev = (byCal.get(c.calendar_id) ?? []).filter(e => e.status !== 'cancelled' && e.status !== 'invalid');
    const people = new Set(ev.map(e => e.contact_id).filter(Boolean));
    const ids = Array.from(people);
    const leadPeople = ids.filter(id => lead.get(id)?.lead).length;
    const others = ids.filter(id => !lead.get(id)?.lead);
    const known = others.map(id => lead.get(id)).filter((x): x is LeadInfo => !!x);
    const breakdown: LeadBreakdown = {
      rule: ruleKind,
      matchedTags: topCounts(ids.map(id => lead.get(id)).filter(x => x?.lead).map(x => x!.matched), 10),
      excluded: known.filter(x => x.excluded).length,
      notLead: others.length,
      notLeadTopTags: topCounts(known.map(x => x.tags), 6),
      notLeadNoTags: known.filter(x => !x.tags.length).length,
      notLeadWithCampaign: known.filter(x => x.hasCampaign).length,
      notInCache: others.length - known.length,
    };
    const perContact = new Map<string, number>();
    for (const e of ev) if (e.contact_id) perContact.set(e.contact_id, (perContact.get(e.contact_id) ?? 0) + 1);
    const top = Math.max(0, ...Array.from(perContact.values()));
    const mins = ev.map(e => Number(e.minutes)).filter(m => Number.isFinite(m) && m > 0).sort((a, b) => a - b);
    const median = mins.length ? mins[Math.floor(mins.length / 2)] : null;
    const last = ev.reduce<string | null>((m, e) => (!m || e.start_time > m ? e.start_time : m), null);
    const s: CalendarScore = {
      calendarId: c.calendar_id, name: c.name, active: c.is_active, missingInGhl: c.missing,
      events: ev.length, people: people.size, leadPeople,
      leadShare: people.size ? leadPeople / people.size : 0,
      titleShare: ev.length ? ev.filter(e => TITLE_BOOKING.test(e.title || '') || TITLE_BOOKING.test(c.name)).length / ev.length : 0,
      medianMinutes: median !== null ? Math.round(median) : null,
      topContactShare: ev.length ? top / ev.length : 0,
      noContactShare: ev.length ? ev.filter(e => !e.contact_id).length / ev.length : 0,
      lastEvent: last,
      staffReasons: [], stale: false, suggested: false, reason: '',
      sampleTitles: Array.from(new Set(ev.map(e => maskTitle(e.title)).filter(Boolean))).slice(0, 3),
      breakdown,
    };
    if (NAME_STAFF.test(c.name)) s.staffReasons.push('name looks internal');
    if (s.medianMinutes !== null && s.medianMinutes > 120) s.staffReasons.push(`long blocks (median ${s.medianMinutes} min)`);
    if (ev.length >= 10 && s.topContactShare > 0.3) s.staffReasons.push(`${Math.round(s.topContactShare * 100)}% of events on one contact`);
    if (ev.length >= 10 && s.noContactShare > 0.5) s.staffReasons.push('mostly blocked slots (no contact)');
    s.stale = !last || now - Date.parse(last) > STALE_DAYS * 86400000;

    if (c.missing || c.is_active === false) s.reason = c.missing ? 'Deleted in GHL' : 'Inactive in GHL';
    else if (!ev.length) s.reason = `No appointments in the last ${days} days`;
    else if (isInPersonCalendar(c.name)) s.reason = 'In-person visits: counted as SPS, not as bookings';
    else if (s.staffReasons.length) s.reason = `Looks internal: ${s.staffReasons.join('; ')}`;
    else if (s.stale) s.reason = `No appointments in the last ${STALE_DAYS} days`;
    else if (s.people < MIN_PEOPLE) s.reason = `Only ${s.people} ${s.people === 1 ? 'person' : 'people'} booked`;
    else if (s.leadShare < MIN_LEAD_SHARE) s.reason = `Only ${Math.round(s.leadShare * 100)}% of people are our ad leads`;
    else { s.suggested = true; s.reason = `${Math.round(s.leadShare * 100)}% of ${s.people} people are our ad leads`; }
    return s;
  }).sort((a, b) => Number(b.suggested) - Number(a.suggested) || b.leadPeople - a.leadPeople || b.events - a.events);

  const picks = calendars.filter(c => c.suggested);
  let confidence: 'high' | 'low' = 'low';
  let note = '';
  if (picks.length === 1) {
    // Internal / in-person / deleted / inactive calendars aren't real alternatives.
    const runnerUp = calendars.find(c => !c.suggested && c.leadPeople > 0 && !isInPersonCalendar(c.name) && !c.staffReasons.length && !c.missingInGhl && c.active !== false);
    confidence = !runnerUp || runnerUp.leadPeople < picks[0].leadPeople * 0.5 ? 'high' : 'low';
    note = confidence === 'high' ? 'One clear booking calendar.' : `Check ${runnerUp!.name}: it also has ${runnerUp!.leadPeople} ad leads.`;
  } else if (picks.length === 2 && picks.some(p => /intro|call|consult/i.test(p.name)) && picks.some(p => /session|sps|starting point|trial|assessment/i.test(p.name))) {
    confidence = 'high';
    note = 'Intro call + session pair.';
  } else if (picks.length > 1) {
    note = `${picks.length} calendars qualify; confirm which ones are bookings.`;
  } else {
    const best = calendars.find(c => c.leadPeople > 0 && !c.missingInGhl && c.active !== false);
    note = best ? `No calendar passes the checks; closest is ${best.name} (${best.reason.toLowerCase()}).` : 'No ad leads booked on any calendar in this window.';
  }
  return { locationId, days, calendars, suggestedIds: picks.map(p => p.calendarId), confidence, note, leadsTag };
}
