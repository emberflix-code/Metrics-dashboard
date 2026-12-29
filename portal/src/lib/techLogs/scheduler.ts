// Runs the GHL check every 3 hours. The last finish time lives in the database,
// so a deploy (which restarts the process) neither skips a check nor repeats one.
import { query } from '@/lib/db';
import { runTechLogs } from './sync';
import { qaEmailTick } from './qaEmail';

const EVERY_HOURS = 3;
const TICK_MS = 10 * 60 * 1000;
let started = false;

async function tick() {
  const [r] = await query<{ due: boolean }>(
    `SELECT NOT EXISTS (SELECT 1 FROM ghl_config_run WHERE id = 1 AND finished_at > NOW() - make_interval(hours => $1)) AS due`, [EVERY_HOURS]);
  if (!r?.due) return;
  const t0 = Date.now();
  const res = await runTechLogs({ log: x => { if (Object.keys(x.errors).length) console.error('[TECH-LOGS]', JSON.stringify({ step: 'club:errors', club: x.club, errors: x.errors })); } });
  if (res) console.log('[TECH-LOGS]', JSON.stringify({ step: 'done', clubs: res.length, changes: res.reduce((n, x) => n + x.events, 0), ms: Date.now() - t0 }));
}

export function startTechLogsScheduler() {
  if (started) return;
  started = true;
  const run = () => void tick().catch(err => console.error('[TECH-LOGS]', JSON.stringify({ step: 'failed', error: err instanceof Error ? err.message : String(err) })));
  setTimeout(run, 2 * 60 * 1000); // let boot-time schema statements finish first
  setInterval(run, TICK_MS);
  setInterval(() => void qaEmailTick().catch(err => console.error('[TECH-LOGS]', JSON.stringify({ step: 'email:failed', error: err instanceof Error ? err.message : String(err) }))), TICK_MS);
}
