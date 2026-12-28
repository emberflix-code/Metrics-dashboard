'use client';

import { useMemo, useState } from 'react';
import { PERMISSIONS, ROLE_DEFAULTS, ROLE_ALLOWED, ALL_PERMISSIONS, type Permission, type StaffRole } from '@/lib/permissions';
import type { StaffListRow, AuditRow } from '@/lib/staffAdmin';
import LoginEmailForm from '../LoginEmailForm';
import ViewAsUserButton from '../ViewAsUserButton';

const ROLE_LABEL: Record<StaffRole, string> = { admin: 'Staff', coach: 'Coach', marketer: 'Marketer' };
const ROLE_STYLE: Record<StaffRole, string> = {
  admin: 'bg-blue-500/15 text-blue-300', coach: 'bg-emerald-500/15 text-emerald-300', marketer: 'bg-violet-500/15 text-violet-300',
};
const PERM_LABEL = new Map(PERMISSIONS.map(p => [p.key, p.label] as const));
const GROUPS = Array.from(new Set(PERMISSIONS.map(p => p.group)));
const PRESETS: { label: string; perms: Permission[] }[] = [
  { label: 'Full access', perms: ALL_PERMISSIONS },
  { label: 'Account manager', perms: ['clients.view', 'clients.edit', 'clients.accounts', 'clients.create', 'clients.impersonate', 'sync.run', 'overview.view', 'monitoring.view', 'coach.view', 'marketer.view', 'creative_tags.edit'] },
  { label: 'Read-only', perms: ['clients.view', 'overview.view', 'monitoring.view', 'coach.view', 'marketer.view'] },
  { label: 'None', perms: [] },
];

const fmt = (s: string | null) => s ? new Date(s).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';

async function api(url: string, method: string, body: unknown) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Failed (${res.status})`);
  return data;
}

const clamp = (role: StaffRole, ps: Permission[]) => ps.filter(p => ROLE_ALLOWED[role].includes(p));
const COACH_NOTE = 'Coach logins only get the coach board, limited to clients that list their coach name. Every admin permission is agency-wide, so for more access create a Staff login instead.';

function PermissionGrid({ value, onChange, disabled, role }: { value: Permission[]; onChange: (v: Permission[]) => void; disabled?: boolean; role: StaffRole }) {
  const toggle = (p: Permission) => onChange(value.includes(p) ? value.filter(x => x !== p) : ALL_PERMISSIONS.filter(x => x === p || value.includes(x)));
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {GROUPS.map(g => (
        <div key={g}>
          <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5">{g}</p>
          <div className="space-y-1">
            {PERMISSIONS.filter(p => p.group === g).map(p => {
              const on = value.includes(p.key);
              const off = !ROLE_ALLOWED[role].includes(p.key);
              if (off) return (
                <div key={p.key} className="flex items-start gap-3 rounded-lg px-2.5 py-2 opacity-40" title="Not available for this login type">
                  <span className="mt-0.5 inline-flex h-5 w-9 shrink-0 rounded-full bg-slate-700" />
                  <span className="min-w-0"><span className="block text-sm text-white">{p.label}</span><span className="block text-xs text-slate-500">Not available for coach logins</span></span>
                </div>
              );
              return (
                <label key={p.key} className={`flex items-start gap-3 rounded-lg px-2.5 py-2 ${disabled ? 'opacity-60' : 'cursor-pointer hover:bg-slate-800/60'}`}>
                  <button type="button" role="switch" aria-checked={on} disabled={disabled} onClick={() => toggle(p.key)}
                    className={`mt-0.5 relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${on ? (p.key === 'users.manage' || p.key === 'clients.secrets' ? 'bg-amber-500' : 'bg-blue-600') : 'bg-slate-600'}`}>
                    <span className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${on ? 'translate-x-[18px]' : 'translate-x-1'}`} />
                  </button>
                  <span className="min-w-0">
                    <span className="block text-sm text-white">{p.label}</span>
                    <span className="block text-xs text-slate-500">{p.help}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

