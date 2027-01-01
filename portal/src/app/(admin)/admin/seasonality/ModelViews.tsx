'use client';

// Seasonality phase 2 views: forecasts, 2026 accuracy and the season pattern.
// Staff only (Admin → Seasonality); never shown to clients.
import type { SeasonalityModel, ClubForecast } from '@/lib/seasonality/forecast';
import type { BacktestStats, Range, Season, Group } from '@/lib/seasonality/pattern';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const dayLabel = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
const money = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
const money2 = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (v: number | null, sign = false) => (v === null ? '—' : `${sign && v > 0 ? '+' : ''}${Math.round(v * 100)}%`);
const rangeText = (r: Range) => `${r.low}–${r.high}`;
const GROUPS: Group[] = ['Alloy PT', 'Anytime Fitness', 'Other'];

interface ClubInfo { id: string; name: string; group: Group }

function Note({ children }: { children: React.ReactNode }) {
  return <p className="text-xs text-slate-400 max-w-4xl">{children}</p>;
}

function basisText(f: ClubForecast): string {
  if (f.stale) return 'No leads in the last 2 months';
  if (!f.base) return 'Needs a month with leads';
  return `${monthLabel(f.base.month)}${f.base.complete ? '' : ' so far'} at ${money2(f.base.cpl)} a lead · month ${f.base.age + 1} with leads`;
}

