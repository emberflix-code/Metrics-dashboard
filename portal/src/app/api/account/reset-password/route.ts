import { NextRequest, NextResponse } from 'next/server';
import { checkLink, consumeLink } from '@/lib/passwordEmail';

const NO_STORE = { 'Cache-Control': 'no-store' };
const EXPIRED = 'This link has expired or was already used. Ask for a new one.';

// Public; the emailed token is the authorization. Without `password` it only
// says whose link this is.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const token = String(body?.token ?? '');
  if (!/^[\w-]{43}$/.test(token)) return NextResponse.json({ error: EXPIRED }, { status: 400, headers: NO_STORE });
  if (body.password === undefined) {
    const link = await checkLink(token);
    return link ? NextResponse.json(link, { headers: NO_STORE }) : NextResponse.json({ error: EXPIRED }, { status: 400, headers: NO_STORE });
  }
  const password = typeof body.password === 'string' ? body.password : '';
  if (password.length < 12) return NextResponse.json({ error: 'Password must be at least 12 characters.' }, { status: 400, headers: NO_STORE });
  if (!await consumeLink(token, password)) return NextResponse.json({ error: EXPIRED }, { status: 400, headers: NO_STORE });
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
