'use client';

// Calendar table with checkboxes for one client (Booking calendars page and the
// client settings page). Suggested calendars are pre-ticked when nothing is saved.
import { useMemo, useState } from 'react';
import type { BookingCalendarOverview, CalendarScore } from '@/lib/bookingCalendarDetect';

const pct = (n: number) => `${Math.round(n * 100)}%`;
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '—');

export function StatusPill({ status }: { status: BookingCalendarOverview['status'] }) {
  const map: Record<BookingCalendarOverview['status'], [string, string]> = {
    confirmed: ['Confirmed', 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'],
    sheet: ['Tracker sheet', 'bg-sky-500/15 text-sky-300 border-sky-500/30'],
    needs_review: ['Needs review', 'bg-amber-500/15 text-amber-300 border-amber-500/30'],
    low_confidence: ['Low confidence', 'bg-orange-500/15 text-orange-300 border-orange-500/30'],
    stale: ['Calendar went stale', 'bg-red-500/15 text-red-300 border-red-500/30'],
    skipped: ['Skipped', 'bg-slate-500/15 text-slate-300 border-slate-500/30'],
    out_of_scope: ['Out of scope', 'bg-slate-500/10 text-slate-400 border-slate-600/40'],
  };
  const [label, cls] = map[status];
  return <span className={`inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${cls}`}>{label}</span>;
}

export default function BookingCalendarPicker({ row, onSaved }: { row: BookingCalendarOverview; onSaved: (row: BookingCalendarOverview) => void }) {
  const d = row.detection;
  const initial = useMemo(() => new Set(row.saved.ids.length ? row.saved.ids : d?.suggestedIds ?? []), [row, d]);
  const [picked, setPicked] = useState<Set<string>>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(body: { calendarIds?: string[]; skip?: boolean }) {
    setBusy(true); setError(null);
    try {
      const res = await fetch(`/api/admin/clients/${row.id}/booking-calendars`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      onSaved(j.row);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  if (row.fromSheet) {
    return (
      <p className="text-sm text-slate-400">
        From the Alloy tracker sheet: <span className="text-white">{row.saved.names.join(', ') || row.saved.ids.join(', ')}</span>. Change it in the sheet; the daily sync copies it here.
        {row.health && !row.health.ok && <span className="block mt-1 text-red-300">{row.health.problems.join(' · ')}</span>}
      </p>
    );
  }
  if (!d) return <p className="text-sm text-slate-500">No detection available.</p>;
  if (!d.calendars.length) return <p className="text-sm text-slate-400">{d.note}</p>;

  const toggle = (id: string) => setPicked(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const shown: CalendarScore[] = d.calendars.filter(c => c.events > 0 || picked.has(c.calendarId) || row.saved.ids.includes(c.calendarId));
  const hidden = d.calendars.length - shown.length;
  const changed = picked.size !== row.saved.ids.length || Array.from(picked).some(id => !row.saved.ids.includes(id));

  return (
    <div className="space-y-2">
      <p className="text-xs text-slate-400">
        Last {d.days} days of appointments from the GHL cache. <span className="text-slate-300">{d.note}</span>
        {row.health && !row.health.ok && <span className="block text-red-300">Saved pick: {row.health.problems.join(' · ')}</span>}
      </p>
      <div className="overflow-x-auto rounded-lg border border-slate-800">
        <table className="w-full text-xs">
          <thead className="bg-slate-900 text-[10px] uppercase tracking-wider text-slate-500">
            <tr>
              <th className="px-2 py-1.5 w-8"></th>
              <th className="px-2 py-1.5 text-left">Calendar</th>
              <th className="px-2 py-1.5 text-right">Appts</th>
              <th className="px-2 py-1.5 text-right">People</th>
              <th className="px-2 py-1.5 text-right">Ad leads</th>
              <th className="px-2 py-1.5 text-right">Median min</th>
              <th className="px-2 py-1.5 text-right">Last</th>
              <th className="px-2 py-1.5 text-left">Why</th>
              <th className="px-2 py-1.5 text-left">Sample titles</th>
            </tr>
          </thead>
          <tbody>
            {shown.map(c => (
              <tr key={c.calendarId} className={`border-t border-slate-800/70 ${c.suggested ? 'bg-emerald-500/5' : ''}`}>
                <td className="px-2 py-1.5 text-center">
                  <input type="checkbox" checked={picked.has(c.calendarId)} onChange={() => toggle(c.calendarId)} disabled={busy}
                    aria-label={`Count bookings from ${c.name}`} className="accent-emerald-500" />
                </td>
                <td className="px-2 py-1.5 text-white">
                  {c.name}{c.suggested && <span className="ml-1.5 text-[10px] text-emerald-300">suggested</span>}
                  {(c.active === false || c.missingInGhl) && <span className="ml-1.5 text-[10px] text-red-300">{c.missingInGhl ? 'deleted' : 'inactive'}</span>}
                </td>
                <td className="px-2 py-1.5 text-right text-slate-300">{c.events}</td>
                <td className="px-2 py-1.5 text-right text-slate-300">{c.people}</td>
                <td className="px-2 py-1.5 text-right text-slate-300">{c.leadPeople} <span className="text-slate-500">({pct(c.leadShare)})</span></td>
                <td className="px-2 py-1.5 text-right text-slate-400">{c.medianMinutes ?? '—'}</td>
                <td className="px-2 py-1.5 text-right text-slate-400">{day(c.lastEvent)}</td>
                <td className={`px-2 py-1.5 ${c.suggested ? 'text-emerald-300' : 'text-slate-400'}`}>{c.reason}</td>
                <td className="px-2 py-1.5 text-slate-500 max-w-[260px] truncate" title={c.sampleTitles.join(' · ')}>{c.sampleTitles.join(' · ') || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {hidden > 0 && <p className="text-[11px] text-slate-500">{hidden} calendar{hidden === 1 ? '' : 's'} with no appointments hidden.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy || picked.size === 0 || (!changed && row.status === 'confirmed')} onClick={() => save({ calendarIds: Array.from(picked) })}
          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40">
          {busy ? 'Saving…' : `Confirm ${picked.size} calendar${picked.size === 1 ? '' : 's'}`}
        </button>
        <button type="button" disabled={busy || row.status === 'skipped'} onClick={() => save({ skip: true })}
          className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:text-white hover:border-slate-500 disabled:opacity-40">
          No booking calendar (skip)
        </button>
        {(row.saved.ids.length > 0 || row.status === 'skipped') && (
          <button type="button" disabled={busy} onClick={() => save({ calendarIds: [] })}
            className="rounded-lg px-3 py-1.5 text-xs text-slate-400 hover:text-white disabled:opacity-40">
            Clear (back to review)
          </button>
        )}
        {error && <span className="text-xs text-red-300">{error}</span>}
      </div>
    </div>
  );
}
