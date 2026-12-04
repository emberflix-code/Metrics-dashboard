'use client';

import { useState } from 'react';

// Planned monthly ad spend (Meta + Google). Normally filled from the marketing
// sheet's "Total Ad Spend (Monthly)" column; the coach board's Monthly Budget
// and Pacing columns read it. Empty = no budget (pacing shows a dash).
export default function BudgetInput({ clientId, current }: { clientId: string; current: number | null }) {
  const [value, setValue] = useState(current === null ? '' : String(current));
  const [saved, setSaved] = useState(current === null ? '' : String(current));
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  async function save() {
    const v = value.trim().replace(/[$,\s]/g, '');
    if (v === saved) return;
    if (v !== '' && !(Number(v) >= 0)) { setStatus('error'); return; }
    setStatus('saving');
    try {
      const res = await fetch(`/api/admin/clients/${clientId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ monthly_ad_budget: v === '' ? null : Number(v) }),
      });
      if (!res.ok) { setStatus('error'); return; }
      setSaved(v); setValue(v);
      setStatus('saved');
      setTimeout(() => setStatus('idle'), 2000);
    } catch {
      setStatus('error');
    }
  }

  return (
    <div className="flex items-center justify-between">
      <div>
        <p className="text-sm text-white font-medium">Monthly Ad Budget</p>
        <p className="text-xs text-slate-400 mt-0.5">
          Meta + Google per month, from the marketing sheet. Used for the coach board&apos;s Budget and Pacing columns. Leave empty for none.
        </p>
      </div>
      <div className="flex items-center gap-3 ml-6 shrink-0">
        {status === 'saved' && <span className="text-xs text-emerald-400">Saved</span>}
        {status === 'error' && <span className="text-xs text-red-400">Error</span>}
        <div className="flex items-center bg-slate-800 border border-slate-700 focus-within:border-slate-500 rounded-lg px-2">
          <span className="text-slate-400 text-sm">$</span>
          <input
            type="text"
            inputMode="decimal"
            value={value}
            onChange={e => setValue(e.target.value)}
            onBlur={save}
            onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
            disabled={status === 'saving'}
            placeholder="none"
            className="w-28 bg-transparent px-1 py-1.5 text-sm text-white text-right outline-none disabled:opacity-50"
          />
        </div>
      </div>
    </div>
  );
}
