// Server-side staff permission checks. Every admin page and /api/admin route
// goes through here instead of trusting session.user.role: sessions are JWTs
// that live up to 30 days, so the login's role, permissions and disabled flag
// are re-read from the database on every request. Removing a permission or
// disabling a login takes effect on the next click.
import { getServerSession, type Session } from 'next-auth';
import { redirect } from 'next/navigation';
import { NextResponse } from 'next/server';
import { authOptions } from './auth';
import { query } from './db';
import { recordApiFlag } from './apiFlags';
import { upgradeAccess } from './accessUpgrade';
import { ALL_PERMISSIONS, effectivePermissions, ENTRY, hasAny, homeFor, permissionDiff, STAFF_ROLES, type Permission, type StaffRole } from './permissions';

export interface Staff {
  id: string;
  email: string;
  role: StaffRole;
  coachName: string;
  perms: Permission[];
}

interface StaffRow { id: string; email: string; role: string; coach_name: string | null; permissions: string[] | null; access_role: string | null; disabled_at: string | null }

/** The staff login behind a user id, or null (unknown, client login, or disabled). */
export async function loadStaff(userId: string | undefined | null): Promise<Staff | null> {
  if (!userId || !/^[0-9a-f-]{36}$/i.test(userId)) return null;
  const read = async () => (await query<StaffRow>(`SELECT id, email, role, coach_name, permissions, access_role, disabled_at FROM users WHERE id = $1`, [userId]))[0];
  let row = await read().catch(err => {
    // First boot after deploy: db.ts may not have added the column yet.
    if ((err as { code?: string }).code !== '42703') throw err;
    return null;
  });
  // Not moved to one list per person yet: do that first, so nobody loses a page in between.
  if (row === null || (row && !row.access_role && row.role !== 'client')) {
    await upgradeAccess();
    row = await read();
  }
  if (!row || row.disabled_at || !STAFF_ROLES.includes(row.role as StaffRole)) return null;
  return {
    id: row.id, email: row.email, role: row.role as StaffRole,
    coachName: (row.coach_name || '').trim(),
    perms: isSuperadmin(row.email) ? ALL_PERMISSIONS : effectivePermissions(row.role, row.permissions),
  };
}

/** The signed-in staff login. Null for clients (incl. "viewing as client" sessions) and stale tokens. */
export async function getStaff(): Promise<{ session: Session; staff: Staff } | null> {
  const session = await getServerSession(authOptions);
  if (!session) return null;
  const staff = await loadStaff(session.user.id);
  // A token minted for another role (login re-roled since) is refused.
  if (!staff || staff.role !== session.user.role) return null;
  return { session, staff };
}

/**
 * Owners (Railway env SUPERADMIN_EMAILS, comma-separated) always have every
 * page, and can also "view as" admin logins. Kept out of the database on purpose: "Manage users" can
 * grant any permission, so a permission here could be self-granted.
 */
export function isSuperadmin(email: string | null | undefined): boolean {
  if (!email) return false;
  return (process.env.SUPERADMIN_EMAILS || '').toLowerCase().split(/[\s,]+/).filter(Boolean).includes(email.trim().toLowerCase());
}

/**
 * New logins can't take an email listed in SUPERADMIN_EMAILS unless a
 * superadmin creates them: otherwise "Manage users" could create the login for
 * an unclaimed superadmin address with a password of its choosing.
 */
export function refuseSuperadminEmail(actor: Staff, email: string): NextResponse | null {
  if (!isSuperadmin(email) || isSuperadmin(actor.email)) return null;
  console.warn('[SECURITY] login create refused (superadmin email)', JSON.stringify({ actor: actor.email }));
  return NextResponse.json({ error: 'This email is reserved. Ask a superadmin to create this login.' }, { status: 403 });
}

/**
 * Someone with Users & Access who isn't an owner can only give or take what
 * they have themselves, and never what only an owner gives.
 */
export function refuseGrant(actor: Staff, before: readonly Permission[], after: readonly Permission[]): NextResponse | null {
  if (isSuperadmin(actor.email)) return null;
  const { added, removed } = permissionDiff(before, after);
  const not = [...added, ...removed].filter(p => ENTRY.get(p)?.ownerGives || !hasAny(actor.perms, p as Permission));
  return not.length ? NextResponse.json({ error: `Only an owner can change: ${not.map(p => ENTRY.get(p)?.label ?? p).join(', ')}.` }, { status: 403 }) : null;
}

/**
 * Signing in as someone (password, login link, where their email goes) gives
 * everything they have: an owner's login is theirs alone, and nobody else
 * touches a login that has more than their own.
 */
export function refuseLogin(actor: Staff, target: { id: string; email: string; role: string; permissions: string[] | null }): NextResponse | null {
  if (target.id === actor.id || (isSuperadmin(actor.email) && !isSuperadmin(target.email))) return null;
  if (isSuperadmin(target.email)) return NextResponse.json({ error: 'Only that owner can change their own login.' }, { status: 403 });
  const more = effectivePermissions(target.role, target.permissions).filter(p => !actor.perms.includes(p));
  return more.length ? NextResponse.json({ error: `They have access you don’t (${more.map(p => ENTRY.get(p)?.label ?? p).join(', ')}), so only an owner can change their login.` }, { status: 403 }) : null;
}

export function can(staff: Staff | null | undefined, need: Permission | Permission[]): boolean {
  return !!staff && hasAny(staff.perms, need);
}

/** Server pages: the staff login, or a redirect to its own home (/login when signed out). */
export async function requireStaffPage(need: Permission | Permission[]): Promise<Staff> {
  const ctx = await getStaff();
  if (!ctx) redirect('/login');
  if (!can(ctx.staff, need)) redirect(homeFor(ctx.staff.perms) ?? '/login?error=NoAccess');
  return ctx.staff;
}

/** API routes: the staff login, or a 401/403 response to return. */
export async function requireStaffApi(need: Permission | Permission[]): Promise<Staff | NextResponse> {
  const ctx = await getStaff();
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  // Viewing as someone ("View as"): no user management, so access and
  // credentials can't be changed while acting as another login.
  if (ctx.session.user.impersonatedBy && (Array.isArray(need) ? need : [need]).includes('users.manage')) {
    return NextResponse.json({ error: 'Not while viewing as someone. Go back to your own login first.' }, { status: 403 });
  }
  if (!can(ctx.staff, need)) {
    console.warn('[SECURITY] permission denied', JSON.stringify({ user: ctx.staff.email, need }));
    const message = 'You don’t have permission to do that.';
    await recordApiFlag(ctx.staff, 'permission_denied', { status: 403, message });
    return NextResponse.json({ error: message }, { status: 403 });
  }
  return ctx.staff;
}

/**
 * Append to the access audit log (never throws). During "View as" the actor is
 * the login being viewed, so the person really doing it is kept in the detail.
 */
export async function logAccess(actor: Staff, target: { id: string | null; email: string }, action: string, detail: Record<string, unknown> = {}): Promise<void> {
  const by = (await getServerSession(authOptions).catch(() => null))?.user.impersonatedBy?.email;
  await query(
    `INSERT INTO access_audit (actor_id, actor_email, target_id, target_email, action, detail) VALUES ($1, $2, $3, $4, $5, $6)`,
    [actor.id, actor.email, target.id, target.email, action, JSON.stringify(by && by !== actor.email ? { ...detail, viewed_as_by: by } : detail)]
  ).catch(err => console.error('[access_audit] insert failed', err));
}
