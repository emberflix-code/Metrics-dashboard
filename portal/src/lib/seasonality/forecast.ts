// Seasonality phase 2, server side: the season pattern, 2026 backtest and each
// club's forecast (next month + next 8 weeks of its own scorecard week), from
// club_monthly_stats. Internal only for now (Admin → Seasonality); coaches get it
// only after the user OKs the accuracy. Never shown to clients.
import type { CoachClient } from '@/lib/coach/scope';
import { addDays, boardToday, boardYesterday } from '@/lib/coach/dateRange';
import { getSchedules } from '@/lib/scorecard/schedule';
import { lastFullWeek } from '@/lib/scorecard/weeks';
import type { StatsRow } from './store';
import {
  buildPattern, backtest, ageDrift, leadMonths, cplPath, forecastMonth, forecastWeeks,
  type Pattern, type Backtest, type MonthForecast, type WeekForecast, type PatternRow,
} from './pattern';

export const FORECAST_WEEKS = 8;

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
const nextMonthOf = (month: string) => {
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1));
  return d.toISOString().slice(0, 10);
};

export async function buildModel(rows: StatsRow[], clubs: CoachClient[], now: Date = new Date()): Promise<SeasonalityModel> {
  const pr = toPatternRows(rows);
  const { clubLevel: _unused, ...pattern } = buildPattern(pr);
  void _unused;
  const bt = backtest(pr);
  const months = leadMonths(pr);
  const drift = ageDrift(months, '9999-12-01');
  const schedules = await getSchedules(clubs.map(c => ({ id: c.id, coachName: c.coachName })));
  const today = boardToday(now);
  const thisMonth = `${boardYesterday(now).slice(0, 7)}-01`;
  const nextMonth = nextMonthOf(thisMonth);

  const forecasts = clubs.map((c): ClubForecast => {
    const own = months.filter(m => m.clientId === c.id);
    const found = cplPath(own, drift);
    const stale = !!found && found.baseMonth < monthsBack(thisMonth, 2);
    const path = stale ? null : found;
    const lastFinished = rows.filter(r => r.clientId === c.id && r.complete && r.spend > 0).sort((a, b) => b.month.localeCompare(a.month))[0];
    const budget = c.monthlyBudget && c.monthlyBudget > 0 ? c.monthlyBudget : lastFinished ? lastFinished.spend : null;
    const budgetFrom = c.monthlyBudget && c.monthlyBudget > 0 ? 'sheet' as const : lastFinished ? 'last month' as const : null;
    if (!path || !budget) return { clientId: c.id, base: path ? { month: path.baseMonth, cpl: Math.round(path.baseCpl * 100) / 100, complete: path.baseComplete, age: path.age } : null, stale, budget, budgetFrom, thisMonth: null, nextMonth: null, weeks: [] };
    const weekStart = schedules.get(c.id)?.effective.weekStart ?? 5;
    const firstWeek = addDays(addDays(lastFullWeek(weekStart, today).until, 1), 7);
    return {
      clientId: c.id,
      base: { month: path.baseMonth, cpl: Math.round(path.baseCpl * 100) / 100, complete: path.baseComplete, age: path.age },
      stale, budget, budgetFrom,
      // This month only when the forecast doesn't already stand on it.
      thisMonth: path.baseMonth < thisMonth ? forecastMonth(path, thisMonth, budget, bt.err1, bt.err2) : null,
      nextMonth: forecastMonth(path, nextMonth, budget, bt.err1, bt.err2),
      weeks: forecastWeeks(path, firstWeek, FORECAST_WEEKS, budget, bt.err1, bt.err2),
    };
  });
  return { pattern, backtest: bt, ageRise: drift.map(d => Math.round((Math.exp(d) - 1) * 1000) / 1000), forecasts };
}
