// One coach's scorecard: their ad accounts by cost per lead color with what each
// club is billed, and the call list of clients who left. Server only; `coach`
// is always one the viewer may see (view.ts coachOf).
import type { CoachClient } from '@/lib/coach/scope';
import { loadCoachClients } from '@/lib/coach/scope';
import { addDays } from '@/lib/coach/dateRange';
import { callList, type GoneRow } from './calc';
import { adDataThrough, adRows, dailyAds, type AdRow } from './ads';
import { billedTo, billingFor, type Paid } from './billing';
import { loadCallChecks, type CallCheck } from './calls';
import { nameWords, sameName } from './names';
import { monthLabel, pickPeriod, type Period } from './periods';
import type { Tracker } from './tracker';

export type ScoreRow = AdRow & { billable: number | null; paid: Paid };
export interface CallRow extends GoneRow, CallCheck { adsRunning: boolean }
export interface ScorecardPayload {
  coach: string;
  period: Period;
  newest: string;
  behind: { name: string; through: string }[];
  rows: ScoreRow[];
  /** The tracker tab Billable and Paid come from. */
  billMonth: string;
  calls: CallRow[];
  /** False when the check-offs couldn't be read: the list still shows, without them. */
  checksRead: boolean;
}

const isFor = (cell: string, coach: string) => cell.split(/,|&|\/|\band\b/i).some(n => n.trim().toLowerCase() === coach.toLowerCase());

/** The coach's active clubs: by the dashboard's coach, or the tracker's when the dashboard has none. */
function clubsOf(all: CoachClient[], t: Tracker, coach: string, day: string): CoachClient[] {
  const month = billingFor(t.billing, day);
  return all.filter(c => {
    if (c.isRollup) return false;
    if (c.coachName.trim()) return isFor(c.coachName, coach);
    const cell = billedTo(month, c.name).coach;
    return isFor(cell, coach) || isFor(t.book.nameOf(cell), coach);
  });
}

const withBilling = (rows: AdRow[], t: Tracker, until: string): ScoreRow[] => {
  const month = billingFor(t.billing, until);
  return rows.map(r => { const { billable, paid } = billedTo(month, r.client); return { ...r, billable, paid }; });
};

interface Ask { by?: unknown; key?: unknown }
async function base(t: Tracker, coach: string, ask: Ask) {
  const all = await loadCoachClients({ isAdmin: true, coachName: '' });
  const data = await adDataThrough(all);
  const period = pickPeriod(ask.by, ask.key, data.newest);
  return { all, data, period, clubs: clubsOf(all, t, coach, period.until) };
}

export async function loadScorecard(t: Tracker, coach: string, ask: Ask): Promise<ScorecardPayload> {
  const { all, data, period, clubs } = await base(t, coach, ask);
  const gone = callList(t.months, t.book).filter(r => r.coaches.includes(coach));
  const names = new Set(clubs.map(c => c.name));
  const [rows, checks, running] = await Promise.all([adRows(clubs, period, false), loadCallChecks(gone.map(r => r.id)).catch(err => { console.error('[revenue scorecard] check-offs not read', err instanceof Error ? err.message : err); return null; }), runningNames(all, data.newest)]);
  return {
    coach, period, newest: data.newest, behind: data.behind.filter(b => names.has(b.name) && b.through < period.until),
    rows: withBilling(rows, t, period.until), billMonth: monthLabel(billingFor(t.billing, period.until)?.ym ?? period.until),
    calls: gone.map(r => ({ ...r, ...(checks?.get(r.id) ?? { reachedAt: null, talkedAt: null, by: '' }), adsRunning: running.some(w => sameName(w, nameWords(r.client))) })),
    checksRead: !!checks,
  };
}

/** The same rows once their leads are counted, for a few of the coach's own clubs. */
export async function loadScorecardLeads(t: Tracker, coach: string, ask: Ask & { ids: string[] }): Promise<ScoreRow[]> {
  const { period, clubs } = await base(t, coach, ask);
  const want = new Set(ask.ids);
  return withBilling(await adRows(clubs.filter(c => want.has(c.id)), period, true), t, period.until);
}

/** Names of the clubs whose ads spent money in the last 7 saved days. */
async function runningNames(all: CoachClient[], newest: string): Promise<string[][]> {
  const clubs = all.filter(c => !c.isRollup);
  const days = await dailyAds(clubs, addDays(newest, -6), newest);
  return clubs.filter(c => { const d = days.get(c.id)!; return [...Array.from(d.meta.values()), ...Array.from(d.google.values())].some(v => v.spend > 0); }).map(c => nameWords(c.name));
}
