'use client';

import { useEffect, useRef, useState } from 'react';
import { signOut } from 'next-auth/react';
import { ChangePasswordButton } from '@/components/ChangePasswordButton';

const row = 'block w-full rounded-lg px-3 py-2 text-left text-sm text-slate-300 hover:bg-slate-800 hover:text-white';

/** The round icon at the top right: who is signed in, Change password and Sign out. */
export default function ProfileMenu({ email, name }: { email: string; name: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away);
    window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', away); window.removeEventListener('keydown', onKey); };
  }, [open]);
  const initials = (name || email.split('@')[0]).split(/[\s._+-]+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('');

  return (
    <div ref={box} className="relative">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Your account" title={email}
        className={`flex h-9 w-9 items-center justify-center rounded-full text-xs font-semibold text-white ring-offset-2 ring-offset-slate-950 transition ${open ? 'bg-blue-500 ring-2 ring-blue-500' : 'bg-blue-600 hover:bg-blue-500'}`}>
        {initials}
      </button>
      {/* Hidden rather than removed: the change-password window belongs to its button and must outlive this menu closing. */}
      <div className={`absolute right-0 top-11 z-50 w-64 rounded-xl border border-slate-700 bg-slate-900 p-1.5 shadow-2xl ${open ? '' : 'hidden'}`}>
        <div className="mb-1.5 border-b border-slate-800 px-3 pb-2.5 pt-1.5">
          {name && <p className="truncate text-sm font-medium text-white">{name}</p>}
          <p className="truncate text-xs text-slate-400" title={email}>{email}</p>
        </div>
        <div onClick={() => setOpen(false)}><ChangePasswordButton className={row} /></div>
        <button type="button" onClick={async () => { await signOut({ redirect: false }); window.location.href = '/login'; }} className={row}>Sign out</button>
      </div>
    </div>
  );
}
