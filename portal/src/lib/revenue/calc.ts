// Revenue, churn and lifetime value from the GMN Monthly Revenue Tracker rows.
// Pure: no network, no database.
//
// These are Michael's definitions, ported from his "GMN Monthly Revenue" Claude
// dashboard so the two always show the same numbers. Don't tweak a rule here
// without changing it there too:
//   paying client   = a location above the total line whose row is green or blank
//   revenue         = paying clients' retainers + green Upfront Cash rows (+ Twilio / CTM fees)
//   cash            = revenue - refunds
//   churn           = paying clients missing from the NEXT month's tab / paying clients
//   lifetime value  = average client value / churn
import type { TrackerRow } from './parse';

const r2 = (v: number | null) => (v == null || isNaN(v) ? null : Math.round(v * 100) / 100);
const r4 = (v: number | null) => (v == null || isNaN(v) ? null : Math.round(v * 10000) / 10000);
const pctChange = (a: number | null, b: number | null) => (a != null && b ? r4((a - b) / Math.abs(b)) : null);
const diff = (a: number | null, b: number | null) => (a != null && b != null ? r4(a - b) : null);
const unpaid = (r: TrackerRow) => r.color === 'red' || r.color === 'yellow';
const uniq = <T,>(a: T[]) => Array.from(new Set(a));

export interface MonthClient { k: string; name: string; owner: string; coach: string; amount: number; paid: number; paying: boolean }
interface Upfront { k: string; coach: string; amount: number }
interface Refund extends Upfront { name: string; owner: string }

/** The numbers every month has, for the company or one coach. */
export interface MonthNumbers {
  month: string; ym: string; idx: number; inProgress: boolean;
  recurring: number; upfront: number; revenue: number; refunds: number; cash: number;
  active: number; notPaying: number; acv: number | null;
  /** null = no month before / after to compare with. */
  newClients: number | null; churned: number | null; churnPct: number | null; lostRevenue: number | null; ltv: number | null;
}
export interface CompanyMonth extends MonthNumbers {
  clientRecurring: number;
  clients: MonthClient[]; upfrontList: Upfront[]; refundList: Refund[];
}

