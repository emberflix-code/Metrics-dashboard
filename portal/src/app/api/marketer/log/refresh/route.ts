import { NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { query } from '@/lib/db';
import { syncAccountActivity } from '@/lib/metaActivity';

const MIN_INTERVAL_MS = 10 * 60_000;
const TOTAL_BUDGET_MS = 2 * 60_000;

// "Refresh from Meta" on the marketing log: reads each in-use ad account's
// activity log since its last run, so a change made this morning shows up
// before the nightly sync. At most once every 10 minutes for everyone.
export async function POST() {
  const staff = await requireStaffApi('marketer.view');
  if (staff instanceof NextResponse) return staff;
  const [last] = await query<{ last: string | null }>(`SELECT MAX(last_run_at)::text AS last FROM meta_activity_state`);
  if (last?.last && Date.now() - new Date(last.last).getTime() < MIN_INTERVAL_MS) {
    return NextResponse.json({ skipped: true, lastRunAt: last.last });
  }
  const rows = await query<{ ad_account_ids: string[] | null }>(
    `SELECT ad_account_ids FROM clients WHERE ad_account_ids IS NOT NULL AND array_length(ad_account_ids, 1) > 0`);
  const accounts = Array.from(new Set(rows.flatMap(r => r.ad_account_ids || [])));
  const started = Date.now();
  let inserted = 0, errors = 0, done = 0;
  for (const accountId of accounts) {
    const left = TOTAL_BUDGET_MS - (Date.now() - started);
    if (left < 5_000) break;
    const r = await syncAccountActivity(accountId, { deadlineMs: Math.min(30_000, left) });
    inserted += r.inserted;
    if (r.error) errors++;
    done++;
  }
  console.log('[MARKETING-LOG]', JSON.stringify({ step: 'refresh', by: staff.email, accounts: accounts.length, done, inserted, errors }));
  return NextResponse.json({ skipped: false, accounts: accounts.length, done, inserted, errors });
}
