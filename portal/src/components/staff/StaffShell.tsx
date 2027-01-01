import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getStaff } from '@/lib/staffAuth';
import { loadStaffMenu } from '@/lib/staffNav';
import { CLOSED_COOKIE, NARROW_COOKIE } from '@/lib/staffMenu';
import ImpersonationBanner from '@/components/ImpersonationBanner';
import ProfileMenu from './ProfileMenu';
import StaffNav from './StaffNav';

/** Menu and "View as" banner around every staff page. The layouts check access before using it. */
export default async function StaffShell({ children }: { children: React.ReactNode }) {
  const ctx = await getStaff();
  if (!ctx) redirect('/login');
  const { staff, session } = ctx, by = session.user.impersonatedBy;
  const menu = await loadStaffMenu(staff);
  const jar = cookies(), coachName = staff.role === 'coach' ? staff.coachName : '';
  const version = process.env.NEXT_PUBLIC_VERSION, sha = process.env.NEXT_PUBLIC_BUILD_SHA || 'dev';
  return (
    <>
      {by && (
        <div className="top-0 z-50 bg-slate-950 lg:sticky">{/* On small screens the menu bar is what stays at the top. */}
          <ImpersonationBanner adminEmail={by.email} clientName={`${staff.email} (${staff.role === 'admin' ? 'staff' : staff.role})`} returnTo={by.returnTo} backLabel="Back to Users & Access" />
        </div>
      )}
      <div className="staff-pages min-h-screen bg-slate-950 lg:flex">
        <StaffNav menu={menu} email={staff.email} coachName={coachName}
          version={!version || version === sha ? `v.${sha}` : `${version} (${sha})`}
          startNarrow={jar.get(NARROW_COOKIE)?.value === '1'} startClosed={(jar.get(CLOSED_COOKIE)?.value ?? '').split('.').filter(Boolean)} />
        <div className="min-w-0 flex-1">
          {/* Scrolls away with the page, so sticky filters and table headings keep the top. Small screens have it in the menu bar. */}
          <div className="hidden h-12 items-center justify-end border-b border-slate-800 px-6 lg:flex"><ProfileMenu email={staff.email} name={coachName} /></div>
          {children}
        </div>
      </div>
    </>
  );
}
