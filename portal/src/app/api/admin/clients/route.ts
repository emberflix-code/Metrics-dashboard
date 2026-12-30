import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi, logAccess, refuseSuperadminEmail } from '@/lib/staffAuth';
import { query } from '@/lib/db';
import { inviteNewLogin, inviteProblem, randomPassword } from '@/lib/passwordEmail';
import bcrypt from 'bcryptjs';

export async function POST(req: NextRequest) {
  const staff = await requireStaffApi('clients.create');
  if (staff instanceof NextResponse) return staff;

  const body = await req.json();
  const { name } = body;
  // Sign-in looks logins up in lowercase.
  const email = String(body.email || '').toLowerCase().trim();
  { const r = refuseSuperadminEmail(staff, email); if (r) return r; }
  const sendInvite = body.sendInvite === true;
  const contactEmail = sendInvite ? String(body.contactEmail || '').toLowerCase().trim() : '';
  // Invite: a password nobody knows; they choose their own from the emailed link.
  const password = sendInvite ? randomPassword() : body.password;
  if (!name || !email || !password) {
    return NextResponse.json({ error: 'name, email, and password are required' }, { status: 400 });
  }
  if (typeof password !== 'string' || password.length < 12) {
    return NextResponse.json({ error: 'Password must be at least 12 characters.' }, { status: 400 });
  }

  const existing = await query('SELECT id FROM users WHERE lower(email) = $1', [email]);
  if (existing.length > 0) {
    return NextResponse.json({ error: 'A user with that email already exists' }, { status: 409 });
  }

  if (sendInvite) {
    const problem = await inviteProblem(email, contactEmail);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  }

  const hash = await bcrypt.hash(password, 12);

  // Create client, user, and link them in one transaction
  const [client] = await query<{ id: string; user_id: string }>(`
    WITH new_client AS (
      INSERT INTO clients (name) VALUES ($1) RETURNING id
    ),
    new_user AS (
      INSERT INTO users (email, password_hash, role, contact_email) VALUES ($2, $3, 'client', $4) RETURNING id
    )
    INSERT INTO client_users (client_id, user_id)
    SELECT new_client.id, new_user.id FROM new_client, new_user
    RETURNING client_id AS id, user_id
  `, [name, email, hash, contactEmail || null]);

  const mail = sendInvite ? await inviteNewLogin({ id: client.user_id, email, contactEmail }, staff.email) : {};
  if (mail.emailed_to) await logAccess(staff, { id: client.user_id, email }, 'login_email', { kind: 'invite', to: mail.emailed_to });

  // Alloy locations are aggregated into the "Alloy Ops" umbrella client via
  // its sheet_tab pipe-separated list (see lib/sheets.ts) rather than a
  // parent/child schema relationship, so a new Alloy client is invisible to
  // that dashboard until someone manually appends its sheet tab there.
  let alloyOpsId: string | null = null;
  if (/alloy/i.test(name) && !/alloy ops/i.test(name)) {
    const [alloyOps] = await query<{ id: string }>(
      `SELECT id FROM clients WHERE name ILIKE 'Alloy Ops' AND id != $1 LIMIT 1`,
      [client.id]
    );
    alloyOpsId = alloyOps?.id ?? null;
  }

  return NextResponse.json({ id: client.id, alloyOpsId, ...mail }, { status: 201 });
}
