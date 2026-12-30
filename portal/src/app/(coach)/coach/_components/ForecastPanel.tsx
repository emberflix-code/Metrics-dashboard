'use client';

// Coach board: one club's lead forecast (next month, next 8 weeks) and, in plain
// words, how it's worked out. Behind the 'forecast' feature; staff only.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ClubForecast } from '@/lib/seasonality/forecast';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (m: string) => MONTHS[Number(m.slice(5, 7)) - 1];
const monthLabel = (m: string) => `${monthName(m)} ${m.slice(0, 4)}`;
const dayLabel = (d: string) => `${monthName(d).slice(0, 3)} ${Number(d.slice(8, 10))}`;
const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const money0 = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
const pct = (v: number) => `${Math.round(Math.abs(v) * 100)}%`;

function change(v: number, up: string, down: string): string {
  if (Math.abs(v) < 0.015) return 'stay about the same';
  return v > 0 ? `${up} about ${pct(v)}` : `${down} about ${pct(v)}`;
}

export default function ForecastPanel({ club, onClose }: { club: { id: string; name: string }; onClose: () => void }) {
  const [f, setF] = useState<ClubForecast | null>(null);
  const [error, setError] = useState('');
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let on = true;
    fetch(`/api/coach/forecast?client=${encodeURIComponent(club.id)}`, { cache: 'no-store' })
      .then(r => r.json().then(j => ({ ok: r.ok, j })))
      .then(({ ok, j }) => { if (!on) return; if (!ok) throw new Error(j.error || 'The forecast didn’t load'); setF(j.forecast); })
      .catch(e => { if (on) setError(e instanceof Error ? e.message : 'The forecast didn’t load'); });
    return () => { on = false; };
  }, [club.id]);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (typeof document === 'undefined') return null;
  const w = f?.why;
  return createPortal(
    <div className="fixed inset-0 z-[250] bg-black/60 flex items-center justify-center p-4" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="fc-h" className="bg-slate-950 border border-slate-800 rounded-xl shadow-2xl w-full max-w-[620px] max-h-[90vh] flex flex-col">
        <div className="flex items-start gap-3 px-5 pt-4 pb-3 border-b border-slate-800">
          <div className="min-w-0 mr-auto">
            <h2 id="fc-h" className="text-base font-semibold text-white truncate">{club.name}: what to expect</h2>
            <p className="text-xs text-slate-500">Lead forecast · staff only, not shown to the club</p>
          </div>
          <button ref={closeRef} type="button" onClick={onClose} className="text-slate-400 hover:text-white text-2xl leading-none" aria-label="Close">×</button>
        </div>
        <div className="overflow-y-auto px-5 py-4 space-y-4 text-sm text-slate-200">
          {error && <p className="text-rose-300">{error}</p>}
          {!f && !error && <p className="text-slate-400">Loading…</p>}
          {f && !w && (
            <p className="text-slate-400">
              {f.stale ? 'No forecast: this club has had no leads in the last 2 months.'
                : !f.base ? 'No forecast yet: it needs a finished month with leads (or 14 days of this month).'
                  : 'No forecast: there is no monthly budget on the marketing sheet and no spend last month.'}
            </p>
          )}
          {f && w && f.nextMonth && (
            <>
              <div className="flex flex-wrap gap-3">
                {[f.thisMonth, f.nextMonth].filter((m): m is NonNullable<typeof m> => !!m).map(m => (
                  <div key={m.month} className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-3 min-w-[200px]">
                    <div className="text-xs text-slate-400">{monthLabel(m.month)}{m.month === f.thisMonth?.month ? ' (whole month)' : ''}</div>
                    <div className="text-2xl font-semibold text-white mt-0.5">{m.leads.low}–{m.leads.high} <span className="text-sm font-normal text-slate-400">leads</span></div>
                    <div className="text-xs text-slate-400 mt-0.5">about {money(m.cpl)} a lead · budget {money0(m.budget)}</div>
                  </div>
                ))}
              </div>

              <div className="rounded-lg border border-slate-800 overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="text-xs text-slate-400 bg-slate-900/60">
                    <tr className="text-right"><th className="text-left px-3 py-2 font-medium">Week</th><th className="px-3 font-medium">Spend</th><th className="px-3 font-medium">Leads</th></tr>
                  </thead>
                  <tbody>
                    {f.weeks.map(x => (
                      <tr key={x.since} className="border-t border-slate-800 text-right">
                        <td className="text-left px-3 py-1.5">{dayLabel(x.since)} – {dayLabel(x.until)}</td>
                        <td className="px-3 text-slate-300">{money0(x.spend)}</td>
                        <td className="px-3 font-medium">{x.leads.low}–{x.leads.high}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-900/40 px-4 py-3">
                <h3 className="text-sm font-semibold text-white mb-2">How this forecast is worked out</h3>
                <ol className="list-decimal pl-5 space-y-1.5 text-[13px] text-slate-300">
                  <li>
                    It starts from this club&rsquo;s cost per lead in {monthLabel(w.baseMonth)}{w.baseComplete ? '' : ' so far'}: <b className="text-white">{money(w.baseCpl)}</b> a lead
                    {' '}(its {ordinal(w.baseAge)} month with leads).
                  </li>
                  {w.ageSteps.map(s => (
                    <li key={s.month}>
                      {monthName(s.month)} is its {ordinal(s.age)} month with leads. At that stage, our clubs&rsquo; cost per lead usually{' '}
                      <b className="text-white">{change(s.rise, 'rises', 'drops')}</b>{s.age <= 3 ? ', as the first, easiest people to reach have already been reached' : ''}.
                    </li>
                  ))}
                  <li>
                    Season: for gyms, a lead in {monthName(w.targetMonth)} usually costs <b className="text-white">{Math.abs(w.season - 1) < 0.015 ? 'about the same as' : `about ${pct(w.season - 1)} ${w.season > 1 ? 'more' : 'less'} than`}</b> in {monthName(w.baseMonth)}.
                    We use a mild version of the usual pattern (busy New Year, dearer summer and December), because our own history is too short to prove it yet.
                  </li>
                  <li>
                    So we expect about <b className="text-white">{money(w.targetCpl)}</b> a lead in {monthName(w.targetMonth)}.
                    Budget {money0(w.budget)} ÷ {money(w.targetCpl)} ≈ <b className="text-white">{f.nextMonth.leads.mid} leads</b>.
                    {w.budgetFrom === 'sheet' ? ' The budget is the marketing sheet’s monthly ad spend.' : ' There is no budget on the marketing sheet, so last month’s spend is used.'}
                  </li>
                  <li>
                    The range: when we tested this on every club&rsquo;s 2026 months (forecasting each month only from the months before it),
                    8 in 10 landed within <b className="text-white">±{pct(w.rangeError)}</b>{w.typicalMiss !== null ? `; the typical miss was ${pct(w.typicalMiss)}` : ''}.
                    Weeks have wider ranges because a week has fewer leads.
                  </li>
                  <li>It assumes the budget is spent as planned and nothing big changes, such as a new offer, paused ads or new creatives.</li>
                </ol>
              </div>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
