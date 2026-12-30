// Seasonality phase 2: the season pattern, club forecasts and the 2026 backtest.
// Pure functions over club_monthly_stats rows (no database, no server imports).
//
// Pattern = how much a lead costs in each calendar month compared with a club's
// usual cost, as an index (1.10 = leads cost 10% more than usual). Worked out on
// cost per lead, because spend is what we plan and leads follow from it:
//   log(CPL of club k in month m) = club level(k) + season(month of m)
// fitted by alternating averages, so a club seen only Aug–Nov still tells us how
// Aug differs from Nov without pretending those months are its whole year.
//   • main signal: finished months with dashboard leads (weight 1)
//   • extra history: Meta's own results in months without dashboard leads (weight
//     0.5, own club level, only when its cost per result is $4–$200 — Meta results
//     swing with the campaign objective)
//   • each month is pulled toward a fallback by K_SHRINK club-months: all clubs
//     toward the gym-industry assumption, each group toward all clubs. Months with
//     little data therefore lean on the assumption; it fades as history grows.
// Known limit: with mostly one year of data, a network-wide trend in 2026 and the
// club-age rise (below) can't be told apart from season. The 2026 backtest showed
// this pattern made forecasts worse (median miss 51% vs 22%), so it is shown for
// information only and NOT used in forecasts until it beats the model below.
//
// Forecast model (picked by the 2026 backtest, user decision pending for coaches):
//   cost per lead next = last month's cost per lead
//                        × the usual rise for a club of that age (cost per lead climbs
//                          ~39% from month 1 to 2, ~21% to month 3, ~15% a month to
//                          month 5, then flat; median of all clubs, from data before
//                          the forecast month)
//                        × industry season (target month ÷ last month)
//   leads = planned spend ÷ cost per lead; range = 80th percentile backtest miss.

export type Group = 'Alloy PT' | 'Anytime Fitness' | 'Other';
export const GROUPS: Group[] = ['Alloy PT', 'Anytime Fitness', 'Other'];

export interface PatternRow {
  clientId: string; group: Group; month: string; spend: number;
  leads: number | null; metaResults: number | null; complete: boolean;
  /** Last day counted (month end, or yesterday for the current month). */
  until: string;
}

/**
 * Mild gym-industry assumption for cost per lead by calendar month (Jan … Dec):
 * cheaper in the New Year rush, dearer through summer and in December. Our own
 * estimate of the usual pattern (not sourced, not provable from our data yet), so
 * it is used at half strength (square root of the full swing: Jan about −8%,
 * Dec about +5%). Geometric mean 1.
 */
export const INDUSTRY_PRIOR = normalize([0.85, 0.92, 0.97, 1.02, 1.05, 1.08, 1.08, 1.02, 0.97, 1.0, 1.03, 1.1].map(Math.sqrt));

const K_SHRINK = 6;
const SECONDARY_WEIGHT = 0.5;
const MIN_SPEND = 50;
const ITERATIONS = 25;

function normalize(idx: number[]): number[] {
  const g = Math.exp(idx.reduce((s, v) => s + Math.log(v), 0) / idx.length);
  return idx.map(v => v / g);
}
const moy = (month: string) => Number(month.slice(5, 7)) - 1;

interface Obs { key: string; m: number; y: number; w: number }

function observations(rows: PatternRow[]): Obs[] {
  const out: Obs[] = [];
  for (const r of rows) {
    if (!r.complete || r.spend < MIN_SPEND) continue;
    if (r.leads !== null && r.leads > 0) out.push({ key: `${r.clientId}|p`, m: moy(r.month), y: Math.log(r.spend / r.leads), w: 1 });
    else if (r.leads === null && r.metaResults !== null && r.metaResults > 0) {
      const cpr = r.spend / r.metaResults;
      if (cpr >= 4 && cpr <= 200) out.push({ key: `${r.clientId}|m`, m: moy(r.month), y: Math.log(cpr), w: SECONDARY_WEIGHT });
    }
  }
  // A series needs two months to say anything about season.
  const count = new Map<string, number>();
  for (const o of out) count.set(o.key, (count.get(o.key) || 0) + 1);
  return out.filter(o => (count.get(o.key) || 0) >= 2);
}

