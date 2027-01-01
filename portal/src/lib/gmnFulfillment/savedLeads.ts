// Lead counts the GMN Fulfillment dashboard already made, per club and period, so the page
// opens without waiting for GHL. Counting stays in lib/revenue/ads.ts; this only
// keeps the answers. Server only.
import { query } from '@/lib/db';
import { addDays } from '@/lib/coach/dateRange';
import type { ClubLeads, Leads, LeadStore } from '@/lib/revenue/ads';

interface SavedLeads { days: [string, number][]; total: number }
interface SavedCounts { ghl: { all: SavedLeads; google: SavedLeads; notGoogle: SavedLeads } | null; sheet: SavedLeads | null }
const pack = (l: Leads): SavedLeads => ({ days: Array.from(l.byDay), total: l.total });
const unpack = (l: SavedLeads): Leads => ({ byDay: new Map(l.days), total: l.total });

const FRESH_MS = 18 * 60 * 60 * 1000;
/** Leads can still be tagged or merged for a few days; a count made after that is kept for good. */
const SETTLED_DAYS = 3;
const isFresh = (until: string, countedAt: Date, now: Date) =>
  now.getTime() - countedAt.getTime() < FRESH_MS || countedAt.toISOString().slice(0, 10) >= addDays(until, SETTLED_DAYS);

export interface Range { since: string; until: string }

/** One store per range, in the same order. */
export async function leadStores(clientIds: string[], ranges: Range[], now: Date = new Date()): Promise<LeadStore[]> {
  const rows = clientIds.length ? await query<{ client_id: string; since: string; until: string; settings: string; counts: SavedCounts; counted_at: Date }>(
    `SELECT client_id, to_char(since, 'YYYY-MM-DD') AS since, to_char(until, 'YYYY-MM-DD') AS until, settings, counts, counted_at
       FROM fulfillment_leads WHERE client_id = ANY($1) AND (since, until) IN (SELECT * FROM unnest($2::date[], $3::date[]))`,
    [clientIds, ranges.map(r => r.since), ranges.map(r => r.until)]).catch(err => {
    console.error('[gmn fulfillment] saved leads not read', err instanceof Error ? err.message : err);
    return [];
  }) : [];
  return ranges.map((r): LeadStore => {
    const mine = new Map(rows.filter(x => x.since === r.since && x.until === r.until).map(x => [x.client_id, x]));
    return {
      get(clientId, settings) {
        const x = mine.get(clientId);
        if (!x || x.settings !== settings) return null;
        const g = x.counts.ghl;
        const leads: ClubLeads = { ghl: g && { all: unpack(g.all), google: unpack(g.google), notGoogle: unpack(g.notGoogle) }, sheet: x.counts.sheet && unpack(x.counts.sheet) };
        return { leads, fresh: isFresh(r.until, new Date(x.counted_at), now) };
      },
      async put(clientId, settings, leads) {
        const g = leads.ghl;
        const counts: SavedCounts = { ghl: g && { all: pack(g.all), google: pack(g.google), notGoogle: pack(g.notGoogle) }, sheet: leads.sheet && pack(leads.sheet) };
        await query(
          `INSERT INTO fulfillment_leads (client_id, since, until, settings, counts, counted_at) VALUES ($1, $2, $3, $4, $5, NOW())
           ON CONFLICT (client_id, since, until) DO UPDATE SET settings = EXCLUDED.settings, counts = EXCLUDED.counts, counted_at = NOW()`,
          [clientId, r.since, r.until, settings, JSON.stringify(counts)]).catch(err => console.error('[gmn fulfillment] leads not saved', err instanceof Error ? err.message : err));
      },
    };
  });
}

/** Counts of unfinished weeks and months that nobody can pick any more. */
export async function dropOldCounts(today: string): Promise<void> {
  await query(`DELETE FROM fulfillment_leads WHERE until < $1::date AND counted_at::date < until + $2::int`, [addDays(today, -40), SETTLED_DAYS]);
}
