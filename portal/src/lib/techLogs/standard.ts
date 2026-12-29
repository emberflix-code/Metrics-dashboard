// The setup every club should have, and which changes are risky. Pure functions.
// The standard is GMN's own lead template as it stands in most clubs' GHL
// (Dec 2026: 54 of 58 Alloy clubs and all 6 Anytime Fitness clubs have it).
import { isAdFormSubmission } from '@/lib/ghl';
import type { CheckKey, Severity, TechEvent } from './shared';

export interface SetItem { kind: string; id: string; name: string; data: Record<string, string | string[] | undefined>; updatedAt: string | null }
export interface ClubSetup { locationId: string; leadsTags: string[]; bookingIds: string[]; left: string[]; /** A Facebook or Instagram message came in during the last 30 days. */ social: boolean; items: SetItem[]; /** Areas the last check read; the others are skipped. */ read: Set<string> }
export interface Finding { check: CheckKey; key: string; severity: Severity; title: string; message: string; since: string | null }

const isAdForm = (name: string) => isAdFormSubmission('', name, true, '');
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const text = (v: string | string[] | undefined) => (typeof v === 'string' ? v : '');
const names = (a: string[]) => (a.length > 6 ? `${a.slice(0, 6).join('; ')}; and ${a.length - 6} more` : a.join('; '));

/** The lead workflows, by purpose, so a club's own "- V2" copy counts as the same one. */
export const LEAD_WORKFLOWS: { key: string; label: string; severity: Severity; is: (n: string) => boolean }[] = [
  { key: 'form', label: '0.1 New Ad Lead - Form Submission', severity: 'high', is: n => /new ad lead/.test(n) && /form submission/.test(n) },
  { key: 'confirm', label: '0.2 Appointment Confirmation', severity: 'high', is: n => /new ad lead/.test(n) && /appointment confirmation/.test(n) },
  { key: 'remind', label: '0.3 Appointment Reminders', severity: 'high', is: n => /new ad lead/.test(n) && /appointment reminders/.test(n) },
  { key: 'cancelled', label: '0.4 Cancelled nurturing', severity: 'medium', is: n => /new ad lead/.test(n) && /cancelled/.test(n) },
  { key: 'noshow', label: '0.4.5 No show nurturing', severity: 'medium', is: n => /new ad lead/.test(n) && /no show/.test(n) },
  { key: 'status', label: '0.6 Appointment status', severity: 'medium', is: n => /new ad lead/.test(n) && /appointment stat/.test(n) },
  { key: 'dnd', label: 'Tool.01 Enable DND (opt-outs)', severity: 'medium', is: n => (/new ad lead/.test(n) && /enable dnd/.test(n)) || /\bopt out\b/.test(n) },
  { key: 'alert', label: 'Tool.03 Alert user', severity: 'medium', is: n => /new ad lead/.test(n) && /alert user/.test(n) },
];
export const isLeadWorkflow = (name: string) => LEAD_WORKFLOWS.some(w => w.is(norm(name)));
/** Blank ones leave a gap in the texts sent to leads. */
const DETAILS = ['location name', 'location address', 'location phone number', 'ad offer', 'coach name', 'email appointment notification'];

