'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

interface Client { id: string; name: string }
interface Row {
  id: string; name: string;
  ghl: number | null; sheet: number | null;
  ghlByDay: Record<string, number>; sheetByDay: Record<string, number>;
  timezone: string | null; errors: string[];
}

const BATCH = 6;       // locations per request
const IN_FLIGHT = 2;   // requests at once
const MAX_DAY_COLUMNS = 14;

// Plain YYYY-MM-DD math (no timezones: the server already gave us "yesterday" in Eastern time).
const addDays = (d: string, n: number) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const weekday = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay(); // 0 Sun … 5 Fri
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

function presets(yesterday: string) {
  let fri = yesterday;
  while (weekday(fri) !== 5) fri = addDays(fri, -1);
  return [
    { key: 'since-fri', label: 'Since Friday', since: fri, until: yesterday },
    { key: 'yesterday', label: 'Yesterday', since: yesterday, until: yesterday },
    { key: 'last7', label: 'Last 7 days', since: addDays(yesterday, -6), until: yesterday },
    { key: 'month', label: 'This month', since: `${yesterday.slice(0, 7)}-01`, until: yesterday },
  ];
}

const diffOf = (r: Row) => (r.ghl !== null && r.sheet !== null ? r.ghl - r.sheet : null);

export default function LeadsCheckClient({ yesterday }: { yesterday: string }) {
  const ranges = useMemo(() => presets(yesterday), [yesterday]);
  const [since, setSince] = useState(ranges[0].since);
  const [until, setUntil] = useState(ranges[0].until);
  const [clients, setClients] = useState<Client[] | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [running, setRunning] = useState(false);
  const [checked, setChecked] = useState(0);
  const [ran, setRan] = useState<{ since: string; until: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlyDiff, setOnlyDiff] = useState(true);
  const runId = useRef(0);

  const run = useCallback(async (s: string, u: string, list: Client[]) => {
    const id = ++runId.current;
    setRunning(true); setRows([]); setChecked(0); setError(null); setRan({ since: s, until: u });
    const batches: string[][] = [];
    for (let i = 0; i < list.length; i += BATCH) batches.push(list.slice(i, i + BATCH).map(c => c.id));
    let next = 0;
    const worker = async () => {
      while (next < batches.length && runId.current === id) {
        const ids = batches[next++];
        try {
          const res = await fetch('/api/admin/leads-check', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ since: s, until: u, clientIds: ids }),
          });
          const json = await res.json();
          if (runId.current !== id) return;
          if (!res.ok) { setError(json.error || `Request failed (${res.status})`); }
          else setRows(prev => [...prev, ...(json.rows as Row[])]);
        } catch {
          if (runId.current === id) setError('Some locations could not be checked (network error).');
        }
        if (runId.current === id) setChecked(c => c + ids.length);
      }
    };
    await Promise.all(Array.from({ length: IN_FLIGHT }, worker));
    if (runId.current === id) setRunning(false);
  }, []);

  useEffect(() => {
    fetch('/api/admin/leads-check').then(r => r.json()).then(j => {
      const list: Client[] = j.clients || [];
      setClients(list);
      if (list.length) void run(ranges[0].since, ranges[0].until, list);
    }).catch(() => setError('Could not load the location list.'));
  }, [run, ranges]);

  const days = useMemo(() => {
    if (!ran) return [];
    const out: string[] = [];
    for (let d = ran.since; d <= ran.until && out.length <= MAX_DAY_COLUMNS; d = addDays(d, 1)) out.push(d);
    return out.length > MAX_DAY_COLUMNS ? [] : out;
  }, [ran]);

  const sorted = useMemo(() => [...rows].sort((a, b) => {
    const ea = a.errors.length ? 1 : 0, eb = b.errors.length ? 1 : 0;
    if (ea !== eb) return eb - ea;
    const da = Math.abs(diffOf(a) ?? 0), db = Math.abs(diffOf(b) ?? 0);
    if (da !== db) return db - da;
    return a.name.localeCompare(b.name);
  }), [rows]);
  const mismatched = sorted.filter(r => r.errors.length || diffOf(r) !== 0);
  const shown = onlyDiff ? mismatched : sorted;
  const matching = rows.length - mismatched.length;
  const errored = rows.filter(r => r.errors.length).length;
  const totalGhl = rows.reduce((s, r) => s + (r.ghl ?? 0), 0);
  const totalSheet = rows.reduce((s, r) => s + (r.sheet ?? 0), 0);

  const pick = (s: string, u: string) => { setSince(s); setUntil(u); };
  const activePreset = ranges.find(p => p.since === since && p.until === until)?.key;
  const canRun = !!clients?.length && since <= until && until <= yesterday;

  return (
    <div className="mt-5 space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
        <div className="flex flex-wrap gap-1.5">
          {ranges.map(p => (
            <button key={p.key} type="button" onClick={() => pick(p.since, p.until)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${activePreset === p.key ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}`}>
              {p.label}
            </button>
          ))}
        </div>
        <label className="text-xs text-slate-400">From
          <input type="date" value={since} max={yesterday} onChange={e => setSince(e.target.value)}
            className="ml-2 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-sm text-white" />
        </label>
        <label className="text-xs text-slate-400">To
          <input type="date" value={until} max={yesterday} onChange={e => setUntil(e.target.value)}
            className="ml-2 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-sm text-white" />
        </label>
        <button type="button" disabled={!canRun || running} onClick={() => clients && run(since, until, clients)}
          className="rounded-lg bg-blue-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50">
          {running ? 'Checking…' : 'Run check'}
        </button>
        <span className="text-xs text-slate-500">Yesterday (Eastern) = {dayLabel(yesterday)}</span>
      </div>

      {error && <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">{error}</p>}

      {ran && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
          <span className="text-slate-300">{dayLabel(ran.since)}{ran.since !== ran.until && <> – {dayLabel(ran.until)}</>}</span>
          {running && clients && <span className="text-slate-400">Checked {Math.min(checked, clients.length)} of {clients.length}…</span>}
          <span className="text-emerald-300">{matching} match</span>
          <span className="text-amber-300">{mismatched.length - errored} differ</span>
          {errored > 0 && <span className="text-red-300">{errored} couldn&apos;t be checked</span>}
          <span className="text-slate-400">All locations: GHL <span className="font-mono text-white">{totalGhl}</span> · Sheet <span className="font-mono text-white">{totalSheet}</span></span>
          <label className="ml-auto flex items-center gap-2 text-xs text-slate-400">
            <input type="checkbox" checked={onlyDiff} onChange={e => setOnlyDiff(e.target.checked)} /> Only differences
          </label>
        </div>
      )}

      {ran && (
        <div className="overflow-x-auto rounded-xl border border-slate-800">
          <table className="w-full text-sm">
            <thead className="bg-slate-900 text-[11px] uppercase tracking-wider text-slate-500">
              <tr>
                <th className="min-w-[150px] px-3 py-2 text-left">Location</th>
                <th className="px-3 py-2 text-right">GHL</th>
                <th className="px-3 py-2 text-right">Sheet</th>
                <th className="px-3 py-2 text-right">Diff</th>
                {days.map(d => <th key={d} className="px-2 py-2 text-center whitespace-nowrap">{dayLabel(d)}</th>)}
              </tr>
              {days.length > 0 && (
                <tr><th colSpan={4 + days.length} className="px-3 pb-2 text-left text-[10px] font-normal normal-case tracking-normal text-slate-600">Day cells are GHL / sheet; the ones that disagree are highlighted.</th></tr>
              )}
            </thead>
            <tbody className="divide-y divide-slate-800">
              {shown.length === 0 && (
                <tr><td colSpan={4 + days.length} className="px-3 py-6 text-center text-slate-500">
                  {running ? 'Checking…' : onlyDiff ? 'Every location matches for this range.' : 'No locations have both GHL and a leads sheet.'}
                </td></tr>
              )}
              {shown.map(r => {
                const diff = diffOf(r);
                return (
                  <tr key={r.id} className="hover:bg-slate-800/30">
                    <td className="px-3 py-2 text-white">
                      <a href={`/admin/clients/${r.id}`} className="hover:text-blue-300">{r.name}</a>
                      {r.errors.map(e => <div key={e} className="text-[11px] text-red-300">{e}</div>)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-slate-200">{r.ghl ?? '—'}</td>
                    <td className="px-3 py-2 text-right font-mono text-slate-200">{r.sheet ?? '—'}</td>
                    <td className={`px-3 py-2 text-right font-mono font-semibold ${diff === null ? 'text-slate-500' : diff === 0 ? 'text-emerald-400' : 'text-amber-300'}`}>
                      {diff === null ? '—' : diff > 0 ? `+${diff}` : diff}
                    </td>
                    {days.map(d => {
                      const g = r.ghlByDay[d] || 0, s = r.sheetByDay[d] || 0;
                      const off = r.ghl !== null && r.sheet !== null && g !== s;
                      return (
                        <td key={d} className={`px-2 py-2 text-center font-mono text-xs ${off ? 'bg-amber-500/10 text-amber-200' : 'text-slate-500'}`}>{g}/{s}</td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {ran && days.length === 0 && <p className="text-xs text-slate-500">Per-day columns show for ranges of {MAX_DAY_COLUMNS} days or fewer.</p>}
    </div>
  );
}
