// Users & Access data helpers (admin page + /api/admin/users).
import { query, pool } from './db';

/**
 * Runs staff-login changes one at a time across every app instance (Postgres
 * advisory lock), so two simultaneous edits can't both pass the "someone must
 * keep Manage users" check and together leave nobody with it.
 */
export async function withStaffChangeLock<T>(fn: () => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(728451)');
    try { return await fn(); } finally { await client.query('SELECT pg_advisory_unlock(728451)').catch(() => {}); }
  } finally {
    client.release();
  }
}
import { effectivePermissions, STAFF_ROLES, type Permission, type StaffRole } from './permissions';

export interface StaffListRow {
  id: string;
  email: string;
  role: StaffRole;
  coachName: string;
  /** Where this login's email goes; '' = the login email itself. */
  contactEmail: string;
  /** null = role defaults */
  stored: Permission[] | null;
  perms: Permission[];
  disabled: boolean;
  createdAt: string;
  lastLogin: string | null;
}

/** pg returns Date objects; props to client components must be plain strings. */
const iso = (v: unknown): string | null => v == null ? null : v instanceof Date ? v.toISOString() : String(v);

export async function listStaff(): Promise<StaffListRow[]> {
  const rows = await query<{ id: string; email: string; role: string; coach_name: string | null; contact_email: string | null; permissions: string[] | null; disabled_at: string | null; created_at: string; last_login: string | null }>(
    `SELECT u.id, u.email, u.role, u.coach_name, u.permissions, u.disabled_at, u.created_at, to_jsonb(u) ->> 'contact_email' AS contact_email,
            (SELECT max(a.at) FROM login_attempts a WHERE a.email = u.email AND a.success) AS last_login
     FROM users u WHERE u.role = ANY($1) ORDER BY u.role, u.email`,
    [STAFF_ROLES]
  );
  return rows.map(r => ({
    id: r.id, email: r.email, role: r.role as StaffRole, coachName: (r.coach_name || '').trim(), contactEmail: r.contact_email || '',
    stored: r.permissions == null ? null : effectivePermissions(r.role, r.permissions),
    perms: effectivePermissions(r.role, r.permissions),
    disabled: !!r.disabled_at,
    createdAt: iso(r.created_at) ?? '', lastLogin: iso(r.last_login),
  }));
}

/**
 * True when applying `next` to user `targetId` would leave nobody active with
 * "Manage users & access" — the change that would lock everyone out of this page.
 */
export async function leavesNoManager(targetId: string, next: { perms: Permission[]; disabled: boolean } | 'deleted'): Promise<boolean> {
  const all = await listStaff();
  return !all.some(u => {
    if (u.id === targetId) return next !== 'deleted' && !next.disabled && next.perms.includes('users.manage');
    return !u.disabled && u.perms.includes('users.manage');
  });
}

export interface AuditRow { id: string; at: string; actorEmail: string; targetEmail: string; action: string; detail: Record<string, unknown> }

export async function recentAccessAudit(limit = 100): Promise<AuditRow[]> {
  const rows = await query<{ id: string; at: string; actor_email: string; target_email: string; action: string; detail: Record<string, unknown> }>(
    `SELECT id::text, at, actor_email, target_email, action, detail FROM access_audit ORDER BY at DESC LIMIT $1`, [limit]
  ).catch(() => []);
  return rows.map(r => ({ id: r.id, at: iso(r.at) ?? '', actorEmail: r.actor_email, targetEmail: r.target_email, action: r.action, detail: r.detail }));
}
