'use client';

import { useMemo, useState } from 'react';
import type { ScorecardRow } from '@/lib/marketer/scorecard';
import { fmtInt, fmtPct, fmtSignedPct, fmtUsd } from './format';

type SortKey = 'name' | 'offer' | 'spend' | 'results' | 'cpl' | 'bookings' | 'cpb' | 'delta' | 'ctr' | 'active' | 'dataThrough';
type Dir = 'asc' | 'desc';

const pillBase = 'inline-block text-[10px] px-1.5 py-0.5 rounded-full border whitespace-nowrap align-middle';

// Delta-vs-peers pill. Thresholds mirror the CPL spike alert's posture:
// red only once a location is clearly worse than its peers, so the table
// doesn't paint every row.
function DeltaPill({ row }: { row: ScorecardRow }) {
  if (!row.judged || row.cplDeltaPct === null || row.peerCpl === null) {
    return <span className="text-slate-600">—</span>;
  }
  const d = row.cplDeltaPct;
  const cls = d > 25
    ? 'text-red-300 border-red-500/30 bg-red-500/10'
    : d > 10
      ? 'text-amber-300 border-amber-500/30 bg-amber-500/10'
      : d < -10
        ? 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10'
        : 'text-slate-300 border-slate-700 bg-slate-800';
  const scopeLabel = row.peerScope === 'brand+offer' ? 'brand+offer' : row.peerScope === 'brand' ? 'brand' : 'agency';
  return (
    <span
      className={`inline-block text-xs px-2 py-0.5 rounded-full border whitespace-nowrap ${cls}`}
      title={`peer median ${fmtUsd(row.peerCpl)} (${scopeLabel}, n=${row.peerCount})`}
    >
      {fmtSignedPct(d)}
    </span>
  );
}

// Where the Leads number comes from — the client's own dashboard setting.
function LeadsSourcePill({ row }: { row: ScorecardRow }) {
  const label = row.leadsSource === 'ghl' ? 'GHL' : row.leadsSource === 'sheet' ? 'Sheet' : 'Meta';
  const failed = !!row.leadsError;
  const cls = failed
    ? 'text-red-300 border-red-500/30 bg-red-500/10'
    : row.leadsSource === 'ghl'
      ? 'text-violet-300 border-violet-500/30 bg-violet-500/10'
      : row.leadsSource === 'sheet'
        ? 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10'
        : 'text-sky-300 border-sky-500/30 bg-sky-500/10';
  const title = failed
    ? `${label} leads unavailable (${row.leadsError}); showing Meta results instead`
    : row.leadsSource === 'meta'
      ? 'Meta results (leads) for the attributed campaigns'
      : `${label}-sourced leads, same rule as the client dashboard · Meta results: ${fmtInt(row.metaResults)}`;
  return <span className={`${pillBase} ${cls}`} title={title}>{failed ? `${label}!` : label}</span>;
}

// Which calendar the bookings come from (marketing sheet mapping).
function CalendarPill({ row }: { row: ScorecardRow }) {
  const cal = row.bookingCalendar;
  if (!cal) return <span className={`${pillBase} text-slate-400 border-slate-700 bg-slate-800`} title="No calendar mapped in the booking-calendar sheet; bookings counted from GHL contact tags">GHL</span>;
  const inner = (
    <span className={`${pillBase} text-amber-200 border-amber-500/30 bg-amber-500/10`} title={`${cal.name}${cal.platform ? ` · ${cal.platform}` : ''}`}>
      {cal.name.length > 22 ? `${cal.name.slice(0, 21)}…` : cal.name}{cal.platform && cal.platform.toUpperCase() !== 'GHL' ? ` · ${cal.platform}` : ''}
    </span>
  );
  // Only http(s) links: the value comes from a shared Google Sheet, and a
  // javascript: URL here would run in the marketer's/admin's session.
  return cal.link && /^https?:\/\//i.test(cal.link) ? <a href={cal.link} target="_blank" rel="noreferrer" className="hover:opacity-80">{inner}</a> : inner;
}

function MapMark({ row }: { row: ScorecardRow }) {
  if (row.geocoded) return <span className="text-emerald-400" title="Geocoded">●</span>;
  if (row.geocodeError) return <span className="text-red-400" title={`Geocode error: ${row.geocodeError}`}>✕</span>;
  if (!row.hasAddress) return <span className="text-slate-500" title="No address on file">○</span>;
  return <span className="text-amber-400" title="Address present, not geocoded yet">○</span>;
}

function SortHeader({ label, k, sort, onSort, className }: {
  label: string; k: SortKey; sort: { key: SortKey; dir: Dir }; onSort: (k: SortKey) => void; className?: string;
}) {
  const active = sort.key === k;
  return (
    <th className={`px-3 py-2 text-left select-none cursor-pointer hover:text-slate-300 whitespace-nowrap ${className ?? ''}`} onClick={() => onSort(k)}>
      {label}{active ? (sort.dir === 'desc' ? ' ▾' : ' ▴') : ''}
    </th>
  );
}

