// Weekly scorecard week + send settings (scorecard_schedule, migration 072):
// a coach's default for all their clubs, and a club's own override. The
// coach that counts for a club is its first coach. Server only.
import { query } from '@/lib/db';
import { signingCoach } from './email';
import { isEmptyOverride, resolveSchedule, type ClubSchedule, type ScheduleOverride } from './scheduleShared';
import type { Weekday } from './weeks';

export const coachKey = (name: string) => name.trim().toLowerCase();

type Row = { scope: 'coach' | 'client'; key: string; week_start: number | null; send_day: number | null; send_time: string | null };
const toOverride = (r: Row): ScheduleOverride => ({ weekStart: r.week_start as Weekday | null, sendDay: r.send_day as Weekday | null, sendTime: r.send_time });

/** Each club's settings: its override, its first coach's default, and the result. */
export async function getSchedules(clubs: { id: string; coachName: string }[]): Promise<Map<string, ClubSchedule>> {
  const out = new Map<string, ClubSchedule>();
  if (!clubs.length) return out;
  const coachOf = new Map(clubs.map(c => [c.id, signingCoach(c.coachName || '')]));
  const coachKeys = Array.from(new Set(Array.from(coachOf.values()).filter(Boolean).map(coachKey)));
  const rows = await query<Row>(
    `SELECT scope, key, week_start, send_day, send_time FROM scorecard_schedule
      WHERE (scope = 'client' AND key = ANY($1::text[])) OR (scope = 'coach' AND key = ANY($2::text[]))`,
    [clubs.map(c => c.id), coachKeys]).catch(() => [] as Row[]);
  const byClient = new Map(rows.filter(r => r.scope === 'client').map(r => [r.key, toOverride(r)]));
  const byCoach = new Map(rows.filter(r => r.scope === 'coach').map(r => [r.key, toOverride(r)]));
  for (const c of clubs) {
    const coach = coachOf.get(c.id) || '';
    const coachDefault = coach ? byCoach.get(coachKey(coach)) ?? null : null;
    const club = byClient.get(c.id) ?? null;
    out.set(c.id, { coach, coachDefault, club, ...resolveSchedule(coachDefault, club) });
  }
  return out;
}

export async function getSchedule(club: { id: string; coachName: string }): Promise<ClubSchedule> {
  return (await getSchedules([club])).get(club.id)!;
}

/** Store settings for a coach (key = coach name) or a club (key = client id); all empty removes them. */
export async function saveSchedule(scope: 'coach' | 'client', key: string, o: ScheduleOverride, by: string): Promise<void> {
  const k = scope === 'coach' ? coachKey(key) : key;
  if (isEmptyOverride(o)) {
    await query(`DELETE FROM scorecard_schedule WHERE scope = $1 AND key = $2`, [scope, k]);
    return;
  }
  await query(
    `INSERT INTO scorecard_schedule (scope, key, week_start, send_day, send_time, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW())
     ON CONFLICT (scope, key) DO UPDATE SET week_start = EXCLUDED.week_start, send_day = EXCLUDED.send_day,
       send_time = EXCLUDED.send_time, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [scope, k, o.weekStart, o.sendDay, o.sendTime, by]);
}
