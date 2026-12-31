// Weekly scorecard numbers for one club, Friday → Thursday, compared with the
// week before. Server only. Uses the product's own code paths so every number
// matches what the dashboard and the coach board show:
//   spend      — coach board cache sums (Meta campaign rows + campaign filter; Google API)
//   leads      — the club's dashboard Leads source (Meta results, leads sheet, or GHL),
//                plus Google Ads conversions for Google API clubs. Each channel is
//                rounded to whole leads first; totals, costs and % changes use the
//                whole numbers shown (decision 2026-12-24).
//   bookings   — the dashboard's Bookings card rule (getCalendarBookings, user
//                decision 2026-12-29): each person once, cancelled kept, staff and
//                internal entries out; Total and Paid (= has the ad lead tag)
//   sales      — Won rows on the club's CPA tracker tab, valued at the club's own
//                LTV setting (same as its dashboard; user decision 2026-12-29)
//   pacing     — the coach board's month pacing, as of the week's last day
// No names, emails or phones of leads are read into the result: counts only.
import { query } from '@/lib/db';
import { decrypt } from '@/lib/crypto';
import type { CoachClient } from '@/lib/coach/scope';
import { computeBoardMetrics, computeMonthPacing, cachedThrough } from '@/lib/coach/metrics';
import { costPerLead } from '@/lib/coach/rounding';
import { addDays, boardToday } from '@/lib/coach/dateRange';
import { getAdminClientMetaScope, getAccountTimezone, matchesCampaignFilter } from '@/lib/meta';
import { fetchGhlLeads, fetchGhlFormSubmissions, collectGhlLeads, resolveGhlTimezone } from '@/lib/ghl';
import { loadUntaggedLeadContext } from '@/lib/ghlOurCampaigns';
import { fetchSheetRows } from '@/lib/sheets';
import { fetchAcquisitionRows } from '@/lib/acquisitionSheet';
import { getCalendarBookings } from '@/lib/calendarBookings';
import { proratedRetainerForRange } from '@/lib/retainer';
import { readToday } from '@/lib/liveToday';
import { previousWeek, isWeekLong, type ScorecardWeek } from './weeks';

export interface ScorecardPeriod {
  since: string;
  until: string;
  spend: number;
  metaSpend: number | null;
  googleSpend: number | null;
  /** Whole leads: Meta channel (dashboard source) + Google; null when no source could be read. */
  leads: number | null;
  metaLeads: number | null;
  googleLeads: number | null;
  cpl: number | null;
  bookingsTotal: number | null;
  bookingsPaid: number | null;
  /** Spend ÷ paid bookings (calls from ad leads). */
  costPerBooking: number | null;
  sales: number | null;
}

export interface ScorecardSales {
  week: number;
  prevWeek: number;
  /** Month of the week's last day, 1st → that day. */
  month: number;
  monthLabel: string;
  /** Since the club's launch date (or the first tracker row when no launch date). */
  total: number;
  totalSince: string;
  valuePerSale: number | null;
  revenue: number | null;
  /** (Meta spend + GMN fee, month 1st → week end) ÷ month's sales, like the CPA card; null with no sales. */
  monthCost: number | null;
}

/** One earlier full week, for trends and the booking rate. */
export interface ScorecardEarlierWeek { since: string; until: string; spend: number; leads: number | null; cpl: number | null; bookingsPaid: number | null }

/** Extra facts the suggested lines draw on (lib/scorecard/email.ts suggestedLines). Counts only, no names. */
export interface ScorecardInsight {
  /** The two full weeks before `prev`, newest first. Empty for this-week-so-far and custom dates. */
  earlier: ScorecardEarlierWeek[];
  /** Starting Point Sessions (dashboard SPS card rule). null = the club records no SPS. */
  sps: { week: { paid: number; total: number }; prev: { paid: number; total: number } | null } | null;
  /** The running Meta ad with the most leads this period (5+), as Meta counts them. */
  bestAd: { title: string; type: string; leads: number; cpl: number | null } | null;
  /** Month so far, in the last 7 days of a month (full weeks only), vs last month's finished numbers. */
  month: { label: string; leads: number; spend: number; cpl: number | null; last: { label: string; leads: number; cpl: number | null } | null } | null;
  /** Last month's new members and cost per member (CPA card rule), for comparison. */
  salesLastMonth: { label: string; count: number; cost: number | null } | null;
}

