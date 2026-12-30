// Seasonality phase 1: a club's numbers per calendar month, counted with the
// weekly scorecard's rules (src/lib/scorecard/compute.ts) so a month here is
// the sum of what the dashboard shows for those days:
//   spend     coach board cache sums (Meta campaign rows + campaign filter; Google API)
//   leads     the club's dashboard Leads source (Meta results / leads sheet / GHL),
//             plus Google Ads conversions for Google API clubs; whole leads
//   bookings  the dashboard's Bookings rule (getCalendarBookings): Total and Paid
//   sales     Won rows on the club's CPA tracker tab
// Each source is read once per club (one GHL download, one sheet read) and then
// counted for every month. GHL leads and bookings are left empty for months that
// end before the club's launch date: GHL sub-accounts get recycled, so older
// rows can belong to a previous club. Counts only: no lead names, emails or phones.
// Internal only — never shown to clients.
import { query } from '@/lib/db';
import { decrypt } from '@/lib/crypto';
import type { CoachClient } from '@/lib/coach/scope';
import { computeBoardMetrics, cachedThrough } from '@/lib/coach/metrics';
import { boardYesterday } from '@/lib/coach/dateRange';
import { getAdminClientMetaScope, getAccountTimezone } from '@/lib/meta';
import { fetchGhlLeads, fetchGhlFormSubmissions, collectGhlLeads, resolveGhlTimezone } from '@/lib/ghl';
import { loadUntaggedLeadContext } from '@/lib/ghlOurCampaigns';
import { fetchSheetRows } from '@/lib/sheets';
import { fetchAcquisitionRows } from '@/lib/acquisitionSheet';
import { getCalendarBookings } from '@/lib/calendarBookings';

/** Meta keeps about 37 months of insights; our cache starts June 2023. */
export const FIRST_MONTH = '2023-06-01';

export interface ClubMonth {
  month: string;      // YYYY-MM-01
  until: string;      // last day counted (month end, or yesterday for the current month)
  spend: number;
  metaSpend: number | null;
  googleSpend: number | null;
  leads: number | null;
  metaLeads: number | null;
  googleLeads: number | null;
  bookingsTotal: number | null;
  bookingsPaid: number | null;
  sales: number | null;
  /** Meta's own results for the month (Meta accounts only), whatever the Leads source: a secondary season signal. */
  metaResults: number | null;
  complete: boolean;
}

export interface ClubMonthsResult { months: ClubMonth[]; leadsSource: string; warnings: string[] }

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Last day of the month that starts on `month` (YYYY-MM-01). */
export function monthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
}

/** Every month from `from` through the month holding yesterday (board ET clock); the current month only once it has a finished day. */
export function monthsThrough(from: string, now: Date = new Date()): string[] {
  const yesterday = boardYesterday(now);
  const last = `${yesterday.slice(0, 7)}-01`;
  const out: string[] = [];
  for (let m = from < FIRST_MONTH ? FIRST_MONTH : from; m <= last; m = addMonths(m, 1)) out.push(m);
  return out;
}

interface ClubConfig {
  ghl_token_enc: string; ghl_location_id: string; ghl_leads_tag: string;
  booking_calendar_ids: string[] | null; sheet_id: string; sheet_tab: string;
  cpa_sheet_id: string; cpa_sheet_tab: string; google_leads_source: string;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : 'failed').slice(0, 160);

/**
 * The club's numbers for each month in `months` (YYYY-MM-01, ascending). A month
 * with no spend, leads, bookings or sales is left out.
 */
