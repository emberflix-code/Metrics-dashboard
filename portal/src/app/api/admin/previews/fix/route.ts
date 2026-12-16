import { NextRequest, NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/staffAuth';
import { listAgencyAccounts, repairPreview, tokenForAccount } from '@/lib/previewRepair';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;
const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };
// The page sends small batches and shows progress between them; each repair
// is a few Meta calls + one download, so a batch stays well inside a request.
const MAX_PER_REQUEST = 8;
const KEY = /^(image|video):[A-Za-z0-9_-]{1,128}$/;

// POST { account, assetKeys: string[] } → per-creative result
export async function POST(req: NextRequest) {
  const staff = await requireStaffApi('sync.run');
  if (staff instanceof NextResponse) return staff;

  const body = await req.json().catch(() => ({})) as { account?: unknown; assetKeys?: unknown };
  const account = typeof body.account === 'string' ? body.account.replace(/^act_/i, '').trim() : '';
  const keys = Array.isArray(body.assetKeys) ? body.assetKeys.filter((k): k is string => typeof k === 'string' && KEY.test(k)) : [];
  if (!account || keys.length === 0) return NextResponse.json({ error: 'account and assetKeys are required' }, { status: 400, ...NO_STORE });
  if (keys.length > MAX_PER_REQUEST) return NextResponse.json({ error: `At most ${MAX_PER_REQUEST} per request` }, { status: 400, ...NO_STORE });
  if (!(await listAgencyAccounts()).some(a => a.id === account)) {
    return NextResponse.json({ error: 'Unknown ad account' }, { status: 404, ...NO_STORE });
  }

  let token: string;
  try { token = await tokenForAccount(account); }
  catch (err) { return NextResponse.json({ error: err instanceof Error ? err.message : 'No Meta connection' }, { status: 409, ...NO_STORE }); }

  const results = [];
  for (const key of keys) {
    try { results.push(await repairPreview(account, key, token, staff.email)); }
    catch (err) { results.push({ assetKey: key, result: 'error' as const, widthBefore: 0, widthAfter: null, message: err instanceof Error ? err.message : String(err) }); }
  }
  console.log('[PREVIEW-REPAIR]', JSON.stringify({ account, by: staff.email, results: results.map(r => `${r.assetKey}=${r.result}`) }));
  return NextResponse.json({ results }, NO_STORE);
}