export interface Scorecard {
  clientId: string;
  name: string;
  coachName: string;
  ownerFirstName: string;
  /** Club launch date, when set (sales "since launch"). */
  launchDate: string | null;
  week: ScorecardPeriod;
  prev: ScorecardPeriod;
  /** "This week so far": the current week through yesterday (ET), vs the same days a week earlier. */
  partial: boolean;
  /** % change vs the week before, 1 decimal; null when last week was 0 or missing. */
  change: { spend: number | null; leads: number | null; cpl: number | null; bookingsPaid: number | null; bookingsTotal: number | null };
  pacing: { budget: number; spent: number; pct: number | null; monthLabel: string; /** Spend due by the week's last day. */ target: number | null } | null;
  sales: ScorecardSales | null;
  sources: { leads: string; google: string; bookings: string };
  /** Ad data cached through (earliest of Meta/Google for this club). */
  dataThrough: string | null;
  /** True when the cache doesn't reach the week's last day yet. */
  incomplete: boolean;
  /** Problems reading a source, safe to show staff (no tokens). */
  warnings: string[];
  insight: ScorecardInsight;
  /** Set when the period ends today: when today's numbers were read. Pacing still counts through yesterday. */
  liveToday: { day: string; readAt: string } | null;
}

interface ClubConfig {
  ghl_token_enc: string; ghl_location_id: string; ghl_leads_tag: string;
  booking_calendar_ids: string[] | null; sheet_id: string; sheet_tab: string;
  cpa_sheet_id: string; cpa_sheet_tab: string; ltv_value: string | null; google_leads_source: string;
  retainer_mode: 'flat' | 'monthly'; retainer_flat_amount: string | null;
}

const pctChange = (now: number | null, before: number | null): number | null =>
  now === null || before === null || before === 0 ? null : Math.round(((now - before) / Math.abs(before)) * 1000) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthLabel = (day: string) => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;
type Range = { since: string; until: string };
/** Last day of `day`'s month. */
const monthLast = (day: string) => { const d = new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)); return d.toISOString().slice(0, 10); };
const monthFirst = (day: string) => `${day.slice(0, 7)}-01`;
const BEST_AD_MIN_LEADS = 5;

