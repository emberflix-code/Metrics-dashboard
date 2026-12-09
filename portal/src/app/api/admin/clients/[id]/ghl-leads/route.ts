import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { query } from '@/lib/db';
import { decrypt } from '@/lib/crypto';
import { fetchGhlLeads, fetchGhlFormSubmissions, collectGhlLeads, resolveGhlTimezone, BOOKING_TAG, GhlError } from '@/lib/ghl';
import { getAdminClientMetaScope, getAccountTimezone } from '@/lib/meta';
import { loadUntaggedLeadContext } from '@/lib/ghlOurCampaigns';

interface BmConnectionRow {
  token_enc: string;
  account_ids: string[];
}

// Returns the contact names/emails behind a client's "Leads" count on the
// Agency Overview, for the same [since, until] range and the same
// collectGhlLeads rule the count itself uses — so
// clicking the number and seeing the list always agree. Days are bucketed
// in the GHL location's own timezone (lib/ghl.ts resolveGhlTimezone; the ad
// account's as fallback), matching the count's own bucketing.
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const staff = await requireStaffApi('overview.view');
  if (staff instanceof NextResponse) return staff;

  const sp = req.nextUrl.searchParams;
  const since = sp.get('since') || '';
  const until = sp.get('until') || '';
  if (!since || !until) return NextResponse.json({ error: 'since and until are required' }, { status: 400 });

  const [client] = await query<{
    ghl_token_enc: string;
    ghl_location_id: string;
    ghl_leads_tag: string;
    ad_account_ids: string[] | null;
    campaign_filter: string;
  }>(
    'SELECT ghl_token_enc, ghl_location_id, ghl_leads_tag, ad_account_ids, campaign_filter FROM clients WHERE id = $1',
    [params.id]
  );
  if (!client) return NextResponse.json({ error: 'Client not found' }, { status: 404 });
  if (!client.ghl_token_enc) return NextResponse.json({ error: 'GHL is not configured for this client' }, { status: 400 });

  try {
    const token = decrypt(client.ghl_token_enc);
    const [result, submissionsResult] = await Promise.all([
      fetchGhlLeads({ token, locationId: client.ghl_location_id, leadsTag: client.ghl_leads_tag }),
      fetchGhlFormSubmissions({ token, locationId: client.ghl_location_id }),
    ]);

    const bmRows = await query<BmConnectionRow>(`SELECT token_enc, account_ids FROM agency_bm_connections`);
    const agencyAccountIds = Array.from(new Set(bmRows.flatMap(r => r.account_ids || [])));
    const tokenByAccountId = new Map<string, string>();
    for (const bm of bmRows) {
      for (const accId of bm.account_ids || []) {
        if (!tokenByAccountId.has(accId)) tokenByAccountId.set(accId, bm.token_enc);
      }
    }
    const scope = await getAdminClientMetaScope({ ad_account_ids: client.ad_account_ids, campaign_filter: client.campaign_filter }, agencyAccountIds);
    const accountId = scope.accountIds[0];
    const metaTokenEnc = accountId ? tokenByAccountId.get(accountId) : undefined;
    const timezone = await resolveGhlTimezone(token, client.ghl_location_id, async () =>
      (accountId && metaTokenEnc ? getAccountTimezone(accountId, decrypt(metaTokenEnc)) : null));

    const bookingTag = BOOKING_TAG.toLowerCase();

    // Same rule the count itself uses (lib/ghl.ts collectGhlLeads), so the
    // modal's list always agrees with the number that opened it.
    const untagged = await loadUntaggedLeadContext({
      clientId: params.id, token, leads: result.rows, submissions: submissionsResult.rows,
      leadsTag: client.ghl_leads_tag || '', since, until,
    });
    const leads = collectGhlLeads({
      leads: result.rows, submissions: submissionsResult.rows,
      leadsTag: client.ghl_leads_tag || '', timezone, since, until, ...untagged,
    }).map(e => ({
      name: e.name || '(no name)',
      email: e.email,
      day: e.day,
      booked: (e.contact?.tags || []).some(t => t.toLowerCase() === bookingTag),
    }));
    leads.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));

    return NextResponse.json({ leads });
  } catch (err) {
    const message = err instanceof GhlError ? err.message : (err instanceof Error ? err.message : 'GHL fetch failed');
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
