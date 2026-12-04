import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi, logAccess } from '@/lib/staffAuth';
import { leavesNoManager, withStaffChangeLock } from '@/lib/staffAdmin';
import { query } from '@/lib/db';
import bcrypt from 'bcryptjs';

// Scoped to role = 'coach' in every statement so this route can never touch
// an admin, marketer or client login by id. PATCH takes { password?, coachName? }.
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => ({}));
  if (body?.password !== undefined) {
    const password = String(body.password);
    if (password.length < 12) return NextResponse.json({ error: 'Password must be at least 12 characters' }, { status: 400 });
    const hash = await bcrypt.hash(password, 12);
    const rows = await query<{ id: string; email: string }>(`UPDATE users SET password_hash = $1 WHERE id = $2 AND role = 'coach' RETURNING id, email`, [hash, params.id]);
    if (rows.length === 0) return NextResponse.json({ error: 'Coach not found' }, { status: 404 });
    await logAccess(staff, rows[0], 'password_reset', { via: 'settings' });
  }
  if (body?.coachName !== undefined) {
    const coachName = String(body.coachName).trim();
    if (!coachName) return NextResponse.json({ error: 'Coach name is required' }, { status: 400 });
    const rows = await query<{ id: string; email: string }>(`UPDATE users SET coach_name = $1 WHERE id = $2 AND role = 'coach' RETURNING id, email`, [coachName, params.id]);
    if (rows.length === 0) return NextResponse.json({ error: 'Coach not found' }, { status: 404 });
    await logAccess(staff, rows[0], 'rename', { coachName, via: 'settings' });
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  if (!/^[0-9a-f-]{36}$/i.test(params.id)) return NextResponse.json({ error: 'Coach not found' }, { status: 404 });
  return withStaffChangeLock(async () => {
    if (await leavesNoManager(params.id, 'deleted')) {
      return NextResponse.json({ error: "At least one active login must keep 'Manage users & access'." }, { status: 400 });
    }
    const rows = await query<{ id: string; email: string }>(`DELETE FROM users WHERE id = $1 AND role = 'coach' RETURNING id, email`, [params.id]);
    if (rows.length === 0) return NextResponse.json({ error: 'Coach not found' }, { status: 404 });
    await logAccess(staff, { id: null, email: rows[0].email }, 'delete', { role: 'coach', via: 'settings' });
    return NextResponse.json({ ok: true });
  });
}
