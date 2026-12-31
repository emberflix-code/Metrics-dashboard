// Who is calling the Claude connector (/api/mcp). Pilot sign-in: one private
// key that stands for one staff login, set in the environment:
//   MCP_TEST_KEY    the key (32+ characters), sent as "Authorization: Bearer <key>"
//   MCP_TEST_EMAIL  the staff login it acts as
// Without both, the connector is off (404). The login's role, permissions,
// disabled flag and feature access are re-read on every request, so the key can
// never see more than that person sees in the app. Per-person sign-in (OAuth)
// replaces this before the team uses it.
import { createHash, timingSafeEqual } from 'crypto';
import { query } from '@/lib/db';
import { can, loadStaff, type Staff } from '@/lib/staffAuth';
import { featuresFor, type Features } from '@/lib/features';
import type { ClientScope } from '@/lib/coach/scope';

const MIN_KEY_LENGTH = 32;

export interface McpViewer {
  staff: Staff;
  /** Same client scoping as the coach board: coaches see their own clubs, other staff see all. */
  scope: ClientScope;
  features: Features;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest();

function config(): { key: string; email: string } | null {
  const key = (process.env.MCP_TEST_KEY || '').trim();
  const email = (process.env.MCP_TEST_EMAIL || '').trim();
  return key.length >= MIN_KEY_LENGTH && email ? { key, email } : null;
}

export function mcpEnabled(): boolean {
  return config() !== null;
}

/** The staff login behind the request's key, or null (wrong key, login missing/disabled, or no page it could read). */
export async function mcpViewer(req: Request): Promise<McpViewer | null> {
  const cfg = config();
  const sent = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.get('authorization') || '')?.[1];
  if (!cfg || !sent || !timingSafeEqual(sha256(sent), sha256(cfg.key))) return null;
  const [user] = await query<{ id: string }>(`SELECT id FROM users WHERE lower(email) = lower($1)`, [cfg.email]);
  const staff = await loadStaff(user?.id);
  if (!staff || !can(staff, ['coach.view', 'marketer.view'])) return null;
  const isCoach = staff.role === 'coach';
  return {
    staff,
    scope: { isAdmin: !isCoach, coachName: isCoach ? staff.coachName : '' },
    features: await featuresFor({ email: staff.email, isAdmin: !isCoach }),
  };
}
