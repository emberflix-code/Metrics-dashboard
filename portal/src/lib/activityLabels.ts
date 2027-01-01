// Plain-English names for app paths and user agents, for the admin Activity
// page. Plain module (no server imports) so the client component can use it.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ADMIN_PAGES: Record<string, string> = {
  '/admin': 'Admin · Clients list',
  '/admin/overview': 'Admin · Agency Overview',
  '/admin/monitoring': 'Admin · Monitoring',
  '/admin/tech-logs': 'Admin · Tech logs',
  '/admin/message-logs': 'Admin · Messaging logs',
  '/admin/client-check': 'Admin · Client check',
  '/admin/notifications': 'Admin · Notifications',
  '/admin/build-dashboard': 'Admin · Build dashboard',
  '/admin/booking-calendars': 'Admin · Booking calendars',
  '/admin/previews': 'Admin · Blurry previews',
  '/admin/settings': 'Admin · Settings',
  '/admin/users': 'Admin · Users & Access',
  '/admin/activity': 'Admin · Activity',
  '/admin/marketing-logs': 'Admin · Marketing logs',
  '/admin/clients/new': 'Admin · New client',
};

/**
 * Label for a path. `dashboardClient` = the client whose dashboard a client
 * session shows; `clientNames` resolves /admin/clients/<id>.
 */
export function pageLabel(path: string, dashboardClient: string | null, clientNames: Record<string, string>): string {
  const p = path.replace(/\/+$/, '') || '/';
  if (ADMIN_PAGES[p]) return ADMIN_PAGES[p];
  const m = p.match(/^\/admin\/clients\/([^/]+)(\/.*)?$/);
  if (m && UUID.test(m[1])) return `Admin · Client settings: ${clientNames[m[1].toLowerCase()] ?? 'unknown client'}${m[2] ? ` (${m[2].slice(1)})` : ''}`;
  if (p.startsWith('/admin/')) return `Admin · ${p.slice(7)}`;
  const who = dashboardClient ?? 'unknown client';
  if (p === '/dashboard') return `Dashboard (Meta) · ${who}`;
  if (p === '/dashboard/google') return `Dashboard (Google) · ${who}`;
  if (p === '/dashboard/chatgpt') return `Dashboard (ChatGPT Ads) · ${who}`;
  if (p.startsWith('/dashboard/')) return `Dashboard · ${p.slice(11)} · ${who}`;
  if (p === '/oauth/authorize') return 'Connect Claude';
  if (p === '/coach') return 'Coach board';
  if (p === '/coach/fulfillment-sheet') return 'Fulfillment sheet';
  if (p === '/coach/gmn-fulfillment') return 'GMN Fulfillment dashboard';
  if (p === '/coach/scorecard') return 'Client’s Weekly Scorecard';
  if (p === '/coach/coach-scorecard') return 'Coach’s Weekly Scorecard';
  if (p === '/coach/revenue') return 'Revenue';
  if (p.startsWith('/coach/')) return `Coach board · ${p.slice(7)}`;
  if (p === '/marketer') return 'Marketer';
  if (p.startsWith('/marketer/')) return `Marketer · ${p.slice(10)}`;
  if (p.startsWith('/report/')) return 'Shared report page';
  return p;
}

/** "Mac · Chrome", "iPhone · Safari", … from a user-agent string. */
export function deviceLabel(ua: string | null | undefined): string {
  if (!ua) return 'unknown device';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : 'other';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
    : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'other browser';
  return `${os} · ${browser}`;
}
