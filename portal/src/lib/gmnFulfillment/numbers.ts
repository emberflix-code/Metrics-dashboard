// The GMN Fulfillment dashboard's numbers, from our own data: spend from the saved Meta and
// Google numbers, leads the way each club's dashboard counts them (lib/revenue/ads.ts).
// Server only. Trends follow Michael's number run:
//   trend      this week's cost per lead against the day before it (Friday to Sunday: against last week)
//   lastTrend  last week's cost per lead against the week before
import type { CoachClient } from '@/lib/coach/scope';
import { addDays } from '@/lib/coach/dateRange';
import { adRows, googleRowsByName, type AdRow } from '@/lib/revenue/ads';
import type { Period } from '@/lib/revenue/periods';
import { leadStores, type Range } from './savedLeads';
import type { Tier } from '@/lib/fulfillmentSheet/rules';
import { trendOf, type Trend } from './rules';

export interface RowNumbers {
  spend: number;
  leads: number | null;
  cpl: number | null;
  tier: Tier | null;
  trend: Trend;
  lastSpend: number;
  lastLeads: number | null;
  lastCpl: number | null;
  lastTrend: Trend;
  /** The period's last day on its own. */
  lastDay: AdRow['lastDay'] | null;
  /** The leads are read from GHL or a sheet, so Refresh counts them again. */
  live: boolean;
  /** No lead count yet. */
  pending: boolean;
  /** Shows a saved count that should be counted again. */
  recount: boolean;
  error: string;
}
/** `key` is `<client id>:Meta` or `:Google`. */
export interface Numbers extends RowNumbers { key: string; clientId: string; platform: AdRow['platform'] }

/** The periods before this one: the last two weeks, or the day or month before. */
export function before(p: Period): Range[] {
  if (p.by === 'day') return [{ since: addDays(p.since, -1), until: addDays(p.since, -1) }];
  if (p.by === 'week') return [7, 14].map(n => ({ since: addDays(p.since, -n), until: addDays(p.since, 6 - n) }));
  const until = addDays(p.since, -1);
  return [{ since: `${until.slice(0, 7)}-01`, until }];
}

/** With `readLive`, missing and old lead counts are made now and saved (`clients` should be a few). */
export async function loadNumbers(clients: CoachClient[], p: Period, readLive: boolean, force = false): Promise<Numbers[]> {
  const ranges = [p, ...before(p)];
  const stores = await leadStores(clients.map(c => c.id), ranges);
  const read = (i: number) => adRows(clients, { ...p, ...ranges[i] }, readLive, stores[i], force && i === 0);
  const all: AdRow[][] = [];
  // One after the other when counting: the second period reuses the first one's download.
  if (readLive) for (let i = 0; i < ranges.length; i++) all.push(await read(i));
  else all.push(...await Promise.all(ranges.map((_, i) => read(i))));
  return withTrends(all, p);
}

/** The same for Google Ads campaigns found by name (rules.ts omegaCampaigns); `key` is the id given. */
export async function loadGoogleByName(names: { id: string; name: string; filter: string }[], p: Period): Promise<Numbers[]> {
  return withTrends(await Promise.all([p, ...before(p)].map(r => googleRowsByName(names, { ...p, ...r }))), p)
    .map(n => ({ ...n, key: n.clientId }));
}

/** The first period's rows, with what came before them. */
function withTrends(all: AdRow[][], p: Period): Numbers[] {
  const [last, older] = all.slice(1).map(rows => new Map(rows.map(r => [r.id, r])));
  return all[0].map(r => {
    const was = last.get(r.id), first = older?.get(r.id);
    const parts = [r, was, first].filter((x): x is AdRow => !!x);
    return {
      key: r.id, clientId: r.clientId, platform: r.platform, spend: r.spend, leads: r.leads, cpl: r.cpl, tier: r.tier,
      trend: p.by === 'week' ? trendOf(r.cpl, p.until < addDays(p.since, 3) ? was?.cpl ?? null : r.cplDayBefore) : trendOf(r.cpl, was?.cpl ?? null),
      lastSpend: was?.spend ?? 0, lastLeads: was?.leads ?? (was?.spend ? null : 0), lastCpl: was?.cpl ?? null, lastTrend: first ? trendOf(was?.cpl ?? null, first.cpl) : '',
      lastDay: r.lastDay, live: parts.some(x => x.live), pending: r.pending, recount: parts.some(x => x.recount || (x !== r && x.pending)), error: r.error,
    };
  });
}