export function checkSetup(c: ClubSetup): Finding[] {
  const out: Finding[] = [];
  const of = (k: string) => c.items.filter(i => i.kind === k);
  const add = (check: CheckKey, key: string, severity: Severity, title: string, message: string, since: string | null = null) => out.push({ check, key: `setup:${check}:${key}`, severity, title, message, since });

  if (c.read.has('workflow')) {
    const wf = of('workflow'), found = LEAD_WORKFLOWS.map(w => ({ w, have: wf.filter(i => w.is(norm(i.name))) }));
    const on = (f: typeof found[number]) => f.have.some(i => i.data.Status === 'published');
    if (found.every(f => !f.have.length)) add('workflows', 'none', 'medium', 'Our lead workflows aren’t installed', 'None of our lead workflows (0.1 to 0.6 and the tools) are in this GHL account. If the club runs its own follow-up on purpose, mark this as not a problem.');
    else if (!found.some(on)) {
      const last = found.flatMap(f => f.have).map(i => i.updatedAt).filter((x): x is string => !!x).sort().pop() ?? null;
      add('workflows', 'alloff', 'high', 'All our lead workflows are off', `Every one of our lead workflows here is turned off: ${names(found.filter(f => f.have.length).map(f => f.w.label))}. New ad leads get no automatic texts from them.`, last);
    } else for (const f of found.filter(x => !on(x))) {
      const last = f.have.map(i => i.updatedAt).filter((x): x is string => !!x).sort().pop() ?? null;
      if (f.have.length) add('workflows', f.w.key, f.w.severity, `Workflow is off: ${f.w.label}`, `“${f.have[0].name}” is in the account but turned off.`, last);
      else add('workflows', f.w.key, f.w.severity, `Workflow is missing: ${f.w.label}`, 'Our template has this workflow and this account doesn’t. If the club has its own version, mark this as not a problem.');
    }
  }
  if (c.read.has('calendar')) {
    const cals = of('calendar'), live = cals.filter(i => i.data.Active === 'Yes');
    for (const id of c.bookingIds) {
      const cal = cals.find(i => i.id === id);
      if (!cal) add('calendar', `gone:${id}`, 'high', 'The booking calendar is gone', 'The calendar this client’s dashboard counts bookings from isn’t in GHL any more. Bookings would show as zero.');
      else if (cal.data.Active !== 'Yes') add('calendar', `off:${id}`, 'high', `The booking calendar is off: ${cal.name}`, 'Leads can’t book on it while it’s off.');
    }
    if (!c.bookingIds.length && !live.some(i => i.data.Type !== 'personal')) add('calendar', 'none', 'high', 'No booking calendar is on', 'There’s no active calendar leads could book on.');
    for (const cal of live) if (cal.data.Type === 'round_robin' && Array.isArray(cal.data['Team members']) && !cal.data['Team members'].length) {
      add('calendar', `staff:${cal.id}`, c.bookingIds.includes(cal.id) ? 'high' : 'medium', `Nobody is assigned to a calendar: ${cal.name}`, 'It’s a team calendar with no team members, so it has no times to offer. Add someone or turn it off.');
    }
  }
  // Some clubs' messages arrive although GHL lists no page (3 of 22, Dec 2026).
  if (c.read.has('connection') && !c.social && !of('connection').some(i => i.data._platform === 'facebook')) add('connection', 'none', 'medium', 'No Facebook page is connected', 'GHL lists no Facebook page here, and no Facebook or Instagram message has come in for 30 days.');
  if (c.read.has('form')) {
    const ad = of('form').filter(i => isAdForm(i.name));
    if (!ad.length) add('form', 'none', 'medium', 'No ad form found', 'No form here has a name we recognise as our ad form, so its leads may not be counted.');
    for (const f of ad) if (Array.isArray(f.data.Fields) && f.data.Fields.length) {
      const has = (re: RegExp) => (f.data.Fields as string[]).some(x => re.test(x)), miss = [!has(/phone|mobile|cell/i) && 'phone', !has(/e-?mail/i) && 'email'].filter(Boolean);
      if (miss.length) add('form', `fields:${f.id}`, 'medium', `The ad form doesn’t ask for ${miss.join(' or ')}: ${f.name}`, 'Follow-up texts, calls or emails can’t reach these leads.');
    }
  }
  if (c.read.has('tag') && c.leadsTags.length && !of('tag').some(t => c.leadsTags.includes(t.name.trim().toLowerCase()))) add('tag', 'lead', 'high', 'The lead tag isn’t in GHL', `The dashboard counts leads by the tag ${c.leadsTags.map(t => `“${t}”`).join(' or ')}, which doesn’t exist in this account. Leads would show as zero.`);
  if (c.read.has('pipeline') && !of('pipeline').length) add('pipeline', 'none', 'medium', 'There’s no pipeline', 'Leads can’t be moved through stages without one.');
  if (c.read.has('custom_value')) {
    const blank = of('custom_value').filter(v => DETAILS.includes(norm(v.name)) && !text(v.data.Value).trim()).map(v => v.name.trim());
    if (blank.length) add('details', 'blank', blank.some(b => /offer|location name/i.test(b)) ? 'high' : 'medium', `Blank club details: ${blank.join(', ')}`, 'Any message that uses these custom values goes out with a gap in it.');
  }
  if (c.read.has('user')) for (const u of of('user')) {
    const email = text(u.data.Email).toLowerCase();
    if (email && c.left.includes(email)) add('logins', u.id, 'high', `Someone who left still has a login: ${u.name}`, `${email} is on your list of people who left. Remove the login in GHL.`);
  }
  return out;
}

