// Sign-in for the Claude connector: the OAuth 2.1 flow Claude requires, on top
// of the normal dashboard login. Claude opens /oauth/authorize, the person
// signs in and clicks Allow, and Claude gets a one-time code that it swaps at
// /api/oauth/token for a 1-hour access token and a 30-day refresh token.
//
// Only Claude's own two apps can connect (APPS): the addresses a code can be
// sent to are fixed here, so no other site can ask for one. Codes and tokens
// are stored as SHA-256 only. A grant ends when the person's password changes
// or their login is disabled (users.session_version), like any other session.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { query } from '@/lib/db';

const CODE_TTL = '5 minutes';
const REFRESH_TTL = '30 days';
export const ACCESS_SECONDS = 3600;
/** A refresh token sent twice within this time is a retry; later it's a copy, and the grant ends. */
const RETRY_WINDOW = '60 seconds';
const TICKET_SECONDS = 15 * 60;

export const SCOPE = 'read';

export const appOrigin = () => new URL(process.env.NEXTAUTH_URL || 'http://localhost:3000').origin;
/** Must equal the address typed into Claude, character for character. */
export const resourceUrl = () => `${appOrigin()}/api/mcp`;
export const resourceMetadataUrl = () => `${appOrigin()}/.well-known/oauth-protected-resource/api/mcp`;

// ── Who can connect ────────────────────────────────────────────────────────

export interface OAuthApp { name: string; clientIds: string[]; redirectOk: (uri: string) => boolean; onThisComputer: boolean }

const CLAUDE_CALLBACKS = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'];
/** Claude Code listens on the person's own computer, on any port. */
const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?\/callback$/;

// The first id of each app is the one Claude publishes (an address that
// describes the app); the second is what /api/oauth/register hands out.
const APPS: OAuthApp[] = [
  { name: 'Claude', clientIds: ['https://claude.ai/oauth/mcp-oauth-client-metadata', 'gmn-claude'], redirectOk: u => CLAUDE_CALLBACKS.includes(u), onThisComputer: false },
  { name: 'Claude Code', clientIds: ['https://claude.ai/oauth/claude-code-client-metadata', 'gmn-claude-code'], redirectOk: u => LOOPBACK.test(u), onThisComputer: true },
];

const appById = (clientId: string) => APPS.find(a => a.clientIds.includes(clientId));

/** The client id for an app that registers itself, or null when it isn't Claude. */
export function registeredClientId(redirectUris: unknown): string | null {
  if (!Array.isArray(redirectUris) || !redirectUris.length) return null;
  return APPS.find(a => redirectUris.every(u => typeof u === 'string' && a.redirectOk(u)))?.clientIds[1] ?? null;
}

// ── The request Claude opens the sign-in page with ─────────────────────────

export interface AuthRequest { app: OAuthApp; clientId: string; redirectUri: string; state: string; challenge: string }

/** Back to Claude with a code or an error. */
export function backToApp(r: { redirectUri: string; state: string }, answer: Record<string, string>): string {
  const url = new URL(r.redirectUri);
  for (const [k, v] of Object.entries({ ...answer, ...(r.state ? { state: r.state } : {}), iss: appOrigin() })) url.searchParams.set(k, v);
  return url.toString();
}

/**
 * Checks the sign-in page's address. `refused`: not Claude, or not Claude's own
 * return address, so nothing is sent back. `back`: Claude asked for something
 * unsupported and is told so.
 */
export function readAuthRequest(params: Record<string, string | string[] | undefined>): { request: AuthRequest } | { back: string } | { refused: true } {
  const get = (k: string) => { const v = params[k]; return typeof v === 'string' ? v : ''; };
  const clientId = get('client_id'), redirectUri = get('redirect_uri'), state = get('state');
  const app = appById(clientId);
  if (!app || !app.redirectOk(redirectUri) || state.length > 4000) return { refused: true };
  const fail = (error: string, error_description: string) => ({ back: backToApp({ redirectUri, state }, { error, error_description }) });
  if (get('response_type') !== 'code') return fail('unsupported_response_type', 'Only response_type=code is supported');
  if (get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(get('code_challenge'))) return fail('invalid_request', 'PKCE with S256 is required');
  if (params.resource !== undefined && !resourceOk(get('resource'))) return fail('invalid_target', 'Unknown resource');
  return { request: { app, clientId, redirectUri, state, challenge: get('code_challenge') } };
}

