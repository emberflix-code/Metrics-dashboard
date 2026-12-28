'use client';

import { useState } from 'react';
import Link from 'next/link';
import AuthShell from '../AuthShell';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(''); setState('sending');
    try {
      const res = await fetch('/api/account/forgot-password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
      setState('sent');
    } catch (err) { setError((err as Error).message); setState('idle'); }
  }

  return (
    <AuthShell subtitle="Reset your password">
      {state === 'sent' ? (
        <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-4 py-3 text-sm text-emerald-300 space-y-2">
          <p>If <span className="font-medium">{email}</span> has a login, we’ve emailed a link to reset the password. It works for 1 hour.</p>
          <p className="text-emerald-300/80">Nothing after a few minutes? Check spam, or ask your GMN coach. Some logins don’t have an email on file yet.</p>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          {error && <div role="alert" className="bg-red-500/10 border border-red-500/30 rounded-lg px-4 py-3 text-sm text-red-400">{error}</div>}
          <div>
            <label htmlFor="email" className="block text-xs font-medium text-slate-400 mb-1.5">Your email</label>
            <input id="email" type="email" required autoFocus autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@example.com"
              className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent" />
          </div>
          <button type="submit" disabled={state === 'sending'} className="w-full bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-semibold text-sm py-2.5 rounded-lg transition-colors">
            {state === 'sending' ? 'Sending…' : 'Email me a reset link'}
          </button>
        </form>
      )}
      <p className="mt-5 text-center text-sm"><Link href="/login" className="text-blue-300 hover:text-blue-200">Back to sign in</Link></p>
    </AuthShell>
  );
}
