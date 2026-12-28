import { NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized } from '../coachAuth';
import { assertCoachOwnsClient } from './scope';
import { query } from '../db';
import { loadStaff, can, type Staff } from '../staffAuth';

export interface ClientLogin { id: string; email: string; contact_email: string | null; cc_emails: string[] }

// Same gate as the auto-login link: password links go to these addresses, so
// changing them is login access. Coaches: their own clients. Other staff:
// "Login links & passwords".
export async function clientEmailTarget(clientId: string): Promise<{ staff: Staff; user: ClientLogin } | NextResponse> {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  const staff = await loadStaff(ctx.session.user.id);
  if (!staff) return coachUnauthorized();
  if (ctx.isAdmin && !can(staff, 'clients.secrets')) return NextResponse.json({ error: 'You don’t have permission to do that.' }, { status: 403 });
  if (!(await assertCoachOwnsClient(ctx, clientId))) return NextResponse.json({ error: 'Client not found' }, { status: 404 });
  const [user] = await query<ClientLogin>(
    `SELECT u.id, u.email, u.contact_email, u.cc_emails FROM client_users cu JOIN users u ON u.id = cu.user_id
     WHERE cu.client_id = $1 AND u.role = 'client' ORDER BY u.created_at LIMIT 1`, [clientId]);
  if (!user) return NextResponse.json({ error: 'This client has no login yet.' }, { status: 404 });
  return { staff, user };
}
