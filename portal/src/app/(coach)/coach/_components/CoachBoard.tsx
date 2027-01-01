'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BOARD_COLUMNS, COLUMN_BY_KEY, CHEAP_METRIC_KEYS, CPA_METRIC_KEYS, SHEET_METRIC_KEYS, SPS_METRIC_KEYS, GHL_METRIC_KEYS, MONTH_METRIC_KEYS, FORECAST_METRIC_KEYS, GROUP_BY_OPTIONS, defaultColumns, defaultColumnWidth, MIN_COL_WIDTH, MAX_COL_WIDTH, type CoachBoardPrefs } from '@/lib/coach/columns';
import { resolveBoardRange, formatRangeLabel, boardToday, boardYesterday, daysBetween, BOARD_TZ, TODAY_PRESETS } from '@/lib/coach/dateRange';
import { costPerLead } from '@/lib/coach/rounding';
import { adDaysFor, AD_DAYS_LABEL, pacingHidden } from '@/lib/coach/adDays';
import { cplBand, cplLimits } from '@/lib/coach/cplBands';
import { groupColorFor } from '@/lib/groupColors';
import DateRangePicker from './DateRangePicker';
import GlossaryButton from '@/components/GlossaryButton';
import AdsDrawer from './AdsDrawer';
import InsightsModal from './InsightsModal';
import ScorecardModal from './ScorecardModal';
import ForecastPanel from './ForecastPanel';
import type { Weekday } from '@/lib/scorecard/weeks';
import ClientEmailModal from './ClientEmailModal';
import ClientEmailLine, { type ClientEmail } from './ClientEmailLine';
import ReactivationSection from './ReactivationSection';
import { openClientDashboard } from './openDashboard';
import type { ClubBilling, ClubContacts, ReactivationClub } from '@/lib/coach/scope';
import { EmailLink, PhoneLink } from './ContactLink';

// Key in prefs.collapsed for the Reactivations & Reviews section.
const REACTIVATION_SECTION_KEY = '__reactivations';

export interface BoardClient {
  id: string;
  name: string;
  isRollup: boolean;
  marketingType: string;
  sortOrder: number;
  offer: string;
  offerDetails: string;
  launchDate: string;
  coachName: string;
  contactName: string;
  locationAddress: string;
  contacts: ClubContacts;
  billing: ClubBilling;
  leadsSource: string;
  hasMeta: boolean;
  hasGoogle: boolean;
  googleSource: 'api' | 'sheet' | null;
  hasGhl: boolean;
  dataSource: string;
  showCreativesV3: boolean;
  showBookings: boolean;
  cpaEnabled: boolean;
  ltvEnabled: boolean;
  hasLeadsSheet: boolean;
  /** Who gets this client's email; null = not allowed to see it, or no login. */
  email: ClientEmail | null;
  /** A coach note exists on the club's last finished scorecard week. */
  hasScorecardNote: boolean;
  /** First day of the club's scorecard week (0 = Sunday … 6 = Saturday). */
  scorecardWeekStart: Weekday;
}

type Metrics = Record<string, number | null | undefined> & { error?: string };
type SlowKind = 'ghl' | 'cpa' | 'sheet' | 'sps';
const SLOW_KINDS: SlowKind[] = ['ghl', 'cpa', 'sheet', 'sps'];

const META_METRIC_KEYS = new Set(['spend', 'leads', 'cpl', 'impressions', 'reach', 'link_clicks', 'ctr']);
// Always loaded (one cheap cached query) for the summary strip above the table.
const SUMMARY_KEYS = ['spend', 'leads', 'g_spend', 'g_leads'];
// Per-row (eye) numbers load in small batches so cells fill in as they arrive.
const SLOW_BATCH = 6;
// Intro Calls + SPS come from our own GHL copy, so far more fit in one go.
const SAVED_BATCH = 25;

