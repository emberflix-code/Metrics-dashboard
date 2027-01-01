'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ClientCombobox from '@/components/ClientCombobox';
import { CHANNELS, CHANNEL_LABEL, DEFAULT_KINDS, KINDS, KIND_LABEL, type Channel, type MsgGroup, type MsgKind, type MsgRow, type MsgScores, type MsgSummary, type PersonCount, type Thread, type WaitingRow } from '@/lib/messageLogs/shared';
// Same look as Marketing logs: its clock, day labels and avatars.
import { Avatar, dayLabel, ET, fmtClock, fmtEt } from '../marketing-logs/logUi';

const CHANNEL_CLS: Record<Channel, string> = {
  sms: 'bg-blue-500/10 text-blue-300 border-blue-500/30', call: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30', email: 'bg-amber-500/10 text-amber-300 border-amber-500/30',
  instagram: 'bg-fuchsia-500/10 text-fuchsia-300 border-fuchsia-500/30', facebook: 'bg-sky-500/10 text-sky-300 border-sky-500/30', other: 'bg-slate-700/40 text-slate-300 border-slate-600',
};
const ONE: Record<Channel, string> = { sms: 'Text', call: 'Call', email: 'Email', instagram: 'Instagram', facebook: 'Facebook', other: 'Message' };
const PRESETS = [['today', 'Today'], ['yesterday', 'Yesterday'], ['7', 'Last 7 days'], ['14', 'Last 14 days'], ['30', 'Last 30 days'], ['custom', 'Custom range']] as const;

const etDay = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: ET });
const back = (n: number) => { const d = new Date(`${etDay(Date.now())}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
/** ET days, today included. */
function rangeOf(preset: string, since: string, until: string): { since: string; until: string } {
  if (preset === 'custom') return { since, until };
  if (preset === 'today') return { since: back(0), until: back(0) };
  if (preset === 'yesterday') return { since: back(1), until: back(1) };
  return { since: back(Number(preset) - 1), until: back(0) };
}
const plural = (n: number, w: string) => `${n.toLocaleString('en-US')} ${w}${n === 1 ? '' : 's'}`;
const talk = (s: number) => (s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`);
const mins = (m: number | null) => (m === null ? '—' : m < 1 ? 'under 1 min' : m < 60 ? `${Math.round(m)} min` : m < 1440 ? `${(m / 60).toFixed(1)} h` : `${(m / 1440).toFixed(1)} days`);
const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '—');
const csvCell = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
const btnCls = 'rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:text-white disabled:opacity-40';
const inputCls = 'rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-sm text-white placeholder:text-slate-400';
const boxCls = 'rounded-xl border border-slate-800 overflow-x-auto';
const theadCls = 'bg-slate-900 text-[11px] uppercase tracking-wider text-slate-400';
const emptyCls = 'rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-10 text-center text-sm text-slate-400';

const ChannelTag = ({ c, n }: { c: Channel; n?: number }) => <span className={`whitespace-nowrap rounded-full border px-1.5 text-[10px] ${CHANNEL_CLS[c]}`}>{n === undefined ? ONE[c] : `${CHANNEL_LABEL[c]} ${n.toLocaleString('en-US')}`}</span>;
const TeamTag = () => <span className="rounded-full bg-blue-500/15 px-1.5 text-[10px] font-semibold text-blue-300">Our team</span>;