export interface Season {
  /** Index per calendar month, Jan … Dec (geometric mean 1). */
  index: number[];
  /** Club-months behind each month (weighted). */
  weight: number[];
  /** Share of each month that comes from our data rather than the fallback, 0–1. */
  dataShare: number[];
}

/** Fit the season (log scale) for `obs`, each month shrunk toward `fallback` (log scale). */
function fit(obs: Obs[], fallback: number[]): { season: number[]; weight: number[]; level: Map<string, number> } {
  const season = fallback.slice();
  const level = new Map<string, number>();
  const weight = new Array(12).fill(0);
  for (const o of obs) weight[o.m] += o.w;
  for (let it = 0; it < ITERATIONS; it++) {
    const acc = new Map<string, [number, number]>();
    for (const o of obs) { const a = acc.get(o.key) || [0, 0]; a[0] += o.w * (o.y - season[o.m]); a[1] += o.w; acc.set(o.key, a); }
    acc.forEach(([s, w], k) => level.set(k, s / w));
    const num = new Array(12).fill(0);
    for (const o of obs) num[o.m] += o.w * (o.y - (level.get(o.key) || 0));
    for (let m = 0; m < 12; m++) season[m] = (num[m] + K_SHRINK * fallback[m]) / (weight[m] + K_SHRINK);
    const mean = season.reduce((s, v) => s + v, 0) / 12;
    for (let m = 0; m < 12; m++) season[m] -= mean;
  }
  return { season, weight, level };
}

const toSeason = (logIdx: number[], weight: number[]): Season => ({
  index: logIdx.map(Math.exp),
  weight: weight.map(w => Math.round(w * 10) / 10),
  dataShare: weight.map(w => Math.round((w / (w + K_SHRINK)) * 100) / 100),
});

export interface Pattern { all: Season; groups: Record<Group, Season>; prior: number[]; clubLevel: Map<string, number> }

export function buildPattern(rows: PatternRow[]): Pattern {
  const prior = INDUSTRY_PRIOR.map(Math.log);
  const all = fit(observations(rows), prior);
  const groups = {} as Record<Group, Season>;
  const clubLevel = new Map<string, number>();
  for (const g of GROUPS) {
    const f = fit(observations(rows.filter(r => r.group === g)), all.season);
    groups[g] = toSeason(f.season, f.weight);
    f.level.forEach((v, k) => { if (k.endsWith('|p')) clubLevel.set(k.slice(0, -2), v); });
  }
  return { all: toSeason(all.season, all.weight), groups, prior: INDUSTRY_PRIOR, clubLevel };
}

// ── Forecast model: last month × club-age rise × industry season ──

export interface LeadMonth { clientId: string; month: string; spend: number; leads: number; complete: boolean; until: string }

const logCpl = (r: { spend: number; leads: number }) => Math.log(r.spend / r.leads);
const AGE_CAP = 4;
const median = (v: number[]) => { const s = v.slice().sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

/** Months with dashboard leads a forecast can stand on: finished, or this month with at least 14 days in. */
export function leadMonths(rows: PatternRow[]): LeadMonth[] {
  return rows
    .filter(r => r.leads !== null && r.leads > 0 && r.spend >= MIN_SPEND && (r.complete || Number(r.until.slice(8, 10)) >= 14))
    .map(r => ({ clientId: r.clientId, month: r.month, spend: r.spend, leads: r.leads!, complete: r.complete, until: r.until }))
    .sort((a, b) => a.month.localeCompare(b.month));
}

/**
 * Usual month-over-month change in log cost per lead by club age (1 = its 2nd month
 * with leads … AGE_CAP = 5th month on), from finished months strictly before `before`.
 */
export function ageDrift(months: LeadMonth[], before: string): number[] {
  const by = new Map<string, LeadMonth[]>();
  for (const r of months) if (r.complete && r.month < before) { const a = by.get(r.clientId) || []; a.push(r); by.set(r.clientId, a); }
  const steps: number[][] = Array.from({ length: AGE_CAP + 1 }, () => []);
  by.forEach(a => { for (let i = 1; i < a.length; i++) steps[Math.min(i, AGE_CAP)].push(logCpl(a[i]) - logCpl(a[i - 1])); });
  return steps.map(median);
}

const monthsBetween = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));

