import { requireStaffPage, isSuperadmin } from '@/lib/staffAuth';
import { listStaff, recentAccessAudit } from '@/lib/staffAdmin';
import { listCoachNames } from '@/lib/coach/scope';
import UsersManager, { type Tab } from './UsersManager';

export const dynamic = 'force-dynamic';

export default async function UsersPage({ searchParams }: { searchParams: { tab?: string } }) {
  const me = await requireStaffPage('users.manage');
  const [users, audit, coachNames] = await Promise.all([listStaff(), recentAccessAudit(), listCoachNames()]);
  const tab: Tab = searchParams.tab === 'pages' || searchParams.tab === 'history' ? searchParams.tab : 'people';
  return <UsersManager initialUsers={users} initialAudit={audit} coachNames={coachNames} startTab={tab} me={{ id: me.id, owner: isSuperadmin(me.email), perms: me.perms }} />;
}
