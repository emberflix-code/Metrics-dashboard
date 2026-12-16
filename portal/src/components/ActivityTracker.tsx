'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { useSession } from 'next-auth/react';

// Reports the page a signed-in person is on to /api/activity for the admin
// Activity page: a "view" each time the page changes, and a "ping" every 30s
// while the tab is visible (so the page can say who is online right now).
// Path only — never the query string (auto-login tokens live there).
const PING_MS = 30_000;
const SKIP = /^\/(login|auto-login|api)(\/|$)/;

function send(kind: 'view' | 'ping', path: string) {
  fetch('/api/activity', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, path }),
    keepalive: true,
  }).catch(() => { /* best-effort */ });
}

export function ActivityTracker() {
  const { status } = useSession();
  const pathname = usePathname();

  useEffect(() => {
    if (status !== 'authenticated' || !pathname || SKIP.test(pathname)) return;
    send('view', pathname);
    const ping = () => { if (document.visibilityState === 'visible') send('ping', pathname); };
    const id = window.setInterval(ping, PING_MS);
    document.addEventListener('visibilitychange', ping);
    return () => { window.clearInterval(id); document.removeEventListener('visibilitychange', ping); };
  }, [status, pathname]);

  return null;
}
