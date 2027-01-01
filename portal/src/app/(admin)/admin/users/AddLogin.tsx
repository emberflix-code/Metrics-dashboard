'use client';

import { useState } from 'react';
import { ACCESS_ROLES, ROLES, type AccessRole } from '@/lib/permissions';
import { api, errorCls, inputCls, mainBtnCls } from './shared';

/** A new staff login: who, which role, and how they get in. Single pages are changed after, on the person. */
export default function AddLogin({ coachNames, onCreated }: { coachNames: string[]; onCreated: (id: string, msg: string) => Promise<void> }) {
  const [f, setF] = useState({ email: '', accessRole: '' as AccessRole | '', coachName: '', sendInvite: true, contactEmail: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = (label: string, node: React.ReactNode) => <label className="block"><span className="mb-1.5 block text-xs text-slate-400">{label}</span>{node}</label>;

  return (
    <form className="space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-5" onSubmit={async e => {
      e.preventDefault(); setBusy(true); setError('');
      try {
        const d = await api<{ id: string; email_error?: string; emailed_to?: string }>('/api/admin/users', 'POST', f);
        await onCreated(d.id, d.email_error ? `Login made, but the email wasn’t sent: ${d.email_error}` : d.emailed_to ? `Login made. Details sent to ${d.emailed_to}.` : 'Login made.');
      } catch (x) { setError((x as Error).message); setBusy(false); }
    }}>
      <h2 className="text-base font-semibold text-white">Add a login</h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {field('Login email', <input type="email" required value={f.email} onChange={e => setF({ ...f, email: e.target.value })} className={`${inputCls} w-full`} />)}
        {field('Role', (
          <select required value={f.accessRole} onChange={e => setF({ ...f, accessRole: e.target.value as AccessRole })} className={`${inputCls} w-full`}>
            <option value="" disabled>Pick a role</option>
            {ACCESS_ROLES.map(r => <option key={r} value={r}>{ROLES[r].label}</option>)}
          </select>
        ))}
        {f.accessRole === 'coach' && field('Coach name, as on the client page', <>
          <input required list="new-coach-names" value={f.coachName} onChange={e => setF({ ...f, coachName: e.target.value })} className={`${inputCls} w-full`} />
          <datalist id="new-coach-names">{coachNames.map(n => <option key={n} value={n} />)}</datalist>
        </>)}
        {f.sendInvite
          ? field('Send the email to (if it’s a different inbox)', <input type="email" value={f.contactEmail} onChange={e => setF({ ...f, contactEmail: e.target.value })} className={`${inputCls} w-full`} />)
          : field('Password (12 or more)', <input type="password" required minLength={12} autoComplete="new-password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} className={`${inputCls} w-full`} />)}
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-300">
        <input type="checkbox" className="h-4 w-4 accent-blue-500" checked={f.sendInvite} onChange={e => setF({ ...f, sendInvite: e.target.checked, password: '', contactEmail: '' })} /> Email them a link to set their own password
      </label>
      {f.accessRole && <p className="text-sm text-slate-400">{ROLES[f.accessRole].label}: {ROLES[f.accessRole].help} You can change single pages after.</p>}
      {error && <p className={errorCls}>{error}</p>}
      <button type="submit" disabled={busy} className={mainBtnCls}>{busy ? 'Adding…' : 'Add login'}</button>
    </form>
  );
}
