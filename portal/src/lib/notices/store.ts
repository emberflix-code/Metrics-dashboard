// Saves what each check finds. A notification closes itself once the problem is
// gone; if it comes back later it opens again as new.
import { query } from '@/lib/db';
import { runNoticeCheck, type CheckResult } from './check';
import { NOTICE_KINDS, type NoticeRow, type NoticesPage } from './shared';

const EVERY_MINUTES = 60;
const STALE_MINUTES = 10;
const FIXED_DAYS = 7;

export async function saveNotices({ notices, unchecked }: CheckResult): Promise<void> {
  const keys = notices.map(n => n.key);
  for (const n of notices) {
    await query(
      `INSERT INTO client_notices (key, kind, title, detail, client_id, href, action) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (key) DO UPDATE SET title = $3, detail = $4, client_id = $5, href = $6, action = $7, updated_at = NOW(),
         opened_at = CASE WHEN client_notices.closed_at IS NULL THEN client_notices.opened_at ELSE NOW() END,
         hidden_at = CASE WHEN client_notices.closed_at IS NULL THEN client_notices.hidden_at END,
         hidden_by = CASE WHEN client_notices.closed_at IS NULL THEN client_notices.hidden_by ELSE '' END, closed_at = NULL`,
      [n.key, n.kind, n.title, n.detail, n.clientId, n.href, n.action]);
  }
  await query(`UPDATE client_notices SET closed_at = NOW() WHERE closed_at IS NULL AND NOT key = ANY($1) AND kind = ANY($2)`, [keys, NOTICE_KINDS.filter(k => !unchecked.includes(k))]);
}

/** Runs a check and saves it. false = one is already running. */
export async function refreshNotices(): Promise<boolean> {
  const claimed = await query(
    `INSERT INTO client_notice_run (id, started_at, running) VALUES (1, NOW(), true)
     ON CONFLICT (id) DO UPDATE SET started_at = NOW(), running = true WHERE NOT client_notice_run.running OR client_notice_run.started_at < NOW() - make_interval(mins => $1)
     RETURNING id`, [STALE_MINUTES]);
  if (!claimed.length) return false;
  try {
    const r = await runNoticeCheck();
    await saveNotices(r);
    await query(`UPDATE client_notice_run SET running = false, finished_at = NOW(), problems = $1 WHERE id = 1`, [r.problems]);
    return true;
  } catch (err) {
    await query(`UPDATE client_notice_run SET running = false, problems = $1 WHERE id = 1`, [['The last check didn’t finish.']]).catch(() => {});
    throw err;
  }
}

type Row = { key: string; kind: NoticeRow['kind']; title: string; detail: string; href: string; action: string; opened_at: Date; closed_at: Date | null; hidden_by: string; hidden_at: Date | null };
export async function loadNotices(): Promise<NoticesPage> {
  const [rows, [run]] = await Promise.all([
    query<Row>(`SELECT * FROM client_notices WHERE closed_at IS NULL OR closed_at > NOW() - make_interval(days => $1) ORDER BY opened_at DESC, title`, [FIXED_DAYS]),
    query<{ finished_at: Date | null; running: boolean; problems: string[] }>(`SELECT finished_at, running AND started_at > NOW() - make_interval(mins => $1) AS running, problems FROM client_notice_run WHERE id = 1`, [STALE_MINUTES]),
  ]);
  const all = rows.map((r): NoticeRow => ({
    key: r.key, kind: r.kind, title: r.title, detail: r.detail, href: r.href, action: r.action,
    openedAt: r.opened_at.toISOString(), closedAt: r.closed_at?.toISOString() ?? null, hiddenBy: r.hidden_by, hiddenAt: r.hidden_at?.toISOString() ?? null,
  }));
  return {
    open: all.filter(n => !n.closedAt && !n.hiddenAt), hidden: all.filter(n => !n.closedAt && n.hiddenAt), fixed: all.filter(n => n.closedAt).sort((a, b) => b.closedAt!.localeCompare(a.closedAt!)),
    checkedAt: run?.finished_at?.toISOString() ?? null, running: !!run?.running, problems: run?.problems ?? [],
  };
}

/** The red number in the menu. */
export async function openNoticeCount(): Promise<number> {
  const [r] = await query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM client_notices WHERE closed_at IS NULL AND hidden_at IS NULL`).catch(() => [{ n: 0 }]);
  return r?.n ?? 0;
}

export async function setNoticeHidden(key: string, hidden: boolean, by: string): Promise<boolean> {
  const r = await query(`UPDATE client_notices SET hidden_at = CASE WHEN $2 THEN NOW() END, hidden_by = CASE WHEN $2 THEN $3 ELSE '' END WHERE key = $1 AND closed_at IS NULL RETURNING key`, [key, hidden, by]);
  return r.length > 0;
}

// The last finish time is in the database, so a deploy neither skips a check nor repeats one.
let started = false;
export function startNoticeScheduler() {
  if (started) return;
  started = true;
  const tick = async () => {
    const [r] = await query<{ due: boolean }>(`SELECT NOT EXISTS (SELECT 1 FROM client_notice_run WHERE id = 1 AND GREATEST(finished_at, started_at) > NOW() - make_interval(mins => $1)) AS due`, [EVERY_MINUTES]);
    if (r?.due) await refreshNotices();
  };
  const run = () => void tick().catch(err => console.error('[NOTICES]', err instanceof Error ? err.message : err));
  setTimeout(run, 3 * 60_000); // after the boot-time schema statements
  setInterval(run, 5 * 60_000);
}
