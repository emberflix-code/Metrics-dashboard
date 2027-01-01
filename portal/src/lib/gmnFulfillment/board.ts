// The GMN Fulfillment dashboard: every active club with its numbers for the days
// picked. Spend, leads and cost per lead are our own (numbers.ts); the monday client
// board gives the list, offer and coach. The Fulfillment sheet page is separate and
// keeps showing what's typed on monday (lib/fulfillmentSheet/board.ts). Server only.
// Active on monday = Build Status in the client groups, as on the Fulfillment sheet.
import type { CoachContext } from '@/lib/coachAuth';
import { loadCoachClients, type CoachClient } from '@/lib/coach/scope';
import { addDays, boardToday, BOARD_TZ } from '@/lib/coach/dateRange';
import { fetchGroupItems, MondayError, type MondayItem } from '@/lib/monday';
import { isActiveBuild, MONDAY_COL as COL, MONDAY_GROUP as GROUP } from '@/lib/fulfillmentSheet/mondayColumns';
import { matchClub, spendDays, tierOf, type DayRange } from '@/lib/fulfillmentSheet/rules';
import { adDataThrough } from '@/lib/revenue/ads';
import { dayLabel, pickPeriod, type Period } from '@/lib/revenue/periods';
import { loadGoogleByName, loadNumbers, type Numbers, type RowNumbers } from './numbers';
import { calendarDays, OMEGA_GOOGLE, omegaCampaigns } from './rules';

export type Block = 'clubs' | 'alloy' | 'google';
export interface ClientRow extends RowNumbers {
  /** numbers.ts key for a club with a dashboard, else the monday item. */
  id: string;
  name: string; clientId: string | null; block: Block; coach: string; offer: string; adsPaused: boolean;
  /** Something to know about the row: no dashboard, or off on monday. */
  note: string;
  /** Typed on monday for these same days; null when monday shows other days. */
  monday: { spend: number; leads: number } | null;
  leadsSource: string;
}
export interface Fulfillment {
  /** The newest day with saved ad numbers, and the clubs whose numbers stop earlier. */
  newest: string;
  behind: { name: string; through: string }[];
  period: Period;
  calendarDays: DayRange;
  /** Days the numbers typed on monday cover, by when most clubs were last changed. */
  mondayDays: DayRange | null;
  /** Why monday couldn't be read; the clubs then come from our own data only. */
  mondayProblem: string;
  rows: ClientRow[]; checks: string[];
}

const num = (s: string | undefined) => { const n = Number((s || '').replace(/,/g, '')); return s && Number.isFinite(n) ? n : null; };
// “Unique Offer (Look at …)” points to the text column; when that's empty, only the first words are worth showing.
const offerOf = (v: Record<string, string>) => (/^unique offer/i.test(v[COL.offer] || '') ? v[COL.offerText] || 'Unique offer' : v[COL.offer] || '');
const dayEt = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: BOARD_TZ }).format(new Date(iso));
const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const isOn = (i: MondayItem) => isActiveBuild(i.v[COL.build]);
const isPaused = (i: MondayItem) => /^ads paused/i.test(i.v[COL.build] || '');
const spendOf = (i: MondayItem) => num(i.v[COL.spend]) || 0;
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
/** Each different text once, in order. */
const listed = (texts: string[], sep: string) => Array.from(new Set(texts.map(t => t.trim()).filter(Boolean))).join(sep);

/** Day most of the spending rows were last changed, within the past two weeks. */
function mostCommonDay(items: MondayItem[], today: string): string {
  const n = new Map<string, number>();
  for (const i of items) { const d = dayEt(i.updatedAt); if (d <= today && d >= addDays(today, -14)) n.set(d, (n.get(d) || 0) + 1); }
  return Array.from(n.entries()).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? 1 : -1))[0]?.[0] || today;
}

const NO_NUMBERS: RowNumbers = {
  spend: 0, leads: null, cpl: null, tier: null, trend: '', lastSpend: 0, lastLeads: 0, lastCpl: null, lastTrend: '', lastDay: null, live: false, pending: false, recount: false, error: '',
};

export interface Ask { by?: unknown; key?: unknown }
/** The dashboards this person may see, and the days they picked. */
export async function fulfillmentBase(ctx: CoachContext, ask: Ask) {
  const dashboards = (await loadCoachClients(ctx)).filter(c => !c.isRollup);
  const data = await adDataThrough(dashboards);
  return { dashboards, data, period: pickPeriod(ask.by, ask.key, data.newest) };
}

