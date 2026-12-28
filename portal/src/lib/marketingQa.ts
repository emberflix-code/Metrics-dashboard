// Marketing logs QA: one marketer checks another marketer's Meta changes.
//
// Unit of work = a "bundle": every non-minor change one person made on one
// client in one agency (ET) day. Anyone may check a bundle except its author.
// The checker works on the whole client item or on one campaign in it, never on
// a single change: marks it OK (marketing_qa_checks, with the newest change time
// it covered, so later changes that day send it back to "to check") and/or raises
// an issue (marketing_qa_issues), which the author marks fixed. Changes by automated rules / API tools have no author to check and
// are left out. Some people's work needs no check at all (superadmins pick them,
// QaReminderPanel): their bundles are 'exempt'. Changes no client matches (most Omega clubs, brand-new
// campaigns) are bundled per ad account instead, in groups of their own (QaBundle.section). Staff only; nothing here reaches clients.
import { query } from './db';
import { listChanges, type LogRow } from './marketingLog';
import { loadMarketerScope } from './marketerScope';
import { RULE_ACTOR } from './metaActivityFormat';
import { byCampaign, campaignKeyOf, etDay, isOmega, needsCheck, OMEGA, scopeAccount, scopeOf, UNMATCHED, WHOLE_CLIENT } from './marketingTargets';

export type QaStatus = 'issue' | 'todo' | 'partial' | 'recheck' | 'ok' | 'exempt';

export interface QaIssue {
  note: string; raisedEmail: string; raisedAt: string; raisedByMe: boolean;
  fixedEmail: string | null; fixedAt: string | null; fixNote: string;
}
export interface QaCheck { email: string; at: string; comment: string; mine: boolean }

/** One campaign in a bundle. Its changes are the bundle's rows with this campaignKeyOf(). */
export interface QaCampaign { id: string; name: string; changes: number; status: QaStatus; newSince: number; check: QaCheck | null; issue: QaIssue | null }

export interface QaBundle {
  /** clientId is an accountScope() id when noClient. */
  key: string; clientId: string; clientName: string; noClient: boolean;
  /** '' = a client's own work; else the separate group it's kept in (all Omega work, or changes with no matching client). */
  section: '' | typeof OMEGA | typeof UNMATCHED;
  authorKey: string; authorLabel: string; day: string;
  rows: LogRow[]; flagged: number; status: QaStatus; mine: boolean;
  /** On the whole client item; campaigns carry their own. */
  check: QaCheck | null; issue: QaIssue | null;
  campaigns: QaCampaign[]; newSince: number; openIssues: number;
  /** Someone still has to look: an issue on one campaign doesn't settle the others. */
  toCheck: boolean;
}

/** Author of a change: the portal login when the Meta person is linked, else the Meta name (one person has an ID per business). */
export function authorKeyOf(r: Pick<LogRow, 'marketerUserId' | 'actorName'>): string {
  return r.marketerUserId ? `user:${r.marketerUserId}` : `name:${r.actorName.trim().toLowerCase()}`;
}

/** Keys that mean "this viewer made it": their login, and the names of Meta people linked to it. */
export async function viewerKeys(userId: string): Promise<Set<string>> {
  const rows = await query<{ n: string }>(`SELECT DISTINCT lower(trim(actor_name)) AS n FROM marketer_meta_actors WHERE user_id = $1`, [userId]);
  return new Set([`user:${userId}`, ...rows.map(r => `name:${r.n}`)]);
}

