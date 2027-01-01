import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi, can } from '@/lib/staffAuth';
import { previewCampaigns } from '@/lib/dashboardBuild';

export const dynamic = 'force-dynamic';

// Which campaigns a filter would show, from the last Meta sync.
export async function GET(req: NextRequest) {
  const staff = await requireStaffApi('clients.create');
  if (staff instanceof NextResponse) return staff;
  if (!can(staff, 'build_dashboard')) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const p = req.nextUrl.searchParams;
  const accounts = (p.get('accounts') || '').split(',').filter(a => /^\d{5,25}$/.test(a)).slice(0, 20);
  return NextResponse.json(await previewCampaigns(accounts, (p.get('filter') || '').slice(0, 500)));
}
