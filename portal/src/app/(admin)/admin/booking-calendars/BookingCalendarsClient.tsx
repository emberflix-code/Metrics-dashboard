'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { BookingCalendarOverview } from '@/lib/bookingCalendarDetect';
import BookingCalendarPicker, { StatusPill } from '@/components/admin/BookingCalendarPicker';

type Filter = 'review' | 'confirmed' | 'all';
const REVIEW: BookingCalendarOverview['status'][] = ['needs_review', 'low_confidence', 'stale'];
const monthLabel = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

export default function BookingCalendarsClient() {
  const [rows, setRows] = useState<BookingCalendarOverview[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('review');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [showOut, setShowOut] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const res = await fetch('/api/admin/booking-calendars', { cache: 'no-store' });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      setRows(j.rows);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const reviewable = useMemo(() => (rows ?? []).filter(r => r.status !== 'out_of_scope'), [rows]);
  const outOfScope = useMemo(() => (rows ?? []).filter(r => r.status === 'out_of_scope'), [rows]);
  const count = (pred: (r: BookingCalendarOverview) => boolean) => reviewable.filter(pred).length;
  const tiles = [
    { label: 'Confirmed', n: count(r => r.status === 'confirmed' || r.status === 'sheet'), cls: 'text-emerald-300' },
    { label: 'Needs review', n: count(r => r.status === 'needs_review'), cls: 'text-amber-300' },
    { label: 'Low confidence', n: count(r => r.status === 'low_confidence'), cls: 'text-orange-300' },
    { label: 'Calendar went stale', n: count(r => r.status === 'stale'), cls: 'text-red-300' },
    { label: 'Not reviewed here', n: outOfScope.length, cls: 'text-slate-300' },
  ];
  const q = search.trim().toLowerCase();
  const visible = reviewable
    .filter(r => filter === 'all' || (filter === 'review' ? REVIEW.includes(r.status) : r.status === 'confirmed' || r.status === 'sheet' || r.status === 'skipped'))
    .filter(r => !q || r.name.toLowerCase().includes(q));

  const replace = (row: BookingCalendarOverview) => setRows(rs => (rs ?? []).map(r => (r.id === row.id ? row : r)));

  return (
    <div className="mt-5 space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {tiles.map(t => (
          <div key={t.label} className="rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-3">
            <div className="text-[11px] uppercase tracking-wider text-slate-500">{t.label}</div>
            <div className={`mt-1 text-2xl font-semibold ${t.cls}`}>{rows ? t.n : '—'}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
        {(['review', 'confirmed', 'all'] as Filter[]).map(f => (
          <button key={f} type="button" onClick={() => setFilter(f)}
            className={`rounded-lg px-3 py-1.5 text-xs ${filter === f ? 'bg-blue-600 text-white' : 'border border-slate-700 text-slate-300 hover:text-white'}`}>
            {f === 'review' ? 'Needs review' : f === 'confirmed' ? 'Confirmed / skipped' : 'All'}
          </button>
        ))}
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search clubs"
          className="ml-2 w-56 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-sm text-white placeholder:text-slate-500" />
        <button type="button" onClick={load} disabled={loading}
          className="ml-auto rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:text-white disabled:opacity-50">
          {loading ? 'Detecting…' : 'Re-detect all'}
        </button>
      </div>

      {error && <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">{error}</p>}
      {!rows && loading && <p className="py-10 text-center text-sm text-slate-500">Reading the GHL cache for every club…</p>}

      {rows && (
        <div className="overflow-x-auto rounded-xl border border-slate-800">
          <table className="w-full text-sm">
            <thead className="bg-slate-900 text-[11px] uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-3 py-2 text-left">Club</th>
                <th className="px-3 py-2 text-left">Status</th>
                <th className="px-3 py-2 text-left">Calendar(s)</th>
                <th className="px-3 py-2 text-left">Confidence</th>
                <th className="px-3 py-2 text-right">Bookings last month</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 && <tr><td colSpan={6} className="px-3 py-6 text-center text-slate-500">Nothing here.</td></tr>}
              {visible.map(r => {
                const sugNames = (r.detection?.calendars ?? []).filter(c => c.suggested).map(c => c.name);
                const names = r.saved.ids.length ? r.saved.names : sugNames;
                return [
                  <tr key={r.id} className="border-t border-slate-800/70 hover:bg-slate-900/40">
                    <td className="px-3 py-2 text-white">{r.name}</td>
                    <td className="px-3 py-2"><StatusPill status={r.status} /></td>
                    <td className="px-3 py-2 text-slate-300">
                      {names.length ? names.join(' + ') : <span className="text-slate-500">—</span>}
                      {!r.saved.ids.length && sugNames.length > 0 && <span className="ml-1.5 text-[10px] text-slate-500">(suggested)</span>}
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-400">
                      {r.fromSheet ? 'Tracker sheet' : r.detection ? (r.detection.confidence === 'high' ? 'High' : 'Low') : '—'}
                      {r.detection?.note && <span className="block text-[11px] text-slate-500">{r.detection.note}</span>}
                    </td>
                    <td className="px-3 py-2 text-right text-slate-300 whitespace-nowrap">
                      {r.lastMonth ? <>{r.lastMonth.total} <span className="text-slate-500">({r.lastMonth.paid} paid) · {monthLabel(r.lastMonth.month)}</span></> : '—'}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <button type="button" onClick={() => setOpen(open === r.id ? null : r.id)}
                        className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:text-white hover:border-slate-500">
                        {open === r.id ? 'Close' : r.editable ? 'Review' : 'View'}
                      </button>
                    </td>
                  </tr>,
                  open === r.id && (
                    <tr key={`${r.id}-open`} className="bg-slate-950/60">
                      <td colSpan={6} className="px-3 py-3">
                        <BookingCalendarPicker key={`${r.source}:${r.saved.ids.join(',')}`} row={r} onSaved={replace} />
                      </td>
                    </tr>
                  ),
                ];
              })}
            </tbody>
          </table>
        </div>
      )}

      {rows && outOfScope.length > 0 && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-3">
          <button type="button" onClick={() => setShowOut(s => !s)} className="text-xs text-slate-400 hover:text-white">
            {showOut ? '▾' : '▸'} {outOfScope.length} clients not reviewed here (no CRM access, no GHL, or rollups)
          </button>
          {showOut && (
            <ul className="mt-2 grid gap-x-6 gap-y-0.5 text-xs text-slate-400 sm:grid-cols-2 lg:grid-cols-3">
              {outOfScope.map(r => <li key={r.id}><span className="text-slate-300">{r.name}</span> — {r.scopeLabel}</li>)}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
