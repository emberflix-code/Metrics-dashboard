'use client';

import { useMemo, useState } from 'react';
import { ACCESS_ROLES, GROUPS, PERMISSIONS, ROLES } from '@/lib/permissions';
import type { StaffListRow, AuditRow } from '@/lib/staffAdmin';
import { describeAudit } from '@/lib/auditLabels';
import AddLogin from './AddLogin';
import Person from './Person';
import { fmt, inputCls, mainBtnCls, roleName, shortName, type Me } from './shared';

export type Tab = 'people' | 'pages' | 'history';
const TABS: [Tab, string][] = [['people', 'People'], ['pages', 'By page'], ['history', 'Change history']];
const ORDER = ['Owner', ...ACCESS_ROLES.map(r => ROLES[r].label), 'No role yet', 'Disabled'];
const groupOf = (u: StaffListRow) => (u.disabled ? 'Disabled' : roleName(u));

export default function UsersManager({ initialUsers, initialAudit, coachNames, startTab, me }: {
  initialUsers: StaffListRow[]; initialAudit: AuditRow[]; coachNames: string[]; startTab: Tab; me: Me;
}) {
  const [users, setUsers] = useState(initialUsers);
  const [audit, setAudit] = useState(initialAudit);
  const [tab, setTab] = useState<Tab>(startTab);
  const [picked, setPicked] = useState<string | null>(null);
  const [unsaved, setUnsaved] = useState(false);
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  const [toast, setToast] = useState('');

  const person = users.find(u => u.id === picked);
  const groups = useMemo(() => {
    const shown = users.filter(u => `${u.email} ${u.coachName} ${groupOf(u)}`.toLowerCase().includes(q.trim().toLowerCase()));
    return ORDER.map(name => ({ name, list: shown.filter(u => groupOf(u) === name) })).filter(g => g.list.length > 0);
  }, [users, q]);

  const reload = async () => {
    const res = await fetch('/api/admin/users', { cache: 'no-store' }).catch(() => null);
    if (res?.ok) { const d = await res.json(); setUsers(d.users); setAudit(d.audit); }
  };
  const done = async (msg: string) => { await reload(); setToast(msg); };
  /** Leaving a person with unsaved ticks asks first. */
  const leave = (then: () => void) => {
    if (unsaved && !window.confirm('Leave without saving your changes?')) return;
    setUnsaved(false); setToast(''); then();
  };
  const open = (id: string | null) => leave(() => { setPicked(id); setTab('people'); });
  const show = (t: Tab) => leave(() => {
    setTab(t); setPicked(null);
    window.history.replaceState(null, '', t === 'people' ? '/admin/users' : `/admin/users?tab=${t}`);
  });

  return (
    <div className="p-4 sm:p-6">
      <div className="mx-auto max-w-[1400px] space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-white">Users &amp; Access</h1>
            <p className="mt-0.5 max-w-3xl text-sm text-slate-400">Every staff login and the pages it can open. Changes work from the person&rsquo;s next click. Client logins aren&rsquo;t here: they only ever see their own dashboard.</p>
          </div>
          <button type="button" onClick={() => setAdding(a => !a)} className={mainBtnCls}>{adding ? 'Close' : 'Add a login'}</button>
        </div>

        {adding && <AddLogin coachNames={coachNames} onCreated={async (id, msg) => { setAdding(false); await done(msg); setTab('people'); setPicked(id); }} />}

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-slate-800" role="tablist" aria-label="Users and access">
          {TABS.map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => show(k)}
              className={`-mb-px border-b-2 pb-2.5 text-sm ${tab === k ? 'border-blue-500 font-semibold text-white' : 'border-transparent text-slate-400 hover:text-white'}`}>{label}</button>
          ))}
        </div>
        {toast && <p role="status" className="rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300">{toast}</p>}

        {tab === 'people' && (
          <div className="grid items-start gap-5 lg:grid-cols-[300px_minmax(0,1fr)]">
            <nav aria-label="People" className={`space-y-4 ${person ? 'hidden lg:block' : ''}`}>
              <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search people" aria-label="Search people" className={`${inputCls} w-full`} />
              {groups.length === 0 && <p className="text-sm text-slate-500">Nobody matches “{q}”.</p>}
              {groups.map(g => (
                <div key={g.name}>
                  <p className="px-2 pb-1 text-xs font-medium text-slate-500">{g.name}</p>
                  {g.list.map(u => (
                    <button key={u.id} type="button" onClick={() => open(u.id)} aria-current={u.id === picked}
                      className={`block w-full rounded-lg px-2 py-2 text-left ${u.id === picked ? 'bg-slate-800' : 'hover:bg-slate-900'}`}>
                      <span className={`block truncate text-sm ${u.disabled ? 'text-slate-500' : 'text-white'}`}>{u.email}{u.id === me.id && <span className="text-slate-500"> (you)</span>}</span>
                      <span className="block text-xs text-slate-500">Last here: {fmt(u.lastUsed)}</span>
                    </button>
                  ))}
                </div>
              ))}
            </nav>
            <div className={person ? '' : 'hidden lg:block'}>
              {person
                ? <>
                    <button type="button" onClick={() => open(null)} className="mb-3 text-sm text-blue-300 hover:text-blue-200 lg:hidden">← Everyone</button>
                    <Person key={`${person.id}:${person.accessRole}:${person.coachName}:${person.perms.join()}`} user={person} me={me} coachNames={coachNames} onUnsaved={setUnsaved} onSaved={done}
                      onRemoved={msg => { setPicked(null); void done(msg); }} />
                  </>
                : <p className="rounded-xl border border-dashed border-slate-800 px-5 py-16 text-center text-sm text-slate-500">Pick someone to see and change what they can open.</p>}
            </div>
          </div>
        )}
        {tab === 'pages' && <ByPage users={users} onOpen={open} />}
        {tab === 'history' && <History rows={audit} />}
      </div>
    </div>
  );
}

