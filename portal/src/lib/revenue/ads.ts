// Each club's ad accounts for a coach's scorecard and the GMN Fulfillment dashboard:
// spend, leads, cost per lead color and red days. Server only. Spend comes from the nightly saved Meta and
// Google numbers, read the way the coach board reads them (lib/coach/metrics.ts).
// Leads are counted where the club's own dashboard counts them: Meta's results,
// its leads sheet, or GHL. The last two are read live and take seconds, so those
// clubs come back `pending` first and are asked for again a few at a time, unless
// the caller passes a store of counts saved earlier (lib/gmnFulfillment/savedLeads.ts).
import { query } from '@/lib/db';
import { decrypt } from '@/lib/crypto';
import type { CoachClient } from '@/lib/coach/scope';
import { addDays, BOARD_TZ, boardToday } from '@/lib/coach/dateRange';
import { costPerLead } from '@/lib/coach/rounding';
import { getAdminClientMetaScope, isGoogleOnlyClient, matchesCampaignFilter } from '@/lib/meta';
import { normalizeCustomerId } from '@/lib/googleAds';
import { collectGhlLeads, fetchGhlFormSubmissions, fetchGhlLeads, resolveGhlTimezone } from '@/lib/ghl';
import { loadUntaggedLeadContext } from '@/lib/ghlOurCampaigns';
import { fetchSheetRows } from '@/lib/sheets';
import { tierOf, type Tier } from '@/lib/fulfillmentSheet/rules';
import { fridayOf, type Period } from './periods';

export interface AdRow {
  id: string;
  clientId: string;
  client: string;
  platform: 'Meta' | 'Google';
  spend: number;
  /** null while the leads are still being counted, or couldn't be. */
  leads: number | null;
  /** Spend ÷ leads; all of the spend when there were no leads. */
  cpl: number | null;
  tier: Tier | null;
  /** Days whose cost per lead since that week's Friday was red. */
  redDays: number | null;
  /** Cost per lead without the period's last day; null for a one-day period. */
  cplDayBefore: number | null;
  /** The period's last day on its own; its leads are null while they're unknown. */
  lastDay: { spend: number; leads: number | null };
  /** The leads are read from GHL or a sheet, not from the saved ad numbers. */
  live: boolean;
  pending: boolean;
  /** The leads are a saved count that is due for another look. */
  recount: boolean;
  error: string;
}

/** What's needed to find a club's campaigns in the saved ad numbers. */
type AdClub = Pick<CoachClient, 'id' | 'name' | 'adAccountIds' | 'campaignFilter' | 'googleDataSource' | 'googleCustomerIds' | 'googleCampaignFilter'>;
type Daily = Map<string, { spend: number; leads: number }>;
const r2 = (n: number) => Math.round(n * 100) / 100;
const add = (to: Daily, day: string, spend: number, leads: number) => {
  const d = to.get(day) || { spend: 0, leads: 0 };
  d.spend += spend; d.leads += leads;
  to.set(day, d);
};
const isGoogleApi = (c: AdClub) => c.googleDataSource === 'api' && c.googleCustomerIds.length > 0;
const hasMeta = (c: AdClub) => c.adAccountIds.length > 0 && !isGoogleOnlyClient({ ad_account_ids: c.adAccountIds, google_data_source: c.googleDataSource });

