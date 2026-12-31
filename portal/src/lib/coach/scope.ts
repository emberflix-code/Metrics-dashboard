// Which clients a coach-board session may see. Coaches: only clients whose
// coach_name lists the coach (comma-separated free text, e.g. "Chad
// Reihbrandt, Brad Meyer"), matched case-insensitively on the whole name —
// "Brad" never matches "Brad Meyer". Admins: every client, optionally
// narrowed to one coach. A coach with no coach_name sees nothing (never all).
import { query } from '../db';
import type { CoachContext } from '../coachAuth';
import { combinedMondayBudgets } from './mondayBudgets';

/** Whose clients to load: every client (isAdmin) or one coach's. A CoachContext fits. */
export type ClientScope = Pick<CoachContext, 'isAdmin' | 'coachName'>;

export interface CoachClient {
  id: string;
  name: string;
  active: boolean;
  isRollup: boolean;
  marketingType: string;
  offer: string;
  /** Sheet "Marketing Offer (Text)" — the real offer when `offer` is "Unique Offer ...". */
  offerDetails: string;
  /** Sheet "Launch Date" as YYYY-MM-DD, '' when unknown. */
  launchDate: string;
  coachName: string;
  contactName: string;
  locationAddress: string;
  /** Owner/gym contact details from the marketing sheet ('' = not on the sheet). */
  contacts: ClubContacts;
  sortOrder: number;
  leadsSource: string;
  dataSource: string;
  adAccountIds: string[];
  campaignFilter: string;
  googleDataSource: string;
  googleCustomerIds: string[];
  googleCampaignFilter: string;
  googleSheetTab: string;
  hasGhlToken: boolean;
  showCreativesV3: boolean;
  showBookings: boolean;
  /** CPA card on AND a CPA sheet tab configured (what the dashboard needs to show it). */
  cpaEnabled: boolean;
  ltvEnabled: boolean;
  /** Leads sheet id + tab configured (the sheet the dashboard's Leads card reads in sheet mode). */
  hasLeadsSheet: boolean;
  /** Sheet "Total Ad Spend (Monthly)" (Meta + Google); null when not set. */
  monthlyBudget: number | null;
  /** Marketing sheet billing: "Retainer (Monthly)", "Next Invoice Amount/Date (Ad Spend)". null / '' = not on the sheet. */
  billing: ClubBilling;
  /** Client login's email settings; contact '' = none set. */
  loginEmail: string;
  contactEmail: string;
  ccEmails: string[];
}

/** Marketing sheet billing figures (not the CPA card's retainer). */
export interface ClubBilling { retainer: number | null; nextInvoiceAmount: number | null; nextInvoiceDate: string }

/** Owner + gym contact details (marketing sheet columns), '' when blank. */
export interface ClubContacts { ownerEmail: string; ownerPhone: string; gymEmail: string; gymPhone: string }
const CONTACT_COLS = 'c.owner_email, c.owner_phone, c.gym_email, c.gym_phone';
type ContactRow = { owner_email: string; owner_phone: string; gym_email: string; gym_phone: string };
const toContacts = (r: ContactRow): ClubContacts => ({
  ownerEmail: r.owner_email || '', ownerPhone: r.owner_phone || '', gymEmail: r.gym_email || '', gymPhone: r.gym_phone || '',
});

interface ClientRow extends ContactRow {
  id: string; name: string; active: boolean; is_rollup: boolean; marketing_type: string; offer: string; offer_details: string; launch_date: string | null;
  coach_name: string; client_contact_name: string; location_address: string; sort_order: number;
  leads_source: string; data_source: string; ad_account_ids: string[] | null; campaign_filter: string;
  google_data_source: string; google_ads_customer_ids: string[] | null; google_campaign_filter: string;
  google_sheet_tab: string; has_ghl_token: boolean;
  show_creatives_v3: boolean; show_bookings: boolean; cpa_enabled: boolean; ltv_enabled: boolean; has_leads_sheet: boolean;
  monthly_ad_budget: string | null; sheet_retainer: string | null; next_invoice_amount: string | null; next_invoice_date: string | null; login_email: string | null; contact_email: string | null; login_cc: string[] | null;
}

