// Coach input on the weekly scorecard (scorecard_notes, migrations 062 + 069):
// one row per club per scorecard period, keyed by its first day.
//   note           — shown under the greeting ('' = none)
//   skipped_lines  — keys of suggested lines the coach left out of the email
//   doing          — the coach's "What we're doing" line ('' = none)
// A row with all three empty is deleted.
import { query } from '@/lib/db';

export const NOTE_MAX = 1000;
export const DOING_MAX = 300;
const LINE_KEY = /^[a-z_]{1,32}$/;

export interface ScorecardNote { note: string; skipped: string[]; doing: string; updatedBy: string; updatedAt: string }
export interface ScorecardNoteInput { note: string; skipped: string[]; doing: string }

/** Trim, normalise line endings, cap blank-line runs; '' = no note. */
export function cleanNote(raw: unknown): string {
  return String(raw ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** One line of text: newlines folded to spaces. */
export function cleanDoing(raw: unknown): string {
  return String(raw ?? '').replace(/\s+/g, ' ').trim();
}

/** Known-shape line keys only, de-duplicated, sorted. */
export function cleanSkipped(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(new Set(raw.map(String).filter(k => LINE_KEY.test(k)))).sort().slice(0, 20);
}

type Row = { note: string; skipped_lines: string[]; doing: string; updated_by: string; updated_at: Date };
const toNote = (r: Row): ScorecardNote => ({ note: r.note, skipped: r.skipped_lines || [], doing: r.doing || '', updatedBy: r.updated_by, updatedAt: r.updated_at.toISOString() });

export async function getNote(clientId: string, weekSince: string): Promise<ScorecardNote | null> {
  const [row] = await query<Row>(
    `SELECT note, skipped_lines, doing, updated_by, updated_at FROM scorecard_notes WHERE client_id = $1 AND week_since = $2`, [clientId, weekSince]);
  return row ? toNote(row) : null;
}

/** Ids (of those given) that have a written note for the week. */
export async function clientsWithNote(clientIds: string[], weekSince: string): Promise<string[]> {
  if (!clientIds.length) return [];
  const rows = await query<{ client_id: string }>(
    `SELECT client_id FROM scorecard_notes WHERE week_since = $1 AND client_id = ANY($2::uuid[]) AND note <> ''`, [weekSince, clientIds]);
  return rows.map(r => r.client_id);
}

/** Of the given (club, week) pairs, the club ids that have a written note for their week. */
export async function clientsWithNoteOn(pairs: { clientId: string; since: string }[]): Promise<string[]> {
  if (!pairs.length) return [];
  const rows = await query<{ client_id: string }>(
    `SELECT n.client_id FROM scorecard_notes n
       JOIN unnest($1::uuid[], $2::date[]) AS p(client_id, week_since) ON p.client_id = n.client_id AND p.week_since = n.week_since
      WHERE n.note <> ''`, [pairs.map(p => p.clientId), pairs.map(p => p.since)]);
  return rows.map(r => r.client_id);
}

/** Save (or, when everything is empty, delete) the week's row. Returns what is stored now. */
export async function saveNote(clientId: string, weekSince: string, input: ScorecardNoteInput, by: string): Promise<ScorecardNote | null> {
  if (!input.note && !input.doing && !input.skipped.length) {
    await query(`DELETE FROM scorecard_notes WHERE client_id = $1 AND week_since = $2`, [clientId, weekSince]);
    return null;
  }
  const [row] = await query<Row>(
    `INSERT INTO scorecard_notes (client_id, week_since, note, skipped_lines, doing, updated_by, updated_at) VALUES ($1, $2, $3, $4, $5, $6, NOW())
     ON CONFLICT (client_id, week_since) DO UPDATE
       SET note = EXCLUDED.note, skipped_lines = EXCLUDED.skipped_lines, doing = EXCLUDED.doing, updated_by = EXCLUDED.updated_by, updated_at = NOW()
     RETURNING note, skipped_lines, doing, updated_by, updated_at`, [clientId, weekSince, input.note, input.skipped, input.doing, by]);
  return toNote(row);
}
