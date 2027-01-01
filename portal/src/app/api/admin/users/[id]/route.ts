import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { query } from '@/lib/db';
import { requireStaffApi, logAccess, isSuperadmin, refuseGrant, refuseLogin } from '@/lib/staffAuth';
import { leavesNoManager, withStaffChangeLock } from '@/lib/staffAdmin';
import { cleanPermissions, effectivePermissions, isAccessRole, permissionDiff, ROLES, STAFF_ROLES, type StaffRole } from '@/lib/permissions';

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });
interface Target { id: string; email: string; role: StaffRole; permissions: string[] | null; access_role: string | null; coach_name: string | null; disabled_at: string | null }

/** Runs a change under the staff lock, with the caller and the login re-read inside it (a change that just landed may have removed the caller's own access). */
async function change(id: string, run: (staff: Exclude<Awaited<ReturnType<typeof requireStaffApi>>, NextResponse>, target: Target) => Promise<NextResponse>): Promise<NextResponse> {
  const allowed = await requireStaffApi('users.manage');
  if (allowed instanceof NextResponse) return allowed;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return bad('Not found', 404);
  return withStaffChangeLock(async () => {
    const staff = await requireStaffApi('users.manage');
    if (staff instanceof NextResponse) return staff;
    const [target] = await query<Target>(`SELECT id, email, role, permissions, access_role, coach_name, disabled_at FROM users WHERE id = $1 AND role = ANY($2)`, [id, STAFF_ROLES]);
    return target ? run(staff, target) : bad('Not found', 404);
  });
}

// Change one staff login: role (accessRole), pages (permissions), coach name,
// disabled on/off, or a new password. Every change is audited. A role brings
// its login type along (coaches only see their own clients), and its starting
// pages unless a list is sent with it.
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const body = (await req.json().catch(() => null) ?? {}) as Record<string, unknown>;
  return change(params.id, async (staff, target) => {
    const owner = isSuperadmin(target.email);
    const accessRole = body.accessRole === undefined ? undefined : body.accessRole;
    if (accessRole !== undefined && !isAccessRole(accessRole)) return bad('Pick a role');
    const type = accessRole ? ROLES[accessRole].type : target.role;
    const coachName = body.coachName === undefined ? (target.coach_name || '').trim() : String(body.coachName).trim();
    const access = accessRole !== undefined || body.permissions !== undefined;
    if (access && owner) return bad('Owners always have every page. That can’t be changed here.');
    if (type === 'coach' && !coachName && (access || body.coachName !== undefined)) return bad('Coach name is required (as it appears in the GMN Coach column)');

    const before = { perms: effectivePermissions(target.role, target.permissions), disabled: !!target.disabled_at };
    const after = {
      perms: !access ? before.perms : cleanPermissions(type, body.permissions ?? ROLES[accessRole!].perms),
      disabled: typeof body.disabled === 'boolean' ? body.disabled : before.disabled,
    };
    const renamed = coachName !== (target.coach_name || '').trim(), password = body.password === undefined ? null : String(body.password);
    const refused = refuseGrant(staff, before.perms, after.perms)
      ?? (type !== target.role || renamed || password !== null || after.disabled !== before.disabled ? refuseLogin(staff, target) : null);
    if (refused) return refused;
    if (password !== null && password.length < 12) return bad('Password must be at least 12 characters');
    if (after.disabled && target.id === staff.id) return bad('You can’t disable your own login.');
    if (!owner && await leavesNoManager(target.id, after)) return bad('At least one active login must keep “Users & Access”.');

    if (access) {
      const { added, removed } = permissionDiff(before.perms, after.perms);
      const newRole = accessRole !== undefined && accessRole !== target.access_role ? accessRole : undefined;
      await query(`UPDATE users SET permissions = $1, role = $2, access_role = $3 WHERE id = $4`, [after.perms, type, accessRole ?? target.access_role ?? 'custom', target.id]);
      if (added.length || removed.length || newRole) await logAccess(staff, target, 'permissions', { added, removed, ...(newRole ? { accessRole: newRole } : {}) });
    }
    if (renamed) {
      await query(`UPDATE users SET coach_name = $1 WHERE id = $2`, [coachName, target.id]);
      await logAccess(staff, target, 'rename', { coachName });
    }
    if (after.disabled !== before.disabled) {
      await query(`UPDATE users SET disabled_at = ${after.disabled ? 'NOW()' : 'NULL'} WHERE id = $1`, [target.id]);
      await logAccess(staff, target, after.disabled ? 'disable' : 'enable');
    }
    if (password !== null) {
      await query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [await bcrypt.hash(password, 12), target.id]);
      await logAccess(staff, target, 'password_reset');
    }
    return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  });
}

// Remove a login for good. What they wrote (notes, approvals, history) stays.
export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  return change(params.id, async (staff, target) => {
    if (target.id === staff.id) return bad('You can’t remove your own login.');
    const refused = refuseLogin(staff, target);
    if (refused) return refused;
    if (await leavesNoManager(target.id, 'deleted')) return bad('At least one active login must keep “Users & Access”.');
    try {
      await query(`DELETE FROM users WHERE id = $1`, [target.id]);
    } catch (err) {
      // clients.created_by points at the login that made the client.
      if ((err as { code?: string }).code === '23503') return bad('They created clients here, so this login can’t be removed. Disable it instead.', 409);
      throw err;
    }
    await logAccess(staff, { id: null, email: target.email }, 'delete', { role: target.role });
    return NextResponse.json({ ok: true });
  });
}
