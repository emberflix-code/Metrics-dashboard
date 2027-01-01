// Resolves a marketer-module preset or custom date range to a concrete
// [since, until] pair, mirroring Meta Business Manager's picker. Always
// excludes today/future, except for the "today" preset itself.

// "This Week" and its Friday/Sunday boundaries use one shared timezone for
// the whole page (not each client's own Meta account timezone) — most of
// this agency's accounts resolve to Eastern anyway, and per-client boundary
// math would mean running the whole spend/leads/bookings pipeline twice per
// client just for this one preset. A shared clock keeps it a single global
// range, same shape as every other preset.
const THIS_WEEK_TIMEZONE = 'America/New_York';

export function toISODate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function daysAgo(n: number): Date {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d;
}

// Returns the YYYY-MM-DD calendar date "now" in the given IANA timezone.
export function todayInTimezone(timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const year = parts.find(p => p.type === 'year')!.value;
  const month = parts.find(p => p.type === 'month')!.value;
  const day = parts.find(p => p.type === 'day')!.value;
  return `${year}-${month}-${day}`;
}

export function addDaysToISODate(iso: string, delta: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + delta);
  return toISODate(date);
}

/** Whole days between two ISO dates (until - since). */
export function daysBetweenISO(since: string, until: string): number {
  const [y1, m1, d1] = since.split('-').map(Number);
  const [y2, m2, d2] = until.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

// getUTCDay() on a date built from Y-M-D at UTC midnight gives the correct
// day-of-week for that calendar date regardless of the caller's own
// timezone — safe here since todayInTimezone() already resolved the
// Y-M-D triple in THIS_WEEK_TIMEZONE before this is called.
function dayOfWeek(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun .. 6=Sat
}

export interface ResolvedRange {
  preset: string;
  since: string;
  until: string;
}

// "This Week" = most recent Friday through yesterday (a rolling window that
// grows through the week), in THIS_WEEK_TIMEZONE.
function thisWeek(): { since: string; until: string } {
  const yesterday = addDaysToISODate(todayInTimezone(THIS_WEEK_TIMEZONE), -1);
  let friday = yesterday;
  while (dayOfWeek(friday) !== 5) friday = addDaysToISODate(friday, -1);
  return { since: friday, until: yesterday };
}

export function resolveDateRange(
  searchParams: { preset?: string; since?: string; until?: string },
  defaultPreset: string = 'this_week'
): ResolvedRange {
  // Callers can pass their own default; ?preset= overrides it.
  const preset = searchParams.preset || defaultPreset;

  if (preset === 'custom' && searchParams.since && searchParams.until) {
    return { preset, since: searchParams.since, until: searchParams.until };
  }

  if (preset === 'this_week') {
    return { preset, ...thisWeek() };
  }

  if (preset === 'today') {
    const today = toISODate(new Date());
    return { preset, since: today, until: today };
  }

  if (preset === 'yesterday') {
    const y = toISODate(daysAgo(1));
    return { preset, since: y, until: y };
  }

  if (preset === 'this_month') {
    const now = new Date();
    const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const until = toISODate(daysAgo(1));
    return { preset, since: toISODate(first), until };
  }

  if (preset === 'last_month') {
    const now = new Date();
    const firstOfThisMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const lastMonthEnd = new Date(firstOfThisMonth);
    lastMonthEnd.setUTCDate(lastMonthEnd.getUTCDate() - 1);
    const lastMonthStart = new Date(Date.UTC(lastMonthEnd.getUTCFullYear(), lastMonthEnd.getUTCMonth(), 1));
    return { preset, since: toISODate(lastMonthStart), until: toISODate(lastMonthEnd) };
  }

  // Numeric "last N days" presets (7/14/30/90), ending yesterday.
  const days = Math.max(1, Math.min(365, Number(preset) || 30));
  return { preset: String(days), since: toISODate(daysAgo(days)), until: toISODate(daysAgo(1)) };
}
