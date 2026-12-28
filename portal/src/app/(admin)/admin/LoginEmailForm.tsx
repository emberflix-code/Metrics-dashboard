'use client';

import { useState } from 'react';

/** Where a login's email goes, and buttons to send its set/reset-password link. Used for clients and staff. */
export default function LoginEmailForm({ userId, loginEmail, contactEmail, ccEmails, onChanged }: { userId: string; loginEmail: string; contactEmail: string; /** Shown (client logins) when given. */ ccEmails?: string[]; onChanged?: () => void }) {
  const [saved, setSaved] = useState(contactEmail);
  const [value, setValue] = useState(contactEmail);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [savedCc, setSavedCc] = useState((ccEmails ?? []).join(', '));
  const [cc, setCc] = useState(savedCc);
  const dirty = value.trim().toLowerCase() !== saved || cc.trim() !== savedCc;

  async function call(method: 'POST' | 'PATCH', body: Record<string, unknown>, done: (d: { to?: string; contact_email?: string; cc_emails?: string[] }) => string) {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch('/api/admin/login-email', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user_id: userId, ...body }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || `Failed (${res.status})`);
      setMsg({ ok: true, text: done(d) });
      onChanged?.();
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
    setBusy(false);
  }

  const send = (kind: 'invite' | 'reset') => call('POST', { kind }, d => `Sent to ${d.to}.`);
  const btn = 'h-9 px-3 text-sm rounded-lg border border-slate-700 text-slate-300 hover:text-white hover:border-slate-500 disabled:opacity-40';
  return (
    <div className="space-y-3">
      <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); call('PATCH', { contact_email: value, ...(ccEmails ? { cc_emails: cc.split(/[\s,;]+/) } : {}) }, d => { const c = (d.cc_emails ?? []).join(', '); setSavedCc(c); setCc(c); setSaved(d.contact_email ?? ''); setValue(d.contact_email ?? ''); return 'Saved.'; }); }}>
        <label className="flex-1 min-w-[220px]">
          <span className="block text-xs font-medium text-slate-400 mb-1.5">Contact email (leave blank to use the login email)</span>
          <input type="email" value={value} onChange={e => setValue(e.target.value)} placeholder={loginEmail}
            className="w-full h-9 bg-slate-800 border border-slate-700 rounded-lg px-3 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500" />
        </label>
        {ccEmails && <label className="flex-1 min-w-[220px]">
          <span className="block text-xs font-medium text-slate-400 mb-1.5">CC (separate with commas; they get no password link)</span>
          <input type="text" inputMode="email" value={cc} onChange={e => setCc(e.target.value)} placeholder="manager@theirclub.com"
            className="w-full h-9 bg-slate-800 border border-slate-700 rounded-lg px-3 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500" />
        </label>}
        <button type="submit" disabled={busy || !dirty} className={btn}>Save</button>
      </form>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy || dirty} onClick={() => send('invite')} className={btn} title="Login email plus a link to set a password. Works for 3 days.">Email login details</button>
        <button type="button" disabled={busy || dirty} onClick={() => send('reset')} className={btn} title="A link to choose a new password. Works for 1 hour.">Email password reset</button>
        {dirty && <span className="self-center text-xs text-slate-500">Save the emails first.</span>}
      </div>
      {msg && <p role="status" className={`text-xs rounded-lg px-3 py-2 border ${msg.ok ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/20' : 'text-red-300 bg-red-500/10 border-red-500/20'}`}>{msg.text}</p>}
    </div>
  );
}