async function getJson<T>(qs: Record<string, string>): Promise<T> {
  let r: Response;
  try { r = await fetch(`/api/admin/message-logs?${new URLSearchParams(qs)}`, { cache: 'no-store' }); } catch { throw new Error('The messages didn’t load. Try again.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'The messages didn’t load. Try again.');
  return j as T;
}
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What a call or a delivery problem says; empty when there is nothing to add. */
function outcome(m: MsgRow): { text: string; bad: boolean } | null {
  if (m.channel === 'call') {
    if (m.status === 'completed' || m.status === 'answered') return { text: m.seconds ? `Talked ${talk(m.seconds)}` : 'Connected', bad: false };
    if (m.status === 'voicemail') return { text: 'Voicemail', bad: m.kind === 'received' };
    return { text: m.kind === 'received' ? 'Missed call' : m.status ? `No answer${m.status === 'no-answer' ? '' : ` (${m.status})`}` : 'Call', bad: m.kind === 'received' };
  }
  if (m.kind !== 'received' && (m.error || m.status === 'failed' || m.status === 'undelivered')) return { text: `Not delivered${m.error ? `: ${m.error.replace(/^Error \d+ - /, '')}` : ''}`, bad: true };
  return null;
}
const sender = (m: MsgRow) => (m.kind === 'received' ? m.contact : m.kind === 'person' ? m.by : m.kind === 'app' ? [m.app || 'Another app', m.by && `for ${m.by}`].filter(Boolean).join(' ') : KIND_LABEL[m.kind]);

function ThreadPanel({ locationId, conversationId, contact, club, onClose }: { locationId: string; conversationId: string; contact: string; club: string; onClose: () => void }) {
  const [t, setT] = useState<Thread | null>(null), [err, setErr] = useState('');
  const end = useRef<HTMLDivElement>(null), closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let live = true;
    getJson<Thread>({ view: 'thread', club: locationId, conversation: conversationId }).then(x => { if (live) setT(x); }, e => { if (live) setErr(errText(e)); });
    return () => { live = false; };
  }, [locationId, conversationId]);
  useEffect(() => { end.current?.scrollIntoView(); }, [t]);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => { window.removeEventListener('keydown', k); prev?.focus?.(); };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60" onClick={onClose}>
      <aside role="dialog" aria-modal="true" aria-label={`Conversation with ${contact}`} onClick={e => e.stopPropagation()} className="flex h-full w-full max-w-lg flex-col border-l border-slate-800 bg-slate-950">
        <header className="flex items-start gap-3 border-b border-slate-800 p-4">
          <div className="min-w-0 flex-1"><h2 className="truncate text-base font-bold text-white">{contact}</h2><p className="truncate text-xs text-slate-400">{club}</p>
            <a href={`https://app.gohighlevel.com/v2/location/${encodeURIComponent(locationId)}/conversations/conversations/${encodeURIComponent(conversationId)}`} target="_blank" rel="noreferrer" className="text-xs text-blue-300 underline underline-offset-2 hover:text-blue-200">Reply in GHL</a></div>
          <button ref={closeRef} type="button" onClick={onClose} className={btnCls}>Close</button>
        </header>
        <div className="flex-1 space-y-3 overflow-y-auto p-4 [color-scheme:dark]">
          {err && <p role="alert" className="text-sm text-red-300">{err}</p>}
          {!t && !err && <p className="text-sm text-slate-400">Loading the conversation…</p>}
          {t && !t.live && <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">GHL didn’t answer, so this is our saved copy: long messages are cut short, and the text of automatic messages isn’t included.</p>}
          {t?.messages.map((m, i) => {
            const mine = m.kind !== 'received', o = outcome(m), day = dayLabel(new Date(m.at));
            return (
              <Fragment key={m.id}>
                {(i === 0 || dayLabel(new Date(t.messages[i - 1].at)) !== day) && <p className="pt-1 text-center text-[11px] text-slate-400">{day}</p>}
                <div className={`flex ${mine ? 'justify-end' : ''}`}>
                  <div className="max-w-[85%]">
                    <div className={`whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-sm ${mine ? (m.kind === 'person' ? 'bg-blue-600 text-white' : 'bg-slate-700 text-slate-100') : 'bg-slate-800 text-slate-100'}`}>
                      {m.text || <span className="italic opacity-80">{m.channel === 'call' ? 'Phone call' : `${KIND_LABEL[m.kind]} ${ONE[m.channel].toLowerCase()} (text not saved)`}</span>}
                    </div>
                    <p className={`mt-0.5 text-[11px] text-slate-400 ${mine ? 'text-right' : ''}`}>{[sender(m), ONE[m.channel], fmtClock(m.at)].join(' · ')}{o && <span className={o.bad ? 'text-red-300' : 'text-slate-300'}> · {o.text}</span>}</p>
                  </div>
                </div>
              </Fragment>
            );
          })}
          <div ref={end} />
        </div>
      </aside>
    </div>
  );
}
interface OpenThread { locationId: string; conversationId: string; contact: string; club: string }

