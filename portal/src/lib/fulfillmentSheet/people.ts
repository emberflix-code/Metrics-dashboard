// The people behind a number on the fulfillment sheet, with what shows that they
// came from our ads (user, 2027-01-02). Server only, read-only.
//   Bookings / SPS: the same appointments the two numbers count (bookings.ts),
//     from the nightly GHL copy.
//   Leads: GHL read live with the dashboards' rule (lib/ghl.ts collectGhlLeads).
//     monday's count is typed by hand, so the page shows it next to this one.
//   Clubs with no GHL have no names anywhere: their leads are listed per campaign.
import { query } from '@/lib/db';
import { decrypt } from '@/lib/crypto';
import { addDays, BOARD_TZ } from '@/lib/coach/dateRange';
import type { CoachClient } from '@/lib/coach/scope';
import { loadLeadFlags } from '@/lib/bookingCalendarDetect';
import { getAdminClientMetaScope, matchesCampaignFilter } from '@/lib/meta';
import { normalizeCustomerId } from '@/lib/googleAds';
import { countsAutomationLeads, dayInTimezone, getGhlLocationTimezone, isAdClick, isAutomationMade, isGoogleAttribution, isQualifyingLead, touchCampaigns } from '@/lib/ghl';
import { ourCampaigns } from '@/lib/ghlOurCampaigns';
import { fetchSheetRows } from '@/lib/sheets';
import { clubCalendars } from './bookings';
import { readClubLeads } from './leadsToday';
import { proofOf, type Proof } from './proof';
import { countedPeople, type DayRange } from './rules';

export interface Person {
  name: string; email: string; phone: string;
  ours: boolean; proof: Proof;
  /** Lead: the day they came in, YYYY-MM-DD. */
  day?: string;
  appointments?: { when: string; booked: string; status: string; calendar: string }[];
  ghlUrl: string;
}
export interface CampaignLeads { name: string; spend: number; leads: number }
export interface PeopleList {
  people: Person[];
  /** When the club has no GHL: the ad platform's own leads per campaign. */
  campaigns: CampaignLeads[] | null;
  platform: 'Facebook' | 'Google Ads';
  /** The club's leads sheet, where its dashboard counts from that. */
  sheetLeads: number | null;
  /** When the nightly GHL copy was made; null = read live. */
  copiedAt: string | null;
  /** Contacts left out because they only block off time. */
  blocked: number;
}

interface Touch { campaign?: string; campaignId?: string; url?: string; fbclid?: string; fbc?: string; adId?: string; gclid?: string; gbraid?: string; wbraid?: string; utmSource?: string; sessionSource?: string }
const contactUrl = (loc: string, id: string) => `https://app.gohighlevel.com/v2/location/${encodeURIComponent(loc)}/contacts/detail/${encodeURIComponent(id)}`;
const fullName = (...parts: (string | null | undefined)[]) => parts.map(p => (p || '').trim()).filter(Boolean).join(' ');

/** "Mon, Dec 28, 2:30 PM" on the club's own clock. */
function clock(d: Date | null, tz: string): string {
  if (!d) return '';
  const o: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
  try { return new Date(d).toLocaleString('en-US', { ...o, timeZone: tz }); } catch { return new Date(d).toLocaleString('en-US', { ...o, timeZone: BOARD_TZ }); }
}

async function campaignTools(clientId: string) {
  const { keys, names } = await ourCampaigns(clientId);
  return {
    isOurs: (c: string) => keys.has(c.trim()) || keys.has(c.trim().toLowerCase()),
    nameOf: (c: string) => names.get(c.trim()) || c.trim(),
  };
}

async function googleCampaignNames(ids: string[]): Promise<Map<string, string>> {
  const want = Array.from(new Set(ids.filter(Boolean)));
  if (!want.length) return new Map();
  const rows = await query<{ id: string; name: string }>(`SELECT campaign_id AS id, campaign_name AS name FROM google_ads_campaigns WHERE campaign_id = ANY($1)`, [want]);
  return new Map(rows.map(r => [r.id, r.name]));
}

