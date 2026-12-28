import { NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { requireStaffApi, isSuperadmin } from '@/lib/staffAuth';

// Settings → Staff logins (role = 'admin'): the same quick tools as the
// specialist and coach tables. Permissions, adding and disabling stay on
// Users & Access. A superadmin's auto-login link is only ever shown to that
// superadmin (it would sign anyone straight in as them).
export async function GET() {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  const superMe = isSuperadmin(staff.email);
  const rows = await query<{ id: string; email: string; created_at: string; contact_email: string | null; auto_login_token: string | null; disabled_at: string | null }>(
    `SELECT id, email, created_at, contact_email, auto_login_token, disabled_at FROM users WHERE role = 'admin' ORDER BY disabled_at NULLS FIRST, email`);
  const staffLogins = rows.map(r => {
    const sup = isSuperadmin(r.email);
    const mine = r.id === staff.id;
    const locked = sup && !mine; // another superadmin: hands off
    return {
      id: r.id, email: r.email, created_at: r.created_at, contact_email: r.contact_email,
      disabled: !!r.disabled_at, superadmin: sup, me: mine, locked,
      auto_login_token: locked ? null : r.auto_login_token,
      has_link: !!r.auto_login_token,
      can_view_as: !mine && !r.disabled_at && superMe && !sup,
    };
  });
  return NextResponse.json({ staffLogins }, { headers: { 'Cache-Control': 'no-store' } });
}
