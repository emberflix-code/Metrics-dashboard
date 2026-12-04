-- Planned monthly ad spend per client (marketing sheet "Total Ad Spend (Monthly)",
-- Meta + Google combined). NULL = not set. Shown on the coach board as
-- Monthly Budget, with This Month spend and Pacing against it.
ALTER TABLE clients ADD COLUMN IF NOT EXISTS monthly_ad_budget NUMERIC(12,2);
