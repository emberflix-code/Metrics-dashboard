'use client';

import { useState } from 'react';

// Master switch for the client-facing "What we changed" list. Off by default.
// Even when on, the client only sees changes an admin approved in the
// marketing log (with the wording written there) — never the raw Meta log.
export default function ShowMarketingChangesToggle({ clientId, current }: { clientId: string; current: boolean }) {
  const [enabled, setEnabled] = useState(current);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  async function toggle() {
    const next = !enabled;
    setEnabled(next);
    setStatus('saving');
    try {
      const res = await fetch(`/api/admin/clients/${clientId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ show_marketing_changes: next }),
      });
      if (!res.ok) { setEnabled(!next); setStatus('error'); return; }
      setStatus('saved');
      setTimeout(() => setStatus('idle'), 2000);
    } catch {
      setEnabled(!next);
      setStatus('error');
    }
  }

  return (
    <div className="flex items-center justify-between">
      <div>
        <p className="text-sm text-white font-medium">Show approved changes (What we changed)</p>
        <p className="text-xs text-slate-400 mt-0.5">
          Lists the Meta changes an admin approved for this client in the marketing log, in the approved wording. Nothing is shown
          automatically: unapproved changes, marketer names and internal notes never reach the client.
        </p>
        <a href={`/admin/marketing-logs?client=${clientId}&preset=30`} className="text-xs text-blue-400 hover:underline mt-1 inline-block">
          Open this client&apos;s marketing log →
        </a>
      </div>
      <div className="flex items-center gap-3 ml-6 shrink-0">
        {status === 'saved' && <span className="text-xs text-emerald-400">Saved</span>}
        {status === 'error' && <span className="text-xs text-red-400">Error</span>}
        <button
          type="button"
          onClick={toggle}
          disabled={status === 'saving'}
          aria-pressed={enabled}
          className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none disabled:opacity-50 ${enabled ? 'bg-blue-600' : 'bg-slate-600'}`}
        >
          <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${enabled ? 'translate-x-6' : 'translate-x-1'}`} />
        </button>
      </div>
    </div>
  );
}
