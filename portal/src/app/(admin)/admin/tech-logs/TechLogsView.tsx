'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ClientCombobox from '@/components/ClientCombobox';
import { KINDS, KIND_LABEL, type Change, type Kind, type TechAlert, type TechEvent, type TechLogsPage } from '@/lib/techLogs/shared';
// Same look as Marketing logs: its clock, day labels and avatars.
import { Avatar, dayLabel, ET, fmtClock, fmtEt } from '../marketing-logs/logUi';

type Area = Kind | 'other';
const AREAS: Area[] = [...KINDS, 'other'];
const AREA_CLS: Record<Area, string> = {
  connection: 'bg-red-500/10 text-red-300 border-red-500/30', workflow: 'bg-blue-500/10 text-blue-300 border-blue-500/30', calendar: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30',
  user: 'bg-amber-500/10 text-amber-300 border-amber-500/30', funnel: 'bg-fuchsia-500/10 text-fuchsia-300 border-fuchsia-500/30', pipeline: 'bg-violet-500/10 text-violet-300 border-violet-500/30',
  form: 'bg-teal-500/10 text-teal-300 border-teal-500/30', survey: 'bg-teal-500/10 text-teal-300 border-teal-500/30', custom_field: 'bg-sky-500/10 text-sky-300 border-sky-500/30',
  custom_value: 'bg-sky-500/10 text-sky-300 border-sky-500/30', tag: 'bg-slate-700/40 text-slate-300 border-slate-600', location: 'bg-slate-700/40 text-slate-300 border-slate-600', other: 'bg-slate-700/40 text-slate-300 border-slate-600',
};
const PRESETS = [['today', 'Today'], ['yesterday', 'Yesterday'], ['7', 'Last 7 days'], ['14', 'Last 14 days'], ['30', 'Last 30 days'], ['all', 'All history'], ['custom', 'Custom range']] as const;

