// Marketing log reads and decisions (staff side) plus the approved-only view a
// client may see. Events come from lib/metaActivity.ts.
//
// Client attribution happens at read time, with the dashboards' own rules:
//   1. the change's campaign in marketer_campaign_client (primary client for the
//      "Client" column; every match counts for a client filter, so rollups see
//      their clubs);
//   2. campaigns the entity cache doesn't know (deleted / never-delivered
//      builds): the campaign NAME against each client's campaign_filter on that
//      account, same primary tie-breaks as marketerScope.refreshCampaignAttribution;
//   3. no campaign (account-level changes): the account's only active non-rollup client.
//
// Visibility rule (2026-12-23): staff-only. A client sees a change only when an
// admin approved it (meta_activity_client_view.decision = 'approved', with the
// client wording) AND the client's show_marketing_changes switch is on.
import crypto from 'crypto';
import { clubOf, etDay, isOmega, noteKey, OMEGA, type LogNote } from './marketingTargets';
import { query } from './db';
import { matchesCampaignFilter } from './meta';
import { loadMarketerScope, type MarketerClient } from './marketerScope';
import { formatActivity, RULE_ACTOR, type ChangeCategory } from './metaActivityFormat';
import { flagChanges, type ChangeFlag, type FlagContext } from './metaActivityFlags';
import { creativeIdsFromExtra, type CreativeSnapshot } from './metaCreativeDiff';

const MAX_ROWS = 20000;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function todayEt(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}

/** Log ranges include today (changes, unlike results, are final as soon as they happen). Agency (ET) days. */
export function logRange(preset: string | null, since: string | null, until: string | null): { preset: string; since: string; until: string } {
  const today = todayEt();
  if (preset === 'custom' && since && until && ISO.test(since) && ISO.test(until)) return { preset, since, until };
  if (preset === 'today') return { preset, since: today, until: today };
  if (preset === 'yesterday') { const y = addDays(today, -1); return { preset, since: y, until: y }; }
  if (preset === 'this_month') return { preset, since: `${today.slice(0, 8)}01`, until: today };
  if (preset === 'last_month') {
    const end = addDays(`${today.slice(0, 8)}01`, -1);
    return { preset, since: `${end.slice(0, 8)}01`, until: end };
  }
  const days = Math.max(1, Math.min(730, Number(preset) || 7));
  return { preset: String(days), since: addDays(today, -(days - 1)), until: today };
}


export interface LogViewer { userId: string; seeAll: boolean; canPublish: boolean; /** Superadmins still see tags they hid (collapsed, with Unhide); nobody else does. */ superadmin?: boolean }

export interface LogFilters {
  since: string; until: string; // YYYY-MM-DD, inclusive, agency (ET) days
  clientId?: string;
  /** A staff user id (their linked Meta people), 'actor:<id>' for one Meta person, 'name:<Meta name>' (all of a person's per-business IDs), or 'unlinked'. */
  marketer?: string;
  accountId?: string;
  categories?: ChangeCategory[];
  search?: string;
  includeMinor?: boolean;
  /** Only changes on clients with the switch on that nobody has decided on yet. */
  toReview?: boolean;
}

export interface LogRow {
  accountId: string; eventKey: string; time: string; eventType: string;
  actorId: string; actorName: string; app: string;
  marketerUserId: string | null; marketerEmail: string | null; actorKind: string;
  level: string; objectName: string; campaignId: string | null; campaignName: string | null;
  category: ChangeCategory; text: string; minor: boolean; suggestedClientText: string;
  clientId: string | null; clientName: string | null; clientShows: boolean;
  /** What notes and QA hang on: the client, or for changes no client matches the club its campaign names (else the ad account). */
  scopeId: string; scopeName: string;
  decision: 'approved' | 'internal' | null; clientText: string | null; decidedBy: string | null;
  /** Possible mistakes (lib/metaActivityFlags.ts). */
  flags: ChangeFlag[];
}

export interface LogResult {
  rows: LogRow[];
  /** Notes on the clients / campaigns in range, by noteKey(). */
  notes: Record<string, LogNote>;
  truncated: boolean;
  /** Changes per marketer and category (non-minor) in the filtered set. */
  /** `filter` = the marketer filter value that shows only this person (their login, or their Meta name). */
  summary: { marketer: string; filter: string; total: number; byCategory: Partial<Record<ChangeCategory, number>> }[];
  restrictedToOwn: boolean;
  ownActorCount: number;
}

