'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PeopleList, Person } from '@/lib/fulfillmentSheet/people';
import { PROOF_HELP, PROOF_LABEL, type ProofKind } from '@/lib/fulfillmentSheet/proof';
import { parseDay } from '@/lib/coach/dateRange';
import { EmailLink, PhoneLink } from '../_components/ContactLink';

// The people behind a number on the sheet: who they are, when, and what shows
// they came from our ads. Names come from GHL, on open.

export interface PeopleAsk {
  clientId: string; club: string; google: boolean;
  what: 'leads' | 'bookings' | 'sps'; by: 'week' | 'made';
  /** "Leads", "Calls", "Bookings" or "SPS", and the days it covers. */
  title: string; days: string;
  /** Opened from the ad-leads number, not from everyone's. */
  onlyOurs: boolean;
  /** Leads only: the count typed on monday, for all of the club's rows. */
  typed: number | null;
}

const PROOF_TONE: Record<ProofKind, string> = {
  campaign: 'text-emerald-300', google: 'text-emerald-300', form: 'text-sky-300', click: 'text-sky-300', page: 'text-sky-300', tag: 'text-amber-300', other: 'text-slate-400',
};
const STATUS: Record<string, string> = { confirmed: 'Confirmed', showed: 'Showed', noshow: 'No-show', cancelled: 'Cancelled', invalid: 'Invalid', new: 'New', booked: 'Booked' };
const STATUS_TONE: Record<string, string> = { showed: 'text-emerald-300', noshow: 'text-red-300', cancelled: 'text-amber-300' };
const num = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
const dayText = (d: string) => parseDay(d).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
const th = 'px-3 py-2 text-left font-medium text-slate-400 whitespace-nowrap';
const td = 'px-3 py-2.5 align-top';

function ProofCell({ p }: { p: Person }) {
  return (
    <div title={PROOF_HELP[p.proof.kind]} className="max-w-[340px]">
      <span className={`font-medium ${PROOF_TONE[p.proof.kind]}`}>{PROOF_LABEL[p.proof.kind]}</span>
      {p.proof.detail ? <span className="block break-words text-xs text-slate-400">{p.proof.detail}</span>
        : (p.proof.kind === 'form' || p.proof.kind === 'click') && <span className="block text-xs text-slate-500">campaign not recorded</span>}
    </div>
  );
}

/** "12 our campaign · 1 our ad form": how well the ad leads are proven. */
function ProofSummary({ people }: { people: Person[] }) {
  const kinds: ProofKind[] = ['campaign', 'google', 'form', 'click', 'page', 'tag'];
  const has = kinds.map(k => [k, people.filter(p => p.ours && p.proof.kind === k).length] as const).filter(([, n]) => n);
  if (!has.length) return null;
  return (
    <p className="text-sm text-slate-400">How we know: {has.map(([k, n], i) => (
      <span key={k} title={PROOF_HELP[k]}>{i > 0 && ' · '}<span className={`font-semibold tabular-nums ${PROOF_TONE[k]}`}>{n}</span> {PROOF_LABEL[k].toLowerCase().replace('google ads', 'Google Ads')}</span>
    ))}</p>
  );
}

