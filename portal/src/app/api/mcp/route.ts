import { createMcpHandler } from '@modelcontextprotocol/server';
import { mcpViewer, type McpViewer } from '@/lib/mcp/auth';
import { SCOPE, resourceMetadataUrl } from '@/lib/mcp/oauth';
import { buildMcpServer } from '@/lib/mcp/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// The Claude connector (MCP). Read-only lookups in lib/mcp/tools.ts, as the
// staff login that connected (lib/mcp/auth.ts). No session is kept between requests.
const handler = createMcpHandler(ctx => buildMcpServer(ctx.authInfo!.extra!.viewer as McpViewer), {
  maxRequestBodySize: 64 * 1024,
  onerror: err => console.error('[MCP]', err.message.slice(0, 300)),
});

async function serve(req: Request): Promise<Response> {
  const viewer = await mcpViewer(req);
  if (!viewer) {
    // The normal first step of connecting (no token yet) and of an hourly
    // renewal (expired token): this header tells Claude where to sign in.
    const sentToken = req.headers.has('authorization');
    if (sentToken) console.warn('[MCP] token refused or expired');
    return Response.json({ error: 'Unauthorized' }, {
      status: 401,
      headers: { 'Cache-Control': 'no-store', 'WWW-Authenticate': `Bearer ${sentToken ? 'error="invalid_token", ' : ''}resource_metadata="${resourceMetadataUrl()}", scope="${SCOPE}"` },
    });
  }
  return handler.fetch(req, { authInfo: { token: '', clientId: 'claude', scopes: [SCOPE], extra: { viewer } } });
}

export { serve as GET, serve as POST, serve as DELETE };
