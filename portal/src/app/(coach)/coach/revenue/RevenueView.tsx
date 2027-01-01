'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MonthNumbers } from '@/lib/revenue/calc';
import type { RevenuePayload } from '@/lib/revenue/view';
import AccessDialog from './AccessDialog';
import MonthChart, { RETAINERS, UPFRONT } from './MonthChart';
import ScorecardView from './ScorecardView';
import s from './revenue.module.css';

const num = (v: number | null) => (v === null ? '—' : v.toLocaleString('en-US'));
const money = (v: number | null) => (v === null ? '—' : `${v < 0 ? '−' : ''}$${Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: 0 })}`);
/** Headlines and charts: $130.2K. Tables keep the full amount. */
const short = (v: number | null) => (v === null || Math.abs(v) < 10_000 ? money(v) : `${v < 0 ? '−' : ''}$${(Math.abs(v) / 1000).toFixed(1)}K`);
const pct = (v: number | null) => (v === null ? '—' : `${(v * 100).toFixed(1)}%`);
const axisMoney = (v: number) => (v >= 10_000 ? `$${v / 1000}K` : `$${v.toLocaleString('en-US')}`);
const axisPct = (v: number) => `${Math.round(v * 100)}%`;
const readTime = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET';

type ChangeKind = { v: number | null; as: 'pct' | 'pts' | 'int'; goodDown?: boolean };
/** "▲ +8.5%" in green or red. `goodDown`: a drop is the good direction. */
function Change({ v, as, goodDown }: ChangeKind) {
  if (v === null) return null;
  const text = as === 'int' ? num(Math.abs(v)) : as === 'pts' ? `${(Math.abs(v) * 100).toFixed(1)} pts` : `${(Math.abs(v) * 100).toFixed(1)}%`;
  return <span className={v === 0 ? undefined : (v > 0) !== !!goodDown ? s.good : s.bad}>{v > 0 ? '▲ +' : v < 0 ? '▼ −' : ''}{text}</span>;
}

function Card({ label, value, full, change, note, children }: { label: string; value: string; full?: string; change: ChangeKind; note: ReactNode; children?: ReactNode }) {
  return (
    <div className={`${s.card} ${children ? s.clickable : ''}`}>
      <span className={s.label}>{label}</span>
      <span className={s.big} title={full && full !== value ? full : undefined}>{value}</span>
      {change.v !== null && <span className={s.chg}><Change {...change} /> vs period before</span>}
      <span className={s.note}>{note}</span>
      {children}
    </div>
  );
}

function Panel({ title, note, children, side, className = '' }: { title: string; note: ReactNode; children: ReactNode; side?: ReactNode; className?: string }) {
  return (
    <section className={`${s.panel} ${className}`}>
      <div className={s.head}><div><h2 className={s.h2}>{title}</h2><p className={s.muted}>{note}</p></div>{side}</div>
      {children}
    </section>
  );
}

const params = () => new URLSearchParams(window.location.search);

