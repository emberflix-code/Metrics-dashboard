import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi, logAccess, refuseSuperadminEmail } from '@/lib/staffAuth';
import { query } from '@/lib/db';
import bcrypt from 'bcryptjs';

// Marketing-specialist accounts (users.role = 'marketer'). Admin-only.
// They have no client_users row: a marketer sees every active client.
const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function GET() {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  const rows = await query<{ id: string; email: string; created_at: string; contact_email: string | null; auto_login_token: string | null }>(
    `SELECT id, email, created_at, contact_email, auto_login_token FROM users WHERE role = 'marketer' ORDER BY created_at DESC`
  );
  return NextResponse.json({ marketers: rows }, NO_STORE);
}

export async function POST(req: NextRequest) {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => ({}));
  const email = String(body?.email || '').toLowerCase().trim();
  { const r = refuseSuperadminEmail(staff, email); if (r) return r; }
  const password = String(body?.password || '');
  if (!EMAIL_RE.test(email)) return NextResponse.json({ error: 'A valid email is required' }, { status: 400 });
  if (password.length < 12) return NextResponse.json({ error: 'Password must be at least 12 characters' }, { status: 400 });

  // Never silently convert an existing client/admin login into a marketer.
  const [existing] = await query<{ role: string }>(`SELECT role FROM users WHERE email = $1`, [email]);
  if (existing) {
    return NextResponse.json({ error: `That email already has a ${existing.role} login` }, { status: 409 });
  }

  const hash = await bcrypt.hash(password, 12);
  const [row] = await query<{ id: string; email: string; created_at: string }>(
    `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, 'marketer') RETURNING id, email, created_at`,
    [email, hash]
  );
  await logAccess(staff, { id: row.id, email: row.email }, 'create', { role: 'marketer', via: 'settings' });
  return NextResponse.json({ ok: true, marketer: row }, { status: 201 });
}
