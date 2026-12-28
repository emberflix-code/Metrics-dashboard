import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi, can, isSuperadmin } from '@/lib/staffAuth';
import { logRange } from '@/lib/marketingLog';
import { listQa, markChecked, raiseIssue, resolveIssue } from '@/lib/marketingQa';

const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };
const UUID = /^[0-9a-f-]{36}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const KEY = /^(user:[0-9a-f-]{36}|name:.{1,200})$/i;

// Marketing logs QA queue (staff with the Marketer permission). See lib/marketingQa.ts.
export async function GET(req: NextRequest) {
  const staff = await requireStaffApi('marketer.view');
  if (staff instanceof NextResponse) return staff;
  const sp = req.nextUrl.searchParams;
  const range = logRange(sp.get('preset'), sp.get('since'), sp.get('until'));
  const client = sp.get('client') || '';
  const r = await listQa({ id: staff.id, superadmin: isSuperadmin(staff.email) }, { since: range.since, until: range.until, clientId: UUID.test(client) ? client : undefined });
  return NextResponse.json({ ...r, range }, NO_STORE);
}

// { op: 'check' | 'uncheck' | 'issue' | 'fixed' | 'reopen' | 'withdraw', ... }
export async function POST(req: NextRequest) {
  const staff = await requireStaffApi('marketer.view');
  if (staff instanceof NextResponse) return staff;
  const b = await req.json().catch(() => ({}));
  const op = String(b.op || '');
  const clientId = String(b.clientId || '');
  if (!UUID.test(clientId)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  let r: { ok: boolean; error?: string };
  if (op === 'check' || op === 'uncheck') {
    const authorKey = String(b.authorKey || ''), day = String(b.day || '');
    if (!KEY.test(authorKey) || !DAY.test(day)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
    r = await markChecked(staff, { clientId, authorKey, day, checkedThrough: String(b.checkedThrough || ''), comment: String(b.comment ?? ''), undo: op === 'uncheck' });
  } else {
    const accountId = String(b.accountId || ''), eventKey = String(b.eventKey || '');
    if (!/^\d+$/.test(accountId) || !/^[0-9a-f]{40}$/.test(eventKey)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
    if (op === 'issue') r = await raiseIssue(staff, { accountId, eventKey, clientId, note: String(b.note ?? '') });
    else if (op === 'fixed' || op === 'reopen' || op === 'withdraw') r = await resolveIssue({ ...staff, canManage: can(staff, 'users.manage') }, { accountId, eventKey, clientId, action: op, note: String(b.note ?? '') });
    else return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }
  return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: 400 });
}
