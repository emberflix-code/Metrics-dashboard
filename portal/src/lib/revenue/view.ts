// What the Revenue page shows one viewer. Everything is cut down to what they
// may see here, on the server: a coach's answer never holds another coach's
// clients or any company total.
import {
  companyHeadline, coachHeadline, coachMonths, managerTable, pickRange, roster, whoLeft,
  type Headline, type LeftRow, type ManagerRow, type MonthNumbers, type RosterRow,
} from './calc';
import type { Tracker } from './tracker';

/** Coaches with their own tab. Bradley has none on purpose (Michael's handoff, 2027-01-01). */
const COACH_TABS = ['Chad Reihbrandt', 'Brad Meyer'];

/** Whose numbers a login gets (lib/revenue/access.ts decides). */
export type RevenueScope = { kind: 'company' } | { kind: 'coach'; coach: string };

export interface RevenuePayload {
  tabs: { key: string; label: string }[];
  tab: string;
  /** The coach shown, or null for the company. */
  coach: string | null;
  months: { ym: string; month: string; inProgress: boolean }[];
  range: { from: string; to: string; period: string; prevPeriod: string | null; endMonth: string; nextMonth: string; nextListed: boolean };
  head: Headline;
  /** This coach's part of company revenue; only for viewers who may see the company. */
  share: number | null;
  live: { month: string; recurring: number; upfront: number; active: number } | null;
  series: MonthNumbers[];
  left: LeftRow[];
  managers: ManagerRow[] | null;
  clients: RosterRow[];
  noAmount: { tab: string; name: string; section: string }[];
  readAt: string;
  problem: string | null;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (idx: number) => `${MONTHS[idx % 12]} ${Math.floor(idx / 12)}`;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const tabKey = (coach: string) => coach.toLowerCase().replace(/[^a-z]+/g, '-');

/** The coaches whose scorecards a viewer gets: every coach, or a coach their own. */
export const scorecardTabs = (scope: RevenueScope) => (scope.kind === 'company' ? COACH_TABS.map(c => ({ key: tabKey(c), label: c })) : [{ key: tabKey(scope.coach), label: scope.coach }]);

/** The tabs a viewer gets, the one asked for (or their first), and its coach in the tracker's spelling (null = company). */
function pickTab({ months, book }: Tracker, scope: RevenueScope, asked?: string | null) {
  const tabs = scope.kind === 'company'
    ? [{ key: 'company', label: 'Company' }, ...COACH_TABS.map(c => ({ key: tabKey(c), label: c.split(' ')[0] }))]
    : [{ key: tabKey(scope.coach), label: scope.coach }];
  const tab = tabs.find(x => x.key === asked) || tabs[0];
  const coach = scope.kind === 'coach' ? scope.coach : COACH_TABS.find(c => tabKey(c) === tab.key) ?? null;
  return { tabs, tab, name: coach && (months.flatMap(m => m.clients).map(c => book.nameOf(c.coach)).find(n => same(n, coach)) ?? coach) };
}

/** Whose scorecard this is, or null when the tab asked for isn't one this viewer has. */
export function scorecardCoach(t: Tracker, scope: RevenueScope, asked?: string | null): string | null {
  const { tab, name } = pickTab(t, scope, asked);
  return tab.key === asked ? name : null;
}

export function revenueView(t: Tracker & { problem: string | null }, scope: RevenueScope, q: { tab?: string | null; from?: string | null; to?: string | null }): RevenuePayload | null {
  const { months, book } = t;
  const range = pickRange(months, q.from, q.to);
  if (!range) return null;
  const { tabs, tab, name } = pickTab(t, scope, q.tab);

  const { from, to, months: len } = range;
  const label = (a: number, b: number) => (a === b ? monthName(a) : `${monthName(a)} – ${monthName(b)}`);
  const mine = name ? coachMonths(months, book, name) : null;
  // A coach's charts still show the months they had nobody.
  const empty = { recurring: 0, upfront: 0, revenue: 0, refunds: 0, cash: 0, active: 0, notPaying: 0, acv: null, newClients: null, churned: null, churnPct: null, lostRevenue: null, ltv: null };
  const series: MonthNumbers[] = months.map(m => {
    const r: MonthNumbers = mine ? mine.find(x => x.idx === m.idx) ?? { ...empty, month: m.month, ym: m.ym, idx: m.idx, inProgress: m.inProgress } : m;
    return {
      month: r.month, ym: r.ym, idx: r.idx, inProgress: r.inProgress, recurring: r.recurring, upfront: r.upfront, revenue: r.revenue, refunds: r.refunds, cash: r.cash,
      active: r.active, notPaying: r.notPaying, acv: r.acv, newClients: r.newClients, churned: r.churned, churnPct: r.churnPct, lostRevenue: r.lostRevenue, ltv: r.ltv,
    };
  });
  const live = series.filter(r => r.inProgress).slice(-1)[0];
  const managers = scope.kind === 'company' ? managerTable(months, range, book) : null;
  const left = whoLeft(months, range, book);
  const clients = roster(months, range, book);

  return {
    tabs, tab: tab.key, coach: name || null,
    months: months.map(m => ({ ym: m.ym, month: m.month, inProgress: m.inProgress })),
    range: {
      from: from.ym, to: to.ym, period: label(from.idx, to.idx), prevPeriod: range.hasPrev ? label(from.idx - len, from.idx - 1) : null,
      endMonth: to.month, nextMonth: monthName(to.idx + 1), nextListed: months.some(m => m.idx === to.idx + 1),
    },
    head: name && mine ? coachHeadline(months, mine, range, book, name) : companyHeadline(months, range),
    share: name ? managers?.find(r => r.coach === name)?.share ?? null : null,
    live: live ? { month: live.month, recurring: live.recurring, upfront: live.upfront, active: live.active } : null,
    series,
    left: name ? left.filter(r => r.coaches.includes(name)) : left,
    managers: name ? null : managers,
    clients: name ? clients.filter(r => r.coaches.includes(name)) : clients,
    noAmount: scope.kind === 'company' && !name ? t.noAmount.filter(r => r.ym >= from.ym && r.ym <= to.ym).map(r => ({ tab: r.tab, name: r.name, section: r.section })) : [],
    readAt: new Date(t.readAt).toISOString(), problem: t.problem,
  };
}
