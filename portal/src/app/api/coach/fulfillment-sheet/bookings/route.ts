import { NextRequest, NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized } from '@/lib/coachAuth';
import { coachFeaturesFor } from '@/lib/features';
import { loadCoachClients } from '@/lib/coach/scope';
import { addDays, boardToday } from '@/lib/coach/dateRange';
import { loadClubBookings } from '@/lib/fulfillmentSheet/bookings';

export const dynamic = 'force-dynamic';

// Bookings / SPS / open hours for the listed clubs. Requested ids are
// intersected with what this session may see.
export async function POST(req: NextRequest) {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  if (!(await coachFeaturesFor(ctx.session, ctx.isAdmin)).fulfillment_sheet) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const day = typeof body.figuresDay === 'string' ? body.figuresDay : '';
  const today = boardToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day > today || day < addDays(today, -14)) return NextResponse.json({ error: 'Bad date' }, { status: 400 });
  const wanted = new Set<string>(Array.isArray(body.clientIds) ? body.clientIds.map(String) : []);
  try {
    const clients = (await loadCoachClients(ctx)).filter(c => wanted.has(c.id)).slice(0, 200);
    return NextResponse.json({ clubs: await loadClubBookings(clients, day) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[fulfillment sheet] bookings failed', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Could not load bookings.' }, { status: 500 });
  }
}
