import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { setFlagHidden } from '@/lib/marketingLog';

// Hide / unhide a possible-mistake tag on a change ("not a mistake" or already
// dealt with). The tag stays on the row, collapsed, with who hid it.
export async function POST(req: NextRequest) {
  const staff = await requireStaffApi('marketer.view');
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => ({}));
  const accountId = String(body.accountId || ''), eventKey = String(body.eventKey || ''), code = String(body.code || '');
  if (!/^\d+$/.test(accountId) || !/^[0-9a-f]{40}$/.test(eventKey) || !/^[a-z0-9_]{1,40}$/.test(code) || typeof body.hidden !== 'boolean') {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }
  const r = await setFlagHidden(staff, accountId, eventKey, code, body.hidden);
  return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: 400 });
}
