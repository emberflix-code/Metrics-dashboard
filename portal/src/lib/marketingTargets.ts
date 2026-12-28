// What Marketing logs notes, QA checks and QA issues attach to: a whole client or
// one campaign, on one ET day. Never a single change. Plain module (client + server).

/** A bundle's changes with no campaign (library uploads, account settings). */
export const NO_CAMPAIGN = 'none';
/** The whole client rather than one campaign. */
export const WHOLE_CLIENT = '';
export const TARGET_RE = /^(\d{1,30}|none)?$/;

export const campaignKeyOf = (r: { campaignId: string | null }): string => r.campaignId || NO_CAMPAIGN;
export const etDay = (iso: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));

/** Campaign notes follow the campaign whichever client (or rollup) it is viewed under. */
export const noteKey = (scope: { clientId: string } | { campaignId: string }, day: string): string =>
  `${'clientId' in scope ? `client:${scope.clientId}` : `campaign:${scope.campaignId}`}|${day}`;
export interface LogNote { note: string; by: string }

/** A campaign that still needs someone to look. */
export const needsCheck = (c: { status: string }): boolean => c.status === 'todo' || c.status === 'recheck';

/** Changes per campaign, in the order given (newest first). */
export function byCampaign<T extends { campaignId: string | null; campaignName: string | null }>(rows: T[]): { id: string; name: string; rows: T[] }[] {
  const m = new Map<string, { id: string; name: string; rows: T[] }>();
  for (const r of rows) {
    const id = campaignKeyOf(r);
    const g = m.get(id) ?? { id, name: id === NO_CAMPAIGN ? 'No campaign (library or account)' : r.campaignName || `Campaign ${id}`, rows: [] };
    g.rows.push(r); m.set(id, g);
  }
  return Array.from(m.values()).sort((a, b) => Number(a.id === NO_CAMPAIGN) - Number(b.id === NO_CAMPAIGN));
}
