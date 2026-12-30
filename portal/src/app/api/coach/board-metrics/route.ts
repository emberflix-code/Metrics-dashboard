import { NextRequest, NextResponse } from 'next/server';
import { getCoachSession, coachUnauthorized } from '@/lib/coachAuth';
import { loadCoachClients } from '@/lib/coach/scope';
import { computeBoardMetrics, computeMonthPacing, cachedThrough, type MetricRow } from '@/lib/coach/metrics';
import { CHEAP_METRIC_KEYS, MONTH_METRIC_KEYS, FORECAST_METRIC_KEYS } from '@/lib/coach/columns';
import { coachFeaturesFor } from '@/lib/features';
import { forecastsFor } from '@/lib/seasonality/forecast';
import { resolveRequestRange, boardYesterday } from '@/lib/coach/dateRange';

// Numbers for the coach board, fetched after the page renders and only for
// the metric columns currently visible. Cache-only (lib/coach/metrics.ts).
// The client list always comes from the session — ids are never accepted
// from the request.
export async function POST(req: NextRequest) {
  const ctx = await getCoachSession();
  if (!ctx) return coachUnauthorized();
  const body = await req.json().catch(() => ({}));
  const { since, until } = resolveRequestRange(body.range);
  const keys = Array.isArray(body.keys) ? body.keys.filter((k: unknown) => typeof k === 'string' && CHEAP_METRIC_KEYS.includes(k as string)) : [];

  const clients = await loadCoachClients(ctx, { adminCoachFilter: typeof body.coachFilter === 'string' ? body.coachFilter : '' });
  // Budget / month-to-date / pacing ignore the picked range (always this month).
  const rangeKeys = keys.filter((k: string) => !MONTH_METRIC_KEYS.includes(k) && !FORECAST_METRIC_KEYS.includes(k));
  const monthKeys = keys.filter((k: string) => MONTH_METRIC_KEYS.includes(k));
  // Next-month forecast: behind the 'forecast' feature; same for any range.
  const wantForecast = keys.some((k: string) => FORECAST_METRIC_KEYS.includes(k)) && (await coachFeaturesFor(ctx.session, ctx.isAdmin)).forecast;
  const [rangeRows, monthRows, through, forecasts] = await Promise.all([
    rangeKeys.length ? computeBoardMetrics(clients, rangeKeys, since, until) : Promise.resolve({} as Record<string, MetricRow>),
    monthKeys.length ? computeMonthPacing(clients, monthKeys, boardYesterday()) : Promise.resolve({} as Record<string, MetricRow>),
    cachedThrough(clients),
    wantForecast ? forecastsFor(clients).catch(err => { console.error('[FORECAST] board failed', err instanceof Error ? err.message : err); return null; }) : Promise.resolve(null),
  ]);
  const fc: Record<string, MetricRow> = {};
  // Range + cost per lead as numbers; null = no forecast for that club (the panel says why).
  if (forecasts) for (const f of forecasts) {
    const nm = f.nextMonth;
    fc[f.clientId] = { fc_leads: nm ? nm.leads.mid : null, fc_leads_low: nm ? nm.leads.low : null, fc_leads_high: nm ? nm.leads.high : null, fc_cpl: nm ? nm.cpl : null };
  }
  const rows: Record<string, MetricRow> = {};
  for (const c of clients) rows[c.id] = { ...(rangeRows[c.id] || {}), ...(monthRows[c.id] || {}), ...(fc[c.id] || {}) };
  return NextResponse.json(
    { range: { since, until }, metaCachedThrough: through.meta, googleCachedThrough: through.google, rows },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
