'use client';

import { useCallback, useEffect, useState } from 'react';
import type { ClientCheck, Gap, MissingClub } from '@/lib/clientCheck';

const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (d: string) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '');
const linkCls = 'text-blue-300 hover:text-blue-200 underline underline-offset-2';

function Section({ title, help, count, tone, empty, children }: { title: string; help: string; count: number; tone: 'red' | 'amber' | 'slate'; empty: string; children: React.ReactNode }) {
  const chip = !count ? 'bg-emerald-500/15 text-emerald-300' : { red: 'bg-red-500/15 text-red-300', amber: 'bg-amber-500/15 text-amber-300', slate: 'bg-slate-700/60 text-slate-300' }[tone];
  return (
    <section className="bg-slate-900 border border-slate-800 rounded-xl p-5">
      <h2 className="text-base font-bold text-white flex items-center gap-2">{title}<span className={`text-xs font-semibold px-2 py-0.5 rounded-full tabular-nums ${chip}`}>{count}</span></h2>
      <p className="text-sm text-slate-400 mt-0.5">{help}</p>
      {count ? <ul className="mt-3 divide-y divide-slate-800">{children}</ul> : <p className="mt-3 text-sm text-emerald-300">{empty}</p>}
    </section>
  );
}

function MissingRow({ c, canCreate, canBuild }: { c: MissingClub; canCreate: boolean; canBuild: boolean }) {
  return (
    <li className="py-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
      <div className="min-w-0">
        <p className="text-sm font-medium text-slate-100">{c.name}</p>
        <p className="text-xs text-slate-400 mt-0.5">{[c.status, c.group !== c.status && c.group, c.spend > 0 && `${money(c.spend)} spend on monday`, c.launch && `launch ${day(c.launch)}`].filter(Boolean).join(' · ')}</p>
        {!c.inactive && c.similar.length > 0 && (
          <p className="text-xs text-slate-400 mt-1">Similar name here: {c.similar.map((s, i) => <span key={s.id}>{i > 0 && ', '}<a className={linkCls} href={`/admin/clients/${s.id}`}>{s.name}</a></span>)}. If it’s the same club, make the names match.</p>
        )}
      </div>
      {canBuild ? <a className="px-3 py-1.5 text-sm font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded-lg" href={`/admin/build-dashboard?club=${c.itemId}`}>{c.inactive ? 'Turn it on' : 'Build dashboard'}</a> : c.inactive
        ? <a className={`text-sm ${linkCls}`} href={`/admin/clients/${c.inactive.id}`}>Open its inactive dashboard</a>
        : canCreate && <a className={`text-sm ${linkCls}`} href={`/admin/clients/new?name=${encodeURIComponent(c.name)}`}>Create dashboard</a>}
    </li>
  );
}

/** guided: GHL opens Connect GHL, and details (coach…) open with monday's values ready to copy. */
function FixLink({ id, gap, guided }: { id: string; gap: Gap; guided: boolean }) {
  const [href, label] = guided && gap.text === 'GHL isn’t connected' ? [`/admin/clients/${id}/connect-ghl`, 'Connect GHL']
    : guided && gap.section === 'details' ? [`/admin/clients/${id}?sync=monday#details`, 'Sync from monday'] : [`/admin/clients/${id}#${gap.section}`, 'Fix'];
  return <a className={linkCls} href={href}>{label}</a>;
}

