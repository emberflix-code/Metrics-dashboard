// Session gate for the coach board (/coach pages and /api/coach/*).
// Coaches and admins get in. A coach only ever sees the clients whose
// clients.coach_name lists their users.coach_name (see coach/scope.ts);
// admins see every client and can filter by coach.
import type { Session } from 'next-auth';
import { redirect } from 'next/navigation';
import { NextResponse } from 'next/server';
import { getStaff, can, type Staff } from './staffAuth';
import { homeFor } from './permissions';

export interface CoachContext {
  session: Session;
  staff: Staff;
  isAdmin: boolean;
  /** users.coach_name for coaches ('' = no clients); always '' for admins. */
  coachName: string;
}

export async function getCoachSession(): Promise<CoachContext | null> {
  // getStaff re-reads role, permissions and disabled flag on every request
  // (JWT sessions outlive a removed or re-roled login). Needs the Coach board
  // permission. Coach logins stay scoped to their own clients; any other
  // staff login with the permission sees every client.
  const ctx = await getStaff();
  if (!ctx || !can(ctx.staff, 'coach.view')) return null;
  const isCoach = ctx.staff.role === 'coach';
  return { session: ctx.session, staff: ctx.staff, isAdmin: !isCoach, coachName: isCoach ? ctx.staff.coachName : '' };
}

/** For server pages: redirects to /login when the session isn't admin/coach. */
export async function requireCoachSession(): Promise<CoachContext> {
  const ctx = await getCoachSession();
  if (!ctx) {
    const staff = await getStaff();
    redirect(staff ? homeFor(staff.staff.perms) ?? '/login?error=NoAccess' : '/login');
  }
  return ctx;
}

/** For API routes. */
export function coachUnauthorized(): NextResponse {
  return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
}
