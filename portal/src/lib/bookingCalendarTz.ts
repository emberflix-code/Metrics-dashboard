// GHL location timezone for booking counts (lib/bookingCalendarDetect.ts):
// the location's own setting via the stored PIT, else null (callers fall back).
import { decrypt } from './crypto';
import { getGhlLocationTimezone } from './ghl';
import type { BookingCalendarClientRow } from './bookingCalendarDetect';

export async function bookingTimezone(c: BookingCalendarClientRow): Promise<string | null> {
  if (!c.ghl_token_enc || !c.ghl_location_id) return null;
  let token = '';
  try { token = decrypt(c.ghl_token_enc); } catch { return null; }
  return getGhlLocationTimezone(token, c.ghl_location_id);
}
