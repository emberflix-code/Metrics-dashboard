import { requireStaffPage, isSuperadmin } from '@/lib/staffAuth';
import { listStaff, recentAccessAudit } from '@/lib/staffAdmin';
import UsersManager from './UsersManager';

export const dynamic = 'force-dynamic';

export default async function UsersPage() {
  const me = await requireStaffPage('users.manage');
  const [users, audit] = await Promise.all([listStaff(), recentAccessAudit()]);
  // Who this login may "View as": marketers and coaches; admins too for superadmins (never another superadmin).
  const superMe = isSuperadmin(me.email);
  const viewAsIds = users.filter(u => u.id !== me.id && !u.disabled && (u.role !== 'admin' || (superMe && !isSuperadmin(u.email)))).map(u => u.id);
  return (
    <div className="p-4 sm:p-6">
      <div className="max-w-5xl mx-auto">
        <UsersManager initialUsers={users} initialAudit={audit} meId={me.id} viewAsIds={viewAsIds} />
      </div>
    </div>
  );
}