export const resourceOk = (resource: string) => resource === resourceUrl();

// ── The Allow button ───────────────────────────────────────────────────────
// The sign-in page seals the checked request and the person's id into its form.
// Another site can't make or read one, so it can't press Allow for someone.

export interface Ticket { uid: string; clientId: string; redirectUri: string; state: string; challenge: string; exp: number }

function sign(body: string): Buffer {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error('NEXTAUTH_SECRET is not set');
  return createHmac('sha256', secret).update(`mcp-allow:${body}`).digest();
}

export function sealTicket(uid: string, r: AuthRequest): string {
  const ticket: Ticket = { uid, clientId: r.clientId, redirectUri: r.redirectUri, state: r.state, challenge: r.challenge, exp: Date.now() + TICKET_SECONDS * 1000 };
  const body = Buffer.from(JSON.stringify(ticket)).toString('base64url');
  return `${body}.${sign(body).toString('base64url')}`;
}

/** The ticket, or null when it was changed, has expired, or belongs to another login. */
export function openTicket(sealed: string, uid: string): (Ticket & { app: OAuthApp }) | null {
  const [body, mac] = sealed.split('.');
  const sent = Buffer.from(mac || '', 'base64url'), want = sign(body || '');
  if (sent.length !== want.length || !timingSafeEqual(sent, want)) return null;
  const t = JSON.parse(Buffer.from(body, 'base64url').toString()) as Ticket;
  const app = appById(t.clientId);
  return app && t.uid === uid && t.exp > Date.now() ? { ...t, app } : null;
}

// ── Codes and tokens ───────────────────────────────────────────────────────

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const mint = (kind: string) => `gmn_mcp_${kind}_${randomBytes(32).toString('base64url')}`;

/** Grants that still count: not revoked, login enabled, password unchanged since. */
const LIVE = `g.revoked_at IS NULL AND u.disabled_at IS NULL AND COALESCE(u.session_version, 0) = g.session_version`;

export interface Grant { grantId: string; userId: string }

/** One "Allow" click: a new grant and its one-time code. */
export async function createCode(t: Ticket & { app: OAuthApp }): Promise<string> {
  const code = mint('code');
  const rows = await query(
    `WITH g AS (INSERT INTO mcp_oauth_grants (user_id, app, session_version)
       SELECT id, $2, COALESCE(session_version, 0) FROM users WHERE id = $1 AND disabled_at IS NULL RETURNING id)
     INSERT INTO mcp_oauth_tokens (token_hash, grant_id, kind, redirect_uri, code_challenge, expires_at)
       SELECT $3, id, 'code', $4, $5, NOW() + $6::interval FROM g RETURNING grant_id`,
    [t.uid, t.app.name, hash(code), t.redirectUri, t.challenge, CODE_TTL]);
  if (!rows.length) throw new Error('No enabled login for this grant');
  return code;
}

async function endGrant(tokenHash: string, why: string): Promise<void> {
  const rows = await query(
    `UPDATE mcp_oauth_grants SET revoked_at = NOW() WHERE revoked_at IS NULL
       AND id = (SELECT grant_id FROM mcp_oauth_tokens WHERE token_hash = $1) RETURNING id`, [tokenHash]);
  if (rows.length) console.warn('[SECURITY] mcp grant ended', JSON.stringify({ why }));
}

