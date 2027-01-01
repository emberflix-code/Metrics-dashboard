// Reads what numbers.ts compares: the Fulfillment sheet's tab for the day monday was
// filled in, and our own saved ad spend for the same days. Server only, reads only.
import type { MondayItem } from '@/lib/monday';
import { loadCoachClients } from '@/lib/coach/scope';
import { BOARD_TZ } from '@/lib/coach/dateRange';
import { isActiveBuild, MONDAY_COL as COL } from '@/lib/fulfillmentSheet/mondayColumns';
import { mostCommonDay } from '@/lib/fulfillmentSheet/board';
import { spendDays } from '@/lib/fulfillmentSheet/rules';
import { getSpreadsheet } from '@/lib/googleServiceAccount';
import { adDataThrough, adRows, dailyAds } from '@/lib/revenue/ads';
import { num, numberNotices, parseTab, tabDay, type OurAds, type SheetLine } from './numbers';
import type { Notice } from './rules';

/** Leads are counted in GHL for the clubs that don't match, which takes seconds each. */
const MAX_LEAD_COUNTS = 12;

const changedOn = (i: MondayItem) => new Intl.DateTimeFormat('en-CA', { timeZone: BOARD_TZ }).format(new Date(i.updatedAt));

async function readTab(day: string): Promise<{ title: string; lines: SheetLine[] } | null> {
  const id = (process.env.FULFILLMENT_SHEET_ID || '').trim();
  if (!id) throw new Error('the Fulfillment sheet isn’t connected yet (FULFILLMENT_SHEET_ID).');
  const list = await getSpreadsheet<{ sheets?: { properties?: { title?: string } }[] }>(id, { fields: 'sheets.properties.title' });
  const title = (list.sheets || []).map(s => s.properties?.title || '').find(t => tabDay(t) === day);
  if (!title) return null;
  const tab = await getSpreadsheet<{ sheets?: { data?: { rowData?: { values?: { formattedValue?: string }[] }[] }[] }[] }>(id, {
    fields: 'sheets.data.rowData.values.formattedValue', ranges: [`'${title.replace(/'/g, "''")}'!A1:Z400`],
  });
  const rows = (tab.sheets?.[0]?.data?.[0]?.rowData || []).map(r => (r.values || []).map(v => v.formattedValue || ''));
  return { title, lines: parseTab(rows) };
}

/**
 * Nothing until the day's tab exists: the team makes it once monday is filled in,
 * so a half-typed board isn't compared.
 */
export async function checkMondayNumbers(items: MondayItem[], today: string): Promise<Notice[]> {
  const day = mostCommonDay(items.filter(i => isActiveBuild(i.v[COL.build]) && num(i.v[COL.spend]) > 0), today);
  const tab = await readTab(day);
  if (!tab) return [];

  const { since, until } = spendDays(day);
  const clubs = (await loadCoachClients({ isAdmin: true, coachName: '' })).filter(c => c.active && !c.isRollup);
  const [daily, through] = await Promise.all([dailyAds(clubs, since, until), adDataThrough(clubs)]);
  const late = new Set(through.behind.filter(b => b.through < until).map(b => b.name));
  const ours = new Map<string, OurAds>();
  // A club whose saved numbers stop before the last day can't be compared yet.
  for (const c of clubs) {
    if (through.newest < until || late.has(c.name)) continue;
    const d = daily.get(c.id)!, spend = (m: typeof d.meta) => Array.from(m.values()).reduce((s, v) => s + v.spend, 0);
    if (c.adAccountIds.length) ours.set(`${c.id}:Meta`, { spend: spend(d.meta), leads: null });
    if (c.googleDataSource === 'api' && c.googleCustomerIds.length) ours.set(`${c.id}:Google`, { spend: spend(d.google), leads: null });
  }

  const input = { items, day, changedOn, tab, clubs, ours };
  const ids = Array.from(new Set(numberNotices(input).map(n => n.clientId).filter((id): id is string => !!id))).slice(0, MAX_LEAD_COUNTS);
  if (!ids.length) return numberNotices(input);
  const counted = await adRows(clubs.filter(c => ids.includes(c.id)), { by: 'week', key: since, since, until, label: '' }, true);
  for (const r of counted) { const o = ours.get(r.id); if (o) o.leads = r.leads; }
  return numberNotices(input);
}
