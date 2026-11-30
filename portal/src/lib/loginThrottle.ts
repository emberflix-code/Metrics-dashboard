// Brute-force protection for the credentials sign-in. Every attempt is
// recorded in login_attempts (created in lib/db.ts, see migration 043); a
// sign-in is refused — even with the right password — once there have been
// too many recent failures for that email.
//
// Per-IP limiting is OFF for now: on Railway the last x-forwarded-for hop
// turned out to be Railway's own proxy (verified 2026-12-01: a request from
// 180.195.74.205 was recorded as 152.233.15.120), so counting by it would
// lump every visitor together and let ~30 bad logins lock everyone out.
// The full forwarding chain is stored in `ip` until the right hop is known.
import { query } from './db';

const WINDOW_MINUTES = 15;
const MAX_FAILS_PER_EMAIL = 10;
const RETENTION_DAYS = 30;

/**
 * Forwarding info as received, for the login log only (never used for
 * limiting): "xff=<x-forwarded-for> real=<x-real-ip>".
 */
export function clientIp(headers: Record<string, unknown> | undefined): string {
  const pick = (k: string) => {
    const v = headers?.[k];
    return String(Array.isArray(v) ? v.join(',') : v ?? '').trim();
  };
  return `xff=${pick('x-forwarded-for')} real=${pick('x-real-ip')}`.slice(0, 200);
}

/** Fails open on a DB error (e.g. table not created yet on first boot). */
export async function isLoginThrottled(email: string): Promise<boolean> {
  const [row] = await query<{ by_email: string }>(
    `SELECT count(*) AS by_email
     FROM login_attempts
     WHERE success = false AND email = $1 AND at > now() - make_interval(mins => $2)`,
    [email, WINDOW_MINUTES]
  ).catch(() => [] as { by_email: string }[]);
  return Number(row?.by_email ?? 0) >= MAX_FAILS_PER_EMAIL;
}

export async function recordLoginAttempt(email: string, ip: string, success: boolean): Promise<void> {
  await query(
    `INSERT INTO login_attempts (email, ip, success) VALUES ($1, $2, $3)`,
    [email.slice(0, 254), ip, success]
  );
  // Cheap self-pruning, roughly once per 50 attempts.
  if (Math.random() < 0.02) {
    await query(`DELETE FROM login_attempts WHERE at < now() - make_interval(days => $1)`, [RETENTION_DAYS]);
  }
}
