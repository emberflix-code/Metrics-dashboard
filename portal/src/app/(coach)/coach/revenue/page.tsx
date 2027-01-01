import { notFound, redirect } from 'next/navigation';
import { requireCoachSession } from '@/lib/coachAuth';
import { revenueScope } from '@/lib/revenue/access';
import { can } from '@/lib/staffAuth';
import RevenueView from './RevenueView';

export const dynamic = 'force-dynamic';

// Revenue, churn and lifetime value from the GMN Monthly Revenue Tracker, for
// the company and per coach. The numbers load after the page renders.
export default async function RevenuePage({ searchParams }: { searchParams: { view?: string; tab?: string } }) {
  const ctx = await requireCoachSession();
  if (!revenueScope(ctx.staff)) notFound();
  // The coach scorecards used to be a tab in here.
  if (searchParams.view === 'scorecard') redirect(`/coach/coach-scorecard${searchParams.tab ? `?tab=${encodeURIComponent(searchParams.tab)}` : ''}`);
  return <RevenueView canManage={!ctx.session.user.impersonatedBy && can(ctx.staff, 'users.manage')} />;
}
