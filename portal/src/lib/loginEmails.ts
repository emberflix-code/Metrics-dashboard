// Who gets email about a login: its contact email plus people to CC.
import { query } from './db';
import { deliveryAddress, EMAIL_RE, getEmailSettings, MailError } from './mailer';

const MAX_CC = 10;

export interface LoginEmails { contactEmail: string; cc: string[] }

/** Saves both and returns what was stored. Throws MailError with a message for the form. */
export async function saveLoginEmails(user: { id: string; email: string; contact_email: string | null }, input: { contactEmail: unknown; cc: unknown }): Promise<LoginEmails> {
  const contactEmail = String(input.contactEmail ?? '').trim().toLowerCase();
  const { blockedDomains } = await getEmailSettings();
  const check = (e: string) => {
    if (!EMAIL_RE.test(e) || e.length > 254) throw new MailError(`“${e.slice(0, 80)}” isn’t a valid email.`);
    const d = deliveryAddress(e, null, blockedDomains);
    if ('error' in d) throw new MailError(`${e} isn’t a real inbox. Use an address the person actually reads.`);
  };
  if (contactEmail) check(contactEmail);
  const main = contactEmail || user.email.toLowerCase();
  const list = Array.isArray(input.cc) ? input.cc : String(input.cc ?? '').split(/[\s,;]+/);
  const cc = Array.from(new Set(list.map(x => String(x).trim().toLowerCase()).filter(Boolean))).filter(e => e !== main);
  cc.forEach(check);
  if (cc.length > MAX_CC) throw new MailError(`You can CC up to ${MAX_CC} people.`);

  await query(`UPDATE users SET contact_email = $1, cc_emails = $2 WHERE id = $3`, [contactEmail || null, cc, user.id]);
  // Links already emailed went to the old address.
  if (contactEmail !== (user.contact_email || '')) {
    await query(`UPDATE password_reset_tokens SET expires_at = NOW() WHERE user_id = $1 AND used_at IS NULL AND expires_at > NOW()`, [user.id]);
  }
  return { contactEmail, cc };
}
