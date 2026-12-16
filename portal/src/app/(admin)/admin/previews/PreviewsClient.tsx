'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

type RepairResult = 'fixed' | 'no_larger' | 'unavailable' | 'error';
interface Item {
  assetKey: string;
  type: 'image' | 'video';
  width: number;
  spend: number;
  spend30: number;
  active: boolean;
  lastAttempt: { result: RepairResult; at: string; widthAfter: number | null; by: string } | null;
}
interface Account { id: string; name: string }
type Tab = 'todo' | 'cant' | 'fixed' | 'all';

const BATCH = 4;
const STORE_KEY = 'previews.account';
const money = (n: number) => `$${n.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;

const RESULT_TEXT: Record<RepairResult, string> = {
  fixed: 'Fixed',
  no_larger: 'Meta has no larger copy (the original upload is this small)',
  unavailable: 'Meta no longer serves this creative',
  error: 'Fix failed — try again',
};

/** Which tab an item belongs in, from its latest repair attempt. */
function bucket(i: Item): Exclude<Tab, 'all'> {
  const r = i.lastAttempt?.result;
  if (r === 'fixed') return 'fixed';
  if (r === 'no_larger' || r === 'unavailable') return 'cant';
  return 'todo';
}

export default function PreviewsClient() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [account, setAccount] = useState('');
  const [items, setItems] = useState<Item[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('todo');
  const [runningOnly, setRunningOnly] = useState(false);
  const [withSpend, setWithSpend] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<{ done: number; total: number; fixed: number } | null>(null);
  const [bust, setBust] = useState<Record<string, number>>({});
  const stopRef = useRef(false);

  useEffect(() => {
    fetch('/api/admin/previews').then(r => r.json()).then(j => {
      setAccounts(j.accounts || []);
      let saved = '';
      try { saved = localStorage.getItem(STORE_KEY) || ''; } catch { /* storage unavailable */ }
      if (saved && (j.accounts || []).some((a: Account) => a.id === saved)) setAccount(saved);
    }).catch(() => setError('Could not load ad accounts.'));
  }, []);

  const load = useCallback(async (acct: string) => {
    if (!acct) { setItems(null); return; }
    setLoading(true); setError(''); setSelected(new Set());
    try {
      const r = await fetch(`/api/admin/previews?account=${encodeURIComponent(acct)}`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setItems(j.items);
    } catch (e) {
      setItems(null); setError(e instanceof Error ? e.message : 'Could not load previews.');
    } finally { setLoading(false); }
  }, []);

  useEffect(() => {
    load(account);
    try { if (account) localStorage.setItem(STORE_KEY, account); } catch { /* storage unavailable */ }
  }, [account, load]);

  const counts = useMemo(() => {
    const c = { todo: 0, cant: 0, fixed: 0, all: 0, blurry: 0, missing: 0, running: 0, spend30: 0 };
    for (const i of items || []) {
      c[bucket(i)]++; c.all++;
      if (bucket(i) === 'todo') {
        if (i.width === 0) c.missing++; else c.blurry++;
        if (i.active) c.running++;
        c.spend30 += i.spend30;
      }
    }
    return c;
  }, [items]);

  const shown = useMemo(() => (items || []).filter(i =>
    (tab === 'all' || bucket(i) === tab) &&
    (!runningOnly || i.active) &&
    (!withSpend || i.spend > 0 || i.active)
  ), [items, tab, runningOnly, withSpend]);

  const toggle = (k: string) => setSelected(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const allShownSelected = shown.length > 0 && shown.every(i => selected.has(i.assetKey));
  const selectShown = () => setSelected(allShownSelected ? new Set() : new Set(shown.map(i => i.assetKey)));

  async function fix(keys: string[]) {
    if (keys.length === 0 || progress) return;
    stopRef.current = false;
    let done = 0, fixed = 0;
    setProgress({ done, total: keys.length, fixed });
    for (let i = 0; i < keys.length && !stopRef.current; i += BATCH) {
      const batch = keys.slice(i, i + BATCH);
      try {
        const r = await fetch('/api/admin/previews/fix', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ account, assetKeys: batch }),
        });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
        const now = new Date().toISOString();
        const byKey = new Map<string, { result: RepairResult; widthAfter: number | null }>(
          (j.results || []).map((x: { assetKey: string; result: RepairResult; widthAfter: number | null }) => [x.assetKey, x]));
        setItems(prev => (prev || []).map(it => {
          const res = byKey.get(it.assetKey);
          if (!res) return it;
          return {
            ...it,
            width: res.result === 'fixed' && res.widthAfter ? res.widthAfter : it.width,
            lastAttempt: { result: res.result, at: now, widthAfter: res.widthAfter, by: 'you' },
          };
        }));
        const stamp = Date.now();
        setBust(b => { const n = { ...b }; for (const k of batch) n[k] = stamp; return n; });
        fixed += Array.from(byKey.values()).filter(x => x.result === 'fixed').length;
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Fix request failed.');
        break;
      }
      done += batch.length;
      setProgress({ done, total: keys.length, fixed });
    }
    setSelected(new Set());
    setProgress(null);
  }

  const accountLabel = (a: Account) => (a.name ? `${a.name} (${a.id})` : a.id);

  return (
    <div className="mt-5">
      <div className="flex flex-wrap items-center gap-3">
        <select value={account} onChange={e => setAccount(e.target.value)} disabled={!!progress}
          className="min-w-[18rem] rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white">
          <option value="">Choose an ad account…</option>
          {accounts.map(a => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
        </select>
        {account && <button type="button" onClick={() => load(account)} disabled={loading || !!progress}
          className="rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-300 hover:text-white disabled:opacity-50">Refresh</button>}
        {loading && <span className="text-sm text-slate-400">Checking previews… (big accounts take a few seconds)</span>}
      </div>

      {error && <p className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">{error}</p>}

      {items && (
        <>
          <div className="mt-4 flex flex-wrap gap-2 text-xs font-semibold">
            <span className="rounded-full bg-amber-500/15 px-2.5 py-1 text-amber-300">{counts.blurry} blurry</span>
            <span className="rounded-full bg-slate-700/60 px-2.5 py-1 text-slate-300">{counts.missing} missing</span>
            <span className="rounded-full bg-blue-500/15 px-2.5 py-1 text-blue-300">{counts.running} on running ads</span>
            <span className="rounded-full bg-slate-800 px-2.5 py-1 text-slate-300">{money(counts.spend30)} spend in the last 30 days</span>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2 border-b border-slate-800 pb-3">
            {([['todo', 'To fix'], ['cant', "Can't be fixed"], ['fixed', 'Fixed just now'], ['all', 'All']] as [Tab, string][]).map(([k, label]) => (
              <button key={k} type="button" onClick={() => setTab(k)}
                className={`rounded-lg px-3 py-1.5 text-sm ${tab === k ? 'bg-slate-800 text-white font-medium' : 'text-slate-400 hover:text-white'}`}>
                {label} <span className="text-slate-500">{counts[k]}</span>
              </button>
            ))}
            <span className="mx-2 h-5 w-px bg-slate-800" />
            <label className="flex items-center gap-1.5 text-sm text-slate-300">
              <input type="checkbox" checked={runningOnly} onChange={e => setRunningOnly(e.target.checked)} /> Running ads only
            </label>
            <label className="flex items-center gap-1.5 text-sm text-slate-300">
              <input type="checkbox" checked={withSpend} onChange={e => setWithSpend(e.target.checked)} /> Has spend
            </label>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button type="button" onClick={selectShown} disabled={!!progress || shown.length === 0}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-slate-300 hover:text-white disabled:opacity-50">
              {allShownSelected ? 'Clear selection' : `Select all ${shown.length} shown`}
            </button>
            <button type="button" onClick={() => fix(shown.filter(i => selected.has(i.assetKey)).map(i => i.assetKey))}
              disabled={!!progress || !shown.some(i => selected.has(i.assetKey))}
              className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-40">
              Fix selected ({shown.filter(i => selected.has(i.assetKey)).length})
            </button>
            {progress && (
              <div className="flex items-center gap-3 text-sm text-slate-300">
                <div className="h-2 w-48 overflow-hidden rounded-full bg-slate-800">
                  <div className="h-full bg-blue-500 transition-all" style={{ width: `${(progress.done / progress.total) * 100}%` }} />
                </div>
                Fixing {progress.done}/{progress.total} · {progress.fixed} fixed
                <button type="button" onClick={() => { stopRef.current = true; }} className="text-slate-400 underline hover:text-white">Stop</button>
              </div>
            )}
          </div>

          {shown.length === 0 ? (
            <p className="mt-8 text-sm text-slate-400">
              {tab === 'todo' ? 'Nothing to fix here with these filters.' : 'Nothing in this list.'}
            </p>
          ) : (
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
              {shown.map(i => {
                const sel = selected.has(i.assetKey);
                const last = i.lastAttempt;
                return (
                  <div key={i.assetKey}
                    className={`overflow-hidden rounded-xl border bg-slate-900 ${sel ? 'border-blue-500' : 'border-slate-800'}`}>
                    <button type="button" onClick={() => toggle(i.assetKey)} disabled={!!progress}
                      className="relative block aspect-square w-full bg-slate-950" title={sel ? 'Selected' : 'Click to select'}>
                      {i.width > 0 ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img alt="" className="h-full w-full object-cover"
                          src={`/api/admin/previews/thumb?account=${account}&key=${encodeURIComponent(i.assetKey)}${bust[i.assetKey] ? `&v=${bust[i.assetKey]}` : ''}`} />
                      ) : (
                        <span className="flex h-full items-center justify-center text-xs text-slate-500">No preview stored</span>
                      )}
                      <span className={`absolute left-2 top-2 rounded-md px-1.5 py-0.5 text-[11px] font-bold ${i.width === 0 ? 'bg-slate-700 text-slate-200' : i.width >= 600 ? 'bg-emerald-600 text-white' : i.width < 200 ? 'bg-red-600 text-white' : 'bg-amber-500 text-black'}`}>
                        {i.width === 0 ? 'missing' : `${i.width}px`}
                      </span>
                      <span className={`absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded border text-xs ${sel ? 'border-blue-400 bg-blue-500 text-white' : 'border-slate-500 bg-slate-900/70 text-transparent'}`}>✓</span>
                    </button>
                    <div className="space-y-1 p-2.5 text-xs">
                      <div className="flex items-center gap-1.5">
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">{i.type}</span>
                        {i.active && <span className="rounded bg-blue-500/15 px-1.5 py-0.5 text-blue-300">running</span>}
                      </div>
                      <p className="text-slate-300">{money(i.spend30)} <span className="text-slate-500">30d</span> · {money(i.spend)} <span className="text-slate-500">all-time</span></p>
                      <p className="truncate font-mono text-[10px] text-slate-600" title={i.assetKey}>{i.assetKey}</p>
                      {last && (
                        <p className={last.result === 'fixed' ? 'text-emerald-300' : last.result === 'error' ? 'text-red-300' : 'text-slate-400'}
                          title={`${new Date(last.at).toLocaleString()}${last.by ? ` · ${last.by}` : ''}`}>
                          {RESULT_TEXT[last.result]}{last.result === 'fixed' && last.widthAfter ? ` → ${last.widthAfter}px` : ''}
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
