'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LeadsToday } from '@/lib/fulfillmentSheet/leadsToday';
import { parseDay } from '@/lib/coach/dateRange';

/** One club's leads so far today, read live from GHL when opened. */
export default function LeadsTodayModal({ club, onCount, onClose }: {
  club: { clientId: string; name: string; google: boolean; shared: boolean }; onCount: (n: number) => void; onClose: () => void;
}) {
  const [data, setData] = useState<LeadsToday | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  useEffect(() => {
    let live = true;
    fetch('/api/coach/fulfillment-sheet/leads-today', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: club.clientId, google: club.google }) })
      .then(async r => {
        const j = await r.json();
        if (!live) return;
        if (!r.ok) { setError(j.error || 'GHL couldn’t be read. Try again.'); return; }
        setData(j); onCount(j.leads.length);
      })
      .catch(() => { if (live) setError('Could not reach the server. Try again.'); });
    return () => { live = false; };
  }, [club, onCount]);

  return createPortal(
    <div className="fixed inset-0 z-[250] bg-black/60 flex items-center justify-center p-4" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={`Leads today: ${club.name}`} className="bg-slate-950 border border-slate-800 rounded-xl shadow-2xl w-full max-w-md max-h-[80vh] flex flex-col">
        <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3 border-b border-slate-800">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-white">{club.name}</h2>
            <p className="text-xs text-slate-400">{club.google ? 'Google Ads leads' : 'Leads'} today{data ? `, ${parseDay(data.day).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' })} (club’s time)` : ''} · live from GHL{club.shared ? ' · club total' : ''}</p>
          </div>
          <button type="button" autoFocus onClick={onClose} className="text-slate-400 hover:text-white text-2xl leading-none" aria-label="Close">×</button>
        </div>
        <div className="overflow-y-auto px-5 py-4">
          {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
          {!data && !error && <p role="status" className="text-sm text-slate-400">Reading GHL…</p>}
          {data && <>
            <p className="text-3xl font-semibold text-white tabular-nums">{data.leads.length}</p>
            {data.leads.length === 0 ? <p className="mt-1 text-sm text-slate-400">No leads yet today.</p> : (
              <ul className="mt-3 divide-y divide-slate-800">
                {data.leads.map((l, i) => (
                  <li key={i} className="flex items-baseline gap-2 py-1.5 text-sm">
                    <span className="min-w-0 flex-1 truncate text-slate-100">{l.name}</span>
                    {l.google && !club.google && <span className="text-xs text-slate-400">Google Ads</span>}
                    {l.booked && <span className="text-xs text-emerald-300">Booked</span>}
                  </li>
                ))}
              </ul>
            )}
          </>}
        </div>
      </div>
    </div>, document.body);
}
