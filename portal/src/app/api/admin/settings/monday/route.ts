import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi, logAccess } from '@/lib/staffAuth';
import { query } from '@/lib/db';
import { encrypt } from '@/lib/crypto';
import { canSee } from '@/lib/features';
import { MondayError, verifyMondayToken } from '@/lib/monday';

// Agency monday.com API token (061_monday_token.sql), used read-only by the
// Fulfillment sheet page. The token itself is never sent back to the browser.
// Superadmins only until the Fulfillment sheet is turned on for the team.
async function gate() {
  const staff = await requireStaffApi('settings.tokens');
  if (staff instanceof NextResponse) return staff;
  return await canSee('fulfillment_sheet', { email: staff.email, isAdmin: true }) ? staff : NextResponse.json({ error: 'Not found' }, { status: 404 });
}

export async function GET() {
  const staff = await gate();
  if (staff instanceof NextResponse) return staff;
  const [r] = await query<{ token_enc: string | null; account_name: string; user_name: string; updated_by: string; updated_at: string }>(
    `SELECT token_enc, account_name, user_name, updated_by, updated_at FROM agency_monday_token WHERE id = 1`);
  return NextResponse.json(r?.token_enc
    ? { connected: true, accountName: r.account_name, userName: r.user_name, updatedBy: r.updated_by, updatedAt: r.updated_at }
    : { connected: false });
}

export async function POST(req: NextRequest) {
  const staff = await gate();
  if (staff instanceof NextResponse) return staff;
  const body = await req.json().catch(() => ({}));
  const token = typeof body.access_token === 'string' ? body.access_token.trim() : '';
  if (!token || token.length > 2000 || /\s/.test(token)) return NextResponse.json({ error: 'Paste the monday.com API token' }, { status: 400 });
  try {
    const who = await verifyMondayToken(token);
    await query(
      `INSERT INTO agency_monday_token (id, token_enc, account_name, user_name, updated_by, updated_at) VALUES (1, $1, $2, $3, $4, NOW())
       ON CONFLICT (id) DO UPDATE SET token_enc = EXCLUDED.token_enc, account_name = EXCLUDED.account_name, user_name = EXCLUDED.user_name,
         updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [encrypt(token), who.accountName, who.userName, staff.email]);
    await logAccess(staff, { id: null, email: '' }, 'monday_token_saved', { account: who.accountName, user: who.userName });
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof MondayError) return NextResponse.json({ error: err.message }, { status: 400 });
    console.error('[monday token] save failed', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Could not save the token.' }, { status: 500 });
  }
}

export async function DELETE() {
  const staff = await gate();
  if (staff instanceof NextResponse) return staff;
  await query(`DELETE FROM agency_monday_token WHERE id = 1`);
  await logAccess(staff, { id: null, email: '' }, 'monday_token_removed');
  return NextResponse.json({ ok: true });
}