interface Decided { client_id: string; decision: string; client_text: string; decided_email: string }
interface DbRow {
  account_id: string; event_key: string; event_time: string; event_type: string; translated_event_type: string;
  actor_id: string; actor_name: string; application_name: string; object_type: string; object_id: string; object_name: string;
  campaign_id: string | null; campaign_name: string | null; extra_data: unknown;
  user_id: string | null; user_email: string | null; kind: string | null;
  decisions: Decided[] | null;
}

// ── Attribution ─────────────────────────────────────────────────────────────

function matchSpecificity(name: string, campaignFilter: string): number {
  if (!campaignFilter) return 0;
  const hay = name.toLowerCase();
  let best = 0;
  for (const seg of campaignFilter.split('|')) {
    const s = seg.trim();
    if (!s || s.startsWith('unfiltered:')) continue;
    if (hay.includes(s.toLowerCase()) && s.length > best) best = s.length;
  }
  return best;
}

interface Attribution { primary: MarketerClient | null; all: Set<string> }

interface AttributionCtx {
  clientById: Map<string, MarketerClient>;
  accountNameById: Map<string, string>;
  attribute(accountId: string, campaignId: string | null, campaignName: string | null): Attribution;
}

/** Scope ids for changes no client matches: UUIDs marked version 8, so never a client's (those are version 4). */
export const isUnmatchedScope = (id: string): boolean => id[14] === '8';
function unmatchedScope(accountId: string, campaignName: string | null, accountNames: Map<string, string>): { id: string; name: string } {
  const club = campaignName ? clubOf(campaignName) : null;
  const h = crypto.createHash('sha256').update(`${accountId}|${club?.key ?? ''}`).digest('hex');
  return {
    id: `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`,
    name: club?.name ?? `${isOmega(accountId) ? OMEGA : accountNames.get(accountId) || `Ad account ${accountId}`} (library or account)`,
  };
}

async function loadAttribution(accountIds: string[]): Promise<AttributionCtx> {
  const scope = await loadMarketerScope({ includeInactive: true });
  const mccRows = accountIds.length
    ? await query<{ account_id: string; campaign_id: string; client_id: string; is_primary: boolean }>(
      `SELECT account_id, campaign_id, client_id, is_primary FROM marketer_campaign_client WHERE account_id = ANY($1)`, [accountIds])
    : [];
  const mcc = new Map<string, { primary: string | null; all: string[] }>();
  for (const r of mccRows) {
    const k = `${r.account_id}:${r.campaign_id}`;
    const v = mcc.get(k) ?? { primary: null, all: [] };
    v.all.push(r.client_id);
    if (r.is_primary) v.primary = r.client_id;
    mcc.set(k, v);
  }
  const onAccount = new Map<string, MarketerClient[]>();
  for (const c of scope.clients) for (const a of c.adAccountIds) {
    const arr = onAccount.get(a) ?? [];
    arr.push(c);
    onAccount.set(a, arr);
  }
  // A non-rollup client with an empty filter on a SHARED account matches every
  // campaign there (e.g. "Alloy test location" on Alloy BM2): a catch-all, never
  // the client a change belongs to.
  const isCatchAll = (c: MarketerClient | undefined, accountId: string) =>
    !!c && !c.isRollup && !c.campaignFilter.trim() && (onAccount.get(accountId)?.filter(x => !x.isRollup).length ?? 0) > 1;
  const byName = new Map<string, Attribution>();
  const none: Attribution = { primary: null, all: new Set() };
  function attributeByName(accountId: string, campaignName: string): Attribution {
    const clients = onAccount.get(accountId) ?? [];
    const key = `${accountId}:${campaignName}`;
    const cached = byName.get(key);
    if (cached) return cached;
    const matches = clients.filter(c => !isCatchAll(c, accountId) && matchesCampaignFilter(campaignName, c.campaignFilter, accountId));
    const candidates = matches.filter(c => !c.isRollup).sort((a, b) =>
      Number(b.active) - Number(a.active)
      || matchSpecificity(campaignName, b.campaignFilter) - matchSpecificity(campaignName, a.campaignFilter)
      || a.adAccountIds.length - b.adAccountIds.length
      || a.name.localeCompare(b.name));
    const res = { primary: candidates[0] ?? null, all: new Set(matches.map(c => c.id)) };
    byName.set(key, res);
    return res;
  }
  return {
    clientById: scope.clientById,
    accountNameById: scope.accountNameById,
    attribute(accountId, campaignId, campaignName) {
      if (campaignId) {
        const hit = mcc.get(`${accountId}:${campaignId}`);
        const primary = hit?.primary ? scope.clientById.get(hit.primary) ?? null : null;
        const own = primary && !isCatchAll(primary, accountId) ? primary : null;
        const all = new Set((hit?.all ?? []).filter(id => !isCatchAll(scope.clientById.get(id), accountId)));
        // No client of its own there: the stored match may be older than the client, so go by name too.
        if (own || (hit && !campaignName)) return { primary: own, all };
        if (hit) {
          const named = attributeByName(accountId, campaignName!);
          named.all.forEach(id => all.add(id));
          return { primary: named.primary, all };
        }
      }
      if (campaignName) return attributeByName(accountId, campaignName);
      if (!campaignId) {
        const live = (onAccount.get(accountId) ?? []).filter(c => c.active && !c.isRollup);
        if (live.length === 1) return { primary: live[0], all: new Set([live[0].id]) };
      }
      return none;
    },
  };
}

