// Seasonality, server side: the season pattern, 2026 backtest and each club's
// forecast (next month + next 8 weeks of its own scorecard week), from
// club_monthly_stats. Shown on Admin → Seasonality and, behind the 'forecast'
// feature, on the coach board (Forecast Leads / Forecast CPL + the weekly panel).
// Never shown to clients.
import type { CoachClient } from '@/lib/coach/scope';
import { addDays, boardToday, boardYesterday } from '@/lib/coach/dateRange';
import { getSchedules } from '@/lib/scorecard/schedule';
import { lastFullWeek, type Weekday } from '@/lib/scorecard/weeks';
import { readStats, type StatsRow } from './store';
import {
  buildPattern, backtest, ageDrift, leadMonths, cplPath, forecastMonth, forecastWeeks, INDUSTRY_PRIOR,
  type Pattern, type Backtest, type MonthForecast, type WeekForecast, type PatternRow, type LeadMonth,
} from './pattern';

export const FORECAST_WEEKS = 8;

/** Plain-words steps behind a club's next-month forecast (the coach panel's "How this is worked out"). */
export interface ForecastWhy {
  /** Month the forecast stands on, its cost per lead, and whether it has finished. */
  baseMonth: string; baseCpl: number; baseComplete: boolean;
  /** Which month with leads the base month was for this club (1 = its first). */
  baseAge: number;
  /** Usual rise in cost per lead for each month between the base and the target, by the club's age then. */
  ageSteps: { month: string; age: number; rise: number }[];
  /** Mild gym-industry season: target month's cost vs the base month's (0.95 = 5% cheaper). */
  season: number;
  targetMonth: string; targetCpl: number;
  budget: number; budgetFrom: 'sheet' | 'last month';
  /** 2026 backtest: typical miss and the share of months inside the range (80%). */
  typicalMiss: number | null; rangeError: number;
}

export interface ClubForecast {
  clientId: string;
  /** null = not enough history (needs a month with dashboard leads). */
  base: { month: string; cpl: number; complete: boolean; age: number } | null;
  /** The club's last month with leads is more than 2 months back: no forecast. */
  stale: boolean;
  budget: number | null;
  budgetFrom: 'sheet' | 'last month' | null;
  thisMonth: MonthForecast | null;
  nextMonth: MonthForecast | null;
  weeks: WeekForecast[];
  why: ForecastWhy | null;
}

export interface SeasonalityModel {
  pattern: Omit<Pattern, 'clubLevel'>;
  backtest: Backtest;
  /** Usual month-over-month change in cost per lead by club age (index 1 = 2nd month … 4 = 5th on). */
  ageRise: number[];
  forecasts: ClubForecast[];
}

const toPatternRows = (rows: StatsRow[]): PatternRow[] =>
  rows.map(r => ({ clientId: r.clientId, group: r.group, month: r.month, spend: r.spend, leads: r.leads, metaResults: r.metaResults, complete: r.complete, until: r.until }));

const monthsBack = (month: string, n: number) =>
  new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 - n, 1)).toISOString().slice(0, 10);
const nextMonthOf = (month: string) => monthsBack(month, -1);
const moy = (month: string) => Number(month.slice(5, 7)) - 1;
const AGE_CAP = 4;

interface Inputs { rows: StatsRow[]; months: LeadMonth[]; drift: number[]; bt: Backtest }

function inputsFrom(rows: StatsRow[]): Inputs {
  const pr = toPatternRows(rows);
  const months = leadMonths(pr);
  return { rows, months, drift: ageDrift(months, '9999-12-01'), bt: backtest(pr) };
}

