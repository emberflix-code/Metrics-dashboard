'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

// Searchable single-select for picking a client (replaces long <select>s).
// Type to filter: every word must appear, punctuation ignored, so "burleys"
// finds "Burley's Gym" and "af kelowna" finds "Anytime Fitness Kelowna…".
// Keyboard: ArrowUp/Down move, Enter picks, Esc closes. '' = all clients.

export interface ClientOption { id: string; name: string; tag?: string; muted?: boolean }

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const squash = (s: string) => norm(s).replace(/ /g, '');
// "Anytime Fitness" → "af": lets brand initials match.
const initials = (s: string) => norm(s).split(' ').map(w => w[0] || '').join('');

export function matchesClient(name: string, query: string): boolean {
  const q = norm(query);
  if (!q) return true;
  const n = norm(name), sq = squash(name), ini = initials(name);
  return q.split(' ').every(w => n.includes(w) || sq.includes(w) || ini.startsWith(w));
}

export default function ClientCombobox({ options, value, onChange, allLabel = 'All clients', className = '', width = 'w-64', inputClassName }: {
  options: ClientOption[]; value: string; onChange: (id: string) => void;
  allLabel?: string; className?: string; width?: string; inputClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [hi, setHi] = useState(0);
  const listId = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const close = useCallback(() => { setOpen(false); setText(''); }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) close(); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, close]);

  const selected = options.find(o => o.id === value);
  const shown = (o: ClientOption) => (o.tag ? `${o.name} (${o.tag})` : o.name);
  // Row 0 is "All clients"; matches follow.
  const filtered = useMemo(() => options.filter(o => matchesClient(o.name, text)).slice(0, 150), [options, text]);
  const rows: { id: string; label: string; muted?: boolean }[] = useMemo(
    () => [{ id: '', label: allLabel }, ...filtered.map(o => ({ id: o.id, label: shown(o), muted: o.muted }))], [filtered, allLabel]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setHi(text ? (rows.length > 1 ? 1 : 0) : Math.max(0, rows.findIndex(r => r.id === value))); }, [text, open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-idx="${hi}"]`)?.scrollIntoView({ block: 'nearest' }); }, [hi, open]);

  const pick = (id: string) => { onChange(id); close(); input.current?.blur(); };
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) setOpen(true); else setHi(h => Math.min(h + 1, rows.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(h => Math.max(h - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (open && rows[hi]) pick(rows[hi].id); else setOpen(true); }
    else if (e.key === 'Escape') { close(); input.current?.blur(); }
    else if (e.key === 'Tab') close();
  };

  const base = inputClassName ?? 'rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-500';
  return (
    <div ref={wrap} className={`relative ${width} ${className}`}>
      <input
        ref={input}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        value={open ? text : (selected ? shown(selected) : '')}
        placeholder={open && selected ? shown(selected) : allLabel}
        onFocus={() => { setOpen(true); setText(''); }}
        onChange={e => { setText(e.target.value); setOpen(true); }}
        onKeyDown={onKeyDown}
        className={`${base} w-full pr-7 truncate`}
      />
      {value && !open ? (
        <button type="button" onClick={() => onChange('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white text-xs" aria-label="Clear client" title="Clear">✕</button>
      ) : (
        <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 text-xs">▾</span>
      )}
      {open && (
        <div ref={list} id={listId} role="listbox" className="absolute z-40 mt-1 min-w-full w-80 max-h-80 overflow-y-auto bg-slate-900 border border-slate-700 rounded-lg shadow-xl p-1">
          {rows.map((r, i) => (
            <div key={r.id || '__all'} data-idx={i} role="option" aria-selected={r.id === value}
              onMouseEnter={() => setHi(i)}
              onMouseDown={e => { e.preventDefault(); pick(r.id); }}
              className={`px-2 py-1.5 rounded cursor-pointer text-sm truncate ${i === hi ? 'bg-slate-800' : ''} ${r.id === value ? 'text-blue-300' : r.id === '' ? 'text-slate-400' : r.muted ? 'text-slate-400' : 'text-slate-200'}`}>
              {r.label}
            </div>
          ))}
          {filtered.length === 0 && <p className="text-xs text-slate-500 px-2 py-1.5">No client matches “{text.trim()}”</p>}
        </div>
      )}
    </div>
  );
}