export async function linkedActorIds(userId: string): Promise<string[]> {
  const rows = await query<{ actor_id: string }>(`SELECT actor_id FROM marketer_meta_actors WHERE user_id = $1`, [userId]);
  return rows.map(r => r.actor_id);
}

const ROW_SQL = `
  SELECT e.account_id, e.event_key, to_char(e.event_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS event_time,
         e.event_type, e.translated_event_type, e.actor_id, e.actor_name, e.application_name,
         e.object_type, e.object_id, e.object_name, e.campaign_id, e.campaign_name, e.extra_data,
         a.user_id, u.email AS user_email, a.kind,
         (SELECT json_agg(json_build_object('client_id', cv.client_id, 'decision', cv.decision, 'client_text', cv.client_text, 'decided_email', cv.decided_email))
            FROM meta_activity_client_view cv WHERE cv.account_id = e.account_id AND cv.event_key = e.event_key) AS decisions
    FROM meta_activity_events e
    LEFT JOIN marketer_meta_actors a ON a.actor_id = e.actor_id
    LEFT JOIN users u ON u.id = a.user_id`;

export async function listChanges(viewer: LogViewer, f: LogFilters): Promise<LogResult> {
  const params: unknown[] = [];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  // Day bounds use the agency day (America/New_York); times themselves are
  // shown in the viewer's timezone.
  const where: string[] = [
    `e.event_time >= (${p(f.since)}::date::timestamp AT TIME ZONE 'America/New_York')`,
    `e.event_time < ((${p(f.until)}::date + 1)::timestamp AT TIME ZONE 'America/New_York')`,
  ];
  if (f.accountId) where.push(`e.account_id = ${p(f.accountId.replace(/^act_/, ''))}`);

  const scope = await loadMarketerScope({ includeInactive: true });
  const filterClient = f.clientId ? scope.clientById.get(f.clientId) : undefined;
  if (f.clientId) {
    if (!filterClient) return { rows: [], notes: {}, truncated: false, summary: [], restrictedToOwn: false, ownActorCount: 0 };
    where.push(`e.account_id = ANY(${p(filterClient.adAccountIds)}::text[])`);
  }

  // Marketers without "see all" see only their own changes unless looking at one client's history.
  let restrictedToOwn = false;
  const own = await linkedActorIds(viewer.userId);
  if (!viewer.seeAll && !f.clientId) {
    restrictedToOwn = true;
    where.push(`e.actor_id = ANY(${p(own)}::text[])`);
  }
  if (f.marketer === 'unlinked') where.push(`a.user_id IS NULL`);
  else if (f.marketer && /^[0-9a-f-]{36}$/i.test(f.marketer)) where.push(`a.user_id = ${p(f.marketer)}`);
  else if (f.marketer && f.marketer.startsWith('actor:')) where.push(`e.actor_id = ${p(f.marketer.slice(6))}`);
  else if (f.marketer && f.marketer.startsWith('name:')) where.push(`lower(trim(e.actor_name)) = lower(trim(${p(f.marketer.slice(5, 205))}))`);
  where.push(`COALESCE(a.kind, 'person') <> 'ignore'`);

  const rows = await query<DbRow>(`${ROW_SQL} WHERE ${where.join(' AND ')} ORDER BY e.event_time DESC LIMIT ${MAX_ROWS + 1}`, params);
  const truncated = rows.length > MAX_ROWS;
  const ctx = await loadAttribution(Array.from(new Set(rows.map(r => r.account_id))));
  const showsRows = await query<{ id: string; show_marketing_changes: boolean }>(`SELECT id, show_marketing_changes FROM clients`);
  const showsMap = new Map(showsRows.map(x => [x.id, x.show_marketing_changes]));
  const flagMap = await loadFlags(rows.slice(0, MAX_ROWS), ctx);

  const notes = await loadNotes(f.since, f.until);
  const noteText = (row: LogRow) => { const d = etDay(row.time); return [notes[noteKey({ clientId: row.scopeId }, d)]?.note, row.campaignId && notes[noteKey({ campaignId: row.campaignId }, d)]?.note]; };

  const q = (f.search || '').trim().toLowerCase();
  const cats = f.categories?.length ? new Set(f.categories) : null;
  const out: LogRow[] = [];
  for (const r of rows.slice(0, MAX_ROWS)) {
    const attr = ctx.attribute(r.account_id, r.campaign_id, r.campaign_name);
    if (f.clientId && !attr.all.has(f.clientId)) continue;
    // With a client filter the row is shown "for" that client (rollups included).
    const client = filterClient ?? attr.primary;
    const fm = formatActivity(r);
    if (fm.minor && !f.includeMinor) continue;
    if (cats && !cats.has(fm.category)) continue;
    const d = client ? (r.decisions ?? []).find(x => x.client_id === client.id) : undefined;
    const shows = !!client && !!showsMap.get(client.id);
    const own = client ? null : unmatchedScope(r.account_id, r.campaign_name, ctx.accountNameById);
    const row: LogRow = {
      accountId: r.account_id, eventKey: r.event_key, time: r.event_time, eventType: r.event_type,
      actorId: r.actor_id, actorName: r.actor_name, app: r.application_name,
      marketerUserId: r.user_id, marketerEmail: r.user_email, actorKind: r.kind || 'person',
      level: fm.level, objectName: r.object_name, campaignId: r.campaign_id, campaignName: r.campaign_name,
      category: fm.category, text: fm.text, minor: fm.minor, suggestedClientText: fm.clientText,
      clientId: client?.id ?? null, clientName: client?.name ?? null, clientShows: shows,
      scopeId: client?.id ?? own!.id, scopeName: client?.name ?? own!.name,
      decision: d?.decision === 'approved' || d?.decision === 'internal' ? d.decision : null,
      clientText: d?.client_text ?? null, decidedBy: viewer.canPublish ? d?.decided_email ?? null : null,
      flags: (flagMap.get(r.event_key) ?? []).filter(fl => viewer.superadmin || !fl.hidden),
    };
    if (f.toReview && !(row.clientId && row.clientShows && !row.decision && !row.minor)) continue;
    if (q && ![row.text, row.objectName, row.campaignName, row.actorName, row.clientName, row.marketerEmail, ...noteText(row)].some(s => (s || '').toLowerCase().includes(q))) continue;
    out.push(row);
  }

  const sum = new Map<string, { marketer: string; filter: string; total: number; byCategory: Partial<Record<ChangeCategory, number>> }>();
  for (const r of out) {
    if (r.minor) continue;
    const k = r.marketerEmail || r.actorName || 'Unknown';
    const s = sum.get(k) ?? { marketer: k, filter: r.marketerUserId ?? `name:${r.actorName}`, total: 0, byCategory: {} };
    s.total++;
    s.byCategory[r.category] = (s.byCategory[r.category] ?? 0) + 1;
    sum.set(k, s);
  }
  return { rows: out, notes, truncated, summary: Array.from(sum.values()).sort((a, b) => b.total - a.total), restrictedToOwn, ownActorCount: own.length };
}

