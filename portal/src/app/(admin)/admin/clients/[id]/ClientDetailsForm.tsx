'use client';

import { useState } from 'react';

// Client details the marketing sheet sync fills (name, offer, contacts,
// retainer, next invoice, address…), editable by the admin. Each field saves
// on its own when you leave it (blur / Enter), like the Monthly Ad Budget box.
export type ClientDetailsValues = {
  name: string;
  marketing_type: string;
  offer: string;
  offer_details: string;
  launch_date: string;        // YYYY-MM-DD or ''
  client_contact_name: string;
  owner_email: string;
  owner_phone: string;
  gym_email: string;
  gym_phone: string;
  location_address: string;
  sheet_retainer: string;     // number as text or ''
  next_invoice_amount: string;
  next_invoice_date: string;
};

type Kind = 'text' | 'date' | 'money' | 'long';
const FIELDS: { key: keyof ClientDetailsValues; label: string; kind: Kind; hint?: string; required?: boolean }[] = [
  { key: 'name', label: 'Client name', kind: 'text', required: true, hint: 'Shown on the dashboard and in every admin list. The marketing sheet sync matches clients by name, so rename here and on the sheet together.' },
  { key: 'marketing_type', label: 'Marketing type', kind: 'text' },
  { key: 'offer', label: 'Offer', kind: 'text' },
  { key: 'offer_details', label: 'Offer details', kind: 'long', hint: 'The offer text when the offer is a unique one.' },
  { key: 'launch_date', label: 'Launch date', kind: 'date' },
  { key: 'client_contact_name', label: 'Client contact', kind: 'text' },
  { key: 'owner_email', label: 'Owner email', kind: 'text' },
  { key: 'owner_phone', label: 'Owner phone', kind: 'text' },
  { key: 'gym_email', label: 'Gym email', kind: 'text' },
  { key: 'gym_phone', label: 'Gym phone', kind: 'text' },
  { key: 'location_address', label: 'Location address', kind: 'long', hint: 'Saving re-checks the map location.' },
  { key: 'sheet_retainer', label: 'Retainer (marketing sheet)', kind: 'money', hint: 'For the coach board only. The CPA card uses the retainer under CPA & LTV.' },
  { key: 'next_invoice_amount', label: 'Next ad-spend invoice', kind: 'money' },
  { key: 'next_invoice_date', label: 'Next invoice date', kind: 'date' },
];

export default function ClientDetailsForm({ clientId, initial }: { clientId: string; initial: ClientDetailsValues }) {
  return (
    <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
      {FIELDS.map(f => (
        <Field key={f.key} clientId={clientId} field={f} initial={initial[f.key] ?? ''} />
      ))}
    </div>
  );
}

function Field({ clientId, field, initial }: { clientId: string; field: (typeof FIELDS)[number]; initial: string }) {
  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [error, setError] = useState('');

  async function save() {
    let v = value.trim();
    if (field.kind === 'money') v = v.replace(/[$,\s]/g, '');
    if (v === saved) { setValue(v); return; }
    if (field.required && !v) { setError('Required'); setStatus('error'); setValue(saved); return; }
    if (field.kind === 'money' && v !== '' && !(Number(v) >= 0)) { setError('Not a number'); setStatus('error'); return; }
    setStatus('saving'); setError('');
    try {
      const payload = field.kind === 'money' ? (v === '' ? null : Number(v)) : (field.kind === 'date' && v === '' ? null : v);
      const res = await fetch(`/api/admin/clients/${clientId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [field.key]: payload }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setError(j.error || 'Error'); setStatus('error'); return;
      }
      setSaved(v); setValue(v);
      setStatus('saved');
      setTimeout(() => setStatus('idle'), 2000);
    } catch {
      setError('Error'); setStatus('error');
    }
  }

  const input = 'w-full bg-slate-800 border border-slate-700 focus:border-slate-500 rounded-lg px-3 py-1.5 text-sm text-white outline-none disabled:opacity-50';
  return (
    <label className={`block ${field.kind === 'long' ? 'md:col-span-2' : ''}`}>
      <span className="flex items-center justify-between">
        <span className="text-xs text-slate-300 font-medium">{field.label}</span>
        {status === 'saved' && <span className="text-[11px] text-emerald-400">Saved</span>}
        {status === 'error' && <span className="text-[11px] text-red-400">{error || 'Error'}</span>}
      </span>
      <div className="mt-1 flex items-center">
        {field.kind === 'money' && <span className="text-slate-400 text-sm mr-1.5">$</span>}
        <input
          type={field.kind === 'date' ? 'date' : 'text'}
          inputMode={field.kind === 'money' ? 'decimal' : undefined}
          value={value}
          onChange={e => { setValue(e.target.value); if (field.kind === 'date') setStatus('idle'); }}
          onBlur={save}
          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
          disabled={status === 'saving'}
          placeholder={field.kind === 'money' ? 'none' : ''}
          className={input}
        />
      </div>
      {field.hint && <span className="block text-[11px] text-slate-500 mt-1">{field.hint}</span>}
    </label>
  );
}
