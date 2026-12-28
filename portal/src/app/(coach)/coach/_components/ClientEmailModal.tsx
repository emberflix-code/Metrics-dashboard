'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { openSuggestions, type ClientEmail } from './ClientEmailLine';

/** Set who gets email about a client: the client's real inbox plus people to CC. */
export default function ClientEmailModal({ client, initial, onClose, onSaved }: { client: { id: string; name: string }; initial: ClientEmail; onClose: () => void; onSaved: (v: ClientEmail) => void }) {
  const [data, setData] = useState<{ loginEmail: string; loginIsInbox: boolean } | null>(null);
  const [contact, setContact] = useState('');
  const [cc, setCc] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const [suggestions, setSuggestions] = useState(initial.suggestions);
  const [asking, setAsking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const url = `/api/coach/clients/${client.id}/email`;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    let live = true;
    fetch(url, { cache: 'no-store' }).then(async r => {
      const d = await r.json().catch(() => ({}));
      if (!live) return;
      if (!r.ok) { setMsg({ ok: false, text: d.error || 'Couldn’t load the emails.' }); return; }
      setData(d); setContact(d.contactEmail); setCc(d.cc);
    }).catch(() => { if (live) setMsg({ ok: false, text: 'Couldn’t load the emails.' }); });
    // Adds what GHL knows to the sheet's emails; optional, so a failure is silent.
    fetch(`${url}/suggestions`, { cache: 'no-store' }).then(r => r.ok ? r.json() : null)
      .then(d => { if (live && d) setSuggestions(d.suggestions); }).catch(() => {}).finally(() => { if (live) setAsking(false); });
    return () => { live = false; };
  }, [url]);

  const withDraft = () => Array.from(new Set([...cc, ...draft.split(/[\s,;]+/).map(x => x.trim().toLowerCase()).filter(Boolean)]));
  const addDraft = () => { setCc(withDraft()); setDraft(''); };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      // Include an address typed but not "added" yet.
      const res = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contactEmail: contact, cc: withDraft() }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || `Failed (${res.status})`);
      setContact(d.contactEmail); setCc(d.cc); setDraft('');
      setMsg({ ok: true, text: 'Saved.' });
      onSaved({ main: d.main, cc: d.cc, suggestions });
    } catch (err) { setMsg({ ok: false, text: (err as Error).message }); }
    setBusy(false);
  }

  const open = openSuggestions({ main: contact.trim().toLowerCase(), cc, suggestions });
  const input = 'w-full h-10 bg-slate-950 border border-slate-700 rounded-lg px-3 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-blue-500';
  return createPortal(
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <form onSubmit={save} role="dialog" aria-modal="true" aria-labelledby="client-email-title" className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-slate-900 border border-slate-700 rounded-xl p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="client-email-title" className="text-base font-bold text-white">Client email</h2>
            <p className="text-sm text-slate-400 break-words">{client.name}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-slate-400 hover:text-white text-xl leading-none">×</button>
        </div>
        {!data && !msg && <p className="text-sm text-slate-400">Loading…</p>}
        {data && (open.length > 0 || asking) && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 space-y-2">
            <p className="text-xs font-medium text-amber-200">Suggested: choose Main or CC, then Save</p>
            {open.map(s => (
              <div key={s.email} className="flex items-center gap-2">
                <span className="flex-1 min-w-0"><span className="block truncate text-sm text-slate-200" title={s.email}>{s.email}</span><span className="block text-[11px] text-slate-500">{s.label}</span></span>
                <button type="button" onClick={() => { setContact(s.email); setCc(cc.filter(x => x !== s.email)); }} aria-label={`Use ${s.email} as the main recipient`} className="h-8 px-2.5 text-xs rounded-lg border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10">Main</button>
                <button type="button" onClick={() => setCc([...cc, s.email])} aria-label={`CC ${s.email}`} className="h-8 px-2.5 text-xs rounded-lg border border-sky-500/40 text-sky-300 hover:bg-sky-500/10">CC</button>
              </div>
            ))}
            {asking && <p className="text-[11px] text-slate-500">Checking GHL…</p>}
          </div>
        )}
        {data && <>
          <label className="block">
            <span className="block text-xs font-medium text-slate-400 mb-1.5">Client’s email</span>
            <input className={input} type="email" autoFocus value={contact} onChange={e => setContact(e.target.value)} placeholder={data.loginIsInbox ? data.loginEmail : 'owner@theirclub.com'} />
            <span className="block text-xs text-slate-500 mt-1">
              Login details and password links go here. {data.loginIsInbox ? 'Blank = the login email.' : <>Their login, <span className="text-slate-400">{data.loginEmail}</span>, is only a username and can’t get mail.</>}
            </span>
          </label>
          <div>
            <label htmlFor="cc-draft" className="block text-xs font-medium text-slate-400 mb-1.5">CC (optional)</label>
            {cc.length > 0 && (
              <ul className="flex flex-wrap gap-1.5 mb-2">
                {cc.map(e => (
                  <li key={e} className="inline-flex items-center gap-1.5 max-w-full text-xs bg-slate-800 border border-slate-700 text-slate-200 rounded-full pl-2.5 pr-1.5 py-1">
                    <span className="truncate">{e}</span>
                    <button type="button" onClick={() => setCc(cc.filter(x => x !== e))} aria-label={`Remove ${e}`} className="text-slate-400 hover:text-white leading-none px-0.5">×</button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex gap-2">
              <input id="cc-draft" className={input} type="text" inputMode="email" value={draft} onChange={e => setDraft(e.target.value)}
                onKeyDown={e => { if ((e.key === 'Enter' || e.key === ',') && draft.trim()) { e.preventDefault(); addDraft(); } }} placeholder="manager@theirclub.com" />
              <button type="button" onClick={addDraft} disabled={!draft.trim()} className="h-10 px-3 text-sm rounded-lg border border-slate-700 text-slate-300 hover:text-white disabled:opacity-40">Add</button>
            </div>
            <span className="block text-xs text-slate-500 mt-1">They get a copy without the password link, so only the client can set the password.</span>
          </div>
        </>}
        {msg && <p role="status" className={`text-sm rounded-lg px-3 py-2 border ${msg.ok ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/20' : 'text-red-300 bg-red-500/10 border-red-500/20'}`}>{msg.text}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-9 px-4 text-sm rounded-lg text-slate-300 hover:text-white">Close</button>
          {data && <button type="submit" disabled={busy} className="h-9 px-4 text-sm font-semibold rounded-lg bg-blue-600 hover:bg-blue-500 text-white disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>}
        </div>
      </form>
    </div>, document.body);
}
