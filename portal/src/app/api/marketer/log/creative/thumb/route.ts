import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { query } from '@/lib/db';

// Thumbnail stored for an image / video in a creative change (lib/metaCreativeDiff.ts). Staff only.
export async function GET(req: NextRequest) {
  const staff = await requireStaffApi('marketer.view');
  if (staff instanceof NextResponse) return staff;
  const accountId = req.nextUrl.searchParams.get('accountId') || '';
  const key = req.nextUrl.searchParams.get('key') || '';
  if (!/^\d+$/.test(accountId) || !/^(image:[0-9a-f]{6,64}|video:\d{6,20})$/i.test(key)) return new NextResponse(null, { status: 400 });
  const [row] = await query<{ bytes: Buffer; content_type: string }>(
    `SELECT bytes, content_type FROM meta_activity_asset_thumbs WHERE account_id = $1 AND asset_key = $2`, [accountId, key]);
  if (!row) return new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  const type = /^image\/(jpeg|png|gif|webp)$/i.test(row.content_type) ? row.content_type : 'image/jpeg';
  return new NextResponse(new Uint8Array(row.bytes), {
    status: 200,
    headers: { 'Content-Type': type, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' },
  });
}
