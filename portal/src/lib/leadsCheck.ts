// Admin "Leads check" page (/admin/leads-check): GHL leads vs leads-sheet leads
// per location over a range, to spot where the two disagree (a broken GHL
// integration, missing sheet days, untagged leads). Counts exactly like the
// coach board's GHL Leads and Sheet Leads columns, which are the same numbers
// the client dashboard's Leads card shows in GHL / sheet mode:
//   GHL   = lib/ghl.ts collectGhlLeads (Leads Tag / Ad Form rule), dated in the
//           GHL location's own timezone
//   Sheet = the Leads column of the client's sheet tab(s), by the sheet's Day column
// Live GHL + Google Sheets calls, read-only.
import { query } from './db';
import { decrypt } from './crypto';
import { fetchSheetRows } from './sheets';
import { loadUntaggedLeadContext } from './ghlOurCampaigns';
import { fetchGhlLeads, fetchGhlFormSubmissions, collectGhlLeads, resolveGhlTimezone } from './ghl';

export interface LeadsCheckClient { id: string; name: string }

export interface LeadsCheckRow {
  id: string;
  name: string;
  ghl: number | null;      // null when GHL failed
  sheet: number | null;    // null when the sheet failed
  ghlByDay: Record<string, number>;
  sheetByDay: Record<string, number>;
  timezone: string | null; // GHL location timezone the GHL leads are dated in
  errors: string[];
}

/** Active clients that have both a GHL connection and a leads sheet. */
export async function listLeadsCheckClients(): Promise<LeadsCheckClient[]> {
  return query<LeadsCheckClient>(
    `SELECT id, name FROM clients
     WHERE active AND ghl_token_enc <> '' AND ghl_location_id <> '' AND sheet_id <> '' AND sheet_tab <> ''
     ORDER BY name`);
}

export async function checkClientLeads(clientId: string, since: string, until: string): Promise<LeadsCheckRow | null> {
  const [c] = await query<{ id: string; name: string; ghl_token_enc: string; ghl_location_id: string; ghl_leads_tag: string; sheet_id: string; sheet_tab: string }>(
    `SELECT id, name, ghl_token_enc, ghl_location_id, ghl_leads_tag, sheet_id, sheet_tab FROM clients
     WHERE id = $1 AND active AND ghl_token_enc <> '' AND ghl_location_id <> '' AND sheet_id <> '' AND sheet_tab <> ''`, [clientId]);
  if (!c) return null;
  const row: LeadsCheckRow = { id: c.id, name: c.name, ghl: null, sheet: null, ghlByDay: {}, sheetByDay: {}, timezone: null, errors: [] };

  const sheetTask = (async () => {
    try {
      const { rows, failedTabs } = await fetchSheetRows(c.sheet_id.trim(), c.sheet_tab);
      if (failedTabs.length) throw new Error(`Sheet tab(s) failed to load: ${failedTabs.join(', ')}`);
      let sum = 0;
      for (const r of rows) {
        if (r.day < since || r.day > until) continue;
        sum += r.leads || 0;
        row.sheetByDay[r.day] = (row.sheetByDay[r.day] || 0) + (r.leads || 0);
      }
      row.sheet = sum;
    } catch (err) {
      row.errors.push(`Sheet: ${(err instanceof Error ? err.message : 'failed').slice(0, 160)}`);
    }
  })();

  const ghlTask = (async () => {
    try {
      const token = decrypt(c.ghl_token_enc);
      const [leads, subs] = await Promise.all([
        fetchGhlLeads({ token, locationId: c.ghl_location_id, leadsTag: c.ghl_leads_tag }),
        fetchGhlFormSubmissions({ token, locationId: c.ghl_location_id }),
      ]);
      const timezone = await resolveGhlTimezone(token, c.ghl_location_id, async () => null);
      const untagged = await loadUntaggedLeadContext({ clientId: c.id, token, leads: leads.rows, submissions: subs.rows, leadsTag: c.ghl_leads_tag || '', since, until });
      const list = collectGhlLeads({ leads: leads.rows, submissions: subs.rows, leadsTag: c.ghl_leads_tag || '', timezone, since, until, ...untagged });
      for (const e of list) row.ghlByDay[e.day] = (row.ghlByDay[e.day] || 0) + 1;
      row.ghl = list.length;
      row.timezone = timezone;
    } catch (err) {
      row.errors.push(`GHL: ${(err instanceof Error ? err.message : 'failed').slice(0, 160)}`);
    }
  })();

  await Promise.all([sheetTask, ghlTask]);
  return row;
}
