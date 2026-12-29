import { NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { canSee } from '@/lib/features';
import { getMondayToken, MondayError } from '@/lib/monday';
import { runClientCheck } from '@/lib/clientCheck';

export const dynamic = 'force-dynamic';

// monday.com's active clients vs the dashboards here, checked live. Read-only.
export async function GET() {
  const staff = await requireStaffApi('clients.view');
  if (staff instanceof NextResponse) return staff;
  if (!await canSee('client_check', { email: staff.email, isAdmin: true })) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  try {
    const token = await getMondayToken();
    if (!token) return NextResponse.json({ error: 'The monday.com token isn’t set yet. Add it in Settings → monday.com.' }, { status: 409 });
    return NextResponse.json(await runClientCheck(token), { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof MondayError) return NextResponse.json({ error: err.message }, { status: 502 });
    console.error('[client check] failed', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'The check didn’t finish. Try again.' }, { status: 500 });
  }
}
