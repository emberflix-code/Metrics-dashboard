import { NextRequest, NextResponse } from 'next/server';
import { randomBytes } from 'crypto';
import { query } from '@/lib/db';
import { requireStaffApi, logAccess, isSuperadmin } from '@/lib/staffAuth';
import { MailError } from '@/lib/mailer';
import { credentialsMessage, sendCredentials, type MailUser } from '@/lib/passwordEmail';

// "Send credentials" for marketing specialists and coaches (Settings): an
// auto-login link and/or a set-password link, emailed to the login's inbox
// (contact email first) or returned as text to paste into Slack. Needs
// "Manage users" — the same as generating the link or setting the password.
const ROLES = ['marketer', 'coach', 'admin'];

export async function POST(req: NextRequest) {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => ({})) ?? {};
  const id = String(body.user_id ?? '');
  const autoLogin = body.auto_login === true;
  const setPassword = body.set_password === true;
  const deliver = body.deliver === 'copy' ? 'copy' : 'email';
  if (!autoLogin && !setPassword) return NextResponse.json({ error: 'Pick at least one link to send.' }, { status: 400 });
  const [user] = /^[0-9a-f-]{36}$/i.test(id)
    ? await query<MailUser & { role: string; auto_login_token: string | null }>(
        `SELECT id, email, role, contact_email, disabled_at, auto_login_token FROM users WHERE id = $1 AND role = ANY($2)`, [id, ROLES])
    : [];
  if (!user) return NextResponse.json({ error: 'Login not found' }, { status: 404 });
  if (isSuperadmin(user.email) && user.id !== staff.id) return NextResponse.json({ error: 'Only that superadmin can send their own login details.' }, { status: 403 });

  try {
    // Reuse the existing link (Rotate is a separate, deliberate action); make one if there is none.
    let token = user.auto_login_token;
    if (autoLogin && !token) {
      token = randomBytes(32).toString('hex');
      await query(`UPDATE users SET auto_login_token = $1 WHERE id = $2 AND auto_login_token IS NULL`, [token, user.id]);
      const [row] = await query<{ auto_login_token: string }>(`SELECT auto_login_token FROM users WHERE id = $1`, [user.id]);
      token = row.auto_login_token;
      await logAccess(staff, user, 'login_link_rotated', { via: 'send_credentials' });
    }
    const opts = { autoLogin: autoLogin ? token! : undefined, setPassword };
    if (deliver === 'copy') {
      const { text } = await credentialsMessage(user, opts, staff.email);
      await logAccess(staff, user, 'credentials', { via: 'copy', auto_login: autoLogin, set_password: setPassword });
      return NextResponse.json({ ok: true, text }, { headers: { 'Cache-Control': 'no-store' } });
    }
    const to = await sendCredentials(user, opts, staff.email);
    await logAccess(staff, user, 'credentials', { via: 'email', to, auto_login: autoLogin, set_password: setPassword });
    return NextResponse.json({ ok: true, to });
  } catch (e) {
    if (e instanceof MailError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
