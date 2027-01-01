'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { SeasonalityModel } from '@/lib/seasonality/forecast';
import { ForecastAll, ForecastClub, Accuracy, SeasonPattern } from './ModelViews';

type Group = 'Alloy PT' | 'Anytime Fitness' | 'Other';
interface Row {
  clientId: string; name: string; group: Group; month: string; until: string;
  spend: number; leads: number | null; metaLeads: number | null; googleLeads: number | null;
  bookingsTotal: number | null; bookingsPaid: number | null; sales: number | null;
  leadsSource: string; complete: boolean; warnings: string[]; computedAt: string;
}
interface Status { running: boolean; scope: string; startedAt: string | null; finishedAt: string | null; startedBy: string; total: number; done: number; failed: { club: string; error: string }[] }
interface Run { scope: string; startedAt: string | null; finishedAt: string | null; clubs: number; failed: number; startedBy: string }
interface Club { id: string; name: string; leadsSource: string; launchDate: string | null; group: Group }
interface Data { rows: Row[]; run: Run | null; status: Status; canRun: boolean; clubs: Club[]; model: SeasonalityModel }
type Tab = 'forecast' | 'months' | 'accuracy' | 'season';
const TABS: { key: Tab; label: string }[] = [
  { key: 'forecast', label: 'Forecast' }, { key: 'months', label: 'Months' }, { key: 'accuracy', label: 'How accurate' }, { key: 'season', label: 'Season pattern' },
];

