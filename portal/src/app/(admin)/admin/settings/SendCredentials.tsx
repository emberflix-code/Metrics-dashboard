'use client';

import { useState } from 'react';

export interface CredUser { id: string; email: string; contact_email: string | null }

const inputCls = 'w-full bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500';

// "Send credentials" for a specialist or coach login: an auto-login link
// (signs straight in, no password) and/or a set-password link, emailed to the
// person's real inbox (the contact email; @gmn.com logins aren't inboxes) or
// copied as a message to paste into Slack.
export default function SendCredentials({ user, onClose, onDone }: { user: CredUser; onClose: () => void; onDone: (msg: string) => void }) {
  const current = user.contact_email || user.email;
  const [sendTo, setSendTo] = useState(current);
  const [autoLogin, setAutoLogin] = useState(true);
  const [setPassword, setSetPassword] = useState(true);
  const [busy, setBusy] = useState<'' | 'email' | 'copy'>('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');

  async function saveInbox(): Promise<boolean> {
    const to = sendTo.trim().toLowerCase();
    if (to === current.toLowerCase()) return true;
    const res = await fetch('/api/admin/login-email', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: user.id, contact_email: to === user.email.toLowerCase() ? '' : to }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setError(d.error || 'Couldn’t save the email address.'); return false; }
    return true;
  }

  async function go(deliver: 'email' | 'copy') {
    setError(''); setCopied('');
    if (!autoLogin && !setPassword) { setError('Pick at least one link.'); return; }
    setBusy(deliver);
    try {
      if (deliver === 'email' && !(await saveInbox())) return;
      const res = await fetch('/api/admin/login-credentials', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: user.id, auto_login: autoLogin, set_password: setPassword, deliver }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setError(d.error || 'Failed to send.'); return; }
      if (deliver === 'email') { onDone(`Login details for ${user.email} emailed to ${d.to}.`); return; }
      setCopied(d.text);
      await navigator.clipboard.writeText(d.text).catch(() => {});
    } catch { setError('Network error'); }
    finally { setBusy(''); }
  }

  return (
    <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-3 space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-xs font-semibold text-white">Send credentials to {user.email}</p>
        <button type="button" onClick={onClose} className="text-xs text-slate-400 hover:text-white">Close</button>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto] gap-3 items-start">
        <div>
          <label className="block text-[11px] font-medium text-slate-400 mb-1">Email it to (their real inbox)</label>
          <input type="email" value={sendTo} onChange={e => setSendTo(e.target.value)} className={inputCls} />
          <p className="mt-1 text-[11px] text-slate-500">They still sign in as <span className="font-mono">{user.email}</span>. A different address here is saved as their contact email.</p>
        </div>
        <div className="space-y-1.5 text-xs text-slate-300 sm:pt-5">
          <label className="flex items-center gap-2"><input type="checkbox" checked={autoLogin} onChange={e => setAutoLogin(e.target.checked)} /> Auto-login link <span className="text-slate-500">(one click, no password)</span></label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={setPassword} onChange={e => setSetPassword(e.target.checked)} /> Set-password link <span className="text-slate-500">(works once, 3 days)</span></label>
        </div>
      </div>
      {autoLogin && <p className="text-[11px] text-amber-300/90">The auto-login link works like a password until you Rotate it. Send it only to the person themselves.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={!!busy} onClick={() => go('email')} className="text-xs px-3 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg">{busy === 'email' ? 'Sending…' : '✉ Email it'}</button>
        <button type="button" disabled={!!busy} onClick={() => go('copy')} className="text-xs px-3 py-1.5 border border-slate-700 hover:border-slate-500 disabled:opacity-50 text-slate-200 rounded-lg">{busy === 'copy' ? 'Preparing…' : 'Copy as message'}</button>
      </div>
      {error && <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{error}</p>}
      {copied && (
        <div>
          <p className="text-[11px] text-emerald-400 mb-1">Copied — paste it to them directly (e.g. a Slack DM). If the copy didn&apos;t work, select the text below.</p>
          <textarea readOnly value={copied} rows={5} onFocus={e => e.currentTarget.select()} className={`${inputCls} font-mono`} />
        </div>
      )}
    </div>
  );
}
