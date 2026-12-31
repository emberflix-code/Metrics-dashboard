// What the Claude connector can look up. Read-only: every function here reads
// through the same code as the coach board, the weekly scorecard and the
// marketing log, so Claude's numbers are the app's numbers.
// Never returned: lead names/emails/phones, owner and gym contact details,
// message texts, tokens, passwords, login links.
import { query } from '@/lib/db';
import { can, isSuperadmin } from '@/lib/staffAuth';
import { loadCoachClients, type CoachClient } from '@/lib/coach/scope';
import { computeBoardMetrics, computeMonthPacing } from '@/lib/coach/metrics';
import { costPerLead } from '@/lib/coach/rounding';
import { cplBand } from '@/lib/coach/cplBands';
import { adDaysFor, AD_DAYS_LABEL } from '@/lib/coach/adDays';
import { boardYesterday, daysBetween, resolveBoardRange, type ResolvedBoardRange } from '@/lib/coach/dateRange';
import { normalizeCustomerId } from '@/lib/googleAds';
import { computeScorecard } from '@/lib/scorecard/compute';
import { getSchedule } from '@/lib/scorecard/schedule';
import { currentWeekSoFar, lastFullWeek, periodFromBody } from '@/lib/scorecard/weeks';
import { listChanges, logRange } from '@/lib/marketingLog';
import type { ChangeCategory } from '@/lib/metaActivityFormat';
import type { McpViewer } from './auth';

/** A problem with what was asked for; the message goes back to Claude as is. */
export class McpInputError extends Error {}

const MAX_LOG_DAYS = 92;
const r2 = (n: number) => Math.round(n * 100) / 100;
const LEADS_FROM: Record<string, string> = { meta: 'Meta', sheet: 'leads sheet', ghl: 'GHL' };

// ── Picking clients and dates ───────────────────────────────────────────────

const words = (s: string) => s.toLowerCase().replace(/['’]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
/** Every word of `q` starts a word of `text`: "st john" finds "Anytime Fitness - St. John". */
function hasWords(text: string, q: string): boolean {
  const t = words(text);
  const wanted = words(q);
  return wanted.length > 0 && wanted.every(w => t.some(x => x.startsWith(w)));
}

export interface ClientFilter { search?: string; coach?: string; include_rollups?: boolean }

function filterClients(clients: CoachClient[], f: ClientFilter): CoachClient[] {
  return clients.filter(c =>
    (f.include_rollups || !c.isRollup)
    && (!f.search || hasWords(c.name, f.search))
    && (!f.coach || c.coachName.split(',').some(n => hasWords(n, f.coach!))));
}

/** One client from an id or a name; asks for a clearer name instead of guessing. */
export function pickClient(clients: CoachClient[], ref: string): CoachClient {
  const byId = clients.find(c => c.id === ref.trim());
  if (byId) return byId;
  const exact = clients.filter(c => words(c.name).join(' ') === words(ref).join(' '));
  const found = exact.length ? exact : clients.filter(c => hasWords(c.name, ref));
  if (found.length === 1) return found[0];
  if (!found.length) throw new McpInputError(`No client matches "${ref}". Use list_clients to find the right name.`);
  throw new McpInputError(`"${ref}" matches ${found.length} clients. Ask which one, then use its id: ${found.slice(0, 15).map(c => `${c.name} (${c.id})`).join('; ')}${found.length > 15 ? '; …' : ''}`);
}

export interface RangeArgs { range?: string; since?: string; until?: string }

export function pickRange(a: RangeArgs): ResolvedBoardRange {
  if (a.since || a.until) {
    const r = a.since && a.until ? resolveBoardRange(`custom:${a.since}:${a.until}`) : null;
    if (!r) throw new McpInputError(`Give both since and until as real YYYY-MM-DD dates, since first, ending ${boardYesterday()} (yesterday) or earlier, 2023-01-01 or later, 800 days at most.`);
    return r;
  }
  return resolveBoardRange(a.range || 'last_7d')!;
}

/**
 * Clients whose saved ad data stops before `until`, with a plain warning: a
 * missing day reads as $0 otherwise. The most behind of its accounts decides.
 */
async function dataGaps(clients: CoachClient[], until: string): Promise<Map<string, { data_warning: string }>> {
  const googleOf = (c: CoachClient) => (c.googleDataSource === 'api' ? c.googleCustomerIds.map(normalizeCustomerId) : []);
  const [meta, google] = await Promise.all([
    query<{ id: string; d: string | null }>(`SELECT account_id AS id, last_success_until::text AS d FROM agency_meta_sync_state WHERE account_id = ANY($1)`,
      [Array.from(new Set(clients.flatMap(c => c.adAccountIds)))]),
    query<{ id: string; d: string | null }>(`SELECT customer_id AS id, to_char(last_success_until, 'YYYY-MM-DD') AS d FROM google_ads_sync_state WHERE customer_id = ANY($1)`,
      [Array.from(new Set(clients.flatMap(googleOf)))]),
  ]);
  const m = new Map(meta.map(r => [r.id, r.d]));
  const g = new Map(google.map(r => [r.id, r.d]));
  const out = new Map<string, { data_warning: string }>();
  for (const c of clients) {
    // '' (never synced) sorts first.
    const last = [...c.adAccountIds.map(a => m.get(a)), ...googleOf(c).map(a => g.get(a))].map(d => (d || '').slice(0, 10)).sort()[0];
    if (last === '') out.set(c.id, { data_warning: 'One of its ad accounts has no saved data, so spend and leads may be missing' });
    else if (last && last < until) out.set(c.id, { data_warning: `Ad data saved only through ${last}; later days are missing` });
  }
  return out;
}

function sortRows<T extends { name: string }>(rows: T[], key: keyof T, order: 'asc' | 'desc'): T[] {
  const dir = order === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = a[key], y = b[key];
    // Blanks always last, whichever way it is sorted.
    if (x == null || y == null) return x == null && y == null ? a.name.localeCompare(b.name) : x == null ? 1 : -1;
    const d = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
    return d * dir || a.name.localeCompare(b.name);
  });
}

