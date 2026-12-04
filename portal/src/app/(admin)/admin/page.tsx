import { query } from '@/lib/db';
import { requireStaffPage } from '@/lib/staffAuth';
import ClientsTable, { type AdminClientRow } from './ClientsTable';

// Clients list (needs "View clients"; navigation lives in layout.tsx). One row per client
// (logins aggregated), with what the table needs to search and filter.
export default async function AdminPage() {
  await requireStaffPage('clients.view');
  const connections = await query<{ accounts_json: { id: string; name?: string }[] }>(
    `SELECT accounts_json FROM agency_bm_connections`
  );
  const accountNames: Record<string, string> = {};
  for (const c of connections) for (const a of c.accounts_json || []) if (a.id) accountNames[a.id] = a.name || '';

  const rows = await query<{
    id: string; name: string; active: boolean; is_rollup: boolean; marketing_type: string; coach_name: string;
    campaign_filter: string; ad_account_ids: string[] | null; google_data_source: string; google_ads_customer_ids: string[] | null;
    data_source: string; leads_source: string; has_ghl: boolean; created_at: string; launch_date: string | null; emails: string | null;
  }>(`
    SELECT c.id, c.name, c.active, c.is_rollup, c.marketing_type, c.coach_name, c.campaign_filter, c.ad_account_ids,
           c.google_data_source, c.google_ads_customer_ids, c.data_source, c.leads_source,
           (length(c.ghl_token_enc) > 0 AND length(c.ghl_location_id) > 0) AS has_ghl,
           c.created_at, to_char(c.launch_date, 'YYYY-MM-DD') AS launch_date,
           string_agg(u.email, ', ' ORDER BY u.email) AS emails
    FROM clients c
    LEFT JOIN client_users cu ON cu.client_id = c.id
    LEFT JOIN users u ON u.id = cu.user_id
    GROUP BY c.id
    ORDER BY c.name
  `);

  // Meta cache freshness per account → each client's stalest own account.
  const sync = await query<{ account_id: string; last_success_until: string | null }>(
    `SELECT account_id, last_success_until::text FROM agency_meta_sync_state`
  ).catch(() => [] as { account_id: string; last_success_until: string | null }[]);
  const syncedUntil = new Map(sync.map(s => [s.account_id, s.last_success_until] as const));

  const clients: AdminClientRow[] = rows.map(r => {
    const accounts = r.ad_account_ids || [];
    const days = accounts.map(a => syncedUntil.get(a)).filter((d): d is string => !!d).sort();
    return {
      id: r.id, name: r.name, active: r.active, isRollup: r.is_rollup, marketingType: r.marketing_type || '', coach: r.coach_name || '',
      campaignFilter: r.campaign_filter || '', accounts: accounts.map(id => ({ id, name: accountNames[id] || '' })),
      google: r.google_data_source === 'api' && (r.google_ads_customer_ids?.length ?? 0) > 0,
      dataSource: r.data_source || 'live', leadsSource: r.leads_source || 'meta', ghl: !!r.has_ghl,
      createdAt: r.created_at, launchDate: r.launch_date || '', emails: r.emails || '',
      metaThrough: r.data_source === 'cached' && days.length ? days[0].slice(0, 10) : '',
    };
  });

  return (
    <div className="p-6">
      <div className="max-w-7xl mx-auto">
        <div className="mb-5">
          <h1 className="text-xl font-bold text-white">Clients</h1>
          <p className="text-sm text-slate-400 mt-0.5">Every client dashboard: search, filter, and open one to change its settings.</p>
        </div>
        {connections.length === 0 && (
          <div className="mb-4 p-4 bg-amber-500/10 border border-amber-500/20 rounded-xl text-sm text-amber-300">
            <strong>No Meta connection yet.</strong>{' '}
            <a href="/admin/settings" className="underline hover:text-amber-200">Set up the agency connection</a>{' '}
            before clients can view their dashboards.
          </div>
        )}
        <ClientsTable clients={clients} />
      </div>
    </div>
  );
}
