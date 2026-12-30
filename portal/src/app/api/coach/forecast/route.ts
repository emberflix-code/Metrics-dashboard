import { NextRequest, NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized } from '@/lib/coachAuth';
import { loadCoachClients } from '@/lib/coach/scope';
import { coachFeaturesFor } from '@/lib/features';
import { forecastsFor } from '@/lib/seasonality/forecast';

export const dynamic = 'force-dynamic';

// One club's forecast for the coach board panel (next month, next 8 weeks, how
// it's worked out). The club must be one of the session's own clubs; behind the
// 'forecast' feature. Never reachable by client logins (coach session only).
export async function GET(req: NextRequest) {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  if (!(await coachFeaturesFor(ctx.session, ctx.isAdmin)).forecast) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const id = new URL(req.url).searchParams.get('client') || '';
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Bad club' }, { status: 400 });
  const club = (await loadCoachClients(ctx)).find(c => c.id === id);
  if (!club) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  try {
    const [f] = await forecastsFor([club]);
    return NextResponse.json({ forecast: f }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[FORECAST] panel failed', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'The forecast didn’t load. Try again.' }, { status: 500 });
  }
}
