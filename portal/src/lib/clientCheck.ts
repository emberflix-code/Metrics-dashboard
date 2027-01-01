// Client check (Admin): the active clients on monday.com against the dashboards
// here, and whether each active client's dashboard is fully set up. READ-ONLY:
// it reports, a person decides. Never turns a client on or off (user rule: a
// client with no live campaign is flagged, not deactivated).
import { query } from '@/lib/db';
import { fetchGroupItems, type MondayItem } from '@/lib/monday';
import { loadCoachClients } from '@/lib/coach/scope';
import { computeBoardMetrics } from '@/lib/coach/metrics';
import { addDays, boardToday } from '@/lib/coach/dateRange';
import { scopeStatus } from '@/lib/bookingCalendarScore';
import { MONDAY_COL as COL, MONDAY_GROUP as GROUP, isActiveBuild } from '@/lib/fulfillmentSheet/board';
import { matchClub, similarClubs } from '@/lib/fulfillmentSheet/rules';

export const SPEND_DAYS = 14;
export interface ClubRef { id: string; name: string }
export interface MissingClub { itemId: string; name: string; status: string; group: string; spend: number; launch: string; inactive: ClubRef | null; similar: ClubRef[] }
export interface UnlistedClub extends ClubRef { status: string; spend: number }
/** must = the dashboard can't show its numbers; setup = it works, something is still to be filled in. */
export interface Gap { level: 'must' | 'setup'; text: string; section: string }
export interface GapClub extends ClubRef { gaps: Gap[] }
export interface ClientCheck {
  checkedAt: string;
  /** Active clubs on monday, active dashboards, and clubs whose dashboard is complete. */
  mondayActive: number; dashboards: number; complete: number;
  missing: MissingClub[]; upcoming: MissingClub[]; unlisted: UnlistedClub[]; gaps: GapClub[];
  /** Omega clubs without a dashboard of their own: by design, not counted. */
  skipped: string[];
}

const num = (s: string | undefined) => Number((s || '').replace(/,/g, '')) || 0;
const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const spendOf = (i: MondayItem) => num(i.v[COL.spend]);

/** What counts as active / launching / an Omega club among the client-group rows. */
export function mondayRules(items: MondayItem[]) {
  const isGoogle = (i: MondayItem) => i.groupId === GROUP.google;
  // Google rows keep their status after the ads stop, so those need spend to count (as on the Fulfillment sheet).
  const isOn = (i: MondayItem) => isActiveBuild(i.v[COL.build]) && (!isGoogle(i) || spendOf(i) > 0);
  const isUpcoming = (i: MondayItem) => /^not ready to go live$/i.test(i.v[COL.build] || '');
  // Omega clubs don't get their own dashboard (user, 2026-12-29). monday doesn't always say Omega
  // (Belmont Ave.), so an Anytime Fitness club that is only in the Google group counts as one too.
  const inClientGroup = items.filter(i => !isGoogle(i));
  const isOmega = (i: MondayItem) => /\bomega\b/i.test(i.name) || (isGoogle(i) && /^\s*anytime fitness\b/i.test(i.name) && !matchClub(i.name, inClientGroup));
  return { isGoogle, isOn, isUpcoming, isOmega, isActive: (i: MondayItem) => isActiveBuild(i.v[COL.build]) };
}

