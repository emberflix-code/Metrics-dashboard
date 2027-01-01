// What a staff login can open, one tick per page or extra: shared by the server
// checks (lib/staffAuth.ts), the menu (lib/staffNav.ts) and Users & Access.
// Plain module so client components can import it.
//
// Every staff login stores its full list in users.permissions. A role
// (users.access_role) is a starting set of ticks; the list is what counts.
// Owners (SUPERADMIN_EMAILS) always have everything. A new page starts with
// owners only: add it here, and tick it for people or put it in a role.
// Client logins never have any of this; their scope is client_users.

interface Entry {
  key: string;
  group: string;
  /** A page of its own in the menu; the rest are extras inside a page. */
  page: boolean;
  label: string;
  help: string;
  /** Ticked along with this one: it doesn't work without it. */
  needs?: string;
  /** Coach logins can have it too; they only see their own clients there. */
  coach?: true;
  /** Only an owner can give or take it. */
  ownerGives?: true;
}

export const PERMISSIONS = [
  { key: 'clients.view', group: 'Clients', page: true, label: 'Clients', help: 'The client list and each client’s settings, to look at.' },
  { key: 'clients.edit', group: 'Clients', page: false, needs: 'clients.view', label: 'Change client settings', help: 'Campaign filter, sheets, GHL, Google Ads, coach, budget, active or off. Also opens Booking calendars.' },
  { key: 'clients.accounts', group: 'Clients', page: false, needs: 'clients.view', label: 'Assign ad accounts', help: 'Pick which Meta ad accounts a client sees.' },
  { key: 'clients.create', group: 'Clients', page: false, needs: 'clients.view', label: 'Add clients', help: 'Make new client dashboards and their logins.' },
  { key: 'build_dashboard', group: 'Clients', page: false, needs: 'clients.view', label: 'Build from monday.com', help: 'The Build dashboard page, and Connect GHL. Also needs “Add clients” or “Change client settings”.' },
  { key: 'clients.secrets', group: 'Clients', page: false, needs: 'clients.view', label: 'Client login links and passwords', help: 'See and replace client login links, and reset client passwords. Works like having their password.' },
  { key: 'clients.impersonate', group: 'Clients', page: false, label: 'Open a client’s dashboard', help: 'The “View dashboard” buttons.' },
  { key: 'sync.run', group: 'Clients', page: false, label: 'Run syncs', help: 'Start Meta and Google data refills for a client or the marketing pages. Also opens Blurry previews, from Monitoring.' },
  { key: 'client_check', group: 'Clients', page: true, needs: 'clients.view', label: 'Client check', help: 'Active clients on monday.com next to the dashboards here.' },
  { key: 'notifications', group: 'Clients', page: true, needs: 'clients.view', label: 'Notifications', help: 'The bell: clients with no dashboard, ads no dashboard shows, numbers on monday.com that don’t match.' },
  { key: 'coach.view', group: 'Performance', page: true, coach: true, label: 'Coach board', help: 'Every client’s numbers. Coaches only see their own clients.' },
  { key: 'forecast', group: 'Performance', page: false, needs: 'coach.view', coach: true, label: 'Lead forecast', help: 'The forecast columns and panel on the Coach board.' },
  { key: 'fulfillment_sheet', group: 'Performance', page: true, needs: 'coach.view', coach: true, label: 'Fulfillment sheet', help: 'Clubs by cost per lead, from monday.com.' },
  { key: 'gmn_fulfillment', group: 'Performance', page: true, needs: 'coach.view', coach: true, label: 'GMN Fulfillment', help: 'Spend, leads and cost per lead counted from our own data.' },
  { key: 'scorecard', group: 'Performance', page: true, needs: 'coach.view', coach: true, label: 'Client’s Weekly Scorecard', help: 'Each club’s week, and the chart icon on the Coach board.' },
  { key: 'scorecard_notes', group: 'Performance', page: false, needs: 'scorecard', coach: true, label: 'Write scorecard notes', help: 'A note per club per week, shown at the top of the owner email.' },
  { key: 'revenue', group: 'Performance', page: true, needs: 'coach.view', coach: true, ownerGives: true, label: 'Revenue and Coach’s Weekly Scorecard', help: 'Company revenue, churn and lifetime value. Coaches only see their own clients.' },
  { key: 'marketer.view', group: 'Marketing', page: true, label: 'Marketing pages', help: 'Marketing logs, QA checks, Marketing overview (with Alerts and Targeting) and Assets (with Fatigue).' },
  { key: 'marketing_log.publish', group: 'Marketing', page: false, needs: 'marketer.view', label: 'Approve changes for clients', help: 'Choose which Meta changes a client may see. Nothing reaches a client without this.' },
  { key: 'creative_tags.edit', group: 'Marketing', page: false, label: 'Tag creatives', help: 'Set theme and UGC tags on creatives.' },
  { key: 'overview.view', group: 'Checks', page: true, label: 'Leads check', help: 'Each club’s GHL leads next to its leads sheet.' },
  { key: 'tech_logs', group: 'Checks', page: true, label: 'Tech logs', help: 'What changed in each club’s GHL account, and alerts when leads stop.' },
  { key: 'messages.view', group: 'Checks', page: true, label: 'Messaging logs', help: 'Texts, calls and emails between clubs and their leads. Private conversations: only for people who work leads.' },
  { key: 'monitoring.view', group: 'Checks', page: true, label: 'Monitoring', help: 'Setup and sync health.' },
  { key: 'seasonality', group: 'Checks', page: true, label: 'Seasonality', help: 'Each club’s numbers per month, which the forecast is built from.' },
  { key: 'settings.tokens', group: 'Settings', page: true, label: 'Settings', help: 'Meta Business Managers, the Page token and the monday.com token.' },
  { key: 'users.manage', group: 'Settings', page: true, ownerGives: true, label: 'Users & Access and Activity', help: 'This page, staff logins, the outgoing email, and what everyone opened.' },
] as const satisfies readonly Entry[];

