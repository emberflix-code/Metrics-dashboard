// Turns GHL's API objects into small, comparable snapshots, and compares two of
// them. Pure functions. Data keys are the labels staff read; keys starting with
// "_" are kept for comparing only. "uid:<id>" values are GHL users (named when
// the change is saved, so renaming a user never looks like a calendar change).
import { createHash } from 'crypto';
import type { Action, Change, Kind } from './shared';

type Obj = Record<string, unknown>;
export type Value = string | string[];
/** One saved version of a form or survey: GHL names who saved it. */
export interface Version { at: string; byId: string; byName: string }
export interface Item { id: string; name: string; data: Record<string, Value>; updatedAt: string | null; createdAt: string | null; by: string; history?: Version[] }

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
export const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
const s = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)).trim().slice(0, 300);
const yes = (v: unknown): string => (v ? 'Yes' : 'No');
const iso = (v: unknown): string | null => { const t = v ? Date.parse(String(v)) : NaN; return Number.isFinite(t) ? new Date(t).toISOString() : null; };
/** For code and possible secrets: we only need to know that it changed. */
const hashed = (v: unknown): string => { const t = s(v) && (typeof v === 'string' ? v : JSON.stringify(v)); return t ? `hash:${createHash('sha256').update(t).digest('hex').slice(0, 16)}` : ''; };
const sorted = (a: string[]) => Array.from(new Set(a.filter(Boolean))).sort();
const SECRET = /key|token|secret|passw|pwd|credential|\bpin\b/i;

