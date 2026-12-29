'use client';

import { useCallback, useEffect, useState } from 'react';
import type { BuildClub, BuildData } from '@/lib/dashboardBuild';
import BuildForm from './BuildForm';
import MondayUpdates from './MondayUpdates';

const card = 'bg-slate-900 border border-slate-800 rounded-xl p-5';
const linkCls = 'text-blue-300 hover:text-blue-200 underline underline-offset-2';
const day = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : d);

export default function BuildDashboardView({ canCreate, canEdit, initialClub }: { canCreate: boolean; canEdit: boolean; initialClub: string }) {
  const [data, setData] = useState<BuildData | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [club, setClub] = useState(initialClub);

  const load = useCallback(async () => {
    setBusy(true); setError('');
    try {
      const r = await fetch('/api/admin/build-dashboard');
      const j = await r.json();
      if (r.ok) setData(j); else setError(j.error || 'monday.com couldn’t be read. Try again.');
    } catch { setError('monday.com couldn’t be read. Try again.'); }
    setBusy(false);
  }, []);
  useEffect(() => { void load(); }, [load]);
  // The chosen club is in the address, so its form can be linked to and Back works.
  useEffect(() => {
    const back = () => setClub(new URLSearchParams(window.location.search).get('club') || '');
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, []);
  const choose = (id: string) => { setClub(id); window.history.pushState(null, '', id ? `/admin/build-dashboard?club=${id}` : '/admin/build-dashboard'); window.scrollTo(0, 0); };

  const picked = data?.toBuild.find(b => b.itemId === club);
  const comingBack = picked?.inactive && data?.updates.find(u => u.id === picked.inactive!.id);

  return (
    <div className="p-6">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            {picked && <button type="button" onClick={() => choose('')} className="text-sm text-slate-400 hover:text-white mb-1">← All clubs</button>}
            <h1 className="text-xl font-bold text-white">{picked ? (picked.inactive ? `Turn on ${picked.inactive.name}` : `Build ${picked.name}`) : 'Build dashboard'}</h1>
            <p className="text-sm text-slate-400 mt-0.5">{picked ? 'Filled in from monday.com. Check it, change what’s wrong, then continue.' : 'Clubs on monday.com that need a dashboard, and client details that changed there. Nothing is changed on monday.'}</p>
          </div>
          {!picked && <button type="button" onClick={() => void load()} disabled={busy} className="px-4 py-2 text-sm font-semibold border border-slate-700 hover:bg-slate-800 disabled:opacity-50 text-slate-200 rounded-lg">{busy ? 'Reading monday…' : 'Read monday again'}</button>}
        </div>

        {error && <p role="alert" className="text-sm text-red-300 bg-red-500/10 border border-red-500/20 rounded-lg px-4 py-3">{error}{/token/i.test(error) && <> <a className={linkCls} href="/admin/settings#monday">Open Settings</a></>}</p>}
        {!data && !error && <p className="text-sm text-slate-400">Reading monday.com…</p>}
        {data && club && !picked && <p className="text-sm text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-lg px-4 py-3">That club isn’t waiting for a dashboard any more. It may have been built already.</p>}

        {data && picked && (picked.inactive
          ? (canEdit ? <MondayUpdates list={[comingBack || { id: picked.inactive.id, name: picked.inactive.name, active: false, changes: [] }]} single missingAccount={picked.inactive.missingAccount} /> : <p className="text-sm text-slate-400">You need the “Edit client settings” permission to turn it on.</p>)
          : canCreate && <BuildForm key={picked.itemId} club={picked} accounts={data.accounts} googleAccounts={data.googleAccounts} />)}

        {data && !picked && (
          <>
            {canCreate && (
              <section className={card}>
                <h2 className="text-base font-bold text-white">Needs a dashboard <span className="ml-1 text-sm font-semibold text-slate-400 tabular-nums">{data.toBuild.length}</span></h2>
                {data.toBuild.length === 0 ? <p className="mt-2 text-sm text-emerald-300">Every client on monday has a dashboard.</p> : (
                  <ul className="mt-2 divide-y divide-slate-800">{data.toBuild.map(b => <ClubRow key={b.itemId} b={b} onPick={() => choose(b.itemId)} />)}</ul>
                )}
                <p className="mt-3 text-xs text-slate-400">Not on monday? <a className={linkCls} href="/admin/clients/new">Add a client by hand</a>.</p>
              </section>
            )}
            {canEdit && <MondayUpdates key={data.readAt} list={data.updates.filter(u => u.active)} />}
          </>
        )}
      </div>
    </div>
  );
}

function ClubRow({ b, onPick }: { b: BuildClub; onPick: () => void }) {
  return (
    <li className="py-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="min-w-0">
        <p className="text-sm font-medium text-slate-100">{b.name}</p>
        <p className="text-xs text-slate-400 mt-0.5">{[b.status, b.launch ? `launch ${day(b.launch)}` : 'no launch date', b.inactive && 'has a dashboard that is switched off'].filter(Boolean).join(' · ')}</p>
      </div>
      <button type="button" onClick={onPick} className="px-4 py-2 text-sm font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded-lg">{b.inactive ? 'Turn it on' : 'Build dashboard'}</button>
    </li>
  );
}
