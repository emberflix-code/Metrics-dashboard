import { withAuth, type NextRequestWithAuth } from 'next-auth/middleware';
import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';
import { MARKETER_HOME } from './lib/permissions';

const authMiddleware = withAuth(
  function middleware(req) {
    const { token } = req.nextauth;
    const { pathname } = req.nextUrl;
    const role = token?.role;

    // Admin trying to access client area — redirect to admin
    if (pathname.startsWith('/dashboard') && role === 'admin') {
      return NextResponse.redirect(new URL('/admin', req.url));
    }

    // Client trying to access admin, marketer or coach area — redirect to
    // dashboard. Also covers a coach/admin who is viewing a client (that
    // session's role is 'client'): they go back via the banner, not by URL.
    if ((pathname.startsWith('/admin') || pathname.startsWith('/marketer') || pathname.startsWith('/coach')) && role === 'client') {
      return NextResponse.redirect(new URL('/dashboard', req.url));
    }

    // Staff logins (admin / coach / marketer) may open /admin, /coach and
    // /marketer: what each one actually gets is decided server-side from its
    // permissions (lib/staffAuth.ts), which redirect to the login's own home
    // when it lacks access. Client dashboards are reached only through
    // "View dashboard", never by URL.
    if (pathname.startsWith('/dashboard') && role === 'marketer') {
      return NextResponse.redirect(new URL(MARKETER_HOME, req.url));
    }
    if (pathname.startsWith('/dashboard') && role === 'coach') {
      return NextResponse.redirect(new URL('/coach', req.url));
    }

    return NextResponse.next();
  },
  {
    callbacks: {
      // Only allow through if a valid session exists
      authorized: ({ token }) => !!token,
    },
  }
);

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Hosts this app is served from: NEXTAUTH_URL plus the Host the proxy saw. */
function allowedHosts(req: NextRequest): Set<string> {
  const hosts = new Set<string>();
  try {
    if (process.env.NEXTAUTH_URL) hosts.add(new URL(process.env.NEXTAUTH_URL).host);
  } catch { /* ignore malformed env */ }
  const fwd = req.headers.get('x-forwarded-host');
  if (fwd) hosts.add(fwd.split(',')[0].trim());
  const host = req.headers.get('host');
  if (host) hosts.add(host);
  return hosts;
}

/**
 * CSRF guard for /api writes. Session cookies are SameSite=None in prod (the
 * app is embedded in GHL iframes), so a cross-site page could otherwise POST
 * to any API route with the user's cookie (text/plain bodies need no CORS
 * preflight and req.json() still parses them). Browsers always send Origin on
 * cross-origin POST/PATCH/PUT/DELETE, so a write whose Origin isn't this app
 * is refused. Requests with no Origin (curl, server-to-server) carry no
 * ambient browser cookie and are left to each route's own auth.
 * /api/auth/* is excluded: next-auth has its own CSRF token there.
 */
function csrfReject(req: NextRequest): NextResponse | null {
  if (SAFE_METHODS.has(req.method)) return null;
  if (req.nextUrl.pathname.startsWith('/api/auth/')) return null;
  // Browser-sent CSP violation reports; the route only logs.
  if (req.nextUrl.pathname === '/api/csp-report') return null;
  const origin = req.headers.get('origin');
  if (origin === null) return null;
  let originHost = '';
  try {
    originHost = new URL(origin).host;
  } catch { /* "null" or malformed → rejected below */ }
  if (originHost && allowedHosts(req).has(originHost)) return null;
  console.warn('[SECURITY] csrf blocked', JSON.stringify({ method: req.method, path: req.nextUrl.pathname, origin: origin.slice(0, 200) }));
  return NextResponse.json({ error: 'Cross-site request blocked' }, { status: 403 });
}

export default function middleware(req: NextRequest, event: NextFetchEvent) {
  if (req.nextUrl.pathname.startsWith('/api/')) {
    const blocked = csrfReject(req);
    if (blocked) return blocked;
    // Tell route code which address was called (route handlers can't see the
    // URL from lib code), for the Activity page's "looks automated" log
    // (lib/apiFlags.ts). Always overwritten, so a client can't forge them.
    const h = new Headers(req.headers);
    h.set('x-app-path', req.nextUrl.pathname.slice(0, 300));
    h.set('x-app-method', req.method);
    const acct = (req.nextUrl.searchParams.get('account_id') || '').replace(/^act_/i, '');
    if (/^\d{1,20}$/.test(acct)) h.set('x-app-account', acct); else h.delete('x-app-account');
    return NextResponse.next({ request: { headers: h } });
  }
  return authMiddleware(req as NextRequestWithAuth, event);
}

// Pages are session-gated here; /api routes get the CSRF check only (each
// route does its own auth). Everything else (login, report pages) is public.
export const config = {
  matcher: ['/admin/:path*', '/dashboard/:path*', '/marketer/:path*', '/coach/:path*', '/api/:path*'],
};
