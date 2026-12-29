import { requireStaffPage, can, isSuperadmin } from '@/lib/staffAuth';
import { query } from '@/lib/db';
import MarketingLogClient from './MarketingLogClient';

export const dynamic = 'force-dynamic';

type SearchParams = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] : v) || '';

// Marketing log: every change people made in Meta (from each ad account's
// activity log), per marketer and per client. Staff only; clients see a change
// only after it is approved here (see lib/marketingLog.ts).
export default async function MarketingLogPage({ searchParams }: { searchParams: SearchParams }) {
  const staff = await requireStaffPage('marketer.view');
  const clients = await query<{ id: string; name: string; is_rollup: boolean; show_marketing_changes: boolean }>(
    `SELECT id, name, is_rollup, show_marketing_changes FROM clients WHERE active ORDER BY name`);
  return (
    <div className="p-6">
     <div className="max-w-[1500px] mx-auto">
      <h1 className="text-xl font-bold text-white">Marketing logs</h1>
      <p className="text-sm text-slate-400 mt-0.5 max-w-3xl">
        Every change made in Meta Ads Manager, read from each ad account&apos;s activity history. Staff only: a client sees a
        change only after it&apos;s approved here, and only if their &ldquo;Show approved changes&rdquo; switch is on.
      </p>
      <MarketingLogClient
        canClients={can(staff, 'clients.view')}
        canHide={isSuperadmin(staff.email)}
        clients={clients.map(c => ({ id: c.id, name: c.name, rollup: c.is_rollup, shows: c.show_marketing_changes }))}
        initial={{
          preset: first(searchParams.preset) || (first(searchParams.tab) === 'qa' ? '7' : 'today'), since: first(searchParams.since), until: first(searchParams.until),
          client: first(searchParams.client), marketer: first(searchParams.marketer), review: first(searchParams.review) === '1',
          tab: first(searchParams.tab) === 'qa' ? 'qa' : 'changes',
        }}
      />
     </div>
    </div>
  );
}