export default function RevenueView({ canManage, openAccess }: { canManage: boolean; openAccess: boolean }) {
  const [data, setData] = useState<RevenuePayload | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [showLeft, setShowLeft] = useState(false);
  const [access, setAccess] = useState(openAccess);
  // A coach tab's second page: the weekly scorecard.
  const [score, setScore] = useState(false);
  const [reload, setReload] = useState(0);
  const call = useRef(0);

  // The tab and months live in the address, so a view can be bookmarked or sent.
  const load = useCallback(async (change: Record<string, string> = {}, refresh = false) => {
    const q = params();
    q.delete('access');
    Object.entries(change).forEach(([k, v]) => q.set(k, v));
    window.history.replaceState(null, '', `${window.location.pathname}${q.size ? `?${q}` : ''}`);
    if (refresh) q.set('refresh', '1');
    const mine = ++call.current;
    setLoading(true);
    try {
      const r = await fetch(`/api/coach/revenue?${q}`, { cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      if (mine !== call.current) return;
      if (!r.ok) throw new Error(j.error || 'The revenue numbers didn’t load.');
      setData(j); setError('');
    } catch (e) {
      if (mine === call.current) setError(e instanceof Error ? e.message : 'The revenue numbers didn’t load.');
    } finally {
      if (mine === call.current) setLoading(false);
    }
  }, []);
  useEffect(() => { setScore(params().get('view') === 'scorecard'); void load(); }, [load]);
  const show = (on: boolean) => {
    const q = params();
    if (on) q.set('view', 'scorecard'); else q.delete('view');
    window.history.replaceState(null, '', `${window.location.pathname}?${q}`);
    setScore(on);
  };

  return (
    <div className={s.page}>
      <div className={s.inner}>
        <div className={s.bar}>
          <div className={s.tabs} role="tablist" aria-label="Dashboard view">
            {(data?.tabs ?? []).map(t => (
              <button key={t.key} type="button" role="tab" aria-selected={t.key === data?.tab} className={s.tab} onClick={() => void load({ tab: t.key })}>
                {t.key === 'company' ? t.label : `${t.label} scorecard`}
              </button>
            ))}
            {!data && <span className={s.tab}>&nbsp;</span>}
          </div>
          <div className={s.tools}>
            {canManage && <button type="button" className={s.btn} onClick={() => setAccess(true)}>Who can see this</button>}
            <button type="button" className={s.btn} disabled={loading} onClick={() => { void load({}, true); setReload(n => n + 1); }}>{loading ? 'Loading…' : 'Refresh'}</button>
          </div>
        </div>
        {data?.coach && (
          <div className={s.sub2} role="tablist" aria-label={`${data.coach}’s pages`}>
            <button type="button" role="tab" aria-selected={!score} onClick={() => show(false)}>Revenue</button>
            <button type="button" role="tab" aria-selected={score} onClick={() => show(true)}>Weekly scorecard</button>
          </div>
        )}
        {data?.coach && score
          ? <ScorecardView key={data.tab} tab={data.tab} reload={reload} />
          : data
          ? <Numbers key={data.tab} data={data} error={error} loading={loading} load={load} showLeft={showLeft} setShowLeft={setShowLeft} />
          : error
            ? <p className={s.error}>{error} <button type="button" className={s.link} onClick={() => void load()}>Try again</button></p>
            : <Skeleton />}
      </div>
      {access && <AccessDialog onClose={() => setAccess(false)} />}
    </div>
  );
}

function Skeleton() {
  return (
    <div className={s.body} role="status" aria-label="Reading the revenue tracker">
      <div><h1 className={s.title}>GMN company dashboard</h1><div className={s.skeleton} style={{ height: 16, width: 'min(520px, 90%)', marginTop: 18 }} /></div>
      <div className={s.kpis}>{Array.from({ length: 8 }, (_, i) => <div key={i} className={`${s.card} ${s.skeleton}`} style={{ height: 124 }} />)}</div>
      <div className={`${s.panel} ${s.skeleton}`} style={{ height: 340 }} />
    </div>
  );
}

function Numbers({ data, error, loading, load, showLeft, setShowLeft }: {
  data: RevenuePayload; error: string; loading: boolean; load: (change?: Record<string, string>) => Promise<void>; showLeft: boolean; setShowLeft: (v: boolean) => void;
}) {
  const [manager, setManager] = useState('');
  const clients = useMemo(() => data.clients.filter(c => !manager || c.coach === manager), [data, manager]);
  const { head: h, range, coach } = data;
  const done = data.months.filter(m => !m.inProgress);
  const last = done[done.length - 1];
  const presets = [
    { label: 'Last month', from: last.ym },
    { label: 'Last 3 months', from: done[Math.max(0, done.length - 3)].ym },
    { label: 'This year', from: done.find(m => m.ym.slice(0, 4) === last.ym.slice(0, 4))!.ym },
    { label: 'All', from: done[0].ym },
  ];
  const pick = (which: 'from' | 'to', ym: string) => {
    const from = which === 'from' ? ym : range.from, to = which === 'to' ? ym : range.to;
    void load(from > to ? { from: ym, to: ym } : { from, to });
  };
  // Churn needs the next month's tab: say so instead of showing a bare dash.
  const waiting = range.nextListed ? '' : h.churnPct === null
    ? `Needs the ${range.nextMonth} tab in the tracker`
    : `${range.endMonth} isn’t in this yet: it needs the ${range.nextMonth} tab`;
  const managers = Array.from(new Set(data.clients.map(c => c.coach)));
  const charts = { rows: data.series, from: range.from, to: range.to };
  const whose = coach ? `${coach}’s` : 'the company’s';
  const moves = [h.newClients !== null && `${h.newClients} new`, h.churned !== null && `${h.churned} lost`].filter(Boolean).join(', ');

  return (
    <div className={`${s.body} ${loading ? s.busy : ''}`} aria-busy={loading}>
      <header>
        <h1 className={s.title}>{data.tabs.length > 1 ? 'GMN company dashboard' : `${coach}’s scorecard`}</h1>
        <div className={s.picker}>
          {(['from', 'to'] as const).map(which => (
            <label key={which}>{which === 'from' ? 'From' : 'To'}
              <select className={s.select} value={range[which]} onChange={e => pick(which, e.target.value)}>
                {data.months.slice().reverse().map(m => <option key={m.ym} value={m.ym}>{m.month}{m.inProgress ? ' (so far)' : ''}</option>)}
              </select>
            </label>
          ))}
          <span className={s.presets}>
            {presets.map(p => (
              <button key={p.label} type="button" className={s.btn} aria-pressed={range.from === p.from && range.to === last.ym} onClick={() => void load({ from: p.from, to: last.ym })}>{p.label}</button>
            ))}
          </span>
        </div>
        <p className={s.sub}>Showing {range.period}{range.prevPeriod && `, compared with ${range.prevPeriod}`}. From the GMN Monthly Revenue Tracker, read {readTime(data.readAt)}.</p>
        <p className={s.take}>
          {coach ? <><b>{coach}</b>: revenue</> : 'Revenue'} was <b>{short(h.revenue)}</b>{h.revenueChange !== null && <> (<Change v={h.revenueChange} as="pct" /> vs the period before)</>}
          {data.share !== null && <>, <b>{pct(data.share)}</b> of the company’s</>}, across <b>{num(h.active)}</b> paying clients{h.churnPct !== null && <>, with <b>{pct(h.churnPct)}</b> monthly churn</>}.
        </p>
      </header>

      {error && <p className={s.error}>{error}</p>}
      {data.problem && <p className={s.warn}>The tracker couldn’t be read just now, so these are the numbers from {readTime(data.readAt)}. {data.problem}</p>}

      <section className={s.kpis} aria-label={`Numbers for ${range.period}`}>
        <Card label="Revenue" value={short(h.revenue)} full={money(h.revenue)} change={{ v: h.revenueChange, as: 'pct' }} note="Retainers plus new upfront sales" />
        <Card label="New upfront sales" value={short(h.upfront)} full={money(h.upfront)} change={{ v: h.upfrontChange, as: 'pct' }} note={`${coach ? 'Their green' : 'Green'} rows on the Upfront Cash list`} />
        <Card label="Cash collected" value={short(h.cash)} full={money(h.cash)} change={{ v: h.cashChange, as: 'pct' }} note={`Revenue minus ${short(h.refunds)} in refunds and chargebacks`} />
        <Card label="Active clients, end of period" value={num(h.active)} change={{ v: h.activeChange, as: 'int' }}
          note={`${moves || 'Green and blank rows'}${h.notPaying ? `. Not counted: ${h.notPaying} red or yellow (uncollected)` : ''}`} />
        <Card label="Average client value" value={short(h.acv)} full={money(h.acv)} change={{ v: h.acvChange, as: 'pct' }} note="Retainer per client, per month" />
        <Card label="Churn" value={pct(h.churnPct)} change={{ v: h.churnPctChange, as: 'pts', goodDown: true }} note={waiting || 'Monthly rate: paying clients missing from the next month’s list'}>
          <button type="button" className={s.btn} aria-expanded={showLeft} onClick={() => setShowLeft(!showLeft)}>{showLeft ? 'Hide who left' : 'See who left'}</button>
        </Card>
        <Card label="Revenue churn" value={pct(h.revenueChurn)} change={{ v: h.revenueChurnChange, as: 'pts', goodDown: true }} note={h.lostRevenue === null ? waiting : `${short(h.lostRevenue)} in monthly retainers from clients who left`} />
        <Card label="Lifetime value" value={short(h.ltv)} full={money(h.ltv)} change={{ v: h.ltvChange, as: 'pct' }} note={h.churnPct === null ? waiting : 'Average client value ÷ churn'} />
      </section>

      {showLeft && (
        <Panel title="Who left" note={`Paying clients who dropped off the next month’s list, for ${range.period}. To see another month, change From and To at the top.${waiting && ` ${waiting}.`}`}
          side={<button type="button" className={s.btn} onClick={() => setShowLeft(false)}>Close</button>}>
          {data.left.length === 0 ? <p className={s.muted}>{range.nextListed || h.churnPct !== null ? 'Nobody left in this period.' : 'Nothing to compare with yet.'}</p> : (
            <div className={s.scroll}>
              <table className={s.table}>
                <thead><tr><th>Client</th><th>Owner</th>{!coach && <th>Coach</th>}<th>Last month on list</th><th className={s.n}>Monthly</th><th>Since then</th></tr></thead>
                <tbody>
                  {data.left.map(r => (
                    <tr key={r.id}><td>{r.client}</td><td>{r.owner || '—'}</td>{!coach && <td>{r.coaches.join(', ')}</td>}<td>{r.lastMonth}</td><td className={s.n}>{money(r.monthly)}</td><td className={r.back ? s.good : undefined}>{r.since}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {data.live && (
        <p className={s.strip}>
          {data.live.month} so far (month in progress): <b>{short(data.live.recurring)}</b> in {coach ? 'their ' : ''}retainers on the list, <b>{short(data.live.upfront)}</b> in new upfront sales, and <b>{num(data.live.active)}</b> clients.
        </p>
      )}

      {data.noAmount.length > 0 && (
        <p className={s.warn}>
          {data.noAmount.length === 1 ? 'One row has' : `${data.noAmount.length} rows have`} no amount in the tracker, so {data.noAmount.length === 1 ? 'it counts' : 'they count'} as $0: {data.noAmount.slice(0, 8).map(r => `${r.name} (${r.section === 'refunds' ? 'refund, ' : r.section === 'upfront' ? 'upfront sale, ' : ''}${r.tab})`).join(', ')}{data.noAmount.length > 8 ? '…' : ''}.
        </p>
      )}

      <section className={s.charts} aria-label="Month by month">
        <Panel title="Revenue by month" note={`${coach ? 'Their retainers' : 'Retainers'} and new upfront sales on each month’s tab. Months outside your pick, and the month in progress, are faded.`} className={s.wide}>
          <p className={s.legend}><span><i style={{ background: RETAINERS }} />Retainers</span><span><i style={{ background: UPFRONT }} />New upfront sales</span></p>
          <MonthChart {...charts} kind="bars" height={260} axis={axisMoney} label={`Bar chart of ${whose} revenue by month`}
            tip={r => [{ value: short(r.recurring), label: 'Retainers', color: RETAINERS }, { value: short(r.upfront), label: 'Upfront', color: UPFRONT }, { value: short(r.revenue), label: 'Revenue' }, { value: short(r.cash), label: 'Cash collected' }]} />
        </Panel>
        <Panel title="Active clients" note={`${coach ? 'Their paying' : 'Paying'} clients on each month’s list.`}>
          <MonthChart {...charts} kind="line" value={r => r.active || null} axis={num} label={`Line chart of ${whose} active clients by month`}
            tip={r => [{ value: num(r.active), label: 'Clients' }, { value: num(r.newClients), label: 'New' }]} />
        </Panel>
        <Panel title="Churn" note={`Share of ${coach ? 'their' : 'each month’s'} paying clients who aren’t on the next month’s list.`}>
          <MonthChart {...charts} kind="line" value={r => r.churnPct} axis={axisPct} label={`Line chart of ${whose} churn by month`}
            tip={r => [{ value: pct(r.churnPct), label: 'Churn' }, { value: num(r.churned), label: 'Lost' }]} />
        </Panel>
        <Panel title="Average client value" note="Retainers ÷ paying clients on each month’s list.">
          <MonthChart {...charts} kind="line" value={r => r.acv} axis={axisMoney} label={`Line chart of ${whose} average client value by month`}
            tip={r => [{ value: short(r.acv), label: 'Average client value' }]} />
        </Panel>
        <Panel title="Lifetime value" note="Each month’s average client value ÷ that month’s churn. Months with no churn have no value to show.">
          <MonthChart {...charts} kind="line" value={r => r.ltv} axis={axisMoney} label={`Line chart of ${whose} lifetime value by month`}
            tip={r => [{ value: short(r.ltv), label: 'Lifetime value' }]} />
        </Panel>
      </section>

      {data.managers && (
        <Panel title="By account manager" note="A client with two coaches counts as a client for each, with its money split 50/50, so clients can add up to more than the company’s.">
          <div className={s.scroll}>
            <table className={s.table}>
              <thead><tr><th>Manager</th>{['Clients (end)', 'Revenue', 'Share', 'Average client value', 'Lost', 'Churn', 'Lifetime value', 'New'].map(t => <th key={t} className={s.n}>{t}</th>)}</tr></thead>
              <tbody>
                {data.managers.map(r => (
                  <tr key={r.coach}><td>{r.coach}</td>{[num(r.clients), money(r.revenue), pct(r.share), money(r.acv), num(r.churned), pct(r.churnPct), money(r.ltv), num(r.newClients)].map((v, i) => <td key={i} className={s.n}>{v}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      <Panel title={coach ? 'Their clients' : 'Who owns each client'} note={`Everyone on the ${range.endMonth} list.${coach ? ' Clients shared with another coach show their full amount; the numbers above count half.' : ''}`}
        side={!coach && managers.length > 1 && (
          <label className={s.picker} style={{ marginTop: 0 }}>Manager
            <select className={s.select} value={manager} onChange={e => setManager(e.target.value)}>
              <option value="">All managers ({data.clients.length})</option>
              {managers.map(m => <option key={m} value={m}>{m} ({data.clients.filter(c => c.coach === m).length})</option>)}
            </select>
          </label>
        )}>
        {clients.length === 0 ? <p className={s.muted}>No clients on this month’s list.</p> : (
          <div className={`${s.scroll} ${s.tall}`}>
            <table className={s.table}>
              <thead><tr><th>Client</th><th>Owner</th>{!coach && <th>Manager</th>}<th className={s.n}>Monthly</th><th>Status</th></tr></thead>
              <tbody>
                {clients.map(c => (
                  <tr key={`${c.location}|${c.owner}`}>
                    <td>{c.location}{coach && c.coaches.length > 1 && <span className={s.muted}> · shared 50/50</span>}</td><td>{c.owner || '—'}</td>{!coach && <td>{c.coach}</td>}
                    <td className={s.n}>{money(c.monthly)}</td><td className={c.status === 'New' ? s.good : c.status ? s.bad : s.muted}>{c.status || 'Paying'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <MonthTable rows={data.series} />
      <details className={s.details}>
        <summary>How each number is worked out</summary>
        <dl>{DEFINITIONS.map(([t, d]) => <div key={t} className="contents"><dt>{t}</dt><dd>{d}</dd></div>)}</dl>
      </details>
    </div>
  );
}

function MonthTable({ rows }: { rows: MonthNumbers[] }) {
  return (
    <details className={s.details}>
      <summary>Every month as a table</summary>
      <div className={`${s.panel} ${s.scroll}`} style={{ marginTop: 10, color: 'var(--fg)' }}>
        <table className={s.table}>
          <thead><tr><th>Month</th>{['Retainers', 'Upfront', 'Revenue', 'Refunds', 'Cash', 'Clients', 'New', 'Lost', 'Churn', 'Average client value', 'Lifetime value'].map(t => <th key={t} className={s.n}>{t}</th>)}</tr></thead>
          <tbody>
            {rows.slice().reverse().map(r => (
              <tr key={r.ym}><td>{r.month}{r.inProgress ? ' (so far)' : ''}</td>{[money(r.recurring), money(r.upfront), money(r.revenue), money(r.refunds), money(r.cash), num(r.active), num(r.newClients), num(r.churned), pct(r.churnPct), money(r.acv), money(r.ltv)].map((v, i) => <td key={i} className={s.n}>{v}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

const DEFINITIONS: [string, string][] = [
  ['Months', 'Money adds up across the months picked. Client count and average client value are for the last month. Every number is compared with the same number of months just before.'],
  ['Paying clients', 'Locations above the total line whose row is green or blank. Red and yellow rows weren’t collected, so they’re left out. A location listed twice counts once, and a client whose name changes slightly between months stays one client. Twilio and Fieldings Clubs CTM Fees count as revenue, never as clients.'],
  ['Revenue', 'Paying clients’ retainers plus new upfront sales.'],
  ['New upfront sales', 'Green rows on the Upfront Cash list, down to its first blank row.'],
  ['Cash collected', 'Revenue minus refunds: the red rows below Upfront Cash and the Refunds/Lost Chargebacks list. A “?” counts as $0.'],
  ['Average client value', 'Retainers ÷ paying clients.'],
  ['Churn', 'A month’s paying clients who aren’t on the next month’s list ÷ that month’s paying clients. 100 clients, 5 gone next month = 5%. While the next month is in progress, its list so far is used.'],
  ['Revenue churn', 'Retainers of the clients who left ÷ that month’s client retainers.'],
  ['Lifetime value', 'Average client value ÷ churn. $1,300 a month at 10% churn = $13,000.'],
  ['Coaches', 'From the GMN Coach column. The 2025 tabs don’t have one, so a client gets the coach they have on another tab, and clients with no coach anywhere are split evenly between Chad and Brandon. Coach numbers for 2025 are partly estimates.'],
  ['Refunds per coach', 'Count against the coach of the client they name. Refunds that can’t be matched to one client only count for the company.'],
];
