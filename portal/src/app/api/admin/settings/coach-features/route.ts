import { NextRequest, NextResponse } from 'next/server';
import { getStaff, isSuperadmin, logAccess } from '@/lib/staffAuth';
import { AUDIENCES, FEATURE_KEYS, getFeatureSettings, setFeatureAudience, type Audience, type CoachFeature } from '@/lib/coachFeatures';

// Coach board feature switches. Superadmins only (SUPERADMIN_EMAILS, kept out
// of the database so no permission can grant it), and never while viewing as
// someone else.
const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

async function superadmin() {
  const ctx = await getStaff();
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (ctx.session.user.impersonatedBy || !isSuperadmin(ctx.staff.email)) return NextResponse.json({ error: 'Only superadmins can change coach board features.' }, { status: 403 });
  return ctx.staff;
}

export async function GET() {
  const staff = await superadmin();
  if (staff instanceof NextResponse) return staff;
  return NextResponse.json({ features: await getFeatureSettings() }, NO_STORE);
}

export async function PUT(req: NextRequest) {
  const staff = await superadmin();
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => null);
  const key = body?.key as CoachFeature;
  const audience = body?.audience as Audience;
  if (!FEATURE_KEYS.includes(key) || !(AUDIENCES as readonly string[]).includes(audience)) {
    return NextResponse.json({ error: 'Unknown feature or audience' }, { status: 400 });
  }
  const before = (await getFeatureSettings()).find(f => f.key === key)?.audience;
  await setFeatureAudience(key, audience, staff.email);
  await logAccess(staff, { id: null, email: '' }, 'coach_feature', { feature: key, from: before, to: audience });
  return NextResponse.json({ features: await getFeatureSettings() }, NO_STORE);
}
