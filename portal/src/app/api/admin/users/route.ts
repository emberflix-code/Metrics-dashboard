import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { query } from '@/lib/db';
import { requireStaffApi, logAccess, refuseSuperadminEmail } from '@/lib/staffAuth';
import { inviteNewLogin, inviteProblem, randomPassword } from '@/lib/passwordEmail';
import { listStaff, recentAccessAudit } from '@/lib/staffAdmin';
import { ROLE_ALLOWED, ROLE_DEFAULTS, sanitizePermissions, STAFF_ROLES, type StaffRole } from '@/lib/permissions';

const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Users & Access: every staff login (admin / coach / marketer) and its permissions.
export async function GET() {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  const [users, audit] = await Promise.all([listStaff(), recentAccessAudit()]);
  return NextResponse.json({ users, audit }, NO_STORE);
}

// Create a staff login with a chosen permission set.
export async function POST(req: NextRequest) {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => ({}));
  const email = String(body?.email || '').toLowerCase().trim();
  { const r = refuseSuperadminEmail(staff, email); if (r) return r; }
  const sendInvite = body?.sendInvite === true;
  const contactEmail = sendInvite ? String(body?.contactEmail || '').toLowerCase().trim() : '';
  // Invite: a password nobody knows; they choose their own from the emailed link.
  const password = sendInvite ? randomPassword() : String(body?.password || '');
  const role = String(body?.role || 'admin') as StaffRole;
  const coachName = String(body?.coachName || '').trim();
  if (!EMAIL_RE.test(email)) return NextResponse.json({ error: 'A valid email is required' }, { status: 400 });
  if (password.length < 12) return NextResponse.json({ error: 'Password must be at least 12 characters' }, { status: 400 });
  if (!STAFF_ROLES.includes(role)) return NextResponse.json({ error: 'Invalid login type' }, { status: 400 });
  if (role === 'coach' && !coachName) return NextResponse.json({ error: 'Coach name is required (as it appears in the GMN Coach column)' }, { status: 400 });
  const perms = (Array.isArray(body?.permissions) ? sanitizePermissions(body.permissions) : ROLE_DEFAULTS[role]).filter(p => ROLE_ALLOWED[role].includes(p));

  // Never silently convert an existing login.
  const [existing] = await query<{ role: string }>(`SELECT role FROM users WHERE lower(email) = $1`, [email]);
  if (existing) return NextResponse.json({ error: `That email already has a ${existing.role} login` }, { status: 409 });

  if (sendInvite) {
    const problem = await inviteProblem(email, contactEmail);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  }

  const hash = await bcrypt.hash(password, 12);
  const [row] = await query<{ id: string }>(
    `INSERT INTO users (email, password_hash, role, coach_name, permissions, contact_email) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [email, hash, role, role === 'coach' ? coachName : '', perms, contactEmail || null]
  );
  await logAccess(staff, { id: row.id, email }, 'create', { role, permissions: perms, ...(role === 'coach' ? { coachName } : {}) });
  const mail = sendInvite ? await inviteNewLogin({ id: row.id, email, contactEmail }, staff.email) : {};
  if (mail.emailed_to) await logAccess(staff, { id: row.id, email }, 'login_email', { kind: 'invite', to: mail.emailed_to });
  return NextResponse.json({ ok: true, id: row.id, ...mail }, { status: 201 });
}
