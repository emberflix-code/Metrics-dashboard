import { notFound, redirect } from 'next/navigation';
import { requireCoachSession } from '@/lib/coachAuth';
import { revenueScope } from '@/lib/revenue/access';
import { getStaff, isSuperadmin } from '@/lib/staffAuth';
import RevenueView from './RevenueView';

export const dynamic = 'force-dynamic';

// Revenue, churn and lifetime value from the GMN Monthly Revenue Tracker, for
// the company and per coach. The numbers load after the page renders.
export default async function RevenuePage({ searchParams }: { searchParams: { access?: string; view?: string; tab?: string } }) {
  const ctx = await requireCoachSession();
  const staff = (await getStaff())?.staff;
  if (!(await revenueScope(staff))) notFound();
  // The coach scorecards used to be a tab in here.
  if (searchParams.view === 'scorecard') redirect(`/coach/coach-scorecard${searchParams.tab ? `?tab=${encodeURIComponent(searchParams.tab)}` : ''}`);
  const canManage = !ctx.session.user.impersonatedBy && isSuperadmin(staff?.email);
  return <RevenueView canManage={canManage} openAccess={canManage && searchParams.access === '1'} />;
}
