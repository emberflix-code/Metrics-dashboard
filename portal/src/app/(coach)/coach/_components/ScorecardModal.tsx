'use client';

// Weekly scorecard preview as a centred modal: the owner email for one club
// and one Friday → Thursday week, exactly as it would look (nothing is sent).
// Opened from the Scorecard button beside a club on the coach board and from
// a row on /coach/scorecard. Results are cached per week + club for the
// page's lifetime, so reopening or switching back to a week is instant.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Scorecard } from '@/lib/scorecard/compute';
import { recentWeeks, type ScorecardWeek } from '@/lib/scorecard/weeks';
import { scorecardEmailHtml } from '@/lib/scorecard/email';

export interface ScorecardNote { note: string; updatedBy: string; updatedAt: string }
export type ScorecardOk = { scorecard: Scorecard; note: ScorecardNote | null; canNote: boolean; logoUrl: string; subject: string; html: string };
export type ScorecardResult = ScorecardOk | { error: string };

const NOTE_MAX = 1000;
type SaveState = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved' } | { kind: 'error'; message: string };

const cache = new Map<string, Promise<ScorecardResult>>();

/** Fetch (once per page) the scorecard for a club and week. */
export function fetchScorecard(clientId: string, week: string, fresh = false): Promise<ScorecardResult> {
  const key = `${week}:${clientId}`;
  if (fresh) cache.delete(key);
  let p = cache.get(key);
  if (!p) {
    p = fetch(`/api/coach/clients/${encodeURIComponent(clientId)}/scorecard`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ week }),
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

async function putNote(clientId: string, week: string, note: string): Promise<ScorecardNote | null> {
  const res = await fetch(`/api/coach/clients/${encodeURIComponent(clientId)}/scorecard/note`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ week, note }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `Could not save (${res.status})`);
  return j.note ?? null;
}

