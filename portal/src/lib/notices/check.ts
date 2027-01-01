// Notifications: reads monday, our own clients, Meta (live) and the saved Google
// numbers, and works out what needs a person. Reads only; changes nothing on
// monday, Meta or Google. Saving is in store.ts.
import { query } from '@/lib/db';
import { decrypt } from '@/lib/crypto';
import { fetchGroupItems, getMondayToken, type MondayItem } from '@/lib/monday';
import { MONDAY_COL as COL, MONDAY_GROUP } from '@/lib/fulfillmentSheet/mondayColumns';
import { addDays, boardToday } from '@/lib/coach/dateRange';
import { checkMondayNumbers } from './numbersCheck';
import { findNotices, restDay, type GoogleRunning, type MetaRunning, type Notice, type NoticeClient } from './rules';
import type { NoticeKind } from './shared';

const GRAPH = 'https://graph.facebook.com/v22.0';
// Omega runs thousands of campaigns for clubs that have no dashboard of their own, by design.
const SKIP_ACCOUNTS = new Set(['4594093867301854']);
const GOOGLE_DAYS = 7;
const META_DAYS = 3;

export interface CheckResult { notices: Notice[]; /** Kinds that couldn't be checked: what's open there stays open. */ unchecked: NoticeKind[]; problems: string[] }

