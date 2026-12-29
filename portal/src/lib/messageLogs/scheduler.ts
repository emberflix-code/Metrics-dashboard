// Copies new messages every 30 minutes. The last finish time lives in the
// database, so a deploy neither skips a run nor repeats one.
import { query } from '@/lib/db';
import { runMessageLogs } from './sync';

const EVERY_MINUTES = 30;
const TICK_MS = 5 * 60 * 1000;
let started = false;

async function tick() {
  const [r] = await query<{ due: boolean }>(`SELECT NOT EXISTS (SELECT 1 FROM ghl_message_run WHERE id = 1 AND finished_at > NOW() - make_interval(mins => $1)) AS due`, [EVERY_MINUTES]);
  if (!r?.due) return;
  const t0 = Date.now(), res = await runMessageLogs();
  if (!res) return;
  const failed = res.filter(x => x.error);
  if (failed.length) console.error('[MESSAGE-LOGS]', JSON.stringify({ step: 'club:errors', clubs: failed.map(x => ({ club: x.club, error: x.error })) }));
  console.log('[MESSAGE-LOGS]', JSON.stringify({ step: 'done', clubs: res.length, read: res.reduce((n, x) => n + x.read, 0), ms: Date.now() - t0 }));
}

export function startMessageLogsScheduler() {
  if (started) return;
  started = true;
  const run = () => void tick().catch(err => console.error('[MESSAGE-LOGS]', JSON.stringify({ step: 'failed', error: err instanceof Error ? err.message : String(err) })));
  setTimeout(run, 4 * 60 * 1000); // after boot-time schema statements and the Tech logs start
  setInterval(run, TICK_MS);
}
