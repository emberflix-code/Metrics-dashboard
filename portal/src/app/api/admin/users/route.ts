import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { query } from '@/lib/db';
import { requireStaffApi, logAccess, refuseGrant, refuseSuperadminEmail } from '@/lib/staffAuth';
import { inviteNewLogin, inviteProblem, randomPassword } from '@/lib/passwordEmail';
import { listStaff, recentAccessAudit } from '@/lib/staffAdmin';
import { cleanPermissions, isAccessRole, ROLES } from '@/lib/permissions';

const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

// Users & Access: every staff login and what it can open.
export async function GET() {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  const [users, audit] = await Promise.all([listStaff(), recentAccessAudit()]);
  return NextResponse.json({ users, audit }, NO_STORE);
}

// Create a staff login with a role. It starts with the role's pages; single pages are changed after.
export async function POST(req: NextRequest) {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => null) ?? {};
  const email = String(body.email || '').toLowerCase().trim();
  const reserved = refuseSuperadminEmail(staff, email);
  if (reserved) return reserved;
  const sendInvite = body.sendInvite === true;
  const contactEmail = sendInvite ? String(body.contactEmail || '').toLowerCase().trim() : '';
  // Invite: a password nobody knows; they choose their own from the emailed link.
  const password = sendInvite ? randomPassword() : String(body.password || '');
  if (!EMAIL_RE.test(email)) return bad('A valid email is required');
  if (password.length < 12) return bad('Password must be at least 12 characters');
  const accessRole: unknown = body.accessRole;
  if (!isAccessRole(accessRole)) return bad('Pick a role');
  const type = ROLES[accessRole].type;
  const coachName = type === 'coach' ? String(body.coachName || '').trim() : '';
  if (type === 'coach' && !coachName) return bad('Coach name is required (as it appears in the GMN Coach column)');
  const perms = cleanPermissions(type, ROLES[accessRole].perms);
  const refused = refuseGrant(staff, [], perms);
  if (refused) return refused;

  // Never silently convert an existing login.
  const [existing] = await query<{ role: string }>(`SELECT role FROM users WHERE lower(email) = $1`, [email]);
  if (existing) return bad(`That email already has a ${existing.role === 'admin' ? 'staff' : existing.role} login`, 409);
  if (sendInvite) {
    const problem = await inviteProblem(email, contactEmail);
    if (problem) return bad(problem);
  }

  const [row] = await query<{ id: string }>(
    `INSERT INTO users (email, password_hash, role, coach_name, permissions, access_role, contact_email) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [email, await bcrypt.hash(password, 12), type, coachName, perms, accessRole, contactEmail || null]
  );
  await logAccess(staff, { id: row.id, email }, 'create', { role: type, accessRole, permissions: perms, ...(coachName ? { coachName } : {}) });
  const mail = sendInvite ? await inviteNewLogin({ id: row.id, email, contactEmail }, staff.email) : {};
  if (mail.emailed_to) await logAccess(staff, { id: row.id, email }, 'login_email', { kind: 'invite', to: mail.emailed_to });
  return NextResponse.json({ ok: true, id: row.id, ...mail }, { status: 201 });
}
