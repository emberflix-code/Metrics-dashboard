// Notification rules (Admin → Notifications). No database or network calls in
// here, so they can be checked on their own. Each rule compares monday.com, the dashboards
// here and the ads that are really running; a person decides what to do.
import type { MondayItem } from '@/lib/monday';
import { mondayRules } from '@/lib/clientCheck';
import { MONDAY_COL as COL } from '@/lib/fulfillmentSheet/mondayColumns';
import { matchClub } from '@/lib/fulfillmentSheet/rules';
import { matchesCampaignFilter } from '@/lib/meta';
import type { NoticeKind } from './shared';

/** A club launching within this many days should have its dashboard by now. */
export const LAUNCH_DAYS = 7;

export interface NoticeClient {
  id: string; name: string; active: boolean; isRollup: boolean; accounts: string[]; filter: string;
  googleApi: boolean; googleCustomers: string[]; googleFilter: string; googleSheetTab: string;
}
/** A Meta campaign that is on. recent = spend on the last 3 saved days. resting = its ads are only off for Friday and Saturday (see restDay). */
export interface MetaRunning { accountId: string; campaignId: string; name: string; today: number | null; recent: number; resting?: boolean }
/** A Google campaign that is on and spent in the last 7 saved days. */
export interface GoogleRunning { customerId: string; campaignId: string; name: string; spend: number }
export interface Notice { key: string; kind: NoticeKind; title: string; detail: string; clientId: string | null; href: string; action: string; campaignIds: string[] }
export interface NoticeInput { today: string; items: MondayItem[] | null; clients: NoticeClient[]; meta: MetaRunning[]; google: GoogleRunning[]; googleThrough: string }

/**
 * Clubs other than Alloy and Omega run ads Sunday to Thursday (lib/coach/adDays.ts): a Meta rule pauses
 * the ads late Thursday and the campaign stays on. Those still count as running, or the
 * notification would close every Friday and come back as new on Sunday.
 */
export const restDay = (campaign: string, today: string) => !/\b(alloy|omega)\b/i.test(campaign) && [5, 6].includes(new Date(`${today}T12:00:00Z`).getUTCDay());

const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const daysUntil = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
const quoted = (names: string[]) => { const u = Array.from(new Set(names)); return `“${u[0]}”${u.length > 1 ? ` and ${u.length - 1} more` : ''}`; };

const words = (s: string) => ` ${s.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\b(personal )?training\b/g, ' ').trim().replace(/\s+/g, ' ')} `;
/** The club a campaign is named after (“Alloy Towson, MD - First Session Free” → Alloy Personal Training Towson, MD). Longest name wins; a tie is no match. */
export function clubInCampaign<T extends { name: string }>(campaign: string, clubs: T[]): T | null {
  const c = words(campaign);
  const hits = clubs.map(club => ({ club, base: words(club.name.replace(/,[^,]*$/, '')) })).filter(h => h.base.trim().includes(' ') && c.includes(h.base)).sort((a, b) => b.base.length - a.base.length);
  return hits.length && (hits.length === 1 || hits[0].base.length > hits[1].base.length) ? hits[0].club : null;
}

