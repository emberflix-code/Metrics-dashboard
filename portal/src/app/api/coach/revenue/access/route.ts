import { NextRequest, NextResponse } from 'next/server';
import { getStaff, isSuperadmin, loadStaff, logAccess } from '@/lib/staffAuth';
import { listRevenueAccess, setRevenueAccess, type RevenueAccess } from '@/lib/revenue/access';

export const dynamic = 'force-dynamic';

// Who sees the Revenue page. Superadmins only (SUPERADMIN_EMAILS, kept out of
// the database so no permission can grant it), and never while viewing as
// someone else.
const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

async function superadmin() {
  const ctx = await getStaff();
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (ctx.session.user.impersonatedBy || !isSuperadmin(ctx.staff.email)) return NextResponse.json({ error: 'Only superadmins can change who sees Revenue.' }, { status: 403 });
  return ctx.staff;
}

export async function GET() {
  const staff = await superadmin();
  if (staff instanceof NextResponse) return staff;
  return NextResponse.json({ people: await listRevenueAccess() }, NO_STORE);
}

export async function PUT(req: NextRequest) {
  const staff = await superadmin();
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => null);
  const access = body?.access as RevenueAccess | null;
  if (access !== null && access !== 'company' && access !== 'own') return NextResponse.json({ error: 'Pick what this person can see.' }, { status: 400 });
  const target = await loadStaff(typeof body?.userId === 'string' ? body.userId : null);
  if (!target) return NextResponse.json({ error: 'That login no longer exists or is turned off.' }, { status: 404 });
  if (isSuperadmin(target.email)) return NextResponse.json({ error: 'Superadmins always see Revenue.' }, { status: 400 });
  if (access === 'own' && (target.role !== 'coach' || !target.coachName)) return NextResponse.json({ error: '“Their own clients” is only for coach logins with a coach name.' }, { status: 400 });
  const before = (await listRevenueAccess()).find(p => p.id === target.id)?.access ?? null;
  if (before !== access) {
    await setRevenueAccess(target.id, access, staff.email);
    await logAccess(staff, { id: target.id, email: target.email }, 'revenue_access', { from: before, to: access });
  }
  return NextResponse.json({ people: await listRevenueAccess() }, NO_STORE);
}
