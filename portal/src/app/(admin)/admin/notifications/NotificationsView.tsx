'use client';

import { useState } from 'react';
import { NOTICE_KINDS, NOTICE_LABEL, type NoticeRow, type NoticesPage } from '@/lib/notices/shared';

const ET = { timeZone: 'America/New_York' } as const;
const when = (iso: string) => `${new Date(iso).toLocaleString('en-US', { ...ET, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} ET`;
const btn = 'px-3 py-1.5 text-sm rounded-lg border border-slate-700 text-slate-300 hover:text-white hover:border-slate-500 disabled:opacity-50';

export default function NotificationsView({ initial, canHide }: { initial: NoticesPage; canHide: boolean }) {
  const [data, setData] = useState(initial);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const send = async (action: 'check' | 'hide' | 'unhide', key = '') => {
    setBusy(key || action); setError('');
    try {
      const r = await fetch('/api/admin/notifications', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, key }) });
      const j = await r.json();
      if (r.ok) setData(j); else setError(j.error || 'That didn’t work. Try again.');
    } catch { setError('That didn’t work. Try again.'); }
    setBusy('');
  };

  const row = (n: NoticeRow, state: 'open' | 'hidden') => (
    <li key={n.key} className="py-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
      <div className="min-w-0 flex-1 basis-72">
        <p className="text-sm font-medium text-slate-100">{n.title}</p>
        <p className="text-sm text-slate-400 mt-0.5 break-words">{n.detail}</p>
        <p className="text-xs text-slate-500 mt-1">{state === 'hidden' ? `Hidden by ${n.hiddenBy}, ${when(n.hiddenAt!)}` : `Since ${when(n.openedAt)}`}</p>
      </div>
      <div className="flex items-center gap-2">
        {state === 'open' && <a href={n.href} {...(/^https:/.test(n.href) && { target: '_blank', rel: 'noopener noreferrer' })} className="px-3 py-1.5 text-sm font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded-lg">{n.action}</a>}
        {canHide && <button type="button" disabled={!!busy} onClick={() => void send(state === 'open' ? 'hide' : 'unhide', n.key)} className={btn} aria-label={`${state === 'open' ? 'Hide' : 'Unhide'}: ${n.title}`}>{state === 'open' ? 'Hide' : 'Unhide'}</button>}
      </div>
    </li>
  );

  return (
    <div className="p-4 sm:p-6">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-72">
            <h1 className="text-xl font-bold text-white">Notifications</h1>
            <p className="text-sm text-slate-400 mt-0.5">Clients where monday.com, the ads, the Fulfillment sheet and the dashboards here don’t agree. Checked every hour; each one goes away by itself once it’s fixed.</p>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-slate-400">{data.checkedAt ? `Checked ${when(data.checkedAt)}` : 'Not checked yet'}</span>
            <button type="button" onClick={() => void send('check')} disabled={!!busy} className="px-4 py-2 text-sm font-semibold bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg">{busy === 'check' ? 'Checking…' : 'Check now'}</button>
          </div>
        </div>

        {error && <p role="alert" className="text-sm text-red-300 bg-red-500/10 border border-red-500/20 rounded-lg px-4 py-3">{error}</p>}
        {data.problems.length > 0 && (
          <div className="text-sm text-amber-200 bg-amber-500/10 border border-amber-500/20 rounded-lg px-4 py-3">
            <p className="font-medium">Part of the last check couldn’t run, so something may be missing below.</p>
            <ul className="mt-1 list-disc pl-5">{data.problems.map(p => <li key={p}>{p}</li>)}</ul>
          </div>
        )}

        <div className={`space-y-5 ${busy === 'check' ? 'opacity-60' : ''}`} aria-busy={busy === 'check'}>
          {data.open.length === 0 && data.checkedAt && !data.problems.length && <p className="bg-slate-900 border border-slate-800 rounded-xl p-5 text-sm text-emerald-300">Nothing needs attention.</p>}
          {NOTICE_KINDS.map(k => ({ k, rows: data.open.filter(n => n.kind === k) })).filter(g => g.rows.length).map(({ k, rows }) => (
            <section key={k} className="bg-slate-900 border border-slate-800 rounded-xl p-5">
              <h2 className="text-base font-bold text-white flex items-center gap-2">{NOTICE_LABEL[k]}<span className="text-xs font-semibold px-2 py-0.5 rounded-full tabular-nums bg-red-500/15 text-red-300">{rows.length}</span></h2>
              <ul className="mt-2 divide-y divide-slate-800">{rows.map(n => row(n, 'open'))}</ul>
            </section>
          ))}
          {data.hidden.length > 0 && (
            <details className="bg-slate-900 border border-slate-800 rounded-xl p-5">
              <summary className="text-sm font-medium text-slate-300 cursor-pointer">Hidden ({data.hidden.length})</summary>
              <ul className="mt-2 divide-y divide-slate-800">{data.hidden.map(n => row(n, 'hidden'))}</ul>
            </details>
          )}
          {data.fixed.length > 0 && (
            <details className="bg-slate-900 border border-slate-800 rounded-xl p-5">
              <summary className="text-sm font-medium text-slate-300 cursor-pointer">Closed in the last 7 days ({data.fixed.length})</summary>
              <ul className="mt-2 divide-y divide-slate-800">{data.fixed.map(n => <li key={n.key} className="py-2 text-sm text-slate-400">{n.title} <span className="text-xs text-slate-500">· closed {when(n.closedAt!)}</span></li>)}</ul>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}
