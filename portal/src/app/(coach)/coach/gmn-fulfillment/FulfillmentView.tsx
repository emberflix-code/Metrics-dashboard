'use client';

// GMN Fulfillment dashboard: every client's spend, leads and cost per lead for a
// day, week or month, in the layout of Michael's original (totals, by section,
// cost per lead chart, every client, what's different on monday). Saved lead counts
// show at once; clubs whose count is missing or old are counted after, a few at a time.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Block, ClientRow, Fulfillment } from '@/lib/gmnFulfillment/board';
import type { Numbers } from '@/lib/gmnFulfillment/numbers';
import { LOW_BOOKING_RATE, mondayIsOff, trendOf } from '@/lib/gmnFulfillment/rules';
import type { AllBookings } from '@/lib/fulfillmentSheet/bookings';
import type { DayRange, Tier } from '@/lib/fulfillmentSheet/rules';
import { choices, FIRST_DAY, type By, type Period } from '@/lib/revenue/periods';
import { cplLimits } from '@/lib/coach/cplBands';
import { formatRangeLabel, parseDay } from '@/lib/coach/dateRange';
import InsightsModal from '../_components/InsightsModal';
import { openClientDashboard } from '../_components/openDashboard';

const API = '/api/coach/gmn-fulfillment';
/** Clubs per request and requests at once while leads are counted. */
const BATCH = 3, LANES = 3;

const money = (n: number | null, cents = 2) => (n === null ? '—' : '$' + n.toLocaleString('en-US', { minimumFractionDigits: cents, maximumFractionDigits: cents }));
const count = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
const plural = (n: number, one: string) => `${count(n)} ${one}${n === 1 ? '' : 's'}`;
const dayName = (d: string) => parseDay(d).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
const range = (r: DayRange) => (r.since === r.until ? dayName(r.since) : `${dayName(r.since)} – ${dayName(r.until)}`);
const BEFORE: Record<By, string> = { day: 'Day before', week: 'Week before', month: 'Month before' };

/** A row's color, or why it has none yet. */
type Shade = Tier | 'wait' | 'unknown';
const shadeOf = (r: ClientRow): Shade => r.tier ?? (r.pending ? 'wait' : 'unknown');
interface ShadeStyle { key: Shade; label: string; dot: string; text: string; pill: string }
const COLORS: ShadeStyle[] = [
  { key: 'red', label: 'Red', dot: 'bg-red-500', text: 'text-red-300', pill: 'bg-red-500/15 text-red-300' },
  { key: 'yellow', label: 'Yellow', dot: 'bg-amber-400', text: 'text-amber-300', pill: 'bg-amber-500/15 text-amber-300' },
  { key: 'green', label: 'Green', dot: 'bg-emerald-500', text: 'text-emerald-300', pill: 'bg-emerald-500/15 text-emerald-300' },
];
/** In the order of the client table. */
const SHADES: ShadeStyle[] = [
  ...COLORS,
  { key: 'wait', label: 'Counting', dot: 'bg-blue-400', text: 'text-blue-300', pill: 'bg-blue-500/15 text-blue-300' },
  { key: 'unknown', label: 'No numbers', dot: 'bg-slate-400', text: 'text-slate-300', pill: 'bg-slate-700/60 text-slate-300' },
  { key: 'none', label: 'No spend', dot: 'bg-slate-500', text: 'text-slate-400', pill: 'bg-slate-800 text-slate-400' },
];
const styleOf = (k: Shade) => SHADES.find(x => x.key === k)!;
const SECTIONS: { key: Block; label: string }[] = [{ key: 'clubs', label: 'Non-Alloy (Facebook)' }, { key: 'alloy', label: 'Alloy' }, { key: 'google', label: 'Google Ads' }];
const limitsOf = (b: Block) => cplLimits(b === 'alloy' ? 'Alloy' : '');
const th = 'px-3 py-2 font-medium text-slate-400 whitespace-nowrap';
const td = 'px-3 py-2 align-top';
const card = 'rounded-lg border border-slate-800 bg-slate-900/60';
const h2 = 'text-base font-semibold text-white';
const field = 'bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-sm text-slate-200';
const step = 'rounded-lg border border-slate-700 px-2.5 py-1 text-slate-300 hover:border-slate-500 hover:text-white disabled:opacity-40 disabled:hover:border-slate-700 disabled:hover:text-slate-300';
const pill = (on: boolean) => `px-3 py-1.5 text-sm rounded-md transition-colors ${on ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'}`;

