import { requireMarketerSession } from '@/lib/marketerAuth';
import { getStaff } from '@/lib/staffAuth';
import { ADMIN_PAGES, hasAny } from '@/lib/permissions';
import { SignOutButton } from '@/app/(admin)/admin/SignOutButton';
import { ChangePasswordButton } from '@/components/ChangePasswordButton';
import MarketerNav from './_components/MarketerNav';
import ImpersonationBanner from '@/components/ImpersonationBanner';

// Shell for the marketer module: agency-wide views for the marketing
// specialists (and admins). Session gate lives here so every page under
// /marketer inherits it; middleware.ts additionally redirects client
// sessions away before they reach this layout.
export default async function MarketerLayout({ children }: { children: React.ReactNode }) {
  const session = await requireMarketerSession();
  // "← Admin" for anyone who can open at least one admin page.
  const staff = (await getStaff())?.staff;
  const isAdmin = !!staff && ADMIN_PAGES.some(p => hasAny(staff.perms, p.perm));

  return (
    <div className="min-h-screen bg-slate-950">
      {session.user.impersonatedBy && (
        <ImpersonationBanner adminEmail={session.user.impersonatedBy.email} clientName={`${session.user.email} (marketer)`}
          returnTo={session.user.impersonatedBy.returnTo} backLabel={session.user.impersonatedBy.returnTo === '/admin/settings' ? 'Back to settings' : 'Back to Users & Access'} />
      )}
      <header className="border-b border-slate-800 bg-slate-950/90 backdrop-blur sticky top-0 z-40">
        <div className="max-w-[1600px] mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center gap-x-6 gap-y-2">
          <div className="flex items-center gap-3 mr-2">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600/20 text-blue-300 text-sm font-bold">M</span>
            <div>
              <p className="text-sm font-semibold text-white leading-tight">Marketer</p>
              <p className="text-[11px] text-slate-500 leading-tight">{session.user.email}</p>
            </div>
          </div>
          <MarketerNav showCoach={!!staff && hasAny(staff.perms, 'coach.view')} />
          <div className="ml-auto flex items-center gap-2">
            {isAdmin && (
              <a href="/admin" className="text-sm text-slate-300 hover:text-white border border-slate-700 hover:border-slate-600 px-3 py-2 rounded-lg transition-colors">
                ← Admin
              </a>
            )}
            <ChangePasswordButton />
            <SignOutButton />
          </div>
        </div>
      </header>
      <main className="max-w-[1600px] mx-auto px-4 sm:px-6 py-6">{children}</main>
    </div>
  );
}