export interface CplPath {
  /** Month the forecast stands on and its cost per lead. */
  baseMonth: string; baseCpl: number; baseComplete: boolean;
  /** Months of the club's lead history before the forecast (its age). */
  age: number;
  /** Forecast cost per lead for `month`. */
  cplFor: (month: string) => number;
}

/** The club's forecast cost per lead for months after its last usable month, or null with no history. */
export function cplPath(clubMonths: LeadMonth[], drift: number[], seasonLog: number[] = INDUSTRY_PRIOR.map(Math.log)): CplPath | null {
  if (!clubMonths.length) return null;
  const base = clubMonths[clubMonths.length - 1];
  const age = clubMonths.length - 1;
  const b = logCpl(base);
  return {
    baseMonth: base.month, baseCpl: Math.exp(b), baseComplete: base.complete, age,
    cplFor: (month: string) => {
      const n = monthsBetween(base.month, month);
      let l = b;
      for (let k = 1; k <= n; k++) l += drift[Math.min(age + k, AGE_CAP)];
      return Math.exp(l + seasonLog[moy(month)] - seasonLog[moy(base.month)]);
    },
  };
}

export interface Range { low: number; mid: number; high: number }
export const range = (mid: number, err: number): Range => ({
  low: Math.max(0, Math.round(mid * (1 - err))), mid: Math.round(mid), high: Math.round(mid * (1 + err)),
});

const daysIn = (y: number, m0: number) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
const iso = (d: Date) => d.toISOString().slice(0, 10);

export interface MonthForecast { month: string; budget: number; cpl: number; leads: Range; ahead: number }
export interface WeekForecast { since: string; until: string; spend: number; cpl: number; leads: Range }

/** Error for a forecast `ahead` months past its base month. */
export const errFor = (ahead: number, err1: number, err2: number) => (ahead <= 1 ? err1 : err2);

export function forecastMonth(path: CplPath, month: string, budget: number, err1: number, err2: number): MonthForecast {
  const cpl = path.cplFor(month);
  const ahead = monthsBetween(path.baseMonth, month);
  return { month, budget, cpl: Math.round(cpl * 100) / 100, leads: range(budget / cpl, errFor(ahead, err1, err2)), ahead };
}

/**
 * Weeks from `firstWeekStart`: each day spends its month's budget ÷ days in that month
 * at that month's forecast cost per lead. Week ranges add count noise (an 80% band
 * for a count of n is about ±1.28/√n) to the monthly model error.
 */
export function forecastWeeks(path: CplPath, firstWeekStart: string, weeks: number, budget: number, err1: number, err2: number): WeekForecast[] {
  const out: WeekForecast[] = [];
  for (let w = 0; w < weeks; w++) {
    let spend = 0, leads = 0, ahead = 0;
    const start = new Date(`${firstWeekStart}T00:00:00Z`); start.setUTCDate(start.getUTCDate() + w * 7);
    for (let d = 0; d < 7; d++) {
      const t = new Date(start); t.setUTCDate(t.getUTCDate() + d);
      const month = `${iso(t).slice(0, 7)}-01`;
      const daily = budget / daysIn(t.getUTCFullYear(), t.getUTCMonth());
      spend += daily;
      leads += daily / path.cplFor(month);
      ahead = Math.max(ahead, monthsBetween(path.baseMonth, month));
    }
    const end = new Date(start); end.setUTCDate(end.getUTCDate() + 6);
    const err = errFor(ahead, err1, err2);
    const e = Math.min(0.9, Math.sqrt(err * err + (1.28 * 1.28) / Math.max(leads, 1)));
    out.push({ since: iso(start), until: iso(end), spend: Math.round(spend), cpl: Math.round((spend / Math.max(leads, 1e-9)) * 100) / 100, leads: range(leads, e) });
  }
  return out;
}

// ── Backtest (2026) ──