/** Possible-mistake tags for the loaded events (every one, minor included, so "undone" pairs are seen). */
async function loadFlags(rows: DbRow[], ctx: AttributionCtx): Promise<Map<string, ChangeFlag[]>> {
  const ids = (x: unknown) => creativeIdsFromExtra(typeof x === 'string' ? x : JSON.stringify(x ?? null));
  const creativeIds = Array.from(new Set(rows.filter(r => r.event_type === 'update_ad_creative')
    .flatMap(r => { const c = ids(r.extra_data); return [c.oldId, c.newId]; }).filter((x): x is string => !!x)));
  const snaps = creativeIds.length
    ? await query<{ creative_id: string; data: CreativeSnapshot }>(`SELECT creative_id, data FROM meta_creative_snapshots WHERE creative_id = ANY($1)`, [creativeIds])
    : [];
  const ctxFlags: FlagContext = {
    clientsForName: (accountId, name) => Array.from(ctx.attribute(accountId, null, name).all)
      .map(id => ctx.clientById.get(id)).filter((c): c is MarketerClient => !!c).map(c => ({ id: c.id, name: c.name })),
    snapshots: new Map(snaps.map(s => [s.creative_id, s.data])),
    creativeIds: ids,
    ruleActor: RULE_ACTOR,
  };
  try {
    const first = flagChanges(rows, ctxFlags);
    if (!first.size) return first;
    // Changes after the loaded range on the flagged objects, to tell whether a tag was put right later.
    const flagged = rows.filter(r => first.has(r.event_key) && r.object_id);
    const newest = rows.reduce((m, r) => (r.event_time > m ? r.event_time : m), '');
    const later = flagged.length ? await query<DbRow>(
      `SELECT e.account_id, e.event_key, to_char(e.event_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS event_time, e.event_type,
              e.actor_id, e.actor_name, e.object_id, e.object_name, e.campaign_id, e.campaign_name, e.extra_data
         FROM meta_activity_events e
         JOIN unnest($1::text[], $2::text[], $3::text[]) AS t(a, o, ty) ON e.account_id = t.a AND e.object_id = t.o AND e.event_type = t.ty
        WHERE e.event_time > $4::timestamptz
        ORDER BY e.event_time LIMIT 2000`,
      [flagged.map(r => r.account_id), flagged.map(r => r.object_id), flagged.map(r => r.event_type), newest]) : [];
    const out = later.length ? flagChanges(rows, ctxFlags, later) : first;
    // Tags a superadmin hid ("not a mistake" / dealt with): collapsed for superadmins, gone for everyone else (listChanges).
    const keys = Array.from(out.keys());
    const hid = keys.length ? await query<{ event_key: string; code: string; hidden_email: string; hidden_at: Date }>(
      `SELECT event_key, code, hidden_email, hidden_at FROM meta_activity_flag_hidden WHERE event_key = ANY($1)`, [keys]).catch(() => []) : [];
    for (const h of hid) {
      const f = out.get(h.event_key)?.find(x => x.code === h.code);
      if (f) f.hidden = `${(h.hidden_email || 'someone').split('@')[0]}, ${new Date(h.hidden_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })}`;
    }
    return out;
  } catch (err) {
    // Tags are advice: a bad rule must never take the log down.
    console.warn('[MARKETING-LOG]', JSON.stringify({ step: 'flags', error: err instanceof Error ? err.message : String(err) }));
    return new Map();
  }
}

