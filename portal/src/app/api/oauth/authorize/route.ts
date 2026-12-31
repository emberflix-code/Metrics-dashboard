import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getStaff, logAccess } from '@/lib/staffAuth';
import { viewerFor } from '@/lib/mcp/auth';
import { NO_STORE, backToApp, createCode, openTicket } from '@/lib/mcp/oauth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const page = (message: string, status: number) => new Response(message, { status, headers: { ...NO_STORE, 'Content-Type': 'text/plain; charset=utf-8' } });

// The Allow and Cancel buttons on /oauth/authorize. The ticket in the form was
// sealed by that page for this login, so nothing else can press them.
export async function POST(req: Request) {
  const form = new URLSearchParams(await req.text());
  const session = await getServerSession(authOptions);
  const ticket = session?.user?.id ? openTicket(form.get('ticket') || '', session.user.id) : null;
  if (!ticket) return page('This page expired. Go back to Claude and click Connect again.', 400);
  const back = (answer: Record<string, string>) => new Response(null, { status: 303, headers: { ...NO_STORE, Location: backToApp(ticket, answer) } });

  if (form.get('choice') !== 'allow') return back({ error: 'access_denied' });
  const staff = (await getStaff())?.staff;
  if (!staff || session!.user.impersonatedBy || !(await viewerFor(staff.id))) return page('This login can’t connect Claude.', 403);
  const code = await createCode(ticket);
  await logAccess(staff, { id: staff.id, email: staff.email }, 'claude_connected', { app: ticket.app.name });
  return back({ code });
}
