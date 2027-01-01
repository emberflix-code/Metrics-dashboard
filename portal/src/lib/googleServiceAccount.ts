// Read-only Google Sheets access as the portal's own Google account (a service
// account), for sheets that are shared with it instead of with "anyone with the
// link". It can also read cell colors, which lib/sheets.ts (public CSV) can't.
//
// GOOGLE_SHEETS_SA_KEY = the service account's JSON key, as is or base64. To let
// it read a sheet, share the sheet with the account's email as Viewer.
import { createSign } from 'crypto';

const SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const TIMEOUT_MS = 30_000;

export class GoogleSheetsError extends Error {
  constructor(public code: 'NOT_SET_UP' | 'NO_ACCESS' | 'NOT_FOUND' | 'BUSY' | 'FAILED', message: string) { super(message); }
}

interface Key { client_email: string; private_key: string }

function readKey(): Key {
  const raw = (process.env.GOOGLE_SHEETS_SA_KEY || '').trim();
  if (!raw) throw new GoogleSheetsError('NOT_SET_UP', 'The portal’s Google account isn’t set up yet (GOOGLE_SHEETS_SA_KEY).');
  try {
    const key = JSON.parse(raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8')) as Key;
    if (key.client_email && key.private_key) return key;
  } catch { /* reported below, without the value */ }
  throw new GoogleSheetsError('NOT_SET_UP', 'The portal’s Google key can’t be read (GOOGLE_SHEETS_SA_KEY).');
}

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
let _token: { value: string; expires: number; email: string } | null = null;

async function accessToken(key: Key): Promise<string> {
  if (_token && _token.email === key.client_email && _token.expires > Date.now() + 60_000) return _token.value;
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: key.client_email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 })}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(key.private_key).toString('base64url');
  const res = await fetch(TOKEN_URL, {
    method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) throw new GoogleSheetsError('NOT_SET_UP', `Google refused the portal’s key (${json.error || res.status}).`);
  _token = { value: json.access_token, expires: Date.now() + (Number(json.expires_in) || 3600) * 1000, email: key.client_email };
  return _token.value;
}

/** GET spreadsheets/{id}: https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/get */
export async function getSpreadsheet<T>(spreadsheetId: string, opts: { fields: string; ranges?: string[] }): Promise<T> {
  const key = readKey();
  const params = new URLSearchParams({ fields: opts.fields });
  (opts.ranges || []).forEach(r => params.append('ranges', r));
  const token = await accessToken(key);
  const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?${params}`, {
    cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { authorization: `Bearer ${token}` },
  });
  if (res.ok) return await res.json() as T;
  if (res.status === 401) _token = null;
  if (res.status === 403) throw new GoogleSheetsError('NO_ACCESS', `The sheet isn’t shared with the portal. Share it with ${key.client_email} as Viewer.`);
  if (res.status === 404) throw new GoogleSheetsError('NOT_FOUND', 'Google can’t find the sheet.');
  if (res.status === 429 || res.status >= 500) throw new GoogleSheetsError('BUSY', 'Google Sheets is busy right now. Try again in a minute.');
  throw new GoogleSheetsError('FAILED', `Google Sheets answered with an error (${res.status}).`);
}
