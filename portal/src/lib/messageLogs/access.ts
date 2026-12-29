import { NextResponse } from 'next/server';
import { requireStaffApi, type Staff } from '@/lib/staffAuth';
import { canSee } from '@/lib/features';

/** Staff who may use the Messaging logs API, or the refusal to return. */
export async function messageLogsStaff(): Promise<Staff | NextResponse> {
  const staff = await requireStaffApi('messages.view');
  if (staff instanceof NextResponse) return staff;
  return await canSee('message_logs', { email: staff.email, isAdmin: true }) ? staff : NextResponse.json({ error: 'Not found' }, { status: 404 });
}
