'use client';

// "Reactivations & Reviews": the marketing sheet's "Google Reviews &
// Reactivations" group. Many of these clubs are ads clients too (they keep
// their own group in the table above and get a Dashboard button here); the
// rest are clients with no dashboard yet. Data: reactivation_clubs, filled by
// the marketing-sheet sync. Same search and coach filter as the table.
import { useMemo, useState } from 'react';
import { groupColorFor } from '@/lib/groupColors';
import type { ReactivationClub } from '@/lib/coach/scope';
import { openClientDashboard } from './openDashboard';
import { EmailLink, PhoneLink } from './ContactLink';

const SECTION = 'Google Reviews & Reactivations';
const blank = (s: string) => !s.trim() || /^n\/?a$/i.test(s.trim());

function StatusPill({ value }: { value: string }) {
  if (blank(value)) return <span className="text-slate-500">—</span>;
  const v = value.trim().toLowerCase();
  const cls = v === 'active' ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
    : v.startsWith('pause') ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
    : v === 'exhausted' ? 'bg-slate-500/15 text-slate-300 border-slate-500/30'
    : 'bg-blue-500/10 text-blue-300 border-blue-500/30';
  return <span className={`inline-block text-[11px] px-2 py-0.5 rounded-full border whitespace-nowrap ${cls}`}>{value.trim()}</span>;
}

/** Email over phone, stacked; one dash when both are blank. */
function ContactCell({ email, phone }: { email: string; phone: string }) {
  if (!email.trim() && !phone.trim()) return <span className="text-slate-500">—</span>;
  return (
    <span className="flex flex-col gap-0.5 max-w-[230px]">
      {email.trim() && <EmailLink value={email} />}
      {phone.trim() && <PhoneLink value={phone} />}
    </span>
  );
}

function OpenButton({ clientId }: { clientId: string }) {
  const [opening, setOpening] = useState(false);
  if (!clientId) return <span className="text-[11px] text-slate-400" title="This club has no ads dashboard yet">No dashboard</span>;
  return (
    <button type="button" disabled={opening} title="Open this club's ads dashboard as the client"
      onClick={async () => { setOpening(true); if (!(await openClientDashboard(clientId))) setOpening(false); }}
      className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-md bg-blue-600 hover:bg-blue-500 text-white disabled:opacity-50">
      {opening ? 'Opening…' : 'Dashboard'}
    </button>
  );
}

export default function ReactivationSection({ rows, search, coachFilter, open, onToggle }: {
  rows: ReactivationClub[]; search: string; coachFilter: string; open: boolean; onToggle: () => void;
}) {
  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    const coach = coachFilter.trim().toLowerCase();
    return rows.filter(r => {
      if (coach && !r.coachName.split(',').map(n => n.trim().toLowerCase()).includes(coach)) return false;
      if (!term) return true;
      return [r.name, r.coachName, r.buildStatus, r.offer, r.offerDetails, r.reactivationStatus, r.reviewsStatus, r.task, r.contacts.ownerEmail, r.contacts.gymEmail].some(v => v.toLowerCase().includes(term));
    });
  }, [rows, search, coachFilter]);

  if (rows.length === 0) return null;
  const color = groupColorFor(SECTION);
  const noDash = visible.filter(r => !r.clientId).length;
  const th = 'px-3 py-2 text-left font-medium bg-slate-900 border-b border-slate-700';
  const td = 'px-3 py-2 border-t border-slate-800/70 align-top';

  return (
    <section aria-labelledby="reactivation-h" className="border border-slate-800 rounded-xl overflow-hidden bg-slate-950">
      <button type="button" onClick={onToggle} aria-expanded={open}
        className="w-full flex items-stretch text-left" style={{ background: `linear-gradient(${color.tint}, ${color.tint}), rgb(2 6 23)` }}>
        <span className="w-1.5 shrink-0" style={{ backgroundColor: color.bar }} />
        <span className="flex flex-wrap items-center gap-2 px-3 py-2.5">
          <svg className={`w-3.5 h-3.5 text-slate-400 transition-transform ${open ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7" />
          </svg>
          <span id="reactivation-h" className="font-semibold text-sm" style={{ color: color.bar }}>Reactivations &amp; Reviews</span>
          <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded-full text-slate-900" style={{ backgroundColor: color.bar }}>{visible.length}</span>
          {noDash > 0 && <span className="text-[11px] text-slate-400">{noDash} without an ads dashboard</span>}
        </span>
      </button>
      {open && (
        <div className="coach-scroll overflow-x-auto">
          <table className="w-full min-w-[1500px] text-sm border-separate border-spacing-0">
            <thead className="text-[11px] uppercase tracking-wider text-slate-400">
              <tr>
                <th scope="col" className={th}>Club</th>
                <th scope="col" className={th}>Coach</th>
                <th scope="col" className={th}>Build status</th>
                <th scope="col" className={th}>Marketing offer (coach)</th>
                <th scope="col" className={th}>Reactivations</th>
                <th scope="col" className={th}>Reviews</th>
                <th scope="col" className={th}>Task</th>
                <th scope="col" className={th}>Owner contact</th>
                <th scope="col" className={th}>Gym contact</th>
                <th scope="col" className={`${th} text-right`}>Dashboard</th>
              </tr>
            </thead>
            <tbody className="text-xs text-slate-300">
              {visible.length === 0 && (
                <tr><td colSpan={10} className="px-3 py-6 text-center text-slate-500">No reactivation or reviews clubs match{search ? ` “${search}”` : ''}.</td></tr>
              )}
              {visible.map(r => (
                <tr key={r.name} className="hover:bg-slate-900">
                  <td className={`${td} text-sm text-slate-100`}>{r.name}</td>
                  <td className={td}>{r.coachName || <span className="text-slate-500">—</span>}</td>
                  <td className={td}>{r.buildStatus || <span className="text-slate-500">—</span>}</td>
                  <td className={td}>
                    {blank(r.offer) ? <span className="text-slate-500">—</span>
                      : /^unique offer/i.test(r.offer.trim()) && r.offerDetails ? r.offerDetails : r.offer}
                  </td>
                  <td className={td}><StatusPill value={r.reactivationStatus} /></td>
                  <td className={td}><StatusPill value={r.reviewsStatus} /></td>
                  <td className={td}>{r.task || <span className="text-slate-500">—</span>}</td>
                  <td className={td}><ContactCell email={r.contacts.ownerEmail} phone={r.contacts.ownerPhone} /></td>
                  <td className={td}><ContactCell email={r.contacts.gymEmail} phone={r.contacts.gymPhone} /></td>
                  <td className={`${td} text-right`}><OpenButton clientId={r.clientId} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