/** Everyone counted in a Bookings / Calls / SPS cell. null = no GHL, or no such calendar. */
export async function loadBookedPeople(client: CoachClient, field: 'bookings' | 'sps', by: 'made' | 'week', days: DayRange): Promise<PeopleList | null> {
  const [cfg] = await query<{ ghl_token_enc: string; loc: string; tag: string; booking_calendar_ids: string[] | null }>(
    `SELECT ghl_token_enc, btrim(ghl_location_id) AS loc, COALESCE(ghl_leads_tag, '') AS tag, booking_calendar_ids FROM clients WHERE id = $1`, [client.id]);
  if (!client.hasGhlToken || !cfg?.loc) return null;
  const [cals, [state]] = await Promise.all([
    query<{ calendar_id: string; name: string }>(`SELECT calendar_id, name FROM ghl_calendars WHERE location_id = $1 AND missing_in_ghl_at IS NULL`, [cfg.loc]),
    query<{ at: Date | null }>(`SELECT appointments_synced_at AS at FROM ghl_cache_state WHERE location_id = $1`, [cfg.loc]),
  ]);
  const list = clubCalendars(cals, cfg.booking_calendar_ids)[field];
  if (!list.length || !state?.at) return null;

  let token = '';
  try { token = decrypt(cfg.ghl_token_enc); } catch { /* the copy still works, on US Eastern days */ }
  const tz = (token && await getGhlLocationTimezone(token, cfg.loc)) || BOARD_TZ;
  const column = by === 'made' ? 'date_added' : 'start_time';
  const near = await query<{ calendar_id: string; contact_id: string; title: string; status: string; start_time: Date | null; date_added: Date | null }>(
    `SELECT calendar_id, contact_id, title, status, start_time, date_added FROM ghl_appointments
      WHERE location_id = $1 AND calendar_id = ANY($2) AND NOT deleted AND missing_in_ghl_at IS NULL AND contact_id <> ''
        AND ${column} >= $3::date AND ${column} < $4::date ORDER BY start_time`, [cfg.loc, list.map(k => k.calendar_id), addDays(days.since, -1), addDays(days.until, 2)]);
  const appts = near.filter(a => { const d = a[column]; const day = d ? dayInTimezone(new Date(d).toISOString(), tz) : ''; return day >= days.since && day <= days.until; });
  const everyone = new Set(appts.map(a => a.contact_id)), ids = countedPeople(appts.map(a => a.contact_id));

  const [flags, contacts, forms, adForms, { isOurs, nameOf }] = await Promise.all([
    loadLeadFlags(cfg.loc, ids, cfg.tag),
    query<{ contact_id: string; first_name: string; last_name: string; email: string; phone: string; source: string; gone: boolean; attribution: Touch | null; last_attribution: Touch | null }>(
      `SELECT contact_id, first_name, last_name, email, phone, source, (missing_in_ghl_at IS NOT NULL) AS gone, attribution, last_attribution FROM ghl_contacts WHERE location_id = $1 AND contact_id = ANY($2)`, [cfg.loc, ids]),
    query<{ contact_id: string; form_id: string; campaign: string | null }>(
      `SELECT contact_id, form_id, event_data->'url_params'->>'utm_campaign' AS campaign FROM ghl_form_submissions WHERE location_id = $1 AND contact_id = ANY($2)`, [cfg.loc, ids]),
    query<{ form_id: string; campaign: string | null }>(
      `SELECT DISTINCT form_id, event_data->'url_params'->>'utm_campaign' AS campaign FROM ghl_form_submissions WHERE location_id = $1`, [cfg.loc]),
    campaignTools(client.id),
  ]);
  // An ad form = a Facebook lead form, or one our ads' leads have come through (as in lib/paidBooking.ts).
  const isAdForm = new Set(adForms.filter(f => f.form_id.startsWith('fb-') || (f.campaign && isOurs(f.campaign))).map(f => f.form_id));
  const byId = new Map(contacts.map(c => [c.contact_id, c])), calName = new Map(list.map(k => [k.calendar_id, k.name]));
  const automation = countsAutomationLeads(cfg.tag);
  const people = ids.map((id): Person => {
    const c = byId.get(id), sent = forms.filter(f => f.contact_id === id), mine = appts.filter(a => a.contact_id === id), ours = !!flags.get(id)?.lead;
    return {
      name: fullName(c?.first_name, c?.last_name) || mine[0]?.title || 'No name in GHL', email: c?.email || '', phone: c?.phone || '', ours,
      proof: proofOf({
        ours, campaigns: [...touchCampaigns(c?.attribution, c?.last_attribution), ...sent.map(f => f.campaign || '')], isOurs, nameOf,
        google: isGoogleAttribution(c?.attribution as Parameters<typeof isGoogleAttribution>[0]) || isGoogleAttribution(c?.last_attribution as Parameters<typeof isGoogleAttribution>[0]),
        adForm: sent.some(f => isAdForm.has(f.form_id)), adClick: isAdClick(c?.attribution) || isAdClick(c?.last_attribution),
        automation: automation && isAutomationMade(c?.attribution), source: c?.source,
      }),
      appointments: mine.map(a => ({ when: clock(a.start_time, tz), booked: clock(a.date_added, tz), status: a.status, calendar: calName.get(a.calendar_id) || '' })),
      ghlUrl: c?.gone ? '' : contactUrl(cfg.loc, id),
    };
  });
  return { people, campaigns: null, platform: 'Facebook', sheetLeads: null, copiedAt: new Date(state.at).toISOString(), blocked: everyone.size - ids.length };
}

