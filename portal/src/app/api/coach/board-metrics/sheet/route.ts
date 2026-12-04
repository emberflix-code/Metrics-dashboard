import { NextRequest, NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized } from '@/lib/coachAuth';
import { loadCoachClients } from '@/lib/coach/scope';
import { resolveRequestRange } from '@/lib/coach/dateRange';
import { query } from '@/lib/db';
import { fetchSheetRows } from '@/lib/sheets';

// Sheet Leads board column — the Leads column of the client's leads sheet
// tab(s), summed over the range by the sheet's own Day column. Same count the
// client dashboard's Leads card shows in sheet mode (every row on the tab, no
// campaign filter; a rollup's pipe-joined tabs are summed). Needs a Google
// Sheet fetch per client, so it's opt-in per row like GHL / CPA. Requested ids
// are intersected with the session's own scope; 4 at a time.
const CONCURRENCY = 4;

export async function POST(req: NextRequest) {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  const body = await req.json().catch(() => ({}));
  const { since, until } = resolveRequestRange(body.range);
  const requested = new Set<string>(Array.isArray(body.clientIds) ? body.clientIds.map(String) : []);

  const scoped = (await loadCoachClients(ctx, { adminCoachFilter: typeof body.coachFilter === 'string' ? body.coachFilter : '' }))
    .filter(c => requested.has(c.id) && c.hasLeadsSheet).slice(0, 60);
  if (!scoped.length) return NextResponse.json({ rows: {} });

  const configs = await query<{ id: string; sheet_id: string; sheet_tab: string }>(
    `SELECT id, sheet_id, sheet_tab FROM clients WHERE id = ANY($1)`, [scoped.map(c => c.id)]);

  const rows: Record<string, { sheet_leads: number } | { error: string }> = {};
  let next = 0;
  async function worker() {
    while (next < configs.length) {
      const c = configs[next++];
      try {
        const { rows: sheetRows, failedTabs } = await fetchSheetRows(c.sheet_id.trim(), c.sheet_tab);
        if (failedTabs.length) throw new Error(`Sheet tab(s) failed to load: ${failedTabs.join(', ')}`);
        rows[c.id] = { sheet_leads: sheetRows.filter(r => r.day >= since && r.day <= until).reduce((s, r) => s + (r.leads || 0), 0) };
      } catch (err) {
        rows[c.id] = { error: (err instanceof Error ? err.message : 'Sheet fetch failed').slice(0, 200) };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, configs.length) }, worker));
  return NextResponse.json({ rows, range: { since, until } }, { headers: { 'Cache-Control': 'no-store' } });
}
