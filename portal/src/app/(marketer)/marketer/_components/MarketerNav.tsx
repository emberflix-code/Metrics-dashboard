'use client';

import { useEffect, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { signOut } from 'next-auth/react';
import { MARKETER_HOME } from '@/lib/permissions';
import { ChangePasswordButton } from '@/components/ChangePasswordButton';

interface Item { href: string; label: string; d: string; exact?: boolean }

const GROUPS: { title: string; items: Item[] }[] = [
  { title: 'Changes', items: [
    { href: '/admin/marketing-logs', label: 'Marketing logs', d: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01' },
    { href: '/admin/marketing-logs?tab=qa', label: 'QA checks', d: 'M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z' },
  ] },
  { title: 'Performance', items: [
    { href: '/marketer', label: 'Overview', exact: true, d: 'M4 13h6V4H4v9zm0 7h6v-4H4v4zm10 0h6v-9h-6v9zm0-16v4h6V4h-6z' },
    { href: '/marketer/alerts', label: 'Alerts', d: 'M15 17h5l-1.4-1.4A2 2 0 0118 14.2V11a6 6 0 10-12 0v3.2c0 .5-.2 1-.6 1.4L4 17h5m6 0a3 3 0 11-6 0' },
  ] },
  { title: 'Creative', items: [
    { href: '/marketer/assets', label: 'Assets', d: 'M4 16l4.6-4.6a2 2 0 012.8 0L16 16m-2-2l1.6-1.6a2 2 0 012.8 0L20 14M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z' },
    { href: '/marketer/fatigue', label: 'Fatigue', d: 'M13 17h8m0 0V9m0 8l-8-8-4 4-6-6' },
    { href: '/marketer/offers', label: 'Offers', d: 'M7 7h.01M7 3h5c.5 0 1 .2 1.4.6l7 7a2 2 0 010 2.8l-7 7a2 2 0 01-2.8 0l-7-7A2 2 0 013 12V7a4 4 0 014-4z' },
  ] },
  { title: 'Setup', items: [
    { href: '/marketer/targeting', label: 'Targeting', d: 'M17.7 16.7L13.4 21a2 2 0 01-2.8 0l-4.3-4.3a8 8 0 1111.4 0zM15 11a3 3 0 11-6 0 3 3 0 016 0z' },
  ] },
];
const COACH: Item = { href: '/coach', label: 'Coach board', d: 'M3 10h18M3 14h18M10 3v18M5 21h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v14a2 2 0 002 2z' };
const FULFILLMENT: Item = { href: '/coach/gmn-fulfillment', label: 'GMN Fulfillment dashboard', d: 'M4 20V10m5 10V4m5 16v-7m5 7V8' };
const SHEET: Item = { href: '/coach/fulfillment-sheet', label: 'Fulfillment sheet', d: 'M4 6h16M4 10h16M4 14h10M4 18h10m4-3v6m-3-3h6' };
const ADMIN: Item = { href: '/admin', label: 'Admin', d: 'M10 19l-7-7m0 0l7-7m-7 7h18' };

// The date range (and the live toggle) follow the marketer from page to page
// instead of every page resetting to the 30-day default. Page-specific
// filters (client, offer, sort…) are deliberately not carried over.
const CARRIED_PARAMS = ['preset', 'since', 'until', 'live'];

/** Left side panel of the marketer area (top bar + slide-out menu on small screens). */
export default function MarketerNav({ email, showCoach = false, showSheet = false, showFulfillment = false, showAdmin = false }: { email: string; showCoach?: boolean; showSheet?: boolean; showFulfillment?: boolean; showAdmin?: boolean }) {
  const pathname = usePathname() || '';
  const searchParams = useSearchParams();
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(false); }, [pathname]);

  const carried = new URLSearchParams();
  for (const k of CARRIED_PARAMS) {
    const v = searchParams.get(k);
    if (v) carried.set(k, v);
  }
  const qs = carried.toString();

  const link = (it: Item) => {
    // Marketing logs and QA checks are two tabs of one page.
    const [path, query] = it.href.split('?');
    const active = path === '/admin/marketing-logs' ? pathname === path && (searchParams.get('tab') === 'qa') === !!query
      : it.exact ? pathname === path : pathname.startsWith(path);
    return (
      <a key={it.href} href={qs && it.href.startsWith('/marketer') ? `${it.href}?${qs}` : it.href} aria-current={active ? 'page' : undefined}
        className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors ${active ? 'bg-slate-800 text-white font-medium' : 'text-slate-400 hover:text-white hover:bg-slate-800/50'}`}>
        <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d={it.d} /></svg>
        {it.label}
      </a>
    );
  };
  const heading = (t: string) => <p className="px-3 pt-4 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">{t}</p>;

  const body = (
    <div className="flex h-full flex-col">
      <a href={MARKETER_HOME} className="flex items-center gap-3 px-5 pt-5 pb-2">
        <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600/20 text-blue-300 text-sm font-bold">M</span>
        <span className="text-sm font-bold text-white">Marketer</span>
      </a>
      <nav className="flex-1 px-3" aria-label="Marketer">
        {GROUPS.map(g => <div key={g.title} className="space-y-0.5">{heading(g.title)}{g.items.map(link)}</div>)}
        {(showCoach || showSheet || showFulfillment || showAdmin) && <div className="space-y-0.5">{heading('Other views')}{showCoach && link(COACH)}{showSheet && link(SHEET)}{showFulfillment && link(FULFILLMENT)}{showAdmin && link(ADMIN)}</div>}
      </nav>
      <div className="border-t border-slate-800 px-3 py-3 space-y-1">
        <p className="truncate px-3 text-xs text-slate-500" title={email}>{email}</p>
        <ChangePasswordButton className="w-full text-left rounded-lg px-3 py-1.5 text-sm text-slate-400 hover:text-white hover:bg-slate-800/50" />
        <button type="button" onClick={async () => { await signOut({ redirect: false }); window.location.href = '/login'; }}
          className="w-full text-left rounded-lg px-3 py-1.5 text-sm text-slate-400 hover:text-white hover:bg-slate-800/50">
          Sign out
        </button>
      </div>
    </div>
  );

  return (
    <>
      <div className="lg:hidden sticky top-0 z-40 flex items-center justify-between border-b border-slate-800 bg-slate-950/95 px-4 py-3 backdrop-blur">
        <a href={MARKETER_HOME} className="text-sm font-bold text-white">Marketer</a>
        <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-slate-300">Menu</button>
      </div>
      {open && (
        <div className="lg:hidden fixed inset-0 z-50 flex" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="w-64 bg-slate-950 border-r border-slate-800 overflow-y-auto">{body}</div>
          <button type="button" className="flex-1 bg-black/60" aria-label="Close menu" onClick={() => setOpen(false)} />
        </div>
      )}
      <aside className="hidden lg:block w-56 shrink-0 border-r border-slate-800 bg-slate-950">
        <div className="sticky top-0 h-screen overflow-y-auto">{body}</div>
      </aside>
    </>
  );
}