/** Rows cut to the limit, with the real count so nobody mistakes a page for the whole list. */
const page = <T>(rows: T[], limit: number) => ({ matched: rows.length, shown: Math.min(rows.length, limit), rows: rows.slice(0, limit) });

// ── Tools ───────────────────────────────────────────────────────────────────

export async function listClients(v: McpViewer, a: ClientFilter & { include_inactive?: boolean; limit: number }) {
  const clients = await loadCoachClients(v.scope, { includeInactive: !!a.include_inactive && v.scope.isAdmin });
  return page(filterClients(clients, a).map(c => ({
    id: c.id, name: c.name, coach: c.coachName || null,
    offer: (c.offerDetails && /^unique offer/i.test(c.offer) ? c.offerDetails : c.offer) || null,
    marketing_type: c.marketingType || null, launch_date: c.launchDate || null,
    platforms: [c.adAccountIds.length ? 'Meta' : '', c.googleDataSource === 'api' && c.googleCustomerIds.length ? 'Google' : c.googleSheetTab ? 'Google (sheet)' : ''].filter(Boolean),
    dashboard_counts_leads_from: LEADS_FROM[c.leadsSource] ?? c.leadsSource,
    monthly_budget: c.monthlyBudget,
    ...(c.active ? {} : { inactive: true }), ...(c.isRollup ? { rollup: true } : {}),
  })), a.limit);
}

export type PerformanceSort = 'name' | 'total_spend' | 'meta_spend' | 'meta_leads' | 'meta_cpl' | 'google_spend' | 'google_leads' | 'google_cpl' | 'spend_change_pct';