const etDay = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: ET });
const back = (n: number) => { const d = new Date(`${etDay(Date.now())}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
/** ET days, today included. */
function rangeOf(preset: string, since: string, until: string): { since: string; until: string } {
  if (preset === 'all') return { since: '', until: '' };
  if (preset === 'custom') return { since, until };
  if (preset === 'today') return { since: back(0), until: back(0) };
  if (preset === 'yesterday') return { since: back(1), until: back(1) };
  return { since: back(Number(preset) - 1), until: back(0) };
}
/** Cards are narrow: shorten the brand so the place shows. */
const cardName = (n: string) => n.replace(/^Alloy Personal Training\s+/i, 'Alloy ').replace(/^Anytime Fitness\s+/i, 'AF ');
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const linkCls = 'text-blue-300 hover:text-blue-200 underline underline-offset-2';
const btnCls = 'rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:text-white disabled:opacity-40';
const csvCell = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;

function countAreas(events: TechEvent[]): [Area, number][] {
  const m = new Map<Area, number>();
  for (const e of events) m.set(e.kind, (m.get(e.kind) ?? 0) + 1);
  return Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
}
const AreaTag = ({ a, n }: { a: Area; n?: number }) => <span className={`whitespace-nowrap rounded-full border px-1.5 text-[10px] ${AREA_CLS[a]}`}>{KIND_LABEL[a]}{n !== undefined && ` ${n}`}</span>;

/** The small print under a change. */
function notes(e: TechEvent): string {
  return [
    e.action === 'edited' && !e.changes.length && 'GHL shows it was edited, but not what changed inside',
    e.saves && e.saves > 1 && `saved ${e.saves} times since the last check`,
    e.action === 'last_edit' && 'Before tracking started',
    e.note,
    !e.exact && e.after && `GHL gives no time for this: it happened between ${fmtEt(e.after)} and ${fmtEt(e.at)} ET`,
  ].filter(Boolean).join(' · ');
}
const changeText = (c: Change) => (c.added || c.removed ? `${c.field}: ${[c.added && `added ${c.added.join(', ')}`, c.removed && `removed ${c.removed.join(', ')}`].filter(Boolean).join('; ')}` : `${c.field}: ${c.before !== undefined ? `${c.before || '(empty)'} → ` : ''}${c.after || '(empty)'}`);

/** The headline for a change: what someone would say happened. */
function verb(e: TechEvent): { text: string; tone: string } {
  const plain = 'bg-slate-700/60 text-slate-200', green = 'bg-emerald-500/15 text-emerald-300', red = 'bg-red-500/15 text-red-300', amber = 'bg-amber-500/15 text-amber-300';
  if (e.action === 'added') return { text: 'Added', tone: green };
  if (e.action === 'removed') return { text: 'Removed', tone: red };
  if (e.action === 'reconnected') return { text: 'Reconnected', tone: green };
  if (e.action === 'last_edit') return { text: e.kind === 'connection' ? 'Connected' : 'Last edited', tone: plain };
  if (e.action === 'imported') return { text: 'Audit log', tone: plain };
  const find = (f: string) => e.changes.find(c => c.field === f)?.after;
  if (e.kind === 'workflow' && find('Status')) return find('Status') === 'published' ? { text: 'Turned on', tone: green } : { text: 'Turned off', tone: amber };
  if (find('Active')) return find('Active') === 'Yes' ? { text: 'Turned on', tone: green } : { text: 'Turned off', tone: amber };
  if (find('Expired') === 'Yes') return { text: 'Expired', tone: red };
  if (e.changes.length === 1 && e.changes[0].field === 'Name') return { text: 'Renamed', tone: plain };
  return { text: 'Edited', tone: plain };
}

function Diff({ c }: { c: Change }) {
  if (c.added || c.removed) {
    return (
      <li><span className="text-slate-400">{c.field}: </span>
        {c.added && <span className="text-emerald-300">added {c.added.slice(0, 12).join(', ')}{c.added.length > 12 && ` and ${c.added.length - 12} more`}</span>}
        {c.added && c.removed && <span className="text-slate-400">; </span>}
        {c.removed && <span className="text-red-300">removed {c.removed.slice(0, 12).join(', ')}{c.removed.length > 12 && ` and ${c.removed.length - 12} more`}</span>}
      </li>
    );
  }
  return <li><span className="text-slate-400">{c.field}: </span>{c.before !== undefined && <><span className="text-slate-300">{c.before || '(empty)'}</span><span className="text-slate-400"> → </span></>}<span className="text-slate-100">{c.after || '(empty)'}</span></li>;
}

function ImportBox({ clubs, onDone }: { clubs: { id: string; name: string }[]; onDone: () => void }) {
  const [club, setClub] = useState(''), [file, setFile] = useState<File | null>(null), [busy, setBusy] = useState(false), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const send = async () => {
    if (!file || !club) return;
    setBusy(true); setMsg(null);
    try {
      const f = new FormData(); f.set('file', file); f.set('club', club);
      const r = await fetch('/api/admin/tech-logs/import', { method: 'POST', body: f });
      const j = await r.json();
      if (!r.ok) setMsg({ ok: false, text: j.error || 'The file didn’t import. Try again.' });
      else {
        setMsg({ ok: true, text: [`Added ${j.imported} change${j.imported === 1 ? '' : 's'}.`, j.named && `Named the person on ${j.named} we had already found.`, j.alreadyHad && `${j.alreadyHad} were already here.`, j.skippedContacts && `Left out ${j.skippedContacts} contact, message or deal entries.`, j.unreadable && `${j.unreadable} rows couldn’t be read.`].filter(Boolean).join(' ') });
        onDone();
      }
    } catch { setMsg({ ok: false, text: 'The file didn’t import. Try again.' }); }
    setBusy(false);
  };
  return (
    <section className="bg-slate-900 border border-slate-800 rounded-xl p-4" aria-label="Add an audit log export">
      <h2 className="text-base font-bold text-white">Add who made the changes</h2>
      <p className="text-sm text-slate-400 mt-0.5">GHL already tells us who edited forms, surveys and funnels. For workflows, calendars and the rest, only its audit log does. In the club’s GHL account, open Settings → Audit Logs, export a CSV, then add it here. GHL deletes entries after 60 days.</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <ClientCombobox options={clubs} value={club} onChange={setClub} allLabel="Which club is it from?" />
        <input type="file" accept=".csv,text/csv" aria-label="Audit log CSV" onChange={e => { setFile(e.target.files?.[0] ?? null); setMsg(null); }} className="text-sm text-slate-300 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-700 file:px-3 file:py-1.5 file:text-sm file:text-white" />
        <button type="button" onClick={() => void send()} disabled={busy || !file || !club} className="px-3 py-1.5 text-sm font-semibold bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg">{busy ? 'Adding…' : 'Add'}</button>
      </div>
      {msg && <p role={msg.ok ? 'status' : 'alert'} className={`mt-2 text-sm ${msg.ok ? 'text-emerald-300' : 'text-red-300'}`}>{msg.text}</p>}
    </section>
  );
}

function Problems({ alerts, canOpenClient }: { alerts: TechAlert[]; canOpenClient: boolean }) {
  const open = alerts.filter(a => !a.closedAt), fixed = alerts.filter(a => a.closedAt);
  const table = (rows: TechAlert[]) => (
    <div className="rounded-xl border border-slate-800 overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-slate-900 text-[11px] uppercase tracking-wider text-slate-400"><tr>
          <th className="w-40 px-3 py-2 text-left whitespace-nowrap">First seen (ET)</th><th className="px-3 py-2 text-left">Problem</th></tr></thead>
        <tbody>{rows.map(a => (
          <tr key={a.id} className={`border-t border-slate-800 align-top ${a.closedAt ? '' : 'shadow-[inset_3px_0_0_0_rgb(248_113_113)]'}`}>
            <td className="px-3 py-2.5 text-xs text-slate-400 whitespace-nowrap">{fmtEt(a.openedAt)}{a.closedAt && <span className="block text-emerald-300">fixed by {fmtEt(a.closedAt)}</span>}</td>
            <td className="px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {canOpenClient && a.clientId ? <a href={`/admin/clients/${a.clientId}`} className="font-semibold text-slate-100 hover:text-blue-300 hover:underline">{a.club}</a> : <span className="font-semibold text-slate-100">{a.club}</span>}
                <span className={`rounded-full border px-1.5 text-[10px] ${a.kind === 'leads' ? 'border-red-500/40 bg-red-500/10 text-red-200' : 'border-amber-500/40 bg-amber-500/10 text-amber-200'}`}>{a.kind === 'leads' ? 'Leads not arriving' : 'Connection'}</span>
              </div>
              <p className="mt-1 text-xs text-slate-300">{a.message}</p>
            </td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
  return (
    <div className="space-y-4">
      {open.length ? table(open) : <p className="rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-10 text-center text-sm text-slate-400">No problems. Facebook and Instagram connections look fine, and leads are reaching GHL.</p>}
      {fixed.length > 0 && <section className="space-y-2"><h2 className="text-sm font-semibold text-slate-300">Fixed in the last 14 days</h2>{table(fixed)}</section>}
    </div>
  );
}

interface Group { key: string; id: string; clientId: string | null; name: string; events: TechEvent[]; people: string[] }
interface DayGroup { day: string; label: string; events: TechEvent[]; groups: Group[] }

export default function TechLogsView({ canRun, canOpenClient }: { canRun: boolean; canOpenClient: boolean }) {
  const [tab, setTab] = useState<'changes' | 'problems'>('changes');
  const [preset, setPreset] = useState('7'), [since, setSince] = useState(''), [until, setUntil] = useState('');
  const [club, setClub] = useState(''), [areas, setAreas] = useState<Set<Area>>(new Set()), [who, setWho] = useState('');
  const [text, setText] = useState(''), [q, setQ] = useState(''), [item, setItem] = useState<TechEvent | null>(null);
  const [byClub, setByClub] = useState(true), [allOpen, setAllOpen] = useState(false), [opened, setOpened] = useState<Set<string>>(new Set());
  const [data, setData] = useState<TechLogsPage | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [showImport, setShowImport] = useState(false);
  const seq = useRef(0);

  const qs = useMemo(() => {
    // One item's history covers everything we have, whatever the filters say.
    if (item) return new URLSearchParams({ club: item.locationId, kind: item.kind, item: item.itemId }).toString();
    return new URLSearchParams({ club, q, ...rangeOf(preset, since, until) }).toString();
  }, [item, club, q, preset, since, until]);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    setBusy(true); setError('');
    try {
      const r = await fetch(`/api/admin/tech-logs?${qs}`, { cache: 'no-store' });
      const j = await r.json();
      if (mine !== seq.current) return;
      if (r.ok) setData(j); else setError(j.error || 'The logs didn’t load. Try again.');
    } catch { if (mine === seq.current) setError('The logs didn’t load. Try again.'); }
    if (mine === seq.current) setBusy(false);
  }, [qs]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const t = setTimeout(() => setQ(text.trim()), 300); return () => clearTimeout(t); }, [text]);
  const running = !!data?.status.running;
  useEffect(() => { if (!running) return; const t = setInterval(() => void load(), 10_000); return () => clearInterval(t); }, [running, load]);

  const checkNow = async () => {
    setError('');
    try {
      const r = await fetch('/api/admin/tech-logs/check', { method: 'POST' });
      if (!r.ok) { setError((await r.json()).error || 'The check didn’t start. Try again.'); return; }
      setData(d => d && { ...d, status: { ...d.status, running: true } });
    } catch { setError('The check didn’t start. Try again.'); }
  };

  const rows = useMemo(() => data?.events ?? [], [data]);
  const people = useMemo(() => Array.from(new Set(rows.map(e => e.by).filter(Boolean))).sort(), [rows]);
  const scoped = useMemo(() => (who && !item ? rows.filter(e => e.by === who) : rows), [rows, who, item]);
  const shown = useMemo(() => (areas.size && !item ? scoped.filter(e => areas.has(e.kind)) : scoped), [scoped, areas, item]);
  const areaCounts = useMemo(() => new Map(countAreas(scoped)), [scoped]);
  const cards = useMemo(() => {
    const m = new Map<string, { id: string; name: string; events: TechEvent[] }>();
    for (const e of shown) { const c = m.get(e.locationId) ?? { id: e.locationId, name: e.club, events: [] }; c.events.push(e); m.set(e.locationId, c); }
    return Array.from(m.values()).sort((a, b) => b.events.length - a.events.length).slice(0, 12);
  }, [shown]);
  const days = useMemo(() => {
    const out: DayGroup[] = [], byDay = new Map<string, DayGroup>(), byKey = new Map<string, Group>();
    for (const e of shown) {
      const day = etDay(Date.parse(e.at));
      let d = byDay.get(day);
      if (!d) { d = { day, label: dayLabel(new Date(e.at)), events: [], groups: [] }; byDay.set(day, d); out.push(d); }
      d.events.push(e);
      const key = `${day}|${e.locationId}`;
      let g = byKey.get(key);
      if (!g) { g = { key, id: e.locationId, clientId: e.clientId, name: e.club, events: [], people: [] }; byKey.set(key, g); d.groups.push(g); }
      g.events.push(e);
      if (e.by && !g.people.includes(e.by)) g.people.push(e.by);
    }
    return out;
  }, [shown]);

  const toggleArea = (a: Area) => setAreas(s => { const n = new Set(s); if (n.has(a)) n.delete(a); else n.add(a); return n; });
  const toggleGroup = (k: string) => setOpened(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const filtersOn = !!club || areas.size > 0 || !!who || !!text;
  const reset = () => { setClub(''); setAreas(new Set()); setWho(''); setText(''); };
  const grouped = byClub && !item;
  const st = data?.status, problems = data?.alerts.filter(a => !a.closedAt).length ?? 0;

  function exportCsv() {
    const lines = [['Time (UTC)', 'Exact time', 'Club', 'Area', 'Item', 'What happened', 'Changes', 'Who', 'Notes', 'Source'], ...shown.map(e => [e.at, e.exact ? 'yes' : 'no', e.club, KIND_LABEL[e.kind], e.item, verb(e).text, e.changes.map(changeText).join(' | '), e.by, notes(e), e.source === 'csv' ? 'GHL audit log' : 'Our check'])];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.map(l => l.map(csvCell).join(',')).join('\n')], { type: 'text/csv' }));
    a.download = `tech-log-${etDay(Date.now())}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const people2 = (names: string[]) => (names.length ? (
    <div className="flex items-center gap-1">{names.slice(0, 3).map(p => <span key={p} title={p}><Avatar name={p} /></span>)}<span className="ml-1 truncate text-xs text-slate-300">{names.slice(0, 2).join(', ')}{names.length > 2 ? ` +${names.length - 2}` : ''}</span></div>
  ) : <span className="text-xs text-slate-400" title="GHL doesn’t say who made this kind of change. Add that club’s audit log CSV to fill it in.">Not given by GHL</span>);

  function renderRow(e: TechEvent, nested: boolean) {
    const v = verb(e), note = notes(e);
    return (
      <tr key={e.id} className={`border-t border-slate-800/70 align-top hover:bg-slate-900/40 ${nested ? 'bg-slate-950/40' : ''}`}>
        <td className={`px-3 py-2.5 text-xs text-slate-400 whitespace-nowrap ${nested ? 'pl-6' : ''}`}>{!e.exact && <span className="block">by</span>}{fmtClock(e.at)}</td>
        <td className="px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {!nested && <AreaTag a={e.kind} />}
            <span className={`rounded-full px-1.5 text-[10px] font-semibold ${v.tone}`}>{v.text}</span>
            {!item && e.itemId ? <button type="button" onClick={() => { setItem(e); window.scrollTo({ top: 0 }); }} title="See its full history" className="text-left font-medium text-slate-100 break-words hover:text-blue-300 hover:underline">{e.item}</button> : <span className="font-medium text-slate-100 break-words">{e.item}</span>}
          </div>
          {!grouped && !item && <p className="mt-1 text-[11px] text-slate-300">{e.club}</p>}
          {e.changes.length > 0 && <ul className="mt-1 text-xs space-y-0.5 break-words">{e.changes.map((c, i) => <Diff key={i} c={c} />)}</ul>}
          {note && <p className="mt-1 text-[11px] text-slate-400">{note}</p>}
        </td>
        <td className="px-3 py-2.5">{people2(e.by ? [e.by] : [])}</td>
      </tr>
    );
  }

  function renderGroup(g: Group) {
    const open = !!club || allOpen || opened.has(g.key);
    const latest = g.events[0].at, first = g.events[g.events.length - 1].at, counts = countAreas(g.events);
    return (
      <Fragment key={g.key}>
        <tr className="border-t border-slate-800 align-top cursor-pointer bg-slate-900/50 hover:bg-slate-900/80" onClick={() => toggleGroup(g.key)}>
          <td className="px-3 py-2.5 text-xs text-slate-400 whitespace-nowrap">{fmtClock(latest)}{fmtClock(first) !== fmtClock(latest) && <span className="block">from {fmtClock(first)}</span>}</td>
          <td className="px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} ${g.name}’s changes`} onClick={ev => { ev.stopPropagation(); toggleGroup(g.key); }} className="text-slate-400 hover:text-white">{open ? '▾' : '▸'}</button>
              {canOpenClient && g.clientId ? <a href={`/admin/clients/${g.clientId}`} onClick={ev => ev.stopPropagation()} className="font-semibold text-slate-100 hover:text-blue-300 hover:underline">{g.name}</a> : <span className="font-semibold text-slate-100">{g.name}</span>}
              <span className="text-xs text-slate-400">{plural(g.events.length, 'change')}</span>
              {counts.slice(0, 4).map(([a, n]) => <AreaTag key={a} a={a} n={n} />)}
            </div>
          </td>
          <td className="px-3 py-2.5">{people2(g.people)}</td>
        </tr>
        {open && counts.map(([a, n]) => (
          <Fragment key={a}>
            <tr className="border-t border-slate-800/70 bg-slate-900/30"><td /><td colSpan={2} className="px-3 py-2 text-xs"><span className="font-semibold text-slate-200">{KIND_LABEL[a]}</span> <span className="text-slate-400">{plural(n, 'change')}</span></td></tr>
            {g.events.filter(e => e.kind === a).map(e => renderRow(e, true))}
          </Fragment>
        ))}
      </Fragment>
    );
  }

  const inputCls = 'rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-sm text-white placeholder:text-slate-400';
  return (
    <div className="mt-5 space-y-4">
      <div className="flex gap-1 border-b border-slate-800" role="tablist">
        {([['changes', 'Changes'], ['problems', 'Problems now']] as const).map(([t, l]) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === t ? 'border-blue-500 text-white' : 'border-transparent text-slate-400 hover:text-white'}`}>
            {l}{t === 'problems' && data && <span className={`ml-1.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${problems ? 'bg-red-500/15 text-red-300' : 'bg-emerald-500/15 text-emerald-300'}`}>{problems}</span>}
          </button>
        ))}
      </div>
      {error && <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">{error}</p>}

      {tab === 'problems' ? (data ? <Problems alerts={data.alerts} canOpenClient={canOpenClient} /> : <p className="text-sm text-slate-400">Loading…</p>) : <>
        {item ? (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
            <AreaTag a={item.kind} />
            <p className="min-w-0 flex-1 text-sm text-slate-300">Full history of <span className="font-semibold text-white">{item.item}</span> · {item.club}</p>
            <button type="button" onClick={() => setItem(null)} className={`text-sm ${linkCls}`}>Back to all changes</button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
            <select aria-label="Dates" value={preset} onChange={e => setPreset(e.target.value)} className={inputCls}>{PRESETS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            {preset === 'custom' && <>
              <input type="date" aria-label="From" value={since} max={until || undefined} onChange={e => setSince(e.target.value)} className={`${inputCls} [color-scheme:dark]`} />
              <span className="text-xs text-slate-400">to</span>
              <input type="date" aria-label="To" value={until} min={since || undefined} onChange={e => setUntil(e.target.value)} className={`${inputCls} [color-scheme:dark]`} />
            </>}
            <ClientCombobox options={data?.clubs ?? []} value={club} onChange={setClub} width="w-64" />
            <select aria-label="Who" value={who} onChange={e => setWho(e.target.value)} className={`max-w-[240px] ${inputCls}`}>
              <option value="">Everyone</option>{people.map(p => <option key={p} value={p}>{p}</option>)}{who && !people.includes(who) && <option value={who}>{who}</option>}
            </select>
            <input type="search" aria-label="Search" value={text} onChange={e => setText(e.target.value)} placeholder="Search changes, names" className={`w-56 ${inputCls}`} />
            <label className="flex items-center gap-1.5 text-xs text-slate-400" title="One line per club per day; click it to see that club’s changes"><input type="checkbox" checked={byClub} onChange={e => setByClub(e.target.checked)} /> Group by client</label>
            {byClub && !club && <button type="button" onClick={() => { setAllOpen(v => !v); setOpened(new Set()); }} className="text-xs text-slate-400 hover:text-white hover:underline">{allOpen ? 'Collapse all' : 'Expand all'}</button>}
            {filtersOn && <button type="button" onClick={reset} className="text-xs text-slate-400 hover:text-white hover:underline">Reset filters</button>}
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {canRun && <button type="button" onClick={() => setShowImport(s => !s)} aria-expanded={showImport} className={btnCls}>Add audit log CSV</button>}
              <button type="button" onClick={exportCsv} disabled={!shown.length} className={btnCls}>Export CSV</button>
              {canRun && <button type="button" onClick={() => void checkNow()} disabled={!data || running} className={btnCls}>{running ? 'Checking…' : 'Check now'}</button>}
            </div>
            <div className="basis-full flex flex-wrap gap-1.5 pt-1">
              {AREAS.map(a => (
                <button key={a} type="button" aria-pressed={areas.has(a)} onClick={() => toggleArea(a)} className={`rounded-full border px-2 py-0.5 text-[11px] ${areas.has(a) ? AREA_CLS[a] : 'border-slate-700 text-slate-400 hover:text-slate-200'}`}>
                  {KIND_LABEL[a]}{areaCounts.get(a) ? <span className="ml-1 tabular-nums">{areaCounts.get(a)}</span> : null}
                </button>
              ))}
            </div>
          </div>
        )}
        {showImport && data && !item && <ImportBox clubs={data.clubs} onDone={() => void load()} />}
        {running && <p role="status" className="text-xs text-slate-300">Checking every club’s GHL account now. This takes a few minutes; new changes show here on their own.</p>}

        {!item && cards.length > 1 && (
          <div className="flex gap-2 overflow-x-auto pb-1 [color-scheme:dark]">
            {cards.map(c => (
              <button key={c.id} type="button" onClick={() => setClub(c.id)} title={`Show only ${c.name}`} className="flex min-w-[190px] max-w-[260px] flex-col rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2 text-left transition-colors hover:border-slate-600 hover:bg-slate-900">
                <span className="flex items-center gap-2"><Avatar name={c.name.replace(/^(Alloy Personal Training|Anytime Fitness)\s+/i, '')} />
                  <span className="min-w-0"><span className="block truncate text-xs text-slate-300">{cardName(c.name)}</span><span className="block text-[11px] text-slate-400"><span className="text-base font-semibold text-white">{c.events.length}</span> change{c.events.length === 1 ? '' : 's'}</span></span></span>
                <span className="mt-1.5 flex flex-wrap gap-1">{countAreas(c.events).slice(0, 3).map(([a, n]) => <AreaTag key={a} a={a} n={n} />)}</span>
              </button>
            ))}
          </div>
        )}

        <div className={`rounded-xl border border-slate-800 overflow-x-auto xl:overflow-visible ${busy && data && !running ? 'opacity-60' : ''}`} aria-busy={busy}>
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-slate-900 text-[11px] uppercase tracking-wider text-slate-400"><tr>
              <th className="w-24 px-3 py-2 text-left whitespace-nowrap">Time (ET)</th><th className="px-3 py-2 text-left">Change</th><th className="w-56 px-3 py-2 text-left">Who</th></tr></thead>
            <tbody>
              {!data && !error && <tr><td colSpan={3} className="px-3 py-10 text-center text-slate-400">Loading…</td></tr>}
              {data && !shown.length && <tr><td colSpan={3} className="px-3 py-10 text-center text-slate-400">{filtersOn ? 'No changes match these filters.' : st?.lastFinishedAt ? 'No changes in this range.' : 'The first check saves how every account looks now. Changes show here from the next one.'}</td></tr>}
              {days.map(d => (
                <Fragment key={d.day}>
                  <tr className="bg-slate-900/80"><td colSpan={3} className="px-3 py-1.5 text-xs font-semibold text-slate-200">{d.label} <span className="font-normal text-slate-400">· {plural(d.events.length, 'change')}{grouped && ` · ${plural(d.groups.length, 'client')}`}</span></td></tr>
                  {grouped ? d.groups.map(renderGroup) : d.events.map(e => renderRow(e, false))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
        {data && (
          <p className="text-[11px] text-slate-400">
            {plural(shown.length, 'change')}{data.truncated && ' (newest 5,000 in range: narrow the dates or filters)'} · all times Eastern (ET) · {st?.lastFinishedAt ? `last checked ${fmtEt(st.lastFinishedAt)}, ${st.clubs} clubs` : 'not checked yet'}{st?.since && ` · tracking since ${fmtEt(st.since)}`}
          </p>
        )}
        {st && st.failed.length > 0 && (
          <details className="rounded-xl border border-slate-800 bg-slate-900/40 p-3">
            <summary className="cursor-pointer text-sm text-amber-300">{plural(st.failed.length, 'club')} couldn’t be fully checked</summary>
            <ul className="mt-2 space-y-1 text-xs text-slate-300">{st.failed.map(x => <li key={x.club}><span className="font-medium text-slate-100">{x.club}</span>: {x.error}</li>)}</ul>
          </details>
        )}
      </>}
    </div>
  );
}
