// Admin "Activity" page backend: record page views + presence for every
// signed-in tab (POST /api/activity), and read them back for /admin/activity.
// Tables: user_activity (one row per page opened, 30-day retention) and
// user_presence (latest page per person + device). See migration 047.
import { query } from './db';
import { pageLabel, deviceLabel } from './activityLabels';
import { geoForIps, placeLabel, isDataCenter } from './ipGeo';
import { describeAudit } from './auditLabels';
import { readFlags, type FlagRow } from './apiFlags';

const RETENTION_DAYS = 30;
export const ONLINE_WINDOW_SECONDS = 75; // tabs ping every 30s while visible

let lastPrune = 0;

export interface ActivityActor {
  userId: string;
  email: string;
  role: string;
  clientId: string | null;
  actingEmail: string | null;
}

/** Accept only an app path: leading slash, no query/hash, sane length. */
export function cleanPath(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const p = v.split(/[?#]/)[0];
  if (!p.startsWith('/') || p.startsWith('//') || p.length > 200) return null;
  if (/[^\x21-\x7e]/.test(p)) return null;
  return p;
}

export async function recordActivity(actor: ActivityActor, kind: 'view' | 'ping', path: string, ip: string | null, userAgent: string | null): Promise<void> {
  const ua = (userAgent ?? '').slice(0, 300) || null;
  const key = `${actor.userId}|${actor.actingEmail ?? ''}|${ip ?? ''}`;
  if (kind === 'view') {
    await query(
      `INSERT INTO user_activity (user_id, email, role, client_id, acting_email, path, ip, user_agent) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [actor.userId, actor.email, actor.role, actor.clientId, actor.actingEmail, path, ip, ua]
    );
  }
  await query(
    `INSERT INTO user_presence (presence_key, user_id, email, role, client_id, acting_email, path, path_since, ip, user_agent, first_seen, last_seen)
     VALUES ($1,$2,$3,$4,$5,$6,$7,NOW(),$8,$9,NOW(),NOW())
     ON CONFLICT (presence_key) DO UPDATE SET
       email = EXCLUDED.email, role = EXCLUDED.role, client_id = EXCLUDED.client_id, user_agent = EXCLUDED.user_agent,
       path_since = CASE WHEN user_presence.path = EXCLUDED.path AND user_presence.last_seen > NOW() - INTERVAL '${ONLINE_WINDOW_SECONDS} seconds'
                         THEN user_presence.path_since ELSE NOW() END,
       first_seen = CASE WHEN user_presence.last_seen > NOW() - INTERVAL '${ONLINE_WINDOW_SECONDS} seconds'
                         THEN user_presence.first_seen ELSE NOW() END,
       path = EXCLUDED.path, last_seen = NOW()`,
    [key, actor.userId, actor.email, actor.role, actor.clientId, actor.actingEmail, path, ip, ua]
  );
  if (Date.now() - lastPrune > 3_600_000) {
    lastPrune = Date.now();
    query(`DELETE FROM user_activity WHERE at < NOW() - INTERVAL '${RETENTION_DAYS} days'`).catch(() => {});
    query(`DELETE FROM user_presence WHERE last_seen < NOW() - INTERVAL '${RETENTION_DAYS} days'`).catch(() => {});
  }
}

/** Where an IP is (approximate) and who runs the network. */
export interface IpPlace { place: string | null; network: string | null; dataCenter: boolean }

export interface OnlineRow extends IpPlace {
  email: string; role: string; actingEmail: string | null; clientName: string | null;
  page: string; path: string; pathSince: string; firstSeen: string; lastSeen: string; ip: string | null; device: string;
}
export interface EventRow extends IpPlace {
  id: string; at: string; email: string; role: string; actingEmail: string | null; clientName: string | null;
  page: string; path: string; ip: string | null; device: string;
  /** Set when this row is a saved change (access_audit), not a page view. */
  change?: string;
}
export interface PersonRow { email: string; role: string; views: number; saves: number; lastAt: string }
/** A request the app never makes (lib/apiFlags.ts), with location/device/page labels. */
export interface FlagEventRow extends FlagRow, IpPlace { device: string; onPageLabel: string | null }

function mergePeople(viewers: PersonRow[], savers: PersonRow[]): PersonRow[] {
  const by = new Map(viewers.map(p => [p.email, p]));
  for (const s of savers) {
    const v = by.get(s.email);
    by.set(s.email, v ? { ...v, saves: s.saves, lastAt: new Date(s.lastAt) > new Date(v.lastAt) ? s.lastAt : v.lastAt } : s);
  }
  return Array.from(by.values()).sort((a, b) => new Date(b.lastAt).getTime() - new Date(a.lastAt).getTime());
}

/** Everything the Activity page shows; `email` narrows the feed to one person. */
export async function readActivity(email: string | null, limit = 300): Promise<{ online: (OnlineRow & { flagged10m: number })[]; events: EventRow[]; people: PersonRow[]; flags: FlagEventRow[] }> {
  const [presence, events, people, clients, flags, saves, savers] = await Promise.all([
    query<{ email: string; role: string; acting_email: string | null; client_id: string | null; path: string; path_since: string; first_seen: string; last_seen: string; ip: string | null; user_agent: string | null }>(
      `SELECT email, role, acting_email, client_id, path, path_since, first_seen, last_seen, ip, user_agent
       FROM user_presence WHERE last_seen > NOW() - INTERVAL '${ONLINE_WINDOW_SECONDS} seconds' ORDER BY email, last_seen DESC`),
    query<{ id: string; at: string; email: string; role: string; acting_email: string | null; client_id: string | null; path: string; ip: string | null; user_agent: string | null }>(
      `SELECT id, at, email, role, acting_email, client_id, path, ip, user_agent FROM user_activity
       WHERE ($1::text IS NULL OR email = $1 OR acting_email = $1) ORDER BY at DESC LIMIT $2`, [email, limit]),
    query<{ email: string; role: string; views: string; last_at: string }>(
      `SELECT COALESCE(acting_email, email) AS email, MAX(CASE WHEN acting_email IS NULL THEN role ELSE 'staff' END) AS role,
              COUNT(*) AS views, MAX(at) AS last_at
       FROM user_activity WHERE at > NOW() - INTERVAL '7 days' GROUP BY 1 ORDER BY MAX(at) DESC`),
    query<{ id: string; name: string }>(`SELECT id::text AS id, name FROM clients`),
    readFlags(email).catch(() => [] as FlagRow[]),
    // Changes people saved, written by the server itself: they show even when a
    // browser blocker stops the page-view tracker. Refused requests are in flags.
    query<{ id: string; at: string; email: string; role: string | null; target: string; client_name: string | null; action: string; detail: Record<string, unknown> }>(
      `SELECT a.id::text AS id, a.at, a.actor_email AS email, u.role, a.target_email AS target, a.action, a.detail,
              (SELECT c.name FROM client_users cu JOIN clients c ON c.id = cu.client_id JOIN users t ON t.id = cu.user_id
               WHERE cu.user_id = a.target_id AND t.role = 'client' ORDER BY c.created_at LIMIT 1) AS client_name
       FROM access_audit a LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.action <> 'meta_data_refused' AND a.at > NOW() - INTERVAL '${RETENTION_DAYS} days'
         AND ($1::text IS NULL OR a.actor_email = $1 OR a.detail ->> 'viewed_as_by' = $1)
       ORDER BY a.at DESC LIMIT $2`, [email, limit]).catch(err => { console.error('[activity] saves', err); return []; }),
    query<{ email: string; role: string | null; saves: string; last_at: string }>(
      `SELECT COALESCE(a.detail ->> 'viewed_as_by', a.actor_email) AS email, MAX(u.role) AS role, COUNT(*) AS saves, MAX(a.at) AS last_at
       FROM access_audit a LEFT JOIN users u ON u.email = COALESCE(a.detail ->> 'viewed_as_by', a.actor_email)
       WHERE a.action <> 'meta_data_refused' AND a.at > NOW() - INTERVAL '7 days' GROUP BY 1`).catch(() => []),
  ]);
  const names: Record<string, string> = {};
  for (const c of clients) names[c.id.toLowerCase()] = c.name;
  const nameOf = (id: string | null) => (id ? names[id.toLowerCase()] ?? null : null);
  // Online people first, so their locations are looked up before older feed rows.
  const geo = await geoForIps([...presence.map(p => p.ip), ...flags.map(f => f.ip), ...events.map(e => e.ip)]).catch(() => ({} as Awaited<ReturnType<typeof geoForIps>>));
  const where = (ip: string | null): IpPlace => {
    const g = ip ? geo[ip] : undefined;
    return { place: placeLabel(g), network: g?.org || null, dataCenter: isDataCenter(g) };
  };
  const tenMinAgo = Date.now() - 10 * 60_000;
  return {
    online: presence.map(p => ({
      flagged10m: p.acting_email ? 0 : flags.filter(f => f.email === p.email && new Date(f.at).getTime() > tenMinAgo).length,
      email: p.email, role: p.role, actingEmail: p.acting_email, clientName: nameOf(p.client_id),
      page: pageLabel(p.path, nameOf(p.client_id), names), path: p.path,
      pathSince: p.path_since, firstSeen: p.first_seen, lastSeen: p.last_seen, ip: p.ip, device: deviceLabel(p.user_agent),
      ...where(p.ip),
    })),
    events: [...events.map((e): EventRow => ({
      id: String(e.id), at: e.at, email: e.email, role: e.role, actingEmail: e.acting_email, clientName: nameOf(e.client_id),
      page: pageLabel(e.path, nameOf(e.client_id), names), path: e.path, ip: e.ip, device: deviceLabel(e.user_agent),
      ...where(e.ip),
    })), ...saves.map((s): EventRow => {
      const by = typeof s.detail.viewed_as_by === 'string' ? s.detail.viewed_as_by : null;
      const detail = { ...s.detail };
      delete detail.viewed_as_by; // shown under the person instead
      const target = s.client_name ?? s.target.replace(/^client: /, '');
      const forWhom = names[target.toLowerCase()] ?? target;
      return {
        id: `save-${s.id}`, at: s.at, email: s.email, role: s.role ?? 'staff', actingEmail: by, clientName: null,
        page: '', path: '', change: `${describeAudit({ action: s.action, detail })}${forWhom ? ` for ${forWhom}` : ''}`,
        ip: null, device: '', ...where(null),
      };
    })].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime()).slice(0, limit),
    people: mergePeople(people.map(p => ({ email: p.email, role: p.role, views: Number(p.views), saves: 0, lastAt: p.last_at })),
      savers.map(p => ({ email: p.email, role: p.role ?? 'staff', views: 0, saves: Number(p.saves), lastAt: p.last_at }))),
    flags: flags.map(f => ({
      ...f, ...where(f.ip), device: deviceLabel(f.userAgent),
      onPageLabel: f.onPage ? pageLabel(f.onPage, null, names) : null,
    })),
  };
}
