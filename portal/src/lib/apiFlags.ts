// "Looks automated" log for the admin Activity page: requests the app itself
// never makes from a signed-in browser. One row per request (retries
// included) with exactly what that browser was shown. Table api_flags
// (migration 049). Never throws; never stores query strings.
//
// Reasons:
//   staff_client_only  staff login called a client-only Meta data address
//                      (only the client dashboard calls these; staff open it as the client)
//   unknown_address    signed-in browser called an /api address that doesn't exist
//   permission_denied  staff login called an admin API its permissions don't allow
//                      (the admin pages hide what a login can't use)
import { headers } from 'next/headers';
import { query } from './db';

export type FlagReason = 'staff_client_only' | 'unknown_address' | 'permission_denied';

const RETENTION_DAYS = 30;
let lastPrune = 0;

function reqInfo(): { path: string; method: string; account: string | null; ip: string | null; ua: string | null } {
  try {
    const h = headers();
    return {
      path: (h.get('x-app-path') || '').slice(0, 300) || '(unknown)',
      method: (h.get('x-app-method') || 'GET').slice(0, 10),
      account: h.get('x-app-account'),
      ip: (h.get('x-real-ip') || (h.get('x-forwarded-for') || '').split(',')[0]).trim().slice(0, 64) || null,
      ua: (h.get('user-agent') || '').slice(0, 300) || null,
    };
  } catch {
    return { path: '(unknown)', method: 'GET', account: null, ip: null, ua: null };
  }
}

export async function recordApiFlag(
  who: { id: string; email: string; role: string },
  reason: FlagReason,
  shown: { status: number; message: string },
  pathOverride?: string,
): Promise<void> {
  try {
    const r = reqInfo();
    await query(
      `INSERT INTO api_flags (user_id, email, role, method, path, account_id, reason, shown_status, shown_message, on_page, ip, user_agent)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,
               (SELECT path FROM user_presence WHERE user_id = $1 AND acting_email IS NULL
                  AND last_seen > NOW() - INTERVAL '75 seconds' ORDER BY last_seen DESC LIMIT 1),
               $10,$11)`,
      [who.id, who.email, who.role, r.method, pathOverride ?? r.path, r.account, reason, shown.status, shown.message.slice(0, 300), r.ip, r.ua]
    );
    if (Date.now() - lastPrune > 3_600_000) {
      lastPrune = Date.now();
      query(`DELETE FROM api_flags WHERE at < NOW() - INTERVAL '${RETENTION_DAYS} days'`).catch(() => {});
    }
  } catch (err) {
    console.error('[api_flags] insert failed', err);
  }
}

export interface FlagRow {
  id: string; at: string; email: string; role: string; method: string; path: string; accountId: string | null;
  reason: FlagReason; shownStatus: number; shownMessage: string; onPage: string | null; ip: string | null;
  userAgent: string | null; source: string;
}

export async function readFlags(email: string | null, limit = 1000): Promise<FlagRow[]> {
  const rows = await query<{ id: string; at: string; email: string; role: string; method: string; path: string; account_id: string | null; reason: FlagReason; shown_status: number; shown_message: string; on_page: string | null; ip: string | null; user_agent: string | null; source: string }>(
    `SELECT id::text, at, email, role, method, path, account_id, reason, shown_status, shown_message, on_page, ip, user_agent, source
     FROM api_flags WHERE ($1::text IS NULL OR email = $1) AND at > NOW() - INTERVAL '${RETENTION_DAYS} days'
     ORDER BY at DESC LIMIT $2`, [email, limit]);
  return rows.map(r => ({
    id: r.id, at: r.at, email: r.email, role: r.role, method: r.method, path: r.path, accountId: r.account_id,
    reason: r.reason, shownStatus: r.shown_status, shownMessage: r.shown_message, onPage: r.on_page, ip: r.ip,
    userAgent: r.user_agent, source: r.source,
  }));
}