function UserEditor({ user, meId, canViewAs, onSaved, onEmailed }: { user: StaffListRow; meId: string; canViewAs: boolean; onEmailed: () => void; onSaved: (u: Partial<StaffListRow>, msg: string) => void }) {
  const [perms, setPerms] = useState<Permission[]>(user.perms);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [pw, setPw] = useState('');
  const dirty = perms.length !== user.perms.length || perms.some(p => !user.perms.includes(p));
  const isDefault = user.stored === null;

  const run = async (body: Record<string, unknown>, patch: (d: { perms: Permission[]; disabled: boolean }) => Partial<StaffListRow>, msg: string) => {
    setBusy(true); setErr('');
    try {
      const d = await api(`/api/admin/users/${user.id}`, 'PATCH', body);
      onSaved(patch(d), msg);
      if (body.permissions === null) setPerms(d.perms);
      if (body.password) setPw('');
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  };

  return (
    <div className="border-t border-slate-800 bg-slate-950/40 px-4 py-4 space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-slate-500 mr-1">Quick set:</span>
        {user.role !== 'coach' && PRESETS.map(p => (
          <button key={p.label} type="button" onClick={() => setPerms(clamp(user.role, p.perms))} disabled={busy}
            className="text-xs px-2.5 py-1 rounded-full border border-slate-700 text-slate-300 hover:border-slate-500 hover:text-white">{p.label}</button>
        ))}
        <button type="button" onClick={() => setPerms(ROLE_DEFAULTS[user.role])} disabled={busy}
          className="text-xs px-2.5 py-1 rounded-full border border-slate-700 text-slate-300 hover:border-slate-500 hover:text-white">{ROLE_LABEL[user.role]} defaults</button>
      </div>
      {user.role === 'coach' && <p className="text-xs text-slate-400">{COACH_NOTE}</p>}
      <PermissionGrid value={perms} onChange={setPerms} disabled={busy} role={user.role} />
      {err && <p className="text-sm text-red-300 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{err}</p>}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <button type="button" disabled={!dirty || busy} onClick={() => run({ permissions: perms }, d => ({ perms: d.perms, stored: d.perms }), 'Permissions saved')}
          className="bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-sm font-semibold px-4 py-2 rounded-lg">Save permissions</button>
        {dirty && <button type="button" onClick={() => setPerms(user.perms)} className="text-sm text-slate-400 hover:text-white px-2">Undo</button>}
        {!isDefault && (
          <button type="button" disabled={busy} onClick={() => run({ permissions: null }, d => ({ perms: d.perms, stored: null }), 'Back to defaults')}
            className="text-sm text-slate-400 hover:text-white px-2" title={`Follow the ${ROLE_LABEL[user.role]} defaults again`}>Reset to defaults</button>
        )}
        <span className="flex-1" />
        <form className="flex items-center gap-2" onSubmit={e => { e.preventDefault(); if (pw) run({ password: pw }, () => ({}), 'Password changed'); }}>
          <input type="password" value={pw} onChange={e => setPw(e.target.value)} placeholder="New password (12+)" autoComplete="new-password"
            className="h-9 w-44 bg-slate-900 border border-slate-700 focus:border-blue-500 rounded-lg px-2.5 text-sm text-white placeholder-slate-500 outline-none" />
          <button type="submit" disabled={busy || pw.length < 12} className="h-9 px-3 text-sm rounded-lg border border-slate-700 text-slate-300 hover:text-white disabled:opacity-40">Set password</button>
        </form>
        {canViewAs && (
          <ViewAsUserButton userId={user.id} email={user.email} from="/admin/users"
            className="h-9 px-3 text-sm rounded-lg border border-amber-600/40 text-amber-300 hover:bg-amber-500/10 disabled:opacity-50" />
        )}
        {user.id !== meId && (
          <button type="button" disabled={busy}
            onClick={() => { if (user.disabled || confirm(`Disable ${user.email}? They are signed out on their next click and can't sign in.`)) run({ disabled: !user.disabled }, d => ({ disabled: d.disabled }), user.disabled ? 'Login enabled' : 'Login disabled'); }}
            className={`h-9 px-3 text-sm rounded-lg border ${user.disabled ? 'border-emerald-600/50 text-emerald-300 hover:bg-emerald-500/10' : 'border-red-600/40 text-red-300 hover:bg-red-500/10'}`}>
            {user.disabled ? 'Enable login' : 'Disable login'}
          </button>
        )}
      </div>
      {!user.disabled && <div className="border-t border-slate-800 pt-4"><LoginEmailForm userId={user.id} loginEmail={user.email} contactEmail={user.contactEmail} onChanged={onEmailed} /></div>}
    </div>
  );
}

function AddUser({ onCreated }: { onCreated: (msg: string) => void }) {
  const [f, setF] = useState({ email: '', password: '', role: 'admin' as StaffRole, coachName: '', sendInvite: false, contactEmail: '' });
  const [perms, setPerms] = useState<Permission[]>(PRESETS[2].perms);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const input = 'h-9 bg-slate-900 border border-slate-700 focus:border-blue-500 rounded-lg px-2.5 text-sm text-white placeholder-slate-500 outline-none';
  return (
    <form className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4" onSubmit={async e => {
      e.preventDefault(); setBusy(true); setErr('');
      try {
        const d = await api('/api/admin/users', 'POST', { ...f, permissions: clamp(f.role, perms) });
        onCreated(d.email_error ? `Login created, but the email wasn’t sent: ${d.email_error}` : d.emailed_to ? `Login created. Details sent to ${d.emailed_to}` : 'Login created');
      }
      catch (x) { setErr((x as Error).message); }
      setBusy(false);
    }}>
      <h2 className="text-base font-semibold text-white">Add a login</h2>
      <div className="flex flex-wrap gap-2">
        <input className={`${input} flex-1 min-w-[200px]`} type="email" required placeholder="email@gmn.com" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} />
        {f.sendInvite
          ? <input className={`${input} flex-1 min-w-[200px]`} type="email" placeholder="Contact email (if different)" value={f.contactEmail} onChange={e => setF({ ...f, contactEmail: e.target.value })} />
          : <input className={`${input} w-48`} type="password" required minLength={12} placeholder="Password (12+)" autoComplete="new-password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} />}
        <select className={input} value={f.role} onChange={e => { const role = e.target.value as StaffRole; setF({ ...f, role }); setPerms(role === 'admin' ? PRESETS[2].perms : ROLE_DEFAULTS[role]); }}>
          <option value="admin">Staff</option>
          <option value="coach">Coach</option>
          <option value="marketer">Marketer</option>
        </select>
        {f.role === 'coach' && <input className={`${input} w-48`} required placeholder="Coach name (as on sheet)" value={f.coachName} onChange={e => setF({ ...f, coachName: e.target.value })} />}
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-300"><input type="checkbox" checked={f.sendInvite} onChange={e => setF({ ...f, sendInvite: e.target.checked, password: '' })} /> Email them a link to set their own password</label>
      <p className="text-xs text-slate-500">
        {f.role === 'coach' ? COACH_NOTE : f.role === 'marketer' ? 'Marketer logins land on /marketer.' : 'Staff logins land on the first admin page they can open.'}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-slate-500 mr-1">Quick set:</span>
        {f.role !== 'coach' && PRESETS.map(p => <button key={p.label} type="button" onClick={() => setPerms(clamp(f.role, p.perms))} className="text-xs px-2.5 py-1 rounded-full border border-slate-700 text-slate-300 hover:border-slate-500 hover:text-white">{p.label}</button>)}
      </div>
      <PermissionGrid value={perms} onChange={setPerms} disabled={busy} role={f.role} />
      {err && <p className="text-sm text-red-300 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{err}</p>}
      <button type="submit" disabled={busy} className="bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm font-semibold px-4 py-2 rounded-lg">{busy ? 'Creating…' : 'Create login'}</button>
    </form>
  );
}

function describe(a: AuditRow): string {
  const d = a.detail as { added?: string[]; removed?: string[]; resetToDefaults?: boolean; role?: string; permissions?: string[] };
  const names = (xs?: string[]) => (xs || []).map(x => PERM_LABEL.get(x as Permission) || x).join(', ');
  switch (a.action) {
    case 'create': return `created a ${d.role === 'admin' ? 'staff' : d.role} login (${(d.permissions || []).length} permissions)`;
    case 'permissions': return [d.resetToDefaults ? 'reset to defaults' : '', d.added?.length ? `granted ${names(d.added)}` : '', d.removed?.length ? `removed ${names(d.removed)}` : ''].filter(Boolean).join('; ') || 'saved permissions (no change)';
    case 'disable': return 'disabled the login';
    case 'enable': return 'enabled the login';
    case 'password_reset': return 'set a new password';
    case 'delete': return `deleted the ${String(d.role || '')} login`;
    case 'rename': return `renamed the coach to "${String((a.detail as { coachName?: string }).coachName || '')}"`;
    case 'login_email': return `emailed ${(a.detail as { kind?: string }).kind === 'invite' ? 'login details' : 'a password reset link'} to ${String((a.detail as { to?: string }).to || '')}`;
    case 'contact_email': { const m = a.detail as { to?: string; cc?: string[] }; return `set emails: contact ${m.to || '(the login email)'}${m.cc?.length ? `, CC ${m.cc.join(', ')}` : ''}`; }
    case 'email_settings': return 'changed the outgoing email settings';
    case 'login_link_rotated': return 'generated a new auto-login link';
    case 'impersonate': return `viewed the portal as this ${String(d.role || 'user')} login`;
    case 'credentials': { const c = a.detail as { via?: string; to?: string; auto_login?: boolean; set_password?: boolean }; const what = [c.auto_login ? 'auto-login link' : '', c.set_password ? 'set-password link' : ''].filter(Boolean).join(' + '); return c.via === 'copy' ? `copied login details (${what}) to send by hand` : `emailed login details (${what}) to ${String(c.to || '')}`; }
    case 'meta_data_refused': return `⚠ was refused ${(a.detail as { kind?: string }).kind === 'live' ? 'live' : 'cached'} Meta data (staff logins can't call client-only data addresses; not something the app does)`;
    default: return a.action;
  }
}

export default function UsersManager({ initialUsers, initialAudit, meId, viewAsIds = [] }: { initialUsers: StaffListRow[]; initialAudit: AuditRow[]; meId: string; viewAsIds?: string[] }) {
  const [users, setUsers] = useState(initialUsers);
  const [audit, setAudit] = useState(initialAudit);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  const [type, setType] = useState<'' | StaffRole | 'disabled'>('');
  const [toast, setToast] = useState('');

  const reload = async () => {
    const res = await fetch('/api/admin/users', { cache: 'no-store' });
    if (res.ok) { const d = await res.json(); setUsers(d.users); setAudit(d.audit); }
  };
  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(''), m.length > 40 ? 10000 : 2500); };

  const shown = useMemo(() => users.filter(u =>
    (type === 'disabled' ? u.disabled : !type || u.role === type) &&
    (!q || `${u.email} ${u.coachName}`.toLowerCase().includes(q.toLowerCase()))), [users, q, type]);
  const counts = useMemo(() => ({ admin: users.filter(u => u.role === 'admin').length, coach: users.filter(u => u.role === 'coach').length, marketer: users.filter(u => u.role === 'marketer').length, disabled: users.filter(u => u.disabled).length }), [users]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-white">Users &amp; Access</h1>
          <p className="text-sm text-slate-400 mt-0.5">Every staff login and exactly what it can do. Changes apply on the person&apos;s next click. Client logins aren&apos;t listed — they only ever see their own dashboard.</p>
        </div>
        <button type="button" onClick={() => setAdding(a => !a)} className="bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold px-4 py-2 rounded-lg">{adding ? 'Close' : '+ Add login'}</button>
      </div>

      {adding && <AddUser onCreated={async msg => { setAdding(false); await reload(); flash(msg); }} />}

      <div className="flex flex-wrap items-center gap-2">
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search email or coach name…"
          className="h-9 flex-1 min-w-[200px] max-w-sm bg-slate-900 border border-slate-700 focus:border-blue-500 rounded-lg px-3 text-sm text-white placeholder-slate-500 outline-none" />
        <div className="inline-flex h-9 rounded-lg border border-slate-700 p-0.5 bg-slate-900">
          {([['', `All ${users.length}`], ['admin', `Staff ${counts.admin}`], ['coach', `Coaches ${counts.coach}`], ['marketer', `Marketers ${counts.marketer}`], ['disabled', `Disabled ${counts.disabled}`]] as const).map(([k, l]) => (
            <button key={k} type="button" onClick={() => setType(k)} className={`px-3 text-sm rounded-md ${type === k ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'}`}>{l}</button>
          ))}
        </div>
        {toast && <span className="ml-auto text-sm text-emerald-300">{toast}</span>}
      </div>

      <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
        {shown.length === 0 && <p className="px-4 py-8 text-center text-sm text-slate-500">No logins match.</p>}
        {shown.map(u => {
          const isOpen = open === u.id;
          return (
            <div key={u.id} className="border-b border-slate-800 last:border-0">
              <button type="button" onClick={() => setOpen(isOpen ? null : u.id)} aria-expanded={isOpen}
                className="w-full text-left px-4 py-3 flex flex-wrap items-center gap-x-4 gap-y-1 hover:bg-slate-800/40">
                <span className="flex items-center gap-2 min-w-0 flex-1 basis-64">
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${u.disabled ? 'bg-red-400' : 'bg-emerald-400'}`} />
                  <span className={`truncate text-sm font-medium ${u.disabled ? 'text-slate-500 line-through' : 'text-white'}`}>{u.email}</span>
                  {u.id === meId && <span className="text-[10px] text-slate-500">(you)</span>}
                </span>
                <span className={`text-[11px] px-1.5 py-0.5 rounded ${ROLE_STYLE[u.role]}`}>{ROLE_LABEL[u.role]}{u.role === 'coach' && u.coachName ? ` · ${u.coachName}` : ''}</span>
                <span className="text-xs text-slate-400 w-40" title={u.perms.map(p => PERM_LABEL.get(p)).join('\n')}>
                  {u.perms.length === ALL_PERMISSIONS.length ? 'Full access' : u.perms.length === 0 ? <span className="text-amber-300">No access</span> : `${u.perms.length} of ${ALL_PERMISSIONS.length} permissions`}
                  <span className="text-slate-600"> · {u.stored === null ? 'defaults' : 'custom'}</span>
                </span>
                <span className="text-xs text-slate-500 w-44">{u.disabled ? <span className="text-red-300">Disabled</span> : <>Last sign-in {fmt(u.lastLogin)}</>}</span>
                <span className="text-slate-600">{isOpen ? '▾' : '›'}</span>
              </button>
              {isOpen && (
                <UserEditor key={`${u.id}:${u.perms.join(',')}:${u.disabled}`} user={u} meId={meId} canViewAs={viewAsIds.includes(u.id) && !u.disabled} onEmailed={reload}
                  onSaved={(patch, msg) => { setUsers(us => us.map(x => x.id === u.id ? { ...x, ...patch } : x)); flash(msg); reload(); }} />
              )}
            </div>
          );
        })}
      </div>

      <details className="bg-slate-900 border border-slate-800 rounded-xl">
        <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-white">Change history <span className="text-xs font-normal text-slate-500">({audit.length} most recent)</span></summary>
        <div className="border-t border-slate-800 max-h-96 overflow-y-auto">
          {audit.length === 0 && <p className="px-4 py-6 text-sm text-slate-500">No changes yet.</p>}
          {audit.map(a => (
            <div key={a.id} className="px-4 py-2 text-sm border-b border-slate-800/60 last:border-0">
              <span className="text-slate-500 text-xs mr-2">{fmt(a.at)}</span>
              <span className="text-slate-300">{a.actorEmail}</span> <span className="text-slate-400">{describe(a)}</span>
              {a.targetEmail && <> <span className="text-slate-500">for</span> <span className="text-slate-300">{a.targetEmail}</span></>}
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}
