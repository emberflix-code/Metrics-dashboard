import { requireCoachSession } from '@/lib/coachAuth';
import { getStaff } from '@/lib/staffAuth';
import { ADMIN_PAGES, hasAny } from '@/lib/permissions';
import { SignOutButton } from '@/app/(admin)/admin/SignOutButton';
import { ChangePasswordButton } from '@/components/ChangePasswordButton';
import ImpersonationBanner from '@/components/ImpersonationBanner';
import { coachFeaturesFor } from '@/lib/features';
import { revenueScope } from '@/lib/revenue/access';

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
  const showSheet = features.fulfillment_sheet, showFulfillment = features.gmn_fulfillment;
  const showRevenue = !!(await revenueScope(staff));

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
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {(showSheet || showFulfillment || showRevenue) && (
              <a href="/coach" className="text-sm text-slate-300 hover:text-white border border-slate-700 hover:border-slate-600 px-3 py-2 rounded-lg transition-colors">
                Board
              </a>
            )}
            {showSheet && (
              <a href="/coach/fulfillment-sheet" className="text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 border border-blue-500 px-4 py-2 rounded-lg transition-colors">
                Fulfillment sheet
              </a>
            )}
            {showFulfillment && (
              <a href="/coach/gmn-fulfillment" className="text-sm text-slate-300 hover:text-white border border-slate-700 hover:border-slate-600 px-3 py-2 rounded-lg transition-colors">
                GMN Fulfillment
              </a>
            )}
            {showRevenue && (
              <a href="/coach/revenue" className="text-sm text-slate-300 hover:text-white border border-slate-700 hover:border-slate-600 px-3 py-2 rounded-lg transition-colors">
                Revenue
              </a>
            )}
            {features.scorecard && (
              <a href="/coach/scorecard" className="text-sm font-medium text-emerald-200 hover:text-white bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/40 hover:border-emerald-400/60 px-3 py-2 rounded-lg transition-colors">
                Weekly scorecard
              </a>
            )}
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
