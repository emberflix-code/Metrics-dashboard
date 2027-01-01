import type { StaffListRow } from '@/lib/staffAdmin';
import { ENTRY, ROLES, type Permission } from '@/lib/permissions';

export interface Me { id: string; owner: boolean; perms: Permission[] }

export const inputCls = 'h-9 rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-sm text-white outline-none placeholder:text-slate-500 focus:border-blue-500';
export const btnCls = 'h-9 rounded-lg border border-slate-700 px-3 text-sm text-slate-200 hover:border-slate-500 hover:text-white disabled:opacity-40';
export const mainBtnCls = 'h-9 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-40';
export const errorCls = 'rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-300';

export const roleName = (u: Pick<StaffListRow, 'owner' | 'accessRole'>) => (u.owner ? 'Owner' : u.accessRole ? ROLES[u.accessRole].label : 'No role yet');
export const shortName = (email: string) => email.split('@')[0];
export const labels = (keys: readonly string[]) => keys.map(k => ENTRY.get(k)?.label ?? k).join(', ');
export const fmt = (s: string | null) => s
  ? `${new Date(s).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })} ET` : 'not yet';

const within = (u: StaffListRow, me: Me) => u.perms.every(p => me.perms.includes(p));
/** The same rules the server checks (lib/staffAuth.ts refuseLogin, refuseGrant and the "View as" route), so the page only offers what works. */
export const mayUseLogin = (u: StaffListRow, me: Me) => u.id === me.id || (!u.owner && (me.owner || within(u, me)));
export const mayGive = (key: Permission, me: Me) => me.owner || (me.perms.includes(key) && !ENTRY.get(key)?.ownerGives);
export const mayViewAs = (u: StaffListRow, me: Me) => u.id !== me.id && !u.disabled && !u.owner && u.perms.length > 0 && (me.owner || (u.role !== 'admin' && within(u, me)));

export async function api<T = Record<string, unknown>>(url: string, method: string, body?: unknown): Promise<T> {
  const res = await fetch(url, { method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `That didn’t work (${res.status}). Try again.`);
  return data;
}