class MetaError extends Error {}
async function graph<T>(path: string, params: Record<string, string>, token: string): Promise<T> {
  const u = new URL(`${GRAPH}/${path}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const res = await fetch(u, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: AbortSignal.timeout(30_000) });
  const j = await res.json().catch(() => null) as (T & { error?: { code?: number } }) | null;
  if (!res.ok || !j || j.error) throw new MetaError(`Meta error ${j?.error?.code ?? res.status}`);
  return j;
}

/** Campaigns switched on right now in one ad account. */
async function campaignsOn(accountId: string, token: string): Promise<{ id: string; name: string }[]> {
  const out: { id: string; name: string }[] = [];
  let after = '';
  for (let page = 0; page < 10; page++) {
    const j = await graph<{ data?: { id: string; name: string }[]; paging?: { next?: string; cursors?: { after?: string } } }>(
      `act_${accountId}/campaigns`, { fields: 'id,name', effective_status: '["ACTIVE"]', limit: '200', ...(after && { after }) }, token);
    out.push(...(j.data ?? []));
    after = j.paging?.next ? j.paging.cursors?.after ?? '' : '';
    if (!after) return out;
  }
  throw new MetaError('too many campaigns');
}

/** Of these campaigns, the ones with an ad on (a campaign can be on with every ad paused), and what they spent today. */
async function confirmRunning(ids: string[], token: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (let n = 0; n < ids.length; n += 25) {
    const j = await graph<Record<string, { ads?: { data?: unknown[] }; insights?: { data?: { spend?: string }[] } }>>(
      '', { ids: ids.slice(n, n + 25).join(','), fields: 'ads.effective_status(["ACTIVE"]).limit(1){id},insights.date_preset(today){spend}' }, token);
    for (const [id, c] of Object.entries(j)) if (c?.ads?.data?.length) out.set(id, Number(c.insights?.data?.[0]?.spend) || 0);
  }
  return out;
}

async function loadClients(): Promise<NoticeClient[]> {
  const rows = await query<{ id: string; name: string; active: boolean; is_rollup: boolean; accounts: string[]; filter: string; gsource: string; customers: string[]; gfilter: string; gtab: string }>(
    `SELECT id, name, active, is_rollup, COALESCE(ad_account_ids, '{}') AS accounts, COALESCE(campaign_filter, '') AS filter, google_data_source AS gsource,
            COALESCE(google_ads_customer_ids, '{}') AS customers, COALESCE(google_campaign_filter, '') AS gfilter, COALESCE(google_sheet_tab, '') AS gtab FROM clients`);
  return rows.map(r => ({
    id: r.id, name: r.name, active: r.active, isRollup: r.is_rollup, accounts: r.accounts.map(a => a.replace(/^act_/, '')), filter: r.filter,
    googleApi: r.gsource === 'api' && r.customers.length > 0, googleCustomers: r.customers.map(c => c.replace(/\D/g, '')), googleFilter: r.gfilter, googleSheetTab: r.gtab,
  }));
}

export async function runNoticeCheck(): Promise<CheckResult> {
  const today = boardToday();
  const problems: string[] = [], unchecked = new Set<NoticeKind>();
  const clients = await loadClients();
  const accounts = Array.from(new Set(clients.filter(c => c.active && !c.isRollup).flatMap(c => c.accounts))).filter(a => !SKIP_ACCOUNTS.has(a));

  const [items, conns, google, recent] = await Promise.all([
    (async (): Promise<MondayItem[] | null> => {
      try {
        const token = await getMondayToken();
        if (!token) throw new Error('the monday.com token isn’t set (Settings → monday.com)');
        return await fetchGroupItems(token, Object.values(MONDAY_GROUP), [COL.build, COL.spend, COL.launch, COL.leads, COL.cpl, COL.offer]);
      } catch (err) {
        problems.push(`monday.com couldn’t be read: ${err instanceof Error ? err.message : 'no answer'}`);
        unchecked.add('no_dashboard').add('launching').add('running_off').add('monday_numbers');
        return null;
      }
    })(),
    query<{ token_enc: string; account_ids: string[] }>(`SELECT token_enc, account_ids FROM agency_bm_connections`),
    query<{ customer_id: string; campaign_id: string; campaign_name: string; spend: string; through: string }>(
      `WITH last AS (SELECT customer_id, MAX(date) AS d FROM google_ads_daily GROUP BY 1)
       SELECT d.customer_id, d.campaign_id, c.campaign_name, SUM(d.cost)::text AS spend, to_char(MAX(l.d), 'YYYY-MM-DD') AS through
         FROM google_ads_daily d JOIN last l USING (customer_id) JOIN google_ads_campaigns c USING (customer_id, campaign_id)
        WHERE d.date > l.d - $1::int AND d.cost > 0 AND c.status = 'ENABLED' GROUP BY 1, 2, 3`, [GOOGLE_DAYS]),
    query<{ campaign_id: string; spend: string }>(
      `SELECT entity_id AS campaign_id, SUM(spend)::text AS spend FROM meta_daily_insights
        WHERE level = 'campaign' AND account_id = ANY($1) AND date >= $2::date AND spend > 0 GROUP BY 1`, [accounts, addDays(today, -META_DAYS)]),
  ]);
  const numbers = items ? checkMondayNumbers(items, today).catch((err): Notice[] => {
    problems.push(`The numbers typed on monday couldn’t be compared: ${err instanceof Error ? err.message : 'no answer'}`);
    unchecked.add('monday_numbers');
    return [];
  }) : [];
  const recentOf = new Map(recent.map(r => [r.campaign_id, Number(r.spend) || 0]));
  const googleRunning: GoogleRunning[] = google.map(g => ({ customerId: g.customer_id, campaignId: g.campaign_id, name: g.campaign_name, spend: Number(g.spend) || 0 }));
  const googleThrough = google.reduce((m, g) => (g.through > m ? g.through : m), '') || addDays(today, -1);

  const tokenOf = (a: string) => { const c = conns.find(x => (x.account_ids || []).includes(a)); return c ? decrypt(c.token_enc) : null; };
  const metaFailed = (a: string, err: unknown) => { problems.push(`Meta ad account ${a} couldn’t be read (${err instanceof Error ? err.message : 'no answer'})`); unchecked.add('meta_missing').add('running_off'); };
  const meta: MetaRunning[] = [];
  await Promise.all(accounts.map(async a => {
    try {
      const token = tokenOf(a);
      if (!token) throw new MetaError('no connection');
      for (const c of await campaignsOn(a, token)) meta.push({ accountId: a, campaignId: c.id, name: c.name, today: null, recent: recentOf.get(c.id) ?? 0 });
    } catch (err) { metaFailed(a, err); }
  }));

  const input = { today, items, clients, google: googleRunning, googleThrough };
  // Only the campaigns a rule points at are asked about again, so a busy account costs one call.
  const suspects = new Set(findNotices({ ...input, meta }).filter(n => n.kind === 'meta_missing' || n.kind === 'running_off').flatMap(n => n.campaignIds));
  const confirmed: MetaRunning[] = [];
  await Promise.all(accounts.map(async a => {
    const mine = meta.filter(m => m.accountId === a && suspects.has(m.campaignId));
    if (!mine.length) return;
    try {
      const on = await confirmRunning(mine.map(m => m.campaignId), tokenOf(a)!);
      for (const m of mine) {
        if (on.has(m.campaignId)) confirmed.push({ ...m, today: on.get(m.campaignId)! });
        else if (m.recent > 0 && restDay(m.name, today)) confirmed.push({ ...m, resting: true });
      }
    } catch (err) { metaFailed(a, err); }
  }));
  return { notices: [...findNotices({ ...input, meta: confirmed }), ...await numbers], unchecked: Array.from(unchecked), problems };
}
