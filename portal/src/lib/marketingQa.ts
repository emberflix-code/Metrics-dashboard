// Marketing logs QA: one marketer checks another marketer's Meta changes.
//
// Unit of work = a "bundle": every non-minor change one person made on one
// client in one agency (ET) day. Anyone may check a bundle except its author.
// The checker marks it OK (meta_activity_qa, with the newest change time it
// covered, so later changes that day send it back to "to check") and/or raises
// an issue on single changes (meta_activity_qa_issues), which the author marks
// fixed. Changes by automated rules / API tools have no author to check and
// are left out. Some people's work needs no check at all (superadmins pick them,
// QaReminderPanel): their bundles are 'exempt'. Staff only; nothing here reaches clients.
import { query } from './db';
import { listChanges, type LogRow } from './marketingLog';
import { RULE_ACTOR } from './metaActivityFormat';

export type QaStatus = 'issue' | 'todo' | 'recheck' | 'ok' | 'exempt';

export interface QaIssue {
  accountId: string; eventKey: string; note: string; raisedEmail: string; raisedAt: string;
  fixedEmail: string | null; fixedAt: string | null; fixNote: string;
}

export interface QaBundle {
  key: string; clientId: string; clientName: string; authorKey: string; authorLabel: string; day: string;
  rows: LogRow[]; flagged: number; status: QaStatus; mine: boolean;
  checkedEmail: string | null; checkedAt: string | null; comment: string; newSince: number;
  issues: QaIssue[]; openIssues: number;
}

const etDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));

/** Author of a change: the portal login when the Meta person is linked, else the Meta name (one person has an ID per business). */
export function authorKeyOf(r: Pick<LogRow, 'marketerUserId' | 'actorName'>): string {
  return r.marketerUserId ? `user:${r.marketerUserId}` : `name:${r.actorName.trim().toLowerCase()}`;
}

/** Keys that mean "this viewer made it": their login, and the names of Meta people linked to it. */
export async function viewerKeys(userId: string): Promise<Set<string>> {
  const rows = await query<{ n: string }>(`SELECT DISTINCT lower(trim(actor_name)) AS n FROM marketer_meta_actors WHERE user_id = $1`, [userId]);
  return new Set([`user:${userId}`, ...rows.map(r => `name:${r.n}`)]);
}

const STATUS_ORDER: Record<QaStatus, number> = { issue: 0, todo: 1, recheck: 2, ok: 3, exempt: 4 };

// Until a superadmin saves other choices. Bradley Dean is the only one handling Alloy, so nobody cross-checks that work.
const DEFAULT_CHECKERS = ['jane.deleon@gym-members-now.com', 'mitchie.ajido@gym-members-now.com', 'kemberly.magsino@gym-members-now.com'];
const DEFAULT_EXEMPT = ['marketing@gym-members-now.com'];

export interface QaPerson { id: string; email: string; contactEmail: string | null; checker: boolean; exempt: boolean }

/** Active staff who can be a checker or an author: marketers, and anyone linked to a Meta person. */
export async function listQaPeople(): Promise<QaPerson[]> {
  const [s] = await query<{ checker_ids: string[] | null; exempt_ids: string[] | null }>(
    `SELECT checker_ids::text[], exempt_ids::text[] FROM qa_reminder_settings WHERE id = 1`);
  const users = await query<{ id: string; email: string; contact_email: string | null }>(
    `SELECT id::text, email, contact_email FROM users u WHERE disabled_at IS NULL
        AND (role = 'marketer' OR (role IN ('admin', 'coach') AND EXISTS (SELECT 1 FROM marketer_meta_actors a WHERE a.user_id = u.id)))
      ORDER BY email`);
  return users.map(u => ({
    id: u.id, email: u.email, contactEmail: u.contact_email,
    checker: s?.checker_ids ? s.checker_ids.includes(u.id) : DEFAULT_CHECKERS.includes(u.email.toLowerCase()),
    exempt: s?.exempt_ids ? s.exempt_ids.includes(u.id) : DEFAULT_EXEMPT.includes(u.email.toLowerCase()),
  }));
}

