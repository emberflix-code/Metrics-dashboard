import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { recordApiFlag } from '@/lib/apiFlags';

export const dynamic = 'force-dynamic';

// Any /api address with no route of its own lands here (real routes always
// win). The app never calls an address that doesn't exist, so a signed-in
// browser doing it is logged for the Activity page's "looks automated" list
// (lib/apiFlags.ts). Signed-out requests (bots scanning the site) aren't.
const MESSAGE = 'Not found';

async function handle(): Promise<NextResponse> {
  try {
    const session = await getServerSession(authOptions);
    if (session?.user?.id) {
      await recordApiFlag({ id: session.user.id, email: session.user.email || '', role: session.user.role || '' }, 'unknown_address', { status: 404, message: MESSAGE });
    }
  } catch { /* never let logging change the answer */ }
  return NextResponse.json({ error: MESSAGE }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
