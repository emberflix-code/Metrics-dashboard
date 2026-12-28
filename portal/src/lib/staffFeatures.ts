// New staff pages stay superadmin-only until a superadmin turns them on for
// the team (Admin → Settings). No row, or a failed read, means off.
import { query } from './db';
import { isSuperadmin } from './staffAuth';

export type StaffFeature = 'fulfillment_sheet';

export async function featureEnabled(key: StaffFeature): Promise<boolean> {
  try {
    const [r] = await query<{ enabled: boolean }>(`SELECT enabled FROM staff_features WHERE key = $1`, [key]);
    return r?.enabled === true;
  } catch (err) {
    console.error('[staff features] read failed', err instanceof Error ? err.message : err);
    return false;
  }
}

/** On top of the page's own permission: superadmins always, everyone else only once it's on. */
export async function canSeeFeature(key: StaffFeature, email: string | null | undefined): Promise<boolean> {
  return isSuperadmin(email) || featureEnabled(key);
}
