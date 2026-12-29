import { NextRequest, NextResponse } from 'next/server';
import { getClientConnection, sanitizePaging, isMultiKeywordFilter, matchesCampaignFilter, metaErrorResponse, safeEntityFields, safeLimit } from '@/lib/meta';

export async function GET(req: NextRequest) {
  try {
    const { tokenForAccount, accountIds, campaignFilter } = await getClientConnection();
    const sp = req.nextUrl.searchParams;

    const accountId = sp.get('account_id')?.replace(/^act_/i, '');
    if (!accountId) return NextResponse.json({ error: { message: 'Missing account_id' } }, { status: 400 });
    if (!accountIds.includes(accountId)) return NextResponse.json({ error: { message: 'Account not authorized' } }, { status: 403 });
    const token = tokenForAccount(accountId);

    const url = new URL(`https://graph.facebook.com/v22.0/act_${accountId}/campaigns`);
    // Plain known field names only: Graph field expansion would bypass the
    // campaign-name filter (see safeEntityFields in lib/meta).
    url.searchParams.set('fields', safeEntityFields(sp.get('fields')));
    url.searchParams.set('limit', safeLimit(sp.get('limit'), 200));

    // Include DELETED + ARCHIVED. effective_status alone misses truly-deleted
    // campaigns (Meta separates "live status" from "configured status"), so we
    // also filter on configured_status. Most endpoints honor one or the other;
    // including both makes the request robust across both code paths.
    const ALL_STATUSES = ['ACTIVE','PAUSED','DELETED','PENDING_REVIEW','DISAPPROVED','PREAPPROVED','PENDING_BILLING_INFO','CAMPAIGN_PAUSED','ARCHIVED','ADSET_PAUSED','IN_PROCESS','WITH_ISSUES'];
    const filters: { field: string; operator: string; value: string | string[] }[] = [
      { field: 'effective_status', operator: 'IN', value: ALL_STATUSES },
    ];
    // Meta's CONTAIN only matches one substring — multi-keyword (region/umbrella)
    // filters are applied locally below instead of sent to Meta.
    const multiKeyword = isMultiKeywordFilter(campaignFilter);
    if (campaignFilter && !multiKeyword) {
      filters.push({ field: 'name', operator: 'CONTAIN', value: campaignFilter });
    }
    url.searchParams.set('filtering', JSON.stringify(filters));

    url.searchParams.set('access_token', token);

    const res = await fetch(url.toString());
    const json = await res.json();
    if (multiKeyword && Array.isArray(json?.data)) {
      json.data = json.data.filter((c: { name?: string }) => matchesCampaignFilter(c.name || '', campaignFilter));
    }
    return NextResponse.json(sanitizePaging(json), { status: res.status });
  } catch (err: unknown) {
    return metaErrorResponse(err);
  }
}
