import { NextRequest, NextResponse } from 'next/server';
import { EMAIL_RE } from '@/lib/mailer';
import { requestPasswordReset } from '@/lib/passwordEmail';

// Public. Answers identically, and without waiting for the lookup or the
// send, so neither the reply nor its timing reveals which emails have a login.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const email = String(body?.email ?? '').toLowerCase().trim();
  if (!EMAIL_RE.test(email) || email.length > 254) return NextResponse.json({ error: 'Enter a valid email.' }, { status: 400 });
  requestPasswordReset(email).catch(e => console.error('[MAIL] reset request failed', e));
  return NextResponse.json({ ok: true });
}
