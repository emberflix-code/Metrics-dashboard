import { redirect } from 'next/navigation';
import { requireCoachSession } from '@/lib/coachAuth';
import { coachFeaturesFor } from '@/lib/features';
import { loadCoachClients, listCoachNames } from '@/lib/coach/scope';
import { getSchedules } from '@/lib/scorecard/schedule';
import { FRIDAY } from '@/lib/scorecard/weeks';
import ScorecardView, { type ScorecardClub } from './ScorecardView';

export const dynamic = 'force-dynamic';

// Weekly scorecard, coach review only (release 1): each of the coach's clubs
// for its own week (Friday → Thursday unless the club or its coach set another
// start day), and the owner email as it would look. The
// numbers load after the page renders, a few clubs at a time.
// ?club=<id> (the Scorecard button beside a club on the board) opens that
// club's preview straight away, with the list filtered to it.
export default async function ScorecardPage({ searchParams }: { searchParams: { club?: string } }) {
  const ctx = await requireCoachSession();
  if (!(await coachFeaturesFor(ctx.session, ctx.isAdmin)).scorecard) redirect('/coach');
  const [clients, coachNames] = await Promise.all([loadCoachClients(ctx), ctx.isAdmin ? listCoachNames() : Promise.resolve([])]);
  const own = clients.filter(c => !c.isRollup);
  const schedules = await getSchedules(own.map(c => ({ id: c.id, coachName: c.coachName }))).catch(() => null);
  const clubs: ScorecardClub[] = own.map(c => ({
    id: c.id, name: c.name, coachName: c.coachName, marketingType: c.marketingType || '', sortOrder: c.sortOrder,
    weekStart: schedules?.get(c.id)?.effective.weekStart ?? FRIDAY,
  }));
  if (!ctx.isAdmin && !ctx.coachName) {
    return <p className="max-w-xl mx-auto mt-16 text-center text-slate-400 text-sm">Your coach login isn&apos;t linked to a coach name yet, so there are no clubs to show.</p>;
  }
  const focus = typeof searchParams.club === 'string' ? clubs.find(c => c.id === searchParams.club) : undefined;
  return <ScorecardView clubs={clubs} isAdmin={ctx.isAdmin} coachNames={coachNames} focus={focus ? { id: focus.id, name: focus.name } : null} />;
}
