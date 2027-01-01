// The one menu every staff login gets (admin, coach and marketer pages alike),
// listing only the pages that login can open. Each page still checks for itself;
// the conditions here are the pages' own, so the menu never offers a dead link.
import { query } from './db';
import { featuresFor } from './features';
import { revenueScope } from './revenue/access';
import { openNoticeCount } from './notices/store';
import { openTechAlertCount } from './techLogs/read';
import { hasAny, homeFor, type Permission } from './permissions';
import type { Staff } from './staffAuth';
import type { MenuItem, StaffMenu } from './staffMenu';

/** `viewedBy`: the superadmin behind a "View as" session. */
export async function loadStaffMenu(staff: Staff, viewedBy: string | null): Promise<StaffMenu> {
  const has = (p: Permission | Permission[]) => hasAny(staff.perms, p);
  const [board, revenue] = await Promise.all([
    featuresFor({ email: staff.email, impersonatorEmail: viewedBy, isAdmin: staff.role !== 'coach' }),
    revenueScope(staff),
  ]);
  // Admin pages ignore who is behind "View as"; coach pages let a superadmin preview.
  const admin = viewedBy ? await featuresFor({ email: staff.email, isAdmin: true }) : board;
  const techLogs = has('monitoring.view') && admin.tech_logs, notices = has('clients.view') && admin.notifications, tokens = has('settings.tokens');
  const [techAlerts, openNotices, [bm]] = await Promise.all([
    techLogs ? openTechAlertCount() : 0,
    notices ? openNoticeCount() : 0,
    tokens ? query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM agency_bm_connections`).catch(() => [{ n: 1 }]) : [{ n: 1 }],
  ]);

  const list = (items: [boolean, MenuItem][]) => items.filter(([show]) => show).map(([, item]) => item);
  const coach = has('coach.view'), marketer = has('marketer.view');
  const groups = [
    { key: 'clients', title: 'Clients', items: list([
      [has('clients.view'), { href: '/admin', label: 'Clients', icon: 'clients' }],
      [has('clients.view') && admin.client_check, { href: '/admin/client-check', label: 'Client check', icon: 'refresh' }],
      [has('clients.edit'), { href: '/admin/booking-calendars', label: 'Booking calendars', icon: 'calendar' }],
    ]) },
    { key: 'performance', title: 'Performance', items: list([
      [coach, { href: '/coach', label: 'Coach board', icon: 'table' }],
      [coach && board.fulfillment_sheet, { href: '/coach/fulfillment-sheet', label: 'Fulfillment sheet', icon: 'sheet' }],
      [coach && board.gmn_fulfillment, { href: '/coach/gmn-fulfillment', label: 'GMN Fulfillment', icon: 'bars' }],
      [coach && board.scorecard, { href: '/coach/scorecard', label: 'Client’s Weekly Scorecard', icon: 'scorecard' }],
      [!!revenue, { href: '/coach/coach-scorecard', label: 'Coach’s Weekly Scorecard', icon: 'person' }],
      [!!revenue, { href: '/coach/revenue', label: 'Revenue', icon: 'money' }],
    ]) },
    { key: 'marketing', title: 'Marketing', items: list([
      [marketer, { href: '/admin/marketing-logs', label: 'Marketing logs', icon: 'logs' }],
      [marketer, { href: '/admin/marketing-logs?tab=qa', label: 'QA checks', icon: 'tick' }],
      [marketer, { href: '/marketer', label: 'Marketing overview', icon: 'grid' }],
      [marketer, { href: '/marketer/alerts', label: 'Alerts', icon: 'warning' }],
      [marketer, { href: '/marketer/assets', label: 'Assets', icon: 'image' }],
      [marketer, { href: '/marketer/fatigue', label: 'Fatigue', icon: 'down' }],
      [marketer, { href: '/marketer/offers', label: 'Offers', icon: 'tag' }],
      [marketer, { href: '/marketer/targeting', label: 'Targeting', icon: 'pin' }],
    ]) },
    { key: 'checks', title: 'Checks', items: list([
      [has('overview.view'), { href: '/admin/leads-check', label: 'Leads check', icon: 'clipboard' }],
      [techLogs, { href: '/admin/tech-logs', label: 'Tech logs', icon: 'code', badge: techAlerts ? { text: String(techAlerts), title: `${techAlerts} open problem${techAlerts === 1 ? '' : 's'}` } : undefined }],
      [has('messages.view') && admin.message_logs, { href: '/admin/message-logs', label: 'Messaging logs', icon: 'messages' }],
      [has('monitoring.view'), { href: '/admin/monitoring', label: 'Monitoring', icon: 'pulse' }],
      [has('sync.run'), { href: '/admin/previews', label: 'Blurry previews', icon: 'image' }],
      [has('clients.view') && admin.seasonality, { href: '/admin/seasonality', label: 'Seasonality', icon: 'season' }],
    ]) },
    { key: 'settings', title: 'Settings', items: list([
      [has(['settings.tokens', 'users.manage']), { href: '/admin/settings', label: 'Settings', icon: 'gear', badge: (bm?.n ?? 0) === 0 ? { text: '!', title: 'No Meta Business Manager connected' } : undefined }],
      [has('users.manage'), { href: '/admin/users', label: 'Users & Access', icon: 'lock' }],
      [has('users.manage'), { href: '/admin/activity', label: 'Activity', icon: 'eye' }],
    ]) },
  ];
  return {
    home: homeFor(staff.perms) ?? '/login',
    top: list([[notices, { href: '/admin/notifications', label: 'Notifications', icon: 'bell', badge: openNotices ? { text: String(openNotices), title: `${openNotices} to look at` } : undefined }]]),
    groups: groups.filter(g => g.items.length > 0),
    build: !has('clients.create') ? null : admin.build_dashboard ? { href: '/admin/build-dashboard', label: 'Build dashboard' } : { href: '/admin/clients/new', label: 'New client' },
  };
}
