// Who may send a test scorecard to themselves: superadmins only. Server only.
import type { Session } from 'next-auth';
import { isSuperadmin } from '@/lib/staffAuth';

/** The real person clicking (the superadmin behind a "view as" session, else the login), when a superadmin. */
export function scorecardTestSender(session: Session): string | null {
  const email = (session.user.impersonatedBy?.email || session.user.email || '').trim().toLowerCase();
  return email && isSuperadmin(email) ? email : null;
}
