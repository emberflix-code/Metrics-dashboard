'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { signOut } from 'next-auth/react';
import { ChangePasswordButton } from '@/components/ChangePasswordButton';
import { CLOSED_COOKIE, isOpenPage, NARROW_COOKIE, type MenuIcon, type MenuItem, type StaffMenu } from '@/lib/staffMenu';

const ICONS: Record<MenuIcon | 'plus' | 'fold', string> = {
  clients: 'M17 20h5v-2a3 3 0 00-5.36-1.86M17 20H7m10 0v-2c0-.66-.13-1.28-.36-1.86M7 20H2v-2a3 3 0 015.36-1.86M7 20v-2c0-.66.13-1.28.36-1.86m0 0a5 5 0 019.28 0M15 7a3 3 0 11-6 0 3 3 0 016 0z',
  refresh: 'M4 4v5h.58m15.36 2A8 8 0 004.58 9m0 0H9m11 11v-5h-.58m0 0a8 8 0 01-15.36-2m15.36 2H15',
  calendar: 'M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z',
  table: 'M3 10h18M3 14h18M10 3v18M5 21h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v14a2 2 0 002 2z',
  sheet: 'M4 6h16M4 10h16M4 14h10M4 18h10m4-3v6m-3-3h6',
  bars: 'M4 20V10m5 10V4m5 16v-7m5 7V8',
  scorecard: 'M9 17v-4m3 4V9m3 8v-6M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z',
  person: 'M16 7a4 4 0 11-8 0 4 4 0 018 0zM5 21v-1a7 7 0 0114 0v1',
  money: 'M12 3v18m4-14.5C15.3 5.6 13.8 5 12 5 9.8 5 8 6.1 8 8.2c0 4.6 8.5 2.6 8.5 7.3C16.5 17.8 14.5 19 12 19c-2 0-3.7-.7-4.5-2',
  logs: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01',
  tick: 'M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z',
  grid: 'M4 13h6V4H4v9zm0 7h6v-4H4v4zm10 0h6v-9h-6v9zm0-16v4h6V4h-6z',
  warning: 'M12 9v3m0 3h.01M10.3 4.2L2.9 17a2 2 0 001.7 3h14.8a2 2 0 001.7-3L13.7 4.2a2 2 0 00-3.4 0z',
  image: 'M4 16l4.59-4.59a2 2 0 012.82 0L16 16m-2-2l1.59-1.59a2 2 0 012.82 0L20 14M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2zm8-12h.01',
  down: 'M13 17h8m0 0V9m0 8l-8-8-4 4-6-6',
  tag: 'M7 7h.01M7 3h5c.5 0 1 .2 1.4.6l7 7a2 2 0 010 2.8l-7 7a2 2 0 01-2.8 0l-7-7A2 2 0 013 12V7a4 4 0 014-4z',
  pin: 'M17.7 16.7L13.4 21a2 2 0 01-2.8 0l-4.3-4.3a8 8 0 1111.4 0zM15 11a3 3 0 11-6 0 3 3 0 016 0z',
  clipboard: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4',
  code: 'M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4',
  messages: 'M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z',
  pulse: 'M3 12h4l3-8 4 16 3-8h4',
  season: 'M12 3v2m0 14v2m9-9h-2M5 12H3m15.4-6.4L17 7M7 17l-1.4 1.4m12.8 0L17 17M7 7L5.6 5.6M16 12a4 4 0 11-8 0 4 4 0 018 0z',
  gear: 'M10.33 4.32c.43-1.76 2.93-1.76 3.35 0a1.72 1.72 0 002.57 1.06c1.54-.94 3.31.83 2.37 2.37a1.72 1.72 0 001.07 2.57c1.75.43 1.75 2.93 0 3.35a1.72 1.72 0 00-1.07 2.57c.94 1.54-.83 3.31-2.37 2.37a1.72 1.72 0 00-2.57 1.07c-.42 1.75-2.92 1.75-3.35 0a1.72 1.72 0 00-2.57-1.07c-1.54.94-3.31-.83-2.37-2.37a1.72 1.72 0 00-1.06-2.57c-1.76-.42-1.76-2.92 0-3.35a1.72 1.72 0 001.06-2.57c-.94-1.54.83-3.31 2.37-2.37a1.72 1.72 0 002.57-1.06zM15 12a3 3 0 11-6 0 3 3 0 016 0z',
  lock: 'M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z',
  eye: 'M15 12a3 3 0 11-6 0 3 3 0 016 0zM2.46 12C3.73 7.94 7.52 5 12 5c4.48 0 8.27 2.94 9.54 7-1.27 4.06-5.06 7-9.54 7-4.48 0-8.27-2.94-9.54-7z',
  bell: 'M15 17h5l-1.4-1.4A2 2 0 0118 14.2V11a6 6 0 00-4-5.66V5a2 2 0 10-4 0v.34A6 6 0 006 11v3.2c0 .53-.21 1.04-.6 1.4L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9',
  plus: 'M12 4v16m8-8H4',
  fold: 'M11 19l-7-7 7-7m9 14l-7-7 7-7',
};
const Icon = ({ name, className = '' }: { name: keyof typeof ICONS; className?: string }) => (
  <svg className={`h-4 w-4 shrink-0 ${className}`} fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d={ICONS[name]} /></svg>
);

