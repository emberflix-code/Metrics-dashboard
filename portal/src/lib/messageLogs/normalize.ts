// One GHL message -> one row. Pure, so it can be tested without GHL.
import type { Channel, MsgKind } from './shared';

export interface Msg {
  id: string; contactId: string; conversationId: string; channel: Channel; kind: MsgKind; userId: string; app: string;
  status: string; error: string; seconds: number | null; peer: string; text: string; closing: boolean; at: string;
}
type Json = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
/** GHL sends meta parts as objects or as JSON text. */
function part(meta: unknown, key: string): Json {
  let v: unknown = (meta as Json | undefined)?.[key];
  if (typeof v === 'string') try { v = JSON.parse(v); } catch { return {}; }
  return v && typeof v === 'object' ? v as Json : {};
}
const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', '#39': "'" };
export const plain = (html: string) => (/<[a-z!/][^>]*>/i.test(html)
  ? html.replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&(amp|lt|gt|quot|nbsp|#39);/g, (_, e: string) => ENTITY[e])
  : html).replace(/[ \t\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();

function channelOf(type: string): Channel {
  if (/CALL|VOICEMAIL/.test(type)) return 'call';
  if (/EMAIL/.test(type)) return 'email';
  if (/INSTAGRAM/.test(type)) return 'instagram';
  if (/FACEBOOK/.test(type)) return 'facebook';
  if (/SMS/.test(type)) return 'sms';
  return 'other';
}

const STOP = /^(stop|stopall|unsubscribe|cancel|end|quit|opt ?out|remove me|please stop|stop texting( me)?)$/;
const ACK = /^((ok|okay|k|kk|thanks|thank you|thanks? (so|very) much|thank you (so|very) much|ty|thx|got it|sounds good|will do|perfect|great|awesome|cool|no problem|np|you too|no thanks|no thank you|not interested)( |$))+$/;
/** The lead's message ends the conversation: opted out, a reaction, or just thanks. Nobody owes a reply. */
export function isClosing(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (/^(liked|loved|laughed at|emphasized|disliked|reacted .{1,8} to)\s+["“]/i.test(t)) return true;
  const words = t.toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9\u00c0-\u024f\u0370-\u1fff\u3040-\u9fff]+/g, ' ').trim();
  return words === '' ? !/\?/.test(t) : STOP.test(words) || ACK.test(words);
}

export const answeredCall = (status: string) => status === 'completed' || status === 'answered';

export function normalize(m: Json): Msg | null {
  const id = str(m.id), at = str(m.dateAdded), type = str(m.messageType);
  if (!id || !at || Number.isNaN(Date.parse(at)) || !str(m.contactId) || /ACTIVITY/.test(type)) return null;
  const inbound = str(m.direction) === 'inbound', source = str(m.source), userId = str(m.userId), channel = channelOf(type);
  // A bulk send or a workflow can carry the contact owner's id, so the source decides first.
  const kind: MsgKind = inbound ? 'received'
    : source === 'bulk_actions' || source === 'campaign' ? 'bulk'
      : source === 'workflow' || /CAMPAIGN/.test(type) ? 'auto'
        : source === 'api' || source === 'ai' || (!userId && source !== 'app' && source !== 'mobile') ? 'app' : 'person';
  const call = part(m.meta, 'call');
  const secs = call.duration == null ? null : Number(call.duration);
  const body = plain(str(m.body)), subject = str(m.subject);
  const text = channel === 'email' ? [subject, body].filter(Boolean).join(': ') : body;
  const files = Array.isArray(m.attachments) ? m.attachments.length : 0;
  return {
    id, at, contactId: str(m.contactId), conversationId: str(m.conversationId), channel, kind, userId,
    app: source === 'ai' ? 'GHL AI' : str(part(m.meta, 'marketplace').appName).slice(0, 80),
    status: (channel === 'call' ? str(call.status) || str(m.status) : str(m.status)).slice(0, 40), error: str(m.error).slice(0, 200),
    seconds: secs !== null && Number.isFinite(secs) ? Math.max(0, Math.round(secs)) : null,
    peer: str(inbound ? m.from : m.to).slice(0, 120),
    text: text || (channel !== 'call' && files ? `(${files} attachment${files === 1 ? '' : 's'})` : ''),
    closing: inbound && channel !== 'call' && isClosing(channel === 'email' ? body : text),
  };
}
