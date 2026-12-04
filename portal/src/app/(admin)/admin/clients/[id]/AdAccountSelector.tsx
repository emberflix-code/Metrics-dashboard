'use client';

import { useState } from 'react';

interface AgencyAccount {
  id: string;
  name: string;
  bmLabel?: string;
}

interface Props {
  clientId: string;
  agencyAccounts: AgencyAccount[];
  currentAccountIds: string[];
}

export default function AdAccountSelector({ clientId, agencyAccounts, currentAccountIds }: Props) {
  const [selected, setSelected] = useState<Set<string>>(new Set(currentAccountIds));
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState('');
  const [saved, setSaved] = useState<Set<string>>(new Set(currentAccountIds));
  const [search, setSearch] = useState('');
  const [onlySelected, setOnlySelected] = useState(false);

  function toggle(id: string) {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) { next.delete(id); } else { next.add(id); }
      return next;
    });
  }

  async function handleSave() {
    setStatus('saving');
    setErrorMsg('');
    try {
      const res = await fetch(`/api/admin/clients/${clientId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ad_account_ids: Array.from(selected) }),
      });
      const data = await res.json();
      if (!res.ok) { setErrorMsg(data.error || 'Failed to save'); setStatus('error'); return; }
      setSaved(new Set(selected));
      setStatus('saved');
      setTimeout(() => setStatus('idle'), 2000);
    } catch {
      setErrorMsg('Network error');
      setStatus('error');
    }
  }

  if (agencyAccounts.length === 0) {
    return (
      <p className="text-sm text-slate-500">
        No ad accounts configured yet. Add them in{' '}
        <a href="/admin/settings" className="text-blue-400 hover:text-blue-300 underline">Agency Settings</a>.
      </p>
    );
  }

  const q = search.trim().toLowerCase().replace(/^act_/, '');
  const visible = agencyAccounts.filter(a =>
    (!onlySelected || selected.has(a.id)) && (!q || a.id.includes(q) || a.name.toLowerCase().includes(q) || (a.bmLabel || '').toLowerCase().includes(q)));
  const dirty = selected.size !== saved.size || Array.from(selected).some(id => !saved.has(id));
  const selectedAccounts = agencyAccounts.filter(a => selected.has(a.id));
  const unknownIds = Array.from(selected).filter(id => !agencyAccounts.some(a => a.id === id));

  return (
    <div className="space-y-3">
      {/* What's assigned now, removable */}
      <div className="flex flex-wrap gap-1.5">
        {selectedAccounts.length === 0 && unknownIds.length === 0 && <span className="text-xs text-amber-300">No accounts assigned — the dashboard shows no Meta data.</span>}
        {selectedAccounts.map(a => (
          <span key={a.id} className="inline-flex items-center gap-1 text-xs pl-2 pr-1 py-0.5 rounded-full bg-blue-500/15 text-blue-200 border border-blue-500/20">
            {a.name || `act_${a.id}`} <span className="font-mono text-blue-300/60">{a.id}</span>
            <button type="button" onClick={() => toggle(a.id)} className="px-1 text-blue-300/70 hover:text-white" aria-label={`Remove ${a.name || a.id}`}>×</button>
          </span>
        ))}
        {unknownIds.map(id => (
          <span key={id} className="inline-flex items-center gap-1 text-xs pl-2 pr-1 py-0.5 rounded-full bg-rose-500/15 text-rose-200 border border-rose-500/20" title="Not in any connected BM">
            act_{id} (not in a BM)
            <button type="button" onClick={() => toggle(id)} className="px-1 hover:text-white" aria-label={`Remove ${id}`}>×</button>
          </span>
        ))}
      </div>

      <div className="bg-slate-800 border border-slate-700 rounded-lg">
        <div className="px-3 py-2 flex flex-wrap items-center gap-2 border-b border-slate-700/50">
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search account name, ID or BM…"
            className="flex-1 min-w-[180px] h-8 bg-slate-900 border border-slate-700 focus:border-blue-500 rounded-md px-2.5 text-sm text-white placeholder-slate-500 outline-none" />
          <label className="flex items-center gap-1.5 text-xs text-slate-400 cursor-pointer">
            <input type="checkbox" checked={onlySelected} onChange={e => setOnlySelected(e.target.checked)} className="accent-blue-500" /> Selected only
          </label>
          <span className="text-xs text-slate-500">{selected.size} of {agencyAccounts.length}</span>
          <button type="button" onClick={() => setSelected(new Set())} className="text-xs text-slate-400 hover:text-white">Clear</button>
        </div>
        <div className="max-h-80 overflow-y-auto">
        {visible.length === 0 && <p className="px-3 py-4 text-sm text-slate-500">No accounts match.</p>}
        {(() => {
          // Group accounts by BM label so admins can see which BM owns each.
          const groups: Record<string, AgencyAccount[]> = {};
          for (const acc of visible) {
            const key = acc.bmLabel || 'Default';
            (groups[key] ||= []).push(acc);
          }
          return Object.entries(groups).map(([bmLabel, accs]) => (
            <div key={bmLabel}>
              {Object.keys(groups).length > 1 && (
                <div className="px-3 py-1.5 bg-slate-800/60 text-[10px] font-semibold text-slate-500 uppercase tracking-wider">{bmLabel}</div>
              )}
              {accs.map(acc => (
                <label key={acc.id} className="flex items-center gap-3 px-3 py-2.5 cursor-pointer hover:bg-slate-700/30 border-t border-slate-700/50 first:border-t-0">
                  <input
                    type="checkbox"
                    checked={selected.has(acc.id)}
                    onChange={() => toggle(acc.id)}
                    className="accent-blue-500"
                  />
                  <div className="flex-1 min-w-0">
                    {acc.name && <p className="text-sm text-white">{acc.name}</p>}
                    <p className={`font-mono ${acc.name ? 'text-xs text-slate-400' : 'text-sm text-slate-200'}`}>act_{acc.id}</p>
                  </div>
                </label>
              ))}
            </div>
          ));
        })()}
        </div>
      </div>

      {errorMsg && (
        <p className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{errorMsg}</p>
      )}
      {status === 'saved' && (
        <p className="text-sm text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-3 py-2">Saved</p>
      )}

      <div className="flex items-center gap-3">
        <button
          onClick={handleSave}
          disabled={status === 'saving' || !dirty}
          className="bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm font-semibold px-4 py-2 rounded-lg transition-colors"
        >
          {status === 'saving' ? 'Saving...' : 'Save Ad Accounts'}
        </button>
        {dirty && <span className="text-xs text-amber-300">Unsaved changes</span>}
      </div>
    </div>
  );
}
