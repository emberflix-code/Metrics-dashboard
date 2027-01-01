// Coach board column catalog — shared by the server (prefs validation,
// metrics route) and the board UI. Plain module (no 'use client') so both
// sides can import it.
//
// kind 'config' = comes with the page (client settings); 'metric' = loaded
// after the page renders, from the cache only. cost 'slow' = loaded club by
// club: live GHL calls and CPA sheets behind the eye, `auto` ones by themselves.

import { DEFAULT_RANGE } from './dateRange';

export type ColumnKind = 'config' | 'metric';

export interface BoardColumn {
  key: string;
  label: string;
  kind: ColumnKind;
  cost: 'cheap' | 'slow';
  align: 'left' | 'right' | 'center';
  help?: string;
  /** Slow column that loads for every eligible row as soon as it's shown (no eye). */
  auto?: boolean;
}

export const BOARD_COLUMNS: BoardColumn[] = [
  { key: 'offer', label: 'Offer', kind: 'config', cost: 'cheap', align: 'left' },
  { key: 'marketing_type', label: 'Marketing Type', kind: 'config', cost: 'cheap', align: 'left' },
  { key: 'coach', label: 'Coach', kind: 'config', cost: 'cheap', align: 'left' },
  { key: 'channels', label: 'Platform', kind: 'config', cost: 'cheap', align: 'left', help: 'Meta | Google — dimmed when not set up' },
  { key: 'leads_source', label: 'Leads From', kind: 'config', cost: 'cheap', align: 'left', help: 'Where the client dashboard counts leads: Meta, Sheet or GHL' },
  { key: 'contact', label: 'Owner', kind: 'config', cost: 'cheap', align: 'left' },
  { key: 'owner_email', label: 'Owner Email', kind: 'config', cost: 'cheap', align: 'left', help: "Owner's Email from the marketing sheet — click to write an email" },
  { key: 'owner_phone', label: 'Owner Phone', kind: 'config', cost: 'cheap', align: 'left', help: "Owner's Phone from the marketing sheet — click to call" },
  { key: 'gym_email', label: 'Gym Email', kind: 'config', cost: 'cheap', align: 'left', help: "Gym's Email from the marketing sheet — click to write an email" },
  { key: 'gym_phone', label: 'Gym Phone', kind: 'config', cost: 'cheap', align: 'left', help: "Gym's Phone from the marketing sheet — click to call" },
  { key: 'retainer', label: 'Retainer', kind: 'config', cost: 'cheap', align: 'right', help: 'Monthly retainer from the marketing sheet’s “Retainer (Monthly)”. For reference only: the CPA card uses the retainer set in the client’s admin settings.' },
  { key: 'next_invoice_amount', label: 'Next Invoice', kind: 'config', cost: 'cheap', align: 'right', help: 'Next ad-spend invoice amount from the marketing sheet’s “Next Invoice Amount (Ad Spend)”' },
  { key: 'next_invoice_date', label: 'Next Invoice Date', kind: 'config', cost: 'cheap', align: 'left', help: 'From the marketing sheet’s “Next Invoice Date (Ad Spend)”. Amber = the date has passed, so the sheet may not be updated yet.' },
  { key: 'launch_date', label: 'Launch Date', kind: 'config', cost: 'cheap', align: 'left', help: 'From the marketing sheet — hover a date to see how long ago it was' },
  { key: 'location', label: 'Location', kind: 'config', cost: 'cheap', align: 'left' },
  { key: 'data_source', label: 'Meta Data', kind: 'config', cost: 'cheap', align: 'center', help: 'Cached = synced daily (fast); Live = fetched from Meta on every load' },
  { key: 'creatives_v3', label: 'Creatives v3', kind: 'config', cost: 'cheap', align: 'center', help: 'Creatives v3 tab switched on for the client' },
  { key: 'ghl', label: 'GHL Token', kind: 'config', cost: 'cheap', align: 'center', help: 'GoHighLevel location + token connected' },
  { key: 'bookings_on', label: 'Shows Bookings', kind: 'config', cost: 'cheap', align: 'center', help: 'Bookings card shown on the client dashboard' },
  { key: 'cpa_on', label: 'CPA On', kind: 'config', cost: 'cheap', align: 'center', help: 'CPA card shown on the client dashboard (needs a CPA sheet tab)' },
  { key: 'ltv_on', label: 'LTV On', kind: 'config', cost: 'cheap', align: 'center', help: 'LTV card shown on the client dashboard' },
  { key: 'spend', label: 'Meta Spend', kind: 'metric', cost: 'cheap', align: 'right' },
  { key: 'leads', label: 'Meta Leads', kind: 'metric', cost: 'cheap', align: 'right', help: "Meta-reported results. A client whose dashboard uses Sheet or GHL leads can show a different number there." },
  { key: 'cpl', label: 'Meta CPL', kind: 'metric', cost: 'cheap', align: 'right' },
  { key: 'impressions', label: 'Impressions', kind: 'metric', cost: 'cheap', align: 'right' },
  { key: 'reach', label: 'Reach', kind: 'metric', cost: 'cheap', align: 'right' },
  { key: 'link_clicks', label: 'Link Clicks', kind: 'metric', cost: 'cheap', align: 'right' },
  { key: 'ctr', label: 'CTR', kind: 'metric', cost: 'cheap', align: 'right' },
  { key: 'g_spend', label: 'Google Spend', kind: 'metric', cost: 'cheap', align: 'right' },
  { key: 'g_leads', label: 'Google Leads', kind: 'metric', cost: 'cheap', align: 'right', help: "Google Ads lead-form conversions" },
  { key: 'g_cpl', label: 'Google CPL', kind: 'metric', cost: 'cheap', align: 'right' },
  { key: 'total_spend', label: 'Total Spend', kind: 'metric', cost: 'cheap', align: 'right', help: 'Meta + Google' },
  { key: 'spend_delta', label: 'Spend vs Prev.', kind: 'metric', cost: 'cheap', align: 'right', help: 'Meta + Google spend vs the previous period of the same length' },
  { key: 'monthly_budget', label: 'Monthly Budget', kind: 'metric', cost: 'cheap', align: 'right', help: 'Planned monthly ad spend (Meta + Google) from the marketing sheet’s “Total Ad Spend (Monthly)”. A club with two or more active rows on the monday board (two offers, or Meta + Google) uses the sum of those rows. Not tied to the date range.' },
  { key: 'mtd_spend', label: 'Spend This Month', kind: 'metric', cost: 'cheap', align: 'right', help: 'Meta + Google spend from the 1st of this month through yesterday (or the last synced day). Not tied to the date range.' },
  { key: 'pacing', label: 'Pacing', kind: 'metric', cost: 'cheap', align: 'right', help: 'Spend this month ÷ the budget share due by yesterday, counting only the days the ads normally run: every day for Alloy and Omega, Sunday to Thursday for everyone else. 100% = on track; green 90–110%, amber 75–125%, red outside that.' },
  { key: 'fc_leads', label: 'Forecast Leads', kind: 'metric', cost: 'cheap', align: 'right', help: 'Leads we expect next month, as a range: the monthly budget ÷ the cost per lead we expect. Click the i for the next 8 weeks and how it is worked out. Not tied to the date range.' },
  { key: 'fc_cpl', label: 'Forecast CPL', kind: 'metric', cost: 'cheap', align: 'right', help: 'Cost per lead we expect next month: last month’s × the usual rise for a club that age × a mild gym-industry season. Not tied to the date range.' },
  { key: 'sheet_leads', label: 'Sheet Leads', kind: 'metric', cost: 'slow', auto: true, align: 'right', help: "Leads column of the client's leads sheet tab, summed over the dates — the same count the dashboard's Leads card shows for sheet clients (clients with a sheet tab)" },
  { key: 'ghl_leads', label: 'GHL Leads', kind: 'metric', cost: 'slow', align: 'right', help: 'Live from GoHighLevel — click the eye on a row to load it (clients with GHL connected)' },
  { key: 'ghl_bookings', label: 'GHL Bookings', kind: 'metric', cost: 'slow', align: 'right', help: 'Live from GoHighLevel — click the eye on a row to load it (clients with GHL connected)' },
  { key: 'cal_bookings', label: 'Intro Calls', kind: 'metric', cost: 'slow', auto: true, align: 'right', help: "The dashboard's Bookings card: people booked on the club's booking calendar, each once a month, cancelled kept. Big number = from our ads (paid), small = everyone. From our copy of the club's GHL, updated every morning" },
  { key: 'sps', label: 'SPS', kind: 'metric', cost: 'slow', auto: true, align: 'right', help: "The dashboard's SPS card: Starting Point Sessions (or visits on an In-Person calendar), each person once a month. Big number = from our ads (paid), small = everyone; N/A = the club records no SPS in these months. From our copy of the club's GHL, updated every morning" },
  { key: 'won', label: 'Won Sales', kind: 'metric', cost: 'slow', align: 'right', help: "Won rows on the client's CPA sheet tab — click the eye on a row to load it (clients with CPA on)" },
  { key: 'cpa', label: 'CPA', kind: 'metric', cost: 'slow', align: 'right', help: '(Meta spend + retainer) ÷ won sales, same as the CPA card — click the eye on a row to load it' },
  { key: 'ltv', label: 'LTV', kind: 'metric', cost: 'slow', align: 'right', help: "Won sales × the client's LTV value, same as the LTV card — click the eye on a row to load it" },
];