/** Saved spend and results per day: the day-by-day version of computeBoardMetrics. */
export async function dailyAds(clients: AdClub[], since: string, until: string): Promise<Map<string, { meta: Daily; google: Daily }>> {
  const out = new Map(clients.map(c => [c.id, { meta: new Map() as Daily, google: new Map() as Daily }]));
  const bm = await query<{ account_ids: string[] | null }>(`SELECT account_ids FROM agency_bm_connections`);
  const agencyIds = Array.from(new Set(bm.flatMap(r => r.account_ids || [])));
  const metaClients = clients.filter(hasMeta), googleClients = clients.filter(isGoogleApi);
  const scopes = await Promise.all(metaClients.map(c => getAdminClientMetaScope({ ad_account_ids: c.adAccountIds, campaign_filter: c.campaignFilter, google_data_source: c.googleDataSource }, agencyIds)));
  const accounts = Array.from(new Set(scopes.flatMap(s => s.accountIds)));
  const customers = Array.from(new Set(googleClients.flatMap(c => c.googleCustomerIds.map(normalizeCustomerId))));
  const [meta, google] = await Promise.all([
    accounts.length ? query<{ account: string; campaign: string; day: string; spend: string; leads: string }>(
      `SELECT account_id AS account, campaign_name AS campaign, to_char(date, 'YYYY-MM-DD') AS day, SUM(spend)::text AS spend, SUM(results)::text AS leads
         FROM meta_daily_insights WHERE account_id = ANY($1) AND level = 'campaign' AND date BETWEEN $2 AND $3
        GROUP BY 1, 2, 3 HAVING SUM(spend) <> 0 OR SUM(results) <> 0`, [accounts, since, until]) : [],
    customers.length ? query<{ account: string; campaign: string; day: string; spend: string; leads: string }>(
      `SELECT d.customer_id AS account, c.campaign_name AS campaign, to_char(d.date, 'YYYY-MM-DD') AS day, SUM(d.cost)::text AS spend, SUM(d.leads)::text AS leads
         FROM google_ads_daily d JOIN google_ads_campaigns c USING (customer_id, campaign_id)
        WHERE d.customer_id = ANY($1) AND d.date BETWEEN $2 AND $3
        GROUP BY 1, 2, 3`, [customers, since, until]) : [],
  ]);
  metaClients.forEach((c, i) => {
    const mine = new Set(scopes[i].accountIds), days = out.get(c.id)!.meta;
    for (const r of meta) if (mine.has(r.account) && matchesCampaignFilter(r.campaign || '', scopes[i].campaignFilter, r.account)) add(days, r.day, Number(r.spend) || 0, Number(r.leads) || 0);
  });
  googleClients.forEach(c => {
    const mine = new Set(c.googleCustomerIds.map(normalizeCustomerId)), days = out.get(c.id)!.google;
    for (const r of google) if (mine.has(r.account) && matchesCampaignFilter(r.campaign || '', c.googleCampaignFilter, r.account)) add(days, r.day, Number(r.spend) || 0, Number(r.leads) || 0);
  });
  return out;
}

/** Leads per day, and the period's own total (GHL counts a person once per period). */
export interface Leads { byDay: Map<string, number>; total: number }
/** One club's leads read from GHL and / or its sheet. */
export interface ClubLeads { ghl: { all: Leads; google: Leads; notGoogle: Leads } | null; sheet: Leads | null }
/** Counts saved earlier for one period. `settings` says where they were counted; another value means they no longer apply. */
export interface LeadStore {
  get(clientId: string, settings: string): { leads: ClubLeads; fresh: boolean } | null;
  put(clientId: string, settings: string, leads: ClubLeads): Promise<void>;
}
const sumDays = (byDay: Map<string, number>, p: Period) => Array.from(byDay).reduce((s, [d, n]) => (d >= p.since && d <= p.until ? s + n : s), 0);
const fromDaily = (daily: Daily, p: Period): Leads => {
  const byDay = new Map(Array.from(daily, ([d, v]) => [d, v.leads]));
  return { byDay, total: Math.round(sumDays(byDay, p)) };
};

interface ClubLeadConfig { id: string; ghl_token_enc: string; loc: string; tag: string; sheet_id: string; sheet_tab: string; google_leads_source: string }

async function sheetLeads(c: ClubLeadConfig, p: Period): Promise<Leads> {
  if (!c.sheet_id || !c.sheet_tab) throw new Error('No leads sheet is set for this club.');
  const { rows, failedTabs } = await fetchSheetRows(c.sheet_id.trim(), c.sheet_tab);
  if (failedTabs.length) throw new Error(`Its leads sheet didn’t load (${failedTabs.join(', ')}).`);
  const byDay = new Map<string, number>();
  for (const r of rows) byDay.set(r.day, (byDay.get(r.day) || 0) + (r.leads || 0));
  return { byDay, total: Math.round(sumDays(byDay, p)) };
}

/** Same rule as the dashboard's GHL Leads card. `google` = the ones that came from Google Ads. */
async function ghlLeads(c: ClubLeadConfig, p: Period): Promise<NonNullable<ClubLeads['ghl']>> {
  if (!c.ghl_token_enc || !c.loc) throw new Error('GHL isn’t connected for this club.');
  const token = decrypt(c.ghl_token_enc), from = fridayOf(p.since);
  // Form fills: from the first of last month for recent periods, so moving between them reuses one download.
  const today = boardToday(), recent = `${addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}-01`, need = addDays(from, -2);
  const [contacts, subs, timezone] = await Promise.all([
    fetchGhlLeads({ token, locationId: c.loc, leadsTag: c.tag }),
    fetchGhlFormSubmissions({ token, locationId: c.loc, startAt: need >= recent ? recent : `${need.slice(0, 7)}-01` }),
    resolveGhlTimezone(token, c.loc, async () => BOARD_TZ),
  ]);
  const context = await loadUntaggedLeadContext({ clientId: c.id, token, leads: contacts.rows, submissions: subs.rows, leadsTag: c.tag, since: from, until: p.until });
  const count = (since: string) => collectGhlLeads({ leads: contacts.rows, submissions: subs.rows, leadsTag: c.tag, timezone, since, until: p.until, ...context });
  const wide = count(from), exact = from === p.since ? wide : count(p.since);
  const split = (keep: (fromGoogle: boolean) => boolean): Leads => {
    const byDay = new Map<string, number>();
    for (const e of wide) if (keep(!!e.contact?.fromGoogle)) byDay.set(e.day, (byDay.get(e.day) || 0) + 1);
    return { byDay, total: exact.filter(e => keep(!!e.contact?.fromGoogle)).length };
  };
  return { all: split(() => true), google: split(g => g), notGoogle: split(g => !g) };
}