/** A club's leads on these days. `google` = the club's Google Ads row. */
export async function loadLeadPeople(client: CoachClient, days: DayRange, google: boolean): Promise<PeopleList> {
  const platform = google ? 'Google Ads' as const : 'Facebook' as const;
  const read = client.hasGhlToken ? await readClubLeads(client.id, days.since, days.until) : null;
  if (!read) return { people: [], ...(await adLeads(client, days, google)), platform, copiedAt: null, blocked: 0 };

  // A club with its own Google Ads row: its Google leads are on that row, not on this one.
  const split = client.googleDataSource === 'api' && client.googleCustomerIds.length > 0;
  const onRow = (fromGoogle: boolean) => (google ? fromGoogle : !split || !fromGoogle);
  const { entries, contacts, submissions, leadsTag, timezone, locationId } = read;
  const [{ isOurs, nameOf }, googleNames] = await Promise.all([campaignTools(client.id), googleCampaignNames(entries.map(e => e.googleCampaignId))]);
  const sentBy = (id: string) => submissions.filter(s => s.contactId === id);
  const automation = countsAutomationLeads(leadsTag);
  const facts = (id: string, c: (typeof contacts)[number] | undefined, ours: boolean, googleCampaign = '') => ({
    ours, campaigns: [...sentBy(id).map(s => s.campaignId), ...(c?.attributionCampaigns || []), c?.campaignId || ''], isOurs, nameOf,
    google: !!c?.fromGoogle || !!googleCampaign, googleCampaign: googleNames.get(googleCampaign) || '',
    adForm: sentBy(id).some(s => s.isAdForm), adClick: !!c?.adClick, automation: automation && !!c?.automationMade,
  });
  const counted = entries.filter(e => onRow(!!e.contact?.fromGoogle));
  const people = counted.map((e): Person => ({
    name: e.name || 'No name in GHL', email: e.email, phone: e.contact?.phone || '', ours: true, day: e.day,
    proof: proofOf(facts(e.contactId, e.contact, true, e.googleCampaignId)), ghlUrl: e.contact?.deleted ? '' : contactUrl(locationId, e.contactId),
  }));
  // Tagged as an ad lead on these days, but the rules don't count them: shown so a higher typed count can be explained.
  const known = new Set(entries.map(e => e.contactId)), names = new Set(entries.map(e => e.name.trim().toLowerCase()).filter(Boolean));
  for (const c of contacts) {
    if (known.has(c.contactId) || !onRow(!!c.fromGoogle) || !isQualifyingLead(c, leadsTag)) continue;
    const day = dayInTimezone(c.date, timezone);
    if (day < days.since || day > days.until) continue;
    const proof = proofOf(facts(c.contactId, c, false));
    if (names.has(c.name.trim().toLowerCase())) proof.detail = 'same person as a lead already in the list';
    else if (!proof.detail) proof.detail = 'has the ad lead tag, but no campaign, ad form or ad click';
    people.push({ name: c.name || 'No name in GHL', email: c.email, phone: c.phone, ours: false, day, proof, ghlUrl: contactUrl(locationId, c.contactId) });
  }
  // Connected, but its leads never reach GHL (they come from a sheet or Facebook): show the campaigns instead.
  if (!people.length && !google && client.leadsSource !== 'ghl') return { people, ...(await adLeads(client, days, google)), platform, copiedAt: null, blocked: 0 };
  people.sort((a, b) => (b.day || '').localeCompare(a.day || '') || a.name.localeCompare(b.name));
  return { people, campaigns: null, platform, sheetLeads: null, copiedAt: null, blocked: 0 };
}

