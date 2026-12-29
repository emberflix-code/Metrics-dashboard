// Weekly scorecard week + send settings: types and rules shared by the server
// (lib/scorecard/schedule.ts) and the scorecard modal. Client-safe.
import { FRIDAY, isWeekday, type Weekday } from './weeks';

export interface ScheduleValues { weekStart: Weekday; sendDay: Weekday; sendTime: string }
/** Stored settings; null = not set at this level (use the level above). */
export interface ScheduleOverride { weekStart: Weekday | null; sendDay: Weekday | null; sendTime: string | null }
export type ScheduleSource = 'club' | 'coach' | 'default';

/** Friday → Thursday weeks, sent Friday 8 AM, when nobody has set anything. */
export const DEFAULT_SCHEDULE: ScheduleValues = { weekStart: FRIDAY, sendDay: FRIDAY, sendTime: '08:00' };
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface ClubSchedule {
  effective: ScheduleValues;
  source: Record<keyof ScheduleValues, ScheduleSource>;
  /** The coach whose default applies (the club's first coach); '' = none. */
  coach: string;
  coachDefault: ScheduleOverride | null;
  club: ScheduleOverride | null;
}

export const isEmptyOverride = (o: ScheduleOverride) => o.weekStart === null && o.sendDay === null && o.sendTime === null;

/** Parse a request body's settings; null when any value is malformed. */
export function parseOverride(raw: unknown): ScheduleOverride | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const day = (v: unknown): Weekday | null | undefined => (v === null || v === undefined || v === '' ? null : isWeekday(v) ? v : undefined);
  const weekStart = day(r.weekStart), sendDay = day(r.sendDay);
  const sendTime = r.sendTime === null || r.sendTime === undefined || r.sendTime === '' ? null : typeof r.sendTime === 'string' && TIME_RE.test(r.sendTime) ? r.sendTime : undefined;
  if (weekStart === undefined || sendDay === undefined || sendTime === undefined) return null;
  return { weekStart, sendDay, sendTime };
}

/** Club setting, else the coach's default, else the standard. */
export function resolveSchedule(coachDefault: ScheduleOverride | null, club: ScheduleOverride | null): Pick<ClubSchedule, 'effective' | 'source'> {
  const pick = <K extends keyof ScheduleValues>(k: K): [ScheduleValues[K], ScheduleSource] => {
    const c = club?.[k], d = coachDefault?.[k];
    if (c !== null && c !== undefined) return [c as ScheduleValues[K], 'club'];
    if (d !== null && d !== undefined) return [d as ScheduleValues[K], 'coach'];
    return [DEFAULT_SCHEDULE[k], 'default'];
  };
  const [weekStart, ws] = pick('weekStart'), [sendDay, sd] = pick('sendDay'), [sendTime, st] = pick('sendTime');
  return { effective: { weekStart, sendDay, sendTime }, source: { weekStart: ws, sendDay: sd, sendTime: st } };
}

/** "8:00 AM" from "08:00". */
export function timeLabel(t: string): string {
  const [h, m] = t.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