/** Who can open each page, to answer "who can see this?". */
function ByPage({ users, onOpen }: { users: StaffListRow[]; onOpen: (id: string) => void }) {
  const owners = users.filter(u => u.owner), others = users.filter(u => !u.owner && !u.disabled);
  return (
    <div className="space-y-5">
      <p className="text-sm text-slate-400">Owners ({owners.map(o => shortName(o.email)).join(', ') || 'none'}) can open everything, so they aren&rsquo;t listed. Click a name to change what that person can open.</p>
      {GROUPS.map(g => (
        <section key={g}>
          <h2 className="mb-1.5 text-sm font-semibold text-white">{g}</h2>
          <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-900">
            {PERMISSIONS.filter(p => p.group === g).map(p => {
              const who = others.filter(u => u.perms.includes(p.key));
              return (
                <div key={p.key} className="grid gap-x-4 gap-y-2 px-4 py-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                  <div className={p.page ? '' : 'pl-5'}>
                    <p className={`text-sm ${p.page ? 'text-white' : 'text-slate-300'}`}>{p.label}</p>
                    <p className="text-xs text-slate-500">{p.help}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {who.length === 0 && <span className="text-xs text-slate-500">Owners only</span>}
                    {who.map(u => (
                      <button key={u.id} type="button" title={u.email} onClick={() => onOpen(u.id)}
                        className="rounded-full border border-slate-700 px-2.5 py-0.5 text-xs text-slate-200 hover:border-slate-500 hover:text-white">{shortName(u.email)}</button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

function History({ rows }: { rows: AuditRow[] }) {
  if (rows.length === 0) return <p className="text-sm text-slate-500">No changes yet.</p>;
  return (
    <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-900">
      {rows.map(a => (
        <div key={a.id} className="grid gap-x-4 px-4 py-2.5 text-sm sm:grid-cols-[190px_minmax(0,1fr)]">
          <span className="text-xs leading-5 text-slate-500">{fmt(a.at)}</span>
          <span className="break-words text-slate-400"><span className="text-slate-200">{a.actorEmail}</span> {describeAudit(a)}{a.targetEmail && <> for <span className="text-slate-200">{a.targetEmail}</span></>}</span>
        </div>
      ))}
    </div>
  );
}
