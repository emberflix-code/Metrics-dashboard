// Addresses we already hold for a client, offered on the coach board. A
// suggestion never receives mail until a coach accepts it as main or CC.
import { decrypt } from '../crypto';
import { query } from '../db';
import { deliveryAddress, getEmailSettings } from '../mailer';

export interface EmailSuggestion { email: string; label: string; as: 'main' | 'cc' }

const AGENCY_DOMAIN = /@(.+\.)?gym-members-now\.(com|info)$/;

/** One sheet/GHL cell can hold several addresses. Skips our own and made-up ones. */
function addresses(raw: string | null | undefined, blockedDomains: string): string[] {
  const found = (raw || '').toLowerCase().match(/[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}/g) ?? [];
  return found.filter(e => !AGENCY_DOMAIN.test(e) && 'to' in deliveryAddress(e, null, blockedDomains));
}

function dedupe(list: EmailSuggestion[]): EmailSuggestion[] {
  const seen = new Set<string>();
  return list.filter(s => !seen.has(s.email) && !!seen.add(s.email));
}

/** From the marketing sheet's owner and gym emails (clients.owner_email / gym_email). */
export function sheetSuggestions(ownerEmail: string, gymEmail: string, blockedDomains: string): EmailSuggestion[] {
  return dedupe([
    ...addresses(ownerEmail, blockedDomains).map((email, i) => ({ email, label: 'Owner', as: i === 0 ? 'main' as const : 'cc' as const })),
    ...addresses(gymEmail, blockedDomains).map(email => ({ email, label: 'Gym', as: 'cc' as const })),
  ]);
}

/** Sheet emails plus, live from GHL, the business email and the user named like the owner. */
export async function allSuggestions(clientId: string): Promise<EmailSuggestion[]> {
  const [c] = await query<{ owner: string; owner_email: string | null; gym_email: string | null; token: string; loc: string }>(
    `SELECT c.client_contact_name AS owner, c.owner_email, c.gym_email,
            c.ghl_token_enc AS token, c.ghl_location_id AS loc FROM clients c WHERE c.id = $1`, [clientId]);
  if (!c) return [];
  const { blockedDomains } = await getEmailSettings();
  const sheet = sheetSuggestions(c.owner_email || '', c.gym_email || '', blockedDomains);
  return dedupe([...sheet, ...await ghlSuggestions(c, blockedDomains)]);
}

async function ghlSuggestions(c: { owner: string; token: string; loc: string }, blockedDomains: string): Promise<EmailSuggestion[]> {
  if (!c.token || !c.loc) return [];
  try {
    const headers = { Authorization: `Bearer ${decrypt(c.token)}`, Version: '2021-07-28' };
    const get = async (path: string) => {
      const res = await fetch(`https://services.leadconnectorhq.com${path}`, { headers, signal: AbortSignal.timeout(8000) });
      return res.ok ? res.json() : {};
    };
    const id = encodeURIComponent(c.loc);
    const [loc, users] = await Promise.all([get(`/locations/${id}`), get(`/users/?locationId=${id}`)]) as [
      { location?: { email?: string; business?: { email?: string } } }, { users?: { name?: string; email?: string; deleted?: boolean }[] }];
    // First name plus any other name word, so "Trent Joynt" never matches another Trent.
    const [first, ...rest] = (c.owner || '').toLowerCase().split(/[\s,&/]+/).filter(w => w.length > 2 && w !== 'and');
    const isOwner = (n: string) => { const words = n.toLowerCase().split(/\s+/); return !!first && words.includes(first) && rest.some(w => words.includes(w)); };
    return [
      ...(users.users ?? []).filter(u => !u.deleted && isOwner(u.name || '')).flatMap(u => addresses(u.email, blockedDomains)).map(email => ({ email, label: 'Owner in GHL', as: 'main' as const })),
      ...[loc.location?.email, loc.location?.business?.email].flatMap(e => addresses(e, blockedDomains)).map(email => ({ email, label: 'GHL business email', as: 'cc' as const })),
    ];
  } catch (e) {
    console.warn('[email suggestions] GHL lookup failed', (e as Error).message);
    return [];
  }
}
