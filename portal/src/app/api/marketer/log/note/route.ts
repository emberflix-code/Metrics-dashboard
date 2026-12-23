import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { setNote } from '@/lib/marketingLog';

// Internal note on a change ("why", or who ran a script). Never shown to clients.
export async function POST(req: NextRequest) {
  const staff = await requireStaffApi('marketer.view');
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => ({}));
  const accountId = String(body.accountId || ''), eventKey = String(body.eventKey || '');
  if (!/^\d+$/.test(accountId) || !/^[0-9a-f]{40}$/.test(eventKey)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  const r = await setNote(staff, accountId, eventKey, String(body.note ?? ''));
  return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: 400 });
}
