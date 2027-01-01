import { requireStaffPage, can, isSuperadmin, getStaff } from '@/lib/staffAuth';
import { canSee } from '@/lib/features';
import BmConnectionsManager from './BmConnectionsManager';
import PageTokenManager from './PageTokenManager';
import MondayTokenManager from './MondayTokenManager';
import MarketersManager from './MarketersManager';
import CoachesManager from './CoachesManager';
import StaffLoginsManager from './StaffLoginsManager';
import EmailSettings from './EmailSettings';
import FeatureAccessManager from './FeatureAccessManager';

export default async function SettingsPage() {
  const staff = await requireStaffPage(['settings.tokens', 'users.manage']);
  const tokens = can(staff, 'settings.tokens');
  const users = can(staff, 'users.manage');
  const superMe = isSuperadmin(staff.email);
  // Feature access: superadmins only, never while viewing as someone.
  const featureAccess = superMe && !(await getStaff())?.session.user.impersonatedBy;
  // monday.com powers the Fulfillment sheet: shown to token admins who can see that page.
  const monday = tokens && await canSee('fulfillment_sheet', { email: staff.email, isAdmin: true });
  const chips = [...(featureAccess ? [['features', 'Feature access']] : []), ...(tokens ? [['bm', 'Meta Business Managers'], ['page-token', 'Page token']] : []), ...(monday ? [['monday', 'monday.com']] : []), ...(users ? [['email', 'Email'], ['staff', 'Staff logins'], ['marketers', 'Marketing specialists'], ['coaches', 'Coaches']] : [])];

  return (
    <div className="p-6">
      <div className="max-w-3xl mx-auto space-y-6">
        <div>
          <h1 className="text-xl font-bold text-white">Settings</h1>
          <p className="text-sm text-slate-400 mt-0.5">Agency-wide connections and staff logins.</p>
          <nav className="mt-3 flex flex-wrap gap-2" aria-label="Settings sections">
            {chips.map(([id, label]) => (
              <a key={id} href={`#${id}`} className="text-xs text-slate-300 hover:text-white border border-slate-700 hover:border-slate-500 rounded-full px-3 py-1">{label}</a>
            ))}
            {users && <a href="/admin/users" className="text-xs text-blue-300 hover:text-blue-200 border border-blue-500/30 rounded-full px-3 py-1">Users &amp; Access →</a>}
          </nav>
        </div>

        {featureAccess && (
        <div id="features" className="scroll-mt-6 bg-slate-900 border border-emerald-500/30 rounded-xl p-6">
          <h2 className="text-lg font-bold text-white mb-1">Feature access <span className="ml-1 align-middle text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">Superadmin</span></h2>
          <p className="text-sm text-slate-400 mb-5">
            Choose who sees each new feature, on the <a href="/coach" className="text-blue-300 hover:text-blue-200">coach board</a> and staff pages. Start with “Only superadmins” to try it, then open it to admins or everyone. People still need the page’s own permission. Only superadmins see this section.
          </p>
          <FeatureAccessManager />
          <p className="mt-3 rounded-xl border border-slate-800 bg-slate-900/50 p-4 text-xs text-slate-400">
            <b className="block text-sm font-semibold text-white">Revenue and Coach’s Weekly Scorecard</b>
            One list for both pages. You pick people one by one, on the Revenue page itself. <a href="/coach/revenue?access=1" className="text-blue-300 hover:text-blue-200">Choose who can see it</a>
          </p>
        </div>
        )}

        {tokens && <>
        <div id="bm" className="scroll-mt-6 bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-lg font-bold text-white mb-1">Meta Business Managers</h2>
          <p className="text-sm text-slate-400 mb-5">
            Each Business Manager has its own access token and ad account list. A client&apos;s dashboard can pull data from accounts across any BM you&apos;ve connected here.
          </p>
          <BmConnectionsManager />
        </div>

        <div id="page-token" className="scroll-mt-6 bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-lg font-bold text-white mb-1">Page token</h2>
          <p className="text-sm text-slate-400 mb-5">
            One agency-wide Page token powering two per-client features: sharper creative images (Page-content image fallback) and instant-form lead names on the Leads KPI card. Enable either in that client&apos;s settings.
          </p>
          <PageTokenManager />
        </div>

        {monday && (
          <div id="monday" className="scroll-mt-6 bg-slate-900 border border-slate-800 rounded-xl p-6">
            <h2 className="text-lg font-bold text-white mb-1">monday.com</h2>
            <p className="text-sm text-slate-400 mb-5">
              The agency&apos;s monday.com API token. The <a href="/coach/fulfillment-sheet" className="text-blue-300 hover:text-blue-200">Fulfillment sheet</a> page reads the active client list, cost per lead and launches from the “Marketing &amp; Coaching Material” board with it.
            </p>
            <MondayTokenManager />
          </div>
        )}
        </>}

        {users && <>
        <div id="email" className="scroll-mt-6 bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-lg font-bold text-white mb-1">Email</h2>
          <p className="text-sm text-slate-400 mb-5">The mailbox the app sends from: login details for new users, password resets and password-change notices.</p>
          <EmailSettings />
        </div>

        <div id="staff" className="scroll-mt-6 bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-lg font-bold text-white mb-1">Staff logins</h2>
          <p className="text-sm text-slate-400 mb-5">
            Logins for the <span className="font-mono text-slate-300">admin</span> role (agency staff). Send login details, auto-login links and new passwords here; add logins, change what each one can open, or disable one in{' '}
            <a href="/admin/users" className="text-blue-300 hover:text-blue-200">Users &amp; Access</a>. A staff auto-login link signs straight in as that person, so treat it like their password.
          </p>
          <StaffLoginsManager />
        </div>

        <div id="marketers" className="scroll-mt-6 bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-lg font-bold text-white mb-1">Marketing specialists</h2>
          <p className="text-sm text-slate-400 mb-5">
            Logins for the <span className="font-mono text-slate-300">marketer</span> role. A specialist sees every active client at once under{' '}
            <a href="/marketer" className="text-blue-300 hover:text-blue-200">/marketer</a> (targeting overlap, asset library, alerts) and can tag creatives, but has no access to this admin panel or to client settings.
          </p>
          <MarketersManager />
        </div>

        <div id="coaches" className="scroll-mt-6 bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-lg font-bold text-white mb-1">Coaches</h2>
          <p className="text-sm text-slate-400 mb-5">
            Logins for the <span className="font-mono text-slate-300">coach</span> role. A coach sees only the clients that list them as GMN Coach, on the{' '}
            <a href="/coach" className="text-blue-300 hover:text-blue-200">coach board</a>: their numbers, a copyable auto-login link, and a button to open each client&apos;s dashboard. No access to this admin panel or to client settings.
          </p>
          <CoachesManager />
        </div>
        </>}
      </div>
    </div>
  );
}
