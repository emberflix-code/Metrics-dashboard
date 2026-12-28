'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { OnlineRow, EventRow, PersonRow, FlagEventRow } from '@/lib/activity';

const REFRESH_MS = 5_000;

interface Data { online: (OnlineRow & { flagged10m: number })[]; events: EventRow[]; people: PersonRow[]; flags: FlagEventRow[] }

const REASON: Record<string, { title: string; help: string }> = {
  staff_client_only: {
    title: 'Pulled client Meta data directly',
    help: 'Called a Meta data address only the client dashboard uses. No staff page does this. It was refused with a fake Meta rate-limit and got no data.',
  },
  unknown_address: {
    title: 'Guessed an address that doesn’t exist',
    help: 'Called an /api address the app doesn’t have. The app never does this, so something was guessing.',
  },
  permission_denied: {
    title: 'Tried an action this login isn’t allowed',
    help: 'Called an admin action outside this login’s permissions. The admin pages hide these, so a person clicking can’t reach them.',
  },
};

const AI_HELP = 'The app’s own pages never send these requests, so they came from something else running in this person’s browser — an AI assistant, a browser extension or a script — not from clicking around.';

interface Burst { key: string; email: string; role: string; start: string; end: string; rows: FlagEventRow[] }

/** Same person, gaps of 30s or less = one burst. Newest burst first; rows oldest→newest inside. */
function toBursts(flags: FlagEventRow[]): Burst[] {
  const byPerson = new Map<string, FlagEventRow[]>();
  for (const f of flags) { const a = byPerson.get(f.email) ?? []; a.push(f); byPerson.set(f.email, a); }
  const out: Burst[] = [];
  for (const [email, list] of Array.from(byPerson)) {
    const sorted = [...list].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
    let cur: Burst | null = null;
    for (const f of sorted) {
      const t = new Date(f.at).getTime();
      if (!cur || t - new Date(cur.end).getTime() > 30_000) {
        cur = { key: `${email}|${f.id}`, email, role: f.role, start: f.at, end: f.at, rows: [] };
        out.push(cur);
      }
      cur.rows.push(f);
      cur.end = f.at;
    }
  }
  return out.sort((a, b) => new Date(b.end).getTime() - new Date(a.end).getTime());
}

