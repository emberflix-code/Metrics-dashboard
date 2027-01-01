// The days a coach's scorecard covers: one day, a Friday to Thursday week, or a
// month, never past the newest day with saved ad numbers. Pure, so the page and
// the server work out the same dates.
import { addDays, parseDay } from '@/lib/coach/dateRange';

export type By = 'day' | 'week' | 'month';
export interface Period {
  by: By;
  /** What the picker sends: the day, the week's Friday, or YYYY-MM. */
  key: string;
  since: string;
  /** Last day counted: the period's end, or the newest saved day when it isn't over. */
  until: string;
  /** "the week of Fri Dec 25 (through Thu Dec 31)" */
  label: string;
}

/** How far back the picker goes, as on Michael's scorecard. */
export const FIRST_DAY = '2026-01-01';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthLabel = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
export const dayLabel = (day: string) => parseDay(day).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
/** The Friday that starts `day`'s week. */
export const fridayOf = (day: string) => addDays(day, -((parseDay(day).getUTCDay() + 2) % 7));
const monthEnd = (ym: string) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).toISOString().slice(0, 10);
const earlier = (a: string, b: string) => (a < b ? a : b);

function make(by: By, key: string, newest: string): Period {
  if (by === 'day') return { by, key, since: key, until: key, label: dayLabel(key) };
  const since = by === 'week' ? key : `${key}-01`;
  const until = earlier(by === 'week' ? addDays(key, 6) : monthEnd(key), newest);
  return { by, key, since, until, label: `${by === 'week' ? `the week of ${dayLabel(key)}` : monthLabel(key)} (through ${dayLabel(until)})` };
}

/**
 * The weeks to pick from, newest first. A week joins once its Sunday is in: most
 * clubs run no ads on Friday and Saturday, so before that it shows almost nothing.
 */
export function weeks(newest: string): string[] {
  let friday = fridayOf(newest);
  if (addDays(friday, 2) > newest) friday = addDays(friday, -7);
  const out: string[] = [];
  for (; friday >= FIRST_DAY; friday = addDays(friday, -7)) out.push(friday);
  return out;
}

export function monthsBack(newest: string): string[] {
  const out: string[] = [];
  for (let y = Number(newest.slice(0, 4)), m = Number(newest.slice(5, 7)); ;) {
    const ym = `${y}-${String(m).padStart(2, '0')}`;
    if (ym < FIRST_DAY.slice(0, 7)) return out;
    out.push(ym);
    if (--m === 0) { m = 12; y--; }
  }
}

/** The picker's choices (none for a day, which has a calendar), and the periods next to this one ('' = none). */
export function choices(p: Period, newest: string): { options: { key: string; label: string }[]; older: string; newer: string } {
  if (p.by === 'day') return { options: [], older: p.key > FIRST_DAY ? addDays(p.key, -1) : '', newer: p.key < newest ? addDays(p.key, 1) : '' };
  const options = p.by === 'week' ? weeks(newest).map(w => ({ key: w, label: `Week of ${dayLabel(w)}, ${w.slice(0, 4)}` })) : monthsBack(newest).map(m => ({ key: m, label: monthLabel(m) }));
  const at = options.findIndex(o => o.key === p.key);
  return { options, older: options[at + 1]?.key ?? '', newer: options[at - 1]?.key ?? '' };
}

/** The period asked for; the newest one of that kind when none (or one that isn't offered) is. */
export function pickPeriod(by: unknown, key: unknown, newest: string): Period {
  const kind: By = by === 'day' || by === 'month' ? by : 'week';
  const k = typeof key === 'string' ? key : '';
  if (kind === 'day') return make(kind, /^\d{4}-\d{2}-\d{2}$/.test(k) && !isNaN(parseDay(k).getTime()) && addDays(k, 0) === k && k >= FIRST_DAY && k <= newest ? k : newest, newest);
  const options = kind === 'week' ? weeks(newest) : monthsBack(newest);
  return make(kind, options.includes(k) ? k : options[0], newest);
}
