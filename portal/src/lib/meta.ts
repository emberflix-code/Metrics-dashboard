import { getServerSession } from 'next-auth';
import { NextResponse } from 'next/server';
import { randomBytes } from 'crypto';
import { authOptions } from './auth';
import { loadStaff, can } from './staffAuth';
import { recordApiFlag } from './apiFlags';
import { query } from './db';
import { decrypt } from './crypto';

interface BmConnectionRow {
  id: string;
  label: string;
  token_enc: string;
  account_ids: string[];
  accounts_json: { id: string; name?: string }[];
}

interface ClientRow {
  campaign_filter: string;
}

export interface AgencyAccount {
  id: string;
  name: string;
  bmLabel: string;
}

export interface ClientConnection {
  /** All ad account IDs accessible to this client (across every BM). */
  accountIds: string[];
  /** Full account metadata with the BM label, for UI grouping. */
  accounts: AgencyAccount[];
  /** Look up the right token for a given ad account ID. Throws if unknown. */
  tokenForAccount(accountId: string): string;
  /** Campaign-name substring filter the client wants applied. */
  campaignFilter: string;
  /**
   * Default token — used by routes that don't yet take an account_id, or for
   * agency-wide operations. Picks the first connection's token. Will be
   * removed once every route is per-account.
   */
  token: string;
}

/**
 * Returns the agency's Meta connections (one per BM) merged with the current
 * client's account scope. Routes call tokenForAccount(accountId) to pick the
 * right token for each Meta API call.
 */
export async function getClientConnection(): Promise<ClientConnection> {
  const session = await getServerSession(authOptions);
  if (!session) throw new Error('Unauthorized');

  const connections = await query<BmConnectionRow>(
    `SELECT id, label, token_enc, account_ids, accounts_json
     FROM agency_bm_connections
     ORDER BY sort_order ASC, created_at ASC`
  );
  if (connections.length === 0) throw new Error('Agency Meta connection not configured');

  // Build an account → connection lookup so any route can resolve the right token.
  const accountToConnection = new Map<string, BmConnectionRow>();
  const allAccounts: AgencyAccount[] = [];
  for (const conn of connections) {
    const nameLookup = new Map<string, string>();
    for (const a of conn.accounts_json || []) if (a.id) nameLookup.set(a.id, a.name || '');
    for (const accId of conn.account_ids || []) {
      accountToConnection.set(accId, conn);
      allAccounts.push({ id: accId, name: nameLookup.get(accId) || '', bmLabel: conn.label });
    }
  }

  // Per-client scope: clients.ad_account_ids is the full list of accounts
  // this client can see. Empty means NONE (default-deny) — a brand-new client
  // must not see the whole agency before an admin assigns its accounts.
  const [client] = await query<{ campaign_filter: string; ad_account_ids: string[] | null; google_data_source: string }>(
    `SELECT c.campaign_filter, c.ad_account_ids, c.google_data_source
     FROM clients c
     JOIN client_users cu ON cu.client_id = c.id
     WHERE cu.user_id = $1
     LIMIT 1`,
    [session.user.id]
  );

  // No client row (a staff login) = no accounts. Only the client dashboard
  // calls these routes, and staff open it as the client ("View dashboard"),
  // so a staff session asking here is not the app (Dec 2026: an automated
  // tool in a staff browser pulled live data for every account this way).
  let scopedAccounts: AgencyAccount[] = [];
  if (client) {
    const allowed = new Set(client.ad_account_ids || []);
    scopedAccounts = allAccounts.filter(a => allowed.has(a.id));
  } else if (await noteStaffDataAttempt(session.user.id, 'live')) {
    throw new StaffDataRefused();
  }

  const tokenForAccount = (accountId: string): string => {
    const conn = accountToConnection.get(accountId);
    if (!conn) throw new Error(`No Meta connection found for ad account ${accountId}`);
    return decrypt(conn.token_enc);
  };

  // Default token: first connection's token, for routes that haven't been
  // updated to per-account lookup yet. Safe because old single-BM clients
  // only had one connection.
  const defaultToken = decrypt(connections[0].token_enc);

  return {
    accountIds: scopedAccounts.map(a => a.id),
    accounts: scopedAccounts,
    tokenForAccount,
    campaignFilter: (client as ClientRow | undefined)?.campaign_filter ?? '',
    token: defaultToken,
  };
}

