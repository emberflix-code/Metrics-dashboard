// Whose booking is PAID (came from our ads) — the one rule behind the paid
// bookings / SPS numbers on every page (dashboard cards, weekly scorecard,
// Fulfillment sheet, coach board, Agency Overview, booking calendars).
// Agreed with Bradley, 2026-12-29/30:
//   - they came from one of the club's own campaigns (first touch, last touch or a
//     form): paid, even without the Leads Tag or a form ("if they are coming from
//     the campaign lets still count them");
//   - they have the Leads Tag, but the campaigns on record aren't in our ad
//     accounts: not paid;
//   - they have the Leads Tag, but no campaign, no ad form and no ad click: not paid;
//   - the Leads Tag with an ad form, an ad click or Google Ads behind it: paid (many
//     Facebook clicks lose their campaign details on the way);
//   - clubs with "+automation" in the Leads Tag (custom ad page that posts to a GHL
//     webhook): the tag on a contact GHL's automation created is paid too (2027-01-02).
// Organic, website and QR people are never paid. Reads only our nightly GHL copy.
import { query } from './db';
import { countsAutomationLeads, isGoogleAttribution, isAdClick, isAutomationMade, parseExcludedContactIds, parseExcludedLeadsTags, parseLeadsTags, touchCampaigns } from './ghl';
import { ourCampaigns } from './ghlOurCampaigns';

type Touch = Parameters<typeof isAdClick>[0];
export interface PaidFacts {
  tagged: boolean;
  first: Touch; last: Touch;
  forms: { ad: boolean; campaign: string }[];
  /** Contact is newer than our copy of the club's form submissions, so "no form" is known. */
  formsKnown: boolean;
  /** A GHL automation created the contact, at a club that counts those ("+automation"). */
  automationLead?: boolean;
}

export function isPaidLead(f: PaidFacts, isOurs: (campaign: string) => boolean): boolean {
  const camps = [...touchCampaigns(f.first, f.last), ...f.forms.map(x => x.campaign)].filter(Boolean);
  if (camps.some(isOurs)) return true;
  if (!f.tagged) return false;
  if (isGoogleAttribution(f.first) || isGoogleAttribution(f.last)) return true;
  // A later ad visit whose campaign details got lost, after another agency's campaign
  const lostDetails = f.forms.some(x => x.ad && !x.campaign) || (isAdClick(f.last) && !touchCampaigns(f.last).length);
  // Contact older than our copy of the forms: the tag stands unless the latest visit
  // or a form we do have names someone else's campaign.
  if (camps.length) return lostDetails || (!f.formsKnown && !touchCampaigns(f.last).length && !f.forms.some(x => x.campaign));
  return lostDetails || isAdClick(f.first) || !f.formsKnown || !!f.automationLead;
}

/**
 * Paid or not per contact, from the nightly copy. `contactIds` = just these;
 * `withTag` = everyone carrying that tag. A contact not in the map is unknown to
 * the copy. Clubs with no Leads Tag, or no synced Meta campaigns to compare with,
 * return null: callers keep their tag rule.
 */
