import { NextRequest, NextResponse } from 'next/server';
import { getClientConnection, isMultiKeywordFilter, matchesCampaignFilter, resolveResultsFromActions } from '@/lib/meta';
import { isIsoDate, clampToMetaLookback, mapWithConcurrency } from '@/lib/dateGuard';

// One row per ad's insights (raw from Meta).
interface AdInsight {
  ad_id: string;
  ad_name?: string;
  campaign_name?: string;
  adset_name?: string;
  effective_status?: string;
  spend?: string;
  impressions?: string;
  inline_link_clicks?: string;
  reach?: string;
  actions?: { action_type: string; value: string }[];
}

// Creative metadata from /ads?fields=creative{...}
interface AdCreative {
  id?: string;                       // ad ID
  effective_status?: string;
  creative?: {
    id?: string;
    image_url?: string;
    image_hash?: string;
    thumbnail_url?: string;
    video_id?: string;
    body?: string;
    title?: string;
    object_story_spec?: {
      page_id?: string;
      link_data?: {
        picture?: string;
        message?: string;
        name?: string;
        child_attachments?: {
          image_hash?: string;
          picture?: string;
          link?: string;
          name?: string;
          description?: string;
        }[];
      };
      video_data?: {
        image_url?: string;
        video_id?: string;
        title?: string;
        message?: string;
      };
    };
  };
}

interface CreativeRow {
  assetKey: string;            // hash, video_id, or fallback creative_id
  type: 'image' | 'video' | 'carousel-slide' | 'unknown';
  thumbnail: string | null;
  videoSource: string | null;  // playable video URL when type === 'video'
  videoId: string | null;      // underlying video asset ID (for Open in Ads Manager links)
  body: string | null;         // ad copy
  title: string | null;        // headline
  sampleAdName: string;
  sampleAdId: string;
  // Aggregate metrics
  spend: number;
  results: number;
  impressions: number;
  linkClicks: number;
  reach: number;
  // Derived for client (also reproducible there, but cheap to compute once)
  ctr: number;
  cpl: number;
  // Per-ad breakdown (drawer)
  ads: { id: string; name: string; status: string; spend: number; results: number; impressions: number; linkClicks: number }[];
}

/**
 * Pass-through. We tried to enlarge Meta's 64x64 stp-encoded thumbnails
 * by modifying the `stp` param (delete or bump pNxN), but the CDN's
 * `_nc_tpa` signature validation rejects any change, so the modified
 * URL 403s. Left as a no-op until we find a Meta endpoint that returns
 * a higher-res URL natively.
 */
function unscaleMetaImage(url: string | null | undefined): string | null {
  return url ?? null;
}

// Return partial pages when Meta hard-fails mid-pagination. Throwing away
// everything when page 3 of 10 fails is worse than rendering what we got —
// the client-side dedup is idempotent and users prefer "some creatives" over
// "empty grid". Only throws when the FIRST page fails (nothing to salvage).
async function fetchAll<T>(url: URL, token: string): Promise<T[]> {
  const out: T[] = [];
  const initial = url.toString();
  let next: string | null = initial.includes('access_token=') ? initial : `${initial}&access_token=${token}`;
  let safety = 25;
  let isFirstPage = true;
  while (next && safety-- > 0) {
    let json: { data?: T[]; error?: { message?: string; code?: number; error_subcode?: number; error_user_msg?: string; error_user_title?: string }; paging?: { next?: string } } | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      const res: Response = await fetch(next);
      json = await res.json();
      const err = json?.error;
      if (!err) break;
      const title = (err.error_user_title || '').toLowerCase();
      const transient = err.code === 1 || err.code === 2 || title.includes('unknown error') || title.includes('temporarily');
      if (!transient || attempt === 2) break;
      await new Promise(r => setTimeout(r, 800 * (attempt + 1)));
    }
    if (json?.error) {
      const scrubbed = next.replace(/access_token=[^&]+/, 'access_token=REDACTED');
      console.error('[CREATIVES-META-ERR]', JSON.stringify({ url: scrubbed, error: json.error, page: isFirstPage ? 'first' : 'mid' }));
      if (isFirstPage) throw new Error(json.error.message || 'Meta API error');
      // Mid-pagination failure: return what we have. Better than a blank grid.
      return out;
    }
    if (Array.isArray(json?.data)) out.push(...json!.data!);
    next = json?.paging?.next || null;
    isFirstPage = false;
  }
  return out;
}

