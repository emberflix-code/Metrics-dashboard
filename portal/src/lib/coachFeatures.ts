// Coach board feature switches (Admin → Settings → Coach board features).
// Only superadmins (SUPERADMIN_EMAILS) can change them. Each feature has an
// audience; the server checks it on every page and API call, so hiding is
// not just cosmetic. Stored in coach_feature_flags (migration 065); a
// feature with no row uses its default.
import type { Session } from 'next-auth';
import { query } from '@/lib/db';
import { isSuperadmin } from '@/lib/staffAuth';
import { AUDIENCES, COACH_FEATURES, FEATURE_KEYS, type Audience, type CoachFeature } from '@/lib/coachFeatureList';

export { AUDIENCES, AUDIENCE_LABEL, COACH_FEATURES, FEATURE_KEYS, type Audience, type CoachFeature } from '@/lib/coachFeatureList';

// Until a superadmin opens them up, new features are theirs to try first.
const DEFAULT_AUDIENCE: Audience = 'superadmin';

export interface FeatureSetting { key: CoachFeature; audience: Audience; updatedBy: string; updatedAt: string | null }

export async function getFeatureSettings(): Promise<FeatureSetting[]> {
  const rows = await query<{ key: string; audience: string; updated_by: string; updated_at: Date }>(
    `SELECT key, audience, updated_by, updated_at FROM coach_feature_flags`).catch(() => []);
  const byKey = new Map(rows.map(r => [r.key, r]));
  return FEATURE_KEYS.map(key => {
    const r = byKey.get(key);
    const audience = r && (AUDIENCES as readonly string[]).includes(r.audience) ? r.audience as Audience : DEFAULT_AUDIENCE;
    return { key, audience, updatedBy: r?.updated_by ?? '', updatedAt: r ? r.updated_at.toISOString() : null };
  });
}

export async function setFeatureAudience(key: CoachFeature, audience: Audience, by: string): Promise<void> {
  await query(
    `INSERT INTO coach_feature_flags (key, audience, updated_by, updated_at) VALUES ($1, $2, $3, NOW())
     ON CONFLICT (key) DO UPDATE SET audience = EXCLUDED.audience, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [key, audience, by]);
}

export type CoachFeatures = Record<CoachFeature, boolean>;

/**
 * Which features this coach-board session gets. isAdmin = any non-coach staff
 * login with board access (CoachContext.isAdmin). A superadmin "viewing as"
 * someone keeps superadmin-only features, so they can preview them as that
 * coach.
 */
export async function coachFeaturesFor(session: Session, isAdmin: boolean): Promise<CoachFeatures> {
  const settings = await getFeatureSettings();
  const superadmin = isSuperadmin(session.user.email) || isSuperadmin(session.user.impersonatedBy?.email);
  const allowed = (a: Audience) => a === 'everyone' || (a === 'admins' && (isAdmin || superadmin)) || (a === 'superadmin' && superadmin);
  const out = {} as CoachFeatures;
  for (const s of settings) out[s.key] = allowed(s.audience);
  for (const key of FEATURE_KEYS) {
    const req = COACH_FEATURES[key].requires;
    if (req && !out[req]) out[key] = false;
  }
  return out;
}
