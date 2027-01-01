import { requireStaffPage, can } from '@/lib/staffAuth';
import { canSee } from '@/lib/features';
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
import ShowMarketingChangesToggle from './ShowMarketingChangesToggle';
import ActiveToggle from './ActiveToggle';
import IsRollupToggle from './IsRollupToggle';
import CoachSelect from './CoachSelect';
import BudgetInput from './BudgetInput';
import BoardOrderInput from './BoardOrderInput';
import ClientDetailsForm from './ClientDetailsForm';
import MondaySync from './MondaySync';
import HideCreativeTaggingToggle from './HideCreativeTaggingToggle';
import ChatgptAdsConfigForm from './ChatgptAdsConfigForm';
import { listCoachNames } from '@/lib/coach/scope';
import SheetConfigForm from './SheetConfigForm';
import GoogleAdsConfigForm from './GoogleAdsConfigForm';
import GhlConfigForm from './GhlConfigForm';
import BookingCalendarsBox from './BookingCalendarsBox';
import CpaConfigForm from './CpaConfigForm';
import LtvConfigForm from './LtvConfigForm';
import MetaKpiSheetConfigForm from './MetaKpiSheetConfigForm';
import ResetPasswordForm from './ResetPasswordForm';
import LoginEmailForm from '../../LoginEmailForm';
import AutoLoginLink from './AutoLoginLink';
import ImpersonateButton from './ImpersonateButton';
import SectionNav from './SectionNav';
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
  user_id: string;
  contact_email: string;
  cc_emails: string[] | null;
  campaign_filter: string;
  ad_account_ids: string[];
  show_account: boolean;
  sheet_id: string;
  sheet_tab: string;
  google_sheet_tab: string;
  google_data_source: 'sheet' | 'api';
  google_ads_customer_ids: string[];
  google_campaign_filter: string;
  google_leads_source: 'google' | 'ghl';
  use_sheet_for_leads: boolean;
  leads_source: 'meta' | 'sheet' | 'ghl';
  show_bookings: boolean;
  sps_cards_mode: 'off' | 'coach' | 'all';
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
  show_marketing_changes: boolean;
  meta_kpi_sheet_id: string;
  meta_kpi_sheet_tab: string;
  show_meta_kpi_sheet: boolean;
  is_rollup: boolean;
  location_address: string;
  coach_name: string;
  monthly_ad_budget: string | null;
  sort_order: number;
  location_lat: number | null;
  location_lng: number | null;
  geocode_error: string | null;
  marketing_type: string;
  offer: string;
  offer_details: string;
  launch_date: string | null;
  client_contact_name: string;
  owner_email: string;
  owner_phone: string;
  gym_email: string;
  gym_phone: string;
  sheet_retainer: string | null;
  next_invoice_amount: string | null;
  next_invoice_date: string | null;
  hide_creative_tagging: boolean;
  has_chatgpt_key: boolean;
  chatgpt_ads_account_id: string;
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