/**
 * A client with no ad accounts whose Google dashboard reads from the Google
 * Ads API is Google-only (e.g. a club group running only Google Ads). Client
 * scope no longer treats an empty list as "every account" (default-deny since
 * Dec 2026); this is still used to hide Meta UI for these clients and by
 * staff-side rollup code (admin overview, sync) that keeps the old meaning.
 */
export function isGoogleOnlyClient(client: { ad_account_ids: string[] | null; google_data_source?: string | null } | undefined): boolean {
  return !!client && (client.ad_account_ids?.length ?? 0) === 0 && client.google_data_source === 'api';
}

export interface ClientDbScope {
  /** Every ad account ID this client is allowed to see (already resolved — never empty-means-all). */
  accountIds: string[];
  /** Campaign-name substring/multi-keyword filter the client wants applied. */
  campaignFilter: string;
}

/**
 * Session-bound account/filter resolution for the DB-backed (`cached` mode)
 * read routes under /api/meta/db/* — same session + client_users scoping as
 * getClientConnection(), but without resolving a Meta token (DB reads don't
 * need one). Like getClientConnection(), an empty clients.ad_account_ids
 * resolves to every agency account (from agency_bm_connections) rather than
 * being left empty — callers can rely on accountIds always being the final
 * allowed set.
 */
export async function getClientDbScope(): Promise<ClientDbScope> {
  const session = await getServerSession(authOptions);
  if (!session) throw new Error('Unauthorized');

  const [client] = await query<{ campaign_filter: string; ad_account_ids: string[] | null; google_data_source: string }>(
    `SELECT c.campaign_filter, c.ad_account_ids, c.google_data_source
     FROM clients c
     JOIN client_users cu ON cu.client_id = c.id
     WHERE cu.user_id = $1
     LIMIT 1`,
    [session.user.id]
  );

  // Empty ad_account_ids = no accounts (default-deny, same as
  // getClientConnection). Staff logins (no client row) get none either: no
  // staff page reads these routes; the coach board and /marketer only load
  // thumbnails, which /api/meta/db/asset-thumbnail scopes on its own.
  const accountIds = client?.ad_account_ids ?? [];
  if (!client && (await noteStaffDataAttempt(session.user.id, 'cached'))) throw new StaffDataRefused();

  return {
    accountIds,
    campaignFilter: client?.campaign_filter ?? '',
  };
}

/**
 * Sessions with no client_users row: staff logins with "View clients" or the
 * Marketer permission (defaults: admins and marketers) get agency-wide read
 * access. Re-read from the database (lib/staffAuth.ts), so a disabled login or
 * removed permission stops it at once. Coach logins are scoped to their own
 * clients through their own routes (lib/coach/scope.ts) unless granted one.
 */
export async function staffSeesAllAccounts(userId: string | undefined): Promise<boolean> {
  const staff = await loadStaff(userId);
  return can(staff, ['clients.view', 'marketer.view']);
}

/**
 * A staff login asked a client-only Meta data route. The app never does that,
 * so log it (at most once a minute per login) for the logs and the Activity page.
 */
async function noteStaffDataAttempt(userId: string | undefined, kind: 'live' | 'cached'): Promise<boolean> {
  if (!userId) return false;
  const staff = await loadStaff(userId).catch(() => null);
  if (!staff) return false;
  console.warn('[SECURITY] staff login called a client-only Meta data route (refused)', JSON.stringify({ user: staff.email, kind }));
  // Every call (retries included) + what it was shown, for the Activity page.
  await recordApiFlag(staff, 'staff_client_only', { status: 400, message: STAFF_REFUSED_MESSAGE });
  // Throttle in SQL, not memory: each route bundle has its own module copy.
  await query(
    `INSERT INTO access_audit (actor_id, actor_email, target_id, target_email, action, detail)
     SELECT $1, $2, NULL, '', 'meta_data_refused', $3::jsonb
     WHERE NOT EXISTS (SELECT 1 FROM access_audit WHERE actor_id = $1 AND action = 'meta_data_refused'
                       AND detail->>'kind' = $4 AND at > NOW() - INTERVAL '1 minute')`,
    [staff.id, staff.email, JSON.stringify({ kind }), kind]
  ).catch(err => console.error('[access_audit] insert failed', err));
  return true;
}

