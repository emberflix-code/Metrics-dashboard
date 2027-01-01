// monday.com client for the agency's main client board. READ-ONLY by design:
// the stored token can also write, so this file only ever sends the fixed
// queries below, never a mutation. Login/password columns are never requested.
import { query } from './db';
import { decrypt } from './crypto';

const API_URL = 'https://api.monday.com/v2';
const API_VERSION = '2026-10';
/** "Marketing & Coaching Material". */
export const MONDAY_BOARD_ID = '3994169618';

export class MondayError extends Error {}

async function mondayQuery<T>(token: string, gql: string, variables: Record<string, unknown> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(API_URL, {
      method: 'POST',
      headers: { Authorization: token, 'Content-Type': 'application/json', 'API-Version': API_VERSION },
      body: JSON.stringify({ query: gql, variables }),
      cache: 'no-store',
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new MondayError('monday.com did not respond. Try again in a minute.');
  }
  if (res.status === 401 || res.status === 403) throw new MondayError('monday.com refused the token. Paste a new one in Admin → Settings → monday.com.');
  if (res.status === 429) throw new MondayError('monday.com is limiting requests right now. Try again in a minute.');
  const json = await res.json().catch(() => null) as { data?: T; errors?: { message?: string }[] } | null;
  if (!res.ok || !json || json.errors?.length || !json.data) {
    throw new MondayError(`monday.com: ${(json?.errors?.[0]?.message || `error ${res.status}`).slice(0, 200)}`);
  }
  return json.data;
}

/** The stored token, or null when none is set. */
export async function getMondayToken(): Promise<string | null> {
  const rows = await query<{ token_enc: string | null }>(`SELECT token_enc FROM agency_monday_token WHERE id = 1`);
  return rows[0]?.token_enc ? decrypt(rows[0].token_enc) : null;
}

/** Checks a token before it's saved: whose it is, and that it can open the client board. */
export async function verifyMondayToken(token: string): Promise<{ userName: string; accountName: string; boardName: string }> {
  const d = await mondayQuery<{ me: { name: string; account: { name: string } } | null; boards: { name: string }[] | null }>(
    token, `query ($b: [ID!]) { me { name account { name } } boards(ids: $b) { name } }`, { b: [MONDAY_BOARD_ID] });
  if (!d.me) throw new MondayError('monday.com refused the token.');
  if (!d.boards?.[0]) throw new MondayError(`This token belongs to ${d.me.name}, who can't open the “Marketing & Coaching Material” board.`);
  return { userName: d.me.name, accountName: d.me.account?.name || '', boardName: d.boards[0].name };
}

export interface MondayItem {
  id: string; name: string; updatedAt: string; groupId: string; groupTitle: string;
  /** The item's page on monday.com. */
  url: string;
  /** Column id → text. */
  v: Record<string, string>;
}
interface RawItem { id: string; name: string; url: string; updated_at: string; group: { id: string; title: string } | null; column_values: { id: string; text: string | null }[] }
interface RawPage { cursor: string | null; items: RawItem[] }

const ITEM = `cursor items { id name url updated_at group { id title } column_values(ids: $c) { id text } }`;
const toItem = (i: RawItem): MondayItem => ({
  id: i.id, name: i.name.trim(), url: i.url, updatedAt: i.updated_at, groupId: i.group?.id || '', groupTitle: i.group?.title || '',
  v: Object.fromEntries(i.column_values.map(c => [c.id, (c.text || '').trim()])),
});

async function drain(token: string, first: RawPage, columns: string[]): Promise<MondayItem[]> {
  const out = first.items.map(toItem);
  let cursor = first.cursor;
  while (cursor) {
    const d: { next_items_page: RawPage } = await mondayQuery(token, `query ($k: String!, $c: [String!]) { next_items_page(limit: 200, cursor: $k) { ${ITEM} } }`, { k: cursor, c: columns });
    out.push(...d.next_items_page.items.map(toItem));
    cursor = d.next_items_page.cursor;
  }
  return out;
}

/** Every item in the given board groups. */
export async function fetchGroupItems(token: string, groupIds: string[], columns: string[]): Promise<MondayItem[]> {
  const d = await mondayQuery<{ boards: { groups: { id: string; items_page: RawPage }[] }[] }>(
    token, `query ($b: [ID!], $g: [String], $c: [String!]) { boards(ids: $b) { groups(ids: $g) { id items_page(limit: 200) { ${ITEM} } } } }`,
    { b: [MONDAY_BOARD_ID], g: groupIds, c: columns });
  const groups = d.boards[0]?.groups || [];
  const missing = groupIds.filter(id => !groups.some(g => g.id === id));
  if (missing.length) throw new MondayError('A client group was removed or replaced on the monday board, so the active list can’t be read.');
  return (await Promise.all(groups.map(g => drain(token, g.items_page, columns)))).flat();
}

/** Items (any group) whose date column falls in [since, until]. */
export async function fetchItemsByDate(token: string, dateColumn: string, since: string, until: string, columns: string[]): Promise<MondayItem[]> {
  const d = await mondayQuery<{ boards: { items_page: RawPage }[] }>(
    token, `query ($b: [ID!], $q: ItemsQuery, $c: [String!]) { boards(ids: $b) { items_page(limit: 200, query_params: $q) { ${ITEM} } } }`,
    { b: [MONDAY_BOARD_ID], c: columns, q: { rules: [{ column_id: dateColumn, compare_value: [since, until], operator: 'between' }] } });
  return d.boards[0] ? drain(token, d.boards[0].items_page, columns) : [];
}

/** The board's checkbox columns (the launch checklist), in board order. */
export async function fetchCheckboxColumns(token: string): Promise<{ id: string; title: string }[]> {
  const d = await mondayQuery<{ boards: { columns: { id: string; title: string }[] }[] }>(
    token, `query ($b: [ID!]) { boards(ids: $b) { columns(types: [checkbox]) { id title } } }`, { b: [MONDAY_BOARD_ID] });
  return d.boards[0]?.columns || [];
}
