import { NextRequest, NextResponse } from 'next/server';
import { messageLogsStaff } from '@/lib/messageLogs/access';
import { markDone } from '@/lib/messageLogs/read';

export const dynamic = 'force-dynamic';

// "No reply needed" on the Waiting tab, and its Undo (until: null). Kept in our
// app only; the lead shows again as soon as they write or call after `until`.
export async function POST(req: NextRequest) {
  const staff = await messageLogsStaff();
  if (staff instanceof NextResponse) return staff;
  const b = await req.json().catch(() => null) as { locationId?: unknown; contactId?: unknown; until?: unknown } | null;
  const ok = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 100;
  if (!b || !ok(b.locationId) || !ok(b.contactId) || !(b.until === null || (ok(b.until) && !Number.isNaN(Date.parse(b.until))))) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  await markDone(b.locationId, b.contactId, b.until as string | null, staff.email);
  return NextResponse.json({ ok: true });
}
