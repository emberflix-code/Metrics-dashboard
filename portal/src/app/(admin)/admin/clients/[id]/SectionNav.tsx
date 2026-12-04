'use client';

import { useEffect, useState } from 'react';

export interface NavSection { id: string; label: string; warn?: boolean }

/** Sticky in-page nav for the client config page; highlights the section in view. */
export default function SectionNav({ sections }: { sections: NavSection[] }) {
  const [active, setActive] = useState(sections[0]?.id ?? '');

  useEffect(() => {
    const els = sections.map(s => document.getElementById(s.id)).filter((e): e is HTMLElement => !!e);
    const obs = new IntersectionObserver(entries => {
      const visible = entries.filter(e => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
      if (visible[0]) setActive(visible[0].target.id);
    }, { rootMargin: '-10% 0px -70% 0px' });
    els.forEach(e => obs.observe(e));
    return () => obs.disconnect();
  }, [sections]);

  return (
    <nav aria-label="Sections" className="flex lg:flex-col gap-1 overflow-x-auto lg:overflow-visible">
      {sections.map(s => (
        <a key={s.id} href={`#${s.id}`} onClick={() => setActive(s.id)}
          className={`shrink-0 flex items-center justify-between gap-2 px-3 py-1.5 rounded-md text-sm whitespace-nowrap ${active === s.id ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white hover:bg-slate-800/50'}`}>
          {s.label}
          {s.warn && <span className="w-1.5 h-1.5 rounded-full bg-amber-400" title="Needs attention" />}
        </a>
      ))}
    </nav>
  );
}
