import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { redirect } from 'next/navigation';
import { query } from '@/lib/db';
import CampaignFilterForm from './CampaignFilterForm';
import AdAccountSelector from './AdAccountSelector';
import ShowAccountToggle from './ShowAccountToggle';
import ShowCreativeCampaignBreakdownToggle from './ShowCreativeCampaignBreakdownToggle';
import ShowCreativesV3Toggle from './ShowCreativesV3Toggle';
import EnableCrossAccountCreativeTaggingToggle from './EnableCrossAccountCreativeTaggingToggle';
import ShowThemeBreakdownToggle from './ShowThemeBreakdownToggle';
import ShowInsightsToggle from './ShowInsightsToggle';
import ShowGmnReportToggle from './ShowGmnReportToggle';
import HideAdsetAdTabsToggle from './HideAdsetAdTabsToggle';
import EnablePageImageFallbackToggle from './EnablePageImageFallbackToggle';
import ShowMetaLeadNamesToggle from './ShowMetaLeadNamesToggle';
import ActiveToggle from './ActiveToggle';
import IsRollupToggle from './IsRollupToggle';
import CoachSelect from './CoachSelect';
import BudgetInput from './BudgetInput';
import { listCoachNames } from '@/lib/coach/scope';
import SheetConfigForm from './SheetConfigForm';
import GoogleAdsConfigForm from './GoogleAdsConfigForm';
import GhlConfigForm from './GhlConfigForm';
import CpaConfigForm from './CpaConfigForm';
import LtvConfigForm from './LtvConfigForm';
import MetaKpiSheetConfigForm from './MetaKpiSheetConfigForm';
import ResetPasswordForm from './ResetPasswordForm';
import AutoLoginLink from './AutoLoginLink';
import ImpersonateButton from './ImpersonateButton';
import SyncControlForm, { SyncStateRow } from './SyncControlForm';
import { computeBackfillProgress } from '@/lib/metaSync';
import { fetchSheetRows, SheetError } from '@/lib/sheets';
import { fetchMetaKpiSheetRows } from '@/lib/metaKpiSheet';

interface ClientDetail {
  id: string;
  name: string;
  email: string;
  created_at: string;
  auto_login_token: string | null;
  campaign_filter: string;
  ad_account_ids: string[];
  show_account: boolean;
  sheet_id: string;
  sheet_tab: string;
  google_sheet_tab: string;
  google_data_source: 'sheet' | 'api';
  google_ads_customer_ids: string[];
  google_campaign_filter: string;
  use_sheet_for_leads: boolean;
  leads_source: 'meta' | 'sheet' | 'ghl';
  show_bookings: boolean;
  show_book_rate: boolean;
  ghl_location_id: string;
  ghl_leads_tag: string;
  has_ghl_token: boolean;
  data_source: 'live' | 'cached';
  cpa_sheet_id: string;
  cpa_sheet_tab: string;
  show_cpa: boolean;
  retainer_mode: 'flat' | 'monthly';
  retainer_flat_amount: number;
  ltv_value: number;
  show_ltv: boolean;
  active: boolean;
  show_creative_campaign_breakdown: boolean;
  show_creatives_v3: boolean;
  enable_cross_account_creative_tagging: boolean;
  show_theme_breakdown: boolean;
  show_insights: boolean;
  show_gmn_report: boolean;
  hide_adset_ad_tabs: boolean;
  enable_page_image_fallback: boolean;
  show_meta_lead_names: boolean;
  meta_kpi_sheet_id: string;
  meta_kpi_sheet_tab: string;
  show_meta_kpi_sheet: boolean;
  is_rollup: boolean;
  location_address: string;
  coach_name: string;
  monthly_ad_budget: string | null;
  location_lat: number | null;
  location_lng: number | null;
  geocode_error: string | null;
}

interface RetainerRow {
  month: string; // "YYYY-MM"
  amount: number;
}

interface SyncStateDbRow {
  account_id: string;
  status: 'idle' | 'running' | 'error';
  last_synced_at: string | null;
  backfill_complete: boolean;
  earliest_synced: string | null;
  newest_synced: string | null;
  creatives_backfill_complete: boolean;
  creatives_earliest_synced: string | null;
  creatives_newest_synced: string | null;
  last_error: string | null;
}