export async function computeClubMonths(c: CoachClient, months: string[], now: Date = new Date()): Promise<ClubMonthsResult> {
  const warnings: string[] = [];
  const yesterday = boardYesterday(now);
  const ranges = months
    .map(month => ({ month, since: month, until: monthEnd(month) < yesterday ? monthEnd(month) : yesterday }))
    .filter(r => r.since <= r.until);
  if (!ranges.length) return { months: [], leadsSource: c.leadsSource, warnings };

  const [cfg] = await query<ClubConfig>(
    `SELECT ghl_token_enc, ghl_location_id, ghl_leads_tag, booking_calendar_ids, sheet_id, sheet_tab,
            cpa_sheet_id, cpa_sheet_tab, google_leads_source
       FROM clients WHERE id = $1`, [c.id]);
  if (!cfg) throw new Error('Client not found');

  // Months before the launch month: no GHL counts (recycled sub-accounts).
  const launchMonth = c.launchDate ? `${c.launchDate.slice(0, 7)}-01` : '';
  const ghlOk = (month: string) => !launchMonth || month >= launchMonth;

  // ── Spend, Meta results, Google conversions: cache, per month ──
  const keys = ['spend', 'leads', 'g_spend', 'g_leads'];
  const metrics: Record<string, Record<string, unknown>> = {};
  for (const r of ranges) metrics[r.month] = (await computeBoardMetrics([c], keys, r.since, r.until))[c.id] || {};

  // ── GHL connection (GHL leads source or booking calendars) ──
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
      warnings.push(`GHL: ${msg(err)}`);
    }
  }

  // ── Meta-channel leads per the dashboard's Leads source ──
  const metaLeads: Record<string, number | null> = {};
  if (c.leadsSource === 'sheet') {
    if (!c.hasLeadsSheet) warnings.push('Leads sheet tab not set');
    else {
      try {
        const { rows, failedTabs } = await fetchSheetRows(cfg.sheet_id.trim(), cfg.sheet_tab);
        if (failedTabs.length) throw new Error(`tab(s) failed to load: ${failedTabs.join(', ')}`);
        for (const r of ranges) metaLeads[r.month] = Math.round(rows.filter(x => x.day >= r.since && x.day <= r.until).reduce((s, x) => s + (x.leads || 0), 0));
      } catch (err) {
        warnings.push(`Leads sheet: ${msg(err)}`);
      }
    }
  } else if (c.leadsSource === 'ghl') {
    if (!token || !ghlTz) warnings.push('GHL leads: GHL not connected');
    else {
      try {
        const [leads, subs] = await Promise.all([
          fetchGhlLeads({ token, locationId: cfg.ghl_location_id, leadsTag: cfg.ghl_leads_tag }),
          fetchGhlFormSubmissions({ token, locationId: cfg.ghl_location_id }),
        ]);
        for (const r of ranges) {
          if (!ghlOk(r.month)) continue;
          const untagged = await loadUntaggedLeadContext({ clientId: c.id, token, leads: leads.rows, submissions: subs.rows, leadsTag: cfg.ghl_leads_tag || '', since: r.since, until: r.until });
          metaLeads[r.month] = collectGhlLeads({ leads: leads.rows, submissions: subs.rows, leadsTag: cfg.ghl_leads_tag || '', timezone: ghlTz, since: r.since, until: r.until, ...untagged }).length;
        }
      } catch (err) {
        warnings.push(`GHL leads: ${msg(err)}`);
      }
    }
  } else if (c.adAccountIds.length || c.isRollup) {
    for (const r of ranges) metaLeads[r.month] = Math.round(Number(metrics[r.month].leads) || 0);
  }

  // ── Google leads: Google Ads conversions for API clubs ──
  const googleApi = c.googleDataSource === 'api' && c.googleCustomerIds.length > 0;
  const googleFromGhl = googleApi && cfg.google_leads_source === 'ghl';
  if (googleFromGhl) warnings.push('Google leads come from GHL on this club’s dashboard; not counted here yet');
  const gLeads = (m: Record<string, unknown>) => (googleApi && !googleFromGhl && m.g_leads !== null && m.g_leads !== undefined ? Math.round(Number(m.g_leads)) : null);

  // ── Bookings (nightly GHL copy) ──
  const bookings: Record<string, { total: number; paid: number } | null> = {};
  if (calendars.length && ghlTz) {
    try {
      for (const r of ranges) {
        if (!ghlOk(r.month)) continue;
        const b = await getCalendarBookings({ locationId: cfg.ghl_location_id, leadsTag: cfg.ghl_leads_tag || '', bookingCalendarIds: calendars }, r.since, r.until, ghlTz);
        if (!b.synced) throw new Error('the nightly GHL copy hasn’t run for this location yet');
        bookings[r.month] = b.bookings.total === null || b.bookings.paid === null ? null : { total: b.bookings.total, paid: b.bookings.paid };
      }
    } catch (err) {
      warnings.push(`Bookings: ${msg(err)}`);
    }
  }

  // ── Sales from the CPA tracker ──
  const sales: Record<string, number> = {};
  if (c.cpaEnabled) {
    try {
      const acq = await fetchAcquisitionRows(cfg.cpa_sheet_id, cfg.cpa_sheet_tab);
      if (acq.failedTabs.length) warnings.push(`Sales tracker: tab(s) failed to load: ${acq.failedTabs.join(', ')}`);
      const won = acq.rows.filter(r => r.won);
      for (const r of ranges) sales[r.month] = won.filter(x => x.day >= r.since && x.day <= r.until).length;
    } catch (err) {
      warnings.push(`Sales tracker: ${msg(err)}`);
    }
  }

  // ── Freshness ──
  const ct = await cachedThrough([c]);
  const through = [ct.meta, googleApi ? ct.google : null].filter((d): d is string => !!d).sort()[0] ?? null;

  const out: ClubMonth[] = [];
  for (const r of ranges) {
    const m = metrics[r.month];
    const metaSpend = m.spend === undefined || m.spend === null ? null : Number(m.spend);
    const googleSpend = m.g_spend === undefined || m.g_spend === null ? null : Number(m.g_spend);
    const spend = r2((metaSpend || 0) + (googleSpend || 0));
    const ml = r.month in metaLeads ? metaLeads[r.month] : null;
    const gl = gLeads(m);
    const leads = ml === null && gl === null ? null : (ml || 0) + (gl || 0);
    const b = bookings[r.month] ?? null;
    const s = r.month in sales ? sales[r.month] : null;
    if (!spend && !leads && !(b && b.total) && !s) continue;
    const metaResults = c.adAccountIds.length ? Math.round(Number(m.leads) || 0) : null;
    out.push({
      month: r.month, until: r.until, spend, metaSpend, googleSpend, leads, metaLeads: ml, googleLeads: gl,
      bookingsTotal: b ? b.total : null, bookingsPaid: b ? b.paid : null, sales: s, metaResults,
      complete: r.until === monthEnd(r.month) && !!through && through >= r.until,
    });
  }
  return { months: out, leadsSource: c.leadsSource, warnings };
}
