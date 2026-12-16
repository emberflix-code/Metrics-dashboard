import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { cleanPath, recordActivity } from '@/lib/activity';

// Page view / presence ping from ActivityTracker (app/providers.tsx) for the
// admin Activity page. Signed-in sessions only; path only (no query string).
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  // Signed out (login page, public report pages): nothing to record, and no 401 noise in the logs.
  if (!session?.user?.id) return new NextResponse(null, { status: 204 });

  const body = await req.json().catch(() => ({}));
  const path = cleanPath(body?.path);
  if (!path) return NextResponse.json({ error: 'Bad path' }, { status: 400 });
  const kind = body?.kind === 'view' ? 'view' : 'ping';

  // On Railway x-real-ip is the visitor; the last x-forwarded-for hop is Railway's proxy (see lib/loginThrottle.ts).
  const ip = (req.headers.get('x-real-ip') || (req.headers.get('x-forwarded-for') || '').split(',')[0]).trim().slice(0, 64) || null;
  const u = session.user;
  await recordActivity(
    {
      userId: u.id,
      email: u.email ?? '',
      role: u.role,
      clientId: u.clientId ?? null,
      actingEmail: u.impersonatedBy?.email ?? null,
    },
    kind, path, ip, req.headers.get('user-agent')
  ).catch(err => console.error('[activity] record failed', err instanceof Error ? err.message : err));
  return NextResponse.json({ ok: true });
}
