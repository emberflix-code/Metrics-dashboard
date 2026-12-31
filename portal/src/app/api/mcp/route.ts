import { createMcpHandler } from '@modelcontextprotocol/server';
import { mcpEnabled, mcpViewer, type McpViewer } from '@/lib/mcp/auth';
import { buildMcpServer } from '@/lib/mcp/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// The Claude connector (MCP). Read-only lookups in lib/mcp/tools.ts, as the
// staff login behind the key (lib/mcp/auth.ts). Off until MCP_TEST_KEY and
// MCP_TEST_EMAIL are set. No session is kept between requests.
const handler = createMcpHandler(ctx => buildMcpServer(ctx.authInfo!.extra!.viewer as McpViewer), {
  maxRequestBodySize: 64 * 1024,
  onerror: err => console.error('[MCP]', err.message.slice(0, 300)),
});

const NO_STORE = { 'Cache-Control': 'no-store' };

async function serve(req: Request): Promise<Response> {
  if (!mcpEnabled()) return Response.json({ error: 'Not found' }, { status: 404, headers: NO_STORE });
  const viewer = await mcpViewer(req);
  if (!viewer) {
    console.warn('[SECURITY] mcp refused', JSON.stringify({ hasKey: req.headers.has('authorization') }));
    return Response.json({ error: 'Unauthorized' }, { status: 401, headers: { ...NO_STORE, 'WWW-Authenticate': 'Bearer' } });
  }
  return handler.fetch(req, { authInfo: { token: '', clientId: 'pilot', scopes: ['read'], extra: { viewer } } });
}

export { serve as GET, serve as POST, serve as DELETE };
