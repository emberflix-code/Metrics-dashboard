'use client';

import { useState } from 'react';

// "View as this user": opens the portal as a marketer or coach login (audited;
// amber banner with a Back button). See /api/admin/impersonate/user.
export default function ViewAsUserButton({ userId, email, from, className }: { userId: string; email: string; from: '/admin/users' | '/admin/settings'; className?: string }) {
  const [busy, setBusy] = useState(false);
  async function go() {
    if (!window.confirm(`View the portal as ${email}? You'll see exactly what they see, and anything you change is done as them (it's logged). Use the banner's Back button to return.`)) return;
    setBusy(true);
    try {
      const res = await fetch('/api/admin/impersonate/user', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user_id: userId, from }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { window.alert(d.error || 'Couldn’t start.'); setBusy(false); return; }
      window.location.href = d.redirect;
    } catch { window.alert('Network error'); setBusy(false); }
  }
  return (
    <button type="button" onClick={go} disabled={busy} className={className ?? 'text-xs text-amber-300 hover:text-amber-200 disabled:opacity-50 whitespace-nowrap'}>
      {busy ? 'Opening…' : 'View as'}
    </button>
  );
}