interface AgencyAccount {
  id: string;
  name: string;
  bmLabel?: string;
}

interface BmConnectionRow {
  label: string;
  account_ids: string[];
  accounts_json: { id: string; name?: string }[];
}

export default async function ClientDetailPage({ params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!session || session.user.role !== 'admin') redirect('/login');

  const [client] = await query<ClientDetail>(`
    SELECT c.id, c.name, c.campaign_filter, c.ad_account_ids, c.show_account,
           c.sheet_id, c.sheet_tab, c.google_sheet_tab, c.use_sheet_for_leads,
           c.google_data_source, c.google_ads_customer_ids, c.google_campaign_filter,
           c.leads_source, c.show_bookings, c.show_book_rate, c.ghl_location_id, c.ghl_leads_tag,
           (length(c.ghl_token_enc) > 0) AS has_ghl_token, c.data_source,
           c.cpa_sheet_id, c.cpa_sheet_tab, c.show_cpa, c.retainer_mode, c.retainer_flat_amount,
           c.ltv_value, c.show_ltv, c.active, c.show_creative_campaign_breakdown, c.show_creatives_v3,
           c.enable_cross_account_creative_tagging, c.show_theme_breakdown, c.show_insights, c.show_gmn_report, c.hide_adset_ad_tabs,
           c.enable_page_image_fallback, c.show_meta_lead_names,
           c.meta_kpi_sheet_id, c.meta_kpi_sheet_tab, c.show_meta_kpi_sheet,
           c.is_rollup, c.location_address, c.coach_name, c.monthly_ad_budget::text AS monthly_ad_budget, c.location_lat, c.location_lng, c.geocode_error,
           c.created_at, u.email, u.auto_login_token
    FROM clients c
    JOIN client_users cu ON cu.client_id = c.id
    JOIN users u ON u.id = cu.user_id
    WHERE c.id = $1
  `, [params.id]);

  if (!client) redirect('/admin');

  // GMN Coach options: coach logins (Settings → Coaches) plus any name already
  // on a client, de-duplicated case-insensitively, logins first.
  const [coachLogins, coachNamesOnClients] = await Promise.all([
    query<{ coach_name: string }>(`SELECT DISTINCT btrim(coach_name) AS coach_name FROM users WHERE role = 'coach' AND btrim(coach_name) <> '' ORDER BY 1`)
      .catch(() => [] as { coach_name: string }[]),
    listCoachNames().catch(() => [] as string[]),
  ]);
  const coachOptions: string[] = [];
  for (const n of [...coachLogins.map(r => r.coach_name), ...coachNamesOnClients]) {
    if (!coachOptions.some(o => o.toLowerCase() === n.toLowerCase())) coachOptions.push(n);
  }

  // Published GMN Marketing Report months (the table is created lazily in db.ts,
  // so tolerate it not existing yet on a fresh database).
  const gmnReportMonths = await query<{ month: string }>(
    `SELECT to_char(month, 'YYYY-MM') AS month FROM client_monthly_reports
     WHERE client_id = $1 AND published_at IS NOT NULL ORDER BY month DESC`, [params.id]
  ).catch(() => [] as { month: string }[]);

  // Google's CSV export silently serves the default tab instead of erroring
  // when a configured tab name no longer exists (see lib/sheets.ts), so a
  // renamed/deleted tab produces no error anywhere — the dashboard just
  // quietly undercounts. Surface it here, admin-side, rather than on the
  // client's own dashboard.
  let sheetTabWarning: string | null = null;
  if (client.sheet_id && client.sheet_tab) {
    try {
      const { failedTabs } = await fetchSheetRows(client.sheet_id, client.sheet_tab);
      if (failedTabs.length > 0) {
        sheetTabWarning = failedTabs.length === 1
          ? `Tab "${failedTabs[0]}" did not resolve — it may have been renamed or deleted. Leads from this tab are being silently excluded.`
          : `${failedTabs.length} tabs did not resolve — they may have been renamed or deleted: ${failedTabs.map(t => `"${t}"`).join(', ')}. Leads from these tabs are being silently excluded.`;
      }
    } catch (err) {
      if (err instanceof SheetError && err.code === 'TAB_NOT_FOUND') {
        sheetTabWarning = `Tab "${client.sheet_tab}" did not resolve — it may have been renamed or deleted. Leads are being silently excluded.`;
      }
      // Other SheetError codes (NOT_PUBLIC, MISSING_COLUMNS, UPSTREAM_5XX) are
      // left unsurfaced here — they're either already visible on the client
      // dashboard's own error state or not this-tab-name-specific.
    }
  }

  // Meta KPI sheet's month->tab mapping. Fetched here (not just the raw
  // sheet_id) since the admin form now needs a full row list, and the
  // mismatch check below needs to walk every configured month, not just one.
  const metaKpiSheetTabDbRows = await query<{ month: string; tab_name: string }>(
    `SELECT to_char(month, 'YYYY-MM') AS month, tab_name FROM client_meta_kpi_sheet_tabs WHERE client_id = $1 ORDER BY month DESC`,
    [client.id]
  );
  const metaKpiSheetTabs = metaKpiSheetTabDbRows.map(r => ({ month: r.month, tabName: r.tab_name }));

  // Same silent-fallback risk as the leads sheet above, for the Meta KPI
  // sheet (Bookings/Joins + filter dimensions) — this one has no
  // tabLikelyMatches-style safety net (no campaign-name check in
  // metaKpiSheet.ts), so a MISSING_COLUMNS or fetch failure is the only
  // signal available; surface it here rather than let it fail silently on
  // first dashboard load. Checks every configured month, not just one —
  // a typo in any single month's tab name would otherwise go unnoticed
  // (the dashboard just silently falls back to cache for that month).
  const metaKpiSheetWarnings: string[] = [];
  if (client.meta_kpi_sheet_id) {
    for (const { month, tabName } of metaKpiSheetTabs) {
      try {
        await fetchMetaKpiSheetRows(client.meta_kpi_sheet_id, tabName);
      } catch (err) {
        if (err instanceof SheetError) {
          metaKpiSheetWarnings.push(`${month}: tab "${tabName}" failed to load — ${err.message}`);
        }
      }
    }
  }

  // Google Ads API sync status across this client's Google accounts — the
  // oldest "synced through" date is what its dashboard can rely on.
  const googleSyncRows = (client.google_ads_customer_ids?.length ?? 0) > 0
    ? await query<{ synced_through: string | null; last_error: string | null }>(
        `SELECT to_char(last_success_until, 'YYYY-MM-DD') AS synced_through, last_error
         FROM google_ads_sync_state WHERE customer_id = ANY($1)`,
        [client.google_ads_customer_ids]
      ).catch(() => [] as { synced_through: string | null; last_error: string | null }[])
    : [];
  const googleSyncedThrough = googleSyncRows.length === client.google_ads_customer_ids.length && googleSyncRows.every(r => r.synced_through)
    ? googleSyncRows.map(r => r.synced_through as string).sort()[0]
    : null;
  const googleLastError = googleSyncRows.find(r => r.last_error)?.last_error ?? null;

  const retainerDbRows = await query<{ month: string; amount: string }>(
    `SELECT to_char(month, 'YYYY-MM') AS month, amount FROM client_retainers WHERE client_id = $1 ORDER BY month DESC`,
    [client.id]
  );
  const retainers: RetainerRow[] = retainerDbRows.map(r => ({ month: r.month, amount: Number(r.amount) }));

  // Build a unified list of accounts across all BM connections so the admin
  // can assign accounts from any BM to this client.
  const bmRows = await query<BmConnectionRow>(
    `SELECT label, account_ids, accounts_json
     FROM agency_bm_connections
     ORDER BY sort_order ASC, created_at ASC`
  );
  const agencyAccounts: AgencyAccount[] = [];
  for (const bm of bmRows) {
    const nameById = new Map<string, string>();
    for (const a of bm.accounts_json || []) if (a.id) nameById.set(a.id, a.name || '');
    for (const id of bm.account_ids || []) {
      agencyAccounts.push({ id, name: nameById.get(id) || '', bmLabel: bm.label });
    }
  }
  const nameByAccountId = new Map(agencyAccounts.map(a => [a.id, a.name] as const));

  // Sync status for whichever accounts this client can see (its own scope if
  // set, else every agency account — same resolution as getClientConnection()).
  const scopedAccountIds = client.ad_account_ids?.length > 0
    ? client.ad_account_ids
    : agencyAccounts.map(a => a.id);
  const syncRows = scopedAccountIds.length > 0
    ? await query<SyncStateDbRow>(
        `SELECT account_id, status, last_synced_at, backfill_complete, earliest_synced, newest_synced,
                creatives_backfill_complete, creatives_earliest_synced, creatives_newest_synced, last_error
         FROM agency_meta_sync_state
         WHERE account_id = ANY($1)`,
        [scopedAccountIds]
      )
    : [];
  const syncRowByAccountId = new Map(syncRows.map(r => [r.account_id, r] as const));
  const syncStates: SyncStateRow[] = scopedAccountIds.map(accountId => {
    const row = syncRowByAccountId.get(accountId);
    const progress = computeBackfillProgress({
      newest_synced: row?.newest_synced ?? null,
      earliest_synced: row?.earliest_synced ?? null,
      backfill_complete: row?.backfill_complete ?? false,
      creatives_newest_synced: row?.creatives_newest_synced ?? null,
      creatives_earliest_synced: row?.creatives_earliest_synced ?? null,
      creatives_backfill_complete: row?.creatives_backfill_complete ?? false,
    });
    return {
      accountId,
      accountName: nameByAccountId.get(accountId) || '',
      status: row?.status ?? 'idle',
      lastSyncedAt: row?.last_synced_at ?? null,
      backfillComplete: progress.complete,
      earliestSynced: row?.earliest_synced ?? null,
      lastError: row?.last_error ?? null,
      monthsTotal: progress.monthsTotal,
      monthsDone: progress.monthsDone,
    };
  });

  return (
    <div className="min-h-screen bg-slate-950 p-6">
      <div className="max-w-2xl mx-auto space-y-6">
        <div>
          <a href="/admin" className="text-sm text-slate-400 hover:text-white">← Back to admin</a>
        </div>

        {/* Client info */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6">
          <div className="flex items-start justify-between mb-4">
            <div>
              <h1 className="text-lg font-bold text-white">{client.name}</h1>
              <p className="text-sm text-slate-400 mt-0.5">{client.email}</p>
            </div>
            <span className="text-xs text-slate-500">
              Created {new Date(client.created_at).toLocaleDateString()}
            </span>
          </div>
          <ImpersonateButton clientId={client.id} clientName={client.name} />
          <p className="mt-2 text-xs text-slate-500">
            Opens this client&apos;s dashboard as if you were signed in as them. A banner at the top lets you return to admin.
          </p>
          <div className="mt-4 pt-4 border-t border-slate-800">
            <ActiveToggle clientId={client.id} current={client.active ?? true} />
          </div>
          <div className="mt-4 pt-4 border-t border-slate-800">
            <IsRollupToggle clientId={client.id} current={client.is_rollup ?? false} />
          </div>
          {!client.is_rollup && (
            <div className="mt-4 pt-4 border-t border-slate-800">
              <CoachSelect clientId={client.id} current={client.coach_name ?? ''} options={coachOptions} />
            </div>
          )}
          {!client.is_rollup && (
            <div className="mt-4 pt-4 border-t border-slate-800">
              <BudgetInput clientId={client.id} current={client.monthly_ad_budget === null ? null : Number(client.monthly_ad_budget)} />
            </div>
          )}
          {!client.is_rollup && (
            <div className="mt-4 pt-4 border-t border-slate-800 text-xs text-slate-400">
              <span className="text-slate-500 uppercase tracking-wider text-[10px] font-semibold">Location</span>{' '}
              {client.location_address
                ? <>
                    <span className="text-slate-300">{client.location_address}</span>
                    {client.location_lat !== null && client.location_lng !== null
                      ? <span className="ml-2 text-emerald-400">geocoded ({Number(client.location_lat).toFixed(4)}, {Number(client.location_lng).toFixed(4)})</span>
                      : client.geocode_error
                        ? <span className="ml-2 text-red-400">geocode failed: {client.geocode_error}</span>
                        : <span className="ml-2 text-amber-400">not geocoded yet</span>}
                  </>
                : <span className="text-amber-400">no address on file — set via the marketing sheet sync or the client PATCH</span>}
            </div>
          )}
        </div>

        {/* Ad Account Assignment */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-base font-semibold text-white mb-1">Ad Accounts</h2>
          <p className="text-sm text-slate-400 mb-5">
            Select which agency ad accounts this client can see data from.
          </p>
          <AdAccountSelector
            clientId={client.id}
            agencyAccounts={agencyAccounts}
            currentAccountIds={client.ad_account_ids ?? []}
          />
        </div>

        {/* Data source & sync */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-base font-semibold text-white mb-1">Data Source &amp; Sync</h2>
          <p className="text-sm text-slate-400 mb-5">
            Switch between live Meta API fetches and a locally-synced copy — useful for high-campaign-count
            accounts that hit Meta&apos;s rate/row-cap limits on live loads.
          </p>
          <SyncControlForm
            clientId={client.id}
            initialDataSource={client.data_source ?? 'live'}
            syncStates={syncStates}
          />
        </div>

        {/* Dashboard display settings */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-base font-semibold text-white mb-1">Dashboard Display</h2>
          <p className="text-sm text-slate-400 mb-5">Control what this client sees on their dashboard.</p>
          <div className="space-y-4 divide-y divide-slate-800">
            <ShowAccountToggle clientId={client.id} current={client.show_account ?? false} />
            <div className="pt-4">
              <ShowCreativeCampaignBreakdownToggle clientId={client.id} current={client.show_creative_campaign_breakdown ?? false} />
            </div>
            <div className="pt-4">
              <ShowCreativesV3Toggle clientId={client.id} current={client.show_creatives_v3 ?? false} />
            </div>
            <div className="pt-4">
              <EnableCrossAccountCreativeTaggingToggle clientId={client.id} current={client.enable_cross_account_creative_tagging ?? false} />
            </div>
            <div className="pt-4">
              <ShowThemeBreakdownToggle clientId={client.id} current={client.show_theme_breakdown ?? false} />
            </div>
            <div className="pt-4">
              <ShowInsightsToggle clientId={client.id} current={client.show_insights ?? false} />
            </div>
            <div className="pt-4">
              <ShowGmnReportToggle clientId={client.id} current={client.show_gmn_report ?? false} publishedMonths={gmnReportMonths.map(r => r.month)} />
            </div>
            <div className="pt-4">
              <HideAdsetAdTabsToggle clientId={client.id} current={client.hide_adset_ad_tabs ?? false} />
            </div>
            <div className="pt-4">
              <EnablePageImageFallbackToggle clientId={client.id} current={client.enable_page_image_fallback ?? false} />
            </div>
            <div className="pt-4">
              <ShowMetaLeadNamesToggle
                clientId={client.id}
                current={client.show_meta_lead_names ?? false}
                leadsSource={client.leads_source ?? 'meta'}
              />
            </div>
          </div>
        </div>

        {/* Google Sheet config */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-base font-semibold text-white mb-1">Google Sheet — Leads</h2>
          <p className="text-sm text-slate-400 mb-5">
            Connect a Google Sheet to show leads data on this client&apos;s dashboard.
          </p>
          {sheetTabWarning && (
            <div className="mb-5 p-3 bg-amber-500/10 border border-amber-500/20 rounded-lg text-sm text-amber-300">
              <strong>Tab mismatch detected.</strong> {sheetTabWarning}
            </div>
          )}
          <SheetConfigForm
            clientId={client.id}
            currentSheetId={client.sheet_id ?? ''}
            currentSheetTab={client.sheet_tab ?? ''}
            currentGoogleSheetTab={client.google_sheet_tab ?? ''}
            currentLeadsSource={client.leads_source ?? 'meta'}
            hasGhlToken={!!client.has_ghl_token}
          />
        </div>

        {/* Google Ads API */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-base font-semibold text-white mb-1">Google Ads</h2>
          <p className="text-sm text-slate-400 mb-5">
            Where this client&apos;s Google Ads dashboard gets its numbers.
          </p>
          <GoogleAdsConfigForm
            clientId={client.id}
            currentDataSource={client.google_data_source ?? 'sheet'}
            currentCustomerIds={client.google_ads_customer_ids ?? []}
            currentCampaignFilter={client.google_campaign_filter ?? ''}
            syncedThrough={googleSyncedThrough}
            lastError={googleLastError}
          />
        </div>

        {/* GoHighLevel — Bookings */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-base font-semibold text-white mb-1">GoHighLevel — Bookings</h2>
          <p className="text-sm text-slate-400 mb-5">
            Connect a GHL Private Integration token to surface booked-contact attribution on the dashboard. Counts contacts tagged <span className="font-mono text-slate-300">booked appointment</span> within 30 days of opt-in.
          </p>
          <GhlConfigForm
            clientId={client.id}
            hasToken={!!client.has_ghl_token}
            currentLocationId={client.ghl_location_id ?? ''}
            currentLeadsTag={client.ghl_leads_tag ?? ''}
            currentShowBookings={client.show_bookings ?? false}
            currentShowBookRate={client.show_book_rate ?? false}
          />
        </div>

        {/* CPA — acquisitions sheet + retainer */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-base font-semibold text-white mb-1">CPA — Acquisitions &amp; Retainer</h2>
          <p className="text-sm text-slate-400 mb-5">
            Connect a Google Sheet of leads (won leads count as acquisitions) and set the monthly retainer to show a CPA KPI card: (Meta spend + prorated retainer) &divide; won leads.
          </p>
          <CpaConfigForm
            clientId={client.id}
            currentSheetId={client.cpa_sheet_id ?? ''}
            currentSheetTab={client.cpa_sheet_tab ?? ''}
            currentShowCpa={client.show_cpa ?? false}
            currentRetainerMode={client.retainer_mode ?? 'flat'}
            currentRetainerFlatAmount={client.retainer_flat_amount ?? 0}
            currentRetainers={retainers}
          />
        </div>

        {/* LTV — won leads (from the CPA sheet above) x a per-sale value */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-base font-semibold text-white mb-1">LTV — Lifetime Value</h2>
          <p className="text-sm text-slate-400 mb-5">
            Show an LTV KPI card: won leads in the selected date range &times; a fixed value per sale.
          </p>
          <LtvConfigForm
            clientId={client.id}
            currentLtvValue={client.ltv_value ?? 0}
            currentShowLtv={client.show_ltv ?? false}
          />
        </div>

        {/* Meta KPI sheet — Bookings/Joins + Campaign Type/Offer/Location/State/Landing Page filters */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-base font-semibold text-white mb-1">Meta KPI Sheet</h2>
          <p className="text-sm text-slate-400 mb-5">
            Connect the Apps-Script-exported Account sheet to add Bookings and Joins KPI cards, filterable by Campaign Type, Offer, Location Name, State, and Landing Page &mdash; fields Meta&apos;s own API doesn&apos;t carry.
          </p>
          {metaKpiSheetWarnings.length > 0 && (
            <div className="mb-4 p-3 bg-amber-950/40 border border-amber-800/60 rounded-lg text-xs text-amber-300 space-y-1">
              <strong>Sheet error{metaKpiSheetWarnings.length > 1 ? 's' : ''}.</strong>
              <ul className="list-disc list-inside">
                {metaKpiSheetWarnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            </div>
          )}
          <MetaKpiSheetConfigForm
            clientId={client.id}
            currentSheetId={client.meta_kpi_sheet_id ?? ''}
            currentEnabled={client.show_meta_kpi_sheet ?? false}
            currentTabs={metaKpiSheetTabs}
          />
        </div>

        {/* Auto-login link for GHL embed */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-base font-semibold text-white mb-1">Auto-Login Link</h2>
          <p className="text-sm text-slate-400 mb-5">
            Use this URL as the iframe src in GoHighLevel. The client lands directly on their dashboard — no password needed.
          </p>
          <AutoLoginLink clientId={client.id} initialToken={client.auto_login_token} />
        </div>

        {/* Reset password */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-base font-semibold text-white mb-1">Reset Password</h2>
          <p className="text-sm text-slate-400 mb-5">
            Override this client&apos;s password. They&apos;ll need to sign in with the new password next time.
          </p>
          <ResetPasswordForm clientId={client.id} clientEmail={client.email} />
        </div>

        {/* Campaign filter */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6">
          <h2 className="text-base font-semibold text-white mb-1">Campaign Filter</h2>
          <p className="text-sm text-slate-400 mb-5">
            Campaigns whose name contains this keyword (case-insensitive) will be shown to this client.
            Leave blank to show all campaigns — not recommended.
          </p>
          <CampaignFilterForm clientId={client.id} currentFilter={client.campaign_filter} />
        </div>
      </div>
    </div>
  );
}
