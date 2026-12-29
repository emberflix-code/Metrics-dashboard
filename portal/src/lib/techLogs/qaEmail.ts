// Tech logs emails to the tech team: a weekday reminder of serious problems
// left too long, and last week's review on Mondays. Both off until turned on.
import { query } from '@/lib/db';
import { deliveryAddress, getEmailSettings, MailError, renderEmail, sendMail } from '@/lib/mailer';
import { etNow } from '@/lib/qaReminder';
import { loadOwners, loadQa, loadSettings, loadWeek } from './qa';

const FROM_MINUTES = 9 * 60, UNTIL_MINUTES = 12 * 60; // 9 AM ET; after a restart, never later than noon
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

async function send(kind: string, subject: string, lines: string[], tab: string): Promise<string> {
  const [settings, owners, mail] = await Promise.all([loadSettings(), loadOwners(), getEmailSettings()]);
  const o = owners.find(x => x.id === settings.ownerId);
  if (!o) throw new MailError('Nobody on the tech team is picked to get the emails.');
  const dest = deliveryAddress(o.email, o.contact, mail.blockedDomains);
  if ('error' in dest) throw new MailError(`${o.email} isn’t a real inbox. Add a contact email for them.`);
  const base = process.env.NEXTAUTH_URL;
  if (!base) throw new MailError('NEXTAUTH_URL is not set, so links can’t be built.');
  await sendMail({ to: dest.to, cc: settings.cc.filter(e => e !== dest.to), kind, subject, ...renderEmail({ heading: subject, lines, button: { label: 'Open Tech logs', url: new URL(`/admin/tech-logs?tab=${tab}`, base).toString() }, footer: ['Turn this off in Tech logs → Problems → Settings.'] }), actorEmail: 'schedule' });
  return `Sent to ${dest.to}.`;
}

export async function buildReminder(now = Date.now()): Promise<{ n: number; subject: string; lines: string[] }> {
  const { alerts, settings } = await loadQa();
  const late = alerts.filter(a => !a.closedAt && a.status === 'open' && a.severity === 'high' && now - Date.parse(a.openedAt) > settings.remindDays * 86_400_000).sort((a, b) => a.openedAt.localeCompare(b.openedAt));
  return { n: late.length, subject: `${plural(late.length, 'GHL problem')} open for more than ${plural(settings.remindDays, 'day')}`, lines: [...late.slice(0, 25).map(a => `• ${a.club}: ${a.title} (${plural(Math.floor((now - Date.parse(a.openedAt)) / 86_400_000), 'day')})`), ...(late.length > 25 ? [`…and ${late.length - 25} more in the portal.`] : [])] };
}
export async function buildWeekly(day: string): Promise<{ subject: string; lines: string[] }> {
  const r = await loadWeek(day), n = r.now;
  return { subject: `GHL review for the week of ${new Date(`${r.week}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}: ${n.passing} of ${n.clubs} clubs pass`, lines: [
    `${n.opened} new, ${n.closed} fixed, ${n.accepted} marked not a problem. ${n.open} still open, ${n.overdue} of them serious and overdue.`,
    ...(r.top.length ? ['Most common problems:', ...r.top.slice(0, 5).map(t => `• ${t.title} (${plural(t.clubs, 'club')})`)] : []),
    ...(r.attention.length ? ['Clubs that need attention:', ...r.attention.slice(0, 10).map(c => `• ${c.club}: ${c.high} serious, ${c.medium} smaller`)] : []),
  ] };
}

export async function qaEmailTick(at = new Date()): Promise<void> {
  const now = etNow(at), s = await loadSettings();
  if (now.weekend || now.minutes < FROM_MINUTES || now.minutes > UNTIL_MINUTES) return;
  // Claim the day first, so two processes (a deploy's overlap) can't both send.
  const claim = async (col: 'last_remind_et' | 'last_week_et') => (await query(`UPDATE ghl_config_qa SET ${col} = $1 WHERE id = 1 AND ${col} IS DISTINCT FROM $1 RETURNING id`, [now.date])).length > 0;
  const results: string[] = [];
  const run = async (what: string, go: () => Promise<string>) => {
    let result: string;
    try { result = await go(); } catch (err) { console.error('[TECH-LOGS] email', err instanceof Error ? err.message : err); result = `Failed: ${err instanceof MailError ? err.message : 'something went wrong.'}`; }
    // Both can run on a Monday: keep both results.
    results.push(`${what}, ${now.date}: ${result}`);
    await query(`UPDATE ghl_config_qa SET last_result = $1 WHERE id = 1`, [results.join(' ').slice(0, 500)]);
  };
  if (s.weekly && s.lastWeekEt !== now.date && new Date(`${now.date}T12:00:00Z`).getUTCDay() === 1 && await claim('last_week_et')) {
    await run('Weekly review', async () => { const w = await buildWeekly(new Date(Date.parse(`${now.date}T12:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10)); return send('tech_weekly', w.subject, w.lines, 'week'); });
  }
  if (s.remind && s.lastRemindEt !== now.date && await claim('last_remind_et')) {
    await run('Reminder', async () => { const r = await buildReminder(); return r.n ? send('tech_reminder', r.subject, r.lines, 'problems') : 'Nothing overdue, so nothing was sent.'; });
  }
}