export interface BacktestStats { n: number; medianMiss: number | null; p80Miss: number | null; bias: number | null; within25: number | null }
export interface BacktestMethod { key: string; label: string; used: boolean; stats: BacktestStats }
export interface Backtest {
  methods: BacktestMethod[];
  twoAhead: BacktestStats;
  byGroup: Record<Group, BacktestStats>;
  /** 80th-percentile miss of the model, 1 and 2 months ahead, used for ranges (15%–75%). */
  err1: number; err2: number;
}

function stats(errs: number[]): BacktestStats {
  if (!errs.length) return { n: 0, medianMiss: null, p80Miss: null, bias: null, within25: null };
  const abs = errs.map(Math.abs).sort((a, b) => a - b);
  const q = (p: number) => abs[Math.min(abs.length - 1, Math.floor(p * abs.length))];
  const r = (v: number) => Math.round(v * 1000) / 1000;
  return { n: errs.length, medianMiss: r(q(0.5)), p80Miss: r(q(0.8)), bias: r(median(errs)), within25: r(errs.filter(e => Math.abs(e) <= 0.25).length / errs.length) };
}

/**
 * Every finished 2026 club-month with dashboard leads and a finished month before it,
 * forecast from the club's actual spend using only data from before that month.
 * Miss = forecast leads ÷ actual leads − 1.
 */
export function backtest(rows: PatternRow[], fromMonth = '2026-01-01'): Backtest {
  const all = leadMonths(rows).filter(r => r.complete);
  const groupOf = new Map(rows.map(r => [r.clientId, r.group]));
  const by = new Map<string, LeadMonth[]>();
  for (const r of all) { const a = by.get(r.clientId) || []; a.push(r); by.set(r.clientId, a); }
  const e: Record<string, number[]> = { model: [], noSeasonAge: [], last: [], ourSeason: [] };
  const two: number[] = [];
  const g = Object.fromEntries(GROUPS.map(k => [k, [] as number[]])) as Record<Group, number[]>;
  const driftCache = new Map<string, number[]>();
  const patternCache = new Map<string, Pattern>();
  const flat = new Array(12).fill(0);
  by.forEach((a, clientId) => {
    for (let i = 1; i < a.length; i++) {
      const t = a[i];
      if (t.month < fromMonth) continue;
      if (!driftCache.has(t.month)) driftCache.set(t.month, ageDrift(all, t.month));
      if (!patternCache.has(t.month)) patternCache.set(t.month, buildPattern(rows.filter(r => r.month < t.month)));
      const drift = driftCache.get(t.month)!;
      const hist = a.slice(0, i);
      const miss = (cpl: number) => (t.spend / cpl) / t.leads - 1;
      const m = miss(cplPath(hist, drift)!.cplFor(t.month));
      e.model.push(m); g[groupOf.get(clientId) || 'Other'].push(m);
      e.noSeasonAge.push(miss(cplPath(hist, drift, flat)!.cplFor(t.month)));
      e.last.push(miss(cplPath(hist, new Array(AGE_CAP + 1).fill(0), flat)!.cplFor(t.month)));
      const ours = patternCache.get(t.month)!.groups[groupOf.get(clientId) || 'Other'].index.map(Math.log);
      e.ourSeason.push(miss(cplPath(hist, new Array(AGE_CAP + 1).fill(0), ours)!.cplFor(t.month)));
      if (i >= 2) two.push(miss(cplPath(a.slice(0, i - 1), drift)!.cplFor(t.month)));
    }
  });
  const model = stats(e.model), twoAhead = stats(two);
  return {
    methods: [
      { key: 'model', label: 'Last month × club-age rise × mild industry season', used: true, stats: model },
      { key: 'noSeasonAge', label: 'Last month × club-age rise (no season)', used: false, stats: stats(e.noSeasonAge) },
      { key: 'last', label: 'Last month’s cost per lead only', used: false, stats: stats(e.last) },
      { key: 'ourSeason', label: 'Last month × season pattern from our data', used: false, stats: stats(e.ourSeason) },
    ],
    twoAhead,
    byGroup: Object.fromEntries(GROUPS.map(k => [k, stats(g[k])])) as Backtest['byGroup'],
    err1: Math.min(0.75, Math.max(0.15, model.p80Miss ?? 0.45)),
    err2: Math.min(0.75, Math.max(0.15, twoAhead.p80Miss ?? 0.6)),
  };
}
