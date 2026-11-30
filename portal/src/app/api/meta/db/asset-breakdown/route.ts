import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getClientDbScope, matchesCampaignFilter } from '@/lib/meta';
import { isSaneDateRange } from '@/lib/dateGuard';
import { query } from '@/lib/db';
import { clusterByPerceptualHashCached, hasFreshClusterCache, resolveClusteredThemeAndUgc, computeDownsampledGray, computePixelMADFromDownsampled, PIXEL_MAD_MATCH_THRESHOLD, PHASH_MATCH_THRESHOLD, PHASH_CANDIDATE_THRESHOLD } from '@/lib/phash';
import { fetchMetaKpiSheetRows } from '@/lib/metaKpiSheet';

interface AssetSummary {
  assetKey: string;
  type: 'image' | 'video';
  thumbnail: string | null;
  videoSource: string | null;
  videoId: string | null;
  body: string | null;
  title: string | null;
  name: string | null;
  // Admin-only manual tags (Theme, UGC status) — see POST /api/admin/creative-tags.
  // Null = untagged. Read-only for real clients (shown as a badge if set,
  // see DashboardClient.tsx's Creatives v2 card template); the edit
  // dropdowns only render while _isAdminView is true.
  theme: string | null;
  ugcStatus: string | null;
  spend: number;
  results: number;
  impressions: number;
  linkClicks: number;
  ctr: number;
  cpl: number;
  // Real per-creative reach — only exists for rows synced since 2026-09-15
  // (see db.ts/metaSync.ts); null means none of this card's contributing
  // rows have been re-synced yet, not a real zero. Summed per day per
  // entity like every other reach figure in this app — a known imprecision
  // (Meta's reach is a deduplicated unique-user count, not additive across
  // days), same convention as the Theme Breakdown tab.
  reach: number | null;
  adCount: number;
  adIds: string[];
  ads: { id: string; name: string; status: string; spend: number; results: number; impressions: number; linkClicks: number }[];
  // Mirrors the live route's campaigns[]/campaignsTruncated — see
  // /api/meta/asset-breakdown/route.ts for the shape and cap rationale.
  campaigns: { name: string; adCount: number; spend: number; results: number; impressions: number; linkClicks: number }[];
  campaignsTruncated: boolean;
  // EVERY campaign this asset ran in for the range, as compact
  // [name, spend, results, impressions, linkClicks] tuples — `campaigns` above
  // is capped at CAMPAIGNS_CAP for the detail modal, but Creatives v3's
  // campaign search needs all of them: it keeps only cards that ran in a
  // matching campaign AND re-totals each card from just those campaigns
  // (a template creative runs in 300+ campaigns on Omega).
  campaignStats: [string, number, number, number, number][];
  hidden: boolean;
  // Admin-only estimate — see the comment above the attribution block below
  // for the method (same spend-share split as the Theme Breakdown tab's
  // /api/meta/db/theme-breakdown). Always computed here; DashboardClient.tsx
  // is responsible for only ever rendering these while _isAdminView is
  // true, same gating convention as the theme/ugcStatus edit dropdowns.
  bookings: number | null;
  cpb: number | null;
  joins: number | null;
  cpj: number | null;
  // How many OTHER photos are visually clustered onto this same card
  // server-side (see resolveClusteredThemeAndUgc) but don't have their own
  // theme+ugcStatus — and their combined spend. The card's own theme/
  // ugcStatus above is backfilled from ANY tagged cluster member, so a card
  // can display fully tagged while still carrying real untagged spend
  // underneath it. Admin-only, same gating convention as bookings/cpb.
  untaggedSiblingCount: number;
  untaggedSiblingSpend: number;
}

const CAMPAIGNS_CAP = 50;

