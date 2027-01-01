// Bookings, SPS and weekly open hours for the fulfillment sheet. Server only.
// Bookings come from the nightly GHL cache; open hours are read live from the
// club's booking calendar(s) and kept in memory for 6 hours. Two counts:
//   made — booked on the same days as the spend (user, 2026-12-29)
//   week — appointments on the Sunday–Saturday calendar. This is what the
//          hand-typed sheet numbers match (12/28: 9 of 9 non-Alloy clubs).
// Each person counts once per period (user rule, 2026-12-29); cancelled ones are
// included, as in the sheet, and blocked-off time is left out (distinctPeople).
// `bookings` and `sps` count only people from our ads (2026-12-29); `everyone`
// counts them all, like the hand-typed sheet. The page shows both (user, 2027-01-02).
// Days are bucketed here, not in SQL: GHL returns names like "US/Eastern"
// that the production Postgres doesn't know.
import { query } from '@/lib/db';
import { decrypt } from '@/lib/crypto';
import { dayInTimezone, getGhlLocationTimezone } from '@/lib/ghl';
import { addDays, BOARD_TZ } from '@/lib/coach/dateRange';
import { loadLeadFlags } from '@/lib/bookingCalendarDetect';
import { isInPersonCalendar } from '@/lib/bookingCalendarScore';
import type { CoachClient } from '@/lib/coach/scope';
import { calendarWeek, distinctPeople, isSpsCalendar, looksLikeBookingCalendar, spendDays, weeklyHours, type DayRange, type OpenHours } from './rules';

export interface Count { made: number; week: number }
export interface ClubBookings {
  connected: boolean;
  bookings: Count | null;
  /** null = the club has no Starting Point Session calendar. */
  sps: Count | null;
  hours: { monFri: number; weekend: number } | null;
  calendars: string[];
  /** false = no confirmed booking calendar; picked by name. */
  confirmed: boolean;
  syncedAt: string | null;
  error?: string;
}

const HOURS_TTL_MS = 6 * 60 * 60 * 1000;
const hoursCache = new Map<string, { expires: number; open: OpenHours[] }>();

async function openHours(token: string, locationId: string, calendarId: string): Promise<OpenHours[]> {
  const key = `${locationId}:${calendarId}`;
  const hit = hoursCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.open;
  const res = await fetch(`https://services.leadconnectorhq.com/calendars/${encodeURIComponent(calendarId)}`, {
    headers: { Authorization: `Bearer ${token.trim()}`, Version: '2021-04-15', Accept: 'application/json' }, signal: AbortSignal.timeout(10_000), cache: 'no-store',
  });
  if (!res.ok) throw new Error(`GHL calendar ${res.status}`);
  const j = await res.json() as { calendar?: { openHours?: OpenHours[] } };
  const open = Array.isArray(j.calendar?.openHours) ? j.calendar.openHours : [];
  hoursCache.set(key, { expires: Date.now() + HOURS_TTL_MS, open });
  return open;
}

const EMPTY: ClubBookings = { connected: false, bookings: null, sps: null, hours: null, calendars: [], confirmed: false, syncedAt: null };
const CONCURRENCY = 5;

/** A club's booking calendars (the confirmed ones, else picked by name) and its SPS ones. `inPersonIsSps`: see countClubBookings. */
export function clubCalendars<T extends { calendar_id: string; name: string }>(calendars: T[], confirmedIds: string[] | null, inPersonIsSps = false): { bookings: T[]; sps: T[]; confirmed: boolean } {
  const saved = new Set((confirmedIds || []).filter(Boolean));
  const visit = (name: string) => inPersonIsSps && isInPersonCalendar(name);
  const bookings = calendars.filter(k => (saved.size ? saved.has(k.calendar_id) : looksLikeBookingCalendar(k.name) && !visit(k.name)));
  return { bookings, sps: calendars.filter(k => (isSpsCalendar(k.name) || visit(k.name)) && !bookings.includes(k)), confirmed: saved.size > 0 };
}

/** `figuresDay` = the day the monday numbers are from (rules.ts spendDays / calendarWeek). */
export const loadClubBookings = (clients: CoachClient[], figuresDay: string): Promise<Record<string, AllBookings>> => countClubBookings(clients, spendDays(figuresDay), calendarWeek(figuresDay), true);

/** The same counts plus everyone's, ad lead or not. */
export type AllBookings = ClubBookings & { everyone?: { bookings: Count | null; sps: Count | null } };

/**
 * Any days: `made` = booked on these, `week` = with an appointment on these.
 * `inPersonIsSps` (GMN Fulfillment only): an "In-Person" calendar that isn't the
 * confirmed booking calendar counts as SPS. The Fulfillment sheet keeps its own counting.
 */