// $1 = coach name. True when any comma-separated entry equals it (trimmed, case-insensitive).
const COACH_MATCH_SQL = `EXISTS (SELECT 1 FROM unnest(string_to_array(c.coach_name, ',')) AS n
                                 WHERE lower(btrim(n)) = lower(btrim($1)))`;

/** Coach name to filter by: the coach's own name, or an admin's optional filter ('' = all). */
function effectiveCoach(ctx: ClientScope, adminCoachFilter?: string): string | null {
  if (!ctx.isAdmin) return ctx.coachName;
  const f = (adminCoachFilter || '').trim();
  return f || null;
}

export async function loadCoachClients(ctx: ClientScope, opts: { adminCoachFilter?: string; includeInactive?: boolean } = {}): Promise<CoachClient[]> {
  const coach = effectiveCoach(ctx, opts.adminCoachFilter);
  if (coach === '') return [];
  const params: unknown[] = [];
  const where: string[] = [];
  if (coach !== null) { params.push(coach); where.push(COACH_MATCH_SQL); }
  if (!opts.includeInactive) where.push('c.active = true');
  const rows = await query<ClientRow>(
    `SELECT c.id, c.name, c.active, c.is_rollup, c.marketing_type, c.offer, c.offer_details, to_char(c.launch_date, 'YYYY-MM-DD') AS launch_date, c.coach_name, c.client_contact_name,
            c.location_address, ${CONTACT_COLS}, c.sort_order, c.leads_source, c.data_source, c.ad_account_ids, c.campaign_filter,
            c.google_data_source, c.google_ads_customer_ids, c.google_campaign_filter, c.google_sheet_tab,
            (length(c.ghl_token_enc) > 0 AND length(c.ghl_location_id) > 0) AS has_ghl_token,
            c.show_creatives_v3, (c.show_bookings OR c.sps_cards_mode = 'all') AS show_bookings,
            (c.show_cpa AND c.cpa_sheet_id <> '' AND c.cpa_sheet_tab <> '') AS cpa_enabled,
            (c.show_ltv AND c.cpa_sheet_id <> '' AND c.cpa_sheet_tab <> '') AS ltv_enabled,
            (COALESCE(btrim(c.sheet_id), '') <> '' AND COALESCE(btrim(c.sheet_tab), '') <> '') AS has_leads_sheet,
            c.monthly_ad_budget::text AS monthly_ad_budget, c.sheet_retainer::text AS sheet_retainer, c.next_invoice_amount::text AS next_invoice_amount,
            to_char(c.next_invoice_date, 'YYYY-MM-DD') AS next_invoice_date, lu.email AS login_email, to_jsonb(lu) ->> 'contact_email' AS contact_email, to_jsonb(lu) -> 'cc_emails' AS login_cc
     FROM clients c
     LEFT JOIN LATERAL (SELECT u.* FROM client_users cu JOIN users u ON u.id = cu.user_id
                        WHERE cu.client_id = c.id AND u.role = 'client' ORDER BY u.created_at LIMIT 1) lu ON true
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY c.sort_order ASC, c.name ASC`,
    params
  );
  // Two or more active monday rows = one budget, their sum (user rule 2026-12-30).
  const combined = await combinedMondayBudgets().catch(() => new Map<string, { budget: number }>());
  return rows.map(r => ({
    id: r.id, name: r.name, active: r.active, isRollup: r.is_rollup,
    marketingType: r.marketing_type || '', offer: r.offer || '', offerDetails: r.offer_details || '', launchDate: r.launch_date || '', coachName: r.coach_name || '',
    contactName: r.client_contact_name || '', locationAddress: r.location_address || '', contacts: toContacts(r), sortOrder: r.sort_order,
    leadsSource: r.leads_source || 'meta', dataSource: r.data_source || 'live',
    adAccountIds: r.ad_account_ids || [], campaignFilter: r.campaign_filter || '',
    googleDataSource: r.google_data_source || 'sheet', googleCustomerIds: r.google_ads_customer_ids || [],
    googleCampaignFilter: r.google_campaign_filter || '', googleSheetTab: r.google_sheet_tab || '',
    hasGhlToken: !!r.has_ghl_token,
    showCreativesV3: !!r.show_creatives_v3, showBookings: !!r.show_bookings,
    cpaEnabled: !!r.cpa_enabled, ltvEnabled: !!r.ltv_enabled, hasLeadsSheet: !!r.has_leads_sheet,
    monthlyBudget: combined.get(r.id)?.budget ?? (r.monthly_ad_budget === null ? null : Number(r.monthly_ad_budget)),
    billing: {
      retainer: r.sheet_retainer === null ? null : Number(r.sheet_retainer),
      nextInvoiceAmount: r.next_invoice_amount === null ? null : Number(r.next_invoice_amount),
      nextInvoiceDate: r.next_invoice_date || '',
    },
    loginEmail: r.login_email || '', contactEmail: r.contact_email || '', ccEmails: r.login_cc || [],
  }));
}

