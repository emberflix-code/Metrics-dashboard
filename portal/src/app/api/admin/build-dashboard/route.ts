import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { requireStaffApi, can, refuseSuperadminEmail } from '@/lib/staffAuth';
import { canSee } from '@/lib/features';
import { query } from '@/lib/db';
import { getMondayToken, MondayError } from '@/lib/monday';
import { loadBuildData } from '@/lib/dashboardBuild';
import { DATE_KEYS, DETAIL_KEYS, DETAIL_LABEL, MONEY_KEYS } from '@/lib/dashboardBuildRules';
import { matchClub } from '@/lib/fulfillmentSheet/rules';
import { randomPassword } from '@/lib/passwordEmail';
import { refreshCampaignAttribution } from '@/lib/marketerScope';
import { geocodePendingClients } from '@/lib/geocode';

export const dynamic = 'force-dynamic';
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

// Clubs on monday that need a dashboard, and what monday says differently about existing clients. Read-only.
export async function GET() {
  const staff = await requireStaffApi(['clients.create', 'clients.edit']);
  if (staff instanceof NextResponse) return staff;
  if (!await canSee('build_dashboard', { email: staff.email, isAdmin: true })) return bad('Not found', 404);
  try {
    const token = await getMondayToken();
    if (!token) return bad('The monday.com token isn’t set yet. Add it in Settings → monday.com.', 409);
    return NextResponse.json(await loadBuildData(token), { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof MondayError) return bad(err.message, 502);
    console.error('[build dashboard] read failed', err instanceof Error ? err.message : err);
    return bad('monday.com couldn’t be read. Try again.', 500);
  }
}

// Creates the client, its login and its settings together: all of it or none of it.
export async function POST(req: NextRequest) {
  const staff = await requireStaffApi('clients.create');
  if (staff instanceof NextResponse) return staff;
  if (!await canSee('build_dashboard', { email: staff.email, isAdmin: true })) return bad('Not found', 404);
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('Invalid request');

  const text = (k: string) => (typeof body[k] === 'string' ? (body[k] as string).trim() : '');
  const name = text('name').replace(/\s+/g, ' '), login = text('login').toLowerCase();
  if (!name || name.length > 200) return bad('Client name is required (max 200 characters).');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(login) || login.length > 200) return bad('Enter a login email.');
  { const r = refuseSuperadminEmail(staff, login); if (r) return r; }

  const accounts = Array.isArray(body.accounts) ? Array.from(new Set(body.accounts.map(a => String(a).trim()).filter(Boolean))) : [];
  if (accounts.length > 20 || accounts.some(a => !/^\d{5,25}$/.test(a))) return bad('An ad account ID must be numbers only.');
  if (accounts.length && !can(staff, 'clients.accounts')) return bad('You don’t have permission to assign ad accounts.', 403);
  const filter = text('filter').split('|').map(s => s.trim()).filter(Boolean).join('|');
  // The ad accounts are shared between clients: without a filter this client would see everyone's campaigns.
  if (accounts.length && !filter) return bad('Add a campaign filter. Without one, this client would see every campaign in the ad account.');
  if (accounts.length && filter.split('|').some(s => s.length < 3)) return bad('Each campaign filter needs at least 3 characters, or it would match other clients’ campaigns.');
  const googleId = text('googleId').replace(/\D/g, ''), googleFilter = text('googleFilter');
  if (googleId && googleId.length !== 10) return bad('A Google Ads customer ID has 10 digits.');
  if (googleId && !can(staff, 'clients.accounts')) return bad('You don’t have permission to assign ad accounts.', 403);
  if (googleId && googleFilter.length < 3) return bad('Add a Google campaign filter (at least 3 characters). The Google account is shared between clients.');

  const d: Record<string, string | number | null> = {};
  for (const k of DETAIL_KEYS) {
    const v = text(k);
    if (v.length > 2000) return bad(`${DETAIL_LABEL[k]} is too long.`);
    if (DATE_KEYS.includes(k)) {
      if (v && (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v)))) return bad(`${DETAIL_LABEL[k]} must be a date.`);
      d[k] = v || null;
    } else if (MONEY_KEYS.includes(k)) {
      const n = v === '' ? null : Number(v.replace(/[$,\s]/g, ''));
      if (n !== null && (!Number.isFinite(n) || n < 0 || n > 10_000_000)) return bad(`${DETAIL_LABEL[k]} must be a positive number.`);
      d[k] = n === null ? null : Math.round(n * 100) / 100;
    } else d[k] = v;
  }

  const existing = await query<{ id: string; name: string; active: boolean }>(`SELECT id, name, active FROM clients WHERE NOT is_rollup`);
  const twin = existing.find(c => c.name.trim().toLowerCase() === name.toLowerCase()) || matchClub(name, existing);
  if (twin) return NextResponse.json({ error: `${twin.name} already has a dashboard${twin.active ? '' : ', switched off'}.`, existing: twin }, { status: 409 });
  if ((await query('SELECT 1 FROM users WHERE lower(email) = $1', [login])).length) return bad('Another login already uses that email. Change the login email.', 409);

  // Nobody knows this password: the client opens the dashboard by auto-login link or a password they set.
  const hash = await bcrypt.hash(randomPassword(), 12);
  const alloy = /^\s*alloy\b/i.test(name);
  const cols: Record<string, unknown> = {
    name, ...d, ad_account_ids: accounts, campaign_filter: accounts.length ? filter : '',
    google_data_source: googleId ? 'api' : 'sheet', google_ads_customer_ids: googleId ? [googleId] : [], google_campaign_filter: googleId ? googleFilter : '',
    // Leads come from Meta until Connect GHL switches them over.
    leads_source: 'meta', data_source: 'cached', show_creatives_v3: true, sps_cards_mode: alloy ? 'coach' : 'off',
  };
  const keys = Object.keys(cols), n = keys.length;
  let made: { id: string }[];
  try {
    made = await query<{ id: string }>(`
      WITH new_client AS (
        INSERT INTO clients (${keys.join(', ')}, sort_order)
        SELECT ${keys.map((k, i) => `$${i + 1}${DATE_KEYS.includes(k as never) ? '::date' : ''}`).join(', ')}, COALESCE((SELECT MAX(sort_order) FROM clients WHERE sort_order < 999), 0) + 1
        RETURNING id
      ), new_user AS (
        INSERT INTO users (email, password_hash, role) VALUES ($${n + 1}, $${n + 2}, 'client') RETURNING id
      )
      INSERT INTO client_users (client_id, user_id) SELECT new_client.id, new_user.id FROM new_client, new_user RETURNING client_id AS id
    `, [...Object.values(cols), login, hash]);
  } catch (err) {
    // Two people building the same club at once: the login is unique, so the second one stops here.
    if ((err as { code?: string }).code === '23505') return bad('That login email was just taken. Refresh and check whether the dashboard was already built.', 409);
    console.error('[build dashboard] create failed', err instanceof Error ? err.message : err);
    return bad('The dashboard wasn’t created. Nothing was saved. Try again.', 500);
  }
  const id = made[0].id;
  geocodePendingClients({ clientId: id }).catch(() => {});
  if (accounts.length) (async () => { for (const a of accounts) await refreshCampaignAttribution(a); })().catch(err => console.error('[build dashboard] attribution', err instanceof Error ? err.message : err));
  return NextResponse.json({ id }, { status: 201 });
}