export async function GET(req: NextRequest) {
  try {
    const { tokenForAccount, accountIds, campaignFilter } = await getClientConnection();
    const sp = req.nextUrl.searchParams;

    const accountId = sp.get('account_id')?.replace(/^act_/i, '');
    if (!accountId) return NextResponse.json({ error: { message: 'Missing account_id' } }, { status: 400 });
    if (!accountIds.includes(accountId)) return NextResponse.json({ error: { message: 'Account not authorized' } }, { status: 403 });
    const token = tokenForAccount(accountId);

    const timeRange = sp.get('time_range') || '{}';
    const attribution = sp.get('action_attribution_windows') || '["7d_click","1d_view","1d_ev"]';

    // Meta's /insights silently drops DELETED + ARCHIVED entities unless
    // explicitly opted in (same fix already applied in insights/route.ts —
    // see its comment). Without this, an account whose only campaigns are
    // archived gets zero ad-level rows here even though account-level KPI
    // insights (which use the same opt-in) still show spend for the range.

    // 1) Insights at ad level — the metrics we need.
    // Wide date ranges on high-ad-count accounts trip Meta's per-request row
    // cap (code:1 "reduce the amount of data") even at level=ad without
    // breakdowns. Chunk into 3-day windows and sum metrics per ad_id.
    let parsedRange: { since?: string; until?: string } = {};
    try { parsedRange = JSON.parse(timeRange); } catch {}
    // Bound the range to what Meta can serve (37 months, up to today) so a
    // wide range can't fan out into thousands of chunk calls.
    if (isIsoDate(parsedRange.since) && isIsoDate(parsedRange.until)) {
      parsedRange = clampToMetaLookback(parsedRange.since, parsedRange.until);
    } else if (parsedRange.since || parsedRange.until) {
      return NextResponse.json({ error: { message: 'Invalid time_range' } }, { status: 400 });
    }
    const CHUNK_DAYS = 3;
    const chunks: { since: string; until: string }[] = [];
    if (parsedRange.since && parsedRange.until) {
      const startMs = Date.parse(parsedRange.since + 'T00:00:00Z');
      const endMs = Date.parse(parsedRange.until + 'T00:00:00Z');
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
        for (let cursor = startMs; cursor <= endMs; cursor += CHUNK_DAYS * 86400000) {
          const chunkEnd = Math.min(cursor + (CHUNK_DAYS - 1) * 86400000, endMs);
          chunks.push({
            since: new Date(cursor).toISOString().slice(0, 10),
            until: new Date(chunkEnd).toISOString().slice(0, 10),
          });
        }
      }
    }
    if (chunks.length === 0) chunks.push({ since: parsedRange.since || '', until: parsedRange.until || '' });

    // Meta's CONTAIN only matches one substring — multi-keyword (region/umbrella)
    // filters are applied locally after fetching instead of sent to Meta.
    const multiKeyword = isMultiKeywordFilter(campaignFilter);

    const INSIGHTS_ALL_STATUSES = ['ACTIVE','PAUSED','DELETED','PENDING_REVIEW','DISAPPROVED','PREAPPROVED','PENDING_BILLING_INFO','CAMPAIGN_PAUSED','ARCHIVED','ADSET_PAUSED','IN_PROCESS','WITH_ISSUES'];
    const buildInsightsUrl = (chunkRange: string) => {
      const u = new URL(`https://graph.facebook.com/v22.0/act_${accountId}/insights`);
      u.searchParams.set('fields', 'ad_id,ad_name,campaign_name,adset_name,spend,impressions,inline_link_clicks,reach,actions');
      u.searchParams.set('level', 'ad');
      u.searchParams.set('time_range', chunkRange);
      u.searchParams.set('limit', '500');
      u.searchParams.set('action_attribution_windows', attribution);
      const insightsFilter: { field: string; operator: string; value: string | string[] }[] = [
        { field: 'ad.effective_status', operator: 'IN', value: INSIGHTS_ALL_STATUSES },
      ];
      if (campaignFilter && !multiKeyword) insightsFilter.push({ field: 'campaign.name', operator: 'CONTAIN', value: campaignFilter });
      u.searchParams.set('filtering', JSON.stringify(insightsFilter));
      return u;
    };

    // 2) Ads + their creative metadata (one call thanks to field expansion).
    // Only ACTIVE/PAUSED/CAMPAIGN_PAUSED/ADSET_PAUSED — widening this to
    // ARCHIVED/DELETED forces Meta to enumerate every historic ad on the
    // account before filtering, which trips the per-request row cap (code:1)
    // on high-ad-count accounts (see the insights comment above re: AF
    // Regional Omega) and, fanned out across "All Accounts", the per-user
    // rate limit (code:17 "User request limit reached"). Any ad that appears
    // in insights but not in this /ads response gets backfilled individually
    // by ID below instead (accounts whose only campaigns are archived, e.g.
    // a wound-down client, rely entirely on that backfill).
    // Ads are matched to insights by ad_id below, and insights are already
    // filtered by campaign name, so this fetch doesn't need its own name
    // filter even in the multi-keyword case.
    const adsUrl = new URL(`https://graph.facebook.com/v22.0/act_${accountId}/ads`);
    adsUrl.searchParams.set(
      'fields',
      'id,effective_status,creative{id,image_url,image_hash,thumbnail_url,video_id,body,title,object_story_spec}'
    );
    // Meta's ad-level pagination gets rejected with code:1 on high-ad-count
    // accounts when limit is too high. 50 gives Meta room to keep the response
    // under the cap even when creative{...} expansion adds nested fields.
    adsUrl.searchParams.set('limit', '50');
    const adsFilter: { field: string; operator: string; value: string | string[] }[] = [
      { field: 'effective_status', operator: 'IN', value: ['ACTIVE','PAUSED','CAMPAIGN_PAUSED','ADSET_PAUSED'] },
    ];
    if (campaignFilter && !multiKeyword) adsFilter.push({ field: 'campaign.name', operator: 'CONTAIN', value: campaignFilter });
    adsUrl.searchParams.set('filtering', JSON.stringify(adsFilter));

    // Fetch insights chunks in parallel; if any chunk fails, keep going with
    // the rest rather than throwing the whole request away.
    // At most 6 chunk requests in flight, so one wide range can't burst
    // hundreds of calls at Meta and trip code 17 for the whole BM.
    const insightsChunksPromise = mapWithConcurrency(chunks, 6, c =>
      fetchAll<AdInsight>(buildInsightsUrl(JSON.stringify({ since: c.since, until: c.until })), token)
        .catch((e: unknown) => {
          console.log('[CREATIVES-DIAG-CHUNKERR]', JSON.stringify({ chunk: c, message: e instanceof Error ? e.message : String(e) }));
          return [] as AdInsight[];
        })
    );
    // TEMP diagnostic: isolate whether ad.effective_status + campaign.name
    // combined filtering is what zeroes out results, by trying the same
    // first chunk with each filter alone. Fire-and-forget, doesn't affect
    // the real response.
    if (chunks.length > 0) {
      const diagChunk = chunks[0];
      const diagRange = JSON.stringify({ since: diagChunk.since, until: diagChunk.until });
      const noNameUrl = new URL(`https://graph.facebook.com/v22.0/act_${accountId}/insights`);
      noNameUrl.searchParams.set('fields', 'ad_id,spend');
      noNameUrl.searchParams.set('level', 'ad');
      noNameUrl.searchParams.set('time_range', diagRange);
      noNameUrl.searchParams.set('limit', '500');
      noNameUrl.searchParams.set('filtering', JSON.stringify([{ field: 'ad.effective_status', operator: 'IN', value: INSIGHTS_ALL_STATUSES }]));
      const noStatusUrl = new URL(`https://graph.facebook.com/v22.0/act_${accountId}/insights`);
      noStatusUrl.searchParams.set('fields', 'ad_id,spend');
      noStatusUrl.searchParams.set('level', 'ad');
      noStatusUrl.searchParams.set('time_range', diagRange);
      noStatusUrl.searchParams.set('limit', '500');
      if (campaignFilter && !multiKeyword) noStatusUrl.searchParams.set('filtering', JSON.stringify([{ field: 'campaign.name', operator: 'CONTAIN', value: campaignFilter }]));
      const bareUrl = new URL(`https://graph.facebook.com/v22.0/act_${accountId}/insights`);
      bareUrl.searchParams.set('fields', 'ad_id,spend');
      bareUrl.searchParams.set('level', 'ad');
      bareUrl.searchParams.set('time_range', diagRange);
      bareUrl.searchParams.set('limit', '500');
      Promise.all([
        fetch(`${noNameUrl.toString()}&access_token=${token}`).then(r => r.json()).catch(e => ({ error: String(e) })),
        fetch(`${noStatusUrl.toString()}&access_token=${token}`).then(r => r.json()).catch(e => ({ error: String(e) })),
        fetch(`${bareUrl.toString()}&access_token=${token}`).then(r => r.json()).catch(e => ({ error: String(e) })),
      ]).then(([statusOnly, nameOnly, bare]) => {
        console.log('[CREATIVES-DIAG-ISOLATE]', JSON.stringify({
          range: diagRange,
          statusOnlyCount: statusOnly?.data?.length ?? null, statusOnlyErr: statusOnly?.error ?? null,
          nameOnlyCount: nameOnly?.data?.length ?? null, nameOnlyErr: nameOnly?.error ?? null,
          bareCount: bare?.data?.length ?? null, bareErr: bare?.error ?? null,
        }));
      }).catch(() => {});
    }
    // Same non-fatal treatment as the insights chunks: a rate-limited or
    // failed /ads call shouldn't kill the whole response — rows still render
    // via the CASE 5 fallback (no thumbnail) using insights alone, and the
    // per-ad backfill below gets a chance to fill in what it can.
    let adsFetchFailed = false;
    const [insightsChunkedRaw, ads] = await Promise.all([
      insightsChunksPromise,
      fetchAll<AdCreative>(adsUrl, token).catch((e: unknown) => {
        adsFetchFailed = true;
        console.log('[CREATIVES-DIAG-ADSERR]', JSON.stringify({ message: e instanceof Error ? e.message : String(e) }));
        return [] as AdCreative[];
      }),
    ]);
    const insightsChunked = multiKeyword
      ? insightsChunkedRaw.map(chunk => chunk.filter(row => matchesCampaignFilter(row.campaign_name || '', campaignFilter)))
      : insightsChunkedRaw;

    // Sum metrics per ad_id across chunks. Actions arrays are concatenated
    // then re-aggregated by action_type in resolveResultsFromActions().
    const insightByAdId = new Map<string, AdInsight>();
    for (const chunk of insightsChunked) {
      for (const row of chunk) {
        if (!row.ad_id) continue;
        const existing = insightByAdId.get(row.ad_id);
        if (!existing) {
          insightByAdId.set(row.ad_id, { ...row });
          continue;
        }
        existing.spend = String((parseFloat(existing.spend || '0') || 0) + (parseFloat(row.spend || '0') || 0));
        existing.impressions = String((parseInt(existing.impressions || '0', 10) || 0) + (parseInt(row.impressions || '0', 10) || 0));
        existing.inline_link_clicks = String((parseInt(existing.inline_link_clicks || '0', 10) || 0) + (parseInt(row.inline_link_clicks || '0', 10) || 0));
        // Reach is not additive across time — Meta reports unique users per
        // window. Summing is the best we can do without a separate account-
        // wide reach call; slight over-count is acceptable for creative
        // ranking purposes since users rank by spend anyway.
        existing.reach = String((parseInt(existing.reach || '0', 10) || 0) + (parseInt(row.reach || '0', 10) || 0));
        // Merge actions by action_type: sum values.
        const merged: Record<string, number> = {};
        for (const a of (existing.actions || [])) merged[a.action_type] = (merged[a.action_type] || 0) + (parseInt(a.value || '0', 10) || 0);
        for (const a of (row.actions || [])) merged[a.action_type] = (merged[a.action_type] || 0) + (parseInt(a.value || '0', 10) || 0);
        existing.actions = Object.entries(merged).map(([action_type, value]) => ({ action_type, value: String(value) }));
      }
    }
    const insights: AdInsight[] = Array.from(insightByAdId.values());
    console.log('[CREATIVES-DIAG]', JSON.stringify({ accountId, timeRange, chunkCount: chunks.length, chunkSizes: insightsChunked.map(c => c.length), insightsCount: insights.length, adsCount: ads.length, campaignFilter: campaignFilter || null, sampleAdIds: insights.slice(0, 3).map(r => r.ad_id) }));

    // Index creative metadata by ad ID.
    const creativeByAdId = new Map<string, AdCreative>();
    for (const ad of ads) {
      if (ad.id) creativeByAdId.set(ad.id, ad);
    }

    // Backfill creative metadata for ads insights found but the status-
    // filtered /ads fetch above didn't (archived/deleted ads — most of an
    // account's history, or its entirety for a wound-down client). A plain
    // ?ids= lookup has no status filter, so these resolve fine; batched at
    // Meta's 50-ID cap to stay off the per-user rate limit (code:17).
    // Capped: a live per-request route can't afford metaSync's time-boxed,
    // multi-run convergence for a huge backlog. On accounts where this cap
    // bites, most rows still render via insights alone (CASE 5 fallback,
    // no thumbnail) rather than the request stalling or tripping code:17.
    // Skip entirely if the primary /ads call itself failed (e.g. code:17) —
    // firing more requests at the same throttled account would just compound
    // the rate limit instead of recovering from it.
    const AD_BACKFILL_LIMIT = 300;
    const missingAdIds = adsFetchFailed
      ? []
      : insights.map(r => r.ad_id).filter(id => id && !creativeByAdId.has(id)).slice(0, AD_BACKFILL_LIMIT);
    const AD_LOOKUP_CHUNK = 50;
    for (let i = 0; i < missingAdIds.length; i += AD_LOOKUP_CHUNK) {
      const chunk = missingAdIds.slice(i, i + AD_LOOKUP_CHUNK);
      try {
        const u = new URL('https://graph.facebook.com/v22.0/');
        u.searchParams.set('ids', chunk.join(','));
        u.searchParams.set('fields', 'id,effective_status,creative{id,image_url,image_hash,thumbnail_url,video_id,body,title,object_story_spec}');
        u.searchParams.set('access_token', token);
        const res = await fetch(u.toString());
        const json = await res.json() as Record<string, AdCreative | { error?: unknown }>;
        for (const id of chunk) {
          const entry = json[id];
          if (entry && !('error' in entry) && (entry as AdCreative).id) creativeByAdId.set(id, entry as AdCreative);
        }
      } catch { /* leave these ads without metadata; still render via CASE 5 fallback */ }
    }

    // For each insight row, derive the asset identity (or identities, if a carousel).
    // Per the agreed scope: one row per slide for carousels.
    interface PerSlide {
      assetKey: string;
      type: CreativeRow['type'];
      thumbnail: string | null;
      videoId: string | null;
      body: string | null;
      title: string | null;
      adId: string;
      adName: string;
      campaignName: string;
      status: string;
      spend: number;
      results: number;
      impressions: number;
      linkClicks: number;
      reach: number;
      // Weight when splitting metrics across N carousel slides (1 for non-carousels).
      // 1 / slideCount so summed metrics stay consistent with the ad's true totals.
      weight: number;
    }
    const perSlide: PerSlide[] = [];

    for (const ins of insights) {
      if (!ins.ad_id) continue;
      const ad = creativeByAdId.get(ins.ad_id);
      const creative = ad?.creative;
      const spend = parseFloat(ins.spend || '0') || 0;
      const impressions = parseInt(ins.impressions || '0', 10) || 0;
      const linkClicks = parseInt(ins.inline_link_clicks || '0', 10) || 0;
      const reach = parseInt(ins.reach || '0', 10) || 0;
      const results = resolveResultsFromActions(ins.actions, ins.campaign_name);

      const linkData = creative?.object_story_spec?.link_data;
      const videoData = creative?.object_story_spec?.video_data;
      const carouselSlides = linkData?.child_attachments;
      // Common copy fields used by every CASE below — first non-empty wins.
      const adBody = videoData?.message || linkData?.message || creative?.body || null;
      const adTitle = videoData?.title || linkData?.name || creative?.title || null;

      // CASE 1: carousel — emit one slide per child_attachment, splitting metrics evenly.
      if (carouselSlides && carouselSlides.length > 0) {
        const weight = 1 / carouselSlides.length;
        for (let i = 0; i < carouselSlides.length; i++) {
          const slide = carouselSlides[i];
          const key = slide.image_hash || `${creative?.id || ins.ad_id}#slide${i}`;
          perSlide.push({
            assetKey: key,
            type: 'carousel-slide',
            thumbnail: unscaleMetaImage(slide.picture),
            videoId: null,
            body: slide.description || adBody,
            title: slide.name || adTitle,
            adId: ins.ad_id,
            adName: ins.ad_name || ad?.id || '(unnamed)',
            campaignName: ins.campaign_name || '',
            status: ad?.effective_status || ins.effective_status || 'UNKNOWN',
            spend: spend * weight,
            results: results * weight,
            impressions: impressions * weight,
            linkClicks: linkClicks * weight,
            reach: Math.round(reach * weight),
            weight,
          });
        }
        continue;
      }

      // CASE 2: video. Prefer the SOURCE asset id from object_story_spec.video_data — that's
      // the underlying uploaded video. The top-level creative.video_id is a per-ad derivative,
      // so using it splits ads that actually share the same source video into separate cards.
      const sourceVideoId = videoData?.video_id || creative?.video_id;
      if (sourceVideoId) {
        const thumb = unscaleMetaImage(videoData?.image_url || creative?.thumbnail_url || creative?.image_url);
        perSlide.push({
          assetKey: `video:${sourceVideoId}`,
          type: 'video',
          thumbnail: thumb,
          videoId: sourceVideoId,
          body: adBody,
          title: adTitle,
          adId: ins.ad_id,
          adName: ins.ad_name || '(unnamed)',
          campaignName: ins.campaign_name || '',
          status: ad?.effective_status || ins.effective_status || 'UNKNOWN',
          spend, results, impressions, linkClicks, reach,
          weight: 1,
        });
        continue;
      }

      // CASE 3: single image.
      if (creative?.image_hash || creative?.image_url || linkData?.picture) {
        const hash = creative?.image_hash;
        const thumb = unscaleMetaImage(linkData?.picture || creative?.image_url || creative?.thumbnail_url);
        const key = hash ? `image:${hash}` : `creative:${creative?.id || ins.ad_id}`;
        perSlide.push({
          assetKey: key,
          type: 'image',
          thumbnail: thumb,
          videoId: null,
          body: adBody,
          title: adTitle,
          adId: ins.ad_id,
          adName: ins.ad_name || '(unnamed)',
          campaignName: ins.campaign_name || '',
          status: ad?.effective_status || ins.effective_status || 'UNKNOWN',
          spend, results, impressions, linkClicks, reach,
          weight: 1,
        });
        continue;
      }

      // CASE 4: thumbnail-only image (DCO output, or older creatives with neither image_hash
      // nor video_id set). The thumbnail URL is signed and ephemeral, so strip the query
      // string and use the path as the asset key — same image = same path.
      if (creative?.thumbnail_url) {
        let key = creative.thumbnail_url;
        try { const u = new URL(creative.thumbnail_url); key = `thumb:${u.pathname}`; } catch { /* keep raw */ }
        perSlide.push({
          assetKey: key,
          type: 'image',
          thumbnail: unscaleMetaImage(creative.thumbnail_url),
          videoId: null,
          body: adBody,
          title: adTitle,
          adId: ins.ad_id,
          adName: ins.ad_name || '(unnamed)',
          campaignName: ins.campaign_name || '',
          status: ad?.effective_status || ins.effective_status || 'UNKNOWN',
          spend, results, impressions, linkClicks, reach,
          weight: 1,
        });
        continue;
      }

      // CASE 5: truly unknown / DCO with nothing to render — group by creative_id last.
      perSlide.push({
        assetKey: `creative:${creative?.id || ins.ad_id}`,
        type: 'unknown',
        thumbnail: null,
        videoId: null,
        body: adBody,
        title: adTitle,
        adId: ins.ad_id,
        adName: ins.ad_name || '(unnamed)',
        campaignName: ins.campaign_name || '',
        status: ad?.effective_status || ins.effective_status || 'UNKNOWN',
        spend, results, impressions, linkClicks, reach,
        weight: 1,
      });
    }

    // Aggregate slides into CreativeRow.
    const grouped = new Map<string, CreativeRow>();
    for (const s of perSlide) {
      let row = grouped.get(s.assetKey);
      if (!row) {
        row = {
          assetKey: s.assetKey,
          type: s.type,
          thumbnail: s.thumbnail,
          videoSource: null,
          videoId: s.videoId,
          body: s.body,
          title: s.title,
          sampleAdName: s.adName,
          sampleAdId: s.adId,
          spend: 0, results: 0, impressions: 0, linkClicks: 0, reach: 0,
          ctr: 0, cpl: 0,
          ads: [],
        };
        grouped.set(s.assetKey, row);
      }
      // Backfill thumbnail and copy if a later slide has them and the earlier didn't.
      if (!row.thumbnail && s.thumbnail) row.thumbnail = s.thumbnail;
      if (!row.videoId && s.videoId) row.videoId = s.videoId;
      if (!row.body && s.body) row.body = s.body;
      if (!row.title && s.title) row.title = s.title;
      row.spend += s.spend;
      row.results += s.results;
      row.impressions += s.impressions;
      row.linkClicks += s.linkClicks;
      row.reach += s.reach;
      // Avoid double-counting the same ad in `ads` when a carousel splits multiple slides:
      // each slide is its own row, but its `ads` should still surface the parent ad once.
      if (!row.ads.find(a => a.id === s.adId)) {
        row.ads.push({
          id: s.adId,
          name: s.adName,
          status: s.status,
          spend: s.spend / (s.weight || 1),
          results: s.results / (s.weight || 1),
          impressions: s.impressions / (s.weight || 1),
          linkClicks: s.linkClicks / (s.weight || 1),
        });
      }
    }

    // Derived metrics + rounding.
    const rows = Array.from(grouped.values()).map(r => {
      const ctr = r.impressions > 0 ? (r.linkClicks / r.impressions) * 100 : 0;
      const cpl = r.results > 0 ? r.spend / r.results : 0;
      return {
        ...r,
        spend: Math.round(r.spend * 100) / 100,
        results: Math.round(r.results * 100) / 100,
        impressions: Math.round(r.impressions),
        linkClicks: Math.round(r.linkClicks),
        reach: Math.round(r.reach),
        ctr: Math.round(ctr * 100) / 100,
        cpl: Math.round(cpl * 100) / 100,
        ads: r.ads.map(a => ({
          ...a,
          spend: Math.round(a.spend * 100) / 100,
          results: Math.round(a.results * 100) / 100,
          impressions: Math.round(a.impressions),
          linkClicks: Math.round(a.linkClicks),
        })),
      };
    });

    // Fetch sharper image URLs for any asset grouped by image_hash. Meta's /adimages
    // endpoint returns `url` (full-res, permanent) for each hash in one batched call per
    // account. This replaces the blurry 64x64 thumbnail we get from /ads?fields=creative.
    // Carousel slides (CASE 1) key on the bare image_hash, unprefixed — include those too,
    // or slides stay stuck on Meta's blurry ~64x64 slide.picture preview forever.
    const isHash = (h: string) => /^[a-f0-9]{20,}$/i.test(h); // sanity: Meta hashes are long hex
    const imageHashes = Array.from(new Set(
      rows.flatMap(r => {
        if (r.assetKey.startsWith('image:')) {
          const h = r.assetKey.slice('image:'.length);
          return isHash(h) ? [h] : [];
        }
        return r.type === 'carousel-slide' && isHash(r.assetKey) ? [r.assetKey] : [];
      })
    ));
    // For creatives where Meta didn't return image_hash (DCO/Advantage+ ads use asset_feed_spec
    // instead of a single image_hash on the parent creative), fetch the spec to extract the
    // actual hashes. We then assign those rows an `image:<hash>` key so the batch adimages
    // lookup below can fetch full-resolution URLs for them.
    //
    // Also covers CASE 5 `creative:`-keyed rows (type 'unknown') — DCO ads whose creative
    // exposes none of image_hash/image_url/thumbnail_url/link_data.picture, only
    // object_story_spec.page_id, so CASE 1-4 all miss and this falls to the last resort with
    // thumbnail: null. Confirmed via direct Graph API probe that these creatives' real image
    // hashes live in asset_feed_spec.images[], same as the thumb: case — same fix applies.
    const thumbOnlyRows = rows.filter(r => r.assetKey.startsWith('thumb:') || r.assetKey.startsWith('creative:'));
    if (thumbOnlyRows.length > 0) {
      // Find the originating creative_id for each thumb-only row by walking the ads list.
      // Multiple ads can share a row, but they all point at the same thumbnail/creative family.
      const creativeIdsByRowKey = new Map<string, string>();
      for (const r of thumbOnlyRows) {
        const adId = r.sampleAdId;
        const ad = creativeByAdId.get(adId);
        if (ad?.creative?.id) creativeIdsByRowKey.set(r.assetKey, ad.creative.id);
      }
      const uniqueCreativeIds = Array.from(new Set(creativeIdsByRowKey.values()));
      await Promise.all(uniqueCreativeIds.map(async cid => {
        try {
          const u = `https://graph.facebook.com/v22.0/${cid}?fields=asset_feed_spec&access_token=${token}`;
          const res = await fetch(u);
          const json = await res.json() as { asset_feed_spec?: { images?: { hash?: string }[] } };
          const firstHash = json.asset_feed_spec?.images?.[0]?.hash;
          if (firstHash && /^[a-f0-9]{20,}$/i.test(firstHash)) {
            // Promote every row pointing at this creative to use the hash key.
            creativeIdsByRowKey.forEach((mappedCid, rowKey) => {
              if (mappedCid !== cid) return;
              const row = rows.find(r => r.assetKey === rowKey);
              if (row) {
                row.assetKey = `image:${firstHash}`;
                row.type = 'image';
                imageHashes.push(firstHash);
              }
            });
          }
        } catch { /* leave row as thumb:/creative: */ }
      }));
    }

    if (imageHashes.length > 0) {
      try {
        const u = new URL(`https://graph.facebook.com/v22.0/act_${accountId}/adimages`);
        u.searchParams.set('hashes', JSON.stringify(Array.from(new Set(imageHashes))));
        u.searchParams.set('fields', 'hash,url,permalink_url');
        u.searchParams.set('access_token', token);
        const res = await fetch(u.toString());
        const json = await res.json() as { data?: { hash?: string; url?: string; permalink_url?: string }[] };
        const hashToUrl = new Map<string, string>();
        for (const img of json.data || []) {
          if (img.hash && (img.url || img.permalink_url)) {
            hashToUrl.set(img.hash, (img.url || img.permalink_url) as string);
          }
        }
        for (const r of rows) {
          if (r.assetKey.startsWith('image:')) {
            const hash = r.assetKey.slice('image:'.length);
            const better = hashToUrl.get(hash);
            if (better) r.thumbnail = better;
          } else if (r.type === 'carousel-slide') {
            const better = hashToUrl.get(r.assetKey);
            if (better) r.thumbnail = better;
          }
        }
      } catch { /* ignore — thumbnails stay at the blurry version */ }
    }

    // Fetch playable video source URLs in parallel for each unique videoId.
    // Meta returns a signed mp4 in `source`. The bare /<vid> endpoint fails
    // with GraphMethodException (code 100, subcode 33) when the video lives in
    // a different ad account than our token — fall back to the account-scoped
    // advideos endpoint, which resolves cross-account references in many cases.
    type VideoFields = {
      source?: string;
      picture?: string;
      error?: { code?: number; error_subcode?: number };
    };
    const fetchVideoFields = async (path: string): Promise<VideoFields> => {
      try {
        const u = `https://graph.facebook.com/v22.0/${path}?fields=source,picture&access_token=${token}`;
        const res = await fetch(u);
        return await res.json() as VideoFields;
      } catch { return {}; }
    };
    const videoIds = Array.from(new Set(
      rows.filter(r => r.type === 'video' && r.videoId).map(r => r.videoId as string)
    ));
    const videoSources = new Map<string, string>();
    const videoPosters = new Map<string, string>();
    // Batch the per-video lookups via ?ids= to keep request count low for
    // accounts with many videos. ceil(N/50) calls instead of N.
    const VIDEO_IDS_CHUNK = 50;
    const firstResults = new Map<string, VideoFields>();
    for (let i = 0; i < videoIds.length; i += VIDEO_IDS_CHUNK) {
      const chunk = videoIds.slice(i, i + VIDEO_IDS_CHUNK);
      try {
        const u = new URL('https://graph.facebook.com/v22.0/');
        u.searchParams.set('ids', chunk.join(','));
        u.searchParams.set('fields', 'source,picture');
        u.searchParams.set('access_token', token);
        const res = await fetch(u.toString());
        const json = await res.json() as Record<string, VideoFields> & { error?: { code?: number; error_subcode?: number } };
        if (json.error) {
          for (const vid of chunk) firstResults.set(vid, { error: json.error });
          continue;
        }
        for (const vid of chunk) {
          if (json[vid]) firstResults.set(vid, json[vid]);
        }
      } catch {
        for (const vid of chunk) firstResults.set(vid, {});
      }
    }
    await Promise.all(videoIds.map(async vid => {
      const first = firstResults.get(vid) || {};
      if (first.source) videoSources.set(vid, first.source);
      if (first.picture) videoPosters.set(vid, first.picture);
      // If the bare lookup failed auth or returned no source, try the
      // account-scoped advideos endpoint (can't be batched the same way).
      const failedAuth = first.error?.code === 100 && first.error?.error_subcode === 33;
      if (!first.source && (failedAuth || !first.picture)) {
        const second = await fetchVideoFields(`act_${accountId}/advideos/${vid}`);
        if (!videoSources.has(vid) && second.source) videoSources.set(vid, second.source);
        if (!videoPosters.has(vid) && second.picture) videoPosters.set(vid, second.picture);
      }
    }));
    for (const r of rows) {
      if (r.type !== 'video' || !r.videoId) continue;
      if (videoSources.has(r.videoId)) r.videoSource = videoSources.get(r.videoId) as string;
      if (!r.thumbnail && videoPosters.has(r.videoId)) r.thumbnail = videoPosters.get(r.videoId) as string;
    }

    return NextResponse.json({ data: rows });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Internal error';
    return NextResponse.json({ error: { message: msg } }, { status: 500 });
  }
}
