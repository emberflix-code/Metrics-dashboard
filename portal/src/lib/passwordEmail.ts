// Set/reset-password links by email. Passwords themselves are never emailed:
// the link lets the person choose one. Links work once, expire, and stop
// working as soon as the login's password changes any other way.
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { query } from './db';
import { deliveryAddress, getEmailSettings, MailError, renderEmail, sendMail } from './mailer';

export type LinkKind = 'invite' | 'reset';
const VALID_MINUTES: Record<LinkKind, number> = { invite: 72 * 60, reset: 60 };
const SELF_PER_HOUR = 3;
const STAFF_PER_HOUR = 10;
const SELF_TOTAL_PER_HOUR = 100;
const PW_FP = `encode(sha256(convert_to(u.password_hash, 'UTF8')), 'hex')`;

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** From NEXTAUTH_URL, never the request's Host header (which a caller can forge). */
function appUrl(path: string): string {
  const base = process.env.NEXTAUTH_URL;
  if (!base) throw new MailError('NEXTAUTH_URL is not set, so links can’t be built.');
  return new URL(path, base).toString();
}

export interface MailUser { id: string; email: string; contact_email: string | null; cc_emails?: string[]; disabled_at: string | null }

/** A one-time set/reset-password URL for this login (rate-limited per login). */
export async function makePasswordLink(userId: string, kind: LinkKind, actorEmail?: string): Promise<string> {
  const token = crypto.randomBytes(32).toString('base64url');
  const made = await query(
    `INSERT INTO password_reset_tokens (token_hash, user_id, kind, pw_fp, by_staff, expires_at)
     SELECT $1, u.id, $3, ${PW_FP}, $4, NOW() + make_interval(mins => $5) FROM users u
     WHERE u.id = $2 AND (SELECT count(*) FROM password_reset_tokens t
                          WHERE t.user_id = $2 AND t.by_staff = $4 AND t.created_at > NOW() - interval '1 hour') < $6
     RETURNING token_hash`,
    [sha(token), userId, kind, !!actorEmail, VALID_MINUTES[kind], actorEmail ? STAFF_PER_HOUR : SELF_PER_HOUR]
  );
  if (!made.length) throw new MailError('Too many links for this login in the last hour. Try again later.');
  query(`DELETE FROM password_reset_tokens WHERE created_at < NOW() - interval '30 days'`).catch(() => {});
  // In the #fragment, so the token never reaches server logs or Referer headers.
  return `${appUrl('/reset-password')}#token=${token}`;
}

export const loginPageUrl = () => appUrl('/login');
export const autoLoginUrl = (token: string) => `${appUrl('/auto-login')}?token=${encodeURIComponent(token)}`;

/**
 * Staff sending a login its access: an auto-login link (signs straight in, no
 * password: treat like a password) and/or a set-password link. Returns the
 * message text for copying, or emails it and returns where it went.
 */
export async function credentialsMessage(user: MailUser, o: { autoLogin?: string; setPassword: boolean }, actorEmail: string) {
  if (user.disabled_at) throw new MailError('This login is disabled.');
  const setUrl = o.setPassword ? await makePasswordLink(user.id, 'invite', actorEmail) : null;
  const buttons = [
    ...(o.autoLogin ? [{ label: 'Open the portal (no password needed)', url: autoLoginUrl(o.autoLogin) }] : []),
    ...(setUrl ? [{ label: 'Set your password', url: setUrl }] : []),
  ];
  const footer = [
    ...(o.autoLogin ? ['The “Open the portal” link signs you in without a password. Keep it private, like a password.'] : []),
    ...(setUrl ? ['The set-password link works once and expires in 3 days.'] : []),
    `You can always sign in at ${loginPageUrl()}`,
  ];
  const lines = ['A login has been set up for you on the GMN Ads Portal.', `Your login email is: ${user.email}`];
  const text = ['Your GMN Ads Portal login', `Login email: ${user.email}`,
    ...(o.autoLogin ? [`One-click sign-in (keep private, works like a password): ${autoLoginUrl(o.autoLogin)}`] : []),
    ...(setUrl ? [`Set your password (works once, expires in 3 days): ${setUrl}`] : []),
    `Sign in any time: ${loginPageUrl()}`].join('\n');
  return { text, mail: renderEmail({ heading: 'Your GMN Ads Portal login', lines, buttons, footer }) };
}

