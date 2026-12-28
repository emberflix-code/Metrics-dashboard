// QA reminder: one email a day to the checkers when changes in Marketing logs →
// QA checks are still unchecked, with fixed people on CC. Superadmins set it up
// on the QA tab. Off until turned on. Server only.
import { query } from './db';
import { refreshAllActivity } from './metaActivity';
import { listQa, listQaPeople, viewerKeys, type QaBundle } from './marketingQa';
import { needsCheck, OMEGA, UNMATCHED } from './marketingTargets';
import { deliveryAddress, EMAIL_RE, getEmailSettings, MailError, renderEmail, sendMail } from './mailer';

/** A restart may delay a send, but never by more than this: a "4 PM" reminder shouldn't arrive at midnight. */
const LATE_MINUTES = 120;
const TICK_MS = 60_000;
const MAX_LINES = 25;
const MAX_CC = 10;
const NOBODY = '00000000-0000-0000-0000-000000000000';
export const DEFAULT_CC = ['marketing@gym-members-now.com', 'hannah@gym-members-now.com'];

interface Row {
  enabled: boolean; send_time: string; weekdays_only: boolean; cc_emails: string[];
  include_omega: boolean; include_unmatched: boolean;
  last_run_et_date: string | null; last_run_at: Date | null; last_result: string; updated_by: string;
}
export interface QaReminderSettings {
  enabled: boolean; sendTime: string; weekdaysOnly: boolean; cc: string[];
  /** Groups kept apart in QA (QaBundle.section) that the email also covers. */
  includeOmega: boolean; includeUnmatched: boolean;
  lastRunAt: string | null; lastResult: string; updatedBy: string;
}

export async function getQaReminder(): Promise<QaReminderSettings> {
  const [r] = await query<Row>(`SELECT * FROM qa_reminder_settings WHERE id = 1`);
  return {
    enabled: r?.enabled ?? false, sendTime: r?.send_time ?? '16:00', weekdaysOnly: r?.weekdays_only ?? true, cc: r?.cc_emails ?? DEFAULT_CC,
    includeOmega: r?.include_omega ?? true, includeUnmatched: r?.include_unmatched ?? false,
    lastRunAt: r?.last_run_at ? new Date(r.last_run_at).toISOString() : null, lastResult: r?.last_result ?? '', updatedBy: r?.updated_by ?? '',
  };
}

export async function saveQaReminder(input: Record<string, unknown>, actorEmail: string): Promise<void> {
  const sendTime = String(input.sendTime ?? '');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(sendTime)) throw new MailError('Pick a time.');
  const cc = Array.from(new Set((Array.isArray(input.cc) ? input.cc : []).map(e => String(e).trim().toLowerCase()).filter(Boolean)));
  if (cc.length > MAX_CC) throw new MailError(`At most ${MAX_CC} CC addresses.`);
  const known = new Set((await listQaPeople()).map(p => p.id));
  const ids = (k: string) => Array.from(new Set((Array.isArray(input[k]) ? input[k] as unknown[] : []).map(String)));
  const checkers = ids('checkerIds'), exempt = ids('exemptIds');
  if ([...checkers, ...exempt].some(i => !known.has(i))) throw new MailError('That login isn’t available any more. Reload the page.');
  if (!checkers.length) throw new MailError('Pick at least one person who checks.');
  const { blockedDomains } = await getEmailSettings();
  for (const e of cc) {
    if (!EMAIL_RE.test(e)) throw new MailError(`“${e.slice(0, 80)}” isn’t a valid email address.`);
    const d = deliveryAddress(e, null, blockedDomains);
    if ('error' in d) throw new MailError(`${e} isn’t a real inbox. Use their work email.`);
  }
  await query(
    `INSERT INTO qa_reminder_settings (id, enabled, send_time, weekdays_only, cc_emails, updated_by, checker_ids, exempt_ids, include_omega, include_unmatched) VALUES (1, $1, $2, $3, $4, $5, $6::uuid[], $7::uuid[], $8, $9)
     ON CONFLICT (id) DO UPDATE SET enabled = $1, send_time = $2, weekdays_only = $3, cc_emails = $4, updated_by = $5, checker_ids = $6::uuid[], exempt_ids = $7::uuid[], include_omega = $8, include_unmatched = $9, updated_at = now()`,
    [input.enabled === true, sendTime, input.weekdaysOnly !== false, cc, actorEmail, checkers, exempt, input.includeOmega === true, input.includeUnmatched === true]);
}

