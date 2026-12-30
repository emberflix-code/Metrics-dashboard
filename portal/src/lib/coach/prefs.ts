// The signed-in user's coach-board settings (visible columns, grouping, date
// range, collapsed groups; admins also their coach filter), stored per user
// in user_preferences so they follow the coach to any browser.
import { query } from '../db';
import { defaultPrefs, withAddedColumnSets, ADDED_COLUMN_SET_IDS, sanitizeColumns, sanitizeRevealed, sanitizeSort, sanitizeWidths, GROUP_BY_KEYS, type CoachBoardPrefs } from './columns';
import { normalizeRangeSpec } from './dateRange';

export const BOARD_PREF_KEY = 'coach_board';

export async function loadBoardPrefs(userId: string, isAdmin: boolean): Promise<CoachBoardPrefs> {
  const [row] = await query<{ value: Partial<CoachBoardPrefs> }>(
    `SELECT value FROM user_preferences WHERE user_id = $1 AND pref_key = $2`, [userId, BOARD_PREF_KEY]).catch(() => []);
  const base = defaultPrefs(isAdmin);
  const v = (row?.value || {}) as Partial<CoachBoardPrefs> & { colsAdded?: unknown };
  let columns = sanitizeColumns(v.columns);
  if (columns.length) {
    // New default columns (e.g. Intro Calls + SPS) go into a saved list once.
    const done = Array.isArray(v.colsAdded) ? v.colsAdded.filter((x): x is string => typeof x === 'string') : [];
    const added = withAddedColumnSets(columns, done);
    if (added.changed) {
      columns = added.columns;
      await query(
        `UPDATE user_preferences SET value = value || $3::jsonb, updated_at = now() WHERE user_id = $1 AND pref_key = $2`,
        [userId, BOARD_PREF_KEY, JSON.stringify({ columns, colsAdded: ADDED_COLUMN_SET_IDS })]).catch(() => {});
    }
  }
  return {
    columns: columns.length ? columns : base.columns,
    groupBy: GROUP_BY_KEYS.includes(String(v.groupBy)) && (isAdmin || v.groupBy !== 'coach') ? String(v.groupBy) : base.groupBy,
    range: v.range ? normalizeRangeSpec(v.range) : base.range,
    collapsed: Array.isArray(v.collapsed) ? v.collapsed.filter(x => typeof x === 'string').slice(0, 100) : [],
    coachFilter: isAdmin && typeof v.coachFilter === 'string' ? v.coachFilter : '',
    revealed: sanitizeRevealed(v.revealed),
    sort: sanitizeSort(v.sort),
    widths: sanitizeWidths(v.widths),
    ghlIncludeToday: v.ghlIncludeToday === true,
  };
}

/** Merge a validated partial update into the stored settings. */
export async function saveBoardPrefs(userId: string, isAdmin: boolean, body: Record<string, unknown>): Promise<void> {
  const patch: Partial<CoachBoardPrefs> = {};
  if (body.columns !== undefined) patch.columns = sanitizeColumns(body.columns);
  // A column list the user picked already reflects every default set: never re-add them.
  const extra: Record<string, unknown> = body.columns !== undefined ? { colsAdded: ADDED_COLUMN_SET_IDS } : {};
  if (body.groupBy !== undefined && GROUP_BY_KEYS.includes(String(body.groupBy))) patch.groupBy = String(body.groupBy);
  if (body.range !== undefined) patch.range = normalizeRangeSpec(body.range);
  if (body.revealed !== undefined) patch.revealed = sanitizeRevealed(body.revealed);
  if (body.sort !== undefined) patch.sort = sanitizeSort(body.sort);
  if (body.widths !== undefined) patch.widths = sanitizeWidths(body.widths);
  if (body.ghlIncludeToday !== undefined) patch.ghlIncludeToday = body.ghlIncludeToday === true;
  if (Array.isArray(body.collapsed)) patch.collapsed = body.collapsed.filter((x: unknown) => typeof x === 'string').map(x => (x as string).slice(0, 100)).slice(0, 100);
  if (isAdmin && typeof body.coachFilter === 'string') patch.coachFilter = body.coachFilter.slice(0, 100);
  await query(
    `INSERT INTO user_preferences (user_id, pref_key, value, updated_at) VALUES ($1, $2, $3::jsonb, now())
     ON CONFLICT (user_id, pref_key) DO UPDATE SET value = user_preferences.value || EXCLUDED.value, updated_at = now()`,
    [userId, BOARD_PREF_KEY, JSON.stringify({ ...patch, ...extra })]
  );
}
