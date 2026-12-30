import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi, can } from '@/lib/staffAuth';
import { canSee } from '@/lib/features';
import { buildModel } from '@/lib/seasonality/forecast';
import { readStats, refreshStatus, runRefresh, lastRun, seasonalityClubs, clubGroup, type RefreshScope } from '@/lib/seasonality/store';

export const dynamic = 'force-dynamic';

// Internal only (Feature access → Seasonality, superadmins by default). Clients never reach it.
async function staffOr404(perm: 'clients.view' | 'sync.run') {
  const staff = await requireStaffApi(perm);
  if (staff instanceof NextResponse) return staff;
  return await canSee('seasonality', { email: staff.email, isAdmin: true }) ? staff : NextResponse.json({ error: 'Not found' }, { status: 404 });
}

export async function GET(req: NextRequest) {
  const staff = await staffOr404('clients.view');
  if (staff instanceof NextResponse) return staff;
  const clientId = new URL(req.url).searchParams.get('client') || '';
  if (clientId && !/^[0-9a-f-]{36}$/i.test(clientId)) return NextResponse.json({ error: 'Bad club' }, { status: 400 });
  try {
    const [all, clubs, run] = await Promise.all([readStats(), seasonalityClubs(), lastRun()]);
    // The pattern and backtest need every club; the page gets one club's rows when asked.
    const model = await buildModel(all, clubs);
    const rows = clientId ? all.filter(r => r.clientId === clientId) : all;
    return NextResponse.json({
      rows, run, status: refreshStatus(), canRun: can(staff, 'sync.run'), model,
      clubs: clubs.map(c => ({ id: c.id, name: c.name, leadsSource: c.leadsSource, launchDate: c.launchDate || null, group: clubGroup(c.name) })),
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[SEASONALITY] load failed', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'The numbers didn’t load. Try again.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const staff = await staffOr404('sync.run');
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => null) as { scope?: string; clientId?: string } | null;
  const scope = body?.scope === 'all' ? 'all' : body?.scope === 'recent' ? 'recent' : null;
  if (!scope) return NextResponse.json({ error: 'Pick all months or last + this month' }, { status: 400 });
  const clientId = typeof body?.clientId === 'string' && /^[0-9a-f-]{36}$/i.test(body.clientId) ? body.clientId : '';
  if (refreshStatus().running) return NextResponse.json({ error: 'A recount is already running', status: refreshStatus() }, { status: 409 });
  void runRefresh(scope as RefreshScope, staff.email, clientId ? { clientIds: [clientId] } : {})
    .catch(err => console.error('[SEASONALITY]', JSON.stringify({ step: 'failed', error: err instanceof Error ? err.message : String(err) })));
  return NextResponse.json({ ok: true, status: refreshStatus() }, { status: 202 });
}
