// GMN Marketing Report: the shape of a published monthly snapshot
// (client_monthly_reports.payload) and the loader the /dashboard/gmn-report
// page uses. Payloads are built offline by the monthly report scripts
// (portal/_build_alloy_month_xlsx.py + portal/_alloy_month_top_creatives.ts)
// with the same numbers as the client's slide deck, then published with
// portal/_publish_monthly_report.ts — nothing here computes metrics.
import { query } from './db';

/** One row of a Lead Generation-style table (a location, an offer, or a total). */
export interface GmnMetricRow {
  label: string;
  spend: number;
  reach: number;
  impressions: number;
  linkClicks: number;
  ctr: number | null;        // percent, e.g. 1.26
  leads: number | null;
  cpl: number | null;
  // Snapshots with bookingsPaid: bookings = Bookings – Total, staff / internal entries left out, each person counted
  // once per month when the payload has bookingCountRule 'person-month' (else once per person + date: a person booked
  // on another date counts again); bookingsPaid = those from our paid ads; cpb = spend / bookingsPaid
  // ("CPB – paid ads"). Older snapshots: bookings = calendar count, cpb = spend / bookings.
  bookings: number | null;
  bookingsPaid?: number | null;
  // Of the bookingsPaid people, those whose GoHighLevel contact was created this month (location timezone) — the
  // numerator of the lead → booking rate, so leads from earlier months who booked now don't inflate it. null = no list.
  bookingsPaidFromMonthLeads?: number | null;
  cpb: number | null;
  // Starting Point Sessions, counted like bookings (same person rule), staff / internal entries left out.
  // spsPaid = those from our paid ads, spsTotal = paid + organic. null = N/A (the location records no SPS in GoHighLevel
  // that month); absent = the snapshot predates SPS columns (the page then hides them).
  spsPaid?: number | null;
  spsTotal?: number | null;
}

export interface GmnCreativeLocation {
  location: string;
  spend: number;
  impressions: number;
  linkClicks: number;
  ctr: number | null;
  leads: number;
  cpl: number | null;
}

export interface GmnCreative {
  rank: number;
  type: 'image' | 'video';
  accountId: string;          // canonical asset's ad account (thumbnail/video lookups)
  assetKey: string;           // e.g. "image:<hash>" or "video:<id>"
  videoId: string | null;
  sampleAdId: string | null;  // an ad that ran it, for the Ads Manager fallback link
  title: string | null;
  body: string | null;
  variants: number;           // assets merged into this creative (overlay/copy variants, re-uploads)
  spend: number;
  impressions: number;
  linkClicks: number;
  ctr: number | null;
  leads: number;              // Meta leads
  cpl: number | null;
  locations: GmnCreativeLocation[];
}

export interface GmnReportPayload {
  version: 1;
  title: string;              // e.g. "Alloy Personal Training Local Marketing Monthly Report"
  month: string;              // "YYYY-MM"
  monthLabel: string;         // e.g. "September 2026"
  generatedAt: string;
  overview: {
    totalLocations: number;
    spend: number;
    leads: number;
    cpl: number | null;
    bookings: number | null;
    cpb: number | null;
    avgLocationSpend: number | null;
  };
  locations: GmnMetricRow[];
  locationsTotal: GmnMetricRow;
  offers: GmnMetricRow[];
  offersTotal: GmnMetricRow;
  topCreatives: GmnCreative[];
  creativesNote?: string;
  // Click-through per location (keyed by the location row's label): its row, its own offer breakdown and its top
  // creatives (ranked by that location's CPL). Optional — older snapshots don't have it and the rows stay plain.
  locationDetails?: Record<string, GmnLocationDetail>;
  locationCreativesNote?: string;
  // Click-through per offer (keyed by the offer row's label): the locations that ran it, each with its numbers for
  // that offer. Optional — older snapshots don't have it and the offer rows stay plain.
  offerDetails?: Record<string, GmnOfferDetail>;
  // Top headlines and ad copy (Meta's title_asset / body_asset breakdowns), ranked like the creatives. Ad copy is grouped by
  // template: each location's city name is swapped for "{City}" so the same copy run at many locations is one row.
  // Optional — older snapshots don't have them and the Enhanced view just skips the section.
  topHeadlines?: GmnCopyItem[];
  topAdCopy?: GmnCopyItem[];
  copyNote?: string;
  notes?: string[];
  // Location groups shown on their own tab (e.g. Presale), by location row label. The full report still includes them.
  // Optional — snapshots without groups show no tabs.
  groups?: GmnReportGroup[];
  // Every entry behind each location's "Bookings" number (keyed by location row label). Large, so the page never
  // receives it: loadPublishedReport() strips it and lists the labels that have it in bookingDetailLocations; the
  // modal fetches one location at a time from /api/gmn-report/bookings.
  bookingDetails?: Record<string, GmnBooking[]>;
  bookingDetailLocations?: string[];
  // The same for each location's SPS numbers (every SPS appointment that month); stripped and fetched the same way.
  spsDetails?: Record<string, GmnBooking[]>;
  spsDetailLocations?: string[];
  // How Bookings / SPS count a person: 'person-month' = once per month however many days they booked (Bradley,
  // 2026-12-12). Absent on paid-split snapshots = once per person + date (the Nov 13 rule).
  bookingCountRule?: 'person-month';
  // 'our-campaign' (December 2026 on): Paid = came from one of our own campaigns, lib/paidBooking.ts (Bradley,
  // 2026-12-30). In the entry lists adLead is then false for a tagged person who doesn't count as paid; viaNote says
  // why. Absent = Leads Tag, our campaign or our ad form.
  paidRule?: 'our-campaign';
}