// When a club's GHL copy was made (epoch seconds), on the board's clock.
const copyDay = (at: number) => new Date(at * 1000).toLocaleDateString('en-CA', { timeZone: BOARD_TZ });
const copyTime = (at: number) => new Date(at * 1000).toLocaleString('en-US', { timeZone: BOARD_TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET';

const money = (n: number) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (n: number, dp = 0) => n.toLocaleString('en-US', { maximumFractionDigits: dp });

function formatMetric(key: string, v: number | null | undefined): string {
  if (v === null || v === undefined) return '—';
  switch (key) {
    case 'spend': case 'cpl': case 'g_spend': case 'g_cpl': case 'total_spend': case 'cpa': case 'ltv': case 'mtd_spend': return money(v);
    case 'monthly_budget': return '$' + num(v, 2);
    case 'pacing': return v.toFixed(0) + '%';
    case 'ctr': return v.toFixed(2) + '%';
    case 'g_leads': return num(v, 2);
    case 'spend_delta': return (v > 0 ? '+' : '') + v.toFixed(1) + '%';
    default: return num(v);
  }
}

// The sheet's "Unique Offer (Look at Other Marketing Offer Column)" means the
// real offer is in its "Marketing Offer (Text)" column (offerDetails).
const isUniqueOffer = (c: BoardClient) => /^unique offer/i.test(c.offer.trim());
const offerLabel = (c: BoardClient) => (isUniqueOffer(c) && c.offerDetails ? c.offerDetails : c.offer);

function groupKeyOf(c: BoardClient, groupBy: string): string {
  if (c.isRollup) return 'Rollups (combined dashboards)';
  if (groupBy === 'offer') return isUniqueOffer(c) ? 'Unique offers' : c.offer || '(no offer)';
  if (groupBy === 'coach') return c.coachName || '(no coach)';
  if (groupBy === 'none') return 'All clients';
  return c.marketingType || '(no marketing type)';
}

const slowKindOf = (key: string): SlowKind => (CPA_METRIC_KEYS.includes(key) ? 'cpa' : SHEET_METRIC_KEYS.includes(key) ? 'sheet' : SPS_METRIC_KEYS.includes(key) ? 'sps' : 'ghl');
const eligibleFor = (c: BoardClient, kind: SlowKind) => (kind === 'cpa' ? c.cpaEnabled : kind === 'sheet' ? c.hasLeadsSheet : c.hasGhl);
const SLOW_LABEL: Record<SlowKind, { show: string; hide: string; missing: string }> = {
  ghl: { show: 'Show GHL leads and bookings for this client', hide: 'Click to hide this client’s GHL numbers again', missing: 'GHL is not connected for this client' },
  cpa: { show: 'Show won sales, CPA and LTV for this client', hide: 'Click to hide this client’s won/CPA/LTV again', missing: 'CPA is not on for this client' },
  sheet: { show: 'Show leads from this client’s leads sheet', hide: 'Click to hide this client’s sheet leads again', missing: 'No leads sheet tab set for this client' },
  sps: { show: 'Intro calls and SPS for this client', hide: '', missing: 'GHL is not connected for this client' },
};

function configText(c: BoardClient, key: string): string {
  switch (key) {
    case 'offer': return offerLabel(c);
    case 'marketing_type': return c.marketingType;
    case 'coach': return c.coachName;
    case 'contact': return c.contactName;
    case 'owner_email': return c.contacts.ownerEmail;
    case 'owner_phone': return c.contacts.ownerPhone;
    case 'gym_email': return c.contacts.gymEmail;
    case 'gym_phone': return c.contacts.gymPhone;
    case 'next_invoice_date': return c.billing.nextInvoiceDate;
    case 'location': return c.locationAddress;
    case 'launch_date': return c.launchDate;
    case 'leads_source': return c.leadsSource;
    case 'channels': return `${c.hasMeta ? 'a' : 'b'}${c.hasGoogle ? 'a' : 'b'}`; // set-up only (spend isn't known here)
    case 'data_source': return c.hasMeta ? c.dataSource : '';
    case 'creatives_v3': return c.showCreativesV3 ? '1' : '';
    case 'ghl': return c.hasGhl ? '1' : '';
    case 'bookings_on': return c.showBookings ? '1' : '';
    case 'cpa_on': return c.cpaEnabled ? '1' : '';
    case 'ltv_on': return c.ltvEnabled ? '1' : '';
    default: return '';
  }
}

export default function CoachBoard({ clients, reactivations, prefs, isAdmin, coachNames, features }: {
  clients: BoardClient[]; reactivations: ReactivationClub[]; prefs: CoachBoardPrefs; isAdmin: boolean; coachNames: string[];
  /** The extras this login has (Users & Access). */
  features: Record<'scorecard' | 'scorecard_notes' | 'forecast', boolean>;
}) {
  // Forecast columns only with the 'forecast' feature (a saved choice is kept for when it's on).
  const [columns, setColumns] = useState<string[]>(() => features.forecast ? prefs.columns : prefs.columns.filter(k => !FORECAST_METRIC_KEYS.includes(k)));
  const [groupBy, setGroupBy] = useState(prefs.groupBy);
  const [range, setRange] = useState(prefs.range);
  const [collapsed, setCollapsed] = useState<string[]>(prefs.collapsed);
  const [coachFilter, setCoachFilter] = useState(prefs.coachFilter);
  const [revealed, setRevealed] = useState<string[]>(prefs.revealed);
  const [sort, setSort] = useState(prefs.sort);
  const [widths, setWidths] = useState<Record<string, number>>(prefs.widths || {});
  const [ghlIncludeToday, setGhlIncludeToday] = useState(!!prefs.ghlIncludeToday);
  // Only This week / This month can run GHL through today.
  const ghlToday = ghlIncludeToday && TODAY_PRESETS.includes(range);
  const [adsClient, setAdsClient] = useState<BoardClient | null>(null);
  const closeAds = useCallback(() => setAdsClient(null), []);
  const [insightsClient, setInsightsClient] = useState<BoardClient | null>(null);
  // Off by default: emails are set up once, not read daily.
  const [showEmails, setShowEmails] = useState(false);
  const [emailClient, setEmailClient] = useState<BoardClient | null>(null);
  const [scorecardClient, setScorecardClient] = useState<BoardClient | null>(null);
  const [forecastClient, setForecastClient] = useState<BoardClient | null>(null);
  // Notes saved in this session (for each club's last finished week), over what the page loaded with.
  const [noteEdits, setNoteEdits] = useState<Record<string, boolean>>({});
  // Week start days changed in the scorecard modal since the page loaded.
  const [weekStartEdits, setWeekStartEdits] = useState<Record<string, Weekday>>({});
  // Changed since the page loaded.
  const [emailEdits, setEmailEdits] = useState<Record<string, ClientEmail>>({});
  const closeEmail = useCallback(() => setEmailClient(null), []);
  const closeInsights = useCallback(() => setInsightsClient(null), []);
  // The pinned Client column may not fill a phone's screen, or no number would show next to it.
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const m = window.matchMedia('(max-width: 639px)'), on = () => setPhone(m.matches);
    on(); m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  const colWidth = useCallback((key: string) => { const w = widths[key] ?? defaultColumnWidth(key); return key === 'name' && phone ? Math.min(w, 190) : w; }, [widths, phone]);
  // Header drag (reorder) + edge drag (resize) state.
  const dragKeyRef = useRef<string | null>(null);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<{ key: string; side: 'before' | 'after' } | null>(null);
  const resizingRef = useRef(false);
  const [search, setSearch] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  // metrics[range][clientId] = merged values for that range
  const [metrics, setMetrics] = useState<Record<string, Record<string, Metrics>>>({});
  const loadedRef = useRef<Record<string, Set<string>>>({});
  const [loadingKeys, setLoadingKeys] = useState<Set<string>>(new Set());
  const [rangeInfo, setRangeInfo] = useState<Record<string, { since: string; until: string; meta: string | null; google: string | null }>>({});
  const [error, setError] = useState('');

  const resolved = resolveBoardRange(range) || resolveBoardRange('last_7d')!;

  // ── save settings (debounced) ──
  const firstSave = useRef(true);
  useEffect(() => {
    if (firstSave.current) { firstSave.current = false; return; }
    const t = setTimeout(() => {
      fetch('/api/coach/prefs', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ columns, groupBy, range, collapsed, revealed, sort, widths, ghlIncludeToday, ...(isAdmin ? { coachFilter } : {}) }) }).catch(() => {});
    }, 500);
    return () => clearTimeout(t);
  }, [columns, groupBy, range, collapsed, coachFilter, revealed, sort, widths, ghlIncludeToday, isAdmin]);

  // ── visible clients ──
  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return clients.filter(c => {
      if (isAdmin && coachFilter) {
        const names = c.coachName.split(',').map(n => n.trim().toLowerCase());
        if (!names.includes(coachFilter.toLowerCase())) return false;
      }
      if (!term) return true;
      return [c.name, c.offer, c.offerDetails, c.marketingType, c.coachName, c.contactName, c.contacts.ownerEmail, c.contacts.gymEmail].some(v => v.toLowerCase().includes(term));
    });
  }, [clients, search, isAdmin, coachFilter]);
  // Setup progress on the Client emails button: follows the coach filter, not
  // the search box. Rollups are left out, as in the summary.
  const emailClients = clients.filter(c => c.email && !c.isRollup
    && (!isAdmin || !coachFilter || c.coachName.split(',').some(n => n.trim().toLowerCase() === coachFilter.toLowerCase())));
  const emailsDone = emailClients.filter(c => (emailEdits[c.id] ?? c.email)?.main).length;
  const emailsAllDone = emailClients.length > 0 && emailsDone === emailClients.length;

  const rangeMetrics = useMemo(() => metrics[range] || {}, [metrics, range]);

  const groups = useMemo(() => {
    const map = new Map<string, BoardClient[]>();
    for (const c of visible) { const k = groupKeyOf(c, groupBy); map.set(k, [...(map.get(k) || []), c]); }
    // PT Retainers first (user 2026-12-30), then the other types A→Z, then
    // "No Dashboard", then clients with no type, rollups last.
    const rank = (k: string) => (k.startsWith('Rollups') ? 3 : k.startsWith('(') ? 2 : k === 'No Dashboard' ? 1 : /^pt retainers?$/i.test(k.trim()) ? -1 : 0);
    const [sortKey, dir] = sort ? sort.split(':') : ['', 'asc'];
    const mul = dir === 'desc' ? -1 : 1;
    const cmp = (a: BoardClient, b: BoardClient) => {
      // No sort picked: the marketing sheet's row order (sort_order, editable on the client page).
      if (!sortKey) return a.sortOrder - b.sortOrder || a.name.localeCompare(b.name);
      if (sortKey === 'name') return mul * a.name.localeCompare(b.name);
      const col = COLUMN_BY_KEY.get(sortKey);
      if (col?.kind === 'metric') {
        const va = rangeMetrics[a.id]?.[sortKey], vb = rangeMetrics[b.id]?.[sortKey];
        const na = typeof va === 'number', nb = typeof vb === 'number';
        // Rows without a number always sink to the bottom.
        if (na !== nb) return na ? -1 : 1;
        if (na && nb && va !== vb) return mul * ((va as number) - (vb as number));
        return a.name.localeCompare(b.name);
      }
      if (sortKey === 'channels') {
        // Spending platforms first: Meta+Google, then one, then set up but idle, then not set up.
        const score = (c: BoardClient) => { const r = rangeMetrics[c.id]; return ((Number(r?.spend) || 0) > 0 ? 4 : 0) + ((Number(r?.g_spend) || 0) > 0 ? 4 : 0) + (c.hasMeta ? 1 : 0) + (c.hasGoogle ? 1 : 0); };
        return (mul === 1 ? score(b) - score(a) : score(a) - score(b)) || a.name.localeCompare(b.name);
      }
      if (sortKey === 'retainer' || sortKey === 'next_invoice_amount') {
        // Numbers, not text; rows without one sink to the bottom.
        const pick = (c: BoardClient) => (sortKey === 'retainer' ? c.billing.retainer : c.billing.nextInvoiceAmount);
        const va = pick(a), vb = pick(b);
        if ((va === null) !== (vb === null)) return va === null ? 1 : -1;
        if (va !== null && vb !== null && va !== vb) return mul * (va - vb);
        return a.name.localeCompare(b.name);
      }
      const ta = configText(a, sortKey), tb = configText(b, sortKey);
      if (!ta !== !tb) return ta ? -1 : 1;
      return mul * ta.localeCompare(tb) || a.name.localeCompare(b.name);
    };
    return Array.from(map.entries())
      .sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))
      .map(([k, cs]) => [k, [...cs].sort(cmp)] as [string, BoardClient[]]);
  }, [visible, groupBy, sort, rangeMetrics]);

  // ── cheap (cached) numbers: visible columns + summary keys, only what isn't loaded for this range ──
  // Any month column pulls all three: the pacing group total needs budget + spend.
  const cheapWanted = useMemo(() => Array.from(new Set([...SUMMARY_KEYS, ...columns.filter(k => CHEAP_METRIC_KEYS.includes(k)),
    ...(columns.some(k => MONTH_METRIC_KEYS.includes(k)) ? MONTH_METRIC_KEYS : [])])), [columns]);
  useEffect(() => {
    const loaded = loadedRef.current[range] || new Set<string>();
    const missing = cheapWanted.filter(k => !loaded.has(k));
    if (!missing.length) return;
    const ctrl = new AbortController();
    let done = false;
    missing.forEach(k => loaded.add(k));
    loadedRef.current[range] = loaded;
    setLoadingKeys(s => new Set([...Array.from(s), ...missing]));
    setError('');
    fetch('/api/coach/board-metrics', { method: 'POST', signal: ctrl.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ range, keys: missing }) })
      .then(r => r.json().then(j => ({ ok: r.ok, j })))
      .then(({ ok, j }) => {
        if (!ok) throw new Error(j.error || 'Failed to load numbers');
        done = true;
        setRangeInfo(s => ({ ...s, [range]: { since: j.range.since, until: j.range.until, meta: j.metaCachedThrough, google: j.googleCachedThrough } }));
        setMetrics(s => {
          const cur = { ...(s[range] || {}) };
          for (const [id, row] of Object.entries<Metrics>(j.rows || {})) cur[id] = { ...(cur[id] || {}), ...row };
          return { ...s, [range]: cur };
        });
      })
      .catch(e => { if (e.name !== 'AbortError') { setError(e.message); missing.forEach(k => loaded.delete(k)); } })
      .finally(() => setLoadingKeys(s => { const n = new Set(s); missing.forEach(k => n.delete(k)); return n; }));
    // Only an unfinished request is undone; finished keys stay loaded.
    return () => { if (!done) { ctrl.abort(); missing.forEach(k => loaded.delete(k)); } };
  }, [cheapWanted, range]);

  // ── slower numbers. Live GHL calls / CPA sheet reads are never loaded in bulk:
  // the eye on a row adds it to `revealed` (saved to the login); every revealed
  // row then loads for whatever range is picked — changing the range reloads
  // them instead of hiding them again. Sheet Leads, Intro Calls and SPS need no eye.
  const slowDoneRef = useRef<Record<string, Set<string>>>({});
  const [slowBusy, setSlowBusy] = useState<Set<string>>(new Set());
  const [slowTick, setSlowTick] = useState(0);
  const clientById = useMemo(() => new Map(clients.map(c => [c.id, c] as const)), [clients]);
  const shownSlowKinds = useMemo(() => new Set(columns.filter(k => COLUMN_BY_KEY.get(k)?.cost === 'slow').map(slowKindOf)), [columns]);

  useEffect(() => {
    const done = slowDoneRef.current[range] || new Set<string>();
    slowDoneRef.current[range] = done;
    const todo: Record<SlowKind, string[]> = { ghl: [], cpa: [], sheet: [], sps: [] };
    for (const r of revealed) {
      const [kind, id] = r.split(':') as [SlowKind, string];
      const c = clientById.get(id);
      if (kind === 'sheet' || !c || !eligibleFor(c, kind) || !shownSlowKinds.has(kind) || done.has(r)) continue;
      todo[kind].push(id);
    }
    // Sheet Leads needs no eye: every visible row with a sheet tab loads once the column is shown.
    if (shownSlowKinds.has('sheet')) {
      for (const c of visible) if (c.hasLeadsSheet && !done.has(`sheet:${c.id}`)) todo.sheet.push(c.id);
    }
    // Intro Calls + SPS need no eye either: our GHL copy covers every day the board shows.
    if (shownSlowKinds.has('sps')) {
      for (const c of visible) if (eligibleFor(c, 'sps') && !done.has(`sps:${c.id}`)) todo.sps.push(c.id);
    }
    const batches: { kind: SlowKind; ids: string[]; live?: boolean }[] = [];
    const addBatches = (kind: SlowKind, size: number, live?: boolean) => {
      for (let i = 0; i < todo[kind].length; i += size) batches.push({ kind, ids: todo[kind].slice(i, i + size), live });
    };
    addBatches('sps', SAVED_BATCH);
    for (const kind of SLOW_KINDS) if (kind !== 'sps') addBatches(kind, SLOW_BATCH);
    // "GHL incl. today": each club's GHL copy is then updated (10–20 s) and its number replaced.
    if (ghlToday) addBatches('sps', SLOW_BATCH, true);
    if (!batches.length) return;
    const busyKey = (b: { kind: SlowKind; live?: boolean }, id: string) => `${b.kind}${b.live ? '-live' : ''}:${id}`;
    const keys = batches.flatMap(b => b.ids.map(id => busyKey(b, id)));
    batches.forEach(b => b.ids.forEach(id => done.add(`${b.kind}:${id}`)));
    setSlowBusy(s => new Set([...Array.from(s), ...keys.map(k => `${range}|${k}`)]));
    (async () => {
      // Two batches at a time: GHL and Google Sheets both rate-limit.
      let next = 0;
      const runOne = async () => {
        while (next < batches.length) {
          const b = batches[next++];
          let rows: Record<string, Metrics> = {};
          let failMsg = '';
          try {
            const r = await fetch(`/api/coach/board-metrics/${b.kind}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ range, clientIds: b.ids, ...((b.kind === 'ghl' || b.kind === 'sps') && ghlToday ? { includeToday: true } : {}), ...(b.live ? { live: true } : {}) }) });
            const j = await r.json();
            if (!r.ok) failMsg = j.error || 'Failed to load';
            rows = j.rows || {};
          } catch { failMsg = 'Network error'; }
          setMetrics(s => {
            const cur = { ...(s[range] || {}) };
            for (const id of b.ids) {
              const row: Metrics = rows[id] || { error: failMsg || 'No data returned' };
              // A failed live update keeps the number we already have.
              if (b.live && row.error && cur[id]?.cal_bookings !== undefined) { cur[id] = Object.assign({}, cur[id], { sps_live_failed: 1 }); continue; }
              cur[id] = { ...(cur[id] || {}), ...row, [`${b.kind}_error`]: row.error ? 1 : undefined, [`${b.kind}_live_failed`]: undefined };
              if (row.error) (cur[id] as Record<string, unknown>)[`${b.kind}_errmsg`] = String(row.error);
            }
            return { ...s, [range]: cur };
          });
          setSlowBusy(s => { const n = new Set(s); b.ids.forEach(id => n.delete(`${range}|${busyKey(b, id)}`)); return n; });
        }
      };
      await Promise.all([runOne(), runOne()]);
    })();
  }, [revealed, range, clientById, shownSlowKinds, slowTick, ghlToday, visible]);

  // Toggling "GHL incl. today" changes what every loaded GHL number means:
  // forget them in every range and load the revealed rows again.
  const toggleGhlToday = useCallback((on: boolean) => {
    for (const set of Object.values(slowDoneRef.current)) {
      for (const k of Array.from(set)) if (k.startsWith('ghl:') || k.startsWith('sps:')) set.delete(k);
    }
    setMetrics(s => {
      const next: typeof s = {};
      for (const [rk, byId] of Object.entries(s)) {
        const cur: Record<string, Metrics> = {};
        for (const [id, row] of Object.entries(byId)) {
          const copy = { ...row };
          for (const k of [...GHL_METRIC_KEYS, 'ghl_error', 'ghl_errmsg', ...SPS_METRIC_KEYS, 'cal_bookings_total', 'sps_total', 'sps_error', 'sps_errmsg', 'sps_fresh', 'sps_live_failed']) delete copy[k];
          cur[id] = copy;
        }
        next[rk] = cur;
      }
      return next;
    });
    setGhlIncludeToday(on);
    setSlowTick(t => t + 1);
  }, []);

  const reveal = useCallback((kind: SlowKind, clientId: string) => {
    const k = `${kind}:${clientId}`;
    // Retry after an error: forget the failed load for this range.
    slowDoneRef.current[range]?.delete(k);
    setRevealed(r => (r.includes(k) ? r : [...r, k]));
    setSlowTick(t => t + 1);
  }, [range]);
  // Retry an always-on (sheet, intro calls / SPS) cell after an error.
  const retryAuto = useCallback((kind: SlowKind, clientId: string) => {
    slowDoneRef.current[range]?.delete(`${kind}:${clientId}`);
    setSlowTick(t => t + 1);
  }, [range]);
  const hideRow = useCallback((kind: SlowKind, clientId: string) => setRevealed(r => r.filter(x => x !== `${kind}:${clientId}`)), []);

  const shown = columns.map(k => COLUMN_BY_KEY.get(k)!).filter(Boolean);
  const info = rangeInfo[range];
  const staleMeta = !!(info?.meta && info.until > info.meta);
  const staleGoogle = !!(info?.google && info.until > info.google);
  // How far our GHL copy goes: the oldest one on screen, leaving out clubs whose copy has stopped (marked in their own row).
  const ghlCopy = useMemo(() => {
    if (!shownSlowKinds.has('sps')) return null;
    const all = visible.map(c => rangeMetrics[c.id]?.sps_fresh).filter((n): n is number => typeof n === 'number' && n > 0);
    if (!all.length) return null;
    const recent = all.filter(n => copyDay(n) >= boardYesterday());
    const at = recent.length ? Math.min(...recent) : Math.max(...all);
    return { at, behind: copyDay(at) <= resolved.until };
  }, [shownSlowKinds, visible, rangeMetrics, resolved.until]);

  const toggleGroup = useCallback((k: string) => setCollapsed(c => c.includes(k) ? c.filter(x => x !== k) : [...c, k]), []);
  const allCollapsed = groups.length > 0 && groups.every(([k]) => collapsed.includes(k));

  function toggleSort(key: string) {
    const [k, d] = sort ? sort.split(':') : ['', ''];
    const metric = COLUMN_BY_KEY.get(key)?.kind === 'metric';
    const first = metric ? 'desc' : 'asc';
    if (k !== key) setSort(`${key}:${first}`);
    else if (d === first) setSort(`${key}:${first === 'asc' ? 'desc' : 'asc'}`);
    else setSort('');
  }
  const sortDir = (key: string) => (sort.startsWith(key + ':') ? sort.split(':')[1] : '');

  // ── summary strip (non-rollup clients only: rollups re-count their clubs' spend) ──
  const summary = useMemo(() => {
    const base = visible.filter(c => !c.isRollup);
    const sum = (k: string) => base.reduce((s, c) => s + (Number(rangeMetrics[c.id]?.[k]) || 0), 0);
    const ready = base.some(c => rangeMetrics[c.id]?.spend !== undefined || rangeMetrics[c.id]?.g_spend !== undefined);
    const spend = sum('spend'), leads = sum('leads'), gSpend = sum('g_spend'), gLeads = sum('g_leads');
    return {
      ready, clients: base.length, rollups: visible.length - base.length,
      spend, leads, cpl: costPerLead(spend, leads),
      gSpend, gLeads, gCpl: costPerLead(gSpend, gLeads),
      total: spend + gSpend,
      anyGoogle: base.some(c => c.hasGoogle),
    };
  }, [visible, rangeMetrics]);

  function slowCell(c: BoardClient, key: string, m: Metrics | undefined) {
    const kind = slowKindOf(key);
    const eligible = key === 'ltv' ? c.ltvEnabled : eligibleFor(c, kind);
    if (!eligible) {
      const why = key === 'ltv' ? 'LTV is not on for this client' : SLOW_LABEL[kind].missing;
      // No integration / no data for this client: leave the cell blank (reason on hover).
      return <span className="inline-block w-4 h-4" title={why} />;
    }
    const busy = slowBusy.has(`${range}|${kind}:${c.id}`);
    if (kind === 'sheet') {
      if (m?.sheet_error) {
        return <button type="button" onClick={() => retryAuto(kind, c.id)} className="text-rose-400 font-sans font-semibold" title={`${String(m.sheet_errmsg ?? 'Failed')} — click to retry`}>!</button>;
      }
      if (m?.[key] !== undefined) return formatMetric(key, m[key] as number);
      // Not loaded yet (queued or in flight): every eligible row gets a number or an error.
      return <span className="inline-block h-3 w-10 rounded bg-slate-800 animate-pulse align-middle" title={busy ? 'Loading' : 'Queued'} />;
    }
    if (kind === 'sps') {
      if (m?.sps_error) {
        return <button type="button" onClick={() => retryAuto(kind, c.id)} className="text-rose-400 font-sans font-semibold" title={`${String(m.sps_errmsg ?? 'Failed')} — click to retry`}>!</button>;
      }
      if (m?.[key] === undefined) return <span className="inline-block h-3 w-10 rounded bg-slate-800 animate-pulse align-middle" title={busy ? 'Loading' : 'Queued'} />;
      // Paid (from our ads) big, everyone small — like the dashboard cards. null = nothing to count from.
      const paid = m[key] as number | null, total = m[`${key}_total`] as number | null | undefined;
      const at = typeof m.sps_fresh === 'number' ? m.sps_fresh : 0;
      const updating = slowBusy.has(`${range}|sps-live:${c.id}`);
      // This club's copy has stopped: it misses days the range covers.
      const old = !updating && at > 0 && copyDay(at) < boardYesterday() && copyDay(at) <= resolved.until;
      const none = key === 'sps' ? 'No SPS recorded in these months' : 'No booking calendar set for this club';
      const tip = [
        paid === null ? none : `${paid} from our ads of ${total ?? '?'} in all`,
        at ? `GHL as of ${copyTime(at)}${old ? ', later days are missing' : ''}` : '',
        updating ? 'Getting today from GHL…' : m.sps_live_failed ? 'Today could not be read from GHL' : '',
      ].filter(Boolean).join(' · ');
      return (
        <span title={tip} className={updating ? 'animate-pulse' : undefined}>
          {paid === null ? <span className="text-slate-500">N/A</span> : <>{num(paid)}<span className="text-slate-500 text-[11px]"> / {num(total ?? 0)}</span></>}
          {(old || (!updating && !!m.sps_live_failed)) && <span className="text-amber-300" aria-label={tip}>*</span>}
        </span>
      );
    }
    const isRevealed = revealed.includes(`${kind}:${c.id}`);
    if (isRevealed && m?.[`${kind}_error`]) {
      return <button type="button" onClick={() => reveal(kind, c.id)} className="text-rose-400 font-sans font-semibold" title={`${String(m[`${kind}_errmsg`] ?? 'Failed')} — click to retry`}>!</button>;
    }
    if (isRevealed && m?.[key] !== undefined) {
      return (
        <button type="button" onClick={() => hideRow(kind, c.id)} className="hover:line-through decoration-slate-500"
          title={SLOW_LABEL[kind].hide}>
          {formatMetric(key, m[key] as number)}
        </button>
      );
    }
    if (isRevealed && busy) return <span className="inline-block h-3 w-10 rounded bg-slate-800 animate-pulse align-middle" />;
    return (
      <button type="button" onClick={() => reveal(kind, c.id)}
        title={`${SLOW_LABEL[kind].show} (stays on when you change dates)`}
        className="inline-flex justify-end text-slate-500 hover:text-blue-300">
        <EyeIcon />
      </button>
    );
  }

  function cell(c: BoardClient, key: string) {
    const m = rangeMetrics[c.id];
    const dash = <span className="text-slate-600">—</span>;
    switch (key) {
      case 'offer':
        if (isUniqueOffer(c)) {
          return (
            <span className="inline-flex items-start gap-1.5" title={c.offerDetails || 'Unique offer — no text in the Marketing Offer (Text) column'}>
              <span className="shrink-0 text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300">Unique</span>
              <span className="min-w-0 break-words">{c.offerDetails || <span className="text-slate-600">no details</span>}</span>
            </span>
          );
        }
        return c.offer || dash;
      case 'marketing_type': return c.marketingType || dash;
      case 'coach': return c.coachName || dash;
      case 'contact': return c.contactName || dash;
      case 'owner_email': return <EmailLink value={c.contacts.ownerEmail} />;
      case 'owner_phone': return <PhoneLink value={c.contacts.ownerPhone} />;
      case 'gym_email': return <EmailLink value={c.contacts.gymEmail} />;
      case 'gym_phone': return <PhoneLink value={c.contacts.gymPhone} />;
      case 'retainer': return c.billing.retainer === null ? dash : <span className="tabular-nums">{money(c.billing.retainer)}</span>;
      case 'next_invoice_amount': return c.billing.nextInvoiceAmount === null ? dash : <span className="tabular-nums">{money(c.billing.nextInvoiceAmount)}</span>;
      case 'next_invoice_date': return <InvoiceDate day={c.billing.nextInvoiceDate} />;
      case 'launch_date': return <LaunchDate day={c.launchDate} />;
      case 'location': return <span className="text-slate-400">{c.locationAddress || '—'}</span>;
      case 'leads_source': return <span className="text-[11px] uppercase tracking-wide text-slate-400">{c.leadsSource}</span>;
      case 'channels': return <ChannelBadges c={c} m={m} staleMeta={staleMeta} staleGoogle={staleGoogle} info={info} />;
      case 'data_source': return c.hasMeta
        ? <span className={`text-[11px] px-1.5 py-0.5 rounded ${c.dataSource === 'cached' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}`}>{c.dataSource === 'cached' ? 'Cached' : 'Live'}</span>
        : <span className="text-slate-700">—</span>;
      case 'creatives_v3': return <Flag on={c.showCreativesV3} />;
      case 'ghl': return <Flag on={c.hasGhl} />;
      case 'bookings_on': return <Flag on={c.showBookings} />;
      case 'cpa_on': return <Flag on={c.cpaEnabled} />;
      case 'ltv_on': return <Flag on={c.ltvEnabled} />;
    }
    const col = COLUMN_BY_KEY.get(key);
    if (col?.kind !== 'metric') return null;
    if (col.cost === 'slow') return slowCell(c, key, m);
    // Channel not set up for this client: a dash, not a misleading $0.00.
    if (key.startsWith('g_') && !c.hasGoogle) return <span className="text-slate-700" title="No Google Ads set up">—</span>;
    if (META_METRIC_KEYS.has(key) && !c.hasMeta) return <span className="text-slate-700" title="No Meta ads set up">—</span>;
    if (!m || m[key] === undefined) return loadingKeys.has(key) ? <span className="inline-block h-3 w-12 rounded bg-slate-800 animate-pulse align-middle" /> : dash;
    const v = m[key] as number | null;
    if (key === 'leads' && c.leadsSource !== 'meta') {
      return <span title={`This client's dashboard counts leads from ${c.leadsSource === 'ghl' ? 'GHL' : 'the sheet'}; this is Meta's own number`}>{formatMetric(key, v)}<span className="text-slate-500">*</span></span>;
    }
    if (key === 'spend_delta' && typeof v === 'number') return <span className={v >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{formatMetric(key, v)}</span>;
    if (key === 'fc_leads' || key === 'fc_cpl') {
      if (c.isRollup) return dash;
      const info = (
        <button type="button" onClick={() => setForecastClient(c)} aria-label={`Forecast for ${c.name}: next 8 weeks and how it is worked out`}
          className="ml-1.5 inline-flex items-center justify-center w-4 h-4 rounded-full border border-slate-600 text-[10px] leading-none text-slate-400 hover:text-white hover:border-slate-400 align-middle">i</button>
      );
      if (v === null) return key === 'fc_leads' ? <span className="text-slate-600">—{info}</span> : dash;
      if (key === 'fc_cpl') return <span title="Expected cost per lead next month">~{money(v)}</span>;
      const lo = m?.fc_leads_low, hi = m?.fc_leads_high;
      return <span title={`About ${v} leads expected next month; 8 in 10 months land inside the range`}>{typeof lo === 'number' && typeof hi === 'number' ? `${lo}–${hi}` : num(v)}{info}</span>;
    }
    if (key === 'monthly_budget' && v === null) return <span className="text-slate-600" title="No monthly budget on the marketing sheet">—</span>;
    if (key === 'pacing' && pacingHidden(c.name)) return <span className="text-slate-600" title="Pacing hidden for this client">—</span>;
    if (key === 'pacing') {
      const days = AD_DAYS_LABEL[adDaysFor(c.name)];
      if (v === null) return m?.pacing_target === 0
        ? <span className="text-slate-500" title={`No ad days yet this month (ads run ${days})`}>—</span>
        : <span className="text-slate-600" title="No monthly budget set">—</span>;
      const tone = v >= 90 && v <= 110 ? 'bg-emerald-500/15 text-emerald-300' : v >= 75 && v <= 125 ? 'bg-amber-500/15 text-amber-300' : 'bg-rose-500/15 text-rose-300';
      const b = m?.monthly_budget, s = m?.mtd_spend, t = m?.pacing_target;
      const tip = typeof b === 'number' && typeof s === 'number'
        ? `${money(s)} spent of ${money(b)} this month${typeof t === 'number' ? `; ${money(t)} due by yesterday` : ''} (${v < 100 ? 'under' : 'over'} pace). Ads run ${days}.`
        : undefined;
      return <span className={`text-[12px] px-1.5 py-0.5 rounded ${tone}`} title={tip}>{formatMetric(key, v)}</span>;
    }
    if ((key === 'cpl' || key === 'g_cpl') && typeof v === 'number') {
      const band = cplBand(c.name, v);
      const { yellowFrom, redFrom } = cplLimits(c.name);
      const tone = band === 'green' ? 'bg-emerald-500/15 text-emerald-300' : band === 'yellow' ? 'bg-amber-500/15 text-amber-300' : 'bg-rose-500/15 text-rose-300';
      return <span className={`text-[12px] px-1.5 py-0.5 rounded ${tone}`}
        title={`Green under ${money(yellowFrom)}, yellow ${money(yellowFrom)}–${money(redFrom - 0.01)}, red ${money(redFrom)} and up`}>{formatMetric(key, v)}</span>;
    }
    if ((key === 'spend' || key === 'g_spend' || key === 'total_spend' || key === 'mtd_spend') && v === 0) return <span className="text-slate-500">{formatMetric(key, v)}</span>;
    return formatMetric(key, v);
  }

  function groupTotal(cs: BoardClient[], key: string): string {
    const sum = (k: string) => cs.reduce((s, c) => s + (Number(rangeMetrics[c.id]?.[k]) || 0), 0);
    switch (key) {
      case 'spend': case 'leads': case 'impressions': case 'reach': case 'link_clicks': case 'g_spend': case 'g_leads': case 'total_spend': case 'sheet_leads':
        return cs.some(c => rangeMetrics[c.id]?.[key] !== undefined) ? formatMetric(key, sum(key)) : '';
      case 'cpl': { const v = costPerLead(sum('spend'), sum('leads')); return v !== null && cs.some(c => rangeMetrics[c.id]?.spend !== undefined) ? money(v) : ''; }
      case 'g_cpl': { const v = costPerLead(sum('g_spend'), sum('g_leads')); return v !== null ? money(v) : ''; }
      case 'ctr': { const i = sum('impressions'); return i > 0 && columns.includes('link_clicks') ? (sum('link_clicks') / i * 100).toFixed(2) + '%' : ''; }
      // Rollups re-count their clubs' spend and have no budget: leave them out of these totals.
      case 'monthly_budget': case 'mtd_spend': {
        const base = cs.filter(c => !c.isRollup);
        return base.some(c => rangeMetrics[c.id]?.[key] !== undefined)
          ? formatMetric(key, base.reduce((s, c) => s + (Number(rangeMetrics[c.id]?.[key]) || 0), 0)) : '';
      }
      case 'pacing': {
        // Spend vs the summed amounts due by yesterday, each on its client's own ad days.
        let s = 0, due = 0;
        for (const c of cs) {
          const r = rangeMetrics[c.id];
          if (c.isRollup || typeof r?.pacing_target !== 'number' || typeof r.mtd_spend !== 'number') continue;
          s += r.mtd_spend; due += r.pacing_target;
        }
        return due > 0 ? formatMetric('pacing', (s / due) * 100) : '';
      }
      case 'cal_bookings': case 'sps': {
        // From our ads / everyone, once every club in the group is in.
        const base = cs.filter(c => !c.isRollup && eligibleFor(c, 'sps'));
        if (!base.length || base.some(c => rangeMetrics[c.id]?.[key] === undefined && !rangeMetrics[c.id]?.sps_error)) return '';
        const add = (k: string) => base.reduce((s, c) => s + (Number(rangeMetrics[c.id]?.[k]) || 0), 0);
        return base.some(c => typeof rangeMetrics[c.id]?.[key] === 'number') ? `${num(add(key))} / ${num(add(`${key}_total`))}` : '';
      }
      default: return '';
    }
  }

  // ── column reorder (drag a header onto another) ──
  function moveColumn(from: string | null, to: string, side: 'before' | 'after') {
    if (!from || from === to) return;
    setColumns(cols => {
      const a = cols.filter(k => k !== from);
      let i = a.indexOf(to);
      if (i < 0) return cols;
      if (side === 'after') i++;
      a.splice(i, 0, from);
      return a;
    });
  }
  const endDrag = () => { dragKeyRef.current = null; setDragKey(null); setDropAt(null); };
  const sideOf = (e: React.DragEvent<HTMLElement>): 'before' | 'after' => {
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientX < r.left + r.width / 2 ? 'before' : 'after';
  };
  function headerDragProps(key: string) {
    return {
      draggable: true,
      onDragStart: (e: React.DragEvent<HTMLElement>) => {
        if (resizingRef.current) { e.preventDefault(); return; }
        dragKeyRef.current = key; setDragKey(key);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', key);
      },
      onDragOver: (e: React.DragEvent<HTMLElement>) => {
        if (!dragKeyRef.current) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const side = sideOf(e);
        setDropAt(d => (d?.key === key && d.side === side ? d : { key, side }));
      },
      onDrop: (e: React.DragEvent<HTMLElement>) => {
        e.preventDefault();
        moveColumn(dragKeyRef.current, key, sideOf(e));
        endDrag();
      },
      onDragEnd: endDrag,
    };
  }

  // ── column resize (drag a header's right edge; double-click resets) ──
  function startResize(e: React.MouseEvent, key: string) {
    e.preventDefault(); e.stopPropagation();
    resizingRef.current = true;
    const startX = e.clientX, startW = colWidth(key);
    const move = (ev: MouseEvent) => {
      const w = Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, Math.round(startW + ev.clientX - startX)));
      setWidths(ws => (ws[key] === w ? ws : { ...ws, [key]: w }));
    };
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
      document.body.style.cursor = ''; document.body.style.userSelect = '';
      setTimeout(() => { resizingRef.current = false; }, 0);
    };
    document.body.style.cursor = 'col-resize'; document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  }
  const resetWidth = (key: string) => setWidths(ws => { const n = { ...ws }; delete n[key]; return n; });
  const resizeHandle = (key: string) => (
    <span role="separator" aria-orientation="vertical" title="Drag to resize · double-click to reset"
      onMouseDown={e => startResize(e, key)} onDoubleClick={e => { e.stopPropagation(); resetWidth(key); }} onClick={e => e.stopPropagation()}
      className="absolute top-0 right-0 z-10 h-full w-2.5 cursor-col-resize flex justify-end group/rs">
      <span className="h-full w-0.5 group-hover/rs:bg-blue-500" />
    </span>
  );
  const tableWidth = colWidth('name') + shown.reduce((s, c) => s + colWidth(c.key), 0) + colWidth('actions');

  // ── horizontal scrolling: a second scrollbar above the table (synced with the
  // table box) + the box sized to the window so its own scrollbar is always on screen ──
  const boxRef = useRef<HTMLDivElement>(null);
  const topBarRef = useRef<HTMLDivElement>(null);
  const [boxMaxH, setBoxMaxH] = useState<number | null>(null);
  const [hOverflow, setHOverflow] = useState(false);
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const measure = () => {
      const top = box.getBoundingClientRect().top + window.scrollY;
      setBoxMaxH(Math.max(320, Math.round(window.innerHeight - top - 16)));
      setHOverflow(box.scrollWidth > box.clientWidth + 1);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    window.addEventListener('resize', measure);
    return () => { ro.disconnect(); window.removeEventListener('resize', measure); };
  }, [tableWidth, hOverflow]);
  const syncScroll = (from: 'box' | 'bar') => {
    const box = boxRef.current, bar = topBarRef.current;
    if (!box || !bar) return;
    if (from === 'box') { if (bar.scrollLeft !== box.scrollLeft) bar.scrollLeft = box.scrollLeft; }
    else if (box.scrollLeft !== bar.scrollLeft) box.scrollLeft = bar.scrollLeft;
  };

  const colSpan = shown.length + 2;
  const anyLoading = loadingKeys.size > 0 || slowBusy.size > 0;
  const shownRevealed = revealed.filter(r => !r.startsWith('sheet:') && shownSlowKinds.has(r.split(':')[0] as SlowKind) && visible.some(c => c.id === r.split(':')[1])).length;
  const thBase = 'sticky top-0 z-20 bg-slate-900 px-3 py-2.5 align-bottom whitespace-normal break-words shadow-[0_1px_0_0_rgb(51_65_85)]';

  return (
    <div className="space-y-4">
      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="11" cy="11" r="7" strokeWidth={2} /><path strokeWidth={2} strokeLinecap="round" d="M20 20l-3.5-3.5" />
          </svg>
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search clients, offers, owners…"
            className="h-9 bg-slate-900 border border-slate-700 rounded-lg pl-8 pr-7 text-sm text-white placeholder-slate-500 w-64 focus:outline-none focus:border-blue-500" />
          {search && <button type="button" onClick={() => setSearch('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white text-sm" aria-label="Clear search">×</button>}
        </div>
        <DateRangePicker value={range} onChange={setRange} />
        {TODAY_PRESETS.includes(range) && columns.some(k => GHL_METRIC_KEYS.includes(k) || SPS_METRIC_KEYS.includes(k)) && (
          <label className="h-9 inline-flex items-center gap-2 text-sm text-slate-300 border border-slate-700 rounded-lg px-3 cursor-pointer select-none"
            title={`GHL Leads, GHL Bookings, Intro Calls and SPS also count today (${boardToday()}), live from GoHighLevel: 10–20 seconds a club. Meta and Google numbers still stop at yesterday because their data syncs nightly.`}>
            <input type="checkbox" checked={ghlIncludeToday} onChange={e => toggleGhlToday(e.target.checked)} className="accent-blue-500" />
            GHL incl. today
          </label>
        )}
        <Select label="Group by" value={groupBy} onChange={setGroupBy}
          options={GROUP_BY_OPTIONS.filter(o => isAdmin || o.key !== 'coach').map(o => ({ value: o.key, label: o.label }))} />
        {isAdmin && (
          <Select label="Coach" value={coachFilter} onChange={setCoachFilter}
            options={[{ value: '', label: 'All coaches' }, ...coachNames.map(n => ({ value: n, label: n }))]} />
        )}
        <div className="relative">
          <button type="button" onClick={() => setPickerOpen(o => !o)}
            className={`h-9 inline-flex items-center gap-1.5 text-sm border rounded-lg px-3 ${pickerOpen ? 'border-blue-500 text-white' : 'border-slate-700 text-slate-200 hover:border-slate-500'}`}>
            <svg className="w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeWidth={2} strokeLinecap="round" d="M4 6h16M4 12h16M4 18h16M9 4v16M15 4v16" /></svg>
            Columns <span className="text-slate-500">{shown.length}</span>
          </button>
          {pickerOpen && <ColumnPicker columns={columns} setColumns={setColumns} onResetWidths={() => setWidths({})} isAdmin={isAdmin} hide={features.forecast ? [] : FORECAST_METRIC_KEYS} onClose={() => setPickerOpen(false)} />}
        </div>
        <button type="button" onClick={() => setCollapsed(allCollapsed ? [] : groups.map(([k]) => k))}
          className="h-9 text-sm text-slate-300 hover:text-white border border-slate-700 hover:border-slate-500 rounded-lg px-3">
          {allCollapsed ? 'Expand all' : 'Collapse all'}
        </button>
        {clients.some(c => c.email) && (
          <button type="button" onClick={() => setShowEmails(v => !v)} aria-pressed={showEmails} title={`${emailsDone} of ${emailClients.length} clients have a main email. Click to ${showEmails ? 'hide' : 'show'} them under the client names`}
            className={`h-9 text-sm border rounded-lg px-3 font-semibold ${emailsAllDone ? 'border-slate-700 text-slate-300 hover:text-white hover:border-slate-500' : showEmails ? 'border-yellow-400 text-yellow-300 bg-yellow-400/10' : 'border-yellow-400 bg-yellow-400 text-slate-950 hover:bg-yellow-300'}`}>
            {showEmails ? 'Hide client emails' : 'Client emails'}{emailClients.length > 0 && ` (${emailsDone} of ${emailClients.length} done)`}
          </button>
        )}
        {shownRevealed > 0 && (
          <button type="button" onClick={() => setRevealed([])} title="Hide every per-row number you opened with the eye"
            className="h-9 text-sm text-slate-400 hover:text-white rounded-lg px-2">
            Hide per-row numbers ({shownRevealed})
          </button>
        )}
        {sort && (
          <button type="button" onClick={() => setSort('')} className="h-9 text-sm text-slate-400 hover:text-white rounded-lg px-2">Clear sort</button>
        )}
        <GlossaryButton audience="coach" className="h-9 inline-flex items-center gap-1.5 text-sm text-slate-300 hover:text-white border border-slate-700 hover:border-slate-500 rounded-lg px-3" />
        <div className="ml-auto text-xs text-slate-500 text-right leading-snug">
          <div>{formatRangeLabel(resolved.since, resolved.until)}</div>
          {info?.meta && <div className={staleMeta ? 'text-amber-300/80' : ''}>Meta data through {info.meta}{info.google ? ` · Google through ${info.google}` : ''}</div>}
          {ghlCopy && <div className={ghlCopy.behind ? 'text-amber-300/80' : ''}
            title={ghlCopy.behind ? 'The last day shown is not complete yet. GHL is copied every morning, done by about 8:35 AM ET.' : 'GHL is copied every morning, done by about 8:35 AM ET'}>Intro Calls and SPS as of {copyTime(ghlCopy.at)}</div>}
        </div>
      </div>

      {/* summary strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-2">
        <Kpi label="Clients" value={String(summary.clients)} sub={summary.rollups ? `+ ${summary.rollups} rollup${summary.rollups === 1 ? '' : 's'}` : undefined} />
        <Kpi label="Meta spend" value={summary.ready ? money(summary.spend) : null} />
        <Kpi label="Meta leads" value={summary.ready ? num(summary.leads) : null} />
        <Kpi label="Meta CPL" value={summary.ready ? (summary.cpl !== null ? money(summary.cpl) : '—') : null} />
        <Kpi label="Google spend" value={summary.ready ? (summary.anyGoogle ? money(summary.gSpend) : '—') : null} dim={!summary.anyGoogle} />
        <Kpi label="Google leads" value={summary.ready ? (summary.anyGoogle ? num(summary.gLeads, 2) : '—') : null} dim={!summary.anyGoogle}
          sub={summary.anyGoogle && summary.gCpl !== null ? `CPL ${money(summary.gCpl)}` : undefined} />
        <Kpi label="Total spend" value={summary.ready ? money(summary.total) : null} accent />
      </div>
      {error && <p className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-lg px-3 py-2">{error}</p>}

      {/* The table scrolls inside its own box (both ways) so the header row and
          the Client column stay pinned while scrolling. */}
      {hOverflow && (
        <div ref={topBarRef} onScroll={() => syncScroll('bar')} className="coach-scroll overflow-x-auto overflow-y-hidden -mb-2" title="Scroll the table sideways">
          <div style={{ width: tableWidth, height: 1 }} />
        </div>
      )}
      <div ref={boxRef} onScroll={() => syncScroll('box')} style={boxMaxH ? { maxHeight: boxMaxH } : undefined}
        className="coach-scroll relative border border-slate-800 rounded-xl overflow-auto max-h-[calc(100vh-250px)] bg-slate-950">
        {anyLoading && <div className="sticky top-0 left-0 z-40 h-0.5 w-full overflow-hidden"><div className="h-full w-1/3 bg-blue-500 animate-[coachload_1.2s_ease-in-out_infinite]" /></div>}
        <table className="table-fixed text-sm border-separate border-spacing-0" style={{ width: tableWidth }}>
          <colgroup>
            <col style={{ width: colWidth('name') }} />
            {shown.map(col => <col key={col.key} style={{ width: colWidth(col.key) }} />)}
            <col style={{ width: colWidth('actions') }} />
          </colgroup>
          <thead className="text-[11px] uppercase tracking-wider text-slate-400">
            <tr>
              <th className={`${thBase} left-0 z-30 text-left`}>
                <SortButton label="Client" dir={sortDir('name')} onClick={() => toggleSort('name')} align="left" />
                {resizeHandle('name')}
              </th>
              {shown.map(col => (
                <th key={col.key} title={col.help ? `${col.help} (drag to move this column)` : 'Drag to move this column'} {...headerDragProps(col.key)}
                  className={`${thBase} text-${col.align} cursor-grab active:cursor-grabbing ${dragKey === col.key ? 'opacity-40' : ''}`}>
                  <SortButton label={col.label} dir={sortDir(col.key)} onClick={() => toggleSort(col.key)} align={col.align}
                    extra={col.cost === 'slow' && !col.auto ? <span className="ml-1 normal-case tracking-normal text-[10px] text-amber-300/80">per row</span> : null} />
                  {dropAt?.key === col.key && dragKey && dragKey !== col.key && (
                    <span className={`pointer-events-none absolute top-0 bottom-0 w-0.5 bg-blue-400 ${dropAt.side === 'before' ? 'left-0' : 'right-0'}`} />
                  )}
                  {resizeHandle(col.key)}
                </th>
              ))}
              <th className={`${thBase} text-right`}>Actions{resizeHandle('actions')}</th>
            </tr>
          </thead>
          <tbody>
            {groups.length === 0 && <tr><td colSpan={colSpan} className="px-3 py-10 text-center text-slate-500">No clients match{search ? ` “${search}”` : ''}.</td></tr>}
            {groups.map(([key, cs]) => {
              const color = groupColorFor(key);
              const open = !collapsed.includes(key);
              const opaqueTint = `linear-gradient(${color.tint}, ${color.tint}), rgb(2 6 23)`;
              return (
                <Fragment key={key}>
                  <tr className="cursor-pointer select-none group/gh" onClick={() => toggleGroup(key)}>
                    <td className="p-0 sticky left-0 z-10 border-t border-slate-800" style={{ background: opaqueTint }}>
                      <div className="flex items-stretch">
                        <div className="w-1.5 shrink-0" style={{ backgroundColor: color.bar }} />
                        <div className="flex items-center gap-2 px-3 py-2.5 min-w-0">
                          <svg className={`w-3.5 h-3.5 text-slate-400 transition-transform ${open ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7" />
                          </svg>
                          <span className="font-semibold text-sm" style={{ color: color.bar }}>{key}</span>
                          <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded-full text-slate-900" style={{ backgroundColor: color.bar }}>{cs.length}</span>
                        </div>
                      </div>
                    </td>
                    {/* collapsed groups still show their totals */}
                    {shown.map(col => (
                      <td key={col.key} className={`px-3 py-2.5 border-t border-slate-800 text-${col.align} font-mono text-xs text-slate-300 whitespace-nowrap overflow-hidden text-ellipsis`} style={{ background: color.tint }}>
                        {!open && col.kind === 'metric' ? groupTotal(cs, col.key) : ''}
                      </td>
                    ))}
                    <td className="border-t border-slate-800" style={{ background: color.tint }} />
                  </tr>
                  {open && cs.map(c => (
                    <tr key={c.id} className="group/row">
                      <td className="p-0 sticky left-0 z-10 bg-slate-950 group-hover/row:bg-slate-900 border-t border-slate-800/70">
                        <div className="flex items-stretch h-full">
                          <div className="w-1.5 shrink-0" style={{ backgroundColor: color.bar, opacity: 0.6 }} />
                          <div className="px-3 py-2 text-slate-100 flex items-center gap-2 min-w-0">
                            <CplDot c={c} m={rangeMetrics[c.id]} />
                            <div className="min-w-0 flex-1">
                              <span className="break-words">{c.name}</span>
                              {showEmails && c.email && <ClientEmailLine clientId={c.id} value={emailEdits[c.id] ?? c.email} onChange={v => setEmailEdits(s => ({ ...s, [c.id]: v }))} onEdit={() => setEmailClient(c)} />}
                            </div>
                            {c.isRollup
                              ? <span className="shrink-0 text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-300">Rollup</span>
                              : features.scorecard && <button type="button" onClick={() => setScorecardClient(c)} aria-label={`Weekly scorecard for ${c.name}${(noteEdits[c.id] ?? c.hasScorecardNote) ? ' (note added for last week)' : ''}`}
                                  className="group/sc relative shrink-0 inline-flex h-7 w-7 items-center justify-center rounded-md text-emerald-400/70 hover:text-emerald-200 hover:bg-emerald-500/15 focus-visible:text-emerald-200 focus-visible:bg-emerald-500/15 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-emerald-400/60 transition-colors">
                                  {(noteEdits[c.id] ?? c.hasScorecardNote) && <span className="absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full bg-amber-400 ring-2 ring-slate-950" aria-hidden="true" />}
                                  <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden="true">
                                    <rect x="3" y="3" width="14" height="14" rx="3" />
                                    <path d="M7 13.5V11M10 13.5V7M13 13.5V9.5" />
                                  </svg>
                                  <span role="tooltip" className="pointer-events-none absolute left-full top-1/2 -translate-y-1/2 ml-1.5 whitespace-nowrap rounded-md bg-emerald-600 px-2 py-1 text-[11px] font-medium text-white shadow-lg opacity-0 -translate-x-1 group-hover/sc:opacity-100 group-hover/sc:translate-x-0 group-focus-visible/sc:opacity-100 group-focus-visible/sc:translate-x-0 transition-all duration-150 z-30">
                                    {(noteEdits[c.id] ?? c.hasScorecardNote) ? 'Scorecard · note added' : 'Scorecard'}
                                  </span>
                                </button>}
                          </div>
                        </div>
                      </td>
                      {shown.map(col => (
                        <td key={col.key} className={`px-3 py-2 border-t border-slate-800/70 group-hover/row:bg-slate-900 text-${col.align} ${col.kind === 'metric' ? 'font-mono text-xs text-slate-200 tabular-nums whitespace-nowrap overflow-hidden text-ellipsis' : 'text-xs text-slate-300 whitespace-normal break-words'}`}>
                          {cell(c, col.key)}
                        </td>
                      ))}
                      <td className="px-3 py-2 border-t border-slate-800/70 group-hover/row:bg-slate-900"><RowActions client={c} onAds={() => setAdsClient(c)} onInsights={() => setInsightsClient(c)} /></td>
                    </tr>
                  ))}
                  {open && shown.some(col => col.kind === 'metric') && (
                    <tr className="text-xs">
                      <td className="sticky left-0 z-10 bg-slate-900 border-t border-slate-700 px-3 py-1.5 pl-6 text-[11px] uppercase tracking-wider text-slate-500">Group total</td>
                      {shown.map(col => (
                        <td key={col.key} className={`bg-slate-900/60 border-t border-slate-700 px-3 py-1.5 text-${col.align} font-mono text-slate-300 whitespace-nowrap overflow-hidden text-ellipsis`}>{col.kind === 'metric' ? groupTotal(cs, col.key) : ''}</td>
                      ))}
                      <td className="bg-slate-900/60 border-t border-slate-700" />
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <ReactivationSection rows={reactivations} search={search} coachFilter={isAdmin ? coachFilter : ''}
        open={!collapsed.includes(REACTIVATION_SECTION_KEY)}
        onToggle={() => setCollapsed(cs => cs.includes(REACTIVATION_SECTION_KEY) ? cs.filter(k => k !== REACTIVATION_SECTION_KEY) : [...cs, REACTIVATION_SECTION_KEY])} />
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-[11px] text-slate-500">
        {columns.includes('leads') && <p>* Meta&apos;s own lead count. This client&apos;s dashboard counts leads from the sheet or GHL, so it can show a different number.</p>}
        {shown.some(c => c.cost === 'slow' && !c.auto) && <p>Per-row numbers: click the eye on a row. They stay on when you change dates; click a number to hide it again.</p>}
        {columns.some(k => SPS_METRIC_KEYS.includes(k)) && <p>Intro Calls and SPS: from our ads / everyone. An orange * means that club&apos;s GHL data is behind; hover it to see since when.</p>}
        {columns.some(k => GHL_METRIC_KEYS.includes(k)) && <p>GHL Leads / Bookings are dated in each club&apos;s own time zone (as in its GHL); Meta and Google numbers use the ad account&apos;s time zone, so day-edge CPL can differ slightly.</p>}
        {columns.some(k => FORECAST_METRIC_KEYS.includes(k)) && <p>Forecast: next month&apos;s leads as a range (8 in 10 months land inside) and the cost per lead we expect. Click the i on a row for the next 8 weeks and how it&apos;s worked out.</p>}
        <p>Summary excludes rollups (their clubs are already counted).</p>
      </div>
      {adsClient && <AdsDrawer client={adsClient} range={range} onClose={closeAds} />}
      {scorecardClient && <ScorecardModal club={scorecardClient} weekStart={weekStartEdits[scorecardClient.id] ?? scorecardClient.scorecardWeekStart}
        onClose={() => setScorecardClient(null)}
        onNoteSaved={(id, _wk, has, latest) => { if (latest) setNoteEdits(s => ({ ...s, [id]: has })); }}
        onWeekStartChanged={(id, ws) => setWeekStartEdits(s => ({ ...s, [id]: ws }))} />}
      {forecastClient && <ForecastPanel club={forecastClient} onClose={() => setForecastClient(null)} />}
      {emailClient?.email && <ClientEmailModal client={emailClient} initial={emailEdits[emailClient.id] ?? emailClient.email} onClose={closeEmail} onSaved={v => setEmailEdits(s => ({ ...s, [emailClient.id]: v }))} />}
      {insightsClient && <InsightsModal client={insightsClient} range={range} onClose={closeInsights} onOpenDashboard={() => { void openClientDashboard(insightsClient.id); }} />}
      <style>{`@keyframes coachload { 0% { transform: translateX(-100%); } 100% { transform: translateX(300%); } }
        .coach-scroll { scrollbar-color: rgb(71 85 105) rgb(15 23 42); }
        .coach-scroll::-webkit-scrollbar { height: 12px; width: 12px; }
        .coach-scroll::-webkit-scrollbar-track { background: rgb(15 23 42); border-radius: 8px; }
        .coach-scroll::-webkit-scrollbar-thumb { background: rgb(71 85 105); border-radius: 8px; border: 2px solid rgb(15 23 42); }
        .coach-scroll::-webkit-scrollbar-thumb:hover { background: rgb(100 116 139); }
        .coach-scroll::-webkit-scrollbar-corner { background: transparent; }`}</style>
    </div>
  );
}

// Dot before the client's name: combined Meta + Google cost per lead for the
// picked dates, in the same bands as the CPL columns. Grey = no leads / not loaded.
function CplDot({ c, m }: { c: BoardClient; m: Metrics | undefined }) {
  const loaded = m && (m.spend !== undefined || m.g_spend !== undefined);
  const spend = (c.hasMeta ? Number(m?.spend) || 0 : 0) + (c.hasGoogle ? Number(m?.g_spend) || 0 : 0);
  const leads = (c.hasMeta ? Number(m?.leads) || 0 : 0) + (c.hasGoogle ? Math.round((Number(m?.g_leads) || 0) * 100) / 100 : 0);
  const cpl = loaded ? costPerLead(spend, leads) : null;
  const { yellowFrom, redFrom } = cplLimits(c.name);
  const band = cpl === null ? null : cplBand(c.name, cpl);
  const color = band === 'green' ? 'bg-emerald-400' : band === 'yellow' ? 'bg-amber-400' : band === 'red' ? 'bg-rose-500' : 'bg-slate-600';
  const label = !loaded ? 'Cost per lead loading'
    : cpl === null ? 'No leads in these dates'
    : `Cost per lead (Meta + Google) ${money(cpl)}: ${band}. Green under ${money(yellowFrom)}, yellow ${money(yellowFrom)}–${money(redFrom - 0.01)}, red ${money(redFrom)} and up`;
  return <span role="img" aria-label={label} title={label} className={`shrink-0 w-2.5 h-2.5 rounded-full ${color}`} />;
}

function Kpi({ label, value, sub, accent, dim }: { label: string; value: string | null; sub?: string; accent?: boolean; dim?: boolean }) {
  return (
    <div className={`rounded-xl border px-3 py-2.5 ${accent ? 'border-blue-500/30 bg-blue-500/5' : 'border-slate-800 bg-slate-900/50'} ${dim ? 'opacity-60' : ''}`}>
      <p className="text-[10px] uppercase tracking-wider text-slate-500">{label}</p>
      {value === null
        ? <span className="mt-1.5 inline-block h-5 w-20 rounded bg-slate-800 animate-pulse" />
        : <p className="text-lg font-semibold text-white tabular-nums leading-tight mt-0.5">{value}</p>}
      {sub && <p className="text-[11px] text-slate-500">{sub}</p>}
    </div>
  );
}

function SortButton({ label, dir, onClick, align, extra }: { label: string; dir: string; onClick: () => void; align: string; extra?: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} title="Sort"
      className={`inline-flex items-center gap-1 uppercase tracking-wider hover:text-white ${dir ? 'text-white' : ''} ${align === 'right' ? 'flex-row-reverse' : ''}`}>
      <span>{label}{extra}</span>
      <span className={`text-[9px] ${dir ? 'text-blue-300' : 'text-slate-600'}`}>{dir === 'asc' ? '▲' : dir === 'desc' ? '▼' : '↕'}</span>
    </button>
  );
}

// Launch date + how long ago (in US Eastern days, like the date picker).
function InvoiceDate({ day }: { day: string }) {
  if (!day) return <span className="text-slate-600">—</span>;
  const days = daysBetween(boardToday(), day);
  const when = days === 0 ? 'today' : days > 0 ? `in ${days} day${days === 1 ? '' : 's'}` : `${-days} day${days === -1 ? '' : 's'} ago — the sheet may not be updated yet`;
  return (
    <span className={`tabular-nums ${days < 0 ? 'text-amber-300' : 'text-slate-200'}`} title={`Next invoice ${when}`}>
      {formatRangeLabel(day, day)}
    </span>
  );
}

function LaunchDate({ day }: { day: string }) {
  if (!day) return <span className="text-slate-600">—</span>;
  const days = daysBetween(day, boardToday());
  const ago = days < 0 ? `launches in ${-days} day${days === -1 ? '' : 's'}`
    : days < 60 ? `launched ${days} day${days === 1 ? '' : 's'} ago`
    : `launched ${Math.floor(days / 30.44)} months ago`;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5" title={ago}>
      <span className="text-slate-200 tabular-nums">{formatRangeLabel(day, day)}</span>
      {days >= 0 && days < 30 && <span className="text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">New</span>}
      {days < 0 && <span className="text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300">Upcoming</span>}
    </span>
  );
}

function Flag({ on }: { on: boolean }) {
  return on ? <span className="text-emerald-300" title="On">✓</span> : <span className="text-slate-700" title="Off">—</span>;
}

function EyeIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.5 12s3.5-7 9.5-7 9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7z" />
      <circle cx="12" cy="12" r="3" strokeWidth={2} />
    </svg>
  );
}

function Select({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <label className="h-9 flex items-center gap-2 text-xs text-slate-400 border border-slate-700 hover:border-slate-500 rounded-lg px-2.5">
      {label}
      <select value={value} onChange={e => onChange(e.target.value)} className="bg-transparent text-sm text-white focus:outline-none cursor-pointer">
        {options.map(o => <option key={o.value} value={o.value} className="bg-slate-900">{o.label}</option>)}
      </select>
    </label>
  );
}

// One pill per platform. Spending in the selected dates = solid colour with a
// green dot; set up but no spend = outline only; not set up = faint, crossed out.
function ChannelBadges({ c, m, staleMeta, staleGoogle, info }: {
  c: BoardClient; m?: Metrics; staleMeta: boolean; staleGoogle: boolean; info?: { meta: string | null; google: string | null };
}) {
  const pill = (setUp: boolean, spend: number | null | undefined, label: 'Meta' | 'Google', stale: boolean, through: string | null | undefined, src: string) => {
    const loading = setUp && spend === undefined;
    const active = setUp && typeof spend === 'number' && spend > 0;
    const money = typeof spend === 'number' ? '$' + spend.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '';
    const title = !setUp ? `No ${label} ads set up`
      : loading ? `${label} ads${src}`
      : active ? `${label} is active — ${money} spent in these dates${src}${through ? ` (data through ${through})` : ''}`
      : `${label} is set up but spent nothing in these dates${src}`;
    const cls = !setUp ? 'border-dashed border-slate-700/60 text-slate-600 line-through decoration-slate-600'
      : active ? (label === 'Meta' ? 'bg-blue-600 border-blue-500 text-white' : 'bg-emerald-600 border-emerald-500 text-white')
      : 'border-slate-600 text-slate-400';
    return (
      <span title={title} className={`relative inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${cls} ${loading ? 'animate-pulse' : ''}`}>
        {active && <span className="h-1.5 w-1.5 rounded-full bg-lime-300" />}
        {label}
        {setUp && stale && <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-amber-400" title="Data may be behind" />}
      </span>
    );
  };
  return (
    <span className="inline-flex flex-wrap gap-1">
      {pill(c.hasMeta, m?.spend, 'Meta', staleMeta, info?.meta, '')}
      {pill(c.hasGoogle, m?.g_spend, 'Google', staleGoogle, c.googleSource === 'api' ? info?.google : null, c.googleSource === 'sheet' ? ' (from the Google sheet tab)' : '')}
    </span>
  );
}

function ColumnPicker({ columns, setColumns, onResetWidths, isAdmin, hide, onClose }: { columns: string[]; setColumns: (c: string[]) => void; onResetWidths: () => void; isAdmin: boolean; hide: string[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.parentElement?.contains(e.target as Node)) onClose(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey); };
  }, [onClose]);
  // A newly shown column goes to the end so a dragged order is kept.
  const toggle = (key: string) => setColumns(columns.includes(key) ? columns.filter(k => k !== key) : [...columns, key]);
  const section = (title: string, kind: 'config' | 'metric') => (
    <div>
      <p className="text-[10px] uppercase tracking-wider text-slate-500 mb-1.5">{title}</p>
      {BOARD_COLUMNS.filter(c => c.kind === kind && (isAdmin || c.key !== 'coach') && !hide.includes(c.key)).map(c => (
        <label key={c.key} className="flex items-start gap-2 py-1 px-1 -mx-1 rounded text-sm text-slate-200 cursor-pointer hover:bg-slate-800/60" title={c.help}>
          <input type="checkbox" checked={columns.includes(c.key)} onChange={() => toggle(c.key)} className="mt-0.5 accent-blue-500" />
          <span>{c.label}{c.cost === 'slow' && !c.auto && <span className="ml-1 text-[10px] text-amber-300" title="Not loaded for every row — click the eye on a row to see it">per row</span>}</span>
        </label>
      ))}
    </div>
  );
  return (
    <div ref={ref} className="fixed inset-x-4 top-16 z-50 mt-2 max-h-[calc(100dvh-6rem)] overflow-y-auto sm:absolute sm:inset-x-auto sm:right-0 sm:top-auto sm:max-h-none sm:w-[440px] sm:max-w-[90vw] sm:overflow-visible bg-slate-900 border border-slate-700 rounded-xl shadow-2xl p-4">
      <div className="grid grid-cols-2 gap-4">
        {section('Details', 'config')}
        {section('Numbers', 'metric')}
      </div>
      <div className="flex justify-between mt-3 pt-3 border-t border-slate-800">
        <div className="flex gap-3">
          <button type="button" onClick={() => setColumns(defaultColumns(isAdmin))} className="text-xs text-slate-400 hover:text-white" title="Default columns in the default order">Reset columns</button>
          <button type="button" onClick={onResetWidths} className="text-xs text-slate-400 hover:text-white">Reset widths</button>
        </div>
        <button type="button" onClick={onClose} className="text-xs text-blue-300 hover:text-blue-200">Done</button>
      </div>
      <p className="text-[11px] text-slate-500 mt-2">Only the numbers you show are loaded. Drag a column header to move it; drag its right edge to resize (double-click the edge to reset). Saved to your login.</p>
    </div>
  );
}

function RowActions({ client, onAds, onInsights }: { client: BoardClient; onAds: () => void; onInsights: () => void }) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'none' | 'error'>('idle');
  const [opening, setOpening] = useState(false);

  async function copy() {
    try {
      const r = await fetch(`/api/coach/clients/${client.id}/auto-login`);
      const j = await r.json();
      if (!r.ok) { setCopyState('error'); return; }
      if (!j.url) { setCopyState('none'); return; }
      await navigator.clipboard.writeText(j.url);
      setCopyState('copied');
    } catch { setCopyState('error'); }
    setTimeout(() => setCopyState('idle'), 2500);
  }

  async function open() {
    setOpening(true);
    if (!(await openClientDashboard(client.id))) setOpening(false);
  }

  return (
    <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
      {client.hasMeta && (
        <button type="button" onClick={onInsights} title="Written analysis of this client's Meta results for the selected dates"
          className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-md border border-slate-700 text-slate-300 hover:text-white hover:border-slate-500">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" d="M4 19h16M7 16V9m5 7V5m5 11v-4" /></svg>
          Insights
        </button>
      )}
      {(client.hasMeta || client.hasGoogle) && (
        <button type="button" onClick={onAds} title="See this client's running Meta ads and Google ads"
          className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-md border border-slate-700 text-slate-300 hover:text-white hover:border-slate-500">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" strokeWidth={2} /><path strokeWidth={2} strokeLinecap="round" d="M7 9h10M7 13h6" /></svg>
          Ads
        </button>
      )}
      <button type="button" onClick={copy} title="Copy the client's auto-login link"
        className={`inline-flex items-center gap-1 text-xs px-2 py-1 rounded-md border ${copyState === 'copied' ? 'border-emerald-500/40 text-emerald-300' : copyState === 'none' || copyState === 'error' ? 'border-amber-500/40 text-amber-300' : 'border-slate-700 text-slate-300 hover:text-white hover:border-slate-500'}`}>
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" strokeWidth={2} /><path strokeWidth={2} d="M5 15V5a2 2 0 012-2h10" /></svg>
        {copyState === 'copied' ? 'Copied' : copyState === 'none' ? 'No link yet' : copyState === 'error' ? 'Failed' : 'Link'}
      </button>
      <button type="button" onClick={open} disabled={opening} title="Open this client's dashboard as the client"
        className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-md bg-blue-600 hover:bg-blue-500 text-white disabled:opacity-50">
        {opening ? 'Opening…' : 'Dashboard'}
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" d="M14 5h5v5M19 5l-8 8M10 5H6a1 1 0 00-1 1v12a1 1 0 001 1h12a1 1 0 001-1v-4" /></svg>
      </button>
    </div>
  );
}
