'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import ClientCombobox from '@/components/ClientCombobox';
import QaPanel from './QaPanel';
import QaReminderPanel from './QaReminderPanel';
import type { LogRow, LogResult } from '@/lib/marketingLog';
import { CATEGORY_LABEL, type ChangeCategory } from '@/lib/metaActivityFormat';
import { etDay, noteKey, NO_CAMPAIGN } from '@/lib/marketingTargets';
import {
  CAT_CLS, fmtEt, rowKey, groupByClientDay, type ClientGroup, type Item, Lightbox, LibraryThumb, CreativeDiffPanel, fmtClock, shortName, groupByDay, bulkTitle, bulkDecision, ChangeText, Context, Avatar, Who, isLibrary, openFlags, flagTint, Flags,
} from './logUi';

interface ClientOpt { id: string; name: string; rollup: boolean; shows: boolean }
interface Initial { preset: string; since: string; until: string; client: string; marketer: string; review: boolean; tab: 'changes' | 'qa' }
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
const fmtTime = fmtEt;
const csvCell = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export default function MarketingLogClient({ clients, initial, canClients, canHide }: { clients: ClientOpt[]; initial: Initial; canClients: boolean; canHide: boolean }) {
  const [tab, setTab] = useState<'changes' | 'qa'>(initial.tab);
  const [qaVersion, setQaVersion] = useState(0); // reloads the queue after its settings change
  const [preset, setPreset] = useState(initial.preset);
  // The log opens on today, QA on 7 days: older unchecked work must not drop out of sight.
  // Switching tabs swaps one default for the other and leaves any other dates alone.
  const openTab = (t: 'changes' | 'qa') => { if (t === tab) return; if (t === 'qa' && preset === 'today') setPreset('7'); if (t === 'changes' && preset === '7') setPreset('today'); setTab(t); };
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
  const [byClient, setByClient] = useState(true);
  const [clientOpen, setClientOpen] = useState<Set<string>>(new Set());
  const [allOpen, setAllOpen] = useState(false);
  const toggleClient = (k: string) => setClientOpen(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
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
  useEffect(() => { if (tab !== 'changes') return; const t = setTimeout(load, search ? 300 : 0); return () => clearTimeout(t); }, [load, search, tab]);
  // QA uses the same date range and client; keep the URL shareable.
  const qaQs = useMemo(() => {
    const p = new URLSearchParams();
    p.set('preset', preset);
    if (preset === 'custom' && since && until) { p.set('since', since); p.set('until', until); }
    if (client) p.set('client', client);
    return p.toString();
  }, [preset, since, until, client]);
  useEffect(() => { if (tab === 'qa') window.history.replaceState(null, '', `/admin/marketing-logs?${qaQs}&tab=qa`); }, [tab, qaQs]);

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

  type NoteTarget = { clientId: string } | { campaignId: string };
  async function saveNote(target: NoteTarget, day: string) {
    setBusy(true);
    try {
      const res = await fetch('/api/marketer/log/note', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...target, day, note: noteDraft }),
      });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || `HTTP ${res.status}`); }
      setNoting(null);
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  /** The note on a client's or campaign's changes that day: read, add, edit. */
  function noteCell(target: NoteTarget, day: string) {
    const k = noteKey(target, day), n = data?.notes[k];
    return noting === k ? (
      <div className="space-y-1">
        <textarea value={noteDraft} onChange={e => setNoteDraft(e.target.value)} rows={2} maxLength={2000} autoFocus
          className="w-full rounded border border-slate-700 bg-slate-800 px-1.5 py-1 text-xs text-white" placeholder="Why, or who ran it (internal)" />
        <div className="flex gap-2">
          <button type="button" disabled={busy} onClick={() => saveNote(target, day)} className="text-blue-400 hover:underline">Save</button>
          <button type="button" onClick={() => setNoting(null)} className="text-slate-500 hover:underline">Cancel</button>
        </div>
      </div>
    ) : (
      <button type="button" onClick={() => { setNoting(k); setNoteDraft(n?.note ?? ''); }} className="text-left">
        {n ? <span className="whitespace-pre-wrap break-words text-slate-300">{n.note}<span className="block text-[10px] text-slate-500">{n.by}</span></span>
          : <span className="text-slate-600 hover:text-slate-400">+ {'clientId' in target ? 'client' : 'campaign'} note</span>}
      </button>
    );
  }
  const notesOn = (r: LogRow) => {
    const d = etDay(r.time);
    return { client: data?.notes[noteKey({ clientId: r.scopeId }, d)]?.note ?? '', campaign: r.campaignId ? data?.notes[noteKey({ campaignId: r.campaignId }, d)]?.note ?? '' : '' };
  };

  function exportCsv() {
    if (!data) return;
    const head = ['Time (UTC)', 'Marketer', 'Meta person', 'Tool', 'Client', 'Campaign', 'Level', 'Object', 'Type', 'Change', 'Client note', 'Campaign note', 'Client decision', 'Client wording', 'Possible mistake'];
    const lines = [head.join(',')].concat(data.rows.map(r => [
      r.time, r.marketerEmail ?? '', r.actorName, r.app, r.clientName ?? '', r.campaignName ?? '', r.level, r.objectName, CATEGORY_LABEL[r.category], r.text, notesOn(r).client, notesOn(r).campaign, r.decision ?? '', r.clientText ?? '', (r.flags ?? []).map(f => `${f.text}${f.fixed ? ` (${f.fixed})` : f.later ? ` (${f.later})` : ''}`).join(' | '),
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
  const days = useMemo(() => (byClient ? groupByClientDay(shownRows, groupBulk) : groupByDay(shownRows, groupBulk).map(d => ({ ...d, groups: [] as ClientGroup[] }))), [shownRows, groupBulk, byClient]);
  const catCounts = useMemo(() => { const m: Partial<Record<ChangeCategory, number>> = {}; for (const r of rows) m[r.category] = (m[r.category] ?? 0) + 1; return m; }, [rows]);
  const filtersOn = !!client || !!marketer || cats.size > 0 || !!search.trim() || minor || review || onlyFlagged;
  const resetFilters = () => { setClient(''); setMarketer(''); setCats(new Set()); setSearch(''); setMinor(false); setReview(false); setOnlyFlagged(false); };

  const COLS = data?.canPublish ? 6 : 4;

  function renderItem(it: Item) {
    if (it.kind === 'row') return renderRow(it.r);
    return (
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
                      <td />
                      {data?.canPublish && <td className="px-3 py-2.5 text-xs text-slate-500">{bulkDecision(it.rows)}</td>}
                    </tr>
                    {bulkOpen.has(it.key) && it.rows.map(r => renderRow(r, true))}
                  </Fragment>
    );
  }

  function renderClientGroup(g: ClientGroup) {
    const open = !!client || allOpen || clientOpen.has(g.key);
    const rev = g.rows.filter(reviewable);
    const first = g.rows[g.rows.length - 1].time, latest = g.rows[0].time;
    return (
      <Fragment key={g.key}>
        <tr className={`border-t border-slate-800 align-top cursor-pointer bg-slate-900/50 hover:bg-slate-900/80 ${g.flagged ? 'shadow-[inset_3px_0_0_0_rgb(248_113_113)]' : ''}`}
          onClick={() => toggleClient(g.key)}>
          {data?.canPublish && (
            <td className="px-2 py-2.5 text-center" onClick={e => e.stopPropagation()}>
              {rev.length > 0 && (
                <input type="checkbox" aria-label={`Select ${g.clientName}'s changes`} checked={rev.every(r => selected.has(rowKey(r)))}
                  onChange={e => setSelected(s => { const n = new Set(s); for (const r of rev) { if (e.target.checked) n.add(rowKey(r)); else n.delete(rowKey(r)); } return n; })} />
              )}
            </td>
          )}
          <td className="px-3 py-2.5 text-xs text-slate-400 whitespace-nowrap">{fmtClock(latest)}{first !== latest && <span className="block text-slate-600">from {fmtClock(first)}</span>}</td>
          <td className="px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-slate-500" aria-hidden="true">{open ? '▾' : '▸'}</span>
              {g.clientId && data?.canClients
                ? <a href={`/admin/clients/${g.clientId}`} onClick={e => e.stopPropagation()} className="font-semibold text-slate-100 hover:text-blue-300 hover:underline">{g.clientName}</a>
                : <span className={`font-semibold ${g.clientId ? 'text-slate-100' : 'text-slate-400'}`}>{g.clientName}</span>}
              <span className="text-xs text-slate-400">{g.rows.length} change{g.rows.length === 1 ? '' : 's'}</span>
              {g.cats.slice(0, 4).map(([c, n]) => <span key={c} className={`rounded-full border px-1.5 text-[10px] ${CAT_CLS[c]}`}>{CATEGORY_LABEL[c]} {n}</span>)}
              {g.flagged > 0 && <span className="rounded-full border border-red-500/40 bg-red-500/10 px-1.5 text-[10px] text-red-200">⚠ {g.flagged} possible mistake{g.flagged === 1 ? '' : 's'}</span>}
            </div>
          </td>
          <td className="px-3 py-2.5">
            <div className="flex items-center gap-1">
              {g.people.slice(0, 3).map(p => <span key={p} title={p}><Avatar name={p} /></span>)}
              <span className="ml-1 truncate text-xs text-slate-400">{g.people.slice(0, 2).map(shortName).join(', ')}{g.people.length > 2 ? ` +${g.people.length - 2}` : ''}</span>
            </div>
          </td>
          <td className="px-3 py-2.5 text-xs" onClick={e => e.stopPropagation()}>
            {noteCell({ clientId: g.scopeId }, g.day)}
            {(() => { const n = g.campaigns.filter(c => data?.notes[noteKey({ campaignId: c.id }, g.day)]).length; return !open && n > 0 && <span className="block text-[10px] text-slate-500">{n} campaign note{n === 1 ? '' : 's'}</span>; })()}
          </td>
          {data?.canPublish && <td className="px-3 py-2.5 text-xs text-slate-500">{bulkDecision(g.rows)}</td>}
        </tr>
        {open && g.campaigns.map(c => (
          <Fragment key={c.id}>
            <tr className="border-t border-slate-800/70 bg-slate-900/30 align-top">
              {data?.canPublish && <td />}
              <td />
              <td className="px-3 py-2 text-xs" colSpan={2}>
                <span className="font-semibold text-slate-200 break-all">{c.name}</span> <span className="text-slate-500">{c.rows.length} change{c.rows.length === 1 ? '' : 's'}</span>
              </td>
              <td className="px-3 py-2 text-xs">{c.id !== NO_CAMPAIGN && noteCell({ campaignId: c.id }, g.day)}</td>
              {data?.canPublish && <td />}
            </tr>
            {c.items.map(renderItem)}
          </Fragment>
        ))}
      </Fragment>
    );
  }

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
            <Flags flags={r.flags} row={canHide ? r : undefined} onChange={canHide ? fl => setData(d => d && { ...d, rows: d.rows.map(x => (x.accountId === r.accountId && x.eventKey === r.eventKey ? { ...x, flags: fl } : x)) }) : undefined} />
            {isLibrary(r) && <div className="mt-1.5"><LibraryThumb accountId={r.accountId} eventKey={r.eventKey} onZoom={setZoom} /></div>}
            {r.eventType === 'update_ad_creative' && (
              <button type="button" onClick={() => toggleDiff(k)} className="mt-1 text-[11px] text-fuchsia-300 hover:underline">
                {diffOpen.has(k) ? '▾ Hide what changed' : '▸ What was removed / added'}
              </button>
            )}
          </td>
          <td className="px-3 py-2.5"><Who r={r} /></td>
          <td className="px-3 py-2.5 text-xs text-slate-500">{!byClient && [notesOn(r).client, notesOn(r).campaign].filter(Boolean).map((n, i) => <span key={i} className="block whitespace-pre-wrap break-words">{n}</span>)}</td>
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
      <div className="flex gap-1 border-b border-slate-800" role="tablist">
        {([['changes', 'Changes'], ['qa', 'QA — check each other’s work']] as const).map(([t, l]) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => openTab(t)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === t ? 'border-blue-500 text-white' : 'border-transparent text-slate-400 hover:text-white'}`}>{l}</button>
        ))}
      </div>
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
        <ClientCombobox options={clients.map(c => ({ id: c.id, name: c.name, tag: c.rollup ? 'rollup' : undefined }))}
          value={client} onChange={setClient} width="w-64" />
        {tab === 'changes' && <>
        {data?.seeAll && (
          <select value={marketer} onChange={e => setMarketer(e.target.value)} className="max-w-[240px] rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-sm text-white">
            <option value="">Everyone</option>
            {data.marketers.map(m => <option key={m.value} value={m.value}>{m.label}{m.linked ? '' : ' (not linked)'}</option>)}
            <option value="unlinked">All people not linked to a login</option>
            {marketer.startsWith('name:') && <option value={marketer}>{marketer.slice(5)}</option>}
          </select>
        )}
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search changes, names, notes"
          className="w-56 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-sm text-white placeholder:text-slate-500" />
        <label className="flex items-center gap-1.5 text-xs text-slate-400" title="Automatic status flips and setup defaults">
          <input type="checkbox" checked={minor} onChange={e => setMinor(e.target.checked)} /> Show minor
        </label>
        <label className="flex items-center gap-1.5 text-xs text-slate-400" title="One line per client per day; click it to see that client's changes">
          <input type="checkbox" checked={byClient} onChange={e => setByClient(e.target.checked)} /> Group by client
        </label>
        {byClient && !client && (
          <button type="button" onClick={() => { setAllOpen(v => !v); setClientOpen(new Set()); }} className="text-xs text-slate-400 hover:text-white hover:underline">
            {allOpen ? 'Collapse all' : 'Expand all'}
          </button>
        )}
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
        </>}
      </div>

      {tab === 'qa' ? <>{canHide && <QaReminderPanel onSaved={() => setQaVersion(v => v + 1)} />}<QaPanel key={qaVersion} qs={qaQs} canClients={canClients} /></> : <>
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
          {data.summary.slice(0, 12).map(s => {
            const active = marketer === s.filter;
            return (
            <div key={s.marketer} role="button" tabIndex={0} aria-pressed={active}
              title={active ? 'Showing only this person — click to show everyone' : `Show only ${shortName(s.marketer)}'s changes`}
              onClick={() => { setMarketer(active ? '' : s.filter); if (active) setCats(new Set()); }}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setMarketer(active ? '' : s.filter); } }}
              className={`min-w-[170px] cursor-pointer rounded-xl border px-3 py-2 transition-colors ${active ? 'border-blue-500/60 bg-blue-500/10 ring-1 ring-blue-500/40' : 'border-slate-800 bg-slate-900/60 hover:border-slate-600 hover:bg-slate-900'}`}>
              <div className="flex items-center gap-2">
                <Avatar name={s.marketer} />
                <div className="min-w-0">
                  <div className="truncate text-xs text-slate-300" title={s.marketer}>{shortName(s.marketer)}</div>
                  <div className="text-[11px] text-slate-500"><span className="text-base font-semibold text-white">{s.total}</span> change{s.total === 1 ? '' : 's'}</div>
                </div>
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1">
                {Object.entries(s.byCategory).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0)).slice(0, 4).map(([c, n]) => {
                  const cat = c as ChangeCategory;
                  const on = active && cats.size === 1 && cats.has(cat);
                  return (
                    <button key={c} type="button" title={`Show only ${shortName(s.marketer)}'s ${CATEGORY_LABEL[cat].toLowerCase()} changes`}
                      onClick={e => { e.stopPropagation(); if (on) { setCats(new Set()); } else { setMarketer(s.filter); setCats(new Set([cat])); } }}
                      className={`rounded-full border px-1.5 text-[10px] hover:brightness-150 ${CAT_CLS[cat]} ${on ? 'ring-1 ring-white/60' : ''}`}>
                      {CATEGORY_LABEL[cat]} {n}
                    </button>
                  );
                })}
              </div>
            </div>
            );
          })}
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
              <th className="w-20 px-3 py-2 text-left whitespace-nowrap">Time (ET)</th>
              <th className="min-w-[220px] px-3 py-2 text-left">Change</th>
              <th className="w-48 px-3 py-2 text-left">Who</th>
              <th className="w-48 px-3 py-2 text-left" title="Notes go on a client or a campaign, per day. Turn on “Group by client” to add one.">Note</th>
              {data?.canPublish && <th className="w-56 px-3 py-2 text-left">Client sees</th>}
            </tr>
          </thead>
          <tbody>
            {!data && loading && <tr><td colSpan={COLS} className="px-3 py-10 text-center text-slate-500">Loading…</td></tr>}
            {data && shownRows.length === 0 && <tr><td colSpan={COLS} className="px-3 py-10 text-center text-slate-500">{onlyFlagged ? 'No possible mistakes in this range.' : review ? 'Nothing waiting for review.' : 'No changes in this range.'}{preset === 'today' && !onlyFlagged && !review && <span className="mt-2 block text-slate-400">Changes made since the last copy from Meta aren’t here yet. <button type="button" onClick={refresh} disabled={loading} className="text-blue-300 underline underline-offset-2 hover:text-blue-200 disabled:opacity-50">Refresh from Meta</button></span>}</td></tr>}
            {days.map(d => (
              <Fragment key={d.day}>
                <tr className="bg-slate-900/80">
                  <td colSpan={COLS} className="px-3 py-1.5 text-xs font-semibold text-slate-300">
                    {d.label} <span className="font-normal text-slate-500">· {d.count} change{d.count === 1 ? '' : 's'}{byClient ? ` · ${d.groups.length} client${d.groups.length === 1 ? '' : 's'}` : ''}</span>
                  </td>
                </tr>
                {byClient ? d.groups.map(renderClientGroup) : d.items.map(renderItem)}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {data && (
        <p className="text-[11px] text-slate-500">
          {rows.length} change{rows.length === 1 ? '' : 's'} · all times Eastern (ET){data.truncated ? ' (first 5,000 in range — narrow the range or filters)' : ''} · {data.range.since} to {data.range.until} (ET days)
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
      </>}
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