export default async function ClientDetailPage({ params, searchParams }: { params: { id: string }; searchParams: { sync?: string } }) {
  const staff = await requireStaffPage('clients.view');
  const canEdit = can(staff, 'clients.edit');
  const showBuild = await canSee('build_dashboard', { email: staff.email, isAdmin: true });
  const canAccounts = can(staff, 'clients.accounts');
  const canSecrets = can(staff, 'clients.secrets');
  const canImpersonate = can(staff, 'clients.impersonate');
  const canSync = can(staff, 'sync.run');

  const [client] = await query<ClientDetail>(`
    SELECT c.id, c.name, c.campaign_filter, c.ad_account_ids, c.show_account,
           c.sheet_id, c.sheet_tab, c.google_sheet_tab, c.use_sheet_for_leads,
           c.google_data_source, c.google_ads_customer_ids, c.google_campaign_filter, c.google_leads_source,
           c.leads_source, c.show_bookings, c.sps_cards_mode, c.show_book_rate, c.ghl_location_id, c.ghl_leads_tag,
           (length(c.ghl_token_enc) > 0) AS has_ghl_token, c.data_source,
           c.cpa_sheet_id, c.cpa_sheet_tab, c.show_cpa, c.retainer_mode, c.retainer_flat_amount,
           c.ltv_value, c.show_ltv, c.active, c.show_creative_campaign_breakdown, c.show_creatives_v3,
           c.enable_cross_account_creative_tagging, c.show_theme_breakdown, c.show_insights, c.show_gmn_report, c.hide_adset_ad_tabs,
           c.enable_page_image_fallback, c.show_meta_lead_names, c.show_marketing_changes,
           c.meta_kpi_sheet_id, c.meta_kpi_sheet_tab, c.show_meta_kpi_sheet,
           c.is_rollup, c.location_address, c.coach_name, c.monthly_ad_budget::text AS monthly_ad_budget, c.sort_order, c.location_lat, c.location_lng, c.geocode_error,
           c.marketing_type, c.offer, c.offer_details, to_char(c.launch_date, 'YYYY-MM-DD') AS launch_date, c.client_contact_name,
           c.owner_email, c.owner_phone, c.gym_email, c.gym_phone, c.sheet_retainer::text AS sheet_retainer,
           c.next_invoice_amount::text AS next_invoice_amount, to_char(c.next_invoice_date, 'YYYY-MM-DD') AS next_invoice_date,
           c.hide_creative_tagging, (length(c.chatgpt_ads_key_enc) > 0) AS has_chatgpt_key, c.chatgpt_ads_account_id,
           c.created_at, u.id AS user_id, u.email, u.auto_login_token, COALESCE(to_jsonb(u) ->> 'contact_email', '') AS contact_email, to_jsonb(u) -> 'cc_emails' AS cc_emails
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

  // Who this client sits between on the coach board (same grouping and order as CoachBoard.tsx).
  const onBoard = !client.active ? [] : (await query<{ id: string; name: string; order: number }>(
    `SELECT id, name, sort_order AS "order" FROM clients WHERE active AND is_rollup = $1 AND ($1 OR marketing_type = $2)`, [!!client.is_rollup, client.marketing_type ?? '']
  )).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  const boardIndex = onBoard.findIndex(c => c.id === client.id);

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

  // ── Header chips + section nav ────────────────────────────────────────────
  const ownAccounts = client.ad_account_ids ?? [];
  const googleOn = (client.google_ads_customer_ids?.length ?? 0) > 0 || !!client.google_sheet_tab;
  const syncErrors = syncStates.filter(s => s.lastError).length;
  const leadsFrom = client.leads_source === 'ghl' ? 'GHL' : client.leads_source === 'sheet' ? 'Sheet' : 'Meta';
  const chip = 'text-[11px] px-2 py-0.5 rounded-full border whitespace-nowrap';
  const featuresOn = [
    client.show_account, client.show_creative_campaign_breakdown, client.show_creatives_v3,
    client.enable_cross_account_creative_tagging, client.show_theme_breakdown, client.show_insights,
    client.show_gmn_report, client.hide_adset_ad_tabs, client.enable_page_image_fallback, client.show_meta_lead_names, client.show_marketing_changes,
    client.hide_creative_tagging,
  ].filter(Boolean).length;

  const sections = [
    { id: 'overview', label: 'Overview' },
    { id: 'details', label: 'Client details' },
    { id: 'meta', label: 'Meta', warn: ownAccounts.length === 0 || !client.campaign_filter || syncErrors > 0 },
    { id: 'google', label: 'Google Ads', warn: !!googleLastError },
    { id: 'chatgpt', label: 'ChatGPT Ads' },
    { id: 'leads', label: 'Leads & Bookings', warn: !!sheetTabWarning || metaKpiSheetWarnings.length > 0 },
    { id: 'revenue', label: 'CPA & LTV' },
    { id: 'features', label: 'Dashboard features' },
    ...(canSecrets ? [{ id: 'access', label: 'Login & access' }] : []),
  ];

  return (
    <div className="p-4 sm:p-6">
      <div className="max-w-6xl mx-auto">
        <a href="/admin" className="text-sm text-slate-400 hover:text-white">← Clients</a>

        {/* Header */}
        <div className="mt-3 mb-6 bg-slate-900 border border-slate-800 rounded-xl p-5 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className={`w-2 h-2 rounded-full shrink-0 ${client.active ? 'bg-emerald-400' : 'bg-slate-600'}`} />
              <h1 className="text-xl font-bold text-white truncate">{client.name}</h1>
            </div>
            <p className="text-sm text-slate-400 mt-0.5 pl-4">{client.email} · created {new Date(client.created_at).toLocaleDateString()}</p>
            <div className="flex flex-wrap gap-1.5 mt-3 pl-4">
              <span className={`${chip} ${client.active ? 'border-emerald-500/30 text-emerald-300' : 'border-slate-700 text-slate-400'}`}>{client.active ? 'Active' : 'Inactive'}</span>
              {client.is_rollup && <span className={`${chip} border-violet-500/30 text-violet-300`}>Rollup</span>}
              <span className={`${chip} ${ownAccounts.length ? 'border-blue-500/30 text-blue-300' : 'border-amber-500/30 text-amber-300'}`}>
                Meta · {ownAccounts.length ? `${ownAccounts.length} account${ownAccounts.length > 1 ? 's' : ''}` : 'no accounts'} · {client.data_source === 'cached' ? 'cached' : 'live'}
              </span>
              {googleOn && <span className={`${chip} border-amber-500/30 text-amber-300`}>Google · {client.google_data_source === 'api' ? 'API' : 'sheet'}</span>}
              <span className={`${chip} ${client.has_ghl_token ? 'border-emerald-500/30 text-emerald-300' : 'border-slate-700 text-slate-500'}`}>GHL {client.has_ghl_token ? 'connected' : 'not connected'}</span>
              <span className={`${chip} border-slate-700 text-slate-300`}>Leads from {leadsFrom}</span>
              {client.coach_name && <span className={`${chip} border-slate-700 text-slate-300`}>Coach: {client.coach_name}</span>}
            </div>
          </div>
          {canImpersonate && (
            <div className="shrink-0">
              <ImpersonateButton clientId={client.id} clientName={client.name} />
              <p className="mt-1.5 text-[11px] text-slate-500 max-w-[220px]">Opens their dashboard as them; a banner takes you back.</p>
            </div>
          )}
        </div>

        {!canEdit && (
          <div className="mb-6 p-3 rounded-lg border border-slate-700 bg-slate-900 text-sm text-slate-300">
            Read-only: you can view this client&apos;s settings but not change them{canAccounts ? ' (except its ad accounts)' : ''}. Ask someone with Users &amp; Access to grant <strong>Edit client settings</strong>.
          </div>
        )}

        <div className="lg:grid lg:grid-cols-[190px_minmax(0,1fr)] lg:gap-6">
          <aside className="mb-4 lg:mb-0">
            <div className="lg:sticky lg:top-6"><SectionNav sections={sections} /></div>
          </aside>

          <div className="space-y-6 min-w-0">
            {/* Overview */}
            <Section locked={!canEdit} id="overview" title="Overview" desc="Status, coach, budget, board order and location.">
              <div className="space-y-4 divide-y divide-slate-800">
                <ActiveToggle clientId={client.id} current={client.active ?? true} />
                <fieldset disabled={!canAccounts} className="pt-4 min-w-0"><IsRollupToggle clientId={client.id} current={client.is_rollup ?? false} /></fieldset>
                {!client.is_rollup && (
                  <div className="pt-4 grid gap-4 md:grid-cols-2">
                    <CoachSelect clientId={client.id} current={client.coach_name ?? ''} options={coachOptions} />
                    <BudgetInput clientId={client.id} current={client.monthly_ad_budget === null ? null : Number(client.monthly_ad_budget)} />
                  </div>
                )}
                <div className="pt-4">
                  <BoardOrderInput clientId={client.id} current={client.sort_order}
                    neighbours={boardIndex < 0 ? null : { before: onBoard[boardIndex - 1] ?? null, after: onBoard[boardIndex + 1] ?? null }} />
                </div>
                {!client.is_rollup && (
                  <div className="pt-4 text-xs text-slate-400">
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
                      : <span className="text-amber-400">no address on file — add it under Client details</span>}
                  </div>
                )}
              </div>
            </Section>

            {/* Client details */}
            <Section locked={!canEdit} id="details" title="Client details" desc={`Name, offer, contacts, address, retainer and next invoice. ${showBuild ? 'Sync them from monday.com, or edit here' : 'Normally filled by the marketing sheet sync'}; each field saves when you leave it.`}>
              {showBuild && canEdit && !client.is_rollup && <MondaySync clientId={client.id} name={client.name} auto={searchParams.sync === 'monday'} />}
              <ClientDetailsForm
                clientId={client.id}
                initial={{
                  name: client.name ?? '',
                  marketing_type: client.marketing_type ?? '',
                  offer: client.offer ?? '',
                  offer_details: client.offer_details ?? '',
                  launch_date: client.launch_date ?? '',
                  client_contact_name: client.client_contact_name ?? '',
                  owner_email: client.owner_email ?? '',
                  owner_phone: client.owner_phone ?? '',
                  gym_email: client.gym_email ?? '',
                  gym_phone: client.gym_phone ?? '',
                  location_address: client.location_address ?? '',
                  sheet_retainer: client.sheet_retainer === null ? '' : String(Number(client.sheet_retainer)),
                  next_invoice_amount: client.next_invoice_amount === null ? '' : String(Number(client.next_invoice_amount)),
                  next_invoice_date: client.next_invoice_date ?? '',
                }}
              />
            </Section>

            {/* Meta */}
            <Section id="meta" title="Meta" desc="Which ad accounts and campaigns this client sees, and where the numbers come from.">
              <SubHead title="Ad accounts" desc="Agency ad accounts this client can see data from." />
              <fieldset disabled={!canAccounts} className="min-w-0">
                <AdAccountSelector clientId={client.id} agencyAccounts={agencyAccounts} currentAccountIds={ownAccounts} />
              </fieldset>
              <Divider />
              <SubHead title="Campaign filter" desc="Campaigns whose name contains this keyword (case-insensitive) are shown. Blank shows every campaign — not recommended." />
              <fieldset disabled={!canEdit || !canAccounts} className="min-w-0">
                <CampaignFilterForm clientId={client.id} currentFilter={client.campaign_filter} />
              </fieldset>
              <Divider />
              <SubHead title="Data source & sync" desc="Live Meta API fetches, or the nightly synced copy — use cached for accounts that hit Meta's rate/row limits." />
              <fieldset disabled={!canEdit && !canSync} className="min-w-0">
                <SyncControlForm clientId={client.id} initialDataSource={client.data_source ?? 'live'} syncStates={syncStates} />
              </fieldset>
            </Section>

            {/* Google Ads */}
            <Section locked={!canEdit} id="google" title="Google Ads" desc="Where this client's Google Ads dashboard gets its numbers.">
              <GoogleAdsConfigForm
                clientId={client.id}
                currentDataSource={client.google_data_source ?? 'sheet'}
                currentCustomerIds={client.google_ads_customer_ids ?? []}
                currentCampaignFilter={client.google_campaign_filter ?? ''}
                currentLeadsSource={client.google_leads_source === 'ghl' ? 'ghl' : 'google'}
                hasGhl={!!client.has_ghl_token && !!client.ghl_location_id}
                syncedThrough={googleSyncedThrough}
                lastError={googleLastError}
              />
            </Section>

            {/* ChatGPT Ads */}
            <Section locked={!canEdit} id="chatgpt" title="ChatGPT Ads" desc="API key for this client's ChatGPT Ads tab.">
              <ChatgptAdsConfigForm clientId={client.id} hasKey={!!client.has_chatgpt_key} accountId={client.chatgpt_ads_account_id ?? ''} />
            </Section>

            {/* Leads & bookings */}
            <Section locked={!canEdit} id="leads" title="Leads & Bookings" desc="Leads sheet, GoHighLevel and the Meta KPI sheet.">
              <SubHead title="Google Sheet — leads" desc="Connect a Google Sheet to show leads on the dashboard, and pick where the Leads card counts from." />
              {sheetTabWarning && <Warn><strong>Tab mismatch detected.</strong> {sheetTabWarning}</Warn>}
              <SheetConfigForm
                clientId={client.id}
                currentSheetId={client.sheet_id ?? ''}
                currentSheetTab={client.sheet_tab ?? ''}
                currentGoogleSheetTab={client.google_sheet_tab ?? ''}
                currentLeadsSource={client.leads_source ?? 'meta'}
                hasGhlToken={!!client.has_ghl_token}
              />
              <Divider />
              <SubHead title="GoHighLevel" desc={<>GHL Private Integration token for leads and bookings. Bookings count contacts tagged <span className="font-mono text-slate-300">booked appointment</span> within 30 days of opt-in.</>} />
              {showBuild && canEdit && !client.has_ghl_token && <p className="mb-4"><a href={`/admin/clients/${client.id}/connect-ghl`} className="inline-block px-4 py-2 text-sm font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded-lg">Connect GHL step by step</a></p>}
              <GhlConfigForm
                clientId={client.id}
                hasToken={!!client.has_ghl_token}
                currentLocationId={client.ghl_location_id ?? ''}
                currentLeadsTag={client.ghl_leads_tag ?? ''}
                currentShowBookings={client.show_bookings ?? false}
                currentSpsCardsMode={client.sps_cards_mode ?? 'off'}
                currentShowBookRate={client.show_book_rate ?? false}
              />
              <Divider />
              <SubHead title="Booking calendars" desc={<>Which GHL calendar(s) count as bookings: one per person per month, cancelled excluded. Also on the <a href="/admin/booking-calendars" className="text-blue-400 hover:underline">Booking calendars</a> page.</>} />
              {canEdit ? <BookingCalendarsBox clientId={client.id} /> : <p className="text-sm text-slate-500">Needs the Edit client settings permission.</p>}
              <Divider />
              <SubHead title="Meta KPI sheet" desc="The Apps-Script Account sheet: adds Bookings and Joins cards, filterable by Campaign Type, Offer, Location, State and Landing Page." />
              {metaKpiSheetWarnings.length > 0 && (
                <Warn>
                  <strong>Sheet error{metaKpiSheetWarnings.length > 1 ? 's' : ''}.</strong>
                  <ul className="list-disc list-inside mt-1">{metaKpiSheetWarnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
                </Warn>
              )}
              <MetaKpiSheetConfigForm
                clientId={client.id}
                currentSheetId={client.meta_kpi_sheet_id ?? ''}
                currentEnabled={client.show_meta_kpi_sheet ?? false}
                currentTabs={metaKpiSheetTabs}
              />
            </Section>

            {/* CPA & LTV */}
            <Section locked={!canEdit} id="revenue" title="CPA & LTV" desc="Won leads from the acquisitions sheet drive both cards.">
              <SubHead title="CPA — acquisitions & retainer" desc={<>(Meta spend + prorated retainer) &divide; won leads.</>} />
              <CpaConfigForm
                clientId={client.id}
                currentSheetId={client.cpa_sheet_id ?? ''}
                currentSheetTab={client.cpa_sheet_tab ?? ''}
                currentShowCpa={client.show_cpa ?? false}
                currentRetainerMode={client.retainer_mode ?? 'flat'}
                currentRetainerFlatAmount={client.retainer_flat_amount ?? 0}
                currentRetainers={retainers}
              />
              <Divider />
              <SubHead title="LTV — lifetime value" desc={<>Won leads in the date range &times; a fixed value per sale.</>} />
              <LtvConfigForm clientId={client.id} currentLtvValue={client.ltv_value ?? 0} currentShowLtv={client.show_ltv ?? false} />
            </Section>

            {/* Dashboard features */}
            <Section locked={!canEdit} id="features" title="Dashboard features" desc={`What this client sees on their dashboard. ${featuresOn} of 12 on; each switch saves immediately.`}>
              <div className="grid gap-3 xl:grid-cols-2">
                <Tile><ShowAccountToggle clientId={client.id} current={client.show_account ?? false} /></Tile>
                <Tile><ShowCreativeCampaignBreakdownToggle clientId={client.id} current={client.show_creative_campaign_breakdown ?? false} /></Tile>
                <Tile><ShowCreativesV3Toggle clientId={client.id} current={client.show_creatives_v3 ?? false} /></Tile>
                <Tile><EnableCrossAccountCreativeTaggingToggle clientId={client.id} current={client.enable_cross_account_creative_tagging ?? false} /></Tile>
                <Tile><ShowThemeBreakdownToggle clientId={client.id} current={client.show_theme_breakdown ?? false} /></Tile>
                <Tile><ShowInsightsToggle clientId={client.id} current={client.show_insights ?? false} /></Tile>
                <Tile><ShowGmnReportToggle clientId={client.id} current={client.show_gmn_report ?? false} publishedMonths={gmnReportMonths.map(r => r.month)} /></Tile>
                <Tile><HideAdsetAdTabsToggle clientId={client.id} current={client.hide_adset_ad_tabs ?? false} /></Tile>
                <Tile><EnablePageImageFallbackToggle clientId={client.id} current={client.enable_page_image_fallback ?? false} /></Tile>
                <Tile><ShowMetaLeadNamesToggle clientId={client.id} current={client.show_meta_lead_names ?? false} leadsSource={client.leads_source ?? 'meta'} /></Tile>
                <Tile><ShowMarketingChangesToggle clientId={client.id} current={client.show_marketing_changes ?? false} /></Tile>
                <Tile><HideCreativeTaggingToggle clientId={client.id} current={client.hide_creative_tagging ?? false} /></Tile>
              </div>
            </Section>

            {/* Login & access — only with "Login links & passwords" (the token is never sent otherwise) */}
            {canSecrets && <Section id="access" title="Login & access" desc="The client's sign-in. Treat the auto-login link like a password.">
              <SubHead title="Auto-login link" desc="Use as the iframe src in GoHighLevel — the client lands on their dashboard with no password." />
              <AutoLoginLink clientId={client.id} initialToken={client.auto_login_token} />
              <Divider />
              <SubHead title="Email the client" desc="Send their login details or a password reset. They get a link to choose their own password; it’s never written in the email." />
              <LoginEmailForm userId={client.user_id} loginEmail={client.email} contactEmail={client.contact_email} ccEmails={client.cc_emails ?? []} />
              <Divider />
              <SubHead title="Set password by hand" desc="Override this client's password; they sign in with the new one next time." />
              <ResetPasswordForm clientId={client.id} clientEmail={client.email} />
            </Section>}
          </div>
        </div>
      </div>
    </div>
  );
}

function Section({ id, title, desc, children, locked = false }: { id: string; title: string; desc?: React.ReactNode; children: React.ReactNode; locked?: boolean }) {
  return (
    <section id={id} className="scroll-mt-6 bg-slate-900 border border-slate-800 rounded-xl p-5 sm:p-6">
      <h2 className="text-base font-semibold text-white">{title}</h2>
      {desc && <p className="text-sm text-slate-400 mt-0.5 mb-5">{desc}</p>}
      <fieldset disabled={locked} className="min-w-0">{children}</fieldset>
    </section>
  );
}

function SubHead({ title, desc }: { title: string; desc?: React.ReactNode }) {
  return (
    <div className="mb-3">
      <h3 className="text-sm font-semibold text-slate-200">{title}</h3>
      {desc && <p className="text-xs text-slate-500 mt-0.5">{desc}</p>}
    </div>
  );
}

function Divider() {
  return <div className="my-6 border-t border-slate-800" />;
}

function Warn({ children }: { children: React.ReactNode }) {
  return <div className="mb-4 p-3 bg-amber-500/10 border border-amber-500/20 rounded-lg text-sm text-amber-300">{children}</div>;
}

function Tile({ children }: { children: React.ReactNode }) {
  return <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-3">{children}</div>;
}
