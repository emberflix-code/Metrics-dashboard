// GoHighLevel bookings + leads helper.
//
// fetchGhlBookings returns one row per (contact, attribution snapshot) for
// every contact tagged "booked appointment" whose dateUpdated-dateAdded ≤ 30
// days — or, when the client has a Leads Tag configured, exactly one row per
// contact carrying BOTH tags (see the leadsTag comment on fetchGhlBookings).
// fetchGhlLeads (below) returns one or two rows per contact for EVERY
// contact in the location — used by the Agency Overview so Leads and
// Bookings are genuinely distinct numbers instead of both reading the
// tagged-contact set. The raw fetch is unfiltered; callers apply
// isQualifyingLead() (tag-or-attribution) to decide which rows actually
// count as leads.
//
// Leads counting needs real event timestamps to catch re-engagement — an old
// contact resubmitting a form this week should count as a lead THIS week,
// not be invisible because their GHL `dateAdded` is months old. dateUpdated
// is NOT a reliable proxy for "they touched the campaign again": it's bumped
// by ANY contact change (a tag, an opportunity, an automated text reply), so
// using it directly produces false positives — confirmed against real
// production contacts whose dateUpdated moved for unrelated reasons weeks
// after their actual last ad visit. fetchGhlFormSubmissions() (below) hits
// GHL's /forms/submissions endpoint instead — real, dated form-submission
// events, ground truth for exactly this. See fetchGhlLeads' own comment for
// how the two are combined.
//
// Caller (route → dashboard) is responsible for clipping rows to its
// requested date range. We do not pre-filter so the cache is keyed on token
// alone, not on date range — bookings rarely shift backfill, the 5-min TTL
// is enough.
//
// `dateAdded`/`dateUpdated` are exposed as raw ISO 8601 UTC timestamps, NOT
// pre-bucketed into a day here — bucketing by a naive UTC slice is wrong (a
// contact created late evening local time can land on the next UTC day and
// silently fall outside a range GHL's own UI still shows it under), but the
// "correct" timezone to bucket by is the CLIENT'S META AD ACCOUNT timezone
// (to match how the rest of the app aligns "today/yesterday" with Meta BM),
// not GHL's own per-location timezone — those can differ. This module has no
// Meta dependency, so callers resolve the account timezone themselves (see
// getAccountTimezone in lib/meta.ts) and call dayInTimezone() below.
//
// Confirmed working against Empowered's PIT during the planning session.
// See memory: ghl-pit-api.

import { createHash } from 'crypto';

export interface GhlBookingRow {
  campaignId: string;
  date: string;          // ISO 8601 UTC — dateAdded for 'first' rows, dateUpdated for 'last' rows
  contactId: string;
  attribution: 'first' | 'last';
  // True when the contact also carries the "cancelled appointment" tag.
  // Counted toward total bookings but NOT toward kept bookings — used for
  // the Book Rate (kept / booked) ratio.
  cancelled: boolean;
  // Contact details for the dashboard's clickable Bookings card. Served only
  // to a session already scoped to this client's own GHL location.
  name: string;
  email: string;
  phone: string;
  tags: string[];
}

export interface GhlFetchResult {
  rows: GhlBookingRow[];
  bookedContactsScanned: number;
  outsideWindow: number;
  cancelledContacts: number;
}

export class GhlError extends Error {
  code: 'NO_TOKEN' | 'INVALID_TOKEN' | 'INSUFFICIENT_SCOPE' | 'RATE_LIMIT' | 'UPSTREAM_5XX';
  status: number;
  constructor(code: GhlError['code'], message: string, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

// 5-minute cache keyed by token-hash only. Bookings don't change minute-to-minute.
const TTL_MS = 5 * 60 * 1000;
/** Is a cached read still usable, optionally with a shorter age limit than TTL_MS? */
const fresh = (expires: number, maxAgeMs = TTL_MS) => expires - TTL_MS + Math.min(maxAgeMs, TTL_MS) > Date.now();
const _cache = new Map<string, { expires: number; result: GhlFetchResult }>();

// GHL contact shape (only the fields we read). All optional because the API
// occasionally returns partial responses.
interface GhlContact {
  id?: string;
  dateAdded?: string;       // ISO 8601
  dateUpdated?: string;     // ISO 8601
  tags?: string[];
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  attributionSource?: GhlAttribution;
  lastAttributionSource?: GhlAttribution;
}

interface GhlAttribution {
  campaign?: string; campaignId?: string; fbc?: string;
  gclid?: string; gbraid?: string; wbraid?: string; fbclid?: string; adId?: string;
  utmSource?: string; sessionSource?: string;
  url?: string;
}

// Google auto-tagging appends gad_campaignid=<Google campaign id> to the ad's
// landing URL; GHL keeps that URL on the contact's attribution and in the form
// submission's url_params (Beyond Measure Dec 2026: all 8 Google leads carry
// 24494788951). It's how a GHL Google lead lands on its campaign row.
export function googleCampaignIdFromUrl(url: string | undefined): string {
  const m = /[?&]gad_campaignid=(\d+)/.exec(url || '');
  return m ? m[1] : '';
}
/** Every campaign (id or name) named on the contact's first and last touch; [] when neither names one. */
export function touchCampaigns(first?: { campaign?: string; campaignId?: string } | null, last?: { campaign?: string; campaignId?: string } | null): string[] {
  return Array.from(new Set([first?.campaign, first?.campaignId, last?.campaign, last?.campaignId]
    .map(x => String(x || '').trim()).filter(Boolean)));
}
function contactGoogleCampaignId(c: GhlContact): string {
  return googleCampaignIdFromUrl(c.attributionSource?.url) || googleCampaignIdFromUrl(c.lastAttributionSource?.url);
}

// A touch came from Google Ads when it carries a Google click id (gclid, or
// gbraid/wbraid on iOS) or a utm_source naming Google. GHL's "Paid Search"
// session source alone is not enough: Bing is Paid Search too. Beyond Measure
// 2026-12: all 8 Google leads Nov 29–Dec 21 carry a gclid, sessionSource
// "Paid Search", no utm_source.
export function isGoogleAttribution(a: GhlAttribution | null | undefined): boolean {
  if (!a) return false;
  if (a.gclid || a.gbraid || a.wbraid) return true;
  return /\bgoogle\b|adwords/i.test(a.utmSource || '');
}

/** This visit came through an ad or a Facebook/Instagram link: a click id, an ad id, or GHL's "Paid …" source. */
export function isAdClick(a: Partial<GhlAttribution> | null | undefined): boolean {
  if (!a) return false;
  return !!(a.fbclid || a.fbc || a.adId) || isGoogleAttribution(a) || /^paid /i.test(a.sessionSource || '') || /[?&]fbclid=/.test(a.url || '');
}

/**
 * A GHL automation created this contact (first touch "CRM Workflows"): a custom ad
 * page that posts to a GHL webhook instead of using GHL's Ad Form, so no ad click or
 * campaign reaches the contact. Counts only for clubs with "+automation" in the Leads Tag.
 */
export function isAutomationMade(first: Partial<GhlAttribution> | null | undefined): boolean {
  return (first?.sessionSource || '').trim().toLowerCase() === 'crm workflows';
}

interface SearchResponse {
  contacts?: GhlContact[];
  total?: number;
  traceId?: string;
  // GHL paginates by returning a cursor inside each contact: contact.searchAfter.
  // The body for the next page should include `searchAfter: <last contact's cursor>`.
}

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_PAGES = 50;     // 50 × 100 = 5000 booked contacts — safety cap
const PAGE_LIMIT = 100;
export const BOOKING_TAG = 'booked appointment';
const CANCELLED_TAG = 'cancelled appointment';

// Try to extract location_id from a 3-segment JWT-style PIT. Modern `pit-<uuid>`
// PITs don't carry it, in which case the caller must supply locationId
// explicitly — GHL's /contacts/search returns 422 without it.
function tryExtractLocationId(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf-8'));
    return typeof payload.location_id === 'string' ? payload.location_id : null;
  } catch {
    return null;
  }
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 32);
}

