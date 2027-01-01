import { requireStaffPage, can } from '@/lib/staffAuth';
import BmConnectionsManager from './BmConnectionsManager';
import PageTokenManager from './PageTokenManager';
import MondayTokenManager from './MondayTokenManager';
import EmailSettings from './EmailSettings';

export default async function SettingsPage() {
  const staff = await requireStaffPage(['settings.tokens', 'users.manage']);
  const tokens = can(staff, 'settings.tokens');
  const users = can(staff, 'users.manage');
  const chips = [...(tokens ? [['bm', 'Meta Business Managers'], ['page-token', 'Page token'], ['monday', 'monday.com']] : []), ...(users ? [['email', 'Email']] : [])];

  return (
    <div className="p-6">
      <div className="max-w-3xl mx-auto space-y-6">
        <div>
          <h1 className="text-xl font-bold text-white">Settings</h1>
          <p className="text-sm text-slate-400 mt-0.5">
            Agency-wide connections.{users && <> Staff logins and who can open what are in <a href="/admin/users" className="text-blue-300 hover:text-blue-200">Users &amp; Access</a>.</>}
          </p>
          <nav className="mt-3 flex flex-wrap gap-2" aria-label="Settings sections">
            {chips.map(([id, label]) => (
              <a key={id} href={`#${id}`} className="text-xs text-slate-300 hover:text-white border border-slate-700 hover:border-slate-500 rounded-full px-3 py-1">{label}</a>
            ))}
          </nav>
        </div>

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

        <div id="monday" className="scroll-mt-6 bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-lg font-bold text-white mb-1">monday.com</h2>
          <p className="text-sm text-slate-400 mb-5">
            The agency&apos;s monday.com API token. The Fulfillment sheet, GMN Fulfillment, Client check and Build dashboard read the client list from monday.com with it.
          </p>
          <MondayTokenManager />
        </div>
        </>}

        {users && (
        <div id="email" className="scroll-mt-6 bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-lg font-bold text-white mb-1">Email</h2>
          <p className="text-sm text-slate-400 mb-5">The mailbox the app sends from: login details for new users, password resets and password-change notices.</p>
          <EmailSettings />
        </div>
        )}
      </div>
    </div>
  );
}
