'use client';

import { useState } from 'react';
import type { ClientChanges } from '@/lib/dashboardBuild';
import { DATE_KEYS, DETAIL_LABEL, MONEY_KEYS, type DetailKey } from '@/lib/dashboardBuildRules';

const card = 'bg-slate-900 border border-slate-800 rounded-xl p-5';
const linkCls = 'text-blue-300 hover:text-blue-200 underline underline-offset-2';
const day = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : d);
const show = (k: DetailKey, v: string) => !v ? '(empty)' : DATE_KEYS.includes(k) ? day(v) : MONEY_KEYS.includes(k) ? `$${Number(v).toLocaleString('en-US')}` : v;

/** What monday says differently, per client. Ticked items are copied over; nothing else is touched. */
export default function MondayUpdates({ list, single = false, missingAccount = '', onSaved }: { list: ClientChanges[]; single?: boolean; missingAccount?: string; onSaved?: () => void }) {
  // A 0 on monday over a real amount here is often just not filled in: those start unticked.
  const [off, setOff] = useState<Set<string>>(() => new Set(list.flatMap(u => u.changes.filter(c => MONEY_KEYS.includes(c.key) && !Number(c.monday) && Number(c.here) > 0).map(c => `${u.id}:${c.key}`))));
  const [state, setState] = useState<Record<string, 'saving' | 'saved' | string>>({});
  const [running, setRunning] = useState(false);
  const picked = (u: ClientChanges) => u.changes.filter(c => !off.has(`${u.id}:${c.key}`));
  const toggle = (k: string) => setOff(o => { const n = new Set(o); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  async function save(u: ClientChanges): Promise<boolean> {
    setState(s => ({ ...s, [u.id]: 'saving' }));
    let message = 'Not saved. Try again.';
    try {
      const body: Record<string, unknown> = Object.fromEntries(picked(u).map(c => [c.key, c.monday]));
      if (!u.active) body.active = true;
      const r = await fetch(`/api/admin/clients/${u.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (r.ok) { setState(s => ({ ...s, [u.id]: 'saved' })); onSaved?.(); if (!u.active) window.location.href = `/admin/clients/${u.id}/connect-ghl?new=1`; return true; }
      message = (await r.json().catch(() => null))?.error || message;
    } catch { /* network: message above */ }
    setState(s => ({ ...s, [u.id]: message }));
    return false;
  }
  const waiting = list.filter(u => state[u.id] !== 'saved' && picked(u).length > 0);
  async function saveAll() { setRunning(true); for (const u of waiting) await save(u); setRunning(false); }

  return (
    <section className={card}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-white">{single ? 'Details from monday' : 'Update client details'} {!single && <span className="ml-1 text-sm font-semibold text-slate-400 tabular-nums">{list.length}</span>}</h2>
          <p className="text-sm text-slate-400 mt-0.5">{single ? 'This dashboard already exists, switched off. Its login, ad accounts and history are kept.' : 'monday says something different from the dashboard. Untick what shouldn’t change. An empty cell on monday never clears anything here, and a 0 starts unticked.'}</p>
        </div>
        {!single && waiting.length > 1 && <button type="button" disabled={running} onClick={() => void saveAll()} className="px-4 py-2 text-sm font-semibold bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg">{running ? 'Updating…' : `Update all ${waiting.length}`}</button>}
      </div>
      {list.length === 0 && <p className="mt-2 text-sm text-emerald-300">Every client matches monday.</p>}
      <ul className="mt-3 divide-y divide-slate-800">
        {list.map(u => {
          const st = state[u.id];
          return (
            <li key={u.id} className="py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <a className="text-sm font-medium text-slate-100 hover:text-white hover:underline underline-offset-2" href={`/admin/clients/${u.id}`}>{u.name}</a>
                <span className="flex items-center gap-3" aria-live="polite">
                  {st === 'saved' ? <span className="text-sm text-emerald-300">Updated</span> : <>
                    {st && st !== 'saving' && <span className="text-xs text-red-300">{st}</span>}
                    <button type="button" disabled={st === 'saving' || running || (u.active && !picked(u).length)} onClick={() => void save(u)} className={`px-3 py-1.5 text-sm font-medium rounded-lg disabled:opacity-50 ${u.active ? 'border border-slate-700 text-slate-200 hover:bg-slate-800' : 'bg-blue-600 hover:bg-blue-500 text-white'}`}>
                      {st === 'saving' ? 'Saving…' : u.active ? 'Update' : 'Turn on dashboard'}</button>
                  </>}
                </span>
              </div>
              <ul className="mt-1.5 space-y-1">
                {u.changes.map(c => {
                  const k = `${u.id}:${c.key}`;
                  return (
                    <li key={c.key}>
                      <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
                        <input type="checkbox" className="mt-0.5" checked={!off.has(k)} disabled={st === 'saved' || st === 'saving'} onChange={() => toggle(k)} />
                        <span className="min-w-0 break-words"><span className="text-slate-400">{DETAIL_LABEL[c.key]}:</span> <span className="text-slate-400">{show(c.key, c.here)}</span> <span aria-label="changes to">→</span> <span className="text-slate-100">{show(c.key, c.monday)}</span></span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              {single && !u.changes.length && <p className="mt-1 text-xs text-slate-400">Its details already match monday.</p>}
              {missingAccount && <p role="alert" className="mt-3 text-xs text-amber-300">monday says its ads run in {missingAccount}, which this dashboard doesn’t have. Add that account, or its spend won’t show.</p>}
              {single && <p className="mt-3 text-xs text-slate-400">Its ad accounts and campaign filter stay as they were. <a className={linkCls} href={`/admin/clients/${u.id}#meta`}>Check them</a> before the client opens it.</p>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
