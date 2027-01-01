'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import type { BookingCalendarOverview } from '@/lib/bookingCalendarDetect';
import type { TrackerRowMatch } from '@/lib/bookingCalendars';
import BookingCalendarPicker, { StatusPill } from '@/components/admin/BookingCalendarPicker';

type Group = 'clubs' | 'tracker';
type Filter = 'review' | 'confirmed' | 'all';
type SheetGroup = 'active' | 'inactive' | 'nomatch';
const SHEET_GROUPS: { key: SheetGroup; label: string; hint: string }[] = [
  { key: 'active', label: 'Active clients', hint: 'synced daily from the sheet' },
  { key: 'inactive', label: 'Inactive clients', hint: 'shown for reference, never synced' },
  { key: 'nomatch', label: 'No dashboard match', hint: 'fix the location name in the sheet' },
];
const sheetGroupOf = (t: TrackerRowMatch): SheetGroup => (t.clientActive === true ? 'active' : t.clientActive === false ? 'inactive' : 'nomatch');
/** The sheet's Status column says the opposite of the dashboard's active flag. */
const statusMismatch = (t: TrackerRowMatch) =>
  t.clientActive !== null && ((t.sheetStatus === 'ACTIVE' && !t.clientActive) || (t.sheetStatus === 'INACTIVE' && t.clientActive));
interface Tracker { rows: TrackerRowMatch[]; error: string | null; url?: string }