/** The change, if it belongs to `clientId` under the log's attribution rules. */
async function eventForClient(accountId: string, eventKey: string, clientId: string): Promise<DbRow | null> {
  const [row] = await query<DbRow>(`${ROW_SQL} WHERE e.account_id = $1 AND e.event_key = $2`, [accountId, eventKey]);
  if (!row) return null;
  const ctx = await loadAttribution([accountId]);
  return ctx.attribute(row.account_id, row.campaign_id, row.campaign_name).all.has(clientId) ? row : null;
}

async function loadNotes(since: string, until: string): Promise<Record<string, LogNote>> {
  const rows = await query<{ scope: string; day: string; note: string; author_email: string }>(
    `SELECT scope, to_char(day, 'YYYY-MM-DD') AS day, note, author_email FROM marketing_log_notes WHERE day BETWEEN $1::date AND $2::date`, [since, until]);
  return Object.fromEntries(rows.map(r => [`${r.scope}|${r.day}`, { note: r.note, by: r.author_email }]));
}

/** Note on one client's or campaign's changes on an ET day; empty text removes it. */
export async function setNote(staff: { id: string; email: string }, target: { clientId: string } | { campaignId: string }, day: string, note: string): Promise<{ ok: boolean; error?: string }> {
  const [found] = 'clientId' in target
    ? isUnmatchedScope(target.clientId)
      ? (await listChanges({ userId: staff.id, seeAll: true, canPublish: false }, { since: day, until: day, includeMinor: true })).rows.filter(r => r.scopeId === target.clientId)
      : await query(`SELECT 1 FROM clients WHERE id = $1`, [target.clientId])
    : await query(`SELECT 1 FROM meta_activity_events WHERE campaign_id = $1 AND event_time >= ($2::date::timestamp AT TIME ZONE 'America/New_York')
        AND event_time < (($2::date + 1)::timestamp AT TIME ZONE 'America/New_York') LIMIT 1`, [target.campaignId, day]);
  if (!found) return { ok: false, error: 'Nothing to put a note on.' };
  const scope = noteKey(target, day).split('|')[0];
  const text = note.trim().slice(0, 2000);
  if (!text) await query(`DELETE FROM marketing_log_notes WHERE scope = $1 AND day = $2::date`, [scope, day]);
  else await query(
    `INSERT INTO marketing_log_notes (scope, day, note, author_id, author_email) VALUES ($1, $2::date, $3, $4, $5)
     ON CONFLICT (scope, day) DO UPDATE SET note = EXCLUDED.note, author_id = EXCLUDED.author_id, author_email = EXCLUDED.author_email, updated_at = now()`,
    [scope, day, text, staff.id, staff.email]);
  return { ok: true };
}

