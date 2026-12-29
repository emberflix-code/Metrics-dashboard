'use client';

import { useState } from 'react';
import type { GhlConnectionCheck } from '@/lib/ghlConnection';
import { ghlIntegrationsUrl, ghlLocationId } from '@/lib/dashboardBuildRules';
import PillTagInput from '../PillTagInput';

const card = 'bg-slate-900 border border-slate-800 rounded-xl p-5';
const input = 'w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 font-mono';
const linkCls = 'text-blue-300 hover:text-blue-200 underline underline-offset-2';
const SCOPES = ['View Contacts', 'View Calendars', 'View Calendar Events', 'View Forms', 'View Locations'];

interface Props { clientId: string; clientName: string; hasToken: boolean; location: string; tag: string; leadsSource: string; built: boolean; noAccess: boolean; alloyOpsId: string | null }

export default function ConnectGhl({ clientId, clientName, hasToken, location, tag, leadsSource, built, noAccess, alloyOpsId }: Props) {
  const [place, setPlace] = useState(location);
  const [token, setToken] = useState('');
  const [leadsTag, setLeadsTag] = useState(tag);
  const [useGhl, setUseGhl] = useState(true);
  const [check, setCheck] = useState<GhlConnectionCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const id = ghlLocationId(place);
  const warnings = check ? [
    check.nameMatches === false && `This GHL account is “${check.ghlName}”${check.ghlPlace && ` in ${check.ghlPlace}`}. Is that really ${clientName}?`,
    check.others.length > 0 && `${check.others.map(o => o.name + (o.active ? '' : ' (off)')).join(', ')} already uses this GHL account. Both dashboards would count the same leads.`,
    check.missing.length > 0 && `The token is missing: ${check.missing.join(', ')}. In GHL, edit the integration and tick ${check.missing.length === 1 ? 'it' : 'them'}, then check again.`,
  ].filter((w): w is string => !!w) : [];

  async function save(locationId: string) {
    const body: Record<string, unknown> = { ghl_location_id: locationId, ghl_leads_tag: leadsTag.trim() };
    if (token.trim()) body.ghl_token = token.trim();
    if (useGhl) body.leads_source = 'ghl';
    const r = await fetch(`/api/admin/clients/${clientId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) { setError((await r.json().catch(() => null))?.error || 'Not saved. Try again.'); return; }
    setToken(''); setDone(true);
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const r = await fetch(`/api/admin/clients/${clientId}/ghl-check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: token.trim(), locationId: place }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setCheck(null); setError(j.error || 'GHL couldn’t be checked. Try again.'); }
      else { setCheck(j); if (j.nameMatches !== false && !j.others.length && !j.missing.length) await save(j.locationId); }
    } catch { setError('GHL couldn’t be checked. Check your connection and try again.'); }
    setBusy(false);
  }
  async function connectAnyway() { setBusy(true); setError(''); try { await save(check!.locationId); } catch { setError('Not saved. Try again.'); } setBusy(false); }
  const edited = () => { setCheck(null); setError(''); };

  return (
    <div className="p-6">
      <div className="max-w-2xl mx-auto space-y-5">
        <div>
          <a href={`/admin/clients/${clientId}`} className="text-sm text-slate-400 hover:text-white">← {clientName}</a>
          <h1 className="text-xl font-bold text-white mt-1">Connect GHL</h1>
          <p className="text-sm text-slate-400 mt-0.5">Lets {clientName}’s dashboard count leads and bookings from GoHighLevel.</p>
        </div>

        {built && <div className="text-sm text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-4 py-3">
          {clientName} is on the client list. Connect GHL now, or <a className="underline" href={`/admin/clients/${clientId}`}>skip to the client page</a>.
          {alloyOpsId && <p className="mt-1 text-slate-300">Once its leads sheet tab exists, <a className={linkCls} href={`/admin/clients/${alloyOpsId}#leads`}>add the tab to Alloy Ops</a> so it’s counted there too.</p>}
        </div>}
        {noAccess && <p className="text-sm text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-lg px-4 py-3">We normally don’t have GHL access for this brand, so you can probably skip this step.</p>}

        {done ? (
          <div className={card} role="status">
            <h2 className="text-base font-bold text-white">Connected{check?.ghlName && ` to ${check.ghlName}`}</h2>
            <ul className="mt-2 list-disc pl-5 space-y-1 text-sm text-slate-300">
              <li>{useGhl ? 'Leads on the dashboard now come from GHL.' : 'Leads still come from the same place as before.'}</li>
              <li>Bookings appear after tonight’s copy from GHL.</li>
              <li>Next: <a className={linkCls} href={`/admin/clients/${clientId}#leads`}>confirm the booking calendar</a>.</li>
            </ul>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-5">
            <section className={card}>
              <h2 className="text-base font-bold text-white">1. Find the club in GHL</h2>
              <label htmlFor="g-loc" className="block text-xs font-medium text-slate-300 mt-3 mb-1.5">GHL link or Location ID</label>
              <input id="g-loc" required className={input} value={place} onChange={e => { setPlace(e.target.value); edited(); }} placeholder="https://app.gohighlevel.com/v2/location/…" autoComplete="off" />
              <p className="mt-1 text-xs text-slate-400">Open the club’s account in GHL and copy the address of the page.{place.trim() && !id && <span className="text-amber-300"> No Location ID found in that yet.</span>}</p>
              <a href={id ? ghlIntegrationsUrl(id) : 'https://app.gohighlevel.com/'} target="_blank" rel="noopener noreferrer" className="mt-3 inline-block px-4 py-2 text-sm font-semibold border border-blue-500/50 text-blue-200 hover:bg-blue-500/10 rounded-lg">{id ? 'Open this club’s Private Integrations' : 'Open GHL'} (new tab)</a>
            </section>

            <section className={card}>
              <h2 className="text-base font-bold text-white">2. Create the token in GHL</h2>
              <p className="mt-2 text-sm text-slate-300">In the club’s account: Settings → Private Integrations → Create New Integration. Name it “GMN Dashboard” and tick these:</p>
              <ul className="mt-2 flex flex-wrap gap-2">{SCOPES.map(s => <li key={s} className={`text-xs px-2 py-1 rounded border ${check?.missing.includes(s) ? 'border-red-500/50 text-red-300' : 'border-slate-700 text-slate-200'}`}>{s}</li>)}</ul>
              <p className="mt-2 text-xs text-slate-400">They’re all view-only: the dashboard never changes anything in GHL. GHL may show the token only once, so copy it straight away.</p>
            </section>

            <section className={card}>
              <h2 className="text-base font-bold text-white">3. Paste it here</h2>
              <label htmlFor="g-token" className="block text-xs font-medium text-slate-300 mt-3 mb-1.5">Token {hasToken && <span className="font-normal text-slate-400">(one is saved; leave blank to keep it)</span>}</label>
              <input id="g-token" type="password" required={!hasToken} className={input} value={token} onChange={e => { setToken(e.target.value); edited(); }} placeholder="pit-…" autoComplete="off" />
              <p className="block text-xs font-medium text-slate-300 mt-4 mb-1.5">Leads Tag</p>
              <PillTagInput value={leadsTag} onChange={setLeadsTag} placeholder="new ad lead" />
              <p className="mt-1 text-xs text-slate-400">Only people with this exact tag count as our ad leads and paid bookings.</p>
              <label className="mt-4 flex items-start gap-2 text-sm text-slate-300 cursor-pointer"><input type="checkbox" className="mt-1" checked={useGhl} onChange={e => setUseGhl(e.target.checked)} /><span>Count leads from GHL{leadsSource !== 'ghl' && <span className="text-slate-400"> (now: {leadsSource === 'sheet' ? 'the leads sheet' : 'Meta'})</span>}</span></label>
            </section>

            {error && <p role="alert" className="text-sm text-red-300 bg-red-500/10 border border-red-500/20 rounded-lg px-4 py-3">{error}</p>}
            {warnings.length > 0 && <div role="alert" className="text-sm text-amber-200 bg-amber-500/10 border border-amber-500/20 rounded-lg px-4 py-3">
              <p className="font-semibold">Not connected yet. Please check:</p>
              <ul className="mt-1 list-disc pl-5 space-y-1">{warnings.map(w => <li key={w}>{w}</li>)}</ul>
              <button type="button" disabled={busy} onClick={() => void connectAnyway()} className="mt-2 text-sm underline underline-offset-2 disabled:opacity-50">Connect anyway</button>
            </div>}
            <button type="submit" disabled={busy || !id} className="px-5 py-2.5 text-sm font-semibold bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg">{busy ? 'Checking with GHL…' : 'Check and connect'}</button>
          </form>
        )}
        {done && check && check.unsure.length > 0 && <p className="text-xs text-slate-400">Couldn’t test: {check.unsure.join(', ')}{check.unsure.includes('View Calendar Events') && ' (needs at least one calendar in GHL)'}. If bookings stay empty tomorrow, check those boxes in GHL.</p>}
      </div>
    </div>
  );
}
