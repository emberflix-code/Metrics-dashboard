'use client';

// Weekly scorecard preview as a centred modal: the owner email for one club
// and one week, exactly as it would look (nothing is sent). The week follows
// the club's setting (Friday → Thursday unless the club or its coach chose
// another start day, in "Week & send settings"); "Custom dates" picks 1–31 days.
// Opened from the Scorecard button beside a club on the coach board and from
// a row on /coach/scorecard. Results are cached per week + club for the
// page's lifetime, so reopening or switching back to a week is instant.
// With notes on, the coach writes a note, picks which suggested lines go in
// and adds a "What we're doing" line; all three autosave together.
// Superadmins can email themselves a test of the week (owners never get it).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Scorecard } from '@/lib/scorecard/compute';
import { FRIDAY, MAX_CUSTOM_DAYS, WEEKDAY_NAMES, currentWeekSoFar, recentWeeks, weekPatternLabel, type Weekday } from '@/lib/scorecard/weeks';
import { boardToday, formatRangeLabel } from '@/lib/coach/dateRange';
import { DEFAULT_SCHEDULE, timeLabel, type ClubSchedule, type ScheduleOverride } from '@/lib/scorecard/scheduleShared';
import { scorecardEmailHtml, suggestedLines } from '@/lib/scorecard/email';

export interface ScorecardNote { note: string; skipped: string[]; doing: string; updatedBy: string; updatedAt: string }
export type ScorecardOk = { scorecard: Scorecard; note: ScorecardNote | null; canNote: boolean; canTestSend?: boolean; logoUrl: string; dashboardUrl: string; subject: string; html: string };
export type ScorecardResult = ScorecardOk | { error: string };

const NOTE_MAX = 1000;
const DOING_MAX = 300;
type SendState = { kind: 'idle' } | { kind: 'sending' } | { kind: 'sent'; to: string } | { kind: 'error'; message: string };
type SaveState = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved' } | { kind: 'error'; message: string };
interface Draft { note: string; skipped: string[]; doing: string }
const EMPTY: Draft = { note: '', skipped: [], doing: '' };
const sameDraft = (a: Draft, b: Draft) =>
  a.note.trim() === b.note.trim() && a.doing.trim() === b.doing.trim() && [...a.skipped].sort().join() === [...b.skipped].sort().join();
const fromNote = (n: ScorecardNote | null | undefined): Draft => (n ? { note: n.note, skipped: n.skipped || [], doing: n.doing || '' } : EMPTY);

const cache = new Map<string, Promise<ScorecardResult>>();

// A period is a week's first day ("2026-12-11", 7 days), custom dates
// ("2026-12-01..2026-12-14") or this week so far ("~2026-12-25": its first day → yesterday, ET).
const CUSTOM_SEP = '..';
const SO_FAR = '~';
const periodBody = (period: string) => {
  if (period.startsWith(SO_FAR)) return { thisWeek: period.slice(1) };
  const [since, until] = period.split(CUSTOM_SEP);
  return until ? { since, until } : { week: since };
};
const customLabel = (period: string) => { const [a, b] = period.split(CUSTOM_SEP); return formatRangeLabel(a, b); };

/** Fetch (once per page) the scorecard for a club and period. */
export function fetchScorecard(clientId: string, week: string, fresh = false): Promise<ScorecardResult> {
  const key = `${week}:${clientId}`;
  if (fresh) cache.delete(key);
  let p = cache.get(key);
  if (!p) {
    p = fetch(`/api/coach/clients/${encodeURIComponent(clientId)}/scorecard`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(periodBody(week)),
    })
      .then(async res => {
        const j = await res.json().catch(() => ({}));
        return (res.ok ? j : { error: j.error || `Failed (${res.status})` }) as ScorecardResult;
      })
      .catch(() => ({ error: 'Network error' }) as ScorecardResult);
    // Don't keep failures, so the next open retries.
    p.then(r => { if ('error' in r) cache.delete(key); });
    cache.set(key, p);
  }
  return p;
}

const money = (n: number) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function putNote(clientId: string, week: string, d: Draft): Promise<ScorecardNote | null> {
  const res = await fetch(`/api/coach/clients/${encodeURIComponent(clientId)}/scorecard/note`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...periodBody(week), note: d.note, skipped: d.skipped, doing: d.doing }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `Could not save (${res.status})`);
  return j.note ?? null;
}

