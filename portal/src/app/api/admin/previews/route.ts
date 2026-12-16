import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { listAgencyAccounts, listBlurryPreviews, MIN_WIDTH } from '@/lib/previewRepair';

export const dynamic = 'force-dynamic';
const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

// GET /api/admin/previews              → the agency's ad accounts (picker)
// GET /api/admin/previews?account=<id> → that account's blurry + missing previews
export async function GET(req: NextRequest) {
  const staff = await requireStaffApi('sync.run');
  if (staff instanceof NextResponse) return staff;

  const accounts = await listAgencyAccounts();
  const account = (req.nextUrl.searchParams.get('account') || '').replace(/^act_/i, '').trim();
  if (!account) return NextResponse.json({ accounts }, NO_STORE);
  if (!accounts.some(a => a.id === account)) {
    return NextResponse.json({ error: 'Unknown ad account' }, { status: 404, ...NO_STORE });
  }
  const items = await listBlurryPreviews(account);
  return NextResponse.json({ account, minWidth: MIN_WIDTH, items }, NO_STORE);
}