function Trend({ t, title }: { t: string; title: string }) {
  if (!t) return null;
  // Cost per lead: up is worse.
  const cls = t === 'UP' ? 'text-red-300' : t === 'DOWN' ? 'text-emerald-300' : 'text-slate-500';
  return <span title={title} className={`ml-1.5 text-[11px] ${cls}`}>{t === 'UP' ? '↑ up' : t === 'DOWN' ? '↓ down' : 'same'}</span>;
}

function BookingCell({ row, club, of, loading, spsNote = false }: { row: ClientRow; club?: AllBookings; of: 'bookings' | 'sps'; loading: boolean; spsNote?: boolean }) {
  if (!row.clientId) return <span className="text-slate-500 text-xs">no dashboard</span>;
  if (!club) return <span className="text-slate-600">{loading ? '…' : '—'}</span>;
  if (!club.connected) return <span className="text-slate-500 text-xs">no GHL</span>;
  const v = club[of], all = club.everyone?.[of];
  if (!v) {
    if (of === 'bookings' && club.error) return <span className="text-slate-500 text-xs" title={club.error}>{club.syncedAt ? 'no calendar' : 'not synced yet'}</span>;
    return <span className="text-slate-600" title={of === 'sps' ? 'No Starting Point Session or In-Person calendar in GHL' : undefined}>—</span>;
  }
  // The Non-Alloy table has no SPS column: a club with an In-Person calendar shows its SPS under the bookings.
  const sps = spsNote ? club.sps : null, spsAll = club.everyone?.sps;
  const notes = [all && all.week !== v.week && `${all.week} in all`, of === 'bookings' && !club.confirmed && 'calendar not confirmed',
    sps && `SPS: ${sps.week}${spsAll && spsAll.week !== sps.week ? ` (${spsAll.week} in all)` : ''}`].filter((n): n is string => !!n);
  return (
    <span title={of === 'bookings' ? club.calendars.join(', ') : undefined}>
      <span className="text-white font-semibold">{v.week}</span>
      {notes.map(n => <span key={n} className="block whitespace-nowrap text-[11px] text-slate-500">{n}</span>)}
    </span>
  );
}

/** Share of the leads who booked on the same days. */
function RateCell({ row, club }: { row: ClientRow; club?: AllBookings }) {
  const booked = club?.bookings?.made;
  if (booked === undefined || !row.leads) return <span className="text-slate-600">—</span>;
  const pct = Math.round((booked / row.leads) * 100), low = pct < LOW_BOOKING_RATE;
  return <span className={low ? 'text-amber-300' : 'text-slate-300'} title={`${plural(booked, 'booking')} made ÷ ${plural(row.leads, 'lead')}`}>{pct}%{low && <span className="block text-[11px]">low</span>}</span>;
}

/** Rows added up. A club whose leads aren't known yet stays out of the cost per lead, not out of the spend. */
function totalsOf(rows: ClientRow[]) {
  const sum = (list: ClientRow[], f: (r: ClientRow) => number | null) => list.reduce((a, r) => a + (f(r) ?? 0), 0);
  const cplOf = (list: ClientRow[], spend: (r: ClientRow) => number, leads: (r: ClientRow) => number | null) => {
    const s = sum(list, spend), n = sum(list, leads);
    return s > 0 && n > 0 ? s / n : null;
  };
  const n = (k: Shade) => rows.filter(r => shadeOf(r) === k).length;
  const waiting = n('wait'), noBefore = rows.filter(r => r.spend > 0 && !r.lastDay).length;
  const cpl = cplOf(rows.filter(r => r.leads !== null || r.spend === 0), r => r.spend, r => r.leads), before = cplOf(rows.filter(r => r.lastLeads !== null), r => r.lastSpend, r => r.lastLeads);
  return {
    clients: rows.filter(r => r.spend > 0).length, spend: sum(rows, r => r.spend), leads: sum(rows, r => r.leads), cpl, before, red: n('red'), yellow: n('yellow'), green: n('green'), waiting,
    /** Spending clubs whose leads couldn't be counted. */
    unread: rows.filter(r => shadeOf(r) === 'unknown' && r.spend > 0).length,
    /** Clubs we have nothing for on these days, so they're missing from every total. */
    left: rows.filter(r => shadeOf(r) === 'unknown' && r.spend === 0).length,
    /** Clubs with only monday's numbers, which don't say what came before. */
    noBefore,
    trend: waiting || noBefore ? '' as const : trendOf(cpl, before),
  };
}
type Totals = ReturnType<typeof totalsOf>;

