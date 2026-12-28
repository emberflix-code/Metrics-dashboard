import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { query } from '@/lib/db';
import { creativeDiff } from '@/lib/metaCreativeDiff';

const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

// "Ad updated" row expanded: which images / videos were removed and added, and
// the text before → after. Staff only (same as the rest of the marketing log).
export async function GET(req: NextRequest) {
  const staff = await requireStaffApi('marketer.view');
  if (staff instanceof NextResponse) return staff;
  const accountId = req.nextUrl.searchParams.get('accountId') || '';
  const eventKey = req.nextUrl.searchParams.get('eventKey') || '';
  if (!/^\d+$/.test(accountId) || !/^[0-9a-f]{40}$/.test(eventKey)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  const [ev] = await query<{ event_type: string; x: string | null }>(
    `SELECT event_type, extra_data::text AS x FROM meta_activity_events WHERE account_id = $1 AND event_key = $2`, [accountId, eventKey]);
  if (!ev) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (ev.event_type !== 'update_ad_creative') return NextResponse.json({ error: 'Not a creative change' }, { status: 400 });
  try {
    const diff = await creativeDiff(accountId, ev.x);
    if (!diff) return NextResponse.json({ error: 'Meta recorded no creative ids for this change' }, { status: 404 });
    return NextResponse.json(diff, NO_STORE);
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err)).replace(/access_token=[^&\s"]+/g, 'access_token=***');
    console.warn('[MARKETING-LOG]', JSON.stringify({ step: 'creativeDiff', accountId, error: msg }));
    return NextResponse.json({ error: 'Could not load the creatives from Meta' }, { status: 502 });
  }
}
