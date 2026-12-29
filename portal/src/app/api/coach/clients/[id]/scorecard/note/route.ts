import { NextRequest, NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized } from '@/lib/coachAuth';
import { assertCoachOwnsClient } from '@/lib/coach/scope';
import { periodFromBody } from '@/lib/scorecard/weeks';
import { cleanNote, cleanDoing, cleanSkipped, NOTE_MAX, DOING_MAX, saveNote } from '@/lib/scorecard/notes';
import { coachFeaturesFor } from '@/lib/features';

// Save the coach's note, the suggested lines they left out and their "What
// we're doing" line for one club and one scorecard period (keyed by its first
// day; custom dates send { since, until }); all empty
// deletes the row. Coaches only on their own clubs, admins on any (same gate
// as the scorecard itself). CSRF: middleware rejects cross-origin writes.
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  if (!(await coachFeaturesFor(ctx.session, ctx.isAdmin)).scorecard_notes) return NextResponse.json({ error: 'Scorecard notes are turned off' }, { status: 403 });
  if (!(await assertCoachOwnsClient(ctx, params.id))) return NextResponse.json({ error: 'Client not found' }, { status: 404 });
  const body = await req.json().catch(() => null);
  const week = periodFromBody(body);
  if (!week) return NextResponse.json({ error: 'Pick a finished week, this week so far, or up to 31 days that have ended' }, { status: 400 });
  if (typeof body.note !== 'string') return NextResponse.json({ error: 'Invalid note' }, { status: 400 });
  const note = cleanNote(body.note);
  if (note.length > NOTE_MAX) return NextResponse.json({ error: `Keep the note under ${NOTE_MAX} characters` }, { status: 400 });
  const doing = cleanDoing(body.doing);
  if (doing.length > DOING_MAX) return NextResponse.json({ error: `Keep “What we’re doing” under ${DOING_MAX} characters` }, { status: 400 });
  const skipped = cleanSkipped(body.skipped);
  try {
    // "View as" sessions record the admin who actually typed it.
    const u = ctx.session.user;
    const by = u.impersonatedBy ? `${u.impersonatedBy.email} (as ${u.email || ''})` : u.email || '';
    const saved = await saveNote(params.id, week.since, { note, skipped, doing }, by);
    return NextResponse.json({ note: saved }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[COACH-SCORECARD-NOTE-ERR]', JSON.stringify({ clientId: params.id, week: week.since, message: message.slice(0, 200) }));
    return NextResponse.json({ error: 'Could not save the note' }, { status: 500 });
  }
}
