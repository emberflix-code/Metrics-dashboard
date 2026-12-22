import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi, logAccess } from '@/lib/staffAuth';
import { loadBookingCalendarClients, buildBookingCalendarOverview, saveBookingCalendars } from '@/lib/bookingCalendarDetect';
import { bookingTimezone } from '@/lib/bookingCalendarTz';

export const dynamic = 'force-dynamic';
const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

// One client's booking calendars: detection (from the GHL cache) + the saved pick.
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const staff = await requireStaffApi('clients.edit');
  if (staff instanceof NextResponse) return staff;
  const [c] = await loadBookingCalendarClients(params.id);
  if (!c) return NextResponse.json({ error: 'Client not found' }, { status: 404 });
  return NextResponse.json({ row: await buildBookingCalendarOverview(c, bookingTimezone) }, NO_STORE);
}

// Save the reviewed pick: { calendarIds: string[] } or { skip: true }.
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const staff = await requireStaffApi('clients.edit');
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => null) as { calendarIds?: unknown; skip?: unknown } | null;
  if (!body || (body.calendarIds !== undefined && !Array.isArray(body.calendarIds))) {
    return NextResponse.json({ error: 'Expected { calendarIds: string[] } or { skip: true }' }, { status: 400 });
  }
  const [c] = await loadBookingCalendarClients(params.id);
  if (!c) return NextResponse.json({ error: 'Client not found' }, { status: 404 });
  const ids = Array.isArray(body.calendarIds) ? body.calendarIds.filter((x): x is string => typeof x === 'string') : [];
  const r = await saveBookingCalendars(c, { calendarIds: ids, skip: body.skip === true });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
  await logAccess(staff, { id: null, email: `client: ${c.name}` }, 'booking_calendars.save', { clientId: c.id, before: c.booking_calendar_ids, after: r.ids, source: r.source });
  return NextResponse.json({ ok: true, row: await buildBookingCalendarOverview({ ...c, booking_calendar_ids: r.ids, booking_calendar_source: r.source }, bookingTimezone) }, NO_STORE);
}
