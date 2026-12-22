// Context every caller of lib/ghl.ts collectGhlLeads passes in (spread as
// `...untagged`), loaded once per client and range:
//  - rule 3 (user decision 2026-12-10): untagged Ad Form submitters count only
//    when their GHL attribution campaign is one of the client's OWN Meta
//    campaigns — this loads that campaign list (ids + names from the cached
//    insights, through the client's campaign_filter) and the untagged contacts.
//  - rule 4 (user decision 2026-12-22): contacts the club DELETED in GHL still
//    count — loaded from the nightly GHL cache (lib/ghlCache.ts), which keeps a
//    contact's last copy and stamps missing_in_ghl_at when it disappears.
import { query } from '@/lib/db';
import { matchesCampaignFilter } from '@/lib/meta';
import {
  fetchUntaggedAdFormContacts, googleCampaignIdFromUrl, isGoogleAttribution, parseLeadsTags,
  type GhlFormSubmissionRow, type GhlLeadRow,
} from '@/lib/ghl';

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

interface CachedAttribution { campaign?: string; url?: string; gclid?: string; gbraid?: string; wbraid?: string; utmSource?: string }

const digits = (s: string) => s.replace(/\D/g, '').slice(-10);

// Contacts the nightly cache saw that GHL no longer has, and that could be a
// lead in [since, until]: created in range, or with an Ad Form submission in
// range (±1 day for timezone edges, as fetchUntaggedAdFormContacts). Tags are
// the last ones the cache saw. A deleted contact whose email or phone matches a
// live lead is skipped: that's a merged duplicate, and the live one counts.
async function loadDeletedLeadContacts(clientId: string, leads: GhlLeadRow[], submissions: GhlFormSubmissionRow[], since: string, until: string): Promise<GhlLeadRow[]> {
  const [client] = await query<{ ghl_location_id: string }>(`SELECT ghl_location_id FROM clients WHERE id = $1`, [clientId]);
  const locationId = client?.ghl_location_id?.trim();
  if (!locationId) return [];
  const lo = new Date(Date.parse(`${since}T00:00:00Z`) - 86_400_000).toISOString();
  const hi = new Date(Date.parse(`${until}T23:59:59Z`) + 86_400_000).toISOString();
  const live = new Set(leads.map(r => r.contactId));
  const submitters = Array.from(new Set(submissions
    .filter(s => s.isAdForm && s.contactId && !live.has(s.contactId) && s.date >= lo && s.date <= hi)
    .map(s => s.contactId)));
  const rows = await query<{
    contact_id: string; first_name: string; last_name: string; email: string; phone: string; tags: string[];
    date_added: Date | null; attribution: CachedAttribution | null; last_attribution: CachedAttribution | null;
  }>(
    `SELECT contact_id, first_name, last_name, email, phone, tags, date_added, attribution, last_attribution
     FROM ghl_contacts
     WHERE location_id = $1 AND missing_in_ghl_at IS NOT NULL
       AND ((date_added >= $2 AND date_added <= $3) OR contact_id = ANY($4))`,
    [locationId, lo, hi, submitters]);
  const liveEmails = new Set(leads.map(r => r.email.toLowerCase()).filter(Boolean));
  const livePhones = new Set(leads.map(r => digits(r.phone)).filter(p => p.length >= 7));
  return rows
    .filter(r => !live.has(r.contact_id))
    .filter(r => !(r.email && liveEmails.has(r.email.toLowerCase())) && !(digits(r.phone || '').length >= 7 && livePhones.has(digits(r.phone))))
    .map(r => {
      const campaignId = (r.attribution?.campaign || '').trim();
      return {
        campaignId,
        date: r.date_added ? r.date_added.toISOString() : '',
        contactId: r.contact_id,
        name: [r.first_name, r.last_name].filter(Boolean).join(' ').trim(),
        email: r.email || '', phone: r.phone || '',
        tags: r.tags || [],
        hasAttribution: campaignId.length > 0,
        fromGoogle: isGoogleAttribution(r.attribution) || isGoogleAttribution(r.last_attribution),
        googleCampaignId: googleCampaignIdFromUrl(r.attribution?.url) || googleCampaignIdFromUrl(r.last_attribution?.url),
        deleted: true,
      };
    })
    .filter(r => r.date || submitters.includes(r.contactId));
}

export async function loadUntaggedLeadContext(opts: {
  clientId: string;
  token: string;
  leads: GhlLeadRow[];
  submissions: GhlFormSubmissionRow[];
  leadsTag: string;
  since: string;
  until: string;
}): Promise<{ untaggedContacts?: GhlLeadRow[]; isOurCampaign?: (campaign: string) => boolean; deletedContacts?: GhlLeadRow[] }> {
  // Best effort: without the cache the count is what it was before rule 4.
  const deletedContacts = await loadDeletedLeadContacts(opts.clientId, opts.leads, opts.submissions, opts.since, opts.until).catch(err => {
    console.error('[ghl] deleted-contacts lookup failed', err instanceof Error ? err.message : err);
    return [] as GhlLeadRow[];
  });
  if (!parseLeadsTags(opts.leadsTag || '').length) return deletedContacts.length ? { deletedContacts } : {};
  const untaggedContacts = await fetchUntaggedAdFormContacts({ ...opts, leads: [...opts.leads, ...deletedContacts] });
  if (!untaggedContacts.length) return deletedContacts.length ? { deletedContacts } : {};
  const keys = await ourCampaignKeys(opts.clientId);
  return {
    untaggedContacts,
    isOurCampaign: (c: string) => keys.has(c.trim()) || keys.has(c.trim().toLowerCase()),
    ...(deletedContacts.length ? { deletedContacts } : {}),
  };
}
