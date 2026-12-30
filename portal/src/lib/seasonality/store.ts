// Seasonality phase 1: saving and reading club_monthly_stats, and the refresh
// run (all months once, then last month + this month every night). Internal
// only — superadmin page now, coach forecast later; never shown to clients.
import { query, pool } from '@/lib/db';
import { loadCoachClients, type CoachClient } from '@/lib/coach/scope';
import type { CoachContext } from '@/lib/coachAuth';
import { boardYesterday } from '@/lib/coach/dateRange';
import { computeClubMonths, monthsThrough, addMonths, FIRST_MONTH, type ClubMonthsResult } from './monthly';

export type RefreshScope = 'recent' | 'all';
const CONCURRENCY = 4;

/** Group used for the season pattern (user decision 2026-12-30). */
export type ClubGroup = 'Alloy PT' | 'Anytime Fitness' | 'Other';
export function clubGroup(name: string): ClubGroup {
  if (/\balloy\b/i.test(name)) return 'Alloy PT';
  if (/anytime\s*fitness|\bAF\b/i.test(name)) return 'Anytime Fitness';
  return 'Other';
}

/** Active clubs, rollups left out (they would count their clubs twice). */
export async function seasonalityClubs(): Promise<CoachClient[]> {
  const all = await loadCoachClients({ isAdmin: true, coachName: '' } as CoachContext);
  return all.filter(c => !c.isRollup);
}

export function refreshMonths(scope: RefreshScope, now: Date = new Date()): string[] {
  const current = `${boardYesterday(now).slice(0, 7)}-01`;
  return monthsThrough(scope === 'all' ? FIRST_MONTH : addMonths(current, -1), now);
}

/** Replace the club's rows for `months` with `r` (months with nothing are removed). */
export async function saveClubMonths(clientId: string, months: string[], r: ClubMonthsResult): Promise<void> {
  if (!months.length) return;
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query(`DELETE FROM club_monthly_stats WHERE client_id = $1 AND month = ANY($2::date[])`, [clientId, months]);
    for (const m of r.months) {
      await db.query(
        `INSERT INTO club_monthly_stats (client_id, month, until_day, spend, meta_spend, google_spend, leads, meta_leads, google_leads,
                                         bookings_total, bookings_paid, sales, leads_source, complete, warnings, meta_results, computed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, NOW())`,
        [clientId, m.month, m.until, m.spend, m.metaSpend, m.googleSpend, m.leads, m.metaLeads, m.googleLeads,
          m.bookingsTotal, m.bookingsPaid, m.sales, r.leadsSource, m.complete, r.warnings, m.metaResults]);
    }
    await db.query('COMMIT');
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    db.release();
  }
}

export interface RefreshStatus {
  running: boolean;
  scope: RefreshScope | '';
  startedAt: string | null;
  finishedAt: string | null;
  startedBy: string;
  total: number;
  done: number;
  failed: { club: string; error: string }[];
}

let status: RefreshStatus = { running: false, scope: '', startedAt: null, finishedAt: null, startedBy: '', total: 0, done: 0, failed: [] };

export function refreshStatus(): RefreshStatus {
  return { ...status, failed: [...status.failed] };
}

/**
 * Recount every active club for `scope` and save it. Runs in this process;
 * returns false (and does nothing) when a refresh is already running.
 */