export async function adPerformance(v: McpViewer, a: ClientFilter & RangeArgs & { min_cpl?: number; max_cpl?: number; sort_by: PerformanceSort; order?: 'asc' | 'desc'; limit: number }) {
  const range = pickRange(a);
  const clients = filterClients(await loadCoachClients(v.scope), a);
  const [metrics, gaps] = await Promise.all([
    computeBoardMetrics(clients, ['spend', 'leads', 'cpl', 'g_spend', 'g_leads', 'g_cpl', 'total_spend', 'spend_delta'], range.since, range.until),
    dataGaps(clients, range.until),
  ]);
  const all = clients.map(c => {
    const m = metrics[c.id] || {};
    const cpl = m.cpl ?? null;
    return {
      id: c.id, name: c.name, coach: c.coachName || null,
      meta_spend: m.spend ?? null, meta_leads: m.leads ?? null, meta_cpl: cpl, meta_cpl_color: cpl === null ? null : cplBand(c.name, cpl),
      // Only clients with Google Ads connected have these.
      ...(m.g_spend != null ? { google_spend: m.g_spend, google_leads: m.g_leads ?? null, google_cpl: m.g_cpl ?? null } : {}),
      total_spend: m.total_spend ?? null, spend_change_pct: m.spend_delta ?? null,
      dashboard_counts_leads_from: LEADS_FROM[c.leadsSource] ?? c.leadsSource,
      ...(c.isRollup ? { rollup: true } : {}),
      ...(c.googleDataSource !== 'api' && c.googleSheetTab ? { google_missing: 'This client’s Google numbers come from a sheet and are not included here' } : {}),
      ...gaps.get(c.id),
    };
  });
  const byCpl = a.min_cpl !== undefined || a.max_cpl !== undefined;
  const rows = byCpl ? all.filter(r => r.meta_cpl !== null && r.meta_cpl >= (a.min_cpl ?? 0) && r.meta_cpl <= (a.max_cpl ?? Infinity)) : all;
  // Rollups re-count their clubs' spend: left out of totals, like the coach board.
  const own = rows.filter(r => !r.rollup);
  const sum = (k: 'meta_spend' | 'meta_leads' | 'google_spend' | 'google_leads' | 'total_spend') => r2(own.reduce((s, r) => s + (r[k] ?? 0), 0));
  const totals = { clients: own.length, meta_spend: sum('meta_spend'), meta_leads: sum('meta_leads'), google_spend: sum('google_spend'), google_leads: sum('google_leads'), total_spend: sum('total_spend') };
  return {
    dates: { since: range.since, until: range.until, label: range.label },
    ...(range.until > boardYesterday() ? { note: 'This period has no finished day yet, so its numbers are not ready.' } : {}),
    totals: { ...totals, meta_cpl: costPerLead(totals.meta_spend, totals.meta_leads), google_cpl: costPerLead(totals.google_spend, totals.google_leads) },
    ...page(sortRows(rows, a.sort_by, a.order ?? (a.sort_by === 'name' ? 'asc' : 'desc')), a.limit),
    // A cost-per-lead filter can't catch these: they spent and have no cost per lead at all.
    ...(byCpl ? { spent_with_no_meta_leads: all.filter(r => (r.meta_spend ?? 0) > 0 && !r.meta_leads).map(r => ({ name: r.name, meta_spend: r.meta_spend })) } : {}),
  };
}

export type PacingStatus = 'on_track' | 'a_little_over' | 'a_little_under' | 'over' | 'under';
/** The coach board's bands: green 90–110%, amber 75–125%, red outside that. */
function pacingStatus(pct: number): PacingStatus {
  if (pct >= 90 && pct <= 110) return 'on_track';
  if (pct > 110) return pct <= 125 ? 'a_little_over' : 'over';
  return pct >= 75 ? 'a_little_under' : 'under';
}

export async function budgetPacing(v: McpViewer, a: ClientFilter & { status?: PacingStatus[]; limit: number }) {
  const yesterday = boardYesterday();
  const clients = filterClients(await loadCoachClients(v.scope), { ...a, include_rollups: false });
  const [metrics, gaps] = await Promise.all([
    computeMonthPacing(clients, ['monthly_budget', 'mtd_spend', 'pacing'], yesterday), dataGaps(clients, yesterday)]);
  const withBudget = clients.filter(c => c.monthlyBudget);
  const rows = withBudget.map(c => {
    const m = metrics[c.id] || {};
    const pct = m.pacing ?? null;
    return {
      id: c.id, name: c.name, coach: c.coachName || null, monthly_budget: m.monthly_budget ?? null, spent_this_month: m.mtd_spend ?? null,
      should_have_spent_by_now: m.pacing_target ?? null, pacing_pct: pct, status: pct === null ? null : pacingStatus(pct), ads_run: AD_DAYS_LABEL[adDaysFor(c.name)],
      ...gaps.get(c.id),
    };
  }).filter(r => !a.status?.length || (r.status !== null && a.status.includes(r.status)));
  return {
    month: yesterday.slice(0, 7), through: yesterday,
    ...page(sortRows(rows, 'pacing_pct', 'desc'), a.limit),
    // Not judged at all, so say so; named only when the question wasn't about one status.
    clients_with_no_budget_set: a.status?.length ? clients.length - withBudget.length : clients.filter(c => !c.monthlyBudget).map(c => c.name),
  };
}

