import { requireStaffPage, can } from '@/lib/staffAuth';
import { loadNotices } from '@/lib/notices/store';
import NotificationsView from './NotificationsView';

export const dynamic = 'force-dynamic';

export default async function NotificationsPage() {
  const staff = await requireStaffPage('notifications');
  return <NotificationsView initial={await loadNotices()} canHide={can(staff, 'clients.edit')} />;
}
