import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi, logAccess } from '@/lib/staffAuth';
import { EMAIL_RE, getEmailSettings, MailError, recentEmails, renderEmail, saveEmailSettings, sendMail } from '@/lib/mailer';

// "Manage users & access", not "tokens": whoever controls the mail server
// could read password links, which is the same power as setting passwords.
const PERM = 'users.manage' as const;
const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

export async function GET() {
  const staff = await requireStaffApi(PERM);
  if (staff instanceof NextResponse) return staff;
  const [settings, log] = await Promise.all([getEmailSettings(), recentEmails()]);
  return NextResponse.json({ settings, log, me: staff.email }, NO_STORE);
}

export async function PUT(req: NextRequest) {
  const staff = await requireStaffApi(PERM);
  if (staff instanceof NextResponse) return staff;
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