const STATUS_ORDER: Record<QaStatus, number> = { issue: 0, todo: 1, partial: 2, recheck: 3, ok: 4, exempt: 5 };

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
  const account = f.clientId ? scopeAccount(f.clientId) : null;
  // QA needs everyone's changes, whatever the viewer's own log scope is.
  const res = await listChanges({ userId: viewer.id, seeAll: true, canPublish: false, superadmin: !!viewer.superadmin }, { since: f.since, until: f.until, ...(account ? { accountId: account } : { clientId: f.clientId }) });
  const rows = res.rows.filter(r => !(account && r.clientId) && r.actorKind === 'person' && r.actorName !== RULE_ACTOR && !r.minor);
  const mineKeys = await viewerKeys(viewer.id);
  const exempt = new Set<string>();
  for (const p of await listQaPeople()) if (p.exempt) (await viewerKeys(p.id)).forEach(k => exempt.add(k));

  const accountNames = rows.some(r => !r.clientId && !isOmega(r.accountId)) ? (await loadMarketerScope({ includeInactive: true })).accountNameById : new Map<string, string>();
  const byKey = new Map<string, QaBundle>();
  for (const r of rows) {
    const authorKey = authorKeyOf(r), day = etDay(r.time);
    const key = `${scopeOf(r)}|${authorKey}|${day}`;
    let b = byKey.get(key);
    if (!b) {
      b = {
        key, clientId: scopeOf(r), noClient: !r.clientId, section: '',
        clientName: r.clientId ? r.clientName ?? '' : isOmega(r.accountId) ? OMEGA : accountNames.get(r.accountId) || `Ad account ${r.accountId}`, authorKey, authorLabel: r.marketerEmail ?? r.actorName, day,
        rows: [], flagged: 0, status: 'todo', mine: mineKeys.has(authorKey),
        check: null, issue: null, campaigns: [], newSince: 0, openIssues: 0, toCheck: false,
      };
      byKey.set(key, b);
    }
    b.rows.push(r);
    if (r.flags.some(x => !x.fixed && !x.hidden)) b.flagged++;
  }
  const bundles = Array.from(byKey.values());
  if (!bundles.length) return { bundles, truncated: res.truncated };

  const args = [f.since, f.until, Array.from(new Set(bundles.map(b => b.clientId)))];
  const checks = await query<{ k: string; campaign_id: string; checked_by: string | null; checked_email: string; checked_at: string; checked_through: string; comment: string }>(
    `SELECT client_id || '|' || author_key || '|' || to_char(qa_day, 'YYYY-MM-DD') AS k, campaign_id, checked_by::text, checked_email, checked_at::text, checked_through::text, comment
       FROM marketing_qa_checks WHERE qa_day BETWEEN $1::date AND $2::date AND client_id = ANY($3::uuid[])`, args);
  const checkMap = new Map(checks.map(c => [`${c.k}|${c.campaign_id}`, c]));
  const issues = await query<{ k: string; campaign_id: string; note: string; raised_by: string | null; raised_email: string; raised_at: string; fixed_email: string | null; fixed_at: string | null; fix_note: string }>(
    `SELECT client_id || '|' || author_key || '|' || to_char(qa_day, 'YYYY-MM-DD') AS k, campaign_id, note, raised_by::text, raised_email, raised_at::text, fixed_email, fixed_at::text, fix_note
       FROM marketing_qa_issues WHERE qa_day BETWEEN $1::date AND $2::date AND client_id = ANY($3::uuid[])`, args);
  const issueMap = new Map(issues.map(i => [`${i.k}|${i.campaign_id}`, i]));

  for (const b of bundles) {
    b.section = b.rows.every(r => isOmega(r.accountId)) ? OMEGA : b.noClient ? UNMATCHED : '';
    const isExempt = exempt.has(b.authorKey);
    const checkOf = (campaign: string): { check: QaCheck | null; through: number } => {
      const c = checkMap.get(`${b.key}|${campaign}`);
      return c ? { check: { email: c.checked_email, at: c.checked_at, comment: c.comment, mine: c.checked_by === viewer.id }, through: new Date(c.checked_through).getTime() } : { check: null, through: 0 };
    };
    const issueOf = (campaign: string): QaIssue | null => {
      const i = issueMap.get(`${b.key}|${campaign}`);
      return i ? { note: i.note, raisedEmail: i.raised_email, raisedAt: i.raised_at, raisedByMe: i.raised_by === viewer.id, fixedEmail: i.fixed_email, fixedAt: i.fixed_at, fixNote: i.fix_note } : null;
    };
    const whole = checkOf(WHOLE_CLIENT);
    b.check = whole.check; b.issue = issueOf(WHOLE_CLIENT);
    let covered = 0;
    for (const g of byCampaign(b.rows)) {
      const own = checkOf(g.id), issue = issueOf(g.id), through = Math.max(whole.through, own.through);
      const left = g.rows.filter(r => new Date(r.time).getTime() > through).length;
      covered += g.rows.length - left;
      const newSince = through ? left : 0;
      b.newSince += newSince;
      b.campaigns.push({ id: g.id, name: g.name, changes: g.rows.length, check: own.check, issue, newSince,
        status: issue && !issue.fixedAt ? 'issue' : isExempt ? 'exempt' : !left ? 'ok' : newSince ? 'recheck' : 'todo' });
    }
    b.openIssues = [b.issue, ...b.campaigns.map(c => c.issue)].filter(i => i && !i.fixedAt).length;
    b.toCheck = !isExempt && !(b.issue && !b.issue.fixedAt) && b.campaigns.some(needsCheck);
    b.status = b.openIssues ? 'issue' : isExempt ? 'exempt' : covered === b.rows.length ? 'ok' : b.newSince ? 'recheck' : covered ? 'partial' : 'todo';
  }
  bundles.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.flagged - a.flagged || b.day.localeCompare(a.day) || a.clientName.localeCompare(b.clientName));
  return { bundles, truncated: res.truncated };
}