// The dates (and the live toggle) picked on one marketing page follow to the next.
const CARRIED = ['preset', 'since', 'until', 'live'];
const remember = (name: string, value: string) => { document.cookie = `${name}=${value}; path=/; max-age=31536000; samesite=lax${window.location.protocol === 'https:' ? '; secure' : ''}`; };
const quiet = 'text-slate-400 hover:text-white hover:bg-slate-800/50';

/** The staff menu: fixed on the left, and a top bar with a slide-out menu on small screens. */
export default function StaffNav({ menu, email, coachName, version, startNarrow, startClosed }: { menu: StaffMenu; email: string; coachName: string; version: string; startNarrow: boolean; startClosed: string[] }) {
  const path = usePathname() || '', params = useSearchParams(), tab = params.get('tab');
  const [open, setOpen] = useState(false);
  const [narrow, setNarrow] = useState(startNarrow);
  const [closed, setClosed] = useState(startClosed);
  const scroller = useRef<HTMLElement>(null);
  useEffect(() => { setOpen(false); }, [path, tab]);
  // Keep the open page's entry in view in a long menu.
  useEffect(() => {
    const box = scroller.current, at = box?.querySelector<HTMLElement>('[aria-current=page]');
    if (box && at && at.offsetTop + at.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = at.offsetTop - box.clientHeight / 2;
  }, [path, tab]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const carried = new URLSearchParams(CARRIED.flatMap(k => { const v = params.get(k); return v ? [[k, v]] : []; })).toString();
  const isOn = (i: MenuItem) => isOpenPage(i.href, path, tab);
  const current = [...menu.top, ...menu.groups.flatMap(g => g.items)].find(isOn);
  const fold = (key: string) => { const next = closed.includes(key) ? closed.filter(k => k !== key) : [...closed, key]; setClosed(next); remember(CLOSED_COOKIE, next.join('.')); };

  const link = (i: MenuItem, slim: boolean) => (
    <a key={i.href} href={carried && path.startsWith('/marketer') && i.href.startsWith('/marketer') ? `${i.href}?${carried}` : i.href} aria-current={isOn(i) ? 'page' : undefined}
      aria-label={slim ? i.label : undefined} title={slim ? i.label : undefined}
      className={`relative flex items-center gap-2.5 rounded-lg text-sm transition-colors ${slim ? 'h-9 justify-center' : 'px-3 py-1.5'} ${isOn(i) ? 'bg-blue-600 text-white font-medium' : quiet}`}>
      <Icon name={i.icon} />
      {!slim && <span className="flex-1 truncate">{i.label}</span>}
      {i.badge && (slim ? <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-red-400" title={i.badge.title} />
        : <span className="rounded-full bg-red-500 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-white" title={i.badge.title}>{i.badge.text}</span>)}
    </a>
  );

  const body = (slim: boolean, drawer = false) => (
    <div className="flex h-full flex-col">
      <div className={slim ? 'py-4 text-center' : 'px-6 pb-3 pt-5'}>
        <a href={menu.home} className="block" title={slim ? 'GMN Portal' : undefined}>
          <p className="text-sm font-bold tracking-tight text-white">{slim ? 'GMN' : 'GMN Portal'}</p>
          {!slim && <p className="mt-0.5 font-mono text-[10px] text-slate-500" title="Deployed build">{version}</p>}
        </a>
      </div>
      <nav ref={drawer ? undefined : scroller} aria-label="Staff" className={`relative flex-1 overflow-y-auto pb-4 ${slim ? 'px-2' : 'px-3'}`}>
        {menu.build && (
          <a href={menu.build.href} aria-current={!current && path === menu.build.href ? 'page' : undefined} aria-label={slim ? menu.build.label : undefined} title={slim ? menu.build.label : undefined}
            className={`mb-2 flex items-center justify-center gap-2 rounded-lg border border-slate-700 text-sm font-semibold text-white transition-colors hover:border-slate-500 hover:bg-slate-800 ${slim ? 'h-9' : 'px-3 py-2'}`}>
            <Icon name="plus" />{!slim && menu.build.label}
          </a>
        )}
        {menu.top.map(i => link(i, slim))}
        {menu.groups.map(g => {
          // One section needs no heading; the section holding the open page never folds away.
          const heading = menu.groups.length > 1 && !slim, shown = !heading || !closed.includes(g.key) || g.items.some(isOn);
          return (
            <div key={g.key} className={slim ? 'mt-2 border-t border-slate-800 pt-2' : 'mt-3'}>
              {heading && (
                <button type="button" onClick={() => fold(g.key)} aria-expanded={shown} className="flex w-full items-center justify-between rounded px-3 py-1 text-xs font-semibold text-slate-500 hover:text-slate-300">
                  {g.title}<span aria-hidden="true" className={`transition-transform ${shown ? 'rotate-90' : ''}`}>›</span>
                </button>
              )}
              {shown && <div className="mt-0.5 space-y-0.5">{g.items.map(i => link(i, slim))}</div>}
            </div>
          );
        })}
      </nav>
      <div className={`border-t border-slate-800 py-2 ${slim ? 'px-2' : 'px-3'}`}>
        {!slim && (
          <>
            {coachName && <p className="truncate px-3 pt-1 text-sm text-slate-200">{coachName}</p>}
            <p className="truncate px-3 pb-1 text-xs text-slate-500" title={email}>{email}</p>
            <ChangePasswordButton className={`w-full rounded-lg px-3 py-1.5 text-left text-sm ${quiet}`} />
            <button type="button" onClick={async () => { await signOut({ redirect: false }); window.location.href = '/login'; }} className={`w-full rounded-lg px-3 py-1.5 text-left text-sm ${quiet}`}>Sign out</button>
          </>
        )}
        <button type="button" onClick={() => { setNarrow(!slim); remember(NARROW_COOKIE, slim ? '0' : '1'); }} aria-label={slim ? 'Show the full menu' : undefined} title={slim ? 'Show the full menu' : undefined}
          className={`hidden w-full items-center gap-2.5 rounded-lg text-sm lg:flex ${quiet} ${slim ? 'h-9 justify-center' : 'px-3 py-1.5'}`}>
          <Icon name="fold" className={slim ? 'rotate-180' : ''} />{!slim && 'Make menu smaller'}
        </button>
      </div>
    </div>
  );

  return (
    <>
      <div className="sticky top-0 z-40 flex items-center justify-between gap-3 border-b border-slate-800 bg-slate-950/95 px-4 py-3 backdrop-blur lg:hidden">
        <a href={menu.home} className="shrink-0 text-sm font-bold text-white">GMN Portal</a>
        {current && <span className="min-w-0 truncate text-sm text-slate-300">{current.label}</span>}
        <button type="button" onClick={() => setOpen(true)} aria-expanded={open} className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-slate-300">Menu</button>
      </div>
      {open && (
        <div className="fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="w-64 border-r border-slate-800 bg-slate-950">{body(false, true)}</div>
          <button type="button" className="flex-1 bg-black/60" aria-label="Close menu" onClick={() => setOpen(false)} />
        </div>
      )}
      <aside className={`hidden shrink-0 border-r border-slate-800 bg-slate-950 lg:block ${narrow ? 'w-14' : 'w-60'}`}>
        <div className="sticky top-0 h-screen">{body(narrow)}</div>
      </aside>
    </>
  );
}
