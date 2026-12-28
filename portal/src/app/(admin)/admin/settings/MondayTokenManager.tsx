'use client';

import { useCallback, useEffect, useState } from 'react';

interface Status { connected: boolean; accountName?: string; userName?: string; updatedBy?: string; updatedAt?: string }
const URL = '/api/admin/settings/monday';

export default function MondayTokenManager() {
  const [status, setStatus] = useState<Status | null>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);

  const reload = useCallback(async () => {
    try {
      const r = await fetch(URL);
      if (!r.ok) throw new Error();
      setStatus(await r.json());
    } catch { setMsg({ text: 'Could not load the monday.com connection.', bad: true }); }
  }, []);
  useEffect(() => { void reload(); }, [reload]);

  async function send(method: 'POST' | 'DELETE') {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(URL, method === 'POST'
        ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ access_token: token.trim() }) }
        : { method });
      const j = await r.json();
      if (!r.ok) setMsg({ text: j.error || 'That didn’t work.', bad: true });
      else { setToken(''); setMsg({ text: method === 'POST' ? 'Checked with monday.com and saved.' : 'Removed.' }); await reload(); }
    } catch { setMsg({ text: 'That didn’t work. Try again.', bad: true }); }
    setBusy(false);
  }

  if (!status) return <p className="text-sm text-slate-400">{msg?.text || 'Loading…'}</p>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className={`inline-block w-2 h-2 rounded-full ${status.connected ? 'bg-emerald-500' : 'bg-slate-600'}`} />
        <span className="text-slate-300">{status.connected ? `Connected to ${status.accountName || 'monday.com'} as ${status.userName}` : 'Not connected'}</span>
        {status.connected && status.updatedAt && <span className="text-slate-500">— saved {new Date(status.updatedAt).toLocaleString()}{status.updatedBy ? ` by ${status.updatedBy}` : ''}</span>}
      </div>
      <p className="text-xs text-slate-500">
        In monday.com: click your picture → <strong className="text-slate-400">Developers</strong> → <strong className="text-slate-400">API token</strong> → copy. The token can do anything that person can, so treat it like their password. It is stored encrypted, never shown again, and this app only reads with it. Making a new token in monday.com stops the old one, so paste the new one here right after.
      </p>
      <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); if (token.trim()) void send('POST'); }}>
        <input type="password" autoComplete="off" aria-label="monday.com API token" value={token} onChange={e => setToken(e.target.value)}
          placeholder={status.connected ? 'Paste a new token to replace it' : 'Paste the API token'}
          className="flex-1 min-w-[220px] bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder:text-slate-600" />
        <button type="submit" disabled={busy || !token.trim()} className="px-4 py-2 text-sm font-semibold bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg">{busy ? 'Checking…' : 'Save'}</button>
        {status.connected && <button type="button" disabled={busy} onClick={() => { if (confirm('Remove the monday.com token? The Fulfillment sheet page stops working until a new one is saved.')) void send('DELETE'); }}
          className="px-4 py-2 text-sm text-slate-300 hover:text-white border border-slate-700 hover:border-slate-500 rounded-lg">Remove</button>}
      </form>
      {msg && <p role="status" className={`text-xs ${msg.bad ? 'text-red-300' : 'text-emerald-300'}`}>{msg.text}</p>}
    </div>
  );
}