export async function runRefresh(scope: RefreshScope, by: string, opts: { clientIds?: string[] } = {}): Promise<boolean> {
  if (status.running) return false;
  status = { running: true, scope, startedAt: new Date().toISOString(), finishedAt: null, startedBy: by, total: 0, done: 0, failed: [] };
  // Only a run over every club is recorded (it's what turns the nightly top-up on).
  const allClubs = !opts.clientIds?.length;
  try {
    if (allClubs) await query(
      `INSERT INTO club_monthly_run (id, scope, started_at, finished_at, clubs, failed, started_by) VALUES (1, $1, NOW(), NULL, 0, 0, $2)
       ON CONFLICT (id) DO UPDATE SET scope = EXCLUDED.scope, started_at = NOW(), finished_at = NULL, clubs = 0, failed = 0, started_by = EXCLUDED.started_by`,
      [scope, by]);
    let clubs = await seasonalityClubs();
    if (opts.clientIds?.length) clubs = clubs.filter(c => opts.clientIds!.includes(c.id));
    const months = refreshMonths(scope);
    status.total = clubs.length;
    let next = 0;
    const worker = async () => {
      while (next < clubs.length) {
        const c = clubs[next++];
        try {
          await saveClubMonths(c.id, months, await computeClubMonths(c, months));
        } catch (err) {
          status.failed.push({ club: c.name, error: (err instanceof Error ? err.message : 'failed').slice(0, 160) });
        }
        status.done++;
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    if (allClubs) await query(`UPDATE club_monthly_run SET finished_at = NOW(), clubs = $1, failed = $2 WHERE id = 1`, [clubs.length, status.failed.length]);
    return true;
  } finally {
    status.running = false;
    status.finishedAt = new Date().toISOString();
  }
}

export interface StatsRow {
  clientId: string; name: string; group: ClubGroup; month: string; until: string;
  spend: number; metaSpend: number | null; googleSpend: number | null;
  leads: number | null; metaLeads: number | null; googleLeads: number | null;
  bookingsTotal: number | null; bookingsPaid: number | null; sales: number | null; metaResults: number | null;
  leadsSource: string; complete: boolean; warnings: string[]; computedAt: string;
}

type Row = {
  client_id: string; name: string; month: string; until_day: string; spend: string; meta_spend: string | null; google_spend: string | null;
  leads: number | null; meta_leads: number | null; google_leads: number | null; bookings_total: number | null; bookings_paid: number | null;
  sales: number | null; meta_results: number | null; leads_source: string; complete: boolean; warnings: string[]; computed_at: Date;
};
const num = (v: string | null) => (v === null ? null : Number(v));

export async function readStats(opts: { clientId?: string } = {}): Promise<StatsRow[]> {
  const rows = await query<Row>(
    `SELECT s.client_id, c.name, to_char(s.month, 'YYYY-MM-DD') AS month, to_char(s.until_day, 'YYYY-MM-DD') AS until_day,
            s.spend::text AS spend, s.meta_spend::text AS meta_spend, s.google_spend::text AS google_spend,
            s.leads, s.meta_leads, s.google_leads, s.bookings_total, s.bookings_paid, s.sales, s.meta_results,
            s.leads_source, s.complete, s.warnings, s.computed_at
       FROM club_monthly_stats s JOIN clients c ON c.id = s.client_id
      WHERE c.active AND NOT c.is_rollup AND ($1::uuid IS NULL OR s.client_id = $1::uuid)
      ORDER BY c.name, s.month`, [opts.clientId || null]);
  return rows.map(r => ({
    clientId: r.client_id, name: r.name, group: clubGroup(r.name), month: r.month, until: r.until_day,
    spend: Number(r.spend), metaSpend: num(r.meta_spend), googleSpend: num(r.google_spend),
    leads: r.leads, metaLeads: r.meta_leads, googleLeads: r.google_leads,
    bookingsTotal: r.bookings_total, bookingsPaid: r.bookings_paid, sales: r.sales, metaResults: r.meta_results,
    leadsSource: r.leads_source, complete: r.complete, warnings: r.warnings || [], computedAt: r.computed_at.toISOString(),
  }));
}

export async function lastRun(): Promise<{ scope: string; startedAt: string | null; finishedAt: string | null; clubs: number; failed: number; startedBy: string } | null> {
  const [r] = await query<{ scope: string; started_at: Date | null; finished_at: Date | null; clubs: number; failed: number; started_by: string }>(
    `SELECT scope, started_at, finished_at, clubs, failed, started_by FROM club_monthly_run WHERE id = 1`).catch(() => []);
  return r ? { scope: r.scope, startedAt: r.started_at?.toISOString() ?? null, finishedAt: r.finished_at?.toISOString() ?? null, clubs: r.clubs, failed: r.failed, startedBy: r.started_by } : null;
}