const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export default function ScorecardModal({ club, weekStart: weekStartProp = FRIDAY, initialWeek, onClose, onNoteSaved, onWeekStartChanged }: {
  club: { id: string; name: string };
  /** First day of the club's scorecard week (its setting, else its coach's default, else Friday). */
  weekStart?: Weekday;
  initialWeek?: string;
  onClose: () => void;
  /** After a save: whether this club now has a written note for that period, and whether it's the club's last finished week. */
  onNoteSaved?: (clientId: string, week: string, hasNote: boolean, latest: boolean) => void;
  /** The club's week start day changed in the settings. */
  onWeekStartChanged?: (clientId: string, weekStart: Weekday) => void;
}) {
  const [weekStart, setWeekStart] = useState<Weekday>(weekStartProp);
  const weeks = useMemo(() => recentWeeks(8, weekStart), [weekStart]);
  // Null on the week's first day: nothing has finished yet.
  const soFar = useMemo(() => currentWeekSoFar(weekStart), [weekStart]);
  const [week, setWeek] = useState(() => {
    const ws = recentWeeks(8, weekStartProp);
    const sf = currentWeekSoFar(weekStartProp);
    const ok = initialWeek && (initialWeek.includes(CUSTOM_SEP) || ws.some(w => w.since === initialWeek) || (sf && initialWeek === `${SO_FAR}${sf.since}`));
    // Opens on "This week so far" (user 12-30); on the week's first day there's none yet, so the last full week.
    if (ok) return initialWeek;
    return sf ? `${SO_FAR}${sf.since}` : ws[0]?.since || '';
  });
  const [customOpen, setCustomOpen] = useState(false);
  const [custom, setCustom] = useState({ since: '', until: '', error: '' });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [result, setResult] = useState<ScorecardResult | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [preview, setPreview] = useState<Draft>(EMPTY);
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  const [send, setSend] = useState<SendState>({ kind: 'idle' });
  // Where a test goes: blank = the superadmin's own inbox. Remembered in this browser.
  const [testTo, setTestTo] = useState('');
  useEffect(() => { try { setTestTo(localStorage.getItem('scorecardTestTo') || ''); } catch { /* private mode */ } }, []);
  // What the server holds for the loaded week, and the pending autosave.
  const stored = useRef<{ week: string; draft: Draft } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ week, draft });
  latest.current = { week, draft };
  const onSavedRef = useRef(onNoteSaved);
  onSavedRef.current = onNoteSaved;
  const weekStartRef = useRef(weekStart);
  weekStartRef.current = weekStart;

  /** Save the draft for its week if it differs from what is stored. */
  const flush = useCallback(async () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const st = stored.current;
    const { week: wk, draft: d } = latest.current;
    if (!st || st.week !== wk || sameDraft(d, st.draft)) return;
    if (d.note.trim().length > NOTE_MAX) { setSave({ kind: 'error', message: `Keep the note under ${NOTE_MAX} characters` }); return; }
    if (d.doing.trim().length > DOING_MAX) { setSave({ kind: 'error', message: `Keep “What we’re doing” under ${DOING_MAX} characters` }); return; }
    setSave({ kind: 'saving' });
    try {
      const saved = await putNote(club.id, wk, d);
      st.draft = fromNote(saved);
      // Keep the cached scorecard in step so reopening shows what was saved.
      const cached = await fetchScorecard(club.id, wk);
      if ('scorecard' in cached) {
        cached.note = saved;
        cached.html = scorecardEmailHtml(cached.scorecard, { logoUrl: cached.logoUrl, dashboardUrl: cached.dashboardUrl, note: saved?.note, skipped: saved?.skipped, doing: saved?.doing });
        if (latest.current.week === wk) setResult({ ...cached });
      }
      onSavedRef.current?.(club.id, wk, !!saved?.note, wk === recentWeeks(1, weekStartRef.current)[0]?.since);
      if (latest.current.week === wk) setSave({ kind: 'saved' });
    } catch (e) {
      setSave({ kind: 'error', message: e instanceof Error ? e.message : 'Could not save' });
    }
  }, [club.id]);

  const close = useCallback(() => { void flush(); onClose(); }, [flush, onClose]);
  const onCloseRef = useRef(close);
  onCloseRef.current = close;

  const load = useCallback((fresh = false) => {
    let live = true;
    setResult(null);
    stored.current = null;
    setSave({ kind: 'idle' });
    setSend({ kind: 'idle' });
    fetchScorecard(club.id, week, fresh).then(r => {
      if (!live) return;
      setResult(r);
      const d = 'scorecard' in r ? fromNote(r.note) : EMPTY;
      if ('scorecard' in r) stored.current = { week, draft: d };
      setDraft(d);
      setPreview(d);
    });
    return () => { live = false; };
  }, [club.id, week]);

  // Live preview (debounced so the iframe doesn't reload on every key) and autosave.
  useEffect(() => {
    const t = setTimeout(() => setPreview(draft), 300);
    return () => clearTimeout(t);
  }, [draft]);
  const edit = (patch: Partial<Draft>, delay = 1200) => {
    setDraft(d => ({ ...d, ...patch }));
    latest.current = { ...latest.current, draft: { ...latest.current.draft, ...patch } };
    setSave(s => (s.kind === 'saved' || s.kind === 'error' ? { kind: 'idle' } : s));
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush(); }, delay);
  };
  const toggleLine = (key: string, include: boolean) => {
    const skipped = latest.current.draft.skipped.filter(k => k !== key);
    edit({ skipped: include ? skipped : [...skipped, key] }, 300);
  };
  const changeWeek = (wk: string) => { void flush(); setWeek(wk); };
  const pickPeriod = (value: string) => {
    if (value === '__custom') { setCustomOpen(true); setCustom(c => ({ ...c, error: '' })); return; }
    setCustomOpen(false);
    changeWeek(value);
  };
  const applyCustom = () => {
    const { since, until } = custom;
    if (!since || !until) return setCustom(c => ({ ...c, error: 'Pick both dates' }));
    if (until < since) return setCustom(c => ({ ...c, error: 'The end date is before the start date' }));
    const days = Math.round((Date.parse(until) - Date.parse(since)) / 86_400_000) + 1;
    if (days > MAX_CUSTOM_DAYS) return setCustom(c => ({ ...c, error: `Pick up to ${MAX_CUSTOM_DAYS} days` }));
    if (until >= boardToday()) return setCustom(c => ({ ...c, error: 'Pick dates that have ended (up to yesterday)' }));
    setCustomOpen(false);
    changeWeek(`${since}${CUSTOM_SEP}${until}`);
  };
  /** The club's week start changed: show its weeks and open the newest. */
  const weekStartSaved = (ws: Weekday) => {
    if (ws === weekStartRef.current) return;
    setWeekStart(ws);
    onWeekStartChanged?.(club.id, ws);
    if (!week.includes(CUSTOM_SEP)) {
      const sf = currentWeekSoFar(ws);
      changeWeek(week.startsWith(SO_FAR) && sf ? `${SO_FAR}${sf.since}` : recentWeeks(1, ws)[0].since);
    }
  };

  /** Save any pending edits, then email this week's scorecard to the superadmin only. */
  const sendTest = async () => {
    setSend({ kind: 'sending' });
    try {
      await flush();
      const res = await fetch(`/api/coach/clients/${encodeURIComponent(club.id)}/scorecard/test-send`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...periodBody(week), ...(testTo.trim() ? { to: testTo.trim() } : {}) }),
      });
      try { localStorage.setItem('scorecardTestTo', testTo.trim()); } catch { /* private mode */ }
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `Could not send (${res.status})`);
      setSend({ kind: 'sent', to: j.to });
    } catch (e) {
      setSend({ kind: 'error', message: e instanceof Error ? e.message : 'Could not send' });
    }
  };

  useEffect(() => load(), [load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCloseRef.current(); };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const prevFocus = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      prevFocus?.focus?.();
    };
  }, []);

  const isCustom = week.includes(CUSTOM_SEP);
  const isSoFar = week.startsWith(SO_FAR);
  const weekInfo = isCustom ? { since: week, label: customLabel(week) } : isSoFar && soFar ? soFar : weeks.find(w => w.since === week);
  const s = result && 'scorecard' in result ? result : null;
  const lines = useMemo(() => (s ? suggestedLines(s.scorecard) : []), [s]);
  const html = useMemo(() => (s
    ? scorecardEmailHtml(s.scorecard, { logoUrl: s.logoUrl, dashboardUrl: s.dashboardUrl, note: preview.note, skipped: preview.skipped, doing: preview.doing })
    : ''), [s, preview]);
  const over = draft.note.trim().length > NOTE_MAX;
  const doingOver = draft.doing.trim().length > DOING_MAX;

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="fixed inset-0 z-[250] bg-black/60 flex items-center justify-center p-4" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="sc-modal-h"
        className="bg-slate-950 border border-slate-800 rounded-xl shadow-2xl w-full max-w-[760px] max-h-[92vh] flex flex-col">
        <div className="flex flex-wrap items-start gap-3 px-5 pt-4 pb-3 border-b border-slate-800">
          <div className="min-w-0 mr-auto">
            <h2 id="sc-modal-h" className="text-base font-semibold text-white truncate">{club.name} — weekly scorecard</h2>
            <p className="text-xs text-slate-500">Owner email preview · not sent · weeks run {weekPatternLabel(weekStart)}</p>
          </div>
          <label className="flex min-w-0 max-w-full items-center gap-2 text-xs text-slate-400">
            <span>{isCustom ? 'Dates' : 'Week'}</span>
            <select value={customOpen ? '__custom' : week} onChange={e => pickPeriod(e.target.value)}
              className="h-8 min-w-0 bg-slate-900 border border-slate-700 rounded-lg px-2 text-xs text-slate-100">
              {soFar && <option value={`${SO_FAR}${soFar.since}`}>This week so far ({soFar.label})</option>}
              {weeks.map((w, i) => <option key={w.since} value={w.since}>{w.label}{i === 0 ? ' (last week)' : ''}</option>)}
              {isCustom && <option value={week}>{customLabel(week)}</option>}
              <option value="__custom">Custom dates…</option>
            </select>
          </label>
          <button type="button" onClick={() => setSettingsOpen(o => !o)} aria-expanded={settingsOpen}
            className={`h-8 px-2.5 rounded-lg border text-xs ${settingsOpen ? 'border-emerald-500/60 text-emerald-200 bg-emerald-500/10' : 'border-slate-700 text-slate-300 hover:text-white hover:border-slate-500'}`}>
            Week &amp; send settings
          </button>
          <button ref={closeRef} type="button" onClick={close} className="text-slate-400 hover:text-white text-2xl leading-none" aria-label="Close">×</button>
        </div>

        {customOpen && (
          <div className="flex flex-wrap items-end gap-2 px-5 py-3 border-b border-slate-800 bg-slate-900/60 text-xs text-slate-400">
            <label>From<input type="date" value={custom.since} max={boardToday()} onChange={e => setCustom(c => ({ ...c, since: e.target.value, error: '' }))}
              className="block mt-1 h-8 bg-slate-950 border border-slate-700 rounded-md px-2 text-slate-100 [color-scheme:dark]" /></label>
            <label>To<input type="date" value={custom.until} max={boardToday()} onChange={e => setCustom(c => ({ ...c, until: e.target.value, error: '' }))}
              className="block mt-1 h-8 bg-slate-950 border border-slate-700 rounded-md px-2 text-slate-100 [color-scheme:dark]" /></label>
            <button type="button" onClick={applyCustom} className="h-8 px-3 rounded-md bg-emerald-600/80 hover:bg-emerald-600 text-white">Show</button>
            <button type="button" onClick={() => setCustomOpen(false)} className="h-8 px-2 text-slate-400 hover:text-white">Cancel</button>
            <span className={custom.error ? 'text-red-300' : 'text-slate-500'}>{custom.error || `Up to ${MAX_CUSTOM_DAYS} days, ending yesterday at the latest. Compared with the same number of days before.`}</span>
          </div>
        )}
        {settingsOpen && <ScheduleSettings clientId={club.id} onWeekStart={weekStartSaved} />}

        <div className="overflow-y-auto px-5 py-4 space-y-4 coach-scroll" aria-live="polite">
          {!result && (
            <div className="py-16 text-center text-sm text-slate-500">
              <span className="inline-block h-3 w-3 rounded-full bg-emerald-500 animate-pulse mr-2 align-middle" />
              Building the scorecard for {weekInfo?.label}… this can take up to 15 seconds.
            </div>
          )}
          {result && 'error' in result && (
            <div className="py-10 text-center text-sm text-red-300">
              {result.error}
              <button type="button" onClick={() => load(true)} className="ml-3 underline text-slate-300 hover:text-white">Retry</button>
            </div>
          )}
          {s && <>
            {isSoFar && (
              <p role="status" className="text-xs text-sky-200 bg-sky-500/10 border border-sky-500/30 rounded-lg p-3">
                This week isn’t over: numbers run through yesterday (US Eastern time) and are compared with the same days last week.
              </p>
            )}
            {(s.scorecard.incomplete || s.scorecard.warnings.length > 0) && (
              <div role="status" className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg p-3 space-y-1">
                {s.scorecard.incomplete && <p>Ad data only reaches {s.scorecard.dataThrough}, so this week isn’t complete yet. Don’t send this one.</p>}
                {s.scorecard.warnings.map((w, i) => <p key={i}>{w}</p>)}
              </div>
            )}
            {s.canNote && <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/[0.04] p-3 space-y-3">
              <div>
                <div className="flex items-center gap-2 mb-2">
                  <label htmlFor="sc-note" className="text-sm font-medium text-emerald-200 mr-auto">Coach note</label>
                  <span aria-live="polite" className={`text-[11px] ${save.kind === 'error' ? 'text-red-300' : 'text-slate-500'}`}>
                    {save.kind === 'saving' ? 'Saving…' : save.kind === 'saved' ? 'Saved' : save.kind === 'error' ? save.message : ''}
                  </span>
                </div>
                <textarea id="sc-note" value={draft.note} onChange={e => edit({ note: e.target.value })} onBlur={() => { void flush(); }} rows={3}
                  placeholder="Optional. Shown under “Hi …,” in place of the standard opening line. e.g. Leads dipped while Meta reviewed the new ads; they're live again from Monday."
                  className={`w-full resize-y rounded-md bg-slate-950 border px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:ring-1 ${over ? 'border-red-500/60 focus:ring-red-400/60' : 'border-slate-700 focus:ring-emerald-400/60'}`} />
                <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-500">
                  <span className="mr-auto">{s.note ? `Last saved by ${s.note.updatedBy || 'unknown'} · ${when(s.note.updatedAt)}` : 'Just for this week. Saves on its own.'}</span>
                  <span className={over ? 'text-red-300' : ''}>{draft.note.trim().length} / {NOTE_MAX}</span>
                </div>
              </div>

              <fieldset className="space-y-2">
                <legend className="text-sm font-medium text-emerald-200 mb-2">Lines to include</legend>
                {lines.length === 0 && <p className="text-xs text-slate-500">No suggested lines this week: nothing moved by 10% or more.</p>}
                {lines.map(l => {
                  const on = !draft.skipped.includes(l.key);
                  return (
                    <label key={l.key} className="flex items-start gap-2.5 text-sm cursor-pointer">
                      <input type="checkbox" checked={on} onChange={e => toggleLine(l.key, e.target.checked)}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-emerald-500" />
                      <span className={on ? 'text-slate-100' : 'text-slate-500 line-through'}>
                        <span className={l.kind === 'good' ? 'text-emerald-300' : l.kind === 'help' ? 'text-sky-300' : 'text-amber-300'}>{l.kind === 'good' ? 'What went well' : l.kind === 'help' ? 'How you can help' : 'What to watch'}:</span> {l.text}
                      </span>
                    </label>
                  );
                })}
                <div className="pt-1">
                  <label htmlFor="sc-doing" className="block text-xs text-slate-400 mb-1">What we’re doing <span className="text-slate-600">(optional, one line)</span></label>
                  <input id="sc-doing" type="text" value={draft.doing} onChange={e => edit({ doing: e.target.value })} onBlur={() => { void flush(); }}
                    placeholder="e.g. Keeping the 30-Day Transformation campaign as it is while its cost per lead keeps falling."
                    className={`w-full rounded-md bg-slate-950 border px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:ring-1 ${doingOver ? 'border-red-500/60 focus:ring-red-400/60' : 'border-slate-700 focus:ring-emerald-400/60'}`} />
                  {doingOver && <p className="mt-1 text-[11px] text-red-300">{draft.doing.trim().length} / {DOING_MAX}</p>}
                </div>
              </fieldset>
            </div>}
            <div className="text-xs text-slate-300 bg-slate-900 border border-slate-800 rounded-lg p-3 flex flex-wrap items-center gap-2">
              <span className="mr-auto"><span className="text-slate-500">Subject: </span>{s.subject}</span>
              {s.canTestSend && <>
                <span aria-live="polite" className={send.kind === 'error' ? 'text-red-300' : 'text-slate-400'}>
                  {send.kind === 'sent' ? `Sent to ${send.to}` : send.kind === 'error' ? send.message : ''}
                </span>
                <label htmlFor="sc-test-to" className="sr-only">Send the test to</label>
                <input id="sc-test-to" type="email" value={testTo} onChange={e => setTestTo(e.target.value)} placeholder="Your email (or type another)"
                  className="h-7 w-56 rounded-md bg-slate-950 border border-slate-700 px-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-1 focus:ring-emerald-400/60" />
                <button type="button" onClick={() => { void sendTest(); }} disabled={send.kind === 'sending' || over || doingOver}
                  title={testTo.trim() ? `Emails this scorecard to ${testTo.trim()} only, marked TEST.` : "Emails this week's scorecard to you only. The owner is not emailed."}
                  className="h-7 px-3 rounded-md border border-emerald-500/50 text-emerald-200 hover:bg-emerald-500/10 disabled:opacity-50">
                  {send.kind === 'sending' ? 'Sending…' : testTo.trim() ? 'Send test' : 'Send test to me'}
                </button>
              </>}
            </div>
            {/* No scripts or same-origin access; links (the dashboard button) open in a new tab. */}
            <iframe title={`Email preview for ${club.name}`} sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={html}
              className="w-full h-[1500px] rounded-lg bg-white border border-slate-800" />
            <div className="text-xs text-slate-400 bg-slate-900 border border-slate-800 rounded-lg p-3 space-y-1">
              <p className="font-semibold text-slate-200">Where these numbers come from</p>
              <p>Leads: {s.scorecard.sources.leads}</p>
              <p>Google: {s.scorecard.sources.google}</p>
              <p>Intro calls: {s.scorecard.sources.bookings}</p>
              {s.scorecard.sales && <p>Sales: the club’s sales tracker, since {s.scorecard.sales.totalSince}{s.scorecard.sales.valuePerSale ? `, at ${money(s.scorecard.sales.valuePerSale)} each (the dashboard’s value)` : ''}</p>}
              {s.scorecard.sales?.monthCost !== null && s.scorecard.sales?.monthCost !== undefined && <p>Cost per new member: month so far, (Meta spend + GMN fee) ÷ sales, same as the CPA card</p>}
              <p>Ad data through: {s.scorecard.dataThrough || 'unknown'}</p>
            </div>
          </>}
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ── Week & send settings ────────────────────────────────────────────────────