function toRow(c: AdClub, platform: AdRow['platform'], daily: Daily, leads: Leads | null, p: Period, state: { live?: boolean; pending?: boolean; recount?: boolean; error?: string } = {}): AdRow {
  const spend = r2(Array.from(daily).reduce((s, [d, v]) => (d >= p.since && d <= p.until ? s + v.spend : s), 0));
  const base = { id: `${c.id}:${platform}`, clientId: c.id, client: c.name, platform, spend, lastDay: { spend: r2(daily.get(p.until)?.spend || 0), leads: leads ? Math.round(leads.byDay.get(p.until) || 0) : null }, live: !!state.live, pending: !!state.pending, recount: !!state.recount, error: state.error || '' };
  // No spend needs no lead count to get its color.
  if (!leads) return { ...base, leads: null, cpl: null, tier: spend > 0 ? null : 'none', redDays: null, cplDayBefore: null };
  const cplOf = (s: number, n: number) => (s > 0 ? costPerLead(s, n) ?? r2(s) : null);
  /** Cost per lead over the days from `from` through `to`. */
  const between = (from: string, to: string) => {
    let s = 0, n = 0;
    for (let d = from; d <= to; d = addDays(d, 1)) { s += daily.get(d)?.spend || 0; n += leads.byDay.get(d) || 0; }
    return { spend: r2(s), cpl: cplOf(r2(s), n) };
  };
  let redDays = 0;
  for (let day = p.since; day <= p.until; day = addDays(day, 1)) {
    const soFar = between(fridayOf(day), day);
    if (tierOf(c.name, soFar.cpl, soFar.spend) === 'red') redDays++;
  }
  const cpl = cplOf(spend, leads.total);
  return { ...base, leads: leads.total, cpl, tier: tierOf(c.name, cpl, spend), redDays, cplDayBefore: p.since < p.until ? between(p.since, addDays(p.until, -1)).cpl : null };
}

/**
 * One row per club and platform. Without `readLive`, clubs whose leads need GHL
 * or a sheet are `pending`; with it, they're counted (`clients` should be a few).
 * With a `store`, saved counts are used first, and only missing or old ones are
 * counted again (all of them with `force`).
 */
