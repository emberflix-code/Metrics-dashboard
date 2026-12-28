import { NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { refreshAllActivity } from '@/lib/metaActivity';

// "Refresh from Meta" on the marketing log (lib/metaActivity.ts refreshAllActivity).
export async function POST() {
  const staff = await requireStaffApi('marketer.view');
  if (staff instanceof NextResponse) return staff;
  const r = await refreshAllActivity();
  if (!r.skipped) console.log('[MARKETING-LOG]', JSON.stringify({ step: 'refresh', by: staff.email, ...r }));
  return NextResponse.json(r);
}
