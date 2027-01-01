import { NextRequest, NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized } from '@/lib/coachAuth';
import { coachFeaturesFor } from '@/lib/features';
import { fulfillmentBase } from '@/lib/gmnFulfillment/board';
import { loadNumbers } from '@/lib/gmnFulfillment/numbers';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/** Clubs per request: each one may take seconds in GHL. */
const MAX_CLUBS = 5;

// Counts the leads of a few clubs now and saves the counts. { clientIds, by, p, force }
// Requested ids are intersected with what this session may see.
export async function POST(req: NextRequest) {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  if (!(await coachFeaturesFor(ctx.session, ctx.isAdmin)).gmn_fulfillment) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const wanted = new Set<string>(Array.isArray(body.clientIds) ? body.clientIds.map(String) : []);
  try {
    const { dashboards, period } = await fulfillmentBase(ctx, { by: body.by, key: body.p });
    const numbers = await loadNumbers(dashboards.filter(c => wanted.has(c.id)).slice(0, MAX_CLUBS), period, true, body.force === true);
    return NextResponse.json({ numbers }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[gmn fulfillment] counting leads failed', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'The leads couldn’t be counted.' }, { status: 500 });
  }
}