// ── GHL location timezone ────────────────────────────────────────────────────
// Leadership decision 2026-12-08: GHL leads and bookings are dated in the
// LOCATION's own timezone (GHL sub-account setting), so a club's numbers match
// what it sees in GHL — not the Meta ad account's timezone (Eastern for most
// accounts), which spend/CPL still use. Lookup = GET /locations/{id}
// (location.timezone); every connected PIT could read it on 2026-12-08.
// Cached per location: 12 h on success, 10 min on failure. Callers fall back
// to the ad account timezone when this returns null.
const _locationTzCache = new Map<string, { expires: number; tz: string | null }>();
const LOCATION_TZ_TTL_MS = 12 * 60 * 60 * 1000;
const LOCATION_TZ_FAIL_TTL_MS = 10 * 60 * 1000;

function isValidTimezone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

export async function getGhlLocationTimezone(token: string, locationId: string): Promise<string | null> {
  const loc = (locationId || '').trim() || tryExtractLocationId(token) || '';
  if (!token || !loc) return null;
  const hit = _locationTzCache.get(loc);
  if (hit && hit.expires > Date.now()) return hit.tz;
  let tz: string | null = null;
  try {
    const res = await fetch(`https://services.leadconnectorhq.com/locations/${encodeURIComponent(loc)}`, {
      headers: { Authorization: `Bearer ${token.trim()}`, Version: '2021-07-28', Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      const json = await res.json().catch(() => null) as { location?: { timezone?: unknown } } | null;
      const raw = typeof json?.location?.timezone === 'string' ? json.location.timezone.trim() : '';
      if (raw && isValidTimezone(raw)) tz = raw;
    }
  } catch { /* network/timeout: fall back below */ }
  _locationTzCache.set(loc, { expires: Date.now() + (tz ? LOCATION_TZ_TTL_MS : LOCATION_TZ_FAIL_TTL_MS), tz });
  return tz;
}

/** Timezone GHL counts are dated in: the location's own, else `fallback()` (the ad account's), else UTC. */
export async function resolveGhlTimezone(token: string, locationId: string, fallback: () => Promise<string | null | undefined>): Promise<string> {
  const tz = await getGhlLocationTimezone(token, locationId);
  if (tz) return tz;
  try { return (await fallback()) || 'UTC'; } catch { return 'UTC'; }
}

// Converts an ISO 8601 UTC timestamp to a YYYY-MM-DD day string in the given
// IANA timezone, e.g. dayInTimezone('2026-07-28T03:20:52.840Z',
// 'America/New_York') -> '2026-07-27' (11:20 PM the prior day local time).
// Falls back to a naive UTC slice if the timezone is invalid. Exported so
// callers (the Overview page, the ghl-leads route) can bucket
// dateAdded/dateUpdated by the client's own Meta ad account timezone.
export function dayInTimezone(isoTimestamp: string, timezone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(isoTimestamp));
    const year = parts.find(p => p.type === 'year')?.value;
    const month = parts.find(p => p.type === 'month')?.value;
    const day = parts.find(p => p.type === 'day')?.value;
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch {
    // Invalid timezone string — fall through.
  }
  return isoTimestamp.slice(0, 10);
}

// leadsTag = the client's admin-configured Leads Tag (clients.ghl_leads_tag).
// When set, a booking is a DISTINCT CONTACT carrying both that exact tag
// (case-insensitive, same rule as isQualifyingLead) and the booking tag,
// dated by dateAdded — one row per contact, campaign attribution optional,
// and no 30-day window. This matches filtering GHL's own contact list by
// those two tags. The attribution-based rules below undercounted it three
// ways, confirmed live 2026-09-18 on Alloy Buckhead (Aug 2026: 17 shown vs
// 20 real): contacts with no campaign on the record produced no row at all,
// and the 30-day dateUpdated-dateAdded window silently removed contacts from
// PAST months whenever their record was touched later (a booked lead tagged
// "active membership" on day 31 vanished from the month they booked in) —
// 56 of that location's 186 booked contacts, all time. With no Leads Tag
// configured there is nothing else to tell an ad lead from a walk-in, so the
// original attribution-based behaviour is kept unchanged for those clients.
//
// The Leads Tag field accepts several tags separated by `|` — see
// parseLeadsTags below for why.
export async function fetchGhlBookings(opts: { token: string; locationId?: string; leadsTag?: string; paidFlags?: Map<string, boolean> | null }): Promise<GhlFetchResult> {
  const { token, paidFlags } = opts; // paidFlags: lib/paidBooking.ts, by contact; one it doesn't know falls back to the Leads Tag
  const leadsTags = parseLeadsTags(opts.leadsTag || '');
  const leadsTag = leadsTags.join('|');
  const excludedTags = parseExcludedLeadsTags(opts.leadsTag || '');
  const excludedContacts = parseExcludedContactIds(opts.leadsTag || '');
  if (!token) throw new GhlError('NO_TOKEN', 'GHL token is not configured for this client.', 400);

  // Resolve locationId: caller-provided wins, fall back to JWT payload.
  const locationId = opts.locationId?.trim() || tryExtractLocationId(token);
  if (!locationId) {
    throw new GhlError('NO_TOKEN', 'GHL location ID is required. Paste it in the admin form next to the PIT.', 400);
  }

  const cacheKey = `${hashToken(token)}|${locationId}|${leadsTag}|!${excludedTags.join('|')}|!c:${Array.from(excludedContacts).join('|')}|p:${paidFlags ? Array.from(paidFlags.values()).filter(Boolean).length : ''}`;
  const hit = _cache.get(cacheKey);
  if (hit && hit.expires > Date.now()) return hit.result;

  const rows: GhlBookingRow[] = [];
  let bookedContactsScanned = 0;
  let outsideWindow = 0;
  let cancelledContacts = 0;
  let searchAfter: unknown[] | undefined;
  let page = 0;

  while (page < MAX_PAGES) {
    page++;
    const body: Record<string, unknown> = {
      locationId,
      pageLimit: PAGE_LIMIT,
      filters: [{ field: 'tags', operator: 'contains', value: BOOKING_TAG }],
    };
    if (searchAfter) body.searchAfter = searchAfter;

    const res = await fetch('https://services.leadconnectorhq.com/contacts/search', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Version: '2021-07-28',
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (res.status === 401) {
      let detail = '';
      try { detail = (await res.json())?.message || ''; } catch { /* ignore */ }
      if (/scope/i.test(detail)) {
        throw new GhlError('INSUFFICIENT_SCOPE', 'GHL token is missing required scope. Regenerate the Private Integration token in GHL Settings → Private Integrations with at least the contacts.readonly scope.', 403);
      }
      throw new GhlError('INVALID_TOKEN', 'GHL token is invalid or expired.', 401);
    }
    if (res.status === 422) {
      let detail = '';
      try { detail = (await res.json())?.message || ''; } catch { /* ignore */ }
      throw new GhlError('UPSTREAM_5XX', `GHL rejected the request: ${detail || '422'}`, 502);
    }
    if (res.status === 429) throw new GhlError('RATE_LIMIT', 'GHL API rate limit reached. Please wait a minute and reload.', 429);
    if (res.status >= 500) throw new GhlError('UPSTREAM_5XX', `GHL API returned ${res.status}.`);

    let json: SearchResponse;
    try { json = await res.json(); } catch { throw new GhlError('UPSTREAM_5XX', 'GHL returned a malformed response.'); }

    const contacts = json.contacts || [];
    if (contacts.length === 0) break;

    for (const c of contacts) {
      if (!c.id || !c.dateAdded || !c.dateUpdated) continue;
      bookedContactsScanned++;

      const tAdded = Date.parse(c.dateAdded);
      const tUpdated = Date.parse(c.dateUpdated);
      if (!Number.isFinite(tAdded) || !Number.isFinite(tUpdated)) continue;

      const details = {
        name: [c.firstName, c.lastName].filter(Boolean).join(' ').trim(),
        email: c.email?.trim() || '',
        phone: c.phone?.trim() || '',
        tags: Array.isArray(c.tags) ? c.tags : [],
      };
      // "!tag" entries in the Leads Tag: never a booking from this source.
      if (excludedTags.length && details.tags.some(t => excludedTags.includes(t.toLowerCase()))) continue;
      // "!contact:<id>" entries: that contact is excluded in our app only
      if (excludedContacts.has(c.id)) continue;

      if (leadsTag) {
        const tags = details.tags;
        if (!(paidFlags?.get(c.id) ?? tags.some(t => leadsTags.includes(t.toLowerCase())))) continue;
        const isCancelled = tags.includes(CANCELLED_TAG);
        if (isCancelled) cancelledContacts++;
        rows.push({
          // '' when the contact has no ad campaign on record: still a real
          // booking for the KPI card, just not attributable to a table row.
          campaignId: c.attributionSource?.campaign?.trim() || c.lastAttributionSource?.campaign?.trim() || '',
          date: c.dateAdded,
          contactId: c.id,
          attribution: 'first',
          cancelled: isCancelled,
          ...details,
        });
        continue;
      }

      if (tUpdated - tAdded > THIRTY_DAYS_MS) { outsideWindow++; continue; }

      // A contact is "cancelled" when they carry both the booked AND cancelled
      // tags. They still count toward total bookings (the booking happened);
      // the dashboard uses the cancelled flag to compute Book Rate = kept/total.
      const cancelled = Array.isArray(c.tags) && c.tags.includes(CANCELLED_TAG);
      if (cancelled) cancelledContacts++;

      const firstCampaign = c.attributionSource?.campaign?.trim();
      const lastCampaign = c.lastAttributionSource?.campaign?.trim();

      if (firstCampaign) {
        rows.push({
          campaignId: firstCampaign,
          date: c.dateAdded,
          contactId: c.id,
          attribution: 'first',
          cancelled,
          ...details,
        });
      }
      if (lastCampaign && lastCampaign !== firstCampaign) {
        rows.push({
          campaignId: lastCampaign,
          date: c.dateUpdated,
          contactId: c.id,
          attribution: 'last',
          cancelled,
          ...details,
        });
      }
    }

    // Pull the searchAfter cursor from the last contact.
    const lastContact = contacts[contacts.length - 1] as GhlContact & { searchAfter?: unknown[] };
    if (!lastContact?.searchAfter || lastContact.searchAfter.length === 0) break;
    searchAfter = lastContact.searchAfter;
    if (contacts.length < PAGE_LIMIT) break;
  }

  const result: GhlFetchResult = { rows, bookedContactsScanned, outsideWindow, cancelledContacts };
  _cache.set(cacheKey, { expires: Date.now() + TTL_MS, result });
  return result;
}

// Raw GHL leads for collectGhlLeads. Separate cache map from bookings so the
// two don't evict each other; same 5-min TTL.
//
// With a Leads Tag, only contacts carrying one of its tags are searched (GHL
// tags filter) — the only contacts isQualifyingLead can ever accept, and it
// lifts the MAX_PAGES cap: search returns newest first, so big locations
// (BeMore 11k contacts, Kelowna Downtown / Chilliwack / Stretch Zone ~8k,
// 13 locations over 5000 on 2026-12-09) silently lost their OLDEST contacts,
// and a returning lead re-submitting the ad form never counted. Tagged
// search: BeMore 8 pages / 5 s vs 114 pages / 62 s. Without a tag, every
// contact is scanned (capped) and hasAttribution decides.
//
// One row per contact, dated by dateAdded — this alone is the base signal
// (every client counts on it, including ones with zero GHL form
// submissions ever, e.g. contacts entered manually or via a non-form
// channel). Re-engagement (an old contact resubmitting a form this week)
// is NOT captured here — see fetchGhlFormSubmissions() below, which callers
// combine with this to catch that case using real dated events instead of
// guessing from attribution snapshots.
export interface GhlLeadRow {
  campaignId: string;
  date: string;  // ISO 8601 UTC — dateAdded
  contactId: string;
  name: string;
  email: string;
  phone: string;
  tags: string[];
  hasAttribution: boolean;
  // first + last attribution campaigns (ids or names); only filled by
  // fetchUntaggedAdFormContacts, where it decides whether the lead is ours
  attributionCampaigns?: string[];
  // first OR last touch came from Google Ads (isGoogleAttribution) — the
  // Google dashboard's Leads card counts only these when google_leads_source = 'ghl'
  fromGoogle?: boolean;
  // false = tagged, but neither touch came through an ad (rule 6)
  adClick?: boolean;
  automationMade?: boolean; // isAutomationMade: rule 7
  // Google campaign id from the attribution landing URL (googleCampaignIdFromUrl), '' if none
  googleCampaignId?: string;
  // contact no longer exists in GHL (the club deleted it) — from the nightly
  // cache (lib/ghlOurCampaigns.ts loadDeletedLeadContacts) or a "not found"
  // lookup in fetchUntaggedAdFormContacts. Still counts (user decision 2026-12-22).
  deleted?: boolean;
}

export interface GhlLeadsFetchResult {
  rows: GhlLeadRow[];
  contactsScanned: number;
}

const _leadsCache = new Map<string, { expires: number; result: GhlLeadsFetchResult }>();

export async function fetchGhlLeads(opts: { token: string; locationId?: string; leadsTag?: string; maxAgeMs?: number }): Promise<GhlLeadsFetchResult> {
  const { token } = opts;
  if (!token) throw new GhlError('NO_TOKEN', 'GHL token is not configured for this client.', 400);

  const locationId = opts.locationId?.trim() || tryExtractLocationId(token);
  if (!locationId) {
    throw new GhlError('NO_TOKEN', 'GHL location ID is required. Paste it in the admin form next to the PIT.', 400);
  }

  const tagFilter = parseLeadsTags(opts.leadsTag || '');
  const cacheKey = `${hashToken(token)}|${locationId}|${tagFilter.join('|')}`;
  const hit = _leadsCache.get(cacheKey);
  if (hit && fresh(hit.expires, opts.maxAgeMs)) return hit.result;

  const rows: GhlLeadRow[] = [];
  let contactsScanned = 0;
  let searchAfter: unknown[] | undefined;
  let page = 0;
  const maxPages = tagFilter.length ? MAX_PAGES * 4 : MAX_PAGES;

  while (page < maxPages) {
    page++;
    const body: Record<string, unknown> = {
      locationId,
      pageLimit: PAGE_LIMIT,
    };
    // "contains" with several values matches a contact carrying ANY of them.
    if (tagFilter.length) body.filters = [{ field: 'tags', operator: 'contains', value: tagFilter }];
    if (searchAfter) body.searchAfter = searchAfter;

    const res = await fetch('https://services.leadconnectorhq.com/contacts/search', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Version: '2021-07-28',
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (res.status === 401) {
      let detail = '';
      try { detail = (await res.json())?.message || ''; } catch { /* ignore */ }
      if (/scope/i.test(detail)) {
        throw new GhlError('INSUFFICIENT_SCOPE', 'GHL token is missing required scope. Regenerate the Private Integration token in GHL Settings → Private Integrations with at least the contacts.readonly scope.', 403);
      }
      throw new GhlError('INVALID_TOKEN', 'GHL token is invalid or expired.', 401);
    }
    if (res.status === 422) {
      let detail = '';
      try { detail = (await res.json())?.message || ''; } catch { /* ignore */ }
      throw new GhlError('UPSTREAM_5XX', `GHL rejected the request: ${detail || '422'}`, 502);
    }
    if (res.status === 429) throw new GhlError('RATE_LIMIT', 'GHL API rate limit reached. Please wait a minute and reload.', 429);
    if (res.status >= 500) throw new GhlError('UPSTREAM_5XX', `GHL API returned ${res.status}.`);

    let json: SearchResponse;
    try { json = await res.json(); } catch { throw new GhlError('UPSTREAM_5XX', 'GHL returned a malformed response.'); }

    const contacts = json.contacts || [];
    if (contacts.length === 0) break;

    for (const c of contacts) {
      if (!c.id || !c.dateAdded) continue;
      contactsScanned++;

      const tAdded = Date.parse(c.dateAdded);
      if (!Number.isFinite(tAdded)) continue;

      const campaignId = c.attributionSource?.campaign?.trim() || '';
      rows.push({
        campaignId,
        date: c.dateAdded,
        contactId: c.id,
        name: [c.firstName, c.lastName].filter(Boolean).join(' ').trim(),
        email: c.email?.trim() || '',
        phone: c.phone?.trim() || '',
        tags: Array.isArray(c.tags) ? c.tags : [],
        hasAttribution: campaignId.length > 0,
        attributionCampaigns: touchCampaigns(c.attributionSource, c.lastAttributionSource),
        fromGoogle: isGoogleAttribution(c.attributionSource) || isGoogleAttribution(c.lastAttributionSource),
        googleCampaignId: contactGoogleCampaignId(c),
        adClick: isAdClick(c.attributionSource) || isAdClick(c.lastAttributionSource),
        automationMade: isAutomationMade(c.attributionSource),
      });
    }

    const lastContact = contacts[contacts.length - 1] as GhlContact & { searchAfter?: unknown[] };
    if (!lastContact?.searchAfter || lastContact.searchAfter.length === 0) break;
    searchAfter = lastContact.searchAfter;
    if (contacts.length < PAGE_LIMIT) break;
  }

  const result: GhlLeadsFetchResult = { rows, contactsScanned };
  _leadsCache.set(cacheKey, { expires: Date.now() + TTL_MS, result });
  return result;
}

// Contacts who submitted a form NAMED as our ad form ("Ad Form…", "Ad Survey
// Form") in [since, until] (±1 day for timezone edges) but are not in the
// tag-filtered contact list — GHL never tagged them (e.g. a returning contact
// whose workflow didn't re-tag them; Alloy Fayetteville Nov 2026 = 3). Read one
// by one (GET /contacts/{id}) for their first + last attribution campaign, which
// collectGhlLeads checks against the client's own Meta campaigns. Best effort:
// a contact that can't be read is skipped (it then doesn't count, as before).
const _untaggedContactCache = new Map<string, { expires: number; row: GhlLeadRow | null }>();
const UNTAGGED_LOOKUP_MAX = 60;

export async function fetchUntaggedAdFormContacts(opts: {
  token: string;
  leads: GhlLeadRow[];
  submissions: GhlFormSubmissionRow[];
  leadsTag: string;
  since: string;
  until: string;
}): Promise<GhlLeadRow[]> {
  const { token, leads, submissions, leadsTag, since, until } = opts;
  if (!token || parseLeadsTags(leadsTag).length === 0) return [];
  const known = new Set(leads.map(r => r.contactId));
  const lo = Date.parse(`${since}T00:00:00Z`) - 86_400_000, hi = Date.parse(`${until}T23:59:59Z`) + 86_400_000;
  const ids = Array.from(new Set(submissions
    .filter(s => s.isAdForm && s.formName && s.contactId && !known.has(s.contactId))
    .filter(s => { const t = Date.parse(s.date); return t >= lo && t <= hi; })
    .map(s => s.contactId))).slice(0, UNTAGGED_LOOKUP_MAX);
  const tokenKey = hashToken(token);
  const out: GhlLeadRow[] = [];
  let next = 0;
  const worker = async () => {
    while (next < ids.length) {
      const id = ids[next++];
      const key = `${tokenKey}|${id}`;
      const hit = _untaggedContactCache.get(key);
      if (hit && hit.expires > Date.now()) { if (hit.row) out.push(hit.row); continue; }
      let row: GhlLeadRow | null = null;
      try {
        const res = await fetch(`https://services.leadconnectorhq.com/contacts/${encodeURIComponent(id)}`, {
          headers: { Authorization: `Bearer ${token}`, Version: '2021-07-28', Accept: 'application/json' },
        });
        if (res.ok) {
          const c: GhlContact = (await res.json())?.contact || {};
          const camps = touchCampaigns(c.attributionSource, c.lastAttributionSource);
          row = {
            campaignId: camps[0] || '', date: c.dateAdded || '', contactId: id,
            name: [c.firstName, c.lastName].filter(Boolean).join(' ').trim(),
            email: c.email?.trim() || '', phone: c.phone?.trim() || '',
            tags: Array.isArray(c.tags) ? c.tags : [], hasAttribution: camps.length > 0,
            attributionCampaigns: camps,
            fromGoogle: isGoogleAttribution(c.attributionSource) || isGoogleAttribution(c.lastAttributionSource),
            googleCampaignId: contactGoogleCampaignId(c),
          };
        } else if (res.status === 400 || res.status === 404) {
          // GHL: 400 "Contact not found for id" — the club deleted the contact
          // after the submission (Alloy Southlake Dec 19 2026). collectGhlLeads
          // then judges the submission by its own utm_campaign.
          const msg = await res.text().catch(() => '');
          if (/not\s*found/i.test(msg)) {
            row = { campaignId: '', date: '', contactId: id, name: '', email: '', phone: '', tags: [], hasAttribution: false, attributionCampaigns: [], deleted: true };
          }
        }
      } catch { /* skipped */ }
      _untaggedContactCache.set(key, { expires: Date.now() + TTL_MS, row });
      if (row) out.push(row);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, ids.length) }, worker));
  return out;
}

// Real, dated form-submission events — GHL's /forms/submissions endpoint,
// distinct from /contacts/search. This is what actually catches a contact
// re-engaging with a (possibly different) campaign: their GHL contact record
// only ever holds ONE "last touch" snapshot (overwritten on each new visit,
// no history), and dateUpdated moves on any unrelated contact change — see
// fetchGhlLeads' comment. A submission event, in contrast, is permanent and
// precisely dated (createdAt), one row per actual visit, so a contact who
// resubmits shows up here every time, correctly dated each time.
//
// Not every contact has any submissions here — some are entered manually or
// via a channel this endpoint doesn't cover — so callers combine this with
// fetchGhlLeads' dateAdded rather than replacing it: dateAdded is the floor
// every contact has, submissions are additional real touchpoints layered on
// top wherever they exist.
export interface GhlFormSubmissionRow {
  campaignId: string;
  date: string;  // ISO 8601 UTC — the submission's createdAt
  contactId: string;
  formName: string;      // '' when the form isn't in the location's /forms list (e.g. Meta instant forms "fb-…")
  isAdForm: boolean;     // see isAdFormSubmission
  submittedName: string; // the name typed into this submission — a family can submit several people on one contact
  googleCampaignId?: string; // gad_campaignid in the submitted page's url_params, '' if none
}

export interface GhlFormSubmissionsFetchResult {
  rows: GhlFormSubmissionRow[];
  submissionsScanned: number;
}

interface GhlFormSubmission {
  contactId?: string;
  createdAt?: string;
  formId?: string;
  name?: string;
  others?: { first_name?: string; last_name?: string; eventData?: { url_params?: { utm_campaign?: string; gad_campaignid?: string } } };
}

// Our ads' GHL forms are all named "… Ad Form …" in every location (survey of
// all 75 GHL locations 2026-12-08: "Ad Form", "Ad Form v2", "Ad FormV2",
// "Ad Form - Challenge", "GMN Ad Form", …). Not matched: "Website", referral /
// event / raffle forms, and the other agency's "GMM Meta Conversion Ads Form".
// Meta instant-form leads synced by GHL's Facebook integration arrive under a
// form id starting "fb-" that isn't in /forms — those are ad leads too.
// If the forms list couldn't be read, a submission carrying a utm_campaign
// stands in (the ad forms' links carry one; Website/referral forms don't).
const AD_FORM_NAME_RE = /\bad\s*form/i;
export function isAdFormSubmission(formId: string, formName: string, formsKnown: boolean, utmCampaign: string): boolean {
  if (formId.startsWith('fb-')) return true;
  if (formName) return AD_FORM_NAME_RE.test(formName);
  return !formsKnown && !!utmCampaign;
}

async function fetchGhlFormNames(token: string, locationId: string): Promise<Map<string, string> | null> {
  const names = new Map<string, string>();
  for (let skip = 0; skip < 500; skip += 100) {
    const url = new URL('https://services.leadconnectorhq.com/forms/');
    url.searchParams.set('locationId', locationId);
    url.searchParams.set('limit', '100');
    url.searchParams.set('skip', String(skip));
    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${token}`, Version: '2021-07-28', Accept: 'application/json' },
    });
    if (!res.ok) return null;
    let json: { forms?: { id?: string; name?: string }[] };
    try { json = await res.json(); } catch { return null; }
    const forms = json.forms || [];
    for (const f of forms) if (f.id) names.set(f.id, String(f.name || '').trim());
    if (forms.length < 100) break;
  }
  return names;
}

interface FormSubmissionsResponse {
  submissions?: GhlFormSubmission[];
  meta?: { total?: number; currentPage?: number; nextPage?: number | null };
}

const SUBMISSIONS_PAGE_LIMIT = 100;
const MAX_SUBMISSION_PAGES = 50; // 50 × 100 = 5000 submissions — safety cap, matches MAX_PAGES elsewhere

const _submissionsCache = new Map<string, { expires: number; result: GhlFormSubmissionsFetchResult }>();

/** `startAt` (YYYY-MM-DD) reads only submissions since that day; the full history takes a long time at busy clubs. */
export async function fetchGhlFormSubmissions(opts: { token: string; locationId?: string; startAt?: string; maxAgeMs?: number }): Promise<GhlFormSubmissionsFetchResult> {
  const { token } = opts;
  if (!token) throw new GhlError('NO_TOKEN', 'GHL token is not configured for this client.', 400);

  const locationId = opts.locationId?.trim() || tryExtractLocationId(token);
  if (!locationId) {
    throw new GhlError('NO_TOKEN', 'GHL location ID is required. Paste it in the admin form next to the PIT.', 400);
  }

  const cacheKey = `${hashToken(token)}|${locationId}|${opts.startAt || ''}`;
  const hit = _submissionsCache.get(cacheKey);
  if (hit && fresh(hit.expires, opts.maxAgeMs)) return hit.result;

  // One download per location at a time: callers that ask while it runs share it.
  const running = _submissionsInflight.get(cacheKey);
  if (running) return running;
  const p = downloadFormSubmissions(token, locationId, opts.startAt)
    .then(result => { _submissionsCache.set(cacheKey, { expires: Date.now() + TTL_MS, result }); return result; })
    .finally(() => { _submissionsInflight.delete(cacheKey); });
  _submissionsInflight.set(cacheKey, p);
  return p;
}

const _submissionsInflight = new Map<string, Promise<GhlFormSubmissionsFetchResult>>();
// Pages fetched at once after the first. GHL allows 100 requests per 10 s per location.
const SUBMISSION_PAGE_CONCURRENCY = 4;

/** One page of /forms/submissions; throws GhlError on any refusal. */
async function fetchSubmissionsPage(token: string, locationId: string, page: number, startAt: string, endAt: string): Promise<FormSubmissionsResponse> {
  const url = new URL('https://services.leadconnectorhq.com/forms/submissions');
  url.searchParams.set('locationId', locationId);
  url.searchParams.set('page', String(page));
  url.searchParams.set('limit', String(SUBMISSIONS_PAGE_LIMIT));
  url.searchParams.set('startAt', startAt);
  url.searchParams.set('endAt', endAt);

  const res = await fetch(url.toString(), {
    headers: {
      Authorization: `Bearer ${token}`,
      Version: '2021-07-28',
      Accept: 'application/json',
    },
  });

  if (res.status === 401) {
    let detail = '';
    try { detail = (await res.json())?.message || ''; } catch { /* ignore */ }
    if (/scope/i.test(detail)) {
      throw new GhlError('INSUFFICIENT_SCOPE', 'GHL token is missing required scope. Regenerate the Private Integration token in GHL Settings → Private Integrations with at least the forms.readonly scope.', 403);
    }
    throw new GhlError('INVALID_TOKEN', 'GHL token is invalid or expired.', 401);
  }
  if (res.status === 422) {
    let detail = '';
    try { detail = (await res.json())?.message || ''; } catch { /* ignore */ }
    throw new GhlError('UPSTREAM_5XX', `GHL rejected the request: ${detail || '422'}`, 502);
  }
  if (res.status === 429) throw new GhlError('RATE_LIMIT', 'GHL API rate limit reached. Please wait a minute and reload.', 429);
  if (res.status >= 500) throw new GhlError('UPSTREAM_5XX', `GHL API returned ${res.status}.`);

  try { return await res.json() as FormSubmissionsResponse; } catch { throw new GhlError('UPSTREAM_5XX', 'GHL returned a malformed response.'); }
}

// The first page says how many submissions there are, so the rest are fetched
// a few at a time instead of one after another (a busy club has 30+ pages:
// 12–30 s in a row, Dec 2026). Pages are read in order, so the rows come out
// exactly as the one-at-a-time loop gave them. Without a total it falls back
// to following nextPage.
async function downloadFormSubmissions(token: string, locationId: string, since: string | undefined): Promise<GhlFormSubmissionsFetchResult> {
  const rows: GhlFormSubmissionRow[] = [];
  let submissionsScanned = 0;
  const [formNames, surveyRows] = await Promise.all([
    fetchGhlFormNames(token, locationId).catch(() => null),
    fetchGhlAdSurveySubmissions(token, locationId, since).catch(() => [] as GhlFormSubmissionRow[]),
  ]);
  const { startAt, endAt } = submissionsWindow(since);

  /** Adds a page's rows; false when it was the last page. */
  const take = (json: FormSubmissionsResponse): boolean => {
    const submissions = json.submissions || [];
    if (submissions.length === 0) return false;

    for (const s of submissions) {
      if (!s.contactId || !s.createdAt) continue;
      submissionsScanned++;

      const tCreated = Date.parse(s.createdAt);
      if (!Number.isFinite(tCreated)) continue;

      const campaignId = s.others?.eventData?.url_params?.utm_campaign?.trim() || '';
      const formId = s.formId || '';
      const formName = formNames?.get(formId) || '';
      const submittedName = (s.name || [s.others?.first_name, s.others?.last_name].filter(Boolean).join(' ')).trim();
      rows.push({
        campaignId,
        date: s.createdAt,
        contactId: s.contactId,
        formName,
        isAdForm: isAdFormSubmission(formId, formName, formNames !== null, campaignId),
        submittedName,
        googleCampaignId: String(s.others?.eventData?.url_params?.gad_campaignid || '').replace(/\D/g, ''),
      });
    }
    return !!json.meta?.nextPage && submissions.length >= SUBMISSIONS_PAGE_LIMIT;
  };

  const first = await fetchSubmissionsPage(token, locationId, 1, startAt, endAt);
  let more = take(first);
  let page = 2;
  const total = Number(first.meta?.total);
  if (more && Number.isFinite(total) && total > SUBMISSIONS_PAGE_LIMIT) {
    const last = Math.min(Math.ceil(total / SUBMISSIONS_PAGE_LIMIT), MAX_SUBMISSION_PAGES);
    while (more && page <= last) {
      const pages = Array.from({ length: Math.min(SUBMISSION_PAGE_CONCURRENCY, last - page + 1) }, (_, i) => page + i);
      const batch = await Promise.all(pages.map(n => fetchSubmissionsPage(token, locationId, n, startAt, endAt)));
      for (const json of batch) { more = take(json); page++; if (!more) break; }
    }
  }
  // No total, or new submissions arrived while downloading: carry on one at a time.
  while (more && page <= MAX_SUBMISSION_PAGES) {
    more = take(await fetchSubmissionsPage(token, locationId, page, startAt, endAt));
    page++;
  }

  rows.push(...surveyRows);
  submissionsScanned += surveyRows.length;
  return { rows, submissionsScanned };
}

// Without startAt/endAt GHL returns only about the last month of submissions
// (Kelowna Downtown 2026-12-09: 131 vs 841 since 2025), so a returning lead
// in an older range never counted. Newest first, capped at MAX_SUBMISSION_PAGES.
function submissionsWindow(startAt = '2024-01-01'): { startAt: string; endAt: string } {
  return { startAt, endAt: new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10) };
}

// Some locations' ad funnels use a GHL SURVEY, not a form (BeMore Boot Camp:
// "Ad Survey Form", "Ad Survey Form - Black Friday"). Their submissions live
// at /surveys/submissions; without them a returning lead re-submitting the
// survey never counted (BeMore Dec 6 2026). Best effort — a token without the
// surveys scope just contributes nothing. "Google Review form" surveys etc.
// don't match.
const AD_SURVEY_NAME_RE = /\bad\s*(survey\s*)?form\b|\bad\s*survey\b/i;
async function fetchGhlAdSurveySubmissions(token: string, locationId: string, since?: string): Promise<GhlFormSubmissionRow[]> {
  const headers = { Authorization: `Bearer ${token}`, Version: '2021-07-28', Accept: 'application/json' };
  const listRes = await fetch(`https://services.leadconnectorhq.com/surveys/?locationId=${encodeURIComponent(locationId)}`, { headers });
  if (!listRes.ok) return [];
  const list: { surveys?: { id?: string; name?: string }[] } = await listRes.json().catch(() => ({}));
  const adSurveys = new Map((list.surveys || []).filter(s => s.id && AD_SURVEY_NAME_RE.test(String(s.name || ''))).map(s => [s.id as string, String(s.name).trim()] as const));
  if (!adSurveys.size) return [];

  const { startAt, endAt } = submissionsWindow(since);
  const rows: GhlFormSubmissionRow[] = [];
  for (let page = 1; page <= MAX_SUBMISSION_PAGES;) {
    const url = new URL('https://services.leadconnectorhq.com/surveys/submissions');
    url.searchParams.set('locationId', locationId);
    url.searchParams.set('page', String(page));
    url.searchParams.set('limit', String(SUBMISSIONS_PAGE_LIMIT));
    url.searchParams.set('startAt', startAt);
    url.searchParams.set('endAt', endAt);
    const res = await fetch(url.toString(), { headers });
    if (!res.ok) break;
    const json: FormSubmissionsResponse & { submissions?: (GhlFormSubmission & { surveyId?: string })[] } = await res.json().catch(() => ({}));
    const subs = json.submissions || [];
    for (const s of subs) {
      const name = adSurveys.get(s.surveyId || '');
      if (!name || !s.contactId || !s.createdAt || !Number.isFinite(Date.parse(s.createdAt))) continue;
      rows.push({
        campaignId: s.others?.eventData?.url_params?.utm_campaign?.trim() || '',
        date: s.createdAt,
        contactId: s.contactId,
        formName: name,
        isAdForm: true,
        submittedName: (s.name || [s.others?.first_name, s.others?.last_name].filter(Boolean).join(' ')).trim(),
        googleCampaignId: String(s.others?.eventData?.url_params?.gad_campaignid || '').replace(/\D/g, ''),
      });
    }
    if (!json.meta?.nextPage || subs.length < SUBMISSIONS_PAGE_LIMIT) break;
    page = json.meta.nextPage;
  }
  return rows;
}

// A GHL contact counts as a "real" lead based on the client's configured tag:
//   - Tag configured: the contact must carry that EXACT tag (case-insensitive)
//     to count. Attribution alone is NOT enough — a client tagging leads by
//     offer/campaign line (e.g. "new ad lead" vs. "new ad lead - stretch")
//     needs contacts from a different line correctly excluded even though
//     they still have real ad attribution.
//   - No tag configured: falls back to attributionSource.campaign being
//     populated (came in via a tracked ad) — NOT a fallback to counting
//     every contact in the location.
//   - "!tag" entries exclude: a contact carrying that tag never counts, even
//     with an included tag (e.g. Alloy Bearden 2026-12-08: "new ad lead|!polaris
//     ads" — another source's leads also get tagged "new ad lead").
export function isQualifyingLead(row: GhlLeadRow, leadsTag: string): boolean {
  if (parseExcludedContactIds(leadsTag).has(row.contactId)) return false;
  const excluded = parseExcludedLeadsTags(leadsTag);
  if (excluded.length && row.tags.some(t => excluded.includes(t.toLowerCase()))) return false;
  const tags = parseLeadsTags(leadsTag);
  if (tags.length > 0) return row.tags.some(t => tags.includes(t.toLowerCase()));
  return row.hasAttribution;
}

// The GHL leads in [since, until] — the ONE rule every GHL Leads number uses
// (dashboard card + list, coach board, Agency Overview + its list, marketer
// scorecard). Rule (user decision 2026-12-08, Alloy Fox Valley Dec 4–6 = 11):
// a lead is attributed only through the Leads Tag or an Ad Form submission.
//   1. Every Ad Form submission (isAdForm) dated in range counts one person per
//      distinct submitted name on the contact — a family submitting three
//      people from one email/phone (one GHL contact) is 3 leads; the same
//      person submitting twice is 1, even with their name spelled differently
//      (see nameWords), dated by their first submission in range. A returning
//      contact counts this way too.
//   2. A contact created in range that carries the tag counts once, unless
//      rule 1 already counted them.
// Submissions on any other form (Website, referral, events…) never count.
// The contact must still pass isQualifyingLead (tag, "!tag" exclusions) —
// the tag keeps separating offer lines / other agencies' leads.
//   3. (user decision 2026-12-10, Alloy Fayetteville / Novi Nov 2026) an
//      UNTAGGED contact's submission counts too, but only on a form NAMED as our
//      ad form AND when the contact's first/last attribution campaign is one of
//      the client's own Meta campaigns (isOurCampaign) — Novi's untagged
//      submitters from another agency's "KISS - PRESALE" ads stay out. Their
//      contacts come from fetchUntaggedAdFormContacts (untaggedContacts).
// Test entries (isTestSubmission) never count.
//   4. (user decision 2026-12-22, Alloy Southlake Dec 19: an Ad Form lead from
//      our campaign whose contact the club deleted) DELETED contacts still count.
//      deletedContacts = contacts the nightly cache saw before they vanished from
//      GHL, with their last-seen tags; they go through rules 1–2 like live ones.
//      A deleted contact the cache never saw (untaggedContacts row with deleted)
//      counts under rule 3, judged by the submission's own utm_campaign.
//   5. (user decision 2026-12-29) a lead that NAMES a campaign counts only if one
//      named campaign is ours: "if it is not one of our campaign in our ad account
//      it is not ours even if they used the lead form and page" (Birmingham /
//      Rochester MI, South Tampa's print ad). Any of the submission's campaign and
//      the contact's first/last touch is enough. A submission that names no
//      campaign still counts (Facebook click that lost its UTMs on our ad page),
//      as do Google leads, and days our Meta sync hasn't covered yet
//      (ourCampaignsThrough) — a campaign launched today isn't known until tonight.
//   6. (user + Bradley, 2026-12-30) a contact created in range from our campaign who
//      BOOKED without ever sending the ad form counts, tag or not (bookedContacts);
//      a tagged contact with no campaign, no ad form and no ad click doesn't.
//   7. (user decision 2027-01-02, Alloy South Las Vegas) ...unless the club's Leads
//      Tag has "+automation" and a GHL automation created the contact: its ad page
//      sends leads through a webhook, which loses the ad click (isAutomationMade).
// The same person on two GHL contacts counts once: same full name and the same
// (or one-typo-apart) email or phone — see sameContactPerson.
export interface GhlLeadEntry {
  contactId: string;
  contact: GhlLeadRow | undefined;
  name: string;
  email: string;
  day: string;
  via: 'tag' | 'ad_form' | 'booking';
  // Google campaign this lead came from: the counted submission's own
  // gad_campaignid, else the contact's attribution URL; '' if unknown
  googleCampaignId: string;
}

export function collectGhlLeads(opts: {
  leads: GhlLeadRow[];
  submissions: GhlFormSubmissionRow[];
  leadsTag: string;
  timezone: string;
  since: string;
  until: string;
  untaggedContacts?: GhlLeadRow[];
  isOurCampaign?: (campaign: string) => boolean;
  deletedContacts?: GhlLeadRow[];
  mergedContacts?: Record<string, string>; // deleted duplicate -> the live lead it is: its forms are that lead's
  bookedContacts?: GhlLeadRow[];   // untagged, from our campaign, booked (rule 6)
  ourCampaignsThrough?: string;    // last day the client's Meta campaigns are synced; rule 5 is off without it
}): GhlLeadEntry[] {
  const merged = opts.mergedContacts || {};
  const submissions = opts.submissions.map(s => (merged[s.contactId] ? { ...s, contactId: merged[s.contactId] } : s));
  const { leadsTag, timezone, since, until, isOurCampaign } = opts;
  const liveIds = new Set(opts.leads.map(r => r.contactId));
  const leads = [...opts.leads, ...(opts.deletedContacts || []).filter(r => !liveIds.has(r.contactId))];
  const byContactId = new Map(leads.map(r => [r.contactId, r] as const));
  const untaggedById = new Map((opts.untaggedContacts || []).map(r => [r.contactId, r] as const));
  const excludedTags = parseExcludedLeadsTags(leadsTag);
  const excludedContacts = parseExcludedContactIds(leadsTag);
  const countAutomation = countsAutomationLeads(leadsTag);
  // rule 5: campaigns are named, none is ours, and the sync covers that day
  const notOurs = (day: string, camps: string[]) =>
    !!isOurCampaign && !!opts.ourCampaignsThrough && day <= opts.ourCampaignsThrough && camps.length > 0 && !camps.some(c => isOurCampaign(c));
  const notOursContacts = new Set<string>();
  const adFormContacts = new Set(submissions.filter(s => s.isAdForm).map(s => s.contactId));
  const out: GhlLeadEntry[] = [];
  const peopleByContact = new Map<string, Set<string>[]>();
  const countedContacts = new Set<string>();

  // Oldest first, so a person who submits several times in range is dated by
  // their FIRST submission (the API returns newest first).
  const ordered = submissions
    .filter(s => s.isAdForm)
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  const tagConfigured = parseLeadsTags(leadsTag).length > 0;
  for (const s of ordered) {
    let contact = byContactId.get(s.contactId);
    if (contact) {
      // tagged contact: the tag rules decide ("!tag" exclusions, offer lines)
      if (!isQualifyingLead(contact, leadsTag)) continue;
    } else {
      // Untagged contact (rule 3). Only on a form NAMED as our ad form — Meta
      // instant forms ("fb-…", no name) and the utm fallback also catch other
      // agencies' ads (Alloy Fox Valley's "GMM … Presale" form) — and only when
      // the contact's attribution is one of our campaigns.
      const u = untaggedById.get(s.contactId);
      if (!tagConfigured || !s.formName || !u || !isOurCampaign) continue;
      if (excludedTags.length && u.tags.some(t => excludedTags.includes(t.toLowerCase()))) continue;
      if (excludedContacts.has(u.contactId)) continue;
      // The submission's own utm_campaign counts too: GHL overwrites the last touch
      // on every visit, so a later website visit hid our lead (Novi Dec 7 2026). A
      // deleted contact has only that one left to read (rule 4).
      const camps = [s.campaignId, ...(u.attributionCampaigns || [])].filter(Boolean);
      if (!camps.some(c => isOurCampaign(c))) continue;
      contact = u;
    }
    if (isTestSubmission(s.submittedName || contact?.name || '', contact?.email || '')) continue;
    const day = dayInTimezone(s.date, timezone);
    if (day < since || day > until) continue;
    if (s.campaignId && !s.googleCampaignId && !contact?.fromGoogle && notOurs(day, [s.campaignId, ...(contact?.attributionCampaigns || [])])) {
      notOursContacts.add(s.contactId);
      continue;
    }
    // Same person if the names match loosely (samePerson) — a family's
    // different first names stay separate people. Alloy Geneva / West Arvada
    // Dec 4–7 2026 each double-counted one person.
    const words = nameWords(s.submittedName || contact?.name || '');
    const known = peopleByContact.get(s.contactId) || [];
    if (known.some(k => samePerson(words, k))) continue;
    known.push(words);
    peopleByContact.set(s.contactId, known);
    countedContacts.add(s.contactId);
    out.push({ contactId: s.contactId, contact, name: s.submittedName || contact?.name || '', email: contact?.email || '', day, via: 'ad_form',
      googleCampaignId: s.googleCampaignId || contact?.googleCampaignId || '' });
  }
  for (const r of leads) {
    if (countedContacts.has(r.contactId) || notOursContacts.has(r.contactId) || !isQualifyingLead(r, leadsTag)) continue;
    if (isTestSubmission(r.name, r.email)) continue;
    const day = dayInTimezone(r.date, timezone);
    if (day < since || day > until) continue;
    if (!r.fromGoogle && notOurs(day, r.attributionCampaigns || [])) continue;
    if (r.adClick === false && opts.ourCampaignsThrough && !adFormContacts.has(r.contactId)
      && !(countAutomation && r.automationMade)) continue;
    countedContacts.add(r.contactId);
    out.push({ contactId: r.contactId, contact: r, name: r.name, email: r.email, day, via: 'tag', googleCampaignId: r.googleCampaignId || '' });
  }
  for (const r of opts.bookedContacts || []) {
    if (countedContacts.has(r.contactId) || adFormContacts.has(r.contactId) || liveIds.has(r.contactId) || excludedContacts.has(r.contactId)) continue;
    if (excludedTags.length && r.tags.some(t => excludedTags.includes(t.toLowerCase()))) continue;
    if (isTestSubmission(r.name, r.email)) continue;
    const day = dayInTimezone(r.date, timezone);
    if (day < since || day > until) continue;
    countedContacts.add(r.contactId);
    out.push({ contactId: r.contactId, contact: r, name: r.name, email: r.email, day, via: 'booking', googleCampaignId: r.googleCampaignId || '' });
  }
  // One person on two GHL contacts: keep the earliest day.
  const kept: GhlLeadEntry[] = [];
  for (const e of [...out].sort((a, b) => a.day.localeCompare(b.day))) {
    if (!kept.some(k => k.contactId !== e.contactId && sameContactPerson(k, e))) kept.push(e);
  }
  const keep = new Set(kept);
  return out.filter(e => keep.has(e));
}

// Two different GHL contacts are one person when the full name is the same and
// the email or phone is the same or one typo apart (Alloy Dec 2026: "hmail.com",
// one phone digit). The same name alone is not enough.
function sameContactPerson(a: GhlLeadEntry, b: GhlLeadEntry): boolean {
  const na = Array.from(nameWords(a.name)).join(' '), nb = Array.from(nameWords(b.name)).join(' ');
  if (na !== nb || !na.includes(' ')) return false;
  const ea = a.email.toLowerCase(), eb = b.email.toLowerCase();
  if (ea && eb && typosApart(ea, eb) <= 2) return true;
  const pa = (a.contact?.phone || '').replace(/\D/g, '').slice(-10), pb = (b.contact?.phone || '').replace(/\D/g, '').slice(-10);
  return pa.length === 10 && pb.length === 10 && typosApart(pa, pb) <= 1;
}

/** Edit distance: letters added, dropped or changed to turn one text into the other. */
function typosApart(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

// Test entries ("Bradley test", "asdf", @test.com) are never leads — the same
// rule as the monthly report's GHL lead notes.
const TEST_NAME_RE = /\b(test|testing|fake|asdf|dummy)\b/i;
function isTestSubmission(name: string, email: string): boolean {
  return TEST_NAME_RE.test(name) || /@test\.com$/i.test(email || '');
}

function nameWords(name: string): Set<string> {
  // Letters/digits incl. accented and non-Latin scripts; brackets, dots, quotes etc. split words.
  return new Set(name.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9À-￿]+/).filter(Boolean));
}

function isSubset(a: Set<string>, b: Set<string>): boolean {
  return Array.from(a).every(w => b.has(w));
}

// Two names submitted on ONE contact are the same person when either is
// blank, one's words all appear in the other ("Emily M" vs "Emily (Em) M",
// a dropped middle name), or the last word matches and one first word starts
// the other (a shortened first name: "Chris M" vs "Christina M"). Also a typo or
// a cut-off surname (Alloy Dec 2026 counted these twice): the same first name
// with a surname that starts the other or is one letter off ("Sierra K",
// "Bowend"/"Bowens"), or the same surname with a first name one letter off
// ("Lisa"/"Liss") unless the letter is a final a/o ("Maria"/"Mario": a couple).
function samePerson(a: Set<string>, b: Set<string>): boolean {
  if (!a.size || !b.size || isSubset(a, b) || isSubset(b, a)) return true;
  const wa = Array.from(a), wb = Array.from(b);
  if (wa.length < 2 || wb.length < 2) return false;
  const la = wa[wa.length - 1], lb = wb[wb.length - 1];
  if (la !== lb) return wa[0] === wb[0] && (la.startsWith(lb) || lb.startsWith(la) || (Math.min(la.length, lb.length) >= 4 && typosApart(la, lb) <= 1));
  return wa[0].startsWith(wb[0]) || wb[0].startsWith(wa[0]) || firstNameTypo(wa[0], wb[0]);
}

function firstNameTypo(a: string, b: string): boolean {
  if (Math.min(a.length, b.length) < 4 || typosApart(a, b) > 1) return false;
  return !(a.slice(0, -1) === b.slice(0, -1) && /[ao]$/.test(a) && /[ao]$/.test(b));
}

// The admin Leads Tag field holds one tag or several separated by `|` (same
// delimiter as campaign_filter and sheet_tab). Each is still an EXACT match,
// so "new ad lead" never matches "new ad lead - stretch" by accident — but a
// location that renames its own tag over time can list every spelling it has
// used. Confirmed live 2026-09-18: the three Anytime Fitness BC clubs tag some
// months "new ad lead" and others "new ad lead v2", and Taylor Made uses
// "new ad lead - first session free" alongside "new ad lead"; a single exact
// tag silently dropped whole months of their leads and bookings.
// Entries starting with "!" are exclusions (parseExcludedLeadsTags) and "+automation"
// is a switch (countsAutomationLeads), not tags to count.
export function parseLeadsTags(leadsTag: string): string[] {
  return leadsTag.split('|').map(t => t.trim().toLowerCase()).filter(t => t && !t.startsWith('!') && t !== AUTOMATION_ENTRY);
}

const AUTOMATION_ENTRY = '+automation';
/** "+automation" in the Leads Tag field: tagged contacts a GHL automation created count as ad leads (rule 7). */
export function countsAutomationLeads(leadsTag: string): boolean {
  return leadsTag.split('|').some(t => t.trim().toLowerCase() === AUTOMATION_ENTRY);
}

/** "!tag" entries of the Leads Tag field: contacts carrying any of these never count as leads or bookings. */
export function parseExcludedLeadsTags(leadsTag: string): string[] {
  return leadsTag.split('|').map(t => t.trim().toLowerCase()).filter(t => t.startsWith('!')).map(t => t.slice(1).trim())
    .filter(t => t && !CONTACT_EXCLUSION_RE.test(t));
}

// "!contact:<GHL contact id>" entries of the Leads Tag field: that one contact
// never counts as a lead or booking — an exclusion kept in our app only, with
// nothing written to GHL (user decision 2026-12-28, Alloy Victory Park: a staff
// member "Coach Butler" submitting the Ad Form repeatedly). Contact ids are
// case-sensitive, so they are not lowercased.
const CONTACT_EXCLUSION_RE = /^contact\s*:/i;
export function parseExcludedContactIds(leadsTag: string): Set<string> {
  return new Set(leadsTag.split('|').map(t => t.trim()).filter(t => t.startsWith('!')).map(t => t.slice(1).trim())
    .filter(t => CONTACT_EXCLUSION_RE.test(t)).map(t => t.replace(CONTACT_EXCLUSION_RE, '').trim()).filter(Boolean));
}

// Confirms a PIT token actually has access to the given locationId, catching
// the case where an admin pastes a real token + a locationId copied from a
// DIFFERENT sub-account (GHL doesn't validate that the two belong together —
// the token silently serves data from whatever location it actually belongs
// to instead of erroring, which is exactly how a client can end up with
// another location's contacts showing as their leads). Uses the cheapest
// possible /contacts/search call (pageLimit: 1) purely to read the response
// status, not the data.
export async function verifyGhlLocationAccess(token: string, locationId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const res = await fetch('https://services.leadconnectorhq.com/contacts/search', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Version: '2021-07-28',
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ locationId, pageLimit: 1 }),
    });
    if (res.status === 403) {
      return { ok: false, message: 'This token does not have access to that Location ID — double check you copied both from the same GHL sub-account.' };
    }
    if (res.status === 401) {
      return { ok: false, message: 'GHL token is invalid or expired.' };
    }
    if (!res.ok) {
      return { ok: false, message: `GHL rejected the request (status ${res.status}) — could not verify location access.` };
    }
    return { ok: true };
  } catch {
    return { ok: false, message: 'Could not reach GHL to verify location access — check your connection and try again.' };
  }
}