export async function clubScorecard(v: McpViewer, a: { client: string; week_start?: string; since?: string; until?: string; this_week?: boolean }) {
  const c = pickClient(await loadCoachClients(v.scope), a.client);
  if (c.isRollup) throw new McpInputError(`${c.name} is a rollup of several clubs and has no scorecard. Use ad_performance with include_rollups.`);
  const weekStart = (await getSchedule({ id: c.id, coachName: c.coachName })).effective.weekStart;
  const week = a.since || a.until ? periodFromBody({ since: a.since, until: a.until })
    : a.week_start ? periodFromBody({ week: a.week_start })
      : a.this_week ? currentWeekSoFar(weekStart) : lastFullWeek(weekStart);
  if (!week) {
    throw new McpInputError(a.this_week && !a.since && !a.until && !a.week_start
      ? 'This club’s week started today, so no day of it has finished yet. Leave this_week out for last week.'
      : 'Use week_start (first day of a 7-day week that has ended) or since + until (1 to 31 days that have ended). Dates are YYYY-MM-DD.');
  }
  const s = await computeScorecard(c, week);
  return {
    client: s.name, id: s.clientId, coach: s.coachName || null, launch_date: s.launchDate,
    period: s.week, compared_with: s.prev, change_pct: s.change, week_not_finished: s.partial,
    pacing: s.pacing, sales: s.sales, starting_point_sessions: s.insight.sps, best_ad: s.insight.bestAd, month_so_far: s.insight.month,
    where_numbers_come_from: s.sources, data_through: s.dataThrough,
    ...(s.incomplete ? { data_incomplete: true } : {}), ...(s.warnings.length ? { problems: s.warnings } : {}),
  };
}

export async function marketingChanges(v: McpViewer, a: { since?: string; until?: string; client?: string; categories?: ChangeCategory[]; search?: string; possible_mistakes_only?: boolean; limit: number }) {
  if (!!a.since !== !!a.until) throw new McpInputError('Give both since and until (YYYY-MM-DD), or neither for the last 7 days.');
  const range = a.since && a.until ? logRange('custom', a.since, a.until) : logRange('7', null, null);
  const days = daysBetween(range.since, range.until) + 1;
  if (!(days >= 1 && days <= MAX_LOG_DAYS)) throw new McpInputError(`Pick 1 to ${MAX_LOG_DAYS} days, since first.`);
  // The log's people are all staff with the Marketer module, who see every client.
  const client = a.client ? pickClient(await loadCoachClients({ isAdmin: true, coachName: '' }, { includeInactive: true }), a.client) : null;
  const canPublish = can(v.staff, 'marketing_log.publish');
  const [log, [state]] = await Promise.all([
    listChanges(
      { userId: v.staff.id, seeAll: canPublish || can(v.staff, 'users.manage'), canPublish, superadmin: isSuperadmin(v.staff.email) },
      { since: range.since, until: range.until, clientId: client?.id, categories: a.categories, search: a.search }),
    query<{ at: string | null }>(`SELECT to_char(MAX(last_run_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"') AS at FROM meta_activity_state`),
  ]);
  const rows = log.rows.map(r => ({
    time_utc: r.time, by: r.actorName || null, client: r.clientName ?? r.scopeName, campaign: r.campaignName, category: r.category, change: r.text,
    possible_mistakes: r.flags.filter(f => !f.hidden).map(f => (f.fixed ? `${f.text} (${f.fixed})` : f.text)),
  })).filter(r => !a.possible_mistakes_only || r.possible_mistakes.length > 0);
  return {
    dates: { since: range.since, until: range.until }, ...(client ? { client: client.name } : {}), log_last_updated_utc: state?.at ?? null,
    ...(log.restrictedToOwn ? { note: 'Only this person’s own changes. Name a client to see everyone’s changes on it.' } : {}),
    ...(log.truncated ? { incomplete: 'Too many changes in these dates; the oldest are missing. Use fewer days.' } : {}),
    ...page(rows, a.limit),
  };
}
