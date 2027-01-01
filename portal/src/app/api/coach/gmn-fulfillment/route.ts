import { NextRequest, NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized } from '@/lib/coachAuth';
import { coachFeaturesFor } from '@/lib/features';
import { getMondayToken } from '@/lib/monday';
import { loadFulfillment } from '@/lib/gmnFulfillment/board';

export const dynamic = 'force-dynamic';

// Every active club's numbers for ?by=day|week|month&p=<period>.
export async function GET(req: NextRequest) {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  if (!(await coachFeaturesFor(ctx.session, ctx.isAdmin)).gmn_fulfillment) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const q = req.nextUrl.searchParams;
  try {
    const token = await getMondayToken().catch(err => { console.error('[gmn fulfillment] monday token not read', err instanceof Error ? err.message : err); return null; });
    return NextResponse.json(await loadFulfillment(ctx, token, { by: q.get('by'), key: q.get('p') }), { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[gmn fulfillment] load failed', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Could not load the GMN Fulfillment dashboard.' }, { status: 500 });
  }
}
