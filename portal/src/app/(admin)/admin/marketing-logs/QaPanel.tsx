'use client';

// Marketing logs → QA: a marketer checks another marketer's changes, one
// client × marketer × day at a time (lib/marketingQa.ts). Checks and issues go on
// the whole item or one campaign in it, never on a single change. You can't QA your own work.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { QaBundle, QaCampaign, QaCheck, QaIssue, QaStatus } from '@/lib/marketingQa';
import { byCampaign, NO_CAMPAIGN, OMEGA, UNMATCHED } from '@/lib/marketingTargets';
import type { LogRow } from '@/lib/marketingLog';
import { CATEGORY_LABEL } from '@/lib/metaActivityFormat';
import { Avatar, CAT_CLS, fmtEt, ChangeText, Context, CreativeDiffPanel, Flags, LibraryThumb, Lightbox, fmtClock, isLibrary, rowKey, shortName } from './logUi';

const STATUS: Record<QaStatus, { label: string; cls: string }> = {
  issue: { label: 'Issue open', cls: 'border-red-500/40 bg-red-500/10 text-red-200' },
  todo: { label: 'To check', cls: 'border-amber-500/40 bg-amber-500/10 text-amber-200' },
  partial: { label: 'Partly checked', cls: 'border-amber-500/40 bg-amber-500/10 text-amber-200' },
  recheck: { label: 'New changes since check', cls: 'border-sky-500/40 bg-sky-500/10 text-sky-200' },
  exempt: { label: 'No check needed', cls: 'border-slate-600 bg-slate-700/30 text-slate-300' },
  ok: { label: 'Checked OK', cls: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200' },
};
type View = 'mine_to_check' | 'issues' | 'my_work' | 'all';
const VIEWS: [View, string][] = [['mine_to_check', 'Needs checking (not mine)'], ['issues', 'Open issues'], ['my_work', 'My work'], ['all', 'All']];

type GroupBy = 'marketer' | 'client' | 'day' | 'none';
const GROUPS: [GroupBy, string][] = [['marketer', 'Marketer'], ['client', 'Client'], ['day', 'Day'], ['none', 'No grouping']];
const GROUP_KEY = 'qaGroupBy';
const needsCheck = (b: QaBundle) => b.toCheck;

/** Omega, then changes no client matches, always sit in groups of their own under the rest. */
function groupBundles(list: QaBundle[], by: GroupBy): Group[] {
  const apart = [OMEGA, UNMATCHED].map(s => ({ key: `section:${s}`, label: s, items: list.filter(b => b.section === s).sort((a, b) => a.clientName.localeCompare(b.clientName) || b.day.localeCompare(a.day)) })).filter(g => g.items.length);
  const rest = list.filter(b => !b.section);
  return [...(rest.length ? groupClients(rest, by) : []), ...apart];
}

interface Group { key: string; label: string; items: QaBundle[] }
/** Sections in reading order: names A–Z, newest day first. Items keep the queue's order (most urgent first). */
function groupClients(list: QaBundle[], by: GroupBy): Group[] {
  if (by === 'none') return [{ key: 'all', label: '', items: list }];
  const m = new Map<string, Group>();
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
  const [info, setInfo] = useState<{ ok: boolean; text: string } | null>(null);
  const [looking, setLooking] = useState(false);
  const looked = useRef(false);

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
  // The issue email links straight to the open issues (a marketer's own work isn't in the default view).
  useEffect(() => { const v = new URLSearchParams(window.location.search).get('view'); if (VIEWS.some(([k]) => k === v)) setView(v as View); }, []);
  // Changes with no client or campaign yet: read Meta once (at most every 10 minutes for everyone), which names their campaigns.
  useEffect(() => {
    if (looked.current || !bundles?.some(b => b.section === UNMATCHED || (b.noClient && b.campaigns.some(c => c.id === NO_CAMPAIGN)))) return;
    looked.current = true; setLooking(true);
    fetch('/api/marketer/log/refresh', { method: 'POST' })
      .then(async r => { const j = await r.json(); if (!r.ok) throw new Error(j.error); if (!j.skipped) await load(); })
      .catch(() => setInfo({ ok: false, text: 'Couldn’t read Meta to categorize the changes with no matching client. Reload the page to try again.' }))
      .finally(() => setLooking(false));
  }, [bundles, load]);
  useEffect(() => {
    try { const g = localStorage.getItem(GROUP_KEY); if (GROUPS.some(([k]) => k === g)) setGroupBy(g as GroupBy); } catch { /* storage blocked */ }
  }, []);
  function changeGroup(g: GroupBy) {
    setGroupBy(g); setClosed(new Set());
    try { localStorage.setItem(GROUP_KEY, g); } catch { /* storage blocked */ }
  }

  async function post(body: Record<string, unknown>) {
    setBusy(true); setError(null); setInfo(null);
    try {
      const res = await fetch('/api/marketer/log/qa', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      if (j.email) setInfo(j.email.sentTo ? { ok: true, text: `Issue raised. Email sent to ${j.email.sentTo}.` } : { ok: false, text: `Issue raised, but no email was sent: ${j.email.notSent}` });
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
  const allClosed = groups.every(g => !g.label || closed.has(g.key));
  const toggleGroup = (k: string) => setClosed(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const toggle = (k: string) => setOpen(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 text-xs text-slate-400">
        One item = everything one marketer changed on one client that day (Eastern time; all times here are ET). Open it, look over the changes, then
        <span className="text-emerald-300"> mark checked</span> or <span className="text-red-300">raise an issue</span>, for the whole client or for one campaign.
        You can&apos;t check your own work. Automated rules and API tools aren&apos;t included, and some people&apos;s work needs no check (it&apos;s under All).
        Raising an issue emails the marketer who made the change. Omega (by location) and changes that match no client in the portal have their own groups at the end.
      </div>
      <div className="flex flex-wrap gap-1.5">
        {VIEWS.map(([v, l]) => (
          <button key={v} type="button" onClick={() => setView(v)}
            className={`rounded-full border px-3 py-1 text-xs ${view === v ? 'border-blue-500/50 bg-blue-500/15 text-blue-100' : 'border-slate-700 text-slate-400 hover:text-white'}`}>
            {l} <span className="opacity-70">{counts[v]}</span>
          </button>
        ))}
        <div className="ml-auto flex items-center gap-3 text-xs text-slate-400">
          {groups.filter(g => g.label).length > 1 && (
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
      {info && <p role="status" className={`rounded-lg border px-3 py-2 text-sm ${info.ok ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200' : 'border-amber-500/30 bg-amber-500/10 text-amber-200'}`}>{info.text}</p>}
      {looking && <p role="status" className="text-xs text-slate-400">Reading Meta to categorize the changes with no matching client… (up to 2 minutes)</p>}
      {!bundles && !error && <p className="py-8 text-center text-sm text-slate-500">Loading…</p>}
      {bundles && shown.length === 0 && (
        <p className="py-8 text-center text-sm text-slate-500">
          {view === 'mine_to_check' ? 'Nothing waiting for you to check in this range. 🎉' : view === 'issues' ? 'No open issues.' : 'Nothing here in this range.'}
        </p>
      )}
      <div className="space-y-4">
        {shown.length > 0 && groups.map(g => {
          const hidden = !!g.label && closed.has(g.key);
          const todo = g.items.filter(needsCheck).length, issues = g.items.filter(b => b.status === 'issue').length;
          const changes = g.items.reduce((n, b) => n + b.rows.length, 0);
          return (
            <section key={g.key} className="space-y-2">
              {g.label && (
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

type Post = (body: Record<string, unknown>) => Promise<boolean>;
const newestOf = (rows: LogRow[]) => rows.reduce((m, r) => (r.time > m ? r.time : m), '');

function BundleCard({ b, open, onToggle, busy, post, canClients, onZoom }: {
  b: QaBundle; open: boolean; onToggle: () => void; busy: boolean; canClients: boolean; post: Post; onZoom: (src: string) => void;
}) {
  const cats = Object.entries(b.rows.reduce<Record<string, number>>((m, r) => { m[r.category] = (m[r.category] ?? 0) + 1; return m; }, {}))
    .sort((x, y) => y[1] - x[1]).slice(0, 4);
  const st = STATUS[b.status];
  const rowsOf = new Map(byCampaign(b.rows).map(g => [g.id, g.rows]));
  const several = b.campaigns.length > 1;
  const doneCampaigns = b.campaigns.filter(c => c.status === 'ok').length;
  const target = { clientId: b.clientId, authorKey: b.authorKey, day: b.day };

  return (
    <div className={`rounded-xl border bg-slate-900/40 ${b.status === 'issue' ? 'border-red-500/30' : 'border-slate-800'}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5">
        <button type="button" onClick={onToggle} className="text-slate-400 hover:text-white" aria-expanded={open} aria-label="Show changes">{open ? '▾' : '▸'}</button>
        <span className={`rounded-full border px-2 py-0.5 text-[11px] ${st.cls}`}>{st.label}{b.status === 'issue' ? ` (${b.openIssues})` : b.status === 'recheck' ? ` (${b.newSince})` : b.status === 'partial' ? ` (${doneCampaigns} of ${b.campaigns.length})` : ''}</span>
        <span className="w-28 text-xs text-slate-400">{dayLabel(b.day)}</span>
        <span className="min-w-[180px] flex-1 text-sm">
          {canClients && !b.noClient ? <a href={`/admin/clients/${b.clientId}`} className="text-slate-100 hover:text-blue-300 hover:underline">{b.clientName}</a> : <span className="text-slate-100">{b.clientName}</span>}
        </span>
        <span className="flex w-44 items-center gap-2 text-xs text-slate-300">
          <Avatar name={b.authorLabel} /><span className="truncate" title={b.authorLabel}>{shortName(b.authorLabel)}{b.mine && <span className="text-slate-500"> (you)</span>}</span>
        </span>
        <button type="button" onClick={onToggle} className="flex flex-wrap items-center gap-1 text-xs text-slate-300 hover:text-white">
          <span className="font-semibold">{b.rows.length}</span> change{b.rows.length === 1 ? '' : 's'}{several && <span className="text-slate-500">in {b.campaigns.length} campaigns</span>}
          {cats.map(([c, n]) => <span key={c} className={`rounded-full border px-1.5 text-[10px] ${CAT_CLS[c as LogRow['category']]}`}>{CATEGORY_LABEL[c as LogRow['category']]} {n}</span>)}
          {b.flagged > 0 && <span className="rounded-full border border-red-500/40 bg-red-500/10 px-1.5 text-[10px] text-red-200">⚠ {b.flagged} tagged</span>}
        </button>
        <span className="ml-auto text-[11px] text-slate-500">
          {b.check ? <CheckedBy c={b.check} /> : b.status === 'exempt' ? '' : doneCampaigns ? `${doneCampaigns} of ${b.campaigns.length} campaigns checked` : 'not checked yet'}
        </span>
      </div>

      {open && (
        <div className="space-y-3 border-t border-slate-800 px-3 py-3">
          <TargetActions label={several ? 'Whole client' : ''} target={{ ...target, campaignId: '' }} check={b.check} issue={b.issue} newest={newestOf(b.rows)}
            mine={b.mine} exempt={b.status === 'exempt'} withComment busy={busy} post={post} />
          {b.campaigns.map(c => (
            <CampaignSection key={c.id} c={c} rows={rowsOf.get(c.id) ?? []} mine={b.mine} exempt={b.status === 'exempt'} actions={several || !!c.check || !!c.issue}
              target={{ ...target, campaignId: c.id }} busy={busy} post={post} canClients={canClients} onZoom={onZoom} />
          ))}
          {b.status === 'exempt' && <p className="text-[11px] text-slate-500">This person&apos;s work doesn&apos;t need a check. You can still raise an issue.</p>}
          {b.mine && b.status !== 'exempt' && <p className="text-[11px] text-slate-500">This is your work — another marketer needs to check it.</p>}
        </div>
      )}
    </div>
  );
}

const CheckedBy = ({ c }: { c: QaCheck }) => <>checked by {shortName(c.email)} · {fmtWhen(c.at)}{c.comment ? ` · “${c.comment}”` : ''}</>;

function CampaignSection({ c, rows, mine, exempt, actions, target, busy, post, canClients, onZoom }: {
  c: QaCampaign; rows: LogRow[]; mine: boolean; exempt: boolean; actions: boolean; target: Record<string, string>; busy: boolean; post: Post; canClients: boolean; onZoom: (src: string) => void;
}) {
  const [all, setAll] = useState(rows.length <= 8);
  const shown = all ? rows : rows.slice(0, 5);
  return (
    <section className={`rounded-lg border ${c.issue && !c.issue.fixedAt ? 'border-red-500/40' : 'border-slate-800'} bg-slate-950/40`}>
      <div className="space-y-2 border-b border-slate-800 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-slate-100 break-all">{c.name}</span>
          <span className="text-slate-500">{c.changes} change{c.changes === 1 ? '' : 's'}</span>
          {actions && !exempt && <span className={`rounded-full border px-1.5 text-[10px] ${STATUS[c.status].cls}`}>{STATUS[c.status].label}{c.status === 'recheck' ? ` (${c.newSince})` : ''}</span>}
          {c.check && <span className="text-[11px] text-slate-500"><CheckedBy c={c.check} /></span>}
        </div>
        {actions && <TargetActions label="" target={target} check={c.check} issue={c.issue} newest={newestOf(rows)} mine={mine} exempt={exempt} busy={busy} post={post} />}
      </div>
      <div className="divide-y divide-slate-800/60">
        {shown.map(r => <ChangeLine key={rowKey(r)} r={r} canClients={canClients} onZoom={onZoom} />)}
      </div>
      {rows.length > 8 && <button type="button" onClick={() => setAll(a => !a)} className="px-3 py-2 text-[11px] text-blue-300 hover:underline">{all ? 'Show fewer' : `Show all ${rows.length} changes`}</button>}
    </section>
  );
}

/** Mark checked / raise issue, for the whole client or one campaign. */
function TargetActions({ label, target, check, issue, newest, mine, exempt, withComment, busy, post }: {
  label: string; target: Record<string, string>; check: QaCheck | null; issue: QaIssue | null; newest: string; mine: boolean; exempt: boolean; withComment?: boolean; busy: boolean; post: Post;
}) {
  const [comment, setComment] = useState('');
  const [raising, setRaising] = useState(false);
  const [note, setNote] = useState('');
  if (mine && !issue) return null;
  return (
    <div className="space-y-2">
      {!mine && (
        <div className="flex flex-wrap items-center gap-2">
          {label && <span className="text-xs font-semibold text-slate-300">{label}</span>}
          {!exempt && <>
            {withComment && <input value={comment} onChange={e => setComment(e.target.value)} maxLength={1000} placeholder="Optional comment for the check"
              className="w-64 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-white placeholder:text-slate-500" />}
            <button type="button" disabled={busy} onClick={async () => { if (await post({ op: 'check', ...target, checkedThrough: newest, comment })) setComment(''); }}
              className="rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50">✓ {check ? 'Check again' : label ? 'Mark all checked' : 'Mark checked'}</button>
            {check?.mine && <button type="button" disabled={busy} onClick={() => post({ op: 'uncheck', ...target })} className="text-xs text-slate-400 hover:text-white hover:underline">Undo my check</button>}
          </>}
          {!issue && !raising && <button type="button" onClick={() => setRaising(true)} className="text-xs text-red-300 hover:underline">⚑ Raise issue</button>}
        </div>
      )}
      {raising && !issue && (
        <div className="space-y-1.5">
          <textarea value={note} onChange={e => setNote(e.target.value)} rows={2} maxLength={2000} autoFocus
            placeholder="What's wrong, and what it should be (e.g. radius should be 6 mi, not 46)"
            className="w-full max-w-xl rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs text-white placeholder:text-slate-500" />
          <div className="flex gap-2">
            <button type="button" disabled={busy || !note.trim()} onClick={async () => { if (await post({ op: 'issue', ...target, note })) { setRaising(false); setNote(''); } }}
              className="rounded-lg bg-red-600 px-3 py-1 text-xs text-white hover:bg-red-500 disabled:opacity-50">Raise issue</button>
            <button type="button" onClick={() => setRaising(false)} className="text-xs text-slate-400 hover:underline">Cancel</button>
          </div>
        </div>
      )}
      {issue && (
        <div className={`rounded-lg border px-2.5 py-1.5 text-xs ${issue.fixedAt ? 'border-emerald-500/30 bg-emerald-500/5 text-slate-300' : 'border-red-500/30 bg-red-500/10 text-red-100'}`}>
          <div className="whitespace-pre-wrap break-words"><span className="font-semibold">{issue.fixedAt ? '✓ Fixed' : '⚑ Issue'}</span> from {shortName(issue.raisedEmail)} · {fmtWhen(issue.raisedAt)}: {issue.note}</div>
          {issue.fixedAt && <div className="text-emerald-300">Fixed by {shortName(issue.fixedEmail ?? '')} · {fmtWhen(issue.fixedAt)}{issue.fixNote ? ` — ${issue.fixNote}` : ''}</div>}
          <div className="mt-1 flex gap-3 text-[11px]">
            {!issue.fixedAt
              ? <FixButton busy={busy} onFix={n => post({ op: 'fixed', ...target, note: n })} />
              : <button type="button" disabled={busy} onClick={() => post({ op: 'reopen', ...target })} className="text-slate-400 hover:underline">Reopen</button>}
            <button type="button" disabled={busy} onClick={() => post({ op: 'withdraw', ...target })} className="text-slate-500 hover:underline">Withdraw</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** One change, to read only. */
function ChangeLine({ r, canClients, onZoom }: { r: LogRow; canClients: boolean; onZoom: (src: string) => void }) {
  const [diff, setDiff] = useState(false);
  return (
    <div className="px-3 py-2">
      <div className="flex items-start gap-3">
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
      </div>
      {diff && <div className="mt-2"><CreativeDiffPanel accountId={r.accountId} eventKey={r.eventKey} onZoom={onZoom} /></div>}
    </div>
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
