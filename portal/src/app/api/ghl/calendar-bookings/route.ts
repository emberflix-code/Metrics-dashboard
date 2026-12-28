import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { query } from '@/lib/db';
import { decrypt } from '@/lib/crypto';
import { resolveGhlTimezone } from '@/lib/ghl';
import { getClientConnection, getAccountTimezone } from '@/lib/meta';
import { getCalendarBookings, canSeeSpsCards } from '@/lib/calendarBookings';

// Bookings + SPS cards (clients.sps_cards_mode) for the signed-in client:
// ?since=YYYY-MM-DD&until=YYYY-MM-DD. Counting rules: lib/calendarBookings.ts.
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const since = req.nextUrl.searchParams.get('since') ?? '';
  const until = req.nextUrl.searchParams.get('until') ?? '';
  if (!DAY.test(since) || !DAY.test(until) || Number.isNaN(Date.parse(since)) || Number.isNaN(Date.parse(until)) || since > until) {
    return NextResponse.json({ error: 'since and until must be YYYY-MM-DD' }, { status: 400 });
  }

  const [client] = await query<{ ghl_token_enc: string; ghl_location_id: string; ghl_leads_tag: string; booking_calendar_ids: string[]; sps_cards_mode: string }>(
    `SELECT c.ghl_token_enc, c.ghl_location_id, c.ghl_leads_tag, c.booking_calendar_ids, c.sps_cards_mode
       FROM clients c JOIN client_users cu ON cu.client_id = c.id
      WHERE cu.user_id = $1 LIMIT 1`, [session.user.id]);
  if (!client?.ghl_location_id || !canSeeSpsCards(client.sps_cards_mode, !!session.user.impersonatedBy)) return NextResponse.json({ enabled: false });

  try {
    let token = '';
    try { token = decrypt(client.ghl_token_enc); } catch { /* the cache still works; only the timezone lookup needs it */ }
    // Last resort Eastern, not UTC: evening appointments would land on the next day.
    const timezone = await resolveGhlTimezone(token, client.ghl_location_id, async () => {
      try {
        const conn = await getClientConnection();
        if (conn.accountIds.length > 0) return (await getAccountTimezone(conn.accountIds[0], conn.tokenForAccount(conn.accountIds[0]))) || 'America/New_York';
      } catch { /* fall through */ }
      return 'America/New_York';
    });
    const data = await getCalendarBookings(
      { locationId: client.ghl_location_id, leadsTag: client.ghl_leads_tag || '', bookingCalendarIds: client.booking_calendar_ids || [] },
      since, until, timezone);
    return NextResponse.json({ enabled: true, timezone, ...data }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[calendar-bookings]', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Could not load bookings.', enabled: true }, { status: 500 });
  }
}
