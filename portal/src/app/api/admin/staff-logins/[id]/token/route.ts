import { NextRequest, NextResponse } from 'next/server';
import { randomBytes } from 'crypto';
import { query } from '@/lib/db';
import { requireStaffApi, logAccess, isSuperadmin } from '@/lib/staffAuth';

// Generate (or rotate) a staff (admin) login's auto-login link. The link signs
// straight in as that admin, so it is password-equivalent; rotating it here
// invalidates the old one. Another superadmin's link can't be touched.
export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  if (!/^[0-9a-f-]{36}$/i.test(params.id)) return NextResponse.json({ error: 'Login not found' }, { status: 404 });
  const [t] = await query<{ id: string; email: string }>(`SELECT id, email FROM users WHERE id = $1 AND role = 'admin' AND disabled_at IS NULL`, [params.id]);
  if (!t) return NextResponse.json({ error: 'Login not found' }, { status: 404 });
  if (isSuperadmin(t.email) && t.id !== staff.id) return NextResponse.json({ error: 'Only that superadmin can manage their own link.' }, { status: 403 });
  const token = randomBytes(32).toString('hex');
  await query(`UPDATE users SET auto_login_token = $1 WHERE id = $2`, [token, t.id]);
  await logAccess(staff, t, 'login_link_rotated', { via: 'settings' });
  return NextResponse.json({ token });
}
