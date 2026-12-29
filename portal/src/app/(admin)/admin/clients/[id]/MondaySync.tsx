'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClientSync } from '@/lib/dashboardBuild';
import { DETAIL_LABEL } from '@/lib/dashboardBuildRules';
import MondayUpdates from '../../build-dashboard/MondayUpdates';

/** Pulls this client's details (coach, offer, contacts…) from its monday.com row. `auto` = opened by a Fix link. */
export default function MondaySync({ clientId, name, auto }: { clientId: string; name: string; auto: boolean }) {
  const [data, setData] = useState<ClientSync | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  const run = useCallback(async () => {
    setBusy(true); setError(''); setData(null);
    try {
      const r = await fetch(`/api/admin/clients/${clientId}/monday`);
      const j = await r.json();
      if (r.ok) setData(j); else setError(j.error || 'monday.com couldn’t be read. Try again.');
    } catch { setError('monday.com couldn’t be read. Try again.'); }
    setBusy(false);
  }, [clientId]);
  useEffect(() => { if (auto && !started.current) { started.current = true; void run(); } }, [auto, run]);

  return (
    <div className="mb-5 space-y-3">
      <button type="button" onClick={() => void run()} disabled={busy} className="px-4 py-2 text-sm font-semibold bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg">{busy ? 'Reading monday…' : 'Sync from monday'}</button>
      {error && <p role="alert" className="text-sm text-red-300 bg-red-500/10 border border-red-500/20 rounded-lg px-4 py-3">{error}</p>}
      {data && (data.changes.length
        ? <MondayUpdates list={[{ id: clientId, name, active: true, changes: data.changes }]} onSaved={() => { window.history.replaceState(null, '', `/admin/clients/${clientId}#details`); window.location.reload(); }} />
        : <p role="status" className="text-sm text-emerald-300">Everything monday has filled in already matches.</p>)}
      {data && data.emptyBoth.length > 0 && <p className="text-xs text-slate-400">Empty here and on monday: {data.emptyBoth.map(k => DETAIL_LABEL[k]).join(', ')}. Fill them in on monday and sync again.</p>}
    </div>
  );
}
