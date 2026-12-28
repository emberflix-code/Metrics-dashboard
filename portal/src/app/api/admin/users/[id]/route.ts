import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { query } from '@/lib/db';
import { requireStaffApi, logAccess, isSuperadmin } from '@/lib/staffAuth';
import { leavesNoManager, withStaffChangeLock } from '@/lib/staffAdmin';
import { effectivePermissions, sanitizePermissions, ROLE_ALLOWED, STAFF_ROLES, type StaffRole } from '@/lib/permissions';

// Change one staff login: permissions (array, or null = back to the role's
// defaults), disabled on/off, or a new password. Every change is audited.
// Refuses anything that would leave nobody able to manage users, and
// disabling your own login.
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  if (!/^[0-9a-f-]{36}$/i.test(params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  return withStaffChangeLock(() => apply(params.id, body));
}

async function apply(id: string, body: Record<string, unknown>): Promise<NextResponse> {
  // Re-checked inside the lock: a change that just landed may have removed the caller's own access.
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  const [target] = await query<{ id: string; email: string; role: string; permissions: string[] | null; disabled_at: string | null }>(
    `SELECT id, email, role, permissions, disabled_at FROM users WHERE id = $1`, [id]
  );
  if (!target || !STAFF_ROLES.includes(target.role as never)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  // A superadmin (SUPERADMIN_EMAILS) can't be changed by anyone else: no password reset, permission or disable takeover.
  if (isSuperadmin(target.email) && target.id !== staff.id) return NextResponse.json({ error: 'Only that superadmin can change their own login.' }, { status: 403 });

  const before = { perms: effectivePermissions(target.role, target.permissions), disabled: !!target.disabled_at };
  let stored: string[] | null = target.permissions;
  if (body.permissions !== undefined) stored = body.permissions === null ? null : sanitizePermissions(body.permissions).filter(p => ROLE_ALLOWED[target.role as StaffRole].includes(p));
  const disabled = typeof body.disabled === 'boolean' ? body.disabled : before.disabled;
  const after = { perms: effectivePermissions(target.role, stored), disabled };

  if (disabled && target.id === staff.id) return NextResponse.json({ error: 'You can’t disable your own login.' }, { status: 400 });
  if (await leavesNoManager(target.id, after)) {
    return NextResponse.json({ error: 'At least one active login must keep “Manage users & access”.' }, { status: 400 });
  }

  let password: string | null = null;
  if (body.password !== undefined) {
    password = String(body.password);
    if (password.length < 12) return NextResponse.json({ error: 'Password must be at least 12 characters' }, { status: 400 });
  }

  if (body.permissions !== undefined) {
    await query(`UPDATE users SET permissions = $1 WHERE id = $2`, [stored, target.id]);
    const added = after.perms.filter(p => !before.perms.includes(p));
    const removed = before.perms.filter(p => !after.perms.includes(p));
    if (added.length || removed.length || body.permissions === null) {
      await logAccess(staff, target, 'permissions', { added, removed, ...(body.permissions === null ? { resetToDefaults: true } : {}) });
    }
  }
  if (disabled !== before.disabled) {
    await query(`UPDATE users SET disabled_at = ${disabled ? 'NOW()' : 'NULL'} WHERE id = $1`, [target.id]);
    await logAccess(staff, target, disabled ? 'disable' : 'enable');
  }
  if (password !== null) {
    await query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [await bcrypt.hash(password, 12), target.id]);
    await logAccess(staff, target, 'password_reset');
  }
  return NextResponse.json({ ok: true, perms: after.perms, disabled }, { headers: { 'Cache-Control': 'no-store' } });
}
