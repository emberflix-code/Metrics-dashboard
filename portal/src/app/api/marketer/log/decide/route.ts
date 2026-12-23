import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi, logAccess } from '@/lib/staffAuth';
import { decide, type Decision } from '@/lib/marketingLog';

// Approve changes for a client (with the wording the client sees), keep them
// internal, or clear the decision. Needs "Approve changes for clients".
// Body: { items: [{ accountId, eventKey, clientId, decision, clientText? }] } (max 100).
export async function POST(req: NextRequest) {
  const staff = await requireStaffApi('marketing_log.publish');
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => ({}));
  const items: unknown[] = Array.isArray(body.items) ? body.items.slice(0, 100) : [];
  if (!items.length) return NextResponse.json({ error: 'Nothing to save.' }, { status: 400 });
  const results: { eventKey: string; ok: boolean; error?: string }[] = [];
  for (const raw of items) {
    const it = (raw ?? {}) as Record<string, unknown>;
    const accountId = String(it.accountId || ''), eventKey = String(it.eventKey || ''), clientId = String(it.clientId || '');
    const decision = String(it.decision || '') as Decision;
    if (!/^\d+$/.test(accountId) || !/^[0-9a-f]{40}$/.test(eventKey) || !/^[0-9a-f-]{36}$/i.test(clientId) || !['approved', 'internal', 'clear'].includes(decision)) {
      results.push({ eventKey, ok: false, error: 'Bad request' });
      continue;
    }
    const r = await decide(staff, { accountId, eventKey, clientId, decision, clientText: typeof it.clientText === 'string' ? it.clientText : '' });
    results.push({ eventKey, ...r });
    if (r.ok) await logAccess(staff, { id: null, email: `client: ${clientId}` }, `marketing_log.${decision}`, { accountId, eventKey, clientText: decision === 'approved' ? it.clientText : undefined });
  }
  const failed = results.filter(r => !r.ok);
  return NextResponse.json({ results }, { status: failed.length === results.length ? 400 : 200 });
}
