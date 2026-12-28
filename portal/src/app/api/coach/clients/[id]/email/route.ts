import { NextRequest, NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized } from '@/lib/coachAuth';
import { assertCoachOwnsClient } from '@/lib/coach/scope';
import { query } from '@/lib/db';
import { loadStaff, can, logAccess, type Staff } from '@/lib/staffAuth';
import { deliveryAddress, getEmailSettings, MailError } from '@/lib/mailer';
import { saveLoginEmails } from '@/lib/loginEmails';

const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };
interface Row { id: string; email: string; contact_email: string | null; cc_emails: string[] }

// Same gate as the auto-login link: password links go to these addresses, so
// changing them is login access. Coaches: their own clients. Other staff:
// "Login links & passwords".
async function target(clientId: string): Promise<{ staff: Staff; user: Row } | NextResponse> {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  const staff = await loadStaff(ctx.session.user.id);
  if (!staff) return coachUnauthorized();
  if (ctx.isAdmin && !can(staff, 'clients.secrets')) return NextResponse.json({ error: 'You don’t have permission to do that.' }, { status: 403 });
  if (!(await assertCoachOwnsClient(ctx, clientId))) return NextResponse.json({ error: 'Client not found' }, { status: 404 });
  const [user] = await query<Row>(
    `SELECT u.id, u.email, u.contact_email, u.cc_emails FROM client_users cu JOIN users u ON u.id = cu.user_id
     WHERE cu.client_id = $1 AND u.role = 'client' ORDER BY u.created_at LIMIT 1`, [clientId]);
  if (!user) return NextResponse.json({ error: 'This client has no login yet.' }, { status: 404 });
  return { staff, user };
}

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const t = await target(params.id);
  if (t instanceof NextResponse) return t;
  const { blockedDomains } = await getEmailSettings();
  return NextResponse.json({
    loginEmail: t.user.email, contactEmail: t.user.contact_email || '', cc: t.user.cc_emails,
    loginIsInbox: 'to' in deliveryAddress(t.user.email, null, blockedDomains),
  }, NO_STORE);
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const t = await target(params.id);
  if (t instanceof NextResponse) return t;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  try {
    const saved = await saveLoginEmails(t.user, { contactEmail: body.contactEmail, cc: body.cc });
    await logAccess(t.staff, t.user, 'contact_email', { to: saved.contactEmail, cc: saved.cc });
    return NextResponse.json(saved, NO_STORE);
  } catch (e) {
    if (e instanceof MailError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
