import { NextRequest, NextResponse } from 'next/server';
import { getClientConnection, sanitizePaging, isMultiKeywordFilter, matchesCampaignFilter, metaErrorResponse, safeInsightFields, safeInsightLevel, safeLimit, safeTimeIncrement, safeAttributionWindows } from '@/lib/meta';

export async function GET(req: NextRequest) {
  try {
    const { tokenForAccount, accountIds, campaignFilter } = await getClientConnection();
    const sp = req.nextUrl.searchParams;

    const accountId = sp.get('account_id')?.replace(/^act_/i, '');
    if (!accountId) return NextResponse.json({ error: { message: 'Missing account_id' } }, { status: 400 });
    if (!accountIds.includes(accountId)) return NextResponse.json({ error: { message: 'Account not authorized' } }, { status: 403 });
    const token = tokenForAccount(accountId);

    // Meta's CONTAIN only matches one substring — multi-keyword (region/umbrella)
    // filters are applied locally below instead of sent to Meta. That requires
    // campaign_name in the response regardless of what the caller asked for.
    const multiKeyword = isMultiKeywordFilter(campaignFilter);
    // Plain known field names only (see safeInsightFields in lib/meta).
    const requestedFields = safeInsightFields(sp.get('fields'));
    const needsCampaignName = multiKeyword && !requestedFields.split(',').includes('campaign_name');

    const url = new URL(`https://graph.facebook.com/v22.0/act_${accountId}/insights`);
    url.searchParams.set('fields', needsCampaignName ? `${requestedFields},campaign_name` : requestedFields);
    const level = safeInsightLevel(sp.get('level'));
    url.searchParams.set('level', level);
    url.searchParams.set('time_range', sp.get('time_range') || '{}');
    url.searchParams.set('limit', safeLimit(sp.get('limit'), 100));
    const timeIncrement = safeTimeIncrement(sp.get('time_increment'));
    if (timeIncrement) url.searchParams.set('time_increment', timeIncrement);
    const windows = safeAttributionWindows(sp.get('action_attribution_windows'));
    if (windows) url.searchParams.set('action_attribution_windows', windows);

    // Meta's /insights endpoint silently drops DELETED + ARCHIVED entities
    // unless we explicitly opt them in. Mirroring Meta BM's "All statuses"
    // mode at every level so spend reconciles with the BM screenshot total.
    const ALL_STATUSES = ['ACTIVE','PAUSED','DELETED','PENDING_REVIEW','DISAPPROVED','PREAPPROVED','PENDING_BILLING_INFO','CAMPAIGN_PAUSED','ARCHIVED','ADSET_PAUSED','IN_PROCESS','WITH_ISSUES'];
    const nameFilter = campaignFilter && !multiKeyword
      ? [{ field: 'campaign.name', operator: 'CONTAIN', value: campaignFilter }]
      : [];
    if (level === 'campaign') {
      url.searchParams.set('filtering', JSON.stringify([
        { field: 'campaign.effective_status', operator: 'IN', value: ALL_STATUSES },
        ...nameFilter,
      ]));
    } else if (level === 'adset') {
      url.searchParams.set('filtering', JSON.stringify([
        { field: 'adset.effective_status', operator: 'IN', value: ALL_STATUSES },
        ...nameFilter,
      ]));
    } else if (level === 'ad') {
      url.searchParams.set('filtering', JSON.stringify([
        { field: 'ad.effective_status', operator: 'IN', value: ALL_STATUSES },
        ...nameFilter,
      ]));
    } else if (nameFilter.length > 0) {
      url.searchParams.set('filtering', JSON.stringify(nameFilter));
    }

    url.searchParams.set('access_token', token);

    const res = await fetch(url.toString());
    const json = await res.json();
    if (multiKeyword && Array.isArray(json?.data)) {
      json.data = json.data.filter((row: { campaign_name?: string }) => matchesCampaignFilter(row.campaign_name || '', campaignFilter));
      if (needsCampaignName) {
        for (const row of json.data) delete row.campaign_name;
      }
    }
    return NextResponse.json(sanitizePaging(json), { status: res.status });
  } catch (err: unknown) {
    return metaErrorResponse(err);
  }
}
