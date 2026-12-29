// Recounts last month + this month once a day, after 8 AM Eastern (the nightly
// ad and GHL syncs are done by then). Does nothing until a superadmin has run the
// first full refresh from Admin → Seasonality (club_monthly_run has a row), so a
// deploy alone never starts writing. The last run time lives in the database, so
// a deploy neither skips a day nor repeats one.
import { query } from '@/lib/db';
import { BOARD_TZ } from '@/lib/coach/dateRange';
import { runRefresh } from './store';

const TICK_MS = 15 * 60 * 1000;
let started = false;

function etHour(now: Date): number {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: BOARD_TZ, hour: 'numeric', hourCycle: 'h23' }).format(now));
}

async function tick() {
  if (etHour(new Date()) < 8) return;
  const [r] = await query<{ due: boolean }>(
    `SELECT finished_at IS NOT NULL AND finished_at < NOW() - INTERVAL '20 hours' AS due FROM club_monthly_run WHERE id = 1`).catch(() => []);
  if (!r?.due) return;
  const t0 = Date.now();
  if (await runRefresh('recent', 'nightly')) console.log('[SEASONALITY]', JSON.stringify({ step: 'done', scope: 'recent', ms: Date.now() - t0 }));
}

export function startSeasonalityScheduler() {
  if (started) return;
  started = true;
  const run = () => void tick().catch(err => console.error('[SEASONALITY]', JSON.stringify({ step: 'failed', error: err instanceof Error ? err.message : String(err) })));
  setTimeout(run, 6 * 60 * 1000);
  setInterval(run, TICK_MS);
}