/** Emails credentialsMessage to the login's inbox; returns the address it went to. */
export async function sendCredentials(user: MailUser, o: { autoLogin?: string; setPassword: boolean }, actorEmail: string): Promise<string> {
  const settings = await getEmailSettings();
  if (!settings.enabled || !settings.hasPassword) throw new MailError('Email isn’t set up yet. Add it in Settings → Email.');
  const dest = deliveryAddress(user.email, user.contact_email, settings.blockedDomains);
  if ('error' in dest) throw new MailError(dest.error);
  const { mail } = await credentialsMessage(user, o, actorEmail);
  await sendMail({ to: dest.to, kind: 'credentials', subject: 'Your GMN Ads Portal login', ...mail, loginEmail: user.email, actorEmail });
  return dest.to;
}

/** Emails a link to choose a password. actorEmail is set when staff send it. */
export async function sendPasswordLink(user: MailUser, kind: LinkKind, actorEmail?: string): Promise<string> {
  if (user.disabled_at) throw new MailError('This login is disabled.');
  const settings = await getEmailSettings();
  if (!settings.enabled || !settings.hasPassword) throw new MailError('Email isn’t set up yet. Add it in Settings → Email.');
  const dest = deliveryAddress(user.email, user.contact_email, settings.blockedDomains);
  if ('error' in dest) throw new MailError(dest.error);

  const token = crypto.randomBytes(32).toString('base64url');
  const made = await query(
    `INSERT INTO password_reset_tokens (token_hash, user_id, kind, pw_fp, by_staff, expires_at)
     SELECT $1, u.id, $3, ${PW_FP}, $4, NOW() + make_interval(mins => $5) FROM users u
     WHERE u.id = $2 AND (SELECT count(*) FROM password_reset_tokens t
                          WHERE t.user_id = $2 AND t.by_staff = $4 AND t.created_at > NOW() - interval '1 hour') < $6
     RETURNING token_hash`,
    [sha(token), user.id, kind, !!actorEmail, VALID_MINUTES[kind], actorEmail ? STAFF_PER_HOUR : SELF_PER_HOUR]
  );
  if (!made.length) throw new MailError('Too many emails to this login in the last hour. Try again later.');
  query(`DELETE FROM password_reset_tokens WHERE created_at < NOW() - interval '30 days'`).catch(() => {});

  // In the #fragment, so the token never reaches server logs or Referer headers.
  const button = { label: kind === 'invite' ? 'Set your password' : 'Choose a new password', url: `${appUrl('/reset-password')}#token=${token}` };
  const login = `Your login email is: ${user.email}`;
  const mail = kind === 'invite'
    ? renderEmail({
        heading: 'Your GMN Ads Portal login', button,
        lines: ['A login has been set up for you on the GMN Ads Portal.', login, 'Use the button below to choose your password.'],
        footer: ['This link works once and expires in 3 days.', `After that, sign in at ${appUrl('/login')}`],
      })
    : renderEmail({
        heading: 'Reset your password', button,
        lines: ['We received a request to reset the password for your GMN Ads Portal login.', login],
        footer: ['This link works once and expires in 1 hour.', 'If you didn’t ask for this, you can ignore this email. Your password hasn’t changed.'],
      });
  await sendMail({ to: dest.to, kind, subject: kind === 'invite' ? 'Your GMN Ads Portal login' : 'Reset your GMN Ads Portal password', ...mail, loginEmail: user.email, actorEmail });
  // Only for mail staff sent: anyone can trigger a self-service reset.
  if (actorEmail) await sendCopies(user, kind, dest.to, actorEmail);
  return dest.to;
}

/** CC'd people hear what was sent, without the link: it works once and is the client's to use. */
async function sendCopies(user: MailUser, kind: LinkKind, sentTo: string, actorEmail: string): Promise<void> {
  const cc = await ccFor(user, sentTo);
  if (!cc.length) return;
  const what = kind === 'invite' ? 'login details' : 'a password reset link';
  const mail = renderEmail({
    heading: kind === 'invite' ? 'GMN Ads Portal login details sent' : 'GMN Ads Portal password reset sent',
    lines: [`We’ve emailed ${what} to ${sentTo}.`, `Login email: ${user.email}`],
    footer: ['You’re getting this copy because you’re CC’d on this account. The link itself only goes to the main contact.', `Sign in at ${appUrl('/login')}`],
  });
  await sendMail({ to: cc[0], cc: cc.slice(1), kind: `${kind}_copy`, subject: `Copy: ${what} sent for ${user.email}`, ...mail, loginEmail: user.email, actorEmail })
    .catch(e => console.warn('[MAIL] copy not sent', (e as Error).message)); // already logged; the client's email did go out
}

/** The login's CC list, minus the main recipient and any domain blocked since it was saved. */
async function ccFor(user: MailUser, to: string): Promise<string[]> {
  const { blockedDomains } = await getEmailSettings();
  return (user.cc_emails ?? []).filter(e => e !== to && 'to' in deliveryAddress(e, null, blockedDomains));
}

