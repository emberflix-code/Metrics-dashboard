import { NextResponse } from 'next/server';
import { techLogsStaff } from '@/lib/techLogs/access';
import { runTechLogs } from '@/lib/techLogs/sync';

export const dynamic = 'force-dynamic';

// "Check now": starts a check of every club and answers right away; the page
// follows the run through GET /api/admin/tech-logs (status.running).
export async function POST() {
  const staff = await techLogsStaff('sync.run');
  if (staff instanceof NextResponse) return staff;
  void runTechLogs().catch(err => console.error('[TECH-LOGS] check failed', err instanceof Error ? err.message : err));
  return NextResponse.json({ started: true }, { status: 202 });
}
