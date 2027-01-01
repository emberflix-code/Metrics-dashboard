'use client';

// A coach's scorecard: their ad accounts by cost per lead color, what each club
// is billed, and the call list of clients who left. Spend shows at once; leads
// that live in GHL or a sheet are counted after, a few clubs at a time.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cplLimits } from '@/lib/coach/cplBands';
import type { CallRow, ScorecardPayload, ScoreRow } from '@/lib/revenue/scorecard';
import { choices, dayLabel, FIRST_DAY, type By } from '@/lib/revenue/periods';
import s from '../revenue/revenue.module.css';

const money = (v: number | null, cents = 2) => (v === null ? '—' : `$${v.toLocaleString('en-US', { minimumFractionDigits: cents, maximumFractionDigits: cents })}`);
const shortDay = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** Clubs per request and requests at once while leads are counted. */
const BATCH = 3, LANES = 3;

type Shade = 'red' | 'yellow' | 'green' | 'none' | 'wait' | 'error';
const SHADES: { key: Shade; label: string }[] = [
  { key: 'red', label: 'Red' }, { key: 'yellow', label: 'Yellow' }, { key: 'green', label: 'Green' }, { key: 'error', label: 'Not read' }, { key: 'wait', label: 'Counting' }, { key: 'none', label: 'No spend' },
];
const shadeOf = (r: ScoreRow): Shade => r.tier ?? (r.pending ? 'wait' : 'error');
const rule = (name: string) => { const { yellowFrom, redFrom } = cplLimits(name); return `green under $${yellowFrom}, yellow to $${redFrom - 0.01}, red $${redFrom} and up`; };
const PAID_TONE: Record<ScoreRow['paid'], string | undefined> = { Paid: s.good, 'Payment failed': s.bad, 'Not collected': s.amber, 'Not marked': s.muted, 'Not on tracker': s.muted };

const params = () => new URLSearchParams(window.location.search);

export default function CoachScorecards({ tabs, start }: { tabs: { key: string; label: string }[]; start: string }) {
  const [tab, setTab] = useState(start);
  const [reload, setReload] = useState(0);
  return (
    <div className={s.page}>
      <div className={s.inner}>
        <div className={s.bar}>
          <div className={s.tabs} role="tablist" aria-label="Coach">
            {tabs.map(t => <button key={t.key} type="button" role="tab" aria-selected={t.key === tab} className={s.tab} onClick={() => setTab(t.key)}>{t.label}</button>)}
          </div>
          <div className={s.tools}><button type="button" className={s.btn} onClick={() => setReload(n => n + 1)}>Refresh</button></div>
        </div>
        <Scorecard key={tab} tab={tab} reload={reload} />
      </div>
    </div>
  );
}

