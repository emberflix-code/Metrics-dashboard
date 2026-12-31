import { NO_STORE, oauthError, registeredClientId } from '@/lib/mcp/oauth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// For Claude versions that register themselves first (RFC 7591). Only Claude's
// own return addresses are accepted and nothing is stored, so this can't be
// used to add another app or fill the database.
export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const clientId = registeredClientId(body?.redirect_uris);
  if (!clientId) return oauthError('invalid_redirect_uri', 'Only Claude can connect to this dashboard');
  return Response.json({
    client_id: clientId,
    redirect_uris: body.redirect_uris,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  }, { status: 201, headers: NO_STORE });
}
