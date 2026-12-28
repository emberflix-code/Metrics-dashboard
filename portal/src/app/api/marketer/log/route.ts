import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi, can } from '@/lib/staffAuth';
import { query } from '@/lib/db';
import { listChanges } from '@/lib/marketingLog';
import { CATEGORY_LABEL, type ChangeCategory } from '@/lib/metaActivityFormat';

const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };
const UUID = /^[0-9a-f-]{36}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

function todayEt(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}

/** Log ranges include today (changes, unlike results, are final as soon as they happen). Agency (ET) days. */
function logRange(preset: string | null, since: string | null, until: string | null): { preset: string; since: string; until: string } {
  const today = todayEt();
  if (preset === 'custom' && since && until && ISO.test(since) && ISO.test(until)) return { preset, since, until };
  if (preset === 'today') return { preset, since: today, until: today };
  if (preset === 'yesterday') { const y = addDays(today, -1); return { preset, since: y, until: y }; }
  if (preset === 'this_month') return { preset, since: `${today.slice(0, 8)}01`, until: today };
  if (preset === 'last_month') {
    const end = addDays(`${today.slice(0, 8)}01`, -1);
    return { preset, since: `${end.slice(0, 8)}01`, until: end };
  }
  const days = Math.max(1, Math.min(730, Number(preset) || 7));
  return { preset: String(days), since: addDays(today, -(days - 1)), until: today };
}

// Marketing log (staff only). Marketers see their own changes unless a client
// is picked; "Manage users" logins see everyone.
export async function GET(req: NextRequest) {
  const staff = await requireStaffApi('marketer.view');
  if (staff instanceof NextResponse) return staff;
  const sp = req.nextUrl.searchParams;
  const range = logRange(sp.get('preset'), sp.get('since'), sp.get('until'));
  const client = sp.get('client') || '';
  const categories = (sp.get('categories') || '').split(',').filter((c): c is ChangeCategory => c in CATEGORY_LABEL);
  const result = await listChanges(
    { userId: staff.id, seeAll: can(staff, 'users.manage') || can(staff, 'marketing_log.publish'), canPublish: can(staff, 'marketing_log.publish') },
    {
      since: range.since, until: range.until,
      clientId: UUID.test(client) ? client : undefined,
      marketer: sp.get('marketer') || undefined,
      accountId: sp.get('account') || undefined,
      categories: categories.length ? categories : undefined,
      search: sp.get('q') || undefined,
      includeMinor: sp.get('minor') === '1',
      toReview: sp.get('review') === '1',
    });
  // Marketer filter options: logins linked to a Meta person, plus people not linked yet.
  const marketers = await query<{ value: string; label: string; linked: boolean }>(
    `SELECT DISTINCT ON (value) value, label, linked FROM (
       SELECT a.user_id::text AS value, u.email AS label, true AS linked FROM marketer_meta_actors a JOIN users u ON u.id = a.user_id WHERE a.kind <> 'ignore'
       UNION ALL
       SELECT 'actor:' || a.actor_id, a.actor_name, false FROM marketer_meta_actors a WHERE a.user_id IS NULL AND a.kind <> 'ignore' AND a.actor_name <> 'Meta'
     ) x ORDER BY value, label`);
  const [state] = await query<{ last_run_at: string | null; synced_until: string | null }>(
    `SELECT MAX(last_run_at)::text AS last_run_at, MIN(synced_until)::text AS synced_until FROM meta_activity_state`);
  return NextResponse.json({
    ...result, range, marketers: marketers.sort((a, b) => Number(b.linked) - Number(a.linked) || a.label.localeCompare(b.label)),
    lastRunAt: state?.last_run_at ?? null,
    canPublish: can(staff, 'marketing_log.publish'), canMap: can(staff, 'users.manage'), seeAll: can(staff, 'users.manage') || can(staff, 'marketing_log.publish'),
    canClients: can(staff, 'clients.view'),
  }, NO_STORE);
}
