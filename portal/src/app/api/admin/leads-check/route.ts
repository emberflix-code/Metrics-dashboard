import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { listLeadsCheckClients, checkClientLeads, type LeadsCheckRow } from '@/lib/leadsCheck';

export const dynamic = 'force-dynamic';

// Admin "Leads check" page (lib/leadsCheck.ts). GET = the locations to check;
// POST { since, until, clientIds } = their GHL vs sheet counts. The page sends
// a few ids per request so results fill in as they arrive (live GHL + Google
// Sheets calls, read-only).
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_IDS = 8;
const MAX_DAYS = 93;
const CONCURRENCY = 4;

export async function GET() {
  const staff = await requireStaffApi('overview.view');
  if (staff instanceof NextResponse) return staff;
  return NextResponse.json({ clients: await listLeadsCheckClients() }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: NextRequest) {
  const staff = await requireStaffApi('overview.view');
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => ({}));
  const since = String(body.since || ''), until = String(body.until || '');
  if (!DAY_RE.test(since) || !DAY_RE.test(until) || since > until) {
    return NextResponse.json({ error: 'since and until must be YYYY-MM-DD, since ≤ until' }, { status: 400 });
  }
  if ((Date.parse(until) - Date.parse(since)) / 86_400_000 >= MAX_DAYS) {
    return NextResponse.json({ error: `Pick ${MAX_DAYS} days or fewer.` }, { status: 400 });
  }
  const ids: string[] = Array.isArray(body.clientIds) ? Array.from(new Set(body.clientIds.map(String))).slice(0, MAX_IDS) as string[] : [];

  const rows: LeadsCheckRow[] = [];
  let next = 0;
  async function worker() {
    while (next < ids.length) {
      const id = ids[next++];
      const row = await checkClientLeads(id, since, until).catch(() => null);
      if (row) rows.push(row);
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, ids.length) }, worker));
  return NextResponse.json({ rows }, { headers: { 'Cache-Control': 'no-store' } });
}
