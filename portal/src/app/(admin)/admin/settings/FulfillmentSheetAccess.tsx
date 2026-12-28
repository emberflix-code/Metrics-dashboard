'use client';

import { useState } from 'react';

// Superadmins only: who can open the Fulfillment sheet.
export default function FulfillmentSheetAccess({ initial }: { initial: boolean }) {
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function toggle() {
    setBusy(true); setError('');
    try {
      const r = await fetch('/api/admin/settings/fulfillment-sheet', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: !on }) });
      const j = await r.json();
      if (r.ok) setOn(j.enabled); else setError(j.error || 'That didn’t work.');
    } catch { setError('That didn’t work. Try again.'); }
    setBusy(false);
  }

  return (
    <div className="mb-5 rounded-lg border border-slate-800 bg-slate-950/60 p-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p id="ff-access" className="text-sm font-semibold text-slate-200">Fulfillment sheet for the team</p>
          <p className="text-xs text-slate-400 mt-1">
            {on ? 'On. Every login with the Coach board permission can open it; coaches see only their own clubs. Admins who manage tokens can also see this monday.com section.'
              : 'Off. Only superadmins can see the page, its links and this monday.com section.'}
          </p>
        </div>
        <button type="button" role="switch" aria-checked={on} aria-labelledby="ff-access" disabled={busy} onClick={() => void toggle()}
          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${on ? 'bg-emerald-600' : 'bg-slate-700'}`}>
          <span className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${on ? 'translate-x-6' : 'translate-x-1'}`} />
        </button>
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-red-300">{error}</p>}
    </div>
  );
}
