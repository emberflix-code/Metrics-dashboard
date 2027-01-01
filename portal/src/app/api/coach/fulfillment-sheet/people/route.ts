import { NextRequest, NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized } from '@/lib/coachAuth';
import { can } from '@/lib/staffAuth';
import { loadCoachClients } from '@/lib/coach/scope';
import { addDays, boardToday } from '@/lib/coach/dateRange';
import { calendarWeek, spendDays } from '@/lib/fulfillmentSheet/rules';
import { loadBookedPeople, loadLeadPeople } from '@/lib/fulfillmentSheet/people';
import { GhlError } from '@/lib/ghl';

export const dynamic = 'force-dynamic';

// Who is behind a number on the sheet. { clientId, what: 'leads'|'bookings'|'sps', by: 'week'|'made', google, figuresDay }
// Names, emails and phones: only for a club this session may see.
export async function POST(req: NextRequest) {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  if (!can(ctx.staff, 'fulfillment_sheet')) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const day = typeof body.figuresDay === 'string' ? body.figuresDay : '', today = boardToday(), what = body.what;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day > today || day < addDays(today, -14)) return NextResponse.json({ error: 'Bad date' }, { status: 400 });
  if (what !== 'leads' && what !== 'bookings' && what !== 'sps') return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  const clientId = String(body.clientId || '');
  try {
    const client = (await loadCoachClients(ctx)).find(c => c.id === clientId);
    if (!client) return NextResponse.json({ error: 'Client not found' }, { status: 404 });
    const by = body.by === 'made' ? 'made' : 'week';
    const list = what === 'leads'
      ? await loadLeadPeople(client, spendDays(day), body.google === true)
      : await loadBookedPeople(client, what, by, by === 'made' ? spendDays(day) : calendarWeek(day));
    if (!list) return NextResponse.json({ error: 'This club has no such calendar in GHL.' }, { status: 409 });
    return NextResponse.json(list, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof GhlError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error('[fulfillment sheet] people failed', clientId, what, err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'The list couldn’t be loaded. Try again.' }, { status: 502 });
  }
}