// Null-aware comparator: nulls always sink to the bottom regardless of
// direction so "sort by CPL" never puts the no-data rows first.
function cmpNullable(a: number | null, b: number | null, dir: Dir): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return dir === 'desc' ? b - a : a - b;
}

export default function ScorecardTable({ rows, totals, agencyMedianCpl, live }: {
  rows: ScorecardRow[];
  totals: { spend: number; results: number; impressions: number; clicks: number; cpl: number | null; ctr: number | null; bookings: number; cpb: number | null; bookingsClients: number };
  agencyMedianCpl: number | null;
  live?: boolean;
}) {
  // Default = the server's order (worst delta first, then unjudged by spend).
  const [sort, setSort] = useState<{ key: SortKey; dir: Dir }>({ key: 'delta', dir: 'desc' });

  const [search, setSearch] = useState('');
  const [spendOnly, setSpendOnly] = useState(false);

  function onSort(k: SortKey) {
    setSort(prev => (prev.key === k
      ? { key: k, dir: prev.dir === 'desc' ? 'asc' : 'desc' }
      : { key: k, dir: k === 'name' || k === 'offer' ? 'asc' : 'desc' }));
  }

  const sorted = useMemo(() => {
    const { key, dir } = sort;
    const s = dir === 'desc' ? -1 : 1;
    const str = (a: string, b: string) => s * a.localeCompare(b);
    const q = search.trim().toLowerCase();
    const out = rows.filter(r => (!spendOnly || r.spend > 0) && (!q || `${r.name} ${r.brand} ${r.coach} ${r.offers.join(' ')}`.toLowerCase().includes(q)));
    out.sort((a, b) => {
      switch (key) {
        case 'name': return str(a.name, b.name);
        case 'offer': return str(a.dominantOffer, b.dominantOffer) || b.spend - a.spend;
        case 'spend': return s * (a.spend - b.spend);
        case 'results': return s * (a.results - b.results) || b.spend - a.spend;
        case 'cpl': return cmpNullable(a.cpl, b.cpl, dir) || b.spend - a.spend;
        case 'bookings': return cmpNullable(a.bookings, b.bookings, dir) || b.spend - a.spend;
        case 'cpb': return cmpNullable(a.cpb, b.cpb, dir) || b.spend - a.spend;
        case 'ctr': return cmpNullable(a.ctr, b.ctr, dir) || b.spend - a.spend;
        case 'active': return s * ((a.activeCampaigns + a.activeAdsets) - (b.activeCampaigns + b.activeAdsets)) || b.spend - a.spend;
        case 'dataThrough': return cmpNullable(a.dataThrough ? Date.parse(a.dataThrough) : null, b.dataThrough ? Date.parse(b.dataThrough) : null, dir);
        case 'delta':
        default: {
          // Judged rows first in both directions; unjudged fall back to spend.
          if (a.judged !== b.judged) return a.judged ? -1 : 1;
          if (!a.judged) return b.spend - a.spend;
          return cmpNullable(a.cplDeltaPct, b.cplDeltaPct, dir) || b.spend - a.spend;
        }
      }
    });
    return out;
  }, [rows, sort, search, spendOnly]);

  const judgedCount = rows.filter(r => r.judged).length;

  return (
    <div className="bg-slate-900/60 border border-slate-800 rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-white flex items-center gap-2">
          Location scorecard
          {live && <span className={`${pillBase} text-emerald-300 border-emerald-500/30 bg-emerald-500/10`} title="Spend/leads pulled from Meta just now instead of the nightly cache">LIVE</span>}
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          <a href="/marketer/targeting" className="text-xs text-blue-300 hover:text-blue-200" title="Every ad set's targeting circle on one map, with the ones that overlap">Targeting map →</a>
          <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer select-none">
            <input type="checkbox" checked={spendOnly} onChange={e => setSpendOnly(e.target.checked)} className="accent-blue-500" /> Only with spend
          </label>
          <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search location, coach, offer…" aria-label="Search locations"
            className="h-8 w-60 bg-slate-950 border border-slate-700 rounded-lg px-3 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500" />
        </div>
        <span className="basis-full text-[11px] text-slate-500">
          {sorted.length === rows.length ? rows.length : `${sorted.length} of ${rows.length}`} locations · {judgedCount} compared with peers (≥$100 spend and ≥3 leads) · agency median CPL {fmtUsd(agencyMedianCpl)} · bookings from {totals.bookingsClients} GHL-connected location{totals.bookingsClients === 1 ? '' : 's'}
        </span>
      </div>
      <div className="overflow-auto max-h-[75vh] [color-scheme:dark]">
        <table className="w-full text-xs">
          <thead className="sticky top-0 z-10 bg-slate-900 text-[10px] uppercase tracking-wider text-slate-400">
            <tr className="border-b border-slate-800">
              <SortHeader label="Location" k="name" sort={sort} onSort={onSort} />
              <SortHeader label="Offer" k="offer" sort={sort} onSort={onSort} />
              <SortHeader label="Spend" k="spend" sort={sort} onSort={onSort} className="text-right" />
              <SortHeader label="Leads" k="results" sort={sort} onSort={onSort} className="text-right" />
              <SortHeader label="CPL" k="cpl" sort={sort} onSort={onSort} className="text-right" />
              <SortHeader label="vs peers" k="delta" sort={sort} onSort={onSort} className="text-right" />
              <SortHeader label="Bookings" k="bookings" sort={sort} onSort={onSort} className="text-right" />
              <SortHeader label="Cost / booking" k="cpb" sort={sort} onSort={onSort} className="text-right" />
              <SortHeader label="CTR" k="ctr" sort={sort} onSort={onSort} className="text-right" />
              <SortHeader label="Active" k="active" sort={sort} onSort={onSort} className="text-right" />
              <SortHeader label="Data through" k="dataThrough" sort={sort} onSort={onSort} />
              <th className="px-3 py-2 text-center">Map</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {sorted.length === 0 && (
              <tr><td colSpan={12} className="px-4 py-8 text-center text-sm text-slate-500">No locations match these filters.</td></tr>
            )}
            {sorted.map(r => {
              const muted = !r.judged;
              const extra = r.offers.length - 1;
              return (
                <tr key={r.clientId} className={`align-top hover:bg-slate-800/40 ${muted ? 'text-slate-500' : 'text-slate-300'}`}>
                  <td className="px-3 py-2 min-w-[200px]">
                    <div className="flex items-center gap-2 flex-wrap">
                      <a href={`/marketer/assets?client=${encodeURIComponent(r.clientId)}`} className={`font-medium hover:text-blue-200 ${muted ? 'text-slate-400' : 'text-white'}`} title="Open this location's assets">
                        {r.name}
                      </a>
                      <span className={`${pillBase} border-slate-700 bg-slate-800 text-slate-300`}>{r.brand}</span>
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-2">
                      <span className="truncate">{r.coach || 'no coach'}</span>
                      <a href={`/marketer/targeting?client=${encodeURIComponent(r.clientId)}`} className="text-blue-300/80 hover:text-blue-200">targeting</a>
                    </div>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {r.dominantOffer}
                    {extra > 0 && <span className="text-slate-500" title={r.offers.slice(1).join(', ')}> +{extra}</span>}
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">{fmtUsd(r.spend, 0)}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    <span className="inline-flex items-center gap-1.5 justify-end">
                      <span>{fmtInt(r.results)}</span>
                      <LeadsSourcePill row={r} />
                    </span>
                  </td>
                  <td className={`px-3 py-2 text-right whitespace-nowrap font-medium ${muted ? '' : 'text-white'}`}>{fmtUsd(r.cpl)}</td>
                  <td className="px-3 py-2 text-right"><DeltaPill row={r} /></td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    {r.bookings === null ? (
                      <span className="text-slate-600" title={r.bookingsError ? `Bookings unavailable: ${r.bookingsError}` : 'No GHL connection for this client'}>{r.bookingsError ? '!' : '—'}</span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 justify-end">
                        <span>{fmtInt(r.bookings)}</span>
                        <CalendarPill row={r} />
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">{fmtUsd(r.cpb)}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">{fmtPct(r.ctr)}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap" title="active campaigns / active ad sets">{r.activeCampaigns} / {r.activeAdsets}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <span className="font-mono">{r.dataThrough ?? '—'}</span>
                    {r.syncStale && <span className={`ml-1.5 ${pillBase} text-amber-300 border-amber-500/30 bg-amber-500/10`}>stale</span>}
                  </td>
                  <td className="px-3 py-2 text-center"><MapMark row={r} /></td>
                </tr>
              );
            })}
          </tbody>
          {rows.length > 0 && (
            <tfoot className="sticky bottom-0 z-10 bg-slate-900 border-t border-slate-700 text-slate-200 font-medium">
              <tr>
                <td className="px-3 py-2">Total ({rows.length} locations)</td>
                <td className="px-3 py-2"></td>
                <td className="px-3 py-2 text-right whitespace-nowrap">{fmtUsd(totals.spend, 0)}</td>
                <td className="px-3 py-2 text-right whitespace-nowrap">{fmtInt(totals.results)}</td>
                <td className="px-3 py-2 text-right whitespace-nowrap">{fmtUsd(totals.cpl)}</td>
                <td className="px-3 py-2"></td>
                <td className="px-3 py-2 text-right whitespace-nowrap">{fmtInt(totals.bookings)}</td>
                <td className="px-3 py-2 text-right whitespace-nowrap" title="spend of GHL-connected locations / their bookings">{fmtUsd(totals.cpb)}</td>
                <td className="px-3 py-2 text-right whitespace-nowrap">{fmtPct(totals.ctr)}</td>
                <td colSpan={3}></td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}
