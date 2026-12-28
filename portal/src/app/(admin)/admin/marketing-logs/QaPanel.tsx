'use client';

// Marketing logs → QA: a marketer checks another marketer's changes, one
// client × marketer × day at a time (lib/marketingQa.ts). You can't QA your own work.
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import type { QaBundle, QaIssue, QaStatus } from '@/lib/marketingQa';
import type { LogRow } from '@/lib/marketingLog';
import { CATEGORY_LABEL } from '@/lib/metaActivityFormat';
import { Avatar, CAT_CLS, fmtEt, ChangeText, Context, CreativeDiffPanel, Flags, LibraryThumb, Lightbox, fmtClock, isLibrary, rowKey, shortName } from './logUi';

const STATUS: Record<QaStatus, { label: string; cls: string }> = {
  issue: { label: 'Issue open', cls: 'border-red-500/40 bg-red-500/10 text-red-200' },
  todo: { label: 'To check', cls: 'border-amber-500/40 bg-amber-500/10 text-amber-200' },
  recheck: { label: 'New changes since check', cls: 'border-sky-500/40 bg-sky-500/10 text-sky-200' },
  exempt: { label: 'No check needed', cls: 'border-slate-600 bg-slate-700/30 text-slate-300' },
  ok: { label: 'Checked OK', cls: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200' },
};
type View = 'mine_to_check' | 'issues' | 'my_work' | 'all';
const VIEWS: [View, string][] = [['mine_to_check', 'Needs checking (not mine)'], ['issues', 'Open issues'], ['my_work', 'My work'], ['all', 'All']];

type GroupBy = 'marketer' | 'client' | 'day' | 'none';
const GROUPS: [GroupBy, string][] = [['marketer', 'Marketer'], ['client', 'Client'], ['day', 'Day'], ['none', 'No grouping']];
const GROUP_KEY = 'qaGroupBy';
const needsCheck = (b: QaBundle) => b.status === 'todo' || b.status === 'recheck';

/** Sections in reading order: names A–Z, newest day first. Items keep the queue's order (most urgent first). */
function groupBundles(list: QaBundle[], by: GroupBy): { key: string; label: string; items: QaBundle[] }[] {
  if (by === 'none') return [{ key: 'all', label: '', items: list }];
  const m = new Map<string, { key: string; label: string; items: QaBundle[] }>();
  for (const b of list) {
    const [key, label] = by === 'marketer' ? [b.authorKey, `${shortName(b.authorLabel)}${b.mine ? ' (you)' : ''}`] : by === 'client' ? [b.clientId, b.clientName] : [b.day, dayLabel(b.day)];
    const g = m.get(key) ?? { key, label, items: [] };
    g.items.push(b); m.set(key, g);
  }
  return Array.from(m.values()).sort((a, b) => (by === 'day' ? b.key.localeCompare(a.key) : a.label.localeCompare(b.label)));
}

const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const fmtWhen = (iso: string) => `${fmtEt(iso)} ET`;

export default function QaPanel({ qs, canClients }: { qs: string; canClients: boolean }) {
  const [bundles, setBundles] = useState<QaBundle[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>('mine_to_check');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [groupBy, setGroupBy] = useState<GroupBy>('marketer');
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [zoom, setZoom] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch(`/api/marketer/log/qa?${qs}`, { cache: 'no-store' });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      setBundles(j.bundles);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [qs]);
  useEffect(() => { setBundles(null); load(); }, [load]);
  useEffect(() => {
    try { const g = localStorage.getItem(GROUP_KEY); if (GROUPS.some(([k]) => k === g)) setGroupBy(g as GroupBy); } catch { /* storage blocked */ }
  }, []);
  function changeGroup(g: GroupBy) {
    setGroupBy(g); setClosed(new Set());
    try { localStorage.setItem(GROUP_KEY, g); } catch { /* storage blocked */ }
  }

  async function post(body: Record<string, unknown>) {
    setBusy(true); setError(null);
    try {
      const res = await fetch('/api/marketer/log/qa', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      await load();
      return true;
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); return false; }
    finally { setBusy(false); }
  }

  const counts = useMemo(() => {
    const c = { mine_to_check: 0, issues: 0, my_work: 0, all: 0 };
    for (const b of bundles ?? []) {
      c.all++;
      if (!b.mine && needsCheck(b)) c.mine_to_check++;
      if (b.status === 'issue') c.issues++;
      if (b.mine) c.my_work++;
    }
    return c;
  }, [bundles]);
  const shown = (bundles ?? []).filter(b =>
    view === 'all' ? true : view === 'issues' ? b.status === 'issue' : view === 'my_work' ? b.mine : !b.mine && needsCheck(b));
  const groups = groupBundles(shown, groupBy);
  const allClosed = groups.every(g => closed.has(g.key));
  const toggleGroup = (k: string) => setClosed(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const toggle = (k: string) => setOpen(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 text-xs text-slate-400">
        One item = everything one marketer changed on one client that day (Eastern time; all times here are ET). Open it, look over the changes, then
        <span className="text-emerald-300"> mark it checked</span> or <span className="text-red-300">raise an issue</span> on a change.
        You can&apos;t check your own work. Automated rules and API tools aren&apos;t included, and some people&apos;s work needs no check (it&apos;s under All).
      </div>
      <div className="flex flex-wrap gap-1.5">
        {VIEWS.map(([v, l]) => (
          <button key={v} type="button" onClick={() => setView(v)}
            className={`rounded-full border px-3 py-1 text-xs ${view === v ? 'border-blue-500/50 bg-blue-500/15 text-blue-100' : 'border-slate-700 text-slate-400 hover:text-white'}`}>
            {l} <span className="opacity-70">{counts[v]}</span>
          </button>
        ))}
        <div className="ml-auto flex items-center gap-3 text-xs text-slate-400">
          {groupBy !== 'none' && groups.length > 1 && (
            <button type="button" onClick={() => setClosed(allClosed ? new Set() : new Set(groups.map(g => g.key)))} className="hover:text-white hover:underline">{allClosed ? 'Expand all' : 'Collapse all'}</button>
          )}
          <label className="flex items-center gap-1.5">Group by
            <select value={groupBy} onChange={e => changeGroup(e.target.value as GroupBy)} className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-white">
              {GROUPS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
        </div>
      </div>
      {error && <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">{error}</p>}
      {!bundles && !error && <p className="py-8 text-center text-sm text-slate-500">Loading…</p>}
      {bundles && shown.length === 0 && (
        <p className="py-8 text-center text-sm text-slate-500">
          {view === 'mine_to_check' ? 'Nothing waiting for you to check in this range. 🎉' : view === 'issues' ? 'No open issues.' : 'Nothing here in this range.'}
        </p>
      )}
      <div className="space-y-4">
        {shown.length > 0 && groups.map(g => {
          const hidden = groupBy !== 'none' && closed.has(g.key);
          const todo = g.items.filter(needsCheck).length, issues = g.items.filter(b => b.status === 'issue').length;
          const changes = g.items.reduce((n, b) => n + b.rows.length, 0);
          return (
            <section key={g.key} className="space-y-2">
              {groupBy !== 'none' && (
                <button type="button" onClick={() => toggleGroup(g.key)} aria-expanded={!hidden}
                  className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-slate-800/60 px-3 py-2 text-left hover:bg-slate-800">
                  <span className="text-slate-400">{hidden ? '▸' : '▾'}</span>
                  <span className="text-sm font-semibold text-white">{g.label}</span>
                  <span className="text-xs text-slate-400">{g.items.length} item{g.items.length === 1 ? '' : 's'} · {changes} change{changes === 1 ? '' : 's'}</span>
                  {issues > 0 && <span className="text-xs text-red-300">{issues} with open issues</span>}
                  <span className={`ml-auto text-xs ${todo ? 'text-amber-200' : 'text-slate-500'}`}>{todo ? `${todo} to check` : 'nothing to check'}</span>
                </button>
              )}
              {!hidden && g.items.map(b => (
                <BundleCard key={b.key} b={b} open={open.has(b.key)} onToggle={() => toggle(b.key)} busy={busy} post={post} canClients={canClients} onZoom={setZoom} />
              ))}
            </section>
          );
        })}
      </div>
      {zoom && <Lightbox src={zoom} onClose={() => setZoom(null)} />}
    </div>
  );
}

function BundleCard({ b, open, onToggle, busy, post, canClients, onZoom }: {
  b: QaBundle; open: boolean; onToggle: () => void; busy: boolean; canClients: boolean;
  post: (body: Record<string, unknown>) => Promise<boolean>; onZoom: (src: string) => void;
}) {
  const [comment, setComment] = useState('');
  const newest = b.rows.reduce((m, r) => (r.time > m ? r.time : m), '');
  const cats = Object.entries(b.rows.reduce<Record<string, number>>((m, r) => { m[r.category] = (m[r.category] ?? 0) + 1; return m; }, {}))
    .sort((x, y) => y[1] - x[1]).slice(0, 4);
  const issueFor = (r: LogRow) => b.issues.find(i => i.accountId === r.accountId && i.eventKey === r.eventKey);
  const st = STATUS[b.status];

  return (
    <div className={`rounded-xl border bg-slate-900/40 ${b.status === 'issue' ? 'border-red-500/30' : 'border-slate-800'}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5">
        <button type="button" onClick={onToggle} className="text-slate-400 hover:text-white" aria-expanded={open} aria-label="Show changes">{open ? '▾' : '▸'}</button>
        <span className={`rounded-full border px-2 py-0.5 text-[11px] ${st.cls}`}>{st.label}{b.status === 'issue' ? ` (${b.openIssues})` : b.status === 'recheck' ? ` (${b.newSince})` : ''}</span>
        <span className="w-28 text-xs text-slate-400">{dayLabel(b.day)}</span>
        <span className="min-w-[180px] flex-1 text-sm">
          {canClients ? <a href={`/admin/clients/${b.clientId}`} className="text-slate-100 hover:text-blue-300 hover:underline">{b.clientName}</a> : <span className="text-slate-100">{b.clientName}</span>}
        </span>
        <span className="flex w-44 items-center gap-2 text-xs text-slate-300">
          <Avatar name={b.authorLabel} /><span className="truncate" title={b.authorLabel}>{shortName(b.authorLabel)}{b.mine && <span className="text-slate-500"> (you)</span>}</span>
        </span>
        <button type="button" onClick={onToggle} className="flex flex-wrap items-center gap-1 text-xs text-slate-300 hover:text-white">
          <span className="font-semibold">{b.rows.length}</span> change{b.rows.length === 1 ? '' : 's'}
          {cats.map(([c, n]) => <span key={c} className={`rounded-full border px-1.5 text-[10px] ${CAT_CLS[c as LogRow['category']]}`}>{CATEGORY_LABEL[c as LogRow['category']]} {n}</span>)}
          {b.flagged > 0 && <span className="rounded-full border border-red-500/40 bg-red-500/10 px-1.5 text-[10px] text-red-200">⚠ {b.flagged} tagged</span>}
        </button>
        <span className="ml-auto text-[11px] text-slate-500">
          {b.checkedEmail ? <>checked by {shortName(b.checkedEmail)} · {fmtWhen(b.checkedAt!)}{b.comment ? ` · “${b.comment}”` : ''}</> : b.status === 'exempt' ? '' : 'not checked yet'}
        </span>
      </div>

      {open && (
        <div className="border-t border-slate-800 px-3 py-3">
          <div className="space-y-2">
            {b.rows.map(r => (
              <ChangeLine key={rowKey(r)} r={r} issue={issueFor(r)} mine={b.mine} clientId={b.clientId} busy={busy} post={post} canClients={canClients} onZoom={onZoom} />
            ))}
          </div>
          {b.status === 'exempt' && <p className="mt-3 border-t border-slate-800 pt-3 text-[11px] text-slate-500">This person&apos;s work doesn&apos;t need a check. You can still raise an issue on a change.</p>}
          {!b.mine && b.status !== 'exempt' && (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-800 pt-3">
              <input value={comment} onChange={e => setComment(e.target.value)} maxLength={1000} placeholder="Optional comment for the check"
                className="w-72 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs text-white placeholder:text-slate-500" />
              <button type="button" disabled={busy}
                onClick={async () => { if (await post({ op: 'check', clientId: b.clientId, authorKey: b.authorKey, day: b.day, checkedThrough: newest, comment })) setComment(''); }}
                className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50">
                ✓ {b.checkedEmail ? 'Check again' : 'Mark checked'}
              </button>
              {b.checkedEmail && (
                <button type="button" disabled={busy} onClick={() => post({ op: 'uncheck', clientId: b.clientId, authorKey: b.authorKey, day: b.day })}
                  className="text-xs text-slate-400 hover:text-white hover:underline">Undo my check</button>
              )}
              {b.openIssues > 0 && <span className="text-[11px] text-red-300">{b.openIssues} open issue{b.openIssues === 1 ? '' : 's'} — the item stays “Issue open” until they’re fixed.</span>}
            </div>
          )}
          {b.mine && b.status !== 'exempt' && <p className="mt-3 border-t border-slate-800 pt-3 text-[11px] text-slate-500">This is your work — another marketer needs to check it.</p>}
        </div>
      )}
    </div>
  );
}

function ChangeLine({ r, issue, mine, clientId, busy, post, canClients, onZoom }: {
  r: LogRow; issue: QaIssue | undefined; mine: boolean; clientId: string; busy: boolean; canClients: boolean;
  post: (body: Record<string, unknown>) => Promise<boolean>; onZoom: (src: string) => void;
}) {
  const [raising, setRaising] = useState(false);
  const [note, setNote] = useState('');
  const [diff, setDiff] = useState(false);
  const ids = { accountId: r.accountId, eventKey: r.eventKey, clientId };
  return (
    <Fragment>
      <div className={`rounded-lg border px-3 py-2 ${issue && !issue.fixedAt ? 'border-red-500/40 bg-red-500/5' : 'border-slate-800 bg-slate-950/40'}`}>
        <div className="flex flex-wrap items-start gap-3">
          <span className="w-16 shrink-0 pt-0.5 text-xs text-slate-500">{fmtClock(r.time)}</span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={`rounded-full border px-1.5 text-[10px] ${CAT_CLS[r.category]}`}>{CATEGORY_LABEL[r.category]}</span>
              <span className="text-sm text-slate-100 break-words"><ChangeText text={r.text} /></span>
            </div>
            <Context r={r} canClients={canClients} hideObject={false} />
            <Flags flags={r.flags} />
            {isLibrary(r) && <div className="mt-1.5"><LibraryThumb accountId={r.accountId} eventKey={r.eventKey} onZoom={onZoom} /></div>}
            {r.eventType === 'update_ad_creative' && (
              <button type="button" onClick={() => setDiff(d => !d)} className="mt-1 text-[11px] text-fuchsia-300 hover:underline">{diff ? '▾ Hide what changed' : '▸ What was removed / added'}</button>
            )}
          </div>
          {!mine && !issue && !raising && (
            <button type="button" onClick={() => setRaising(true)} className="shrink-0 text-[11px] text-red-300 hover:underline">⚑ Raise issue</button>
          )}
        </div>
        {diff && <div className="mt-2"><CreativeDiffPanel accountId={r.accountId} eventKey={r.eventKey} onZoom={onZoom} /></div>}
        {raising && (
          <div className="mt-2 space-y-1.5 pl-[76px]">
            <textarea value={note} onChange={e => setNote(e.target.value)} rows={2} maxLength={2000} autoFocus
              placeholder="What's wrong, and what it should be (e.g. radius should be 6 mi, not 46)"
              className="w-full max-w-xl rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs text-white placeholder:text-slate-500" />
            <div className="flex gap-2">
              <button type="button" disabled={busy || !note.trim()} onClick={async () => { if (await post({ op: 'issue', ...ids, note })) { setRaising(false); setNote(''); } }}
                className="rounded-lg bg-red-600 px-3 py-1 text-xs text-white hover:bg-red-500 disabled:opacity-50">Raise issue</button>
              <button type="button" onClick={() => setRaising(false)} className="text-xs text-slate-400 hover:underline">Cancel</button>
            </div>
          </div>
        )}
        {issue && (
          <div className={`mt-2 rounded-lg border px-2.5 py-1.5 text-xs ml-[76px] ${issue.fixedAt ? 'border-emerald-500/30 bg-emerald-500/5 text-slate-300' : 'border-red-500/30 bg-red-500/10 text-red-100'}`}>
            <div>
              <span className="font-semibold">{issue.fixedAt ? '✓ Fixed' : '⚑ Issue'}</span> from {shortName(issue.raisedEmail)} · {fmtWhen(issue.raisedAt)}: {issue.note}
            </div>
            {issue.fixedAt && <div className="text-emerald-300">Fixed by {shortName(issue.fixedEmail ?? '')} · {fmtWhen(issue.fixedAt)}{issue.fixNote ? ` — ${issue.fixNote}` : ''}</div>}
            <div className="mt-1 flex gap-3 text-[11px]">
              {!issue.fixedAt
                ? <FixButton busy={busy} onFix={n => post({ op: 'fixed', ...ids, note: n })} />
                : <button type="button" disabled={busy} onClick={() => post({ op: 'reopen', ...ids })} className="text-slate-400 hover:underline">Reopen</button>}
              <button type="button" disabled={busy} onClick={() => post({ op: 'withdraw', ...ids })} className="text-slate-500 hover:underline">Withdraw</button>
            </div>
          </div>
        )}
      </div>
    </Fragment>
  );
}

function FixButton({ busy, onFix }: { busy: boolean; onFix: (note: string) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  if (!open) return <button type="button" onClick={() => setOpen(true)} className="text-emerald-300 hover:underline">Mark fixed…</button>;
  return (
    <span className="flex items-center gap-2">
      <input value={note} onChange={e => setNote(e.target.value)} maxLength={1000} placeholder="What you changed (optional)" autoFocus
        className="w-56 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[11px] text-white placeholder:text-slate-500" />
      <button type="button" disabled={busy} onClick={async () => { if (await onFix(note)) setOpen(false); }} className="text-emerald-300 hover:underline">Save</button>
      <button type="button" onClick={() => setOpen(false)} className="text-slate-500 hover:underline">Cancel</button>
    </span>
  );
}
