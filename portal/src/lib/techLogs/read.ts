// Tech logs page data: history (newest first), open alerts and check status.
import { query } from '@/lib/db';
import { type TechAlert, type TechEvent, type TechLogsPage } from './shared';

const MAX_ROWS = 5000;
export interface TechFilter { club: string; kind: string; item: string; q: string; since: string; until: string }

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const like = (q: string) => `%${q.replace(/[\\%_]/g, m => `\\${m}`)}%`;

export async function loadTechLogs(f: TechFilter): Promise<TechLogsPage> {
  const p: unknown[] = [], where: string[] = [];
  const add = (sql: string, v: unknown) => { p.push(v); where.push(sql.replace('?', `$${p.length}`)); };
  if (f.club) add('e.location_id = ?', f.club);
  if (f.kind) add('e.kind = ?', f.kind);
  if (f.item) add('e.item_id = ?', f.item);
  if (f.q) add(`(e.item_name || ' ' || e.club || ' ' || e.by_name || ' ' || e.changes::text) ILIKE ?`, like(f.q));
  if (DAY.test(f.since)) add(`e.at >= ?::date::timestamp AT TIME ZONE 'America/New_York'`, f.since);
  if (DAY.test(f.until)) add(`e.at < (?::date + 1)::timestamp AT TIME ZONE 'America/New_York'`, f.until);

  const [rows, alerts, [run], states, [first]] = await Promise.all([
    query<{ id: string; location_id: string; client_id: string | null; club: string; kind: TechEvent['kind']; item_id: string; item_name: string; action: TechEvent['action']; changes: TechEvent['changes']; at: Date; exact: boolean; after_check: Date | null; by_name: string; saves: number | null; source: 'check' | 'csv'; note: string }>(
      `SELECT e.* FROM ghl_config_events e ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY e.at DESC, e.id DESC LIMIT ${MAX_ROWS + 1}`, p),
    query<{ id: string; client_id: string | null; club: string; kind: 'connection' | 'leads'; message: string; opened_at: Date; closed_at: Date | null }>(
      `SELECT id, client_id, club, kind, message, opened_at, closed_at FROM ghl_config_alerts WHERE (closed_at IS NULL OR closed_at > NOW() - INTERVAL '14 days') ORDER BY closed_at DESC NULLS FIRST, kind DESC, club LIMIT 200`),
    query<{ running: boolean; finished_at: Date | null }>(`SELECT running AND started_at > NOW() - INTERVAL '45 minutes' AS running, finished_at FROM ghl_config_run WHERE id = 1`),
    query<{ location_id: string; club: string; errors: Record<string, string>; active: boolean }>(
      `SELECT s.location_id, s.club, s.errors, EXISTS (SELECT 1 FROM clients c WHERE btrim(c.ghl_location_id) = s.location_id AND c.active AND NOT c.is_rollup AND COALESCE(c.ghl_token_enc, '') <> '') AS active FROM ghl_config_state s ORDER BY s.club`),
    query<{ since: Date | null }>(`SELECT MIN(first_seen_at) AS since FROM ghl_config_items`),
  ]);
  const live = states.filter(s => s.active);
  return {
    events: rows.slice(0, MAX_ROWS).map(r => ({ id: r.id, locationId: r.location_id, clientId: r.client_id, club: r.club, kind: r.kind, itemId: r.item_id, item: r.item_name, action: r.action, changes: r.changes, at: r.at.toISOString(), exact: r.exact, after: r.after_check?.toISOString() ?? null, by: r.by_name, saves: r.saves, source: r.source, note: r.note })),
    truncated: rows.length > MAX_ROWS,
    alerts: alerts.map((a): TechAlert => ({ id: a.id, clientId: a.client_id, club: a.club, kind: a.kind, message: a.message, openedAt: a.opened_at.toISOString(), closedAt: a.closed_at?.toISOString() ?? null })),
    status: {
      running: !!run?.running, lastFinishedAt: run?.finished_at?.toISOString() ?? null, clubs: live.length, since: first?.since?.toISOString() ?? null,
      failed: live.filter(s => Object.keys(s.errors).length).map(s => ({ club: s.club, error: Object.entries(s.errors).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join('; ') })),
    },
    clubs: states.map(s => ({ id: s.location_id, name: s.club })),
  };
}

export async function openTechAlertCount(): Promise<number> {
  const [r] = await query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM ghl_config_alerts WHERE closed_at IS NULL`).catch(() => [{ n: 0 }]);
  return r?.n ?? 0;
}
