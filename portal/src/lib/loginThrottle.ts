// Brute-force protection for the credentials sign-in. Every attempt is
// recorded in login_attempts (created in lib/db.ts, see migration 043); a
// sign-in is refused — even with the right password — once there have been
// too many recent failures for that email.
//
// Limits are counted per email AND address (Railway's X-Real-IP, verified
// 2026-12-01 to be the real visitor and not forgeable; X-Forwarded-For's last
// hop is Railway's proxy). So someone typing wrong passwords for your email
// only locks themselves out, not you. Two wider caps stop spraying: many
// emails from one address, and one email from very many addresses.
// Without a real address (local dev) it falls back to the email alone.
import { query } from './db';

const WINDOW_MINUTES = 15;
const MAX_FAILS_PER_EMAIL_AND_IP = 10;
const MAX_FAILS_PER_IP = 50;
const MAX_FAILS_PER_EMAIL = 200;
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

/** The visitor's real address (X-Real-IP, set by Railway's proxy), or ''. */
export function realIp(headers: Record<string, unknown> | undefined): string {
  const v = headers?.['x-real-ip'];
  const ip = String(Array.isArray(v) ? v[0] : v ?? '').trim();
  return /^[0-9a-fA-F:.]{3,45}$/.test(ip) ? ip : '';
}

/** Fails open on a DB error (e.g. table not created yet on first boot). */
export async function isLoginThrottled(email: string, real = ''): Promise<boolean> {
  if (!real) {
    const [row] = await query<{ n: string }>(
      `SELECT count(*) AS n FROM login_attempts
       WHERE success = false AND email = $1 AND at > now() - make_interval(mins => $2)`,
      [email, WINDOW_MINUTES]
    ).catch(() => [] as { n: string }[]);
    return Number(row?.n ?? 0) >= MAX_FAILS_PER_EMAIL_AND_IP;
  }
  const [row] = await query<{ pair: string; by_ip: string; by_email: string }>(
    `SELECT count(*) FILTER (WHERE email = $1 AND real_ip = $2) AS pair,
            count(*) FILTER (WHERE real_ip = $2) AS by_ip,
            count(*) FILTER (WHERE email = $1) AS by_email
     FROM login_attempts
     WHERE success = false AND (email = $1 OR real_ip = $2) AND at > now() - make_interval(mins => $3)`,
    [email, real, WINDOW_MINUTES]
  ).catch(() => [] as { pair: string; by_ip: string; by_email: string }[]);
  return Number(row?.pair ?? 0) >= MAX_FAILS_PER_EMAIL_AND_IP
    || Number(row?.by_ip ?? 0) >= MAX_FAILS_PER_IP
    || Number(row?.by_email ?? 0) >= MAX_FAILS_PER_EMAIL;
}

export async function recordLoginAttempt(email: string, ip: string, success: boolean, real = ''): Promise<void> {
  await query(
    `INSERT INTO login_attempts (email, ip, success, real_ip) VALUES ($1, $2, $3, $4)`,
    [email.slice(0, 254), ip, success, real]
  ).catch(() => query(
    // real_ip column not added yet (first boot after deploy)
    `INSERT INTO login_attempts (email, ip, success) VALUES ($1, $2, $3)`,
    [email.slice(0, 254), ip, success]
  ));
  // Cheap self-pruning, roughly once per 50 attempts.
  if (Math.random() < 0.02) {
    await query(`DELETE FROM login_attempts WHERE at < now() - make_interval(days => $1)`, [RETENTION_DAYS]);
  }
}