function Campaigns({ list, google }: { list: PeopleList; google: boolean }) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-300">GHL has no leads for this club, so there are no names to show. These are the leads {list.platform} counted for each of its campaigns.</p>
      {list.sheetLeads !== null && <p className="text-sm text-slate-400">The club’s leads sheet has <span className="font-semibold text-white">{num(list.sheetLeads)}</span> on these days. Its dashboard uses that number.</p>}
      {!list.campaigns?.length ? <p className="text-sm text-slate-400">No {google ? 'Google Ads' : 'Facebook'} campaigns ran on these days.</p> : (
        <div className="overflow-x-auto rounded-lg border border-slate-800">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-slate-800"><th className={th}>Campaign</th><th className={`${th} text-right`}>Spend</th><th className={`${th} text-right`}>Leads</th></tr></thead>
            <tbody>{list.campaigns.map((c, i) => (
              <tr key={i} className="border-b border-slate-800/60 last:border-0"><td className={`${td} break-words text-slate-200`}>{c.name}</td><td className={`${td} text-right tabular-nums text-slate-300`}>${c.spend.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td><td className={`${td} text-right tabular-nums font-semibold text-white`}>{num(c.leads)}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function PeopleModal({ ask, figuresDay, onClose }: { ask: PeopleAsk; figuresDay: string; onClose: () => void }) {
  const [list, setList] = useState<PeopleList | null>(null);
  const [error, setError] = useState('');
  const [tries, setTries] = useState(0);
  const [onlyOurs, setOnlyOurs] = useState(ask.onlyOurs);
  const close = useRef<HTMLButtonElement>(null);
  const { clientId, google, what, by } = ask;

  useEffect(() => {
    const from = document.activeElement as HTMLElement | null;
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); from?.focus?.(); };
  }, [onClose]);

  useEffect(() => {
    let live = true;
    setList(null); setError('');
    fetch('/api/coach/fulfillment-sheet/people', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId, google, what, by, figuresDay }) })
      .then(async r => { const j = await r.json().catch(() => ({})); if (!live) return; if (r.ok) setList(j as PeopleList); else setError(j.error || 'The list couldn’t be loaded.'); })
      .catch(() => { if (live) setError('Could not reach the server.'); });
    return () => { live = false; };
  }, [clientId, google, what, by, figuresDay, tries]);

  const leads = what === 'leads';
  const ours = list?.people.filter(p => p.ours) ?? [], rest = list?.people.filter(p => !p.ours) ?? [];
  // Bookings: our ads, or everyone. Leads: the counted ones, or the tagged ones that aren't counted.
  const shown = onlyOurs ? ours : leads ? rest : list?.people ?? [];
  const gap = leads && ask.typed !== null && list && !list.campaigns ? Math.round((ask.typed - ours.length) * 100) / 100 : 0;
  const pill = (on: boolean) => `px-3 py-1.5 text-sm rounded-md transition-colors ${on ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'}`;

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="fixed inset-0 z-[250] bg-black/60 flex items-center justify-center p-4" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="people-title" className="bg-slate-950 border border-slate-800 rounded-xl shadow-2xl w-full max-w-[980px] max-h-[90vh] flex flex-col">
        <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3 border-b border-slate-800">
          <div className="min-w-0">
            <h2 id="people-title" className="text-base font-semibold text-white">{ask.club}{google && ' · Google Ads'}</h2>
            <p className="text-sm text-slate-400">{ask.title}, {ask.days}</p>
          </div>
          <button ref={close} type="button" onClick={onClose} className="shrink-0 rounded px-2 text-2xl leading-none text-slate-400 hover:text-white" aria-label="Close">×</button>
        </div>
        <div className="overflow-y-auto px-5 py-4 space-y-3 coach-scroll">
          {!list && !error && <p role="status" className="py-10 text-center text-sm text-slate-400"><span className="mr-2 inline-block h-3 w-3 animate-pulse rounded-full bg-blue-500 align-middle" />{leads ? 'Reading the leads from GHL. This can take up to 20 seconds…' : 'Loading…'}</p>}
          {error && <p role="alert" className="text-sm text-red-200">{error} <button type="button" onClick={() => setTries(n => n + 1)} className="ml-1 underline hover:text-white">Try again</button></p>}
          {list?.campaigns && <Campaigns list={list} google={google} />}
          {list && !list.campaigns && <>
            {leads && ask.typed !== null && (
              <p className="text-sm text-slate-300">Typed on monday: <span className="font-semibold text-white tabular-nums">{num(ask.typed)}</span> · From our ads in GHL: <span className="font-semibold text-white tabular-nums">{ours.length}</span>
                {gap !== 0 && <span className="ml-2 text-amber-300">{gap > 0 ? `monday has ${num(gap)} more` : `GHL has ${num(-gap)} more`}</span>}</p>
            )}
            <ProofSummary people={list.people} />
            {(!leads || rest.length > 0) && (
              <div role="group" aria-label="Who to list" className="inline-flex flex-wrap gap-1 rounded-lg border border-slate-800 bg-slate-900 p-1">
                <button type="button" aria-pressed={onlyOurs} onClick={() => setOnlyOurs(true)} className={pill(onlyOurs)}>From our ads <span className="tabular-nums text-slate-400">{ours.length}</span></button>
                <button type="button" aria-pressed={!onlyOurs} onClick={() => setOnlyOurs(false)} className={pill(!onlyOurs)}>{leads ? 'Tagged but not counted' : 'Everyone'} <span className="tabular-nums text-slate-400">{leads ? rest.length : list.people.length}</span></button>
              </div>
            )}
            {!shown.length ? <p className="text-sm text-slate-400">Nobody here on these days.</p> : (
              <div className="overflow-x-auto rounded-lg border border-slate-800">
                <table className="w-full min-w-[720px] text-sm">
                  <thead><tr className="border-b border-slate-800"><th className={th}>Name</th><th className={th}>{leads ? 'Came in' : 'Appointment'}</th><th className={th}>From our ads?</th><th className={th}><span className="sr-only">GHL</span></th></tr></thead>
                  <tbody>{shown.map((p, i) => (
                    <tr key={i} className="border-b border-slate-800/60 last:border-0">
                      <td className={`${td} max-w-[260px]`}>
                        <span className="font-medium text-slate-100">{p.name}</span>
                        {p.email && <span className="block text-xs"><EmailLink value={p.email} /></span>}
                        {p.phone && <span className="block text-xs"><PhoneLink value={p.phone} /></span>}
                      </td>
                      <td className={`${td} whitespace-nowrap text-slate-300`}>
                        {p.day && dayText(p.day)}
                        {p.appointments?.map((a, k) => (
                          <div key={k} className={k ? 'mt-2' : ''} title={a.calendar}>{a.when} <span className={`text-xs ${STATUS_TONE[a.status] || 'text-slate-400'}`}>{STATUS[a.status] || a.status}</span>
                            {a.booked && <span className="block text-xs text-slate-500">booked {a.booked}</span>}</div>
                        ))}
                      </td>
                      <td className={td}><ProofCell p={p} /></td>
                      <td className={`${td} text-right`}>{p.ghlUrl && <a href={p.ghlUrl} target="_blank" rel="noopener noreferrer" aria-label={`Open ${p.name} in GHL`} className="whitespace-nowrap text-xs text-blue-300 hover:text-blue-200">Open in GHL</a>}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
            <p className="text-xs text-slate-500">
              {list.copiedAt ? `From our copy of the club’s GHL made ${new Date(list.copiedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.` : 'Read live from GHL, with the same rule as the dashboards’ GHL Leads card.'}
              {list.blocked > 0 && ` ${list.blocked} contact${list.blocked === 1 ? '' : 's'} with 5 or more appointments left out as blocked-off time.`}
            </p>
          </>}
        </div>
      </div>
    </div>,
    document.body);
}