function Tiles({ t, by }: { t: Totals; by: By }) {
  const tile = (label: string, value: string, note: React.ReactNode, cls = 'text-white') => (
    <div key={label} className={`${card} px-4 py-3`}>
      <dt className="text-sm text-slate-400">{label}</dt>
      <dd className={`mt-1 text-2xl font-semibold ${cls}`}>{value}</dd>
      <dd className="mt-0.5 min-h-[1rem] text-xs text-slate-500">{note}</dd>
    </div>
  );
  const share = (n: number) => { const all = t.red + t.yellow + t.green; return all ? `${Math.round((n / all) * 100)}%` : ''; };
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      {tile('Ad spend', money(t.spend, 0), `${plural(t.clients, 'client')}${t.left ? `, without ${t.left} that have no numbers` : ''}`)}
      {tile('Leads', count(Math.round(t.leads)), t.waiting ? `${t.waiting} still counting` : t.unread ? <span className="text-red-300">{plural(t.unread, 'club')} not counted</span> : '')}
      {tile('Blended cost per lead', money(t.cpl), t.before !== null && <>{BEFORE[by]} {money(t.before)}<Trend t={t.trend} title={`Against the ${BEFORE[by].toLowerCase()}`} /></>)}
      {tile('Red clients', String(t.red), share(t.red), 'text-red-300')}
      {tile('Yellow clients', String(t.yellow), share(t.yellow), 'text-amber-300')}
      {tile('Green clients', String(t.green), share(t.green), 'text-emerald-300')}
    </dl>
  );
}

