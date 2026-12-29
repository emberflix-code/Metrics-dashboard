import { NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { canSee } from '@/lib/features';
import { getMondayToken, MondayError } from '@/lib/monday';
import { loadClientSync } from '@/lib/dashboardBuild';

export const dynamic = 'force-dynamic';
const bad = (error: string, status: number) => NextResponse.json({ error }, { status });

// What monday.com says about one client. Read-only: the page saves the ticked values itself.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const staff = await requireStaffApi('clients.edit');
  if (staff instanceof NextResponse) return staff;
  if (!await canSee('build_dashboard', { email: staff.email, isAdmin: true })) return bad('Not found', 404);
  try {
    const token = await getMondayToken();
    if (!token) return bad('The monday.com token isn’t set yet. Add it in Settings → monday.com.', 409);
    const sync = await loadClientSync(token, params.id);
    return sync ? NextResponse.json(sync, { headers: { 'Cache-Control': 'no-store' } })
      : bad('No club on monday’s client groups has this name. Make the names match, then sync again.', 404);
  } catch (err) {
    if (err instanceof MondayError) return bad(err.message, 502);
    console.error('[monday sync] failed', err instanceof Error ? err.message : err);
    return bad('monday.com couldn’t be read. Try again.', 500);
  }
}