/** What a check or issue is on: one author's work on a client (or an accountScope()) that ET day; campaignId '' = all of it. */
export interface QaTarget { clientId: string; authorKey: string; day: string; campaignId: string }
type Result = { ok: boolean; error?: string };
const KEY_SQL = `client_id = $1 AND author_key = $2 AND qa_day = $3::date AND campaign_id = $4`;
const keyOf = (t: QaTarget) => [t.clientId, t.authorKey, t.day, t.campaignId];

/** Refuses your own work, and targets with no changes. */
async function refuse(viewer: { id: string }, t: QaTarget): Promise<string | null> {
  if ((await viewerKeys(viewer.id)).has(t.authorKey)) return 'You can’t QA your own changes — ask another marketer.';
  const { bundles } = await listQa({ id: viewer.id }, { since: t.day, until: t.day, clientId: t.clientId });
  const b = bundles.find(x => x.authorKey === t.authorKey);
  return b && (t.campaignId === WHOLE_CLIENT || b.rows.some(r => campaignKeyOf(r) === t.campaignId)) ? null : 'Those changes weren’t found. Reload the page.';
}

export async function markChecked(viewer: { id: string; email: string }, t: QaTarget, input: { checkedThrough: string; comment?: string }): Promise<Result> {
  if (Number.isNaN(Date.parse(input.checkedThrough))) return { ok: false, error: 'Bad request.' };
  const no = await refuse(viewer, t);
  if (no) return { ok: false, error: no };
  await query(
    `INSERT INTO marketing_qa_checks (client_id, author_key, qa_day, campaign_id, checked_by, checked_email, checked_through, comment)
     VALUES ($1, $2, $3::date, $4, $5, $6, LEAST($7::timestamptz, now()), $8)
     ON CONFLICT (client_id, author_key, qa_day, campaign_id) DO UPDATE SET checked_by = EXCLUDED.checked_by, checked_email = EXCLUDED.checked_email,
       checked_at = now(), checked_through = EXCLUDED.checked_through, comment = EXCLUDED.comment`,
    [...keyOf(t), viewer.id, viewer.email, input.checkedThrough, (input.comment ?? '').trim().slice(0, 1000)]);
  return { ok: true };
}

export async function undoCheck(viewer: { id: string }, t: QaTarget): Promise<Result> {
  const gone = await query(`DELETE FROM marketing_qa_checks WHERE ${KEY_SQL} AND checked_by = $5 RETURNING 1`, [...keyOf(t), viewer.id]);
  return gone.length ? { ok: true } : { ok: false, error: 'Only the person who checked it can undo it.' };
}

export async function raiseIssue(viewer: { id: string; email: string }, t: QaTarget, rawNote: string): Promise<Result> {
  const note = rawNote.trim().slice(0, 2000);
  if (!note) return { ok: false, error: 'Say what’s wrong.' };
  const no = await refuse(viewer, t);
  if (no) return { ok: false, error: no };
  await query(
    `INSERT INTO marketing_qa_issues (client_id, author_key, qa_day, campaign_id, note, raised_by, raised_email) VALUES ($1, $2, $3::date, $4, $5, $6, $7)
     ON CONFLICT (client_id, author_key, qa_day, campaign_id) DO UPDATE SET note = EXCLUDED.note, raised_by = EXCLUDED.raised_by,
       raised_email = EXCLUDED.raised_email, raised_at = now(), fixed_by = NULL, fixed_email = NULL, fixed_at = NULL, fix_note = ''`,
    [...keyOf(t), note, viewer.id, viewer.email]);
  return { ok: true };
}

/** Author (or anyone) marks an issue fixed / reopens it; the person who raised it (or a users.manage login) can withdraw it. */
export async function resolveIssue(viewer: { id: string; email: string; canManage: boolean }, t: QaTarget, action: 'fixed' | 'reopen' | 'withdraw', note = ''): Promise<Result> {
  const [i] = await query<{ raised_by: string | null }>(`SELECT raised_by::text FROM marketing_qa_issues WHERE ${KEY_SQL}`, keyOf(t));
  if (!i) return { ok: false, error: 'Issue not found.' };
  if (action === 'withdraw') {
    if (i.raised_by !== viewer.id && !viewer.canManage) return { ok: false, error: 'Only the person who raised it can withdraw it.' };
    await query(`DELETE FROM marketing_qa_issues WHERE ${KEY_SQL}`, keyOf(t));
  } else if (action === 'fixed') {
    await query(`UPDATE marketing_qa_issues SET fixed_by = $5, fixed_email = $6, fixed_at = now(), fix_note = $7 WHERE ${KEY_SQL}`, [...keyOf(t), viewer.id, viewer.email, note.trim().slice(0, 1000)]);
  } else {
    await query(`UPDATE marketing_qa_issues SET fixed_by = NULL, fixed_email = NULL, fixed_at = NULL, fix_note = '' WHERE ${KEY_SQL}`, keyOf(t));
  }
  return { ok: true };
}
