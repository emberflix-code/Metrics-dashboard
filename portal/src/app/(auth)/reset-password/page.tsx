'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import AuthShell from '../AuthShell';

const post = async (body: unknown) => {
  const res = await fetch('/api/account/reset-password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
  return data;
};

export default function ResetPasswordPage() {
  const token = useRef('');
  const [link, setLink] = useState<{ email: string; kind: string } | null>(null);
  const [state, setState] = useState<'checking' | 'ready' | 'saving' | 'done' | 'bad'>('checking');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.hash.slice(1)).get('token');
    if (fromUrl) {
      token.current = fromUrl;
      // Keep the token out of the browser history.
      window.history.replaceState(null, '', window.location.pathname);
    }
    if (!token.current) { setError('This link is incomplete. Open it again from the email.'); setState('bad'); return; }
    post({ token: token.current }).then(d => { setLink(d); setState('ready'); }).catch(e => { setError(e.message); setState('bad'); });
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (password !== confirm) { setError('The two passwords don’t match.'); return; }
    setState('saving');
    try { await post({ token: token.current, password }); setState('done'); }
    catch (err) { setError((err as Error).message); setState('ready'); }
  }

  const input = 'w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent';
  return (
    <AuthShell subtitle={link?.kind === 'invite' ? 'Set your password' : 'Choose a new password'}>
      {state === 'checking' && <p className="text-center text-sm text-slate-400">Checking your link…</p>}
      {state === 'bad' && (
        <div className="space-y-4">
          <div role="alert" className="bg-red-500/10 border border-red-500/30 rounded-lg px-4 py-3 text-sm text-red-400">{error}</div>
          <Link href="/forgot-password" className="block text-center w-full bg-blue-600 hover:bg-blue-500 text-white font-semibold text-sm py-2.5 rounded-lg">Get a new link</Link>
        </div>
      )}
      {state === 'done' && link && (
        <div className="space-y-4">
          <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-4 py-3 text-sm text-emerald-300">Password saved. Sign in with <span className="font-medium break-all">{link.email}</span>.</div>
          <Link href="/login" className="block text-center w-full bg-blue-600 hover:bg-blue-500 text-white font-semibold text-sm py-2.5 rounded-lg">Sign in</Link>
        </div>
      )}
      {(state === 'ready' || state === 'saving') && link && (
        <form onSubmit={submit} className="space-y-4">
          {error && <div role="alert" className="bg-red-500/10 border border-red-500/30 rounded-lg px-4 py-3 text-sm text-red-400">{error}</div>}
          <div>
            <label htmlFor="login" className="block text-xs font-medium text-slate-400 mb-1.5">Login email</label>
            <input id="login" type="email" readOnly value={link.email} autoComplete="username" className={`${input} text-slate-400`} />
          </div>
          <div>
            <label htmlFor="pw" className="block text-xs font-medium text-slate-400 mb-1.5">New password (at least 12 characters)</label>
            <input id="pw" type={show ? 'text' : 'password'} required minLength={12} autoFocus autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} className={input} />
          </div>
          <div>
            <label htmlFor="pw2" className="block text-xs font-medium text-slate-400 mb-1.5">Type it again</label>
            <input id="pw2" type={show ? 'text' : 'password'} required minLength={12} autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} className={input} />
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-400"><input type="checkbox" checked={show} onChange={e => setShow(e.target.checked)} /> Show password</label>
          <button type="submit" disabled={state === 'saving'} className="w-full bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-semibold text-sm py-2.5 rounded-lg transition-colors">
            {state === 'saving' ? 'Saving…' : 'Save password'}
          </button>
        </form>
      )}
    </AuthShell>
  );
}
