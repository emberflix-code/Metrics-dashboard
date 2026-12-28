// Coach notes on the weekly scorecard (scorecard_notes, migration 062): one
// per club per Friday → Thursday week, keyed by the week's Friday.
import { query } from '@/lib/db';

export const NOTE_MAX = 1000;

export interface ScorecardNote { note: string; updatedBy: string; updatedAt: string }

/** Trim, normalise line endings, cap blank-line runs; '' = no note. */
export function cleanNote(raw: unknown): string {
  return String(raw ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export async function getNote(clientId: string, weekSince: string): Promise<ScorecardNote | null> {
  const [row] = await query<{ note: string; updated_by: string; updated_at: Date }>(
    `SELECT note, updated_by, updated_at FROM scorecard_notes WHERE client_id = $1 AND week_since = $2`, [clientId, weekSince]);
  return row ? { note: row.note, updatedBy: row.updated_by, updatedAt: row.updated_at.toISOString() } : null;
}

/** Ids (of those given) that have a note for the week. */
export async function clientsWithNote(clientIds: string[], weekSince: string): Promise<string[]> {
  if (!clientIds.length) return [];
  const rows = await query<{ client_id: string }>(
    `SELECT client_id FROM scorecard_notes WHERE week_since = $1 AND client_id = ANY($2::uuid[])`, [weekSince, clientIds]);
  return rows.map(r => r.client_id);
}

/** Save (or, when empty, delete) the note. Returns what is stored now. */
export async function saveNote(clientId: string, weekSince: string, note: string, by: string): Promise<ScorecardNote | null> {
  if (!note) {
    await query(`DELETE FROM scorecard_notes WHERE client_id = $1 AND week_since = $2`, [clientId, weekSince]);
    return null;
  }
  const [row] = await query<{ note: string; updated_by: string; updated_at: Date }>(
    `INSERT INTO scorecard_notes (client_id, week_since, note, updated_by, updated_at) VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (client_id, week_since) DO UPDATE SET note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = NOW()
     RETURNING note, updated_by, updated_at`, [clientId, weekSince, note, by]);
  return { note: row.note, updatedBy: row.updated_by, updatedAt: row.updated_at.toISOString() };
}