export async function listQa(viewer: { id: string; superadmin?: boolean }, f: { since: string; until: string; clientId?: string }): Promise<{ bundles: QaBundle[]; truncated: boolean }> {
  // QA needs everyone's changes, whatever the viewer's own log scope is.
  const res = await listChanges({ userId: viewer.id, seeAll: true, canPublish: false, superadmin: !!viewer.superadmin }, { since: f.since, until: f.until, clientId: f.clientId });
  const rows = res.rows.filter(r => r.clientId && r.actorKind === 'person' && r.actorName !== RULE_ACTOR && !r.minor);
  const mineKeys = await viewerKeys(viewer.id);
  const exempt = new Set<string>();
  for (const p of await listQaPeople()) if (p.exempt) (await viewerKeys(p.id)).forEach(k => exempt.add(k));

  const byKey = new Map<string, QaBundle>();
  for (const r of rows) {
    const authorKey = authorKeyOf(r), day = etDay(r.time);
    const key = `${r.clientId}|${authorKey}|${day}`;
    let b = byKey.get(key);
    if (!b) {
      b = {
        key, clientId: r.clientId!, clientName: r.clientName ?? '', authorKey, authorLabel: r.marketerEmail ?? r.actorName, day,
        rows: [], flagged: 0, status: 'todo', mine: mineKeys.has(authorKey),
        checkedEmail: null, checkedAt: null, comment: '', newSince: 0, issues: [], openIssues: 0,
      };
      byKey.set(key, b);
    }
    b.rows.push(r);
    if (r.flags.some(x => !x.fixed && !x.hidden)) b.flagged++;
  }
  const bundles = Array.from(byKey.values());
  if (!bundles.length) return { bundles, truncated: res.truncated };

  const checks = await query<{ client_id: string; author_key: string; qa_day: string; checked_email: string; checked_at: string; checked_through: string; comment: string }>(
    `SELECT client_id, author_key, to_char(qa_day, 'YYYY-MM-DD') AS qa_day, checked_email, checked_at::text, checked_through::text, comment
       FROM meta_activity_qa WHERE qa_day BETWEEN $1::date AND $2::date AND client_id = ANY($3::uuid[])`,
    [f.since, f.until, Array.from(new Set(bundles.map(b => b.clientId)))]);
  const checkMap = new Map(checks.map(c => [`${c.client_id}|${c.author_key}|${c.qa_day}`, c]));
  const issues = await query<{ account_id: string; event_key: string; client_id: string; note: string; raised_email: string; raised_at: string; fixed_email: string | null; fixed_at: string | null; fix_note: string }>(
    `SELECT account_id, event_key, client_id::text, note, raised_email, raised_at::text, fixed_email, fixed_at::text, fix_note
       FROM meta_activity_qa_issues WHERE event_key = ANY($1::text[])`, [rows.map(r => r.eventKey)]);
  const issueMap = new Map(issues.map(i => [`${i.account_id}:${i.event_key}:${i.client_id}`, i]));

  for (const b of bundles) {
    for (const r of b.rows) {
      const i = issueMap.get(`${r.accountId}:${r.eventKey}:${b.clientId}`);
      if (i) b.issues.push({ accountId: i.account_id, eventKey: i.event_key, note: i.note, raisedEmail: i.raised_email, raisedAt: i.raised_at, fixedEmail: i.fixed_email, fixedAt: i.fixed_at, fixNote: i.fix_note });
    }
    b.openIssues = b.issues.filter(i => !i.fixedAt).length;
    const c = checkMap.get(b.key);
    if (c) {
      b.checkedEmail = c.checked_email; b.checkedAt = c.checked_at; b.comment = c.comment;
      const through = new Date(c.checked_through).getTime();
      b.newSince = b.rows.filter(r => new Date(r.time).getTime() > through).length;
    }
    b.status = b.openIssues ? 'issue' : exempt.has(b.authorKey) ? 'exempt' : !c ? 'todo' : b.newSince ? 'recheck' : 'ok';
  }
  bundles.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.flagged - a.flagged || b.day.localeCompare(a.day) || a.clientName.localeCompare(b.clientName));
  return { bundles, truncated: res.truncated };
}

/** The author of one stored change, as an author key (for "you can't check your own work"). */
async function authorOfEvent(accountId: string, eventKey: string): Promise<string | null> {
  const [r] = await query<{ user_id: string | null; actor_name: string }>(
    `SELECT a.user_id::text, e.actor_name FROM meta_activity_events e LEFT JOIN marketer_meta_actors a ON a.actor_id = e.actor_id
      WHERE e.account_id = $1 AND e.event_key = $2`, [accountId, eventKey]);
  return r ? authorKeyOf({ marketerUserId: r.user_id, actorName: r.actor_name }) : null;
}

