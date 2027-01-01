'use client';

import { useEffect, useState } from 'react';
import { ACCESS_ROLES, GROUPS, isAllowed, PERMISSIONS, permissionDiff, ROLES, togglePermission, type AccessRole, type Permission } from '@/lib/permissions';
import type { StaffListRow } from '@/lib/staffAdmin';
import ViewAsUserButton from '../ViewAsUserButton';
import LoginTools from './LoginTools';
import { api, btnCls, errorCls, fmt, inputCls, labels, mainBtnCls, mayGive, mayUseLogin, mayViewAs, roleName, type Me } from './shared';

export default function Person({ user, me, coachNames, onUnsaved, onSaved, onRemoved }: {
  user: StaffListRow; me: Me; coachNames: string[]; onUnsaved: (v: boolean) => void; onSaved: (msg: string) => Promise<void>; onRemoved: (msg: string) => void;
}) {
  const [role, setRole] = useState<AccessRole | null>(user.accessRole);
  const [perms, setPerms] = useState<Permission[]>(user.perms);
  const [coachName, setCoachName] = useState(user.coachName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const type = role ? ROLES[role].type : user.role;
  const { added, removed } = permissionDiff(user.perms, perms);
  const renamed = type === 'coach' && coachName.trim() !== user.coachName;
  const dirty = role !== user.accessRole || added.length > 0 || removed.length > 0 || renamed;
  useEffect(() => { onUnsaved(dirty); }, [dirty, onUnsaved]);

  const pick = (r: AccessRole) => { setRole(r); setPerms([...ROLES[r].perms]); setError(''); };
  const undo = () => { setRole(user.accessRole); setPerms(user.perms); setCoachName(user.coachName); setError(''); };
  const save = async () => {
    setBusy(true); setError('');
    try {
      await api(`/api/admin/users/${user.id}`, 'PATCH', { ...(role ? { accessRole: role } : {}), permissions: perms, ...(renamed ? { coachName } : {}) });
      onUnsaved(false);
      await onSaved(`Saved for ${user.email}. ${type !== user.role ? 'They need to sign in again.' : 'It works from their next click.'}`);
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };

  return (
    <article className="rounded-xl border border-slate-800 bg-slate-900">
      <header className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
        <div className="min-w-0">
          <h2 className="break-all text-lg font-semibold text-white">{user.email}</h2>
          <p className="text-sm text-slate-400">{roleName(user)}{user.disabled && <span className="text-red-300"> · Disabled, can’t sign in</span>} · Last here: {fmt(user.lastUsed)}</p>
        </div>
        {mayViewAs(user, me) && <ViewAsUserButton userId={user.id} email={user.email} className={btnCls} />}
      </header>

      {user.owner ? (
        <p className="border-t border-slate-800 px-5 py-5 text-sm text-slate-300">Owners can open every page, including new ones, and are the first to see them. Who is an owner is set on the server (Railway), not here.</p>
      ) : (
        <>
          <div className="space-y-4 border-t border-slate-800 px-5 py-5">
            <div>
              <h3 className="mb-2 text-sm font-semibold text-white">Role</h3>
              <div role="radiogroup" aria-label="Role" className="flex flex-wrap gap-2">
                {ACCESS_ROLES.map(r => (
                  <button key={r} type="button" role="radio" aria-checked={role === r} disabled={busy} onClick={() => pick(r)}
                    className={`h-9 rounded-lg border px-3.5 text-sm ${role === r ? 'border-blue-500 bg-blue-600/20 font-semibold text-white' : 'border-slate-700 text-slate-300 hover:border-slate-500 hover:text-white'}`}>{ROLES[r].label}</button>
                ))}
              </div>
              <p className="mt-2 text-sm text-slate-400">{role ? ROLES[role].help : 'No role picked yet. They can open what they could before. Picking a role ticks its usual pages below.'}</p>
            </div>
            {type === 'coach' && (
              <label className="block max-w-sm">
                <span className="mb-1.5 block text-sm font-semibold text-white">Coach name</span>
                <input list="coach-names" value={coachName} onChange={e => setCoachName(e.target.value)} disabled={busy} className={`${inputCls} w-full`} />
                <datalist id="coach-names">{coachNames.map(n => <option key={n} value={n} />)}</datalist>
                <span className="mt-1 block text-xs text-slate-500">
                  Written the same as GMN Coach on the client page. They only see the clients that list it{user.clientCount !== null && !renamed ? `: ${user.clientCount} active now` : ''}.
                </span>
              </label>
            )}
          </div>

          <div className="border-t border-slate-800 px-5 py-5">
            <h3 className="mb-3 text-sm font-semibold text-white">What they can open</h3>
            <div className="gap-x-8 md:columns-2">
              {GROUPS.map(g => {
                const items = PERMISSIONS.filter(p => p.group === g && isAllowed(type, p.key));
                return items.length > 0 && (
                  <fieldset key={g} className="mb-5 break-inside-avoid">
                    <legend className="mb-1 text-xs font-medium text-slate-500">{g}</legend>
                    {items.map(p => {
                      const on = perms.includes(p.key), usual = !!role && (ROLES[role].perms as readonly string[]).includes(p.key);
                      const locked = !mayGive(p.key, me);
                      return (
                        <label key={p.key} title={locked ? 'Only an owner can change this one' : undefined}
                          className={`flex items-start gap-2.5 rounded-lg py-1.5 pr-2 ${p.page ? 'pl-1' : 'pl-7'} ${locked ? 'opacity-50' : 'cursor-pointer hover:bg-slate-800/60'}`}>
                          <input type="checkbox" checked={on} disabled={busy || locked} onChange={() => setPerms(togglePermission(type, perms, p.key))} className="mt-1 h-4 w-4 shrink-0 accent-blue-500" />
                          <span className="min-w-0">
                            <span className={`text-sm ${on ? 'text-white' : 'text-slate-400'}`}>{p.label}</span>
                            {role && on !== usual && <span className="ml-2 text-xs text-amber-300">{on ? `extra, not in ${ROLES[role].label}` : `off, ${ROLES[role].label} usually has it`}</span>}
                            <span className="block text-xs text-slate-500">{p.help}</span>
                          </span>
                        </label>
                      );
                    })}
                  </fieldset>
                );
              })}
            </div>
            {type === 'coach' && <p className="text-xs text-slate-500">Coaches only ever see their own clients, so pages about every client aren’t offered here.</p>}
          </div>

          {(dirty || error) && (
            <div className="sticky bottom-0 space-y-2 border-t border-slate-700 bg-slate-900 px-5 py-4 text-sm">
              {added.length > 0 && <p className="text-slate-300"><b className="font-semibold text-emerald-300">Will get:</b> {labels(added)}</p>}
              {removed.length > 0 && <p className="text-slate-300"><b className="font-semibold text-red-300">Will lose:</b> {labels(removed)}</p>}
              {dirty && added.length + removed.length === 0 && <p className="text-slate-300">Their pages stay the same.</p>}
              {type !== user.role && <p className="text-amber-300">{type === 'coach' ? 'From now on they only see their own clients, and they' : user.role === 'coach' ? 'From now on they see every client, not only their own, and they' : 'They'} need to sign in again.</p>}
              {error && <p className={errorCls}>{error}</p>}
              <div className="flex gap-2 pt-1">
                <button type="button" disabled={busy || !dirty} onClick={() => void save()} className={mainBtnCls}>{busy ? 'Saving…' : 'Save'}</button>
                <button type="button" disabled={busy} onClick={undo} className={btnCls}>Undo</button>
              </div>
            </div>
          )}
        </>
      )}
      <LoginTools user={user} me={me} allowed={mayUseLogin(user, me)} onSaved={onSaved} onRemoved={onRemoved} />
    </article>
  );
}