/** Which click-through list a location's number opens: its Bookings entries or its SPS entries. */
export type GmnBookingKind = 'bookings' | 'sps';

export interface GmnBooking {
  name: string;
  date: string;               // YYYY-MM-DD (appointment date; for tag-counted locations, the date the lead came in)
  calendar: string;           // the booking calendar the entry is on
  status: string;             // confirmed / showed / noshow / cancelled / booked
  adLead: boolean;            // carries the location's Leads Tag ("new ad lead - gmn" or a version of it)
  campaign: string | null;    // our Meta campaign the lead came from, when GHL recorded it
  ad: string | null;          // our Meta ad, when GHL recorded it
  // Why an entry without the ad-lead tag is or isn't counted as ours: it submitted one of our ad forms (= ours, the
  // tag is just missing), only some other form (club website, another agency's Meta form…), or no form at all.
  via?: 'our_form' | 'other_form' | 'no_form';
  viaNote?: string;           // the specific reason in words (e.g. "Existing member", "Reactivation list …")
  note?: string;              // e.g. the entry was linked to a staff contact and matched to the lead named in it
}

export interface GmnReportGroup {
  key: string;                // URL-safe, e.g. "presale"
  label: string;              // tab name, e.g. "Presale"
  locations: string[];        // location row labels (may include locations with no spend this month)
}

export interface GmnCopyItem {
  rank: number;
  text: string;               // the headline, or the ad copy template with "{City}" in place of the location's city
  variants: number;           // distinct texts merged into this row (one per city for ad copy)
  spend: number;
  impressions: number;
  linkClicks: number;
  ctr: number | null;
  leads: number;              // Meta leads
  cpl: number | null;
  locations: GmnCreativeLocation[];
}

export interface GmnOfferDetail {
  row: GmnMetricRow;
  locations: GmnMetricRow[];  // label = location name
}

export interface GmnLocationDetail {
  row: GmnMetricRow;
  offers: GmnMetricRow[];
  topCreatives: GmnCreative[];
}

export interface GmnReportMonth { month: string; label: string }

/** Published months for a client, newest first. Tolerates the table not existing yet. */
export async function listPublishedMonths(clientId: string): Promise<GmnReportMonth[]> {
  const rows = await query<{ month: string; label: string | null }>(
    `SELECT to_char(month, 'YYYY-MM') AS month, payload->>'monthLabel' AS label
     FROM client_monthly_reports
     WHERE client_id = $1 AND published_at IS NOT NULL
     ORDER BY month DESC`,
    [clientId]
  ).catch(() => []);
  return rows.map(r => ({ month: r.month, label: r.label || r.month }));
}

/** The entries behind one location's "Bookings" (or SPS) numbers in a published month, or null when there are none. */
export async function loadBookingDetails(clientId: string, month: string, location: string, kind: GmnBookingKind = 'bookings'): Promise<GmnBooking[] | null> {
  if (!/^\d{4}-\d{2}$/.test(month) || !location) return null;
  const key = kind === 'sps' ? 'spsDetails' : 'bookingDetails';
  const [row] = await query<{ rows: GmnBooking[] | null }>(
    `SELECT payload->'${key}'->$3 AS rows FROM client_monthly_reports
     WHERE client_id = $1 AND month = $2::date AND published_at IS NOT NULL`,
    [clientId, `${month}-01`, location]
  ).catch(() => []);
  return Array.isArray(row?.rows) ? row.rows : null;
}

/** The published payload for one month ("YYYY-MM"), or null. */
export async function loadPublishedReport(clientId: string, month: string): Promise<GmnReportPayload | null> {
  if (!/^\d{4}-\d{2}$/.test(month)) return null;
  const [row] = await query<{ payload: GmnReportPayload }>(
    `SELECT payload FROM client_monthly_reports
     WHERE client_id = $1 AND month = $2::date AND published_at IS NOT NULL`,
    [clientId, `${month}-01`]
  ).catch(() => []);
  if (!row?.payload) return null;
  // The page doesn't show ad copy or headlines; blank them so they never reach the browser either.
  const strip = (cs: GmnCreative[] | undefined) => (cs ?? []).map(c => ({ ...c, title: null, body: null }));
  const { bookingDetails, spsDetails, ...p } = row.payload;
  const withRows = (d?: Record<string, GmnBooking[]>) => (d ? Object.keys(d).filter(k => d[k]?.length) : undefined);
  return {
    ...p,
    bookingDetailLocations: withRows(bookingDetails),
    spsDetailLocations: withRows(spsDetails),
    topCreatives: strip(p.topCreatives),
    locationDetails: p.locationDetails
      ? Object.fromEntries(Object.entries(p.locationDetails).map(([k, d]) => [k, { ...d, topCreatives: strip(d.topCreatives) }]))
      : p.locationDetails,
  };
}
