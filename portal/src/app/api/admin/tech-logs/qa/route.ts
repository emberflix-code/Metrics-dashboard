import { NextRequest, NextResponse } from 'next/server';
import { techLogsStaff } from '@/lib/techLogs/access';
import { loadAlertLog, loadImpact, loadQa, loadWeek, QaError, saveSettings, updateAlert } from '@/lib/techLogs/qa';

export const dynamic = 'force-dynamic';

const fail = (err: unknown, text: string) => {
  if (err instanceof QaError) return NextResponse.json({ error: err.message }, { status: 400 });
  console.error('[TECH-LOGS] qa', err instanceof Error ? err.message : err);
  return NextResponse.json({ error: text }, { status: 500 });
};

export async function GET(req: NextRequest) {
  const staff = await techLogsStaff();
  if (staff instanceof NextResponse) return staff;
  const g = (k: string) => (new URL(req.url).searchParams.get(k) ?? '').slice(0, 100), view = g('view');
  try {
    const data = view === 'log' ? { log: await loadAlertLog(g('id')) } : view === 'impact' ? { impact: await loadImpact(g('club'), g('at')) } : view === 'week' ? await loadWeek(g('week')) : await loadQa();
    return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) { return fail(err, 'That didn’t load. Try again.'); }
}

// One problem's status, owner or note; or (with sync.run) the settings.
export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => null) as Record<string, unknown> | null;
  const staff = await techLogsStaff(b?.settings ? 'sync.run' : 'monitoring.view');
  if (staff instanceof NextResponse) return staff;
  if (!b) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  try {
    if (b.settings && typeof b.settings === 'object') await saveSettings(b.settings as Record<string, unknown>, staff.email);
    else await updateAlert(String(b.id ?? ''), b, staff.email);
    return NextResponse.json({ ok: true });
  } catch (err) { return fail(err, 'That didn’t save. Try again.'); }
}
