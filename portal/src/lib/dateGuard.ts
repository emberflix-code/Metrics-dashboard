// Input bounds for user-supplied date ranges. Several routes walk a range
// month-by-month or in 3-day chunks; without bounds a single request like
// `since=1-1&until=999999999-1` spins a synchronous loop for billions of
// iterations (hangs the server for every tenant), and a wide but valid range
// fans out thousands of Meta calls (code 17 for every client on that BM).

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** True for a real calendar date written as YYYY-MM-DD. */
export function isIsoDate(s: unknown): s is string {
  if (typeof s !== 'string' || !ISO_DATE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * since/until are both YYYY-MM-DD, since <= until, and the span is at most
 * `maxYears` years. Use before any per-month / per-chunk loop.
 */
export function isSaneDateRange(since: unknown, until: unknown, maxYears = 10): boolean {
  if (!isIsoDate(since) || !isIsoDate(until)) return false;
  if (since > until) return false;
  const span = Date.parse(until + 'T00:00:00Z') - Date.parse(since + 'T00:00:00Z');
  return span <= maxYears * 366 * 86400000;
}

/**
 * Meta's Insights API only serves the last 37 months, and nothing after
 * today. Clamp a range to that window before chunking it: older chunks would
 * only come back as errors anyway, so the result is unchanged but the number
 * of Meta calls is bounded (~380 three-day chunks at most).
 */
export function clampToMetaLookback(since: string, until: string): { since: string; until: string } {
  const now = new Date();
  const floor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 37, now.getUTCDate()));
  const ceil = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  const floorStr = floor.toISOString().slice(0, 10);
  const ceilStr = ceil.toISOString().slice(0, 10);
  return {
    since: since < floorStr ? floorStr : since,
    until: until > ceilStr ? ceilStr : until,
  };
}

/** Run async tasks with at most `limit` in flight; results keep input order. */
export async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}
