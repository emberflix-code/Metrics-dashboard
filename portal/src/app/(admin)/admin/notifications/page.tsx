import { notFound } from 'next/navigation';
import { requireStaffPage, can } from '@/lib/staffAuth';
import { canSee } from '@/lib/features';
import { loadNotices } from '@/lib/notices/store';
import NotificationsView from './NotificationsView';

export const dynamic = 'force-dynamic';

export default async function NotificationsPage() {
  const staff = await requireStaffPage('clients.view');
  if (!await canSee('notifications', { email: staff.email, isAdmin: true })) notFound();
  return <NotificationsView initial={await loadNotices()} canHide={can(staff, 'clients.edit')} />;
}
