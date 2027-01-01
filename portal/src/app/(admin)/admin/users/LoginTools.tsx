'use client';

import { useState } from 'react';
import type { StaffListRow } from '@/lib/staffAdmin';
import SendLogin from './SendLogin';
import { api, btnCls, errorCls, inputCls, type Me } from './shared';

/** Sending someone their login, and changing or closing it. */
export default function LoginTools({ user, me, allowed, onSaved, onRemoved }: {
  user: StaffListRow; me: Me; allowed: boolean; onSaved: (msg: string) => Promise<void>; onRemoved: (msg: string) => void;
}) {
  const [password, setPassword] = useState('');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try { await work(); } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  const patch = (body: Record<string, unknown>, msg: string) => run(async () => { await api(`/api/admin/users/${user.id}`, 'PATCH', body); setPassword(''); await onSaved(msg); });
  const getLink = (fresh: boolean) => run(async () => {
    const { token } = await api<{ token: string }>(`/api/admin/users/${user.id}/token`, 'POST', { fresh });
    const url = `${window.location.origin}/auto-login?token=${token}`;
    setLink(url);
    await navigator.clipboard.writeText(url).catch(() => {});
  });

  if (!allowed) return <p className="border-t border-slate-800 px-5 py-4 text-sm text-slate-500">{user.owner ? 'Only they can change their own login.' : 'They have access you don’t, so only an owner can change their login.'}</p>;
  return (
    <div className="space-y-5 border-t border-slate-800 px-5 py-5">
      <h3 className="text-sm font-semibold text-white">Their login</h3>
      {!user.disabled && (
        <>
          <SendLogin user={user} onDone={onSaved} />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={busy} onClick={() => void getLink(false)} className={btnCls}>{user.hasLink || link ? 'Copy auto-login link' : 'Make an auto-login link'}</button>
              {(user.hasLink || link) && (
                <button type="button" disabled={busy} className={btnCls}
                  onClick={() => { if (window.confirm(`Make a new auto-login link for ${user.email}? The old one stops working.`)) void getLink(true); }}>Replace it</button>
              )}
            </div>
            {link && (
              <label className="mt-2 block">
                <span className="mb-1 block text-xs text-emerald-300">Copied. It signs straight in as them, so only send it to them.</span>
                <input readOnly value={link} onFocus={e => e.currentTarget.select()} className={`${inputCls} w-full font-mono text-xs`} />
              </label>
            )}
          </div>
        </>
      )}
      <form className="flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); void patch({ password }, `New password set for ${user.email}.`); }}>
        <input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="New password (12 or more)" aria-label="New password" autoComplete="new-password" className={`${inputCls} w-56`} />
        <button type="submit" disabled={busy || password.length < 12} className={btnCls}>Set password</button>
      </form>
      {user.id !== me.id && !user.owner && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={busy} className={btnCls}
            onClick={() => { if (user.disabled || window.confirm(`Disable ${user.email}? They’re signed out on their next click and can’t sign in until you turn it back on.`)) void patch({ disabled: !user.disabled }, user.disabled ? `${user.email} can sign in again.` : `${user.email} is disabled.`); }}>
            {user.disabled ? 'Turn login back on' : 'Disable login'}
          </button>
          <button type="button" disabled={busy} className={`${btnCls} !border-red-600/40 !text-red-300 hover:!border-red-500`}
            onClick={() => { if (window.confirm(`Remove ${user.email} for good? This can’t be undone. To stop them for now, disable the login instead.`)) void run(async () => { await api(`/api/admin/users/${user.id}`, 'DELETE'); onRemoved(`${user.email} is removed.`); }); }}>
            Remove login
          </button>
        </div>
      )}
      {error && <p className={errorCls}>{error}</p>}
    </div>
  );
}
