import { requireStaffPage } from '@/lib/staffAuth';
import { listStaff, recentAccessAudit } from '@/lib/staffAdmin';
import UsersManager from './UsersManager';

export const dynamic = 'force-dynamic';

export default async function UsersPage() {
  const me = await requireStaffPage('users.manage');
  const [users, audit] = await Promise.all([listStaff(), recentAccessAudit()]);
  return (
    <div className="p-4 sm:p-6">
      <div className="max-w-5xl mx-auto">
        <UsersManager initialUsers={users} initialAudit={audit} meId={me.id} />
      </div>
    </div>
  );
}