export type Permission = typeof PERMISSIONS[number]['key'];
export const ALL_PERMISSIONS: Permission[] = PERMISSIONS.map(p => p.key);
export const ENTRY = new Map<string, Entry>(PERMISSIONS.map(p => [p.key, p]));
export const GROUPS = Array.from(new Set(PERMISSIONS.map(p => p.group)));

/** The login type, kept in the session: coaches are limited to their own clients, the other two aren't. */
export type StaffRole = 'admin' | 'coach' | 'marketer';
export const STAFF_ROLES: StaffRole[] = ['admin', 'coach', 'marketer'];

export const isAllowed = (type: StaffRole, key: string): boolean => type !== 'coach' || !!ENTRY.get(key)?.coach;

const BOARD: Permission[] = ['coach.view', 'forecast', 'fulfillment_sheet', 'gmn_fulfillment', 'scorecard'];

/** What a role starts with. Each person's own ticks can differ from it. */
export const ROLES = {
  manager: {
    label: 'Manager', type: 'admin', help: 'Every performance page with company revenue, the clients, the marketing pages and Leads check.',
    perms: ['clients.view', 'clients.impersonate', ...BOARD, 'scorecard_notes', 'revenue', 'marketer.view', 'overview.view'],
  },
  operations: {
    label: 'Operations', type: 'admin', help: 'The clients to look at, performance and marketing pages, and the checks.',
    perms: ['clients.view', ...BOARD, 'scorecard_notes', 'marketer.view', 'overview.view', 'tech_logs', 'monitoring.view'],
  },
  coach: {
    label: 'Coach', type: 'coach', help: 'The performance pages, for their own clients only.',
    perms: [...BOARD, 'revenue'],
  },
  marketer: {
    label: 'Marketer', type: 'marketer', help: 'The marketing pages and the performance pages, and opening client dashboards.',
    perms: ['clients.impersonate', ...BOARD, 'scorecard_notes', 'marketer.view', 'creative_tags.edit'],
  },
  leads: {
    label: 'Leads', type: 'admin', help: 'Leads check, the marketing pages and the performance pages.',
    perms: [...BOARD, 'scorecard_notes', 'marketer.view', 'overview.view'],
  },
} as const satisfies Record<string, { label: string; type: StaffRole; help: string; perms: readonly Permission[] }>;
export type AccessRole = keyof typeof ROLES;
export const ACCESS_ROLES = Object.keys(ROLES) as AccessRole[];
export const isAccessRole = (v: unknown): v is AccessRole => typeof v === 'string' && Object.hasOwn(ROLES, v);

/** Known keys a login type may have, in catalog order. */
export function effectivePermissions(type: string, stored: readonly string[] | null | undefined): Permission[] {
  const have = new Set(stored ?? []);
  return STAFF_ROLES.includes(type as StaffRole) ? ALL_PERMISSIONS.filter(p => have.has(p) && isAllowed(type as StaffRole, p)) : [];
}

/** A list someone picked, cleaned for saving: known, allowed for the login type, and nothing without what it needs. */
export function cleanPermissions(type: StaffRole, v: unknown): Permission[] {
  const have = new Set<string>(effectivePermissions(type, Array.isArray(v) ? v.filter(x => typeof x === 'string') : []));
  const works = (key: string): boolean => have.has(key) && (!ENTRY.get(key)?.needs || works(ENTRY.get(key)!.needs!));
  return ALL_PERMISSIONS.filter(works);
}

/** Ticking one also ticks what it needs; unticking one also unticks what needs it. */
export function togglePermission(type: StaffRole, now: readonly Permission[], key: Permission): Permission[] {
  if (now.includes(key)) return cleanPermissions(type, now.filter(p => p !== key));
  const next: string[] = [...now];
  for (let k: string | undefined = key; k; k = ENTRY.get(k)?.needs) next.push(k);
  return cleanPermissions(type, next);
}

/** What changes between two lists. */
export const permissionDiff = (before: readonly string[], after: readonly string[]) => ({
  added: after.filter(p => !before.includes(p)), removed: before.filter(p => !after.includes(p)),
});

/** Admin-area pages in nav order, with the permission each needs. */
export const ADMIN_PAGES: { href: string; perm: Permission | Permission[] }[] = [
  { href: '/admin', perm: 'clients.view' },
  { href: '/admin/client-check', perm: 'client_check' },
  { href: '/admin/notifications', perm: 'notifications' },
  { href: '/admin/leads-check', perm: 'overview.view' },
  { href: '/admin/booking-calendars', perm: 'clients.edit' },
  { href: '/admin/monitoring', perm: 'monitoring.view' },
  { href: '/admin/tech-logs', perm: 'tech_logs' },
  { href: '/admin/message-logs', perm: 'messages.view' },
  { href: '/admin/seasonality', perm: 'seasonality' },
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
