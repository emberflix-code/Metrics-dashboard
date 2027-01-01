// Counts the leads the GMN Fulfillment dashboard opens with once a day, after 8 AM Eastern
// (the nightly ad and GHL syncs are done by then): the latest day, week and month
// and the ones before them. Clubs already counted are skipped, so a deploy only
// fills what's missing, and a club that can't be read is tried once per day of data.
import { BOARD_TZ, boardToday } from '@/lib/coach/dateRange';
import { loadCoachClients } from '@/lib/coach/scope';
import { adDataThrough } from '@/lib/revenue/ads';
import { pickPeriod, type Period } from '@/lib/revenue/periods';
import { loadNumbers } from './numbers';
import { dropOldCounts } from './savedLeads';

const TICK_MS = 15 * 60 * 1000;
const LANES = 2;
let started = false, running = false;
let tried = { newest: '', ids: new Set<string>() };

/** Returns how many clubs were counted. */
export async function fillSavedLeads(): Promise<number> {
  const clients = (await loadCoachClients({ isAdmin: true, coachName: '' })).filter(c => !c.isRollup);
  const { newest } = await adDataThrough(clients);
  if (tried.newest !== newest) tried = { newest, ids: new Set() };
  const todo = new Map<string, Period[]>();
  for (const by of ['week', 'day', 'month']) {
    const p = pickPeriod(by, '', newest);
    for (const n of await loadNumbers(clients, p, false)) {
      if ((n.pending || n.recount) && !tried.ids.has(n.clientId)) todo.set(n.clientId, Array.from(new Set([...(todo.get(n.clientId) ?? []), p])));
    }
  }
  const queue = Array.from(todo);
  await Promise.all(Array.from({ length: LANES }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [id, periods] = next, club = clients.filter(c => c.id === id);
      tried.ids.add(id);
      // One period after the other: they share the club's GHL download.
      for (const p of periods) await loadNumbers(club, p, true).catch(err => console.error('[FULFILLMENT]', JSON.stringify({ step: 'club failed', id, error: err instanceof Error ? err.message : String(err) })));
    }
  }));
  await dropOldCounts(boardToday());
  return todo.size;
}

async function tick() {
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: BOARD_TZ, hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  if (running || hour < 8) return;
  running = true;
  const t0 = Date.now();
  try {
    const clubs = await fillSavedLeads();
    if (clubs) console.log('[FULFILLMENT]', JSON.stringify({ step: 'leads counted', clubs, ms: Date.now() - t0 }));
  } finally { running = false; }
}

export function startFulfillmentScheduler() {
  if (started) return;
  started = true;
  const run = () => void tick().catch(err => console.error('[FULFILLMENT]', JSON.stringify({ step: 'failed', error: err instanceof Error ? err.message : String(err) })));
  setTimeout(run, 8 * 60 * 1000);
  setInterval(run, TICK_MS);
}
