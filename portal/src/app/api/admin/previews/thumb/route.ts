import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { query } from '@/lib/db';

export const dynamic = 'force-dynamic';

// GET /api/admin/previews/thumb?account=<id>&key=<asset_key> → the stored preview bytes.
// Not cached: the page shows the new image right after a repair.
export async function GET(req: NextRequest) {
  const staff = await requireStaffApi('sync.run');
  if (staff instanceof NextResponse) return new NextResponse(null, { status: staff.status });

  const account = (req.nextUrl.searchParams.get('account') || '').replace(/^act_/i, '');
  const key = req.nextUrl.searchParams.get('key') || '';
  if (!/^\d{5,20}$/.test(account) || !key) return new NextResponse(null, { status: 400 });

  const [row] = await query<{ thumbnail_bytes: Buffer | null; thumbnail_content_type: string | null }>(
    `SELECT a.thumbnail_bytes, a.thumbnail_content_type
       FROM meta_creative_assets a
      WHERE a.account_id = $1 AND a.asset_key = $2
        AND EXISTS (SELECT 1 FROM agency_bm_connections c WHERE a.account_id = ANY(c.account_ids))`,
    [account, key]);
  if (!row?.thumbnail_bytes) return new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  return new NextResponse(new Uint8Array(row.thumbnail_bytes), {
    headers: { 'Content-Type': row.thumbnail_content_type || 'image/jpeg', 'Cache-Control': 'no-store' },
  });
}
