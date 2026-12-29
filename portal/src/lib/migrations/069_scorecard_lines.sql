-- Migration 069. Weekly scorecard "Lines to include": per club per week the
-- coach can leave out suggested "went well" / "to watch" lines (skipped_lines
-- holds their keys, e.g. 'leads', 'cpl', 'calls') and write a "What we're
-- doing" line. Stored on the week's scorecard_notes row; note may be '' when
-- only these were set.
-- Record only — src/lib/db.ts runs the same statements idempotently at boot.

ALTER TABLE scorecard_notes ADD COLUMN IF NOT EXISTS skipped_lines TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE scorecard_notes ADD COLUMN IF NOT EXISTS doing TEXT NOT NULL DEFAULT '';
