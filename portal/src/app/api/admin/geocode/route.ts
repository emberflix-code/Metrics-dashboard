import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { geocodePendingClients, geocoderName } from '@/lib/geocode';
import { invalidateTargetingCache } from '@/lib/marketer/targeting';

const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

export const dynamic = 'force-dynamic';
// Nominatim is rate-limited to ~1 req/s, so a full first pass over ~90
// clubs takes a couple of minutes.
export const maxDuration = 300;

// Geocodes clubs whose address was never geocoded (or edited since); pass
// { clientId } for one club, { force: true } to redo already-geocoded ones.
// Started from the Targeting page's "Geocode clubs" button; needs "Run syncs".
export async function POST(req: NextRequest) {
  const staff = await requireStaffApi('sync.run');
  if (staff instanceof NextResponse) return staff;

  const body = await req.json().catch(() => ({})) as { clientId?: unknown; force?: unknown };
  const clientId = typeof body.clientId === 'string' && body.clientId.trim() ? body.clientId.trim() : undefined;
  const force = body.force === true || body.force === 1 || body.force === '1';

  try {
    const result = await geocodePendingClients({ clientId, force });
    invalidateTargetingCache();
    return NextResponse.json({ ok: true, ...result, provider: geocoderName() }, NO_STORE);
  } catch (err) {
    invalidateTargetingCache();
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : 'Failed' }, { status: 500, ...NO_STORE });
  }
}
