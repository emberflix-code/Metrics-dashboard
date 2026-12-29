import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { canSee } from '@/lib/features';
import { query } from '@/lib/db';
import { decrypt } from '@/lib/crypto';
import { checkGhlConnection } from '@/lib/ghlConnection';
import { ghlLocationId } from '@/lib/dashboardBuildRules';

export const dynamic = 'force-dynamic';

// Checks a GHL token and location before they're saved (lib/ghlConnection.ts).
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const staff = await requireStaffApi('clients.edit');
  if (staff instanceof NextResponse) return staff;
  if (!await canSee('build_dashboard', { email: staff.email, isAdmin: true })) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const body = await req.json().catch(() => null);
  const loc = ghlLocationId(String(body?.locationId || ''));
  if (!loc) return NextResponse.json({ error: 'That isn’t a GHL Location ID. Paste the ID, or the link of any page inside the club’s GHL account.' }, { status: 400 });
  const [client] = await query<{ name: string; enc: string }>(`SELECT name, COALESCE(ghl_token_enc, '') AS enc FROM clients WHERE id::text = $1`, [params.id]);
  if (!client) return NextResponse.json({ error: 'Client not found' }, { status: 404 });
  let token = String(body?.token || '').trim();
  if (!token && client.enc) {
    try { token = decrypt(client.enc); } catch { return NextResponse.json({ error: 'The saved token can’t be read any more. Paste a new one.' }, { status: 400 }); }
  }
  if (!token) return NextResponse.json({ error: 'Paste the token from GHL.' }, { status: 400 });
  if (/\s/.test(token) || token.length > 2000) return NextResponse.json({ error: 'That doesn’t look like a GHL token. It starts with “pit-”.' }, { status: 400 });

  const result = await checkGhlConnection({ id: params.id, name: client.name }, token, loc);
  return NextResponse.json(result, { status: 'error' in result ? 400 : 200, headers: { 'Cache-Control': 'no-store' } });
}