export async function countClubBookings(clients: CoachClient[], made: DayRange, week: DayRange, withEveryone = false, inPersonIsSps = false): Promise<Record<string, AllBookings>> {
  const out: Record<string, AllBookings> = {};
  for (const c of clients) out[c.id] = EMPTY;
  const withGhl = clients.filter(c => c.hasGhlToken);
  if (!withGhl.length) return out;
  // A day wider on both sides: the club's own days are worked out below.
  const from = addDays(made.since < week.since ? made.since : week.since, -1), to = addDays(made.until > week.until ? made.until : week.until, 2);

  const cfgs = await query<{ id: string; ghl_token_enc: string; ghl_location_id: string; ghl_leads_tag: string | null; booking_calendar_ids: string[] | null }>(
    `SELECT id, ghl_token_enc, btrim(ghl_location_id) AS ghl_location_id, ghl_leads_tag, booking_calendar_ids FROM clients WHERE id = ANY($1)`, [withGhl.map(c => c.id)]);
  const locations = Array.from(new Set(cfgs.map(c => c.ghl_location_id)));
  const [cals, appts, states] = await Promise.all([
    query<{ location_id: string; calendar_id: string; name: string }>(
      `SELECT location_id, calendar_id, name FROM ghl_calendars WHERE location_id = ANY($1) AND missing_in_ghl_at IS NULL`, [locations]),
    query<{ location_id: string; calendar_id: string; contact_id: string; start_time: Date | null; date_added: Date | null }>(
      `SELECT location_id, calendar_id, contact_id, start_time, date_added FROM ghl_appointments
        WHERE location_id = ANY($1) AND NOT deleted AND missing_in_ghl_at IS NULL AND contact_id <> ''
          AND ((start_time >= $2::date AND start_time < $3::date) OR (date_added >= $2::date AND date_added < $3::date))`, [locations, from, to]),
    query<{ location_id: string; appointments_synced_at: Date | null }>(
      `SELECT location_id, appointments_synced_at FROM ghl_cache_state WHERE location_id = ANY($1)`, [locations]),
  ]);
  const alloy = new Set(clients.filter(c => /^\s*alloy\b/i.test(c.name)).map(c => c.id));

  let next = 0;
  async function worker() {
    while (next < cfgs.length) {
      const cfg = cfgs[next++];
      const { bookings: picked, sps: spsCals, confirmed } = clubCalendars(cals.filter(k => k.location_id === cfg.ghl_location_id), cfg.booking_calendar_ids, inPersonIsSps);
      const synced = states.find(s => s.location_id === cfg.ghl_location_id)?.appointments_synced_at ?? null;
      const row: AllBookings = { ...EMPTY, connected: true, calendars: picked.map(k => k.name), confirmed, syncedAt: synced ? new Date(synced).toISOString() : null };
      out[cfg.id] = row;
      if (!synced) { row.error = 'Appointments haven’t been copied from GHL yet'; continue; }
      // The counts come from our own copy, so a refused or unreadable token
      // only costs the open hours (and days fall back to US Eastern).
      let token = '';
      try { token = decrypt(cfg.ghl_token_enc); } catch { /* counts still work */ }
      try {
        const tz = (token && await getGhlLocationTimezone(token, cfg.ghl_location_id)) || BOARD_TZ;
        const ids = new Set([...picked, ...spsCals].map(k => k.calendar_id));
        const people = Array.from(new Set(appts.filter(a => a.location_id === cfg.ghl_location_id && ids.has(a.calendar_id)).map(a => a.contact_id)));
        const leads = await loadLeadFlags(cfg.ghl_location_id, people, cfg.ghl_leads_tag || '');
        const count = (list: typeof cals, adLeadsOnly: boolean): Count => {
          const ids = new Set(list.map(k => k.calendar_id));
          const m: string[] = [], w: string[] = [];
          for (const a of appts) {
            if (a.location_id !== cfg.ghl_location_id || !ids.has(a.calendar_id) || (adLeadsOnly && !leads.get(a.contact_id)?.lead)) continue;
            const day = (d: Date | null) => (d ? dayInTimezone(new Date(d).toISOString(), tz) : '');
            const added = day(a.date_added), start = day(a.start_time);
            if (added >= made.since && added <= made.until) m.push(a.contact_id);
            if (start >= week.since && start <= week.until) w.push(a.contact_id);
          }
          return { made: distinctPeople(m), week: distinctPeople(w) };
        };
        if (picked.length) row.bookings = count(picked, true); else row.error = 'No booking calendar found';
        if (spsCals.length) row.sps = count(spsCals, true);
        if (withEveryone) row.everyone = { bookings: picked.length ? count(picked, false) : null, sps: spsCals.length ? count(spsCals, false) : null };
        // The call sheet tracks open hours for the non-Alloy clubs only.
        if (picked.length && !alloy.has(cfg.id)) {
          row.hours = weeklyHours(await Promise.all(picked.map(k => openHours(token, cfg.ghl_location_id, k.calendar_id))));
        }
      } catch (err) {
        console.error('[fulfillment sheet] GHL', cfg.id, err instanceof Error ? err.message : err);
        row.error = row.bookings ? 'Open hours couldn’t be read from GHL' : 'GHL couldn’t be read';
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, cfgs.length) }, worker));
  return out;
}
