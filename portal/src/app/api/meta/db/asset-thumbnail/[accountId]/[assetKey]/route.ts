import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getClientDbScope, staffSeesAllAccounts } from '@/lib/meta';
import { query } from '@/lib/db';
import { getCoachSession } from '@/lib/coachAuth';
import { loadCoachClients } from '@/lib/coach/scope';
import { assetVisibleToClient } from '@/lib/assetScope';

// Serves the actual thumbnail image bytes stored on meta_creative_assets
// (see 027_creative_asset_bytes.sql) — the Creatives v3 tab's <img src>/
// <video poster> values point here instead of a Meta-sourced URL, so a
// thumbnail never goes dead once it's been through the bytes-backfill
// pass in metaSync.ts (Meta's CDN URLs expire in ~4 days; some are
// session-gated and 403 for anyone without an active Meta login).
//
// Requested same-origin by the browser using the existing session cookie
// (same as any other fetch from DashboardClient.tsx) — no separate
// token/signature scheme needed, just the same accountId-scoping check
// every other DB-backed route already does.
//
// Admin / marketer sessions (the /marketer asset library) have no
// client_users row, so their scope is every agency account instead.
// Client sessions also get their campaign filter back: an account can be
// shared by many clients, so the asset itself must sit in one of the client's
// own campaigns (staff scopes are account-level, so null = no filter).
async function allowedScope(): Promise<{ accountIds: string[]; campaignFilter: string | null }> {
  const session = await getServerSession(authOptions);
  if (!session) throw new Error('Unauthorized');
  if (await staffSeesAllAccounts(session.user.id)) {
    const rows = await query<{ account_ids: string[] | null }>(`SELECT account_ids FROM agency_bm_connections`);
    return { accountIds: Array.from(new Set(rows.flatMap(r => r.account_ids || []))), campaignFilter: null };
  }
  // Coach board (not impersonating): a coach gets the ad accounts of their own
  // clients only; any other staff login with the Coach board permission gets
  // every client's (same as the board it is looking at).
  const coachCtx = session.user.role === 'client' ? null : await getCoachSession();
  if (session.user.role === 'coach' || coachCtx) {
    const ctx = coachCtx;
    if (!ctx) throw new Error('Unauthorized');
    const clients = await loadCoachClients(ctx);
    return { accountIds: Array.from(new Set(clients.flatMap(c => c.adAccountIds.map(a => a.replace(/^act_/i, ''))))), campaignFilter: null };
  }
  return getClientDbScope();
}

export async function GET(
  _req: NextRequest,
  { params }: { params: { accountId: string; assetKey: string } }
) {
  try {
    const { accountIds, campaignFilter } = await allowedScope();
    const accountId = decodeURIComponent(params.accountId).replace(/^act_/i, '');
    const assetKey = decodeURIComponent(params.assetKey);
    if (!accountIds.includes(accountId)) {
      return new NextResponse(null, { status: 403 });
    }
    if (campaignFilter !== null && !(await assetVisibleToClient(accountId, assetKey, campaignFilter))) {
      return new NextResponse(null, { status: 403 });
    }

    const [row] = await query<{ thumbnail_bytes: Buffer | null; thumbnail_content_type: string | null }>(
      `SELECT thumbnail_bytes, thumbnail_content_type FROM meta_creative_assets
       WHERE account_id = $1 AND asset_key = $2`,
      [accountId, assetKey]
    );
    // No row, or bytes not backfilled yet: 404 with no placeholder image —
    // the client's existing onerror handling (adds a `no-thumb` class,
    // same as a broken/expired URL does today) takes it from there with
    // zero client-side changes needed. Explicitly no-store: this is a
    // transient "not backfilled YET" state, not a permanent absence — the
    // bytes-backfill pass fills it in on a later sync, and without this
    // header the browser was caching the 404 for up to a day (same
    // default heuristic that made the 200 path's max-age worth setting
    // explicitly), so a card stayed blank long after its bytes actually
    // landed until the cache happened to expire or a hard refresh forced
    // a re-request.
    if (!row?.thumbnail_bytes) {
      return new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }

    return new NextResponse(new Uint8Array(row.thumbnail_bytes), {
      status: 200,
      headers: {
        'Content-Type': row.thumbnail_content_type || 'image/jpeg',
        // private: this is session-gated per account, not a publicly
        // cacheable resource shared across users/accounts.
        'Cache-Control': 'private, max-age=86400',
      },
    });
  } catch {
    return new NextResponse(null, { status: 401 });
  }
}