const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export default function ScorecardModal({ club, weeks: weeksProp, initialWeek, onClose, onNoteSaved }: {
  club: { id: string; name: string };
  weeks?: ScorecardWeek[];
  initialWeek?: string;
  onClose: () => void;
  /** After a save: whether this club now has a note for that week. */
  onNoteSaved?: (clientId: string, week: string, hasNote: boolean) => void;
}) {
  const [weeks] = useState(() => weeksProp?.length ? weeksProp : recentWeeks(8));
  const [week, setWeek] = useState(initialWeek && weeks.some(w => w.since === initialWeek) ? initialWeek : weeks[0]?.since || '');
  const [result, setResult] = useState<ScorecardResult | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState('');
  const [preview, setPreview] = useState('');
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  // What the server holds for the loaded week, and the pending autosave.
  const stored = useRef<{ week: string; text: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ week, draft });
  latest.current = { week, draft };
  const onSavedRef = useRef(onNoteSaved);
  onSavedRef.current = onNoteSaved;

  /** Save the draft for its week if it differs from what is stored. */
  const flush = useCallback(async () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const st = stored.current;
    const { week: wk, draft: text } = latest.current;
    if (!st || st.week !== wk || text.trim() === st.text.trim()) return;
    if (text.trim().length > NOTE_MAX) { setSave({ kind: 'error', message: `Keep the note under ${NOTE_MAX} characters` }); return; }
    setSave({ kind: 'saving' });
    try {
      const saved = await putNote(club.id, wk, text);
      st.text = saved?.note ?? '';
      // Keep the cached scorecard in step so reopening shows the saved note.
      const cached = await fetchScorecard(club.id, wk);
      if ('scorecard' in cached) {
        cached.note = saved;
        cached.html = scorecardEmailHtml(cached.scorecard, { logoUrl: cached.logoUrl, note: saved?.note });
        if (latest.current.week === wk) setResult({ ...cached });
      }
      onSavedRef.current?.(club.id, wk, !!saved);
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
    fetchScorecard(club.id, week, fresh).then(r => {
      if (!live) return;
      setResult(r);
      const text = 'scorecard' in r ? r.note?.note ?? '' : '';
      if ('scorecard' in r) stored.current = { week, text };
      setDraft(text);
      setPreview(text);
    });
    return () => { live = false; };
  }, [club.id, week]);

  // Live preview (debounced so the iframe doesn't reload on every key) and autosave.
  useEffect(() => {
    const t = setTimeout(() => setPreview(draft), 300);
    return () => clearTimeout(t);
  }, [draft]);
  const onType = (text: string) => {
    setDraft(text);
    setSave(s => (s.kind === 'saved' || s.kind === 'error' ? { kind: 'idle' } : s));
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush(); }, 1200);
  };
  const changeWeek = (wk: string) => { void flush(); setWeek(wk); };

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

  const weekInfo = weeks.find(w => w.since === week);
  const s = result && 'scorecard' in result ? result : null;
  const html = useMemo(() => (s ? scorecardEmailHtml(s.scorecard, { logoUrl: s.logoUrl, note: preview }) : ''), [s, preview]);
  const over = draft.trim().length > NOTE_MAX;

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="fixed inset-0 z-[250] bg-black/60 flex items-center justify-center p-4" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="sc-modal-h"
        className="bg-slate-950 border border-slate-800 rounded-xl shadow-2xl w-full max-w-[760px] max-h-[92vh] flex flex-col">
        <div className="flex flex-wrap items-start gap-3 px-5 pt-4 pb-3 border-b border-slate-800">
          <div className="min-w-0 mr-auto">
            <h2 id="sc-modal-h" className="text-base font-semibold text-white truncate">{club.name} — weekly scorecard</h2>
            <p className="text-xs text-slate-500">Owner email preview · not sent</p>
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-400">
            <span>Week</span>
            <select value={week} onChange={e => changeWeek(e.target.value)}
              className="h-8 bg-slate-900 border border-slate-700 rounded-lg px-2 text-xs text-slate-100">
              {weeks.map((w, i) => <option key={w.since} value={w.since}>{w.label}{i === 0 ? ' (last week)' : ''}</option>)}
            </select>
          </label>
          <button ref={closeRef} type="button" onClick={close} className="text-slate-400 hover:text-white text-2xl leading-none" aria-label="Close">×</button>
        </div>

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
            {(s.scorecard.incomplete || s.scorecard.warnings.length > 0) && (
              <div role="status" className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg p-3 space-y-1">
                {s.scorecard.incomplete && <p>Ad data only reaches {s.scorecard.dataThrough}, so this week isn’t complete yet. Don’t send this one.</p>}
                {s.scorecard.warnings.map((w, i) => <p key={i}>{w}</p>)}
              </div>
            )}
            {s.canNote && <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/[0.04] p-3">
              <div className="flex items-center gap-2 mb-2">
                <label htmlFor="sc-note" className="text-sm font-medium text-emerald-200 mr-auto">Note from you</label>
                <span aria-live="polite" className={`text-[11px] ${save.kind === 'error' ? 'text-red-300' : 'text-slate-500'}`}>
                  {save.kind === 'saving' ? 'Saving…' : save.kind === 'saved' ? 'Saved' : save.kind === 'error' ? save.message : ''}
                </span>
              </div>
              <textarea id="sc-note" value={draft} onChange={e => onType(e.target.value)} onBlur={() => { void flush(); }} rows={3}
                placeholder="Optional. Shown at the top of the email, under the greeting. e.g. Leads dipped while Meta reviewed the new ads; they're live again from Monday."
                className={`w-full resize-y rounded-md bg-slate-950 border px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:ring-1 ${over ? 'border-red-500/60 focus:ring-red-400/60' : 'border-slate-700 focus:ring-emerald-400/60'}`} />
              <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-500">
                <span className="mr-auto">{s.note ? `Last saved by ${s.note.updatedBy || 'unknown'} · ${when(s.note.updatedAt)}` : 'Just for this week. Saves on its own.'}</span>
                <span className={over ? 'text-red-300' : ''}>{draft.trim().length} / {NOTE_MAX}</span>
              </div>
            </div>}
            <div className="text-xs text-slate-300 bg-slate-900 border border-slate-800 rounded-lg p-3">
              <span className="text-slate-500">Subject: </span>{s.subject}
            </div>
            <iframe title={`Email preview for ${club.name}`} sandbox="" srcDoc={html}
              className="w-full h-[1100px] rounded-lg bg-white border border-slate-800" />
            <div className="text-xs text-slate-400 bg-slate-900 border border-slate-800 rounded-lg p-3 space-y-1">
              <p className="font-semibold text-slate-200">Where these numbers come from</p>
              <p>Leads: {s.scorecard.sources.leads}</p>
              <p>Google: {s.scorecard.sources.google}</p>
              <p>Intro calls: {s.scorecard.sources.bookings}</p>
              {s.scorecard.sales && <p>Sales: the club’s sales tracker, since {s.scorecard.sales.totalSince}{s.scorecard.sales.valuePerSale ? `, at ${money(s.scorecard.sales.valuePerSale)} each (the dashboard’s value)` : ''}</p>}
              <p>Ad data through: {s.scorecard.dataThrough || 'unknown'}</p>
            </div>
          </>}
        </div>
      </div>
    </div>,
    document.body,
  );
}
