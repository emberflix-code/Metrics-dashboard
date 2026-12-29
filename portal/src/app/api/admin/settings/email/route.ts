import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { requireStaffApi, logAccess, isSuperadmin } from '@/lib/staffAuth';
import { EMAIL_RE, getEmailSettings, MailError, recentEmails, renderEmail, saveEmailSettings, sendMail } from '@/lib/mailer';

// "Manage users & access", not "tokens": whoever controls the mail server
// could read password links, which is the same power as setting passwords.
const PERM = 'users.manage' as const;
const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

// Changing the mail server is superadmin-only (SUPERADMIN_EMAILS), and never
// while viewing as someone: whoever runs the mail server receives every
// password link, so with "Manage users" alone an admin could reset a
// superadmin's password through their own server and take that login.
async function canEditSettings(email: string): Promise<boolean> {
  if (!isSuperadmin(email)) return false;
  const session = await getServerSession(authOptions).catch(() => null);
  return !!session && !session.user.impersonatedBy;
}

async function refuseUnlessSuperadmin(email: string): Promise<NextResponse | null> {
  if (!await canEditSettings(email)) {
    console.warn('[SECURITY] email settings change refused', JSON.stringify({ user: email }));
    return NextResponse.json({ error: 'Only superadmins can change the email settings.' }, { status: 403 });
  }
  return null;
}

export async function GET() {
  const staff = await requireStaffApi(PERM);
  if (staff instanceof NextResponse) return staff;
  const [settings, log] = await Promise.all([getEmailSettings(), recentEmails()]);
  const canEdit = await canEditSettings(staff.email);
  return NextResponse.json({ settings, log, me: staff.email, canEdit }, NO_STORE);
}

export async function PUT(req: NextRequest) {
  const staff = await requireStaffApi(PERM);
  if (staff instanceof NextResponse) return staff;
  const refused = await refuseUnlessSuperadmin(staff.email);
  if (refused) return refused;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  try {
    await saveEmailSettings(body, staff.email);
  } catch (e) {
    if (e instanceof MailError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
  const settings = await getEmailSettings();
  await logAccess(staff, { id: null, email: '' }, 'email_settings', { host: settings.host, username: settings.username, from: settings.fromEmail, enabled: settings.enabled, blockedDomains: settings.blockedDomains, passwordChanged: !!body.password });
  return NextResponse.json({ settings }, NO_STORE);
}

// Send a test email with the saved settings.
export async function POST(req: NextRequest) {
  const staff = await requireStaffApi(PERM);
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => null);
  const to = String(body?.to ?? '').trim();
  if (!EMAIL_RE.test(to)) return NextResponse.json({ error: 'Enter an address to send the test to.' }, { status: 400 });
  const mail = renderEmail({ heading: 'Email is working', lines: ['This is a test from the GMN Ads Portal. Login and password emails will come from this address.'], footer: [`Sent by ${staff.email}`] });
  try {
    await sendMail({ to, kind: 'test', subject: 'GMN Ads Portal test email', ...mail, actorEmail: staff.email });
  } catch (e) {
    if (e instanceof MailError) return NextResponse.json({ error: e.message }, { status: 502 });
    throw e;
  }
  return NextResponse.json({ ok: true });
}