// Default column widths (px). 'name' = the Client column, 'actions' = the buttons column.
const DEFAULT_WIDTHS: Record<string, number> = {
  name: 320, actions: 340, offer: 260, marketing_type: 150, coach: 170, channels: 140, leads_source: 110,
  contact: 160, owner_email: 220, owner_phone: 140, gym_email: 220, gym_phone: 140, retainer: 110, next_invoice_amount: 120, next_invoice_date: 150, location: 220, launch_date: 150, data_source: 110, creatives_v3: 110, ghl: 100,
  bookings_on: 120, cpa_on: 90, ltv_on: 90, cal_bookings: 120, sps: 100, monthly_budget: 130, mtd_spend: 140, fc_leads: 140, fc_cpl: 120,
};
export const MIN_COL_WIDTH = 60;
export const MAX_COL_WIDTH = 1000;
export function defaultColumnWidth(key: string): number {
  return DEFAULT_WIDTHS[key] ?? 120;
}

export const COLUMN_BY_KEY = new Map(BOARD_COLUMNS.map(c => [c.key, c] as const));
export const CHEAP_METRIC_KEYS = BOARD_COLUMNS.filter(c => c.kind === 'metric' && c.cost === 'cheap').map(c => c.key);
export const SLOW_METRIC_KEYS = BOARD_COLUMNS.filter(c => c.kind === 'metric' && c.cost === 'slow').map(c => c.key);
export const GHL_METRIC_KEYS = ['ghl_leads', 'ghl_bookings'];
export const CPA_METRIC_KEYS = ['won', 'cpa', 'ltv'];
export const SHEET_METRIC_KEYS = ['sheet_leads'];
/** Intro calls + SPS (the dashboard's Bookings / SPS cards), from our GHL copy. */
export const SPS_METRIC_KEYS = ['cal_bookings', 'sps'];
/** Next-month forecast (Seasonality): same for every picked date range; 'forecast' feature only. */
export const FORECAST_METRIC_KEYS = ['fc_leads', 'fc_cpl'];
/** Month-to-date numbers: same for every picked date range. */
export const MONTH_METRIC_KEYS = ['monthly_budget', 'mtd_spend', 'pacing'];

