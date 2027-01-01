// What a login sees on Revenue and Coach's Weekly Scorecard ("Revenue" in
// Users & Access): coaches their own clients only, everyone else the company.
// Checked on the server for every page and API call.
import { can, type Staff } from '../staffAuth';
import type { RevenueScope } from './view';

/** What this login may see, or null for nothing. */
export function revenueScope(staff: Staff | null | undefined): RevenueScope | null {
  if (!staff || !can(staff, 'coach.view') || !can(staff, 'revenue')) return null;
  if (staff.role !== 'coach') return { kind: 'company' };
  return staff.coachName ? { kind: 'coach', coach: staff.coachName } : null;
}
