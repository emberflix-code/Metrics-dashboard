import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi, can } from '@/lib/staffAuth';
import type { Permission } from '@/lib/permissions';
import { query } from '@/lib/db';
import { encrypt } from '@/lib/crypto';
import { verifyGhlLocationAccess } from '@/lib/ghl';
import { refreshCampaignAttribution } from '@/lib/marketerScope';
import { geocodePendingClients } from '@/lib/geocode';
import bcrypt from 'bcryptjs';

const VALID_LEADS_SOURCES = new Set(['meta', 'sheet', 'ghl']);
const VALID_DATA_SOURCES = new Set(['live', 'cached']);
const VALID_RETAINER_MODES = new Set(['flat', 'monthly']);
const VALID_GOOGLE_DATA_SOURCES = new Set(['sheet', 'api']);
const MONTH_RE = /^\d{4}-\d{2}$/;

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    const auth = await requireStaffApi('clients.edit');
    if (auth instanceof NextResponse) return auth;
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  }

  // Which permissions this change needs. The client's password has its own.
  // Ad accounts, the campaign filters and the rollup flag decide which
  // campaigns a client sees — on a shared ad account, clearing a filter shows
  // every club's data — so changing any of them needs "Assign ad accounts".
  // Every other field is "Edit client settings".
  const keys = Object.keys(body);
  const staff = await requireStaffApi(keys.includes('password') ? 'clients.secrets' : keys.includes('ad_account_ids') ? 'clients.accounts' : 'clients.edit');
  if (staff instanceof NextResponse) return staff;

  // Types first, so a bad value can't leave the change half-saved.
  for (const k of ['campaign_filter', 'google_campaign_filter'] as const) {
    if (body[k] !== undefined && body[k] !== null && typeof body[k] !== 'string') {
      return NextResponse.json({ error: `${k} must be text` }, { status: 400 });
    }
  }
  if (body.ad_account_ids !== undefined && (!Array.isArray(body.ad_account_ids) || !body.ad_account_ids.every((a: unknown) => typeof a === 'string'))) {
    return NextResponse.json({ error: 'ad_account_ids must be an array' }, { status: 400 });
  }

  if (body.google_ads_customer_ids !== undefined && !Array.isArray(body.google_ads_customer_ids)) {
    return NextResponse.json({ error: 'google_ads_customer_ids must be an array' }, { status: 400 });
  }

  const [client] = await query<{ id: string; campaign_filter: string | null; google_campaign_filter: string | null; is_rollup: boolean | null; google_ads_customer_ids: string[] | null; ad_account_ids: string[] | null }>(
    'SELECT id, campaign_filter, google_campaign_filter, is_rollup, google_ads_customer_ids, ad_account_ids FROM clients WHERE id = $1', [params.id]);
  if (!client) return NextResponse.json({ error: 'Client not found' }, { status: 404 });

  // Only an actual change to a scope field needs "Assign ad accounts"
  // (forms that resend the current value keep working for editors).
  const changes = (k: 'campaign_filter' | 'google_campaign_filter') =>
    body[k] !== undefined && String(body[k] ?? '').trim() !== (client[k] ?? '').trim();
  const idSet = (v: unknown) => JSON.stringify(Array.from(new Set((Array.isArray(v) ? v : []).map(id => String(id).replace(/\D/g, '')).filter(Boolean))).sort());
  const googleIdsChange = body.google_ads_customer_ids !== undefined && idSet(body.google_ads_customer_ids) !== idSet(client.google_ads_customer_ids);
  const scopeEdit = keys.includes('ad_account_ids') || changes('campaign_filter') || changes('google_campaign_filter') || googleIdsChange
    || (body.is_rollup !== undefined && !!body.is_rollup !== !!client.is_rollup);
  const need: Permission[] = [];
  if (scopeEdit) need.push('clients.accounts');
  if (keys.includes('password')) need.push('clients.secrets');
  if (keys.some(k => k !== 'ad_account_ids' && k !== 'password')) need.push('clients.edit');
  if (!need.every(p => can(staff, p))) {
    console.warn('[SECURITY] client change refused', JSON.stringify({ user: staff.email, client: params.id, keys }));
    return NextResponse.json({ error: scopeEdit && !can(staff, 'clients.accounts')
      ? 'Changing which campaigns a client sees (campaign filters, Google Ads accounts, rollup) needs the “Assign ad accounts” permission.'
      : 'You don’t have permission to do that.' }, { status: 403 });
  }

  // A blank filter (or only "|" / unfiltered:<id> parts) shows the whole ad
  // account. On an account another active client also uses, that is every
  // club's campaigns, so refuse it (rollup clients see all on purpose).
  if (body.campaign_filter !== undefined || body.ad_account_ids !== undefined || body.is_rollup !== undefined) {
    const filter = body.campaign_filter !== undefined ? String(body.campaign_filter ?? '').trim() : (client.campaign_filter ?? '').trim();
    const accounts: string[] = body.ad_account_ids !== undefined ? body.ad_account_ids : (client.ad_account_ids ?? []);
    const rollup = body.is_rollup !== undefined ? !!body.is_rollup : !!client.is_rollup;
    const segments = filter.split('|').map(x => x.trim()).filter(Boolean);
    const unfiltered = segments.filter(x => x.startsWith('unfiltered:')).map(x => x.slice('unfiltered:'.length));
    const open = segments.some(x => !x.startsWith('unfiltered:')) ? [] : accounts.filter(a => !unfiltered.includes(a));
    if (!rollup && open.length) {
      const shared = await query<{ name: string }>(
        'SELECT name FROM clients WHERE id <> $1 AND active AND ad_account_ids && $2::text[] ORDER BY name LIMIT 3', [params.id, open]);
      if (shared.length) {
        return NextResponse.json({ error: `Add a campaign filter. This ad account is shared with ${shared.map(r => r.name).join(', ')}, so without one this client would see their campaigns too.` }, { status: 400 });
      }
    }
  }

  // Marketer module: anything that changes which campaigns this client
  // "owns" invalidates the persisted campaign -> client attribution
  // (see lib/marketerScope.ts). Recomputed after the writes below.
  const scopeChanged = body.campaign_filter !== undefined || body.ad_account_ids !== undefined
    || body.active !== undefined || body.is_rollup !== undefined
    || body.google_data_source !== undefined; // can make a client Google-only (no Meta scope)

  if (body.is_rollup !== undefined) {
    await query('UPDATE clients SET is_rollup = $1 WHERE id = $2', [!!body.is_rollup, params.id]);
  }

  if (body.campaign_filter !== undefined) {
    await query('UPDATE clients SET campaign_filter = $1 WHERE id = $2', [String(body.campaign_filter ?? '').trim(), params.id]);
  }

  if (body.ad_account_ids !== undefined) {
    if (!Array.isArray(body.ad_account_ids)) {
      return NextResponse.json({ error: 'ad_account_ids must be an array' }, { status: 400 });
    }
    await query('UPDATE clients SET ad_account_ids = $1 WHERE id = $2', [body.ad_account_ids, params.id]);
  }

  if (body.show_account !== undefined) {
    await query('UPDATE clients SET show_account = $1 WHERE id = $2', [!!body.show_account, params.id]);
  }

  if (body.show_creative_campaign_breakdown !== undefined) {
    await query('UPDATE clients SET show_creative_campaign_breakdown = $1 WHERE id = $2', [!!body.show_creative_campaign_breakdown, params.id]);
  }

  if (body.show_creatives_v3 !== undefined) {
    await query('UPDATE clients SET show_creatives_v3 = $1 WHERE id = $2', [!!body.show_creatives_v3, params.id]);
  }

  if (body.enable_cross_account_creative_tagging !== undefined) {
    await query('UPDATE clients SET enable_cross_account_creative_tagging = $1 WHERE id = $2', [!!body.enable_cross_account_creative_tagging, params.id]);
  }

  if (body.show_theme_breakdown !== undefined) {
    await query('UPDATE clients SET show_theme_breakdown = $1 WHERE id = $2', [!!body.show_theme_breakdown, params.id]);
  }

  if (body.show_insights !== undefined) {
    await query('UPDATE clients SET show_insights = $1 WHERE id = $2', [!!body.show_insights, params.id]);
  }

  if (body.show_gmn_report !== undefined) {
    await query('UPDATE clients SET show_gmn_report = $1 WHERE id = $2', [!!body.show_gmn_report, params.id]);
  }

  if (body.hide_adset_ad_tabs !== undefined) {
    await query('UPDATE clients SET hide_adset_ad_tabs = $1 WHERE id = $2', [!!body.hide_adset_ad_tabs, params.id]);
  }

  if (body.show_marketing_changes !== undefined) {
    await query('UPDATE clients SET show_marketing_changes = $1 WHERE id = $2', [!!body.show_marketing_changes, params.id]);
  }

  if (body.show_meta_lead_names !== undefined) {
    await query('UPDATE clients SET show_meta_lead_names = $1 WHERE id = $2', [!!body.show_meta_lead_names, params.id]);
  }

  if (body.enable_page_image_fallback !== undefined) {
    await query('UPDATE clients SET enable_page_image_fallback = $1 WHERE id = $2', [!!body.enable_page_image_fallback, params.id]);
  }

  if (body.active !== undefined) {
    await query('UPDATE clients SET active = $1 WHERE id = $2', [!!body.active, params.id]);
  }

  if (body.marketing_type !== undefined) {
    await query('UPDATE clients SET marketing_type = $1 WHERE id = $2', [String(body.marketing_type).trim(), params.id]);
  }

  if (body.offer !== undefined) {
    await query('UPDATE clients SET offer = $1 WHERE id = $2', [String(body.offer).trim(), params.id]);
  }

  if (body.client_contact_name !== undefined) {
    await query('UPDATE clients SET client_contact_name = $1 WHERE id = $2', [String(body.client_contact_name).trim(), params.id]);
  }

  if (body.coach_name !== undefined) {
    await query('UPDATE clients SET coach_name = $1 WHERE id = $2', [String(body.coach_name).trim(), params.id]);
  }

  // Planned monthly ad spend (coach board Budget / Pacing). '' or null clears it.
  if (body.monthly_ad_budget !== undefined) {
    const raw = body.monthly_ad_budget;
    const v = raw === null || String(raw).trim() === '' ? null : Number(String(raw).replace(/[$,\s]/g, ''));
    if (v !== null && (!Number.isFinite(v) || v < 0 || v > 10_000_000)) {
      return NextResponse.json({ error: 'monthly_ad_budget must be a positive number' }, { status: 400 });
    }
    await query('UPDATE clients SET monthly_ad_budget = $1 WHERE id = $2', [v === null ? null : Math.round(v * 100) / 100, params.id]);
  }

  if (body.location_address !== undefined) {
    await query('UPDATE clients SET location_address = $1 WHERE id = $2', [String(body.location_address).trim(), params.id]);
    // Best-effort re-geocode for the marketer map; geocode_query mismatch
    // makes geocodePendingClients pick this client up. Failure is recorded
    // on clients.geocode_error, never surfaced as a PATCH error.
    geocodePendingClients({ clientId: params.id }).catch(() => {});
  }

  // Client details that only the marketing sheet sync used to fill (admin
  // "Client details" form, 2026-12-29: every client setting editable by the admin).
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name || name.length > 200) {
      return NextResponse.json({ error: 'Client name is required (max 200 characters).' }, { status: 400 });
    }
    await query('UPDATE clients SET name = $1 WHERE id = $2', [name, params.id]);
  }
  for (const col of ['offer_details', 'owner_email', 'owner_phone', 'gym_email', 'gym_phone'] as const) {
    if (body[col] !== undefined) {
      const value = String(body[col] ?? '').trim();
      if (value.length > 2000) return NextResponse.json({ error: `${col} is too long` }, { status: 400 });
      await query(`UPDATE clients SET ${col} = $1 WHERE id = $2`, [value, params.id]);
    }
  }
  for (const col of ['launch_date', 'next_invoice_date'] as const) {
    if (body[col] !== undefined) {
      const raw = body[col] === null ? '' : String(body[col]).trim();
      if (raw && (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(raw)))) {
        return NextResponse.json({ error: `${col} must be a date (YYYY-MM-DD)` }, { status: 400 });
      }
      await query(`UPDATE clients SET ${col} = $1::date WHERE id = $2`, [raw || null, params.id]);
    }
  }
  for (const col of ['sheet_retainer', 'next_invoice_amount'] as const) {
    if (body[col] !== undefined) {
      const raw = body[col];
      const v = raw === null || String(raw).trim() === '' ? null : Number(String(raw).replace(/[$,\s]/g, ''));
      if (v !== null && (!Number.isFinite(v) || v < 0 || v > 10_000_000)) {
        return NextResponse.json({ error: `${col} must be a positive number` }, { status: 400 });
      }
      await query(`UPDATE clients SET ${col} = $1 WHERE id = $2`, [v === null ? null : Math.round(v * 100) / 100, params.id]);
    }
  }
  if (body.hide_creative_tagging !== undefined) {
    await query('UPDATE clients SET hide_creative_tagging = $1 WHERE id = $2', [!!body.hide_creative_tagging, params.id]);
  }
  // ChatGPT Ads: the key is write-only (stored encrypted, never sent back).
  // The account id is read from the key by the next sync (syncChatgptAdsClient),
  // so a new key clears the old id rather than pairing it with another account.
  if (body.chatgpt_ads_key !== undefined) {
    const key = String(body.chatgpt_ads_key).trim();
    if (key) await query(`UPDATE clients SET chatgpt_ads_key_enc = $1, chatgpt_ads_account_id = '' WHERE id = $2`, [encrypt(key), params.id]);
  }
  if (body.chatgpt_ads_key_clear === true) {
    await query(`UPDATE clients SET chatgpt_ads_key_enc = '', chatgpt_ads_account_id = '' WHERE id = $1`, [params.id]);
  }

  // Marketer module: booking calendar shown as a pill next to Bookings.
  // Normally filled by the booking-calendar sheet sync; editable here for
  // clients that aren't on that sheet.
  for (const col of ['booking_calendar_name', 'booking_platform', 'booking_calendar_link'] as const) {
    if (body[col] !== undefined) {
      const value = String(body[col]).trim();
      if (col === 'booking_calendar_link' && value && !/^https?:\/\//i.test(value)) {
        return NextResponse.json({ error: 'Calendar link must start with http:// or https://' }, { status: 400 });
      }
      await query(`UPDATE clients SET ${col} = $1, booking_calendar_synced_at = now() WHERE id = $2`, [value, params.id]);
    }
  }

  if (body.sort_order !== undefined) {
    const n = Number(body.sort_order);
    // 0 would be turned back into 999 at the next start (lib/db.ts).
    if (!Number.isInteger(n) || n < 1 || n > 9999) {
      return NextResponse.json({ error: 'sort_order must be a whole number from 1 to 9999' }, { status: 400 });
    }
    await query('UPDATE clients SET sort_order = $1 WHERE id = $2', [n, params.id]);
  }

  if (body.sheet_id !== undefined) {
    await query('UPDATE clients SET sheet_id = $1 WHERE id = $2', [String(body.sheet_id).trim(), params.id]);
  }

  if (body.sheet_tab !== undefined) {
    await query('UPDATE clients SET sheet_tab = $1 WHERE id = $2', [String(body.sheet_tab).trim(), params.id]);
  }

  if (body.google_sheet_tab !== undefined) {
    await query('UPDATE clients SET google_sheet_tab = $1 WHERE id = $2', [String(body.google_sheet_tab).trim(), params.id]);
  }

  // Google Ads API source (see lib/googleAds.ts).
  if (body.google_data_source !== undefined) {
    if (!VALID_GOOGLE_DATA_SOURCES.has(body.google_data_source)) {
      return NextResponse.json({ error: 'google_data_source must be sheet or api' }, { status: 400 });
    }
    await query('UPDATE clients SET google_data_source = $1 WHERE id = $2', [body.google_data_source, params.id]);
  }

  if (body.google_ads_customer_ids !== undefined) {
    if (!Array.isArray(body.google_ads_customer_ids)) {
      return NextResponse.json({ error: 'google_ads_customer_ids must be an array' }, { status: 400 });
    }
    const ids = Array.from(new Set(body.google_ads_customer_ids.map((id: unknown) => String(id).replace(/\D/g, '')).filter(Boolean)));
    await query('UPDATE clients SET google_ads_customer_ids = $1 WHERE id = $2', [ids, params.id]);
  }

  if (body.google_campaign_filter !== undefined) {
    await query('UPDATE clients SET google_campaign_filter = $1 WHERE id = $2', [String(body.google_campaign_filter).trim(), params.id]);
  }

  if (body.google_leads_source !== undefined) {
    if (body.google_leads_source !== 'google' && body.google_leads_source !== 'ghl') {
      return NextResponse.json({ error: 'google_leads_source must be google or ghl' }, { status: 400 });
    }
    await query('UPDATE clients SET google_leads_source = $1 WHERE id = $2', [body.google_leads_source, params.id]);
  }

  if (body.use_sheet_for_leads !== undefined) {
    await query('UPDATE clients SET use_sheet_for_leads = $1 WHERE id = $2', [!!body.use_sheet_for_leads, params.id]);
  }

  // GHL bookings + leads-source picker.
  //
  // When both a new token and a location ID arrive together, verify the
  // token actually has access to that location before saving either — GHL
  // doesn't validate this itself, so a token copied from one sub-account
  // pasted alongside a locationId copied from another silently returns that
  // OTHER location's contacts instead of erroring (see the Burley's Gym
  // incident: a real token + a real locationId, from two different GHL
  // sub-accounts, quietly served the wrong client's leads for weeks).
  const newToken = body.ghl_token !== undefined ? String(body.ghl_token).trim() : '';
  const newLocationId = body.ghl_location_id !== undefined ? String(body.ghl_location_id).trim() : undefined;
  if (newToken && newLocationId) {
    const check = await verifyGhlLocationAccess(newToken, newLocationId);
    if (!check.ok) {
      return NextResponse.json({ error: check.message }, { status: 400 });
    }
  }

  if (body.ghl_token !== undefined) {
    // Empty string = "keep existing"; only update when a new token is provided.
    if (newToken.length > 0) {
      await query('UPDATE clients SET ghl_token_enc = $1 WHERE id = $2', [encrypt(newToken), params.id]);
    }
  }

  if (body.ghl_token_clear === true) {
    // Explicit clear: separate from "keep existing" empty-string semantics above.
    await query(`UPDATE clients SET ghl_token_enc = '' WHERE id = $1`, [params.id]);
  }

  if (body.ghl_location_id !== undefined) {
    await query('UPDATE clients SET ghl_location_id = $1 WHERE id = $2', [newLocationId, params.id]);
  }

  if (body.ghl_leads_tag !== undefined) {
    await query('UPDATE clients SET ghl_leads_tag = $1 WHERE id = $2', [String(body.ghl_leads_tag).trim(), params.id]);
  }

  if (body.leads_source !== undefined) {
    const v = String(body.leads_source).trim();
    if (!VALID_LEADS_SOURCES.has(v)) {
      return NextResponse.json({ error: 'leads_source must be one of: meta, sheet, ghl' }, { status: 400 });
    }
    // Backward-compat for one release: also flip the boolean so any reader
    // that hasn't been migrated still sees the right value.
    await query('UPDATE clients SET leads_source = $1, use_sheet_for_leads = $2 WHERE id = $3', [v, v === 'sheet', params.id]);
  }

  if (body.show_bookings !== undefined) {
    await query('UPDATE clients SET show_bookings = $1 WHERE id = $2', [!!body.show_bookings, params.id]);
  }

  if (body.sps_cards_mode !== undefined) {
    if (!['off', 'coach', 'all'].includes(body.sps_cards_mode)) {
      return NextResponse.json({ error: 'sps_cards_mode must be one of: off, coach, all' }, { status: 400 });
    }
    await query('UPDATE clients SET sps_cards_mode = $1 WHERE id = $2', [body.sps_cards_mode, params.id]);
  }

  if (body.show_book_rate !== undefined) {
    await query('UPDATE clients SET show_book_rate = $1 WHERE id = $2', [!!body.show_book_rate, params.id]);
  }

  if (body.cpa_sheet_id !== undefined) {
    await query('UPDATE clients SET cpa_sheet_id = $1 WHERE id = $2', [String(body.cpa_sheet_id).trim(), params.id]);
  }

  if (body.cpa_sheet_tab !== undefined) {
    await query('UPDATE clients SET cpa_sheet_tab = $1 WHERE id = $2', [String(body.cpa_sheet_tab).trim(), params.id]);
  }

  if (body.show_cpa !== undefined) {
    await query('UPDATE clients SET show_cpa = $1 WHERE id = $2', [!!body.show_cpa, params.id]);
  }

  if (body.meta_kpi_sheet_id !== undefined) {
    await query('UPDATE clients SET meta_kpi_sheet_id = $1 WHERE id = $2', [String(body.meta_kpi_sheet_id).trim(), params.id]);
  }

  if (body.meta_kpi_sheet_tab !== undefined) {
    await query('UPDATE clients SET meta_kpi_sheet_tab = $1 WHERE id = $2', [String(body.meta_kpi_sheet_tab).trim(), params.id]);
  }

  if (body.show_meta_kpi_sheet !== undefined) {
    await query('UPDATE clients SET show_meta_kpi_sheet = $1 WHERE id = $2', [!!body.show_meta_kpi_sheet, params.id]);
  }

  // Meta KPI sheet's month->tab mapping: [{ month: "2026-07", tabName: "..." }, ...].
  // Unlike `retainers` above, this REPLACES the full set every save rather
  // than only upserting — MetaKpiSheetConfigForm always submits its entire
  // current row list (including rows the admin clicked "Remove" on, which
  // are simply absent from the array), so a delete-then-insert is what the
  // UI actually needs; upsert-only would let a removed month silently keep
  // driving live fetches/cache reads forever.
  if (body.meta_kpi_sheet_tabs !== undefined) {
    if (!Array.isArray(body.meta_kpi_sheet_tabs)) {
      return NextResponse.json({ error: 'meta_kpi_sheet_tabs must be an array' }, { status: 400 });
    }
    for (const t of body.meta_kpi_sheet_tabs) {
      const month = String(t?.month ?? '').trim();
      const tabName = String(t?.tabName ?? '').trim();
      if (!MONTH_RE.test(month) || !tabName) {
        return NextResponse.json({ error: `Invalid meta_kpi_sheet_tabs entry: ${JSON.stringify(t)}` }, { status: 400 });
      }
    }
    await query('DELETE FROM client_meta_kpi_sheet_tabs WHERE client_id = $1', [params.id]);
    for (const t of body.meta_kpi_sheet_tabs) {
      const month = String(t.month).trim();
      const tabName = String(t.tabName).trim();
      await query(
        `INSERT INTO client_meta_kpi_sheet_tabs (client_id, month, tab_name)
         VALUES ($1, to_date($2, 'YYYY-MM'), $3)
         ON CONFLICT (client_id, month) DO UPDATE SET tab_name = EXCLUDED.tab_name`,
        [params.id, month, tabName]
      );
    }
  }

  if (body.retainer_mode !== undefined) {
    const v = String(body.retainer_mode).trim();
    if (!VALID_RETAINER_MODES.has(v)) {
      return NextResponse.json({ error: 'retainer_mode must be one of: flat, monthly' }, { status: 400 });
    }
    await query('UPDATE clients SET retainer_mode = $1 WHERE id = $2', [v, params.id]);
  }

  if (body.retainer_flat_amount !== undefined) {
    const n = Number(body.retainer_flat_amount);
    if (!Number.isFinite(n) || n < 0) {
      return NextResponse.json({ error: 'retainer_flat_amount must be a non-negative number' }, { status: 400 });
    }
    await query('UPDATE clients SET retainer_flat_amount = $1 WHERE id = $2', [n, params.id]);
  }

  // Monthly retainer rows: [{ month: "2026-07", amount: 3000 }, ...]. Upserts
  // every entry given; does not delete rows omitted from the array, so the
  // admin form can send just the month(s) it changed rather than the full
  // history each time.
  if (body.retainers !== undefined) {
    if (!Array.isArray(body.retainers)) {
      return NextResponse.json({ error: 'retainers must be an array' }, { status: 400 });
    }
    for (const r of body.retainers) {
      const month = String(r?.month ?? '').trim();
      const amount = Number(r?.amount);
      if (!MONTH_RE.test(month) || !Number.isFinite(amount) || amount < 0) {
        return NextResponse.json({ error: `Invalid retainer entry: ${JSON.stringify(r)}` }, { status: 400 });
      }
      await query(
        `INSERT INTO client_retainers (client_id, month, amount)
         VALUES ($1, to_date($2, 'YYYY-MM'), $3)
         ON CONFLICT (client_id, month) DO UPDATE SET amount = EXCLUDED.amount`,
        [params.id, month, amount]
      );
    }
  }

  if (body.ltv_value !== undefined) {
    const n = Number(body.ltv_value);
    if (!Number.isFinite(n) || n < 0) {
      return NextResponse.json({ error: 'ltv_value must be a non-negative number' }, { status: 400 });
    }
    await query('UPDATE clients SET ltv_value = $1 WHERE id = $2', [n, params.id]);
  }

  if (body.show_ltv !== undefined) {
    await query('UPDATE clients SET show_ltv = $1 WHERE id = $2', [!!body.show_ltv, params.id]);
  }

  if (body.data_source !== undefined) {
    const v = String(body.data_source).trim();
    if (!VALID_DATA_SOURCES.has(v)) {
      return NextResponse.json({ error: 'data_source must be one of: live, cached' }, { status: 400 });
    }
    await query('UPDATE clients SET data_source = $1 WHERE id = $2', [v, params.id]);
  }

  if (body.password !== undefined) {
    const pw = String(body.password);
    if (pw.length < 12) {
      return NextResponse.json({ error: 'Password must be at least 12 characters.' }, { status: 400 });
    }
    const hash = await bcrypt.hash(pw, 12);
    await query(
      `UPDATE users SET password_hash = $1
       WHERE id IN (SELECT user_id FROM client_users WHERE client_id = $2)`,
      [hash, params.id]
    );
  }

  if (scopeChanged) {
    // Fire-and-forget: walks every scoped account's campaigns (a few
    // seconds on Omega) — not worth blocking the admin form on.
    refreshCampaignAttribution().catch(err =>
      console.error('[MARKETER]', JSON.stringify({ step: 'attribution:refresh', clientId: params.id, error: err instanceof Error ? err.message : String(err) })));
  }

  return NextResponse.json({ ok: true });
}
