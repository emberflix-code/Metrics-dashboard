import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { readActivity } from '@/lib/activity';

export const dynamic = 'force-dynamic';

// Data for the admin Activity page: who is online, recent page views, people.
export async function GET(req: NextRequest) {
  const staff = await requireStaffApi('users.manage');
  if (staff instanceof NextResponse) return staff;
  const email = req.nextUrl.searchParams.get('email');
  const data = await readActivity(email && email.length <= 200 ? email : null);
  return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } });
}
