import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi, isSuperadmin, logAccess, type Staff } from '@/lib/staffAuth';
import { listQaPeople } from '@/lib/marketingQa';
import { MailError } from '@/lib/mailer';
import { buildQaReminder, getQaReminder, saveQaReminder, sendQaReminderNow } from '@/lib/qaReminder';

const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

async function superadminOnly(): Promise<Staff | NextResponse> {
  const staff = await requireStaffApi('marketer.view');
  if (staff instanceof NextResponse) return staff;
  if (!isSuperadmin(staff.email)) return NextResponse.json({ error: 'Only a superadmin can manage the QA reminder.' }, { status: 403 });
  return staff;
}
const fail = (e: unknown) => {
  if (e instanceof MailError) return NextResponse.json({ error: e.message }, { status: 400 });
  console.error('[QA-REMINDER]', e);
  return NextResponse.json({ error: 'Something went wrong. Try again.' }, { status: 500 });
};

// Daily QA reminder email: settings, preview, send now. See lib/qaReminder.ts.
export async function GET() {
  const staff = await superadminOnly();
  if (staff instanceof NextResponse) return staff;
  try {
    const [settings, p, people] = await Promise.all([getQaReminder(), buildQaReminder(), listQaPeople()]);
    return NextResponse.json({ settings, people: people.map(({ id, email, checker, exempt }) => ({ id, email, checker, exempt })), preview: { pending: p.pending, leftOut: p.leftOut, to: p.to, cc: p.cc, skipped: p.skipped, subject: p.subject, text: p.text } }, NO_STORE);
  } catch (e) { return fail(e); }
}

export async function PUT(req: NextRequest) {
  const staff = await superadminOnly();
  if (staff instanceof NextResponse) return staff;
  try {
    const b = await req.json().catch(() => ({}));
    await saveQaReminder(b, staff.email);
    const [s, people] = await Promise.all([getQaReminder(), listQaPeople()]);
    await logAccess(staff, { id: null, email: '' }, 'qa_reminder_saved', { enabled: s.enabled, sendTime: s.sendTime, weekdaysOnly: s.weekdaysOnly, cc: s.cc, includeOmega: s.includeOmega, includeUnmatched: s.includeUnmatched, issueCc: s.issueCc,
      checkers: people.filter(p => p.checker).map(p => p.email), noCheckNeeded: people.filter(p => p.exempt).map(p => p.email) });
    return NextResponse.json({ ok: true });
  } catch (e) { return fail(e); }
}

export async function POST() {
  const staff = await superadminOnly();
  if (staff instanceof NextResponse) return staff;
  try {
    const r = await sendQaReminderNow(staff.email);
    await logAccess(staff, { id: null, email: '' }, 'qa_reminder_sent', { result: r.result });
    return NextResponse.json(r);
  } catch (e) { return fail(e); }
}
