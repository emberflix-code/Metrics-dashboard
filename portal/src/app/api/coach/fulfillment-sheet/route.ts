import { NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized } from '@/lib/coachAuth';
import { coachFeaturesFor } from '@/lib/features';
import { getMondayToken, MondayError } from '@/lib/monday';
import { loadFulfillmentSheet } from '@/lib/fulfillmentSheet/board';

export const dynamic = 'force-dynamic';

// Active clubs by tier and this week's launches, live from monday.com.
export async function GET() {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  if (!(await coachFeaturesFor(ctx.session, ctx.isAdmin)).fulfillment_sheet) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  try {
    const token = await getMondayToken();
    if (!token) return NextResponse.json({ error: 'The monday.com token isn’t set yet. Add it in Admin → Settings → monday.com.', needsToken: true }, { status: 409 });
    return NextResponse.json(await loadFulfillmentSheet(ctx, token), { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof MondayError) return NextResponse.json({ error: err.message }, { status: 502 });
    console.error('[fulfillment sheet] load failed', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Could not load the fulfillment sheet.' }, { status: 500 });
  }
}
