// Plain-English text for access_audit rows (Users & Access history, Activity
// page). Plain module so client components can use it.
import { ENTRY, isAccessRole, ROLES } from './permissions';

export function describeAudit(a: { action: string; detail: Record<string, unknown> }): string {
  const by = a.detail.viewed_as_by ? ` (really ${String(a.detail.viewed_as_by)}, using View as)` : '';
  return label(a) + by;
}

function label(a: { action: string; detail: Record<string, unknown> }): string {
  const d = a.detail as { added?: string[]; removed?: string[]; resetToDefaults?: boolean; role?: string; accessRole?: string; permissions?: string[] };
  const names = (xs?: string[]) => (xs || []).map(x => ENTRY.get(x)?.label || x).join(', ');
  const role = isAccessRole(d.accessRole) ? ROLES[d.accessRole].label : '';
  switch (a.action) {
    case 'create': return `created a ${role || (d.role === 'admin' ? 'staff' : d.role)} login (${(d.permissions || []).length} ticks)`;
    case 'permissions': return [role ? `changed the role to ${role}` : '', d.resetToDefaults ? 'reset to defaults' : '', d.added?.length ? `gave ${names(d.added)}` : '', d.removed?.length ? `took away ${names(d.removed)}` : ''].filter(Boolean).join('; ') || 'saved permissions (no change)';
    case 'disable': return 'disabled the login';
    case 'enable': return 'enabled the login';
    case 'password_reset': return 'set a new password';
    case 'delete': return `deleted the ${String(d.role || '')} login`;
    case 'rename': return `renamed the coach to "${String((a.detail as { coachName?: string }).coachName || '')}"`;
    case 'login_email': return `emailed ${(a.detail as { kind?: string }).kind === 'invite' ? 'login details' : 'a password reset link'} to ${String((a.detail as { to?: string }).to || '')}`;
    case 'contact_email': { const m = a.detail as { to?: string; cc?: string[] }; return `set emails: main ${m.to || 'not set'}${m.cc?.length ? `, CC ${m.cc.join(', ')}` : ''}`; }
    case 'email_settings': return 'changed the outgoing email settings';
    case 'login_link_rotated': return 'made a new auto-login link';
    case 'login_link_copied': return 'copied the auto-login link';
    case 'impersonate': return `viewed the portal as this ${String(d.role || 'user')} login`;
    case 'credentials': { const c = a.detail as { via?: string; to?: string; auto_login?: boolean; set_password?: boolean }; const what = [c.auto_login ? 'auto-login link' : '', c.set_password ? 'set-password link' : ''].filter(Boolean).join(' + '); return c.via === 'copy' ? `copied login details (${what}) to send by hand` : `emailed login details (${what}) to ${String(c.to || '')}`; }
    case 'meta_data_refused': return `⚠ was refused ${(a.detail as { kind?: string }).kind === 'live' ? 'live' : 'cached'} Meta data (staff logins can't call client-only data addresses; not something the app does)`;
    case 'claude_connected': return `connected ${String((a.detail as { app?: string }).app || 'Claude')} to this login (read-only)`;
    case 'booking_calendars.save': return 'changed the booking calendars';
    case 'qa_reminder_saved': return `changed the QA check settings (reminder email ${(a.detail as { enabled?: boolean }).enabled ? 'on' : 'off'})`;
    case 'qa_reminder_sent': return 'sent the QA reminder email';
    case 'marketing_log.map_actor': return 'linked a Meta person in Marketing logs';
    case 'marketing_log.approved': return 'approved a change for the client in Marketing logs';
    case 'marketing_log.internal': return 'kept a change internal in Marketing logs';
    case 'marketing_log.clear': return 'cleared an approval in Marketing logs';
    default: return a.action.replace(/[._]/g, ' ');
  }
}