const REVIEW: BookingCalendarOverview['status'][] = ['needs_review', 'low_confidence', 'stale'];
const SET: BookingCalendarOverview['status'][] = ['confirmed', 'skipped', 'sheet'];
const monthLabel = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const dateLabel = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '—');
const shortLink = (link: string) => link.replace(/^https?:\/\//, '').replace(/^([^/]+)\/widget\/bookings?\//, '$1/…/');

function LastMonth({ r }: { r: BookingCalendarOverview | undefined }) {
  if (!r?.lastMonth) return <>—</>;
  return <>{r.lastMonth.total} <span className="text-slate-500">({r.lastMonth.paid} paid) · {monthLabel(r.lastMonth.month)}</span></>;
}

const TRACKER_STATUS: Record<TrackerRowMatch['status'], [string, string]> = {
  matched: ['Synced', 'text-emerald-300'],
  protected: ['Confirmed in admin (sheet ignored)', 'text-sky-300'],
  unmatched: ['No dashboard location matches', 'text-red-300'],
  ambiguous: ['Matches several locations', 'text-amber-300'],
  duplicate: ['Another sheet row already matched', 'text-amber-300'],
  nocalendar: ['No calendar on the sheet yet', 'text-amber-300'],
};

export default function BookingCalendarsClient() {
  const [rows, setRows] = useState<BookingCalendarOverview[] | null>(null);
  const [tracker, setTracker] = useState<Tracker | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [group, setGroup] = useState<Group>('clubs');
  const [filter, setFilter] = useState<Filter>('review');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [showOut, setShowOut] = useState(false);
  // Tracker-table sections the admin collapsed (Inactive starts collapsed).
  const [collapsed, setCollapsed] = useState<Set<SheetGroup>>(() => new Set<SheetGroup>(['inactive']));

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const res = await fetch('/api/admin/booking-calendars', { cache: 'no-store' });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      setRows(j.rows); setTracker(j.tracker ?? null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const all = useMemo(() => rows ?? [], [rows]);
  const byId = useMemo(() => new Map(all.map(r => [r.id, r])), [all]);
  const clubs = all.filter(r => r.status !== 'out_of_scope' && r.scope !== 'alloy');
  const trackerRows = tracker?.rows ?? [];
  const alloy = all.filter(r => r.scope === 'alloy');
  const outOfScope = all.filter(r => r.status === 'out_of_scope' && r.scope !== 'alloy');
  const trackerClientIds = new Set((tracker?.rows ?? []).map(t => t.clientId).filter(Boolean) as string[]);
  const alloyOffSheet = alloy.filter(r => !trackerClientIds.has(r.id));

  const q = search.trim().toLowerCase();
  const match = (s: string | null | undefined) => !q || (s || '').toLowerCase().includes(q);
  const visibleClubs = clubs
    .filter(r => filter === 'all' || (filter === 'review' ? REVIEW.includes(r.status) || r.sheetDisagrees : SET.includes(r.status)))
    .filter(r => match(r.name));
  const visibleSheet = trackerRows
    .filter(t => match(t.location) || match(t.clientName) || match(t.calendarName) || match(t.owner))
    .sort((a, b) => a.location.localeCompare(b.location));
  const sheetGroups = SHEET_GROUPS
    .map(g => ({ ...g, rows: visibleSheet.filter(t => sheetGroupOf(t) === g.key) }))
    .filter(g => g.rows.length > 0);
  const toggleGroup = (g: SheetGroup) => setCollapsed(c => { const n = new Set(c); if (n.has(g)) n.delete(g); else n.add(g); return n; });
  const visibleOffSheet = alloyOffSheet.filter(r => match(r.name));

  const count = (list: BookingCalendarOverview[], pred: (r: BookingCalendarOverview) => boolean) => list.filter(pred).length;
  // Rows that only point at inactive dashboards aren't problems to fix.
  const sheetProblems = trackerRows.filter(t => t.clientActive !== false && (t.status === 'unmatched' || t.status === 'ambiguous' || t.status === 'duplicate' || t.status === 'nocalendar')).length;
  const sheetMismatch = trackerRows.filter(statusMismatch).length;
  const tiles = group === 'clubs'
    ? [
        { label: 'Confirmed or from sheet', n: count(clubs, r => r.status === 'confirmed' || r.status === 'sheet'), cls: 'text-emerald-300' },
        { label: 'Needs review', n: count(clubs, r => r.status === 'needs_review'), cls: 'text-amber-300' },
        { label: 'Low confidence', n: count(clubs, r => r.status === 'low_confidence'), cls: 'text-orange-300' },
        { label: 'Calendar went stale', n: count(clubs, r => r.status === 'stale'), cls: 'text-red-300' },
        { label: 'Not reviewed here', n: outOfScope.length, cls: 'text-slate-300' },
      ]
    : [
        { label: 'Rows on tracker sheet', n: trackerRows.length, cls: 'text-white' },
        { label: 'Active clients synced', n: trackerRows.filter(t => t.status === 'matched' && t.clientActive).length, cls: 'text-emerald-300' },
        { label: 'Sheet status ≠ dashboard', n: sheetMismatch, cls: sheetMismatch ? 'text-amber-300' : 'text-slate-300' },
        { label: 'Sheet rows to fix', n: sheetProblems, cls: sheetProblems ? 'text-red-300' : 'text-slate-300' },
        { label: 'Alloy not on sheet', n: alloyOffSheet.length, cls: alloyOffSheet.length ? 'text-amber-300' : 'text-slate-300' },
      ];

  const replace = (row: BookingCalendarOverview) => setRows(rs => (rs ?? []).map(r => (r.id === row.id ? row : r)));
  const toggleOpen = (id: string) => setOpen(o => (o === id ? null : id));

  const reviewRows = (list: BookingCalendarOverview[], empty: string) => (
    <div className="overflow-x-auto rounded-xl border border-slate-800">
      <table className="w-full text-sm">
        <thead className="bg-slate-900 text-[11px] uppercase tracking-wider text-slate-500">
          <tr>
            <th className="min-w-[150px] px-3 py-2 text-left">Club</th>
            <th className="px-3 py-2 text-left">Status</th>
            <th className="px-3 py-2 text-left">Calendar(s)</th>
            <th className="min-w-[180px] px-3 py-2 text-left">Confidence</th>
            <th className="px-3 py-2 text-right">Bookings last month</th>
            <th className="px-3 py-2"></th>
          </tr>
        </thead>
        <tbody>
          {list.length === 0 && <tr><td colSpan={6} className="px-3 py-6 text-center text-slate-500">{empty}</td></tr>}
          {list.map(r => {
            const sugNames = (r.detection?.calendars ?? []).filter(c => c.suggested).map(c => c.name);
            const names = r.saved.ids.length ? r.saved.names : sugNames;
            return (
              <Fragment key={r.id}>
                <tr className="border-t border-slate-800/70 hover:bg-slate-900/40">
                  <td className="px-3 py-2 text-white">{r.name}</td>
                  <td className="px-3 py-2"><StatusPill status={r.status} /></td>
                  <td className="px-3 py-2 text-slate-300">
                    {names.length ? names.join(' + ') : <span className="text-slate-500">—</span>}
                    {!r.saved.ids.length && sugNames.length > 0 && <span className="ml-1.5 text-[10px] text-slate-500">(suggested)</span>}
                    {r.fromSheet && <span className="ml-1.5 text-[10px] text-slate-500">(tracker sheet)</span>}
                    {r.sheetDisagrees && <span className="block text-[11px] text-amber-300">GHL cache suggests {sugNames.join(' + ')}</span>}
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-400">
                    {r.detection ? (r.detection.confidence === 'high' ? 'High' : 'Low') : '—'}
                    {r.detection?.note && <span className="block text-[11px] text-slate-500">{r.detection.note}</span>}
                  </td>
                  <td className="px-3 py-2 text-right text-slate-300 whitespace-nowrap"><LastMonth r={r} /></td>
                  <td className="px-3 py-2 text-right">
                    <button type="button" onClick={() => toggleOpen(r.id)}
                      className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:text-white hover:border-slate-500">
                      {open === r.id ? 'Close' : r.editable ? 'Review' : 'View'}
                    </button>
                  </td>
                </tr>
                {open === r.id && (
                  <tr className="bg-slate-950/60">
                    <td colSpan={6} className="px-3 py-3">
                      <BookingCalendarPicker key={`${r.source}:${r.saved.ids.join(',')}`} row={r} onSaved={replace} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="mt-5 space-y-4">
      <div className="flex gap-1 border-b border-slate-800">
        {([['clubs', `Other clubs${rows ? ` (${clubs.length})` : ''}`], ['tracker', `Tracker sheet${tracker ? ` (${trackerRows.length})` : ''}`]] as [Group, string][]).map(([g, label]) => (
          <button key={g} type="button" onClick={() => { setGroup(g); setOpen(null); }}
            className={`-mb-px border-b-2 px-4 py-2 text-sm ${group === g ? 'border-blue-500 text-white' : 'border-transparent text-slate-400 hover:text-white'}`}>
            {label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {tiles.map(t => (
          <div key={t.label} className="rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-3">
            <div className="text-[11px] uppercase tracking-wider text-slate-500">{t.label}</div>
            <div className={`mt-1 text-2xl font-semibold ${t.cls}`}>{rows ? t.n : '—'}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
        {group === 'clubs' && (['review', 'confirmed', 'all'] as Filter[]).map(f => (
          <button key={f} type="button" onClick={() => setFilter(f)}
            className={`rounded-lg px-3 py-1.5 text-xs ${filter === f ? 'bg-blue-600 text-white' : 'border border-slate-700 text-slate-300 hover:text-white'}`}>
            {f === 'review' ? 'Needs review' : f === 'confirmed' ? 'Confirmed / skipped' : 'All'}
          </button>
        ))}
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder={group === 'tracker' ? 'Search accounts, calendars, owners' : 'Search clubs'}
          className="w-64 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-sm text-white placeholder:text-slate-500" />
        <button type="button" onClick={load} disabled={loading}
          className="ml-auto rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:text-white disabled:opacity-50">
          {loading ? 'Loading…' : group === 'tracker' ? 'Re-read sheet' : 'Re-detect all'}
        </button>
      </div>

      {error && <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">{error}</p>}
      {!rows && loading && <p className="py-10 text-center text-sm text-slate-500">Reading the GHL cache and the tracker sheet…</p>}

      {rows && group === 'clubs' && (
        <>
          {reviewRows(visibleClubs, 'Nothing here.')}
          {outOfScope.length > 0 && (
            <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-3">
              <button type="button" onClick={() => setShowOut(s => !s)} className="text-xs text-slate-400 hover:text-white">
                {showOut ? '▾' : '▸'} {outOfScope.length} clients not reviewed here (no CRM access, no GHL, or rollups)
              </button>
              {showOut && (
                <ul className="mt-2 grid gap-x-6 gap-y-0.5 text-xs text-slate-400 sm:grid-cols-2 lg:grid-cols-3">
                  {outOfScope.map(r => <li key={r.id}><span className="text-slate-300">{r.name}</span> — {r.scopeLabel}</li>)}
                </ul>
              )}
            </div>
          )}
        </>
      )}

      {rows && group === 'tracker' && (
        <>
          <div>
            <h2 className="text-sm font-semibold text-white">
              Tracker sheet
              {tracker?.url && <a href={tracker.url} target="_blank" rel="noopener noreferrer" className="ml-2 text-xs font-normal text-blue-400 hover:underline">Open sheet ↗</a>}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Every row of the Lead Nurture Playbook Reference sheet as it is now, and the dashboard it updates (Alloy and other clubs). The daily sync copies
              the calendar onto the matched active dashboard (rows without a link are found by calendar name in GHL); a club confirmed here in admin keeps its
              own pick. Fix account names in the sheet when a row doesn&apos;t match.
            </p>
          </div>
          {tracker?.error && <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">Couldn&apos;t read the tracker sheet: {tracker.error}</p>}
          <div className="overflow-x-auto rounded-xl border border-slate-800">
            <table className="w-full text-sm">
              <thead className="bg-slate-900 text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-3 py-2 text-left">Sheet account</th>
                  <th className="px-3 py-2 text-left">Calendar name</th>
                  <th className="px-3 py-2 text-left">Platform</th>
                  <th className="px-3 py-2 text-left">Calendar link</th>
                  <th className="px-3 py-2 text-left">Dashboard location</th>
                  <th className="px-3 py-2 text-left">Sync</th>
                  <th className="px-3 py-2 text-right">Bookings last month</th>
                </tr>
              </thead>
              <tbody>
                {visibleSheet.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-500">{tracker?.rows.length ? 'No rows match the search.' : 'No rows.'}</td></tr>}
                {sheetGroups.map(g => (
                  <Fragment key={g.key}>
                    <tr className="border-t border-slate-800 bg-slate-900/80">
                      <td colSpan={7} className="px-3 py-1.5">
                        <button type="button" onClick={() => toggleGroup(g.key)} aria-expanded={!collapsed.has(g.key)}
                          className="flex w-full items-center gap-2 text-left text-xs font-semibold uppercase tracking-wider text-slate-300 hover:text-white">
                          <span className="w-3 text-slate-500">{collapsed.has(g.key) ? '▸' : '▾'}</span>
                          {g.label}
                          <span className={`rounded-full px-1.5 text-[10px] ${g.key === 'active' ? 'bg-emerald-500/15 text-emerald-300' : g.key === 'nomatch' ? 'bg-red-500/15 text-red-300' : 'bg-slate-700/60 text-slate-300'}`}>{g.rows.length}</span>
                          <span className="font-normal normal-case tracking-normal text-slate-500">{g.hint}</span>
                        </button>
                      </td>
                    </tr>
                    {!collapsed.has(g.key) && g.rows.map((t, i) => {
                  const r = t.clientId ? byId.get(t.clientId) : undefined;
                  const [label, cls] = TRACKER_STATUS[t.status];
                  const stale = r?.health && !r.health.ok;
                  return (
                    <Fragment key={`${g.key}-${t.location}-${i}`}>
                      <tr className="border-t border-slate-800/70 hover:bg-slate-900/40">
                        <td className="px-3 py-2 text-white">
                          {t.location}
                          {t.sheetStatus && (
                            <span title="Status column on the sheet"
                              className={`ml-2 inline-flex rounded-full border px-1.5 py-px text-[10px] align-middle ${statusMismatch(t) ? 'border-amber-500/40 bg-amber-500/10 text-amber-300' : 'border-slate-600 text-slate-400'}`}>
                              sheet: {t.sheetStatus.toLowerCase()}
                            </span>
                          )}
                          {(t.owner || t.lastUpdated) && (
                            <span className="block text-[11px] text-slate-500">{[t.owner, t.lastUpdated && `updated ${t.lastUpdated}`].filter(Boolean).join(' · ')}</span>
                          )}
                          {(t.instructions || t.notes) && (
                            <button type="button" onClick={() => toggleOpen(`sheet:${g.key}:${i}`)} className="text-[11px] text-blue-400 hover:underline">
                              {open === `sheet:${g.key}:${i}` ? 'hide notes' : 'booking notes'}
                            </button>
                          )}
                        </td>
                        <td className="px-3 py-2 text-slate-300">{t.calendarName}</td>
                        <td className="px-3 py-2 text-slate-400">{t.platform || '—'}</td>
                        <td className="px-3 py-2 text-xs max-w-[260px] truncate">
                          {t.link ? <a href={t.link} target="_blank" rel="noopener noreferrer" className="text-blue-400 hover:underline" title={t.link}>{shortLink(t.link)}</a> : <span className="text-slate-500">—</span>}
                        </td>
                        <td className="px-3 py-2 text-slate-300">
                          {t.clientName ?? (t.candidates.length ? <span className="text-amber-300">{t.candidates.join(' / ')}</span> : <span className="text-slate-500">—</span>)}
                          {t.clientActive !== null && (
                            <span className={`ml-2 inline-flex whitespace-nowrap rounded-full border px-1.5 py-px text-[10px] font-medium align-middle ${t.clientActive ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' : 'border-slate-600 bg-slate-700/40 text-slate-400'}`}>
                              {t.clientActive ? 'Active client' : 'Inactive client'}
                            </span>
                          )}
                        </td>
                        <td className={`px-3 py-2 text-xs ${t.clientActive === false ? 'text-slate-400' : cls}`}>
                          {t.clientActive === false ? 'Not synced (inactive client)' : label}
                          {r?.tracker?.syncedAt && t.status === 'matched' && <span className="block text-[11px] text-slate-500">last synced {dateLabel(r.tracker.syncedAt)}</span>}
                          {t.status === 'matched' && r && r.source === 'sheet' && !r.saved.ids.length && <span className="block text-[11px] text-amber-300">calendar not found in GHL cache</span>}
                          {stale && <span className="block text-[11px] text-red-300">{r!.health!.problems.join(' · ')}</span>}
                          {r?.sheetDisagrees && (
                            <span className="block text-[11px] text-amber-300">
                              GHL cache suggests {(r.detection?.calendars ?? []).filter(c => c.suggested).map(c => c.name).join(' + ')}
                            </span>
                          )}
                          {statusMismatch(t) && (
                            <span className="block text-[11px] text-amber-300">
                              {t.clientActive ? 'sheet says inactive, dashboard is active' : 'sheet says active, dashboard is inactive'}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right text-slate-300 whitespace-nowrap">
                          <LastMonth r={r} />
                          {r && t.status === 'protected' && (
                            <button type="button" onClick={() => toggleOpen(r.id)} className="ml-2 text-xs text-blue-400 hover:underline">{open === r.id ? 'close' : 'view'}</button>
                          )}
                        </td>
                      </tr>
                      {open === `sheet:${g.key}:${i}` && (
                        <tr className="bg-slate-950/60">
                          <td colSpan={7} className="px-3 py-3 text-xs text-slate-300">
                            <div className="grid gap-3 sm:grid-cols-2">
                              {t.instructions && <div><div className="text-[10px] uppercase tracking-wider text-slate-500">Special booking instructions</div><p className="mt-0.5 whitespace-pre-line">{t.instructions}</p></div>}
                              {t.notes && <div><div className="text-[10px] uppercase tracking-wider text-slate-500">Lead nurture notes</div><p className="mt-0.5 whitespace-pre-line">{t.notes}</p></div>}
                            </div>
                            {t.timeZone && <p className="mt-2 text-[11px] text-slate-500">Time zone: {t.timeZone}</p>}
                          </td>
                        </tr>
                      )}
                      {r && open === r.id && (
                        <tr className="bg-slate-950/60">
                          <td colSpan={7} className="px-3 py-3">
                            <BookingCalendarPicker key={`${r.source}:${r.saved.ids.join(',')}`} row={r} onSaved={replace} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                    })}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>

          <div className="pt-2">
            <h2 className="text-sm font-semibold text-white">Alloy locations not on the tracker sheet</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Active Alloy dashboards no sheet row matches. Add them to the sheet, or confirm a calendar here from the GHL cache suggestion.
            </p>
          </div>
          {reviewRows(visibleOffSheet, 'Every Alloy location is on the tracker sheet.')}
        </>
      )}
    </div>
  );
}
