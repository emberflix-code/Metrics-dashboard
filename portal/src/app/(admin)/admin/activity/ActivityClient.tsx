'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { OnlineRow, EventRow, PersonRow } from '@/lib/activity';

const REFRESH_MS = 5_000;

interface Data { online: OnlineRow[]; events: EventRow[]; people: PersonRow[] }

function ago(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function when(iso: string): string {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })
    : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

const ROLE_STYLE: Record<string, string> = {
  admin: 'bg-violet-500/15 text-violet-300',
  marketer: 'bg-sky-500/15 text-sky-300',
  coach: 'bg-amber-500/15 text-amber-300',
  client: 'bg-slate-700/60 text-slate-300',
  staff: 'bg-violet-500/15 text-violet-300',
};

function Who({ email, role, actingEmail, clientName, onPick }: { email: string; role: string; actingEmail: string | null; clientName: string | null; onPick: (e: string) => void }) {
  const person = actingEmail ?? email;
  return (
    <div className="min-w-0">
      <button type="button" onClick={() => onPick(person)} className="text-white hover:text-blue-300 font-medium truncate max-w-full text-left" title="Show only this person">
        {person}
      </button>
      <div className="flex flex-wrap items-center gap-1 mt-0.5">
        <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${ROLE_STYLE[actingEmail ? 'staff' : role] ?? ROLE_STYLE.client}`}>
          {actingEmail ? 'staff' : role}
        </span>
        {actingEmail && <span className="text-[11px] text-slate-400">viewing as {clientName ?? email}</span>}
        {!actingEmail && role === 'client' && clientName && <span className="text-[11px] text-slate-500">{clientName}</span>}
      </div>
    </div>
  );
}

function Where({ ip, place, network, dataCenter }: { ip: string | null; place: string | null; network: string | null; dataCenter: boolean }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-slate-200">{place ?? (ip ? 'Locating…' : '—')}</div>
      <div className="font-mono text-[11px] text-slate-500 truncate" title={network ?? undefined}>
        {ip ?? ''}{network ? ` · ${network}` : ''}
      </div>
      {dataCenter && (
        <span className="mt-0.5 inline-block text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300"
          title="This IP belongs to a cloud / data-center network — usually a link preview (Slack, email) or a server, not a person at a desk.">
          cloud server
        </span>
      )}
    </div>
  );
}

export default function ActivityClient({ viewerEmail }: { viewerEmail: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [person, setPerson] = useState<string>('');
  const [hideMe, setHideMe] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const [paused, setPaused] = useState(false);
  const busy = useRef(false);

  const load = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const r = await fetch(`/api/admin/activity${person ? `?email=${encodeURIComponent(person)}` : ''}`, { cache: 'no-store' });
      if (!r.ok) throw new Error(r.status === 403 ? 'You don’t have permission to see this.' : `Couldn’t load (${r.status})`);
      setData(await r.json());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t load');
    } finally {
      busy.current = false;
      setNow(Date.now());
    }
  }, [person]);

  useEffect(() => {
    void load();
    if (paused) return;
    const id = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, REFRESH_MS);
    return () => window.clearInterval(id);
  }, [load, paused]);

  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(id); }, []);

  const mine = (r: { email: string; actingEmail: string | null }) => (r.actingEmail ?? r.email) === viewerEmail;
  const online = (data?.online ?? []).filter(r => !(hideMe && !person && mine(r)) && (!person || (r.actingEmail ?? r.email) === person));
  const events = (data?.events ?? []).filter(r => !(hideMe && !person && mine(r)));
  const people = data?.people ?? [];

  return (
    <div className="mt-5 space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <select value={person} onChange={e => setPerson(e.target.value)}
          className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-sm text-white max-w-xs">
          <option value="">Everyone</option>
          {people.map(p => <option key={p.email} value={p.email}>{p.email} ({p.views} pages, 7 days)</option>)}
          {person && !people.some(p => p.email === person) && <option value={person}>{person}</option>}
        </select>
        {person && <button type="button" onClick={() => setPerson('')} className="text-sm text-blue-300 hover:text-blue-200">Show everyone</button>}
        <label className="flex items-center gap-2 text-sm text-slate-400">
          <input type="checkbox" checked={hideMe} onChange={e => setHideMe(e.target.checked)} /> Hide my own activity
        </label>
        <button type="button" onClick={() => setPaused(p => !p)}
          className="text-sm rounded-lg border border-slate-700 px-3 py-1.5 text-slate-300 hover:text-white">
          {paused ? 'Resume live updates' : 'Pause live updates'}
        </button>
        <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
          {!paused && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />}
          {paused ? 'Paused' : 'Live'}
        </span>
        {error && <span className="text-sm text-red-400">{error}</span>}
      </div>

      <section>
        <h2 className="text-sm font-semibold text-white mb-2">
          Online now <span className="ml-1 text-xs font-semibold px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-300">{online.length}</span>
        </h2>
        <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-800/40 text-left text-xs uppercase tracking-wider text-slate-400">
                <th className="px-4 py-2.5 font-semibold">Person</th>
                <th className="px-4 py-2.5 font-semibold">On page</th>
                <th className="px-4 py-2.5 font-semibold">On it for</th>
                <th className="px-4 py-2.5 font-semibold">Online for</th>
                <th className="px-4 py-2.5 font-semibold">Location (approx.) / IP</th>
                <th className="px-4 py-2.5 font-semibold">Device</th>
              </tr>
            </thead>
            <tbody>
              {!data && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>}
              {data && online.length === 0 && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-500">Nobody is online right now.</td></tr>}
              {online.map(r => (
                <tr key={`${r.email}|${r.actingEmail}|${r.ip}`} className="border-b border-slate-800/50">
                  <td className="px-4 py-2.5 max-w-[260px]"><Who {...r} onPick={setPerson} /></td>
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-blue-400 animate-pulse shrink-0" />
                      <span className="text-slate-200">{r.page}</span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-600 mt-0.5 ml-3.5">{r.path}</div>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-300">{ago(r.pathSince, now)}</td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-400">{ago(r.firstSeen, now)}</td>
                  <td className="px-4 py-2.5 max-w-[260px]"><Where {...r} /></td>
                  <td className="px-4 py-2.5 text-xs text-slate-400">{r.device}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2 className="text-sm font-semibold text-white mb-2">
          {person ? `Pages opened by ${person}` : 'Pages opened'} <span className="text-xs font-normal text-slate-500">(newest first, last 300)</span>
        </h2>
        <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-800/40 text-left text-xs uppercase tracking-wider text-slate-400">
                <th className="px-4 py-2.5 font-semibold">When</th>
                <th className="px-4 py-2.5 font-semibold">Person</th>
                <th className="px-4 py-2.5 font-semibold">Page</th>
                <th className="px-4 py-2.5 font-semibold">Location (approx.) / IP</th>
                <th className="px-4 py-2.5 font-semibold">Device</th>
              </tr>
            </thead>
            <tbody>
              {data && events.length === 0 && <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-500">No pages opened yet.</td></tr>}
              {events.map(e => (
                <tr key={e.id} className="border-b border-slate-800/50 align-top">
                  <td className="px-4 py-2 font-mono text-xs text-slate-300 whitespace-nowrap" title={new Date(e.at).toLocaleString()}>{when(e.at)}</td>
                  <td className="px-4 py-2 max-w-[260px]"><Who {...e} onPick={setPerson} /></td>
                  <td className="px-4 py-2">
                    <div className="text-slate-200">{e.page}</div>
                    <div className="font-mono text-[11px] text-slate-600">{e.path}</div>
                  </td>
                  <td className="px-4 py-2 max-w-[260px]"><Where {...e} /></td>
                  <td className="px-4 py-2 text-xs text-slate-400 whitespace-nowrap">{e.device}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
