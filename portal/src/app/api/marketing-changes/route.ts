import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { query } from '@/lib/db';
import { approvedChangesForClient } from '@/lib/marketingLog';

// The signed-in client's "What we changed" list: admin-approved changes only,
// in the approved wording, and nothing while the client's switch is off
// (see lib/marketingLog.ts approvedChangesForClient). Scoped to the session's
// own client; no client id is accepted from the request.
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const [cu] = await query<{ client_id: string }>(`SELECT client_id FROM client_users WHERE user_id = $1 LIMIT 1`, [session.user.id]);
  if (!cu) return NextResponse.json({ changes: [] }, { headers: { 'Cache-Control': 'no-store' } });
  const changes = await approvedChangesForClient(cu.client_id, { limit: 50 });
  return NextResponse.json({ changes }, { headers: { 'Cache-Control': 'no-store' } });
}
