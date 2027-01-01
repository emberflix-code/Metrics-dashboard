import { NextRequest, NextResponse } from 'next/server';
import { randomBytes } from 'crypto';
import { query } from '@/lib/db';
import { requireStaffApi, logAccess, refuseLogin } from '@/lib/staffAuth';
import { STAFF_ROLES } from '@/lib/permissions';

// A staff login's auto-login link, to copy. It signs straight in as that
// person, so it works like their password: it's only sent when asked for, and
// every copy is logged. { fresh: true } replaces it and the old one stops working.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  const fresh = (await req.json().catch(() => null))?.fresh === true;
  const [t] = /^[0-9a-f-]{36}$/i.test(params.id)
    ? await query<{ id: string; email: string; role: string; permissions: string[] | null; auto_login_token: string | null }>(
        `SELECT id, email, role, permissions, auto_login_token FROM users WHERE id = $1 AND role = ANY($2) AND disabled_at IS NULL`, [params.id, STAFF_ROLES])
    : [];
  if (!t) return NextResponse.json({ error: 'Login not found' }, { status: 404 });
  const refused = refuseLogin(staff, t);
  if (refused) return refused;
  const made = fresh || !t.auto_login_token, token = made ? randomBytes(32).toString('hex') : t.auto_login_token!;
  if (made) await query(`UPDATE users SET auto_login_token = $1 WHERE id = $2`, [token, t.id]);
  await logAccess(staff, t, made ? 'login_link_rotated' : 'login_link_copied');
  return NextResponse.json({ token, made }, { headers: { 'Cache-Control': 'no-store' } });
}
