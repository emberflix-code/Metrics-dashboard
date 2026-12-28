import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi, can, isSuperadmin } from '@/lib/staffAuth';
import { logRange } from '@/lib/marketingLog';
import { listQa, markChecked, raiseIssue, resolveIssue, undoCheck } from '@/lib/marketingQa';
import { emailIssue } from '@/lib/qaIssueEmail';
import { TARGET_RE } from '@/lib/marketingTargets';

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

// { op: 'check' | 'uncheck' | 'issue' | 'fixed' | 'reopen' | 'withdraw', clientId, authorKey, day, campaignId ('' = the whole client), ... }
export async function POST(req: NextRequest) {
  const staff = await requireStaffApi('marketer.view');
  if (staff instanceof NextResponse) return staff;
  const b = await req.json().catch(() => ({}));
  const op = String(b.op || '');
  const t = { clientId: String(b.clientId || ''), authorKey: String(b.authorKey || ''), day: String(b.day || ''), campaignId: String(b.campaignId ?? '') };
  if (!UUID.test(t.clientId) || !KEY.test(t.authorKey) || !DAY.test(t.day) || Number.isNaN(Date.parse(t.day)) || !TARGET_RE.test(t.campaignId)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  const note = String(b.note ?? '');
  let r: { ok: boolean; error?: string };
  if (op === 'check') r = await markChecked(staff, t, { checkedThrough: String(b.checkedThrough || ''), comment: String(b.comment ?? '') });
  else if (op === 'uncheck') r = await undoCheck(staff, t);
  else if (op === 'issue') {
    const raised = await raiseIssue(staff, t, note);
    if (raised.ok && raised.item) return NextResponse.json({ ok: true, email: await emailIssue(staff, raised.item, t, note.trim().slice(0, 2000)) });
    r = raised;
  }
  else if (op === 'fixed' || op === 'reopen' || op === 'withdraw') r = await resolveIssue({ ...staff, canManage: can(staff, 'users.manage') }, t, op, note);
  else return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: 400 });
}
