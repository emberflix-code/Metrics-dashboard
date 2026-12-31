// Combined monday budgets (user rule 2026-12-30): a club with two or more
// ACTIVE rows on the monday client board (separate offers, or Meta + Google)
// has ONE monthly budget, the sum of the rows' "Ad Spend (Monthly)". The coach
// board, the scorecard pacing and the lead forecast read the club's budget
// through loadCoachClients, which applies this over the marketing sheet's
// figure. Server only.
//
// Read at most every 15 minutes (shared in-flight request); a stale copy is
// served while a fresh one loads. If monday can't be read (no token, error,
// slow), clubs keep the marketing sheet budget.
import { query } from '../db';
import { getMondayToken, fetchGroupItems } from '../monday';
import { MONDAY_GROUP, MONDAY_COL, isActiveBuild } from '../fulfillmentSheet/mondayColumns';
import { matchClub } from '../fulfillmentSheet/rules';

const TTL_MS = 15 * 60_000;
const RETRY_MS = 2 * 60_000;
const FIRST_WAIT_MS = 5_000;

export interface CombinedBudget { budget: number; rows: number }
let cache: { at: number; ok: boolean; byClient: Map<string, CombinedBudget> } | null = null;
let inflight: Promise<void> | null = null;

const num = (s: string | undefined) => { const n = Number((s || '').replace(/[$,]/g, '')); return s && Number.isFinite(n) ? n : null; };

async function load(): Promise<void> {
  try {
    const token = await getMondayToken();
    if (!token) { cache = { at: Date.now(), ok: false, byClient: new Map() }; return; }
    const [items, clubs] = await Promise.all([
      fetchGroupItems(token, Object.values(MONDAY_GROUP), [MONDAY_COL.budget, MONDAY_COL.build]),
      query<{ id: string; name: string }>(`SELECT id, name FROM clients WHERE active AND NOT is_rollup`),
    ]);
    const sums = new Map<string, CombinedBudget>();
    for (const i of items) {
      if (!isActiveBuild(i.v[MONDAY_COL.build])) continue;
      const club = matchClub(i.name, clubs);
      if (!club) continue;
      const s = sums.get(club.id) || { budget: 0, rows: 0 };
      s.budget += num(i.v[MONDAY_COL.budget]) || 0;
      s.rows += 1;
      sums.set(club.id, s);
    }
    const byClient = new Map(Array.from(sums.entries()).filter(([, s]) => s.rows >= 2 && s.budget > 0));
    cache = { at: Date.now(), ok: true, byClient };
  } catch (err) {
    console.error('[MONDAY-BUDGETS]', (err instanceof Error ? err.message : String(err)).slice(0, 200));
    cache = { at: Date.now() - TTL_MS + RETRY_MS, ok: false, byClient: cache?.byClient || new Map() };
  }
}

function refresh(): Promise<void> {
  if (!inflight) inflight = load().finally(() => { inflight = null; });
  return inflight;
}

/** Read after an await: refresh() may have filled the cache meanwhile. */
function currentBudgets(): Map<string, CombinedBudget> { return cache ? cache.byClient : new Map(); }

/** Club id → combined monthly budget, for clubs with 2+ active monday rows. */
export async function combinedMondayBudgets(): Promise<Map<string, CombinedBudget>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.byClient;
  if (cache) { void refresh(); return cache.byClient; }
  await Promise.race([refresh(), new Promise(r => setTimeout(r, FIRST_WAIT_MS))]);
  return currentBudgets();
}
