import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { requireStaffApi, can, logAccess, isSuperadmin, type Staff } from '@/lib/staffAuth';
import { MailError } from '@/lib/mailer';
import { saveLoginEmails } from '@/lib/loginEmails';
import { sendPasswordLink, type MailUser } from '@/lib/passwordEmail';

/** Staff logins need "Manage users"; client logins need "Login links & passwords" — the same as setting the password by hand. */
async function target(req: NextRequest): Promise<{ staff: Staff; user: MailUser; body: Record<string, unknown> } | NextResponse> {
  const staff = await requireStaffApi(['users.manage', 'clients.secrets']);
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => ({})) ?? {};
  const id = String(body.user_id ?? '');
  const [user] = /^[0-9a-f-]{36}$/i.test(id)
    ? await query<MailUser & { role: string }>(`SELECT id, email, role, contact_email, cc_emails, disabled_at FROM users WHERE id = $1`, [id]) : [];
  if (!user) return NextResponse.json({ error: 'Login not found' }, { status: 404 });
  // A superadmin's mail routing and reset links are theirs alone (else: change contact email → send reset → takeover).
  if (isSuperadmin(user.email) && user.id !== staff.id) return NextResponse.json({ error: 'Only that superadmin can change their own login.' }, { status: 403 });
  if (!can(staff, user.role === 'client' ? 'clients.secrets' : 'users.manage')) {
    return NextResponse.json({ error: 'You don’t have permission to do that.' }, { status: 403 });
  }
  return { staff, user, body };
}

// Email a login its set-password ("invite") or reset link.
export async function POST(req: NextRequest) {
  const t = await target(req);
  if (t instanceof NextResponse) return t;
  const kind = t.body.kind === 'invite' ? 'invite' : 'reset';
  try {
    const to = await sendPasswordLink(t.user, kind, t.staff.email);
    await logAccess(t.staff, t.user, 'login_email', { kind, to });
    return NextResponse.json({ ok: true, to });
  } catch (e) {
    if (e instanceof MailError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

// Set where mail for a login goes ('' = the login email itself) and who is CC'd.
export async function PATCH(req: NextRequest) {
  const t = await target(req);
  if (t instanceof NextResponse) return t;
  try {
    const saved = await saveLoginEmails(t.user, { contactEmail: t.body.contact_email, cc: t.body.cc_emails ?? t.user.cc_emails });
    await logAccess(t.staff, t.user, 'contact_email', { to: saved.contactEmail, cc: saved.cc });
    return NextResponse.json({ ok: true, contact_email: saved.contactEmail, cc_emails: saved.cc });
  } catch (e) {
    if (e instanceof MailError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
