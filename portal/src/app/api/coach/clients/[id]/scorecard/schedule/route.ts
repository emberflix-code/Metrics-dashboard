import { NextRequest, NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized, type CoachContext } from '@/lib/coachAuth';
import { assertCoachOwnsClient, loadCoachClients } from '@/lib/coach/scope';
import { coachFeaturesFor } from '@/lib/features';
import { coachKey, getSchedule, saveSchedule } from '@/lib/scorecard/schedule';
import { parseOverride } from '@/lib/scorecard/scheduleShared';

// Weekly scorecard week + send settings for one club: the club's own
// settings, and the default of its (first) coach for all their clubs.
// The club's coach or any admin edits the club; a coach edits only their own
// default, admins any coach's. CSRF: middleware rejects cross-origin writes.
const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

async function load(ctx: CoachContext, id: string) {
  const features = await coachFeaturesFor(ctx.session, ctx.isAdmin);
  if (!features.scorecard) return { error: NextResponse.json({ error: 'The weekly scorecard is turned off' }, { status: 403 }) };
  if (!(await assertCoachOwnsClient(ctx, id))) return { error: NextResponse.json({ error: 'Client not found' }, { status: 404 }) };
  const club = (await loadCoachClients(ctx)).find(c => c.id === id);
  if (!club || club.isRollup) return { error: NextResponse.json({ error: 'Client not found' }, { status: 404 }) };
  const schedule = await getSchedule({ id: club.id, coachName: club.coachName });
  const canEditCoach = !!schedule.coach && (ctx.isAdmin || coachKey(ctx.coachName) === coachKey(schedule.coach));
  return { club, schedule, canEditCoach };
}

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  const r = await load(ctx, params.id);
  if ('error' in r) return r.error;
  return NextResponse.json({ schedule: r.schedule, canEditCoach: r.canEditCoach }, NO_STORE);
}

/** Body: { level: 'club' | 'coach', weekStart, sendDay, sendTime } (null = not set at this level). */
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  const r = await load(ctx, params.id);
  if ('error' in r) return r.error;
  const body = await req.json().catch(() => null);
  const level = body?.level;
  const values = parseOverride(body);
  if ((level !== 'club' && level !== 'coach') || !values) return NextResponse.json({ error: 'Invalid settings' }, { status: 400 });
  if (level === 'coach' && !r.canEditCoach) return NextResponse.json({ error: `Only ${r.schedule.coach || 'the coach'} or an admin can change this coach's default` }, { status: 403 });

  const u = ctx.session.user;
  const by = u.impersonatedBy ? `${u.impersonatedBy.email} (as ${u.email || ''})` : u.email || '';
  try {
    await saveSchedule(level === 'club' ? 'client' : 'coach', level === 'club' ? r.club.id : r.schedule.coach, values, by);
  } catch (err) {
    console.error('[SCORECARD-SCHEDULE-ERR]', JSON.stringify({ clientId: params.id, level, message: (err instanceof Error ? err.message : 'failed').slice(0, 200) }));
    return NextResponse.json({ error: 'Could not save the settings' }, { status: 500 });
  }
  const schedule = await getSchedule({ id: r.club.id, coachName: r.club.coachName });
  return NextResponse.json({ schedule, canEditCoach: r.canEditCoach }, NO_STORE);
}
