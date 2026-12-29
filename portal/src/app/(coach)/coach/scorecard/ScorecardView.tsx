'use client';

// Weekly scorecard review for coaches (preview only, nothing is sent to
// owners). One row per club for its own week (each club's start day: Friday
// unless the club or its coach chose another), picked as "last finished week",
// "1 week earlier"…; loaded a few at a time from
// /api/coach/clients/[id]/scorecard. Click a row to see the owner email.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { currentWeekSoFar, recentWeeks, weekPatternLabel, type ScorecardWeek, type Weekday } from '@/lib/scorecard/weeks';
import ScorecardModal, { fetchScorecard, type ScorecardResult } from '../_components/ScorecardModal';

export interface ScorecardClub { id: string; name: string; coachName: string; marketingType: string; sortOrder: number; weekStart: Weekday }

type Loaded = ScorecardResult;
const CONCURRENCY = 8;
const WEEKS_BACK = 8;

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

export default function ScorecardView({ clubs: initialClubs, isAdmin, coachNames, focus = null }: {
  clubs: ScorecardClub[]; isAdmin: boolean; coachNames: string[];
  focus?: { id: string; name: string } | null;
}) {
  // -1 = this week so far (through yesterday, ET), 0 = each club's last finished week, 1 = the week before, …
  const [offset, setOffset] = useState(0);
  const [clubs, setClubs] = useState(initialClubs);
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

  // Each club's week for the picked offset.
  // Null for "this week so far" on a club's first day of the week (nothing finished yet).
  const weekOf = useCallback((c: ScorecardClub): ScorecardWeek | null =>
    (offset < 0 ? currentWeekSoFar(c.weekStart) : recentWeeks(offset + 1, c.weekStart)[offset]), [offset]);
  /** The period as the modal and fetchScorecard spell it ("~" = this week so far). */
  const periodOf = useCallback((c: ScorecardClub) => { const w = weekOf(c); return w ? `${offset < 0 ? '~' : ''}${w.since}` : ''; }, [weekOf, offset]);
  const keyOf = useCallback((c: ScorecardClub) => `${periodOf(c)}:${c.id}`, [periodOf]);

  const load = useCallback(async (all: ScorecardClub[]) => {
    const items = all.filter(c => periodOf(c));
    const todo = items.filter(c => !queued.current.has(keyOf(c)));
    todo.forEach(c => queued.current.add(keyOf(c)));
    let next = 0;
    const worker = async () => {
      while (next < todo.length) {
        const c = todo[next++];
        const key = keyOf(c);
        const result = await fetchScorecard(c.id, periodOf(c));
        setData(d => ({ ...d, [key]: result }));
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker));
  }, [keyOf, periodOf]);

  useEffect(() => { load(visible); }, [visible, load]);

  const retry = (c: ScorecardClub) => { const k = keyOf(c); queued.current.delete(k); setData(d => { const n = { ...d }; delete n[k]; return n; }); load([c]); };
  const openClub = clubs.find(c => c.id === open);
  const done = visible.filter(v => data[keyOf(v)] || !periodOf(v)).length;
  // One start day for every club shown: label the weeks with dates; otherwise relatively.
  const starts = Array.from(new Set(visible.map(v => v.weekStart)));
  const shared = starts.length === 1 ? starts[0] : null;
  const soFarShared = shared !== null ? currentWeekSoFar(shared) : null;
  const options = [
    { value: -1, label: shared !== null ? (soFarShared ? `This week so far (${soFarShared.label})` : 'This week so far (starts today: nothing yet)') : 'This week so far (each club’s own, through yesterday)' },
    ...Array.from({ length: WEEKS_BACK }, (_, i) => ({
      value: i,
      label: shared !== null ? `${recentWeeks(i + 1, shared)[i].label}${i === 0 ? ' (last week)' : ''}` : i === 0 ? 'Last finished week (each club’s own)' : `${i} ${i === 1 ? 'week' : 'weeks'} before that`,
    })),
  ];
  const firstWeek = visible[0] ? weekOf(visible[0]) : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="mr-auto">
          <a href="/coach" className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-sm font-medium text-emerald-200 bg-emerald-600/20 border border-emerald-500/40 hover:bg-emerald-600/35 hover:border-emerald-400/60 hover:text-white transition-colors">
            <span aria-hidden="true">←</span> Back to coach board
          </a>
          <h1 className="text-xl font-semibold text-white mt-3">Weekly scorecard</h1>
          <p className="text-xs text-slate-400 mt-0.5">{shared !== null ? `${weekPatternLabel(shared)} weeks.` : 'Each club’s own week (set in its scorecard → Week & send settings).'} Preview only: nothing is sent to owners yet.</p>
        </div>
        <label className="text-xs text-slate-400">Week
          <select value={offset} onChange={e => { setOffset(Number(e.target.value)); setOpen(null); }}
            className="block mt-1 h-9 bg-slate-900 border border-slate-700 rounded-lg px-2 text-sm text-slate-100">
            {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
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

      <p className="text-xs text-slate-500" aria-live="polite">{shared !== null && firstWeek ? `${firstWeek.label} · ` : ''}{done < visible.length ? `Loading ${done} of ${visible.length} clubs…` : `${visible.length} ${visible.length === 1 ? 'club' : 'clubs'}`} · changes are vs {offset < 0 ? 'the same days last week' : 'the week before'}</p>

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
              const d = data[keyOf(club)];
              const s = d && 'scorecard' in d ? d.scorecard : null;
              return (
                <tr key={club.id} onClick={() => setOpen(club.id)}
                  className={`border-t border-slate-800/70 cursor-pointer hover:bg-slate-900 ${open === club.id ? 'bg-slate-900' : ''}`}>
                  <td className="px-3 py-2 align-top">
                    <button type="button" onClick={e => { e.stopPropagation(); setOpen(club.id); }} className="text-left text-sm text-slate-100 hover:text-emerald-300 hover:underline">{club.name}</button>
                    <span className="block text-[11px] text-slate-500">{club.coachName || 'No coach'}{club.marketingType ? ` · ${club.marketingType}` : ''}</span>
                    {shared === null && <span className="block text-[11px] text-slate-500">{weekOf(club)?.label ?? 'Week starts today'}</span>}
                  </td>
                  {!periodOf(club) && <td colSpan={8} className="px-3 py-2 text-slate-500 align-top">This club’s week starts today, so nothing has finished yet.</td>}
                  {periodOf(club) && !d && <td colSpan={8} className="px-3 py-2 text-slate-500 align-top">Loading…</td>}
                  {d && 'error' in d && (
                    <td colSpan={8} className="px-3 py-2 align-top text-red-300">
                      {d.error} <button type="button" onClick={e => { e.stopPropagation(); retry(club); }} className="ml-2 underline text-slate-300">Retry</button>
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

      {open && openClub && <ScorecardModal club={openClub} weekStart={openClub.weekStart} initialWeek={periodOf(openClub) || undefined} onClose={() => setOpen(null)}
        onNoteSaved={(id, wk) => setData(d => (d[`${wk}:${id}`] ? { ...d, [`${wk}:${id}`]: { ...d[`${wk}:${id}`] } } : d))}
        onWeekStartChanged={(id, ws) => setClubs(cs => cs.map(c => (c.id === id ? { ...c, weekStart: ws } : c)))} />}
    </div>
  );
}