/** Hide (or unhide) one possible-mistake tag on a change. */
export async function setFlagHidden(staff: { id: string; email: string }, accountId: string, eventKey: string, code: string, hidden: boolean): Promise<{ ok: boolean; error?: string }> {
  const [ev] = await query(`SELECT 1 FROM meta_activity_events WHERE account_id = $1 AND event_key = $2`, [accountId, eventKey]);
  if (!ev) return { ok: false, error: 'Change not found.' };
  if (hidden) {
    await query(
      `INSERT INTO meta_activity_flag_hidden (account_id, event_key, code, hidden_by, hidden_email) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (account_id, event_key, code) DO NOTHING`, [accountId, eventKey, code, staff.id, staff.email]);
  } else {
    await query(`DELETE FROM meta_activity_flag_hidden WHERE account_id = $1 AND event_key = $2 AND code = $3`, [accountId, eventKey, code]);
  }
  return { ok: true };
}

export type Decision = 'approved' | 'internal' | 'clear';

/** Approve a change for a client (with the wording they see), keep it internal, or clear the decision. */
export async function decide(
  staff: { id: string; email: string },
  input: { accountId: string; eventKey: string; clientId: string; decision: Decision; clientText?: string },
): Promise<{ ok: boolean; error?: string }> {
  const ev = await eventForClient(input.accountId, input.eventKey, input.clientId);
  if (!ev) return { ok: false, error: 'That change doesn’t belong to this client.' };
  if (input.decision === 'clear') {
    await query(`DELETE FROM meta_activity_client_view WHERE account_id = $1 AND event_key = $2 AND client_id = $3`, [input.accountId, input.eventKey, input.clientId]);
    return { ok: true };
  }
  const text = (input.clientText ?? '').trim().slice(0, 500);
  if (input.decision === 'approved' && !text) return { ok: false, error: 'Write the sentence the client will see.' };
  await query(
    `INSERT INTO meta_activity_client_view (account_id, event_key, client_id, decision, client_text, decided_by, decided_email)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (account_id, event_key, client_id) DO UPDATE SET decision = EXCLUDED.decision, client_text = EXCLUDED.client_text,
       decided_by = EXCLUDED.decided_by, decided_email = EXCLUDED.decided_email, decided_at = now()`,
    [input.accountId, input.eventKey, input.clientId, input.decision, input.decision === 'approved' ? text : '', staff.id, staff.email]);
  return { ok: true };
}

