import { requireMarketerSession } from '@/lib/marketerAuth';
import { getStaff } from '@/lib/staffAuth';
import { canSee } from '@/lib/features';
import { ADMIN_PAGES, hasAny } from '@/lib/permissions';
import MarketerNav from './_components/MarketerNav';
import ImpersonationBanner from '@/components/ImpersonationBanner';

// Shell for the marketer module: agency-wide views for the marketing
// specialists (and admins). Session gate lives here so every page under
// /marketer inherits it; middleware.ts additionally redirects client
// sessions away before they reach this layout.
export default async function MarketerLayout({ children }: { children: React.ReactNode }) {
  const session = await requireMarketerSession();
  // "Admin" link for anyone who can open at least one admin page.
  const staff = (await getStaff())?.staff;
  const isAdmin = !!staff && ADMIN_PAGES.some(p => hasAny(staff.perms, p.perm));

  const showCoach = !!staff && hasAny(staff.perms, 'coach.view');
  // These two live on the coach board: same permission, plus their Feature access settings.
  const viewer = { email: session.user.email, impersonatorEmail: session.user.impersonatedBy?.email, isAdmin: true };
  const showSheet = showCoach && await canSee('fulfillment_sheet', viewer), showFulfillment = showCoach && await canSee('gmn_fulfillment', viewer);

  return (
    <div className="min-h-screen bg-slate-950">
      {session.user.impersonatedBy && (
        <ImpersonationBanner adminEmail={session.user.impersonatedBy.email} clientName={`${session.user.email} (marketer)`}
          returnTo={session.user.impersonatedBy.returnTo} backLabel={session.user.impersonatedBy.returnTo === '/admin/settings' ? 'Back to settings' : 'Back to Users & Access'} />
      )}
      <div className="lg:flex">
        <MarketerNav email={session.user.email ?? ''} showCoach={showCoach} showSheet={showSheet} showFulfillment={showFulfillment} showAdmin={isAdmin} />
        <main className="flex-1 min-w-0"><div className="max-w-[1600px] mx-auto px-4 sm:px-6 py-6">{children}</div></main>
      </div>
    </div>
  );
}