export async function loadFulfillment(ctx: CoachContext, token: string | null, ask: Ask, today: string = boardToday()): Promise<Fulfillment> {
  let mondayProblem = token ? '' : 'The monday.com token isn’t set. Add it in Admin → Settings → monday.com.';
  const [board, { dashboards, data, period, numbers }] = await Promise.all([
    token ? fetchGroupItems(token, Object.values(GROUP), Object.values(COL)).catch(err => {
      console.error('[gmn fulfillment] monday not read', err instanceof Error ? err.message : err);
      mondayProblem = err instanceof MondayError ? err.message : 'monday.com couldn’t be read.';
      return null;
    }) : null,
    fulfillmentBase(ctx, ask).then(async b => ({ ...b, numbers: await loadNumbers(b.dashboards, b.period, false) })),
  ]);
  const items = board ?? [];
  const clubOf = (i: MondayItem) => matchClub(i.name, dashboards);
  // A coach sees their own clubs: by dashboard, or by monday's GMN Coach when there's no dashboard.
  const mine = (i: MondayItem, club: CoachClient | null) => ctx.isAdmin || !!club
    || (!!ctx.coachName && (i.v[COL.coach] || '').split(',').some(n => n.trim().toLowerCase() === ctx.coachName.toLowerCase()));

  const mondayDays = board ? spendDays(mostCommonDay(items.filter(i => isOn(i) && spendOf(i) > 0), today)) : null;
  const sameDays = mondayDays?.since === period.since && mondayDays.until === period.until;
  const isLatest = period.until === data.newest;

  // A club's Meta rows on monday (e.g. two campaigns) are one row here, like its dashboard.
  // Omega's Google Ads rows have no dashboard: their campaigns are found by name.
  const byName = new Map<string, { id: string; name: string; filter: string }>();
  const byKey = new Map<string, { club: CoachClient | null; google: boolean; items: MondayItem[] }>();
  for (const i of items) {
    const club = clubOf(i), google = i.groupId === GROUP.google;
    if (!mine(i, club)) continue;
    const filter = !club && google ? omegaCampaigns(i.name) : '';
    const key = club ? `${club.id}:${google ? 'Google' : 'Meta'}` : filter ? `name:${filter}` : i.id;
    if (filter) byName.set(key, { id: key, name: i.name, filter });
    byKey.set(key, { club, google, items: [...(byKey.get(key)?.items ?? []), i] });
  }
  const OMEGA = 'name:all', found = await loadGoogleByName([...Array.from(byName.values()), ...(byName.size ? [{ id: OMEGA, name: 'Omega', filter: OMEGA_GOOGLE }] : [])], period);
  // Campaigns that can't be found leave monday's numbers in place.
  const ours = new Map<string, Numbers>([...numbers, ...found.filter(n => n.key !== OMEGA && (n.spend > 0 || n.lastSpend > 0))].map(n => [n.key, n]));
  for (const n of numbers) if (!byKey.has(n.key)) byKey.set(n.key, { club: dashboards.find(c => c.id === n.clientId)!, google: n.platform === 'Google', items: [] });

  const rows: ClientRow[] = [], checks: string[] = [];
  byKey.forEach(({ club, google, items: all }, id) => {
    const n = ours.get(id), on = all.filter(isOn), name = club?.name ?? all[0].name;
    const typed = { spend: sum(on.map(spendOf)), leads: sum(on.map(i => num(i.v[COL.leads]) || 0)) };
    const label = google ? `${name} (Google Ads)` : name;
    const spent = !!n && (n.spend > 0 || n.lastSpend > 0);
    if (!spent && (!on.length || (google && typed.spend <= 0))) return;

    let note = '';
    if (!on.length && board) {
      note = all.length ? `${all[0].v[COL.build] || 'No build status'} on monday` : google ? 'Not in monday’s Google Ads group' : 'Not in monday’s client groups';
      if (isLatest && n!.spend > 0) checks.push(`${label} spent ${usd(n!.spend)} but ${all.length ? `is “${all[0].v[COL.build] || 'no build status'}” on monday` : google ? 'isn’t in monday’s Google Ads group' : 'isn’t in monday’s client groups, so it may be cancelled there'}.`);
    }
    if (!n && byName.has(id)) note = 'No Google Ads campaigns found under this name';
    else if (!n) note = club ? `No ${google ? 'Google Ads' : 'Meta'} numbers on its dashboard` : 'No dashboard here';
    const adsPaused = on.length > 0 && on.every(isPaused);
    if (adsPaused && isLatest && n?.lastDay && n.lastDay.spend > 0) checks.push(`${label} is “${on[0].v[COL.build]}” on monday but spent ${usd(n.lastDay.spend)} on ${dayLabel(data.newest)}.`);

    // Without our own numbers, what's typed on monday stands in when it's for these days.
    const cpl = typed.spend > 0 ? (typed.leads > 0 ? Math.round((typed.spend / typed.leads) * 100) / 100 : typed.spend) : null;
    const numbersOf: RowNumbers = n ?? (sameDays ? { ...NO_NUMBERS, ...typed, cpl, tier: tierOf(name, cpl, typed.spend) } : NO_NUMBERS);
    if (!n && sameDays) note += ': these are monday’s numbers';
    rows.push({
      ...numbersOf, id, name, clientId: club?.id ?? null, block: google ? 'google' : /^\s*alloy\b/i.test(name) ? 'alloy' : 'clubs',
      coach: listed(on.map(i => i.v[COL.coach] || ''), ', ') || club?.coachName || '', offer: listed(on.map(i => offerOf(i.v)), ' + '),
      adsPaused, note, monday: n && on.length && sameDays ? typed : null,
      leadsSource: club?.leadsSource || 'meta',
    });
  });

  // Omega spend in no row means a campaign got a new name, or a region isn't on monday.
  const omega = found.find(n => n.key === OMEGA)?.spend ?? 0, listedSpend = sum(found.filter(n => n.key !== OMEGA).map(n => n.spend));
  if (ctx.isAdmin && isLatest && Math.abs(omega - listedSpend) > 1) checks.push(`Omega’s Google Ads spent ${usd(omega)}, but its rows add up to ${usd(listedSpend)}. Check for a campaign with a new name, or a region missing on monday.`);

  return {
    newest: data.newest, behind: data.behind.filter(b => b.through < period.until), period, calendarDays: calendarDays(period), mondayDays, mondayProblem, rows, checks: checks.sort(),
  };
}