export function defaultColumns(isAdmin: boolean): string[] {
  return ['offer', ...(isAdmin ? ['coach'] : []), 'channels', 'launch_date', 'spend', 'leads', 'cpl', 'cal_bookings', 'sps', 'g_spend', 'g_leads'];
}

/**
 * Columns added to the defaults after people had already saved their own
 * column list. Each set is put into a saved list once (after `after`, side by
 * side), then remembered in prefs.colsAdded so removing them sticks.
 */
export const ADDED_COLUMN_SETS: { id: string; keys: string[]; after: string }[] = [
  { id: 'sps1', keys: ['cal_bookings', 'sps'], after: 'cpl' },
];
export const ADDED_COLUMN_SET_IDS = ADDED_COLUMN_SETS.map(s => s.id);

/** Put any not-yet-added default column sets into a saved column list. */
export function withAddedColumnSets(columns: string[], done: string[]): { columns: string[]; changed: boolean } {
  let out = columns.slice();
  let changed = false;
  for (const set of ADDED_COLUMN_SETS) {
    if (done.includes(set.id)) continue;
    changed = true;
    const missing = set.keys.filter(k => !out.includes(k));
    if (!missing.length) continue;
    const at = out.indexOf(set.after);
    out = at >= 0 ? [...out.slice(0, at + 1), ...missing, ...out.slice(at + 1)] : [...out, ...missing];
  }
  return { columns: out, changed };
}

