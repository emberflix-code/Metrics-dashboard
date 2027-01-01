'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

interface Props {
  clientId: string;
  current: number;
  /** Who this client sits between on the coach board now. null = not on the board (switched off). */
  neighbours: { before: { name: string; order: number } | null; after: { name: string; order: number } | null } | null;
}

// clients.sort_order: the coach board's row order inside each group when no column sort is picked.
// 999 is the default, and 0 is turned back into 999 at every start (lib/db.ts), so it isn't accepted here.
export default function BoardOrderInput({ clientId, current, neighbours }: Props) {
  const router = useRouter();
  const [value, setValue] = useState(String(current));
  const [saved, setSaved] = useState(String(current));
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [error, setError] = useState('');

  async function save() {
    const v = value.trim();
    if (v === saved) { setStatus('idle'); return; }
    if (!/^[1-9]\d{0,3}$/.test(v)) { setError('Use a whole number from 1 to 9999'); setStatus('error'); return; }
    setStatus('saving');
    try {
      const res = await fetch(`/api/admin/clients/${clientId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sort_order: Number(v) }),
      });
      if (!res.ok) { setError('Not saved. Try again'); setStatus('error'); return; }
      setSaved(v); setValue(v);
      setStatus('saved');
      setTimeout(() => setStatus('idle'), 2000);
      router.refresh(); // the neighbours below change with it
    } catch {
      setError('Not saved. Try again'); setStatus('error');
    }
  }

  const label = (n: { name: string; order: number }) => `${n.name} (${n.order})`;
  const where = !neighbours ? 'Switched-off clients aren’t on the board.'
    : neighbours.before && neighbours.after ? `Now after ${label(neighbours.before)} and before ${label(neighbours.after)}.`
      : neighbours.before ? `Now last, after ${label(neighbours.before)}.`
        : neighbours.after ? `Now first, before ${label(neighbours.after)}.` : 'The only client in its group.';

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
      <div className="min-w-0 flex-1 basis-64">
        <label htmlFor="board-order" className="text-sm text-white font-medium">Order on the coach board</label>
        <p className="text-xs text-slate-400 mt-0.5">
          Lower numbers come first in the client&apos;s group; the same number goes A to Z. 999 = at the end. {where}
        </p>
      </div>
      <div className="flex items-center gap-3 shrink-0">
        {status === 'saved' && <span role="status" className="text-xs text-emerald-400">Saved</span>}
        {status === 'error' && <span role="alert" className="text-xs text-red-400">{error}</span>}
        <input
          id="board-order"
          type="text"
          inputMode="numeric"
          value={value}
          onChange={e => setValue(e.target.value)}
          onBlur={save}
          onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setValue(saved); setStatus('idle'); } }}
          disabled={status === 'saving'}
          className="w-20 bg-slate-800 border border-slate-700 focus:border-slate-500 rounded-lg px-2 py-1.5 text-sm text-white text-right tabular-nums outline-none disabled:opacity-50"
        />
      </div>
    </div>
  );
}
