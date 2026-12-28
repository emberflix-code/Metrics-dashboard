import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { query } from '@/lib/db';
import { libraryImageFallback } from '@/lib/metaCreativeDiff';

// Thumbnail stored for an image / video in a creative change, or a library image
// (event:<eventKey>), see lib/metaCreativeDiff.ts. Staff only.
export async function GET(req: NextRequest) {
  const staff = await requireStaffApi('marketer.view');
  if (staff instanceof NextResponse) return staff;
  const accountId = req.nextUrl.searchParams.get('accountId') || '';
  const key = req.nextUrl.searchParams.get('key') || '';
  if (!/^\d+$/.test(accountId) || !/^(image:[0-9a-f]{6,64}|video:\d{6,20}|event:[0-9a-f]{40})$/i.test(key)) return new NextResponse(null, { status: 400 });
  const read = () => query<{ bytes: Buffer; content_type: string }>(
    `SELECT bytes, content_type FROM meta_activity_asset_thumbs WHERE account_id = $1 AND asset_key = $2`, [accountId, key]);
  let [row] = await read();
  // Library image never saved (changes from before copies were kept): its link may still work.
  if (!row && key.startsWith('event:') && await libraryImageFallback(accountId, key.slice(6)).catch(() => false)) [row] = await read();
  if (!row) return new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  const type = /^image\/(jpeg|png|gif|webp)$/i.test(row.content_type) ? row.content_type : 'image/jpeg';
  return new NextResponse(new Uint8Array(row.bytes), {
    status: 200,
    headers: { 'Content-Type': type, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' },
  });
}
