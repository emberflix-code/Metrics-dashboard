import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { requireStaffApi, can, logAccess, type Staff } from '@/lib/staffAuth';
import { EMAIL_RE, MailError } from '@/lib/mailer';
import { sendPasswordLink, type MailUser } from '@/lib/passwordEmail';

/** Staff logins need "Manage users"; client logins need "Login links & passwords" — the same as setting the password by hand. */
async function target(req: NextRequest): Promise<{ staff: Staff; user: MailUser; body: Record<string, unknown> } | NextResponse> {
  const staff = await requireStaffApi(['users.manage', 'clients.secrets']);
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => ({})) ?? {};
  const id = String(body.user_id ?? '');
  const [user] = /^[0-9a-f-]{36}$/i.test(id)
    ? await query<MailUser & { role: string }>(`SELECT id, email, role, contact_email, disabled_at FROM users WHERE id = $1`, [id]) : [];
  if (!user) return NextResponse.json({ error: 'Login not found' }, { status: 404 });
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

// Set where mail for a login goes ('' = the login email itself).
export async function PATCH(req: NextRequest) {
  const t = await target(req);
  if (t instanceof NextResponse) return t;
  const contact = String(t.body.contact_email ?? '').trim().toLowerCase();
  if (contact && (!EMAIL_RE.test(contact) || contact.length > 254)) return NextResponse.json({ error: 'Enter a valid email.' }, { status: 400 });
  await query(`UPDATE users SET contact_email = $1 WHERE id = $2`, [contact || null, t.user.id]);
  // Links already emailed went to the old address.
  await query(`UPDATE password_reset_tokens SET expires_at = NOW() WHERE user_id = $1 AND used_at IS NULL AND expires_at > NOW()`, [t.user.id]);
  await logAccess(t.staff, t.user, 'contact_email', { to: contact });
  return NextResponse.json({ ok: true, contact_email: contact });
}
