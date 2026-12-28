// Weekly scorecard weeks: ALWAYS Friday → Thursday (user decision 2026-12-23),
// on the board's US Eastern calendar. The scorecard for a week goes out the
// Friday after it ends, once the nightly sync has filled Thursday.
// Plain module (no db) so the browser can use it too.
import { addDays, boardToday, formatRangeLabel, parseDay } from '@/lib/coach/dateRange';

export interface ScorecardWeek { since: string; until: string; label: string }

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function week(since: string): ScorecardWeek {
  const until = addDays(since, 6);
  return { since, until, label: formatRangeLabel(since, until) };
}

/** True when `day` (YYYY-MM-DD) is a Friday. */
export function isFriday(day: string): boolean {
  return DAY_RE.test(day) && parseDay(day).getUTCDay() === 5;
}

/** The last week that has fully ended: Friday → the most recent Thursday before today. */
export function lastFullWeek(today: string = boardToday()): ScorecardWeek {
  // Thursday = 4. Step back from yesterday to the nearest Thursday.
  let until = addDays(today, -1);
  while (parseDay(until).getUTCDay() !== 4) until = addDays(until, -1);
  return week(addDays(until, -6));
}

/** The `count` most recent full weeks, newest first. */
export function recentWeeks(count = 8, today: string = boardToday()): ScorecardWeek[] {
  const first = lastFullWeek(today);
  return Array.from({ length: count }, (_, i) => week(addDays(first.since, -7 * i)));
}

/** The week starting on `since` when it's a Friday no later than the last full week, else null. */
export function weekFromSince(since: unknown, today: string = boardToday()): ScorecardWeek | null {
  if (typeof since !== 'string' || !isFriday(since)) return null;
  if (since > lastFullWeek(today).since || since < '2024-01-01') return null;
  return week(since);
}

/** The week before. */
export function previousWeek(w: ScorecardWeek): ScorecardWeek {
  return week(addDays(w.since, -7));
}
