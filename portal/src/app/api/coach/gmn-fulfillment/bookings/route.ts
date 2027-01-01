import { NextRequest, NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized } from '@/lib/coachAuth';
import { coachFeaturesFor } from '@/lib/features';
import { fulfillmentBase } from '@/lib/gmnFulfillment/board';
import { countClubBookings } from '@/lib/fulfillmentSheet/bookings';
import { calendarDays } from '@/lib/gmnFulfillment/rules';

export const dynamic = 'force-dynamic';

// Bookings / SPS / open hours for the listed clubs. { clientIds, by, p }
// Requested ids are intersected with what this session may see.
export async function POST(req: NextRequest) {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  if (!(await coachFeaturesFor(ctx.session, ctx.isAdmin)).gmn_fulfillment) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const wanted = new Set<string>(Array.isArray(body.clientIds) ? body.clientIds.map(String) : []);
  try {
    const { dashboards, period } = await fulfillmentBase(ctx, { by: body.by, key: body.p });
    const clubs = await countClubBookings(dashboards.filter(c => wanted.has(c.id)).slice(0, 200), period, calendarDays(period), true);
    return NextResponse.json({ clubs }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[gmn fulfillment] bookings failed', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Could not load bookings.' }, { status: 500 });
  }
}
