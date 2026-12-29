import { NextRequest, NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized } from '@/lib/coachAuth';
import { assertCoachOwnsClient, loadCoachClients } from '@/lib/coach/scope';
import { lastFullWeek, periodFromBody } from '@/lib/scorecard/weeks';
import { getSchedule } from '@/lib/scorecard/schedule';
import { scorecardLinks } from '@/lib/scorecard/links';
import { computeScorecard } from '@/lib/scorecard/compute';
import { scorecardEmailHtml, scorecardSubject } from '@/lib/scorecard/email';
import { getNote } from '@/lib/scorecard/notes';
import { coachFeaturesFor } from '@/lib/features';
import { scorecardTestSender } from '@/lib/scorecard/testSend';

// Weekly scorecard for one of the coach's clubs, plus the
// owner email as it would look. Nothing is sent from here (superadmins can
// email themselves a test via ./test-send).
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  const features = await coachFeaturesFor(ctx.session, ctx.isAdmin);
  if (!features.scorecard) return NextResponse.json({ error: 'The weekly scorecard is turned off' }, { status: 403 });
  if (!(await assertCoachOwnsClient(ctx, params.id))) return NextResponse.json({ error: 'Client not found' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const client = (await loadCoachClients(ctx)).find(c => c.id === params.id);
  if (!client) return NextResponse.json({ error: 'Client not found' }, { status: 404 });
  if (client.isRollup) return NextResponse.json({ error: 'Rollups have no weekly scorecard' }, { status: 400 });
  // { week } = a 7-day week from that day, { since, until } = custom dates, { thisWeek } = the current week
  // so far (through yesterday, ET); none = the club's last finished week.
  const picked = body?.week || body?.since || body?.until || body?.thisWeek;
  const week = picked ? periodFromBody(body) : lastFullWeek((await getSchedule({ id: client.id, coachName: client.coachName })).effective.weekStart);
  if (!week) return NextResponse.json({ error: 'Pick a finished week, this week so far, or up to 31 days that have ended' }, { status: 400 });
  try {
    const [scorecard, note] = await Promise.all([computeScorecard(client, week), features.scorecard_notes ? getNote(client.id, week.since) : null]);
    const { logoUrl, dashboardUrl } = scorecardLinks(req.nextUrl.origin);
    return NextResponse.json(
      {
        scorecard, note, canNote: features.scorecard_notes, canTestSend: !!scorecardTestSender(ctx.session), logoUrl, dashboardUrl, subject: scorecardSubject(scorecard),
        html: scorecardEmailHtml(scorecard, { logoUrl, dashboardUrl, note: note?.note, skipped: note?.skipped, doing: note?.doing }),
      },
      { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[COACH-SCORECARD-ERR]', JSON.stringify({ clientId: params.id, week: week.since, message: message.slice(0, 200) }));
    return NextResponse.json({ error: 'Could not build this scorecard' }, { status: 500 });
  }
}
