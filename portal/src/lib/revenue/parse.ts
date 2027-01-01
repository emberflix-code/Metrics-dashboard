// Reads one month tab of the GMN Monthly Revenue Tracker, top to bottom, using
// each row's fill color as well as its text. Pure: no network, no database.
//
// Layout of a tab: client rows down to the total line (an amount with no name),
// then "Upfront Cash" down to its first blank row, then leftovers (red ones are
// refunds, the rest are ignored), then "Refunds/Lost Chargebacks". The 2025
// tabs also have "Past Due Balances" (ignored) and no GMN Coach column.

export type RowColor = 'green' | 'red' | 'yellow' | 'other' | 'blank';
export type Section = 'clients' | 'upfront' | 'winback' | 'refunds';

export interface TrackerRow {
  tab: string;
  section: Section;
  name: string;
  client: string;
  coach: string;
  /** null = no number in the cell ("?", blank): counts as $0. */
  amount: number | null;
  color: RowColor;
  sheetRow: number;
}

/** The parts of a Google Sheets API cell this reads. */
export interface SheetCell {
  formattedValue?: string;
  effectiveFormat?: { backgroundColor?: { red?: number; green?: number; blue?: number } };
}
export interface SheetTab {
  properties?: { title?: string };
  data?: { rowData?: { values?: SheetCell[] }[] }[];
}

export const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** "December 2026" → months since year 0 (year * 12 + month), or null for any other tab. */
export function monthIndex(title: string): number | null {
  const m = /^\s*([A-Za-z]+)\s+(\d{4})\s*$/.exec(title);
  const mi = m ? MONTH_NAMES.indexOf(m[1].toLowerCase()) : -1;
  return m && mi >= 0 ? Number(m[2]) * 12 + mi : null;
}

const text = (v: unknown) => String(v ?? '').trim();

function money(s: string): number | null {
  if (!/\d/.test(s)) return null;
  const n = parseFloat(s.replace(/[^0-9.]/g, ''));
  if (isNaN(n)) return null;
  return /^-|^\(|^\$\s*-/.test(s) ? -n : n;
}

/** The row's color = its first cell that isn't white or gray. */
function colorOf(cells: SheetCell[]): RowColor {
  for (const c of cells) {
    const bg = c?.effectiveFormat?.backgroundColor;
    if (!bg) continue;
    // The API leaves out a channel that is 0.
    const r = bg.red ?? 0, g = bg.green ?? 0, b = bg.blue ?? 0;
    if (Math.abs(r - g) < 0.03 && Math.abs(g - b) < 0.03) continue;
    if (g > r + 0.03 && g >= b) return 'green';
    if (r >= g && r - b > 0.1) return g >= 0.85 ? 'yellow' : 'red';
    return 'other';
  }
  return 'blank';
}

export function parseMonthTab(sheet: SheetTab): TrackerRow[] {
  const tab = text(sheet.properties?.title);
  const grid = (sheet.data?.[0]?.rowData ?? []).map(r => r?.values ?? []);
  const vals = grid.map(cells => cells.map(c => text(c?.formattedValue)));
  const head = (vals[0] ?? []).map(h => h.toLowerCase());
  const coachCol = head.findIndex(h => h.includes('coach'));
  let amountCol = head.findIndex(h => h.startsWith('retainer'));
  if (amountCol < 0) amountCol = coachCol >= 0 ? 3 : 2;

  const rows: TrackerRow[] = [];
  let section: Section | 'after' | 'pastdue' = 'clients';
  let upfrontSeen = false;
  for (let i = 1; i < vals.length; i++) {
    const r = vals[i];
    if (r.every(c => c === '')) {
      if (section === 'upfront' && upfrontSeen) section = 'winback';
      continue;
    }
    const name = r[0] ?? '', client = r[1] ?? '';
    const low = name.toLowerCase();
    if (/^upfront/.test(low)) { section = 'upfront'; upfrontSeen = false; continue; }
    if (/refund|chargeback/.test(low)) { section = 'refunds'; continue; }
    if (/^past due/.test(low)) { section = 'pastdue'; continue; }
    if (low === 'total' || (!name && !client)) { if (section === 'clients') section = 'after'; continue; }
    if (section === 'after' || section === 'pastdue') continue;
    if (section === 'upfront') upfrontSeen = true;
    const color = colorOf(grid[i]);
    rows.push({
      tab, section: section === 'winback' && color === 'red' ? 'refunds' : section,
      name: name || client, client, coach: coachCol >= 0 ? r[coachCol] ?? '' : '',
      amount: money(r[amountCol] ?? ''), color, sheetRow: i + 1,
    });
  }
  return rows;
}
