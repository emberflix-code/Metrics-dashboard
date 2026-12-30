import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { getToken, type JWT } from 'next-auth/jwt';
import { authOptions } from '@/lib/auth';
import { query } from '@/lib/db';
import { setSessionCookie } from '@/lib/impersonation';
import { forgetSessionRows } from '@/lib/sessionGuard';
import bcrypt from 'bcryptjs';

interface UserRow {
  password_hash: string;
}

// Wrong "current password" guesses allowed per login in 15 minutes: a stolen
// session can't brute-force its way to changing the password.
const MAX_WRONG = 5;

export async function PATCH(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  // "View as" signs in as someone else's login: never change their password.
  if (session.user.impersonatedBy) {
    return NextResponse.json({ error: 'You are viewing as someone else. Go back to your own login to change your password.' }, { status: 403 });
  }

  const { current_password, new_password } = await req.json().catch(() => ({}));
  if (typeof current_password !== 'string' || typeof new_password !== 'string') {
    return NextResponse.json({ error: 'current_password and new_password are required' }, { status: 400 });
  }
  if (new_password.length < 12) {
    return NextResponse.json({ error: 'New password must be at least 12 characters.' }, { status: 400 });
  }

  const key = `pwcheck:${session.user.id}`;
  const [fails] = await query<{ n: string }>(
    `SELECT count(*) AS n FROM login_attempts WHERE email = $1 AND NOT success AND at > now() - interval '15 minutes'`, [key]
  ).catch(() => [] as { n: string }[]);
  if (Number(fails?.n ?? 0) >= MAX_WRONG) {
    console.warn('[SECURITY] password change throttled', JSON.stringify({ user: session.user.email }));
    return NextResponse.json({ error: 'Too many wrong attempts. Try again in 15 minutes.' }, { status: 429 });
  }

  const [user] = await query<UserRow>('SELECT password_hash FROM users WHERE id = $1', [session.user.id]);
  if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 });

  const valid = await bcrypt.compare(current_password, user.password_hash);
  if (!valid) {
    await query(`INSERT INTO login_attempts (email, ip, success) VALUES ($1, '', false)`, [key]).catch(() => {});
    return NextResponse.json({ error: 'Current password is incorrect.' }, { status: 400 });
  }

  const hash = await bcrypt.hash(new_password, 12);
  // The users trigger bumps session_version: every other session of this
  // login (other browsers, a stolen cookie) is signed out.
  await query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, session.user.id]);
  forgetSessionRows(session.user.id);

  // Keep this browser signed in with a session for the new version.
  const res = NextResponse.json({ ok: true });
  const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
  if (token) {
    const claims = { ...token } as JWT & { exp?: number; iat?: number; jti?: string };
    delete claims.exp; delete claims.iat; delete claims.jti;
    await setSessionCookie(res, claims, 30 * 24 * 60 * 60);
  }
  return res;
}
