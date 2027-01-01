'use client';

import { useEffect, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { signOut } from 'next-auth/react';
import { ChangePasswordButton } from '@/components/ChangePasswordButton';
import { hasAny, homeFor, type Permission } from '@/lib/permissions';

interface NavItem { href: string; label: string; icon: keyof typeof ICONS; match: (p: string, tab: string | null) => boolean; perm: Permission | Permission[] }

const ICONS = {
  clients: 'M17 20h5v-2a3 3 0 00-5.36-1.86M17 20H7m10 0v-2c0-.66-.13-1.28-.36-1.86M7 20H2v-2a3 3 0 015.36-1.86M7 20v-2c0-.66.13-1.28.36-1.86m0 0a5 5 0 019.28 0M15 7a3 3 0 11-6 0 3 3 0 016 0z',
  bell: 'M15 17h5l-1.4-1.4A2 2 0 0118 14.2V11a6 6 0 00-4-5.66V5a2 2 0 10-4 0v.34A6 6 0 006 11v3.2c0 .53-.21 1.04-.6 1.4L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9',
  overview: 'M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z',
  clientcheck: 'M4 4v5h.58m15.36 2A8 8 0 004.58 9m0 0H9m11 11v-5h-.58m0 0a8 8 0 01-15.36-2m15.36 2H15',
  monitoring: 'M3 12h4l3-8 4 16 3-8h4',
  leadscheck: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4',
  calendar: 'M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z',
  previews: 'M4 16l4.59-4.59a2 2 0 012.82 0L16 16m-2-2l1.59-1.59a2 2 0 012.82 0L20 14M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2zm8-12h.01',
  settings: 'M10.33 4.32c.43-1.76 2.93-1.76 3.35 0a1.72 1.72 0 002.57 1.06c1.54-.94 3.31.83 2.37 2.37a1.72 1.72 0 001.07 2.57c1.75.43 1.75 2.93 0 3.35a1.72 1.72 0 00-1.07 2.57c.94 1.54-.83 3.31-2.37 2.37a1.72 1.72 0 00-2.57 1.07c-.42 1.75-2.92 1.75-3.35 0a1.72 1.72 0 00-2.57-1.07c-1.54.94-3.31-.83-2.37-2.37a1.72 1.72 0 00-1.06-2.57c-1.76-.42-1.76-2.92 0-3.35a1.72 1.72 0 001.06-2.57c-.94-1.54.83-3.31 2.37-2.37a1.72 1.72 0 002.57-1.06zM15 12a3 3 0 11-6 0 3 3 0 016 0z',
  coach: 'M3 10h18M3 14h18M10 3v18M5 21h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v14a2 2 0 002 2z',
  marketer: 'M11 3.06A9 9 0 1020.94 13H11V3.06zM20.49 9H15V3.51A9.03 9.03 0 0120.49 9z',
  plus: 'M12 4v16m8-8H4',
  activity: 'M15 12a3 3 0 11-6 0 3 3 0 016 0zM2.46 12C3.73 7.94 7.52 5 12 5c4.48 0 8.27 2.94 9.54 7-1.27 4.06-5.06 7-9.54 7-4.48 0-8.27-2.94-9.54-7z',
  logs: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01',
  qa: 'M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z',
  messages: 'M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z',
  tech: 'M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4',
  users: 'M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z',
} as const;

const MAIN: NavItem[] = [
  { href: '/admin/notifications', label: 'Notifications', icon: 'bell', match: p => p.startsWith('/admin/notifications'), perm: 'clients.view' },
  { href: '/admin', label: 'Clients', icon: 'clients', match: p => p === '/admin' || p.startsWith('/admin/clients'), perm: 'clients.view' },
  { href: '/admin/client-check', label: 'Client check', icon: 'clientcheck', match: p => p.startsWith('/admin/client-check'), perm: 'clients.view' },
  { href: '/admin/overview', label: 'Agency Overview', icon: 'overview', match: p => p.startsWith('/admin/overview'), perm: 'overview.view' },
  { href: '/admin/leads-check', label: 'Leads check', icon: 'leadscheck', match: p => p.startsWith('/admin/leads-check'), perm: 'overview.view' },
  { href: '/admin/booking-calendars', label: 'Booking calendars', icon: 'calendar', match: p => p.startsWith('/admin/booking-calendars'), perm: 'clients.edit' },
  { href: '/admin/marketing-logs', label: 'Marketing logs', icon: 'logs', match: (p, tab) => p.startsWith('/admin/marketing-logs') && tab !== 'qa', perm: 'marketer.view' },
  { href: '/admin/marketing-logs?tab=qa', label: 'QA checks', icon: 'qa', match: (p, tab) => p.startsWith('/admin/marketing-logs') && tab === 'qa', perm: 'marketer.view' },
  { href: '/admin/monitoring', label: 'Monitoring', icon: 'monitoring', match: p => p.startsWith('/admin/monitoring'), perm: 'monitoring.view' },
  { href: '/admin/tech-logs', label: 'Tech logs', icon: 'tech', match: p => p.startsWith('/admin/tech-logs'), perm: 'monitoring.view' },
  { href: '/admin/message-logs', label: 'Messaging logs', icon: 'messages', match: p => p.startsWith('/admin/message-logs'), perm: 'messages.view' },
  { href: '/admin/previews', label: 'Blurry previews', icon: 'previews', match: p => p.startsWith('/admin/previews'), perm: 'sync.run' },
  { href: '/admin/settings', label: 'Settings', icon: 'settings', match: p => p.startsWith('/admin/settings'), perm: ['settings.tokens', 'users.manage'] },
  { href: '/admin/users', label: 'Users & Access', icon: 'users', match: p => p.startsWith('/admin/users'), perm: 'users.manage' },
  { href: '/admin/activity', label: 'Activity', icon: 'activity', match: p => p.startsWith('/admin/activity'), perm: 'users.manage' },
];
const OTHER: NavItem[] = [
  { href: '/coach', label: 'Coach board', icon: 'coach', match: () => false, perm: 'coach.view' },
  { href: '/coach/fulfillment-sheet', label: 'Fulfillment sheet', icon: 'coach', match: () => false, perm: 'coach.view' },
  { href: '/coach/gmn-fulfillment', label: 'GMN Fulfillment dashboard', icon: 'overview', match: () => false, perm: 'coach.view' },
  { href: '/coach/revenue', label: 'Revenue', icon: 'overview', match: () => false, perm: 'coach.view' },
  { href: '/marketer', label: 'Marketer', icon: 'marketer', match: () => false, perm: 'marketer.view' },
];

function Icon({ d }: { d: string }) {
  return (
    <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d={d} />
    </svg>
  );
}

export default function AdminNav({ email, versionLabel, metaMissing, perms, showSheet, showFulfillment, showRevenue, showClientCheck, showBuild, showTechLogs, showMessageLogs, techAlerts, showNotices, notices }: { email: string; versionLabel: string; metaMissing: boolean; perms: string[]; showSheet: boolean; showFulfillment: boolean; showRevenue: boolean; showClientCheck: boolean; showBuild: boolean; showTechLogs: boolean; showMessageLogs: boolean; techAlerts: number; showNotices: boolean; notices: number }) {
  const main = MAIN.filter(i => hasAny(perms, i.perm) && (showNotices || i.href !== '/admin/notifications') && (showClientCheck || i.href !== '/admin/client-check') && (showTechLogs || i.href !== '/admin/tech-logs') && (showMessageLogs || i.href !== '/admin/message-logs'));
  const other = OTHER.filter(i => hasAny(perms, i.perm) && (showSheet || i.href !== '/coach/fulfillment-sheet') && (showFulfillment || i.href !== '/coach/gmn-fulfillment') && (showRevenue || i.href !== '/coach/revenue'));
  const home = homeFor(perms) ?? '/admin';
  const pathname = usePathname() || '/admin';
  const tab = useSearchParams().get('tab');
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(false); }, [pathname]);

  const link = (item: NavItem) => {
    const active = item.match(pathname, tab);
    const badge = item.icon === 'settings' && metaMissing && perms.includes('settings.tokens');
    return (
      <a key={item.href} href={item.href} aria-current={active ? 'page' : undefined}
        className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors ${active ? 'bg-slate-800 text-white font-medium' : 'text-slate-400 hover:text-white hover:bg-slate-800/50'}`}>
        <Icon d={ICONS[item.icon]} />
        <span className="flex-1">{item.label}</span>
        {item.icon === 'bell' && notices > 0 && <span className="text-[10px] font-semibold bg-red-500/15 text-red-300 px-1.5 py-0.5 rounded-full tabular-nums" title={`${notices} to look at`}>{notices}</span>}
        {item.icon === 'tech' && techAlerts > 0 && <span className="text-[10px] font-semibold bg-red-500/15 text-red-300 px-1.5 py-0.5 rounded-full tabular-nums" title={`${techAlerts} open problem${techAlerts === 1 ? '' : 's'}`}>{techAlerts}</span>}
        {badge && <span className="text-[10px] font-semibold bg-red-500/15 text-red-300 px-1.5 py-0.5 rounded-full" title="No Meta Business Manager connected">!</span>}
      </a>
    );
  };

  const body = (
    <div className="flex h-full flex-col">
      <div className="px-4 pt-5 pb-4">
        <a href={home} className="block">
          <p className="text-sm font-bold text-white tracking-tight">GMN Admin</p>
          <p className="font-mono text-[10px] text-slate-600 mt-0.5" title="Deployed build">{versionLabel}</p>
        </a>
      </div>
      {perms.includes('clients.create') && <div className="px-3">
        <a href={showBuild ? '/admin/build-dashboard' : '/admin/clients/new'} aria-current={pathname === '/admin/build-dashboard' ? 'page' : undefined} className="flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 px-3 py-2 text-sm font-semibold text-white transition-colors">
          <Icon d={ICONS.plus} /> {showBuild ? 'Build dashboard' : 'New client'}
        </a>
      </div>}
      <nav className="mt-4 flex-1 space-y-0.5 px-3" aria-label="Admin">
        {main.map(link)}
        {other.length > 0 && <p className="px-3 pt-5 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-600">Other views</p>}
        {other.map(link)}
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
      {/* small screens: top bar + slide-out menu */}
      <div className="lg:hidden sticky top-0 z-40 flex items-center justify-between border-b border-slate-800 bg-slate-950/95 px-4 py-3 backdrop-blur">
        <a href={home} className="text-sm font-bold text-white">GMN Admin</a>
        <div className="flex items-center gap-2">
          {showNotices && notices > 0 && <a href="/admin/notifications" className="rounded-lg bg-red-500/15 px-3 py-1.5 text-sm font-semibold text-red-300">{notices} notification{notices === 1 ? '' : 's'}</a>}
          <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} aria-label="Menu"
            className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-slate-300">Menu</button>
        </div>
      </div>
      {open && (
        <div className="lg:hidden fixed inset-0 z-50 flex" role="dialog" aria-modal="true">
          <div className="w-64 bg-slate-950 border-r border-slate-800 overflow-y-auto">{body}</div>
          <button type="button" className="flex-1 bg-black/60" aria-label="Close menu" onClick={() => setOpen(false)} />
        </div>
      )}
      {/* large screens: fixed sidebar */}
      <aside className="hidden lg:block w-60 shrink-0 border-r border-slate-800 bg-slate-950">
        <div className="sticky top-0 h-screen overflow-y-auto">{body}</div>
      </aside>
    </>
  );
}
