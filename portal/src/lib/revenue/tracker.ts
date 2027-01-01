// Loads the GMN Monthly Revenue Tracker: every "<Month> <Year>" tab, hidden ones
// too, so a new month shows up on its own once its tab exists. Kept in memory
// only; client payments are never copied to the database.
import { getSpreadsheet, GoogleSheetsError } from '../googleServiceAccount';
import { companyMonths, coachBook, type CoachBook, type CompanyMonth } from './calc';
import { billingMonth, type BillingMonth } from './billing';
import { monthIndex, parseMonthTab, type SheetTab, type TrackerRow } from './parse';

const TTL_MS = 5 * 60_000;
/** A "Refresh" click re-reads the sheet, but not more often than this. */
const MIN_REFRESH_MS = 10_000;

export interface Tracker {
  months: CompanyMonth[];
  book: CoachBook;
  /** Rows that would count but have no readable amount ("?"), so they count as $0. */
  noAmount: { ym: string; tab: string; name: string; section: TrackerRow['section'] }[];
  /** Each month's client and upfront rows as typed, for the scorecards' Billable and Paid columns. */
  billing: BillingMonth[];
  readAt: number;
}

let _cache: { tracker: Tracker; thisMonth: number } | null = null;
let _loading: Promise<Tracker> | null = null;

/** The current month's index in US Eastern time. */
function currentMonth(): number {
  const [y, m] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit' }).format(new Date()).split('-');
  return Number(y) * 12 + Number(m) - 1;
}

async function read(thisMonth: number): Promise<Tracker> {
  const id = (process.env.REVENUE_SHEET_ID || '').trim();
  if (!id) throw new GoogleSheetsError('NOT_SET_UP', 'The revenue tracker isn’t connected yet (REVENUE_SHEET_ID).');
  const list = await getSpreadsheet<{ sheets?: SheetTab[] }>(id, { fields: 'sheets.properties.title' });
  const titles = (list.sheets || []).map(s => s.properties?.title || '').filter(t => monthIndex(t) !== null);
  if (!titles.length) throw new Error('The revenue tracker has no month tabs');
  const { sheets } = await getSpreadsheet<{ sheets?: SheetTab[] }>(id, {
    fields: 'sheets(properties.title,data.rowData.values(formattedValue,effectiveFormat.backgroundColor))',
    ranges: titles.map(t => `'${t.replace(/'/g, "''")}'!A1:D400`),
  });
  const tabs = (sheets || []).map(s => ({ idx: monthIndex(s.properties?.title || '')!, rows: parseMonthTab(s) }));
  const months = companyMonths(tabs, thisMonth);
  const ymOf = new Map(months.map(m => [m.idx, m.ym]));
  const noAmount = tabs.flatMap(t => t.rows
    .filter(r => r.amount == null && ((r.section === 'clients' && (r.color === 'green' || r.color === 'blank')) || (r.section === 'upfront' && r.color === 'green') || r.section === 'refunds'))
    .map(r => ({ ym: ymOf.get(t.idx)!, tab: r.tab, name: r.name, section: r.section })));
  const billing = tabs.filter(t => t.rows.length).sort((a, b) => a.idx - b.idx).map(t => billingMonth(ymOf.get(t.idx)!, t.rows));
  return { months, book: coachBook(months), noAmount, billing, readAt: Date.now() };
}

/**
 * The tracker, at most 5 minutes old. When Google can't be reached, the last
 * good copy comes back with `problem` saying why it's old.
 */
export async function loadTracker(refresh = false): Promise<Tracker & { problem: string | null }> {
  const thisMonth = currentMonth();
  const age = _cache && _cache.thisMonth === thisMonth ? Date.now() - _cache.tracker.readAt : Infinity;
  if (_cache && age < (refresh ? MIN_REFRESH_MS : TTL_MS)) return { ..._cache.tracker, problem: null };
  try {
    _loading = _loading || read(thisMonth).finally(() => { _loading = null; });
    const tracker = await _loading;
    _cache = { tracker, thisMonth };
    return { ...tracker, problem: null };
  } catch (err) {
    if (!_cache) throw err;
    console.error('[revenue] tracker read failed, showing the last good copy', err instanceof Error ? err.message : err);
    return { ..._cache.tracker, problem: err instanceof GoogleSheetsError ? err.message : 'Google didn’t answer.' };
  }
}
