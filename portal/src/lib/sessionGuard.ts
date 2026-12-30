// Session revocation and hard expiry, checked on every session read (the
// next-auth jwt callback in lib/auth.ts). Sessions are JWT cookies that
// next-auth re-issues for another 30 days on each read, so without this:
//  - a stolen cookie stays valid after the password is changed, and
//  - "view as" (4 h / 8 h) quietly slides to 30 days while the tab is open.
//
// Each session carries `sv` = the login's users.session_version when it was
// issued. A DB trigger (lib/db.ts) bumps session_version whenever the
// password changes or the login is disabled, so older sessions stop matching.
// "View as" sessions also carry `abs` (absolute end, epoch seconds) and the
// person who started it must still be an enabled login with the same version.
import type { JWT } from 'next-auth/jwt';
import { query } from './db';

interface Row { id: string; session_version: number; disabled: boolean }

const TTL_MS = 15_000;
const cache = new Map<string, { at: number; row: Row | null }>();

async function fetchRows(ids: string[]): Promise<Map<string, Row | null>> {
  const rows = await query<Row>(
    `SELECT id, COALESCE(session_version, 0) AS session_version, (disabled_at IS NOT NULL) AS disabled
     FROM users WHERE id = ANY($1::uuid[])`, [ids]);
  const out = new Map<string, Row | null>(ids.map(id => [id, null]));
  for (const r of rows) out.set(r.id, { ...r, session_version: Number(r.session_version) });
  const now = Date.now();
  out.forEach((row, id) => cache.set(id, { at: now, row }));
  if (cache.size > 5000) cache.clear();
  return out;
}

async function rowsFor(ids: string[], fresh: boolean): Promise<Map<string, Row | null>> {
  if (!fresh) {
    const now = Date.now();
    const hit = ids.every(id => { const c = cache.get(id); return c && now - c.at < TTL_MS; });
    if (hit) return new Map(ids.map(id => [id, cache.get(id)!.row]));
  }
  return fetchRows(ids);
}

/** Forget cached rows, e.g. right after this process changed a password. */
export function forgetSessionRows(...ids: string[]): void {
  for (const id of ids) cache.delete(id);
}

/** The login's current session_version, to stamp on a newly minted session. */
export async function currentSessionVersion(userId: string): Promise<number> {
  forgetSessionRows(userId);
  const row = (await fetchRows([userId])).get(userId);
  return row?.session_version ?? 0;
}

const UUID = /^[0-9a-f-]{36}$/i;

/**
 * Null when the session may continue, else why it was refused. Fails open on
 * a database error (logged), so a DB hiccup doesn't sign everyone out.
 */
export async function sessionRejectReason(token: JWT): Promise<string | null> {
  if (typeof token.abs === 'number' && Date.now() / 1000 > token.abs) return 'view-as expired';
  const id = String(token.id || '');
  if (!UUID.test(id)) return null; // malformed tokens never reach a user row anyway
  const by = token.impersonatedBy;
  const byId = by?.id && UUID.test(by.id) ? by.id : null;
  const ids = byId && byId !== id ? [id, byId] : [id];

  const judge = (rows: Map<string, Row | null>): string | null => {
    const me = rows.get(id);
    if (!me) return 'login removed';
    if (me.disabled) return 'login disabled';
    if ((token.sv ?? 0) !== me.session_version) return 'password changed';
    if (byId) {
      const starter = rows.get(byId);
      if (!starter) return 'view-as starter removed';
      if (starter.disabled) return 'view-as starter disabled';
      if ((by?.sv ?? 0) !== starter.session_version) return 'view-as starter password changed';
    }
    return null;
  };

  try {
    const reason = judge(await rowsFor(ids, false));
    // A cached row can be older than a session minted a moment ago (just
    // after a password change): look again before refusing.
    return reason ? judge(await rowsFor(ids, true)) : null;
  } catch (err) {
    console.error('[sessionGuard] check failed, allowing', err instanceof Error ? err.message : err);
    return null;
  }
}
