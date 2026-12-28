import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { redirect } from 'next/navigation';
import { query } from '@/lib/db';
import { decrypt } from '@/lib/crypto';
import { canSeeSpsCards } from '@/lib/calendarBookings';
import { isGoogleOnlyClient } from '@/lib/meta';
import DashboardClient from './DashboardClient';
import WhatWeChanged from './WhatWeChanged';
import { approvedChangesForClient } from '@/lib/marketingLog';
import ImpersonationBanner from '@/components/ImpersonationBanner';

interface BmConnectionRow {
  token_enc: string;
  account_ids: string[];
}

interface ClientRow {
  name: string;
  campaign_filter: string;
  ad_account_ids: string[];
  show_account: boolean;
  sheet_id: string;
  sheet_tab: string;
  google_sheet_tab: string;
  google_data_source: 'sheet' | 'api';
  google_ads_customer_ids: string[];
  use_sheet_for_leads: boolean;
  leads_source: 'meta' | 'sheet' | 'ghl';
  show_bookings: boolean;
  sps_cards_mode: string;
  show_book_rate: boolean;
  has_ghl_token: boolean;
  data_source: 'live' | 'cached';
  show_cpa: boolean;
  cpa_sheet_tab: string;
  show_ltv: boolean;
  show_meta_lead_names: boolean;
  id: string;
  show_marketing_changes: boolean;
  ltv_value: number;
  show_creative_campaign_breakdown: boolean;
  show_creatives_v3: boolean;
  enable_cross_account_creative_tagging: boolean;
  show_theme_breakdown: boolean;
  show_insights: boolean;
  show_gmn_report: boolean;
  hide_adset_ad_tabs: boolean;
  enable_page_image_fallback: boolean;
  meta_kpi_sheet_id: string;
  meta_kpi_sheet_tab: string;
  show_meta_kpi_sheet: boolean;
  hide_creative_tagging: boolean;
  has_chatgpt: boolean;
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ _al?: string }>;
}) {
  const session = await getServerSession(authOptions);
  if (!session || session.user.role !== 'client') redirect('/login');

  // Carried forward from /auto-login?token=... (see that page) so the
  // Refresh button below can clear cookies and re-enter through the same
  // auto-login flow the client's GHL menu link uses, without them having to
  // leave GHL and re-click it. Only ever read here, passed to the client
  // component as a prop — never re-rendered into a visible link/href.
  const { _al: autoLoginToken } = await searchParams;

  const connections = await query<BmConnectionRow>(
    `SELECT token_enc, account_ids FROM agency_bm_connections ORDER BY sort_order ASC, created_at ASC`
  );

  if (connections.length === 0) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-6">
        <div className="text-center">
          <div className="w-12 h-12 bg-slate-800 rounded-xl mx-auto mb-4 flex items-center justify-center">
            <svg className="w-6 h-6 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M12 3C6.477 3 2 7.477 2 12s4.477 9 10 9 10-4.477 10-9S17.523 3 12 3z" />
            </svg>
          </div>
          <h2 className="text-lg font-semibold text-white mb-2">Not configured yet</h2>
          <p className="text-sm text-slate-400">Your agency hasn&apos;t connected their Meta Ads account yet.</p>
        </div>
      </div>
    );
  }

  // Verify the first connection's token decrypts (catches bad encryption at
  // page load instead of failing every API call).
  void decrypt(connections[0].token_enc);

  const [client] = await query<ClientRow>(
    `SELECT c.id, c.show_marketing_changes, c.name, c.campaign_filter, c.ad_account_ids, c.show_account,
            c.sheet_id, c.sheet_tab, c.google_sheet_tab, c.use_sheet_for_leads,
            c.google_data_source, c.google_ads_customer_ids,
            c.leads_source, c.show_bookings, c.sps_cards_mode, c.show_book_rate,
            (length(c.ghl_token_enc) > 0) AS has_ghl_token, c.data_source,
            c.show_cpa, c.cpa_sheet_tab, c.show_ltv, c.ltv_value, c.show_meta_lead_names,
            c.show_creative_campaign_breakdown, c.show_creatives_v3, c.enable_cross_account_creative_tagging,
            c.show_theme_breakdown, c.show_insights, c.show_gmn_report, c.hide_adset_ad_tabs, c.enable_page_image_fallback,
            c.meta_kpi_sheet_id, c.meta_kpi_sheet_tab, c.show_meta_kpi_sheet, c.hide_creative_tagging,
            (c.chatgpt_ads_key_enc <> '' AND c.chatgpt_ads_account_id <> '') AS has_chatgpt
     FROM clients c
     JOIN client_users cu ON cu.client_id = c.id
     WHERE cu.user_id = $1
     LIMIT 1`,
    [session.user.id]
  );

  // Google-only clients (no Meta accounts, Google dashboard on the API) have
  // no Meta view — an empty ad_account_ids would otherwise mean "every
  // agency account" below. Send them straight to their Google dashboard.
  if (isGoogleOnlyClient(client)) {
    redirect(`/dashboard/google${autoLoginToken ? `?_al=${encodeURIComponent(autoLoginToken)}` : ''}`);
  }
  const hasGoogleAds = !!client?.google_sheet_tab
    || (client?.google_data_source === 'api' && (client?.google_ads_customer_ids?.length ?? 0) > 0);

  // Server-side resolver: collapse "wants source X but it's not configured"
  // into a usable source. Order: ghl → sheet → meta. The dashboard reads the
  // resolved source as-is and never has to second-guess the admin's intent.
  const requestedSource = client?.leads_source ?? 'meta';
  const resolvedLeadsSource: 'meta' | 'sheet' | 'ghl' =
    requestedSource === 'ghl' && client?.has_ghl_token ? 'ghl' :
    requestedSource === 'sheet' && client?.sheet_tab ? 'sheet' :
    requestedSource === 'ghl' && client?.sheet_tab ? 'sheet' :
    'meta';

  // The client's own accounts. Empty = none (default-deny): a new client
  // sees nothing until an admin assigns its accounts — never the whole agency.
  const accountIds: string[] = client?.ad_account_ids || [];

  // Resolve data_source PER ACCOUNT, not as one client-wide flag: a client
  // scoped to multiple ad accounts can have some accounts synced and others
  // not (e.g. a region/umbrella client), and a single global 'cached' flag
  // would silently zero out any unsynced sibling account instead of falling
  // back to live for just that account. Same fallback bar as leads_source —
  // only checks "has this specific account completed a sync ever," not
  // per-request staleness, since the freshness bar is "yesterday's data is
  // fine" and Meta's own attribution windows already make "stale" fuzzy.
  const requestedDataSource = client?.data_source ?? 'live';
  const dataSourceByAccount: Record<string, 'live' | 'cached'> = {};
  if (requestedDataSource === 'cached' && accountIds.length > 0) {
    const syncRows = await query<{ account_id: string }>(
      `SELECT account_id FROM agency_meta_sync_state WHERE account_id = ANY($1) AND last_synced_at IS NOT NULL`,
      [accountIds]
    );
    const syncedAccountIds = new Set(syncRows.map(r => r.account_id));
    for (const accountId of accountIds) {
      dataSourceByAccount[accountId] = syncedAccountIds.has(accountId) ? 'cached' : 'live';
    }
  }

  const impersonatedBy = session.user.impersonatedBy;
  const spsCards = !!client?.has_ghl_token && canSeeSpsCards(client.sps_cards_mode, !!impersonatedBy);
  // Admin-approved changes only, and only when the client's switch is on (lib/marketingLog.ts).
  const marketingChanges = client?.show_marketing_changes ? await approvedChangesForClient(client.id, { limit: 12 }).catch(() => []) : [];

  return (
    <>
      {impersonatedBy && (
        <ImpersonationBanner
          adminEmail={impersonatedBy.email}
          clientName={client?.name ?? session.user.email ?? 'Client'}
          actorRole={impersonatedBy.role}
          returnTo={impersonatedBy.returnTo}
        />
      )}
      <DashboardClient
        accountIds={accountIds}
        clientName={client?.name ?? session.user.email ?? 'Client'}
        campaignFilter={client?.campaign_filter ?? ''}
        showAccount={client?.show_account ?? false}
        platform="meta"
        hasGoogleAds={hasGoogleAds}
        googleUrl="/dashboard/google"
        hasChatgptAds={!!client?.has_chatgpt}
        useSheetForLeads={resolvedLeadsSource === 'sheet'}
        leadsSource={resolvedLeadsSource}
        // The calendar-based Bookings + SPS cards replace the tag-based Bookings card.
        showSpsCards={spsCards}
        spsCardsStaffOnly={client?.sps_cards_mode === 'coach'}
        showBookings={!!(client?.show_bookings && !spsCards && client?.has_ghl_token)}
        showBookRate={!!(client?.show_bookings && !spsCards && client?.show_book_rate && client?.has_ghl_token)}
        showCpa={!!(client?.show_cpa && client?.cpa_sheet_tab)}
        showLtv={!!(client?.show_ltv && client?.cpa_sheet_tab)}
        ltvValue={client?.ltv_value ?? 0}
        showMetaLeadNames={!!(client?.show_meta_lead_names && resolvedLeadsSource === 'meta')}
        showCreativeCampaignBreakdown={!!client?.show_creative_campaign_breakdown}
        showCreativesV3={!!client?.show_creatives_v3}
        enableCrossAccountCreativeTagging={!!client?.enable_cross_account_creative_tagging}
        showThemeBreakdown={!!client?.show_theme_breakdown}
        showInsights={!!client?.show_insights}
        showGmnReport={!!client?.show_gmn_report}
        hideAdsetAdTabs={!!client?.hide_adset_ad_tabs}
        enablePageImageFallback={!!client?.enable_page_image_fallback}
        // meta_kpi_sheet_tab (singular) used to be required here too, but it's
        // dead — superseded by the one-tab-per-month client_meta_kpi_sheet_tabs
        // table (see db.ts's own comment on the column) and never populated for
        // any client using the newer system. Gating on it made this prop
        // permanently false for every such client (confirmed live 2026-09-16:
        // Anytime Fitness Corporate has real per-month tabs configured and
        // show_meta_kpi_sheet=true, but this condition still evaluated false
        // because meta_kpi_sheet_tab was '', so the client-side fetch never
        // even fired — no request, not an error). show_meta_kpi_sheet +
        // meta_kpi_sheet_id alone is the real "is this configured" signal; an
        // empty client_meta_kpi_sheet_tabs already degrades gracefully
        // (falls back to the cache, or shows nothing) rather than erroring.
        showMetaKpiSheet={!!(client?.show_meta_kpi_sheet && client?.meta_kpi_sheet_id)}
        hideCreativeTagging={!!client?.hide_creative_tagging}
        dataSourceByAccount={dataSourceByAccount}
        // Admin-only diagnostics + creative tag editing: never for a coach viewing the client.
        isAdminView={!!impersonatedBy && impersonatedBy.role !== 'coach'}
        autoLoginToken={autoLoginToken}
      />
      {marketingChanges.length > 0 && <WhatWeChanged changes={marketingChanges} />}
    </>
  );
}