export function ForecastAll({ model, clubs, onPick }: { model: SeasonalityModel; clubs: ClubInfo[]; onPick: (id: string) => void }) {
  const byId = new Map(model.forecasts.map(f => [f.clientId, f]));
  const next = model.forecasts.find(f => f.nextMonth)?.nextMonth?.month;
  const total = model.forecasts.reduce((s, f) => s + (f.nextMonth?.leads.mid || 0), 0);
  return (
    <div className="space-y-2">
      <Note>
        Leads expected {next ? `in ${monthLabel(next)}` : 'next month'} for each club: its planned spend (marketing sheet budget, or last month&rsquo;s spend when the sheet has none) ÷ the cost per lead we expect.
        Expected cost per lead = last month&rsquo;s × the usual rise for a club that age × a mild gym-industry season. The range covers 8 in 10 of the 2026 test months. Pick a club for its next 8 weeks.
      </Note>
      <div className="rounded-lg border border-slate-700 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-slate-400 text-xs">
            <tr className="text-right">
              <th className="min-w-[150px] text-left px-3 py-2">Club</th><th className="text-left px-3">Group</th><th className="px-3">Budget</th>
              <th className="px-3">Cost per lead now</th><th className="px-3">Expected cost per lead</th><th className="px-3">Expected leads</th><th className="text-left px-3">Based on</th>
            </tr>
          </thead>
          <tbody>
            {clubs.map(c => {
              const f = byId.get(c.id);
              const nm = f?.nextMonth;
              return (
                <tr key={c.id} className="border-t border-slate-800 text-right text-slate-200 hover:bg-slate-800/40 cursor-pointer" onClick={() => onPick(c.id)}>
                  <td className="text-left px-3 py-1.5 text-sky-300">{c.name}</td>
                  <td className="text-left px-3 text-slate-400 text-xs">{c.group}</td>
                  <td className="px-3">{f?.budget ? <>{money(f.budget)}{f.budgetFrom === 'last month' && <span className="text-slate-500 text-xs"> *</span>}</> : '—'}</td>
                  <td className="px-3">{f?.base ? money2(f.base.cpl) : '—'}</td>
                  <td className="px-3">{nm ? money2(nm.cpl) : '—'}</td>
                  <td className="px-3 font-medium">{nm ? rangeText(nm.leads) : '—'}</td>
                  <td className="text-left px-3 text-xs text-slate-400">{f ? basisText(f) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Note>* No budget on the marketing sheet: last month&rsquo;s spend is used. About {total.toLocaleString('en-US')} leads in all at the middle of each range.</Note>
    </div>
  );
}

export function ForecastClub({ f }: { f: ClubForecast | undefined }) {
  if (!f) return <Note>No forecast for this club.</Note>;
  if (!f.base || !f.nextMonth) {
    return <Note>{f.stale ? 'No forecast: this club has had no dashboard leads in the last 2 months.' : !f.base ? 'Not enough history yet: the forecast needs a finished month with dashboard leads (or 14 days of this month).' : 'No budget on the marketing sheet and no spend last month, so there is nothing to forecast from.'}</Note>;
  }
  const months = [f.thisMonth, f.nextMonth].filter((m): m is NonNullable<typeof m> => !!m);
  return (
    <div className="space-y-3">
      <Note>
        Stands on {basisText(f)}. Budget {money(f.budget!)} a month ({f.budgetFrom === 'sheet' ? 'marketing sheet' : 'last month’s spend; no budget on the sheet'}).
        Ranges cover 8 in 10 of the 2026 test months; weeks are wider because a week has fewer leads.
      </Note>
      <div className="flex flex-wrap gap-3">
        {months.map(m => (
          <div key={m.month} className="rounded-lg border border-slate-700 bg-slate-800/50 px-4 py-3 min-w-[220px]">
            <div className="text-xs text-slate-400">{monthLabel(m.month)}{m.month === f.thisMonth?.month ? ' (whole month)' : ''}</div>
            <div className="text-2xl font-semibold text-white mt-0.5">{rangeText(m.leads)} <span className="text-sm font-normal text-slate-400">leads</span></div>
            <div className="text-xs text-slate-400 mt-0.5">about {money2(m.cpl)} a lead · {m.ahead} month{m.ahead === 1 ? '' : 's'} ahead</div>
          </div>
        ))}
      </div>
      <div className="rounded-lg border border-slate-700 overflow-x-auto max-w-3xl">
        <table className="w-full text-sm">
          <thead className="text-slate-400 text-xs">
            <tr className="text-right"><th className="text-left px-3 py-2">Week</th><th className="px-3">Spend</th><th className="px-3">Cost per lead</th><th className="px-3">Expected leads</th></tr>
          </thead>
          <tbody>
            {f.weeks.map(w => (
              <tr key={w.since} className="border-t border-slate-800 text-right text-slate-200">
                <td className="text-left px-3 py-1.5">{dayLabel(w.since)} – {dayLabel(w.until)}</td>
                <td className="px-3">{money(w.spend)}</td>
                <td className="px-3">{money2(w.cpl)}</td>
                <td className="px-3 font-medium">{rangeText(w.leads)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StatCells({ s }: { s: BacktestStats }) {
  return (
    <>
      <td className="px-3">{s.n}</td>
      <td className="px-3">{pct(s.medianMiss)}</td>
      <td className="px-3">{pct(s.p80Miss)}</td>
      <td className="px-3">{pct(s.within25)}</td>
      <td className="px-3">{pct(s.bias, true)}</td>
    </>
  );
}
const STAT_HEAD = ['Months tested', 'Typical miss', '8 in 10 within', 'Within 25%', 'Leans'];

export function Accuracy({ model }: { model: SeasonalityModel }) {
  const bt = model.backtest;
  return (
    <div className="space-y-3">
      <Note>
        Each finished 2026 month of each club, forecast only from what we knew before that month, using the spend it actually had, then compared with the leads it really got.
        &ldquo;Leans&rdquo; is the typical direction: + means forecasts were too high.
      </Note>
      <div className="rounded-lg border border-slate-700 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-slate-400 text-xs"><tr className="text-right"><th className="text-left px-3 py-2">Method</th>{STAT_HEAD.map(h => <th key={h} className="px-3">{h}</th>)}</tr></thead>
          <tbody>
            {bt.methods.map(m => (
              <tr key={m.key} className={`border-t border-slate-800 text-right ${m.used ? 'text-white font-medium' : 'text-slate-300'}`}>
                <td className="text-left px-3 py-1.5">{m.label}{m.used && <span className="ml-2 text-xs text-emerald-300">used</span>}</td>
                <StatCells s={m.stats} />
              </tr>
            ))}
            <tr className="border-t border-slate-800 text-right text-slate-300">
              <td className="text-left px-3 py-1.5">Same model, 2 months ahead</td>
              <StatCells s={bt.twoAhead} />
            </tr>
            {GROUPS.map(g => (
              <tr key={g} className="border-t border-slate-800 text-right text-slate-400">
                <td className="text-left px-3 py-1.5 pl-6">{g} (model)</td>
                <StatCells s={bt.byGroup[g]} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Note>
        Usual rise in cost per lead from one month to the next, by how long a club has had leads:{' '}
        {model.ageRise.slice(1).map((r, i) => `${i === 3 ? '5th month on' : `${['2nd', '3rd', '4th'][i]} month`} ${pct(r, true)}`).join(' · ')}.
        This club-age rise, not the time of year, is what moved cost per lead most in 2026.
      </Note>
    </div>
  );
}

function SeasonRow({ label, s, note }: { label: string; s: { index: number[]; dataShare?: number[] }; note?: string }) {
  return (
    <tr className="border-t border-slate-800 text-right text-slate-200">
      <td className="text-left px-3 py-1.5 whitespace-nowrap">{label}{note && <div className="text-[11px] text-slate-500">{note}</div>}</td>
      {s.index.map((v, i) => {
        const d = v - 1;
        return (
          <td key={i} className={`px-2 ${d > 0.05 ? 'text-amber-300' : d < -0.05 ? 'text-emerald-300' : ''}`} title={s.dataShare ? `${Math.round(s.dataShare[i] * 100)}% from our data` : 'assumption'}>
            {pct(d, true)}
            {s.dataShare && <div className="text-[10px] text-slate-500">{Math.round(s.dataShare[i] * 100)}%</div>}
          </td>
        );
      })}
    </tr>
  );
}

export function SeasonPattern({ model }: { model: SeasonalityModel }) {
  const p = model.pattern;
  const groupSeasons: [string, Season][] = [['All clubs', p.all], ...GROUPS.map(g => [g, p.groups[g]] as [string, Season])];
  return (
    <div className="space-y-3">
      <Note>
        How much a lead costs in each month compared with a club&rsquo;s usual cost (+ = dearer, green = cheaper). The forecast uses a mild gym-industry assumption: our own estimate of the usual pattern (New Year cheap, summer and December dearer) at half strength, since it isn&rsquo;t sourced and our data can&rsquo;t prove it yet.
        The rows from our data are shown for information only: in the 2026 test they made forecasts worse, because with about one year of history the club-age rise and 2026&rsquo;s trend get mistaken for season.
        The small number under each month is how much of it comes from our data rather than the fallback.
      </Note>
      <div className="rounded-lg border border-slate-700 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-slate-400 text-xs"><tr className="text-right"><th className="text-left px-3 py-2">Pattern</th>{MONTHS.map(m => <th key={m} className="px-2">{m}</th>)}</tr></thead>
          <tbody>
            <SeasonRow label="Mild gym-industry assumption" note="used in forecasts" s={{ index: p.prior }} />
            {groupSeasons.map(([l, s]) => <SeasonRow key={l} label={`Our data: ${l}`} note="not used yet" s={s} />)}
          </tbody>
        </table>
      </div>
    </div>
  );
}
