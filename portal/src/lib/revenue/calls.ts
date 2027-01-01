// Shared "Reached out" and "Talked" check-offs on a scorecard's call list.
// Kept per departure, so a client who comes back and leaves again starts clean.
import { query } from '@/lib/db';

export interface CallCheck { reachedAt: string | null; talkedAt: string | null; by: string }

export async function loadCallChecks(ids: string[]): Promise<Map<string, CallCheck>> {
  if (!ids.length) return new Map();
  const rows = await query<{ id: string; reached_at: Date | null; talked_at: Date | null; updated_by: string }>(
    `SELECT id, reached_at, talked_at, updated_by FROM revenue_calls WHERE id = ANY($1)`, [ids]);
  return new Map(rows.map(r => [r.id, { reachedAt: r.reached_at?.toISOString() ?? null, talkedAt: r.talked_at?.toISOString() ?? null, by: r.updated_by }]));
}

/** Talked means reached too; taking back "reached" takes back "talked". Dates already there stay. */
export async function saveCallCheck(id: string, client: string, field: 'reached' | 'talked', on: boolean, by: string): Promise<CallCheck> {
  const set = field === 'talked'
    ? on ? `talked_at = COALESCE(revenue_calls.talked_at, NOW()), reached_at = COALESCE(revenue_calls.reached_at, NOW())` : `talked_at = NULL`
    : on ? `reached_at = COALESCE(revenue_calls.reached_at, NOW())` : `reached_at = NULL, talked_at = NULL`;
  const [r] = await query<{ reached_at: Date | null; talked_at: Date | null }>(
    `INSERT INTO revenue_calls (id, client, reached_at, talked_at, updated_by, updated_at)
     VALUES ($1, $2, CASE WHEN $3 THEN NOW() END, CASE WHEN $3 AND $4 THEN NOW() END, $5, NOW())
     ON CONFLICT (id) DO UPDATE SET ${set}, client = EXCLUDED.client, updated_by = EXCLUDED.updated_by, updated_at = NOW()
     RETURNING reached_at, talked_at`, [id, client, on, field === 'talked', by]);
  return { reachedAt: r.reached_at?.toISOString() ?? null, talkedAt: r.talked_at?.toISOString() ?? null, by };
}
