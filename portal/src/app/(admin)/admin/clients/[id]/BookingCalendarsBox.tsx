'use client';

import { useCallback, useEffect, useState } from 'react';
import type { BookingCalendarOverview } from '@/lib/bookingCalendarDetect';
import BookingCalendarPicker, { StatusPill } from '@/components/admin/BookingCalendarPicker';

// Booking calendars for this client (same picker as /admin/booking-calendars).
export default function BookingCalendarsBox({ clientId }: { clientId: string }) {
  const [row, setRow] = useState<BookingCalendarOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const res = await fetch(`/api/admin/clients/${clientId}/booking-calendars`, { cache: 'no-store' });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      setRow(j.row);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }, [clientId]);
  useEffect(() => { load(); }, [load]);

  if (error) return <p className="text-sm text-red-300">{error}</p>;
  if (!row) return <p className="text-sm text-slate-500">{loading ? 'Reading the GHL cache…' : ''}</p>;
  if (row.status === 'out_of_scope') return <p className="text-sm text-slate-400">Not reviewed: {row.scopeLabel}.</p>;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusPill status={row.status} />
        {row.lastMonth && (
          <span className="text-slate-400">
            Last month: <span className="text-white">{row.lastMonth.total}</span> bookings ({row.lastMonth.paid} paid){row.lastMonth.basis === 'suggested' ? ' on the suggested calendars' : ''}
          </span>
        )}
        <button type="button" onClick={load} disabled={loading} className="ml-auto text-xs text-slate-400 hover:text-white disabled:opacity-50">
          {loading ? 'Detecting…' : 'Re-detect'}
        </button>
      </div>
      <BookingCalendarPicker key={`${row.source}:${row.saved.ids.join(',')}`} row={row} onSaved={setRow} />
    </div>
  );
}
