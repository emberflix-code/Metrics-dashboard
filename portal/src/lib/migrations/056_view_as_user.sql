-- "View as user": admins (Manage users) open the portal as a marketer or coach
-- login (api/admin/impersonate/user). Those sessions have no client, so the
-- audit row records the viewed login instead. Applied at boot by lib/db.ts.
ALTER TABLE impersonation_audit ALTER COLUMN client_id DROP NOT NULL;
ALTER TABLE impersonation_audit ADD COLUMN IF NOT EXISTS target_user_id UUID;
ALTER TABLE impersonation_audit ADD COLUMN IF NOT EXISTS target_email TEXT;