// DB-backed mirror of /api/meta/asset-breakdown. Aggregates
// meta_asset_breakdown_daily for the requested range, joins asset metadata
// from meta_creative_assets, and returns the same {images, videos,
// adsWithSpec, adsTotal, dcoAdIds} shape. Only the account-wide mode
// (ad_ids omitted) is actually called by DashboardClient.tsx today, but
// ad_ids is still honored for parity with the live route's contract.
export async function GET(req: NextRequest) {
  try {
    const { accountIds, campaignFilter } = await getClientDbScope();
    const sp = req.nextUrl.searchParams;

    const accountId = sp.get('account_id')?.replace(/^act_/i, '');
    if (!accountId) return NextResponse.json({ error: { message: 'Missing account_id' } }, { status: 400 });
    if (!accountIds.includes(accountId)) return NextResponse.json({ error: { message: 'Account not authorized' } }, { status: 403 });
    // Creatives v3 opts into byte-backed thumbnails (see
    // /api/meta/db/asset-thumbnail/[accountId]/[assetKey]) instead of the
    // Meta-sourced URL v2 still gets by default — same query/aggregation,
    // only the emitted `thumbnail` field and `hidden` semantics differ, so
    // v2's existing calls (no param) are completely unaffected.
    const thumbnailMode = sp.get('thumbnailMode') === 'bytes' ? 'bytes' : 'url';

    const adIdsParam = sp.get('ad_ids');
    const accountWide = !adIdsParam;
    const explicitAdIds = accountWide ? [] : adIdsParam.split(',').map(s => s.trim()).filter(Boolean);

    let since = '', until = '';
    try {
      const range = JSON.parse(sp.get('time_range') || '{}');
      since = range.since || '';
      until = range.until || '';
    } catch { /* empty range below returns nothing */ }
    if (!since || !until || !isSaneDateRange(since, until)) {
      return NextResponse.json({ images: [], videos: [], adsWithSpec: 0, adsTotal: 0, dcoAdIds: [] });
    }

    // Restrict to ads whose campaign matches this client's filter — same
    // scoping the live route applies via the insights call's campaign.name filter.
    const scopedAdRows = await query<{ entity_id: string; campaign_name: string }>(
      `SELECT entity_id, campaign_name FROM meta_entities WHERE account_id = $1 AND level = 'ad'`,
      [accountId]
    );
    let allowedAdIds = new Set(
      scopedAdRows.filter(r => matchesCampaignFilter(r.campaign_name || '', campaignFilter, accountId)).map(r => r.entity_id)
    );
    if (!accountWide) {
      const explicit = new Set(explicitAdIds);
      allowedAdIds = new Set(Array.from(allowedAdIds).filter(id => explicit.has(id)));
    }

    if (allowedAdIds.size === 0) {
      return NextResponse.json({ images: [], videos: [], reason: 'no_asset_feed_spec', adsWithSpec: 0, adsTotal: 0, dcoAdIds: [] });
    }

    const breakdownRows = await query<{ asset_key: string; ad_id: string; spend: string; impressions: string; link_clicks: string; results: string; reach: string | null; any_reach_synced: boolean }>(
      `SELECT asset_key, ad_id, SUM(spend)::text AS spend, SUM(impressions)::text AS impressions,
              SUM(link_clicks)::text AS link_clicks, SUM(results)::text AS results,
              SUM(reach)::text AS reach, (COUNT(reach) > 0) AS any_reach_synced
       FROM meta_asset_breakdown_daily
       WHERE account_id = $1 AND date BETWEEN $2 AND $3 AND ad_id = ANY($4)
       GROUP BY asset_key, ad_id`,
      [accountId, since, until, Array.from(allowedAdIds)]
    );

    if (breakdownRows.length === 0) {
      return NextResponse.json({ images: [], videos: [], reason: 'no_asset_feed_spec', adsWithSpec: 0, adsTotal: 0, dcoAdIds: [] });
    }

    // Separate aggregate grouped by campaign instead of by ad, for the "By
    // Campaign" creative breakdown. Kept as its own query (rather than adding
    // campaign_name to the GROUP BY above) so the existing per-ad path can't
    // regress — campaign_name defaults to '' for rows synced before migration
    // 022, which would otherwise fragment one ad's per-ad total across a real
    // campaign name AND an empty-string bucket if it were mixed into the same
    // grouped query.
    const campaignRows = await query<{ asset_key: string; campaign_name: string; ad_count: string; spend: string; impressions: string; link_clicks: string; results: string }>(
      `SELECT asset_key, campaign_name, COUNT(DISTINCT ad_id)::text AS ad_count,
              SUM(spend)::text AS spend, SUM(impressions)::text AS impressions,
              SUM(link_clicks)::text AS link_clicks, SUM(results)::text AS results
       FROM meta_asset_breakdown_daily
       WHERE account_id = $1 AND date BETWEEN $2 AND $3 AND ad_id = ANY($4)
       GROUP BY asset_key, campaign_name`,
      [accountId, since, until, Array.from(allowedAdIds)]
    );
    const campaignRowsByAssetKey = new Map<string, typeof campaignRows>();
    // Total spend per campaign name ACROSS EVERY asset_key in this account —
    // not scoped to one card — used as the denominator for the bookings/
    // joins spend-share estimate below (see that block's own comment).
    // Built from the SAME rows as campaignRowsByAssetKey, just summed the
    // other way, so this always reflects the identical universe of spend.
    const campaignTotalSpend = new Map<string, number>();
    for (const r of campaignRows) {
      const list = campaignRowsByAssetKey.get(r.asset_key) || [];
      list.push(r);
      campaignRowsByAssetKey.set(r.asset_key, list);
      if (r.campaign_name) {
        campaignTotalSpend.set(r.campaign_name, (campaignTotalSpend.get(r.campaign_name) || 0) + (parseFloat(r.spend) || 0));
      }
    }

    // Bookings/Joins ESTIMATE — admin-only (rendered conditionally client-
    // side), same spend-share attribution method as the Theme Breakdown
    // tab's /api/meta/db/theme-breakdown: the KPI sheet reports bookings/
    // joins per CAMPAIGN, never per creative, so each campaign's total is
    // split across the cards that ran in it, proportional to each card's
    // share of that campaign's spend. See that route's own comment for the
    // full method and its honest limitations — identical logic here, just
    // applied per CARD instead of per Theme/UGC/Type bucket.
    const session = await getServerSession(authOptions);
    const [kpiClient] = session ? await query<{ id: string; meta_kpi_sheet_id: string | null; show_meta_kpi_sheet: boolean }>(
      `SELECT c.id, c.meta_kpi_sheet_id, c.show_meta_kpi_sheet
       FROM clients c JOIN client_users cu ON cu.client_id = c.id
       WHERE cu.user_id = $1 LIMIT 1`,
      [session.user.id]
    ) : [];
    const bookingsJoinsByCampaign = new Map<string, { bookings: number; joins: number }>();
    if (kpiClient?.show_meta_kpi_sheet && kpiClient.meta_kpi_sheet_id) {
      const monthsInRange: string[] = [];
      {
        const [sy, sm] = since.split('-').map(Number);
        const [ey, em] = until.split('-').map(Number);
        let y = sy, m = sm;
        while (y < ey || (y === ey && m <= em)) {
          monthsInRange.push(`${y}-${String(m).padStart(2, '0')}-01`);
          m++;
          if (m > 12) { m = 1; y++; }
        }
      }
      const tabRows = await query<{ month: string; tab_name: string }>(
        `SELECT to_char(month, 'YYYY-MM-DD') AS month, tab_name FROM client_meta_kpi_sheet_tabs WHERE client_id = $1`,
        [kpiClient.id]
      );
      const tabByMonth = new Map(tabRows.map(r => [r.month.slice(0, 7), r.tab_name]));

      for (const month of monthsInRange) {
        const tabName = tabByMonth.get(month.slice(0, 7));
        let monthRows: { day: string; campaign: string; bookings: number; joins: number }[] | null = null;
        if (tabName) {
          try {
            const result = await fetchMetaKpiSheetRows(kpiClient.meta_kpi_sheet_id, tabName);
            monthRows = result.rows;
          } catch { /* fall through to cache below */ }
        }
        if (monthRows === null) {
          const [y, m] = month.split('-').map(Number);
          const nextMonth = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`;
          monthRows = await query<{ day: string; campaign: string; bookings: number; joins: number }>(
            `SELECT day::text AS day, campaign, bookings, joins FROM meta_kpi_sheet_cache
             WHERE client_id = $1 AND day >= $2::date AND day < $3::date`,
            [kpiClient.id, month, nextMonth]
          );
        }
        for (const r of monthRows) {
          if (r.day < since || r.day > until) continue;
          const cur = bookingsJoinsByCampaign.get(r.campaign) || { bookings: 0, joins: 0 };
          cur.bookings += r.bookings || 0;
          cur.joins += r.joins || 0;
          bookingsJoinsByCampaign.set(r.campaign, cur);
        }
      }
    }

    const assetKeys = Array.from(new Set(breakdownRows.map(r => r.asset_key)));
    const assetRows = await query<{ asset_key: string; type: string; thumbnail: string | null; video_source: string | null; video_id: string | null; body: string | null; title: string | null; phash: string | null; theme: string | null; ugc_status: string | null; has_bytes: boolean }>(
      `SELECT asset_key, type, thumbnail, video_source, video_id, body, title, phash, theme, ugc_status,
              (thumbnail_bytes IS NOT NULL) AS has_bytes
       FROM meta_creative_assets WHERE account_id = $1 AND asset_key = ANY($2)`,
      [accountId, assetKeys]
    );
    const assetByKey = new Map(assetRows.map(a => [a.asset_key, a] as const));

    // Two asset_key rows can be the same visual photo (or the same video,
    // re-uploaded under a different Meta video_id) uploaded twice --
    // fold those onto one canonical card instead of showing duplicates (see
    // 014_creative_asset_phash.sql). Video assets are hashed from their
    // poster/thumbnail frame, not the video stream itself, so two uploads of
    // the same video only cluster when Meta auto-selected a similar poster
    // frame for both -- not a 100% guarantee, but catches the common case.
    // Bucket routing below stays keyed off the ORIGINAL asset_key's "video:"
    // prefix (not the canonical key), so a video always lands in the videos
    // bucket even after being remapped to a different video:-prefixed
    // canonical key -- images and videos never cluster with each other since
    // their key prefixes/hash formats never collide.
    // Confirms a wider-band phash candidate pair (see PHASH_CANDIDATE_THRESHOLD)
    // with a real pixel-difference check on their stored thumbnail bytes.
    // Fetches + decodes bytes ONCE PER ASSET up front (not once per PAIR) —
    // a large rollup account can have thousands of candidate pairs sharing
    // a much smaller set of distinct assets (Alloy Ops's shared ~3,800-image
    // account: ~15,000 candidate pairs across ~2,100 distinct assets on
    // 2026-09-16), and an earlier per-pair version fired one query + one
    // image decode per PAIR — tens of thousands of DB round-trips within a
    // single request, which could exhaust the connection pool and fail the
    // whole request.
    //
    // Even fixed, the candidate SCAN itself (before any byte work) is
    // O(n^2) in asset count and took ~14s alone on that same account — too
    // slow to pay on every request. clusterByPerceptualHashCached (see
    // lib/phash.ts) caches the resolved result per account, so skip this
    // whole block's DB/decode work on a cache hit; hasFreshClusterCache is
    // the cheap (O(n)) check that tells us whether it's safe to skip.
    const clusterInputAssets = assetRows.map(a => ({ assetKey: a.asset_key, phash: a.phash, tagged: !!(a.theme || a.ugc_status) }));
    let confirmByPixelDiff: ((a: string, b: string) => Promise<boolean>) | undefined;
    if (!hasFreshClusterCache(accountId, clusterInputAssets)) {
      const candidateAssetKeys = new Set<string>();
      for (let i = 0; i < assetRows.length; i++) {
        const a = assetRows[i];
        if (!a.phash) continue;
        for (let j = i + 1; j < assetRows.length; j++) {
          const b = assetRows[j];
          if (!b.phash) continue;
          let x = BigInt('0x' + a.phash) ^ BigInt('0x' + b.phash);
          let dist = 0;
          while (x > BigInt(0)) { dist += Number(x & BigInt(1)); x >>= BigInt(1); }
          if (dist > PHASH_MATCH_THRESHOLD && dist <= PHASH_CANDIDATE_THRESHOLD) {
            candidateAssetKeys.add(a.asset_key);
            candidateAssetKeys.add(b.asset_key);
          }
        }
      }
      const downsampledByKey = new Map<string, Buffer>();
      if (candidateAssetKeys.size > 0) {
        const bytesRows = await query<{ asset_key: string; thumbnail_bytes: Buffer | null }>(
          `SELECT asset_key, thumbnail_bytes FROM meta_creative_assets WHERE account_id = $1 AND asset_key = ANY($2)`,
          [accountId, Array.from(candidateAssetKeys)]
        );
        await Promise.all(bytesRows.map(async r => {
          if (!r.thumbnail_bytes) return;
          const downsampled = await computeDownsampledGray(r.thumbnail_bytes);
          if (downsampled) downsampledByKey.set(r.asset_key, downsampled);
        }));
      }
      confirmByPixelDiff = async (a: string, b: string): Promise<boolean> => {
        const bufA = downsampledByKey.get(a), bufB = downsampledByKey.get(b);
        if (!bufA || !bufB) return false;
        const mad = computePixelMADFromDownsampled(bufA, bufB);
        return mad !== null && mad <= PIXEL_MAD_MATCH_THRESHOLD;
      };
    }
    const canonicalKeyOf = await clusterByPerceptualHashCached(accountId, clusterInputAssets, confirmByPixelDiff);
    // Resolve theme/ugc_status independently of which member won canonical
    // display identity above — clusterByPerceptualHash's `tagged` tie-break
    // is a single boolean covering EITHER field, so a member tagged only by
    // theme can win canonical status over a sibling tagged only by
    // ugc_status, silently hiding the sibling's real value. See
    // resolveClusteredThemeAndUgc's own comment for the live incident this
    // fixes (2026-09-11: a saved UGC tag reverted to blank on reload).
    const themeUgcByCanonical = resolveClusteredThemeAndUgc(
      assetRows.map(a => ({ assetKey: a.asset_key, theme: a.theme, ugcStatus: a.ugc_status })),
      canonicalKeyOf
    );

    // Per-canonical-card untagged-sibling spend/count — see
    // untaggedSiblingCount's comment on AssetSummary above. Built from raw
    // per-asset_key spend (summed across breakdownRows below) grouped by
    // canonical key, counting only members that are themselves missing
    // theme or ugc_status, regardless of what the merged card displays.
    const rawSpendByAssetKey = new Map<string, number>();
    for (const r of breakdownRows) {
      rawSpendByAssetKey.set(r.asset_key, (rawSpendByAssetKey.get(r.asset_key) || 0) + (parseFloat(r.spend) || 0));
    }
    const untaggedSiblingsByCanonical = new Map<string, { count: number; spend: number }>();
    for (const a of assetRows) {
      const isTagged = !!(a.theme && a.ugc_status);
      if (isTagged) continue;
      const canonicalKey = canonicalKeyOf.get(a.asset_key) || a.asset_key;
      if (canonicalKey === a.asset_key) continue; // not part of a multi-member cluster
      const cur = untaggedSiblingsByCanonical.get(canonicalKey) || { count: 0, spend: 0 };
      cur.count += 1;
      cur.spend += rawSpendByAssetKey.get(a.asset_key) || 0;
      untaggedSiblingsByCanonical.set(canonicalKey, cur);
    }

    const adMetaRows = await query<{ entity_id: string; name: string; effective_status: string }>(
      `SELECT entity_id, name, effective_status FROM meta_entities WHERE account_id = $1 AND level = 'ad' AND entity_id = ANY($2)`,
      [accountId, Array.from(new Set(breakdownRows.map(r => r.ad_id)))]
    );
    const adMetaById = new Map(adMetaRows.map(a => [a.entity_id, a] as const));

    const images = new Map<string, AssetSummary & { _adIdSet: Set<string>; _hasReach: boolean }>();
    const videos = new Map<string, AssetSummary & { _adIdSet: Set<string>; _hasReach: boolean }>();

    // Per-canonical-asset campaign totals, built alongside the main loop so
    // phash-merged asset_keys (multiple original hashes -> one canonical
    // card) fold their campaign rows together the same way spend/results do.
    const campaignAggByCanonicalKey = new Map<string, Map<string, { adCount: number; spend: number; results: number; impressions: number; linkClicks: number }>>();
    for (const originalAssetKey of assetKeys) {
      const canonicalKey = canonicalKeyOf.get(originalAssetKey) || originalAssetKey;
      const rowsForAsset = campaignRowsByAssetKey.get(originalAssetKey) || [];
      let campaignMap = campaignAggByCanonicalKey.get(canonicalKey);
      if (!campaignMap) { campaignMap = new Map(); campaignAggByCanonicalKey.set(canonicalKey, campaignMap); }
      for (const cr of rowsForAsset) {
        // '' means this row predates migration 022 and hasn't been re-synced
        // yet — labeled distinctly from the live route's "(Unknown campaign)"
        // (which means Meta itself returned no campaign_name) so this reads
        // as a temporary sync-lag state, not a permanent data gap.
        const campaignName = cr.campaign_name || '(Not yet synced)';
        const cur = campaignMap.get(campaignName) || { adCount: 0, spend: 0, results: 0, impressions: 0, linkClicks: 0 };
        cur.adCount += parseInt(cr.ad_count, 10) || 0;
        cur.spend += parseFloat(cr.spend) || 0;
        cur.results += parseInt(cr.results, 10) || 0;
        cur.impressions += parseInt(cr.impressions, 10) || 0;
        cur.linkClicks += parseInt(cr.link_clicks, 10) || 0;
        campaignMap.set(campaignName, cur);
      }
    }

    for (const r of breakdownRows) {
      // meta_creative_assets is only populated for ads captured by
      // syncCreatives's ACTIVE/PAUSED/CAMPAIGN_PAUSED/ADSET_PAUSED-filtered
      // /ads fetch, but meta_asset_breakdown_daily is fed by a status-
      // unfiltered breakdown-insights call — so a long-running account can
      // have real spend/results here for an asset whose metadata was never
      // captured (its only ads are since DELETED/ARCHIVED). The live route
      // (asset-breakdown/route.ts) never drops these — it discovers ad_ids
      // straight from the breakdown call and always renders a row, just
      // with thumbnail: null (surfaced via the existing `hidden` flag
      // below, same as any other no-preview asset). Previously this silently
      // skipped the row entirely, undercounting spend/leads on the
      // Creatives tab for any account old enough to have archived ads.
      const isVideo = r.asset_key.startsWith('video:');
      const bucket = isVideo ? videos : images;
      const canonicalKey = canonicalKeyOf.get(r.asset_key) || r.asset_key;
      let row = bucket.get(canonicalKey);
      if (!row) {
        // Display fields come from the canonical asset's own row, not
        // whichever original asset_key this loop iteration happened to hit
        // first — deterministic regardless of breakdownRows ordering.
        const canonicalAsset = assetByKey.get(canonicalKey) ?? assetByKey.get(r.asset_key);
        const thumbnail = thumbnailMode === 'bytes'
          ? (canonicalAsset?.has_bytes
              ? `/api/meta/db/asset-thumbnail/${encodeURIComponent(accountId)}/${encodeURIComponent(canonicalKey)}`
              : null)
          : (canonicalAsset?.thumbnail ?? null);
        row = {
          assetKey: canonicalKey,
          type: isVideo ? 'video' : 'image',
          thumbnail,
          videoSource: canonicalAsset?.video_source ?? null,
          videoId: canonicalAsset?.video_id ?? null,
          body: canonicalAsset?.body ?? null,
          title: canonicalAsset?.title ?? null,
          name: canonicalAsset?.title ?? null,
          theme: themeUgcByCanonical.get(canonicalKey)?.theme ?? null,
          ugcStatus: themeUgcByCanonical.get(canonicalKey)?.ugcStatus ?? null,
          spend: 0, results: 0, impressions: 0, linkClicks: 0,
          ctr: 0, cpl: 0, reach: null,
          adCount: 0, adIds: [], ads: [], campaigns: [], campaignsTruncated: false, campaignStats: [], hidden: false,
          bookings: null, cpb: null, joins: null, cpj: null,
          untaggedSiblingCount: untaggedSiblingsByCanonical.get(canonicalKey)?.count ?? 0,
          untaggedSiblingSpend: untaggedSiblingsByCanonical.get(canonicalKey)?.spend ?? 0,
          _adIdSet: new Set<string>(),
          _hasReach: false,
        };
        bucket.set(canonicalKey, row);
      }
      const spend = parseFloat(r.spend) || 0;
      const impressions = parseInt(r.impressions, 10) || 0;
      const linkClicks = parseInt(r.link_clicks, 10) || 0;
      const results = parseInt(r.results, 10) || 0;
      row.spend += spend;
      row.impressions += impressions;
      row.linkClicks += linkClicks;
      row.results += results;
      if (r.any_reach_synced) {
        row.reach = (row.reach ?? 0) + (parseInt(r.reach || '0', 10) || 0);
        row._hasReach = true;
      }
      row._adIdSet.add(r.ad_id);
      const meta = adMetaById.get(r.ad_id);
      row.ads.push({
        id: r.ad_id,
        name: meta?.name || r.ad_id,
        status: meta?.effective_status || 'UNKNOWN',
        spend: Math.round(spend * 100) / 100,
        results,
        impressions,
        linkClicks,
      });
    }

    const finalize = (bucket: Map<string, AssetSummary & { _adIdSet: Set<string>; _hasReach: boolean }>): AssetSummary[] => {
      const out: AssetSummary[] = [];
      for (const row of Array.from(bucket.values())) {
        const ctr = row.impressions > 0 ? (row.linkClicks / row.impressions) * 100 : 0;
        const cpl = row.results > 0 ? row.spend / row.results : 0;
        row.ads.sort((a, b) => b.spend - a.spend);
        const campaignMap = campaignAggByCanonicalKey.get(row.assetKey);
        const allCampaigns: AssetSummary['campaigns'] = [];
        campaignMap?.forEach((m, name) => {
          allCampaigns.push({
            name,
            adCount: m.adCount,
            spend: Math.round(m.spend * 100) / 100,
            results: m.results,
            impressions: m.impressions,
            linkClicks: m.linkClicks,
          });
        });
        allCampaigns.sort((a, b) => b.spend - a.spend);
        const campaignsTruncated = allCampaigns.length > CAMPAIGNS_CAP;
        const campaigns = campaignsTruncated ? allCampaigns.slice(0, CAMPAIGNS_CAP) : allCampaigns;

        // Attribute bookings/joins across ALL of this card's campaigns (not
        // just the top-50 shown in `campaigns`) — the estimate shouldn't
        // silently drop share from a card's long tail of smaller campaigns.
        let bookings: number | null = null;
        let joins: number | null = null;
        let hasBookingsData = false;
        for (const c of allCampaigns) {
          const totals = bookingsJoinsByCampaign.get(c.name);
          const totalSpend = campaignTotalSpend.get(c.name);
          if (!totals || !totalSpend || totalSpend <= 0) continue;
          const share = c.spend / totalSpend;
          bookings = (bookings ?? 0) + totals.bookings * share;
          joins = (joins ?? 0) + totals.joins * share;
          hasBookingsData = true;
        }

        out.push({
          ...row,
          spend: Math.round(row.spend * 100) / 100,
          ctr: Math.round(ctr * 100) / 100,
          cpl: Math.round(cpl * 100) / 100,
          adCount: row._adIdSet.size,
          adIds: Array.from(row._adIdSet),
          campaigns,
          campaignsTruncated,
          campaignStats: allCampaigns.map(c => [c.name, c.spend, c.results, c.impressions, c.linkClicks] as [string, number, number, number, number]),
          hidden: row.thumbnail === null,
          bookings: hasBookingsData ? Math.round(bookings!) : null,
          cpb: hasBookingsData && bookings! > 0 ? Math.round((row.spend / bookings!) * 100) / 100 : null,
          joins: hasBookingsData ? Math.round(joins!) : null,
          cpj: hasBookingsData && joins! > 0 ? Math.round((row.spend / joins!) * 100) / 100 : null,
          untaggedSiblingSpend: Math.round(row.untaggedSiblingSpend * 100) / 100,
        });
      }
      out.sort((a, b) => b.spend - a.spend);
      return out;
    };

    // adsTotal matches the live route's semantics: ads that actually
    // produced a breakdown row (i.e. had DCO delivery) within the requested
    // date range — NOT every ad in meta_entities matching the campaign
    // filter regardless of whether it ran in this window. Using
    // allowedAdIds.size here would inflate the denominator with every
    // historically-synced ad, showing a different "adsWithSpec / adsTotal"
    // coverage ratio than live mode for the same account+range.
    const discoveredAdIds = Array.from(new Set(breakdownRows.map(r => r.ad_id)));
    return NextResponse.json({
      images: finalize(images),
      videos: finalize(videos),
      adsWithSpec: assetKeys.length,
      adsTotal: discoveredAdIds.length,
      dcoAdIds: discoveredAdIds,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Internal error';
    return NextResponse.json({ error: { message: msg } }, { status: 500 });
  }
}
