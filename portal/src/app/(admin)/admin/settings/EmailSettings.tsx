'use client';

import { useCallback, useEffect, useState } from 'react';
import type { EmailLogRow, EmailSettingsView } from '@/lib/mailer';

const KIND: Record<string, string> = { invite: 'Login details', credentials: 'Login details + links', reset: 'Password reset', password_changed: 'Password changed notice', invite_copy: 'Login details (CC copy)', reset_copy: 'Password reset (CC copy)', test: 'Test', scorecard_test: 'Scorecard test' };
const field = 'w-full h-9 bg-slate-950 border border-slate-700 rounded-lg px-3 text-sm text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-blue-500';

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <label className="block"><span className="block text-xs font-medium text-slate-400 mb-1.5">{label}</span>{children}{hint && <span className="block text-xs text-slate-500 mt-1">{hint}</span>}</label>;
}

export default function EmailSettings() {
  const [s, setS] = useState<EmailSettingsView | null>(null);
  const [log, setLog] = useState<EmailLogRow[]>([]);
  const [password, setPassword] = useState('');
  const [testTo, setTestTo] = useState('');
  const [busy, setBusy] = useState<'' | 'save' | 'test'>('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [saved, setSaved] = useState<EmailSettingsView | null>(null);
  const [canEdit, setCanEdit] = useState(false);

  const load = useCallback(async (first: boolean) => {
    const res = await fetch('/api/admin/settings/email', { cache: 'no-store' });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setMsg({ ok: false, text: d.error || 'Couldn’t load the email settings.' }); return; }
    setLog(d.log);
    setCanEdit(!!d.canEdit);
    if (first) { setS(d.settings); setSaved(d.settings); setTestTo(d.me); }
  }, []);
  useEffect(() => { load(true); }, [load]);

  if (!s) return <p className="text-sm text-slate-400">{msg?.text ?? 'Loading…'}</p>;
  const set = (patch: Partial<EmailSettingsView>) => setS({ ...s, ...patch });
  const dirty = !!password || JSON.stringify(s) !== JSON.stringify(saved);
  const ready = !!saved?.enabled && !!saved.hasPassword;

  async function send(kind: 'save' | 'test') {
    setBusy(kind); setMsg(null);
    try {
      const res = await fetch('/api/admin/settings/email', {
        method: kind === 'save' ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(kind === 'save' ? { ...s, password } : { to: testTo }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || `Failed (${res.status})`);
      if (kind === 'save') { setS(d.settings); setSaved(d.settings); setPassword(''); }
      setMsg({ ok: true, text: kind === 'save' ? 'Saved. Send a test to make sure it works.' : `Test sent to ${testTo}. Check the inbox (and spam).` });
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
    await load(false).catch(() => {});
    setBusy('');
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2 text-sm">
        <span className={`inline-block w-2 h-2 rounded-full ${ready ? 'bg-emerald-500' : 'bg-slate-600'}`} />
        <span className="text-slate-300">{ready ? `On, sending from ${saved?.fromEmail}` : saved?.hasPassword ? 'Turned off' : 'Not set up'}</span>
        {saved?.updatedAt && <span className="text-slate-500">— updated {new Date(saved.updatedAt).toLocaleString()} by {saved.updatedBy}</span>}
      </div>

      {!canEdit && <p className="text-xs text-amber-300/90 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">Only superadmins can change these settings. You can still send a test and see recent emails.</p>}
      <form className="space-y-4" onSubmit={e => { e.preventDefault(); send('save'); }}>
      <fieldset disabled={!canEdit} className="space-y-4 disabled:opacity-60">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Email address you send from">
            <input className={field} type="text" inputMode="email" autoComplete="off" required placeholder="you@yourdomain.com" value={s.username}
              onChange={e => set({ username: e.target.value, ...(s.fromEmail === s.username ? { fromEmail: e.target.value } : {}) })} />
          </Field>
          <Field label="App password">
            <input className={field} type="password" autoComplete="new-password" required={!s.hasPassword} value={password} onChange={e => setPassword(e.target.value)}
              placeholder={s.hasPassword ? 'Saved. Type a new one to replace it' : '16 letters from Google'} />
          </Field>
        </div>
        <p className="text-xs text-slate-500">
          For Gmail or Google Workspace: turn on 2-Step Verification, then create a password at{' '}
          <a className="text-blue-300 hover:text-blue-200" href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer">myaccount.google.com/apppasswords</a>. Your normal password won’t work. The app password is stored encrypted and never shown again.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Sender name"><input className={field} value={s.fromName} maxLength={80} onChange={e => set({ fromName: e.target.value })} /></Field>
          <Field label="Reply-to (optional)"><input className={field} type="email" value={s.replyTo} onChange={e => set({ replyTo: e.target.value })} placeholder="Where replies should go" /></Field>
        </div>
        <Field label="Never email these domains" hint="Made-up logins like club@gmn.com aren’t real inboxes. Mail to them would reach whoever owns the domain, so those logins need a contact email.">
          <input className={field} value={s.blockedDomains} onChange={e => set({ blockedDomains: e.target.value })} />
        </Field>
        <details className="text-sm" open={s.host !== 'smtp.gmail.com' || undefined}>
          <summary className="cursor-pointer text-xs text-slate-400 hover:text-white">Mail server (already set for Gmail)</summary>
          <div className="mt-3 grid gap-4 sm:grid-cols-[1fr_120px_1fr]">
            <Field label="Server"><input className={field} required value={s.host} onChange={e => set({ host: e.target.value })} /></Field>
            <Field label="Port"><input className={field} required type="number" value={s.port || ''} onChange={e => set({ port: Number(e.target.value) })} /></Field>
            <Field label="“From” address"><input className={field} type="email" value={s.fromEmail} onChange={e => set({ fromEmail: e.target.value })} placeholder={s.username} /></Field>
          </div>
        </details>
        <label className="flex items-center gap-2 text-sm text-slate-300"><input type="checkbox" checked={s.enabled} onChange={e => set({ enabled: e.target.checked })} /> Send emails</label>
        <button type="submit" disabled={!!busy || !dirty} className="px-4 py-2 text-sm font-semibold bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg">{busy === 'save' ? 'Saving…' : 'Save'}</button>
      </fieldset>
      </form>

      <form className="flex flex-wrap items-end gap-2 border-t border-slate-800 pt-4" onSubmit={e => { e.preventDefault(); send('test'); }}>
        <div className="flex-1 min-w-[220px]"><Field label="Send a test to"><input className={field} type="email" required value={testTo} onChange={e => setTestTo(e.target.value)} /></Field></div>
        <button type="submit" disabled={!!busy || !ready || dirty} title={dirty ? 'Save your changes first' : undefined} className="h-9 px-4 text-sm rounded-lg border border-slate-700 text-slate-300 hover:text-white disabled:opacity-40">{busy === 'test' ? 'Sending…' : 'Send test'}</button>
      </form>
      {msg && <p role="status" className={`text-sm rounded-lg px-3 py-2 border ${msg.ok ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/20' : 'text-red-300 bg-red-500/10 border-red-500/20'}`}>{msg.text}</p>}

      <details className="border-t border-slate-800 pt-4">
        <summary className="cursor-pointer text-sm text-slate-300">Recent emails <span className="text-xs text-slate-500">({log.length})</span></summary>
        <div className="mt-2 max-h-72 overflow-y-auto">
          {log.length === 0 && <p className="text-xs text-slate-500 py-3">Nothing sent yet.</p>}
          {log.map(l => (
            <div key={l.id} className="py-2 text-xs border-b border-slate-800/60 last:border-0 text-slate-400">
              <span className={l.ok ? 'text-emerald-300' : 'text-red-300'}>{l.ok ? 'Sent' : 'Failed'}</span> · {new Date(l.at).toLocaleString()} · {KIND[l.kind] ?? l.kind} to <span className="text-slate-300">{l.to}</span>
              {l.login && l.login !== l.to && <> for {l.login}</>} · {l.actor ? `by ${l.actor}` : 'requested on the login page'}
              {l.error && <span className="block text-red-300/80">{l.error}</span>}
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}
