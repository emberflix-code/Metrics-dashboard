// Weekly scorecard periods, on the board's US Eastern calendar.
// A week runs 7 days from a start weekday: Friday → Thursday by default (user
// decision 2026-12-23, matches the Fulfillment sheet), or any other start day a
// coach sets for themselves or a club (12-30, e.g. Sunday → Saturday). A coach
// can also pick custom dates (1–31 days) in the scorecard. Every period is
// compared with the same number of days just before it.
// Plain module (no db) so the browser can use it too.
import { addDays, boardToday, formatRangeLabel, parseDay } from '@/lib/coach/dateRange';

export interface ScorecardWeek { since: string; until: string; label: string }

/** 0 = Sunday … 6 = Saturday. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export const FRIDAY: Weekday = 5;
export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
export const MAX_CUSTOM_DAYS = 31;
const EARLIEST = '2024-01-01';
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isWeekday(n: unknown): n is Weekday {
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 6;
}

/** "Fri – Thu" for a start day. */
export function weekPatternLabel(start: Weekday): string {
  return `${WEEKDAY_NAMES[start].slice(0, 3)} – ${WEEKDAY_NAMES[(start + 6) % 7].slice(0, 3)}`;
}

function range(since: string, until: string): ScorecardWeek {
  return { since, until, label: formatRangeLabel(since, until) };
}

const dow = (day: string) => parseDay(day).getUTCDay();
const daysBetween = (a: string, b: string) => Math.round((parseDay(b).getTime() - parseDay(a).getTime()) / 86_400_000);

/** True when `day` (YYYY-MM-DD) is a Friday. */
export function isFriday(day: string): boolean {
  return DAY_RE.test(day) && dow(day) === 5;
}

/** The last week that has fully ended (its last day is yesterday or earlier). */
export function lastFullWeek(start: Weekday = FRIDAY, today: string = boardToday()): ScorecardWeek {
  const lastDay = (start + 6) % 7;
  let until = addDays(today, -1);
  while (dow(until) !== lastDay) until = addDays(until, -1);
  return range(addDays(until, -6), until);
}

/** The `count` most recent full weeks, newest first. */
export function recentWeeks(count = 8, start: Weekday = FRIDAY, today: string = boardToday()): ScorecardWeek[] {
  const first = lastFullWeek(start, today);
  return Array.from({ length: count }, (_, i) => range(addDays(first.since, -7 * i), addDays(first.until, -7 * i)));
}

/** The 7-day week starting on `since` (any weekday) once it has ended, else null. */
export function weekFromSince(since: unknown, today: string = boardToday()): ScorecardWeek | null {
  if (typeof since !== 'string' || !DAY_RE.test(since) || since < EARLIEST) return null;
  const until = addDays(since, 6);
  return until < today ? range(since, until) : null;
}

/** Custom dates: 1–31 days, ended by yesterday, else null. */
export function customRange(since: unknown, until: unknown, today: string = boardToday()): ScorecardWeek | null {
  if (typeof since !== 'string' || typeof until !== 'string' || !DAY_RE.test(since) || !DAY_RE.test(until)) return null;
  if (since < EARLIEST || until < since || until >= today) return null;
  return daysBetween(since, until) + 1 > MAX_CUSTOM_DAYS ? null : range(since, until);
}

/** A request's period: `{ since, until }` (custom dates) or `{ week }` (a 7-day week). */
export function periodFromBody(body: { week?: unknown; since?: unknown; until?: unknown } | null | undefined): ScorecardWeek | null {
  if (!body) return null;
  if (body.since !== undefined || body.until !== undefined) return customRange(body.since, body.until);
  return weekFromSince(body.week);
}

/** The same number of days just before. */
export function previousWeek(w: ScorecardWeek): ScorecardWeek {
  const days = daysBetween(w.since, w.until) + 1;
  return range(addDays(w.since, -days), addDays(w.since, -1));
}

/** True for a 7-day period. */
export function isWeekLong(w: Pick<ScorecardWeek, 'since' | 'until'>): boolean {
  return daysBetween(w.since, w.until) === 6;
}
