'use client';

// Problems, Setup check and Weekly review tabs of Tech logs, and the before/after numbers.
import { useCallback, useEffect, useMemo, useState } from 'react';
import ClientCombobox from '@/components/ClientCombobox';
import { CHECKS, CHECK_LABEL, type CheckKey, type Impact, type QaPage, type QaSettings, type TechAlert, type WeekReview } from '@/lib/techLogs/shared';
import { ET, fmtEt } from '../marketing-logs/logUi';

const btnCls = 'rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:text-white disabled:opacity-40';
const inputCls = 'rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-sm text-white placeholder:text-slate-400';
const theadCls = 'bg-slate-900 text-[11px] uppercase tracking-wider text-slate-400';
const boxCls = 'rounded-xl border border-slate-800 overflow-x-auto [color-scheme:dark]';
const emptyCls = 'rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-10 text-center text-sm text-slate-400';
const TEAM = 'Tech team';
const plural = (n: number, w: string) => `${n.toLocaleString('en-US')} ${w}${n === 1 ? '' : 's'}`;
const daysOpen = (a: TechAlert) => Math.floor((Date.parse(a.closedAt ?? new Date().toISOString()) - Date.parse(a.openedAt)) / 86_400_000);
const overdue = (a: TechAlert, s: QaSettings) => !a.closedAt && a.status === 'open' && a.severity === 'high' && Date.now() - Date.parse(a.openedAt) > s.remindDays * 86_400_000;

