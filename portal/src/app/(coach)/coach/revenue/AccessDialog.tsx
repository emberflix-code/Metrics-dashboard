'use client';

// Superadmin-only: who sees the Revenue page, person by person. Saves on pick.
import { useEffect, useRef, useState } from 'react';
import type { RevenueAccess, RevenuePerson } from '@/lib/revenue/access';
import s from './revenue.module.css';

const ROLE: Record<RevenuePerson['role'], string> = { admin: 'Admin', coach: 'Coach', marketer: 'Marketer' };
const LABEL: Record<RevenueAccess | 'none', string> = { none: 'No access', own: 'Their own clients', company: 'Whole company' };
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

export default function AccessDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [people, setPeople] = useState<RevenuePerson[] | null>(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    call().then(setPeople).catch(e => setMsg({ ok: false, text: e.message }));
  }, []);

  async function call(body?: { userId: string; access: RevenueAccess | null }): Promise<RevenuePerson[]> {
    const r = await fetch('/api/coach/revenue/access', body ? { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'That didn’t work. Try again.');
    return j.people;
  }
  async function pick(p: RevenuePerson, v: string) {
    setBusy(p.id); setMsg(null);
    try {
      setPeople(await call({ userId: p.id, access: v === 'none' ? null : v as RevenueAccess }));
      setMsg({ ok: true, text: `Saved. ${p.email}: ${LABEL[v as RevenueAccess | 'none'].toLowerCase()}.` });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'That didn’t save.' });
    } finally { setBusy(''); }
  }

  return (
    <dialog ref={ref} className={s.dialog} aria-labelledby="rev-access-title" onClose={onClose} onClick={e => { if (e.target === ref.current) ref.current.close(); }}>
      <div className={s.dialogBody}>
        <div className={s.head} style={{ marginBottom: 0 }}>
          <div>
            <h2 id="rev-access-title" className={s.h2}>Who can see Revenue</h2>
            <p className={s.muted}>This list also opens the Coach’s Weekly Scorecard. Changes save right away. Clients never see either page.</p>
          </div>
          <button type="button" className={s.btn} onClick={() => ref.current?.close()}>Close</button>
        </div>
        {msg && <p role="status" className={msg.ok ? s.good : s.bad}>{msg.text}</p>}
        {!people ? !msg && <p className={s.muted}>Loading…</p> : (
          <div>
            {people.map(p => (
              <div key={p.id} className={s.person}>
                <div className={s.who}>
                  <p>{p.email}</p>
                  <p className={s.muted}>
                    {p.superadmin ? 'Superadmin' : ROLE[p.role]}{p.coachName && `, ${p.coachName}`}
                    {p.access && !p.superadmin && p.updatedAt && ` · given ${day(p.updatedAt)}${p.updatedBy ? ` by ${p.updatedBy}` : ''}`}
                  </p>
                  {!p.canOpen && !p.superadmin && <p className={`${s.muted} ${p.access ? s.bad : ''}`}>Needs the “Coach board” permission in Users &amp; Access first.</p>}
                </div>
                {p.superadmin ? <span className={s.muted}>Always sees everything</span> : (
                  <select className={s.select} value={p.access ?? 'none'} disabled={busy === p.id || (!p.canOpen && !p.access)} aria-label={`What ${p.email} can see`} onChange={e => void pick(p, e.target.value)}>
                    <option value="none">{LABEL.none}</option>
                    {(p.role === 'coach' && p.coachName || p.access === 'own') && <option value="own">{LABEL.own}</option>}
                    <option value="company">{LABEL.company}</option>
                  </select>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </dialog>
  );
}