/** One row of the board's "Reactivations & Reviews" section (marketing sheet group of that name). */
export interface ReactivationClub {
  name: string;
  /** The club's dashboard client, when it has one ('' = no dashboard yet). */
  clientId: string;
  coachName: string;
  buildStatus: string;
  offer: string;
  offerDetails: string;
  reactivationStatus: string;
  reviewsStatus: string;
  launchDate: string;
  contacts: ClubContacts;
}

/** The reactivation/reviews clubs this session may see (same coach rule as the clients). */
export async function loadReactivationClubs(ctx: CoachContext): Promise<ReactivationClub[]> {
  const coach = effectiveCoach(ctx);
  if (coach === '') return [];
  const params: unknown[] = [];
  const where: string[] = [];
  if (coach !== null) { params.push(coach); where.push(COACH_MATCH_SQL); }
  try {
    const rows = await query<ContactRow & {
      name: string; client_id: string | null; coach_name: string; build_status: string; offer: string; offer_details: string;
      reactivation_status: string; reviews_status: string; launch_date: string | null;
    }>(
      `SELECT c.name, c.client_id, c.coach_name, c.build_status, c.offer, c.offer_details, c.reactivation_status, c.reviews_status,
              to_char(c.launch_date, 'YYYY-MM-DD') AS launch_date, ${CONTACT_COLS}
       FROM reactivation_clubs c
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY c.sort_order ASC, c.name ASC`,
      params
    );
    return rows.map(r => ({
      name: r.name, clientId: r.client_id || '', coachName: r.coach_name, buildStatus: r.build_status, offer: r.offer, offerDetails: r.offer_details,
      reactivationStatus: r.reactivation_status, reviewsStatus: r.reviews_status, launchDate: r.launch_date || '',
      contacts: toContacts(r),
    }));
  } catch {
    return []; // table not created yet (first boot after deploy)
  }
}

/** Whether this session may act on the client (open its dashboard, copy its link). */
export async function assertCoachOwnsClient(ctx: CoachContext, clientId: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(clientId)) return false;
  if (ctx.isAdmin) {
    const rows = await query(`SELECT 1 FROM clients c WHERE c.id = $1`, [clientId]);
    return rows.length > 0;
  }
  if (!ctx.coachName) return false;
  const rows = await query(`SELECT 1 FROM clients c WHERE c.id = $2 AND ${COACH_MATCH_SQL}`, [ctx.coachName, clientId]);
  return rows.length > 0;
}

/** Distinct coach names across clients.coach_name (for the admin filter + coach setup). */
export async function listCoachNames(): Promise<string[]> {
  const rows = await query<{ n: string }>(
    `SELECT DISTINCT btrim(n) AS n FROM clients, unnest(string_to_array(coach_name, ',')) AS n
     WHERE btrim(n) <> '' ORDER BY 1`
  );
  return rows.map(r => r.n);
}
