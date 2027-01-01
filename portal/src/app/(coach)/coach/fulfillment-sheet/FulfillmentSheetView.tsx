'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Block, CallRow, LaunchRow, FulfillmentSheet } from '@/lib/fulfillmentSheet/board';
import type { AllBookings, Count } from '@/lib/fulfillmentSheet/bookings';
import type { DayRange, Tier } from '@/lib/fulfillmentSheet/rules';
import { cplLimits } from '@/lib/coach/cplBands';
import { formatRangeLabel, parseDay } from '@/lib/coach/dateRange';
import InsightsModal from '../_components/InsightsModal';
import { openClientDashboard } from '../_components/openDashboard';
import PeopleModal, { type PeopleAsk } from './PeopleModal';

type Tab = Block | 'launches';
type Basis = keyof Count;
type OpenPeople = (r: CallRow, what: PeopleAsk['what'], onlyOurs: boolean) => void;
const BASIS_KEY = 'fulfillmentSheetBookings';

const money = (n: number | null) => (n === null ? '—' : '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const dayName = (d: string) => parseDay(d).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
const range = (r: DayRange) => (r.since === r.until ? dayName(r.since) : `${dayName(r.since)} – ${dayName(r.until)}`);

const TIERS: { key: Tier; label: string; dot: string; text: string; border: string }[] = [
  { key: 'red', label: 'Red', dot: 'bg-red-500', text: 'text-red-300', border: 'border-l-red-500' },
  { key: 'yellow', label: 'Yellow', dot: 'bg-amber-400', text: 'text-amber-300', border: 'border-l-amber-400' },
  { key: 'green', label: 'Green', dot: 'bg-emerald-500', text: 'text-emerald-300', border: 'border-l-emerald-500' },
  { key: 'none', label: 'No spend', dot: 'bg-slate-500', text: 'text-slate-300', border: 'border-l-slate-600' },
];
const TABS: { key: Tab; label: string }[] = [{ key: 'clubs', label: 'Clubs' }, { key: 'alloy', label: 'Alloy' }, { key: 'google', label: 'Google Ads' }, { key: 'launches', label: 'Launches' }];
const th = 'px-3 py-2 font-medium text-slate-400 whitespace-nowrap';
const td = 'px-3 py-2 align-top';

function Trend({ t }: { t: string }) {
  if (!t) return null;
  // Cost per lead: up is worse.
  const cls = t === 'UP' ? 'text-red-300' : t === 'DOWN' ? 'text-emerald-300' : 'text-slate-500';
  return <span className={`ml-1.5 text-[11px] ${cls}`}>{t === 'UP' ? '↑ up' : t === 'DOWN' ? '↓ down' : t.toLowerCase()}</span>;
}

/** A number that opens the list of people behind it. */
function NumberLink({ onClick, label, className = '', children }: { onClick: () => void; label: string; className?: string; children: React.ReactNode }) {
  return <button type="button" onClick={onClick} aria-label={label} title={label} className={`underline decoration-slate-600 underline-offset-4 hover:text-blue-300 hover:decoration-blue-300 ${className}`}>{children}</button>;
}

/** A column with two numbers: people from our ads, then everyone. */
function BothHead({ label, title }: { label: string; title?: string }) {
  return <th className={`${th} text-right`} title={title}>{label}<span className="block text-[11px] font-normal text-slate-500">ad leads / everyone</span></th>;
}

function BookingCell({ row, club, basis, field, loading, shared, onPeople }: { row: CallRow; club?: AllBookings; basis: Basis; field: 'bookings' | 'sps'; loading: boolean; shared: boolean; onPeople: OpenPeople }) {
  if (!row.clientId) return <span className="text-slate-500 text-xs">no dashboard</span>;
  if (!club) return <span className="text-slate-600">{loading ? '…' : '—'}</span>;
  if (!club.connected) return <span className="text-slate-500 text-xs">no GHL</span>;
  const v = club[field], all = club.everyone?.[field];
  if (!v) {
    if (field === 'bookings' && club.error) return <span className="text-slate-500 text-xs" title={club.error}>{club.syncedAt ? 'no calendar' : 'not synced yet'}</span>;
    return <span className="text-slate-600" title={field === 'sps' ? 'No Starting Point Session calendar in GHL' : undefined}>—</span>;
  }
  const notes = field === 'bookings' ? [shared && 'club total', !club.confirmed && 'calendar not confirmed'].filter(Boolean) : [];
  return (
    <span title={field === 'bookings' ? club.calendars.join(', ') : undefined}>
      <span className="whitespace-nowrap">
        {v[basis] > 0 ? <NumberLink onClick={() => onPeople(row, field, true)} label={`See the ${v[basis]} from our ads, ${row.name}`} className="text-white font-semibold">{v[basis]}</NumberLink> : <span className="text-white font-semibold">{v[basis]}</span>}
        {all && <span className="text-slate-300"> / {all[basis] > 0 ? <NumberLink onClick={() => onPeople(row, field, false)} label={`See all ${all[basis]}, ${row.name}`}>{all[basis]}</NumberLink> : all[basis]}</span>}
      </span>
      {notes.length > 0 && <span className="block text-[11px] text-slate-500">{notes.join(' · ')}</span>}
    </span>
  );
}

/** One club's leads so far today: a number once read, or what went wrong. */
type TodayRead = { count?: number; error?: string };

/** Reads the club's leads so far today and shows the number in the row. */
function TodayCell({ row, read, shared, onRead }: { row: CallRow; read?: TodayRead; shared: boolean; onRead: () => void }) {
  if (!row.hasGhl) return <span className="text-slate-600" title="No GHL connection">—</span>;
  const busy = !!read && read.count === undefined && !read.error;
  return (
    <button type="button" onClick={onRead} disabled={busy} aria-busy={busy} aria-label={`See today’s leads for ${row.name}`} title={read?.error || `Today’s leads, live from GHL${shared ? ' (club total)' : ''}`} className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 px-2 py-1 text-slate-300 hover:border-slate-500 hover:text-white">
      <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>
      <span role="status" className="empty:hidden">
        {busy && <span className="block h-3.5 w-3.5 rounded-full border-2 border-slate-600 border-t-slate-200 animate-spin motion-reduce:animate-none"><span className="sr-only">Reading GHL</span></span>}
        {read?.count !== undefined && <span className="font-semibold text-white tabular-nums">{read.count}</span>}
        {read?.error && <span className="text-xs text-red-300">Try again<span className="sr-only">: {read.error}</span></span>}
      </span>
    </button>
  );
}

const todayKey = (r: CallRow) => `${r.block === 'google' ? 'google' : 'all'}:${r.clientId}`;

function TierTable({ tier, rows, block, books, loading, basis, sharedIds, today, onToday, onInsights, onPeople }: {
  tier: typeof TIERS[number]; rows: CallRow[]; block: Block; books: Record<string, AllBookings> | null; loading: boolean; basis: Basis; sharedIds: Set<string>;
  today: Record<string, TodayRead>; onToday: (r: CallRow) => void; onInsights: (r: CallRow) => void; onPeople: OpenPeople;
}) {
  if (!rows.length) return null;
  const { yellowFrom, redFrom } = cplLimits(block === 'alloy' ? 'Alloy' : '');
  const rule = { red: `$${redFrom} and up`, yellow: `$${yellowFrom} to $${redFrom - 0.01}`, green: `under $${yellowFrom}`, none: 'nothing spent on these days' }[tier.key];
  return (
    <section aria-label={`${tier.label} tier`}>
      <h2 className="flex items-baseline gap-2 mb-2">
        <span className={`inline-block w-2.5 h-2.5 rounded-full ${tier.dot}`} />
        <span className={`text-base font-semibold ${tier.text}`}>{tier.label}</span>
        <span className="text-sm text-slate-400">{rows.length} · {rule}</span>
      </h2>
      <div className={`relative overflow-x-auto rounded-lg border border-slate-800 border-l-4 ${tier.border} bg-slate-900/60`}>
        <table className="w-full text-sm min-w-[1000px]">
          <thead><tr className="border-b border-slate-800 text-left align-top">
            <th className={th}>Club</th><th className={th}>Coach</th>
            <th className={`${th} text-right`}>CPL</th><th className={`${th} text-right`}>Last week</th><th className={`${th} text-right`}>Spend</th><th className={`${th} text-right`}>Leads</th>
            {block === 'clubs' && <><th className={`${th} text-right`} title="Open appointment hours Monday–Friday, from the club's GHL booking calendar">Hours</th><BothHead label="Bookings" /></>}
            {block === 'alloy' && <><BothHead label="Calls" /><BothHead label="SPS" title="Starting Point Sessions" /></>}
            {tier.key !== 'none' && <><th className={`${th} text-right`} title="Leads so far today, live from GHL">Leads today</th>{block !== 'google' && <th className={th}><span className="sr-only">Insights</span></th>}</>}
          </tr></thead>
          <tbody>
            {rows.map(r => {
              const club = r.clientId ? books?.[r.clientId] : undefined;
              const shared = !!r.clientId && sharedIds.has(r.clientId);
              const cell = { row: r, club, basis, loading, shared, onPeople };
              const leads = r.leads.toLocaleString('en-US', { maximumFractionDigits: 2 });
              return (
                <tr key={r.id} className="border-b border-slate-800/60 last:border-0 hover:bg-slate-800/40">
                  <td className={`${td} max-w-[380px]`}>
                    <span className="text-slate-100 font-medium">{r.name}</span>
                    <span className="block text-xs text-slate-500">{[r.adsPaused ? 'Ads paused (availability)' : '', r.offer].filter(Boolean).join(' · ')}</span>
                  </td>
                  <td className={`${td} text-slate-400`}>{r.coach || '—'}</td>
                  <td className={`${td} text-right tabular-nums whitespace-nowrap`}><span className={`font-semibold ${tier.text}`}>{r.tier === 'none' ? '—' : money(r.cpl)}</span><Trend t={r.trend} />{r.tier !== 'none' && r.leads === 0 && <span className="block text-[11px] text-slate-500">no leads yet</span>}</td>
                  <td className={`${td} text-right tabular-nums text-slate-300 whitespace-nowrap`}>{money(r.lastCpl)}</td>
                  <td className={`${td} text-right tabular-nums text-slate-300`}>{money(r.spend)}</td>
                  <td className={`${td} text-right tabular-nums text-slate-300`}>{r.clientId && r.tier !== 'none' ? <NumberLink onClick={() => onPeople(r, 'leads', true)} label={`See the leads, ${r.name}`}>{leads}</NumberLink> : leads}</td>
                  {block === 'clubs' && <>
                    <td className={`${td} text-right tabular-nums text-slate-300`} title={club?.hours?.weekend ? `Plus ${club.hours.weekend} on the weekend` : undefined}>{club?.hours ? club.hours.monFri : club || !loading || !r.clientId ? '—' : '…'}</td>
                    <td className={`${td} text-right tabular-nums`}><BookingCell {...cell} field="bookings" /></td>
                  </>}
                  {block === 'alloy' && <>
                    <td className={`${td} text-right tabular-nums`}><BookingCell {...cell} field="bookings" /></td>
                    <td className={`${td} text-right tabular-nums`}><BookingCell {...cell} field="sps" /></td>
                  </>}
                  {tier.key !== 'none' && <>
                    <td className={`${td} text-right`}><TodayCell row={r} read={today[todayKey(r)]} shared={block !== 'google' && shared} onRead={() => onToday(r)} /></td>
                    {block !== 'google' && <td className={`${td} text-right`}>{r.clientId && <button type="button" onClick={() => onInsights(r)} className="rounded-md border border-slate-700 px-2 py-1 text-xs text-slate-300 hover:border-slate-500 hover:text-white">Insights</button>}</td>}
                  </>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Count and share per tier. Shares are of the clubs that spent, so they add up to 100%. */
function TierSummary({ rows }: { rows: CallRow[] }) {
  const n = (t: Tier) => rows.filter(r => r.tier === t).length;
  const spending = rows.length - n('none');
  if (!rows.length) return null;
  const shown = TIERS.filter(t => t.key !== 'none');
  return (
    <section aria-label="Clubs per tier" className="rounded-lg border border-slate-800 bg-slate-900/60 px-4 py-3">
      <dl className="flex flex-wrap items-baseline gap-x-8 gap-y-2">
        {shown.map(t => (
          <div key={t.key} className="flex items-baseline gap-2">
            <dt className={`text-sm ${t.text}`}>{t.label}</dt>
            <dd className="text-xl font-semibold text-white tabular-nums">{n(t.key)} <span className="text-sm font-normal text-slate-300">{spending ? ((n(t.key) / spending) * 100).toFixed(2) : '0.00'}%</span></dd>
          </div>
        ))}
        <div className="text-sm text-slate-400 tabular-nums"><dt className="inline">With spend</dt> <dd className="inline text-slate-200">{spending}{n('none') > 0 && <span className="text-slate-400"> · {n('none')} with no spend, not in the %</span>}</dd></div>
      </dl>
      {spending > 0 && <div aria-hidden className="mt-3 flex h-2 gap-0.5 overflow-hidden rounded-full">{shown.filter(t => n(t.key)).map(t => <span key={t.key} className={t.dot} style={{ flexGrow: n(t.key), flexBasis: 0 }} />)}</div>}
    </section>
  );
}

/** CPL health: each coach's clubs per tier, most red first. A club with two coaches counts for both. */
function CoachHealth({ rows, only, onPick }: { rows: CallRow[]; only: string; onPick: (coach: string) => void }) {
  const by = new Map<string, CallRow[]>();
  for (const r of rows) {
    const names = r.coach.split(',').map(n => n.trim()).filter(Boolean);
    for (const n of names.length ? names : ['']) if (!only || n === only) by.set(n, [...(by.get(n) || []), r]);
  }
  const tiers = TIERS.filter(t => t.key !== 'none');
  const list = Array.from(by.entries()).map(([name, all]) => {
    const n = (t: Tier) => all.filter(r => r.tier === t).length;
    const spending = all.length - n('none');
    return { name, n, spending, none: n('none'), share: (t: Tier) => (spending ? (n(t) / spending) * 100 : 0) };
  }).sort((a, b) => b.share('red') - a.share('red') || b.share('yellow') - a.share('yellow') || a.name.localeCompare(b.name));
  if (!list.length) return null;
  return (
    <section aria-labelledby="cpl-health">
      <h2 id="cpl-health" className="mb-2 text-base font-semibold text-white">CPL health <span className="text-sm font-normal text-slate-400">by coach, % of their clubs with spend</span></h2>
      <div className="relative overflow-x-auto rounded-lg border border-slate-800 bg-slate-900/60">
        <table className="w-full min-w-[760px] text-sm">
          <thead><tr className="border-b border-slate-800 text-left">
            <th className={th}>Coach</th>{tiers.map(t => <th key={t.key} className={`${th} text-right`}><span className={t.text}>{t.label}</span></th>)}
            <th className={`${th} text-right`}>With spend</th><th className={`${th} text-right`}>No spend</th><th className={`${th} w-[26%]`}><span className="sr-only">Share</span></th>
          </tr></thead>
          <tbody>
            {list.map(c => (
              <tr key={c.name} className="border-b border-slate-800/60 last:border-0">
                <td className={`${td} whitespace-nowrap`}>{c.name && !only ? <button type="button" onClick={() => onPick(c.name)} title={`Show only ${c.name}’s clubs`} className="font-medium text-slate-100 hover:text-blue-300 hover:underline">{c.name}</button> : <span className="font-medium text-slate-100">{c.name || 'No coach set'}</span>}</td>
                {tiers.map(t => <td key={t.key} className={`${td} text-right tabular-nums whitespace-nowrap`}><span className="font-semibold text-white">{c.n(t.key)}</span> <span className="text-slate-400">{c.share(t.key).toFixed(2)}%</span></td>)}
                <td className={`${td} text-right tabular-nums text-slate-300`}>{c.spending}</td>
                <td className={`${td} text-right tabular-nums text-slate-400`}>{c.none || '—'}</td>
                <td className={`${td} align-middle`}>{c.spending > 0 && <div aria-hidden className="flex h-2 gap-0.5 overflow-hidden rounded-full">{tiers.filter(t => c.n(t.key)).map(t => <span key={t.key} className={t.dot} style={{ flexGrow: c.n(t.key), flexBasis: 0 }} />)}</div>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** One week's launches: campaigns (Google Ads included), then reactivations. */
function Launches({ rows, today, empty }: { rows: LaunchRow[]; today: string; empty: string }) {
  if (!rows.length) return <p className="text-sm text-slate-400">{empty}</p>;
  const groups = [
    { label: 'Campaigns', rows: rows.filter(l => l.kind !== 'Reactivation') },
    { label: 'Reactivations', rows: rows.filter(l => l.kind === 'Reactivation') },
  ].filter(g => g.rows.length);
  return (
    <div className="space-y-4">
      {groups.map(g => (
        <div key={g.label}>
          <h3 className="mb-1.5 text-sm font-medium text-slate-300">{g.label} <span className="font-normal text-slate-500">{g.rows.length}</span></h3>
          <LaunchList rows={g.rows} today={today} />
        </div>
      ))}
    </div>
  );
}

function LaunchList({ rows, today }: { rows: LaunchRow[]; today: string }) {
  return (
    <ul className="divide-y divide-slate-800 rounded-lg border border-slate-800 bg-slate-900/60">
      {rows.map(l => {
        const notReady = l.kind !== 'Reactivation' && !l.goodToLaunch;
        return (
          <li key={l.id} className="px-4 py-3 grid gap-x-6 gap-y-1 sm:grid-cols-[130px_1fr_auto]">
            <p className={`text-sm font-medium ${l.date === today ? 'text-white' : 'text-slate-400'}`}>{dayName(l.date)}{l.date === today && <span className="block text-xs text-blue-300">Today</span>}</p>
            <div className="min-w-0">
              <p className="text-sm text-slate-100 font-medium">{l.name}{l.kind === 'Google Ads' && <span className="text-slate-500 font-normal"> · Google Ads</span>}</p>
              <p className="text-xs text-slate-400">{[l.build, l.clientStatus && `client ${l.clientStatus}`, l.offer, l.budget ? `$${l.budget.toLocaleString('en-US')}/month` : '', l.coach].filter(Boolean).join(' · ')}</p>
              {l.kind !== 'Reactivation' && l.missing.length > 0 && (
                <details className="mt-1 text-xs text-slate-400">
                  <summary className="cursor-pointer text-blue-300 hover:text-blue-200">What’s not ticked ({l.missing.length})</summary>
                  <ul className="mt-1 grid gap-x-6 sm:grid-cols-2 list-disc pl-4">{l.missing.map((m, i) => <li key={i}>{m}</li>)}</ul>
                </details>
              )}
            </div>
            {l.kind !== 'Reactivation' && (
              <div className="text-sm sm:text-right">
                <p className={notReady ? 'text-amber-300' : 'text-emerald-300'}>{notReady ? 'Not marked good to launch' : 'Good to launch'}</p>
                <p className="text-xs text-slate-400 tabular-nums">{l.done} of {l.total} ticked</p>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export default function FulfillmentSheetView() {
  const [data, setData] = useState<FulfillmentSheet | null>(null);
  const [readAt, setReadAt] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [books, setBooks] = useState<Record<string, AllBookings> | null>(null);
  const [booksError, setBooksError] = useState('');
  const [tab, setTab] = useState<Tab>('clubs');
  const [coach, setCoach] = useState('');
  const [basis, setBasis] = useState<Basis>('week');
  // Today's leads per club, filled in as the eye buttons are used.
  const [today, setToday] = useState<Record<string, TodayRead>>({});
  const loadNo = useRef(0); // a read started before Refresh must not fill the new sheet
  const [insightsOf, setInsightsOf] = useState<{ id: string; name: string; leadsSource: string } | null>(null);
  const closeInsights = useCallback(() => setInsightsOf(null), []);
  const [peopleOf, setPeopleOf] = useState<PeopleAsk | null>(null);
  const closePeople = useCallback(() => setPeopleOf(null), []);
  const readToday = async (r: CallRow) => {
    if (!r.clientId) return;
    const key = todayKey(r), no = loadNo.current;
    const put = (v: TodayRead) => { if (loadNo.current === no) setToday(t => ({ ...t, [key]: v })); };
    put({});
    try {
      const res = await fetch('/api/coach/fulfillment-sheet/leads-today', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: r.clientId, google: r.block === 'google' }) });
      const j = await res.json();
      put(res.ok ? { count: j.count } : { error: j.error || 'GHL couldn’t be read.' });
    } catch { put({ error: 'Could not reach the server.' }); }
  };

  useEffect(() => { try { if (localStorage.getItem(BASIS_KEY) === 'made') setBasis('made'); } catch { /* storage blocked */ } }, []);
  const pickBasis = (b: Basis) => { setBasis(b); try { localStorage.setItem(BASIS_KEY, b); } catch { /* storage blocked */ } };

  const load = useCallback(async () => {
    setLoading(true); setError(''); setBooksError(''); setBooks(null); setToday({}); loadNo.current++;
    try {
      const r = await fetch('/api/coach/fulfillment-sheet');
      const j = await r.json();
      if (!r.ok) { setError(j.error || 'Could not load the fulfillment sheet.'); return; }
      const d = j as FulfillmentSheet;
      setData(d);
      setReadAt(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
      const ids = Array.from(new Set(d.rows.filter(x => x.block !== 'google' && x.clientId).map(x => x.clientId as string)));
      const b = await fetch('/api/coach/fulfillment-sheet/bookings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientIds: ids, figuresDay: d.figuresDay }) });
      const bj = await b.json();
      if (b.ok) setBooks(bj.clubs); else setBooksError(bj.error || 'Could not load bookings.');
    } catch { setError('Could not reach the server. Try again.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const has = useCallback((names: string) => !coach || names.split(',').some(n => n.trim() === coach), [coach]);
  const coaches = useMemo(() => Array.from(new Set((data?.rows || []).flatMap(r => r.coach.split(',').map(n => n.trim())).filter(Boolean))).sort(), [data]);
  const rows = useMemo(() => (data?.rows || []).filter(r => has(r.coach)), [data, has]);
  const launches = useMemo(() => (data?.launches || []).filter(l => has(l.coach)), [data, has]);
  const nextLaunches = useMemo(() => (data?.nextLaunches || []).filter(l => has(l.coach)), [data, has]);
  // Two campaigns, one club calendar (e.g. Chilliwack): both rows show the club's total.
  const sharedIds = useMemo(() => {
    const n = new Map<string, number>();
    for (const r of data?.rows || []) if (r.clientId && r.block !== 'google') n.set(r.clientId, (n.get(r.clientId) || 0) + 1);
    return new Set(Array.from(n.entries()).filter(([, c]) => c > 1).map(([id]) => id));
  }, [data]);

  const openPeople: OpenPeople = (r, what, onlyOurs) => {
    if (!data || !r.clientId) return;
    const google = r.block === 'google', leads = what === 'leads';
    const name = what === 'sps' ? 'SPS' : r.block === 'alloy' ? 'Calls' : 'Bookings';
    setPeopleOf({
      clientId: r.clientId, club: r.name, google, what, by: basis, onlyOurs,
      title: leads ? 'Leads' : basis === 'week' ? `${name} on the calendar` : `${name} made`, days: range(leads || basis === 'made' ? data.spendDays : data.calendarWeek),
      // Two campaigns, one club: the list is the whole club's, so is this count.
      typed: leads ? data.rows.filter(x => x.clientId === r.clientId && (x.block === 'google') === google).reduce((s, x) => s + x.leads, 0) : null,
    });
  };

  const count = (t: Tab) => (t === 'launches' ? launches.length : rows.filter(r => r.block === t).length);
  const pill = (on: boolean) => `px-3 py-1.5 text-sm rounded-md transition-colors ${on ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'}`;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <div className="mr-auto">
          <h1 className="text-xl font-bold text-white">Fulfillment sheet</h1>
          {data && <p className="text-sm text-slate-400 mt-0.5">Spend and CPL from monday, {range(data.spendDays)} · read from monday at {readAt}</p>}
        </div>
        {coaches.length > 1 && (
          <label className="text-sm text-slate-400">Coach{' '}
            <select value={coach} onChange={e => setCoach(e.target.value)} className="ml-1 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-sm text-slate-200">
              <option value="">Everyone</option>{coaches.map(c => <option key={c}>{c}</option>)}
            </select>
          </label>
        )}
        <button type="button" onClick={() => void load()} disabled={loading} className="text-sm text-slate-300 hover:text-white border border-slate-700 hover:border-slate-500 disabled:opacity-50 px-3 py-1.5 rounded-lg">{loading ? 'Loading…' : 'Refresh'}</button>
      </div>

      {error && <p role="alert" className="text-sm text-red-200 bg-red-500/10 border border-red-500/30 rounded-lg px-4 py-3">{error}</p>}
      {!data && loading && <p className="text-sm text-slate-400">Reading the monday board…</p>}

      {data && <>
        {data.figuresDay !== data.today && (
          <p className="text-sm text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg px-4 py-3">
            Most clubs on monday were last updated {dayName(data.figuresDay)}, not today. Spend, CPL and bookings below are for {range(data.spendDays)}. Update monday, then press Refresh.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <div role="tablist" aria-label="Call sections" className="flex flex-wrap gap-1 bg-slate-900 border border-slate-800 rounded-lg p-1">
            {TABS.map(t => <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)} className={pill(tab === t.key)}>{t.label} <span className="text-slate-500 tabular-nums">{count(t.key)}</span></button>)}
          </div>
          {(tab === 'clubs' || tab === 'alloy') && (
            <div role="group" aria-label="Which bookings to count" className="flex flex-wrap items-center gap-1 bg-slate-900 border border-slate-800 rounded-lg p-1">
              <span className="px-2 text-xs text-slate-500">Bookings</span>
              <button type="button" aria-pressed={basis === 'week'} onClick={() => pickBasis('week')} className={pill(basis === 'week')} title="People with an appointment on the calendar, Sunday to Saturday">On calendar {formatRangeLabel(data.calendarWeek.since, data.calendarWeek.until)}</button>
              <button type="button" aria-pressed={basis === 'made'} onClick={() => pickBasis('made')} className={pill(basis === 'made')} title="People who booked on the same days as the spend">Booked {formatRangeLabel(data.spendDays.since, data.spendDays.until)}</button>
            </div>
          )}
        </div>
        {booksError && <p role="alert" className="text-sm text-red-200">{booksError}</p>}

        {tab === 'launches' ? (
          <div className="space-y-6">
            <section>
              <h2 className="text-base font-semibold text-white mb-2">This week <span className="text-sm font-normal text-slate-400">{range(data.launchWeek)}</span></h2>
              <Launches rows={launches} today={data.today} empty="No launches dated this week." />
            </section>
            {nextLaunches.length > 0 && <section>
              <h2 className="text-base font-semibold text-white mb-2">Next week</h2>
              <Launches rows={nextLaunches} today={data.today} empty="" />
            </section>}
          </div>
        ) : (
          <div className="space-y-6">
            <TierSummary rows={rows.filter(r => r.block === tab)} />
            <CoachHealth rows={rows.filter(r => r.block === tab)} only={coach} onPick={setCoach} />
            {TIERS.map(t => <TierTable key={t.key} tier={t} block={tab} rows={rows.filter(r => r.block === tab && r.tier === t.key)} books={books} loading={loading} basis={basis} sharedIds={sharedIds} today={today}
              onToday={r => { void readToday(r); }} onPeople={openPeople}
              onInsights={r => r.clientId && setInsightsOf({ id: r.clientId, name: r.name, leadsSource: r.leadsSource })} />)}
            {!count(tab) && <p className="text-sm text-slate-400">No active clubs here.</p>}
            {tab !== 'google' && <p className="text-xs text-slate-500">{tab === 'alloy' ? 'Calls and SPS' : 'Bookings'} show two numbers: people who came from our ads / everyone. Click a number to see who they are. Each person counts once, cancelled ones included, from last night’s GHL copy. A contact with 5 or more appointments in the period is treated as blocked-off time and left out.</p>}
          </div>
        )}

        {data.checks.length > 0 && (
          <section className="text-sm">
            <h2 className="font-semibold text-slate-200 mb-1">Check on monday</h2>
            <ul className="list-disc pl-5 text-slate-400 space-y-0.5">{data.checks.map((c, i) => <li key={i}>{c}</li>)}</ul>
          </section>
        )}
        {peopleOf && <PeopleModal ask={peopleOf} figuresDay={data.figuresDay} onClose={closePeople} />}
        {insightsOf && <InsightsModal client={insightsOf} range={`custom:${data.spendDays.since}:${data.spendDays.until}`} onClose={closeInsights} onOpenDashboard={() => { void openClientDashboard(insightsOf.id); }} />}
      </>}
    </div>
  );
}
