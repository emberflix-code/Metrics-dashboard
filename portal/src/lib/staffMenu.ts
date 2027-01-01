// Shape of the staff menu and which entry is open. Client-safe (no server imports).
export type MenuIcon = 'clients' | 'refresh' | 'calendar' | 'table' | 'sheet' | 'bars' | 'scorecard' | 'money' | 'logs' | 'tick' | 'grid' | 'image'
  | 'person' | 'clipboard' | 'code' | 'messages' | 'pulse' | 'season' | 'gear' | 'lock' | 'eye' | 'bell';
export interface MenuItem { href: string; label: string; icon: MenuIcon; badge?: { text: string; title: string } }
export interface MenuGroup { key: string; title: string; items: MenuItem[] }
export interface StaffMenu { home: string; top: MenuItem[]; groups: MenuGroup[]; build: { href: string; label: string } | null }

/** Cookies that remember how someone left the menu, read on the server so it doesn't jump on load. */
export const NARROW_COOKIE = 'menu_narrow', CLOSED_COOKIE = 'menu_closed';

/** Pages opened from another page instead of the menu: that page's entry stays lit. Offers is hidden (nobody used it) but its address still works. */
const OPENED_FROM: Record<string, string> = {
  '/marketer/alerts': '/marketer', '/marketer/targeting': '/marketer', '/marketer/offers': '/marketer',
  '/marketer/fatigue': '/marketer/assets', '/admin/previews': '/admin/monitoring',
};

export function isOpenPage(href: string, path: string, tab: string | null): boolean {
  const [page, query] = href.split('?');
  if (OPENED_FROM[path] === page) return true;
  // Marketing logs and QA checks are two tabs of one page.
  if (page === '/admin/marketing-logs') return path === page && (tab === 'qa') === !!query;
  if (page === '/admin') return path === page || path.startsWith('/admin/clients/');
  if (page === '/coach' || page === '/marketer') return path === page;
  return path === page || path.startsWith(`${page}/`);
}