export async function runClientCheck(token: string): Promise<ClientCheck> {
  const until = addDays(boardToday(), -1), since = addDays(until, -(SPEND_DAYS - 1));
  const [items, clients, extra] = await Promise.all([
    fetchGroupItems(token, Object.values(GROUP), [COL.build, COL.spend, COL.launch]),
    loadCoachClients({ isAdmin: true, coachName: '' }, { includeInactive: true }),
    query<{ id: string; logins: number; tag: string; calendars: number; location: string }>(
      `SELECT c.id, (SELECT COUNT(*)::int FROM client_users u WHERE u.client_id = c.id) AS logins, btrim(COALESCE(c.ghl_leads_tag, '')) AS tag,
              COALESCE(cardinality(array_remove(c.booking_calendar_ids, '')), 0) AS calendars, COALESCE(c.ghl_location_id, '') AS location FROM clients c`),
  ]);
  const active = clients.filter(c => c.active && !c.isRollup), inactive = clients.filter(c => !c.active && !c.isRollup);
  const metrics = await computeBoardMetrics(active, ['spend', 'g_spend', 'total_spend'], since, until);
  const more = new Map(extra.map(e => [e.id, e]));

  const { isGoogle, isOn, isUpcoming, isOmega } = mondayRules(items);
  const skipped: string[] = [];

  const byClient = new Map<string, MondayItem[]>();
  const missing: MissingClub[] = [], upcoming: MissingClub[] = [];
  let unmatchedOn = 0;
  const describe = (i: MondayItem): MissingClub => {
    const off = matchClub(i.name, inactive);
    return {
      itemId: i.id, name: i.name, status: i.v[COL.build] || '', group: i.groupTitle, spend: spendOf(i), launch: (i.v[COL.launch] || '').slice(0, 10),
      inactive: off && { id: off.id, name: off.name }, similar: similarClubs(i.name, active).map(c => ({ id: c.id, name: c.name })),
    };
  };
  for (const i of items) {
    const c = matchClub(i.name, active);
    if (c) byClient.set(c.id, [...(byClient.get(c.id) || []), i]);
    else if (isOmega(i)) { if (isOn(i)) skipped.push(i.name); }
    else if (isOn(i)) { unmatchedOn++; missing.push(describe(i)); }
    else if (isUpcoming(i)) upcoming.push(describe(i));
  }

  const unlisted: UnlistedClub[] = [], gaps: GapClub[] = [];
  let matchedOn = 0;
  for (const c of active) {
    const mine = byClient.get(c.id) || [];
    const on = mine.filter(isOn), m = metrics[c.id] || {}, x = more.get(c.id);
    if (!on.length) {
      if (mine.some(isUpcoming)) continue; // built ahead of its launch
      const states = Array.from(new Set(mine.map(i => `${i.v[COL.build] || 'No build status'}${isGoogle(i) ? ' (Google Ads, no spend)' : ''}`)));
      unlisted.push({ id: c.id, name: c.name, status: states.join(', ') || 'Not in the client groups', spend: m.total_spend || 0 });
      continue;
    }
    matchedOn++;
    const g: Gap[] = [];
    const add = (level: Gap['level'], section: string, text: string) => g.push({ level, section, text });
    if (!x?.logins) add('must', 'access', 'No client login');

    const meta = on.filter(i => !isGoogle(i)), google = on.filter(isGoogle);
    if (meta.length) {
      const said = meta.reduce((n, i) => n + spendOf(i), 0);
      if (!c.adAccountIds.length) add('must', 'meta', 'No Meta ad account assigned');
      if (!c.campaignFilter.trim()) add('must', 'meta', 'No campaign filter');
      if (c.adAccountIds.length && c.campaignFilter.trim() && said > 0 && !(m.spend || 0)) {
        add('must', 'meta', `monday shows ${money(said)} spend, but the dashboard has no Meta spend in the last ${SPEND_DAYS} days. Check the ad account and campaign filter`);
      }
    }
    if (google.length) {
      const said = google.reduce((n, i) => n + spendOf(i), 0);
      const api = c.googleDataSource === 'api' && c.googleCustomerIds.length > 0;
      if (!api && !c.googleSheetTab.trim()) add('must', 'google', `Google Ads isn’t connected (monday shows ${money(said)} Google spend)`);
      else if (api && !(m.g_spend || 0)) add('must', 'google', `monday shows ${money(said)} Google spend, but the dashboard has none in the last ${SPEND_DAYS} days`);
    }
    // Clubs whose CRM we have no access to (US Anytime Fitness, Workout Anytime, CycleBar, Omega) are never asked for GHL.
    const scope = scopeStatus({ name: c.name, is_rollup: false, ghl_location_id: x?.location || '' });
    if (scope === 'alloy' || scope === 'in_scope' || scope === 'no_ghl') {
      if (!c.hasGhlToken) add('setup', 'leads', 'GHL isn’t connected');
      else {
        if (!x?.tag) add('setup', 'leads', 'No Leads Tag, so no booking counts as paid');
        if (!x?.calendars) add('setup', 'leads', 'Booking calendar not confirmed');
      }
    }
    if (!c.coachName.trim()) add('setup', 'details', 'No coach assigned');
    if (g.length) gaps.push({ id: c.id, name: c.name, gaps: g });
  }

  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  const rank = (r: GapClub) => (r.gaps.some(g => g.level === 'must') ? 0 : 1);
  return {
    skipped: skipped.sort(),
    checkedAt: new Date().toISOString(), mondayActive: matchedOn + unmatchedOn, dashboards: active.length, complete: matchedOn - gaps.length,
    missing: missing.sort(byName), upcoming: upcoming.sort((a, b) => (a.launch || '9').localeCompare(b.launch || '9') || byName(a, b)),
    unlisted: unlisted.sort((a, b) => b.spend - a.spend || byName(a, b)), gaps: gaps.sort((a, b) => rank(a) - rank(b) || byName(a, b)),
  };
}
