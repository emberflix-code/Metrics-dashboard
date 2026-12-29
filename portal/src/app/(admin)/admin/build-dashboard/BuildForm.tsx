'use client';

import { useEffect, useState } from 'react';
import type { AccountOption, BuildClub } from '@/lib/dashboardBuild';
import { DATE_KEYS, DETAIL_KEYS, DETAIL_LABEL } from '@/lib/dashboardBuildRules';

const input = 'w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500';
const linkCls = 'text-blue-300 hover:text-blue-200 underline underline-offset-2';
type Preview = { total: number; names: string[]; alsoOn: string[] };

function Box({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="bg-slate-900 border border-slate-800 rounded-xl p-5"><h2 className="text-base font-bold text-white mb-4">{title}</h2>{children}</section>;
}
function Field({ id, label, hint, children }: { id: string; label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return <div><label htmlFor={id} className="block text-xs font-medium text-slate-300 mb-1.5">{label}</label>{children}{hint && <p className="mt-1 text-xs text-slate-400">{hint}</p>}</div>;
}

export default function BuildForm({ club, accounts, googleAccounts }: { club: BuildClub; accounts: AccountOption[]; googleAccounts: string[] }) {
  const [name, setName] = useState(club.name);
  const [login, setLogin] = useState(club.login);
  const [details, setDetails] = useState(club.details);
  const [picked, setPicked] = useState<string[]>(club.accounts);
  const [filter, setFilter] = useState(club.filter);
  const [googleId, setGoogleId] = useState('');
  const [googleFilter, setGoogleFilter] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [existing, setExisting] = useState('');

  // What the filter would show, from the last sync. A wrong filter shows another club's campaigns.
  useEffect(() => {
    setPreview(null);
    if (!picked.length || !filter.trim()) return;
    const ac = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/admin/build-dashboard/campaigns?accounts=${picked.join(',')}&filter=${encodeURIComponent(filter)}`, { signal: ac.signal })
        .then(r => (r.ok ? r.json() : null)).then(j => { if (!ac.signal.aborted) setPreview(j); }).catch(() => {});
    }, 400);
    return () => { clearTimeout(t); ac.abort(); };
  }, [picked, filter]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true); setError(''); setExisting('');
    try {
      const r = await fetch('/api/admin/build-dashboard', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, login, accounts: picked, filter, googleId, googleFilter, ...details }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok) { window.location.href = `/admin/clients/${j.id}/connect-ghl?new=1`; return; }
      setError(j.error || 'The dashboard wasn’t created. Try again.'); setExisting(j.existing?.id || '');
    } catch { setError('The dashboard wasn’t created. Check your connection and try again.'); }
    setSaving(false);
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      {club.similar.length > 0 && <p className="text-sm text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-lg px-4 py-3">Similar name here: {club.similar.map((s, i) => <span key={s.id}>{i > 0 && ', '}<a className="underline" href={`/admin/clients/${s.id}`}>{s.name}</a></span>)}. If it’s the same club, rename one side instead of building a second dashboard.</p>}

      <Box title="Client and login">
        <div className="grid gap-4 md:grid-cols-2">
          <Field id="b-name" label="Client name" hint="Keep it the same as on monday, so the two stay matched."><input id="b-name" required maxLength={200} className={input} value={name} onChange={e => setName(e.target.value)} /></Field>
          <Field id="b-login" label="Login email" hint="No password is set and no email is sent. Send the login from the client page when it’s ready."><input id="b-login" required type="email" className={input} value={login} onChange={e => setLogin(e.target.value)} /></Field>
        </div>
      </Box>

      <Box title="Meta ads">
        <fieldset>
          <legend className="text-xs font-medium text-slate-300 mb-1.5">Ad accounts</legend>
          <div className="grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
            {accounts.map(a => (
              <label key={a.id} className="flex items-start gap-2 text-sm text-slate-300 cursor-pointer">
                <input type="checkbox" className="mt-1" checked={picked.includes(a.id)} onChange={e => setPicked(p => (e.target.checked ? [...p, a.id] : p.filter(x => x !== a.id)))} />
                <span>{a.name || 'Ad account'} <span className="text-xs text-slate-400 tabular-nums">{a.id} · {a.clients} client{a.clients === 1 ? '' : 's'}</span></span>
              </label>
            ))}
          </div>
          {!picked.length && <p className="mt-2 text-xs text-amber-300">None picked{club.google ? '. Fine for a Google-only client.' : ': monday doesn’t name one. You can build now and add it later, but the dashboard stays empty until then.'}</p>}
        </fieldset>
        <div className="mt-4">
          <Field id="b-filter" label="Campaign filter" hint="Only campaigns with this text in their name are shown. Separate more than one with |."><input id="b-filter" className={input} value={filter} onChange={e => setFilter(e.target.value)} /></Field>
          {preview && (preview.total === 0
            ? <p className="mt-2 text-xs text-amber-300">No campaign matches yet. That’s normal before launch: the campaign name has to contain this text exactly.</p>
            : <div className="mt-2 text-xs text-slate-300"><p>Shows {preview.total} campaign{preview.total === 1 ? '' : 's'}:</p><ul className="mt-1 list-disc pl-5 space-y-0.5 text-slate-400">{preview.names.map(n => <li key={n} className="break-words">{n}</li>)}{preview.total > preview.names.length && <li>and {preview.total - preview.names.length} more</li>}</ul></div>)}
          {preview && preview.alsoOn.length > 0 && <p role="alert" className="mt-2 text-xs text-red-300">Some of these already show on {preview.alsoOn.slice(0, 5).join(', ')}{preview.alsoOn.length > 5 && ` and ${preview.alsoOn.length - 5} more`}. Make the filter more exact, or this client will see another club’s campaigns.</p>}
        </div>
      </Box>

      <Box title="Google Ads (only if they run it)">
        <div className="grid gap-4 md:grid-cols-2">
          <Field id="b-gid" label="Customer ID"><input id="b-gid" className={input} list="b-gids" placeholder="642-518-1243" value={googleId} onChange={e => setGoogleId(e.target.value)} /><datalist id="b-gids">{googleAccounts.map(g => <option key={g} value={g} />)}</datalist></Field>
          <Field id="b-gf" label="Google campaign filter"><input id="b-gf" className={input} value={googleFilter} onChange={e => setGoogleFilter(e.target.value)} /></Field>
        </div>
      </Box>

      <Box title="Client details">
        <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
          {DETAIL_KEYS.map(k => (
            <Field key={k} id={`b-${k}`} label={DETAIL_LABEL[k]}>
              <input id={`b-${k}`} type={DATE_KEYS.includes(k) ? 'date' : 'text'} placeholder={DATE_KEYS.includes(k) ? undefined : 'Empty on monday'} className={input} value={details[k]} onChange={e => setDetails(d => ({ ...d, [k]: e.target.value }))} />
            </Field>
          ))}
        </div>
      </Box>

      {error && <p role="alert" className="text-sm text-red-300 bg-red-500/10 border border-red-500/20 rounded-lg px-4 py-3">{error}{existing && <> <a className={linkCls} href={`/admin/clients/${existing}`}>Open it</a></>}</p>}
      <div className="flex flex-wrap items-center gap-4">
        <button type="submit" disabled={saving} className="px-5 py-2.5 text-sm font-semibold bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg">{saving ? 'Building…' : 'Build and connect GHL'}</button>
        <p className="text-xs text-slate-400">Adds it to the client list. Connecting GHL is the next step, and you can skip it.</p>
      </div>
    </form>
  );
}
