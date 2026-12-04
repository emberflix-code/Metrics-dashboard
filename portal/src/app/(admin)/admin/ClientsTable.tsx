'use client';

import { useEffect, useMemo, useState } from 'react';

export interface AdminClientRow {
  id: string;
  name: string;
  active: boolean;
  isRollup: boolean;
  marketingType: string;
  coach: string;
  campaignFilter: string;
  accounts: { id: string; name: string }[];
  google: boolean;
  dataSource: string;
  leadsSource: string;
  ghl: boolean;
  createdAt: string;
  launchDate: string;
  emails: string;
  /** Stalest own Meta account's cached-through day (cached clients only). */
  metaThrough: string;
}

type Status = 'active' | 'inactive' | 'all';
type Sort = 'name' | 'newest' | 'launch';
interface Filters { q: string; status: Status; type: string; coach: string; platform: string; sort: Sort }
const DEFAULTS: Filters = { q: '', status: 'active', type: '', coach: '', platform: '', sort: 'name' };
const STORE_KEY = 'gmn_admin_clients_filters';

const yesterdayEt = () => {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const d = new Date(p + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10);
};

export default function ClientsTable({ clients }: { clients: AdminClientRow[] }) {
  const [f, setF] = useState<Filters>(DEFAULTS);
  const [loaded, setLoaded] = useState(false);
  // Filters survive a visit to a client and back.
  useEffect(() => {
    try { const s = localStorage.getItem(STORE_KEY); if (s) setF({ ...DEFAULTS, ...JSON.parse(s) }); } catch {}
    setLoaded(true);
  }, []);
  useEffect(() => { if (loaded) try { localStorage.setItem(STORE_KEY, JSON.stringify(f)); } catch {} }, [f, loaded]);
  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => setF(s => ({ ...s, [k]: v }));

  const types = useMemo(() => Array.from(new Set(clients.map(c => c.marketingType).filter(Boolean))).sort(), [clients]);
  const coaches = useMemo(() => Array.from(new Set(clients.flatMap(c => c.coach.split(',').map(s => s.trim())).filter(Boolean))).sort(), [clients]);
  const counts = useMemo(() => ({ active: clients.filter(c => c.active).length, inactive: clients.filter(c => !c.active).length, all: clients.length }), [clients]);
  const yday = useMemo(yesterdayEt, []);

  const shown = useMemo(() => {
    const q = f.q.trim().toLowerCase();
    const out = clients.filter(c => {
      if (f.status === 'active' && !c.active) return false;
      if (f.status === 'inactive' && c.active) return false;
      if (f.type && (f.type === '(none)' ? c.marketingType !== '' : c.marketingType !== f.type)) return false;
      if (f.coach && !c.coach.split(',').map(s => s.trim().toLowerCase()).includes(f.coach.toLowerCase())) return false;
      if (f.platform === 'meta' && !c.accounts.length) return false;
      if (f.platform === 'google' && !c.google) return false;
      if (f.platform === 'ghl' && !c.ghl) return false;
      if (f.platform === 'no_ghl' && c.ghl) return false;
      if (f.platform === 'rollup' && !c.isRollup) return false;
      if (!q) return true;
      return [c.name, c.emails, c.campaignFilter, c.coach, c.marketingType, ...c.accounts.flatMap(a => [a.id, a.name])]
        .some(v => v.toLowerCase().includes(q));
    });
    const by: Record<Sort, (a: AdminClientRow, b: AdminClientRow) => number> = {
      name: (a, b) => a.name.localeCompare(b.name),
      newest: (a, b) => b.createdAt.localeCompare(a.createdAt),
      launch: (a, b) => (b.launchDate || '').localeCompare(a.launchDate || '') || a.name.localeCompare(b.name),
    };
    return out.sort(by[f.sort]);
  }, [clients, f]);

  const filtered = f.q || f.type || f.coach || f.platform;
  const select = 'h-9 max-w-[170px] bg-slate-900 border border-slate-700 hover:border-slate-500 rounded-lg px-2.5 text-sm text-slate-200 outline-none focus:border-blue-500';

  return (
    <div>
      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <svg className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0z" /></svg>
          <input value={f.q} onChange={e => set('q', e.target.value)} placeholder="Search name, login, campaign filter, ad account…" autoFocus
            className="w-full h-9 bg-slate-900 border border-slate-700 hover:border-slate-500 focus:border-blue-500 rounded-lg pl-9 pr-8 text-sm text-white placeholder-slate-500 outline-none" />
          {f.q && <button type="button" onClick={() => set('q', '')} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white" aria-label="Clear search">×</button>}
        </div>
        <div className="inline-flex h-9 rounded-lg border border-slate-700 p-0.5 bg-slate-900" role="tablist" aria-label="Status">
          {(['active', 'inactive', 'all'] as Status[]).map(s => (
            <button key={s} type="button" role="tab" aria-selected={f.status === s} onClick={() => set('status', s)}
              className={`px-3 text-sm rounded-md capitalize ${f.status === s ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'}`}>
              {s} <span className="text-xs text-slate-500">{counts[s]}</span>
            </button>
          ))}
        </div>
        <select aria-label="Marketing type" value={f.type} onChange={e => set('type', e.target.value)} className={select}>
          <option value="">All types</option>
          {types.map(t => <option key={t} value={t}>{t}</option>)}
          <option value="(none)">(no type)</option>
        </select>
        <select aria-label="Coach" value={f.coach} onChange={e => set('coach', e.target.value)} className={select}>
          <option value="">All coaches</option>
          {coaches.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <select aria-label="Platform" value={f.platform} onChange={e => set('platform', e.target.value)} className={select}>
          <option value="">Any platform</option>
          <option value="meta">Has Meta</option>
          <option value="google">Has Google Ads</option>
          <option value="ghl">GHL connected</option>
          <option value="no_ghl">GHL not connected</option>
          <option value="rollup">Rollups only</option>
        </select>
        <select aria-label="Sort" value={f.sort} onChange={e => set('sort', e.target.value as Sort)} className={select}>
          <option value="name">Sort: Name</option>
          <option value="newest">Sort: Newest</option>
          <option value="launch">Sort: Launch date</option>
        </select>
        {filtered && <button type="button" onClick={() => setF(s => ({ ...DEFAULTS, status: s.status, sort: s.sort }))} className="h-9 px-2 text-sm text-slate-400 hover:text-white">Clear filters</button>}
        <span className="ml-auto text-xs text-slate-500">{shown.length} of {counts[f.status]}</span>
      </div>

      {/* table */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-slate-900 z-10">
            <tr className="border-b border-slate-800 text-left text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
              <th className="px-4 py-2.5">Client</th>
              <th className="px-3 py-2.5">Type</th>
              <th className="px-3 py-2.5">Coach</th>
              <th className="px-3 py-2.5">Platforms</th>
              <th className="px-3 py-2.5">Campaign filter</th>
              <th className="px-3 py-2.5" title="Meta data cached through (stalest of the client's own accounts)">Meta data</th>
              <th className="px-3 py-2.5 w-8"><span className="sr-only">Open</span></th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr><td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                {clients.length === 0 ? 'No clients yet. Create your first client.' : 'No clients match these filters.'}
              </td></tr>
            )}
            {shown.map(c => {
              const href = `/admin/clients/${c.id}`;
              const stale = c.metaThrough && c.metaThrough < yday;
              return (
                <tr key={c.id} onClick={e => { if (!(e.target as HTMLElement).closest('a')) window.location.href = href; }}
                  className="border-b border-slate-800/50 last:border-0 hover:bg-slate-800/40 cursor-pointer">
                  <td className="px-4 py-2.5 max-w-[320px]">
                    <div className="flex items-center gap-2">
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${c.active ? 'bg-emerald-400' : 'bg-slate-600'}`} title={c.active ? 'Active' : 'Inactive'} />
                      <a href={href} className="font-medium text-white hover:text-blue-300 truncate">{c.name}</a>
                      {c.isRollup && <span className="shrink-0 text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-300">Rollup</span>}
                    </div>
                    <p className="text-xs text-slate-500 truncate pl-3.5" title={c.emails}>{c.emails || 'no login'}</p>
                  </td>
                  <td className="px-3 py-2.5 text-xs text-slate-300 whitespace-nowrap">{c.marketingType || <span className="text-slate-600">—</span>}</td>
                  <td className="px-3 py-2.5 text-xs text-slate-300">{c.coach || <span className="text-amber-400/80">No coach</span>}</td>
                  <td className="px-3 py-2.5">
                    <div className="flex flex-wrap gap-1">
                      {c.accounts.length > 0 && (
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300 whitespace-nowrap"
                          title={c.accounts.map(a => `${a.name || 'act'} (${a.id})`).join('\n')}>
                          Meta · {c.accounts.length}
                        </span>
                      )}
                      {c.google && <span className="text-[11px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300">Google</span>}
                      {c.ghl && <span className="text-[11px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">GHL</span>}
                      {!c.accounts.length && !c.google && !c.ghl && <span className="text-xs text-slate-600">—</span>}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 max-w-[260px]">
                    {c.campaignFilter
                      ? <code className="block truncate text-xs bg-slate-800 text-blue-300 px-2 py-0.5 rounded" title={c.campaignFilter}>{c.campaignFilter}</code>
                      : <span className="text-xs text-slate-600">all campaigns</span>}
                  </td>
                  <td className="px-3 py-2.5 text-xs whitespace-nowrap">
                    {!c.accounts.length ? <span className="text-slate-600">—</span>
                      : c.dataSource !== 'cached' ? <span className="text-amber-300">Live</span>
                      : c.metaThrough ? <span className={stale ? 'text-rose-300' : 'text-slate-400'} title={stale ? 'Cache is behind yesterday' : 'Cache is up to date'}>through {c.metaThrough.slice(5)}</span>
                      : <span className="text-slate-500">Cached</span>}
                  </td>
                  <td className="px-3 py-2.5 text-slate-600">›</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
