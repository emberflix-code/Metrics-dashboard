import { NextRequest, NextResponse } from 'next/server';
import { logAccess } from '@/lib/staffAuth';
import { deliveryAddress, getEmailSettings, MailError } from '@/lib/mailer';
import { saveLoginEmails } from '@/lib/loginEmails';
import { clientEmailTarget } from '@/lib/coach/clientEmail';

const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const t = await clientEmailTarget(params.id);
  if (t instanceof NextResponse) return t;
  const { blockedDomains } = await getEmailSettings();
  return NextResponse.json({
    loginEmail: t.user.email, contactEmail: t.user.contact_email || '', cc: t.user.cc_emails,
    loginIsInbox: 'to' in deliveryAddress(t.user.email, null, blockedDomains),
  }, NO_STORE);
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const t = await clientEmailTarget(params.id);
  if (t instanceof NextResponse) return t;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  try {
    // { accept } = one suggestion taken from the board: added to what's stored,
    // so a board opened earlier can't undo someone else's change.
    const add = body.accept ? String(body.accept.email ?? '').trim().toLowerCase() : '';
    if (body.accept && !add) throw new MailError('No email to add.');
    const input = !body.accept ? { contactEmail: body.contactEmail, cc: body.cc }
      : body.accept.as === 'main' ? { contactEmail: add, cc: t.user.cc_emails }
      : { contactEmail: t.user.contact_email, cc: [...t.user.cc_emails, add] };
    const saved = await saveLoginEmails(t.user, input);
    await logAccess(t.staff, t.user, 'contact_email', { to: saved.contactEmail, cc: saved.cc });
    const own = deliveryAddress(t.user.email, null, (await getEmailSettings()).blockedDomains);
    return NextResponse.json({ ...saved, main: saved.contactEmail || ('to' in own ? own.to : '') }, NO_STORE);
  } catch (e) {
    if (e instanceof MailError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