async function api<T>(qs: string, body?: unknown): Promise<T> {
  let r: Response;
  try { r = await fetch(`/api/admin/tech-logs/qa${qs}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' }); } catch { throw new Error('No connection. Try again.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'That didn’t work. Try again.');
  return j as T;
}
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Before / after a moment at one club, up to 7 days each side. */
export function ImpactPanel({ locationId, at }: { locationId: string; at: string }) {
  const [d, setD] = useState<Impact | null | undefined>(undefined), [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    api<{ impact: Impact | null }>(`?${new URLSearchParams({ view: 'impact', club: locationId, at })}`).then(x => { if (live) setD(x.impact); }, e => { if (live) setErr(msg(e)); });
    return () => { live = false; };
  }, [locationId, at]);
  if (err) return <p className="text-xs text-red-300">{err}</p>;
  if (d === undefined) return <p className="text-xs text-slate-400">Loading the numbers…</p>;
  if (!d) return <p className="text-xs text-slate-400">We don’t have this club’s messages, leads and bookings yet, so there’s nothing to compare.</p>;
  if (!d.beforeDays || !d.afterDays) return <p className="text-xs text-slate-400">{!d.afterDays ? 'It happened less than a day ago (as of last night’s copy of leads and bookings). Look again tomorrow.' : 'It happened before we started copying this club’s messages, so there’s no “before” to compare.'}</p>;
  const day = (n: number, of: number) => { const v = n / of; return v >= 10 ? Math.round(v).toString() : v.toFixed(1); };
  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
      <table className="text-xs"><thead className="text-slate-400"><tr><th className="pr-6 text-left font-normal">Average per day</th><th className="px-3 text-right font-normal">{plural(d.beforeDays, 'day')} before</th><th className="px-3 text-right font-normal">{plural(d.afterDays, 'day')} after</th><th className="px-3 text-right font-normal">Change</th></tr></thead>
        <tbody>{d.rows.map(r => {
          const b = r.before / d.beforeDays, a = r.after / d.afterDays, enough = r.before >= 5, pct = b ? Math.round((100 * (a - b)) / b) : 0;
          return <tr key={r.label}><td className="py-1 pr-6 text-slate-200">{r.label}</td><td className="px-3 text-right tabular-nums text-slate-200">{day(r.before, d.beforeDays)}</td><td className="px-3 text-right tabular-nums text-slate-200">{day(r.after, d.afterDays)}</td>
            <td className={`px-3 text-right tabular-nums ${enough && pct <= -30 ? 'font-semibold text-red-300' : 'text-slate-400'}`}>{enough ? `${pct > 0 ? '+' : ''}${pct}%` : 'too few'}</td></tr>;
        })}</tbody></table>
      <p className="mt-2 text-[11px] text-slate-400">Other things can move these too, such as ad budget or holidays.{d.afterDays < 7 && ' Less than a week has passed, so weekends can skew it.'}</p>
    </div>
  );
}

const SevTag = ({ a }: { a: TechAlert }) => <span className={`rounded-full px-1.5 text-[10px] font-semibold ${a.severity === 'high' ? 'bg-red-500/15 text-red-300' : 'bg-amber-500/15 text-amber-300'}`}>{a.severity === 'high' ? 'Serious' : 'Smaller'}</span>;

function ProblemRow({ a, page, canOpenClient, onSaved }: { a: TechAlert; page: QaPage; canOpenClient: boolean; onSaved: () => Promise<void> }) {
  const [form, setForm] = useState<'ok' | 'note' | null>(null), [note, setNote] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const [more, setMore] = useState(false), [log, setLog] = useState<{ at: string; by: string; what: string }[] | null>(null);
  const send = async (body: Record<string, unknown>) => {
    setBusy(true); setErr('');
    try { await api('', { id: a.id, ...body }); setForm(null); setNote(''); setLog(null); await onSaved(); } catch (e) { setErr(msg(e)); }
    setBusy(false);
  };
  useEffect(() => { if (more && !log) api<{ log: { at: string; by: string; what: string }[] }>(`?view=log&id=${a.id}`).then(x => setLog(x.log), () => setLog([])); }, [more, log, a.id]);
  const late = overdue(a, page.settings), open = !a.closedAt, team = page.staff.find(s => s.id === page.settings.ownerId);
  const effectAt = a.sinceAt ?? null;
  return (
    <tr className={`border-t border-slate-800 align-top ${open && a.status === 'open' && a.severity === 'high' ? 'shadow-[inset_3px_0_0_0_rgb(248_113_113)]' : ''}`}>
      <td className="px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-slate-100">{a.title}</span><SevTag a={a} />
          <span className="rounded-full border border-slate-600 bg-slate-700/40 px-1.5 text-[10px] text-slate-300">{CHECK_LABEL[a.check]}</span>
          {late && <span className="rounded-full bg-red-500 px-1.5 text-[10px] font-semibold text-white">Overdue</span>}
          {open && a.status === 'fixing' && <span className="rounded-full bg-sky-500/15 px-1.5 text-[10px] font-semibold text-sky-300">Fixed, waiting for the next check</span>}
        </div>
        <p className="mt-0.5 text-xs text-slate-300">{canOpenClient && a.clientId ? <a href={`/admin/clients/${a.clientId}`} className="font-medium hover:text-blue-300 hover:underline">{a.club}</a> : a.club}</p>
        <p className="mt-1 text-xs text-slate-300">{a.message}</p>
        {a.note && <p className="mt-1 text-xs text-slate-200"><span className="text-slate-400">Note: </span>{a.note}</p>}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {open && a.status === 'open' && <button type="button" disabled={busy} onClick={() => void send({ status: 'fixing' })} className={btnCls}>{a.check === 'change' ? 'Dealt with' : 'I fixed it'}</button>}
          {open && a.status !== 'ok' && <button type="button" aria-expanded={form === 'ok'} onClick={() => setForm(f => (f === 'ok' ? null : 'ok'))} className={btnCls}>Not a problem</button>}
          {open && a.status !== 'open' && <button type="button" disabled={busy} onClick={() => void send({ status: 'open' })} className={btnCls}>Reopen</button>}
          <button type="button" aria-expanded={form === 'note'} onClick={() => setForm(f => (f === 'note' ? null : 'note'))} className={btnCls}>Add note</button>
          <button type="button" aria-expanded={more} onClick={() => setMore(m => !m)} className="text-xs text-blue-300 underline underline-offset-2 hover:text-blue-200">{more ? 'Hide details' : effectAt ? 'Effect and history' : 'History'}</button>
        </div>
        {form && <form className="mt-2 flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); void send(form === 'ok' ? { status: 'ok', note } : { note }); }}>
          <input autoFocus value={note} onChange={e => setNote(e.target.value)} maxLength={500} aria-label={form === 'ok' ? 'Why it isn’t a problem' : 'Note'} placeholder={form === 'ok' ? 'Why isn’t it a problem here?' : 'What have you found or done?'} className={`min-w-0 flex-1 basis-64 ${inputCls}`} />
          <button disabled={busy || !note.trim()} className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50">Save</button></form>}
        {err && <p role="alert" className="mt-1 text-xs text-red-300">{err}</p>}
        {more && <div className="mt-3 space-y-3">
          {effectAt && <div><p className="mb-1 text-xs font-semibold text-slate-200">Before and after {fmtEt(effectAt)}</p><ImpactPanel locationId={a.locationId} at={effectAt} /></div>}
          <div><p className="mb-1 text-xs font-semibold text-slate-200">History</p><ul className="space-y-0.5 text-xs text-slate-300">{log?.map((l, i) => <li key={i}><span className="text-slate-400">{fmtEt(l.at)}{l.by && ` · ${l.by.split('@')[0]}`}: </span>{l.what}</li>)}<li><span className="text-slate-400">{fmtEt(a.openedAt)}: </span>Found by our check</li></ul></div>
        </div>}
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 text-xs text-slate-300">{a.closedAt ? <><span className="text-emerald-300">{a.status === 'ok' ? 'Not a problem' : 'Fixed'}</span><span className="block text-slate-400">{fmtEt(a.closedAt)}</span></> : <>{daysOpen(a) ? plural(daysOpen(a), 'day') : 'Today'}<span className="block text-slate-400">since {fmtEt(a.openedAt)}</span></>}</td>
      <td className="px-3 py-2.5">{open ? <select aria-label={`Owner of ${a.title}, ${a.club}`} value={a.ownerId ?? ''} disabled={busy} onChange={e => void send({ ownerId: e.target.value || null })} className={`w-full max-w-[180px] ${inputCls}`}><option value="">{team ? `${TEAM} (${team.name})` : TEAM}</option>{page.staff.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select> : <span className="text-xs text-slate-300">{a.by ? a.by.split('@')[0] : 'Cleared at the check'}</span>}</td>
    </tr>
  );
}

function Settings({ page, onSaved }: { page: QaPage; onSaved: () => Promise<void> }) {
  const s = page.settings;
  const [owner, setOwner] = useState(s.ownerId ?? ''), [remind, setRemind] = useState(s.remind), [days, setDays] = useState(String(s.remindDays)), [weekly, setWeekly] = useState(s.weekly), [cc, setCc] = useState(s.cc.join('\n')), [left, setLeft] = useState(s.left.join('\n'));
  const [busy, setBusy] = useState(false), [res, setRes] = useState<{ ok: boolean; text: string } | null>(null);
  const lines = (v: string) => v.split(/[\s,;]+/).filter(Boolean);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setRes(null);
    try { await api('', { settings: { ownerId: owner || null, remind, remindDays: Number(days), weekly, cc: lines(cc), left: lines(left) } }); await onSaved(); setRes({ ok: true, text: 'Saved.' }); } catch (x) { setRes({ ok: false, text: msg(x) }); }
    setBusy(false);
  };
  return (
    <form onSubmit={save} className="grid gap-4 rounded-xl border border-slate-800 bg-slate-900 p-4 text-sm text-slate-200 md:grid-cols-2">
      <div className="space-y-3">
        <label className="block">Tech person<span className="block text-xs text-slate-400">Problems go to them unless someone else is picked.</span><select value={owner} onChange={e => setOwner(e.target.value)} className={`mt-1 w-full max-w-xs ${inputCls}`}><option value="">Nobody yet</option>{page.staff.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label className="flex items-center gap-2">A serious problem is overdue after <input type="number" min={1} max={30} value={days} onChange={e => setDays(e.target.value)} className={`w-16 ${inputCls}`} /> days</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={remind} onChange={e => setRemind(e.target.checked)} /> Email overdue problems every weekday at 9 AM ET</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={weekly} onChange={e => setWeekly(e.target.checked)} /> Email last week’s review on Mondays at 9 AM ET</label>
        <label className="block">Also send to (CC)<textarea value={cc} onChange={e => setCc(e.target.value)} rows={2} placeholder="name@company.com" className={`mt-1 w-full ${inputCls}`} /></label>
        {s.lastResult && <p className="text-xs text-slate-400">Last email: {s.lastResult}</p>}
      </div>
      <div className="space-y-3">
        <label className="block">People who left<span className="block text-xs text-slate-400">One email per line. Each club where they still have a GHL login becomes a problem.</span><textarea value={left} onChange={e => setLeft(e.target.value)} rows={7} placeholder="former.coach@club.com" className={`mt-1 w-full ${inputCls}`} /></label>
        <div className="flex items-center gap-3"><button disabled={busy} className="rounded-lg bg-blue-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>{res && <span role={res.ok ? 'status' : 'alert'} className={res.ok ? 'text-emerald-300' : 'text-red-300'}>{res.text}</span>}</div>
        <p className="text-xs text-slate-400">Changes to people who left show at the next check.</p>
      </div>
    </form>
  );
}

export interface ProblemFilter { club: string; check: CheckKey | '' }
export function Problems({ page, reload, filter, setFilter, canOpenClient, canRun }: { page: QaPage; reload: () => Promise<void>; filter: ProblemFilter; setFilter: (f: ProblemFilter) => void; canOpenClient: boolean; canRun: boolean }) {
  const [view, setView] = useState<'open' | 'ok' | 'closed'>('open'), [sev, setSev] = useState(''), [owner, setOwner] = useState(''), [max, setMax] = useState(60), [setup, setSetup] = useState(false);
  const inView = (a: TechAlert, v: typeof view) => (v === 'closed' ? !!a.closedAt : !a.closedAt && (a.status === 'ok') === (v === 'ok'));
  const scoped = page.alerts.filter(a => (!filter.club || a.locationId === filter.club) && (!sev || (sev === 'late' ? overdue(a, page.settings) : a.severity === sev)) && (!owner || (a.ownerId ?? page.settings.ownerId ?? 'team') === owner));
  const rows = scoped.filter(a => inView(a, view) && (!filter.check || a.check === filter.check));
  const counts = new Map<CheckKey, number>();
  for (const a of scoped) if (inView(a, view)) counts.set(a.check, (counts.get(a.check) ?? 0) + 1);
  const clubs = useMemo(() => page.clubs.map(c => ({ id: c.locationId, name: c.club })), [page.clubs]);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
        <select aria-label="Show" value={view} onChange={e => setView(e.target.value as typeof view)} className={inputCls}><option value="open">Open</option><option value="ok">Not a problem</option><option value="closed">Closed in the last 14 days</option></select>
        <ClientCombobox options={clubs} value={filter.club} onChange={club => setFilter({ ...filter, club })} width="w-64" />
        <select aria-label="How serious" value={sev} onChange={e => setSev(e.target.value)} className={inputCls}><option value="">Serious and smaller</option><option value="high">Serious only</option><option value="late">Overdue only</option><option value="medium">Smaller only</option></select>
        <select aria-label="Owner" value={owner} onChange={e => setOwner(e.target.value)} className={`max-w-[200px] ${inputCls}`}><option value="">Any owner</option>{!page.settings.ownerId && <option value="team">{TEAM}</option>}{page.staff.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        {canRun && <button type="button" aria-expanded={setup} onClick={() => setSetup(s => !s)} className={`ml-auto ${btnCls}`}>Settings</button>}
        <div className="flex basis-full flex-wrap gap-1.5 pt-1">{([...CHECKS, 'change'] as CheckKey[]).map(c => <button key={c} type="button" aria-pressed={filter.check === c} onClick={() => setFilter({ ...filter, check: filter.check === c ? '' : c })} className={`rounded-full border px-2 py-0.5 text-[11px] ${filter.check === c ? 'border-slate-500 bg-slate-700/60 text-slate-100' : 'border-slate-700 text-slate-400 hover:text-slate-200'}`}>{CHECK_LABEL[c]}{counts.get(c) ? <span className="ml-1 tabular-nums">{counts.get(c)}</span> : null}</button>)}</div>
      </div>
      {setup && <Settings page={page} onSaved={reload} />}
      {!rows.length ? <p className={emptyCls}>{view === 'open' ? 'No open problems here.' : view === 'ok' ? 'Nothing is marked as not a problem.' : 'Nothing closed in the last 14 days.'}</p> : (
        <div className={boxCls}><table className="w-full text-sm"><thead className={theadCls}><tr><th className="min-w-[260px] px-3 py-2 text-left">Problem</th><th className="w-40 px-3 py-2 text-left">{view === 'closed' ? 'Closed' : 'Open for'}</th><th className="w-52 px-3 py-2 text-left">{view === 'closed' ? 'By' : 'Owner'}</th></tr></thead>
          <tbody>{rows.slice(0, max).map(a => <ProblemRow key={a.id} a={a} page={page} canOpenClient={canOpenClient} onSaved={reload} />)}</tbody></table></div>
      )}
      {rows.length > max && <button type="button" onClick={() => setMax(m => m + 100)} className={btnCls}>Show more ({rows.length - max} left)</button>}
    </div>
  );
}

export function SetupCheck({ page, onOpen }: { page: QaPage; onOpen: (f: ProblemFilter) => void }) {
  const [only, setOnly] = useState(true), [text, setText] = useState('');
  const by = useMemo(() => {
    const m = new Map<string, TechAlert[]>();
    for (const a of page.alerts) if (!a.closedAt && a.check !== 'change') { const k = `${a.locationId}|${a.check}`; m.set(k, [...(m.get(k) ?? []), a]); }
    return m;
  }, [page.alerts]);
  const cell = (loc: string, c: CheckKey, unread: CheckKey[]) => {
    const l = by.get(`${loc}|${c}`) ?? [], open = l.filter(a => a.status !== 'ok');
    return open.some(a => a.severity === 'high') ? 'high' : open.length ? 'medium' : unread.includes(c) ? 'unread' : l.length ? 'ok' : 'pass';
  };
  const rows = page.clubs.map(c => ({ ...c, cells: CHECKS.map(k => cell(c.locationId, k, c.unread)) }));
  const passes = (r: typeof rows[number]) => !r.cells.includes('high');
  const shown = rows.filter(r => (!only || r.cells.some(x => x === 'high' || x === 'medium' || x === 'unread')) && r.club.toLowerCase().includes(text.trim().toLowerCase())).sort((a, b) => b.cells.filter(x => x === 'high').length - a.cells.filter(x => x === 'high').length || b.cells.filter(x => x === 'medium').length - a.cells.filter(x => x === 'medium').length || a.club.localeCompare(b.club));
  const LOOK = { high: ['✕', 'text-red-300 bg-red-500/15', 'serious problem'], medium: ['!', 'text-amber-300 bg-amber-500/15', 'smaller problem'], pass: ['✓', 'text-emerald-300', 'fine'], ok: ['✓', 'text-slate-400', 'marked not a problem'], unread: ['?', 'text-slate-400', 'couldn’t be read'] } as const;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
        <p className="text-sm text-slate-200"><span className="text-xl font-semibold text-white">{rows.filter(passes).length}</span> of {rows.length} clubs pass <span className="text-slate-400">(no serious problem)</span></p>
        <input type="search" aria-label="Find a club" value={text} onChange={e => setText(e.target.value)} placeholder="Find a club" className={`w-48 ${inputCls}`} />
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={only} onChange={e => setOnly(e.target.checked)} /> Only clubs with something to look at</label>
      </div>
      <div className={boxCls}><table className="w-full text-sm">
        <thead className={theadCls}><tr><th className="sticky left-0 bg-slate-900 px-3 py-2 text-left">Club</th>{CHECKS.map((c, i) => <th key={c} className="px-2 py-2 text-center font-medium normal-case tracking-normal">{CHECK_LABEL[c]}<span className="block tabular-nums text-slate-400">{rows.filter(r => r.cells[i] === 'pass' || r.cells[i] === 'ok').length}/{rows.length}</span></th>)}</tr></thead>
        <tbody>{shown.map(r => (
          <tr key={r.locationId} className="border-t border-slate-800 hover:bg-slate-900/40">
            <th scope="row" className="sticky left-0 min-w-[170px] max-w-[260px] bg-slate-950 px-3 py-2 text-left font-medium text-slate-100"><button type="button" onClick={() => onOpen({ club: r.locationId, check: '' })} className="text-left hover:text-blue-300 hover:underline">{r.club}</button></th>
            {r.cells.map((x, i) => {
              const [icon, cls, say] = LOOK[x], label = `${CHECK_LABEL[CHECKS[i]]}: ${say}`, first = by.get(`${r.locationId}|${CHECKS[i]}`)?.map(a => a.title).join('\n');
              return <td key={CHECKS[i]} className="px-2 py-2 text-center">{x === 'high' || x === 'medium' ? <button type="button" onClick={() => onOpen({ club: r.locationId, check: CHECKS[i] })} title={first} aria-label={`${r.club}, ${label}`} className={`inline-flex h-7 w-7 items-center justify-center rounded-md font-bold hover:ring-1 hover:ring-slate-400 ${cls}`}>{icon}</button> : <span title={label} className={`inline-flex h-7 w-7 items-center justify-center ${cls}`}><span aria-hidden="true">{icon}</span><span className="sr-only">{say}</span></span>}</td>;
            })}
          </tr>))}
          {!shown.length && <tr><td colSpan={CHECKS.length + 1} className="px-3 py-10 text-center text-slate-400">{text ? 'No club matches.' : 'Every club passes every check.'}</td></tr>}
        </tbody></table></div>
      <p className="text-[11px] text-slate-400">✕ serious · ! smaller · ✓ fine (grey: marked not a problem) · ? couldn’t be read last time. Click a mark to see what’s wrong. The standard is our own lead template: workflows 0.1 to 0.6 and the opt-out and alert tools, a working booking calendar, the ad form, the lead tag, a pipeline and no blank club details.</p>
    </div>
  );
}

const etToday = () => new Date().toLocaleDateString('en-CA', { timeZone: ET });
const shift = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const nice = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const fix = (h: number | null) => (h === null ? '—' : h < 24 ? `${Math.max(1, Math.round(h))} h` : `${(h / 24).toFixed(1)} days`);

export function WeeklyReview({ page, onOpen }: { page: QaPage; onOpen: (f: ProblemFilter) => void }) {
  const [day, setDay] = useState(etToday), [r, setR] = useState<WeekReview | null>(null), [err, setErr] = useState(''), [copied, setCopied] = useState(false);
  const load = useCallback(async () => { setErr(''); try { setR(await api<WeekReview>(`?view=week&week=${day}`)); } catch (e) { setErr(msg(e)); } }, [day]);
  useEffect(() => { void load(); }, [load]);
  if (err) return <p role="alert" className="text-sm text-red-300">{err}</p>;
  if (!r) return <p className="text-sm text-slate-400">Loading…</p>;
  const n = r.now, p = r.prev, title = `${nice(r.week)} – ${nice(shift(r.week, 6))}`, current = shift(r.week, 7) > etToday();
  const name = (id: string | null) => (id ? page.staff.find(s => s.id === id)?.name ?? 'A login that’s gone' : TEAM);
  const stat = (label: string, v: string, sub: string) => <div key={label} className="rounded-xl border border-slate-800 bg-slate-900/60 p-3"><p className="text-xs text-slate-400">{label}</p><p className="mt-0.5 text-xl font-semibold tabular-nums text-white">{v}</p><p className="text-[11px] text-slate-400">{sub}</p></div>;
  const was = (v: string | number | undefined) => (p ? `${v} the week before` : 'no earlier week to compare');
  const copy = async () => {
    const t = [`*GHL review, ${title}*`, `${n.passing} of ${n.clubs} clubs pass the setup check`, `${n.opened} new problems, ${n.closed} fixed, ${n.accepted} marked not a problem, ${n.open} still open (${n.overdue} serious and overdue)`, `Typical time to fix: ${fix(n.fixHours)}`,
      ...(r.top.length ? ['', 'Most common:', ...r.top.map(x => `• ${x.title}: ${plural(x.clubs, 'club')}`)] : []), ...(r.attention.length ? ['', 'Needs attention:', ...r.attention.map(c => `• ${c.club}: ${c.high} serious, ${c.medium} smaller`)] : [])].join('\n');
    try { await navigator.clipboard.writeText(t); setCopied(true); setTimeout(() => setCopied(false), 2500); } catch { setErr('The browser didn’t allow copying.'); }
  };
  const h2 = 'text-sm font-semibold text-slate-200', th = 'px-3 py-2 text-left', td = 'px-3 py-2 text-slate-200';
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => setDay(shift(r.week, -7))} className={btnCls}>← Earlier</button><h2 className="min-w-[130px] text-center text-sm font-semibold text-white">{title}{current && <span className="font-normal text-slate-400"> (so far)</span>}</h2><button type="button" disabled={current} onClick={() => setDay(shift(r.week, 7))} className={btnCls}>Later →</button>
        <button type="button" onClick={() => void copy()} className={`ml-auto ${btnCls}`}>{copied ? 'Copied' : 'Copy for Slack'}</button>
      </div>
      {r.firstWeek && <p className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">This is the first week of checks, so problems that were already there all count as new.</p>}
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-6">
        {stat('Clubs passing', `${n.passing} of ${n.clubs}`, was(p?.passing))}{stat('New problems', String(n.opened), was(p?.opened))}{stat('Fixed', String(n.closed), was(p?.closed))}{stat('Time to fix', fix(n.fixHours), was(p ? fix(p.fixHours) : undefined))}{stat('Still open', String(n.open), was(p?.open))}{stat('Overdue', String(n.overdue), `serious, over ${plural(page.settings.remindDays, 'day')}`)}
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <section className="space-y-2"><h2 className={h2}>Clubs that need attention</h2>{r.attention.length ? <div className={boxCls}><table className="w-full text-sm"><thead className={theadCls}><tr><th className={th}>Club</th><th className={th}>Serious</th><th className={th}>Smaller</th><th className={th}>Oldest</th></tr></thead><tbody>{r.attention.map(c => <tr key={c.locationId} className="border-t border-slate-800"><td className={td}><button type="button" onClick={() => onOpen({ club: c.locationId, check: '' })} className="text-left hover:text-blue-300 hover:underline">{c.club}</button></td><td className={td}>{c.high}</td><td className={td}>{c.medium}</td><td className={td}>{c.oldestDays ? plural(c.oldestDays, 'day') : 'Today'}</td></tr>)}</tbody></table></div> : <p className={emptyCls}>No club has a serious problem.</p>}</section>
        <section className="space-y-2"><h2 className={h2}>Most common problems</h2>{r.top.length ? <div className={boxCls}><table className="w-full text-sm"><thead className={theadCls}><tr><th className={th}>Problem</th><th className={th}>Clubs</th></tr></thead><tbody>{r.top.map(t => <tr key={t.title} className="border-t border-slate-800"><td className={td}><button type="button" onClick={() => onOpen({ club: '', check: t.check })} className="text-left hover:text-blue-300 hover:underline">{t.title}</button></td><td className={td}>{t.clubs}</td></tr>)}</tbody></table></div> : <p className={emptyCls}>Nothing is open.</p>}</section>
        <section className="space-y-2"><h2 className={h2}>Who’s fixing</h2><div className={boxCls}><table className="w-full text-sm"><thead className={theadCls}><tr><th className={th}>Owner</th><th className={th}>Open</th><th className={th}>Overdue</th><th className={th}>Fixed</th></tr></thead><tbody>{r.owners.map(o => <tr key={o.ownerId ?? 'team'} className="border-t border-slate-800"><td className={td}>{name(o.ownerId)}</td><td className={td}>{o.open}</td><td className={td}>{o.overdue}</td><td className={td}>{o.closed}</td></tr>)}{!r.owners.length && <tr><td colSpan={4} className="px-3 py-6 text-center text-slate-400">Nothing this week.</td></tr>}</tbody></table></div></section>
        <section className="space-y-2"><h2 className={h2}>Keeps coming back</h2>{r.repeats.length ? <ul className="space-y-1 rounded-xl border border-slate-800 p-3 text-sm text-slate-200">{r.repeats.map((x, i) => <li key={i}>{x.club}: {x.title} <span className="text-slate-400">({x.times} times in 60 days)</span></li>)}</ul> : <p className={emptyCls}>No problem has come back in the last 60 days.</p>}</section>
      </div>
    </div>
  );
}

/** Loads the QA data once for its three tabs. */
export function useQa(): { page: QaPage | null; error: string; reload: () => Promise<void> } {
  const [page, setPage] = useState<QaPage | null>(null), [error, setError] = useState('');
  const reload = useCallback(async () => { try { setPage(await api<QaPage>('')); setError(''); } catch (e) { setError(msg(e)); } }, []);
  useEffect(() => { void reload(); }, [reload]);
  return { page, error, reload };
}
