import { NextRequest, NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized } from '@/lib/coachAuth';
import { coachFeaturesFor } from '@/lib/features';
import { assertCoachOwnsClient } from '@/lib/coach/scope';
import { loadLeadsToday } from '@/lib/fulfillmentSheet/leadsToday';
import { GhlError } from '@/lib/ghl';

export const dynamic = 'force-dynamic';

// The eye button: one club's leads so far today, live from GHL. { clientId, google }
export async function POST(req: NextRequest) {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  if (!(await coachFeaturesFor(ctx.session, ctx.isAdmin)).fulfillment_sheet) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const clientId = String(body.clientId || '');
  if (!(await assertCoachOwnsClient(ctx, clientId))) return NextResponse.json({ error: 'Client not found' }, { status: 404 });
  try {
    const r = await loadLeadsToday(clientId, body.google === true);
    if (!r) return NextResponse.json({ error: 'This club isn’t connected to GHL.' }, { status: 409 });
    return NextResponse.json(r, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof GhlError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error('[fulfillment sheet] leads today failed', clientId, err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'GHL couldn’t be read. Try again.' }, { status: 502 });
  }
}
