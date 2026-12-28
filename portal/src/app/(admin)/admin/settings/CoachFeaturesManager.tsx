'use client';

// Superadmin-only: who sees each new coach board feature. Saves on click.
import { useEffect, useState } from 'react';
import { AUDIENCES, AUDIENCE_LABEL, COACH_FEATURES, type Audience, type CoachFeature } from '@/lib/coachFeatureList';

interface Setting { key: CoachFeature; audience: Audience; updatedBy: string; updatedAt: string | null }

const HINT: Record<Audience, string> = {
  off: 'Hidden from everyone.',
  superadmin: 'Only superadmins see it, to try it out first. Also when viewing as a coach.',
  admins: 'Admins and other staff with coach board access. Coaches don’t see it.',
  everyone: 'Everyone with coach board access, coaches included.',
};

export default function CoachFeaturesManager() {
  const [features, setFeatures] = useState<Setting[] | null>(null);
  const [busy, setBusy] = useState<CoachFeature | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    fetch('/api/admin/settings/coach-features', { cache: 'no-store' })
      .then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || 'Couldn’t load the features.'); setFeatures(d.features); })
      .catch(e => setMsg({ ok: false, text: e.message }));
  }, []);

  async function choose(key: CoachFeature, audience: Audience) {
    setBusy(key); setMsg(null);
    try {
      const r = await fetch('/api/admin/settings/coach-features', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, audience }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Couldn’t save.');
      setFeatures(d.features);
      setMsg({ ok: true, text: `${COACH_FEATURES[key].label}: ${AUDIENCE_LABEL[audience]}. Coaches see the change when their board next loads.` });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Couldn’t save.' });
    } finally {
      setBusy(null);
    }
  }

  if (!features) return <p className="text-sm text-slate-400">{msg?.text ?? 'Loading…'}</p>;
  const byKey = new Map(features.map(f => [f.key, f]));

  return (
    <div className="space-y-3">
      {features.map(f => {
        const meta = COACH_FEATURES[f.key];
        const parent = meta.requires ? byKey.get(meta.requires) : undefined;
        return (
          <div key={f.key} className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <div className="flex flex-wrap items-start gap-x-4 gap-y-1">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-white">{meta.label}</p>
                <p className="text-xs text-slate-400 mt-0.5">{meta.description}</p>
              </div>
            </div>
            <div role="radiogroup" aria-label={`Who sees ${meta.label}`} className="mt-3 inline-flex flex-wrap rounded-lg border border-slate-700 bg-slate-950 p-0.5">
              {AUDIENCES.map(a => {
                const on = f.audience === a;
                return (
                  <button key={a} type="button" role="radio" aria-checked={on} disabled={busy === f.key}
                    onClick={() => !on && choose(f.key, a)}
                    className={`px-3 py-1.5 text-xs rounded-md transition-colors disabled:opacity-60 ${on
                      ? a === 'off' ? 'bg-slate-700 text-white' : 'bg-emerald-600 text-white'
                      : 'text-slate-300 hover:text-white hover:bg-slate-800'}`}>
                    {AUDIENCE_LABEL[a]}
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-slate-500 mt-2">
              {HINT[f.audience]}
              {parent && parent.audience !== 'everyone' && f.audience !== 'off' && ` Only shown where ${COACH_FEATURES[parent.key].label} is shown too.`}
              {f.updatedAt ? ` · Last changed by ${f.updatedBy || 'unknown'}, ${new Date(f.updatedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : ' · Default (never changed)'}
            </p>
          </div>
        );
      })}
      {msg && <p role="status" className={`text-xs ${msg.ok ? 'text-emerald-300' : 'text-red-300'}`}>{msg.text}</p>}
    </div>
  );
}
