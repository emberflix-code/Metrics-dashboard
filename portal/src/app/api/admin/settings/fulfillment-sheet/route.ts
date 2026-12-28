import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi, isSuperadmin, logAccess } from '@/lib/staffAuth';
import { query } from '@/lib/db';

// Turns the Fulfillment sheet on or off for the team. Superadmins only.
export async function PUT(req: NextRequest) {
  const staff = await requireStaffApi('settings.tokens');
  if (staff instanceof NextResponse) return staff;
  if (!isSuperadmin(staff.email)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  if (typeof body.enabled !== 'boolean') return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  await query(
    `INSERT INTO staff_features (key, enabled, updated_by, updated_at) VALUES ('fulfillment_sheet', $1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [body.enabled, staff.email]);
  await logAccess(staff, { id: null, email: '' }, body.enabled ? 'fulfillment_sheet_enabled' : 'fulfillment_sheet_disabled');
  return NextResponse.json({ enabled: body.enabled });
}