/** Keep known keys only, in the given order, without duplicates. */
export function sanitizeColumns(keys: unknown): string[] {
  if (!Array.isArray(keys)) return [];
  const out: string[] = [];
  for (const k of keys) if (typeof k === 'string' && COLUMN_BY_KEY.has(k) && !out.includes(k)) out.push(k);
  return out;
}

export const GROUP_BY_OPTIONS = [
  { key: 'marketing_type', label: 'Marketing Type' },
  { key: 'offer', label: 'Offer' },
  { key: 'coach', label: 'Coach' },
  { key: 'none', label: 'No grouping' },
] as const;
export const GROUP_BY_KEYS: string[] = GROUP_BY_OPTIONS.map(g => g.key);

export interface CoachBoardPrefs {
  columns: string[];
  groupBy: string;
  range: string;
  collapsed: string[];
  coachFilter: string;
  /** Rows whose per-row (eye) numbers stay shown: 'ghl:<clientId>' / 'cpa:<clientId>' / 'sheet:<clientId>'. */
  revealed: string[];
  /** Column sort inside each group: '<key>:asc|desc', '' = by name. */
  sort: string;
  /** Column widths the user dragged (px), by column key ('name' = Client, 'actions'). Missing = default. */
  widths: Record<string, number>;
  /** GHL leads, bookings, intro calls and SPS run through today on This week / This month (live from GHL). */
  ghlIncludeToday: boolean;
}

export function defaultPrefs(isAdmin: boolean): CoachBoardPrefs {
  return { columns: defaultColumns(isAdmin), groupBy: 'marketing_type', range: DEFAULT_RANGE, collapsed: [], coachFilter: '', revealed: [], sort: '', widths: {}, ghlIncludeToday: false };
}

/** 'ghl:<id>' / 'cpa:<id>' / 'sheet:<id>' entries only, capped. */
export function sanitizeRevealed(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return Array.from(new Set(v.filter((x): x is string => typeof x === 'string' && /^(ghl|cpa|sheet):[0-9a-f-]{36}$/.test(x)))).slice(0, 300);
}

/** Known column keys (plus 'name'/'actions') with whole-pixel widths inside the allowed range. */
export function sanitizeWidths(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [k, w] of Object.entries(v as Record<string, unknown>)) {
    if ((k === 'name' || k === 'actions' || COLUMN_BY_KEY.has(k)) && typeof w === 'number' && Number.isFinite(w)) {
      out[k] = Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, Math.round(w)));
    }
  }
  return out;
}

export function sanitizeSort(v: unknown): string {
  const m = /^([a-z_]+):(asc|desc)$/.exec(String(v ?? ''));
  return m && (m[1] === 'name' || COLUMN_BY_KEY.has(m[1])) ? m[0] : '';
}
