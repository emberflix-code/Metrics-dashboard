'use client';

// Weekly scorecard review for coaches (release 1: preview only, nothing is
// sent). One row per club for the picked Friday → Thursday week, loaded a few
// at a time from /api/coach/clients/[id]/scorecard; click a row to see the
// owner email exactly as it would look.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ScorecardWeek } from '@/lib/scorecard/weeks';
import ScorecardModal, { fetchScorecard, type ScorecardResult } from '../_components/ScorecardModal';

export interface ScorecardClub { id: string; name: string; coachName: string; marketingType: string; sortOrder: number }

type Loaded = ScorecardResult;
const CONCURRENCY = 3;

const money = (n: number) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const int = (n: number) => n.toLocaleString('en-US');

function Change({ pct, upIsGood }: { pct: number | null; upIsGood: boolean | null }) {
  if (pct === null) return null;
  const up = pct > 0;
  const cls = pct === 0 || upIsGood === null ? 'text-slate-400' : up === upIsGood ? 'text-emerald-300' : 'text-red-300';
  return <span className={`block text-[11px] ${cls}`}>{pct === 0 ? 'same' : `${up ? '↑' : '↓'} ${Math.abs(pct).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`}</span>;
}

function Cell({ value, pct, upIsGood }: { value: string | null; pct?: number | null; upIsGood?: boolean | null }) {
  return (
    <td className="px-3 py-2 text-right tabular-nums align-top">
      {value === null ? <span className="text-slate-600">—</span> : <span className="text-slate-100">{value}</span>}
      {pct !== undefined && <Change pct={pct} upIsGood={upIsGood ?? null} />}
    </td>
  );
}

