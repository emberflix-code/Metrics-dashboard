'use client';

import { useState } from 'react';

// ChatGPT Ads API key for this client's ChatGPT Ads tab. Write-only: the key is
// stored encrypted and never sent back to the browser. The ad account is read
// from the key on the next nightly sync, so the tab fills in after that.
export default function ChatgptAdsConfigForm({ clientId, hasKey, accountId }: { clientId: string; hasKey: boolean; accountId: string }) {
  const [key, setKey] = useState('');
  const [connected, setConnected] = useState(hasKey);
  const [acct, setAcct] = useState(accountId);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [error, setError] = useState('');

  async function send(body: Record<string, unknown>, after: () => void) {
    setStatus('saving'); setError('');
    try {
      const res = await fetch(`/api/admin/clients/${clientId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setError(j.error || 'Error'); setStatus('error'); return;
      }
      after();
      setStatus('saved');
      setTimeout(() => setStatus('idle'), 2000);
    } catch {
      setError('Error'); setStatus('error');
    }
  }

  const save = () => { const k = key.trim(); if (k) send({ chatgpt_ads_key: k }, () => { setKey(''); setConnected(true); setAcct(''); }); };
  const clear = () => {
    if (!confirm('Remove the ChatGPT Ads key? The ChatGPT Ads tab disappears from this client\'s dashboard.')) return;
    send({ chatgpt_ads_key_clear: true }, () => { setConnected(false); setAcct(''); });
  };

  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-400">
        {connected
          ? <>Connected{acct ? <> · ad account <span className="font-mono text-slate-300">{acct}</span></> : ' · the ad account is filled in by the next nightly sync'}</>
          : 'Not connected. The ChatGPT Ads tab only shows once a key is saved and synced.'}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="password"
          autoComplete="off"
          value={key}
          onChange={e => setKey(e.target.value)}
          placeholder={connected ? 'Paste a new key to replace the current one' : 'Paste the ChatGPT Ads API key'}
          className="flex-1 min-w-[240px] bg-slate-800 border border-slate-700 focus:border-slate-500 rounded-lg px-3 py-1.5 text-sm text-white outline-none"
        />
        <button type="button" onClick={save} disabled={!key.trim() || status === 'saving'}
          className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-sm text-white disabled:opacity-50">Save key</button>
        {connected && (
          <button type="button" onClick={clear} disabled={status === 'saving'}
            className="px-3 py-1.5 rounded-lg border border-slate-700 hover:border-red-500/50 text-sm text-slate-300 hover:text-red-300 disabled:opacity-50">Remove</button>
        )}
        {status === 'saved' && <span className="text-xs text-emerald-400">Saved</span>}
        {status === 'error' && <span className="text-xs text-red-400">{error || 'Error'}</span>}
      </div>
    </div>
  );
}
