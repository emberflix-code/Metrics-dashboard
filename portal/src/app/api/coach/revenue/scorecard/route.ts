import { NextRequest, NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized } from '@/lib/coachAuth';
import { GoogleSheetsError } from '@/lib/googleServiceAccount';
import { revenueScope } from '@/lib/revenue/access';
import { callList } from '@/lib/revenue/calc';
import { saveCallCheck } from '@/lib/revenue/calls';
import { loadScorecard, loadScorecardLeads } from '@/lib/revenue/scorecard';
import { loadTracker, type Tracker } from '@/lib/revenue/tracker';
import { scorecardCoach } from '@/lib/revenue/view';
import { getStaff } from '@/lib/staffAuth';

export const dynamic = 'force-dynamic';

// A coach's scorecard. Same access list as the revenue numbers (lib/revenue/access.ts).
//   GET  ?tab=<coach>&by=day|week|month&p=<day, Friday or YYYY-MM>&refresh=1 (re-read the sheet)   the whole scorecard
//   POST { tab, by, p, ids }   those clubs' rows, with leads counted live (GHL or sheet)
//   PUT  { tab, id, field: reached|talked, on }   a check-off on the call list
const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };
/** Clubs counted in one request; the page asks for the next few when these are in. */
const MAX_IDS = 4;
const refuse = (error: string, status: number) => NextResponse.json({ error }, { status });

/** Runs `work` for the coach tab asked for, when this viewer has it. */
async function forCoach(tab: unknown, work: (t: Tracker, coach: string) => Promise<NextResponse>, refresh = false): Promise<NextResponse> {
  const scope = await revenueScope((await getStaff())?.staff);
  if (!scope) return refuse('Not found', 404);
  try {
    const t = await loadTracker(refresh);
    const coach = scorecardCoach(t, scope, typeof tab === 'string' ? tab : null);
    return coach ? await work(t, coach) : refuse('Not found', 404);
  } catch (err) {
    console.error('[revenue scorecard] failed', err instanceof Error ? err.message : err);
    return err instanceof GoogleSheetsError ? refuse(err.message, 502) : refuse('Could not load the scorecard.', 500);
  }
}

export async function GET(req: NextRequest) {
  if (!(await getCoachSession())) return coachUnauthorized();
  const q = req.nextUrl.searchParams;
  return forCoach(q.get('tab'), async (t, coach) => NextResponse.json(await loadScorecard(t, coach, { by: q.get('by'), key: q.get('p') }), NO_STORE), q.get('refresh') === '1');
}

export async function POST(req: NextRequest) {
  if (!(await getCoachSession())) return coachUnauthorized();
  const body = await req.json().catch(() => ({}));
  const ids: string[] = Array.isArray(body.ids) ? body.ids.map(String).slice(0, MAX_IDS) : [];
  return forCoach(body.tab, async (t, coach) => NextResponse.json({ rows: await loadScorecardLeads(t, coach, { by: body.by, key: body.p, ids }) }, NO_STORE));
}

export async function PUT(req: NextRequest) {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  if (ctx.session.user.impersonatedBy) return refuse('You’re viewing as someone else, so check-offs aren’t saved.', 403);
  const body = await req.json().catch(() => ({}));
  if ((body.field !== 'reached' && body.field !== 'talked') || typeof body.on !== 'boolean') return refuse('Bad request', 400);
  return forCoach(body.tab, async (t, coach) => {
    const row = callList(t.months, t.book).find(r => r.id === body.id && r.coaches.includes(coach));
    if (!row) return refuse('That client isn’t on this call list any more. Reload the page.', 404);
    return NextResponse.json(await saveCallCheck(row.id, row.client, body.field, body.on, ctx.session.user.email || ''), NO_STORE);
  });
}
