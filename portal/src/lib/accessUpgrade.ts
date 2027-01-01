// One-time change to one list per person (migration 079). Access used to come
// from three places: users.permissions, the feature switches
// (coach_feature_flags) and the Revenue list (revenue_access). Each login not
// converted yet (access_role NULL) gets exactly what those three gave it,
// written out in users.permissions, and access_role 'custom' until someone
// picks a role. The old tables stay as they are, for the record.
import { query } from './db';

// What a login got when nothing was stored for it, by login type.
const OLD_DEFAULTS = `CASE u.role
  WHEN 'coach' THEN ARRAY['coach.view']
  WHEN 'marketer' THEN ARRAY['marketer.view','creative_tags.edit','coach.view','clients.impersonate']
  ELSE ARRAY['clients.view','clients.edit','clients.accounts','clients.create','clients.secrets','clients.impersonate','sync.run','overview.view','monitoring.view','messages.view','settings.tokens','coach.view','marketer.view','marketing_log.publish','creative_tags.edit','users.manage']
END`;

// Switches that had an audience, and the permission each also needed.
const SWITCHES = `(VALUES
  ('fulfillment_sheet','coach.view'), ('gmn_fulfillment','coach.view'), ('scorecard','coach.view'), ('scorecard_notes','coach.view'), ('forecast','coach.view'),
  ('client_check','clients.view'), ('notifications','clients.view'), ('seasonality','clients.view'), ('build_dashboard','clients.view'),
  ('tech_logs','monitoring.view'), ('message_logs','messages.view')) AS s(key, needs)`;

/** Each unconverted staff login with the list it should have. */
export const OLD_ACCESS_SQL = `
  WITH old AS (
    SELECT u.id, u.role, COALESCE(u.permissions, ${OLD_DEFAULTS}) AS base
      FROM users u WHERE u.role IN ('admin', 'coach', 'marketer') AND to_jsonb(u) ->> 'access_role' IS NULL
  ), open AS (
    SELECT o.id, CASE s.key WHEN 'message_logs' THEN 'messages.view' ELSE s.key END AS key
      FROM old o CROSS JOIN ${SWITCHES} JOIN coach_feature_flags f ON f.key = s.key
     WHERE s.needs = ANY(o.base) AND (f.audience = 'everyone' OR (f.audience = 'admins' AND o.role <> 'coach'))
  )
  SELECT o.id, ARRAY(
      SELECT b FROM unnest(o.base) b WHERE b <> 'messages.view'
      UNION SELECT key FROM open WHERE open.id = o.id AND (key <> 'scorecard_notes' OR EXISTS (SELECT 1 FROM open x WHERE x.id = o.id AND x.key = 'scorecard'))
      UNION SELECT 'revenue' FROM revenue_access r WHERE r.user_id = o.id AND 'coach.view' = ANY(o.base)
        AND (r.access = 'company' OR o.role = 'coach')
    ) AS perms
    FROM old o`;

let running: Promise<unknown> | null = null;

/** Converts every login still on the old setup. Safe to call any time: converted logins are left alone. */
export async function upgradeAccess(): Promise<void> {
  running ??= query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS access_role TEXT`).then(() => query(
    `UPDATE users u SET permissions = n.perms, access_role = 'custom' FROM (${OLD_ACCESS_SQL}) n WHERE n.id = u.id AND u.access_role IS NULL RETURNING u.email`))
    .then(rows => { if (rows.length) console.log(`[access] ${rows.length} staff login(s) moved to one list per person`); })
    .finally(() => { running = null; });
  await running;
}
