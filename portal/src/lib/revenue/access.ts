// Who sees the Revenue page: a list a superadmin keeps, person by person (the
// "Who can see this" button on the page). Nobody is on it by default;
// superadmins always see everything. Checked on the server for every page and
// API call. A person viewed with "View as" gets exactly what they would see.
import { query } from '../db';
import { isSuperadmin, can, type Staff } from '../staffAuth';
import { effectivePermissions, type StaffRole } from '../permissions';
import type { RevenueScope } from './view';

/** company = everyone's numbers; own = a coach's own clients only. */
export type RevenueAccess = 'company' | 'own';

const scopeOf = (access: RevenueAccess | null | undefined, role: string, coachName: string): RevenueScope | null =>
  access === 'company' ? { kind: 'company' }
  : access === 'own' && role === 'coach' && coachName ? { kind: 'coach', coach: coachName }
  : null;

/** What this login may see, or null for nothing (also when the list can't be read). */
export async function revenueScope(staff: Staff | null | undefined): Promise<RevenueScope | null> {
  if (!staff || !can(staff, 'coach.view')) return null;
  if (isSuperadmin(staff.email)) return { kind: 'company' };
  try {
    const [row] = await query<{ access: RevenueAccess }>(`SELECT access FROM revenue_access WHERE user_id = $1`, [staff.id]);
    return scopeOf(row?.access, staff.role, staff.coachName);
  } catch (err) {
    console.error('[revenue] access list read failed', err instanceof Error ? err.message : err);
    return null;
  }
}

export interface RevenuePerson {
  id: string;
  email: string;
  role: StaffRole;
  coachName: string;
  access: RevenueAccess | null;
  superadmin: boolean;
  /** False when the login lacks the Coach board permission, which the page sits behind. */
  canOpen: boolean;
  updatedBy: string;
  updatedAt: string | null;
}

/** Every active staff login with what it sees: superadmins first, then coaches, admins and marketers. */
export async function listRevenueAccess(): Promise<RevenuePerson[]> {
  const rows = await query<{ id: string; email: string; role: StaffRole; coach_name: string | null; permissions: string[] | null; access: RevenueAccess | null; updated_by: string | null; updated_at: Date | null }>(
    `SELECT u.id, u.email, u.role, u.coach_name, u.permissions, a.access, a.updated_by, a.updated_at
       FROM users u LEFT JOIN revenue_access a ON a.user_id = u.id
      WHERE u.role IN ('admin', 'coach', 'marketer') AND u.disabled_at IS NULL
      ORDER BY array_position(ARRAY['coach', 'admin', 'marketer'], u.role::text), lower(u.email)`);
  return rows.map(r => ({
    id: r.id, email: r.email, role: r.role, coachName: (r.coach_name || '').trim(), access: r.access, superadmin: isSuperadmin(r.email),
    canOpen: effectivePermissions(r.role, r.permissions).includes('coach.view'), updatedBy: r.updated_by || '', updatedAt: r.updated_at?.toISOString() ?? null,
  })).sort((a, b) => Number(b.superadmin) - Number(a.superadmin));
}

export async function setRevenueAccess(userId: string, access: RevenueAccess | null, by: string): Promise<void> {
  if (!access) { await query(`DELETE FROM revenue_access WHERE user_id = $1`, [userId]); return; }
  await query(
    `INSERT INTO revenue_access (user_id, access, updated_by, updated_at) VALUES ($1, $2, $3, NOW())
     ON CONFLICT (user_id) DO UPDATE SET access = EXCLUDED.access, updated_by = EXCLUDED.updated_by, updated_at = NOW()`, [userId, access, by]);
}
