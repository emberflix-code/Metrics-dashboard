// Messaging logs: channels, labels and row types. Client-safe (no server imports).
export const CHANNELS = ['sms', 'call', 'email', 'instagram', 'facebook', 'other'] as const;
export type Channel = typeof CHANNELS[number];
export const CHANNEL_LABEL: Record<Channel, string> = { sms: 'Texts', call: 'Calls', email: 'Emails', instagram: 'Instagram', facebook: 'Facebook', other: 'Other' };

/** received: from the contact (a lead or a member). The rest say who or what sent it. */
export const KINDS = ['person', 'received', 'app', 'bulk', 'auto'] as const;
export type MsgKind = typeof KINDS[number];
export const KIND_LABEL: Record<MsgKind, string> = { person: 'Sent by a person', received: 'Received', app: 'Sent by another app or AI', bulk: 'Bulk sends', auto: 'Automatic' };
/** What the page opens with: real conversations, without workflow and bulk sends. */
export const DEFAULT_KINDS: MsgKind[] = ['person', 'received', 'app'];

export interface MsgRow {
  id: string; at: string; contactId: string; contact: string; conversationId: string; channel: Channel; kind: MsgKind;
  by: string; team: boolean; app: string; status: string; error: string; seconds: number | null; text: string;
}
export interface PersonCount { id: string; name: string; team: boolean; texts: number; calls: number; seconds: number; other: number; clubs: number }
export interface MsgGroup {
  day: string; locationId: string; clientId: string | null; club: string; total: number; first: string; last: string;
  channels: Partial<Record<Channel, number>>; received: number; seconds: number; people: string[];
}
export interface MsgStatus { running: boolean; lastFinishedAt: string | null; clubs: number; failed: { club: string; error: string }[]; since: string | null; keepDays: number }
export interface MsgSummary {
  groups: MsgGroup[]; people: PersonCount[]; kinds: Partial<Record<MsgKind, number>>; channels: Partial<Record<Channel, number>>;
  status: MsgStatus; clubs: { id: string; name: string }[]; senders: { id: string; name: string; team: boolean }[];
}
export interface WaitingRow {
  locationId: string; clientId: string | null; club: string; contactId: string; contact: string; conversationId: string; channel: Channel;
  text: string; missedCall: boolean; count: number; at: string; adLead: boolean;
}
export interface ClubScore {
  locationId: string; clientId: string | null; club: string; newLeads: number; contacted: number; firstMin: number | null;
  received: number; replies: number; replyMin: number | null; texts: number; calls: number; seconds: number; waiting: number;
}
export interface PersonScore { id: string; name: string; team: boolean; clubs: number; texts: number; calls: number; answered: number; seconds: number; other: number; replies: number; replyMin: number | null }
export interface MsgScores { clubs: ClubScore[]; people: PersonScore[]; all: { newLeads: number; contacted: number; firstMin: number | null; replies: number; replyMin: number | null; waiting: number } }
export interface Thread { live: boolean; messages: MsgRow[] }
