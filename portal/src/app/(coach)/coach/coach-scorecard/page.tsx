import { notFound } from 'next/navigation';
import { requireCoachSession } from '@/lib/coachAuth';
import { revenueScope } from '@/lib/revenue/access';
import { scorecardTabs } from '@/lib/revenue/view';
import CoachScorecards from './CoachScorecards';

export const dynamic = 'force-dynamic';

// How each coach is doing: cost per lead of their ad accounts, what their clubs
// are billed, and who left. Open to the same people as Revenue
// (Users & Access); a coach gets their own only.
export default async function CoachScorecardPage({ searchParams }: { searchParams: { tab?: string } }) {
  const scope = revenueScope((await requireCoachSession()).staff);
  if (!scope) notFound();
  const tabs = scorecardTabs(scope);
  return <CoachScorecards tabs={tabs} start={(tabs.find(t => t.key === searchParams.tab) ?? tabs[0]).key} />;
}