// ── Names ────────────────────────────────────────────────────────────────────
const stateOf = (s: string) => (s.toLowerCase().match(/,\s*([a-z]{2})\.?\s*$/) || [])[1] || '';
const baseKey = (s: string) => s.toLowerCase().replace(/&/g, ' and ')
  .replace(/\banytime fitness\b/g, 'af').replace(/\bworkout anytime\b/g, 'woa').replace(/^anytime\b/, 'af')
  .replace(/\bbody fit training\b/g, 'bft').replace(/\balloy personal training\b/g, 'alloy')
  .replace(/,\s*[a-z]{2}\.?\s*$/, '').replace(/\b(llc|inc)\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const words = (k: string) => k.split(' ');
const similar = (u: string, t: string) => u.startsWith(t) || t.startsWith(u);

/**
 * One key per client: the same name in two states stays two clients, and a
 * client renamed between months becomes one. Two names merge only when the
 * shorter fits inside the longer, they never share a month, their owners agree
 * (or one has none), and it is the only possible match.
 */
function renameMap(months: { clients: MonthClient[] }[]): (k: string) => string {
  const seen = new Map<string, Set<number>>();
  const people = new Map<string, Set<string>>();
  months.forEach((m, i) => m.clients.forEach(c => {
    if (!seen.has(c.k)) { seen.set(c.k, new Set()); people.set(c.k, new Set()); }
    seen.get(c.k)!.add(i);
    c.owner.toLowerCase().split(/[^a-z]+/).filter(w => w.length > 2 && w !== 'and').forEach(w => people.get(c.k)!.add(w));
  }));
  const names = Array.from(seen.keys());
  const fits = (a: string, b: string) => words(a).every(t => words(b).some(u => similar(u, t)));
  const apart = (a: string, b: string) => !Array.from(seen.get(a)!).some(i => seen.get(b)!.has(i));
  const sameOwner = (a: string, b: string) => {
    const x = Array.from(people.get(a)!), y = Array.from(people.get(b)!);
    return !x.length || !y.length || x.some(w => y.some(v => similar(v, w)));
  };
  const alias = new Map<string, string>();
  names.forEach(a => {
    if (words(a).length < 2) return;
    const hits = names.filter(b => b !== a && words(b).length >= words(a).length && fits(a, b) && apart(a, b) && sameOwner(a, b));
    if (hits.length === 1 && !alias.has(hits[0])) alias.set(a, hits[0]);
  });
  return k => { let x = k; for (let n = 0; alias.has(x) && n < 5; n++) x = alias.get(x)!; return x; };
}

// ── Company, per month ───────────────────────────────────────────────────────
/** `tabs`: each month tab's rows with its month index. `thisMonth`: the current month's index. */
export function companyMonths(tabs: { idx: number; rows: TrackerRow[] }[], thisMonth: number): CompanyMonth[] {
  const states = new Map<string, Set<string>>();
  tabs.forEach(t => t.rows.forEach(x => {
    const st = stateOf(x.name);
    if (x.section !== 'clients' || !st) return;
    const b = baseKey(x.name);
    if (!states.has(b)) states.set(b, new Set());
    states.get(b)!.add(st);
  }));
  const key = (s: string) => { const b = baseKey(s), st = stateOf(s); return st && (states.get(b)?.size ?? 0) > 1 ? `${b} ${st}` : b; };

  const months = tabs.filter(t => t.rows.length).sort((a, b) => a.idx - b.idx).map(({ idx, rows }) => {
    const clients = new Map<string, MonthClient>();
    const upfrontList: Upfront[] = [], refundList: Refund[] = [];
    let upfront = 0, refunds = 0, otherRevenue = 0;
    rows.forEach(r => {
      const k = key(r.name);
      if (r.section === 'clients') {
        if (!k) return;
        // Money that isn't a client's retainer: counts as revenue, never as a client.
        if (/twilio|clubs ctm fee/i.test(r.name)) { if (!unpaid(r)) otherRevenue += r.amount || 0; return; }
        // A location listed more than once on a tab is one client.
        const c = clients.get(k) || { k, name: r.name, owner: r.client, coach: '', amount: 0, paid: 0, paying: false };
        if (!c.coach && r.coach) c.coach = r.coach;
        c.amount += r.amount || 0;
        if (!unpaid(r)) { c.paying = true; c.paid += r.amount || 0; }
        clients.set(k, c);
      } else if (r.section === 'upfront') {
        if (r.color === 'green' && r.amount != null) { upfront += r.amount; if (k) upfrontList.push({ k, coach: r.coach, amount: r.amount }); }
      } else if (r.section === 'refunds' && r.amount != null) {
        refunds += Math.abs(r.amount);
        refundList.push({ k, name: r.name, owner: r.client, coach: r.coach, amount: Math.abs(r.amount) });
      }
    });
    const list = Array.from(clients.values());
    const clientRecurring = list.reduce((s, c) => s + (c.paying ? c.paid : 0), 0);
    return { idx, month: rows[0].tab, clients: list, upfrontList, refundList, clientRecurring, recurring: clientRecurring + otherRevenue, upfront, refunds };
  });

  const canon = renameMap(months);
  months.forEach(m => { m.clients.forEach(c => { c.k = canon(c.k); }); m.upfrontList.forEach(u => { u.k = canon(u.k); }); });

  return months.map((m, i) => {
    const prev = months[i - 1]?.idx === m.idx - 1 ? months[i - 1] : null;
    const next = months[i + 1]?.idx === m.idx + 1 ? months[i + 1] : null;
    const paying = m.clients.filter(c => c.paying);
    const prevListed = prev && new Set(prev.clients.map(c => c.k));
    const nextListed = next && new Set(next.clients.map(c => c.k));
    const left = nextListed && paying.filter(c => !nextListed.has(c.k));
    const active = paying.length;
    const churnPct = left && active ? left.length / active : null;
    const revenue = m.recurring + m.upfront;
    return {
      month: m.month, ym: ymOf(m.idx), idx: m.idx, inProgress: m.idx >= thisMonth,
      recurring: r2(m.recurring)!, upfront: r2(m.upfront)!, revenue: r2(revenue)!, refunds: r2(m.refunds)!, cash: r2(revenue - m.refunds)!,
      active, notPaying: m.clients.length - active, acv: active ? r2(m.clientRecurring / active) : null,
      clientRecurring: r2(m.clientRecurring)!,
      newClients: prevListed ? paying.filter(c => !prevListed.has(c.k)).length : null,
      churned: left ? left.length : null, churnPct: r4(churnPct),
      lostRevenue: left ? r2(left.reduce((s, c) => s + c.paid, 0)) : null,
      ltv: churnPct ? r2(m.clientRecurring / active / churnPct) : null,
      clients: m.clients.map(c => ({ ...c, amount: r2(c.amount)!, paid: r2(c.paid)! })),
      upfrontList: m.upfrontList, refundList: m.refundList,
    };
  });
}

const ymOf = (idx: number) => `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;

// ── Coaches ──────────────────────────────────────────────────────────────────
// The GMN Coach column is hand-typed: "Chad", "chad Reihbrandt" and "Chad
// Reihbrandt" are one person; "Brad Meyer, Chad Reihbrandt" is both; "All" and
// anything else with two names is Shared.
export interface CoachBook {
  /** One name for a coach cell: a person, 'Shared' or 'Unassigned'. */
  nameOf: (cell: string) => string;
  /** Who a client counts for (two people = money split 50/50). */
  owners: (c: { k: string; coach: string }) => string[];
  /** Who a refund counts against, or null when it can't be tied to one client. */
  refundOwners: (f: Refund) => string[] | null;
}

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
const isShared = (t: string) => /,|&|\/|\band\b/i.test(t) || /^all$/i.test(t);
const first = (t: string) => t.trim().split(/\s+/)[0].toLowerCase();

export function coachBook(months: CompanyMonth[]): CoachBook {
  const full = new Map<string, string>();
  months.forEach(m => [...m.clients.map(c => c.coach), ...m.upfrontList.map(u => u.coach)].forEach(x => {
    const t = clean(x);
    if (t && !isShared(t) && t.includes(' ')) full.set(first(t), t.split(' ').map(cap).join(' '));
  }));
  const nameOf = (s: string) => {
    const t = clean(s);
    if (!t) return 'Unassigned';
    if (isShared(t)) return 'Shared';
    const f = full.get(first(t));
    if (f && (!t.includes(' ') || f.toLowerCase() === t.toLowerCase())) return f;
    return t.split(' ').map(cap).join(' ');
  };
  // No coach on a tab: the coach the client has on another tab. Nowhere at all
  // (2025 had no coach column): split evenly between the two coaches of the time.
  const known = new Map<string, string>();
  const everyRow = months.flatMap(m => [...m.clients, ...m.upfrontList] as { k: string; coach: string }[]);
  everyRow.forEach(c => { const co = nameOf(c.coach); if (co !== 'Unassigned' && co !== 'Shared' && !known.has(c.k)) known.set(c.k, co); });
  uniq(everyRow.filter(c => nameOf(c.coach) === 'Unassigned' && !known.has(c.k)).map(c => c.k)).sort()
    .forEach((k, i) => known.set(k, i % 2 ? 'Brandon Fielding' : 'Chad Reihbrandt'));
  const who = (c: { k: string; coach: string }) => { const co = nameOf(c.coach); return co === 'Unassigned' ? known.get(c.k) || co : co; };
  const owners = (c: { k: string; coach: string }) => {
    const t = clean(c.coach);
    if (isShared(t) && !/^all$/i.test(t)) {
      const ps = uniq(t.split(/,|&|\/|\band\b/i).map(x => nameOf(x)).filter(x => x !== 'Unassigned' && x !== 'Shared'));
      if (ps.length > 1) return ps;
    }
    return [who(c)];
  };

  const allClients = months.flatMap(m => m.clients);
  const refundOwner = (f: Refund): string | null => {
    const co = nameOf(f.coach);
    if (co !== 'Unassigned') return co;
    if (known.has(f.k)) return known.get(f.k)!;
    const tk = words(f.k).filter(Boolean);
    const byName = tk.length ? uniq(allClients.filter(c => tk.every(t => words(c.k).some(u => similar(u, t)))).map(c => c.k)) : [];
    if (byName.length === 1) return who(allClients.find(c => c.k === byName[0])!);
    const o = first(f.owner);
    const byOwner = o ? uniq(allClients.filter(c => first(c.owner) === o).map(who)) : [];
    return byOwner.length === 1 ? byOwner[0] : null;
  };
  const refundOwners = (f: Refund) => {
    const co = refundOwner(f);
    if (!co) return null;
    const ow = co === 'Shared' ? owners(f) : [co];
    return ow.length === 1 && ow[0] === 'Shared' ? null : ow;
  };
  return { nameOf, owners, refundOwners };
}

/** One coach's numbers on every month tab they have clients, sales or refunds on. */
export function coachMonths(months: CompanyMonth[], book: CoachBook, coach: string): MonthNumbers[] {
  const byIdx = new Map(months.map(m => [m.idx, m]));
  const out: MonthNumbers[] = [];
  months.forEach(m => {
    const n = byIdx.get(m.idx + 1), p = byIdx.get(m.idx - 1);
    const nextListed = n && new Set(n.clients.map(c => c.k));
    const prevListed = p && new Set(p.clients.map(c => c.k));
    let any = false, recurring = 0, upfront = 0, refunds = 0, active = 0, notPaying = 0, lost = 0, lostRevenue = 0, newClients = 0;
    m.clients.forEach(c => {
      const ow = book.owners(c);
      if (!ow.includes(coach)) return;
      any = true;
      if (!c.paying) { notPaying++; return; }
      const mine = c.paid * (1 / ow.length);
      recurring += mine; active++;
      if (nextListed && !nextListed.has(c.k)) { lost++; lostRevenue += mine; }
      if (prevListed && !prevListed.has(c.k)) newClients++;
    });
    m.upfrontList.forEach(u => { const ow = book.owners(u); if (ow.includes(coach)) { any = true; upfront += u.amount / ow.length; } });
    m.refundList.forEach(f => { const ow = book.refundOwners(f); if (ow?.includes(coach)) { any = true; refunds += f.amount / ow.length; } });
    if (!any) return;
    const churnPct = nextListed && active ? lost / active : null;
    const acv = active ? recurring / active : null;
    out.push({
      month: m.month, ym: m.ym, idx: m.idx, inProgress: m.inProgress,
      recurring: r2(recurring)!, upfront: r2(upfront)!, revenue: r2(recurring + upfront)!, refunds: r2(refunds)!, cash: r2(recurring + upfront - refunds)!,
      active, notPaying, acv: r2(acv),
      newClients: prevListed ? newClients : null, churned: nextListed ? lost : null,
      churnPct: r4(churnPct), lostRevenue: nextListed ? r2(lostRevenue) : null,
      ltv: churnPct && acv ? r2(acv / churnPct) : null,
    });
  });
  return out;
}

// ── A range of months ────────────────────────────────────────────────────────
export interface MonthRange { from: CompanyMonth; to: CompanyMonth; months: number; hasPrev: boolean }

/** The months asked for; the last finished month when none (or an unknown one) is. Null = no finished month yet. */
export function pickRange(months: CompanyMonth[], fromYm?: string | null, toYm?: string | null): MonthRange | null {
  const done = months.filter(m => !m.inProgress);
  if (!done.length) return null;
  const at = (ym?: string | null) => months.find(m => m.ym === ym);
  const to = at(toYm) || done[done.length - 1];
  let from = at(fromYm) || to;
  if (from.idx > to.idx) from = to;
  const len = to.idx - from.idx + 1;
  return { from, to, months: len, hasPrev: months.filter(m => m.idx >= from.idx - len && m.idx < from.idx).length === len };
}

/** The eight cards, each with its change vs the same number of months just before. */
export interface Headline {
  revenue: number; revenueChange: number | null;
  upfront: number; upfrontChange: number | null;
  refunds: number; cash: number; cashChange: number | null;
  active: number; activeChange: number | null; notPaying: number; newClients: number | null; churned: number | null;
  acv: number | null; acvChange: number | null;
  churnPct: number | null; churnPctChange: number | null;
  revenueChurn: number | null; revenueChurnChange: number | null; lostRevenue: number | null;
  ltv: number | null; ltvChange: number | null;
}

/**
 * `retainers`: what revenue churn divides by (the company leaves out Twilio / CTM fees).
 * `ltvChurn`: Michael's company card divides by the churn as shown (rounded), his
 * coach cards by the exact churn; a dollar or two apart, kept so both match his.
 */
function headline<T extends MonthNumbers>(rows: T[], range: MonthRange, newClients: number | null, retainers: (m: T) => number, ltvChurn: 'pct' | 'exact'): Headline {
  const { from, to, months: len, hasPrev } = range;
  const a = from.idx, b = to.idx;
  const inR = (x: number, y: number) => rows.filter(r => r.idx >= x && r.idx <= y);
  const sum = (x: number, y: number, f: 'revenue' | 'upfront' | 'refunds' | 'cash') => r2(inR(x, y).reduce((s, r) => s + r[f], 0))!;
  const churn = (x: number, y: number) => {
    const rs = inR(x, y).filter(r => r.churned != null);
    const base = rs.reduce((s, r) => s + r.active, 0), lost = rs.reduce((s, r) => s + r.churned!, 0);
    const money = rs.reduce((s, r) => s + retainers(r), 0), lostMoney = rs.reduce((s, r) => s + (r.lostRevenue || 0), 0);
    return { pct: base ? r4(lost / base) : null, exact: base ? lost / base : null, lost: base ? lost : null, rev: money ? r4(lostMoney / money) : null, lostMoney: rs.length ? r2(lostMoney) : null };
  };
  const cur = (f: 'revenue' | 'upfront' | 'refunds' | 'cash') => sum(a, b, f);
  const prev = (f: 'revenue' | 'upfront' | 'cash') => (hasPrev ? sum(a - len, a - 1, f) : null);
  const end = rows.find(r => r.idx === b), before = rows.find(r => r.idx === a - 1);
  const active = end?.active ?? 0, acv = end?.acv ?? null, acvBefore = before?.acv ?? null;
  const c0 = churn(a, b), c1 = hasPrev ? churn(a - len, a - 1) : null;
  const churnNow = c0[ltvChurn], churnBefore = c1?.[ltvChurn];
  const ltv = churnNow && acv ? acv / churnNow : null;
  const ltvBefore = churnBefore && acvBefore ? acvBefore / churnBefore : null;
  return {
    revenue: cur('revenue'), revenueChange: pctChange(cur('revenue'), prev('revenue')),
    upfront: cur('upfront'), upfrontChange: pctChange(cur('upfront'), prev('upfront')),
    refunds: cur('refunds'), cash: cur('cash'), cashChange: pctChange(cur('cash'), prev('cash')),
    active, activeChange: before ? active - before.active : null, notPaying: end?.notPaying ?? 0, newClients, churned: c0.lost,
    acv, acvChange: pctChange(acv, acvBefore),
    churnPct: c0.pct, churnPctChange: diff(c0.pct, c1?.pct ?? null),
    revenueChurn: c0.rev, revenueChurnChange: diff(c0.rev, c1?.rev ?? null), lostRevenue: c0.lostMoney,
    ltv: r2(ltv), ltvChange: pctChange(ltv, ltvBefore),
  };
}

/** Paying at the end of the range and not listed the month before it, counted for `coach` (or everyone). */
function newInRange(months: CompanyMonth[], range: MonthRange, mine: (c: MonthClient) => boolean): number | null {
  const before = months.find(m => m.idx === range.from.idx - 1);
  if (!before) return null;
  const listed = new Set(before.clients.map(c => c.k));
  return range.to.clients.filter(c => c.paying && !listed.has(c.k) && mine(c)).length;
}

export function companyHeadline(months: CompanyMonth[], range: MonthRange): Headline {
  return headline(months, range, newInRange(months, range, () => true), m => m.clientRecurring, 'pct');
}

export function coachHeadline(months: CompanyMonth[], rows: MonthNumbers[], range: MonthRange, book: CoachBook, coach: string): Headline {
  return headline(rows, range, newInRange(months, range, c => book.owners(c).includes(coach)), m => m.recurring, 'exact');
}

// ── Tables ───────────────────────────────────────────────────────────────────
export interface ManagerRow {
  coach: string; clients: number; revenue: number; share: number | null; acv: number | null;
  newClients: number | null; churned: number | null; churnPct: number | null; ltv: number | null;
}

/** Each coach over the range: paying clients at the end, revenue, churn and lifetime value. */
export function managerTable(months: CompanyMonth[], range: MonthRange, book: CoachBook): ManagerRow[] {
  const { from, to } = range;
  const byIdx = new Map(months.map(m => [m.idx, m]));
  const before = byIdx.get(from.idx - 1);
  const beforeListed = before && new Set(before.clients.map(c => c.k));
  const rows = new Map<string, { clients: number; endRetainers: number; revenue: number; newClients: number; base: number; lost: number }>();
  const get = (co: string) => {
    if (!rows.has(co)) rows.set(co, { clients: 0, endRetainers: 0, revenue: 0, newClients: 0, base: 0, lost: 0 });
    return rows.get(co)!;
  };
  months.filter(m => m.idx >= from.idx && m.idx <= to.idx).forEach(m => {
    m.clients.filter(c => c.paying).forEach(c => { const ow = book.owners(c); ow.forEach(co => { get(co).revenue += c.paid / ow.length; }); });
    m.upfrontList.forEach(u => { const ow = book.owners(u); ow.forEach(co => { get(co).revenue += u.amount / ow.length; }); });
  });
  to.clients.filter(c => c.paying).forEach(c => {
    const ow = book.owners(c);
    ow.forEach(co => {
      const o = get(co);
      o.clients++; o.endRetainers += c.paid / ow.length;
      if (beforeListed && !beforeListed.has(c.k)) o.newClients++;
    });
  });
  for (let i = from.idx; i <= to.idx; i++) {
    const m = byIdx.get(i), n = byIdx.get(i + 1);
    if (!m || !n) continue;
    const nextListed = new Set(n.clients.map(c => c.k));
    m.clients.filter(c => c.paying).forEach(c => book.owners(c).forEach(co => { const o = get(co); o.base++; if (!nextListed.has(c.k)) o.lost++; }));
  }
  const list = Array.from(rows.entries());
  const total = list.reduce((s, [, o]) => s + o.revenue, 0);
  return list.filter(([, o]) => o.clients || o.revenue || o.lost).map(([coach, o]) => {
    const acv = o.clients ? o.endRetainers / o.clients : null;
    const churnPct = o.base ? o.lost / o.base : null;
    return {
      coach, clients: o.clients, revenue: r2(o.revenue)!, share: total ? r4(o.revenue / total) : null, acv: r2(acv),
      newClients: beforeListed ? o.newClients : null, churned: o.base ? o.lost : null, churnPct: r4(churnPct), ltv: churnPct && acv ? r2(acv / churnPct) : null,
    };
  }).sort((a, b) => b.revenue - a.revenue);
}

export interface RosterRow { location: string; owner: string; /** One name, or Shared / Unassigned as on the tab. */ coach: string; /** Who the client counts for. */ coaches: string[]; monthly: number; status: '' | 'New' | 'Not paying this month' }

/** Everyone on the range's last month tab, by coach then amount. */
export function roster(months: CompanyMonth[], range: MonthRange, book: CoachBook): RosterRow[] {
  const before = months.find(m => m.idx === range.from.idx - 1);
  const listed = before && new Set(before.clients.map(c => c.k));
  return range.to.clients.map((c): RosterRow => ({
    location: c.name, owner: c.owner, coach: book.nameOf(c.coach), coaches: book.owners(c), monthly: c.amount,
    status: !c.paying ? 'Not paying this month' : listed && !listed.has(c.k) ? 'New' : '',
  })).sort((a, b) => a.coach.localeCompare(b.coach) || b.monthly - a.monthly);
}

export interface LeftRow { id: string; client: string; owner: string; coaches: string[]; lastMonth: string; monthly: number; since: string; back: boolean }

/** Paying clients in the range who are missing from the next month's tab. */
export function whoLeft(months: CompanyMonth[], range: MonthRange, book: CoachBook): LeftRow[] {
  const byIdx = new Map(months.map(m => [m.idx, m]));
  const last = months[months.length - 1];
  const out: (LeftRow & { idx: number })[] = [];
  months.filter(m => m.idx >= range.from.idx && m.idx <= range.to.idx).forEach(m => {
    const n = byIdx.get(m.idx + 1);
    if (!n) return;
    const next = new Set(n.clients.map(c => c.k));
    m.clients.filter(c => c.paying && !next.has(c.k)).forEach(c => {
      const back = last.clients.some(y => y.k === c.k);
      const later = months.find(x => x.idx > m.idx + 1 && x.clients.some(y => y.k === c.k));
      out.push({
        id: `${m.ym} ${c.k}`, client: c.name, owner: c.owner, coaches: book.owners(c), lastMonth: m.month, monthly: c.paid, back, idx: m.idx,
        since: back ? 'Came back, client now' : later ? `Came back ${later.month}, then left` : 'Gone',
      });
    });
  });
  return out.sort((a, b) => b.idx - a.idx || b.monthly - a.monthly || a.client.localeCompare(b.client))
    .map(r => ({ id: r.id, client: r.client, owner: r.owner, coaches: r.coaches, lastMonth: r.lastMonth, monthly: r.monthly, since: r.since, back: r.back }));
}

/** One client to call back: paid within the last 6 months and isn't on the newest tab. */
export interface GoneRow { id: string; client: string; owner: string; coaches: string[]; /** Handed over from a coach who left. */ was: string; lastMonth: string; monthsGone: number; monthly: number }

/** Brandon left GMN; his old clients are Brad's to call (Michael's rule). */
const HANDED_OVER: Record<string, string> = { 'Brandon Fielding': 'Brad Meyer' };
const CALL_MONTHS = 6;

/** Everyone who left in the last 6 months and hasn't come back, most recent first. */
export function callList(months: CompanyMonth[], book: CoachBook): GoneRow[] {
  const last = months[months.length - 1];
  if (!last) return [];
  const left = whoLeft(months, { from: months[0], to: last, months: months.length, hasPrev: false }, book);
  const idxOf = new Map(months.map(m => [m.month, m.idx]));
  const seen = new Set<string>();
  const out: GoneRow[] = [];
  for (const r of left) {
    const idx = idxOf.get(r.lastMonth)!, k = r.id.slice(r.id.indexOf(' ') + 1);
    if (r.back || idx < last.idx - CALL_MONTHS || seen.has(k)) continue;
    seen.add(k);
    const from = r.coaches.find(c => HANDED_OVER[c]);
    out.push({
      id: r.id, client: r.client, owner: r.owner, coaches: Array.from(new Set(r.coaches.map(c => HANDED_OVER[c] ?? c))), was: from ? `Was ${from.split(' ')[0]}’s client` : '',
      lastMonth: r.lastMonth, monthsGone: last.idx - idx, monthly: r.monthly,
    });
  }
  return out;
}
