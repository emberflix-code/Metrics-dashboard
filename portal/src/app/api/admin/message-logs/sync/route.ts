import { NextResponse } from 'next/server';
import { messageLogsStaff } from '@/lib/messageLogs/access';
import { runMessageLogs } from '@/lib/messageLogs/sync';

export const dynamic = 'force-dynamic';

// "Update now": starts a copy of every club's new messages and answers right away;
// the page follows it through GET /api/admin/message-logs (status.running).
export async function POST() {
  const staff = await messageLogsStaff();
  if (staff instanceof NextResponse) return staff;
  void runMessageLogs().catch(err => console.error('[MESSAGE-LOGS] update failed', err instanceof Error ? err.message : err));
  return NextResponse.json({ started: true }, { status: 202 });
}
