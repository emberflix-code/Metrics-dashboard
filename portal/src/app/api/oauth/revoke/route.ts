import { NO_STORE, formBody, revokeToken } from '@/lib/mcp/oauth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Signing out in Claude ends the connection. Always 200, so it can't be used to test tokens (RFC 7009).
export async function POST(req: Request) {
  await revokeToken((await formBody(req))('token'));
  return new Response(null, { headers: NO_STORE });
}
