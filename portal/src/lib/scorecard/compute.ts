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
import { addDays } from '@/lib/coach/dateRange';
import { getAdminClientMetaScope, getAccountTimezone } from '@/lib/meta';
import { fetchGhlLeads, fetchGhlFormSubmissions, collectGhlLeads, resolveGhlTimezone } from '@/lib/ghl';
import { loadUntaggedLeadContext } from '@/lib/ghlOurCampaigns';
import { fetchSheetRows } from '@/lib/sheets';
import { fetchAcquisitionRows } from '@/lib/acquisitionSheet';
import { getCalendarBookings } from '@/lib/calendarBookings';
import { proratedRetainerForRange } from '@/lib/retainer';
import { previousWeek, type ScorecardWeek } from './weeks';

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

export async function computeScorecard(c: CoachClient, w: ScorecardWeek): Promise<Scorecard> {
  const p = previousWeek(w);
  const warnings: string[] = [];
  const [cfg] = await query<ClubConfig>(
    `SELECT ghl_token_enc, ghl_location_id, ghl_leads_tag, booking_calendar_ids, sheet_id, sheet_tab,
            cpa_sheet_id, cpa_sheet_tab, ltv_value::text AS ltv_value, google_leads_source,
            retainer_mode, retainer_flat_amount::text AS retainer_flat_amount
       FROM clients WHERE id = $1`, [c.id]);
  if (!cfg) throw new Error('Client not found');

  // ── Spend + Meta results + Google conversions (cache) ──
  const keys = ['spend', 'leads', 'g_spend', 'g_leads', 'total_spend'];
  const [mw, mp] = await Promise.all([
    computeBoardMetrics([c], keys, w.since, w.until).then(r => r[c.id] || {}),
    computeBoardMetrics([c], keys, p.since, p.until).then(r => r[c.id] || {}),
  ]);

  // ── GHL (only when it's needed: GHL leads source or booking calendars) ──
  const hasGhl = !!(cfg.ghl_token_enc && cfg.ghl_location_id);
  const calendars = (cfg.booking_calendar_ids || []).filter(Boolean);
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
  async function metaChannelLeads(): Promise<[number | null, number | null]> {
    if (c.leadsSource === 'sheet') {
      if (!c.hasLeadsSheet) { warnings.push('Leads sheet tab not set'); return [null, null]; }
      try {
        const { rows, failedTabs } = await fetchSheetRows(cfg.sheet_id.trim(), cfg.sheet_tab);
        if (failedTabs.length) throw new Error(`tab(s) failed to load: ${failedTabs.join(', ')}`);
        const sum = (since: string, until: string) => rows.filter(r => r.day >= since && r.day <= until).reduce((s, r) => s + (r.leads || 0), 0);
        return [Math.round(sum(w.since, w.until)), Math.round(sum(p.since, p.until))];
      } catch (err) {
        warnings.push(`Leads sheet: ${(err instanceof Error ? err.message : 'failed').slice(0, 160)}`);
        return [null, null];
      }
    }
    if (c.leadsSource === 'ghl') {
      if (!token || !ghlTz) { warnings.push('GHL leads: GHL not connected'); return [null, null]; }
      try {
        const [leads, subs] = await Promise.all([
          fetchGhlLeads({ token, locationId: cfg.ghl_location_id, leadsTag: cfg.ghl_leads_tag }),
          fetchGhlFormSubmissions({ token, locationId: cfg.ghl_location_id }),
        ]);
        const count = async (since: string, until: string) => {
          const untagged = await loadUntaggedLeadContext({ clientId: c.id, token, leads: leads.rows, submissions: subs.rows, leadsTag: cfg.ghl_leads_tag || '', since, until });
          return collectGhlLeads({ leads: leads.rows, submissions: subs.rows, leadsTag: cfg.ghl_leads_tag || '', timezone: ghlTz!, since, until, ...untagged }).length;
        };
        return await Promise.all([count(w.since, w.until), count(p.since, p.until)]);
      } catch (err) {
        warnings.push(`GHL leads: ${(err instanceof Error ? err.message : 'failed').slice(0, 160)}`);
        return [null, null];
      }
    }
    // 'meta': Meta's own results.
    if (!c.adAccountIds.length && !c.isRollup) return [null, null];
    return [Math.round(Number(mw.leads) || 0), Math.round(Number(mp.leads) || 0)];
  }
  const [metaLeadsW, metaLeadsP] = await metaChannelLeads();

  // ── Google leads: Google Ads conversions for API clubs, whole leads ──
  const googleApi = c.googleDataSource === 'api' && c.googleCustomerIds.length > 0;
  const googleFromGhl = googleApi && cfg.google_leads_source === 'ghl';
  if (googleFromGhl) warnings.push('This club’s dashboard counts Google leads from GHL; they aren’t in this view yet');
  const gLeads = (m: Record<string, unknown>) => (googleApi && !googleFromGhl && m.g_leads !== null && m.g_leads !== undefined ? Math.round(Number(m.g_leads)) : null);

  // ── Bookings ──
  async function bookings(since: string, until: string): Promise<{ total: number; paid: number } | null> {
    if (!calendars.length || !ghlTz) return null;
    const r = await getCalendarBookings({ locationId: cfg.ghl_location_id, leadsTag: cfg.ghl_leads_tag || '', bookingCalendarIds: calendars }, since, until, ghlTz);
    if (!r.synced) throw new Error('the nightly GHL copy hasn’t run for this location yet');
    return r.bookings.total === null || r.bookings.paid === null ? null : { total: r.bookings.total, paid: r.bookings.paid };
  }
  const [bw, bp] = await Promise.all([bookings(w.since, w.until), bookings(p.since, p.until)]).catch(err => {
    warnings.push(`Bookings: ${(err instanceof Error ? err.message : 'failed').slice(0, 160)}`);
    return [null, null] as const;
  });

  /** Cost per sale for the month so far, the CPA card's way: (Meta spend + retainer for months with spend) ÷ sales. */
  async function monthCostPerSale(monthSince: string, won: number): Promise<number | null> {
    const [m, retainers] = await Promise.all([
      computeBoardMetrics([c], ['spend'], monthSince, w.until).then(r => r[c.id] || {}),
      query<{ month: string; amount: string }>(`SELECT to_char(month, 'YYYY-MM') AS month, amount FROM client_retainers WHERE client_id = $1`, [c.id]),
    ]);
    const spend = Number(m.spend) || 0;
    const retainer = proratedRetainerForRange(monthSince, w.until, {
      mode: cfg.retainer_mode === 'monthly' ? 'monthly' : 'flat',
      flatAmount: Number(cfg.retainer_flat_amount) || 0,
      monthlyAmounts: Object.fromEntries(retainers.map(r => [r.month, Number(r.amount)])),
      monthsWithSpend: { [monthSince.slice(0, 7)]: spend > 0 },
    });
    return r2((spend + retainer) / won);
  }

  // ── Sales from the CPA tracker ──
  let sales: ScorecardSales | null = null;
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

  // ── Pacing as of the week's last day ──
  const pm = (await computeMonthPacing([c], ['monthly_budget', 'mtd_spend', 'pacing'], w.until))[c.id] || {};
  const target = pm.pacing_target === null || pm.pacing_target === undefined ? null : Number(pm.pacing_target);
  const pacing = pm.monthly_budget ? {
    budget: Number(pm.monthly_budget), spent: Number(pm.mtd_spend) || 0,
    pct: pm.pacing === null || pm.pacing === undefined ? null : Number(pm.pacing), monthLabel: monthLabel(w.until), target,
  } : null;

  // ── Freshness ──
  const ct = await cachedThrough([c]);
  const through = [ct.meta, googleApi ? ct.google : null].filter((d): d is string => !!d).sort()[0] ?? null;
  const incomplete = !!through && through < w.until;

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
    dataThrough: through, incomplete, warnings,
  };
}

/** Last day the scorecard for week `w` can be trusted: the day after it ends (Friday). */
export function sendDay(w: ScorecardWeek): string {
  return addDays(w.until, 1);
}
