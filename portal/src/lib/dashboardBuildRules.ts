// Build dashboard rules shared by the page and the server. Pure: no db, no network.
export const DETAIL_LABEL = {
  marketing_type: 'Marketing type', offer: 'Offer', offer_details: 'Offer details', launch_date: 'Launch date', coach_name: 'Coach',
  monthly_ad_budget: 'Monthly ad budget', client_contact_name: 'Client contact', location_address: 'Location address',
  owner_email: 'Owner email', owner_phone: 'Owner phone', gym_email: 'Gym email', gym_phone: 'Gym phone',
  sheet_retainer: 'Retainer', next_invoice_amount: 'Next ad-spend invoice', next_invoice_date: 'Next invoice date',
} as const;
export type DetailKey = keyof typeof DETAIL_LABEL;
export type Details = Record<DetailKey, string>;
export const DETAIL_KEYS = Object.keys(DETAIL_LABEL) as DetailKey[];
export const DATE_KEYS: DetailKey[] = ['launch_date', 'next_invoice_date'];
export const MONEY_KEYS: DetailKey[] = ['monthly_ad_budget', 'sheet_retainer', 'next_invoice_amount'];

/** Same value written differently (phone format, $1,500 vs 1500, spacing, case) isn't a change. */
export function sameDetail(key: DetailKey, a: string, b: string): boolean {
  if (MONEY_KEYS.includes(key)) return a.trim() !== '' && b.trim() !== '' && Number(a.replace(/[$,\s]/g, '')) === Number(b.replace(/[$,\s]/g, ''));
  if (/phone/.test(key)) { const d = (s: string) => s.replace(/\D/g, '').slice(-10); return d(a) === d(b); }
  if (key === 'coach_name') { const l = (s: string) => s.toLowerCase().split(',').map(x => x.trim()).filter(Boolean).sort().join(); return l(a) === l(b); }
  const n = (s: string) => s.toLowerCase().replace(/[\s,]+/g, ' ').trim();
  return n(a) === n(b);
}

const STATE = /[,\s]+(al|ak|az|ar|ca|co|ct|dc|de|fl|ga|hi|id|il|in|ia|ks|ky|la|me|md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nc|nd|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|vt|va|wa|wv|wi|wy|bc|ab|sk|mb|on|qc|ns|nb|canada)\.?$/i;
const strip = (s: string) => { let t = s.trim(); while (STATE.test(t)) t = t.replace(STATE, ''); return t; };

/** alloytowson@gmn.com, afsealbeach@gmn.com, f45savage@gmn.com: the logins used so far. */
export function suggestLogin(name: string): string {
  const s = strip(name).toLowerCase().replace(/personal training|dance studio/g, ' ').replace(/^\s*anytime fitness/, 'af').replace(/[^a-z0-9]/g, '');
  return s ? `${s.slice(0, 50)}@gmn.com` : '';
}

/** Campaign name part each brand uses. A person checks it against the campaigns it matches. */
export function suggestFilter(name: string, afNumber: string): string {
  const alloy = name.match(/^\s*alloy(?:\s+personal\s+training)?[\s-]+(.+)$/i);
  if (alloy) return `Alloy Training ${alloy[1].trim()}`;
  const n = afNumber.replace(/\D/g, '');
  if (/^\s*anytime fitness/i.test(name)) return n ? `#${n}|AF${n}` : strip(name).replace(/^\s*anytime fitness[\s-]*/i, '');
  return strip(name).replace(/\s*-\s*/g, ' ').replace(/\s+/g, ' ');
}

/** Location ID from a pasted GHL link, or the ID itself. '' when it's neither. */
export function ghlLocationId(input: string): string {
  const s = input.trim();
  const m = s.match(/\/location\/([A-Za-z0-9]{15,30})(?:[/?#]|$)/);
  return m ? m[1] : /^[A-Za-z0-9]{15,30}$/.test(s) ? s : '';
}
export const ghlIntegrationsUrl = (locationId: string) => `https://app.gohighlevel.com/v2/location/${locationId}/settings/private-integrations`;

/** Do two names share a distinctive word? GHL's location name vs the client's. */
export function namesLookRelated(a: string, b: string): boolean {
  const generic = new Set('alloy personal training anytime fitness gym club studio dance the and f45 llc inc'.split(' '));
  const w = (s: string) => strip(s).toLowerCase().split(/[^a-z0-9]+/).filter(x => x.length > 2 && !generic.has(x));
  const mine = new Set(w(a));
  // “North Pointe” vs “NorthPointe”.
  const joined = w(a).join('');
  return w(b).some(x => mine.has(x)) || (joined.length > 4 && w(b).join('').includes(joined));
}
