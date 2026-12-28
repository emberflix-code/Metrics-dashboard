'use client';

import { useState } from 'react';
import type { EmailSuggestion } from '@/lib/coach/emailSuggestions';

export interface ClientEmail { main: string; cc: string[]; suggestions: EmailSuggestion[] }

const Envelope = () => <svg className="inline w-3 h-3 mr-1 -mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" strokeWidth={2} /><path strokeWidth={2} d="M4 7l8 6 8-6" /></svg>;

const Accepted = () => <span className="text-emerald-400 mr-1" role="img" aria-label="Accepted">✓</span>;

/** Suggestions not already accepted. */
export const openSuggestions = (e: ClientEmail) => e.suggestions.filter(s => s.email !== e.main && !e.cc.includes(s.email));

/** Under the client's name: who gets their email, or suggested addresses to accept as main / CC. */
export default function ClientEmailLine({ clientId, value, onChange, onEdit }: { clientId: string; value: ClientEmail; onChange: (v: ClientEmail) => void; onEdit: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const left = openSuggestions(value);
  const link = 'text-left text-[11px] hover:underline focus-visible:underline';

  async function accept(email: string, as: 'main' | 'cc') {
    setBusy(true); setError('');
    try {
      const res = await fetch(`/api/coach/clients/${clientId}/email`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accept: { email, as } }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'Couldn’t save. Try again.');
      onChange({ ...value, main: d.main, cc: d.cc });
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  }

  if (value.main) {
    return (
      <button type="button" onClick={onEdit} title={[`Main: ${value.main}`, ...value.cc.map(c => `CC: ${c}`), 'Click to change'].join('\n')} className={`${link} block max-w-full break-words text-slate-400 hover:text-slate-200`}>
        <Accepted />{value.main}{value.cc.length > 0 && <span className="text-slate-500"> +{value.cc.length} CC</span>}{left.length > 0 && <span className="text-amber-300"> · {left.length} suggested</span>}
      </button>
    );
  }
  const pill = 'shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded border disabled:opacity-40';
  return (
    <div className="mt-1 space-y-1">
      {left.map(s => (
        <div key={s.email} className="flex items-center gap-1.5 min-w-0 text-[11px]">
          <span className="min-w-0 break-all text-amber-200/80" title={`Suggested (${s.label}): ${s.email}`}>{s.label}: {s.email}</span>
          <button type="button" disabled={busy} onClick={() => accept(s.email, 'main')} aria-label={`Use ${s.email} as the main recipient`} title="Use as the main recipient" className={`${pill} ${s.as === 'main' ? 'border-emerald-500/50 text-emerald-300 hover:bg-emerald-500/10' : 'border-slate-700 text-slate-400 hover:text-white'}`}>Main</button>
          <button type="button" disabled={busy} onClick={() => accept(s.email, 'cc')} aria-label={`CC ${s.email}`} title="Add as CC" className={`${pill} ${s.as === 'cc' ? 'border-sky-500/50 text-sky-300 hover:bg-sky-500/10' : 'border-slate-700 text-slate-400 hover:text-white'}`}>CC</button>
        </div>
      ))}
      <button type="button" onClick={onEdit} className={`${link} text-amber-300`}>
        {value.cc.length ? <><Accepted />{value.cc.length} CC · No main email yet</> : left.length ? '+ Add another email' : <><Envelope />Add email</>}
      </button>
      {error && <p role="alert" className="text-[11px] text-red-300">{error}</p>}
    </div>
  );
}