function Scorecard({ tab, reload }: { tab: string; reload: number }) {
  const [data, setData] = useState<ScorecardPayload | null>(null);
  const [rows, setRows] = useState<ScoreRow[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [only, setOnly] = useState<Shade | ''>('');
  const call = useRef(0), seen = useRef(reload);

  /** Counts leads for these clubs and puts their finished rows in place. */
  const count = useCallback(async (ids: string[], ask: { by: By; p: string }, mine: number) => {
    const groups: string[][] = [];
    for (let i = 0; i < ids.length; i += BATCH) groups.push(ids.slice(i, i + BATCH));
    await Promise.all(Array.from({ length: LANES }, async () => {
      for (let group = groups.shift(); group && mine === call.current; group = groups.shift()) {
        const wanted = new Set(group);
        let done: ScoreRow[] = [], problem = 'The leads couldn’t be read.';
        try {
          const r = await fetch('/api/coach/revenue/scorecard', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tab, ...ask, ids: group }) });
          const j = await r.json().catch(() => ({}));
          if (r.ok) done = j.rows; else problem = j.error || problem;
        } catch { /* shown on the rows */ }
        if (mine !== call.current) return;
        const byId = new Map(done.map(r => [r.id, r]));
        setRows(all => all.map(r => byId.get(r.id) ?? (wanted.has(r.clientId) && r.pending ? { ...r, pending: false, error: problem } : r)));
      }
    }));
  }, [tab]);

  // The coach and period live in the address, so a view can be bookmarked.
  const load = useCallback(async (change: { by?: By; p?: string } = {}, refresh = false) => {
    const q = params();
    q.set('tab', tab);
    Object.entries(change).forEach(([k, v]) => (v ? q.set(k, v) : q.delete(k)));
    window.history.replaceState(null, '', `${window.location.pathname}?${q}`);
    const mine = ++call.current;
    setLoading(true);
    try {
      const r = await fetch(`/api/coach/revenue/scorecard?${new URLSearchParams({ tab, by: q.get('by') || '', p: q.get('p') || '', ...(refresh && { refresh: '1' }) })}`, { cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      if (mine !== call.current) return;
      if (!r.ok) throw new Error(j.error || 'The scorecard didn’t load.');
      const d = j as ScorecardPayload;
      setData(d); setRows(d.rows); setError(''); setLoading(false);
      await count(Array.from(new Set(d.rows.filter(x => x.pending).map(x => x.clientId))), { by: d.period.by, p: d.period.key }, mine);
    } catch (e) {
      if (mine === call.current) { setError(e instanceof Error ? e.message : 'The scorecard didn’t load.'); setLoading(false); }
    }
  }, [tab, count]);
  useEffect(() => {
    const latest = call;
    void load({}, reload !== seen.current);
    seen.current = reload;
    return () => { latest.current++; }; // answers that arrive after this are ignored
  }, [load, reload]);

  const shown = useMemo(() => {
    const order = new Map(SHADES.map((x, i) => [x.key, i]));
    return rows.filter(r => !only || shadeOf(r) === only)
      .sort((a, b) => order.get(shadeOf(a))! - order.get(shadeOf(b))! || (b.cpl ?? 0) - (a.cpl ?? 0) || b.spend - a.spend || a.client.localeCompare(b.client));
  }, [rows, only]);

  if (!data) {
    return error
      ? <p className={s.error}>{error} <button type="button" className={s.link} onClick={() => void load()}>Try again</button></p>
      : <div className={s.body} role="status" aria-label="Loading the scorecard"><div className={`${s.panel} ${s.skeleton}`} style={{ height: 110 }} /><div className={`${s.panel} ${s.skeleton}`} style={{ height: 420 }} /></div>;
  }

  const { period, newest } = data;
  const tally = SHADES.map(x => ({ ...x, n: rows.filter(r => shadeOf(r) === x.key).length })).filter(x => x.n > 0);
  const nOf = (k: Shade) => tally.find(x => x.key === k)?.n ?? 0;
  const waiting = new Set(rows.filter(r => r.pending).map(r => r.clientId)).size;
  const failed = Array.from(new Set(rows.filter(r => shadeOf(r) === 'error').map(r => r.clientId)));
  const again = () => {
    setRows(all => all.map(r => (shadeOf(r) === 'error' ? { ...r, pending: true, error: '' } : r)));
    void count(failed, { by: period.by, p: period.key }, call.current);
  };
  const { options, older, newer } = choices(period, newest);

  return (
    <div className={`${s.body} ${loading ? s.busy : ''}`} aria-busy={loading}>
      <header>
        <h1 className={s.title}>{data.coach}’s weekly scorecard</h1>
        <div className={s.picker}>
          <label>View by
            <select className={s.select} value={period.by} onChange={e => void load({ by: e.target.value as By, p: '' })}>
              <option value="day">Day</option><option value="week">Week</option><option value="month">Month</option>
            </select>
          </label>
          <button type="button" className={s.btn} disabled={!older} aria-label={`Earlier ${period.by}`} onClick={() => void load({ p: older })}>‹</button>
          {period.by === 'day'
            ? <input type="date" className={s.date} aria-label="Day" value={period.key} min={FIRST_DAY} max={newest} onChange={e => { if (e.target.value) void load({ p: e.target.value }); }} />
            : <select className={s.select} aria-label="Period" value={period.key} onChange={e => void load({ p: e.target.value })}>{options.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}</select>}
          <button type="button" className={s.btn} disabled={!newer} aria-label={`Later ${period.by}`} onClick={() => void load({ p: newer })}>›</button>
        </div>
        <p className={s.sub}>Weeks run Friday to Thursday. Ad numbers are saved through {dayLabel(newest)}.</p>
        <p className={s.take}>
          For {period.label}: <b className={s.good}>{nOf('green')}</b> of <b>{rows.length}</b> ad accounts are green and <b className={s.bad}>{nOf('red')}</b> are red.
          {waiting > 0 && <span className={s.muted} role="status"> Still counting leads for {plural(waiting, 'club')}…</span>}
        </p>
      </header>

      {error && <p className={s.error}>{error}</p>}
      {data.behind.length > 0 && <p className={s.warn}>Some ad numbers stop early: {data.behind.slice(0, 6).map(b => `${b.name} (${dayLabel(b.through)})`).join(', ')}{data.behind.length > 6 ? ` and ${data.behind.length - 6} more` : ''}.</p>}

      <section className={s.panel}>
        <div className={s.head}>
          <div>
            <h2 className={s.h2}>Cost per lead health</h2>
            <p className={s.muted}>{data.coach.split(' ')[0]}’s ad accounts for {period.label}. Click a color to see only those.</p>
          </div>
          {only && <button type="button" className={s.btn} onClick={() => setOnly('')}>Show all</button>}
        </div>
        <div className={s.meter} role="img" aria-label={tally.map(x => `${x.label} ${x.n}`).join(', ')}>
          {tally.map(x => <span key={x.key} className={s.seg} data-shade={x.key} style={{ flexGrow: x.n, opacity: only && only !== x.key ? 0.3 : 1 }} title={`${x.label}: ${x.n} of ${rows.length}`} />)}
        </div>
        <div className={s.presets} style={{ marginTop: 10 }}>
          {tally.map(x => <button key={x.key} type="button" className={s.btn} aria-pressed={only === x.key} onClick={() => setOnly(only === x.key ? '' : x.key)}><i className={s.dot} data-shade={x.key} />{x.label} {x.n}</button>)}
        </div>
      </section>

      <section className={s.panel}>
        <div className={s.head}>
          <div>
            <h2 className={s.h2}>All clients by cost per lead color</h2>
            <p className={s.muted}>Worst first. Billable and Paid are from the tracker’s {data.billMonth} tab. Alloy: {rule('Alloy')}. Everyone else: {rule('')}.</p>
          </div>
          {failed.length > 0 && <button type="button" className={s.btn} onClick={again}>Read {plural(failed.length, 'club')} again</button>}
        </div>
        {shown.length === 0 ? <p className={s.muted}>{rows.length ? 'None with this color.' : 'No ad accounts for this coach.'}</p> : (
          <div className={`${s.scroll} ${s.tall}`}>
            <table className={s.table}>
              <thead><tr><th>Color</th><th>Client</th><th>Platform</th><th className={s.n}>Cost per lead</th><th className={s.n}>Leads</th><th className={s.n}>Spend</th><th className={s.n} title="Days whose cost per lead since that week’s Friday was red">Red days</th><th className={s.n}>Billable</th><th>Paid</th></tr></thead>
              <tbody>
                {shown.map(r => {
                  const shade = shadeOf(r), wait = shade === 'wait';
                  return (
                    <tr key={r.id}>
                      <td><span className={s.pill} data-shade={shade} title={r.error || undefined}>{SHADES.find(x => x.key === shade)!.label}</span></td>
                      <td>{r.client}{r.error && <span className={`${s.muted} ${s.block}`}>{r.error}</span>}</td>
                      <td className={s.muted}>{r.platform}</td>
                      <td className={s.n}>{wait ? '…' : money(r.cpl)}{r.leads === 0 && r.spend > 0 && <span className={`${s.muted} ${s.block}`}>no leads yet</span>}</td>
                      <td className={s.n}>{wait ? '…' : r.leads ?? '—'}</td>
                      <td className={s.n}>{money(r.spend)}</td>
                      <td className={s.n}>{wait ? '…' : r.redDays ?? '—'}</td>
                      <td className={s.n}>{money(r.billable, 0)}</td>
                      <td className={PAID_TONE[r.paid]}>{r.paid}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <CallList key={data.coach} tab={tab} first={data.calls} readable={data.checksRead} />
      <p className={s.muted}>Wins, clients at risk and “said they’d come back” aren’t here yet. They come from Fathom calls, and the portal isn’t connected to Fathom.</p>
    </div>
  );
}

function CallList({ tab, first, readable }: { tab: string; first: CallRow[]; readable: boolean }) {
  const [rows, setRows] = useState(first);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  useEffect(() => setRows(first), [first]);
  const callable = rows.filter(r => !r.adsRunning);

  async function save(r: CallRow, field: 'reached' | 'talked', on: boolean) {
    setBusy(r.id); setProblem('');
    try {
      const res = await fetch('/api/coach/revenue/scorecard', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tab, id: r.id, field, on }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error);
      setRows(all => all.map(x => (x.id === r.id ? { ...x, ...j } : x)));
    } catch (e) {
      setProblem(e instanceof Error && e.message ? e.message : 'That check-off wasn’t saved. Try again.');
    } finally { setBusy(''); }
  }

  return (
    <section className={s.panel}>
      <div className={s.head}>
        <div>
          <h2 className={s.h2}>Call list: everyone who left in the last 6 months</h2>
          <p className={s.muted}>Most recent first, from the tracker. Brandon’s old clients are on Brad’s list. Check-offs are shared with everyone who sees this page.</p>
        </div>
        {callable.length > 0 && <span className={s.muted}>{callable.filter(r => r.reachedAt).length} of {callable.length} reached, {callable.filter(r => r.talkedAt).length} talked</span>}
      </div>
      {problem && <p className={s.bad} role="alert">{problem}</p>}
      {!readable && <p className={s.warn}>The check-offs couldn’t be read just now. Refresh to try again.</p>}
      {rows.length === 0 ? <p className={s.muted}>Nobody left in the last 6 months.</p> : (
        <div className={`${s.scroll} ${s.tall}`}>
          <table className={s.table}>
            <thead><tr><th>Client</th><th>Owner</th><th>Gone</th><th className={s.n}>Was paying</th><th>Reached out</th><th>Talked</th></tr></thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id}>
                  <td>{r.client}{(r.was || r.coaches.length > 1) && <span className={`${s.muted} ${s.block}`}>{[r.was, r.coaches.length > 1 && 'Shared client'].filter(Boolean).join(' · ')}</span>}</td>
                  <td>{r.owner || '—'}</td>
                  <td title={`Last on the ${r.lastMonth} list`}>{plural(r.monthsGone, 'month')}</td>
                  <td className={s.n}>{money(r.monthly, 0)}</td>
                  {r.adsRunning
                    ? <td colSpan={2} className={s.amber}>Ads still running. Check the tracker.</td>
                    : (['reached', 'talked'] as const).map(f => {
                      const when = f === 'reached' ? r.reachedAt : r.talkedAt;
                      return (
                        <td key={f}>
                          <label className={s.check}>
                            <input type="checkbox" checked={!!when} disabled={!readable || busy === r.id} aria-label={`${f === 'reached' ? 'Reached out to' : 'Talked with'} ${r.client}`} onChange={e => void save(r, f, e.target.checked)} />
                            <span className={s.muted}>{when ? shortDay(when) : ''}</span>
                          </label>
                        </td>
                      );
                    })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
