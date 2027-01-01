import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { canSee } from '@/lib/features';
import { loadNotices, refreshNotices, setNoticeHidden } from '@/lib/notices/store';
import type { Permission } from '@/lib/permissions';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

async function allow(perm: Permission) {
  const staff = await requireStaffApi(perm);
  if (staff instanceof NextResponse) return staff;
  return await canSee('notifications', { email: staff.email, isAdmin: true }) ? staff : bad('Not found', 404);
}

export async function GET() {
  const staff = await allow('clients.view');
  if (staff instanceof NextResponse) return staff;
  return NextResponse.json(await loadNotices(), { headers: { 'Cache-Control': 'no-store' } });
}

// { action: 'check' } runs the check now; { action: 'hide' | 'unhide', key } changes one notification.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null) as { action?: unknown; key?: unknown } | null;
  const action = body?.action;
  if (action !== 'check' && action !== 'hide' && action !== 'unhide') return bad('Invalid request');
  const staff = await allow(action === 'check' ? 'clients.view' : 'clients.edit');
  if (staff instanceof NextResponse) return staff;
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
