import { NextResponse } from 'next/server';
import { requireStaffApi, type Staff } from '@/lib/staffAuth';
import { canSee } from '@/lib/features';
import type { Permission } from '@/lib/permissions';

/** Staff who may use the Tech logs API, or the refusal to return. */
export async function techLogsStaff(perm: Permission = 'monitoring.view'): Promise<Staff | NextResponse> {
  const staff = await requireStaffApi(perm);
  if (staff instanceof NextResponse) return staff;
  return await canSee('tech_logs', { email: staff.email, isAdmin: true }) ? staff : NextResponse.json({ error: 'Not found' }, { status: 404 });
}
