// Staff permission catalog — shared by the server checks (lib/staffAuth.ts)
// and the Users & Access page. Plain module so client components can import it.
//
// Every staff login (role admin / coach / marketer) has a set of these.
// users.permissions NULL means "the role's defaults" (ROLE_DEFAULTS), so
// existing logins behave exactly as before until someone edits them.
// Client logins never have permissions; their scope is client_users.

export const PERMISSIONS = [
  { key: 'clients.view', group: 'Clients', label: 'View clients', help: 'Client list and each client’s settings page (read-only without Edit).' },
  { key: 'clients.edit', group: 'Clients', label: 'Edit client settings', help: 'Campaign filter, sheets, GHL, Google Ads, CPA/LTV, dashboard features, coach, budget, active/rollup.' },
  { key: 'clients.accounts', group: 'Clients', label: 'Assign ad accounts', help: 'Change which Meta ad accounts a client sees.' },
  { key: 'clients.create', group: 'Clients', label: 'Create clients', help: 'Add new client dashboards and their logins.' },
  { key: 'clients.secrets', group: 'Client access', label: 'Login links & passwords', help: 'See/rotate client auto-login links and reset client passwords. Treat as password access.' },
  { key: 'clients.impersonate', group: 'Client access', label: 'Open dashboard as client', help: '“View dashboard” from the admin client page.' },
  { key: 'sync.run', group: 'Data', label: 'Run syncs', help: 'Start Meta / Google syncs and backfills for a client.' },
  { key: 'overview.view', group: 'Admin pages', label: 'Agency Overview', help: 'Agency-wide numbers page (calls Meta and GHL live).' },
  { key: 'monitoring.view', group: 'Admin pages', label: 'Monitoring', help: 'Config and sync health page.' },
  { key: 'messages.view', group: 'Admin pages', label: 'Messaging logs', help: 'Read the texts, calls and emails between every club and its leads and members. Private conversations: give it only to people who work leads.' },
  { key: 'settings.tokens', group: 'Admin pages', label: 'BM & page tokens', help: 'Add/change Business Manager connections and the Page token.' },
  { key: 'coach.view', group: 'Other areas', label: 'Coach board', help: 'Coach logins see their own clients; anyone else sees every client.' },
  { key: 'marketer.view', group: 'Other areas', label: 'Marketer module', help: '/marketer pages and their data.' },
  { key: 'marketing_log.publish', group: 'Other areas', label: 'Approve changes for clients', help: 'In the marketing log, approve which Meta changes a client may see (with the wording they see) or keep them internal. Nothing reaches a client without this.' },
  { key: 'creative_tags.edit', group: 'Other areas', label: 'Tag creatives', help: 'Set theme / UGC tags on creatives (from a dashboard opened as the client, or the marketer module).' },
  { key: 'users.manage', group: 'Users', label: 'Manage users & access', help: 'This page, plus coach and marketer logins in Settings. Can grant any permission, including to themselves.' },
] as const;

export type Permission = typeof PERMISSIONS[number]['key'];
export const ALL_PERMISSIONS: Permission[] = PERMISSIONS.map(p => p.key);
const KNOWN = new Set<string>(ALL_PERMISSIONS);

export type StaffRole = 'admin' | 'coach' | 'marketer';
export const STAFF_ROLES: StaffRole[] = ['admin', 'coach', 'marketer'];

export const ROLE_DEFAULTS: Record<StaffRole, Permission[]> = {
  admin: ALL_PERMISSIONS,
  coach: ['coach.view'],
  // Marketers have always been able to tag creatives from the asset library.
  // Coach board (every client) and its "Open dashboard" since 2026-12-29.
  marketer: ['marketer.view', 'creative_tags.edit', 'coach.view', 'clients.impersonate'],
};

/**
 * What each login type can hold at most. Coach logins are scoped to their own
 * clients only on the coach board; every admin route is agency-wide, so a
 * coach can never hold those permissions (make a Staff login instead).
 */
export const ROLE_ALLOWED: Record<StaffRole, Permission[]> = {
  admin: ALL_PERMISSIONS,
  coach: ['coach.view'],
  marketer: ALL_PERMISSIONS,
};

/** Effective permissions: the stored list (clamped to the role), or the role's defaults when none is stored. */
export function effectivePermissions(role: string, stored: string[] | null | undefined): Permission[] {
  const allowed = ROLE_ALLOWED[role as StaffRole] ?? [];
  if (stored == null) return ROLE_DEFAULTS[role as StaffRole] ?? [];
  return stored.filter((p): p is Permission => KNOWN.has(p) && allowed.includes(p as Permission));
}

/** Known keys only, de-duplicated, catalog order. */
export function sanitizePermissions(v: unknown): Permission[] {
  if (!Array.isArray(v)) return [];
  const s = new Set(v.filter(x => typeof x === 'string'));
  return ALL_PERMISSIONS.filter(p => s.has(p));
}

/** Admin-area pages in nav order, with the permission each needs. */
export const ADMIN_PAGES: { href: string; perm: Permission | Permission[] }[] = [
  { href: '/admin', perm: 'clients.view' },
  { href: '/admin/overview', perm: 'overview.view' },
  { href: '/admin/client-check', perm: 'clients.view' },
  { href: '/admin/notifications', perm: 'clients.view' },
  { href: '/admin/leads-check', perm: 'overview.view' },
  { href: '/admin/booking-calendars', perm: 'clients.edit' },
  { href: '/admin/monitoring', perm: 'monitoring.view' },
  { href: '/admin/tech-logs', perm: 'monitoring.view' },
  { href: '/admin/message-logs', perm: 'messages.view' },
  { href: '/admin/previews', perm: 'sync.run' },
  { href: '/admin/settings', perm: ['settings.tokens', 'users.manage'] },
  { href: '/admin/users', perm: 'users.manage' },
  { href: '/admin/activity', perm: 'users.manage' },
];

export function hasAny(perms: readonly string[], need: Permission | Permission[]): boolean {
  return (Array.isArray(need) ? need : [need]).some(p => perms.includes(p));
}

/** Where marketers land: the logs load fast, the /marketer overview is heavy. */
export const MARKETER_HOME = '/admin/marketing-logs';

/** Where a staff login lands: the first area it may open, or null for none. */
export function homeFor(perms: readonly string[]): string | null {
  for (const p of ADMIN_PAGES) if (hasAny(perms, p.perm)) return p.href;
  if (perms.includes('marketer.view')) return MARKETER_HOME;
  if (perms.includes('coach.view')) return '/coach';
  return null;
}
