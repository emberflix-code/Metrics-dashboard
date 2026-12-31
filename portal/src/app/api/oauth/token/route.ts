import { viewerFor } from '@/lib/mcp/auth';
import { NO_STORE, formBody, issueTokens, oauthError, redeemCode, redeemRefresh, resourceOk } from '@/lib/mcp/oauth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Claude swaps its one-time code, or an earlier refresh token, for new tokens.
export async function POST(req: Request) {
  const get = await formBody(req);
  if (get('resource') && !resourceOk(get('resource'))) return oauthError('invalid_target', 'Unknown resource');
  try {
    const type = get('grant_type');
    if (type !== 'authorization_code' && type !== 'refresh_token') return oauthError('unsupported_grant_type', 'Use authorization_code or refresh_token');
    const grant = type === 'authorization_code'
      ? await redeemCode(get('code'), get('client_id'), get('redirect_uri'), get('code_verifier'))
      : await redeemRefresh(get('refresh_token'), get('client_id'));
    // The login may have lost its access since it clicked Allow.
    if (!grant || !(await viewerFor(grant.userId))) return oauthError('invalid_grant', 'Sign in again');
    return Response.json(await issueTokens(grant), { headers: NO_STORE });
  } catch (err) {
    console.error('[MCP] token request failed', err instanceof Error ? err.message : err);
    return oauthError('server_error', 'Try again', 500);
  }
}
