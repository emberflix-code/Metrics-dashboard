// "An issue was raised on your work" email to the marketer who made the changes.
// The issue is already saved when this runs, so nothing here may throw. Server only.
import { query } from './db';
import { deliveryAddress, getEmailSettings, MailError, renderEmail, sendMail } from './mailer';
import type { QaBundle, QaTarget } from './marketingQa';
import { WHOLE_CLIENT } from './marketingTargets';
import { dayLabel, getQaReminder } from './qaReminder';

export async function emailIssue(raiser: { email: string }, b: QaBundle, t: QaTarget, note: string): Promise<{ sentTo: string } | { notSent: string }> {
  try {
    const id = /^user:(.+)$/.exec(t.authorKey)?.[1];
    if (!id) return { notSent: `${b.authorLabel} isn’t linked to a portal login, so there’s no address to email.` };
    const [u] = await query<{ email: string; contact_email: string | null }>(`SELECT email, contact_email FROM users WHERE id = $1 AND disabled_at IS NULL`, [id]);
    if (!u) return { notSent: `${b.authorLabel}’s login is turned off.` };
    const [settings, mail] = await Promise.all([getQaReminder(), getEmailSettings()]);
    const dest = deliveryAddress(u.email, u.contact_email, mail.blockedDomains);
    if ('error' in dest) return { notSent: `${u.email} isn’t a real inbox. Add a contact email for them.` };
    const base = process.env.NEXTAUTH_URL;
    if (!base) return { notSent: 'NEXTAUTH_URL is not set, so links can’t be built.' };
    const campaign = t.campaignId === WHOLE_CLIENT ? null : b.campaigns.find(c => c.id === t.campaignId)?.name;
    const body = renderEmail({
      heading: `Issue raised on your work: ${b.clientName}`,
      lines: [
        `${raiser.email} checked your changes from ${dayLabel(t.day)} (Eastern time) and raised an issue.`,
        campaign ? `Campaign: ${campaign}` : 'On: all of your changes there that day',
        `Issue: ${note}`,
        'Please fix it in Meta, then click Mark fixed in the portal.',
      ],
      button: { label: 'Open the issue', url: new URL(`/admin/marketing-logs?tab=qa&preset=custom&since=${t.day}&until=${t.day}&view=issues`, base).toString() },
      footer: ['Sent because someone raised a QA issue in Marketing logs.'],
    });
    await sendMail({ to: dest.to, cc: settings.issueCc ? settings.cc.filter(e => e !== dest.to) : [], kind: 'qa_issue', subject: `QA issue: ${b.clientName} (${dayLabel(t.day)})`, ...body, loginEmail: u.email, actorEmail: raiser.email });
    return { sentTo: dest.to };
  } catch (e) {
    console.error('[QA-ISSUE-EMAIL]', e instanceof Error ? e.message : String(e));
    return { notSent: e instanceof MailError ? e.message : 'The mail server didn’t accept it.' };
  }
}