function span(a: string, b: string): string {
  const s = Math.round((new Date(b).getTime() - new Date(a).getTime()) / 1000);
  if (s < 1) return 'under a second';
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

function AiTag() {
  return (
    <span title={AI_HELP} className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-red-500/20 text-red-300 border border-red-500/30 whitespace-nowrap">
      🤖 looks like AI / automated
    </span>
  );
}

function FlagsSection({ flags, onPick }: { flags: FlagEventRow[]; onPick: (e: string) => void }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const bursts = toBursts(flags);
  if (bursts.length === 0) return null;
  return (
    <section>
      <h2 className="text-sm font-semibold text-red-300 mb-1 flex items-center gap-2">
        Requests the app didn’t make <AiTag />
        <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-red-500/15 text-red-300">{flags.length}</span>
      </h2>
      <p className="text-xs text-slate-400 mb-2 max-w-3xl">{AI_HELP} Every request is listed, retries included, with exactly what the browser was shown. Last 30 days.</p>
      <div className="space-y-2">
        {bursts.map(b => {
          const first = b.rows[0];
          const isOpen = open[b.key] ?? false;
          const paths = new Map<string, number>();
          for (const r of b.rows) paths.set(`${r.method} ${r.path}`, (paths.get(`${r.method} ${r.path}`) ?? 0) + 1);
          const shown = new Map<string, number>();
          for (const r of b.rows) shown.set(`${r.shownStatus} · ${r.shownMessage}`, (shown.get(`${r.shownStatus} · ${r.shownMessage}`) ?? 0) + 1);
          const reasons = Array.from(new Set(b.rows.map(r => r.reason)));
          return (
            <div key={b.key} className="bg-red-950/30 border border-red-500/25 rounded-xl">
              <button type="button" onClick={() => setOpen(o => ({ ...o, [b.key]: !isOpen }))} className="w-full text-left px-4 py-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-mono text-xs text-slate-300" title={new Date(b.start).toLocaleString()}>{when(b.start)}</span>
                  <span role="link" tabIndex={0} onClick={e => { e.stopPropagation(); onPick(b.email); }} onKeyDown={e => { if (e.key === 'Enter') { e.stopPropagation(); onPick(b.email); } }}
                    className="text-white hover:text-blue-300 font-medium cursor-pointer" title="Show only this person">{b.email}</span>
                  <AiTag />
                  <span className="text-sm text-red-200 font-semibold">{b.rows.length} request{b.rows.length === 1 ? '' : 's'} in {span(b.start, b.end)}</span>
                  <span className="ml-auto text-xs text-blue-300">{isOpen ? 'Hide requests ▲' : 'Show every request ▼'}</span>
                </div>
                <div className="mt-1.5 grid gap-1 text-xs text-slate-300 md:grid-cols-2">
                  <div><span className="text-slate-500">What it did: </span>{reasons.map(r => REASON[r]?.title ?? r).join('; ')}</div>
                  <div><span className="text-slate-500">Page open at the time: </span>{first.onPageLabel ?? 'none (no app page open)'}</div>
                  <div><span className="text-slate-500">Addresses: </span>{Array.from(paths).map(([p, n]) => `${p}${n > 1 ? ` ×${n}` : ''}`).join(', ')}</div>
                  <div><span className="text-slate-500">What it was shown: </span>{Array.from(shown).map(([m, n]) => `${m}${n > 1 ? ` ×${n}` : ''}`).join(', ')}</div>
                  <div><span className="text-slate-500">From: </span>{first.place ?? '—'} · <span className="font-mono">{first.ip ?? ''}</span>{first.dataCenter ? ' · cloud server' : ''}</div>
                  <div><span className="text-slate-500">Device: </span>{first.device}</div>
                </div>
                <div className="mt-1 text-[11px] text-slate-500">{reasons.map(r => REASON[r]?.help).filter(Boolean).join(' ')}</div>
              </button>
              {isOpen && (
                <div className="border-t border-red-500/20 overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left uppercase tracking-wider text-slate-500">
                        <th className="px-4 py-1.5 font-semibold">#</th>
                        <th className="px-4 py-1.5 font-semibold">Time</th>
                        <th className="px-4 py-1.5 font-semibold">Address called</th>
                        <th className="px-4 py-1.5 font-semibold">Ad account asked for</th>
                        <th className="px-4 py-1.5 font-semibold">Shown to the browser</th>
                      </tr>
                    </thead>
                    <tbody>
                      {b.rows.map((r, i) => (
                        <tr key={r.id} className="border-t border-red-500/10">
                          <td className="px-4 py-1 text-slate-500">{i + 1}</td>
                          <td className="px-4 py-1 font-mono text-slate-300 whitespace-nowrap">{new Date(r.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}</td>
                          <td className="px-4 py-1 font-mono text-slate-200">{r.method} {r.path}</td>
                          <td className="px-4 py-1 font-mono text-slate-400">{r.accountId ?? '—'}</td>
                          <td className="px-4 py-1 font-mono text-red-200">{r.shownStatus} · {r.shownMessage}{r.source !== 'live' ? <span className="ml-2 text-slate-500 font-sans">(from request logs)</span> : null}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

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
  const [show, setShow] = useState<'all' | 'pages' | 'saves'>('all');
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
  const events = (data?.events ?? []).filter(r => !(hideMe && !person && mine(r)) && (show === 'all' || (show === 'saves') === !!r.change));
  const people = data?.people ?? [];
  const flags = (data?.flags ?? []).filter(f => !(hideMe && !person && f.email === viewerEmail));

  return (
    <div className="mt-5 space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <select value={person} onChange={e => setPerson(e.target.value)}
          className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-sm text-white max-w-xs">
          <option value="">Everyone</option>
          {people.map(p => <option key={p.email} value={p.email}>{p.email} ({[p.views || !p.saves ? `${p.views} pages` : '', p.saves ? `${p.saves} saved change${p.saves === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ')}, 7 days)</option>)}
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

      <FlagsSection flags={flags} onPick={setPerson} />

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
                  <td className="px-4 py-2.5 max-w-[260px]">
                    <Who {...r} onPick={setPerson} />
                    {r.flagged10m > 0 && (
                      <div className="mt-1 flex items-center gap-1.5"><AiTag /><span className="text-[11px] text-red-300">{r.flagged10m} request{r.flagged10m === 1 ? '' : 's'} in the last 10 min</span></div>
                    )}
                  </td>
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
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <h2 className="text-sm font-semibold text-white">
            {person ? `What ${person} did` : 'Pages opened and changes saved'} <span className="text-xs font-normal text-slate-500">(newest first, last 300)</span>
          </h2>
          <div className="inline-flex rounded-lg border border-slate-700 p-0.5 bg-slate-900" role="group" aria-label="Show">
            {([['all', 'All'], ['pages', 'Pages'], ['saves', 'Saved changes']] as const).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={show === k} onClick={() => setShow(k)} className={`px-3 py-1 text-xs rounded-md ${show === k ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'}`}>{l}</button>
            ))}
          </div>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-800/40 text-left text-xs uppercase tracking-wider text-slate-400">
                <th className="px-4 py-2.5 font-semibold">When</th>
                <th className="px-4 py-2.5 font-semibold">Person</th>
                <th className="px-4 py-2.5 font-semibold">Page or change</th>
                <th className="px-4 py-2.5 font-semibold">Location (approx.) / IP</th>
                <th className="px-4 py-2.5 font-semibold">Device</th>
              </tr>
            </thead>
            <tbody>
              {data && events.length === 0 && <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-500">Nothing to show yet.</td></tr>}
              {events.map(e => (
                <tr key={e.id} className="border-b border-slate-800/50 align-top">
                  <td className="px-4 py-2 font-mono text-xs text-slate-300 whitespace-nowrap" title={new Date(e.at).toLocaleString()}>{when(e.at)}</td>
                  <td className="px-4 py-2 max-w-[260px]"><Who {...e} onPick={setPerson} /></td>
                  <td className="px-4 py-2">
                    {e.change ? (
                      <div className="text-slate-200 break-words">
                        <span className="mr-2 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300">Saved</span>
                        <span className="inline-block first-letter:uppercase">{e.change}</span>
                      </div>
                    ) : <>
                      <div className="text-slate-200">{e.page}</div>
                      <div className="font-mono text-[11px] text-slate-600">{e.path}</div>
                    </>}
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
