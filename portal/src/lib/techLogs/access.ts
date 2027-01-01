import { NextResponse } from 'next/server';
import { can, requireStaffApi, type Staff } from '@/lib/staffAuth';
import type { Permission } from '@/lib/permissions';

/** Staff who may use the Tech logs API (and have `also`, when given), or the refusal to return. */
export async function techLogsStaff(also?: Permission): Promise<Staff | NextResponse> {
  const staff = await requireStaffApi('tech_logs');
  if (staff instanceof NextResponse) return staff;
  return !also || can(staff, also) ? staff : NextResponse.json({ error: 'You don’t have permission to do that.' }, { status: 403 });
}
