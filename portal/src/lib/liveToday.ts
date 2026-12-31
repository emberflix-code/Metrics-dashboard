// Today's numbers for one client, read live from Meta, Google Ads and GHL when
// someone asks for "today". The dashboards stop at yesterday because the nightly
// sync does; this is only for a single club at a time, since every call counts
// against Meta's limits. Meta and Google figures are returned, not saved (a part
// day must never end up in the saved daily data). GHL: runs the club's nightly
// copy (lib/ghlCache.ts) again, so bookings are counted by the usual code.
import { query } from './db';
import { getAdminClientMetaScope, matchesCampaignFilter } from './meta';
import { fetchLiveCampaignDay } from './metaSync';
import { fetchLiveGoogleDay, normalizeCustomerId } from './googleAds';
import { getGhlCacheTargets, syncGhlLocation } from './ghlCache';
import type { CoachClient } from './coach/scope';

export interface LiveSums { spend: number; leads: number }
export interface LiveToday { day: string; readAt: string; meta: LiveSums | null; google: LiveSums | null; warnings: string[] }

type DayRow = { campaign: string; spend: number; leads: number };
const KEEP_MS = 2 * 60_000;
const GHL_FRESH_MINUTES = 3;
const TIMEOUT_MS = 40_000;
const recent = new Map<string, { at: number; rows: Promise<DayRow[]> }>();

/** The same question within two minutes reuses the answer. */
function shared(key: string, read: () => Promise<DayRow[]>): Promise<DayRow[]> {
  const hit = recent.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.rows;
  if (recent.size > 200) recent.clear();
  const rows = read();
  recent.set(key, { at: Date.now(), rows });
  rows.catch(() => recent.delete(key));
  return rows;
}

function within<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([work, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('took too long')), TIMEOUT_MS); })]).finally(() => clearTimeout(timer));
}

const why = (err: unknown) => (err instanceof Error ? err.message : 'failed').slice(0, 160);
const sum = (rows: DayRow[]): LiveSums => ({ spend: rows.reduce((s, r) => s + r.spend, 0), leads: rows.reduce((s, r) => s + r.leads, 0) });

export async function readToday(c: CoachClient, day: string, ghlLocationId: string | null): Promise<LiveToday> {
  const warnings: string[] = [];

  async function meta(): Promise<LiveSums | null> {
    const bm = await query<{ account_ids: string[] }>(`SELECT account_ids FROM agency_bm_connections`);
    const scope = await getAdminClientMetaScope({ ad_account_ids: c.adAccountIds, campaign_filter: c.campaignFilter, google_data_source: c.googleDataSource },
      Array.from(new Set(bm.flatMap(r => r.account_ids || []))));
    // Only the accounts where this club spent lately: some clubs list an old account too, or none at all.
    const used = await query<{ account_id: string; campaign_name: string }>(
      `SELECT DISTINCT account_id, campaign_name FROM meta_daily_insights WHERE account_id = ANY($1) AND level = 'campaign' AND spend > 0 AND date >= $2::date - 30`, [scope.accountIds, day]);
    const mine = Array.from(new Set(used.filter(u => matchesCampaignFilter(u.campaign_name || '', scope.campaignFilter, u.account_id)).map(u => u.account_id)));
    const accounts = mine.length ? mine : c.adAccountIds;
    if (!accounts.length) return null;
    const all = await Promise.all(accounts.map(async a => (await shared(`meta|${a}|${day}`, () => fetchLiveCampaignDay(a, day))).filter(r => matchesCampaignFilter(r.campaign, scope.campaignFilter, a))));
    return sum(all.flat());
  }

  async function google(): Promise<LiveSums | null> {
    if (c.googleDataSource !== 'api' || !c.googleCustomerIds.length) return null;
    const all = await Promise.all(c.googleCustomerIds.map(normalizeCustomerId).map(async id =>
      (await shared(`google|${id}|${day}`, () => fetchLiveGoogleDay(id, day))).filter(r => matchesCampaignFilter(r.campaign, c.googleCampaignFilter, id))));
    return sum(all.flat());
  }

  async function ghl(): Promise<void> {
    if (!ghlLocationId) return;
    const [state] = await query<{ fresh: boolean }>(
      `SELECT appointments_synced_at > NOW() - make_interval(mins => $2) AS fresh FROM ghl_cache_state WHERE location_id = btrim($1)`, [ghlLocationId, GHL_FRESH_MINUTES]);
    if (state?.fresh) return;
    const [target] = await getGhlCacheTargets([ghlLocationId]);
    if (!target) throw new Error('GHL is not connected');
    const r = await syncGhlLocation(target);
    const failed = ['fatal', 'token', 'location', 'contacts', 'calendars', 'appointments'].map(k => r.errors[k]).find(Boolean);
    if (r.status === 'locked') throw new Error('its GHL copy is being updated right now, try again in a minute');
    if (failed) throw new Error(failed);
  }

  const [m, g] = await Promise.all([
    within(meta()).catch(err => { warnings.push(`Today’s Meta numbers could not be read (${why(err)}), so Meta spend and leads stop at yesterday`); return null; }),
    within(google()).catch(err => { warnings.push(`Today’s Google numbers could not be read (${why(err)}), so Google stops at yesterday`); return null; }),
    within(ghl()).catch(err => { warnings.push(`GHL could not be read live (${why(err)}), so bookings are from last night’s copy and miss anything booked since`); }),
  ]);
  return { day, readAt: new Date().toISOString().slice(0, 16) + 'Z', meta: m, google: g, warnings };
}
