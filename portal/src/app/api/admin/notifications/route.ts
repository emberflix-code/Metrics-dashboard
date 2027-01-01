import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi, can } from '@/lib/staffAuth';
import { loadNotices, refreshNotices, setNoticeHidden } from '@/lib/notices/store';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function GET() {
  const staff = await requireStaffApi('notifications');
  if (staff instanceof NextResponse) return staff;
  return NextResponse.json(await loadNotices(), { headers: { 'Cache-Control': 'no-store' } });
}

// { action: 'check' } runs the check now; { action: 'hide' | 'unhide', key } changes one notification.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null) as { action?: unknown; key?: unknown } | null;
  const action = body?.action;
  if (action !== 'check' && action !== 'hide' && action !== 'unhide') return bad('Invalid request');
  const staff = await requireStaffApi('notifications');
  if (staff instanceof NextResponse) return staff;
  if (action !== 'check' && !can(staff, 'clients.edit')) return bad('You don’t have permission to do that.', 403);
  try {
    if (action === 'check') {
      if (!await refreshNotices()) return bad('A check is already running. Try again in a minute.', 409);
    } else if (!await setNoticeHidden(String(body?.key ?? ''), action === 'hide', staff.email)) return bad('That notification is already closed. Refresh the page.', 404);
    return NextResponse.json(await loadNotices());
  } catch (err) {
    console.error('[NOTICES]', err instanceof Error ? err.message : err);
    return bad(action === 'check' ? 'The check didn’t finish. Try again.' : 'That wasn’t saved. Try again.', 500);
  }
}
