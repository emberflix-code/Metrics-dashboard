// Fulfillment sheet list and launches, from the monday client board. Server only.
// The active list is Build Status in the client groups (Client Status is blank
// or out of date for many clubs, checked 2026-12-29).
import type { CoachContext } from '@/lib/coachAuth';
import { loadCoachClients } from '@/lib/coach/scope';
import { addDays, boardToday, BOARD_TZ } from '@/lib/coach/dateRange';
import { fetchCheckboxColumns, fetchGroupItems, fetchItemsByDate, type MondayItem } from '@/lib/monday';
import { calendarWeek, launchWeek, matchClub, spendDays, tierOf, type DayRange, type Tier } from './rules';

export const MONDAY_GROUP = { pt: 'new_group69806__1', membership: 'new_group91854', ghlPps: 'challenge_ghl_pps_mkkmccd0', google: 'group_mm12wwb2' };
export const MONDAY_COL = {
  coach: 'people_mkkb1wrz', budget: 'ad_spend__monthly_', offer: 'current_play', offerText: 'text_mm418dxe', cpl: 'numeric', trend: 'color4',
  lastCpl: 'numeric7', lastTrend: 'color42', spend: 'numbers_mkkz12tm', leads: 'numbers_mkkz8byr', build: 'build_status', clientStatus: 'color_mm5nb1aa',
  launch: 'date41', goodToLaunch: 'checkbox_mkky7n3a',
};
const NOT_ACTIVE = new Set(['', 'campaign off', 'not ready to go live']);
const GROUP = MONDAY_GROUP, COL = MONDAY_COL;
/** Does this Build Status count as an active client? */
export const isActiveBuild = (status: string | undefined) => !NOT_ACTIVE.has((status || '').trim().toLowerCase());

export type Block = 'clubs' | 'alloy' | 'google';
export interface CallRow {
  id: string; name: string; clientId: string | null; block: Block; tier: Tier; coach: string; offer: string; budget: number | null;
  cpl: number | null; trend: string; lastCpl: number | null; lastTrend: string; spend: number; leads: number; adsPaused: boolean;
  /** The club's dashboard has a GHL connection (today's leads can be read). */
  hasGhl: boolean; leadsSource: string;
}
export interface LaunchRow {
  id: string; name: string; date: string; kind: 'Campaign' | 'Google Ads' | 'Reactivation'; build: string; clientStatus: string; offer: string; budget: number | null; coach: string;
  goodToLaunch: boolean; done: number; total: number; missing: string[];
}
export interface FulfillmentSheet {
  today: string;
  /** US Eastern day the monday numbers were last filled in; the dates below follow it. */
  figuresDay: string;
  spendDays: DayRange; calendarWeek: DayRange; launchWeek: DayRange;
  rows: CallRow[]; launches: LaunchRow[]; nextLaunches: LaunchRow[]; checks: string[];
}

const num = (s: string | undefined) => { const n = Number((s || '').replace(/,/g, '')); return s && Number.isFinite(n) ? n : null; };
const offerOf = (v: Record<string, string>) => (/^unique offer/i.test(v[COL.offer] || '') && v[COL.offerText]) || v[COL.offer] || '';
const dayEt = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: BOARD_TZ }).format(new Date(iso));

/** Day most of the spending rows were last changed, within the past two weeks. */
function mostCommonDay(items: MondayItem[], today: string): string {
  const n = new Map<string, number>();
  for (const i of items) { const d = dayEt(i.updatedAt); if (d <= today && d >= addDays(today, -14)) n.set(d, (n.get(d) || 0) + 1); }
  return Array.from(n.entries()).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? 1 : -1))[0]?.[0] || today;
}

