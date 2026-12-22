import { NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { loadBookingCalendarClients, buildBookingCalendarOverview, scopeOrder, type BookingCalendarOverview } from '@/lib/bookingCalendarDetect';
import { bookingTimezone } from '@/lib/bookingCalendarTz';
import { matchTrackerSheet, type TrackerRowMatch } from '@/lib/bookingCalendars';

export const dynamic = 'force-dynamic';

// Every active client with its booking-calendar status (Booking calendars page).
// Detection reads only the GHL cache; read-only, so it doubles as "Re-detect all".
export async function GET() {
  const staff = await requireStaffApi('clients.edit');
  if (staff instanceof NextResponse) return staff;
  // The Alloy tracker sheet as it is now (Google Sheets, read-only), for the Alloy group.
  const trackerP: Promise<{ rows: TrackerRowMatch[]; error: string | null }> = matchTrackerSheet()
    .then(rows => ({ rows, error: null }), err => ({ rows: [], error: err instanceof Error ? err.message : String(err) }));
  const clients = await loadBookingCalendarClients();
  const out: BookingCalendarOverview[] = new Array(clients.length);
  let next = 0;
  async function worker() {
    while (next < clients.length) {
      const i = next++;
      try {
        out[i] = await buildBookingCalendarOverview(clients[i], bookingTimezone);
      } catch (err) {
        console.error('[BOOKING-CAL-ERR]', JSON.stringify({ client: clients[i].name, message: err instanceof Error ? err.message : String(err) }));
        out[i] = { id: clients[i].id, name: clients[i].name, scope: clients[i].scope, scopeLabel: 'Error', source: clients[i].booking_calendar_source,
          fromSheet: false, editable: false, saved: { ids: clients[i].booking_calendar_ids, names: [] }, health: null, detection: null,
          status: 'low_confidence', lastMonth: null, timezone: null, tracker: null };
      }
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  out.sort((a, b) => scopeOrder(a.scope) - scopeOrder(b.scope) || a.name.localeCompare(b.name));
  return NextResponse.json({ rows: out, tracker: await trackerP, generatedAt: new Date().toISOString() }, { headers: { 'Cache-Control': 'no-store' } });
}
