// Fulfillment sheet rules (user, 2026-12-29). Pure: no db, no network, so the page
// and the server share them and they can be checked on their own.
//   Call order: red → yellow → green by cost per lead (lib/coach/cplBands.ts),
//   then the launches from Monday through Sunday of the current week.
import { addDays, parseDay } from '@/lib/coach/dateRange';
import { cplBand, type CplBand } from '@/lib/coach/cplBands';

export type Tier = CplBand | 'none';
export interface DayRange { since: string; until: string }

/**
 * Days the monday spend/CPL covers when it was updated on `day`: the ad week
 * starts Friday and runs through the day before. On a Friday that is the full
 * Friday–Thursday week that just ended. (Checked against the Fulfillment
 * sheet's 12/18, 12/22 and 12/28 tabs.)
 */
export function spendDays(day: string): DayRange {
  const until = addDays(day, -1);
  let since = until;
  while (parseDay(since).getUTCDay() !== 5) since = addDays(since, -1);
  return { since, until };
}

/** The Sunday–Saturday calendar week holding `day` (GHL's week view). */
export function calendarWeek(day: string): DayRange {
  const since = addDays(day, -parseDay(day).getUTCDay());
  return { since, until: addDays(since, 6) };
}

/** Monday–Sunday week holding `day`: the launches reviewed on the call. */
export function launchWeek(day: string): DayRange {
  const since = addDays(day, -((parseDay(day).getUTCDay() + 6) % 7));
  return { since, until: addDays(since, 6) };
}

/** No spend = no tier. With spend and no leads, monday puts the spend itself in the CPL column. */
export function tierOf(name: string, cpl: number | null, spend: number | null): Tier {
  if (!spend || spend <= 0) return 'none';
  return cplBand(name, cpl && cpl > 0 ? cpl : spend);
}

// ── Calendars ──
const SPS = /starting point|\bsps\b/i;
const CALL = /\bcall\b|booking/i;
export const isSpsCalendar = (name: string) => SPS.test(name);
/** For clubs whose booking calendar isn't confirmed yet: call/booking calendars, never SPS ones. */
export const looksLikeBookingCalendar = (name: string) => CALL.test(name) && !SPS.test(name);

export interface OpenHours { daysOfTheWeek?: number[]; hours?: { openHour?: number; openMinute?: number; closeHour?: number; closeMinute?: number }[] }

/** Weekly open hours across a club's booking calendars (overlaps counted once). 0 = Sunday. */
export function weeklyHours(calendars: OpenHours[][]): { monFri: number; weekend: number } | null {
  const byDay = new Map<number, [number, number][]>();
  for (const o of calendars.flat()) for (const d of o.daysOfTheWeek || []) for (const h of o.hours || []) {
    const from = (h.openHour || 0) * 60 + (h.openMinute || 0), to = (h.closeHour || 0) * 60 + (h.closeMinute || 0);
    if (to > from) byDay.set(d, [...(byDay.get(d) || []), [from, to]]);
  }
  if (!byDay.size) return null;
  let monFri = 0, weekend = 0;
  byDay.forEach((spans, day) => {
    let end = -1, mins = 0;
    for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
      if (to <= end) continue;
      mins += to - Math.max(from, end); end = to;
    }
    if (day >= 1 && day <= 5) monFri += mins; else weekend += mins;
  });
  return { monFri: Math.round(monFri / 0.6) / 100, weekend: Math.round(weekend / 0.6) / 100 };
}

// ── Matching monday names to dashboards ──
const REGIONS = new Set('al ak az ar ca co ct dc de fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm ny nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi wy bc ab sk mb on qc ns nb canada'.split(' '));
const norm = (s: string) => s.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\bpersonal training\b/g, ' ').trim().replace(/\s+/g, ' ');
function splitRegion(name: string): { base: string; region: string } {
  const w = norm(name).split(' ');
  let region = '';
  while (w.length > 1 && REGIONS.has(w[w.length - 1])) region = w.pop()!;
  return { base: w.join(' '), region };
}

/**
 * The active dashboard for a monday club, or null. Same name first; else the
 * same name with the state left off on one side. Two candidates, or two
 * different states, is "no match": never guessed.
 */
export function matchClub<T extends { name: string }>(name: string, clients: T[]): T | null {
  const same = clients.filter(c => norm(c.name) === norm(name));
  if (same.length) return same.length === 1 ? same[0] : null;
  const me = splitRegion(name);
  const near = clients.filter(c => { const o = splitRegion(c.name); return o.base === me.base && (!o.region || !me.region); });
  return near.length === 1 ? near[0] : null;
}

const COMMON = new Set('alloy anytime fitness the gym club studio studios training personal center centre athletic north south east west and google ads park city road'.split(' '));
/** Clubs sharing a distinctive word with `name`: a hint for a person, never a match. */
export function similarClubs<T extends { name: string }>(name: string, clients: T[], max = 3): T[] {
  const words = (s: string) => splitRegion(s).base.split(' ').filter(w => w.length > 3 && !COMMON.has(w));
  const mine = new Set(words(name));
  return clients.filter(c => words(c.name).some(w => mine.has(w))).slice(0, max);
}

// A contact with this many appointments in one period is a placeholder used to
// block time off, not a lead (Alloy Fox Valley: one contact 11 times in a week).
export const BLOCKED_TIME_MIN = 5;

/** People in a list of appointments' contact IDs: each counts once, blocked-off time not at all. */
export function countedPeople(contactIds: string[]): string[] {
  const times = new Map<string, number>();
  for (const id of contactIds) times.set(id, (times.get(id) ?? 0) + 1);
  return Array.from(times).filter(([, n]) => n < BLOCKED_TIME_MIN).map(([id]) => id);
}
export const distinctPeople = (contactIds: string[]): number => countedPeople(contactIds).length;