type Level = 'club' | 'coach';
const DAY_OPTIONS = WEEKDAY_NAMES.map((n, i) => ({ value: String(i), label: n }));
const toForm = (o: ScheduleOverride | null) => ({ weekStart: o?.weekStart ?? null, sendDay: o?.sendDay ?? null, sendTime: o?.sendTime ?? null });

/** The club's own settings and its coach's default for all their clubs. */
function ScheduleSettings({ clientId, onWeekStart }: { clientId: string; onWeekStart: (ws: Weekday) => void }) {
  const [data, setData] = useState<{ schedule: ClubSchedule; canEditCoach: boolean } | null>(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState<Record<Level, ScheduleOverride>>({ club: toForm(null), coach: toForm(null) });
  const [status, setStatus] = useState<Record<Level, string>>({ club: '', coach: '' });
  const onWeekStartRef = useRef(onWeekStart);
  onWeekStartRef.current = onWeekStart;

  const take = useCallback((j: { schedule: ClubSchedule; canEditCoach: boolean }) => {
    setData(j);
    setForm({ club: toForm(j.schedule.club), coach: toForm(j.schedule.coachDefault) });
    onWeekStartRef.current(j.schedule.effective.weekStart);
  }, []);

  useEffect(() => {
    let live = true;
    fetch(`/api/coach/clients/${encodeURIComponent(clientId)}/scorecard/schedule`, { cache: 'no-store' })
      .then(async res => { const j = await res.json().catch(() => ({})); if (!live) return; if (!res.ok) setError(j.error || `Failed (${res.status})`); else take(j); })
      .catch(() => { if (live) setError('Network error'); });
    return () => { live = false; };
  }, [clientId, take]);

  const save = async (level: Level) => {
    setStatus(st => ({ ...st, [level]: 'Saving…' }));
    try {
      const res = await fetch(`/api/coach/clients/${encodeURIComponent(clientId)}/scorecard/schedule`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ level, ...form[level] }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `Could not save (${res.status})`);
      take(j);
      setStatus(st => ({ ...st, [level]: 'Saved' }));
    } catch (e) {
      setStatus(st => ({ ...st, [level]: e instanceof Error ? e.message : 'Could not save' }));
    }
  };

  if (error) return <div className="px-5 py-3 border-b border-slate-800 text-xs text-red-300">{error}</div>;
  if (!data) return <div className="px-5 py-3 border-b border-slate-800 text-xs text-slate-500">Loading settings…</div>;
  const { schedule, canEditCoach } = data;
  const coachDefaultDay = (k: 'weekStart' | 'sendDay') => {
    const v = schedule.coachDefault?.[k];
    return WEEKDAY_NAMES[v === null || v === undefined ? DEFAULT_SCHEDULE[k] : v];
  };
  const coachDefaultTime = timeLabel(schedule.coachDefault?.sendTime || DEFAULT_SCHEDULE.sendTime);
  const set = (level: Level, patch: Partial<ScheduleOverride>) => { setForm(f => ({ ...f, [level]: { ...f[level], ...patch } })); setStatus(st => ({ ...st, [level]: '' })); };
  const sel = 'h-8 bg-slate-950 border border-slate-700 rounded-md px-2 text-xs text-slate-100 disabled:opacity-50';

  const row = (level: Level, title: string, hint: string, inherit: string | null, disabled: boolean) => {
    const f = form[level];
    const dayValue = (v: Weekday | null) => (v === null ? '' : String(v));
    const parseDay = (v: string) => (v === '' ? null : (Number(v) as Weekday));
    return (
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-44">
          <div className="text-sm text-slate-100">{title}</div>
          <div className="text-[11px] text-slate-500">{hint}</div>
        </div>
        <label className="text-[11px] text-slate-400">Week starts on
          <select value={dayValue(f.weekStart)} disabled={disabled} onChange={e => set(level, { weekStart: parseDay(e.target.value) })} className={`block mt-1 ${sel}`}>
            <option value="">{inherit ? `${inherit} (${coachDefaultDay('weekStart')})` : 'Friday (standard)'}</option>
            {DAY_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label} ({weekPatternLabel(Number(o.value) as Weekday)})</option>)}
          </select>
        </label>
        <label className="text-[11px] text-slate-400">Send on
          <select value={dayValue(f.sendDay)} disabled={disabled} onChange={e => set(level, { sendDay: parseDay(e.target.value) })} className={`block mt-1 ${sel}`}>
            <option value="">{inherit ? `${inherit} (${coachDefaultDay('sendDay')})` : 'Friday (standard)'}</option>
            {DAY_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
        <label className="text-[11px] text-slate-400">at
          <span className="flex items-center gap-1 mt-1">
            <input type="time" value={f.sendTime ?? ''} disabled={disabled} onChange={e => set(level, { sendTime: e.target.value || null })} className={`${sel} [color-scheme:dark]`} />
            {f.sendTime === null && <span className="text-slate-500">{inherit ? `${inherit} (${coachDefaultTime})` : '8:00 AM (standard)'}</span>}
          </span>
        </label>
        {!disabled && <button type="button" onClick={() => { void save(level); }} className="h-8 px-3 rounded-md border border-emerald-500/50 text-emerald-200 hover:bg-emerald-500/10">Save</button>}
        <span aria-live="polite" className={`text-[11px] ${/Saving|Saved/.test(status[level]) || !status[level] ? 'text-slate-400' : 'text-red-300'}`}>{status[level]}</span>
      </div>
    );
  };

  return (
    <div className="px-5 py-3 border-b border-slate-800 bg-slate-900/60 space-y-3">
      {row('club', 'This club', 'Leave a box on “coach default” to follow the coach.', 'Coach default', false)}
      {schedule.coach
        ? row('coach', `${schedule.coach}’s default`, canEditCoach ? 'For all their clubs that don’t set their own.' : 'Only this coach or an admin can change it.', null, !canEditCoach)
        : <p className="text-[11px] text-slate-500">This club has no coach, so only its own settings apply.</p>}
      <p className="text-[11px] text-slate-500">
        Now: weeks run {weekPatternLabel(schedule.effective.weekStart)}, sent {WEEKDAY_NAMES[schedule.effective.sendDay]} at {timeLabel(schedule.effective.sendTime)} club time.
        Emails aren’t sent automatically yet: the send day and time are kept for when they are.
      </p>
    </div>
  );
}
