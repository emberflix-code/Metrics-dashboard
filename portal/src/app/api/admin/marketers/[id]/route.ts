import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi, logAccess } from '@/lib/staffAuth';
import { leavesNoManager, withStaffChangeLock } from '@/lib/staffAdmin';
import { query } from '@/lib/db';
import bcrypt from 'bcryptjs';

// Scoped to role = 'marketer' in every statement so this route can never
// touch an admin or client login by id.
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => ({}));
  const password = String(body?.password || '');
  if (password.length < 12) return NextResponse.json({ error: 'Password must be at least 12 characters' }, { status: 400 });
  const hash = await bcrypt.hash(password, 12);
  const rows = await query<{ id: string; email: string }>(
    `UPDATE users SET password_hash = $1 WHERE id = $2 AND role = 'marketer' RETURNING id, email`,
    [hash, params.id]
  );
  if (rows.length === 0) return NextResponse.json({ error: 'Marketer not found' }, { status: 404 });
  await logAccess(staff, rows[0], 'password_reset', { via: 'settings' });
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  if (!/^[0-9a-f-]{36}$/i.test(params.id)) return NextResponse.json({ error: 'Marketer not found' }, { status: 404 });
  return withStaffChangeLock(async () => {
    if (await leavesNoManager(params.id, 'deleted')) {
      return NextResponse.json({ error: "At least one active login must keep 'Manage users & access'." }, { status: 400 });
    }
    const rows = await query<{ id: string; email: string }>(`DELETE FROM users WHERE id = $1 AND role = 'marketer' RETURNING id, email`, [params.id]);
    if (rows.length === 0) return NextResponse.json({ error: 'Marketer not found' }, { status: 404 });
    await logAccess(staff, { id: null, email: rows[0].email }, 'delete', { role: 'marketer', via: 'settings' });
    return NextResponse.json({ ok: true });
  });
}
