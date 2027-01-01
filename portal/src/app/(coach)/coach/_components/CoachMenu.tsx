'use client';

import { usePathname } from 'next/navigation';

/** The coach area's pages, with the open one highlighted. Hidden when there's only one. */
export default function CoachMenu({ pages }: { pages: { href: string; label: string }[] }) {
  const path = usePathname() || '';
  if (pages.length < 2) return null;
  return (
    <nav aria-label="Coach pages" className="flex flex-wrap items-center gap-1">
      {pages.map(p => {
        const active = p.href === '/coach' ? path === p.href : path.startsWith(p.href);
        return (
          <a key={p.href} href={p.href} aria-current={active ? 'page' : undefined}
            className={`text-sm px-3 py-2 rounded-lg transition-colors ${active ? 'bg-blue-600 text-white font-semibold' : 'text-slate-300 hover:text-white hover:bg-slate-800'}`}>
            {p.label}
          </a>
        );
      })}
    </nav>
  );
}