/** Why an invite to this (not yet created) login couldn't be sent, or null when it can. */
export async function inviteProblem(loginEmail: string, contactEmail: string): Promise<string | null> {
  const s = await getEmailSettings();
  if (!s.enabled || !s.hasPassword) return 'Email isn’t set up yet. Add it in Settings → Email, or type a password instead.';
  const dest = deliveryAddress(loginEmail, contactEmail, s.blockedDomains);
  return 'error' in dest ? dest.error : null;
}

/** Sends the invite for a login that was just created; a failure is reported, not thrown. */
export async function inviteNewLogin(user: { id: string; email: string; contactEmail: string }, actorEmail: string): Promise<{ emailed_to?: string; email_error?: string }> {
  try {
    return { emailed_to: await sendPasswordLink({ id: user.id, email: user.email, contact_email: user.contactEmail || null, disabled_at: null }, 'invite', actorEmail) };
  } catch (e) {
    if (!(e instanceof MailError)) console.error('[MAIL] invite failed', e);
    return { email_error: e instanceof MailError ? e.message : 'Unexpected error.' };
  }
}

/** Placeholder for a login whose owner sets the password from the emailed link. */
export const randomPassword = () => crypto.randomBytes(32).toString('base64url');

/**
 * "Forgot password" from the public login page. Matches the login email or the
 * contact email (one person may own several club logins, each gets its own
 * link). The caller must answer the same way whatever happens here.
 */
export async function requestPasswordReset(email: string): Promise<void> {
  const users = await query<MailUser>(
    `SELECT id, email, contact_email, disabled_at FROM users
     WHERE (lower(email) = $1 OR lower(contact_email) = $1) AND disabled_at IS NULL ORDER BY email LIMIT 10`, [email]);
  if (!users.length) return;
  const [{ n }] = await query<{ n: string }>(`SELECT count(*) AS n FROM password_reset_tokens WHERE NOT by_staff AND created_at > NOW() - interval '1 hour'`);
  if (Number(n) >= SELF_TOTAL_PER_HOUR) { console.warn('[SECURITY] password reset volume limit reached'); return; }
  for (const u of users) {
    await sendPasswordLink(u, 'reset').catch(e => console.warn('[MAIL] reset not sent', JSON.stringify({ login: u.email, reason: (e as Error).message })));
  }
}

const VALID = `t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > NOW() AND u.disabled_at IS NULL AND t.pw_fp = ${PW_FP}`;

/** The login a link belongs to, or null when it's used, expired or replaced. */
export async function checkLink(token: string): Promise<{ email: string; kind: LinkKind } | null> {
  const [row] = await query<{ email: string; kind: LinkKind }>(
    `SELECT u.email, t.kind FROM password_reset_tokens t JOIN users u ON u.id = t.user_id WHERE ${VALID}`, [sha(token)]);
  return row ?? null;
}

/** Uses up the link and sets the password in one statement. False when the link isn't valid. */
export async function consumeLink(token: string, password: string): Promise<boolean> {
  if (!await checkLink(token)) return false; // before paying for bcrypt
  const hash = await bcrypt.hash(password, 12);
  const [user] = await query<MailUser>(
    `WITH used AS (
       UPDATE password_reset_tokens t SET used_at = NOW() FROM users u
       WHERE u.id = t.user_id AND ${VALID} RETURNING t.user_id, t.pw_fp)
     UPDATE users u SET password_hash = $2 FROM used
     WHERE u.id = used.user_id AND used.pw_fp = ${PW_FP}
     RETURNING u.id, u.email, u.contact_email, u.cc_emails, u.disabled_at`, [sha(token), hash]);
  if (!user) return false;
  // Someone locked out by wrong guesses can sign in right away.
  await query(`DELETE FROM login_attempts WHERE email = $1 AND NOT success AND at > NOW() - interval '1 hour'`, [user.email.toLowerCase()]).catch(() => {});
  notifyChanged(user).catch(e => console.warn('[MAIL] change notice not sent', (e as Error).message));
  return true;
}

async function notifyChanged(user: MailUser): Promise<void> {
  const dest = deliveryAddress(user.email, user.contact_email, (await getEmailSettings()).blockedDomains);
  if ('error' in dest) return;
  const mail = renderEmail({
    heading: 'Your password was changed',
    lines: ['The password for your GMN Ads Portal login was just changed.', `Login email: ${user.email}`],
    footer: ['If this wasn’t you, reply to this email or contact your GMN coach right away.'],
  });
  await sendMail({ to: dest.to, cc: await ccFor(user, dest.to), kind: 'password_changed', subject: 'Your GMN Ads Portal password was changed', ...mail, loginEmail: user.email });
}
