// GMN Fulfillment dashboard rules, from Michael's daily number run (2027-01-02).
// Pure: no db, no network, so the page and the server share them. Colors, ad weeks
// and name matching are the Fulfillment sheet's (lib/fulfillmentSheet/rules.ts).
import { addDays } from '@/lib/coach/dateRange';
import { calendarWeek, type DayRange } from '@/lib/fulfillmentSheet/rules';

/** Cost per lead against an earlier one. '' = nothing to compare. */
export type Trend = 'UP' | 'DOWN' | 'SAME' | '';
export const trendOf = (now: number | null, was: number | null): Trend => (now === null || was === null ? '' : now > was ? 'UP' : now < was ? 'DOWN' : 'SAME');

/** Under this share of the leads booking, the booking rate is low. */
export const LOW_BOOKING_RATE = 40;

/** Omega's Google Ads campaigns, its Belmont club's included. */
export const OMEGA_GOOGLE = 'Omega|#5507';
/**
 * How to find the Google Ads campaigns of a monday row with no dashboard of its own, '' when
 * there's no safe way. Omega's regions are named the same on monday and in the campaigns
 * (“Midwest - Omega WI”); Belmont's campaigns carry its club number.
 */
export function omegaCampaigns(name: string): string {
  if (/\bbelmont\b/i.test(name)) return '#5507';
  return /\bomega\b/i.test(name) ? name.replace(/^\s*anytime fitness\s+/i, '').trim() : '';
}

/** Typed on monday next to what we count for the same days: spend matches within $1, leads exactly. */
export function mondayIsOff(ours: { spend: number; leads: number | null }, monday: { spend: number; leads: number }): { spend: boolean; leads: boolean } {
  return { spend: Math.abs(ours.spend - monday.spend) > 1, leads: ours.leads !== null && Math.abs(ours.leads - monday.leads) >= 0.5 };
}

/**
 * Days whose appointments count as "on calendar": a whole month for a month,
 * else the calendar week holding the morning after the last day (the day of the call).
 */
export function calendarDays(p: { by: string; since: string; until: string }): DayRange {
  if (p.by !== 'month') return calendarWeek(addDays(p.until, 1));
  const next = addDays(`${p.since.slice(0, 7)}-01`, 32);
  return { since: p.since, until: addDays(`${next.slice(0, 7)}-01`, -1) };
}
