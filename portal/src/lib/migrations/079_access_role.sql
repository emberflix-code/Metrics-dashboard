-- One access list per staff login (Users & Access). users.permissions now holds
-- every page and extra; access_role is the role it started from ('custom' = none
-- picked yet). NULL = not converted: lib/accessUpgrade.ts writes the list from
-- the old permissions, feature switches and Revenue list at first use.
ALTER TABLE users ADD COLUMN IF NOT EXISTS access_role TEXT;
