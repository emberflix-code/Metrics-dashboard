'use client';

import { signOut } from 'next-auth/react';

export default function SwitchLogin({ className }: { className: string }) {
  return (
    <button type="button" className={className} onClick={async () => { await signOut({ redirect: false }); window.location.reload(); }}>
      Use a different login
    </button>
  );
}
