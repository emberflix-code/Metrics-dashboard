// Today's leads of one club, read live from GHL. Same rule as the dashboards'
// GHL Leads card (lib/ghl.ts collectGhlLeads); only the reads are narrowed to
// the last days, so it takes seconds. Server only.
import { query } from '@/lib/db';
import { decrypt } from '@/lib/crypto';
import { addDays, BOARD_TZ } from '@/lib/coach/dateRange';
import { BOOKING_TAG, collectGhlLeads, dayInTimezone, fetchGhlFormSubmissions, fetchGhlLeads, resolveGhlTimezone } from '@/lib/ghl';
import { loadUntaggedLeadContext } from '@/lib/ghlOurCampaigns';

/** Opening it again within a minute reuses the last read. */
const MAX_AGE_MS = 60_000;

export interface LeadsToday { day: string; timezone: string; leads: { name: string; booked: boolean; google: boolean }[] }

/** null = the club has no GHL connection. `googleOnly` = only leads that came from Google Ads. */
export async function loadLeadsToday(clientId: string, googleOnly: boolean): Promise<LeadsToday | null> {
  const [c] = await query<{ ghl_token_enc: string; loc: string; ghl_leads_tag: string | null }>(
    `SELECT ghl_token_enc, btrim(ghl_location_id) AS loc, ghl_leads_tag FROM clients WHERE id = $1 AND length(ghl_token_enc) > 0 AND length(btrim(ghl_location_id)) > 0`, [clientId]);
  if (!c) return null;
  const token = decrypt(c.ghl_token_enc), leadsTag = c.ghl_leads_tag || '';
  const timezone = await resolveGhlTimezone(token, c.loc, async () => BOARD_TZ);
  const day = dayInTimezone(new Date().toISOString(), timezone);
  const [contacts, subs] = await Promise.all([
    fetchGhlLeads({ token, locationId: c.loc, leadsTag, maxAgeMs: MAX_AGE_MS }),
    fetchGhlFormSubmissions({ token, locationId: c.loc, startAt: addDays(day, -2), maxAgeMs: MAX_AGE_MS }),
  ]);
  const untagged = await loadUntaggedLeadContext({ clientId, token, leads: contacts.rows, submissions: subs.rows, leadsTag, since: day, until: day });
  const leads = collectGhlLeads({ leads: contacts.rows, submissions: subs.rows, leadsTag, timezone, since: day, until: day, ...untagged })
    .filter(e => !googleOnly || !!e.contact?.fromGoogle)
    .map(e => ({ name: e.name || 'No name', booked: (e.contact?.tags || []).some(t => t.toLowerCase() === BOOKING_TAG.toLowerCase()), google: !!e.contact?.fromGoogle }));
  return { day, timezone, leads };
}
