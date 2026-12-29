import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { query } from '@/lib/db';
import { decrypt } from '@/lib/crypto';
import { loadPaidFlags } from '@/lib/paidBooking';
import { BOOKING_TAG, fetchGhlBookings, dayInTimezone, resolveGhlTimezone, GhlError } from '@/lib/ghl';
import { getClientConnection, getAccountTimezone } from '@/lib/meta';

// Returns booked-contact attribution rows from GHL, optionally clipped to
// [since, until]. Powers both the optional 7th "Bookings" KPI card AND the
// "Leads from GHL" override of the existing Leads card when the admin has
// set `leads_source = 'ghl'`.
//
// Response never contains the decrypted token. Errors map to clear,
// actionable admin-facing messages (regenerate token, fix scope, wait
// on rate limit).

interface ClientConfig {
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

  const [client] = await query<ClientConfig>(
    `SELECT c.ghl_token_enc, c.ghl_location_id, c.ghl_leads_tag
     FROM clients c
     JOIN client_users cu ON cu.client_id = c.id
     WHERE cu.user_id = $1
     LIMIT 1`,
    [session.user.id]
  );

  if (!client?.ghl_token_enc) {
    return NextResponse.json({ rows: [], enabled: false });
  }

  let token: string;
  try {
    token = decrypt(client.ghl_token_enc);
  } catch {
    return NextResponse.json({ error: 'Stored GHL token could not be decrypted.', enabled: true }, { status: 500 });
  }

  try {
    const result = await fetchGhlBookings({ token, locationId: client.ghl_location_id || undefined, leadsTag: client.ghl_leads_tag || '', paidFlags: await loadPaidFlags(client.ghl_location_id || '', client.ghl_leads_tag || '', { withTag: BOOKING_TAG }).catch(() => null) });

    // Dated in the GHL location's own timezone (leadership decision
    // 2026-12-08, see lib/ghl.ts getGhlLocationTimezone) so the club's numbers
    // match its GHL; the Meta ad account's timezone only when the location's
    // can't be read.
    const timezone = await resolveGhlTimezone(token, client.ghl_location_id, async () => {
      const conn = await getClientConnection();
      return conn.accountIds.length > 0 ? getAccountTimezone(conn.accountIds[0], conn.tokenForAccount(conn.accountIds[0])) : null;
    });

    const rowsWithDay = result.rows.map(r => ({ ...r, day: dayInTimezone(r.date, timezone) }));
    // Clip to [since, until] if provided. Strings sort YYYY-MM-DD correctly.
    const rows = (since && until)
      ? rowsWithDay.filter(r => r.day >= since && r.day <= until)
      : rowsWithDay;
    return NextResponse.json({
      rows,
      enabled: true,
      timezone,
      bookedContactsScanned: result.bookedContactsScanned,
      outsideWindow: result.outsideWindow,
      cancelledContacts: result.cancelledContacts,
    });
  } catch (err) {
    if (err instanceof GhlError) {
      return NextResponse.json({ error: err.message, code: err.code, enabled: true }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : 'Unknown error';
    return NextResponse.json({ error: message, enabled: true }, { status: 500 });
  }
}
