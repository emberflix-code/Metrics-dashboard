// One club's leads read live from GHL: how many today, or the leads of a few days.
// Same rule as the dashboards' GHL Leads card (lib/ghl.ts collectGhlLeads); only the
// reads are narrowed to those days, so it takes seconds. Server only.
import { query } from '@/lib/db';
import { decrypt } from '@/lib/crypto';
import { addDays, BOARD_TZ } from '@/lib/coach/dateRange';
import { collectGhlLeads, dayInTimezone, fetchGhlFormSubmissions, fetchGhlLeads, resolveGhlTimezone } from '@/lib/ghl';
import { loadUntaggedLeadContext } from '@/lib/ghlOurCampaigns';

/** Opening it again within a minute reuses the last read. */
const MAX_AGE_MS = 60_000;

export interface LeadsToday { day: string; timezone: string; count: number }

async function connection(clientId: string) {
  const [c] = await query<{ ghl_token_enc: string; loc: string; ghl_leads_tag: string | null }>(
    `SELECT ghl_token_enc, btrim(ghl_location_id) AS loc, ghl_leads_tag FROM clients WHERE id = $1 AND length(ghl_token_enc) > 0 AND length(btrim(ghl_location_id)) > 0`, [clientId]);
  if (!c) return null;
  const token = decrypt(c.ghl_token_enc), leadsTag = c.ghl_leads_tag || '';
  return { clientId, token, loc: c.loc, leadsTag, timezone: await resolveGhlTimezone(token, c.loc, async () => BOARD_TZ) };
}

async function readLeads({ clientId, token, loc, leadsTag, timezone }: NonNullable<Awaited<ReturnType<typeof connection>>>, since: string, until: string, maxAgeMs?: number) {
  const [contacts, subs] = await Promise.all([
    fetchGhlLeads({ token, locationId: loc, leadsTag, maxAgeMs }),
    fetchGhlFormSubmissions({ token, locationId: loc, startAt: addDays(since, -2), maxAgeMs }),
  ]);
  const untagged = await loadUntaggedLeadContext({ clientId, token, leads: contacts.rows, submissions: subs.rows, leadsTag, since, until });
  const entries = collectGhlLeads({ leads: contacts.rows, submissions: subs.rows, leadsTag, timezone, since, until, ...untagged });
  return { entries, contacts: contacts.rows, submissions: subs.rows, leadsTag, timezone, locationId: loc };
}

/** null = the club has no GHL connection. `googleOnly` = only leads that came from Google Ads. */
export async function loadLeadsToday(clientId: string, googleOnly: boolean): Promise<LeadsToday | null> {
  const c = await connection(clientId);
  if (!c) return null;
  const day = dayInTimezone(new Date().toISOString(), c.timezone);
  const { entries } = await readLeads(c, day, day, MAX_AGE_MS);
  return { day, timezone: c.timezone, count: entries.filter(e => !googleOnly || !!e.contact?.fromGoogle).length };
}

/** The leads of these days with what they were read from; null = no GHL connection. */
export async function readClubLeads(clientId: string, since: string, until: string) {
  const c = await connection(clientId);
  return c && readLeads(c, since, until);
}
