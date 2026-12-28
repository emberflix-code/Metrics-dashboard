import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import type { JWT } from 'next-auth/jwt';
import { authOptions } from '@/lib/auth';
import { requireStaffApi, loadStaff, logAccess } from '@/lib/staffAuth';
import { setSessionCookie, startUserImpersonationAudit } from '@/lib/impersonation';

// "View as user": an admin with Manage users opens the portal as a marketer or
// coach login, to see exactly what they see. Same mechanics as "view as
// client" (lib/impersonation.ts): a fresh session for the target carrying an
// impersonatedBy marker, an audit row, and Back via /api/admin/impersonate/stop.
// Never for admin logins, yourself, disabled logins, or from inside another
// impersonation; and the actor must already hold every permission the target
// has, so viewing as someone can never grant extra access.
const TARGET_ROLES = ['marketer', 'coach'];
const RETURNS = ['/admin/users', '/admin/settings'];

export async function POST(req: NextRequest) {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  const session = (await getServerSession(authOptions))!;
  if (session.user.impersonatedBy) return NextResponse.json({ error: 'Already viewing as someone. Go back first.' }, { status: 400 });

  const body = await req.json().catch(() => ({})) ?? {};
  const target = await loadStaff(String(body.user_id ?? ''));
  if (!target || !TARGET_ROLES.includes(target.role)) {
    return NextResponse.json({ error: 'Only active marketer and coach logins can be viewed as.' }, { status: 404 });
  }
  if (target.id === staff.id) return NextResponse.json({ error: 'That’s your own login.' }, { status: 400 });
  const extra = target.perms.filter(p => !staff.perms.includes(p));
  if (extra.length) return NextResponse.json({ error: `They have access you don’t (${extra.join(', ')}).` }, { status: 403 });
  if (!process.env.NEXTAUTH_SECRET) return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });

  const returnTo = RETURNS.includes(String(body.from)) ? String(body.from) : '/admin/users';
  const auditId = await startUserImpersonationAudit({
    actorId: staff.id, actorEmail: staff.email, targetId: target.id, targetEmail: target.email, targetRole: target.role,
    ip: req.headers.get('x-forwarded-for'), userAgent: req.headers.get('user-agent'),
  });
  await logAccess(staff, target, 'impersonate', { role: target.role });

  const res = NextResponse.json({ ok: true, redirect: target.role === 'coach' ? '/coach' : '/marketer' });
  // 8h, like "view as client": a fresh admin sign-in is needed before the day ends.
  await setSessionCookie(res, {
    id: target.id, email: target.email, role: target.role, clientId: null,
    impersonatedBy: { id: staff.id, email: staff.email, role: 'admin', returnTo, auditId },
  } as JWT, 8 * 60 * 60);
  return res;
}