/** No GHL: the ad platform's leads per campaign, and the leads sheet's count when the club uses one. */
async function adLeads(client: CoachClient, days: DayRange, google: boolean): Promise<Pick<PeopleList, 'campaigns' | 'sheetLeads'>> {
  type Row = { account: string; name: string; spend: string; leads: string };
  let rows: Row[] = [], filter = '';
  if (google) {
    filter = client.googleCampaignFilter;
    rows = client.googleCustomerIds.length ? await query<Row>(
      `SELECT d.customer_id AS account, c.campaign_name AS name, SUM(d.cost)::text AS spend, SUM(d.leads)::text AS leads FROM google_ads_daily d JOIN google_ads_campaigns c USING (customer_id, campaign_id)
        WHERE d.customer_id = ANY($1) AND d.date BETWEEN $2 AND $3 GROUP BY 1, 2`, [client.googleCustomerIds.map(normalizeCustomerId), days.since, days.until]) : [];
  } else {
    const scope = await getAdminClientMetaScope({ ad_account_ids: client.adAccountIds, campaign_filter: client.campaignFilter, google_data_source: client.googleDataSource });
    filter = scope.campaignFilter;
    rows = scope.accountIds.length ? await query<Row>(
      `SELECT account_id AS account, campaign_name AS name, SUM(spend)::text AS spend, SUM(results)::text AS leads FROM meta_daily_insights
        WHERE account_id = ANY($1) AND level = 'campaign' AND date BETWEEN $2 AND $3 GROUP BY 1, 2`, [scope.accountIds, days.since, days.until]) : [];
  }
  const campaigns = rows.filter(r => matchesCampaignFilter(r.name || '', filter, r.account)).map(r => ({ name: r.name, spend: Number(r.spend) || 0, leads: Number(r.leads) || 0 }))
    .filter(r => r.spend > 0 || r.leads > 0).sort((a, b) => b.leads - a.leads || b.spend - a.spend);
  let sheetLeads: number | null = null;
  if (!google && client.leadsSource === 'sheet') {
    const [c] = await query<{ sheet_id: string; sheet_tab: string }>(`SELECT COALESCE(sheet_id, '') AS sheet_id, COALESCE(sheet_tab, '') AS sheet_tab FROM clients WHERE id = $1`, [client.id]);
    if (c?.sheet_id && c.sheet_tab) {
      const sheet = await fetchSheetRows(c.sheet_id.trim(), c.sheet_tab).catch(() => null);
      if (sheet && !sheet.failedTabs.length) sheetLeads = sheet.rows.filter(r => r.day >= days.since && r.day <= days.until).reduce((s, r) => s + (r.leads || 0), 0);
    }
  }
  return { campaigns, sheetLeads };
}