function BySection({ rows, by, onPick }: { rows: ClientRow[]; by: By; onPick: (b: Block) => void }) {
  const lines = [...SECTIONS.map(x => ({ key: x.key as Block | null, label: x.label, t: totalsOf(rows.filter(r => r.block === x.key)) })), { key: null, label: 'Total', t: totalsOf(rows) }];
  const note = (text: string, cls = 'text-slate-500') => <span className={`block whitespace-nowrap text-[11px] font-normal ${cls}`}>{text}</span>;
  return (
    <section aria-labelledby="by-section">
      <h2 id="by-section" className={`${h2} mb-2`}>By section</h2>
      <div className={`relative overflow-x-auto ${card}`}>
        <table className="w-full min-w-[760px] text-sm">
          <thead><tr className="border-b border-slate-800 text-left">
            <th className={th}>Section</th><th className={`${th} text-right`}>Clients</th><th className={`${th} text-right`}>Spend</th><th className={`${th} text-right`}>Leads</th>
            <th className={`${th} text-right`} title="Cost per lead">CPL</th><th className={`${th} text-right`}>{BEFORE[by]}</th>{COLORS.map(c => <th key={c.key} className={`${th} text-right`}><span className={c.text}>{c.label}</span></th>)}
          </tr></thead>
          <tbody>
            {lines.map(({ key, label, t }) => {
              const num = `${td} text-right tabular-nums ${key ? 'text-slate-300' : 'font-semibold text-white'}`;
              return (
                <tr key={label} className="border-b border-slate-800/60 last:border-0">
                  <td className={`${td} whitespace-nowrap`}>{key ? <button type="button" onClick={() => onPick(key)} title={`Show ${label} below`} className="font-medium text-slate-100 hover:text-blue-300 hover:underline">{label}</button> : <span className="font-semibold text-white">{label}</span>}</td>
                  <td className={num}>{t.clients}{t.left > 0 && note(`${t.left} without numbers`)}</td><td className={num}>{money(t.spend)}</td>
                  <td className={num}>{count(t.leads)}{t.waiting > 0 && note(`${t.waiting} still counting`)}{t.unread > 0 && note(`${plural(t.unread, 'club')} not counted`, 'text-red-300')}</td>
                  <td className={num}>{money(t.cpl)}<Trend t={t.trend} title={`Against the ${BEFORE[by].toLowerCase()}`} /></td>
                  <td className={num}>{money(t.before)}{t.noBefore > 0 && note(`without ${plural(t.noBefore, 'club')}`)}</td><td className={num}>{t.red}</td><td className={num}>{t.yellow}</td><td className={num}>{t.green}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** One bar per client, worst first, with the lines where yellow and red start. */
function CplChart({ rows, section, by }: { rows: ClientRow[]; section: Block | ''; by: By }) {
  const [tip, setTip] = useState<{ x: number; y: number; r: ClientRow } | null>(null);
  const bars = rows.filter((r): r is ClientRow & { cpl: number } => r.cpl !== null && r.spend > 0).sort((a, b) => b.cpl - a.cpl);
  const limits = section ? limitsOf(section) : null;
  const max = Math.max(...bars.map(r => r.cpl), limits?.redFrom ?? 0);
  const at = (v: number) => `${(v / max) * 100}%`;
  return (
    <section aria-labelledby="cpl-chart" className={`${card} p-4`}>
      <div className="mb-3 flex flex-wrap items-baseline gap-x-5 gap-y-1">
        <h2 id="cpl-chart" className={h2}>Cost per lead by client</h2>
        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
          {COLORS.map(c => <li key={c.key} className="flex items-center gap-1.5"><span aria-hidden className={`inline-block h-2.5 w-2.5 rounded-sm ${c.dot}`} />{c.label}</li>)}
          <li>{limits ? <><span aria-hidden className="mr-1.5 inline-block h-3 border-l-[1.5px] border-dashed border-slate-300 align-middle" />Yellow starts at ${limits.yellowFrom}, red at ${limits.redFrom}</> : 'Alloy: yellow from $40, red from $50. Everyone else: $13 and $20'}</li>
        </ul>
      </div>
      {!bars.length ? <p className="text-sm text-slate-400">Nothing to show here yet.</p> : (
        <div className="max-h-[520px] overflow-y-auto pr-1" onPointerLeave={() => setTip(null)}>
          <div className="relative">
            {bars.map(r => {
              const c = styleOf(shadeOf(r));
              return (
                <div key={r.id} className="flex h-6 items-center gap-3 rounded hover:bg-slate-800/50" onPointerMove={e => setTip({ x: e.clientX, y: e.clientY, r })}>
                  <span className="w-28 shrink-0 truncate text-right text-xs text-slate-300 sm:w-64">{shortName(r.name)}{!section && r.block === 'google' ? ' (Google)' : ''}</span>
                  <span className="relative mr-16 h-3.5 flex-1">
                    <span className={`absolute inset-y-0 left-0 rounded-r ${c.dot}`} style={{ width: at(r.cpl) }} />
                    <span className="absolute top-1/2 z-20 ml-1.5 -translate-y-1/2 bg-slate-900/80 px-0.5 text-xs tabular-nums text-slate-200" style={{ left: at(r.cpl) }}>{money(r.cpl)}</span>
                  </span>
                </div>
              );
            })}
            {limits && <div aria-hidden className="pointer-events-none absolute inset-y-0 left-[7.75rem] right-16 z-10 sm:left-[16.75rem]">{[limits.yellowFrom, limits.redFrom].map(v => <span key={v} className="absolute inset-y-0 border-l-[1.5px] border-dashed border-slate-300/70" style={{ left: at(v) }} />)}</div>}
          </div>
        </div>
      )}
      {tip && (
        <div role="presentation" className="pointer-events-none fixed z-50 w-60 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs shadow-xl" style={{ left: Math.min(tip.x + 14, window.innerWidth - 256), top: Math.min(tip.y + 14, window.innerHeight - 130) }}>
          <p className="font-medium text-white">{tip.r.name}</p>
          <dl className="mt-1 grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 text-slate-400 [&>dd]:text-right [&>dd]:tabular-nums [&>dd]:text-slate-200">
            <dt>Cost per lead</dt><dd>{money(tip.r.cpl)} · {styleOf(shadeOf(tip.r)).label}</dd><dt>Spend</dt><dd>{money(tip.r.spend)}</dd><dt>Leads</dt><dd>{tip.r.leads === null ? '—' : count(tip.r.leads)}</dd><dt>{BEFORE[by]}</dt><dd>{money(tip.r.lastCpl)}</dd>
          </dl>
        </div>
      )}
    </section>
  );
}
const shortName = (n: string) => n.replace(/^Alloy Personal Training\s*(-\s*)?/i, 'Alloy ').replace(/^Anytime Fitness\s+/i, 'AF ');

function ClientTable({ rows, section, period, books, loading, onInsights }: { rows: ClientRow[]; section: Block | ''; period: Period; books: Record<string, AllBookings> | null; loading: boolean; onInsights: (r: ClientRow) => void }) {
  const withDay = period.by === 'week', booking = section !== 'google', hours = section === 'clubs' || !section, sps = section === 'alloy' || !section;
  const trendTitle = period.by === 'week' ? 'Against the day before (Friday to Sunday: against last week)' : `Against the ${BEFORE[period.by].toLowerCase()}`;
  if (!rows.length) return <p className="px-4 py-3 text-sm text-slate-400">No clients here.</p>;
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[1080px] text-sm">
        <thead><tr className="border-y border-slate-800 text-left">
          <th className={th}>Client</th>{!section && <th className={th}>Section</th>}<th className={th}>Coach</th><th className={th}>Color</th>
          <th className={`${th} text-right`} title="Cost per lead">CPL</th><th className={`${th} text-right`}>{BEFORE[period.by]}</th><th className={`${th} text-right`}>Spend</th><th className={`${th} text-right`}>Leads</th>
          {withDay && <th className={`${th} text-right`} title="Spend and leads on the last day alone">{dayName(period.until)}</th>}
          {hours && <th className={`${th} text-right`} title="Open appointment hours Monday–Friday right now, from the club's GHL booking calendar">Hours</th>}
          {booking && <th className={`${th} text-right`}>{section === 'alloy' ? 'Calls' : section ? 'Bookings' : 'Bookings / calls'}</th>}
          {sps && <th className={`${th} text-right`} title="Starting Point Sessions">SPS</th>}
          {booking && <><th className={`${th} text-right`} title={`People who booked on these days ÷ leads on these days. Under ${LOW_BOOKING_RATE}% is low.`}>Booking rate</th><th className={th}><span className="sr-only">Insights</span></th></>}
        </tr></thead>
        <tbody>
          {rows.map(r => {
            const c = styleOf(shadeOf(r)), club = r.clientId ? books?.[r.clientId] : undefined, google = r.block === 'google', dash = <span className="text-slate-600">—</span>;
            return (
              <tr key={r.id} className="border-b border-slate-800/60 last:border-0 hover:bg-slate-800/40">
                <td className={`${td} max-w-[340px]`}>
                  <span className="text-slate-100 font-medium">{r.name}</span>
                  <span className="block text-xs text-slate-500">{[r.adsPaused ? 'Ads paused (availability)' : '', r.offer].filter(Boolean).join(' · ')}</span>
                  {r.note && <span className="block text-xs text-amber-300">{r.note}</span>}
                  {r.error && <span className="block text-xs text-red-300">{r.error}</span>}
                </td>
                {!section && <td className={`${td} text-slate-400 whitespace-nowrap`}>{r.block === 'clubs' ? 'Non-Alloy' : r.block === 'alloy' ? 'Alloy' : 'Google Ads'}</td>}
                <td className={`${td} text-slate-400`}>{r.coach || '—'}</td>
                <td className={td}><span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${c.pill}`}>{c.label}</span></td>
                <td className={`${td} text-right tabular-nums whitespace-nowrap`}><span className="font-semibold text-white">{r.pending ? '…' : r.spend > 0 ? money(r.cpl) : '—'}</span><Trend t={r.trend} title={trendTitle} />{r.spend > 0 && r.leads === 0 && <span className="block text-[11px] text-slate-500">no leads yet</span>}</td>
                <td className={`${td} text-right tabular-nums text-slate-300 whitespace-nowrap`}>{money(r.lastCpl)}<Trend t={r.lastTrend} title="Against the week before that" /></td>
                <td className={`${td} text-right tabular-nums text-slate-300`}>{money(r.spend)}</td>
                <td className={`${td} text-right tabular-nums text-slate-300`}>{r.pending ? '…' : r.leads === null ? '—' : count(r.leads)}</td>
                {withDay && <td className={`${td} text-right tabular-nums text-slate-300 whitespace-nowrap`}>{r.lastDay ? <>{money(r.lastDay.spend)}{r.lastDay.leads !== null && <span className="block text-[11px] text-slate-500">{plural(r.lastDay.leads, 'lead')}</span>}</> : '—'}</td>}
                {hours && <td className={`${td} text-right tabular-nums text-slate-300`} title={club?.hours?.weekend ? `Plus ${club.hours.weekend} on the weekend` : undefined}>{r.block !== 'clubs' ? dash : club?.hours ? club.hours.monFri : club || !loading || !r.clientId ? '—' : '…'}</td>}
                {booking && <td className={`${td} text-right tabular-nums`}>{google ? dash : <BookingCell row={r} club={club} of="bookings" loading={loading} spsNote={!sps} />}</td>}
                {sps && <td className={`${td} text-right tabular-nums`}>{r.block === 'google' || (r.block === 'clubs' && !club?.sps) ? dash : <BookingCell row={r} club={club} of="sps" loading={loading} />}</td>}
                {booking && <><td className={`${td} text-right tabular-nums`}>{google ? dash : <RateCell row={r} club={club} />}</td>
                  <td className={`${td} text-right`}>{r.clientId && !google && r.spend > 0 && <button type="button" onClick={() => onInsights(r)} aria-label={`Insights for ${r.name}`} className="rounded-md border border-slate-700 px-2 py-1 text-xs text-slate-300 hover:border-slate-500 hover:text-white">Insights</button>}</td></>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Clubs whose numbers typed on monday aren't the ones counted here. */
function MondayDifferences({ rows, days, same }: { rows: ClientRow[]; days: DayRange | null; same: boolean }) {
  if (!days) return null;
  const typed = rows.filter(r => r.monday && !r.pending && r.leads !== null);
  const off = typed.map(r => ({ r, m: r.monday!, ...mondayIsOff(r, r.monday!) })).filter(x => x.spend || x.leads);
  const cell = (ours: string, monday: string, isOff: boolean) => <><td className={`${td} text-right tabular-nums ${isOff ? 'text-white font-semibold' : 'text-slate-500'}`}>{ours}</td><td className={`${td} text-right tabular-nums ${isOff ? 'text-amber-300 font-semibold' : 'text-slate-500'}`}>{monday}</td></>;
  return (
    <section aria-labelledby="monday-different" className="text-sm">
      <h2 id="monday-different" className={`${h2} mb-1`}>Different on monday</h2>
      {!same ? <p className="text-slate-400">The numbers typed on monday are for {range(days)}, so they can’t be compared with these days.</p>
        : !off.length ? <p className="text-slate-400">All {typed.length} clubs match what’s typed on monday (spend within $1, same leads).</p> : (
          <details className={card}>
            <summary className="cursor-pointer px-4 py-3 text-slate-200">{off.length} of {plural(typed.length, 'club')} differ from what’s typed on monday <span className="text-slate-500">(spend by more than $1, or the leads)</span></summary>
            <div className="relative overflow-x-auto border-t border-slate-800">
              <table className="w-full min-w-[640px]">
                <thead><tr className="border-b border-slate-800 text-left"><th className={th}>Club</th><th className={`${th} text-right`}>Spend here</th><th className={`${th} text-right`}>On monday</th><th className={`${th} text-right`}>Leads here</th><th className={`${th} text-right`}>On monday</th></tr></thead>
                <tbody>{off.map(x => (
                  <tr key={x.r.id} className="border-b border-slate-800/60 last:border-0">
                    <td className={`${td} text-slate-100`}>{x.r.name}{x.r.block === 'google' && <span className="text-slate-500"> · Google Ads</span>}</td>
                    {cell(money(x.r.spend), money(x.m.spend), x.spend)}{cell(count(x.r.leads!), count(x.m.leads), x.leads)}
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </details>
        )}
    </section>
  );
}

export default function FulfillmentView() {
  const [data, setData] = useState<Fulfillment | null>(null);
  const [allRows, setRows] = useState<ClientRow[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  /** Clubs whose leads are still being counted. */
  const [left, setLeft] = useState(0);
  const [books, setBooks] = useState<Record<string, AllBookings> | null>(null);
  const [booksBusy, setBooksBusy] = useState(false);
  const [booksError, setBooksError] = useState('');
  const [section, setSection] = useState<Block | ''>('clubs');
  const [only, setOnly] = useState<Shade | ''>('');
  const [coach, setCoach] = useState('');
  const loadNo = useRef(0); // answers to an earlier load must not fill a newer one
  const [insightsOf, setInsightsOf] = useState<{ id: string; name: string; leadsSource: string } | null>(null);
  const closeInsights = useCallback(() => setInsightsOf(null), []);

  /** Counts these clubs' leads and puts their finished numbers in place. */
  const countLeads = useCallback(async (ids: string[], p: Period, force: boolean, no: number) => {
    const groups: string[][] = [];
    for (let i = 0; i < ids.length; i += BATCH) groups.push(ids.slice(i, i + BATCH));
    setLeft(ids.length);
    await Promise.all(Array.from({ length: LANES }, async () => {
      for (let group = groups.shift(); group && no === loadNo.current; group = groups.shift()) {
        const wanted = new Set(group), size = group.length;
        let done: Numbers[] = [], problem = 'The leads couldn’t be counted.';
        try {
          const r = await fetch(`${API}/numbers`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientIds: group, by: p.by, p: p.key, force }) });
          const j = await r.json().catch(() => ({}));
          if (r.ok) { done = j.numbers; problem = ''; } else problem = j.error || problem;
        } catch { /* shown on the rows */ }
        if (no !== loadNo.current) return;
        const byKey = new Map(done.map(n => [n.key, n]));
        setRows(all => all.map(r => {
          const n = byKey.get(r.id);
          if (n) return { ...r, ...n };
          return problem && r.clientId && r.live && wanted.has(r.clientId) ? { ...r, pending: false, error: problem } : r;
        }));
        setLeft(x => Math.max(0, x - size));
      }
    }));
  }, []);

  // The period lives in the address, so a view can be bookmarked or sent.
  const load = useCallback(async (change: { by?: By; p?: string; force?: boolean } = {}) => {
    const q = new URLSearchParams(window.location.search);
    for (const k of ['by', 'p'] as const) { const v = change[k]; if (v) q.set(k, v); else if (v === '') q.delete(k); }
    const search = q.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${search ? `?${search}` : ''}`);
    const no = ++loadNo.current;
    setLoading(true); setError(''); setBooksError(''); setLeft(0);
    try {
      const r = await fetch(`${API}?${new URLSearchParams({ by: q.get('by') || '', p: q.get('p') || '' })}`, { cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      if (no !== loadNo.current) return;
      if (!r.ok) throw new Error(j.error || 'The dashboard didn’t load.');
      const d = j as Fulfillment, ids = (rows: ClientRow[]) => Array.from(new Set(rows.flatMap(x => x.clientId ?? [])));
      setData(d); setRows(d.rows); setBooks(null); setLoading(false); setBooksBusy(true);
      void countLeads(ids(d.rows.filter(x => x.live && (change.force || x.pending || x.recount))), d.period, !!change.force, no);
      const b = await fetch(`${API}/bookings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientIds: ids(d.rows.filter(x => x.block !== 'google')), by: d.period.by, p: d.period.key }) });
      const bj = await b.json().catch(() => ({}));
      if (no !== loadNo.current) return;
      if (b.ok) setBooks(bj.clubs); else setBooksError(bj.error || 'Could not load bookings.');
      setBooksBusy(false);
    } catch (e) {
      if (no === loadNo.current) { setError(e instanceof Error && e.message !== 'Failed to fetch' ? e.message : 'Could not reach the server. Try again.'); setLoading(false); setBooksBusy(false); }
    }
  }, [countLeads]);
  useEffect(() => {
    const latest = loadNo;
    void load();
    return () => { latest.current++; };
  }, [load]);

  const coaches = useMemo(() => Array.from(new Set(allRows.flatMap(r => r.coach.split(',').map(n => n.trim())).filter(Boolean))).sort(), [allRows]);
  // Worst color first, then the highest cost per lead.
  const rows = useMemo(() => {
    const order = new Map(SHADES.map((x, i) => [x.key, i]));
    return allRows.filter(r => !coach || r.coach.split(',').some(n => n.trim() === coach))
      .sort((a, b) => order.get(shadeOf(a))! - order.get(shadeOf(b))! || (b.cpl || 0) - (a.cpl || 0) || b.spend - a.spend || a.name.localeCompare(b.name));
  }, [allRows, coach]);
  const inSection = useMemo(() => rows.filter(r => !section || r.block === section), [rows, section]);
  const shown = useMemo(() => inSection.filter(r => !only || shadeOf(r) === only), [inSection, only]);
  const pickSection = (b: Block | '') => { setSection(b); setOnly(''); };
  const period = data?.period, pick = data && choices(data.period, data.newest);
  const all = totalsOf(rows);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <div className="mr-auto">
          <h1 className="text-xl font-bold text-white">GMN Fulfillment dashboard</h1>
          {data && <p className="text-sm text-slate-400 mt-0.5">{range(data.period)} · spend and leads counted the same way as each club’s dashboard, saved through {dayName(data.newest)}</p>}
        </div>
        {coaches.length > 1 && (
          <label className="text-sm text-slate-400">Coach{' '}
            <select value={coach} onChange={e => setCoach(e.target.value)} className={`ml-1 ${field}`}>
              <option value="">Everyone</option>{coaches.map(c => <option key={c}>{c}</option>)}
            </select>
          </label>
        )}
        <button type="button" onClick={() => void load({ force: true })} disabled={loading || left > 0} title="Reads monday and counts every club’s leads again" className="text-sm text-slate-300 hover:text-white border border-slate-700 hover:border-slate-500 disabled:opacity-50 px-3 py-1.5 rounded-lg">{loading ? 'Loading…' : left > 0 ? 'Counting…' : 'Refresh'}</button>
      </div>

      {error && <p role="alert" className="text-sm text-red-200 bg-red-500/10 border border-red-500/30 rounded-lg px-4 py-3">{error}</p>}
      {!data && loading && <p className="text-sm text-slate-400">Loading the clients…</p>}

      {data && period && pick && <>
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-400">
          <label>View by{' '}
            <select value={period.by} onChange={e => void load({ by: e.target.value as By, p: '' })} className={`ml-1 ${field}`}><option value="day">Day</option><option value="week">Week</option><option value="month">Month</option></select>
          </label>
          <button type="button" className={step} disabled={!pick.older} aria-label={`Earlier ${period.by}`} onClick={() => void load({ p: pick.older })}>‹</button>
          {period.by === 'day'
            ? <input type="date" aria-label="Day" value={period.key} min={FIRST_DAY} max={data.newest} onChange={e => { if (e.target.value) void load({ p: e.target.value }); }} className={`${field} [color-scheme:dark]`} />
            : <select aria-label="Period" value={period.key} onChange={e => void load({ p: e.target.value })} className={field}>{pick.options.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}</select>}
          <button type="button" className={step} disabled={!pick.newer} aria-label={`Later ${period.by}`} onClick={() => void load({ p: pick.newer })}>›</button>
          {left > 0 && <span role="status" className="ml-2 text-blue-300">Counting leads for {plural(left, 'club')}…</span>}
        </div>
        {data.mondayProblem && <p role="alert" className="text-sm text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg px-4 py-3">{data.mondayProblem} Offers and paused clubs are missing below. The numbers are our own, so they still show.</p>}
        {data.behind.length > 0 && <p className="text-sm text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg px-4 py-3">Some ad numbers stop early: {data.behind.slice(0, 6).map(b => `${b.name} (${dayName(b.through)})`).join(', ')}{data.behind.length > 6 ? ` and ${data.behind.length - 6} more` : ''}.</p>}

        <div className={`space-y-5 ${loading ? 'opacity-50' : ''}`} aria-busy={loading}>
          <p className="text-base text-slate-200"><b className="text-red-300">{all.red}</b> of <b className="text-white">{all.clients}</b> clients are red on cost per lead, and the blended cost per lead across all accounts is <b className="text-white">{money(all.cpl)}</b>.</p>
          <Tiles t={all} by={period.by} />
          <BySection rows={rows} by={period.by} onPick={pickSection} />

          <div className="flex flex-wrap items-center gap-3">
            <div role="group" aria-label="Section" className="flex flex-wrap gap-1 bg-slate-900 border border-slate-800 rounded-lg p-1">
              {[...SECTIONS, { key: '' as const, label: 'All clients' }].map(x => <button key={x.label} type="button" aria-pressed={section === x.key} onClick={() => pickSection(x.key)} className={pill(section === x.key)}>{x.label} <span className="text-slate-500 tabular-nums">{rows.filter(r => !x.key || r.block === x.key).length}</span></button>)}
            </div>
            <div role="group" aria-label="Color" className="flex flex-wrap gap-1 bg-slate-900 border border-slate-800 rounded-lg p-1">
              {SHADES.map(x => ({ ...x, n: inSection.filter(r => shadeOf(r) === x.key).length })).filter(x => x.n > 0 || only === x.key).map(x => (
                <button key={x.key} type="button" aria-pressed={only === x.key} onClick={() => setOnly(only === x.key ? '' : x.key)} className={`${pill(only === x.key)} flex items-center gap-1.5`}><span aria-hidden className={`inline-block h-2 w-2 rounded-full ${x.dot}`} />{x.label} <span className="text-slate-500 tabular-nums">{x.n}</span></button>
              ))}
            </div>
          </div>

          <CplChart rows={shown} section={section} by={period.by} />
          <section aria-labelledby="every-client" className={card}>
            <div className="px-4 py-3">
              <h2 id="every-client" className={h2}>Every client <span className="text-sm font-normal text-slate-400">{plural(shown.length, 'row')}, worst first</span></h2>
              {section !== 'google' && <p className="mt-1 text-xs text-slate-500">Bookings, calls and SPS are people with an appointment {formatRangeLabel(data.calendarDays.since, data.calendarDays.until)} who came from our ads, each person once, cancelled ones included, from last night’s GHL copy. “In all” also counts people who didn’t come from our ads.</p>}
              {booksError && <p role="alert" className="mt-1 text-sm text-red-200">{booksError}</p>}
            </div>
            <ClientTable rows={shown} section={section} period={period} books={books} loading={booksBusy} onInsights={r => r.clientId && setInsightsOf({ id: r.clientId, name: r.name, leadsSource: r.leadsSource })} />
          </section>

          <MondayDifferences rows={rows} days={data.mondayDays} same={data.mondayDays?.since === period.since && data.mondayDays.until === period.until} />
          {data.checks.length > 0 && (
            <section className="text-sm">
              <h2 className={`${h2} mb-1`}>Check on monday</h2>
              <ul className="list-disc pl-5 text-slate-400 space-y-0.5">{data.checks.map((c, i) => <li key={i}>{c}</li>)}</ul>
            </section>
          )}
        </div>
        {insightsOf && <InsightsModal client={insightsOf} range={`custom:${period.since}:${period.until}`} onClose={closeInsights} onOpenDashboard={() => { void openClientDashboard(insightsOf.id); }} />}
      </>}
    </div>
  );
}
