// Outgoing email over SMTP (Gmail app password or any SMTP login), configured
// in Admin → Settings → Email. Server only.
import nodemailer from 'nodemailer';
import { query } from './db';
import { decrypt, encrypt } from './crypto';

// Plain ASCII addresses only: comments, quotes and look-alike letters are how
// a parsed address can end up on a different domain than the one checked.
export const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_{|}~-]+@([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z][a-z0-9-]*$/i;
const ALLOWED_PORTS = [465, 587, 2525];
const DEV = process.env.NODE_ENV !== 'production';

interface SettingsRow {
  enabled: boolean; host: string; port: number; username: string; password_enc: string;
  from_name: string; from_email: string; reply_to: string; blocked_domains: string;
  updated_by: string; updated_at: Date | string;
}

/** What the settings page may see: everything except the password. */
export interface EmailSettingsView {
  enabled: boolean; host: string; port: number; username: string; hasPassword: boolean;
  fromName: string; fromEmail: string; replyTo: string; blockedDomains: string;
  updatedBy: string; updatedAt: string | null;
}

/** An error whose message is safe and useful to show to staff. */
export class MailError extends Error {}

async function loadRow(): Promise<SettingsRow | null> {
  const [row] = await query<SettingsRow>(`SELECT * FROM email_settings WHERE id = 1`);
  return row ?? null;
}

export async function getEmailSettings(): Promise<EmailSettingsView> {
  const r = await loadRow();
  return {
    enabled: r?.enabled ?? false, host: r?.host ?? 'smtp.gmail.com', port: r?.port ?? 465, username: r?.username ?? '',
    hasPassword: !!r?.password_enc, fromName: r?.from_name ?? 'GMN Ads Portal', fromEmail: r?.from_email ?? '',
    replyTo: r?.reply_to ?? '', blockedDomains: r?.blocked_domains ?? 'gmn.com',
    updatedBy: r?.updated_by ?? '', updatedAt: r ? new Date(r.updated_at).toISOString() : null,
  };
}

/** Public mail hosts only, so this form can't be used to probe the internal network. */
function hostAllowed(host: string): boolean {
  if (DEV && (host === 'localhost' || host === '127.0.0.1')) return true;
  return /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(host) && !/\.(internal|local|localhost)$/.test(host);
}

export async function saveEmailSettings(input: Record<string, unknown>, actorEmail: string): Promise<void> {
  const str = (k: string) => String(input[k] ?? '').trim();
  const host = str('host').toLowerCase();
  const port = Number(input.port);
  const username = str('username');
  const fromEmail = str('fromEmail') || username;
  const replyTo = str('replyTo');
  const fromName = str('fromName').replace(/[\r\n<>"]/g, '').slice(0, 80);
  // Google shows app passwords in groups of four; the spaces aren't part of it.
  let password = String(input.password ?? '').trim();
  if (/^([a-z]{4}\s){3}[a-z]{4}$/i.test(password)) password = password.replace(/\s/g, '');
  const blocked = Array.from(new Set(str('blockedDomains').toLowerCase().split(/[\s,;]+/).map(d => d.replace(/^@/, '')).filter(Boolean)));

  if (!hostAllowed(host)) throw new MailError('Enter a valid mail server, like smtp.gmail.com.');
  if (!ALLOWED_PORTS.includes(port) && !(DEV && port > 0)) throw new MailError('Port must be 465, 587 or 2525.');
  if (!username) throw new MailError('Enter the email address you sign in with.');
  if (!EMAIL_RE.test(fromEmail)) throw new MailError('Enter a valid “From” email.');
  if (replyTo && !EMAIL_RE.test(replyTo)) throw new MailError('Enter a valid “Reply-to” email.');

  const cur = await loadRow();
  let passwordEnc = cur?.password_enc ?? '';
  if (password) passwordEnc = encrypt(password);
  // The saved password must never be sent to a different server or login.
  else if (!passwordEnc || cur?.host !== host || cur?.port !== port || cur?.username !== username) {
    throw new MailError(passwordEnc ? 'Enter the app password again when changing the server, port or sign-in email.' : 'Enter the app password.');
  }
  await query(
    `INSERT INTO email_settings (id, enabled, host, port, username, password_enc, from_name, from_email, reply_to, blocked_domains, updated_by, updated_at)
     VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
     ON CONFLICT (id) DO UPDATE SET enabled = $1, host = $2, port = $3, username = $4, password_enc = $5, from_name = $6,
       from_email = $7, reply_to = $8, blocked_domains = $9, updated_by = $10, updated_at = NOW()`,
    [input.enabled !== false, host, port, username, passwordEnc, fromName, fromEmail, replyTo, blocked.join(', '), actorEmail]
  );
}

/**
 * Where mail for a login goes: its contact email, else the login email itself.
 * Made-up logins (e.g. afclub@gmn.com) are not real inboxes: a password link
 * sent there would reach whoever owns that domain, so those are refused.
 */
export function deliveryAddress(loginEmail: string, contactEmail: string | null | undefined, blockedDomains: string): { to: string } | { error: string } {
  const to = (contactEmail || loginEmail || '').trim().toLowerCase();
  if (!EMAIL_RE.test(to)) return { error: 'This login has no valid email address. Add a contact email first.' };
  const domain = to.split('@')[1];
  const blocked = blockedDomains.split(/[\s,]+/).filter(Boolean).some(d => domain === d || domain.endsWith(`.${d}`));
  if (blocked || /\.(test|local|invalid|example|localhost)$/.test(domain)) {
    return { error: `${to} isn’t a real inbox (@${domain} addresses are only used as logins). Add a contact email first.` };
  }
  return { to };
}

function explain(err: unknown, host: string): string {
  const e = err as { code?: string; responseCode?: number; message?: string };
  if (e.code === 'EAUTH' || e.responseCode === 535) {
    return /gmail|google/.test(host)
      ? 'Google refused the sign-in. Use a 16-character app password (not your normal password), and check the email address.'
      : 'The mail server refused the sign-in. Check the email address and password.';
  }
  if (e.code === 'EDNS' || e.code === 'ENOTFOUND') return `Couldn’t find the mail server “${host}”. Check the spelling.`;
  if (e.code === 'ETIMEDOUT' || e.code === 'ECONNECTION' || e.code === 'ECONNREFUSED' || e.code === 'ESOCKET') {
    return `Couldn’t connect to ${host}. Check the port. If the details are right, the hosting plan may be blocking outgoing email.`;
  }
  if (e.code === 'EENVELOPE') return 'The mail server rejected the recipient or “From” address.';
  return `Sending failed: ${(e.message || 'unknown error').slice(0, 200)}`;
}

export interface Mail { to: string; cc?: string[]; kind: string; subject: string; text: string; html: string; loginEmail?: string; actorEmail?: string }

/** Sends one email and logs the outcome (never the contents). Throws MailError. */
export async function sendMail(m: Mail): Promise<void> {
  const s = await loadRow();
  if (!s?.enabled || !s.password_enc) throw new MailError('Email isn’t set up yet. Add it in Settings → Email.');
  let error = '';
  try {
    const transport = nodemailer.createTransport({
      host: s.host, port: s.port, secure: s.port === 465,
      // Never fall back to an unencrypted connection (local test servers aside).
      requireTLS: s.port !== 465 && !(DEV && /^(localhost|127\.0\.0\.1)$/.test(s.host)),
      auth: { user: s.username, pass: decrypt(s.password_enc) },
      connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
      disableFileAccess: true, disableUrlAccess: true,
    });
    await transport.sendMail({
      from: { name: s.from_name, address: s.from_email }, to: m.to, cc: m.cc?.length ? m.cc : undefined, replyTo: s.reply_to || undefined,
      subject: m.subject, text: m.text, html: m.html,
    });
  } catch (err) {
    console.error('[MAIL] send failed', JSON.stringify({ kind: m.kind, code: (err as { code?: string }).code, message: (err as Error).message?.slice(0, 200) }));
    error = explain(err, s.host);
  }
  await query(
    `INSERT INTO email_log (kind, to_email, login_email, actor_email, ok, error) VALUES ($1, $2, $3, $4, $5, $6)`,
    [m.kind, [m.to, ...(m.cc ?? [])].join(', '), m.loginEmail ?? '', m.actorEmail ?? '', !error, error]
  ).catch(e => console.error('[MAIL] log failed', e));
  if (error) throw new MailError(error);
}

export interface EmailLogRow { id: string; at: string; kind: string; to: string; login: string; actor: string; ok: boolean; error: string }

export async function recentEmails(limit = 30): Promise<EmailLogRow[]> {
  const rows = await query<{ id: string; at: Date; kind: string; to_email: string; login_email: string; actor_email: string; ok: boolean; error: string }>(
    `SELECT id::text, at, kind, to_email, login_email, actor_email, ok, error FROM email_log ORDER BY at DESC LIMIT $1`, [limit]);
  return rows.map(r => ({ id: r.id, at: new Date(r.at).toISOString(), kind: r.kind, to: r.to_email, login: r.login_email, actor: r.actor_email, ok: r.ok, error: r.error }));
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

/** One plain layout for every email: heading, lines, optional button, footer. */
export function renderEmail(o: { heading: string; lines: string[]; button?: { label: string; url: string }; buttons?: { label: string; url: string }[]; footer: string[] }): { text: string; html: string } {
  const p = (l: string, style: string) => `<p style="margin:0 0 12px;${style}">${esc(l)}</p>`;
  const buttons = [...(o.button ? [o.button] : []), ...(o.buttons || [])];
  const html = `<!doctype html><html><body style="margin:0;background:#f1f5f9;padding:24px;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:12px;padding:28px">
<h1 style="margin:0 0 16px;font-size:20px;color:#0f172a">${esc(o.heading)}</h1>
${o.lines.map(l => p(l, 'font-size:15px;line-height:1.5;color:#334155')).join('\n')}
${buttons.map(b => `<p style="margin:22px 0 8px"><a href="${esc(b.url)}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;font-weight:bold;font-size:15px;padding:12px 22px;border-radius:8px">${esc(b.label)}</a></p>
<p style="margin:0 0 16px;font-size:12px;color:#64748b">If the button doesn’t work, copy this link:<br><span style="word-break:break-all">${esc(b.url)}</span></p>`).join('\n')}
${o.footer.map(l => p(l, 'font-size:12px;line-height:1.5;color:#64748b')).join('\n')}
</div></body></html>`;
  const text = [o.heading, '', ...o.lines, ...buttons.flatMap(b => ['', `${b.label}: ${b.url}`]), '', ...o.footer].join('\n');
  return { text, html };
}
