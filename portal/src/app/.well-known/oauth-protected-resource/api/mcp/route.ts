import { SCOPE, appOrigin, resourceUrl } from '@/lib/mcp/oauth';

export const dynamic = 'force-dynamic';

// Tells Claude where to sign in for the connector (RFC 9728).
export function GET() {
  return Response.json({
    resource: resourceUrl(),
    resource_name: 'GMN Dashboard',
    authorization_servers: [appOrigin()],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ['header'],
  });
}
