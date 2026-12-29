import { NextRequest, NextResponse } from 'next/server';
import { techLogsStaff } from '@/lib/techLogs/access';
import { loadTechLogs } from '@/lib/techLogs/read';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const staff = await techLogsStaff();
  if (staff instanceof NextResponse) return staff;
  const g = (k: string) => (new URL(req.url).searchParams.get(k) ?? '').slice(0, 200);
  try {
    return NextResponse.json(await loadTechLogs({ club: g('club'), kind: g('kind'), item: g('item'), q: g('q').trim(), since: g('since'), until: g('until') }), { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[TECH-LOGS] load failed', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'The logs didn’t load. Try again.' }, { status: 500 });
  }
}
