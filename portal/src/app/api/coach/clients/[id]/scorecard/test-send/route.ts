import { NextRequest, NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized } from '@/lib/coachAuth';
import { assertCoachOwnsClient, loadCoachClients } from '@/lib/coach/scope';
import { periodFromBody } from '@/lib/scorecard/weeks';
import { computeScorecard } from '@/lib/scorecard/compute';
import { highlights, scorecardEmailHtml, scorecardSubject } from '@/lib/scorecard/email';
import { getNote } from '@/lib/scorecard/notes';
import { coachFeaturesFor } from '@/lib/features';
import { scorecardTestSender } from '@/lib/scorecard/testSend';
import { scorecardLinks } from '@/lib/scorecard/links';
import { query } from '@/lib/db';
import { deliveryAddress, getEmailSettings, MailError, sendMail, EMAIL_RE } from '@/lib/mailer';

// Test send of the weekly scorecard: emails the owner email for one club and
// week to the superadmin who clicks it, or to the one address they type in the
// modal (user 2026-12-31). Superadmins only (SUPERADMIN_EMAILS); while "viewing
// as" a coach the default address is the superadmin behind the session. Every
// send is logged with who sent it and where.
const KIND = 'scorecard_test';
const PER_HOUR = 20;
const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  const sender = scorecardTestSender(ctx.session);
  if (!sender) return NextResponse.json({ error: 'Only superadmins can send test scorecards' }, { status: 403 });
  const features = await coachFeaturesFor(ctx.session, ctx.isAdmin);
  if (!features.scorecard) return NextResponse.json({ error: 'The weekly scorecard is turned off' }, { status: 403 });
  if (!(await assertCoachOwnsClient(ctx, params.id))) return NextResponse.json({ error: 'Client not found' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const week = periodFromBody(body);
  if (!week) return NextResponse.json({ error: 'Pick a finished week, this week so far, or up to 31 days that have ended' }, { status: 400 });

  const client = (await loadCoachClients(ctx)).find(c => c.id === params.id);
  if (!client) return NextResponse.json({ error: 'Client not found' }, { status: 404 });
  if (client.isRollup) return NextResponse.json({ error: 'Rollups have no weekly scorecard' }, { status: 400 });

  const [{ n }] = await query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM email_log WHERE kind = $1 AND actor_email = $2 AND at > NOW() - INTERVAL '1 hour'`, [KIND, sender]);
  if (n >= PER_HOUR) return NextResponse.json({ error: `That’s ${PER_HOUR} test sends in the last hour. Try again later.` }, { status: 429 });

  const settings = await getEmailSettings();
  const typed = typeof body.to === 'string' ? body.to.trim().toLowerCase() : '';
  let dest: { to: string } | { error: string };
  if (typed) {
    const domain = typed.split('@')[1] || '';
    const blocked = settings.blockedDomains.split(/[\s,]+/).filter(Boolean).some(d => domain === d || domain.endsWith(`.${d}`));
    dest = typed.length > 254 || !EMAIL_RE.test(typed) ? { error: 'Enter one valid email address.' }
      : blocked || /\.(test|local|invalid|example|localhost)$/.test(domain) ? { error: `@${domain} addresses aren’t real inboxes. Use another address.` }
      : { to: typed };
  } else {
    const [user] = await query<{ contact_email: string | null }>(`SELECT contact_email FROM users WHERE LOWER(email) = $1`, [sender]);
    dest = deliveryAddress(sender, user?.contact_email, settings.blockedDomains);
  }
  if ('error' in dest) return NextResponse.json({ error: dest.error }, { status: 400 });
  const custom = !!typed;

  let subject: string, html: string, text: string;
  try {
    const [scorecard, note] = await Promise.all([computeScorecard(client, week), features.scorecard_notes ? getNote(client.id, week.since) : null]);
    const full = scorecardEmailHtml(scorecard, {
      ...scorecardLinks(req.nextUrl.origin),
      note: note?.note, skipped: note?.skipped, doing: note?.doing,
    });
    const banner = `<div style="background:#fef3c7;border-bottom:1px solid #f59e0b;color:#78350f;font:13px/1.4 Arial,Helvetica,sans-serif;padding:10px 16px;text-align:center;">`
      + (custom
        ? `<b>Test send</b> to ${esc(dest.to)} from ${esc(sender)}: ${esc(client.name)}, ${esc(week.label)}. This is not the owner’s weekly email.</div>`
        : `<b>Test send.</b> Only you got this: ${esc(client.name)}, ${esc(week.label)}. The owner was not emailed.</div>`);
    html = full.replace(/(<body[^>]*>)/i, `$1${banner}`);
    subject = `[TEST] ${scorecardSubject(scorecard)}`;
    const h = highlights(scorecard, note?.skipped ?? []);
    text = [
      custom ? `TEST SEND to ${dest.to} from ${sender}. This is not the owner's weekly email.` : `TEST SEND: only you got this. The owner was not emailed.`,
      `${client.name}, ${week.label}`, '',
      ...(note?.note ? [note.note, ''] : []),
      ...(h.good.length ? ['What went well:', ...h.good.map(l => `- ${l}`), ''] : []),
      ...(h.watch.length ? ['What to watch:', ...h.watch.map(l => `- ${l}`), ''] : []),
      ...(note?.doing ? [`What we're doing: ${note.doing}`, ''] : []),
      'Open this email in an app that shows HTML to see the full scorecard.',
    ].join('\n');
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[SCORECARD-TEST-ERR]', JSON.stringify({ clientId: params.id, week: week.since, message: message.slice(0, 200) }));
    return NextResponse.json({ error: 'Could not build this scorecard' }, { status: 500 });
  }

  try {
    await sendMail({ to: dest.to, kind: KIND, subject, text, html, loginEmail: sender, actorEmail: sender });
  } catch (e) {
    if (e instanceof MailError) return NextResponse.json({ error: e.message }, { status: 502 });
    throw e;
  }
  return NextResponse.json({ ok: true, to: dest.to }, NO_STORE);
}