/** Wall clock in New York (EST/EDT handled by Intl). */
export function etNow(at = new Date()): { date: string; minutes: number; weekend: boolean } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short',
  }).formatToParts(at).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute), weekend: p.weekday === 'Sat' || p.weekday === 'Sun' };
}

/** Is the daily send due at this moment? */
export function isDue(s: { enabled: boolean; sendTime: string; weekdaysOnly: boolean; lastRunEtDate: string | null }, now: ReturnType<typeof etNow>): boolean {
  if (!s.enabled || (s.weekdaysOnly && now.weekend) || s.lastRunEtDate === now.date) return false;
  const [h, m] = s.sendTime.split(':').map(Number);
  const late = now.minutes - (h * 60 + m);
  return late >= 0 && late <= LATE_MINUTES;
}

const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

/** No client name to go by, so say which campaigns still need a look. */
function campaignNames(b: QaBundle): string {
  const names = b.campaigns.filter(needsCheck).map(c => c.name);
  return names.slice(0, 3).join('; ') + (names.length > 3 ? `; +${names.length - 3} more` : '');
}

export interface QaReminderPreview { pending: number; /** Unchecked today but left out of the email by the settings. */ leftOut: { omega: number; unmatched: number }; to: string[]; cc: string[]; skipped: string[]; subject: string; text: string; html: string }

/**
 * What would go out now. Pending = one ET day's changes (today's) still unchecked,
 * or changed since the check, among what's already synced from Meta. To = checkers with
 * something they may check (nobody can check their own work).
 */
export async function buildQaReminder(day = etNow().date): Promise<QaReminderPreview> {
  const [settings, mail] = await Promise.all([getQaReminder(), getEmailSettings()]);
  const { bundles } = await listQa({ id: NOBODY }, { since: day, until: day });
  const wanted = (b: QaBundle) => (b.section === OMEGA ? settings.includeOmega : b.section === UNMATCHED ? settings.includeUnmatched : true);
  const unchecked = bundles.filter(b => b.toCheck);
  const left = (s: string) => unchecked.filter(b => b.section === s && !wanted(b)).length;
  const pending = unchecked.filter(wanted)
    .sort((a, b) => a.clientName.localeCompare(b.clientName) || a.authorLabel.localeCompare(b.authorLabel));

  const users = (await listQaPeople()).filter(p => p.checker);
  const to: string[] = [], skipped: string[] = [];
  for (const u of users) {
    const dest = deliveryAddress(u.email, u.contactEmail, mail.blockedDomains);
    if ('error' in dest) { skipped.push(u.email); continue; }
    if (settings.cc.includes(dest.to) || to.includes(dest.to)) continue;
    const own = await viewerKeys(u.id);
    if (pending.some(b => !own.has(b.authorKey))) to.push(dest.to);
  }

  const n = pending.length, items = `${n} item${n === 1 ? '' : 's'}`;
  const line = (b: QaBundle) => `• ${b.clientName}: ${b.status === 'recheck' ? `${b.newSince} new since the last check` : b.campaigns.some(c => !needsCheck(c)) ? `${b.campaigns.filter(needsCheck).length} of ${b.campaigns.length} campaigns not checked, changed` : `${b.rows.length} change${b.rows.length === 1 ? '' : 's'}`} by ${b.authorLabel}`;
  // Each group has its own limit, so a long client list never pushes Omega out of the email.
  const list = (section: string) => {
    const l = pending.filter(b => b.section === section);
    return [...l.slice(0, MAX_LINES).map(b => line(b) + (b.noClient ? ` (${campaignNames(b)})` : '')), ...(l.length > MAX_LINES ? [`…and ${l.length - MAX_LINES} more in the portal.`] : [])];
  };
  const base = process.env.NEXTAUTH_URL;
  if (!base) throw new MailError('NEXTAUTH_URL is not set, so links can’t be built.');
  const subject = `Reminder: ${items} from today still waiting for a QA check (${dayLabel(day)})`;
  const body = renderEmail({
    heading: `${items} from today still waiting for a QA check`,
    lines: [
      'These Meta changes from today haven’t been checked yet. Please look over the ones you didn’t make yourself, then mark each one checked or raise an issue.',
      ...list(''), ...[OMEGA, UNMATCHED].flatMap(s => { const l = list(s); return l.length ? [`${s}:`, ...l] : []; }),
    ],
    button: { label: 'Open QA checks', url: new URL(`/admin/marketing-logs?tab=qa&preset=custom&since=${day}&until=${day}`, base).toString() },
    footer: [`Covers changes made on ${dayLabel(day)}, Eastern time, up to when this was sent.`],
  });
  return { pending: n, leftOut: { omega: left(OMEGA), unmatched: left(UNMATCHED) }, to, cc: settings.cc, skipped, subject, ...body };
}

