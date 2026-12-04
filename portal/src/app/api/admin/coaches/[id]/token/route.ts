import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi, logAccess } from '@/lib/staffAuth';
import { query } from '@/lib/db';
import { randomBytes } from 'crypto';

// Generate (or rotate) a coach's auto-login link token. Admin-only, scoped to
// role = 'coach'. The link signs the coach straight into their board, so it
// is a password-equivalent: rotating it here invalidates the old link.
export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  const token = randomBytes(32).toString('hex');
  const rows = await query<{ id: string; email: string }>(`UPDATE users SET auto_login_token = $1 WHERE id = $2 AND role = 'coach' RETURNING id, email`, [token, params.id]);
  if (rows.length === 0) return NextResponse.json({ error: 'Coach not found' }, { status: 404 });
  await logAccess(staff, rows[0], 'login_link_rotated', { via: 'settings' });
  return NextResponse.json({ token });
}
