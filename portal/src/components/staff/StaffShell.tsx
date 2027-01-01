import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getStaff } from '@/lib/staffAuth';
import { loadStaffMenu } from '@/lib/staffNav';
import { CLOSED_COOKIE, NARROW_COOKIE } from '@/lib/staffMenu';
import ImpersonationBanner from '@/components/ImpersonationBanner';
import StaffNav from './StaffNav';

/** Menu and "View as" banner around every staff page. The layouts check access before using it. */
export default async function StaffShell({ children }: { children: React.ReactNode }) {
  const ctx = await getStaff();
  if (!ctx) redirect('/login');
  const { staff, session } = ctx, by = session.user.impersonatedBy;
  const menu = await loadStaffMenu(staff, by?.email ?? null);
  const jar = cookies();
  const version = process.env.NEXT_PUBLIC_VERSION, sha = process.env.NEXT_PUBLIC_BUILD_SHA || 'dev';
  return (
    <>
      {by && (
        <div className="sticky top-0 z-50 bg-slate-950">
          <ImpersonationBanner adminEmail={by.email} clientName={`${staff.email} (${staff.role === 'admin' ? 'staff' : staff.role})`} returnTo={by.returnTo}
            backLabel={by.returnTo === '/admin/settings' ? 'Back to settings' : 'Back to Users & Access'} />
        </div>
      )}
      <div className="min-h-screen bg-slate-950 lg:flex">
        <StaffNav menu={menu} email={staff.email} coachName={staff.role === 'coach' ? staff.coachName : ''}
          version={!version || version === sha ? `v.${sha}` : `${version} (${sha})`}
          startNarrow={jar.get(NARROW_COOKIE)?.value === '1'} startClosed={(jar.get(CLOSED_COOKIE)?.value ?? '').split('.').filter(Boolean)} />
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </>
  );
}
