// Notification rule for the numbers typed on monday for the daily cost per lead.
// They're compared with the same day's tab of the team's Fulfillment sheet (Google)
// and with what the ads really spent. No database or network calls in here;
// numbersCheck.ts reads everything and calls it.
import type { MondayItem } from '@/lib/monday';
import { isActiveBuild, MONDAY_COL as COL, MONDAY_GROUP } from '@/lib/fulfillmentSheet/mondayColumns';
import { matchClub, spendDays } from '@/lib/fulfillmentSheet/rules';
import type { Notice } from './rules';

/** Meta still adjusts spend by a few dollars after it's typed, so smaller gaps than this aren't worth a notification. */
export const SPEND_GAP = 5;

export interface SheetLine { name: string; google: boolean; offer: string; spend: number; leads: number; cpl: number }
export interface OurAds { spend: number; /** null = not counted. */ leads: number | null }
export interface NumbersInput {
  items: MondayItem[];
  /** US Eastern day of monday's numbers and of the sheet tab. */
  day: string;
  /** The day a monday row was last changed, US Eastern. */
  changedOn: (i: MondayItem) => string;
  tab: { title: string; lines: SheetLine[] };
  clubs: { id: string; name: string }[];
  /** `${client id}:Meta` or `${client id}:Google` → our own numbers for the same days. */
  ours: Map<string, OurAds>;
}

export const num = (s: string | undefined): number => Number((s || '').replace(/[$,\s]/g, '')) || 0;

