'use client';

import { useState } from 'react';
import type { StaffListRow } from '@/lib/staffAdmin';
import { api, btnCls, errorCls, inputCls } from './shared';

// An auto-login link (signs straight in, no password) and/or a link to set a
// password, emailed to the person's real inbox (the contact email; @gmn.com
// logins aren't inboxes) or copied as a message to paste into Slack.
export default function SendLogin({ user, onDone }: { user: StaffListRow; onDone: (msg: string) => Promise<void> }) {
  const [saved, setSaved] = useState(user.contactEmail || user.email);
  const [sendTo, setSendTo] = useState(saved);
  const [autoLogin, setAutoLogin] = useState(true);
  const [setPassword, setSetPassword] = useState(true);
  const [busy, setBusy] = useState<'' | 'save' | 'email' | 'copy'>('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const to = sendTo.trim().toLowerCase(), moved = to !== saved.toLowerCase();

  const go = async (what: 'save' | 'email' | 'copy') => {
    setBusy(what); setError(''); setCopied('');
    try {
      if (what !== 'copy' && moved) {
        await api('/api/admin/login-email', 'PATCH', { user_id: user.id, contact_email: to === user.email.toLowerCase() ? '' : to });
        setSaved(to || user.email); setSendTo(to || user.email);
      }
      if (what === 'save') await onDone(`Mail for ${user.email} now goes to ${to || user.email}.`);
      else {
        const d = await api<{ to?: string; text?: string }>('/api/admin/login-credentials', 'POST', { user_id: user.id, auto_login: autoLogin, set_password: setPassword, deliver: what });
        if (what === 'email') await onDone(`Login details for ${user.email} emailed to ${d.to}.`);
        else { setCopied(d.text ?? ''); await navigator.clipboard.writeText(d.text ?? '').catch(() => {}); }
      }
    } catch (e) { setError((e as Error).message); }
    setBusy('');
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-[220px] max-w-md flex-1">
          <span className="mb-1.5 block text-xs text-slate-400">Email their login details to</span>
          <input type="email" value={sendTo} onChange={e => setSendTo(e.target.value)} className={`${inputCls} w-full`} />
        </label>
        {moved && <button type="button" disabled={!!busy} onClick={() => void go('save')} className={btnCls}>{busy === 'save' ? 'Saving…' : 'Only save the address'}</button>}
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-sm text-slate-300">
        <label className="flex items-center gap-2"><input type="checkbox" className="h-4 w-4 accent-blue-500" checked={autoLogin} onChange={e => setAutoLogin(e.target.checked)} /> Auto-login link (one click, works like a password)</label>
        <label className="flex items-center gap-2"><input type="checkbox" className="h-4 w-4 accent-blue-500" checked={setPassword} onChange={e => setSetPassword(e.target.checked)} /> Link to set a password (works once, 3 days)</label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={!!busy || (!autoLogin && !setPassword)} onClick={() => void go('email')} className={btnCls}>{busy === 'email' ? 'Sending…' : 'Email it'}</button>
        <button type="button" disabled={!!busy || (!autoLogin && !setPassword)} onClick={() => void go('copy')} className={btnCls}>{busy === 'copy' ? 'Preparing…' : 'Copy as a message'}</button>
      </div>
      {error && <p className={errorCls}>{error}</p>}
      {copied && (
        <label className="block">
          <span className="mb-1 block text-xs text-emerald-300">Copied. Paste it to them directly, for example in a Slack DM.</span>
          <textarea readOnly value={copied} rows={5} onFocus={e => e.currentTarget.select()} className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 font-mono text-xs text-white outline-none" />
        </label>
      )}
    </div>
  );
}
