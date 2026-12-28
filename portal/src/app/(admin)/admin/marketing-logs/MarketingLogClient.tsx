'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import type { LogRow, LogResult } from '@/lib/marketingLog';
import { CATEGORY_LABEL, type ChangeCategory } from '@/lib/metaActivityFormat';

interface ClientOpt { id: string; name: string; rollup: boolean; shows: boolean }
interface Initial { preset: string; since: string; until: string; client: string; marketer: string; review: boolean }
interface Resp extends LogResult {
  range: { preset: string; since: string; until: string };
  marketers: { value: string; label: string; linked: boolean }[];
  lastRunAt: string | null;
  canPublish: boolean; canMap: boolean; seeAll: boolean; canClients?: boolean;
}
interface ActorRow { actorId: string; actorName: string; userId: string | null; userEmail: string | null; kind: string; events: number; lastSeen: string | null; apps: string[] }

const PRESETS: [string, string][] = [
  ['today', 'Today'], ['yesterday', 'Yesterday'], ['7', 'Last 7 days'], ['14', 'Last 14 days'], ['30', 'Last 30 days'],
  ['90', 'Last 90 days'], ['this_month', 'This month'], ['last_month', 'Last month'], ['custom', 'Custom…'],
];
const CATS = Object.keys(CATEGORY_LABEL) as ChangeCategory[];
const CAT_CLS: Record<ChangeCategory, string> = {
  budget: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30',
  status: 'bg-sky-500/10 text-sky-300 border-sky-500/30',
  targeting: 'bg-amber-500/10 text-amber-300 border-amber-500/30',
  creative: 'bg-fuchsia-500/10 text-fuchsia-300 border-fuchsia-500/30',
  build: 'bg-blue-500/10 text-blue-300 border-blue-500/30',
  bidding: 'bg-violet-500/10 text-violet-300 border-violet-500/30',
  name: 'bg-slate-700/40 text-slate-300 border-slate-600',
  access: 'bg-red-500/10 text-red-300 border-red-500/30',
  audience: 'bg-teal-500/10 text-teal-300 border-teal-500/30',
  other: 'bg-slate-700/40 text-slate-300 border-slate-600',
};
const rowKey = (r: LogRow) => `${r.accountId}:${r.eventKey}`;
const fmtTime = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const tzName = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return 'local time'; } })();
const csvCell = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export default function MarketingLogClient({ clients, initial }: { clients: ClientOpt[]; initial: Initial }) {
  const [preset, setPreset] = useState(initial.preset);
  const [since, setSince] = useState(initial.since);
  const [until, setUntil] = useState(initial.until);
  const [client, setClient] = useState(initial.client);
  const [marketer, setMarketer] = useState(initial.marketer);
  const [cats, setCats] = useState<Set<ChangeCategory>>(new Set());
  const [search, setSearch] = useState('');
  const [minor, setMinor] = useState(false);
  const [review, setReview] = useState(initial.review);
  const [data, setData] = useState<Resp | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshMsg, setRefreshMsg] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [approving, setApproving] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [noting, setNoting] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [showPeople, setShowPeople] = useState(false);
  const [diffOpen, setDiffOpen] = useState<Set<string>>(new Set());
  const toggleDiff = (k: string) => setDiffOpen(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const [zoom, setZoom] = useState<string | null>(null);
  const [bulkOpen, setBulkOpen] = useState<Set<string>>(new Set());
  const toggleBulk = (k: string) => setBulkOpen(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const [groupBulk, setGroupBulk] = useState(true);
  const [onlyFlagged, setOnlyFlagged] = useState(false);

  const qs = useMemo(() => {
    const p = new URLSearchParams();
    p.set('preset', preset);
    if (preset === 'custom' && since && until) { p.set('since', since); p.set('until', until); }
    if (client) p.set('client', client);
    if (marketer) p.set('marketer', marketer);
    if (cats.size) p.set('categories', Array.from(cats).join(','));
    if (search.trim()) p.set('q', search.trim());
    if (minor) p.set('minor', '1');
    if (review) p.set('review', '1');
    return p.toString();
  }, [preset, since, until, client, marketer, cats, search, minor, review]);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const res = await fetch(`/api/marketer/log?${qs}`, { cache: 'no-store' });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      setData(j); setSelected(new Set());
      // Keep the URL shareable without a navigation.
      const keep = new URLSearchParams(qs); keep.delete('q'); keep.delete('categories'); keep.delete('minor');
      window.history.replaceState(null, '', `/admin/marketing-logs?${keep.toString()}`);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }, [qs]);
  useEffect(() => { const t = setTimeout(load, search ? 300 : 0); return () => clearTimeout(t); }, [load, search]);

  async function refresh() {
    setRefreshMsg('Reading the Meta activity logs…');
    try {
      const res = await fetch('/api/marketer/log/refresh', { method: 'POST' });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      setRefreshMsg(j.skipped ? `Already refreshed at ${fmtTime(j.lastRunAt)} — try again in a few minutes.` : `Refreshed ${j.done} of ${j.accounts} accounts: ${j.inserted} new change${j.inserted === 1 ? '' : 's'}${j.errors ? `, ${j.errors} account error(s)` : ''}.`);
      if (!j.skipped) load();
    } catch (e) { setRefreshMsg(e instanceof Error ? e.message : String(e)); }
  }

  async function decide(items: { r: LogRow; decision: 'approved' | 'internal' | 'clear'; text?: string }[]) {
    setBusy(true); setError(null);
    try {
      const res = await fetch('/api/marketer/log/decide', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: items.map(({ r, decision, text }) => ({ accountId: r.accountId, eventKey: r.eventKey, clientId: r.clientId, decision, clientText: text })) }),
      });
      const j = await res.json().catch(() => ({}));
      const failed = (j.results ?? []).filter((x: { ok: boolean }) => !x.ok);
      if (!res.ok && !j.results) throw new Error(j.error || `HTTP ${res.status}`);
      if (failed.length) setError(`${failed.length} not saved: ${failed[0].error}`);
      setApproving(null);
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  async function saveNote(r: LogRow) {
    setBusy(true);
    try {
      const res = await fetch('/api/marketer/log/note', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: r.accountId, eventKey: r.eventKey, note: noteDraft }),
      });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || `HTTP ${res.status}`); }
      setNoting(null);
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  function exportCsv() {
    if (!data) return;
    const head = ['Time (UTC)', 'Marketer', 'Meta person', 'Tool', 'Client', 'Campaign', 'Level', 'Object', 'Type', 'Change', 'Note', 'Client decision', 'Client wording', 'Possible mistake'];
    const lines = [head.join(',')].concat(data.rows.map(r => [
      r.time, r.marketerEmail ?? '', r.actorName, r.app, r.clientName ?? '', r.campaignName ?? '', r.level, r.objectName, CATEGORY_LABEL[r.category], r.text, r.note ?? '', r.decision ?? '', r.clientText ?? '', (r.flags ?? []).map(f => `${f.text}${f.fixed ? ` (${f.fixed})` : f.later ? ` (${f.later})` : ''}`).join(' | '),
    ].map(csvCell).join(',')));
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `marketing-log-${data.range.since}-to-${data.range.until}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const reviewable = (r: LogRow) => !!data?.canPublish && !!r.clientId && r.clientShows && !r.decision;
  const selectedRows = rows.filter(r => selected.has(rowKey(r)));
  const toggleCat = (c: ChangeCategory) => setCats(s => { const n = new Set(s); if (n.has(c)) n.delete(c); else n.add(c); return n; });
  const toggleSel = (r: LogRow) => setSelected(s => { const n = new Set(s); const k = rowKey(r); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const clientOpt = clients.find(c => c.id === client);
  const flaggedCount = useMemo(() => rows.filter(r => openFlags(r.flags).length).length, [rows]);
  const shownRows = useMemo(() => (onlyFlagged ? rows.filter(r => r.flags?.length) : rows), [rows, onlyFlagged]);
  const days = useMemo(() => groupByDay(shownRows, groupBulk), [shownRows, groupBulk]);
  const catCounts = useMemo(() => { const m: Partial<Record<ChangeCategory, number>> = {}; for (const r of rows) m[r.category] = (m[r.category] ?? 0) + 1; return m; }, [rows]);
  const filtersOn = !!client || !!marketer || cats.size > 0 || !!search.trim() || minor || review || onlyFlagged;
  const resetFilters = () => { setClient(''); setMarketer(''); setCats(new Set()); setSearch(''); setMinor(false); setReview(false); setOnlyFlagged(false); };

  const COLS = data?.canPublish ? 6 : 4;

  function renderRow(r: LogRow, nested = false) {
    const k = rowKey(r);
    return (
      <Fragment key={k}>
        <tr className={`border-t border-slate-800/70 align-top hover:bg-slate-900/40 ${r.minor ? 'opacity-60' : ''} ${nested ? 'bg-slate-950/40' : ''} ${flagTint(r.flags)}`}>
          {data?.canPublish && (
            <td className="px-2 py-2.5 text-center">
              {reviewable(r) && <input type="checkbox" checked={selected.has(k)} onChange={() => toggleSel(r)} aria-label="Select change" />}
            </td>
          )}
          <td className={`px-3 py-2.5 text-xs text-slate-400 whitespace-nowrap ${nested ? 'pl-6' : ''}`}>{fmtClock(r.time)}</td>
          <td className="px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={`rounded-full border px-1.5 text-[10px] ${CAT_CLS[r.category]}`}>{CATEGORY_LABEL[r.category]}</span>
              <span className="text-slate-100 break-words"><ChangeText text={r.text} /></span>
            </div>
            <Context r={r} canClients={!!data?.canClients} hideObject={false} />
            <Flags flags={r.flags} />
            {isLibrary(r) && <div className="mt-1.5"><LibraryThumb accountId={r.accountId} eventKey={r.eventKey} onZoom={setZoom} /></div>}
            {r.eventType === 'update_ad_creative' && (
              <button type="button" onClick={() => toggleDiff(k)} className="mt-1 text-[11px] text-fuchsia-300 hover:underline">
                {diffOpen.has(k) ? '▾ Hide what changed' : '▸ What was removed / added'}
              </button>
            )}
          </td>
          <td className="px-3 py-2.5"><Who r={r} /></td>
          <td className="px-3 py-2.5 text-xs">
            {noting === k ? (
              <div className="space-y-1">
                <textarea value={noteDraft} onChange={e => setNoteDraft(e.target.value)} rows={2} maxLength={2000} autoFocus
                  className="w-full rounded border border-slate-700 bg-slate-800 px-1.5 py-1 text-xs text-white" placeholder="Why, or who ran it (internal)" />
                <div className="flex gap-2">
                  <button type="button" disabled={busy} onClick={() => saveNote(r)} className="text-blue-400 hover:underline">Save</button>
                  <button type="button" onClick={() => setNoting(null)} className="text-slate-500 hover:underline">Cancel</button>
                </div>
              </div>
            ) : (
              <button type="button" onClick={() => { setNoting(k); setNoteDraft(r.note ?? ''); }} className="text-left">
                {r.note ? <span className="text-slate-300">{r.note}<span className="block text-[10px] text-slate-500">{r.noteBy}</span></span> : <span className="text-slate-600 hover:text-slate-400">+ note</span>}
              </button>
            )}
          </td>
          {data?.canPublish && (
            <td className="px-3 py-2.5 text-xs">
              {!r.clientId ? <span className="text-slate-600">—</span>
                : r.decision === 'approved' ? (
                  <div>
                    <span className="text-emerald-300">“{r.clientText}”</span>
                    <div className="text-[10px] text-slate-500">
                      approved{r.decidedBy ? ` by ${r.decidedBy}` : ''}{!r.clientShows && ' · switch off, not visible yet'} ·{' '}
                      <button type="button" disabled={busy} onClick={() => decide([{ r, decision: 'clear' }])} className="text-red-300 hover:underline">un-publish</button>
                    </div>
                  </div>
                ) : r.decision === 'internal' ? (
                  <span className="text-slate-500">Kept internal · <button type="button" disabled={busy} onClick={() => decide([{ r, decision: 'clear' }])} className="hover:underline">undo</button></span>
                ) : !r.clientShows ? (
                  <span className="text-slate-600" title="Turn on “Show approved changes” in the client's settings to review changes for them">Switch off — not shown</span>
                ) : (
                  <div className="flex gap-2">
                    <button type="button" disabled={busy} onClick={() => { setApproving(k); setDraft(r.suggestedClientText); }} className="text-emerald-300 hover:underline">Approve…</button>
                    <button type="button" disabled={busy} onClick={() => decide([{ r, decision: 'internal' }])} className="text-slate-400 hover:underline">Keep internal</button>
                  </div>
                )}
            </td>
          )}
        </tr>
        {diffOpen.has(k) && (
          <tr className="bg-slate-950/60">
            <td colSpan={COLS} className="px-3 pb-3 pt-1"><CreativeDiffPanel accountId={r.accountId} eventKey={r.eventKey} onZoom={setZoom} /></td>
          </tr>
        )}
        {approving === k && (
          <tr className="bg-slate-950/60">
            <td colSpan={COLS} className="px-3 py-3">
              <div className="max-w-2xl space-y-2">
                <p className="text-xs text-slate-400">What <span className="text-white">{r.clientName}</span> will read on their dashboard (no internal names; keep it short and positive):</p>
                <textarea value={draft} onChange={e => setDraft(e.target.value)} rows={2} maxLength={500}
                  className="w-full rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-sm text-white" placeholder="e.g. Raised the daily budget to get more leads." />
                <div className="flex gap-2">
                  <button type="button" disabled={busy || !draft.trim()} onClick={() => decide([{ r, decision: 'approved', text: draft }])}
                    className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-500 disabled:opacity-50">Approve for client</button>
                  <button type="button" onClick={() => setApproving(null)} className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300">Cancel</button>
                </div>
              </div>
            </td>
          </tr>
        )}
      </Fragment>
    );
  }

  return (
    <div className="mt-5 space-y-4">
      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
        <select value={preset} onChange={e => setPreset(e.target.value)} className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-sm text-white">
          {PRESETS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        {preset === 'custom' && (
          <>
            <input type="date" value={since} onChange={e => setSince(e.target.value)} className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-sm text-white" />
            <span className="text-slate-500 text-xs">to</span>
            <input type="date" value={until} onChange={e => setUntil(e.target.value)} className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-sm text-white" />
          </>
        )}
        <select value={client} onChange={e => setClient(e.target.value)} className="max-w-[260px] rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-sm text-white">
          <option value="">All clients</option>
          {clients.map(c => <option key={c.id} value={c.id}>{c.name}{c.rollup ? ' (rollup)' : ''}</option>)}
        </select>
        {data?.seeAll && (
          <select value={marketer} onChange={e => setMarketer(e.target.value)} className="max-w-[240px] rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-sm text-white">
            <option value="">Everyone</option>
            {data.marketers.map(m => <option key={m.value} value={m.value}>{m.label}{m.linked ? '' : ' (not linked)'}</option>)}
            <option value="unlinked">All people not linked to a login</option>
          </select>
        )}
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search changes, names, notes"
          className="w-56 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-sm text-white placeholder:text-slate-500" />
        <label className="flex items-center gap-1.5 text-xs text-slate-400" title="Automatic status flips and setup defaults">
          <input type="checkbox" checked={minor} onChange={e => setMinor(e.target.checked)} /> Show minor
        </label>
        <label className="flex items-center gap-1.5 text-xs text-slate-400" title="Fold runs of the same change by the same person on one campaign into one line">
          <input type="checkbox" checked={groupBulk} onChange={e => setGroupBulk(e.target.checked)} /> Group bulk edits
        </label>
        {filtersOn && <button type="button" onClick={resetFilters} className="text-xs text-slate-400 hover:text-white underline-offset-2 hover:underline">Reset filters</button>}
        <button type="button" onClick={() => setOnlyFlagged(v => !v)} disabled={!flaggedCount && !onlyFlagged}
          title="Changes that match a possible-mistake rule: budget off by 10×, change undone soon after, targeting outside the club's state, copy with a placeholder or state code, lost link, end date already past…"
          className={`rounded-lg px-3 py-1.5 text-xs disabled:opacity-40 ${onlyFlagged ? 'bg-red-500/20 text-red-200 border border-red-500/40' : 'border border-slate-700 text-slate-300 hover:text-white'}`}>
          ⚠ Possible mistakes{flaggedCount ? ` (${flaggedCount})` : ''}
        </button>
        {data?.canPublish && (
          <button type="button" onClick={() => setReview(v => !v)}
            className={`rounded-lg px-3 py-1.5 text-xs ${review ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40' : 'border border-slate-700 text-slate-300 hover:text-white'}`}>
            To review for clients
          </button>
        )}
        <div className="ml-auto flex items-center gap-2">
          <button type="button" onClick={exportCsv} disabled={!rows.length} className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:text-white disabled:opacity-40">Export CSV</button>
          <button type="button" onClick={refresh} className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:text-white">Refresh from Meta</button>
        </div>
        <div className="basis-full flex flex-wrap gap-1.5 pt-1">
          {CATS.map(c => (
            <button key={c} type="button" onClick={() => toggleCat(c)}
              className={`rounded-full border px-2 py-0.5 text-[11px] ${cats.has(c) ? CAT_CLS[c] : 'border-slate-700 text-slate-500 hover:text-slate-300'}`}>
              {CATEGORY_LABEL[c]}{!cats.size && catCounts[c] ? <span className="ml-1 opacity-70">{catCounts[c]}</span> : null}
            </button>
          ))}
        </div>
      </div>

      {refreshMsg && <p className="text-xs text-slate-400">{refreshMsg}</p>}
      {error && <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">{error}</p>}
      {data?.restrictedToOwn && (
        <p className="rounded-lg border border-slate-700 bg-slate-900/60 px-3 py-2 text-xs text-slate-400">
          Showing your own changes. {data.ownActorCount === 0
            ? 'Your login isn’t linked to a Meta person yet — ask an admin to link it under “Meta people”.'
            : 'Pick a client to see everyone’s changes on that client.'}
        </p>
      )}
      {client && clientOpt && data?.canPublish && (
        <p className="text-xs text-slate-500">
          {clientOpt.shows
            ? <>“Show approved changes” is <span className="text-emerald-300">on</span> for {clientOpt.name}: approved changes appear on their dashboard.</>
            : <>“Show approved changes” is <span className="text-slate-300">off</span> for {clientOpt.name}: nothing is shown to them, approved or not. Turn it on in the client&apos;s settings.</>}
        </p>
      )}

      {/* Summary strip: changes per person */}
      {data && data.summary.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {data.summary.slice(0, 10).map(s => (
            <div key={s.marketer} className="min-w-[170px] rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2">
              <div className="flex items-center gap-2">
                <Avatar name={s.marketer} />
                <div className="min-w-0">
                  <div className="truncate text-xs text-slate-300" title={s.marketer}>{shortName(s.marketer)}</div>
                  <div className="text-[11px] text-slate-500"><span className="text-base font-semibold text-white">{s.total}</span> change{s.total === 1 ? '' : 's'}</div>
                </div>
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1">
                {Object.entries(s.byCategory).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0)).slice(0, 3).map(([c, n]) => (
                  <span key={c} className={`rounded-full border px-1.5 text-[10px] ${CAT_CLS[c as ChangeCategory]}`}>{CATEGORY_LABEL[c as ChangeCategory]} {n}</span>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Bulk actions */}
      {data?.canPublish && selectedRows.length > 0 && (
        <div className="sticky top-2 z-20 flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/30 bg-slate-950/95 px-3 py-2 text-xs text-amber-100 shadow-lg">
          {selectedRows.length} selected
          <button type="button" disabled={busy} onClick={() => decide(selectedRows.filter(r => r.suggestedClientText).map(r => ({ r, decision: 'approved', text: r.suggestedClientText })))}
            className="rounded-lg bg-emerald-600 px-2.5 py-1 text-white hover:bg-emerald-500 disabled:opacity-50">
            Approve with suggested wording
          </button>
          <button type="button" disabled={busy} onClick={() => decide(selectedRows.map(r => ({ r, decision: 'internal' })))}
            className="rounded-lg border border-slate-600 px-2.5 py-1 text-slate-200 hover:text-white disabled:opacity-50">
            Keep internal
          </button>
          <button type="button" onClick={() => setSelected(new Set())} className="text-slate-400 hover:text-white">Clear</button>
          {selectedRows.some(r => !r.suggestedClientText) && <span className="text-amber-300/80">Rows without a suggested wording are skipped by bulk approve — approve them one by one.</span>}
        </div>
      )}

      {/* Table */}
      <div className="rounded-xl border border-slate-800 overflow-x-auto xl:overflow-visible">
        <table className="w-full text-sm">
          <thead className="sticky top-0 z-10 bg-slate-900 text-[11px] uppercase tracking-wider text-slate-500">
            <tr>
              {data?.canPublish && <th className="w-8 px-2 py-2"></th>}
              <th className="w-20 px-3 py-2 text-left whitespace-nowrap">Time</th>
              <th className="px-3 py-2 text-left">Change</th>
              <th className="w-48 px-3 py-2 text-left">Who</th>
              <th className="w-48 px-3 py-2 text-left">Note</th>
              {data?.canPublish && <th className="w-56 px-3 py-2 text-left">Client sees</th>}
            </tr>
          </thead>
          <tbody>
            {!data && loading && <tr><td colSpan={COLS} className="px-3 py-10 text-center text-slate-500">Loading…</td></tr>}
            {data && shownRows.length === 0 && <tr><td colSpan={COLS} className="px-3 py-10 text-center text-slate-500">{onlyFlagged ? 'No possible mistakes in this range.' : review ? 'Nothing waiting for review.' : 'No changes in this range.'}</td></tr>}
            {days.map(d => (
              <Fragment key={d.day}>
                <tr className="bg-slate-900/80">
                  <td colSpan={COLS} className="px-3 py-1.5 text-xs font-semibold text-slate-300">
                    {d.label} <span className="font-normal text-slate-500">· {d.count} change{d.count === 1 ? '' : 's'}</span>
                  </td>
                </tr>
                {d.items.map(it => it.kind === 'row' ? renderRow(it.r) : (
                  <Fragment key={`bulk:${it.key}`}>
                    <tr className="border-t border-slate-800/70 align-top bg-slate-900/30 hover:bg-slate-900/50">
                      {data?.canPublish && (
                        <td className="px-2 py-2.5 text-center">
                          {it.rows.some(reviewable) && (
                            <input type="checkbox" aria-label="Select all changes in this group"
                              checked={it.rows.filter(reviewable).every(r => selected.has(rowKey(r)))}
                              onChange={e => setSelected(s => { const n = new Set(s); for (const r of it.rows.filter(reviewable)) { if (e.target.checked) n.add(rowKey(r)); else n.delete(rowKey(r)); } return n; })} />
                          )}
                        </td>
                      )}
                      <td className="px-3 py-2.5 text-xs text-slate-400 whitespace-nowrap">{fmtClock(it.rows[it.rows.length - 1].time)}<span className="block text-slate-600">– {fmtClock(it.rows[0].time)}</span></td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`rounded-full border px-1.5 text-[10px] ${CAT_CLS[it.rows[0].category]}`}>{CATEGORY_LABEL[it.rows[0].category]}</span>
                          <span className="font-medium text-slate-100">{bulkTitle(it.rows)}</span>
                        </div>
                        <Context r={it.rows[0]} canClients={!!data?.canClients} hideObject />
                        {it.rows.some(r => openFlags(r.flags).length) && (
                          <div className="mt-1 text-[11px] text-red-300">⚠ {it.rows.filter(r => openFlags(r.flags).length).length} of these {it.rows.length} may be a mistake — expand to see which</div>
                        )}
                        {isLibrary(it.rows[0]) && (
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {it.rows.slice(0, 12).map(r => <LibraryThumb key={r.eventKey} accountId={r.accountId} eventKey={r.eventKey} onZoom={setZoom} size="sm" />)}
                            {it.rows.length > 12 && <span className="self-center text-[11px] text-slate-500">+{it.rows.length - 12} more</span>}
                          </div>
                        )}
                        <button type="button" onClick={() => toggleBulk(it.key)} className="mt-1 text-[11px] text-blue-300 hover:underline">
                          {bulkOpen.has(it.key) ? '▾ Hide the' : '▸ Show all'} {it.rows.length} changes
                        </button>
                      </td>
                      <td className="px-3 py-2.5"><Who r={it.rows[0]} /></td>
                      <td className="px-3 py-2.5 text-xs text-slate-600">—</td>
                      {data?.canPublish && <td className="px-3 py-2.5 text-xs text-slate-500">{bulkDecision(it.rows)}</td>}
                    </tr>
                    {bulkOpen.has(it.key) && it.rows.map(r => renderRow(r, true))}
                  </Fragment>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {data && (
        <p className="text-[11px] text-slate-500">
          {rows.length} change{rows.length === 1 ? '' : 's'} · times in {tzName}{data.truncated ? ' (first 5,000 in range — narrow the range or filters)' : ''} · {data.range.since} to {data.range.until} (ET days)
          {data.lastRunAt ? ` · last read from Meta ${fmtTime(data.lastRunAt)}` : ' · not read from Meta yet'}
          {!minor && ' · minor changes (automatic status flips, setup defaults) hidden'}
        </p>
      )}

      {data?.canMap && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-3">
          <button type="button" onClick={() => setShowPeople(s => !s)} className="text-sm text-slate-300 hover:text-white">
            {showPeople ? '▾' : '▸'} Meta people — link each person in the activity log to a portal login
          </button>
          {showPeople && <MetaPeople onChanged={load} />}
        </div>
      )}
      {zoom && <Lightbox src={zoom} onClose={() => setZoom(null)} />}
    </div>
  );
}

const MIXED = '__mixed__';

interface ActorGroup {
  key: string; name: string; ids: string[]; apps: string[]; events: number; lastSeen: string | null;
  userId: string | null; mixedUser: boolean; kind: string | null; // kind null = IDs disagree
}

function groupActors(actors: ActorRow[]): ActorGroup[] {
  const byName = new Map<string, ActorRow[]>();
  for (const a of actors) {
    const k = a.actorName.trim().toLowerCase() || `id:${a.actorId}`;
    byName.set(k, [...(byName.get(k) ?? []), a]);
  }
  const groups: ActorGroup[] = [];
  for (const [key, rows] of Array.from(byName.entries())) {
    const users = new Set(rows.map(r => r.userId ?? ''));
    const kinds = new Set(rows.map(r => r.kind));
    const lastSeen = rows.map(r => r.lastSeen).filter((x): x is string => !!x).sort().pop() ?? null;
    groups.push({
      key, name: rows[0].actorName, ids: rows.map(r => r.actorId),
      apps: Array.from(new Set(rows.flatMap(r => r.apps))),
      events: rows.reduce((s, r) => s + r.events, 0), lastSeen,
      userId: users.size === 1 ? (rows[0].userId ?? null) : null, mixedUser: users.size > 1,
      kind: kinds.size === 1 ? rows[0].kind : null,
    });
  }
  return groups.sort((a, b) => (b.lastSeen ?? '').localeCompare(a.lastSeen ?? ''));
}

function MetaPeople({ onChanged }: { onChanged: () => void }) {
  const [actors, setActors] = useState<ActorRow[] | null>(null);
  const [staff, setStaff] = useState<{ id: string; email: string; role: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/marketer/log/actors', { cache: 'no-store' });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      setActors(j.actors); setStaff(j.staff);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { load(); }, [load]);

  // Meta gives one person a separate ID per business, so IDs with the same name
  // are shown as one row and a link/kind choice is saved to every ID in it.
  async function save(g: ActorGroup, userId: string | null, kind: string) {
    setSavingId(g.key); setError(null);
    try {
      for (const id of g.ids) {
        const res = await fetch('/api/marketer/log/actors', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ actorId: id, userId, kind }),
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally {
      await load();
      onChanged();
      setSavingId(null);
    }
  }

  if (!actors) return error ? <p className="mt-2 text-sm text-red-300">{error}</p> : <p className="mt-2 text-xs text-slate-500">Loading…</p>;
  if (!actors.length) return <p className="mt-2 text-xs text-slate-500">No one seen yet — the activity logs haven&apos;t been read.</p>;
  const groups = groupActors(actors);
  return (
    <div className="mt-3 overflow-x-auto">
      {error && <p className="mb-2 text-sm text-red-300">{error}</p>}
      <p className="mb-2 text-xs text-slate-500">
        Meta gives each person a separate ID per business, so IDs with the same name are shown together, and a login or kind
        you pick is saved to all of them. Mark tools and scripts as &ldquo;API / automation&rdquo;, and anything that
        shouldn&apos;t be in the log as &ldquo;Ignore&rdquo;.
      </p>
      <table className="w-full text-xs">
        <thead className="text-[10px] uppercase tracking-wider text-slate-500">
          <tr><th className="px-2 py-1 text-left">Meta person</th><th className="px-2 py-1 text-left">Tools</th><th className="px-2 py-1 text-right">Changes</th><th className="px-2 py-1 text-left">Last seen</th><th className="px-2 py-1 text-left">Portal login</th><th className="px-2 py-1 text-left">Kind</th></tr>
        </thead>
        <tbody>
          {groups.map(g => (
            <tr key={g.key} className="border-t border-slate-800/70">
              <td className="px-2 py-1.5 text-slate-200">
                {g.name}
                {g.ids.length > 1 && <span className="ml-1.5 rounded bg-slate-800 px-1 py-px text-[10px] text-slate-400">{g.ids.length} IDs</span>}
                <span className="block text-[10px] text-slate-600">{g.ids.join(' · ')}</span>
              </td>
              <td className="px-2 py-1.5 text-slate-400">{g.apps.join(', ') || '—'}</td>
              <td className="px-2 py-1.5 text-right text-slate-300">{g.events}</td>
              <td className="px-2 py-1.5 text-slate-400">{g.lastSeen ? fmtTime(g.lastSeen) : '—'}</td>
              <td className="px-2 py-1.5">
                <select value={g.userId ?? (g.mixedUser ? MIXED : '')} disabled={savingId === g.key}
                  onChange={e => { if (e.target.value !== MIXED) save(g, e.target.value || null, g.kind ?? 'person'); }}
                  className="rounded border border-slate-700 bg-slate-800 px-1.5 py-1 text-xs text-white">
                  {g.mixedUser && <option value={MIXED} disabled>— mixed, pick one for all —</option>}
                  <option value="">— not linked —</option>
                  {staff.map(s => <option key={s.id} value={s.id}>{s.email} ({s.role})</option>)}
                </select>
              </td>
              <td className="px-2 py-1.5">
                <select value={g.kind ?? MIXED} disabled={savingId === g.key}
                  onChange={e => { if (e.target.value !== MIXED) save(g, g.userId, e.target.value); }}
                  className="rounded border border-slate-700 bg-slate-800 px-1.5 py-1 text-xs text-white">
                  {g.kind === null && <option value={MIXED} disabled>— mixed —</option>}
                  <option value="person">Person</option>
                  <option value="automation">API / automation</option>
                  <option value="ignore">Ignore</option>
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface AssetRef { key: string; kind: 'image' | 'video'; id: string; hasThumb: boolean }
interface TextDiff { field: string; before: string[]; after: string[]; changed: boolean }
interface CreativeDiff {
  oldId: string | null; newId: string | null; oldOk: boolean; newOk: boolean;
  removed: AssetRef[]; added: AssetRef[]; kept: AssetRef[]; text: TextDiff[];
}

const thumbSrc = (accountId: string, key: string) => `/api/marketer/log/creative/thumb?accountId=${accountId}&key=${encodeURIComponent(key)}`;

/** Full-size view of a saved image; click anywhere or press Esc to close. */
function Lightbox({ src, onClose }: { src: string; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-6" role="dialog" aria-modal="true" onClick={onClose}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="" className="max-h-full max-w-full rounded-lg shadow-2xl" />
      <button type="button" onClick={onClose} className="absolute right-4 top-4 rounded-lg bg-slate-900/80 px-3 py-1.5 text-sm text-white">Close</button>
    </div>
  );
}

/** Library image on its row (add_images / edit_images): saved copy, click to enlarge. */
function LibraryThumb({ accountId, eventKey, onZoom, size = 'md' }: { accountId: string; eventKey: string; onZoom: (src: string) => void; size?: 'sm' | 'md' }) {
  const [failed, setFailed] = useState(false);
  const src = thumbSrc(accountId, `event:${eventKey}`);
  const box = size === 'sm' ? 'h-12 w-12' : 'h-20 w-20';
  if (failed) return <div className={`${box} flex items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-center text-[9px] leading-tight text-slate-600`} title="Meta's link to this image has expired and no copy was saved">no longer available</div>;
  return (
    <button type="button" onClick={() => onZoom(src)} className={`${box} shrink-0 overflow-hidden rounded-lg border border-slate-700 bg-slate-900 hover:border-slate-500`} title="Open full size">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="Library image" loading="lazy" onError={() => setFailed(true)} className="h-full w-full object-cover" />
    </button>
  );
}

/** "Ad updated" before → after, side by side: images / videos and text. Loaded on first open. */
function CreativeDiffPanel({ accountId, eventKey, onZoom }: { accountId: string; eventKey: string; onZoom: (src: string) => void }) {
  const [d, setD] = useState<CreativeDiff | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    fetch(`/api/marketer/log/creative?accountId=${accountId}&eventKey=${eventKey}`)
      .then(async res => { const j = await res.json().catch(() => ({})); if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`); return j as CreativeDiff; })
      .then(j => { if (live) setD(j); }, e => { if (live) setErr(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [accountId, eventKey]);
  if (err) return <p className="text-xs text-red-300">{err}</p>;
  if (!d) return <p className="text-xs text-slate-500">Loading the before and after from Meta…</p>;

  const tile = (a: AssetRef, state: 'removed' | 'added' | 'same') => {
    const tone = state === 'removed' ? 'border-red-500/60' : state === 'added' ? 'border-emerald-500/60' : 'border-slate-700 opacity-50';
    const tag = state === 'removed' ? <span className="rounded bg-red-500/80 px-1 text-[9px] font-semibold text-white">REMOVED</span>
      : state === 'added' ? <span className="rounded bg-emerald-500/80 px-1 text-[9px] font-semibold text-white">NEW</span> : null;
    const src = thumbSrc(accountId, a.key);
    return (
      <figure key={`${state}:${a.key}`} className={`relative w-32 rounded-lg border-2 ${tone} bg-slate-900 p-1`}>
        {a.hasThumb ? (
          <button type="button" onClick={() => onZoom(src)} className="block w-full" title="Open full size">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src} alt="" className="h-32 w-full rounded object-cover" loading="lazy" />
          </button>
        ) : <div className="flex h-32 items-center justify-center rounded bg-slate-800 text-[10px] text-slate-500">no preview</div>}
        <div className="absolute left-2 top-2 flex gap-1">{tag}{a.kind === 'video' && <span className="rounded bg-black/70 px-1 text-[9px] text-white">▶ VIDEO</span>}</div>
      </figure>
    );
  };
  const same = d.kept;
  const beforeTiles = [...d.removed.map(a => tile(a, 'removed')), ...same.map(a => tile(a, 'same'))];
  const afterTiles = [...d.added.map(a => tile(a, 'added')), ...same.map(a => tile(a, 'same'))];
  const changedText = d.text.filter(t => t.changed);
  const nothing = d.oldOk && d.newOk && !d.removed.length && !d.added.length && !changedText.length;
  const counts = [d.removed.length && `${d.removed.length} removed`, d.added.length && `${d.added.length} added`, same.length && `${same.length} unchanged`].filter(Boolean).join(' · ');

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs">
      {(!d.oldOk || !d.newOk) && (
        <p className="mb-2 text-amber-300/90">
          {!d.oldOk && !d.newOk ? 'Meta no longer has either version of this ad, so the change can’t be shown.'
            : !d.oldOk ? 'The previous version of this ad is no longer available in Meta — only the new version is shown.'
              : 'The new version of this ad is no longer available in Meta.'}
        </p>
      )}
      {nothing && <p className="text-slate-400">Same images, videos and text — the change was to another setting (call to action, placement crops or tracking).</p>}
      {(beforeTiles.length > 0 || afterTiles.length > 0) && (
        <>
          {counts && <p className="mb-2 text-slate-400">Images &amp; videos: {counts}</p>}
          <div className="grid gap-4 lg:grid-cols-[1fr_auto_1fr]">
            <div>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">Before</div>
              <div className="flex flex-wrap gap-2">{beforeTiles.length ? beforeTiles : <span className="text-slate-600">(not available)</span>}</div>
            </div>
            <div className="hidden items-center text-2xl text-slate-600 lg:flex">→</div>
            <div>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">After</div>
              <div className="flex flex-wrap gap-2">{afterTiles.length ? afterTiles : <span className="text-slate-600">(not available)</span>}</div>
            </div>
          </div>
        </>
      )}
      {changedText.length > 0 && (
        <div className="mt-4 space-y-3">
          {changedText.map(t => (
            <div key={t.field}>
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">{t.field}</div>
              <div className="grid gap-2 lg:grid-cols-2">
                <div className="space-y-1">{t.before.length ? t.before.map((x, i) => (
                  <p key={i} className={`whitespace-pre-wrap rounded-lg px-2.5 py-1.5 ${t.after.includes(x) ? 'bg-slate-900 text-slate-500' : 'border border-red-500/30 bg-red-500/10 text-red-100 line-through decoration-red-400/50'}`}>{x}</p>
                )) : <p className="text-slate-600">(none)</p>}</div>
                <div className="space-y-1">{t.after.length ? t.after.map((x, i) => (
                  <p key={i} className={`whitespace-pre-wrap rounded-lg px-2.5 py-1.5 ${t.before.includes(x) ? 'bg-slate-900 text-slate-500' : 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-100'}`}>{x}</p>
                )) : <p className="text-slate-600">(none)</p>}</div>
              </div>
            </div>
          ))}
        </div>
      )}
      <p className="mt-3 text-[10px] text-slate-600">Creative {d.oldId ?? '—'} → {d.newId ?? '—'} · click an image to open it full size</p>
    </div>
  );
}

const fmtClock = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const shortName = (s: string) => (s.includes('@') ? s.split('@')[0] : s);

function dayLabel(d: Date): string {
  const today = new Date(); const y = new Date(); y.setDate(today.getDate() - 1);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const base = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  return same(d, today) ? `Today · ${base}` : same(d, y) ? `Yesterday · ${base}` : base;
}

type Item = { kind: 'row'; r: LogRow } | { kind: 'bulk'; key: string; rows: LogRow[] };
interface Day { day: string; label: string; count: number; items: Item[] }
/** Changes per day (viewer's time); runs of 3+ of the same change by one person on one campaign within 15 min fold into one line. */
function groupByDay(rows: LogRow[], bulk: boolean): Day[] {
  const out: Day[] = [];
  const sig = (r: LogRow) => `${r.actorId}|${r.eventType}|${r.clientId ?? r.accountId}|${r.campaignId ?? ''}`;
  for (const r of rows) {
    const t = new Date(r.time);
    const dayKey = t.toLocaleDateString('en-CA');
    let day = out[out.length - 1];
    if (!day || day.day !== dayKey) { day = { day: dayKey, label: dayLabel(t), count: 0, items: [] }; out.push(day); }
    day.count++;
    const last = day.items[day.items.length - 1];
    const prev = !last ? null : last.kind === 'row' ? last.r : last.rows[last.rows.length - 1];
    if (bulk && last && prev && sig(prev) === sig(r) && Math.abs(new Date(prev.time).getTime() - t.getTime()) <= 15 * 60_000) {
      if (last.kind === 'row') day.items[day.items.length - 1] = { kind: 'bulk', key: rowKey(last.r), rows: [last.r, r] };
      else last.rows.push(r);
    } else day.items.push({ kind: 'row', r });
  }
  for (const d of out) d.items = d.items.flatMap((it): Item[] => (it.kind === 'bulk' && it.rows.length < 3 ? it.rows.map(r => ({ kind: 'row' as const, r })) : [it]));
  return out;
}

function bulkTitle(rows: LogRow[]): string {
  const texts = new Set(rows.map(r => r.text));
  const objects = new Set(rows.map(r => r.objectName).filter(Boolean)).size;
  const lvl = rows[0].level.toLowerCase();
  if (texts.size === 1) return `${rows[0].text}${objects > 1 ? ` — on ${objects} ${lvl}s` : ` × ${rows.length}`}`;
  return `${rows.length} ${CATEGORY_LABEL[rows[0].category].toLowerCase()} changes${objects > 1 ? ` across ${objects} ${lvl}s` : ''}`;
}

function bulkDecision(rows: LogRow[]): string {
  if (!rows[0].clientId) return '—';
  const a = rows.filter(r => r.decision === 'approved').length, i = rows.filter(r => r.decision === 'internal').length;
  const open = rows.length - a - i;
  return [a && `${a} approved`, i && `${i} internal`, open && `${open} to review`].filter(Boolean).join(' · ') || '—';
}

/** "old → new" with the arrow and the new value emphasised. */
function ChangeText({ text }: { text: string }) {
  const parts = text.split(' → ');
  if (parts.length !== 2) return <>{text}</>;
  return <>{parts[0]} <span className="text-slate-500">→</span> <span className="font-medium text-white">{parts[1]}</span></>;
}

/** Client › Campaign › object, under the change. */
function Context({ r, canClients, hideObject }: { r: LogRow; canClients: boolean; hideObject: boolean }) {
  const showObject = !hideObject && r.objectName && r.objectName !== r.campaignName;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-500">
      {!r.clientName ? <span>Account-level</span>
        : canClients && r.clientId
          ? <a href={`/admin/clients/${r.clientId}`} className="text-slate-300 hover:text-blue-300 hover:underline">{r.clientName}</a>
          : <span className="text-slate-300">{r.clientName}</span>}
      {r.campaignName && <><span className="text-slate-700">›</span><span className="max-w-[340px] truncate" title={`Campaign: ${r.campaignName}`}>{r.campaignName}</span></>}
      {showObject && <><span className="text-slate-700">›</span><span className="max-w-[280px] truncate" title={`${r.level}: ${r.objectName}`}>{r.level}: {r.objectName}</span></>}
      {!showObject && !hideObject && !r.campaignName && r.level && <><span className="text-slate-700">›</span><span>{r.level}</span></>}
    </div>
  );
}

function Avatar({ name }: { name: string }) {
  const n = shortName(name).replace(/[^a-zA-Z ]/g, ' ').trim().split(/\s+|(?=[A-Z])/).filter(Boolean);
  const ini = ((n[0]?.[0] ?? '?') + (n[1]?.[0] ?? '')).toUpperCase();
  let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold text-white" style={{ background: `hsl(${h} 45% 35%)` }} aria-hidden="true">{ini}</span>;
}

function Who({ r }: { r: LogRow }) {
  const name = r.marketerEmail ? shortName(r.marketerEmail) : r.actorName;
  return (
    <div className="flex items-start gap-2 text-xs">
      <Avatar name={r.marketerEmail ?? r.actorName} />
      <div className="min-w-0">
        <div className="truncate text-slate-200" title={r.marketerEmail ?? r.actorName}>{name}</div>
        {r.marketerEmail && <div className="truncate text-[10px] text-slate-500">{r.actorName} in Meta</div>}
        {!r.marketerUserId && r.actorKind === 'person' && <div className="text-[10px] text-amber-300/80">not linked to a login</div>}
        {r.actorName === 'Meta automated rule' ? <div className="text-[10px] text-sky-300/80">Ads Manager rule</div>
          : r.actorKind === 'automation' && <div className="text-[10px] text-slate-400">API / automation</div>}
        {r.app && r.app !== 'Power Editor' && <div className="truncate text-[10px] text-slate-500">via {r.app}</div>}
      </div>
    </div>
  );
}

const isLibrary = (r: LogRow) => r.eventType === 'add_images' || r.eventType === 'edit_images';

type Flag = LogRow['flags'][number];
const openFlags = (flags: Flag[] | undefined) => (flags ?? []).filter(f => !f.fixed);
const flagTint = (flags: Flag[] | undefined) =>
  !openFlags(flags).length ? (flags?.length ? 'shadow-[inset_3px_0_0_0_rgb(52_211_153/0.5)]' : '') : openFlags(flags).some(f => f.level === 'high') ? 'shadow-[inset_3px_0_0_0_rgb(248_113_113)]' : 'shadow-[inset_3px_0_0_0_rgb(251_191_36)]';

/** Possible-mistake tags under a change: red = likely wrong, amber = worth a look. */
function Flags({ flags }: { flags: Flag[] | undefined }) {
  if (!flags?.length) return null;
  return (
    <div className="mt-1.5 flex flex-col gap-1">
      {flags.map(f => f.fixed ? (
        <span key={f.code} className="inline-flex w-fit items-start gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/5 px-1.5 py-0.5 text-[11px] text-slate-400">
          <span aria-hidden="true" className="text-emerald-300">✓</span>
          <span><span className="line-through decoration-slate-500/60">{f.text}</span> <span className="font-semibold text-emerald-300">— {f.fixed}</span></span>
        </span>
      ) : (
        <span key={f.code} className={`inline-flex w-fit items-start gap-1 rounded-md border px-1.5 py-0.5 text-[11px] ${f.level === 'high' ? 'border-red-500/40 bg-red-500/10 text-red-200' : 'border-amber-500/40 bg-amber-500/10 text-amber-200'}`}>
          <span aria-hidden="true">{f.level === 'high' ? '⚠' : '?'}</span>
          <span><span className="font-semibold">{f.level === 'high' ? 'Likely mistake: ' : 'Check: '}</span>{f.text}{f.later && <span className="text-slate-400"> — {f.later}</span>}</span>
        </span>
      ))}
    </div>
  );
}
