// Feature access (Admin → Settings → Feature access): who sees each new
// feature. Only superadmins (SUPERADMIN_EMAILS) can change it. The server
// checks it on every page and API call, so hiding is not just cosmetic.
// Stored in coach_feature_flags (migration 065; the name predates the merge,
// it holds every feature). A feature with no row uses its default.
import type { Session } from 'next-auth';
import { query } from '@/lib/db';
import { isSuperadmin } from '@/lib/staffAuth';
import { AUDIENCES, FEATURES, FEATURE_KEYS, type Audience, type Feature } from '@/lib/featureList';

export { AUDIENCES, AUDIENCE_LABEL, FEATURES, FEATURE_KEYS, type Audience, type Feature } from '@/lib/featureList';

// Until a superadmin opens them up, new features are theirs to try first.
const DEFAULT_AUDIENCE: Audience = 'superadmin';

export interface FeatureSetting { key: Feature; audience: Audience; updatedBy: string; updatedAt: string | null }

type Row = { key: string; audience: string; updated_by: string; updated_at: Date };

export async function getFeatureSettings(): Promise<FeatureSetting[]> {
  const rows = await query<Row>(`SELECT key, audience, updated_by, updated_at FROM coach_feature_flags`).catch(() => [] as Row[]);
  const byKey = new Map(rows.map(r => [r.key, r]));
  // The Fulfillment sheet had its own on/off switch (staff_features) before the
  // merge: until it is set here, on = everyone, off = superadmins only.
  if (!byKey.has('fulfillment_sheet')) {
    const [old] = await query<{ enabled: boolean; updated_by: string; updated_at: Date }>(
      `SELECT enabled, updated_by, updated_at FROM staff_features WHERE key = 'fulfillment_sheet'`).catch(() => []);
    if (old) byKey.set('fulfillment_sheet', { key: 'fulfillment_sheet', audience: old.enabled ? 'everyone' : 'superadmin', updated_by: old.updated_by, updated_at: old.updated_at });
  }
  return FEATURE_KEYS.map(key => {
    const r = byKey.get(key);
    const audience = r && (AUDIENCES as readonly string[]).includes(r.audience) ? r.audience as Audience : DEFAULT_AUDIENCE;
    return { key, audience, updatedBy: r?.updated_by ?? '', updatedAt: r ? r.updated_at.toISOString() : null };
  });
}

export async function setFeatureAudience(key: Feature, audience: Audience, by: string): Promise<void> {
  await query(
    `INSERT INTO coach_feature_flags (key, audience, updated_by, updated_at) VALUES ($1, $2, $3, NOW())
     ON CONFLICT (key) DO UPDATE SET audience = EXCLUDED.audience, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [key, audience, by]);
}

export type Features = Record<Feature, boolean>;

export interface FeatureViewer {
  email: string | null | undefined;
  /** "View as": the superadmin behind the session keeps superadmin-only features, to preview them. */
  impersonatorEmail?: string | null;
  /** Any staff login that isn't a coach (CoachContext.isAdmin; true on admin pages). */
  isAdmin: boolean;
}

/** Every feature, resolved for this viewer. */
export async function featuresFor(viewer: FeatureViewer): Promise<Features> {
  const settings = await getFeatureSettings();
  const superadmin = isSuperadmin(viewer.email) || isSuperadmin(viewer.impersonatorEmail);
  const allowed = (a: Audience) => a === 'everyone' || (a === 'admins' && (viewer.isAdmin || superadmin)) || (a === 'superadmin' && superadmin);
  const out = {} as Features;
  for (const s of settings) out[s.key] = allowed(s.audience);
  for (const key of FEATURE_KEYS) {
    const req = FEATURES[key].requires;
    if (req && !out[req]) out[key] = false;
  }
  return out;
}

export async function canSee(key: Feature, viewer: FeatureViewer): Promise<boolean> {
  return (await featuresFor(viewer))[key];
}

/** Coach board sessions (CoachContext). */
export function coachFeaturesFor(session: Session, isAdmin: boolean): Promise<Features> {
  return featuresFor({ email: session.user.email, impersonatorEmail: session.user.impersonatedBy?.email, isAdmin });
}
