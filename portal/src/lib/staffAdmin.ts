// Users & Access data helpers (admin page + /api/admin/users).
import { query, pool } from './db';
import { upgradeAccess } from './accessUpgrade';
import { isSuperadmin } from './staffAuth';
import { ALL_PERMISSIONS, effectivePermissions, isAccessRole, STAFF_ROLES, type AccessRole, type Permission, type StaffRole } from './permissions';

/**
 * Runs staff-login changes one at a time across every app instance (Postgres
 * advisory lock), so two simultaneous edits can't both pass the "someone must
 * keep Users & Access" check and together leave nobody with it.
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

export interface StaffListRow {
  id: string;
  email: string;
  /** Login type: decides whether they see every client or only their own. */
  role: StaffRole;
  /** The role picked for them; null = none picked yet, their list is what they had before. */
  accessRole: AccessRole | null;
  /** Listed in SUPERADMIN_EMAILS: everything, always. */
  owner: boolean;
  coachName: string;
  /** Active clients that list this coach; null for everyone else. */
  clientCount: number | null;
  /** Where this login's email goes; '' = the login email itself. */
  contactEmail: string;
  hasLink: boolean;
  perms: Permission[];
  disabled: boolean;
  /** Last page they opened themselves (not someone viewing as them), or last password sign-in. */
  lastUsed: string | null;
}

/** pg returns Date objects; props to client components must be plain strings. */
const iso = (v: unknown): string | null => v == null ? null : v instanceof Date ? v.toISOString() : String(v);

interface Row {
  id: string; email: string; role: StaffRole; coach_name: string | null; permissions: string[] | null; access_role: string | null;
  contact_email: string | null; has_link: boolean; disabled_at: string | null; client_count: number | null; last_used: string | null;
}

export async function listStaff(): Promise<StaffListRow[]> {
  const read = () => query<Row>(
    `SELECT u.id, u.email, u.role, u.coach_name, u.permissions, to_jsonb(u) ->> 'access_role' AS access_role, u.disabled_at,
            to_jsonb(u) ->> 'contact_email' AS contact_email, u.auto_login_token IS NOT NULL AS has_link,
            CASE WHEN u.role = 'coach' THEN (SELECT count(*)::int FROM clients c WHERE c.active AND btrim(COALESCE(u.coach_name, '')) <> ''
              AND EXISTS (SELECT 1 FROM unnest(string_to_array(c.coach_name, ',')) n WHERE lower(btrim(n)) = lower(btrim(u.coach_name)))) END AS client_count,
            GREATEST((SELECT max(a.at) FROM login_attempts a WHERE a.email = u.email AND a.success),
              (SELECT max(v.at) FROM user_activity v WHERE v.email = u.email AND v.acting_email IS NULL)) AS last_used
     FROM users u WHERE u.role = ANY($1) ORDER BY u.email`, [STAFF_ROLES]);
  let rows = await read();
  if (rows.some(r => !r.access_role)) { await upgradeAccess(); rows = await read(); }
  return rows.map(r => {
    const owner = isSuperadmin(r.email);
    return {
      id: r.id, email: r.email, role: r.role, owner, accessRole: isAccessRole(r.access_role) ? r.access_role : null,
      coachName: (r.coach_name || '').trim(), clientCount: r.client_count, contactEmail: r.contact_email || '', hasLink: r.has_link,
      perms: owner ? ALL_PERMISSIONS : effectivePermissions(r.role, r.permissions),
      disabled: !!r.disabled_at, lastUsed: iso(r.last_used),
    };
  });
}

/**
 * True when applying `next` to user `targetId` would leave nobody active with
 * Users & Access: the change that would lock everyone out of this page.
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