/** Uses up a code. Null when it is unknown, expired, already used, or sent with details that don't match. */
export async function redeemCode(code: string, clientId: string, redirectUri: string, verifier: string): Promise<Grant | null> {
  const h = hash(code);
  const [row] = await query<{ grant_id: string; user_id: string; app: string; redirect_uri: string; code_challenge: string }>(
    `UPDATE mcp_oauth_tokens t SET used_at = NOW() FROM mcp_oauth_grants g JOIN users u ON u.id = g.user_id
     WHERE t.token_hash = $1 AND t.kind = 'code' AND t.used_at IS NULL AND t.expires_at > NOW() AND g.id = t.grant_id AND ${LIVE}
     RETURNING g.id AS grant_id, g.user_id, g.app, t.redirect_uri, t.code_challenge`, [h]);
  if (!row) { await endGrant(h, 'code used twice or expired'); return null; }
  const pkce = /^[A-Za-z0-9._~-]{43,128}$/.test(verifier) && createHash('sha256').update(verifier).digest('base64url') === row.code_challenge;
  if (!pkce || row.redirect_uri !== redirectUri || appById(clientId)?.name !== row.app) return null;
  return { grantId: row.grant_id, userId: row.user_id };
}

/** Uses up a refresh token. Null when it can't be used any more. */
export async function redeemRefresh(token: string, clientId: string): Promise<Grant | null> {
  const h = hash(token);
  const [row] = await query<{ grant_id: string; user_id: string; replayed: boolean }>(
    `UPDATE mcp_oauth_tokens t SET used_at = COALESCE(t.used_at, NOW()) FROM mcp_oauth_grants g JOIN users u ON u.id = g.user_id
     WHERE t.token_hash = $1 AND t.kind = 'refresh' AND t.expires_at > NOW() AND g.id = t.grant_id AND g.app = $2 AND ${LIVE}
     RETURNING g.id AS grant_id, g.user_id, t.used_at < NOW() - $3::interval AS replayed`, [h, appById(clientId)?.name ?? '', RETRY_WINDOW]);
  if (!row) return null;
  if (row.replayed) { await endGrant(h, 'refresh token used twice'); return null; }
  return { grantId: row.grant_id, userId: row.user_id };
}

/** A fresh access + refresh token pair, in the shape the token endpoint returns. */
export async function issueTokens(g: Grant) {
  const access = mint('access'), refresh = mint('refresh');
  await query(
    `INSERT INTO mcp_oauth_tokens (token_hash, grant_id, kind, expires_at)
     VALUES ($1, $3, 'access', NOW() + make_interval(secs => $4)), ($2, $3, 'refresh', NOW() + $5::interval)`,
    [hash(access), hash(refresh), g.grantId, ACCESS_SECONDS, REFRESH_TTL]);
  await query(`UPDATE mcp_oauth_grants SET last_used_at = NOW() WHERE id = $1`, [g.grantId]);
  await query(`DELETE FROM mcp_oauth_tokens WHERE expires_at < NOW() - INTERVAL '1 day'`)
    .then(() => query(`DELETE FROM mcp_oauth_grants g WHERE created_at < NOW() - INTERVAL '1 day' AND NOT EXISTS (SELECT 1 FROM mcp_oauth_tokens t WHERE t.grant_id = g.id)`))
    .catch(err => console.error('[MCP] token cleanup failed', err instanceof Error ? err.message : err));
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: SCOPE };
}

/** The login behind an access token, or null. */
export async function accessTokenUser(token: string): Promise<string | null> {
  const [row] = await query<{ user_id: string }>(
    `SELECT g.user_id FROM mcp_oauth_tokens t JOIN mcp_oauth_grants g ON g.id = t.grant_id JOIN users u ON u.id = g.user_id
     WHERE t.token_hash = $1 AND t.kind = 'access' AND t.expires_at > NOW() AND ${LIVE}`, [hash(token)]);
  return row?.user_id ?? null;
}

/** Claude signing out: ends the whole grant, whichever of its tokens is sent. */
export const revokeToken = (token: string) => endGrant(hash(token), 'signed out in Claude');

// ── Form-encoded endpoints (/api/oauth/token, /revoke) ─────────────────────

export const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };
export const oauthError = (error: string, error_description: string, status = 400) => Response.json({ error, error_description }, { status, headers: NO_STORE });

export async function formBody(req: Request): Promise<(key: string) => string> {
  const form = new URLSearchParams(await req.text());
  return key => (form.getAll(key).length === 1 ? form.get(key)! : '');
}