/** GHL's connection ids start with their creation time (first 8 hex characters, seconds). */
export function idTime(id: string): string | null {
  if (!/^[0-9a-f]{24}/i.test(id)) return null;
  const t = parseInt(id.slice(0, 8), 16) * 1000;
  return t > Date.UTC(2015, 0, 1) && t < Date.now() + 86_400_000 ? new Date(t).toISOString() : null;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const clock = (h: unknown, m: unknown) => { const H = Number(h) || 0; return `${H % 12 || 12}:${String(Number(m) || 0).padStart(2, '0')} ${H < 12 ? 'AM' : 'PM'}`; };
function openHours(v: unknown): string[] {
  const out: string[] = [];
  for (const o of list(v)) for (const d of Array.isArray(o.daysOfTheWeek) ? o.daysOfTheWeek : []) for (const h of list(o.hours)) out.push(`${DAYS[Number(d)] ?? d} ${clock(h.openHour, h.openMinute)} – ${clock(h.closeHour, h.closeMinute)}`);
  return sorted(out);
}
const amount = (n: unknown, unit: unknown) => (n === undefined || n === null || n === '' ? '' : `${s(n)} ${s(unit)}`.trim());

const base = (o: Obj, name: unknown = o.name): Item => ({ id: s(o.id || o._id), name: s(name) || '(no name)', data: {}, updatedAt: null, createdAt: null, by: '' });

const plainText = (v: unknown) => s(String(v ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' '));
/** A form or survey with its details (reader adds them); without them only the name is compared. */
function formItem(o: Obj): Item | null {
  if (o.deleted === true) return null;
  const item: Item = { ...base(o), createdAt: iso(o.dateAdded), updatedAt: iso(o.dateUpdated), by: o.updatedBy ? `uid:${s(o.updatedBy)}` : '', data: { Name: s(o.name) } };
  const form = isObj(o.formData) && isObj(o.formData.form) ? o.formData.form : null;
  if (!form) return item;
  const slides = list(form.slides);
  const fields = (slides.length ? slides.flatMap(x => list(x.slideData)) : list(form.fields)).map(f => ({ label: plainText(f.label) || s(f.tag) || s(f.type), required: f.required === true }));
  const act = isObj(form.formAction) ? form.formAction : {};
  item.data = {
    ...item.data, Fields: fields.map(f => f.label), 'Required fields': sorted(fields.filter(f => f.required).map(f => f.label)),
    'Goes to after submitting': s(act.redirectUrl), 'Thank-you message': plainText(act.thankyouText), 'Facebook pixel': s(form.fbPixelId), 'Conditional logic': hashed(form.conditionalLogic),
  };
  item.history = list(o.versionHistory).map(v => ({ at: iso(v.updatedAt) ?? '', byId: s(v.updatedBy), byName: s(v.updatedByUser) })).filter(v => v.at).sort((a, b) => b.at.localeCompare(a.at));
  return item;
}

export const NORMALIZE: Record<Kind, (o: Obj) => Item | null> = {
  connection: o => {
    if (o.deleted === true) return null;
    const meta = isObj(o.meta) ? o.meta : {};
    const platform = s(o.platform);
    return {
      ...base(o), id: `${platform}:${s(o.originId) || s(o.id)}`, name: `${s(o.name) || '(no name)'} (${platform === 'facebook' ? 'Facebook' : platform === 'instagram' ? 'Instagram' : platform})`,
      createdAt: idTime(s(o.oauthId)) ?? idTime(s(o.id)),
      data: {
        Active: yes(o.active !== false), Expired: yes(o.isExpired), 'Missing permissions': sorted(Array.isArray(meta.missingScopes) ? meta.missingScopes.map(s) : []),
        _login: s(o.oauthId), _record: s(o.id), _platform: platform, _expires: iso(o.expire) ?? '',
      },
    };
  },
  workflow: o => ({ ...base(o), updatedAt: iso(o.updatedAt), createdAt: iso(o.createdAt), data: { Name: s(o.name), Status: s(o.status), _version: s(o.version) } }),
  calendar: o => ({
    ...base(o),
    data: {
      Name: s(o.name), Active: yes(o.isActive !== false), Type: s(o.calendarType), 'Open hours': openHours(o.openHours),
      'Team members': sorted(list(o.teamMembers).filter(m => m.selected !== false).map(m => (m.userId ? `uid:${s(m.userId)}` : ''))),
      'Appointment length': amount(o.slotDuration, o.slotDurationUnit), 'Time between slots': amount(o.slotInterval, o.slotIntervalUnit),
      'Buffer after': amount(o.slotBuffer, o.slotBufferUnit), 'Buffer before': amount(o.preBuffer, o.preBufferUnit),
      'Bookings per slot': s(o.appointmentPerSlot ?? o.appoinmentPerSlot), 'Bookings per day': s(o.appointmentPerDay ?? o.appoinmentPerDay),
      'Minimum notice': amount(o.allowBookingAfter, o.allowBookingAfterUnit), 'Can book ahead': amount(o.allowBookingFor, o.allowBookingForUnit),
      'Auto-confirm': yes(o.autoConfirm), 'Can reschedule': yes(o.allowReschedule), 'Can cancel': yes(o.allowCancellation),
      'Booking link': s(o.widgetSlug || o.slug), 'Redirect after booking': s(o.formSubmitRedirectURL), 'Form id': s(o.formId), 'Custom dates': hashed(list(o.availabilities).length ? o.availabilities : ''),
    },
  }),
  user: o => {
    if (o.deleted === true) return null;
    const roles = isObj(o.roles) ? o.roles : {};
    return { ...base(o, o.name || o.email), data: { Name: s(o.name), Email: s(o.email), Role: s(roles.role), Type: s(roles.type), Permissions: sorted((Array.isArray(o.scopes) ? o.scopes : []).map(s)), 'Only assigned data': sorted((Array.isArray(o.scopesAssignedToOnly) ? o.scopesAssignedToOnly : []).map(s)) } };
  },
  funnel: o => (o.deleted === true ? null : {
    ...base(o), updatedAt: iso(o.dateUpdated), createdAt: iso(o.dateAdded), by: o.updatedBy ? `uid:${s(o.updatedBy)}` : '',
    data: { Name: s(o.name), Type: s(o.type), Pages: list(o.steps).map(x => s(x.name)).filter(Boolean), Path: s(o.url), 'Tracking code in the head': hashed(o.trackingCodeHead), 'Tracking code in the body': hashed(o.trackingCodeBody), _domain: s(o.domainId) },
  }),
  pipeline: o => ({ ...base(o), updatedAt: iso(o.dateUpdated), createdAt: iso(o.dateAdded), data: { Name: s(o.name), Stages: list(o.stages).map(x => s(x.name)).filter(Boolean) } }),
  form: formItem,
  survey: formItem,
  custom_field: o => ({ ...base(o), createdAt: iso(o.dateAdded), data: { Name: s(o.name), Type: s(o.dataType), Options: sorted((Array.isArray(o.picklistOptions) ? o.picklistOptions : []).map(s)) } }),
  custom_value: o => ({ ...base(o), data: { Name: s(o.name), Value: SECRET.test(`${s(o.name)} ${s(o.fieldKey)}`) ? hashed(o.value) : s(o.value) } }),
  tag: o => ({ ...base(o), data: { Name: s(o.name) } }),
  location: o => {
    const set = isObj(o.settings) ? o.settings : {}, perms = isObj(o.permissions) ? o.permissions : {};
    return {
      ...base(o), name: 'Account settings',
      data: {
        'Account name': s(o.name), Address: [o.address, o.city, o.state, o.postalCode, o.country].map(s).filter(Boolean).join(', '), Website: s(o.website), 'Time zone': s(o.timezone), Email: s(o.email), Phone: s(o.phone),
        Owner: [o.firstName, o.lastName].map(s).filter(Boolean).join(' '), Domain: s(o.domain), 'Email service': s(o.defaultEmailService),
        'Allow duplicate contacts': yes(set.allowDuplicateContact), 'Allow duplicate opportunities': yes(set.allowDuplicateOpportunity), 'Merge Facebook contacts by name': yes(set.allowFacebookNameMerge),
        'Features on': sorted(Object.keys(perms).filter(k => perms[k] === true).map(k => k.replace(/Enabled$/, ''))),
      },
    };
  },
};

export interface Held { id: string; name: string; data: Record<string, Value>; updatedAt: string | null }
export interface Found { action: Action; changes: Change[]; changedAt: string | null; saves: number | null; by: string }

/** Areas where GHL dates every edit. */
export const EDITS_DATED: Kind[] = ['workflow', 'funnel', 'form', 'survey'];

/** What changed between the saved snapshot and what GHL returns now; null = nothing worth logging. */
export function compare(kind: Kind, was: Held, now: Item): Found | null {
  const changes: Change[] = [];
  for (const [field, after] of Object.entries(now.data)) {
    // A field we started reading after the snapshot was taken isn't a change.
    if (field.startsWith('_') || !(field in was.data)) continue;
    const before = was.data[field];
    if (Array.isArray(after) || Array.isArray(before)) {
      const a = Array.isArray(before) ? before : [], b = Array.isArray(after) ? after : [];
      const added = b.filter(x => !a.includes(x)), removed = a.filter(x => !b.includes(x));
      if (added.length || removed.length) changes.push({ field, ...(added.length && { added }), ...(removed.length && { removed }) });
      else if (a.join('\n') !== b.join('\n')) changes.push({ field, before: 'previous order', after: 'new order' });
    } else if (before !== after) {
      changes.push(before.startsWith('hash:') || after.startsWith('hash:')
        ? { field, before: before ? 'set' : 'empty', after: !after ? 'empty' : before ? 'changed' : 'set' } : { field, before, after });
    }
  }
  if (kind === 'connection' && was.data._login && now.data._login && (was.data._login !== now.data._login || was.data._record !== now.data._record)) {
    return { action: 'reconnected', changes, changedAt: was.data._login !== now.data._login ? now.createdAt : idTime(String(now.data._record)), saves: null, by: '' };
  }
  const moved = !!now.updatedAt && now.updatedAt !== was.updatedAt;
  const saves = kind === 'workflow' ? Number(now.data._version) - Number(was.data._version) : NaN;
  // Workflows, funnels, forms and surveys: GHL says "edited" without saying what, so the edit itself is logged.
  const silentEdit = EDITS_DATED.includes(kind) && !!was.updatedAt && moved;
  if (!changes.length && !silentEdit) return null;
  return { action: 'edited', changes, changedAt: moved ? now.updatedAt : null, saves: saves > 0 ? saves : null, by: moved ? now.by : '' };
}
