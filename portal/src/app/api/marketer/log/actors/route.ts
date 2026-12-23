import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi, logAccess } from '@/lib/staffAuth';
import { listActors, setActor } from '@/lib/marketingLog';

// "Meta people": every person/tool seen in the activity log, linked to a
// portal login (or marked automation / ignored). Manage users only.
export async function GET() {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  return NextResponse.json(await listActors(), { headers: { 'Cache-Control': 'no-store' } });
}

export async function PUT(req: NextRequest) {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => ({}));
  const actorId = String(body.actorId || '');
  const userId = body.userId ? String(body.userId) : null;
  if (!/^\d+$/.test(actorId) || (userId && !/^[0-9a-f-]{36}$/i.test(userId))) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  const r = await setActor(staff, actorId, { userId, kind: String(body.kind || 'person') });
  if (r.ok) await logAccess(staff, { id: userId, email: `meta actor ${actorId}` }, 'marketing_log.map_actor', { kind: body.kind });
  return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: 400 });
}