/** The day a tab is for: "01/01/27" → 2027-01-01. Other tabs ("Combined", "Google 4/6") are null. */
export function tabDay(title: string): string | null {
  const m = title.trim().match(/^(\d{1,2})\/(\d{1,2})\/?(\d{2})$/);
  return m ? `20${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null;
}

/** The client rows of one tab. It holds up to three tables (clubs, Google Ads, Alloy), each with its own header row. */
export function parseTab(rows: string[][]): SheetLine[] {
  const out: SheetLine[] = [];
  let google = false, at: { offer: number; cpl: number; spend: number; leads: number } | null = null;
  for (const r of rows) {
    const first = (r[0] || '').trim();
    if (!first) continue;
    if (/^google( ads)?$/i.test(first)) { google = true; continue; }
    if (/^alloy$/i.test(first)) { google = false; continue; }
    if (/^name$/i.test(first)) {
      const find = (title: string) => r.findIndex(h => h.trim().toLowerCase() === title);
      at = { offer: find('*marketing offer (coach)*'), cpl: find('main campaign'), spend: find('ad spend'), leads: find('leads') };
      if (Math.min(at.cpl, at.spend, at.leads) < 0) throw new Error('its columns changed (Main Campaign, Ad Spend or Leads is missing)');
      continue;
    }
    if (at) out.push({ name: first, google, offer: (r[at.offer] || '').trim(), cpl: num(r[at.cpl]), spend: num(r[at.spend]), leads: num(r[at.leads]) });
  }
  if (!out.length) throw new Error('no client rows were found on its tab');
  return out;
}

const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const leadsText = (n: number) => `${n.toLocaleString('en-US', { maximumFractionDigits: 2 })} lead${n === 1 ? '' : 's'}`;
const short = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const apart = (a: number, b: number, by = 0.005) => Math.abs(a - b) > by;
/** With spend and no leads, monday puts the spend itself in the cost per lead column. */
const costPerLead = (spend: number, leads: number) => (leads > 0 ? spend / leads : spend);
interface Typed { spend: number; leads: number; cpl: number }
const says = (t: Typed) => `${money(t.spend)}, ${leadsText(t.leads)}, ${money(t.cpl)} a lead`;
const same = (a: Typed, b: Typed) => !apart(a.spend, b.spend) && !apart(a.leads, b.leads) && !apart(a.cpl, b.cpl);

export function numberNotices({ items, day, changedOn, tab, clubs, ours }: NumbersInput): Notice[] {
  const days = spendDays(day), period = days.since === days.until ? short(days.until) : `${short(days.since)} to ${short(days.until)}`;
  const typedOf = (i: MondayItem): Typed => ({ spend: num(i.v[COL.spend]), leads: num(i.v[COL.leads]), cpl: num(i.v[COL.cpl]) });
  const isGoogle = (i: MondayItem) => i.groupId === MONDAY_GROUP.google;

  // A club's rows together: it can have two Meta campaigns on monday and one dashboard.
  const groups = new Map<string, { club: { id: string; name: string } | null; google: boolean; rows: MondayItem[] }>();
  for (const i of items) {
    if (!isActiveBuild(i.v[COL.build])) continue;
    const club = matchClub(i.name, clubs), google = isGoogle(i), key = `${club?.id ?? plain(i.name)}:${google ? 'Google' : 'Meta'}`;
    groups.set(key, { club, google, rows: [...(groups.get(key)?.rows ?? []), i] });
  }

  const out: Notice[] = [];
  groups.forEach(({ club, google, rows }, key) => {
    // Changed on a later day = the next day's numbers are being typed in.
    if (rows.some(i => changedOn(i) > day)) return;
    const found: string[] = [];
    let sheetOff = false, spendOff = 0;

    // 1. The Fulfillment sheet's tab for the same day. Rows that agree are paired first, then by offer, so a club listed twice isn't mixed up.
    let lines = tab.lines.filter(l => l.google === google && rows.some(i => plain(i.name) === plain(l.name)));
    const take = (test: (l: SheetLine) => boolean) => { const l = lines.find(test); if (l) lines = lines.filter(x => x !== l); return l; };
    const left = rows.filter(i => !take(l => plain(l.name) === plain(i.name) && same(typedOf(i), l)));
    for (const i of left) {
      const mine = (l: SheetLine) => plain(l.name) === plain(i.name), line = take(l => mine(l) && l.offer === (i.v[COL.offer] || '')) ?? take(mine);
      if (!line) continue;
      sheetOff = true;
      found.push(`${rows.length > 1 && i.v[COL.offer] ? `${i.v[COL.offer]}: ` : ''}monday has ${says(typedOf(i))}; the sheet’s ${tab.title} tab has ${says(line)}.`);
    }
    const own = ours.get(key);
    if (sheetOff && own?.leads != null) found.push(`Its dashboard counts ${leadsText(own.leads)}.`);

    // 2. A typed cost per lead that isn't spend ÷ leads.
    const wrong = rows.map(typedOf).filter(t => t.spend > 0 && apart(t.cpl, costPerLead(t.spend, t.leads), 0.02));
    for (const t of wrong) found.push(`monday has ${money(t.cpl)} a lead, but ${money(t.spend)} and ${leadsText(t.leads)} make ${money(costPerLead(t.spend, t.leads))}.`);

    // 3. What the ads really spent.
    const typed = rows.reduce((s, i) => s + num(i.v[COL.spend]), 0); const typedLeads = rows.reduce((s, i) => s + num(i.v[COL.leads]), 0);
    if (own && apart(own.spend, typed, SPEND_GAP)) {
      spendOff = own.spend - typed;
      found.push(`monday has ${money(typed)} spent, but the ads spent ${money(own.spend)}${typedLeads > 0 && own.spend > 0 ? `. With ${leadsText(typedLeads)} that’s ${money(own.spend / typedLeads)} a lead, not ${money(typed / typedLeads)}` : ''}.`);
    }
    if (!found.length) return;

    const name = `${club?.name ?? rows[0].name}${google ? ' (Google Ads)' : ''}`;
    out.push({
      // The day is in the key: hiding one day's gap doesn't hide the next one.
      key: `monday_numbers:${key}:${day}`, kind: 'monday_numbers', clientId: club?.id ?? null, campaignIds: [],
      title: sheetOff ? `${name}: monday and the Fulfillment sheet don’t match`
        : spendOff ? `${name}: the ad spend on monday is ${money(Math.abs(spendOff))} too ${spendOff > 0 ? 'low' : 'high'}`
          : `${name}: the cost per lead on monday doesn’t add up`,
      detail: `${period}: ${found.join(' ')}`, href: rows[0].url, action: 'Open on monday',
    });
  });
  return out;
}
