// Who is calling the Claude connector (/api/mcp), from "Authorization: Bearer …":
//   - an access token from the connector's sign-in (./oauth.ts): each person
//     connects Claude with their own dashboard login, or
//   - the pilot key: MCP_TEST_KEY (32+ characters), acting as the staff login
//     MCP_TEST_EMAIL. Off when either is missing.
// The login's role, permissions, disabled flag and feature access are re-read
// on every request, so Claude never sees more than that person sees in the app.
import { createHash, timingSafeEqual } from 'crypto';
import { query } from '@/lib/db';
import { can, loadStaff, type Staff } from '@/lib/staffAuth';
import { featuresFor, type Features } from '@/lib/features';
import type { ClientScope } from '@/lib/coach/scope';
import { accessTokenUser } from './oauth';

const MIN_KEY_LENGTH = 32;

export interface McpViewer {
  staff: Staff;
  /** Same client scoping as the coach board: coaches see their own clubs, other staff see all. */
  scope: ClientScope;
  features: Features;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest();

/** The user id behind the pilot key, or null when `sent` isn't the key. */
async function pilotUser(sent: string): Promise<string | null> {
  const key = (process.env.MCP_TEST_KEY || '').trim();
  const email = (process.env.MCP_TEST_EMAIL || '').trim();
  if (key.length < MIN_KEY_LENGTH || !email || !timingSafeEqual(sha256(sent), sha256(key))) return null;
  const [user] = await query<{ id: string }>(`SELECT id FROM users WHERE lower(email) = lower($1)`, [email]);
  return user?.id ?? null;
}

/** What a login sees through Claude, or null (client login, disabled, or no page the connector could read). */
export async function viewerFor(userId: string | null): Promise<McpViewer | null> {
  const staff = await loadStaff(userId);
  if (!staff || !can(staff, ['coach.view', 'marketer.view'])) return null;
  const isCoach = staff.role === 'coach';
  return {
    staff,
    scope: { isAdmin: !isCoach, coachName: isCoach ? staff.coachName : '' },
    features: await featuresFor({ email: staff.email, isAdmin: !isCoach }),
  };
}

/** The login behind the request, or null (no token, a wrong or expired one, or no access). */
export async function mcpViewer(req: Request): Promise<McpViewer | null> {
  const sent = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.get('authorization') || '')?.[1];
  if (!sent) return null;
  return viewerFor((await pilotUser(sent)) ?? (await accessTokenUser(sent)));
}