function forecastClub(c: CoachClient, inp: Inputs, weekStart: Weekday, now: Date): ClubForecast {
  const today = boardToday(now);
  const thisMonth = `${boardYesterday(now).slice(0, 7)}-01`;
  const nextMonth = nextMonthOf(thisMonth);
  const { bt, drift } = inp;
  const own = inp.months.filter(m => m.clientId === c.id);
  const found = cplPath(own, drift);
  const stale = !!found && found.baseMonth < monthsBack(thisMonth, 2);
  const path = stale ? null : found;
  const lastFinished = inp.rows.filter(r => r.clientId === c.id && r.complete && r.spend > 0).sort((a, b) => b.month.localeCompare(a.month))[0];
  const sheet = !!(c.monthlyBudget && c.monthlyBudget > 0);
  const budget = sheet ? c.monthlyBudget! : lastFinished ? lastFinished.spend : null;
  const budgetFrom = sheet ? 'sheet' as const : lastFinished ? 'last month' as const : null;
  const base = path ? { month: path.baseMonth, cpl: Math.round(path.baseCpl * 100) / 100, complete: path.baseComplete, age: path.age } : null;
  if (!path || !budget) return { clientId: c.id, base, stale, budget, budgetFrom, thisMonth: null, nextMonth: null, weeks: [], why: null };

  const firstWeek = addDays(addDays(lastFullWeek(weekStart, today).until, 1), 7);
  const nm = forecastMonth(path, nextMonth, budget, bt.err1, bt.err2);
  const ageSteps: ForecastWhy['ageSteps'] = [];
  for (let m = nextMonthOf(path.baseMonth), k = 1; m <= nextMonth; m = nextMonthOf(m), k++) {
    const age = Math.min(path.age + k, AGE_CAP);
    ageSteps.push({ month: m, age: path.age + k + 1, rise: Math.round((Math.exp(drift[age]) - 1) * 1000) / 1000 });
  }
  const model = bt.methods.find(x => x.used)?.stats;
  return {
    clientId: c.id, base, stale, budget, budgetFrom,
    // This month only when the forecast doesn't already stand on it.
    thisMonth: path.baseMonth < thisMonth ? forecastMonth(path, thisMonth, budget, bt.err1, bt.err2) : null,
    nextMonth: nm,
    weeks: forecastWeeks(path, firstWeek, FORECAST_WEEKS, budget, bt.err1, bt.err2),
    why: {
      baseMonth: path.baseMonth, baseCpl: base!.cpl, baseComplete: path.baseComplete, baseAge: path.age + 1,
      ageSteps,
      season: Math.round((INDUSTRY_PRIOR[moy(nextMonth)] / INDUSTRY_PRIOR[moy(path.baseMonth)]) * 1000) / 1000,
      targetMonth: nextMonth, targetCpl: nm.cpl,
      budget, budgetFrom: budgetFrom!,
      typicalMiss: model?.medianMiss ?? null, rangeError: nm.ahead <= 1 ? bt.err1 : bt.err2,
    },
  };
}

/** Everything for Admin → Seasonality. */
export async function buildModel(rows: StatsRow[], clubs: CoachClient[], now: Date = new Date()): Promise<SeasonalityModel> {
  const pr = toPatternRows(rows);
  const { clubLevel: _unused, ...pattern } = buildPattern(pr);
  void _unused;
  const inp = inputsFrom(rows);
  const schedules = await getSchedules(clubs.map(c => ({ id: c.id, coachName: c.coachName })));
  const forecasts = clubs.map(c => forecastClub(c, inp, schedules.get(c.id)?.effective.weekStart ?? (5 as Weekday), now));
  return { pattern, backtest: inp.bt, ageRise: inp.drift.map(d => Math.round((Math.exp(d) - 1) * 1000) / 1000), forecasts };
}

// The coach board asks often; the inputs only change with the nightly recount.
const CACHE_MS = 10 * 60 * 1000;
let cached: { at: number; inp: Promise<Inputs> } | null = null;
function coachInputs(): Promise<Inputs> {
  if (!cached || Date.now() - cached.at > CACHE_MS) {
    const inp = readStats().then(inputsFrom);
    cached = { at: Date.now(), inp };
    inp.catch(() => { if (cached?.inp === inp) cached = null; });
  }
  return cached.inp;
}

/** Forecasts for the given (already permission-checked) clubs, for the coach board. */
export async function forecastsFor(clubs: CoachClient[], now: Date = new Date()): Promise<ClubForecast[]> {
  if (!clubs.length) return [];
  const [inp, schedules] = await Promise.all([coachInputs(), getSchedules(clubs.map(c => ({ id: c.id, coachName: c.coachName })))]);
  return clubs.map(c => forecastClub(c, inp, schedules.get(c.id)?.effective.weekStart ?? (5 as Weekday), now));
}
