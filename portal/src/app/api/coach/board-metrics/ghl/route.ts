import { NextRequest, NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized } from '@/lib/coachAuth';
import { loadCoachClients } from '@/lib/coach/scope';
import { resolveRequestRange, withToday } from '@/lib/coach/dateRange';
import { query } from '@/lib/db';
import { decrypt } from '@/lib/crypto';
import { getAdminClientMetaScope, getAccountTimezone } from '@/lib/meta';
import { loadUntaggedLeadContext } from '@/lib/ghlOurCampaigns';
import { loadPaidFlags } from '@/lib/paidBooking';
import { BOOKING_TAG, fetchGhlLeads, fetchGhlBookings, fetchGhlFormSubmissions, dayInTimezone, collectGhlLeads, resolveGhlTimezone, GhlError } from '@/lib/ghl';

// GHL Leads / Bookings board columns — live GoHighLevel calls, so opt-in and
// separate from the cached metrics. Counted exactly like the Agency
// Overview: distinct qualifying contacts (dateAdded or a form submission in
// range, per the client's Leads Tag) and distinct booked contacts, bucketed
// in the GHL location's own timezone (ad account's as fallback). Requested ids are intersected with
// the session's own scope; 4 clients at a time (GHL rate limits).
const CONCURRENCY = 4;

export async function POST(req: NextRequest) {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  const body = await req.json().catch(() => ({}));
  // includeToday: This week / This month run through today (GHL is live, so
  // today's leads exist); ignored for every other range.
  const resolved = resolveRequestRange(body.range);
  const { since, until } = body.includeToday === true ? withToday(resolved) : resolved;
  const requested = new Set<string>(Array.isArray(body.clientIds) ? body.clientIds.map(String) : []);

  const scoped = (await loadCoachClients(ctx, { adminCoachFilter: typeof body.coachFilter === 'string' ? body.coachFilter : '' }))
    .filter(c => requested.has(c.id) && c.hasGhlToken).slice(0, 60);
  if (!scoped.length) return NextResponse.json({ rows: {} });

  const secrets = await query<{ id: string; ghl_token_enc: string; ghl_location_id: string; ghl_leads_tag: string }>(
    `SELECT id, ghl_token_enc, ghl_location_id, ghl_leads_tag FROM clients WHERE id = ANY($1)`, [scoped.map(c => c.id)]);
  const secretById = new Map(secrets.map(s => [s.id, s] as const));
  const bm = await query<{ token_enc: string; account_ids: string[] }>(`SELECT token_enc, account_ids FROM agency_bm_connections`);
  const tokenByAccount = new Map<string, string>();
  for (const b of bm) for (const a of b.account_ids || []) if (!tokenByAccount.has(a)) tokenByAccount.set(a, b.token_enc);
  const agencyIds = Array.from(tokenByAccount.keys());

  const rows: Record<string, { ghl_leads: number; ghl_bookings: number; ghl_tz: string } | { error: string }> = {};
  let next = 0;
  async function worker() {
    while (next < scoped.length) {
      const c = scoped[next++];
      const s = secretById.get(c.id)!;
      try {
        const token = decrypt(s.ghl_token_enc);
        const [leads, bookings, subs] = await Promise.all([
          fetchGhlLeads({ token, locationId: s.ghl_location_id, leadsTag: s.ghl_leads_tag }),
          loadPaidFlags(s.ghl_location_id, s.ghl_leads_tag || '', { withTag: BOOKING_TAG }).catch(() => null).then(paidFlags => fetchGhlBookings({ token, locationId: s.ghl_location_id, leadsTag: s.ghl_leads_tag , paidFlags })),
          fetchGhlFormSubmissions({ token, locationId: s.ghl_location_id }),
        ]);
        // Location's own timezone (leadership 2026-12-08); ad account's as fallback.
        const tz = await resolveGhlTimezone(token, s.ghl_location_id, async () => {
          const scope = await getAdminClientMetaScope({ ad_account_ids: c.adAccountIds, campaign_filter: c.campaignFilter, google_data_source: c.googleDataSource }, agencyIds);
          const acc = scope.accountIds[0];
          return acc && tokenByAccount.get(acc) ? getAccountTimezone(acc, decrypt(tokenByAccount.get(acc)!)) : null;
        });
        const inRange = (iso: string) => { const d = dayInTimezone(iso, tz); return d >= since && d <= until; };
        const untagged = await loadUntaggedLeadContext({ clientId: c.id, token, leads: leads.rows, submissions: subs.rows, leadsTag: s.ghl_leads_tag || '', since, until });
        const ghlLeads = collectGhlLeads({ leads: leads.rows, submissions: subs.rows, leadsTag: s.ghl_leads_tag || '', timezone: tz, since, until, ...untagged }).length;
        const bookIds = new Set(bookings.rows.filter(r => inRange(r.date)).map(r => r.contactId));
        rows[c.id] = { ghl_leads: ghlLeads, ghl_bookings: bookIds.size, ghl_tz: tz };
      } catch (err) {
        rows[c.id] = { error: err instanceof GhlError || err instanceof Error ? err.message : 'GHL fetch failed' };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, scoped.length) }, worker));
  return NextResponse.json({ rows, range: { since, until } }, { headers: { 'Cache-Control': 'no-store' } });
}