export default function ScorecardView({ clubs, weeks, isAdmin, coachNames, focus = null }: {
  clubs: ScorecardClub[]; weeks: ScorecardWeek[]; isAdmin: boolean; coachNames: string[];
  focus?: { id: string; name: string } | null;
}) {
  const [week, setWeek] = useState(weeks[0]?.since || '');
  const [search, setSearch] = useState(focus?.name || '');
  const [coach, setCoach] = useState('');
  const [data, setData] = useState<Record<string, Loaded>>({}); // key `${week}:${clientId}`
  const [open, setOpen] = useState<string | null>(focus?.id || null);
  const queued = useRef(new Set<string>());

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    const c = coach.trim().toLowerCase();
    return clubs
      .filter(x => !c || x.coachName.split(',').map(n => n.trim().toLowerCase()).includes(c))
      .filter(x => !term || x.name.toLowerCase().includes(term))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }, [clubs, search, coach]);

  const load = useCallback(async (ids: string[], wk: string) => {
    const todo = ids.filter(id => !queued.current.has(`${wk}:${id}`));
    todo.forEach(id => queued.current.add(`${wk}:${id}`));
    let next = 0;
    const worker = async () => {
      while (next < todo.length) {
        const id = todo[next++];
        const result = await fetchScorecard(id, wk);
        setData(d => ({ ...d, [`${wk}:${id}`]: result }));
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker));
  }, []);

  useEffect(() => { if (week) load(visible.map(v => v.id), week); }, [week, visible, load]);

  const retry = (id: string) => { queued.current.delete(`${week}:${id}`); setData(d => { const n = { ...d }; delete n[`${week}:${id}`]; return n; }); load([id], week); };
  const weekInfo = weeks.find(w => w.since === week);
  const openClub = clubs.find(c => c.id === open);
  const done = visible.filter(v => data[`${week}:${v.id}`]).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="mr-auto">
          <a href="/coach" className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-sm font-medium text-emerald-200 bg-emerald-600/20 border border-emerald-500/40 hover:bg-emerald-600/35 hover:border-emerald-400/60 hover:text-white transition-colors">
            <span aria-hidden="true">←</span> Back to coach board
          </a>
          <h1 className="text-xl font-semibold text-white mt-3">Weekly scorecard</h1>
          <p className="text-xs text-slate-400 mt-0.5">Friday to Thursday. Preview only: nothing is sent to owners yet.</p>
        </div>
        <label className="text-xs text-slate-400">Week
          <select value={week} onChange={e => { setWeek(e.target.value); setOpen(null); }}
            className="block mt-1 h-9 bg-slate-900 border border-slate-700 rounded-lg px-2 text-sm text-slate-100">
            {weeks.map((w, i) => <option key={w.since} value={w.since}>{w.label}{i === 0 ? ' (last week)' : ''}</option>)}
          </select>
        </label>
        {isAdmin && (
          <label className="text-xs text-slate-400">Coach
            <select value={coach} onChange={e => setCoach(e.target.value)}
              className="block mt-1 h-9 bg-slate-900 border border-slate-700 rounded-lg px-2 text-sm text-slate-100">
              <option value="">All coaches</option>
              {coachNames.map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        )}
        <label className="text-xs text-slate-400">Search
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Club name"
            className="block mt-1 h-9 w-56 bg-slate-900 border border-slate-700 rounded-lg px-3 text-sm text-slate-100 placeholder:text-slate-600" />
        </label>
      </div>

      <p className="text-xs text-slate-500" aria-live="polite">{weekInfo?.label} · {done < visible.length ? `Loading ${done} of ${visible.length} clubs…` : `${visible.length} ${visible.length === 1 ? 'club' : 'clubs'}`} · changes are vs the week before</p>

      <div className="coach-scroll overflow-x-auto border border-slate-800 rounded-xl bg-slate-950">
        <table className="w-full min-w-[1100px] text-sm">
          <thead className="text-[11px] uppercase tracking-wider text-slate-400 bg-slate-900">
            <tr>
              <th scope="col" className="px-3 py-2 text-left font-medium">Club</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Ad spend</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Leads</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Cost per lead</th>
              <th scope="col" className="px-3 py-2 text-right font-medium" title="Ad leads booked on the club's intro calendar(s), once per person per month">Intro calls (ads)</th>
              <th scope="col" className="px-3 py-2 text-right font-medium" title="All bookings on the intro calendar(s), ad leads or not">All bookings</th>
              <th scope="col" className="px-3 py-2 text-right font-medium" title="Won rows on the club's sales tracker: this week / since launch">Sales</th>
              <th scope="col" className="px-3 py-2 text-right font-medium" title="Month-to-date spend vs the budget due by the week's last day">Pacing</th>
              <th scope="col" className="px-3 py-2 text-left font-medium">Notes</th>
            </tr>
          </thead>
          <tbody className="text-xs">
            {visible.length === 0 && <tr><td colSpan={9} className="px-3 py-8 text-center text-slate-500">No clubs match.</td></tr>}
            {visible.map(club => {
              const d = data[`${week}:${club.id}`];
              const s = d && 'scorecard' in d ? d.scorecard : null;
              return (
                <tr key={club.id} onClick={() => setOpen(club.id)}
                  className={`border-t border-slate-800/70 cursor-pointer hover:bg-slate-900 ${open === club.id ? 'bg-slate-900' : ''}`}>
                  <td className="px-3 py-2 align-top">
                    <button type="button" onClick={e => { e.stopPropagation(); setOpen(club.id); }} className="text-left text-sm text-slate-100 hover:text-emerald-300 hover:underline">{club.name}</button>
                    <span className="block text-[11px] text-slate-500">{club.coachName || 'No coach'}{club.marketingType ? ` · ${club.marketingType}` : ''}</span>
                  </td>
                  {!d && <td colSpan={8} className="px-3 py-2 text-slate-500 align-top">Loading…</td>}
                  {d && 'error' in d && (
                    <td colSpan={8} className="px-3 py-2 align-top text-red-300">
                      {d.error} <button type="button" onClick={e => { e.stopPropagation(); retry(club.id); }} className="ml-2 underline text-slate-300">Retry</button>
                    </td>
                  )}
                  {s && <>
                    <Cell value={money(s.week.spend)} pct={s.change.spend} upIsGood={null} />
                    <Cell value={s.week.leads === null ? null : int(s.week.leads)} pct={s.change.leads} upIsGood={true} />
                    <Cell value={s.week.cpl === null ? null : money(s.week.cpl)} pct={s.change.cpl} upIsGood={false} />
                    <Cell value={s.week.bookingsPaid === null ? null : int(s.week.bookingsPaid)} pct={s.change.bookingsPaid} upIsGood={true} />
                    <Cell value={s.week.bookingsTotal === null ? null : int(s.week.bookingsTotal)} pct={s.change.bookingsTotal} upIsGood={true} />
                    <Cell value={s.sales ? `${int(s.sales.week)} / ${int(s.sales.total)}` : null} />
                    <Cell value={s.pacing?.pct === null || s.pacing?.pct === undefined ? null : `${Math.round(s.pacing.pct)}%`} />
                    <td className="px-3 py-2 align-top text-[11px]">
                      {s.incomplete && <span className="block text-amber-300">Ad data only through {s.dataThrough}</span>}
                      {s.warnings.map((w, i) => <span key={i} className="block text-amber-300">{w}</span>)}
                      {d && 'scorecard' in d && d.note && <span className="block text-emerald-300">Note added</span>}
                      {!s.incomplete && !s.warnings.length && <span className="text-slate-500">Ready</span>}
                    </td>
                  </>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {open && openClub && <ScorecardModal club={openClub} weeks={weeks} initialWeek={week} onClose={() => setOpen(null)}
        onNoteSaved={(id, wk) => setData(d => (d[`${wk}:${id}`] ? { ...d, [`${wk}:${id}`]: { ...d[`${wk}:${id}`] } } : d))} />}
    </div>
  );
}