export async function loadPaidFlags(locationId: string, leadsTag: string, who: { contactIds: string[] } | { withTag: string }): Promise<Map<string, boolean> | null> {
  const loc = locationId.trim();
  const include = parseLeadsTags(leadsTag);
  if (!loc || !include.length) return null;
  const [client] = await query<{ id: string }>(
    `SELECT id FROM clients WHERE btrim(ghl_location_id) = $1 ORDER BY active DESC, is_rollup, name LIMIT 1`, [loc]);
  if (!client) return null;
  const { keys, through } = await ourCampaigns(client.id);
  if (!through) return null;
  const isOurs = (c: string) => keys.has(c.trim()) || keys.has(c.trim().toLowerCase());

  const TOUCH = (col: string) => `jsonb_build_object('campaign', ${col}->>'campaign', 'campaignId', ${col}->>'campaignId', 'fbc', ${col}->>'fbc', 'fbclid', ${col}->>'fbclid',
      'adId', ${col}->>'adId', 'gclid', ${col}->>'gclid', 'gbraid', ${col}->>'gbraid', 'wbraid', ${col}->>'wbraid', 'utmSource', ${col}->>'utmSource',
      'sessionSource', ${col}->>'sessionSource', 'url', ${col}->>'url')`;
  const [people, formCampaigns] = await Promise.all([
    query<{ contact_id: string; tags: string[] | null; email: string; date_added: Date | null; attribution: Touch; last_attribution: Touch }>(
      `SELECT contact_id, tags, lower(email) AS email, date_added, ${TOUCH('attribution')} AS attribution, ${TOUCH('last_attribution')} AS last_attribution FROM ghl_contacts
        WHERE location_id = $1 AND ${'contactIds' in who ? 'contact_id = ANY($2)' : 'EXISTS (SELECT 1 FROM unnest(tags) t WHERE lower(t) = lower($2))'}`,
      [loc, 'contactIds' in who ? who.contactIds : who.withTag]),
    query<{ form_id: string; campaign: string | null; first_at: Date | null }>(
      `SELECT form_id, event_data->'url_params'->>'utm_campaign' AS campaign, MIN(created_at) AS first_at
         FROM ghl_form_submissions WHERE location_id = $1 GROUP BY 1, 2`, [loc]),
  ]);
  if (!people.length) return new Map();
  // A form sent by a contact since deleted belongs to the live contact with the same email.
  const subs = await query<{ contact_id: string; email: string; gone: boolean; form_id: string; campaign: string | null }>(
    `SELECT f.contact_id, lower(COALESCE(c.email, '')) AS email, (c.missing_in_ghl_at IS NOT NULL) AS gone, f.form_id,
            f.event_data->'url_params'->>'utm_campaign' AS campaign
       FROM ghl_form_submissions f LEFT JOIN ghl_contacts c ON c.location_id = f.location_id AND c.contact_id = f.contact_id
      WHERE f.location_id = $1 AND (f.contact_id = ANY($2) OR (c.missing_in_ghl_at IS NOT NULL AND lower(c.email) = ANY($3)))`,
    [loc, people.map(p => p.contact_id), people.map(p => p.email).filter(Boolean)]);
  // Our copy has no form names. An ad form = a Meta lead form, or one that has received our ads' leads.
  const adForms = new Set(formCampaigns.filter(s => s.form_id.startsWith('fb-') || (s.campaign && isOurs(s.campaign))).map(s => s.form_id));
  const formsFrom = formCampaigns.reduce((m, s) => Math.min(m, s.first_at ? +new Date(s.first_at) : m), Infinity);
  const byContact = new Map<string, PaidFacts['forms']>(), byGoneEmail = new Map<string, PaidFacts['forms']>();
  const push = (m: typeof byContact, k: string, s: typeof subs[number]) => { if (k) m.set(k, [...(m.get(k) || []), { ad: adForms.has(s.form_id), campaign: (s.campaign || '').trim() }]); };
  for (const s of subs) { push(byContact, s.contact_id, s); if (s.gone) push(byGoneEmail, s.email, s); }

  const exclude = parseExcludedLeadsTags(leadsTag), excludedIds = parseExcludedContactIds(leadsTag);
  const countAutomation = countsAutomationLeads(leadsTag);
  return new Map(people.map(p => {
    const tags = (p.tags || []).map(t => t.toLowerCase().trim());
    const excluded = excludedIds.has(p.contact_id) || tags.some(t => exclude.includes(t));
    return [p.contact_id, !excluded && isPaidLead({
      tagged: tags.some(t => include.some(b => t === b || t.startsWith(`${b} `))),
      first: p.attribution, last: p.last_attribution,
      forms: [...(byContact.get(p.contact_id) || []), ...(byGoneEmail.get(p.email) || [])],
      formsKnown: !!p.date_added && +new Date(p.date_added) > formsFrom,
      automationLead: countAutomation && isAutomationMade(p.attribution),
    }, isOurs)] as const;
  }));
}
