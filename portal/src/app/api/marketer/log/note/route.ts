import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { setNote } from '@/lib/marketingLog';

// Internal note on a client's or a campaign's changes that day ("why", or who ran a script). Never shown to clients.
// { clientId | campaignId, day, note }
export async function POST(req: NextRequest) {
  const staff = await requireStaffApi('marketer.view');
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => ({}));
  const clientId = String(body.clientId || ''), campaignId = String(body.campaignId || ''), day = String(body.day || '');
  const okScope = campaignId ? !clientId && /^\d{1,30}$/.test(campaignId) : /^[0-9a-f-]{36}$/i.test(clientId);
  if (!okScope || !/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day))) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  const r = await setNote(staff, campaignId ? { campaignId } : { clientId }, day, String(body.note ?? ''));
  return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: 400 });
}
