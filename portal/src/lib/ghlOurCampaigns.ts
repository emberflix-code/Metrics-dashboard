// Untagged Ad Form submitters (lib/ghl.ts collectGhlLeads rule 3, user decision
// 2026-12-10): they count only when their GHL attribution campaign is one of the
// client's OWN Meta campaigns. This loads that campaign list (ids + names from
// the cached insights, through the client's campaign_filter) and the untagged
// contacts, for any caller of collectGhlLeads.
import { query } from '@/lib/db';
import { matchesCampaignFilter } from '@/lib/meta';
import { fetchUntaggedAdFormContacts, parseLeadsTags, type GhlFormSubmissionRow, type GhlLeadRow } from '@/lib/ghl';

const CACHE_MS = 30 * 60 * 1000;
const _matcherCache = new Map<string, { expires: number; keys: Set<string> }>();

async function ourCampaignKeys(clientId: string): Promise<Set<string>> {
  const hit = _matcherCache.get(clientId);
  if (hit && hit.expires > Date.now()) return hit.keys;
  const [client] = await query<{ ad_account_ids: string[] | null; campaign_filter: string | null }>(
    `SELECT ad_account_ids, campaign_filter FROM clients WHERE id = $1`, [clientId]);
  const keys = new Set<string>();
  let accounts = (client?.ad_account_ids || []).filter(Boolean);
  if (!accounts.length) {
    // no accounts saved on the client = every agency account, through the campaign filter (as getAdminClientMetaScope)
    const bm = await query<{ account_ids: string[] | null }>(`SELECT account_ids FROM agency_bm_connections`);
    accounts = Array.from(new Set(bm.flatMap(b => b.account_ids || [])));
  }
  if (accounts.length) {
    const rows = await query<{ account_id: string; campaign_id: string; campaign_name: string }>(
      `SELECT DISTINCT account_id, campaign_id, campaign_name FROM meta_daily_insights
       WHERE level = 'campaign' AND account_id = ANY($1)`, [accounts]);
    for (const r of rows) {
      if (!matchesCampaignFilter(r.campaign_name || '', client?.campaign_filter || '', r.account_id)) continue;
      if (r.campaign_id) keys.add(r.campaign_id.trim());
      if (r.campaign_name) keys.add(r.campaign_name.trim().toLowerCase());
    }
  }
  _matcherCache.set(clientId, { expires: Date.now() + CACHE_MS, keys });
  return keys;
}

export async function loadUntaggedLeadContext(opts: {
  clientId: string;
  token: string;
  leads: GhlLeadRow[];
  submissions: GhlFormSubmissionRow[];
  leadsTag: string;
  since: string;
  until: string;
}): Promise<{ untaggedContacts?: GhlLeadRow[]; isOurCampaign?: (campaign: string) => boolean }> {
  if (!parseLeadsTags(opts.leadsTag || '').length) return {};
  const untaggedContacts = await fetchUntaggedAdFormContacts(opts);
  if (!untaggedContacts.length) return {};
  const keys = await ourCampaignKeys(opts.clientId);
  return {
    untaggedContacts,
    isOurCampaign: (c: string) => keys.has(c.trim()) || keys.has(c.trim().toLowerCase()),
  };
}
