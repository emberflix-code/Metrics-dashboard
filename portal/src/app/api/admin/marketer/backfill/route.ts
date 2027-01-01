import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { startMarketerBackfill, getBackfillStatus, type BackfillStep } from '@/lib/marketerBackfill';

const STEPS = new Set<BackfillStep>(['geocode', 'targeting', 'copy', 'attribution']);
const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

// Kicks off a marketer-data backfill in the background (see
// lib/marketerBackfill.ts) and returns immediately; poll GET for progress.
export async function POST(req: NextRequest) {
  const staff = await requireStaffApi('sync.run');
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => ({}));
  const step = String(body?.step || '') as BackfillStep;
  if (!STEPS.has(step)) return NextResponse.json({ error: 'step must be one of: geocode, targeting, copy, attribution' }, { status: 400 });
  const accountId = body?.accountId ? String(body.accountId).replace(/^act_/i, '') : undefined;
  const result = await startMarketerBackfill(step, accountId);
  return NextResponse.json({ ok: result.started, ...result, status: getBackfillStatus() }, NO_STORE);
}

export async function GET() {
  const staff = await requireStaffApi('sync.run');
  if (staff instanceof NextResponse) return staff;
  return NextResponse.json(getBackfillStatus(), NO_STORE);
}