export async function markChecked(
  viewer: { id: string; email: string },
  input: { clientId: string; authorKey: string; day: string; checkedThrough: string; comment?: string; undo?: boolean },
): Promise<{ ok: boolean; error?: string }> {
  if ((await viewerKeys(viewer.id)).has(input.authorKey)) return { ok: false, error: 'You can’t QA your own changes — ask another marketer.' };
  if (input.undo) {
    await query(`DELETE FROM meta_activity_qa WHERE client_id = $1 AND author_key = $2 AND qa_day = $3::date AND checked_by = $4`, [input.clientId, input.authorKey, input.day, viewer.id]);
    return { ok: true };
  }
  if (Number.isNaN(Date.parse(input.checkedThrough))) return { ok: false, error: 'Bad request.' };
  await query(
    `INSERT INTO meta_activity_qa (client_id, author_key, qa_day, checked_by, checked_email, checked_through, comment)
     VALUES ($1, $2, $3::date, $4, $5, $6::timestamptz, $7)
     ON CONFLICT (client_id, author_key, qa_day) DO UPDATE SET checked_by = EXCLUDED.checked_by, checked_email = EXCLUDED.checked_email,
       checked_at = now(), checked_through = EXCLUDED.checked_through, comment = EXCLUDED.comment`,
    [input.clientId, input.authorKey, input.day, viewer.id, viewer.email, input.checkedThrough, (input.comment ?? '').trim().slice(0, 1000)]);
  return { ok: true };
}

export async function raiseIssue(
  viewer: { id: string; email: string },
  input: { accountId: string; eventKey: string; clientId: string; note: string },
): Promise<{ ok: boolean; error?: string }> {
  const author = await authorOfEvent(input.accountId, input.eventKey);
  if (!author) return { ok: false, error: 'Change not found.' };
  if ((await viewerKeys(viewer.id)).has(author)) return { ok: false, error: 'You can’t QA your own changes — ask another marketer.' };
  const note = input.note.trim().slice(0, 2000);
  if (!note) return { ok: false, error: 'Say what’s wrong.' };
  await query(
    `INSERT INTO meta_activity_qa_issues (account_id, event_key, client_id, note, raised_by, raised_email)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (account_id, event_key, client_id) DO UPDATE SET note = EXCLUDED.note, raised_by = EXCLUDED.raised_by,
       raised_email = EXCLUDED.raised_email, raised_at = now(), fixed_by = NULL, fixed_email = NULL, fixed_at = NULL, fix_note = ''`,
    [input.accountId, input.eventKey, input.clientId, note, viewer.id, viewer.email]);
  return { ok: true };
}

/** Author (or anyone) marks an issue fixed / reopens it; the person who raised it (or a users.manage login) can withdraw it. */
export async function resolveIssue(
  viewer: { id: string; email: string; canManage: boolean },
  input: { accountId: string; eventKey: string; clientId: string; action: 'fixed' | 'reopen' | 'withdraw'; note?: string },
): Promise<{ ok: boolean; error?: string }> {
  const [i] = await query<{ raised_by: string | null }>(
    `SELECT raised_by::text FROM meta_activity_qa_issues WHERE account_id = $1 AND event_key = $2 AND client_id = $3`, [input.accountId, input.eventKey, input.clientId]);
  if (!i) return { ok: false, error: 'Issue not found.' };
  if (input.action === 'withdraw') {
    if (i.raised_by !== viewer.id && !viewer.canManage) return { ok: false, error: 'Only the person who raised it can withdraw it.' };
    await query(`DELETE FROM meta_activity_qa_issues WHERE account_id = $1 AND event_key = $2 AND client_id = $3`, [input.accountId, input.eventKey, input.clientId]);
  } else if (input.action === 'fixed') {
    await query(`UPDATE meta_activity_qa_issues SET fixed_by = $4, fixed_email = $5, fixed_at = now(), fix_note = $6 WHERE account_id = $1 AND event_key = $2 AND client_id = $3`,
      [input.accountId, input.eventKey, input.clientId, viewer.id, viewer.email, (input.note ?? '').trim().slice(0, 1000)]);
  } else {
    await query(`UPDATE meta_activity_qa_issues SET fixed_by = NULL, fixed_email = NULL, fixed_at = NULL, fix_note = '' WHERE account_id = $1 AND event_key = $2 AND client_id = $3`,
      [input.accountId, input.eventKey, input.clientId]);
  }
  return { ok: true };
}