export function findNotices({ today, items, clients, meta, google, googleThrough }: NoticeInput): Notice[] {
  const clubs = clients.filter(c => !c.isRollup), active = clubs.filter(c => c.active);
  // Regions and brands watched as a group (Omega…) don't get a dashboard per club. “GMN All Clients” has no filter and would hide everything.
  const groups = clients.filter(c => c.isRollup && c.active);
  const showsMeta = (c: NoticeClient, x: MetaRunning) => !!c.filter.trim() && c.accounts.includes(x.accountId) && matchesCampaignFilter(x.name, c.filter, x.accountId);
  const showsGoogle = (c: NoticeClient, x: GoogleRunning) => c.googleApi && !!c.googleFilter.trim() && c.googleCustomers.includes(x.customerId) && matchesCampaignFilter(x.name, c.googleFilter, x.customerId);
  const activeFirst = (campaign: string) => clubInCampaign(campaign, active) || clubInCampaign(campaign, clubs);
  const out: Notice[] = [];

  // 1. Clubs on monday with no dashboard, and clubs about to launch without one.
  const rules = items && mondayRules(items);
  if (items && rules) {
    const seen: { name: string }[] = [];
    // A club can have a client row and a Google row: one notification, from the client row.
    for (const i of [...items].sort((a, b) => Number(rules.isGoogle(a)) - Number(rules.isGoogle(b)))) {
      const on = rules.isOn(i), launch = (i.v[COL.launch] || '').slice(0, 10);
      const soon = !on && rules.isUpcoming(i) && /^\d{4}-\d{2}-\d{2}$/.test(launch) && daysUntil(today, launch) <= LAUNCH_DAYS;
      if ((!on && !soon) || rules.isOmega(i) || matchClub(i.name, active) || matchClub(i.name, seen)) continue;
      seen.push({ name: i.name });
      const off = matchClub(i.name, clubs.filter(c => !c.active));
      const late = soon && daysUntil(today, launch) < 0;
      out.push({
        key: `${on ? 'no_dashboard' : 'launching'}:${i.id}`, kind: on ? 'no_dashboard' : 'launching', clientId: off?.id ?? null, campaignIds: [],
        title: on ? `${i.name} is active on monday but has no dashboard` : `${i.name} ${late ? 'was due to launch' : 'launches'} ${day(launch)} and has no dashboard`,
        detail: `monday says “${i.v[COL.build]}” (${i.groupTitle}).${off ? ' It has a dashboard, but it’s switched off.' : ''}`,
        href: `/admin/build-dashboard?club=${i.id}`, action: off ? 'Turn it on' : 'Build dashboard',
      });
    }
  }

  // 2. Ads that are running but that no dashboard shows.
  const missing = <T extends { campaignId: string; name: string }>(platform: 'Google' | 'Meta', list: T[], spendOf: (xs: T[]) => string, connected: (c: NoticeClient) => boolean) => {
    const byClub = new Map<string, { club: NoticeClient | null; xs: T[] }>();
    for (const x of list) {
      const club = activeFirst(x.name);
      if (club ? connected(club) : false) continue;
      const k = club?.id ?? x.campaignId;
      byClub.set(k, { club, xs: [...(byClub.get(k)?.xs ?? []), x] });
    }
    const kind = platform === 'Google' ? 'google_missing' : 'meta_missing';
    byClub.forEach(({ club, xs }, k) => out.push({
      key: `${kind}:${k}`, kind, clientId: club?.id ?? null, campaignIds: xs.map(x => x.campaignId),
      title: !club ? `A ${platform} campaign isn’t on any dashboard` : club.active ? `${club.name} is spending on ${platform}, but its dashboard doesn’t show it` : `${club.name} is spending on ${platform}, but its dashboard is switched off`,
      detail: `${quoted(xs.map(x => x.name))}: ${spendOf(xs)}.`,
      href: club ? `/admin/clients/${club.id}#${platform === 'Google' ? 'google' : 'meta'}` : '/admin', action: club ? 'Open its settings' : 'Open clients',
    }));
  };
  missing('Google', google.filter(x => !active.some(c => showsGoogle(c, x)) && (!!activeFirst(x.name) || !groups.some(c => showsGoogle(c, x)))),
    xs => `${money(sum(xs.map(x => x.spend)))} in the 7 days through ${day(googleThrough)}`, c => c.active && !c.googleApi && !!c.googleSheetTab.trim());

  const spent = (xs: MetaRunning[]) => `${money(sum(xs.map(x => x.recent)))} on the last 3 full days${xs.some(x => x.today !== null) ? `, ${money(sum(xs.map(x => x.today ?? 0)))} so far today` : ''}${xs.every(x => x.resting) ? '. Its ads are paused for Friday and Saturday and can start again on Sunday' : ''}`;
  // A switched-off dashboard still says whose campaign it is; rule 3 covers those.
  missing('Meta', meta.filter(x => !clubs.some(c => showsMeta(c, x)) && !groups.some(c => showsMeta(c, x))), spent, () => false);

  // 3. Meta ads still on for a club monday says is off.
  if (items && rules) {
    const byClub = new Map<string, { club: NoticeClient; xs: MetaRunning[] }>();
    for (const x of meta) {
      const club = active.find(c => showsMeta(c, x)) || clubs.find(c => showsMeta(c, x));
      if (club) byClub.set(club.id, { club, xs: [...(byClub.get(club.id)?.xs ?? []), x] });
    }
    byClub.forEach(({ club, xs }) => {
      const rows = items.filter(i => matchClub(i.name, [club]));
      // isActiveBuild, not isOn: a Google row with no spend typed yet is still an active club.
      const on = rows.filter(i => rules.isActive(i)), paused = on.length > 0 && on.every(i => /^ads paused/i.test(i.v[COL.build] || ''));
      if ((on.length && !paused) || rows.some(rules.isUpcoming)) return;
      const says = rows.length ? `monday says “${(paused ? on[0] : rows[0]).v[COL.build] || 'no build status'}”` : 'it isn’t in monday’s client groups';
      out.push({
        key: `running_off:${club.id}`, kind: 'running_off', clientId: club.id, campaignIds: xs.map(x => x.campaignId),
        title: `${club.name} is still running on Meta, but ${says}`,
        detail: `${quoted(xs.map(x => x.name))} is on: ${spent(xs)}.${club.active ? '' : ' Its dashboard is switched off.'}`,
        href: `/admin/clients/${club.id}`, action: 'Open client',
      });
    });
  }
  return out;
}
