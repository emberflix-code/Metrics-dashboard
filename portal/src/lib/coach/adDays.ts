// Which days a client's ads normally run, for budget pacing (user, 2026-12-29):
// Alloy and Omega run every day of the month; everyone else Sunday to
// Thursday. Ads are rarely left on over a weekend; that spend still counts,
// so those weeks read a little over pace. Pure, so the server and the board
// share it.
export type AdDays = 'every_day' | 'sun_thu';

export function adDaysFor(clientName: string): AdDays {
  return /^\s*alloy\b/i.test(clientName) || /\bomega\b/i.test(clientName) ? 'every_day' : 'sun_thu';
}

// Clients whose pacing the board hides (user, 2026-12-29): Burley's Gym runs
// over its sheet budget on purpose. Budget and spend still show; only the
// pacing % (and its share of the group total) is hidden.
const PACING_HIDDEN = [/\bburley'?s gym\b/i];
export function pacingHidden(clientName: string): boolean {
  return PACING_HIDDEN.some(re => re.test(clientName));
}

export const AD_DAYS_LABEL: Record<AdDays, string> = { every_day: 'every day', sun_thu: 'Sunday to Thursday' };

const runs = (adDays: AdDays, weekday: number) => adDays === 'every_day' || weekday <= 4; // 0 = Sunday … 4 = Thursday

/**
 * Share of the month's budget that should be spent by `day` (YYYY-MM-DD,
 * inclusive): ad days from the 1st through `day` ÷ ad days in the month.
 */
export function budgetShareThrough(day: string, adDays: AdDays): number {
  const [y, m, d] = day.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  let soFar = 0, total = 0;
  for (let i = 1; i <= daysInMonth; i++) {
    if (!runs(adDays, new Date(Date.UTC(y, m - 1, i)).getUTCDay())) continue;
    total++;
    if (i <= d) soFar++;
  }
  return total > 0 ? soFar / total : 0;
}
