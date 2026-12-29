// Context every caller of lib/ghl.ts collectGhlLeads passes in (spread as
// `...untagged`), loaded once per client and range:
//  - rule 3 (user decision 2026-12-10): untagged Ad Form submitters count only
//    when their GHL attribution campaign is one of the client's OWN Meta
//    campaigns — this loads that campaign list (ids + names from the cached
//    insights, through the client's campaign_filter) and the untagged contacts.
//  - rule 4 (user decision 2026-12-22): contacts the club DELETED in GHL still
//    count — loaded from the nightly GHL cache (lib/ghlCache.ts), which keeps a
//    contact's last copy and stamps missing_in_ghl_at when it disappears.
//  - rule 5 (user decision 2026-12-29): a lead naming a campaign that isn't one of
//    the client's own is not ours — same campaign list, plus the last day it covers.
import { query } from '@/lib/db';
import { matchesCampaignFilter } from '@/lib/meta';
import {
  fetchUntaggedAdFormContacts, googleCampaignIdFromUrl, isGoogleAttribution, parseLeadsTags, touchCampaigns,
  type collectGhlLeads, type GhlFormSubmissionRow, type GhlLeadRow,
} from '@/lib/ghl';

const CACHE_MS = 30 * 60 * 1000;
interface OurCampaigns { keys: Set<string>; through: string } // through: last day every ad account is synced, '' if unknown
const _matcherCache = new Map<string, { expires: number; value: OurCampaigns }>();

async function ourCampaigns(clientId: string): Promise<OurCampaigns> {
  const hit = _matcherCache.get(clientId);
  if (hit && hit.expires > Date.now()) return hit.value;
  const [client] = await query<{ ad_account_ids: string[] | null; campaign_filter: string | null }>(
    `SELECT ad_account_ids, campaign_filter FROM clients WHERE id = $1`, [clientId]);
  const keys = new Set<string>();
  let through = '';
  let accounts = (client?.ad_account_ids || []).filter(Boolean);
  if (!accounts.length) {
    // no accounts saved on the client = every agency account, through the campaign filter (as getAdminClientMetaScope)
    const bm = await query<{ account_ids: string[] | null }>(`SELECT account_ids FROM agency_bm_connections`);
    accounts = Array.from(new Set(bm.flatMap(b => b.account_ids || [])));
  }
  if (accounts.length) {
    const [rows, sync] = await Promise.all([
      query<{ account_id: string; campaign_id: string; campaign_name: string }>(
        `SELECT DISTINCT account_id, campaign_id, campaign_name FROM meta_daily_insights
         WHERE level = 'campaign' AND account_id = ANY($1)
         UNION SELECT account_id, entity_id, name FROM meta_entities WHERE level = 'campaign' AND account_id = ANY($1)`, [accounts]),
      query<{ account_id: string; last_success_until: string | null }>(
        `SELECT account_id, last_success_until FROM agency_meta_sync_state WHERE account_id = ANY($1)`, [accounts]),
    ]);
    // every account must be synced for "not in the list" to mean "not ours"
    if (accounts.every(a => sync.some(s => s.account_id === a && s.last_success_until))) {
      through = sync.map(s => String(s.last_success_until).slice(0, 10)).sort()[0];
    }
    for (const r of rows) {
      if (!matchesCampaignFilter(r.campaign_name || '', client?.campaign_filter || '', r.account_id)) continue;
      if (r.campaign_id) keys.add(r.campaign_id.trim());
      if (r.campaign_name) keys.add(r.campaign_name.trim().toLowerCase());
    }
  }
  const value = { keys, through: keys.size ? through : '' };
  _matcherCache.set(clientId, { expires: Date.now() + CACHE_MS, value });
  return value;
}

interface CachedAttribution { campaign?: string; campaignId?: string; url?: string; gclid?: string; gbraid?: string; wbraid?: string; utmSource?: string }

const digits = (s: string) => s.replace(/\D/g, '').slice(-10);

// Contacts the nightly cache saw that GHL no longer has, and that could be a
// lead in [since, until]: created in range, or with an Ad Form submission in
// range (±1 day for timezone edges, as fetchUntaggedAdFormContacts). Tags are
// the last ones the cache saw. A deleted contact whose email or phone matches a
// live lead is skipped: that's a merged duplicate, and the live one counts.
async function loadDeletedLeadContacts(clientId: string, leads: GhlLeadRow[], submissions: GhlFormSubmissionRow[], since: string, until: string): Promise<{ deletedContacts: GhlLeadRow[]; mergedContactIds: string[] }> {
  const [client] = await query<{ ghl_location_id: string }>(`SELECT ghl_location_id FROM clients WHERE id = $1`, [clientId]);
  const locationId = client?.ghl_location_id?.trim();
  if (!locationId) return { deletedContacts: [], mergedContactIds: [] };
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
  const gone = rows.filter(r => !live.has(r.contact_id));
  const isMerged = (r: typeof rows[number]) => (!!r.email && liveEmails.has(r.email.toLowerCase())) || (digits(r.phone || '').length >= 7 && livePhones.has(digits(r.phone)));
  // Also reported, or the untagged lookup below finds it "deleted" and counts it
  // through its submission (Alloy Murphy Dec 19/21 2026: one person counted twice).
  const mergedContactIds = gone.filter(isMerged).map(r => r.contact_id);
  const deletedContacts = gone.filter(r => !isMerged(r))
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
        attributionCampaigns: touchCampaigns(r.attribution, r.last_attribution),
        fromGoogle: isGoogleAttribution(r.attribution) || isGoogleAttribution(r.last_attribution),
        googleCampaignId: googleCampaignIdFromUrl(r.attribution?.url) || googleCampaignIdFromUrl(r.last_attribution?.url),
        deleted: true,
      };
    })
    .filter(r => r.date || submitters.includes(r.contactId));
  return { deletedContacts, mergedContactIds };
}

export async function loadUntaggedLeadContext(opts: {
  clientId: string;
  token: string;
  leads: GhlLeadRow[];
  submissions: GhlFormSubmissionRow[];
  leadsTag: string;
  since: string;
  until: string;
}): Promise<Partial<Pick<Parameters<typeof collectGhlLeads>[0], 'untaggedContacts' | 'isOurCampaign' | 'ourCampaignsThrough' | 'deletedContacts' | 'mergedContactIds'>>> {
  // Best effort: without the cache the count is what it was before rule 4.
  const deleted = await loadDeletedLeadContacts(opts.clientId, opts.leads, opts.submissions, opts.since, opts.until).catch(err => {
    console.error('[ghl] deleted-contacts lookup failed', err instanceof Error ? err.message : err);
    return { deletedContacts: [] as GhlLeadRow[], mergedContactIds: [] as string[] };
  });
  if (!parseLeadsTags(opts.leadsTag || '').length) return deleted;
  const merged = new Set(deleted.mergedContactIds);
  const [untaggedContacts, ours] = await Promise.all([
    fetchUntaggedAdFormContacts({ ...opts, submissions: opts.submissions.filter(s => !merged.has(s.contactId)), leads: [...opts.leads, ...deleted.deletedContacts] }),
    ourCampaigns(opts.clientId),
  ]);
  return {
    ...deleted,
    untaggedContacts,
    isOurCampaign: (c: string) => ours.keys.has(c.trim()) || ours.keys.has(c.trim().toLowerCase()),
    ourCampaignsThrough: ours.through || undefined,
  };
}