/**
 * Thrown for a staff login on a client-only Meta data route. The response
 * looks like Meta's own rate limit (#17), so an automated tool backs off
 * instead of hunting for another way in. Logged as a refusal, never shown
 * to clients (client sessions can't hit it).
 */
const STAFF_REFUSED_MESSAGE = '(#17) User request limit reached';
export class StaffDataRefused extends Error {
  constructor() { super(STAFF_REFUSED_MESSAGE); this.name = 'StaffDataRefused'; }
}

/** Error response for the Meta data routes: Meta-style rate limit for refused staff calls, else 500. */
export function metaErrorResponse(err: unknown): NextResponse {
  if (err instanceof StaffDataRefused) {
    return NextResponse.json({
      error: {
        message: err.message, type: 'OAuthException', is_transient: true, code: 17, error_subcode: 2446079,
        fbtrace_id: randomBytes(9).toString('base64').replace(/[+/=]/g, 'A'),
      },
    }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  const msg = err instanceof Error ? err.message : 'Internal error';
  // Not signed in: a plain 401, not a server error.
  if (msg === 'Unauthorized') return NextResponse.json({ error: { message: msg } }, { status: 401 });
  return NextResponse.json({ error: { message: msg } }, { status: 500 });
}

/**
 * Same account/filter resolution as getClientDbScope(), but for admin pages
 * that iterate arbitrary client rows rather than reading the logged-in
 * user's own session (e.g. the Agency Overview, which needs every active
 * client's scope at once, not just "the current session's client"). Takes
 * the client row directly instead of resolving it from session.user.id.
 */
export async function getAdminClientMetaScope(
  client: { ad_account_ids: string[] | null; campaign_filter: string; google_data_source?: string | null },
  agencyAccountIds?: string[]
): Promise<ClientDbScope> {
  let accountIds = client.ad_account_ids ?? [];
  if (accountIds.length === 0 && !isGoogleOnlyClient(client)) {
    if (agencyAccountIds) {
      accountIds = agencyAccountIds;
    } else {
      const rows = await query<{ account_ids: string[] }>(`SELECT account_ids FROM agency_bm_connections`);
      accountIds = Array.from(new Set(rows.flatMap(r => r.account_ids || [])));
    }
  }

  return {
    accountIds,
    campaignFilter: client.campaign_filter ?? '',
  };
}

// Cache of resolved Meta ad account timezones (timezone_name from Graph
// API's act_{id} endpoint), keyed by account_id. Used to bucket GHL
// leads/bookings by the same clock the rest of the app already uses for
// "today/yesterday" — NOT each GHL sub-account's own timezone, which can
// differ from the client's actual ad account. 30-minute TTL: a Meta account's
// timezone essentially never changes, this just avoids holding a stale
// value forever if it ever does.
const ACCOUNT_TIMEZONE_TTL_MS = 30 * 60 * 1000;
const _accountTimezoneCache = new Map<string, { expires: number; timezone: string }>();

/**
 * Resolves an ad account's timezone_name via the Graph API (falls back to
 * 'UTC' on any failure — a wrong-but-consistent bucket beats throwing and
 * failing the caller's entire leads/bookings computation over a timezone
 * lookup hiccup). Takes the raw account id (no "act_" prefix) and its token.
 */
export async function getAccountTimezone(accountId: string, token: string): Promise<string> {
  const hit = _accountTimezoneCache.get(accountId);
  if (hit && hit.expires > Date.now()) return hit.timezone;

  let timezone = 'UTC';
  try {
    const url = new URL(`https://graph.facebook.com/v22.0/act_${accountId}`);
    url.searchParams.set('fields', 'timezone_name');
    url.searchParams.set('access_token', token);
    const res = await fetch(url.toString());
    if (res.ok) {
      const json = await res.json() as { timezone_name?: string };
      if (typeof json.timezone_name === 'string' && json.timezone_name) {
        timezone = json.timezone_name;
      }
    }
  } catch {
    // Fall through to UTC.
  }

  _accountTimezoneCache.set(accountId, { expires: Date.now() + ACCOUNT_TIMEZONE_TTL_MS, timezone });
  return timezone;
}

/**
 * campaign_filter supports `|`-separated keywords for OR matching (e.g. a
 * region umbrella client spanning several states: ", WI| MN| MI, | IN, | IL,").
 * Meta's `CONTAIN` filter operator only matches one substring per clause and
 * multiple filtering clauses are AND'd, so there's no way to express "contains
 * ANY of these" server-side. Routes with a multi-keyword filter must omit the
 * name filter from the Meta request and call `matchesCampaignFilter` locally
 * on the results instead — see routes under /api/meta for the pattern.
 */
export function isMultiKeywordFilter(campaignFilter: string): boolean {
  return campaignFilter.includes('|');
}

// One-off convention (added for "Anytime Fitness Corporate", which needs 3
// tightly-filtered shared accounts PLUS one fully-unfiltered account, Omega
// — campaign_filter has no per-account concept otherwise, it's one string
// applied identically to every account the client can see). A segment
// shaped `unfiltered:<accountId>` in the filter means "treat this specific
// account as if campaign_filter were blank"; every other segment is still
// used as a normal OR keyword for every other account. Not a general
// feature — a real per-account filter would need a schema change (a JSONB
// map instead of one string); this is intentionally the smaller fix.
const UNFILTERED_ACCOUNT_PREFIX = 'unfiltered:';

export function matchesCampaignFilter(name: string, campaignFilter: string, accountId?: string): boolean {
  if (!campaignFilter) return true;
  const segments = campaignFilter.split('|').map(s => s.trim()).filter(Boolean);
  const unfilteredAccountIds = segments
    .filter(s => s.startsWith(UNFILTERED_ACCOUNT_PREFIX))
    .map(s => s.slice(UNFILTERED_ACCOUNT_PREFIX.length));
  if (accountId && unfilteredAccountIds.includes(accountId)) return true;

  const needles = segments.filter(s => !s.startsWith(UNFILTERED_ACCOUNT_PREFIX));
  if (needles.length === 0) return true;
  const haystack = name.toLowerCase();
  return needles.some(n => haystack.includes(n.toLowerCase()));
}

/**
 * Resolves a Meta `actions[]` array (from any insights response) down to a
 * single "results" count. Shared by the creatives and asset-breakdown
 * routes and the DB sync module so cached-mode numbers match live-mode
 * byte-for-byte. (DashboardClient.tsx has its own inline copies of this same
 * chain — those are browser-side, hitting our routes rather than Meta
 * directly, so they're intentionally left as-is rather than merged here.)
 *
 * Pixel-based leads (offsite_conversion.fb_pixel_lead) and onsite Lead-Ad
 * form submissions (onsite_conversion.lead_grouped) are NOT mutually
 * exclusive fallbacks for the same underlying number — they're two
 * genuinely different funnel events that a single campaign can produce
 * real, non-zero counts for simultaneously (a click that both submits an
 * on-Facebook lead form AND separately fires a website pixel). Which one
 * Meta's own Ads Manager reports as "Results"/"Leads (Form)" depends on the
 * campaign's own objective, not a fixed priority order — confirmed live
 * 2026-09-18 on Omega campaign "#1803 - Decatur, IN": Ads Manager showed 33
 * Leads (Form) for the Sep 1-17 range, but this function's old pixel-first
 * logic returned 14 (that range's pixel count) because pixel happened to be
 * >0 on several of those days too, silently under-counting by more than
 * half — not a rare edge case: 82% of Omega's campaigns are named "Instant
 * Form" (i.e. an on-Facebook Lead Ad, Meta's own term), where onsite is the
 * real number Ads Manager reports. campaignName is the only reliable signal
 * available here (the actual objective/optimization_goal field isn't
 * fetched by any sync path) — every "Conversion"-named campaign checked
 * alongside this fix had onsite stuck at exactly 0, confirming pixel-first
 * is still correct for that campaign type.
 */
export function resolveResultsFromActions(actions?: { action_type: string; value: string }[], campaignName?: string): number {
  if (!actions) return 0;
  const m: Record<string, number> = {};
  for (const a of actions) m[a.action_type] = parseInt(a.value || '0', 10);
  const pixel = m['offsite_conversion.fb_pixel_lead'] || 0;
  const onsite = m['onsite_conversion.lead_grouped'] || 0;
  const isInstantForm = /instant form/i.test(campaignName || '');
  if (isInstantForm && onsite > 0) return onsite;
  if (pixel > 0) return pixel;
  if (onsite > 0) return onsite;
  return m['lead'] || 0;
}

// ── Request params forwarded to Graph ─────────────────────────────────────
// Graph lets a field expand into linked objects (`source_campaign{…}`,
// `ads{leads{field_data}}`), which the campaign-name filter never sees, so a
// client could read another club's campaign or lead details on a shared
// account. Only plain, known field names are forwarded; anything else is dropped.
const ENTITY_FIELDS = new Set([
  'id', 'name', 'status', 'effective_status', 'configured_status', 'objective',
  'campaign_id', 'adset_id', 'account_id', 'daily_budget', 'lifetime_budget', 'budget_remaining',
  'start_time', 'stop_time', 'end_time', 'created_time', 'updated_time',
  'bid_strategy', 'optimization_goal', 'billing_event', 'buying_type',
]);
const INSIGHT_FIELDS = new Set([
  'account_id', 'account_name', 'campaign_id', 'campaign_name', 'adset_id', 'adset_name', 'ad_id', 'ad_name',
  'objective', 'reach', 'impressions', 'frequency', 'spend', 'clicks', 'unique_clicks',
  'inline_link_clicks', 'inline_link_click_ctr', 'cost_per_inline_link_click', 'ctr', 'cpc', 'cpm', 'cpp',
  'actions', 'action_values', 'cost_per_action_type', 'conversions', 'cost_per_conversion',
  'date_start', 'date_stop',
]);
const INSIGHT_LEVELS = new Set(['account', 'campaign', 'adset', 'ad']);
const ATTRIBUTION_WINDOWS = new Set(['1d_view', '7d_view', '28d_view', '1d_click', '7d_click', '28d_click', '1d_ev', 'dda', 'default']);

function pickFields(raw: string | null, allowed: ReadonlySet<string>, fallback: string): string {
  const kept = (raw || '').split(',').map(s => s.trim()).filter(f => allowed.has(f));
  return kept.length ? Array.from(new Set(kept)).join(',') : fallback;
}
/** Plain entity field names for /campaigns, /adsets, /ads. */
export function safeEntityFields(raw: string | null): string {
  return pickFields(raw, ENTITY_FIELDS, 'id,name,effective_status');
}
/** Plain insight field names for /insights. */
export function safeInsightFields(raw: string | null, fallback = 'campaign_name,reach,impressions,spend,inline_link_clicks,actions'): string {
  return pickFields(raw, INSIGHT_FIELDS, fallback);
}
export function safeInsightLevel(raw: string | null): string {
  return raw && INSIGHT_LEVELS.has(raw) ? raw : 'campaign';
}
/** Whole number in [1, max]; anything else → the default. */
export function safeLimit(raw: string | null, dflt: number, max = 500): string {
  const n = Number(raw);
  return String(Number.isInteger(n) && n >= 1 ? Math.min(n, max) : dflt);
}
/** time_increment: 1–90 days, 'monthly' or 'all_days'; null when absent/invalid. */
export function safeTimeIncrement(raw: string | null): string | null {
  if (!raw) return null;
  if (raw === 'monthly' || raw === 'all_days') return raw;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 90 ? String(n) : null;
}
/** action_attribution_windows as a JSON array of known windows; null when absent/invalid. */
export function safeAttributionWindows(raw: string | null): string | null {
  if (!raw) return null;
  let list: unknown;
  try { list = raw.trim().startsWith('[') ? JSON.parse(raw) : raw.split(','); } catch { return null; }
  if (!Array.isArray(list)) return null;
  const kept = list.map(v => String(v).trim()).filter(v => ATTRIBUTION_WINDOWS.has(v));
  return kept.length ? JSON.stringify(kept) : null;
}

/** Strip access_token from paging.next before sending to client. */
export function sanitizePaging(json: Record<string, unknown>): Record<string, unknown> {
  const paging = json?.paging as Record<string, unknown> | undefined;
  if (paging?.next) {
    try {
      const url = new URL(paging.next as string);
      url.searchParams.delete('access_token');
      paging.next = url.toString();
    } catch { /* non-URL paging.next — leave as-is */ }
  }
  return json;
}
