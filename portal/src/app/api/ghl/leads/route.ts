import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { query } from '@/lib/db';
import { decrypt } from '@/lib/crypto';
import { fetchGhlLeads, fetchGhlFormSubmissions, collectGhlLeads, resolveGhlTimezone, BOOKING_TAG, GhlError } from '@/lib/ghl';
import { getClientConnection, getAccountTimezone } from '@/lib/meta';
import { loadUntaggedLeadContext } from '@/lib/ghlOurCampaigns';

// The leads behind the client dashboard's "Leads" card when the admin set
// `leads_source = 'ghl'` — one row per lead person in [since, until], from
// lib/ghl.ts collectGhlLeads: the same rule the Agency Overview, its admin
// /api/admin/clients/[id]/ghl-leads list, the coach board and the marketer
// scorecard use (tagged new contacts + Ad Form submissions, one per submitted
// person) — so the card, this list and the Overview always agree.
//
// Scoped to the signed-in client's own GHL location, like /api/ghl/bookings.
// Response never contains the decrypted token.

interface ClientConfig {
  id: string;
  ghl_token_enc: string;
  ghl_location_id: string;
  ghl_leads_tag: string;
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const url = new URL(req.url);
  const since = url.searchParams.get('since') ?? '';
  const until = url.searchParams.get('until') ?? '';
  if (!since || !until) return NextResponse.json({ error: 'since and until are required', enabled: true }, { status: 400 });
  // channel=google: the Google dashboard's Leads card (google_leads_source =
  // 'ghl') — the same leads, narrowed to contacts whose first or last touch
  // came from Google Ads (lib/ghl.ts isGoogleAttribution).
  const googleOnly = url.searchParams.get('channel') === 'google';

  const [client] = await query<ClientConfig>(
    `SELECT c.id, c.ghl_token_enc, c.ghl_location_id, c.ghl_leads_tag
     FROM clients c
     JOIN client_users cu ON cu.client_id = c.id
     WHERE cu.user_id = $1
     LIMIT 1`,
    [session.user.id]
  );

  if (!client?.ghl_token_enc) {
    return NextResponse.json({ leads: [], enabled: false });
  }

  let token: string;
  try {
    token = decrypt(client.ghl_token_enc);
  } catch {
    return NextResponse.json({ error: 'Stored GHL token could not be decrypted.', enabled: true }, { status: 500 });
  }

  try {
    const [result, submissionsResult] = await Promise.all([
      fetchGhlLeads({ token, locationId: client.ghl_location_id || undefined, leadsTag: client.ghl_leads_tag }),
      fetchGhlFormSubmissions({ token, locationId: client.ghl_location_id || undefined }),
    ]);

    // Dated in the GHL location's own timezone (leadership decision
    // 2026-12-08, see lib/ghl.ts getGhlLocationTimezone); the Meta ad
    // account's timezone only when the location's can't be read.
    const timezone = await resolveGhlTimezone(token, client.ghl_location_id, async () => {
      const conn = await getClientConnection();
      return conn.accountIds.length > 0 ? getAccountTimezone(conn.accountIds[0], conn.tokenForAccount(conn.accountIds[0])) : null;
    });

    const bookingTag = BOOKING_TAG.toLowerCase();
    const untagged = await loadUntaggedLeadContext({
      clientId: client.id, token, leads: result.rows, submissions: submissionsResult.rows,
      leadsTag: client.ghl_leads_tag || '', since, until,
    });
    const leads = collectGhlLeads({
      leads: result.rows, submissions: submissionsResult.rows,
      leadsTag: client.ghl_leads_tag || '', timezone, since, until, ...untagged,
    }).filter(e => !googleOnly || !!e.contact?.fromGoogle).map(e => ({
      contactId: e.contactId,
      name: e.name,
      email: e.email,
      phone: e.contact?.phone || '',
      day: e.day,
      tags: e.contact?.tags || [],
      booked: (e.contact?.tags || []).some(t => t.toLowerCase() === bookingTag),
      googleCampaignId: e.googleCampaignId,
      deleted: !!e.contact?.deleted,
    }));
    leads.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));

    return NextResponse.json({ leads, enabled: true, timezone });
  } catch (err) {
    if (err instanceof GhlError) {
      return NextResponse.json({ error: err.message, code: err.code, enabled: true }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : 'Unknown error';
    return NextResponse.json({ error: message, enabled: true }, { status: 500 });
  }
}
