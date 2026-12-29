import { NextRequest, NextResponse } from 'next/server';
import { messageLogsStaff } from '@/lib/messageLogs/access';
import { loadRows, loadScores, loadSummary, loadThread, loadWaiting } from '@/lib/messageLogs/read';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const staff = await messageLogsStaff();
  if (staff instanceof NextResponse) return staff;
  const g = (k: string) => (new URL(req.url).searchParams.get(k) ?? '').slice(0, 200);
  const f = { club: g('club'), since: g('since'), until: g('until'), who: g('who'), q: g('q').trim(), channels: g('channels').split(','), kinds: g('kinds').split(',') };
  try {
    const view = g('view');
    const data = view === 'rows' ? (f.club ? await loadRows(f) : null) : view === 'waiting' ? { rows: await loadWaiting() } : view === 'scores' ? await loadScores(f)
      : view === 'thread' ? await loadThread(f.club, g('conversation')) : await loadSummary(f);
    if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[MESSAGE-LOGS] load failed', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'The messages didn’t load. Try again.' }, { status: 500 });
  }
}
