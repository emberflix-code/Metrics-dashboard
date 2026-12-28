'use client';

// Superadmins only: who checks, whose work needs no check, and the daily "QA checks not done yet" email (lib/qaReminder.ts).
import { useCallback, useEffect, useState } from 'react';
import type { QaReminderSettings } from '@/lib/qaReminder';
import { fmtEt } from './logUi';

interface Preview { pending: number; leftOut: { omega: number; unmatched: number }; to: string[]; cc: string[]; skipped: string[]; subject: string; text: string }
interface Person { id: string; email: string; checker: boolean; exempt: boolean }
const API = '/api/marketer/log/qa/reminder';

export default function QaReminderPanel({ onSaved }: { onSaved: () => void }) {
  const [people, setPeople] = useState<Person[]>([]);
  const [savedPeople, setSavedPeople] = useState('');
  const [saved, setSaved] = useState<QaReminderSettings | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [form, setForm] = useState({ enabled: false, sendTime: '16:00', weekdaysOnly: true, cc: '', includeOmega: true, includeUnmatched: false, issueCc: false });
  const [open, setOpen] = useState(false);
  const [showMail, setShowMail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(API, { cache: 'no-store' });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
    const s: QaReminderSettings = j.settings;
    setSaved(s); setPreview(j.preview); setPeople(j.people); setSavedPeople(JSON.stringify(j.people));
    setForm({ enabled: s.enabled, sendTime: s.sendTime, weekdaysOnly: s.weekdaysOnly, cc: s.cc.join(', '), includeOmega: s.includeOmega, includeUnmatched: s.includeUnmatched, issueCc: s.issueCc });
  }, []);
  useEffect(() => { load().catch(e => setMsg({ ok: false, text: e.message })); }, [load]);

  async function run(method: 'PUT' | 'POST') {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(API, method === 'PUT'
        ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...form, checkerIds: people.filter(p => p.checker).map(p => p.id), exemptIds: people.filter(p => p.exempt).map(p => p.id), cc: form.cc.split(/[\s,;]+/).filter(Boolean) }) }
        : { method });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      await load();
      if (method === 'PUT') onSaved();
      setMsg({ ok: true, text: method === 'PUT' ? 'Saved.' : j.result });
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); }
    finally { setBusy(false); }
  }

  const dirty = !!saved && (JSON.stringify(people) !== savedPeople || form.enabled !== saved.enabled || form.sendTime !== saved.sendTime || form.weekdaysOnly !== saved.weekdaysOnly
    || form.includeOmega !== saved.includeOmega || form.includeUnmatched !== saved.includeUnmatched || form.issueCc !== saved.issueCc
    || form.cc.split(/[\s,;]+/).filter(Boolean).join() !== saved.cc.join());
  const time = saved && new Date(`2000-01-01T${saved.sendTime}:00`).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const input = 'rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs text-white';

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 text-xs text-slate-300">
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} className="flex w-full flex-wrap items-center gap-2 text-left">
        <span className="text-slate-400">{open ? '▾' : '▸'}</span>
        <span className="font-semibold text-white">QA settings &amp; email reminder</span>
        {saved && <span className={saved.enabled ? 'text-emerald-300' : 'text-slate-500'}>{saved.enabled ? `Reminder on · ${time} ET${saved.weekdaysOnly ? ', Mon–Fri' : ', every day'}` : 'Reminder off'}</span>}
        <span className="ml-auto text-[11px] text-slate-500">Superadmins only</span>
      </button>
      {open && (
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap gap-x-10 gap-y-3">
            {([['checker', 'Who checks', 'They get the reminder.'], ['exempt', 'No check needed for', 'Their changes stay out of the checking queue and the reminder.']] as const).map(([k, title, hint]) => (
              <fieldset key={k}>
                <legend className="font-semibold text-white">{title}</legend>
                <p className="mb-1 text-[11px] text-slate-500">{hint}</p>
                {people.map(p => (
                  <label key={p.id} className="flex items-center gap-2 py-0.5">
                    <input type="checkbox" checked={p[k]} onChange={e => setPeople(ps => ps.map(x => (x.id === p.id ? { ...x, [k]: e.target.checked } : x)))} /> {p.email}
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
          <p className="border-t border-slate-800 pt-3 text-slate-400">Emails the people who check when today&apos;s changes (Eastern time) are still unchecked. It reads the latest changes from Meta first. Nothing is sent when everything is checked, and changes made after the send time aren&apos;t covered.</p>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2"><input type="checkbox" checked={form.enabled} onChange={e => setForm(f => ({ ...f, enabled: e.target.checked }))} /> Send automatically</label>
            <label className="flex items-center gap-2">at <input type="time" value={form.sendTime} onChange={e => setForm(f => ({ ...f, sendTime: e.target.value }))} className={`${input} [color-scheme:dark]`} /> ET</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={form.weekdaysOnly} onChange={e => setForm(f => ({ ...f, weekdaysOnly: e.target.checked }))} /> Monday to Friday only</label>
          </div>
          <fieldset className="flex flex-wrap items-center gap-4">
            <legend className="float-left mr-4 font-semibold text-white">Also include in the email</legend>
            <label className="flex items-center gap-2"><input type="checkbox" checked={form.includeOmega} onChange={e => setForm(f => ({ ...f, includeOmega: e.target.checked }))} /> Omega</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={form.includeUnmatched} onChange={e => setForm(f => ({ ...f, includeUnmatched: e.target.checked }))} /> Other changes with no matching client</label>
          </fieldset>
          <label className="block">CC
            <input value={form.cc} onChange={e => setForm(f => ({ ...f, cc: e.target.value }))} placeholder="name@company.com, …" className={`${input} mt-1 block w-full max-w-xl`} />
          </label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={form.issueCc} onChange={e => setForm(f => ({ ...f, issueCc: e.target.checked }))} /> CC them on issue emails too <span className="text-slate-500">(raising an issue always emails the marketer who made the change)</span></label>
          {preview && (
            <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-2.5">
              {preview.pending
                ? <>Unchecked today, as of the last refresh from Meta: <b className="text-amber-200">{preview.pending}</b>. Goes to {preview.to.join(', ') || <span className="text-red-300">no one: none of the checkers can receive it</span>}.</>
                : <span className="text-emerald-300">No unchecked changes today{preview.leftOut.omega + preview.leftOut.unmatched > 0 && ' in what the email covers'}, as of the last refresh from Meta.</span>}
              {(preview.leftOut.omega > 0 || preview.leftOut.unmatched > 0) && <div className="mt-1 text-slate-400">Unchecked but not in the email: {[preview.leftOut.omega && `Omega ${preview.leftOut.omega}`, preview.leftOut.unmatched && `no matching client ${preview.leftOut.unmatched}`].filter(Boolean).join(', ')}.</div>}
              {preview.skipped.length > 0 && <div className="mt-1 text-amber-300">Not a real inbox, skipped: {preview.skipped.join(', ')}. Add a contact email for them.</div>}
              {preview.pending > 0 && <button type="button" onClick={() => setShowMail(s => !s)} className="mt-1 block text-blue-300 hover:underline">{showMail ? 'Hide email' : 'Preview email'}</button>}
              {showMail && preview.pending > 0 && <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words font-sans text-slate-300">Subject: {preview.subject}{'\n\n'}{preview.text}</pre>}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" disabled={busy || !dirty} onClick={() => run('PUT')} className="rounded-lg bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-500 disabled:opacity-50">Save</button>
            <button type="button" disabled={busy || dirty || !preview} title={dirty ? 'Save your changes first' : undefined}
              onClick={() => { if (preview && window.confirm(`Read today’s latest changes from Meta (up to 2 minutes), then email the people who check if any are unchecked?\n\nCC: ${preview.cc.join(', ') || 'none'}`)) run('POST'); }}
              className="rounded-lg border border-slate-600 px-3 py-1.5 text-slate-200 hover:bg-slate-800 disabled:opacity-50">{busy ? 'Working…' : 'Check and send now'}</button>
            {saved?.lastRunAt && <span className="text-[11px] text-slate-500">Last run {fmtEt(saved.lastRunAt)} ET: {saved.lastResult}</span>}
          </div>
        </div>
      )}
      {msg && <p role="status" className={`mt-2 ${msg.ok ? 'text-emerald-300' : 'text-red-300'}`}>{msg.text}</p>}
    </div>
  );
}
