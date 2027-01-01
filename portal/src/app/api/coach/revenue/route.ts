import { NextRequest, NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized } from '@/lib/coachAuth';
import { GoogleSheetsError } from '@/lib/googleServiceAccount';
import { loadTracker } from '@/lib/revenue/tracker';
import { revenueScope } from '@/lib/revenue/access';
import { revenueView } from '@/lib/revenue/view';
import { getStaff } from '@/lib/staffAuth';

export const dynamic = 'force-dynamic';

// Revenue, churn and lifetime value from the GMN Monthly Revenue Tracker.
// ?tab=company|<coach> &from=YYYY-MM &to=YYYY-MM &refresh=1 (re-read the sheet)
export async function GET(req: NextRequest) {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  const scope = await revenueScope((await getStaff())?.staff);
  if (!scope) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const q = req.nextUrl.searchParams;
  try {
    const view = revenueView(await loadTracker(q.get('refresh') === '1'), scope, { tab: q.get('tab'), from: q.get('from'), to: q.get('to') });
    if (!view) return NextResponse.json({ error: 'The revenue tracker has no finished month yet.' }, { status: 409 });
    return NextResponse.json(view, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[revenue] load failed', err instanceof Error ? err.message : err);
    if (err instanceof GoogleSheetsError) return NextResponse.json({ error: err.message }, { status: 502 });
    return NextResponse.json({ error: 'Could not load the revenue tracker.' }, { status: 500 });
  }
}
