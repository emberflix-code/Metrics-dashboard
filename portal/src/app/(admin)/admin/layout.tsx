import { query } from '@/lib/db';
import { requireStaffPage } from '@/lib/staffAuth';
import { featuresFor } from '@/lib/features';
import { revenueScope } from '@/lib/revenue/access';
import { ADMIN_PAGES, hasAny, type Permission } from '@/lib/permissions';
import { openTechAlertCount } from '@/lib/techLogs/read';
import { openNoticeCount } from '@/lib/notices/store';
import AdminNav from './AdminNav';
import MarketerNav from '@/app/(marketer)/marketer/_components/MarketerNav';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import ImpersonationBanner from '@/components/ImpersonationBanner';

// marketer.view: Marketing logs lives in this shell too (a marketer-only login keeps the marketer side panel there).
const ADMIN_AREA_PERMS = Array.from(new Set([...ADMIN_PAGES.flatMap(p => (Array.isArray(p.perm) ? p.perm : [p.perm])), 'marketer.view']).values()) as Permission[];

// Shared shell for every /admin page: a sidebar that stays put (top bar +
// slide-out menu on small screens). Any staff login with at least one admin
// page permission gets the shell; each page then checks its own permission
// (lib/staffAuth.ts re-reads it from the database on every request).
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const staff = await requireStaffPage(ADMIN_AREA_PERMS);
  const by = (await getServerSession(authOptions))?.user.impersonatedBy;

  const marketerOnly = !ADMIN_PAGES.some(p => hasAny(staff.perms, p.perm));
  // Marketer panel: same "View as" preview rule as the /marketer pages and the sheet itself.
  const features = await featuresFor({ email: staff.email, impersonatorEmail: marketerOnly ? by?.email : null, isAdmin: true });

  const techAlerts = features.tech_logs && !marketerOnly ? await openTechAlertCount() : 0;
  const notices = features.notifications && hasAny(staff.perms, 'clients.view') ? await openNoticeCount() : 0;
  const [bm] = await query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM agency_bm_connections`).catch(() => [{ n: 1 }]);
  const version = process.env.NEXT_PUBLIC_VERSION;
  const sha = process.env.NEXT_PUBLIC_BUILD_SHA || 'dev';
  const versionLabel = !version || version === sha ? `v.${sha}` : `${version} (${sha})`;

  return (
    <>
    {by && (
      <div className="sticky top-0 z-50">
        <ImpersonationBanner adminEmail={by.email} clientName={`${staff.email} (staff)`} returnTo={by.returnTo}
          backLabel={by.returnTo === '/admin/settings' ? 'Back to settings' : 'Back to Users & Access'} />
      </div>
    )}
    <div className="min-h-screen bg-slate-950 lg:flex">
      {marketerOnly
        ? <MarketerNav email={staff.email} showCoach={hasAny(staff.perms, 'coach.view')} showSheet={features.fulfillment_sheet && hasAny(staff.perms, 'coach.view')} showFulfillment={features.gmn_fulfillment && hasAny(staff.perms, 'coach.view')} />
        : <AdminNav email={staff.email} versionLabel={versionLabel} metaMissing={(bm?.n ?? 0) === 0} perms={staff.perms} showSheet={features.fulfillment_sheet} showFulfillment={features.gmn_fulfillment} showRevenue={!!(await revenueScope(staff))} showClientCheck={features.client_check} showBuild={features.build_dashboard} showTechLogs={features.tech_logs} showMessageLogs={features.message_logs} techAlerts={techAlerts} showNotices={features.notifications} notices={notices} />}
      <div className="flex-1 min-w-0">{children}</div>
    </div>
    </>
  );
}
