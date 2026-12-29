import { NextRequest, NextResponse } from 'next/server';
import { getClientConnection, sanitizePaging, isMultiKeywordFilter, matchesCampaignFilter, metaErrorResponse, safeInsightFields, safeInsightLevel, safeLimit, safeTimeIncrement, safeAttributionWindows } from '@/lib/meta';

// Follows a Meta paging.next URL on the client's behalf (the browser never
// holds a Meta token). The URL comes from the browser, so it is untrusted:
//  - host must be exactly graph.facebook.com over https — the agency token is
//    attached to this request, so any other host would receive it;
//  - path must be /vNN.N/act_<id>/insights for an account in the session's
//    scope — the dashboard only ever pages insights, and allowing other paths
//    would let a client read any object the BM token can (lead forms, pages);
//  - the client's campaign-name filter is enforced here too, so a hand-edited
//    URL can't drop it and read other clubs on a shared ad account.
const PATH_RE = /^\/v\d+\.\d+\/act_(\d+)\/insights\/?$/;

type Filter = { field?: string; operator?: string; value?: unknown };

// Params Meta puts in an insights paging.next URL (plus `filtering`, which is
// rebuilt below). Anything else is dropped.
const NEXT_PAGE_PARAMS = new Set([
  'fields', 'level', 'limit', 'time_range', 'time_increment', 'action_attribution_windows',
  'filtering', 'after', 'before', 'access_token',
]);

export async function GET(req: NextRequest) {
  try {
    const { tokenForAccount, accountIds, campaignFilter } = await getClientConnection();
    const rawUrl = req.nextUrl.searchParams.get('url');
    if (!rawUrl) return NextResponse.json({ error: { message: 'Missing url param' } }, { status: 400 });

    let metaUrl: URL;
    try {
      metaUrl = new URL(rawUrl);
    } catch {
      return NextResponse.json({ error: { message: 'Invalid URL' } }, { status: 400 });
    }
    if (metaUrl.protocol !== 'https:' || metaUrl.hostname !== 'graph.facebook.com' || metaUrl.port !== '' || metaUrl.username || metaUrl.password) {
      console.warn('[SECURITY] next-page rejected host', JSON.stringify({ host: metaUrl.host, protocol: metaUrl.protocol }));
      return NextResponse.json({ error: { message: 'Invalid URL' } }, { status: 400 });
    }
    const pathMatch = metaUrl.pathname.match(PATH_RE);
    if (!pathMatch) {
      console.warn('[SECURITY] next-page rejected path', JSON.stringify({ path: metaUrl.pathname.slice(0, 200) }));
      return NextResponse.json({ error: { message: 'Invalid URL' } }, { status: 400 });
    }
    const accId = pathMatch[1];
    if (!accountIds.includes(accId)) {
      return NextResponse.json({ error: { message: 'Account not authorized' } }, { status: 403 });
    }
    const token = tokenForAccount(accId);

    // Graph honours a `method` override on GET; this proxy is read-only.
    metaUrl.searchParams.delete('method');
    // Same param rules as /api/meta/insights, so a hand-edited URL can't add
    // field expansions or other parameters the first page would refuse.
    const sp = metaUrl.searchParams;
    sp.set('fields', safeInsightFields(sp.get('fields')));
    if (sp.has('level')) sp.set('level', safeInsightLevel(sp.get('level')));
    if (sp.has('limit')) sp.set('limit', safeLimit(sp.get('limit'), 100));
    for (const [key, safe] of [['time_increment', safeTimeIncrement], ['action_attribution_windows', safeAttributionWindows]] as const) {
      if (!sp.has(key)) continue;
      const v = safe(sp.get(key));
      if (v) sp.set(key, v); else sp.delete(key);
    }
    for (const key of Array.from(sp.keys())) {
      if (!NEXT_PAGE_PARAMS.has(key)) sp.delete(key);
    }

    const multiKeyword = isMultiKeywordFilter(campaignFilter);
    if (campaignFilter && !multiKeyword) {
      // Single-keyword clients rely on Meta-side filtering (paging.next
      // carries the original `filtering`). Put it back if it was removed.
      let filters: Filter[] = [];
      try {
        const parsed = JSON.parse(metaUrl.searchParams.get('filtering') || '[]');
        if (Array.isArray(parsed)) filters = parsed;
      } catch { /* malformed → rebuilt below */ }
      const hasNameFilter = filters.some(f => f?.field === 'campaign.name' && f?.operator === 'CONTAIN' && f?.value === campaignFilter);
      if (!hasNameFilter) {
        filters = filters.filter(f => f?.field !== 'campaign.name');
        filters.push({ field: 'campaign.name', operator: 'CONTAIN', value: campaignFilter });
        metaUrl.searchParams.set('filtering', JSON.stringify(filters));
      }
    }

    // Replace any embedded token (Meta embeds it in paging.next) with ours
    metaUrl.searchParams.delete('access_token');
    metaUrl.searchParams.set('access_token', token);

    // Multi-keyword (region/umbrella) clients never send a name filter to Meta
    // in the first place (see /api/meta/{campaigns,adsets,ads,insights}), so
    // paging.next here carries no filter either — apply it locally on every
    // page, same as page 1, or subsequent pages would leak unfiltered rows.
    const res = await fetch(metaUrl.toString());
    const json = await res.json();
    if (multiKeyword && Array.isArray(json?.data)) {
      json.data = json.data.filter((row: { campaign_name?: string; campaign?: { name?: string }; name?: string }) => {
        const name = row.campaign_name || row.campaign?.name || row.name || '';
        return matchesCampaignFilter(name, campaignFilter);
      });
    }
    return NextResponse.json(sanitizePaging(json), { status: res.status });
  } catch (err: unknown) {
    return metaErrorResponse(err);
  }
}