export interface Risk { severity: Severity; title: string; message: string }
/** Changes someone should look at. Lead workflows and booking calendars are left to checkSetup, which knows when they're back. */
export function risky(e: Pick<TechEvent, 'kind' | 'action' | 'item' | 'changes' | 'by'>, item: { data: SetItem['data'] } | undefined, isBookingCalendar: boolean): Risk | null {
  const by = e.by ? ` by ${e.by}` : '', d = item?.data ?? {};
  const after = (f: string) => e.changes.find(c => c.field === f)?.after;
  if (e.kind === 'workflow') {
    if (isLeadWorkflow(e.item)) return null;
    if (e.action === 'removed' && d.Status === 'published') return { severity: 'high', title: `Live workflow deleted: ${e.item}`, message: `It was on when it was deleted${by}.` };
    if (e.action === 'edited' && after('Status') && after('Status') !== 'published') return { severity: 'medium', title: `Workflow turned off: ${e.item}`, message: `Turned off${by}.` };
  }
  if (e.kind === 'calendar' && !isBookingCalendar && d.Type !== 'personal') {
    if (e.action === 'removed' && d.Active === 'Yes') return { severity: 'medium', title: `Live calendar deleted: ${e.item}`, message: `It was on when it was deleted${by}.` };
    if (e.action === 'edited' && after('Active') === 'No') return { severity: 'medium', title: `Calendar turned off: ${e.item}`, message: `Turned off${by}.` };
  }
  if (e.kind === 'pipeline') {
    if (e.action === 'removed') return { severity: 'high', title: `Pipeline deleted: ${e.item}`, message: `Deleted${by}. Workflows that move leads through it stop working.` };
    const gone = e.changes.find(c => c.field === 'Stages')?.removed;
    if (gone?.length) return { severity: 'medium', title: `Pipeline stage removed: ${e.item}`, message: `Removed or renamed${by}: ${gone.join(', ')}. Check the workflows that use ${gone.length === 1 ? 'it' : 'them'}.` };
  }
  if ((e.kind === 'form' || e.kind === 'funnel') && e.action === 'removed') return { severity: e.kind === 'form' && isAdForm(e.item) ? 'high' : 'medium', title: `${e.kind === 'form' ? 'Form' : 'Funnel or website'} deleted: ${e.item}`, message: `Deleted${by}. Any ad or page that points to it stops working.` };
  if (e.kind === 'user' && !/@gym-members-now\.com$/i.test(text(d.Email))) {
    if (e.action === 'added' && d.Role === 'admin') return { severity: 'medium', title: `New admin login: ${e.item}`, message: `${text(d.Email) || e.item} was given admin access${by}. Make sure the club asked for it.` };
    if (e.action === 'edited' && after('Role') === 'admin') return { severity: 'medium', title: `Login made admin: ${e.item}`, message: `Role changed to admin${by}. Make sure the club asked for it.` };
  }
  if (e.kind === 'location' && after('Time zone')) return { severity: 'medium', title: 'Time zone changed', message: `Now ${after('Time zone')}${by}. Reminders and calendars follow it.` };
  return null;
}
/** The change was undone, so its flag can close by itself. */
export function undone(kind: string, title: string, item: SetItem | undefined): boolean {
  if (/deleted/.test(title)) return !!item;
  if (kind === 'workflow') return item?.data.Status === 'published';
  if (kind === 'calendar') return item?.data.Active === 'Yes';
  if (kind === 'user') return !item || item.data.Role !== 'admin';
  return false;
}
