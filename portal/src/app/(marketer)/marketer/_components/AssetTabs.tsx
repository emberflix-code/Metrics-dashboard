import { rangeQuery } from './format';

const TABS = [{ key: 'library', href: '/marketer/assets', label: 'Library' }, { key: 'fatigue', href: '/marketer/fatigue', label: 'Fatigue' }] as const;

/** Assets has two tabs, each at its own address; the picked dates stay when switching. */
export default function AssetTabs({ open, range }: { open: (typeof TABS)[number]['key']; range: { preset: string; since: string; until: string } }) {
  return (
    <nav aria-label="Assets" className="flex gap-x-5 border-b border-slate-800">
      {TABS.map(t => (
        <a key={t.key} href={`${t.href}?${rangeQuery(range)}`} aria-current={t.key === open ? 'page' : undefined}
          className={`-mb-px border-b-2 pb-2.5 text-sm ${t.key === open ? 'border-blue-500 font-semibold text-white' : 'border-transparent text-slate-400 hover:text-white'}`}>{t.label}</a>
      ))}
    </nav>
  );
}