export async function adRows(clients: CoachClient[], p: Period, readLive: boolean, store?: LeadStore, force = false): Promise<AdRow[]> {
  const clubs = clients.filter(c => !c.isRollup && (hasMeta(c) || isGoogleApi(c)));
  if (!clubs.length) return [];
  const [daily, configs] = await Promise.all([
    dailyAds(clubs, fridayOf(p.since), p.until),
    query<ClubLeadConfig>(`SELECT id, ghl_token_enc, btrim(ghl_location_id) AS loc, COALESCE(ghl_leads_tag, '') AS tag, COALESCE(sheet_id, '') AS sheet_id, COALESCE(sheet_tab, '') AS sheet_tab, google_leads_source FROM clients WHERE id = ANY($1)`, [clubs.map(c => c.id)]),
  ]);
  const config = new Map(configs.map(c => [c.id, c]));
  return (await Promise.all(clubs.map(async (c): Promise<AdRow[]> => {
    const days = daily.get(c.id)!, cfg = config.get(c.id);
    const spent = (d: Daily) => Array.from(d.values()).some(v => v.spend > 0);
    const withGoogle = isGoogleApi(c) && (spent(days.google) || !hasMeta(c));
    const metaFrom = hasMeta(c) ? c.leadsSource : '', googleFromGhl = withGoogle && cfg?.google_leads_source === 'ghl';
    // A club with no spend gets its color without counting its leads.
    const needGhl = (metaFrom === 'ghl' && spent(days.meta)) || (googleFromGhl && spent(days.google));
    const needSheet = metaFrom === 'sheet' && spent(days.meta);
    const settings = cfg ? JSON.stringify([metaFrom, cfg.google_leads_source, ...(needGhl ? [cfg.loc, cfg.tag] : []), ...(needSheet ? [cfg.sheet_id, cfg.sheet_tab] : [])]) : '';
    const saved = (needGhl || needSheet) && cfg ? store?.get(c.id, settings) ?? null : null;
    const due = readLive && !!cfg && (needGhl || needSheet) && (force || !saved?.fresh);
    const read: ClubLeads = { ghl: null, sheet: null };
    let error = '';
    if (due) {
      try {
        if (needGhl) read.ghl = await ghlLeads(cfg, p);
        if (needSheet) read.sheet = await sheetLeads(cfg, p);
        await store?.put(c.id, settings, read);
      } catch (err) {
        console.error('[ad rows] leads failed', c.name, err instanceof Error ? err.message : err);
        error = err instanceof Error ? err.message.slice(0, 160) : 'The leads couldn’t be read.';
      }
    }
    // What was read just now, else the saved count.
    const ghl = read.ghl ?? saved?.leads.ghl ?? null, sheet = read.sheet ?? saved?.leads.sheet ?? null;
    const stateOf = (leads: Leads | null, from: 'ghl' | 'sheet') => ({
      live: true, pending: !leads && !readLive, recount: !!leads && !!saved && !saved.fresh && !readLive, error: read[from] ? '' : error,
    });
    const rows: AdRow[] = [];
    if (hasMeta(c)) {
      const live = needGhl || needSheet;
      // With Google Ads listed on its own row, leads that came from Google stay off the Meta row.
      const leads = metaFrom === 'ghl' ? (isGoogleApi(c) ? ghl?.notGoogle : ghl?.all) ?? null : metaFrom === 'sheet' ? sheet : fromDaily(days.meta, p);
      rows.push(toRow(c, 'Meta', days.meta, leads, p, live && (metaFrom === 'ghl' || metaFrom === 'sheet') ? stateOf(leads, metaFrom) : {}));
    }
    if (withGoogle) {
      const leads = googleFromGhl ? ghl?.google ?? null : fromDaily(days.google, p);
      rows.push(toRow(c, 'Google', days.google, leads, p, googleFromGhl && needGhl ? stateOf(leads, 'ghl') : {}));
    }
    return rows;
  }))).flat();
}

/** Google Ads rows for campaigns found by name, for names with no dashboard of their own. `filter` works like a dashboard's Google campaign filter. */
export async function googleRowsByName(names: { id: string; name: string; filter: string }[], p: Period): Promise<AdRow[]> {
  if (!names.length) return [];
  const accounts = (await query<{ id: string }>(`SELECT customer_id AS id FROM google_ads_sync_state`)).map(r => r.id);
  const clubs: AdClub[] = names.map(n => ({ id: n.id, name: n.name, adAccountIds: [], campaignFilter: '', googleDataSource: 'api', googleCustomerIds: accounts, googleCampaignFilter: n.filter }));
  const daily = await dailyAds(clubs, fridayOf(p.since), p.until);
  return clubs.map(c => { const days = daily.get(c.id)!.google; return toRow(c, 'Google', days, fromDaily(days, p), p); });
}

/** The newest day with saved ad numbers, and the clubs whose numbers stop earlier. */
export async function adDataThrough(clients: CoachClient[]): Promise<{ newest: string; behind: { name: string; through: string }[] }> {
  const yesterday = addDays(boardToday(), -1);
  const [meta, google] = await Promise.all([
    query<{ id: string; through: string | null }>(`SELECT account_id AS id, left(last_success_until::text, 10) AS through FROM agency_meta_sync_state WHERE account_id = ANY($1)`, [Array.from(new Set(clients.flatMap(c => c.adAccountIds)))]),
    query<{ id: string; through: string | null }>(`SELECT customer_id AS id, to_char(last_success_until, 'YYYY-MM-DD') AS through FROM google_ads_sync_state WHERE customer_id = ANY($1)`, [Array.from(new Set(clients.filter(isGoogleApi).flatMap(c => c.googleCustomerIds.map(normalizeCustomerId))))]),
  ]);
  const through = new Map([...meta, ...google].filter(r => r.through).map(r => [r.id, r.through!]));
  const days = Array.from(through.values()).sort();
  const newest = days.length ? [days[days.length - 1], yesterday].sort()[0] : yesterday;
  const behind = clients.filter(c => !c.isRollup).flatMap(c => {
    const ids = [...(hasMeta(c) ? c.adAccountIds : []), ...(isGoogleApi(c) ? c.googleCustomerIds.map(normalizeCustomerId) : [])];
    // An account that stopped a month ago is a closed one, not a late one.
    const worst = ids.map(id => through.get(id)).filter((d): d is string => !!d && d >= addDays(newest, -30)).sort()[0];
    return worst && worst < newest ? [{ name: c.name, through: worst }] : [];
  });
  return { newest, behind };
}