export interface ActorRow { actorId: string; actorName: string; userId: string | null; userEmail: string | null; kind: string; events: number; lastSeen: string | null; apps: string[] }

export async function listActors(): Promise<{ actors: ActorRow[]; staff: { id: string; email: string; role: string }[] }> {
  const [actors, staff] = await Promise.all([
    query<{ actor_id: string; actor_name: string; user_id: string | null; email: string | null; kind: string; events: string; last_seen: string | null; apps: string[] | null }>(
      `SELECT a.actor_id, a.actor_name, a.user_id, u.email, a.kind, COUNT(e.event_key)::text AS events,
              to_char(MAX(e.event_time) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS last_seen,
              array_remove(array_agg(DISTINCT NULLIF(e.application_name, '')), NULL) AS apps
         FROM marketer_meta_actors a
         LEFT JOIN users u ON u.id = a.user_id
         LEFT JOIN meta_activity_events e ON e.actor_id = a.actor_id
        WHERE a.actor_name <> 'Meta'
        GROUP BY a.actor_id, a.actor_name, a.user_id, u.email, a.kind
        ORDER BY MAX(e.event_time) DESC NULLS LAST`),
    query<{ id: string; email: string; role: string }>(
      `SELECT id, email, role FROM users WHERE role IN ('admin', 'marketer', 'coach') AND disabled_at IS NULL ORDER BY email`).catch(() =>
      query<{ id: string; email: string; role: string }>(`SELECT id, email, role FROM users WHERE role IN ('admin', 'marketer', 'coach') ORDER BY email`)),
  ]);
  return {
    actors: actors.map(a => ({ actorId: a.actor_id, actorName: a.actor_name, userId: a.user_id, userEmail: a.email, kind: a.kind, events: Number(a.events), lastSeen: a.last_seen, apps: a.apps ?? [] })),
    staff,
  };
}

export async function setActor(staff: { id: string }, actorId: string, input: { userId: string | null; kind: string }): Promise<{ ok: boolean; error?: string }> {
  const kind = ['person', 'automation', 'ignore'].includes(input.kind) ? input.kind : 'person';
  if (input.userId) {
    const [u] = await query(`SELECT 1 FROM users WHERE id = $1 AND role IN ('admin', 'marketer', 'coach')`, [input.userId]);
    if (!u) return { ok: false, error: 'Unknown staff login.' };
  }
  const rows = await query(
    `UPDATE marketer_meta_actors SET user_id = $2, kind = $3, set_by = $4, set_at = now() WHERE actor_id = $1 RETURNING actor_id`,
    [actorId, input.userId, kind, staff.id]);
  return rows.length ? { ok: true } : { ok: false, error: 'Unknown Meta person.' };
}

export interface ClientChange { time: string; text: string; category: ChangeCategory }

/**
 * What a client may see: approved changes only, the approved wording only, and
 * nothing at all while the client's switch is off. No marketer names, notes or
 * raw Meta data leave this function.
 */
export async function approvedChangesForClient(clientId: string, opts: { since?: string; limit?: number } = {}): Promise<ClientChange[]> {
  const [c] = await query<{ show_marketing_changes: boolean }>(`SELECT show_marketing_changes FROM clients WHERE id = $1`, [clientId]);
  if (!c?.show_marketing_changes) return [];
  const rows = await query<{ event_time: string; client_text: string; event_type: string; translated_event_type: string; object_type: string; object_name: string; extra_data: unknown }>(
    `SELECT to_char(e.event_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS event_time, cv.client_text,
            e.event_type, e.translated_event_type, e.object_type, '' AS object_name, e.extra_data
       FROM meta_activity_client_view cv
       JOIN meta_activity_events e ON e.account_id = cv.account_id AND e.event_key = cv.event_key
      WHERE cv.client_id = $1 AND cv.decision = 'approved' AND cv.client_text <> ''
        ${opts.since ? `AND e.event_time >= ($2::date::timestamp AT TIME ZONE 'America/New_York')` : ''}
      ORDER BY e.event_time DESC
      LIMIT ${Math.min(Math.max(opts.limit ?? 50, 1), 200)}`,
    opts.since ? [clientId, opts.since] : [clientId]);
  return rows.map(r => ({ time: r.event_time, text: r.client_text, category: formatActivity(r).category }));
}
