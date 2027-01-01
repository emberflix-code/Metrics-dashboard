import { requireCoachSession } from '@/lib/coachAuth';
import { getStaff } from '@/lib/staffAuth';
import { ADMIN_PAGES, hasAny } from '@/lib/permissions';
import { SignOutButton } from '@/app/(admin)/admin/SignOutButton';
import { ChangePasswordButton } from '@/components/ChangePasswordButton';
import ImpersonationBanner from '@/components/ImpersonationBanner';
import { coachFeaturesFor } from '@/lib/features';
import { revenueScope } from '@/lib/revenue/access';
import CoachMenu from './_components/CoachMenu';

// Shell for the coach board. Session gate lives here so every page under
// /coach inherits it; middleware.ts additionally redirects client and
// marketer sessions away before they reach this layout.
export default async function CoachLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireCoachSession();
  const { session, coachName } = ctx;
  const features = await coachFeaturesFor(session, ctx.isAdmin);
  // "← Admin" for logins that can open an admin page; "← Marketer" for marketers.
  const staff = (await getStaff())?.staff;
  const isAdmin = !!staff && ADMIN_PAGES.some(p => hasAny(staff.perms, p.perm));
  const showMarketer = !!staff && staff.role === 'marketer' && hasAny(staff.perms, 'marketer.view');
  const showRevenue = !!(await revenueScope(staff));
  const pages = [
    { href: '/coach', label: 'Board' },
    ...(features.fulfillment_sheet ? [{ href: '/coach/fulfillment-sheet', label: 'Fulfillment sheet' }] : []),
    ...(features.gmn_fulfillment ? [{ href: '/coach/gmn-fulfillment', label: 'GMN Fulfillment' }] : []),
    ...(showRevenue ? [{ href: '/coach/revenue', label: 'Revenue' }] : []),
    ...(features.scorecard ? [{ href: '/coach/scorecard', label: 'Weekly scorecard' }] : []),
  ];

  return (
    <div className="min-h-screen bg-slate-950">
      {session.user.impersonatedBy && (
        <ImpersonationBanner adminEmail={session.user.impersonatedBy.email} clientName={`${session.user.email} (coach)`}
          returnTo={session.user.impersonatedBy.returnTo} backLabel={session.user.impersonatedBy.returnTo === '/admin/settings' ? 'Back to settings' : 'Back to Users & Access'} />
      )}
      <header className="border-b border-slate-800 bg-slate-950/90 backdrop-blur sticky top-0 z-40">
        <div className="max-w-[1800px] mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center gap-x-6 gap-y-2">
          <div className="flex items-center gap-3 mr-2">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-600/20 text-emerald-300 text-sm font-bold">C</span>
            <div>
              <p className="text-sm font-semibold text-white leading-tight">Coach board{coachName ? ` — ${coachName}` : ''}</p>
              <p className="text-[11px] text-slate-500 leading-tight">{session.user.email}</p>
            </div>
          </div>
          <CoachMenu pages={pages} />
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {showMarketer && (
              <a href="/marketer" className="text-sm text-slate-300 hover:text-white border border-slate-700 hover:border-slate-600 px-3 py-2 rounded-lg transition-colors">
                ← Marketer
              </a>
            )}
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
      <main className="max-w-[1800px] mx-auto px-4 sm:px-6 py-6">{children}</main>
    </div>
  );
}
