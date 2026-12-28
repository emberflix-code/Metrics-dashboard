-- Migration 059. Billing figures from the marketing sheet, shown as optional
-- coach board columns: "Retainer (Monthly)" -> sheet_retainer,
-- "Next Invoice Amount (Ad Spend)" -> next_invoice_amount,
-- "Next Invoice Date (Ad Spend)" -> next_invoice_date. NULL = not on the sheet.
-- Informational only: the CPA card keeps using retainer_mode /
-- retainer_flat_amount / client_retainers. Filled by the marketing-sheet sync
-- (matched by name AND address).
-- Record only — src/lib/db.ts runs the same statement idempotently at boot.

ALTER TABLE clients ADD COLUMN IF NOT EXISTS sheet_retainer NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS next_invoice_amount NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS next_invoice_date DATE;