/** Reads today's latest changes from Meta (the nightly sync hasn't got them), then sends if anything is pending. Returns a one-line result; throws MailError if sending fails. */
export async function sendQaReminder(actorEmail: string): Promise<{ sent: boolean; result: string }> {
  const day = etNow().date; // fixed first: the refresh can take two minutes
  const fresh = await refreshAllActivity().catch(err => { console.error('[QA-REMINDER] refresh failed', err instanceof Error ? err.message : String(err)); return null; });
  const gap = !fresh ? ' Couldn’t read the latest changes from Meta first, so some may be missing.'
    : !fresh.skipped && fresh.unread ? ` Couldn’t fully read ${fresh.unread} of ${fresh.accounts} ad accounts first, so some changes may be missing.` : '';
  const p = await buildQaReminder(day);
  if (!p.pending) return { sent: false, result: `Nothing sent: no unchecked changes today${p.leftOut.omega + p.leftOut.unmatched ? ' in what the email covers' : ''}.${gap}` };
  if (!p.to.length) throw new MailError(`${p.pending} unchecked, but none of the checkers can receive the reminder.`);
  await sendMail({ to: p.to.join(', '), cc: p.cc, kind: 'qa_reminder', subject: p.subject, text: p.text, html: p.html, actorEmail });
  return { sent: true, result: `Sent to ${p.to.join(', ')} (${p.pending} unchecked).${gap}` };
}

const setResult = (result: string) => query(`UPDATE qa_reminder_settings SET last_run_at = now(), last_result = $1 WHERE id = 1`, [result.slice(0, 500)]);

/** "Check and send now": sends whatever the schedule says, and leaves today's scheduled send in place. */
export async function sendQaReminderNow(actorEmail: string): Promise<{ sent: boolean; result: string }> {
  const r = await sendQaReminder(actorEmail);
  await setResult(r.result);
  return r;
}

export async function qaReminderTick(at = new Date()): Promise<void> {
  const [r] = await query<Row>(`SELECT * FROM qa_reminder_settings WHERE id = 1`);
  const now = etNow(at);
  if (!r || !isDue({ enabled: r.enabled, sendTime: r.send_time, weekdaysOnly: r.weekdays_only, lastRunEtDate: r.last_run_et_date }, now)) return;
  // Claim the day first, so two processes (a deploy's overlap) can't both send.
  const won = await query(`UPDATE qa_reminder_settings SET last_run_et_date = $1 WHERE id = 1 AND enabled AND last_run_et_date IS DISTINCT FROM $1 RETURNING id`, [now.date]);
  if (!won.length) return;
  let result: string;
  try { result = (await sendQaReminder('schedule')).result; }
  catch (err) {
    console.error('[QA-REMINDER]', err instanceof Error ? err.message : String(err));
    result = `Failed: ${err instanceof MailError ? err.message : 'something went wrong. Use “Check and send now” to try again.'}`;
  }
  await setResult(result);
  console.log('[QA-REMINDER]', JSON.stringify({ date: now.date, result }));
}

let started = false;
export function startQaReminderScheduler(): void {
  if (started) return;
  started = true;
  let busy = false;
  setInterval(() => {
    if (busy) return;
    busy = true;
    qaReminderTick().catch(err => console.error('[QA-REMINDER] tick failed', err instanceof Error ? err.message : String(err))).finally(() => { busy = false; });
  }, TICK_MS);
}
