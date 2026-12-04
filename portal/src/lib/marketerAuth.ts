// Session gate for the marketer area (/marketer pages and /api/marketer/*).
// Any staff login with the Marketer permission gets in (defaults: admins and
// marketers); clients never do. Kept separate from the per-client scope
// helpers in lib/meta.ts because a marketer session has no client_users row
// and therefore no single-client scope — the marketer module resolves its own
// agency-wide scope (see marketerScope.ts).
import type { Session } from 'next-auth';
import { redirect } from 'next/navigation';
import { NextResponse } from 'next/server';
import { getStaff, can } from './staffAuth';
import { homeFor } from './permissions';

export async function getMarketerSession(): Promise<Session | null> {
  // getStaff re-reads role/permissions/disabled from the database, so removing
  // a login or its permission takes effect immediately (JWTs live 30 days).
  const ctx = await getStaff();
  if (!ctx || !can(ctx.staff, 'marketer.view')) return null;
  return ctx.session;
}

/** For server pages: redirects to the login's own home when it lacks the Marketer permission. */
export async function requireMarketerSession(): Promise<Session> {
  const session = await getMarketerSession();
  if (!session) {
    const staff = await getStaff();
    redirect(staff ? homeFor(staff.staff.perms) ?? '/login?error=NoAccess' : '/login');
  }
  return session;
}

/** For API routes. */
export function marketerUnauthorized(): NextResponse {
  return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
}
