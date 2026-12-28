'use client';

import { Fragment, useEffect, useState } from 'react';
import SendCredentials from './SendCredentials';
import ViewAsUserButton from '../ViewAsUserButton';

interface StaffLogin {
  id: string; email: string; created_at: string; contact_email: string | null;
  disabled: boolean; superadmin: boolean; me: boolean; locked: boolean;
  auto_login_token: string | null; has_link: boolean; can_view_as: boolean;
}

// Settings → Staff logins (role = 'admin'): auto-login link, View as
// (superadmins only), Send credentials and Reset password, like the
// specialist and coach tables. Adding, permissions and disabling live on
// Users & Access. Another superadmin's row is read-only.
export default function StaffLoginsManager() {
  const [list, setList] = useState<StaffLogin[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [resetFor, setResetFor] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [sendFor, setSendFor] = useState<string | null>(null);

  async function load() {
    try {
      const res = await fetch('/api/admin/staff-logins');
      const data = await res.json();
      setList(res.ok ? data.staffLogins : []);
      if (!res.ok) setError(data.error || 'Failed to load');
    } catch { setList([]); }
  }
  useEffect(() => { load(); }, []);

  function flash(msg: string) { setNotice(msg); setTimeout(() => setNotice(''), 4000); }

  const linkFor = (token: string) => `${window.location.origin}/auto-login?token=${token}`;
  async function copyLink(s: StaffLogin) {
    if (!s.auto_login_token) return;
    await navigator.clipboard.writeText(linkFor(s.auto_login_token)).catch(() => {});
    flash(`Copied ${s.email}'s auto-login link. It signs in as a staff login: keep it private.`);
  }
  async function generateLink(s: StaffLogin) {
    if (s.has_link && !window.confirm(`Rotate ${s.email}'s auto-login link? The old link stops working.`)) return;
    const res = await fetch(`/api/admin/staff-logins/${s.id}/token`, { method: 'POST' });
    const data = await res.json();
    if (!res.ok) { setError(data.error || 'Failed to generate link'); return; }
    await navigator.clipboard.writeText(linkFor(data.token)).catch(() => {});
    flash(`New auto-login link for ${s.email} copied to the clipboard.`);
    await load();
  }
  async function reset(id: string) {
    setError('');
    if (resetPassword.length < 12) { setError('Password must be at least 12 characters.'); return; }
    const res = await fetch(`/api/admin/users/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: resetPassword }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { setError(data.error || 'Failed to reset'); return; }
    setResetFor(null); setResetPassword('');
    flash('Password updated.');
  }

  return (
    <div className="space-y-5">
      {error && <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{error}</p>}
      {notice && <p className="text-xs text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-3 py-2">{notice}</p>}
      <div className="border border-slate-800 rounded-lg overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-[11px] uppercase tracking-wider text-slate-500 bg-slate-900/60">
            <tr>
              <th className="text-left px-3 py-2">Email</th>
              <th className="text-left px-3 py-2">Added</th>
              <th className="text-left px-3 py-2">Auto-login link</th>
              <th className="text-right px-3 py-2">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {list === null && <tr><td colSpan={4} className="px-3 py-3 text-slate-500">Loading…</td></tr>}
            {list?.length === 0 && <tr><td colSpan={4} className="px-3 py-3 text-slate-500">No staff logins.</td></tr>}
            {list?.map(s => (
              <Fragment key={s.id}>
                <tr className={`align-top ${s.disabled ? 'opacity-50' : ''}`}>
                  <td className="px-3 py-2 text-xs">
                    <div className="text-white font-mono break-all">{s.email}</div>
                    <div className="flex flex-wrap gap-1.5 mt-0.5">
                      {s.me && <span className="text-slate-500">(you)</span>}
                      {s.superadmin && <span className="text-amber-300">superadmin</span>}
                      {s.disabled && <span className="text-red-300">disabled</span>}
                    </div>
                    {s.contact_email && <div className="text-slate-500 mt-0.5">mail → {s.contact_email}</div>}
                  </td>
                  <td className="px-3 py-2 text-slate-400 text-xs whitespace-nowrap">{new Date(s.created_at).toLocaleDateString()}</td>
                  <td className="px-3 py-2 text-xs whitespace-nowrap">
                    {s.locked || s.disabled ? <span className="text-slate-600">—</span> : s.auto_login_token ? (
                      <span className="flex items-center gap-2">
                        <button type="button" onClick={() => copyLink(s)} className="px-2 py-1 rounded-md border border-slate-700 text-slate-200 hover:border-slate-500">Copy link</button>
                        <button type="button" onClick={() => generateLink(s)} className="text-slate-400 hover:text-white">Rotate</button>
                      </span>
                    ) : (
                      <button type="button" onClick={() => generateLink(s)} className="px-2 py-1 rounded-md bg-blue-600 hover:bg-blue-500 text-white">Generate link</button>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {s.locked ? (
                      <p className="text-xs text-slate-500 text-right">Only they can change this login.</p>
                    ) : resetFor === s.id ? (
                      <div className="flex items-center gap-2 justify-end">
                        <input type="password" autoFocus value={resetPassword} onChange={e => setResetPassword(e.target.value)} placeholder="New password" minLength={12}
                          className="bg-slate-800 border border-slate-700 rounded-lg px-2 py-1 text-xs text-white w-40 focus:outline-none focus:border-blue-500" />
                        <button type="button" onClick={() => reset(s.id)} className="text-xs px-2 py-1 bg-blue-600 hover:bg-blue-500 text-white rounded-lg">Save</button>
                        <button type="button" onClick={() => { setResetFor(null); setResetPassword(''); }} className="text-xs px-2 py-1 text-slate-400 hover:text-white">Cancel</button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 justify-end [&>button]:whitespace-nowrap [&>a]:whitespace-nowrap">
                        {s.can_view_as && <ViewAsUserButton userId={s.id} email={s.email} from="/admin/settings" />}
                        {!s.disabled && <button type="button" onClick={() => { setSendFor(sendFor === s.id ? null : s.id); setError(''); }} className="text-xs text-blue-300 hover:text-blue-200">Send credentials</button>}
                        <button type="button" onClick={() => { setResetFor(s.id); setError(''); }} className="text-xs text-slate-300 hover:text-white">Reset password</button>
                        <a href="/admin/users" className="text-xs text-slate-400 hover:text-white">Access →</a>
                      </div>
                    )}
                  </td>
                </tr>
                {sendFor === s.id && (
                  <tr><td colSpan={4} className="px-3 pb-3">
                    <SendCredentials user={s} onClose={() => setSendFor(null)} onDone={msg => { setSendFor(null); flash(msg); load(); }} />
                  </td></tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
