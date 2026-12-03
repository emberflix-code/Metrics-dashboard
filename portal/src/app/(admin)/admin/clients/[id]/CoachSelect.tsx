'use client';

import { useEffect, useRef, useState } from 'react';

interface Props {
  clientId: string;
  /** clients.coach_name as stored: comma-separated free text, e.g. "Chad Reihbrandt, Brad Meyer". */
  current: string;
  /** Every known coach name (coach logins + names already on clients). */
  options: string[];
}

const split = (v: string) => v.split(',').map(s => s.trim()).filter(Boolean);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// GMN Coach picker. Writes clients.coach_name, which decides whose coach
// board the client appears on (lib/coach/scope.ts matches each
// comma-separated name case-insensitively against users.coach_name).
// Several coaches can be ticked; they're saved in the order picked.
export default function CoachSelect({ clientId, current, options }: Props) {
  const [selected, setSelected] = useState<string[]>(() => split(current));
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const boxRef = useRef<HTMLDivElement>(null);

  // A stored name that isn't in the option list (typo, old coach) still shows
  // up as a tickable row so it can be unticked.
  const allOptions = [...options];
  for (const s of selected) if (!allOptions.some(o => same(o, s))) allOptions.push(s);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  async function save(next: string[]) {
    const prev = selected;
    setSelected(next);
    setStatus('saving');
    try {
      const res = await fetch(`/api/admin/clients/${clientId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ coach_name: next.join(', ') }),
      });
      if (!res.ok) { setSelected(prev); setStatus('error'); return; }
      setStatus('saved');
      setTimeout(() => setStatus('idle'), 2000);
    } catch {
      setSelected(prev);
      setStatus('error');
    }
  }

  function toggle(name: string) {
    const has = selected.some(s => same(s, name));
    save(has ? selected.filter(s => !same(s, name)) : [...selected, name]);
  }

  return (
    <div className="flex items-center justify-between">
      <div>
        <p className="text-sm text-white font-medium">GMN Coach</p>
        <p className="text-xs text-slate-400 mt-0.5">
          The client shows on each ticked coach&apos;s board. Tick more than one for shared clients.
        </p>
      </div>
      <div className="flex items-center gap-3 ml-6 shrink-0">
        {status === 'saved' && <span className="text-xs text-emerald-400">Saved</span>}
        {status === 'error' && <span className="text-xs text-red-400">Error</span>}
        <div className="relative" ref={boxRef}>
          <button
            type="button"
            onClick={() => setOpen(o => !o)}
            disabled={status === 'saving'}
            className="min-w-[12rem] max-w-[16rem] flex items-center justify-between gap-2 bg-slate-800 border border-slate-700 hover:border-slate-500 rounded-lg px-3 py-1.5 text-sm text-left disabled:opacity-50"
          >
            <span className={`truncate ${selected.length ? 'text-white' : 'text-amber-300'}`}>
              {selected.length ? selected.join(', ') : 'No coach'}
            </span>
            <span className="text-slate-400 text-xs">▾</span>
          </button>
          {open && (
            <div className="absolute right-0 mt-1 w-64 bg-slate-900 border border-slate-700 rounded-lg shadow-xl z-20 py-1">
              {allOptions.length === 0 && <p className="px-3 py-2 text-xs text-slate-500">No coaches yet. Add one under Settings → Coaches.</p>}
              {allOptions.map(name => {
                const on = selected.some(s => same(s, name));
                return (
                  <button
                    key={name}
                    type="button"
                    onClick={() => toggle(name)}
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-sm text-left hover:bg-slate-800"
                  >
                    <span className={`inline-flex h-4 w-4 items-center justify-center rounded border text-[10px] ${on ? 'bg-blue-600 border-blue-600 text-white' : 'border-slate-500'}`}>{on ? '✓' : ''}</span>
                    <span className="text-slate-200">{name}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
