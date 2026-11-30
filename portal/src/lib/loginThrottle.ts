// Brute-force protection for the credentials sign-in. Every attempt is
// recorded in login_attempts (created in lib/db.ts, see migration 043); a
// sign-in is refused — even with the right password — once there have been
// too many recent failures for that email or from that IP.
import { query } from './db';

const WINDOW_MINUTES = 15;
const MAX_FAILS_PER_EMAIL = 10;
const MAX_FAILS_PER_IP = 30;
const RETENTION_DAYS = 30;

/**
 * Client IP as seen by Railway's edge: the LAST x-forwarded-for hop. Earlier
 * hops are whatever the client sent and can be forged to dodge the per-IP limit.
 */
export function clientIp(headers: Record<string, unknown> | undefined): string {
  const raw = headers?.['x-forwarded-for'] ?? headers?.['x-real-ip'] ?? '';
  const hops = String(Array.isArray(raw) ? raw.join(',') : raw).split(',').map(s => s.trim()).filter(Boolean);
  return (hops[hops.length - 1] || '').slice(0, 64);
}

/** Fails open on a DB error (e.g. table not created yet on first boot). */
export async function isLoginThrottled(email: string, ip: string): Promise<boolean> {
  const [row] = await query<{ by_email: string; by_ip: string }>(
    `SELECT count(*) FILTER (WHERE email = $1) AS by_email,
            count(*) FILTER (WHERE ip = $2 AND $2 <> '') AS by_ip
     FROM login_attempts
     WHERE success = false AND at > now() - make_interval(mins => $3)
       AND (email = $1 OR (ip = $2 AND $2 <> ''))`,
    [email, ip, WINDOW_MINUTES]
  ).catch(() => [] as { by_email: string; by_ip: string }[]);
  return Number(row?.by_email ?? 0) >= MAX_FAILS_PER_EMAIL || Number(row?.by_ip ?? 0) >= MAX_FAILS_PER_IP;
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