const GROUPS: Group[] = ['Alloy PT', 'Anytime Fitness', 'Other'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const money = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
const money2 = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const cpl = (spend: number, leads: number | null) => (leads && leads > 0 && spend > 0 ? money2(spend / leads) : '—');
const n = (v: number | null) => (v === null ? '—' : v.toLocaleString('en-US'));
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET' : '—');
const SOURCE: Record<string, string> = { ghl: 'GHL', sheet: 'Leads sheet', meta: 'Meta results' };

export default function SeasonalityView() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [club, setClub] = useState('');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab>('forecast');

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/admin/seasonality', { cache: 'no-store' });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Failed to load');
      setData(j); setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!data?.status.running) return;
    const t = setTimeout(() => void load(), 4000);
    return () => clearTimeout(t);
  }, [data, load]);

  async function recount(scope: 'all' | 'recent', clientId?: string) {
    const what = clientId ? 'this club' : 'every active club';
    if (scope === 'all' && !confirm(`Recount every month since June 2023 for ${what}? It reads GHL and the sheets again and can take a while.`)) return;
    setBusy(true);
    try {
      const r = await fetch('/api/admin/seasonality', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope, clientId }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Failed to start');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to start');
    } finally {
      setBusy(false);
    }
  }

  const byClub = useMemo(() => {
    const m = new Map<string, Row[]>();
    for (const r of data?.rows || []) { const a = m.get(r.clientId) || []; a.push(r); m.set(r.clientId, a); }
    return m;
  }, [data]);

  /** Finished months, per group: clubs with leads, their spend and leads (a first look; the real pattern is per-club indexes). */
  const groupMonths = useMemo(() => {
    const m = new Map<string, Record<Group, { clubs: number; spend: number; leads: number }>>();
    for (const r of data?.rows || []) {
      if (!r.complete || r.leads === null || r.leads <= 0) continue;
      const g = m.get(r.month) || { 'Alloy PT': { clubs: 0, spend: 0, leads: 0 }, 'Anytime Fitness': { clubs: 0, spend: 0, leads: 0 }, Other: { clubs: 0, spend: 0, leads: 0 } };
      g[r.group].clubs++; g[r.group].spend += r.spend; g[r.group].leads += r.leads;
      m.set(r.month, g);
    }
    return Array.from(m.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [data]);

  if (error && !data) return <p className="mt-4 text-sm text-red-400">{error}</p>;
  if (!data) return <p className="mt-4 text-sm text-slate-400">Loading…</p>;

  const s = data.status;
  const selected = club ? data.clubs.find(c => c.id === club) : null;
  const clubRows = club ? (byClub.get(club) || []).slice().sort((a, b) => b.month.localeCompare(a.month)) : [];

  return (
    <div className="mt-4 space-y-4">
      {error && <p className="text-sm text-red-400">{error}</p>}

      <div className="rounded-lg border border-slate-700 bg-slate-800/50 p-3 text-sm text-slate-300 flex flex-wrap items-center gap-x-6 gap-y-2">
        {s.running ? (
          <span className="text-sky-300">Recounting {s.scope === 'all' ? 'all months' : 'last + this month'}: {s.done} of {s.total || '…'} clubs{s.failed.length ? `, ${s.failed.length} failed` : ''}</span>
        ) : (
          <span>Last full recount: {data.run?.finishedAt ? `${when(data.run.finishedAt)} (${data.run.scope === 'all' ? 'all months' : 'last + this month'}, ${data.run.clubs} clubs${data.run.failed ? `, ${data.run.failed} failed` : ''})` : 'never'}</span>
        )}
        <span>{byClub.size} of {data.clubs.length} active clubs have months</span>
        {data.canRun && (
          <span className="ml-auto flex gap-2">
            <button disabled={busy || s.running} onClick={() => recount('recent')} className="px-3 py-1.5 rounded bg-slate-700 hover:bg-slate-600 disabled:opacity-50 text-white">Recount last + this month</button>
            <button disabled={busy || s.running} onClick={() => recount('all')} className="px-3 py-1.5 rounded bg-sky-700 hover:bg-sky-600 disabled:opacity-50 text-white">Recount all months</button>
          </span>
        )}
      </div>
      {!data.run?.finishedAt && !s.running && (
        <p className="text-xs text-slate-400">The nightly top-up (last + this month, after 8 AM ET) starts after the first full recount.</p>
      )}
      {!s.running && s.failed.length > 0 && (
        <details className="text-xs text-amber-300">
          <summary className="cursor-pointer">{s.failed.length} club{s.failed.length > 1 ? 's' : ''} failed in the last recount</summary>
          <ul className="mt-1 space-y-0.5">{s.failed.map((f, i) => <li key={i}>{f.club}: {f.error}</li>)}</ul>
        </details>
      )}

      <div className="flex gap-1 border-b border-slate-700">
        {TABS.map(t => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={`px-3 py-2 text-sm -mb-px border-b-2 ${tab === t.key ? 'border-sky-400 text-white' : 'border-transparent text-slate-400 hover:text-white'}`}>{t.label}</button>
        ))}
      </div>

      {tab === 'accuracy' && <Accuracy model={data.model} />}
      {tab === 'season' && <SeasonPattern model={data.model} />}

      {(tab === 'forecast' || tab === 'months') && <div className="flex items-center gap-2">
        <label className="text-sm text-slate-400" htmlFor="club">Club</label>
        <select id="club" value={club} onChange={e => setClub(e.target.value)} className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-sm text-white min-w-0 max-w-md">
          <option value="">All clubs (summary)</option>
          {data.clubs.map(c => <option key={c.id} value={c.id}>{c.name}{byClub.has(c.id) ? '' : ' (no months yet)'}</option>)}
        </select>
        {selected && data.canRun && (
          <button disabled={busy || s.running} onClick={() => recount('all', selected.id)} className="px-2.5 py-1.5 rounded bg-slate-700 hover:bg-slate-600 disabled:opacity-50 text-sm text-white">Recount this club</button>
        )}
      </div>}

      {tab === 'forecast' && (selected
        ? <ForecastClub f={data.model.forecasts.find(f => f.clientId === selected.id)} />
        : <ForecastAll model={data.model} clubs={data.clubs} onPick={setClub} />)}

      {tab !== 'months' ? null : selected ? (
        <div className="rounded-lg border border-slate-700 overflow-x-auto">
          <div className="px-3 py-2 text-xs text-slate-400 border-b border-slate-700">
            Leads from {SOURCE[selected.leadsSource] || selected.leadsSource}{selected.launchDate ? ` · launched ${selected.launchDate} (GHL counts start that month)` : ''}
            {clubRows[0]?.warnings.length ? <span className="text-amber-300"> · {clubRows[0].warnings.join(' · ')}</span> : null}
          </div>
          <table className="w-full text-sm">
            <thead className="text-slate-400 text-xs">
              <tr className="text-right">
                <th className="text-left px-3 py-2">Month</th><th className="px-3">Spend</th><th className="px-3">Leads</th><th className="px-3">Cost per lead</th>
                <th className="px-3">Intro calls</th><th className="px-3">From ads</th><th className="px-3">Sales</th><th className="text-left px-3">Status</th>
              </tr>
            </thead>
            <tbody>
              {clubRows.map(r => (
                <tr key={r.month} className="border-t border-slate-800 text-right text-slate-200">
                  <td className="text-left px-3 py-1.5">{monthLabel(r.month)}</td>
                  <td className="px-3">{money(r.spend)}</td>
                  <td className="px-3" title={r.googleLeads !== null ? `Meta channel ${n(r.metaLeads)} + Google ${n(r.googleLeads)}` : undefined}>{n(r.leads)}</td>
                  <td className="px-3">{cpl(r.spend, r.leads)}</td>
                  <td className="px-3">{n(r.bookingsTotal)}</td>
                  <td className="px-3">{n(r.bookingsPaid)}</td>
                  <td className="px-3">{n(r.sales)}</td>
                  <td className="text-left px-3 text-xs text-slate-400">{r.complete ? 'Finished' : `So far (through ${r.until})`}</td>
                </tr>
              ))}
              {!clubRows.length && <tr><td colSpan={8} className="px-3 py-4 text-slate-400">No months counted for this club yet.</td></tr>}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="rounded-lg border border-slate-700 overflow-x-auto">
          <div className="px-3 py-2 text-xs text-slate-400 border-b border-slate-700">
            Finished months by group: clubs with leads, total leads and cost per lead. A first look only: the clubs counted change month to month, so the season pattern will compare each club with its own year.
          </div>
          <table className="w-full text-sm">
            <thead className="text-slate-400 text-xs">
              <tr className="text-right">
                <th className="text-left px-3 py-2">Month</th>
                {GROUPS.map(g => <th key={g} className="px-3" colSpan={3}>{g}</th>)}
              </tr>
              <tr className="text-right">
                <th />
                {GROUPS.map(g => [<th key={g + 'c'} className="px-3 font-normal">Clubs</th>, <th key={g + 'l'} className="px-3 font-normal">Leads</th>, <th key={g + 'p'} className="px-3 font-normal">CPL</th>])}
              </tr>
            </thead>
            <tbody>
              {groupMonths.map(([m, g]) => (
                <tr key={m} className="border-t border-slate-800 text-right text-slate-200">
                  <td className="text-left px-3 py-1.5">{monthLabel(m)}</td>
                  {GROUPS.map(k => [
                    <td key={k + 'c'} className="px-3 text-slate-400">{g[k].clubs || '—'}</td>,
                    <td key={k + 'l'} className="px-3">{g[k].clubs ? g[k].leads.toLocaleString('en-US') : '—'}</td>,
                    <td key={k + 'p'} className="px-3">{g[k].clubs ? cpl(g[k].spend, g[k].leads) : '—'}</td>,
                  ])}
                </tr>
              ))}
              {!groupMonths.length && <tr><td colSpan={10} className="px-3 py-4 text-slate-400">Nothing counted yet. Run the first full recount.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