export async function loadFulfillmentSheet(ctx: CoachContext, token: string, today: string = boardToday()): Promise<FulfillmentSheet> {
  const week = launchWeek(today);
  const [items, [boxes, dated], clients] = await Promise.all([
    fetchGroupItems(token, Object.values(GROUP), Object.values(COL)),
    fetchCheckboxColumns(token).then(async b => [
      b, await fetchItemsByDate(token, COL.launch, week.since, addDays(week.until, 7), Array.from(new Set([...Object.values(COL), ...b.map(x => x.id)]))),
    ] as const),
    loadCoachClients(ctx),
  ]);
  const dashboards = clients.filter(c => !c.isRollup);

  // A coach sees their own clubs: by dashboard, or by monday's GMN Coach when there's no dashboard.
  const mine = (i: MondayItem, clientId: string | null) => ctx.isAdmin || !!clientId
    || (!!ctx.coachName && (i.v[COL.coach] || '').split(',').some(n => n.trim().toLowerCase() === ctx.coachName.toLowerCase()));

  const isOn = (i: MondayItem) => isActiveBuild(i.v[COL.build]);
  const spendOf = (i: MondayItem) => num(i.v[COL.spend]) || 0;
  const figuresDay = mostCommonDay(items.filter(i => isOn(i) && spendOf(i) > 0), today);

  const rows: CallRow[] = [];
  const checks: string[] = [];
  for (const i of items) {
    const google = i.groupId === GROUP.google;
    const club = matchClub(i.name, dashboards), clientId = club?.id ?? null;
    if (!mine(i, clientId)) continue;
    const spend = spendOf(i);
    const label = google ? `${i.name} (Google Ads)` : i.name;
    if (!isOn(i)) {
      if (spend > 0 && dayEt(i.updatedAt) >= figuresDay) checks.push(`${label} is “${i.v[COL.build] || 'no build status'}” on monday but shows $${spend.toFixed(2)} spend, so it isn’t in the list.`);
      continue;
    }
    if (google && spend <= 0) continue;
    const adsPaused = /^ads paused/i.test(i.v[COL.build] || '');
    if (adsPaused && spend > 0) checks.push(`${label} is “${i.v[COL.build]}” on monday but shows $${spend.toFixed(2)} spend.`);
    const cpl = num(i.v[COL.cpl]);
    rows.push({
      id: i.id, name: i.name, clientId, block: google ? 'google' : /^\s*alloy\b/i.test(i.name) ? 'alloy' : 'clubs', tier: tierOf(i.name, cpl, spend),
      coach: i.v[COL.coach] || '', offer: offerOf(i.v), budget: num(i.v[COL.budget]), cpl, trend: i.v[COL.trend] || '', lastCpl: num(i.v[COL.lastCpl]),
      lastTrend: i.v[COL.lastTrend] || '', spend, leads: num(i.v[COL.leads]) || 0, adsPaused, hasGhl: !!club?.hasGhlToken, leadsSource: club?.leadsSource || 'meta',
    });
  }
  // Worst first, as on the sheet.
  rows.sort((a, b) => (b.cpl || 0) - (a.cpl || 0) || a.name.localeCompare(b.name));

  const steps = boxes.filter(b => b.id !== COL.goodToLaunch);
  const launches = dated
    .filter(i => !/cancel/i.test(i.groupTitle) && mine(i, matchClub(i.name, dashboards)?.id ?? null))
    .map((i): LaunchRow => {
      const missing = steps.filter(s => !i.v[s.id]).map(s => s.title);
      return {
        id: i.id, name: i.name, date: (i.v[COL.launch] || '').slice(0, 10),
        kind: /review|reactivation/i.test(i.groupTitle) ? 'Reactivation' : i.groupId === GROUP.google ? 'Google Ads' : 'Campaign',
        build: i.v[COL.build] || '', clientStatus: (i.v[COL.clientStatus] || '').replace(/_/g, ' '), offer: offerOf(i.v), budget: num(i.v[COL.budget]), coach: i.v[COL.coach] || '',
        goodToLaunch: !!i.v[COL.goodToLaunch], done: steps.length - missing.length, total: steps.length, missing,
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));

  return {
    today, figuresDay, spendDays: spendDays(figuresDay), calendarWeek: calendarWeek(figuresDay), launchWeek: week, rows,
    launches: launches.filter(l => l.date <= week.until), nextLaunches: launches.filter(l => l.date > week.until), checks,
  };
}
