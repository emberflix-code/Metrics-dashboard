import { NextRequest, NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized } from '@/lib/coachAuth';
import { loadCoachClients } from '@/lib/coach/scope';
import { BOARD_TZ, resolveRequestRange, withToday } from '@/lib/coach/dateRange';
import { query } from '@/lib/db';
import { decrypt } from '@/lib/crypto';
import { getAdminClientMetaScope, getAccountTimezone } from '@/lib/meta';
import { resolveGhlTimezone } from '@/lib/ghl';
import { getGhlCacheTargets, syncGhlLocation } from '@/lib/ghlCache';
import { getCalendarBookings } from '@/lib/calendarBookings';

// Coach board "Intro Calls" + "SPS" columns: the client dashboard's Bookings and
// SPS cards (lib/calendarBookings.ts — each person once a month, cancelled kept,
// staff out; Paid = from our ads). Asked for in two ways:
//   saved (default) — counted from our own GHL copy, updated every morning. Every
//     club loads this way: the board stops at yesterday, which the copy covers.
//   live (`live` + `includeToday`, This week / This month only) — the club's copy is
//     brought up to date first (~10–20 s) unless that happened in the last
//     REFRESH_MIN minutes, because today's appointments aren't in it yet.
// Requested ids are intersected with the session's own clubs.
const SAVED = { concurrency: 6, max: 40 };
const LIVE = { concurrency: 3, max: 12 }; // GHL rate limits
const REFRESH_MIN = 10;

type Row = { cal_bookings: number | null; cal_bookings_total: number | null; sps: number | null; sps_total: number | null; sps_fresh: number } | { error: string };

/** When each location's appointments were last copied from GHL (epoch seconds, 0 = never). */
async function copiedAt(locations: string[]): Promise<Map<string, number>> {
  const rows = await query<{ location_id: string; at: string | null }>(
    `SELECT location_id, EXTRACT(EPOCH FROM appointments_synced_at)::bigint::text AS at FROM ghl_cache_state WHERE location_id = ANY($1)`, [locations]);
  return new Map(rows.map(r => [r.location_id, Number(r.at) || 0] as const));
}

export async function POST(req: NextRequest) {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  const body = await req.json().catch(() => ({}));
  const picked = resolveRequestRange(body.range);
  const range = body.includeToday === true ? withToday(picked) : picked;
  const { since, until } = range;
  const live = body.live === true && range !== picked;
  const mode = live ? LIVE : SAVED;
  const requested = new Set<string>(Array.isArray(body.clientIds) ? body.clientIds.map(String) : []);
  const scoped = (await loadCoachClients(ctx, { adminCoachFilter: typeof body.coachFilter === 'string' ? body.coachFilter : '' }))
    .filter(c => requested.has(c.id) && c.hasGhlToken).slice(0, mode.max);
  if (!scoped.length) return NextResponse.json({ rows: {} });

  const secrets = await query<{ id: string; ghl_token_enc: string; ghl_location_id: string; ghl_leads_tag: string; booking_calendar_ids: string[] | null }>(
    `SELECT id, ghl_token_enc, ghl_location_id, ghl_leads_tag, booking_calendar_ids FROM clients WHERE id = ANY($1)`, [scoped.map(c => c.id)]);
  const secretById = new Map(secrets.map(s => [s.id, s] as const));
  const bm = await query<{ token_enc: string; account_ids: string[] }>(`SELECT token_enc, account_ids FROM agency_bm_connections`);
  const tokenByAccount = new Map<string, string>();
  for (const b of bm) for (const a of b.account_ids || []) if (!tokenByAccount.has(a)) tokenByAccount.set(a, b.token_enc);
  const agencyIds = Array.from(tokenByAccount.keys());
  const saved = await copiedAt(secrets.map(s => s.ghl_location_id.trim()));

  const rows: Record<string, Row> = {};
  let next = 0;
  async function worker() {
    while (next < scoped.length) {
      const c = scoped[next++];
      const s = secretById.get(c.id)!;
      const loc = s.ghl_location_id.trim();
      try {
        // The count itself needs no token: an unreadable one only costs the live
        // update and the club's own time zone.
        let token = '';
        try { token = decrypt(s.ghl_token_enc).trim(); } catch (err) { if (live) throw err; }
        let fresh = saved.get(loc) ?? 0;
        if (live) {
          // Bring the club's GHL copy up to date (skipped when fresh or another run holds it).
          const [state] = await query<{ fresh: boolean }>(
            `SELECT finished_at > NOW() - make_interval(mins => $2) AS fresh FROM ghl_cache_state WHERE location_id = $1`, [loc, REFRESH_MIN]);
          if (!state?.fresh) {
            const [target] = await getGhlCacheTargets([loc]);
            if (target) {
              const r = await syncGhlLocation(target, { token: target.clientId === c.id ? token : undefined });
              if (r.status === 'error') console.error('[SPS-BOARD] refresh failed', JSON.stringify({ club: c.name, errors: r.errors }));
            }
          }
          fresh = (await copiedAt([loc])).get(loc) ?? 0;
        }
        const tz = await resolveGhlTimezone(token, loc, async () => {
          try {
            const scope = await getAdminClientMetaScope({ ad_account_ids: c.adAccountIds, campaign_filter: c.campaignFilter, google_data_source: c.googleDataSource }, agencyIds);
            const acc = scope.accountIds[0];
            return (acc && tokenByAccount.get(acc) && await getAccountTimezone(acc, decrypt(tokenByAccount.get(acc)!))) || BOARD_TZ;
          } catch { return BOARD_TZ; }
        });
        const b = await getCalendarBookings({ locationId: loc, leadsTag: s.ghl_leads_tag || '', bookingCalendarIds: (s.booking_calendar_ids || []).filter(Boolean) }, since, until, tz);
        if (!b.synced) { rows[c.id] = { error: 'GHL copy not ready for this club yet' }; continue; }
        rows[c.id] = {
          cal_bookings: b.bookings.paid, cal_bookings_total: b.bookings.total,
          sps: b.sps.paid, sps_total: b.sps.total,
          sps_fresh: fresh,
        };
      } catch (err) {
        rows[c.id] = { error: (err instanceof Error ? err.message : 'GHL failed').slice(0, 160) };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(mode.concurrency, scoped.length) }, worker));
  return NextResponse.json({ rows, range: { since, until } }, { headers: { 'Cache-Control': 'no-store' } });
}
