// Reply times and first contact, from messages in time order. Pure.
import { answeredCall } from './normalize';

export interface Ev { locationId: string; contactId: string; at: number; channel: string; kind: 'person' | 'app' | 'received'; userId: string; status: string; closing: boolean }
export interface Reply { locationId: string; userId: string; minutes: number }

/** The lead reached out and someone may owe a reply: a message, or a call nobody picked up. */
export const needsReply = (e: Ev) => e.kind === 'received' && !e.closing && !(e.channel === 'call' && answeredCall(e.status));
/** Someone spoke to the lead: a text or call by a person or an assistant, or a call from the lead that was picked up. */
export const isReply = (e: Ev) => e.kind !== 'received' || (e.channel === 'call' && answeredCall(e.status));

/** Events sorted by location, contact, time. One reply per stretch of unanswered messages, timed from the first of them. */
export function replies(events: Ev[]): Reply[] {
  const out: Reply[] = [];
  let key = '', waitingSince: number | null = null;
  for (const e of events) {
    const k = `${e.locationId}|${e.contactId}`;
    if (k !== key) { key = k; waitingSince = null; }
    if (needsReply(e)) waitingSince ??= e.at;
    else if (isReply(e)) {
      if (waitingSince !== null) out.push({ locationId: e.locationId, userId: e.userId, minutes: (e.at - waitingSince) / 60_000 });
      waitingSince = null;
    } else waitingSince = null; // "thanks", a reaction or an opt-out: nobody owes a reply
  }
  return out;
}

/** Minutes from a lead arriving to the first time someone reached or spoke to them; null when nobody has. */
export function firstContact(leadAt: number, events: Ev[] | undefined): number | null {
  // GHL can stamp the contact a moment after a call that created it.
  const e = events?.find(x => x.at >= leadAt - 5 * 60_000 && isReply(x));
  return e ? Math.max(0, (e.at - leadAt) / 60_000) : null;
}

export function median(v: number[]): number | null {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