export async function computeScorecard(c: CoachClient, w: ScorecardWeek): Promise<Scorecard> {
  const p = previousWeek(w);
  const warnings: string[] = [];
  const [cfg] = await query<ClubConfig>(
    `SELECT ghl_token_enc, ghl_location_id, ghl_leads_tag, booking_calendar_ids, sheet_id, sheet_tab,
            cpa_sheet_id, cpa_sheet_tab, ltv_value::text AS ltv_value, google_leads_source,
            retainer_mode, retainer_flat_amount::text AS retainer_flat_amount
       FROM clients WHERE id = $1`, [c.id]);
  if (!cfg) throw new Error('Client not found');

  // ── Today, only when the period ends today: read live, not from the saved data ──
  const today = boardToday(), yesterday = addDays(today, -1);
  const hasGhl = !!(cfg.ghl_token_enc && cfg.ghl_location_id);
  const calendars = (cfg.booking_calendar_ids || []).filter(Boolean);
  const live = w.until === today ? await readToday(c, today, hasGhl && calendars.length ? cfg.ghl_location_id : null) : null;
  if (live) warnings.push(...live.warnings);
  /** Saved sums for a period, plus today's live numbers when it ends today. */
  async function sums(metricKeys: string[], since: string, until: string) {
    const withToday = live && until === live.day;
    const m = (await computeBoardMetrics([c], metricKeys, since, withToday ? yesterday : until))[c.id] || {};
    if (!withToday) return m;
    const add = (v: number | null | undefined, n: number | undefined) => (n === undefined ? v : (v || 0) + n);
    return { ...m, spend: add(m.spend, live.meta?.spend), leads: add(m.leads, live.meta?.leads), g_spend: add(m.g_spend, live.google?.spend), g_leads: add(m.g_leads, live.google?.leads) };
  }

  // ── Spend + Meta results + Google conversions (cache) ──
  const keys = ['spend', 'leads', 'g_spend', 'g_leads'];
  // Extra periods for the suggested lines: two earlier full weeks (trends, booking
  // rate) and, in a month's last 7 days, the month so far.
  const fullWeek = !w.partial && !live && isWeekLong(w);
  const earlierRanges: Range[] = [];
  if (fullWeek) { const a = previousWeek(p); earlierRanges.push(a, previousWeek(a)); }
  const daysLeftInMonth = Number(monthLast(w.until).slice(8)) - Number(w.until.slice(8));
  const monthRange: Range | null = fullWeek && daysLeftInMonth < 7 ? { since: monthFirst(w.until), until: w.until } : null;
  const ranges: Range[] = [w, p, ...earlierRanges, ...(monthRange ? [monthRange] : [])];
  const ms = await Promise.all(ranges.map(r => sums(keys, r.since, r.until)));
  const [mw, mp] = ms;

  // ── GHL (only when it's needed: GHL leads source or booking calendars) ──
  let ghlTz: string | null = null;
  let token = '';
  if (hasGhl && (c.leadsSource === 'ghl' || calendars.length)) {
    try {
      token = decrypt(cfg.ghl_token_enc);
      ghlTz = await resolveGhlTimezone(token, cfg.ghl_location_id, async () => {
        const bm = await query<{ token_enc: string; account_ids: string[] }>(`SELECT token_enc, account_ids FROM agency_bm_connections`);
        const tokenByAccount = new Map<string, string>();
        for (const b of bm) for (const a of b.account_ids || []) if (!tokenByAccount.has(a)) tokenByAccount.set(a, b.token_enc);
        const scope = await getAdminClientMetaScope({ ad_account_ids: c.adAccountIds, campaign_filter: c.campaignFilter, google_data_source: c.googleDataSource }, Array.from(tokenByAccount.keys()));
        const acc = scope.accountIds[0];
        return acc && tokenByAccount.get(acc) ? getAccountTimezone(acc, decrypt(tokenByAccount.get(acc)!)) : null;
      });
    } catch (err) {
      warnings.push(`GHL: ${(err instanceof Error ? err.message : 'could not connect').slice(0, 160)}`);
    }
  }

  // ── Meta-channel leads per the dashboard's Leads source ──
  const nulls = () => ranges.map(() => null as number | null);
  async function metaChannelLeads(): Promise<(number | null)[]> {
    if (c.leadsSource === 'sheet') {
      if (!c.hasLeadsSheet) { warnings.push('Leads sheet tab not set'); return nulls(); }
      try {
        const { rows, failedTabs } = await fetchSheetRows(cfg.sheet_id.trim(), cfg.sheet_tab);
        if (failedTabs.length) throw new Error(`tab(s) failed to load: ${failedTabs.join(', ')}`);
        const sum = (since: string, until: string) => rows.filter(r => r.day >= since && r.day <= until).reduce((s, r) => s + (r.leads || 0), 0);
        return ranges.map(r => Math.round(sum(r.since, r.until)));
      } catch (err) {
        warnings.push(`Leads sheet: ${(err instanceof Error ? err.message : 'failed').slice(0, 160)}`);
        return nulls();
      }
    }
    if (c.leadsSource === 'ghl') {
      if (!token || !ghlTz) { warnings.push('GHL leads: GHL not connected'); return nulls(); }
      try {
        const [leads, subs] = await Promise.all([
          fetchGhlLeads({ token, locationId: cfg.ghl_location_id, leadsTag: cfg.ghl_leads_tag }),
          fetchGhlFormSubmissions({ token, locationId: cfg.ghl_location_id }),
        ]);
        const count = async (since: string, until: string) => {
          const untagged = await loadUntaggedLeadContext({ clientId: c.id, token, leads: leads.rows, submissions: subs.rows, leadsTag: cfg.ghl_leads_tag || '', since, until });
          return collectGhlLeads({ leads: leads.rows, submissions: subs.rows, leadsTag: cfg.ghl_leads_tag || '', timezone: ghlTz!, since, until, ...untagged }).length;
        };
        // The week and the week before decide the email; the extra periods only feed
        // lines, so they share one lead context over their whole span (collectGhlLeads
        // still cuts each period by date) and a failure there just drops those lines.
        const extraRanges = ranges.slice(2);
        const extraCounts = async (): Promise<(number | null)[]> => {
          if (!extraRanges.length) return [];
          const since = extraRanges.map(r => r.since).sort()[0], until = extraRanges.map(r => r.until).sort().slice(-1)[0];
          const untagged = await loadUntaggedLeadContext({ clientId: c.id, token, leads: leads.rows, submissions: subs.rows, leadsTag: cfg.ghl_leads_tag || '', since, until });
          return extraRanges.map(r => collectGhlLeads({ leads: leads.rows, submissions: subs.rows, leadsTag: cfg.ghl_leads_tag || '', timezone: ghlTz!, since: r.since, until: r.until, ...untagged }).length);
        };
        const [main, extra] = await Promise.all([
          Promise.all([count(w.since, w.until), count(p.since, p.until)]),
          extraCounts().catch(() => extraRanges.map(() => null)),
        ]);
        return [...main, ...extra];
      } catch (err) {
        warnings.push(`GHL leads: ${(err instanceof Error ? err.message : 'failed').slice(0, 160)}`);
        return nulls();
      }
    }
    // 'meta': Meta's own results.
    if (!c.adAccountIds.length && !c.isRollup) return nulls();
    return ms.map(m => Math.round(Number(m.leads) || 0));
  }
  const metaLeadsAll = await metaChannelLeads();
  const [metaLeadsW, metaLeadsP] = metaLeadsAll;

  // ── Google leads: Google Ads conversions for API clubs, whole leads ──
  const googleApi = c.googleDataSource === 'api' && c.googleCustomerIds.length > 0;
  const googleFromGhl = googleApi && cfg.google_leads_source === 'ghl';
  if (googleFromGhl) warnings.push('This club’s dashboard counts Google leads from GHL; they aren’t in this view yet');
  const gLeads = (m: Record<string, unknown>) => (googleApi && !googleFromGhl && m.g_leads !== null && m.g_leads !== undefined ? Math.round(Number(m.g_leads)) : null);

  // ── Bookings ──
  type Booked = { total: number; paid: number; sps: { paid: number; total: number } | null };
  async function bookings(since: string, until: string): Promise<Booked | null> {
    if (!calendars.length || !ghlTz) return null;
    const r = await getCalendarBookings({ locationId: cfg.ghl_location_id, leadsTag: cfg.ghl_leads_tag || '', bookingCalendarIds: calendars }, since, until, ghlTz);
    if (!r.synced) throw new Error('the nightly GHL copy hasn’t run for this location yet');
    if (r.bookings.total === null || r.bookings.paid === null) return null;
    const sps = r.sps.total === null || r.sps.paid === null ? null : { paid: r.sps.paid, total: r.sps.total };
    return { total: r.bookings.total, paid: r.bookings.paid, sps };
  }
  const [bw, bp] = await Promise.all([bookings(w.since, w.until), bookings(p.since, p.until)]).catch(err => {
    warnings.push(`Bookings: ${(err instanceof Error ? err.message : 'failed').slice(0, 160)}`);
    return [null, null] as const;
  });
  const bEarlier = bw ? await Promise.all(earlierRanges.map(r => bookings(r.since, r.until).catch(() => null))) : earlierRanges.map(() => null);

  /** Cost per sale for the month so far, the CPA card's way: (Meta spend + retainer for months with spend) ÷ sales. */
  async function monthCostPerSale(monthSince: string, won: number, until: string = w.until): Promise<number | null> {
    const [m, retainers] = await Promise.all([
      sums(['spend'], monthSince, until),
      query<{ month: string; amount: string }>(`SELECT to_char(month, 'YYYY-MM') AS month, amount FROM client_retainers WHERE client_id = $1`, [c.id]),
    ]);
    const spend = Number(m.spend) || 0;
    const retainer = proratedRetainerForRange(monthSince, until, {
      mode: cfg.retainer_mode === 'monthly' ? 'monthly' : 'flat',
      flatAmount: Number(cfg.retainer_flat_amount) || 0,
      monthlyAmounts: Object.fromEntries(retainers.map(r => [r.month, Number(r.amount)])),
      monthsWithSpend: { [monthSince.slice(0, 7)]: spend > 0 },
    });
    return r2((spend + retainer) / won);
  }

  // ── Sales from the CPA tracker ──
  let sales: ScorecardSales | null = null;
  let salesLastMonth: ScorecardInsight['salesLastMonth'] = null;
  if (c.cpaEnabled) {
    try {
      const acq = await fetchAcquisitionRows(cfg.cpa_sheet_id, cfg.cpa_sheet_tab);
      if (acq.failedTabs.length) warnings.push(`Sales tracker: tab(s) failed to load: ${acq.failedTabs.join(', ')}`);
      const won = acq.rows.filter(r => r.won);
      const firstRow = acq.rows.reduce((m, r) => (!m || r.day < m ? r.day : m), '');
      const totalSince = c.launchDate || firstRow || w.since;
      const n = (since: string, until: string) => won.filter(r => r.day >= since && r.day <= until).length;
      const value = cfg.ltv_value !== null && Number(cfg.ltv_value) > 0 ? Number(cfg.ltv_value) : null;
      const total = n(totalSince, w.until);
      const monthSince = `${w.until.slice(0, 7)}-01`;
      const month = n(monthSince, w.until);
      sales = {
        week: n(w.since, w.until), prevWeek: n(p.since, p.until),
        month, monthLabel: monthLabel(w.until),
        total, totalSince, valuePerSale: value, revenue: value === null ? null : r2(total * value),
        monthCost: month > 0 ? await monthCostPerSale(monthSince, month) : null,
      };
      // Last month, for "better than November's $520".
      const lastUntil = addDays(monthSince, -1), lastSince = monthFirst(lastUntil);
      const lastCount = n(lastSince, lastUntil);
      if (month > 0 && lastCount > 0 && lastSince >= totalSince.slice(0, 7) + '-01') {
        salesLastMonth = { label: monthLabel(lastUntil), count: lastCount, cost: await monthCostPerSale(lastSince, lastCount, lastUntil).catch(() => null) };
      }
    } catch (err) {
      warnings.push(`Sales tracker: ${(err instanceof Error ? err.message : 'failed').slice(0, 160)}`);
    }
  }

  function period(m: Record<string, unknown>, since: string, until: string, metaLeads: number | null, b: { total: number; paid: number } | null, won: number | null): ScorecardPeriod {
    const metaSpend = m.spend === undefined || m.spend === null ? null : Number(m.spend);
    const googleSpend = m.g_spend === undefined || m.g_spend === null ? null : Number(m.g_spend);
    const spend = r2((metaSpend || 0) + (googleSpend || 0));
    const googleLeads = gLeads(m);
    const leads = metaLeads === null && googleLeads === null ? null : (metaLeads || 0) + (googleLeads || 0);
    return {
      since, until, spend, metaSpend, googleSpend, leads, metaLeads, googleLeads,
      cpl: leads === null ? null : costPerLead(spend, leads),
      bookingsTotal: b ? b.total : null, bookingsPaid: b ? b.paid : null,
      costPerBooking: b && b.paid > 0 ? costPerLead(spend, b.paid) : null,
      sales: won,
    };
  }
  const week = period(mw, w.since, w.until, metaLeadsW, bw, sales ? sales.week : null);
  const prev = period(mp, p.since, p.until, metaLeadsP, bp, sales ? sales.prevWeek : null);

  // ── Pacing as of the week's last day (yesterday when that is today: a part day would read as behind) ──
  const paceDay = live ? yesterday : w.until;
  const pm = (await computeMonthPacing([c], ['monthly_budget', 'mtd_spend', 'pacing'], paceDay))[c.id] || {};
  const target = pm.pacing_target === null || pm.pacing_target === undefined ? null : Number(pm.pacing_target);
  const pacing = pm.monthly_budget ? {
    budget: Number(pm.monthly_budget), spent: Number(pm.mtd_spend) || 0,
    pct: pm.pacing === null || pm.pacing === undefined ? null : Number(pm.pacing), monthLabel: monthLabel(paceDay), target,
  } : null;

  // ── Freshness ──
  const ct = await cachedThrough([c]);
  const through = [ct.meta, googleApi ? ct.google : null].filter((d): d is string => !!d).sort()[0] ?? null;
  const incomplete = !!through && through < (live ? yesterday : w.until);

  // ── Suggested-line facts ──
  const earlier: ScorecardEarlierWeek[] = earlierRanges.map((r, i) => {
    const pr = period(ms[2 + i], r.since, r.until, metaLeadsAll[2 + i] ?? null, bEarlier[i] ?? null, null);
    return { since: r.since, until: r.until, spend: pr.spend, leads: pr.leads, cpl: pr.cpl, bookingsPaid: pr.bookingsPaid };
  });
  let month: ScorecardInsight['month'] = null;
  if (monthRange) {
    const mi = ranges.length - 1;
    const pm2 = period(ms[mi], monthRange.since, monthRange.until, metaLeadsAll[mi] ?? null, null, null);
    if (pm2.leads !== null) {
      const lastUntil = addDays(monthRange.since, -1);
      const [lm] = await query<{ leads: number | null; spend: string; google_leads: number | null; meta_leads: number | null }>(
        `SELECT leads, spend::text AS spend, google_leads, meta_leads FROM club_monthly_stats WHERE client_id = $1 AND month = $2 AND complete`,
        [c.id, monthFirst(lastUntil)]).catch(() => []);
      // No comparison with the launch month (a part month) or a month under 10 leads.
      const lastIsLaunch = !!c.launchDate && c.launchDate.slice(0, 7) >= lastUntil.slice(0, 7);
      const lastLeads = lm && lm.leads !== null && !lastIsLaunch && Number(lm.leads) >= 10 ? Number(lm.leads) : null;
      month = {
        label: monthLabel(monthRange.until), leads: pm2.leads, spend: pm2.spend, cpl: pm2.cpl,
        last: lastLeads !== null && lastLeads > 0 ? { label: monthLabel(lastUntil), leads: lastLeads, cpl: costPerLead(Number(lm!.spend) || 0, lastLeads) } : null,
      };
    }
  }
  const bestAd = await bestAdFor(c, w).catch(() => null);
  const insight: ScorecardInsight = {
    earlier,
    sps: bw?.sps ? { week: bw.sps, prev: bp?.sps ?? null } : null,
    bestAd, month, salesLastMonth,
  };

  const leadsLabel = c.leadsSource === 'ghl' ? 'GHL (ad leads, same as the dashboard)' : c.leadsSource === 'sheet' ? 'Leads sheet (same as the dashboard)' : 'Meta results (same as the dashboard)';
  return {
    clientId: c.id, name: c.name, coachName: c.coachName,
    ownerFirstName: (c.contactName || '').trim().split(/\s+/)[0] || '',
    launchDate: c.launchDate || null,
    week, prev, partial: !!w.partial,
    change: {
      spend: pctChange(week.spend, prev.spend), leads: pctChange(week.leads, prev.leads), cpl: pctChange(week.cpl, prev.cpl),
      bookingsPaid: pctChange(week.bookingsPaid, prev.bookingsPaid), bookingsTotal: pctChange(week.bookingsTotal, prev.bookingsTotal),
    },
    pacing, sales,
    sources: {
      leads: leadsLabel,
      google: googleFromGhl ? 'Google leads from GHL — not included yet' : googleApi ? 'Google Ads conversions, whole leads' : c.googleSheetTab ? 'Google from the sheet — not included' : 'No Google',
      bookings: calendars.length ? (ghlTz ? `Booking calendar${calendars.length > 1 ? 's' : ''} in GHL, the dashboard’s Bookings rule (each person once, cancelled kept, staff out)` : 'Booking calendar set, GHL not reachable') : 'No booking calendar set',
    },
    dataThrough: through, incomplete, warnings, insight, liveToday: live ? { day: live.day, readAt: live.readAt } : null,
  };
}