export default function ClientCheckView({ canCreate, canBuild, canConnect }: { canCreate: boolean; canBuild: boolean; canConnect: boolean }) {
  const [data, setData] = useState<ClientCheck | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const run = useCallback(async () => {
    setBusy(true); setError('');
    try {
      const r = await fetch('/api/admin/client-check');
      const j = await r.json();
      if (r.ok) setData(j); else setError(j.error || 'The check didn’t finish. Try again.');
    } catch { setError('The check didn’t finish. Try again.'); }
    setBusy(false);
  }, []);
  useEffect(() => { void run(); }, [run]);

  return (
    <div className="p-6">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-white">Client check</h1>
            <p className="text-sm text-slate-400 mt-0.5">Active clients on monday.com compared with the dashboards here. It only checks: nothing is changed on either side.</p>
          </div>
          <div className="flex items-center gap-3">
            {data && <span className="text-xs text-slate-400">Checked {new Date(data.checkedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>}
            <button type="button" onClick={() => void run()} disabled={busy} className="px-4 py-2 text-sm font-semibold bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg">{busy ? 'Checking…' : 'Sync with monday'}</button>
          </div>
        </div>

        {error && <p role="alert" className="text-sm text-red-300 bg-red-500/10 border border-red-500/20 rounded-lg px-4 py-3">{error}{/token/i.test(error) && <> <a className={linkCls} href="/admin/settings#monday">Open Settings</a></>}</p>}
        {!data && !error && <p className="text-sm text-slate-400">Reading monday.com…</p>}

        {data && (
          <div className={`space-y-5 ${busy ? 'opacity-60' : ''}`} aria-busy={busy}>
            <dl className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {([['Active on monday', data.mondayActive], ['Active dashboards', data.dashboards], ['Fully set up', data.complete]] as const).map(([k, v]) => (
                <div key={k} className="bg-slate-900 border border-slate-800 rounded-xl px-5 py-4">
                  <dt className="text-xs text-slate-400">{k}</dt><dd className="text-2xl font-bold text-white tabular-nums mt-0.5">{v}</dd>
                </div>
              ))}
            </dl>

            <Section title="No dashboard yet" count={data.missing.length} tone="red" help="Active on monday, with no active dashboard here." empty="Every active client on monday has a dashboard.">
              {data.missing.map((c, i) => <MissingRow key={i} c={c} canCreate={canCreate} canBuild={canBuild} />)}
            </Section>

            <Section title="Dashboard not fully set up" count={data.gaps.length} tone="amber" help="Red items stop the dashboard from showing its numbers. The rest still need filling in." empty="Every active client’s dashboard is fully set up.">
              {data.gaps.map(c => (
                <li key={c.id} className="py-3">
                  <a className="text-sm font-medium text-slate-100 hover:text-white underline-offset-2 hover:underline" href={`/admin/clients/${c.id}`}>{c.name}</a>
                  <ul className="mt-1 space-y-1">
                    {c.gaps.map(g => (
                      <li key={g.text} className="text-xs flex items-start gap-2">
                        <span aria-hidden="true" className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${g.level === 'must' ? 'bg-red-400' : 'bg-slate-500'}`} />
                        <span className={g.level === 'must' ? 'text-red-300' : 'text-slate-400'}>{g.text}. <FixLink id={c.id} gap={g} guided={canConnect} /></span>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </Section>

            <Section title="Dashboard on, not active on monday" count={data.unlisted.length} tone="amber" help="Active here, but off or missing on monday. Check which side is right before turning anything off." empty="Every active dashboard is active on monday.">
              {data.unlisted.map(c => (
                <li key={c.id} className="py-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <a className="text-sm font-medium text-slate-100 hover:text-white underline-offset-2 hover:underline" href={`/admin/clients/${c.id}`}>{c.name}</a>
                  <span className="text-xs text-slate-400">{c.status} · {c.spend > 0 ? `${money(c.spend)} spent in the last 14 days` : 'no spend in the last 14 days'}</span>
                </li>
              ))}
            </Section>

            <Section title="Launching soon, no dashboard yet" count={data.upcoming.length} tone="slate" help="“Not Ready To Go Live” on monday. Build these before their launch date." empty="Every club getting ready to launch has a dashboard.">
              {data.upcoming.map((c, i) => <MissingRow key={i} c={c} canCreate={canCreate} canBuild={canBuild} />)}
            </Section>
            {data.skipped.length > 0 && <p className="text-xs text-slate-400">Left out, because Omega clubs don’t get their own dashboard: {data.skipped.join(', ')}.</p>}
          </div>
        )}
      </div>
    </div>
  );
}