/** One club's messages for one day, a block per lead. Loaded when opened. */
function GroupRows({ g, qs, onThread }: { g: MsgGroup; qs: Record<string, string>; onThread: (t: OpenThread) => void }) {
  const [d, setD] = useState<{ rows: MsgRow[]; truncated: boolean } | null>(null), [err, setErr] = useState('');
  const key = JSON.stringify(qs);
  useEffect(() => {
    let live = true;
    setErr('');
    getJson<{ rows: MsgRow[]; truncated: boolean }>({ ...JSON.parse(key), view: 'rows', club: g.locationId, since: g.day, until: g.day }).then(x => { if (live) setD(x); }, e => { if (live) setErr(errText(e)); });
    return () => { live = false; };
  }, [key, g.locationId, g.day, g.total]);
  if (err || !d) return <tr className="border-t border-slate-800/70"><td /><td colSpan={2} className={`px-3 py-2 text-xs ${err ? 'text-red-300' : 'text-slate-400'}`}>{err || 'Loading…'}</td></tr>;
  const leads = new Map<string, MsgRow[]>();
  for (const r of d.rows) { const l = leads.get(r.contactId); if (l) l.push(r); else leads.set(r.contactId, [r]); }
  return (
    <>
      {Array.from(leads.entries()).map(([id, rows]) => (
        <Fragment key={id}>
          <tr className="border-t border-slate-800/70 bg-slate-900/30"><td /><td colSpan={2} className="px-3 py-2 text-xs">
            <button type="button" onClick={() => onThread({ locationId: g.locationId, conversationId: rows[0].conversationId, contact: rows[0].contact, club: g.club })} title="Open the whole conversation" className="font-semibold text-slate-200 hover:text-blue-300 hover:underline">{rows[0].contact}</button>
            <span className="text-slate-400"> {plural(rows.length, 'message')}</span></td></tr>
          {rows.map(m => {
            const o = outcome(m), from = m.kind === 'received';
            return (
              <tr key={m.id} className="border-t border-slate-800/70 bg-slate-950/40 align-top hover:bg-slate-900/40">
                <td className="whitespace-nowrap px-3 py-2 pl-6 text-xs text-slate-400">{fmtClock(m.at)}</td>
                <td className="px-3 py-2">
                  <div className="flex flex-wrap items-center gap-1.5"><ChannelTag c={m.channel} /><span className={`rounded-full px-1.5 text-[10px] font-semibold ${from ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-700/60 text-slate-200'}`}>{from ? 'Received' : 'Sent'}</span>{o && <span className={`text-xs ${o.bad ? 'text-red-300' : 'text-slate-300'}`}>{o.text}</span>}</div>
                  {m.text ? <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-100">{m.text}</p> : m.channel !== 'call' && <p className="mt-1 text-xs text-slate-400">The text of automatic and bulk messages isn’t saved. Open the conversation to read it.</p>}
                </td>
                <td className="px-3 py-2">{from ? <span className="text-xs text-slate-400">{m.by ? `Answered by ${m.by}` : 'The contact'}</span> : <span className="flex items-center gap-1.5 text-xs text-slate-300">{m.kind === 'person' && <Avatar name={m.by} />}<span className="min-w-0 truncate">{sender(m)}</span>{m.team && <TeamTag />}</span>}</td>
              </tr>
            );
          })}
        </Fragment>
      ))}
      {d.truncated && <tr className="border-t border-slate-800/70"><td /><td colSpan={2} className="px-3 py-2 text-xs text-slate-400">Showing the newest 500. Use the filters to narrow it.</td></tr>}
    </>
  );
}

function Waiting({ rows, club, onThread, onDone }: { rows: WaitingRow[]; club: string; onThread: (t: OpenThread) => void; onDone: (w: WaitingRow) => void }) {
  const [adOnly, setAdOnly] = useState(false), [age, setAge] = useState('all'), [max, setMax] = useState(100);
  const inClub = club ? rows.filter(r => r.locationId === club) : rows;
  const actions = (r: WaitingRow) => <><button type="button" onClick={() => onThread(r)} className={btnCls}>Open</button><button type="button" onClick={() => onDone(r)} title="Take this off the list. It comes back if they write or call again." className={btnCls}>No reply needed</button></>;
  const hours = (r: WaitingRow) => (Date.now() - Date.parse(r.at)) / 3_600_000;
  const shown = inClub.filter(r => (!adOnly || r.adLead) && (age === 'all' || (age === 'day' ? hours(r) <= 24 : hours(r) > 24)));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
        <select aria-label="How long" value={age} onChange={e => setAge(e.target.value)} className={inputCls}><option value="all">Any wait</option><option value="day">Under a day</option><option value="old">Over a day</option></select>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={adOnly} onChange={e => setAdOnly(e.target.checked)} /> Our ad leads only ({inClub.filter(r => r.adLead).length})</label>
        <span>{plural(shown.length, 'contact')} wrote or called last in the past 14 days, with no text or call back. Leads and members.</span>
      </div>
      {!shown.length ? <p className={emptyCls}>Nobody is waiting for a reply here.</p> : (
        <div className={boxCls}>
          <table className="w-full text-sm">
            <thead className={theadCls}><tr><th className="w-32 px-3 py-2 text-left">Waiting</th><th className="px-3 py-2 text-left">Contact</th><th className="hidden w-52 px-3 py-2 sm:table-cell"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{shown.slice(0, max).map(r => (
              <tr key={`${r.locationId}|${r.contactId}`} className={`border-t border-slate-800 align-top ${hours(r) > 24 ? 'shadow-[inset_3px_0_0_0_rgb(248_113_113)]' : ''}`}>
                <td className="whitespace-nowrap px-3 py-2.5 text-xs"><span className={`font-semibold ${hours(r) > 24 ? 'text-red-300' : 'text-slate-100'}`}>{mins(hours(r) * 60)}</span><span className="block text-slate-400">{fmtEt(r.at)}</span></td>
                <td className="px-3 py-2.5">
                  <div className="flex flex-wrap items-center gap-2"><span className="font-semibold text-slate-100">{r.contact}</span><span className="text-xs text-slate-400">{r.club}</span><ChannelTag c={r.channel} />{r.adLead && <span className="rounded-full bg-emerald-500/15 px-1.5 text-[10px] font-semibold text-emerald-300">Ad lead</span>}{r.count > 1 && <span className="text-xs text-slate-400">{r.count} messages</span>}</div>
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-200">{r.missedCall ? <span className="text-red-300">Called and nobody picked up</span> : r.text || '(no text)'}</p>
                  <div className="mt-2 flex gap-2 sm:hidden">{actions(r)}</div>
                </td>
                <td className="hidden px-3 py-2.5 sm:table-cell"><div className="flex justify-end gap-2">{actions(r)}</div></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {shown.length > max && <button type="button" onClick={() => setMax(m => m + 200)} className={btnCls}>Show more ({shown.length - max} left)</button>}
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3"><p className="text-xs text-slate-400">{label}</p><p className="mt-0.5 text-xl font-semibold tabular-nums text-white">{value}</p><p className="text-[11px] text-slate-400">{sub}</p></div>;
}
function Scores({ s, canOpenClient, onClub }: { s: MsgScores; canOpenClient: boolean; onClub: (id: string) => void }) {
  type Col = 'club' | 'newLeads' | 'contacted' | 'firstMin' | 'replyMin' | 'waiting' | 'texts' | 'calls' | 'seconds';
  const [sort, setSort] = useState<{ by: Col; desc: boolean }>({ by: 'waiting', desc: true });
  const val = (c: MsgScores['clubs'][number], k: Col) => (k === 'contacted' ? (c.newLeads ? c.contacted / c.newLeads : null) : c[k]);
  const clubs = [...s.clubs].sort((a, b) => {
    const x = val(a, sort.by), y = val(b, sort.by);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1; // no figure: always last
    return (typeof x === 'string' ? x.localeCompare(String(y)) : x - Number(y)) * (sort.desc ? -1 : 1);
  });
  const th = (by: Col, label: string, help = '', left = false) => (
    <th aria-sort={sort.by === by ? (sort.desc ? 'descending' : 'ascending') : 'none'} className={`px-3 py-2 ${left ? 'text-left' : 'text-right'}`} title={help || undefined}>
      <button type="button" onClick={() => setSort(o => ({ by, desc: o.by === by ? !o.desc : by !== 'club' }))} className="uppercase tracking-wider hover:text-white">{label}{sort.by === by ? (sort.desc ? ' ↓' : ' ↑') : ''}</button></th>
  );
  const num = 'px-3 py-2 text-right tabular-nums text-slate-200 whitespace-nowrap';
  function exportCsv() {
    const lines = [['Club', 'New ad leads', 'Contacted', 'First contact (median minutes)', 'Reply time (median minutes)', 'Waiting now', 'Texts by people', 'Calls by people', 'Talk time (minutes)'], ...clubs.map(c => [c.club, c.newLeads, c.contacted, c.firstMin?.toFixed(1) ?? '', c.replyMin?.toFixed(1) ?? '', c.waiting, c.texts, c.calls, (c.seconds / 60).toFixed(1)].map(String)),
      [], ['Person', 'Our team', 'Clubs', 'Texts', 'Calls', 'Calls answered', 'Talk time (minutes)', 'Other messages', 'Replies', 'Reply time (median minutes)'], ...s.people.map(p => [p.name, p.team ? 'yes' : 'no', p.clubs, p.texts, p.calls, p.answered, (p.seconds / 60).toFixed(1), p.other, p.replies, p.replyMin?.toFixed(1) ?? ''].map(String))];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.map(l => l.map(csvCell).join(',')).join('\n')], { type: 'text/csv' }));
    a.download = `messaging-${etDay(Date.now())}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Stat label="New ad leads contacted" value={pct(s.all.contacted, s.all.newLeads)} sub={`${s.all.contacted.toLocaleString('en-US')} of ${s.all.newLeads.toLocaleString('en-US')} got a text or call from a person or assistant`} />
        <Stat label="Time to first contact" value={mins(s.all.firstMin)} sub="median, for leads who were contacted" />
        <Stat label="Time to reply" value={mins(s.all.replyMin)} sub={`median of ${plural(s.all.replies, 'reply').replace('replys', 'replies')}`} />
        <Stat label="Waiting now" value={s.all.waiting.toLocaleString('en-US')} sub="contacts who wrote or called last" />
      </div>
      <section className="space-y-2">
        <div className="flex items-center justify-between"><h2 className="text-sm font-semibold text-slate-200">By club</h2><button type="button" onClick={exportCsv} className={btnCls}>Export CSV</button></div>
        <div className={boxCls}><table className="w-full text-sm">
          <thead className={theadCls}><tr>{th('club', 'Club', '', true)}{th('newLeads', 'New ad leads', 'New contacts with the club’s Leads Tag')}{th('contacted', 'Contacted')}{th('firstMin', 'First contact')}{th('replyMin', 'Reply time')}{th('waiting', 'Waiting now')}{th('texts', 'Texts', 'Sent by a person')}{th('calls', 'Calls', 'Made by a person')}{th('seconds', 'Talk time')}</tr></thead>
          <tbody>{clubs.map(c => (
            <tr key={c.locationId} className="border-t border-slate-800 hover:bg-slate-900/40">
              <td className="min-w-[200px] px-3 py-2">{canOpenClient && c.clientId ? <a href={`/admin/clients/${c.clientId}`} className="font-medium text-slate-100 hover:text-blue-300 hover:underline">{c.club}</a> : <span className="font-medium text-slate-100">{c.club}</span>}</td>
              <td className={num}>{c.newLeads}</td><td className={num}>{pct(c.contacted, c.newLeads)}</td><td className={num}>{mins(c.firstMin)}</td><td className={num}>{mins(c.replyMin)}</td>
              <td className={num}>{c.waiting ? <button type="button" onClick={() => onClub(c.locationId)} className="text-blue-300 underline underline-offset-2 hover:text-blue-200" title="See who">{c.waiting}</button> : 0}</td>
              <td className={num}>{c.texts}</td><td className={num}>{c.calls}</td><td className={num}>{c.seconds ? talk(c.seconds) : '—'}</td>
            </tr>))}</tbody>
        </table></div>
      </section>
      <section className="space-y-2">
        <h2 className="text-sm font-semibold text-slate-200">By person</h2>
        <p className="text-xs text-slate-400">Named by the GHL login that sent it. People who share a login show as one person.</p>
        <div className={boxCls}><table className="w-full text-sm">
          <thead className={theadCls}><tr><th className="px-3 py-2 text-left">Person</th>{['Clubs', 'Texts', 'Calls', 'Answered', 'Talk time', 'Other', 'Replies', 'Reply time'].map(h => <th key={h} className="px-3 py-2 text-right">{h}</th>)}</tr></thead>
          <tbody>{s.people.map(p => (
            <tr key={p.id} className="border-t border-slate-800 hover:bg-slate-900/40">
              <td className="min-w-[200px] px-3 py-2"><span className="flex items-center gap-2 text-slate-100"><Avatar name={p.name} />{p.name}{p.team && <TeamTag />}</span></td>
              <td className={num}>{p.clubs}</td><td className={num}>{p.texts}</td><td className={num}>{p.calls}</td><td className={num}>{pct(p.answered, p.calls)}</td><td className={num}>{p.seconds ? talk(p.seconds) : '—'}</td><td className={num}>{p.other}</td><td className={num}>{p.replies}</td><td className={num}>{mins(p.replyMin)}</td>
            </tr>))}</tbody>
        </table></div>
      </section>
    </div>
  );
}

type Tab = 'messages' | 'waiting' | 'scores';
export default function MessageLogsView({ canOpenClient }: { canOpenClient: boolean }) {
  const [tab, setTab] = useState<Tab>('messages');
  const [preset, setPreset] = useState('today'), [since, setSince] = useState(''), [until, setUntil] = useState('');
  const [club, setClub] = useState(''), [who, setWho] = useState(''), [text, setText] = useState(''), [q, setQ] = useState('');
  const [channels, setChannels] = useState<Set<Channel>>(new Set()), [kinds, setKinds] = useState<Set<MsgKind>>(new Set(DEFAULT_KINDS));
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const [data, setData] = useState<MsgSummary | null>(null), [waiting, setWaiting] = useState<WaitingRow[] | null>(null), [scores, setScores] = useState<MsgScores | null>(null);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [thread, setThread] = useState<OpenThread | null>(null), [undo, setUndo] = useState<WaitingRow | null>(null);
  const seq = useRef(0), scoreSeq = useRef(0);

  const range = useMemo(() => rangeOf(preset, since, until), [preset, since, until]);
  const filters = useMemo(() => ({ who, q, channels: Array.from(channels).join(','), kinds: Array.from(kinds).join(',') }), [who, q, channels, kinds]);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    setBusy(true); setError('');
    try { const j = await getJson<MsgSummary>({ club, ...range, ...filters }); if (mine === seq.current) setData(j); } catch (e) { if (mine === seq.current) setError(errText(e)); }
    if (mine === seq.current) setBusy(false);
  }, [club, range, filters]);
  const loadWaiting = useCallback(() => getJson<{ rows: WaitingRow[] }>({ view: 'waiting' }).then(j => setWaiting(j.rows), e => setError(errText(e))), []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { void loadWaiting(); }, [loadWaiting]);
  useEffect(() => {
    if (tab !== 'scores') return;
    const mine = ++scoreSeq.current;
    setScores(null);
    getJson<MsgScores>({ view: 'scores', club, ...range }).then(j => { if (mine === scoreSeq.current) setScores(j); }, e => { if (mine === scoreSeq.current) setError(errText(e)); });
  }, [tab, club, range]);
  useEffect(() => { const t = setTimeout(() => setQ(text.trim()), 350); return () => clearTimeout(t); }, [text]);
  const running = !!data?.status.running, wasRunning = useRef(false);
  useEffect(() => {
    if (!running) { if (wasRunning.current) { wasRunning.current = false; void loadWaiting(); } return; }
    wasRunning.current = true;
    const t = setInterval(() => void load(), 15_000);
    return () => clearInterval(t);
  }, [running, load, loadWaiting]);

  const updateNow = async () => {
    setError('');
    try {
      const r = await fetch('/api/admin/message-logs/sync', { method: 'POST' });
      if (!r.ok) { setError((await r.json()).error || 'The update didn’t start. Try again.'); return; }
      setData(d => d && { ...d, status: { ...d.status, running: true } });
    } catch { setError('The update didn’t start. Try again.'); }
  };
  const setDone = async (w: WaitingRow, done: boolean) => {
    setError('');
    const r = await fetch('/api/admin/message-logs/done', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ locationId: w.locationId, contactId: w.contactId, until: done ? w.at : null }) }).catch(() => null);
    if (!r?.ok) { setError('That didn’t save. Try again.'); return; }
    setWaiting(ws => ws && (done ? ws.filter(x => !(x.locationId === w.locationId && x.contactId === w.contactId)) : [...ws, w].sort((a, b) => b.at.localeCompare(a.at))));
    setUndo(done ? w : null);
  };

  const toggle = <T,>(set: (f: (s: Set<T>) => Set<T>) => void, v: T) => set(s => { const n = new Set(s); if (n.has(v)) n.delete(v); else n.add(v); return n; });
  const defaultKinds = kinds.size === DEFAULT_KINDS.length && DEFAULT_KINDS.every(k => kinds.has(k));
  const filtersOn = !!club || !!who || !!text || channels.size > 0 || !defaultKinds;
  const reset = () => { setClub(''); setWho(''); setText(''); setChannels(new Set()); setKinds(new Set(DEFAULT_KINDS)); };
  const days = useMemo(() => {
    const m = new Map<string, MsgGroup[]>();
    for (const g of data?.groups ?? []) { const l = m.get(g.day); if (l) l.push(g); else m.set(g.day, [g]); }
    return Array.from(m.entries());
  }, [data]);
  const total = (data?.groups ?? []).reduce((n, g) => n + g.total, 0), st = data?.status;
  const closeThread = useCallback(() => setThread(null), []);

  const card = (p: PersonCount) => (
    <button key={p.id} type="button" aria-pressed={who === p.id} onClick={() => setWho(who === p.id ? '' : p.id)} title={`Show only ${p.name}`} className={`flex min-w-[190px] max-w-[260px] flex-col rounded-xl border px-3 py-2 text-left transition-colors hover:border-slate-600 hover:bg-slate-900 ${who === p.id ? 'border-blue-500 bg-slate-900' : 'border-slate-800 bg-slate-900/60'}`}>
      <span className="flex items-center gap-2"><Avatar name={p.name} /><span className="min-w-0"><span className="block truncate text-xs text-slate-300">{p.name}</span><span className="block text-[11px] text-slate-400"><span className="text-base font-semibold text-white">{(p.texts + p.calls + p.other).toLocaleString('en-US')}</span> sent · {plural(p.clubs, 'club')}</span></span></span>
      <span className="mt-1.5 flex flex-wrap gap-1">{p.team && <TeamTag />}{p.texts > 0 && <ChannelTag c="sms" n={p.texts} />}{p.calls > 0 && <ChannelTag c="call" n={p.calls} />}{p.seconds > 0 && <span className="text-[10px] text-slate-400">{talk(p.seconds)} on calls</span>}</span>
    </button>
  );

  function renderGroup(g: MsgGroup) {
    const key = `${g.day}|${g.locationId}`, open = opened.has(key);
    return (
      <Fragment key={key}>
        <tr className="cursor-pointer border-t border-slate-800 bg-slate-900/50 align-top hover:bg-slate-900/80" onClick={() => toggle(setOpened, key)}>
          <td className="whitespace-nowrap px-3 py-2.5 text-xs text-slate-400">{fmtClock(g.last)}{fmtClock(g.first) !== fmtClock(g.last) && <span className="block">from {fmtClock(g.first)}</span>}</td>
          <td className="px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} ${g.club}’s messages`} onClick={ev => { ev.stopPropagation(); toggle(setOpened, key); }} className="text-slate-400 hover:text-white">{open ? '▾' : '▸'}</button>
              {canOpenClient && g.clientId ? <a href={`/admin/clients/${g.clientId}`} onClick={ev => ev.stopPropagation()} className="font-semibold text-slate-100 hover:text-blue-300 hover:underline">{g.club}</a> : <span className="font-semibold text-slate-100">{g.club}</span>}
              <span className="text-xs text-slate-400">{plural(g.total, 'message')}</span>
              {g.received > 0 && <span className="rounded-full bg-emerald-500/15 px-1.5 text-[10px] font-semibold text-emerald-300">{g.received} received</span>}
              {CHANNELS.filter(c => g.channels[c]).map(c => <ChannelTag key={c} c={c} n={g.channels[c]} />)}
              {g.seconds > 0 && <span className="text-xs text-slate-400">{talk(g.seconds)} on calls</span>}
            </div>
          </td>
          <td className="px-3 py-2.5">{g.people.length ? <div className="flex items-center gap-1">{g.people.slice(0, 3).map(p => <span key={p} title={p}><Avatar name={p} /></span>)}<span className="ml-1 truncate text-xs text-slate-300">{g.people.slice(0, 2).join(', ')}{g.people.length > 2 ? ` +${g.people.length - 2}` : ''}</span></div> : <span className="text-xs text-slate-400">Nobody</span>}</td>
        </tr>
        {open && <GroupRows g={g} qs={filters} onThread={setThread} />}
      </Fragment>
    );
  }

  const chip = (on: boolean, cls: string) => `rounded-full border px-2 py-0.5 text-[11px] ${on ? cls : 'border-slate-700 text-slate-400 hover:text-slate-200'}`;
  const waitingN = waiting ? (club ? waiting.filter(w => w.locationId === club).length : waiting.length) : null;
  return (
    <div className="mt-5 space-y-4">
      <div className="flex gap-1 border-b border-slate-800" role="tablist">
        {([['messages', 'Messages'], ['waiting', 'Waiting for a reply'], ['scores', 'Reply times']] as const).map(([t, l]) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === t ? 'border-blue-500 text-white' : 'border-transparent text-slate-400 hover:text-white'}`}>
            {l}{t === 'waiting' && waitingN !== null && <span className={`ml-1.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${waitingN ? 'bg-red-500/15 text-red-300' : 'bg-emerald-500/15 text-emerald-300'}`}>{waitingN.toLocaleString('en-US')}</span>}
          </button>
        ))}
      </div>
      {error && <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">{error}</p>}

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
        {tab !== 'waiting' && <>
          <select aria-label="Dates" value={preset} onChange={e => setPreset(e.target.value)} className={inputCls}>{PRESETS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          {preset === 'custom' && <>
            <input type="date" aria-label="From" value={since} max={until || undefined} onChange={e => setSince(e.target.value)} className={`${inputCls} [color-scheme:dark]`} />
            <span className="text-xs text-slate-400">to</span>
            <input type="date" aria-label="To" value={until} min={since || undefined} onChange={e => setUntil(e.target.value)} className={`${inputCls} [color-scheme:dark]`} />
          </>}
        </>}
        <ClientCombobox options={data?.clubs ?? []} value={club} onChange={setClub} width="w-64" />
        {tab === 'messages' && <>
          <select aria-label="Who" value={who} onChange={e => setWho(e.target.value)} className={`max-w-[240px] ${inputCls}`}>
            <option value="">Everyone</option><option value="team">Our team</option><option value="club">Club staff</option>
            {data?.senders.map(p => <option key={p.id} value={p.id}>{p.name}{p.team ? ' (our team)' : ''}</option>)}
            {who && who !== 'team' && who !== 'club' && !data?.senders.some(p => p.id === who) && <option value={who}>Selected person</option>}
          </select>
          <input type="search" aria-label="Search" value={text} onChange={e => setText(e.target.value)} placeholder="Search name, phone, words" className={`w-56 ${inputCls}`} />
        </>}
        {filtersOn && <button type="button" onClick={reset} className="text-xs text-slate-400 hover:text-white hover:underline">Reset filters</button>}
        <button type="button" onClick={() => void updateNow()} disabled={!data || running} className={`ml-auto ${btnCls}`}>{running ? 'Updating…' : 'Update now'}</button>
        {tab === 'messages' && (
          <div className="flex basis-full flex-wrap items-center gap-1.5 pt-1">
            {KINDS.map(k => <button key={k} type="button" aria-pressed={kinds.has(k)} onClick={() => toggle(setKinds, k)} className={chip(kinds.has(k), 'border-slate-500 bg-slate-700/60 text-slate-100')}>{KIND_LABEL[k]}{data?.kinds[k] ? <span className="ml-1 tabular-nums">{data.kinds[k]!.toLocaleString('en-US')}</span> : null}</button>)}
            <span className="mx-1 h-4 w-px bg-slate-700" aria-hidden="true" />
            {CHANNELS.filter(c => c !== 'other' || data?.channels.other).map(c => <button key={c} type="button" aria-pressed={channels.has(c)} onClick={() => toggle(setChannels, c)} className={chip(channels.has(c), CHANNEL_CLS[c])}>{CHANNEL_LABEL[c]}{data?.channels[c] ? <span className="ml-1 tabular-nums">{data.channels[c]!.toLocaleString('en-US')}</span> : null}</button>)}
          </div>
        )}
      </div>
      {running && <p role="status" className="text-xs text-slate-300">Copying new messages from every club now. This takes a few minutes; they show here on their own.</p>}

      {tab === 'waiting' && <>
        {undo && <p role="status" className="flex items-center gap-3 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200">Took {undo.contact} off the list. <button type="button" onClick={() => void setDone(undo, false)} className="text-blue-300 underline underline-offset-2 hover:text-blue-200">Undo</button></p>}
        {waiting ? <Waiting rows={waiting} club={club} onThread={setThread} onDone={w => void setDone(w, true)} /> : <p className="text-sm text-slate-400">Loading…</p>}
      </>}
      {tab === 'scores' && (scores ? <Scores s={scores} canOpenClient={canOpenClient} onClub={id => { setClub(id); setTab('waiting'); }} /> : <p className="text-sm text-slate-400">Loading…</p>)}
      {tab === 'messages' && <>
        {data && data.people.length > 1 && <div className="flex gap-2 overflow-x-auto pb-1 [color-scheme:dark]">{data.people.map(card)}</div>}
        <div className={`rounded-xl border border-slate-800 overflow-x-auto xl:overflow-visible ${busy && data && !running ? 'opacity-60' : ''}`} aria-busy={busy}>
          <table className="w-full text-sm">
            <thead className={`sticky top-0 z-10 ${theadCls}`}><tr><th className="w-24 whitespace-nowrap px-3 py-2 text-left">Time (ET)</th><th className="min-w-[220px] px-3 py-2 text-left">Messages</th><th className="w-64 px-3 py-2 text-left">Who</th></tr></thead>
            <tbody>
              {!data && !error && <tr><td colSpan={3} className="px-3 py-10 text-center text-slate-400">Loading…</td></tr>}
              {data && !days.length && <tr><td colSpan={3} className="px-3 py-10 text-center text-slate-400">{filtersOn ? 'No messages match these filters.' : st?.clubs ? 'No messages in this range.' : 'Messages show here after the first copy from GHL.'}</td></tr>}
              {days.map(([day, groups]) => (
                <Fragment key={day}>
                  <tr className="bg-slate-900/80"><td colSpan={3} className="px-3 py-1.5 text-xs font-semibold text-slate-200">{dayLabel(new Date(`${day}T17:00:00Z`))} <span className="font-normal text-slate-400">· {plural(groups.reduce((n, g) => n + g.total, 0), 'message')} · {plural(groups.length, 'client')}</span></td></tr>
                  {groups.map(renderGroup)}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </>}
      {data && st && <p className="text-[11px] text-slate-400">{tab === 'messages' && `${plural(total, 'message')} · `}all times Eastern (ET) · {st.lastFinishedAt ? `last updated ${fmtEt(st.lastFinishedAt)}, ${st.clubs} clubs` : 'not updated yet'}{st.since && ` · messages since ${fmtEt(st.since)}`} · kept {st.keepDays} days</p>}
      {st && st.failed.length > 0 && (
        <details className="rounded-xl border border-slate-800 bg-slate-900/40 p-3">
          <summary className="cursor-pointer text-sm text-amber-300">{plural(st.failed.length, 'club')} couldn’t be fully updated</summary>
          <ul className="mt-2 space-y-1 text-xs text-slate-300">{st.failed.map(x => <li key={x.club}><span className="font-medium text-slate-100">{x.club}</span>: {x.error}</li>)}</ul>
        </details>
      )}
      {thread && <ThreadPanel {...thread} onClose={closeThread} />}
    </div>
  );
}