/**
 * The running Meta ad (effective status ACTIVE now) with the most results in the
 * period, inside the club's campaign filter, with BEST_AD_MIN_LEADS or more.
 * Named by its creative's headline (or the first words of its text) so an owner
 * can recognise it; null when there is no readable name.
 */
async function bestAdFor(c: CoachClient, w: Range): Promise<ScorecardInsight['bestAd']> {
  if (!c.adAccountIds.length) return null;
  const bm = await query<{ account_ids: string[] }>(`SELECT account_ids FROM agency_bm_connections`);
  const scope = await getAdminClientMetaScope({ ad_account_ids: c.adAccountIds, campaign_filter: c.campaignFilter, google_data_source: c.googleDataSource },
    Array.from(new Set(bm.flatMap(r => r.account_ids || []))));
  if (!scope.accountIds.length) return null;
  const rows = await query<{ account_id: string; ad_id: string; campaign_name: string; spend: string; results: string }>(
    `SELECT d.account_id, d.entity_id AS ad_id, MAX(d.campaign_name) AS campaign_name, SUM(d.spend)::text AS spend, SUM(d.results)::text AS results
       FROM meta_daily_insights d
       JOIN meta_entities e ON e.account_id = d.account_id AND e.level = 'ad' AND e.entity_id = d.entity_id AND e.effective_status = 'ACTIVE'
      WHERE d.account_id = ANY($1) AND d.level = 'ad' AND d.date BETWEEN $2 AND $3
      GROUP BY d.account_id, d.entity_id
     HAVING SUM(d.results) >= $4`, [scope.accountIds, w.since, w.until, BEST_AD_MIN_LEADS]);
  const mine = rows.filter(r => matchesCampaignFilter(r.campaign_name || '', scope.campaignFilter, r.account_id))
    .map(r => ({ ...r, leads: Number(r.results) || 0, spendN: Number(r.spend) || 0 }))
    .sort((a, b) => b.leads - a.leads || a.spendN - b.spendN);
  const top = mine[0];
  if (!top) return null;
  const [asset] = await query<{ title: string | null; body: string | null; type: string }>(
    `SELECT a.title, a.body, a.type FROM meta_creative_asset_ad_map m JOIN meta_creative_assets a ON a.account_id = m.account_id AND a.asset_key = m.asset_key
      WHERE m.account_id = $1 AND m.ad_id = $2 ORDER BY m.weight DESC LIMIT 1`, [top.account_id, top.ad_id]);
  const clean = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').replace(/[\uD800-\uDFFF\u2600-\u27BF\uFE0F\u200D]/g, '').trim();
  let title = clean(asset?.title);
  if (!title) {
    const body = clean(asset?.body);
    title = body.length > 60 ? body.slice(0, 57).replace(/\s+\S*$/, '') + '…' : body;
  }
  if (!title) return null;
  const type = /video/i.test(asset?.type || '') ? 'video' : /image|photo/i.test(asset?.type || '') ? 'image' : '';
  return { title, type, leads: top.leads, cpl: costPerLead(top.spendN, top.leads) };
}

/** Last day the scorecard for week `w` can be trusted: the day after it ends (Friday). */
export function sendDay(w: ScorecardWeek): string {
  return addDays(w.until, 1);
}
