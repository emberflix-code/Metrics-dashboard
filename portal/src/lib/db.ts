import { Pool } from 'pg';

// Single connection pool reused across requests (Next.js hot-reload safe)
declare global {
  // eslint-disable-next-line no-var
  var _pgPool: Pool | undefined;
}

function createPool() {
  return new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
    // Without these, a stuck/blocked query (or a connection Railway's proxy
    // accepted but never really opened) can hang a request forever with no
    // error and no CPU/memory activity — seen in prod: a Meta sync run sat
    // at "running" for 45+ minutes with completely flat memory/CPU, which
    // rules out active-but-slow work and points at exactly this kind of
    // unbounded await. A hung query now fails after query_timeout instead of
    // blocking whatever called it indefinitely.
    connectionTimeoutMillis: 10_000, // fail fast if a pool connection can't be acquired/opened
    statement_timeout: 60_000,       // server-side: abort any single query running longer than this
    query_timeout: 65_000,           // client-side backstop, slightly above statement_timeout
  });
}

export const pool = globalThis._pgPool ?? createPool();
if (process.env.NODE_ENV !== 'production') globalThis._pgPool = pool;

// Add auto_login_token column if it doesn't exist yet
pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS auto_login_token TEXT UNIQUE`).catch(() => {});
// Per-client gate: when true, the Meta dashboard reads the lead KPI from
// the configured sheet_tab instead of Meta's pixel events. Defaults off so
// the rollout is opt-in per client.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS use_sheet_for_leads BOOLEAN NOT NULL DEFAULT false`).catch(() => {});

// Agency Overview: active/inactive per client (see migration 016). Defaults
// true so every existing client stays visible until an admin opts it out.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT true`).catch(() => {});
pool.query(`CREATE INDEX IF NOT EXISTS idx_clients_active ON clients (active)`).catch(() => {});

// Agency Overview: free-text grouping dimensions (see migration 017). No
// fixed option list — plain text per client, used for subgrouping the
// overview table alongside name-prefix auto-detection.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS marketing_type TEXT NOT NULL DEFAULT ''`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS offer TEXT NOT NULL DEFAULT ''`).catch(() => {});
// The marketing sheet's "Marketing Offer (Text)" column — the actual offer
// when `offer` is "Unique Offer (Look at Other Marketing Offer Column)".
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS offer_details TEXT NOT NULL DEFAULT ''`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS launch_date DATE`).catch(() => {});
// The marketing sheet's "Total Ad Spend (Monthly)" — planned spend for the
// month (Meta + Google). NULL = not set. Coach board Budget / Pacing columns.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS monthly_ad_budget NUMERIC(12,2)`).catch(() => {});

// Marketing/coaching roster fields (see migration 030), mirrored from the
// marketing team's Marketing_Coaching_Material spreadsheet: the owner/contact
// at the client, the GMN coach(es) assigned (comma-separated when shared),
// and the physical location address. Plain text, informational only — not
// used by any dashboard computation.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS client_contact_name TEXT NOT NULL DEFAULT ''`).catch(() => {});
// Migration 058: owner + gym contact details from the marketing sheet (coach board columns).
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS owner_email TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS owner_phone TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS gym_email TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS gym_phone TEXT NOT NULL DEFAULT ''`).catch(() => {});
// Migration 059: retainer + next ad-spend invoice from the marketing sheet (coach board columns).
// Informational only: the CPA card keeps using retainer_mode / retainer_flat_amount / client_retainers.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS sheet_retainer NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS next_invoice_amount NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS next_invoice_date DATE`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS coach_name TEXT NOT NULL DEFAULT ''`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS location_address TEXT NOT NULL DEFAULT ''`).catch(() => {});

// Agency Overview: manual display order per client (see migrations 018,
// 019). Lower sorts first; ties broken by name. Only affects row order
// within the overview table (and within each group, when grouping is on)
// — the group itself still sorts alphabetically. Default is 999 (not 0) so
// untouched clients sort LAST — assigning 1, 2, 3... to specific clients
// puts them at the top without having to renumber everyone else.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 999`).catch(() => {});
pool.query(`ALTER TABLE clients ALTER COLUMN sort_order SET DEFAULT 999`).catch(() => {});
pool.query(`UPDATE clients SET sort_order = 999 WHERE sort_order = 0`).catch(() => {});

// GHL bookings integration + leads-source picker (see migration 010).
// Defaults are safe-no-op so existing clients are unaffected on first deploy:
// leads_source defaults to 'meta', show_bookings defaults to false.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS ghl_token_enc TEXT NOT NULL DEFAULT ''`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS ghl_location_id TEXT NOT NULL DEFAULT ''`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS leads_source TEXT NOT NULL DEFAULT 'meta'`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS show_bookings BOOLEAN NOT NULL DEFAULT false`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS show_book_rate BOOLEAN NOT NULL DEFAULT false`).catch(() => {});
// Calendar-based Bookings + SPS cards (migration 063, lib/calendarBookings.ts).
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS sps_cards_mode TEXT NOT NULL DEFAULT 'off' CHECK (sps_cards_mode IN ('off', 'coach', 'all'))`).catch(() => {});

// Agency Overview: per-client GHL tag identifying "real" form-submission
// leads (see migration 020). A contact counts as a lead when it carries this
// tag OR has attributionSource.campaign populated; blank (default) means
// only the attribution condition applies — it does NOT fall back to
// counting every contact in the location.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS ghl_leads_tag TEXT NOT NULL DEFAULT ''`).catch(() => {});
// One-shot backfill: any client that had `use_sheet_for_leads = true` now has
// `leads_source = 'sheet'`. Idempotent — the guard `leads_source = 'meta'`
// makes this no-op on re-run (admin may have manually switched to 'ghl' since).
pool.query(`UPDATE clients SET leads_source = 'sheet' WHERE use_sheet_for_leads = true AND leads_source = 'meta'`).catch(() => {});

// Multi-BM support: agency_bm_connections holds one row per Business Manager
// the agency has access to. Each row has its own token + ad accounts. The
// legacy agency_settings.meta_token_enc / meta_account_ids columns are still
// readable as a fallback, but new BMs should only be added to this table.
(async () => {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS agency_bm_connections (
        id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        label             TEXT NOT NULL,
        token_enc         TEXT NOT NULL,
        account_ids       TEXT[] NOT NULL DEFAULT '{}',
        accounts_json     JSONB NOT NULL DEFAULT '[]',
        sort_order        INT NOT NULL DEFAULT 0,
        created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_agency_bm_connections_account_ids ON agency_bm_connections USING GIN (account_ids)`);
    // Guard against multi-worker race on cold start: enforce label uniqueness
    // so the seed below cannot accidentally insert "BM 1" twice if two
    // workers both observe an empty table simultaneously.
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_agency_bm_connections_label ON agency_bm_connections (label)`);
    // One-shot seed: if the new table is empty AND the legacy single-token
    // row in agency_settings is populated, migrate that single token in as
    // "BM 1". The unique label index above makes a duplicate insert error
    // out, which we swallow harmlessly.
    const seeded = await pool.query(`SELECT 1 FROM agency_bm_connections LIMIT 1`);
    if (seeded.rowCount === 0) {
      const legacy = await pool.query<{ meta_token_enc: string | null; meta_account_ids: string[]; meta_accounts: unknown }>(
        `SELECT meta_token_enc, meta_account_ids, meta_accounts FROM agency_settings WHERE id = 1`
      );
      const row = legacy.rows[0];
      if (row?.meta_token_enc) {
        await pool.query(
          `INSERT INTO agency_bm_connections (label, token_enc, account_ids, accounts_json, sort_order)
           VALUES ($1, $2, $3, $4, 0)
           ON CONFLICT (label) DO NOTHING`,
          ['BM 1', row.meta_token_enc, row.meta_account_ids || [], JSON.stringify(row.meta_accounts || [])]
        );
      }
    }
  } catch { /* surface via routes if it fails */ }
})();

// DB-backed Meta cache (see migration 011_meta_cache.sql for full context).
// Per-client toggle: 'live' (default, unchanged) reads Meta live same as
// today; 'cached' reads these tables instead, populated by an admin-
// triggered sync (src/lib/metaSync.ts). Storage is per ad-account, not
// per-client — campaign_filter is applied at read time.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS data_source TEXT NOT NULL DEFAULT 'live'`).catch(() => {});

(async () => {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS agency_meta_sync_state (
        account_id           TEXT PRIMARY KEY,
        status               TEXT NOT NULL DEFAULT 'idle',
        last_synced_at       TIMESTAMPTZ,
        last_success_until   TEXT,
        earliest_synced      TEXT,
        backfill_complete    BOOLEAN NOT NULL DEFAULT false,
        last_error           TEXT,
        last_run_started_at  TIMESTAMPTZ,
        updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    // Separate watermark for the creatives/DCO-breakdown backfill — distinct
    // from the insights watermark above (earliest_synced/backfill_complete)
    // because creatives used to always re-walk the full 37-month range on
    // every sync (expensive, and needlessly overwrites already-final data).
    await pool.query(`ALTER TABLE agency_meta_sync_state ADD COLUMN IF NOT EXISTS creatives_earliest_synced TEXT`).catch(() => {});
    await pool.query(`ALTER TABLE agency_meta_sync_state ADD COLUMN IF NOT EXISTS creatives_backfill_complete BOOLEAN NOT NULL DEFAULT false`).catch(() => {});
    // Recent-first, month-chunked backfill watermark. Backfill used to walk
    // floorDate -> yesterday (oldest-first), so a large account interrupted
    // partway through could sit for hours with only ancient history synced
    // and nothing recent — exactly what happened to a 58k-entity account.
    // newest_synced tracks the frontier of the new backward-from-yesterday
    // walk; earliest_synced/backfill_complete keep their existing meaning
    // (oldest point reached; whether floorDate was reached) unchanged.
    await pool.query(`ALTER TABLE agency_meta_sync_state ADD COLUMN IF NOT EXISTS newest_synced TEXT`).catch(() => {});
    await pool.query(`ALTER TABLE agency_meta_sync_state ADD COLUMN IF NOT EXISTS creatives_newest_synced TEXT`).catch(() => {});

    // Single-row table (id always 'daily') tracking the daily sync
    // scheduler's own progress, DB-backed rather than in-memory — see
    // src/lib/syncScheduler.ts. The in-memory setTimeout chain that used to
    // be the only record of "did today's run happen" is destroyed on every
    // process restart (Railway restarts on every deploy), so a redeploy
    // landing at/after the scheduled hour silently skipped that entire
    // day's sync with no trace and no catch-up — confirmed live: multiple
    // accounts had clean day-by-day insights except for Fri/Sat gaps that
    // line up exactly with deploys on 2026-08-21/22 and 2026-09-11/12.
    // last_completed_et_date lets the scheduler catch up on boot instead of
    // only ever waiting for the next scheduled time.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS sync_scheduler_state (
        id                    TEXT PRIMARY KEY DEFAULT 'daily',
        last_completed_et_date TEXT,
        last_run_started_at  TIMESTAMPTZ,
        updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS meta_entities (
        account_id       TEXT NOT NULL,
        level            TEXT NOT NULL,
        entity_id        TEXT NOT NULL,
        name             TEXT NOT NULL DEFAULT '',
        campaign_id      TEXT,
        campaign_name    TEXT,
        adset_id         TEXT,
        adset_name       TEXT,
        effective_status TEXT NOT NULL DEFAULT 'UNKNOWN',
        updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (account_id, level, entity_id)
      )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_meta_entities_campaign ON meta_entities (account_id, campaign_id)`);
    // Ads Manager's per-campaign "Results" rule needs the campaign's creation
    // date and each ad set's optimisation goal — see ADS_MANAGER_RESULTS_ACCOUNTS
    // in metaSync.ts. Filled by syncEntities; NULL until an account re-syncs.
    await pool.query(`ALTER TABLE meta_entities ADD COLUMN IF NOT EXISTS created_time TIMESTAMPTZ`).catch(() => {});
    await pool.query(`ALTER TABLE meta_entities ADD COLUMN IF NOT EXISTS optimization_goal TEXT`).catch(() => {});

    // Which action Meta itself used for this campaign-day's Results figure, as
    // the raw `indicator` string from insights `fields=results` (e.g.
    // "actions:lead", "actions:offsite_conversion.fb_pixel_lead"). Written for
    // diagnostics only — see USE_META_RESULTS_FIELD in metaSync.ts for why the
    // field's VALUE is not trusted (it reports on the default attribution
    // window, not the windows this sync requests). Campaign-level rows only.
    await pool.query(`ALTER TABLE meta_daily_insights ADD COLUMN IF NOT EXISTS results_indicator TEXT`).catch(() => {});

    // Manual per-campaign override for which Meta action counts as a "result".
    // Ads Manager labels a small minority of campaigns "Leads (form)" and then
    // reports form leads only, but NOTHING the API exposes predicts which ones:
    // optimization_goal, created_time, objective, destination_type and
    // promoted_object were all tested against a known-good Sep 2026 export and
    // all five fail identically (182 false positives out of 184). So the only
    // exact route is to name the campaigns by hand. Rows here are read by
    // getResultsRules and win over the account-wide default.
    //   rule: 'form' = onsite_conversion.lead_grouped only
    //         'lead' = Meta's combined `lead` action (the default)
    // Changing a row needs a results re-sync of the affected date range before
    // stored figures move; the rule is applied at write time, not read time.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS meta_campaign_results_override (
        account_id  TEXT NOT NULL,
        campaign_id TEXT NOT NULL,
        rule        TEXT NOT NULL CHECK (rule IN ('form', 'lead')),
        note        TEXT NOT NULL DEFAULT '',
        created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (account_id, campaign_id)
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS meta_daily_insights (
        account_id     TEXT NOT NULL,
        level          TEXT NOT NULL,
        entity_id      TEXT NOT NULL,
        date           DATE NOT NULL,
        campaign_id    TEXT NOT NULL DEFAULT '',
        campaign_name  TEXT NOT NULL DEFAULT '',
        adset_id       TEXT NOT NULL DEFAULT '',
        adset_name     TEXT NOT NULL DEFAULT '',
        ad_name        TEXT NOT NULL DEFAULT '',
        reach          BIGINT NOT NULL DEFAULT 0,
        impressions    BIGINT NOT NULL DEFAULT 0,
        spend          NUMERIC(12,2) NOT NULL DEFAULT 0,
        link_clicks    BIGINT NOT NULL DEFAULT 0,
        results        BIGINT NOT NULL DEFAULT 0,
        synced_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (account_id, level, entity_id, date)
      )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_meta_daily_insights_range ON meta_daily_insights (account_id, level, date)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_meta_daily_insights_campaign ON meta_daily_insights (account_id, campaign_id, date)`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS meta_creative_assets (
        account_id               TEXT NOT NULL,
        asset_key                TEXT NOT NULL,
        type                     TEXT NOT NULL,
        thumbnail                TEXT,
        thumbnail_fetched_at     TIMESTAMPTZ,
        video_source             TEXT,
        video_source_fetched_at  TIMESTAMPTZ,
        video_id                 TEXT,
        body                     TEXT,
        title                    TEXT,
        updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (account_id, asset_key)
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS meta_creative_asset_ad_map (
        account_id    TEXT NOT NULL,
        asset_key     TEXT NOT NULL,
        ad_id         TEXT NOT NULL,
        weight        NUMERIC(6,4) NOT NULL DEFAULT 1,
        PRIMARY KEY (account_id, asset_key, ad_id),
        FOREIGN KEY (account_id, asset_key) REFERENCES meta_creative_assets(account_id, asset_key) ON DELETE CASCADE
      )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_meta_creative_asset_ad_map_ad ON meta_creative_asset_ad_map (account_id, ad_id)`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS meta_asset_breakdown_daily (
        account_id   TEXT NOT NULL,
        asset_key    TEXT NOT NULL,
        ad_id        TEXT NOT NULL,
        date         DATE NOT NULL,
        spend        NUMERIC(12,2) NOT NULL DEFAULT 0,
        impressions  BIGINT NOT NULL DEFAULT 0,
        link_clicks  BIGINT NOT NULL DEFAULT 0,
        results      BIGINT NOT NULL DEFAULT 0,
        PRIMARY KEY (account_id, asset_key, ad_id, date)
      )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_meta_asset_breakdown_daily_range ON meta_asset_breakdown_daily (account_id, date)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_meta_asset_breakdown_daily_ad ON meta_asset_breakdown_daily (account_id, ad_id)`);
    // Added for the "By Campaign" creative breakdown feature — not part of the
    // primary key (an ad has one campaign at a time in practice), just a plain
    // last-write-wins descriptive column. Existing rows read '' until the sync
    // job re-walks their date range and starts populating it (see metaSync.ts).
    await pool.query(`ALTER TABLE meta_asset_breakdown_daily ADD COLUMN IF NOT EXISTS campaign_name TEXT NOT NULL DEFAULT ''`).catch(() => {});
    // Confirmed live 2026-09-15 that Meta's insights endpoint DOES return a
    // real per-asset reach value alongside image_asset/video_asset
    // breakdowns (Meta's own Breakdowns doc lists reach as one of the
    // limited fields "Dynamic Creative" breakdowns support) — our sync
    // simply never requested it before. Nullable (not a 0 default) so a
    // row synced before this column existed reads as "never captured",
    // matching the rest of the app's reach:null -> "—" convention, rather
    // than looking like a real zero-reach creative.
    await pool.query(`ALTER TABLE meta_asset_breakdown_daily ADD COLUMN IF NOT EXISTS reach BIGINT`).catch(() => {});
  } catch { /* surface via routes if it fails */ }
})();

// CPA card: acquisitions come from a per-client "won leads" Google Sheet
// (same public-CSV pattern as sheet_id/sheet_tab), cost is Meta spend for the
// range plus a prorated retainer. retainer_mode picks which retainer number
// applies: 'flat' uses retainer_flat_amount for every month; 'monthly' looks
// up client_retainers per calendar month, defaulting to 0 for months with no
// row (rather than falling back to the flat amount, which could silently mix
// an old flat-rate era with a new monthly-rate era).
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS cpa_sheet_id TEXT NOT NULL DEFAULT ''`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS cpa_sheet_tab TEXT NOT NULL DEFAULT ''`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS show_cpa BOOLEAN NOT NULL DEFAULT false`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS retainer_mode TEXT NOT NULL DEFAULT 'flat'`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS retainer_flat_amount NUMERIC(12,2) NOT NULL DEFAULT 0`).catch(() => {});

// LTV/CLV KPI card: won leads in the selected date range (from the same
// acquisitions sheet the CPA card reads) x an admin-entered value per sale.
// ltv_value stores that per-sale dollar amount, not a final total.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS ltv_value NUMERIC(12,2) NOT NULL DEFAULT 0`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS show_ltv BOOLEAN NOT NULL DEFAULT false`).catch(() => {});

// Creatives v2: per-client toggle for the new video/image creative report
// tab (spend/leads/campaign-breakdown per asset, videos and images shown
// separately). Off by default — existing clients see no change.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS show_creative_campaign_breakdown BOOLEAN NOT NULL DEFAULT false`).catch(() => {});
// Creatives v3: same card grid as v2, but thumbnails are served from the
// new thumbnail_bytes column instead of a Meta URL (see the ALTERs above).
// A SEPARATE tab/flag from v2 rather than an in-place swap — the byte
// backfill for existing rows takes several sync runs to catch up, so
// flipping v2 itself would mean production clients see cards flicker
// between old-URL and new-byte-route rendering (or more gaps than today)
// mid-backfill. Off by default; v2 is completely unaffected by this flag.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS show_creatives_v3 BOOLEAN NOT NULL DEFAULT false`).catch(() => {});
// Independent toggle: hides the Adset Sets / Ads level tabs, leaving only
// Campaigns (+ Creatives / Creatives v2, unaffected). Not tied to the v2
// flag above — a client can have either, both, or neither.
//
// Shipped defaulting to false (visible), then flipped to hidden for
// everyone per product decision — ADD COLUMN's DEFAULT only applies to rows
// inserted after this runs, so existing rows need an explicit one-shot
// UPDATE too. The guard column tracks whether that one-shot has already
// run, so a later admin who deliberately re-enables the tabs for a client
// doesn't get silently reverted on the next deploy.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS hide_adset_ad_tabs BOOLEAN NOT NULL DEFAULT true`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS hide_adset_ad_tabs_defaulted BOOLEAN NOT NULL DEFAULT false`).catch(() => {});

// Page-content image fallback: a single agency-wide System User token
// (Page-level "Partial access" — Ads + Insights, grants pages_read_engagement)
// used ONLY to recover a full-resolution image via an ad's
// effective_object_story_id -> Page post -> full_picture, for creatives whose
// ad object exposes nothing but a tiny thumbnail_url. Separate from
// agency_bm_connections (those are ads_read only, can't read Page post
// content). Per-client opt-in since it costs one extra Graph API call per
// low-res asset per sync — see enable_page_image_fallback below.
pool.query(`
  CREATE TABLE IF NOT EXISTS agency_page_token (
    id                SERIAL PRIMARY KEY,
    token_enc         TEXT,
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )
`).then(() => pool.query(`INSERT INTO agency_page_token (id) VALUES (1) ON CONFLICT DO NOTHING`)).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS enable_page_image_fallback BOOLEAN NOT NULL DEFAULT false`).catch(() => {});

// Meta instant-form lead names: makes the Leads KPI card clickable, listing
// the people behind the count. Reuses the same agency_page_token above —
// lead CONTENT lives on the Page that owns the form, not the ad account, so
// the ads_read BM tokens can't read it (they get code 100/subcode 33). Off by
// default: this surfaces client PII, and it only applies when Meta is the
// attribution source (a sheet/GHL Leads count has no form to enumerate).
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS show_meta_lead_names BOOLEAN NOT NULL DEFAULT false`).catch(() => {});
pool.query(`UPDATE clients SET hide_adset_ad_tabs = true, hide_adset_ad_tabs_defaulted = true WHERE hide_adset_ad_tabs_defaulted = false`).catch(() => {});

// Meta KPI sheet: per-client Google Sheet (same gviz-CSV mechanism as the
// existing sheet_id/sheet_tab leads override, see lib/sheets.ts) carrying
// fields Meta's API has no concept of — Campaign Type, Offer, Location
// Name, State, Landing Page, and manually-tallied Bookings/Joins. Off by
// default; when on, the dashboard shows extra Bookings/Joins KPI cards
// filterable by those five dimensions. Separate sheet_id column (not
// reusing the existing one) since this is a structurally different, much
// wider sheet than the leads-override one.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS meta_kpi_sheet_id TEXT NOT NULL DEFAULT ''`).catch(() => {});
// meta_kpi_sheet_tab (singular) is superseded by client_meta_kpi_sheet_tabs
// below — the real sheet turned out to have ONE TAB PER MONTH, not one tab
// covering all time, so a single tab name can't work. Left in place
// (unused going forward) rather than DROP COLUMN'd — no destructive
// migration needed, it just stops being read/written.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS meta_kpi_sheet_tab TEXT NOT NULL DEFAULT ''`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS show_meta_kpi_sheet BOOLEAN NOT NULL DEFAULT false`).catch(() => {});
// One row per calendar month this client has a Meta KPI sheet tab
// configured for — same shape as client_retainers below (one admin-edited
// row per month). `month` is always the 1st of the month.
(async () => {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS client_meta_kpi_sheet_tabs (
        client_id  UUID NOT NULL,
        month      DATE NOT NULL,
        tab_name   TEXT NOT NULL,
        PRIMARY KEY (client_id, month)
      )
    `);
  } catch { /* surface via routes if it fails */ }
})();
// Fallback cache for the Meta KPI sheet — populated by the normal "Sync
// now" flow (see metaSync.ts) so a date range covering a month with no
// live tab configured (or whose live fetch fails) still has data instead
// of going blank. Row grain matches the sheet itself (one row per
// campaign+day), not pre-aggregated, so the existing client-side
// filter/aggregation logic in DashboardClient.tsx works unchanged against
// cached rows.
(async () => {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS meta_kpi_sheet_cache (
        client_id      UUID NOT NULL,
        day            DATE NOT NULL,
        campaign       TEXT NOT NULL,
        spend          NUMERIC(12,2) NOT NULL DEFAULT 0,
        results        INT NOT NULL DEFAULT 0,
        bookings       INT NOT NULL DEFAULT 0,
        joins          INT NOT NULL DEFAULT 0,
        campaign_type  TEXT NOT NULL DEFAULT '',
        offer          TEXT NOT NULL DEFAULT '',
        location_name  TEXT NOT NULL DEFAULT '',
        state          TEXT NOT NULL DEFAULT '',
        landing_page   TEXT NOT NULL DEFAULT '',
        synced_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (client_id, day, campaign)
      )
    `);
  } catch { /* surface via routes if it fails */ }
})();
(async () => {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS client_retainers (
        client_id  UUID NOT NULL,
        month      DATE NOT NULL,
        amount     NUMERIC(12,2) NOT NULL DEFAULT 0,
        PRIMARY KEY (client_id, month)
      )
    `);
  } catch { /* surface via routes if it fails */ }
})();

// Perceptual-hash dedup: Meta's image_hash hashes uploaded file bytes, not
// pixel content, so the same photo re-uploaded twice gets two different
// asset_key rows/cards. phash is a 64-bit difference-hash computed once per
// image asset at sync time (see metaSync.ts), letting the DB-cache creatives
// routes merge near-identical rows into one card. See src/lib/phash.ts.
pool.query(`ALTER TABLE meta_creative_assets ADD COLUMN IF NOT EXISTS phash TEXT`).catch(() => {});

// Admin-only manual tagging (while impersonating a client — see
// _isAdminView in DashboardClient.tsx): Theme and UGC status, neither of
// which Meta's API has any concept of. Nullable — untagged is a real state,
// not an implicit 5th/3rd value, and both are constrained at the
// application layer (POST /api/admin/creative-tags) rather than a DB CHECK
// constraint, matching this codebase's existing style of app-layer
// validation over DB constraints for admin-form-driven fixed option lists.
pool.query(`ALTER TABLE meta_creative_assets ADD COLUMN IF NOT EXISTS theme TEXT`).catch(() => {});
pool.query(`ALTER TABLE meta_creative_assets ADD COLUMN IF NOT EXISTS ugc_status TEXT`).catch(() => {});

// Creatives v3: store the actual thumbnail image bytes instead of just a
// Meta-sourced URL. The existing `thumbnail` URL decays — Meta's CDN URLs
// are signed with a ~4-day expiry (`oe=` param), some are session-gated
// `facebook.com/ads/image/?d=...` links that 403 without an active Meta
// login, and cross-account video lookups fail outright — so on a large,
// slow-to-sync account a meaningful share of cards go permanently blank.
// Storing bytes once (see the extended phash-backfill pass in metaSync.ts)
// means a thumbnail never expires once downloaded. `thumbnail` itself is
// kept as-is: it remains the fetch INPUT for this backfill, plus a
// debugging aid — not replaced or repurposed.
pool.query(`ALTER TABLE meta_creative_assets ADD COLUMN IF NOT EXISTS thumbnail_bytes BYTEA`).catch(() => {});
pool.query(`ALTER TABLE meta_creative_assets ADD COLUMN IF NOT EXISTS thumbnail_content_type TEXT`).catch(() => {});
pool.query(`ALTER TABLE meta_creative_assets ADD COLUMN IF NOT EXISTS thumbnail_bytes_fetched_at TIMESTAMPTZ`).catch(() => {});

// Opt-in per-client toggle: when on, Creatives v2/v3 merge same-assetKey
// cards across this rollup client's accounts back into ONE card (summed
// spend/leads), and an admin tag-save on that card writes the tag to every
// account's matching row, not just the one the card happened to be stamped
// with. Defaults off — the accountId+assetKey merge key (see
// DashboardClient.tsx's mergeInto) is the correct default for a rollup
// spanning genuinely unrelated accounts; this is only for a client that
// explicitly wants a shared-template creative treated as one global asset,
// with a tag applied once propagating everywhere it appears.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS enable_cross_account_creative_tagging BOOLEAN NOT NULL DEFAULT false`).catch(() => {});

// Opt-in per-client toggle: shows a "Theme Breakdown" tab summarizing
// creative spend/impressions/clicks/CTR/leads/CPL grouped by the admin-set
// Theme (Strength/Tread/Non-Active/Strength+Tread) and separately by UGC
// status, across EVERY ad account this client can see — see
// /api/meta/db/theme-breakdown. Built for Anytime Fitness Corporate
// specifically (a rollup client whose creatives were bulk-tagged
// 2026-09-11), off by default for everyone else since it needs real
// theme/ugc_status tags to be meaningful.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS show_theme_breakdown BOOLEAN NOT NULL DEFAULT false`).catch(() => {});

// Per-client toggle for the "Insights" dashboard tab — a rule-based written
// analysis of the selected date range built from data the dashboard already
// loads (see DashboardClient.tsx buildInsights). Off by default so no client
// sees it until an admin enables it for them.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS show_insights BOOLEAN NOT NULL DEFAULT false`).catch(() => {});

// Per-client toggle for the "GMN Marketing Report" button + /dashboard/gmn-report
// page (migration 036), which shows the month's published report snapshot from
// client_monthly_reports. Off by default; the page 404s when it is off.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS show_gmn_report BOOLEAN NOT NULL DEFAULT false`).catch(() => {});

// Live "is this client on their dashboard right now" presence, backing the
// admin Monitoring page's Live badge (see /admin/monitoring). DashboardClient.tsx
// pings POST /api/heartbeat every ~30s while its tab is open and visible;
// the monitoring page treats a client as live if last_seen_at is within the
// last ~90s (3 missed beats), so a closed tab or dead connection reads as
// offline within that window without needing an explicit "tab closed" signal
// (which the browser can't reliably send anyway — see beforeunload's
// unreliability on mobile/backgrounding).
//
// Two tables, not one, because "current state" and "history" have different
// write/read shapes: client_heartbeats is upserted in place (one row per
// client, always the latest ping — cheap to read for the live badge without
// scanning history), while client_heartbeat_events is append-only (one row
// per ping received) so a short recent-activity trend is possible later.
// Pruned by last_seen_at/seen_at age, not row count, since ping volume scales
// with how many clients are simultaneously active, not with time.
pool.query(`CREATE TABLE IF NOT EXISTS client_heartbeats (
  client_id     UUID PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
  last_seen_at  TIMESTAMPTZ NOT NULL,
  last_path     TEXT NOT NULL DEFAULT ''
)`).catch(() => {});
pool.query(`CREATE TABLE IF NOT EXISTS client_heartbeat_events (
  id         BIGSERIAL PRIMARY KEY,
  client_id  UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  seen_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  path       TEXT NOT NULL DEFAULT ''
)`).catch(() => {});
pool.query(`CREATE INDEX IF NOT EXISTS idx_client_heartbeat_events_client_time ON client_heartbeat_events (client_id, seen_at DESC)`).catch(() => {});

// Per-client toggle: hides the Theme/UGC tag badges (client view) and edit
// dropdowns (admin view) on Creatives v2/v3 cards, without touching the
// cards themselves (thumbnail, spend, leads, CPL, etc. stay visible). Added
// 2026-09-22 for AF Regional Omega while its tags were mid-correction —
// off by default so every other client is unaffected.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS hide_creative_tagging BOOLEAN NOT NULL DEFAULT false`).catch(() => {});

// ── Marketer module (migrations 031-033) ─────────────────────────────────
// A third role, `marketer`, sees every active client at once (targeting
// overlap map, cross-account asset library, alerts) without admin write
// access. users.role has a CHECK constraint from 001_init.sql, so the
// constraint itself has to be replaced — ADD COLUMN IF NOT EXISTS-style
// idempotency doesn't exist for constraints, hence the DROP+ADD pair.
(async () => {
  try {
    await pool.query(`ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check`);
    await pool.query(`ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'client', 'marketer', 'coach'))`);
  } catch { /* surfaced by the login path if it ever fails */ }
})();

// ── Coach dashboard (migration 038) ──────────────────────────────────────
// `coach` logins see only the clients whose clients.coach_name lists them
// (comma-separated free text, matched case-insensitively on users.coach_name).
// See src/lib/coachAuth.ts and src/lib/coach/scope.ts.
pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS coach_name TEXT NOT NULL DEFAULT ''`).catch(() => {});
// Per-user UI preferences (the coach board's visible columns, grouping,
// date range, collapsed groups). One JSONB value per (user, key).
pool.query(`CREATE TABLE IF NOT EXISTS user_preferences (
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pref_key    TEXT NOT NULL,
  value       JSONB NOT NULL DEFAULT '{}',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, pref_key)
)`).catch(() => {});
// Who opened which client dashboard "as the client", from where. No FK on
// actor_id so the history survives a deleted coach login.
pool.query(`CREATE TABLE IF NOT EXISTS impersonation_audit (
  id           BIGSERIAL PRIMARY KEY,
  actor_id     UUID NOT NULL,
  actor_email  TEXT NOT NULL,
  actor_role   TEXT NOT NULL,
  client_id    UUID NOT NULL,
  client_name  TEXT NOT NULL DEFAULT '',
  source       TEXT NOT NULL,
  ip           TEXT,
  user_agent   TEXT,
  started_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at     TIMESTAMPTZ
)`).then(() => Promise.all([
  pool.query(`CREATE INDEX IF NOT EXISTS impersonation_audit_actor_idx ON impersonation_audit (actor_id, started_at DESC)`),
  pool.query(`CREATE INDEX IF NOT EXISTS impersonation_audit_client_idx ON impersonation_audit (client_id, started_at DESC)`),
  // "View as user" (marketer/coach logins) has no client: target_* says who was viewed.
  pool.query(`ALTER TABLE impersonation_audit ALTER COLUMN client_id DROP NOT NULL`),
  pool.query(`ALTER TABLE impersonation_audit ADD COLUMN IF NOT EXISTS target_user_id UUID`),
  pool.query(`ALTER TABLE impersonation_audit ADD COLUMN IF NOT EXISTS target_email TEXT`),
])).catch(() => {});

// Every credentials sign-in attempt (see lib/loginThrottle.ts, migration
// 043): drives the brute-force throttle and is kept 30 days as a login log.
pool.query(`CREATE TABLE IF NOT EXISTS login_attempts (
  id       BIGSERIAL PRIMARY KEY,
  email    TEXT NOT NULL,
  ip       TEXT NOT NULL DEFAULT '',
  success  BOOLEAN NOT NULL,
  at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`).then(() => Promise.all([
  pool.query(`CREATE INDEX IF NOT EXISTS login_attempts_email_idx ON login_attempts (email, at DESC)`),
  pool.query(`CREATE INDEX IF NOT EXISTS login_attempts_ip_idx ON login_attempts (ip, at DESC)`),
])).catch(() => {});

// Staff access control (migration 045, lib/permissions.ts). permissions NULL =
// the role's defaults (admin: everything); disabled_at set = the login can't
// sign in and every staff check refuses it. access_audit logs who changed what.
pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS permissions TEXT[]`).catch(() => {});
// Migration 079: the role a login's list started from; NULL = not moved to one list yet (lib/accessUpgrade.ts).
pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS access_role TEXT`).catch(() => {});
pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ`).catch(() => {});

// Session revocation (lib/sessionGuard.ts): every session carries the login's
// session_version; a password change or disabling the login bumps it, which
// signs out every existing session of that login. A trigger, so every path
// that sets a password (account page, reset link, admin, coach/marketer
// pages) is covered without each route remembering to do it.
pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version INT NOT NULL DEFAULT 0`)
  .then(() => pool.query(`CREATE OR REPLACE FUNCTION bump_session_version() RETURNS trigger AS $$
    BEGIN
      IF NEW.password_hash IS DISTINCT FROM OLD.password_hash
         OR (NEW.disabled_at IS NOT NULL AND OLD.disabled_at IS NULL) THEN
        NEW.session_version := COALESCE(OLD.session_version, 0) + 1;
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`))
  .then(() => pool.query(`CREATE OR REPLACE TRIGGER users_bump_session_version BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION bump_session_version()`))
  .catch(err => console.error('[db] session_version setup failed', err));
// The visitor's real address (Railway's X-Real-IP), for per-address login limits.
pool.query(`ALTER TABLE login_attempts ADD COLUMN IF NOT EXISTS real_ip TEXT NOT NULL DEFAULT ''`)
  .then(() => pool.query(`CREATE INDEX IF NOT EXISTS login_attempts_real_ip_idx ON login_attempts (real_ip, at DESC)`))
  .catch(() => {});
pool.query(`CREATE TABLE IF NOT EXISTS access_audit (
  id            BIGSERIAL PRIMARY KEY,
  actor_id      UUID NOT NULL,
  actor_email   TEXT NOT NULL,
  target_id     UUID,
  target_email  TEXT NOT NULL DEFAULT '',
  action        TEXT NOT NULL,
  detail        JSONB NOT NULL DEFAULT '{}',
  at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`).then(() => pool.query(`CREATE INDEX IF NOT EXISTS access_audit_at_idx ON access_audit (at DESC)`)).catch(() => {});

// Admin "Blurry previews" page: one row per repair attempt (migration 046, lib/previewRepair.ts).
pool.query(`CREATE TABLE IF NOT EXISTS preview_repair_log (
  id            BIGSERIAL PRIMARY KEY,
  account_id    TEXT NOT NULL,
  asset_key     TEXT NOT NULL,
  result        TEXT NOT NULL,
  width_before  INT,
  width_after   INT,
  actor_email   TEXT NOT NULL DEFAULT '',
  detail        TEXT NOT NULL DEFAULT '',
  at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`).then(() => pool.query(`CREATE INDEX IF NOT EXISTS preview_repair_log_asset_idx ON preview_repair_log (account_id, asset_key, at DESC)`)).catch(() => {});

// Admin "Activity" page: page views + live presence per signed-in person (migration 047, lib/activity.ts).
pool.query(`CREATE TABLE IF NOT EXISTS user_activity (
  id            BIGSERIAL PRIMARY KEY,
  user_id       TEXT NOT NULL,
  email         TEXT NOT NULL,
  role          TEXT NOT NULL,
  client_id     TEXT,
  acting_email  TEXT,
  path          TEXT NOT NULL,
  ip            TEXT,
  user_agent    TEXT,
  at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`).then(() => Promise.all([
  pool.query(`CREATE INDEX IF NOT EXISTS user_activity_at_idx ON user_activity (at DESC)`),
  pool.query(`CREATE INDEX IF NOT EXISTS user_activity_email_idx ON user_activity (email, at DESC)`),
])).catch(() => {});
pool.query(`CREATE TABLE IF NOT EXISTS user_presence (
  presence_key   TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  email          TEXT NOT NULL,
  role           TEXT NOT NULL,
  client_id      TEXT,
  acting_email   TEXT,
  path           TEXT NOT NULL,
  path_since     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ip             TEXT,
  user_agent     TEXT,
  first_seen     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen      TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`).then(() => pool.query(`CREATE INDEX IF NOT EXISTS user_presence_last_seen_idx ON user_presence (last_seen DESC)`)).catch(() => {});
pool.query(`CREATE TABLE IF NOT EXISTS ip_geo (
  ip            TEXT PRIMARY KEY,
  ok            BOOLEAN NOT NULL DEFAULT false,
  city          TEXT NOT NULL DEFAULT '',
  region        TEXT NOT NULL DEFAULT '',
  country       TEXT NOT NULL DEFAULT '',
  org           TEXT NOT NULL DEFAULT '',
  hostname      TEXT NOT NULL DEFAULT '',
  looked_up_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`).catch(() => {});
// Requests the app never makes, one row each (lib/apiFlags.ts, migration 049).
pool.query(`CREATE TABLE IF NOT EXISTS api_flags (
  id          BIGSERIAL PRIMARY KEY,
  at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  user_id     TEXT NOT NULL,
  email       TEXT NOT NULL,
  role        TEXT NOT NULL DEFAULT '',
  method      TEXT NOT NULL DEFAULT 'GET',
  path        TEXT NOT NULL,
  account_id  TEXT,
  reason      TEXT NOT NULL,
  shown_status INT NOT NULL,
  shown_message TEXT NOT NULL DEFAULT '',
  on_page     TEXT,
  ip          TEXT,
  user_agent  TEXT,
  source      TEXT NOT NULL DEFAULT 'live'
)`).then(() => Promise.all([
  pool.query(`CREATE INDEX IF NOT EXISTS api_flags_at_idx ON api_flags (at DESC)`),
  pool.query(`CREATE INDEX IF NOT EXISTS api_flags_email_idx ON api_flags (email, at DESC)`),
])).catch(() => {});

// Rollup clients (Alloy Ops, AF Regional Omega, Omega - *, Anytime Fitness
// Corporate) share ad accounts with the per-location clients and have no
// street address. The marketer location layer (map pins, scorecard rows)
// must skip them, and an explicit flag beats a name heuristic.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS is_rollup BOOLEAN NOT NULL DEFAULT false`).catch(() => {});

// Offer token parsed from the campaign name at entity-sync time (see
// src/lib/offers.ts) — e.g. "GMN - Instant Form - Join40%Off - #1303 -
// Tampa, FL" -> "Join40%Off". Null when the name has no recognizable
// structure (non-Omega naming). Only meaningful on level='campaign' rows.
pool.query(`ALTER TABLE meta_entities ADD COLUMN IF NOT EXISTS offer_token TEXT`).catch(() => {});
pool.query(`CREATE INDEX IF NOT EXISTS idx_meta_entities_offer ON meta_entities (account_id, level, offer_token)`).catch(() => {});

// Manual per-campaign offer override (marketer UI) for campaigns whose name
// doesn't parse or parses wrong. Wins over the parsed offer_token.
pool.query(`CREATE TABLE IF NOT EXISTS campaign_offer_overrides (
  account_id   TEXT NOT NULL,
  campaign_id  TEXT NOT NULL,
  offer        TEXT NOT NULL,
  set_by       UUID,
  set_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, campaign_id)
)`).catch(() => {});

// Persisted campaign -> client attribution, recomputed after every entity
// sync and whenever a client's scope changes (see
// src/lib/marketerScope.ts refreshCampaignAttribution). One row per
// (campaign, client) whose campaign_filter matches; is_primary marks the
// single non-rollup client the marketer location layer attributes the
// campaign to (most specific filter keyword wins).
pool.query(`CREATE TABLE IF NOT EXISTS marketer_campaign_client (
  account_id   TEXT NOT NULL,
  campaign_id  TEXT NOT NULL,
  client_id    UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  is_primary   BOOLEAN NOT NULL DEFAULT false,
  computed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, campaign_id, client_id)
)`).catch(() => {});
pool.query(`CREATE INDEX IF NOT EXISTS idx_mcc_client ON marketer_campaign_client (client_id)`).catch(() => {});

// ── Google Ads API (migration 037) ───────────────────────────────────────
// Per-client Google dashboard source: 'sheet' (google_sheet_tab, the original
// path) or 'api' (google_ads_daily, filled by the daily scheduler from the
// accounts in google_ads_customer_ids, narrowed by google_campaign_filter —
// same pipe-separated OR-substring rule as campaign_filter). See
// src/lib/googleAds.ts. A client with google_data_source='api' and no
// ad_account_ids is Google-only: it gets no Meta scope at all (see meta.ts).
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS google_data_source TEXT NOT NULL DEFAULT 'sheet'`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS google_ads_customer_ids TEXT[] NOT NULL DEFAULT '{}'`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS google_campaign_filter TEXT NOT NULL DEFAULT ''`).catch(() => {});
// Google dashboard Leads card: 'google' (Google's conversions) | 'ghl' (GHL
// leads from Google clicks) — migration 050.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS google_leads_source TEXT NOT NULL DEFAULT 'google'`).catch(() => {});
pool.query(`CREATE TABLE IF NOT EXISTS google_ads_campaigns (
  customer_id    TEXT NOT NULL,
  campaign_id    TEXT NOT NULL,
  campaign_name  TEXT NOT NULL,
  status         TEXT NOT NULL,
  landing_offer  TEXT NOT NULL DEFAULT '',
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (customer_id, campaign_id)
)`).catch(() => {});
// Offer slug of the campaign's landing page (Promo breakdown fallback).
pool.query(`ALTER TABLE google_ads_campaigns ADD COLUMN IF NOT EXISTS landing_offer TEXT NOT NULL DEFAULT ''`).catch(() => {});
pool.query(`CREATE TABLE IF NOT EXISTS google_ads_daily (
  customer_id  TEXT NOT NULL,
  campaign_id  TEXT NOT NULL,
  date         DATE NOT NULL,
  cost         NUMERIC(16,6) NOT NULL DEFAULT 0,
  impressions  BIGINT NOT NULL DEFAULT 0,
  clicks       BIGINT NOT NULL DEFAULT 0,
  leads        NUMERIC(16,6) NOT NULL DEFAULT 0,
  joins        NUMERIC(16,6) NOT NULL DEFAULT 0,
  bookings     NUMERIC(16,6) NOT NULL DEFAULT 0,
  synced_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (customer_id, campaign_id, date)
)`).catch(() => {});
// Keyword and responsive-search-ad headline/description breakdowns (same
// sync, same window). Asset conversions are Google's per-asset figures: an
// asset is credited with every conversion of the ads it served in, so asset
// rows do not add up to campaign totals.
pool.query(`CREATE TABLE IF NOT EXISTS google_ads_keyword_daily (
  customer_id   TEXT NOT NULL,
  campaign_id   TEXT NOT NULL,
  ad_group_id   TEXT NOT NULL,
  criterion_id  TEXT NOT NULL,
  keyword_text  TEXT NOT NULL,
  match_type    TEXT NOT NULL DEFAULT '',
  date          DATE NOT NULL,
  cost          NUMERIC(16,6) NOT NULL DEFAULT 0,
  impressions   BIGINT NOT NULL DEFAULT 0,
  clicks        BIGINT NOT NULL DEFAULT 0,
  leads         NUMERIC(16,6) NOT NULL DEFAULT 0,
  joins         NUMERIC(16,6) NOT NULL DEFAULT 0,
  bookings      NUMERIC(16,6) NOT NULL DEFAULT 0,
  PRIMARY KEY (customer_id, campaign_id, ad_group_id, criterion_id, date)
)`).catch(() => {});
pool.query(`CREATE TABLE IF NOT EXISTS google_ads_asset_daily (
  customer_id  TEXT NOT NULL,
  campaign_id  TEXT NOT NULL,
  field_type   TEXT NOT NULL,
  asset_id     TEXT NOT NULL,
  asset_text   TEXT NOT NULL,
  date         DATE NOT NULL,
  cost         NUMERIC(16,6) NOT NULL DEFAULT 0,
  impressions  BIGINT NOT NULL DEFAULT 0,
  clicks       BIGINT NOT NULL DEFAULT 0,
  leads        NUMERIC(16,6) NOT NULL DEFAULT 0,
  joins        NUMERIC(16,6) NOT NULL DEFAULT 0,
  bookings     NUMERIC(16,6) NOT NULL DEFAULT 0,
  PRIMARY KEY (customer_id, campaign_id, field_type, asset_id, date)
)`).catch(() => {});
// Full ads (responsive search ads etc.): what each ad says + per-ad daily
// numbers, and the campaign-level assets (sitelinks, callouts, business name,
// logo, images) a search ad shows with — used to draw ad previews.
pool.query(`CREATE TABLE IF NOT EXISTS google_ads_ads (
  customer_id      TEXT NOT NULL,
  ad_id            TEXT NOT NULL,
  campaign_id      TEXT NOT NULL,
  ad_group_id      TEXT NOT NULL,
  ad_group_name    TEXT NOT NULL DEFAULT '',
  ad_group_status  TEXT NOT NULL DEFAULT '',
  ad_type          TEXT NOT NULL DEFAULT '',
  status           TEXT NOT NULL DEFAULT '',
  approval_status  TEXT NOT NULL DEFAULT '',
  headlines        JSONB NOT NULL DEFAULT '[]',
  descriptions     JSONB NOT NULL DEFAULT '[]',
  final_url        TEXT NOT NULL DEFAULT '',
  path1            TEXT NOT NULL DEFAULT '',
  path2            TEXT NOT NULL DEFAULT '',
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (customer_id, ad_id)
)`).catch(() => {});
pool.query(`CREATE TABLE IF NOT EXISTS google_ads_ad_daily (
  customer_id  TEXT NOT NULL,
  campaign_id  TEXT NOT NULL,
  ad_group_id  TEXT NOT NULL,
  ad_id        TEXT NOT NULL,
  date         DATE NOT NULL,
  cost         NUMERIC(16,6) NOT NULL DEFAULT 0,
  impressions  BIGINT NOT NULL DEFAULT 0,
  clicks       BIGINT NOT NULL DEFAULT 0,
  leads        NUMERIC(16,6) NOT NULL DEFAULT 0,
  joins        NUMERIC(16,6) NOT NULL DEFAULT 0,
  bookings     NUMERIC(16,6) NOT NULL DEFAULT 0,
  PRIMARY KEY (customer_id, ad_group_id, ad_id, date)
)`).catch(() => {});
pool.query(`CREATE INDEX IF NOT EXISTS google_ads_ad_daily_campaign_idx ON google_ads_ad_daily (customer_id, campaign_id, date)`).catch(() => {});
pool.query(`CREATE TABLE IF NOT EXISTS google_ads_campaign_assets (
  customer_id   TEXT NOT NULL,
  campaign_id   TEXT NOT NULL,
  field_type    TEXT NOT NULL,
  asset_id      TEXT NOT NULL,
  text          TEXT NOT NULL DEFAULT '',
  description1  TEXT NOT NULL DEFAULT '',
  description2  TEXT NOT NULL DEFAULT '',
  final_url     TEXT NOT NULL DEFAULT '',
  image_url     TEXT NOT NULL DEFAULT '',
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (customer_id, campaign_id, field_type, asset_id)
)`).catch(() => {});
pool.query(`CREATE TABLE IF NOT EXISTS google_ads_sync_state (
  customer_id          TEXT PRIMARY KEY,
  status               TEXT NOT NULL DEFAULT 'idle',
  last_success_until   DATE,
  last_synced_at       TIMESTAMPTZ,
  last_run_started_at  TIMESTAMPTZ,
  time_zone            TEXT,
  last_error           TEXT
)`).catch(() => {});

// ── ChatGPT Ads (migration 040) ──────────────────────────────────────────
// OpenAI Ads Manager API key (scoped to one ad account, stored encrypted) +
// daily campaign numbers filled by the daily scheduler (src/lib/chatgptAds.ts).
// Shown on /dashboard/chatgpt, kept separate from Meta/Google totals.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS chatgpt_ads_key_enc TEXT NOT NULL DEFAULT ''`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS chatgpt_ads_account_id TEXT NOT NULL DEFAULT ''`).catch(() => {});
// Campaigns / ad groups / ads (level) + each ad's creative, image stored as
// bytes because OpenAI's image links expire within a day.
pool.query(`CREATE TABLE IF NOT EXISTS chatgpt_ads_entities (
  account_id          TEXT NOT NULL,
  id                  TEXT NOT NULL,
  level               TEXT NOT NULL,
  name                TEXT NOT NULL DEFAULT '',
  status              TEXT NOT NULL DEFAULT '',
  parent_id           TEXT NOT NULL DEFAULT '',
  review_status       TEXT NOT NULL DEFAULT '',
  creative_type       TEXT NOT NULL DEFAULT '',
  title               TEXT NOT NULL DEFAULT '',
  body                TEXT NOT NULL DEFAULT '',
  target_url          TEXT NOT NULL DEFAULT '',
  file_id             TEXT NOT NULL DEFAULT '',
  image_crop          JSONB,
  image_bytes         BYTEA,
  image_content_type  TEXT NOT NULL DEFAULT '',
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, id)
)`).catch(() => {});
pool.query(`CREATE TABLE IF NOT EXISTS chatgpt_ads_ad_daily (
  account_id     TEXT NOT NULL,
  ad_id          TEXT NOT NULL,
  date           DATE NOT NULL,
  campaign_id    TEXT NOT NULL DEFAULT '',
  campaign_name  TEXT NOT NULL DEFAULT '',
  ad_group_id    TEXT NOT NULL DEFAULT '',
  ad_group_name  TEXT NOT NULL DEFAULT '',
  ad_name        TEXT NOT NULL DEFAULT '',
  impressions    BIGINT NOT NULL DEFAULT 0,
  clicks         BIGINT NOT NULL DEFAULT 0,
  spend          NUMERIC(16,6) NOT NULL DEFAULT 0,
  conversions    NUMERIC(16,6) NOT NULL DEFAULT 0,
  synced_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, ad_id, date)
)`).catch(() => {});
// Campaign / ad-group daily numbers from OpenAI at that level (migration 041):
// summing ad rows can be cents off Ads Manager, so cards + those tabs use these.
pool.query(`CREATE TABLE IF NOT EXISTS chatgpt_ads_level_daily (
  account_id     TEXT NOT NULL,
  level          TEXT NOT NULL,
  entity_id      TEXT NOT NULL,
  date           DATE NOT NULL,
  name           TEXT NOT NULL DEFAULT '',
  campaign_id    TEXT NOT NULL DEFAULT '',
  campaign_name  TEXT NOT NULL DEFAULT '',
  impressions    BIGINT NOT NULL DEFAULT 0,
  clicks         BIGINT NOT NULL DEFAULT 0,
  spend          NUMERIC(16,6) NOT NULL DEFAULT 0,
  conversions    NUMERIC(16,6) NOT NULL DEFAULT 0,
  synced_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, level, entity_id, date)
)`).catch(() => {});
pool.query(`CREATE TABLE IF NOT EXISTS chatgpt_ads_sync_state (
  account_id          TEXT PRIMARY KEY,
  account_name        TEXT NOT NULL DEFAULT '',
  time_zone           TEXT,
  status              TEXT NOT NULL DEFAULT 'idle',
  last_success_until  DATE,
  last_synced_at      TIMESTAMPTZ,
  last_error          TEXT
)`).catch(() => {});

// Phase 1 — ad set targeting + geocoded club locations (migration 032).
// `targeting` is Meta's raw ad set targeting spec (geo_locations,
// custom_locations with lat/lng/radius, age/gender/interests...). Fetched
// in a separate batched `?ids=` step (syncAdsetTargeting), never in the
// 500-row entity list call — the JSON is 1-6 KB per ad set.
pool.query(`ALTER TABLE meta_entities ADD COLUMN IF NOT EXISTS targeting JSONB`).catch(() => {});
pool.query(`ALTER TABLE meta_entities ADD COLUMN IF NOT EXISTS targeting_fetched_at TIMESTAMPTZ`).catch(() => {});
pool.query(`ALTER TABLE meta_entities ADD COLUMN IF NOT EXISTS daily_budget BIGINT`).catch(() => {});
pool.query(`ALTER TABLE meta_entities ADD COLUMN IF NOT EXISTS lifetime_budget BIGINT`).catch(() => {});
pool.query(`ALTER TABLE meta_entities ADD COLUMN IF NOT EXISTS start_time TIMESTAMPTZ`).catch(() => {});
pool.query(`ALTER TABLE meta_entities ADD COLUMN IF NOT EXISTS end_time TIMESTAMPTZ`).catch(() => {});
// Watermark for the ad-set-level daily insights the targeting step keeps
// for the last ~90 days (syncInsights itself is campaign-only — see the
// comment there; the overlap tool needs per-ad-set spend to know which
// circles are actually live). Rows land in meta_daily_insights level='adset'.
pool.query(`ALTER TABLE agency_meta_sync_state ADD COLUMN IF NOT EXISTS adset_insights_until TEXT`).catch(() => {});
pool.query(`ALTER TABLE agency_meta_sync_state ADD COLUMN IF NOT EXISTS ad_insights_until TEXT`).catch(() => {});
pool.query(`ALTER TABLE agency_meta_sync_state ADD COLUMN IF NOT EXISTS copy_topup_until TEXT`).catch(() => {});
pool.query(`ALTER TABLE agency_meta_sync_state ADD COLUMN IF NOT EXISTS targeting_synced_at TIMESTAMPTZ`).catch(() => {});
pool.query(`ALTER TABLE agency_meta_sync_state ADD COLUMN IF NOT EXISTS copy_synced_at TIMESTAMPTZ`).catch(() => {});

// Normalized geo rows extracted from `targeting` so overlap queries are
// plain SQL: one row per included/excluded location. custom_location rows
// carry a real center+radius; city/zip rows get an approximate radius and
// a lat/lng resolved through geo_key_cache (Meta's spec has no coordinates
// for keyed locations); region/country rows have no circle ("broad").
pool.query(`CREATE TABLE IF NOT EXISTS meta_adset_geo (
  account_id      TEXT NOT NULL,
  adset_id        TEXT NOT NULL,
  seq             INT NOT NULL,
  kind            TEXT NOT NULL,
  key             TEXT,
  name            TEXT,
  region          TEXT,
  country         TEXT,
  lat             DOUBLE PRECISION,
  lng             DOUBLE PRECISION,
  radius_km       DOUBLE PRECISION,
  approx          BOOLEAN NOT NULL DEFAULT false,
  excluded        BOOLEAN NOT NULL DEFAULT false,
  location_types  TEXT[],
  PRIMARY KEY (account_id, adset_id, seq)
)`).catch(() => {});
pool.query(`CREATE INDEX IF NOT EXISTS idx_meta_adset_geo_adset ON meta_adset_geo (account_id, adset_id)`).catch(() => {});

pool.query(`CREATE TABLE IF NOT EXISTS geo_key_cache (
  kind         TEXT NOT NULL,
  key          TEXT NOT NULL,
  query        TEXT NOT NULL,
  lat          DOUBLE PRECISION,
  lng          DOUBLE PRECISION,
  source       TEXT,
  resolved_at  TIMESTAMPTZ,
  error        TEXT,
  PRIMARY KEY (kind, key)
)`).catch(() => {});

// Club coordinates geocoded from clients.location_address (Google when
// GOOGLE_MAPS_API_KEY is set, else Nominatim). geocode_query remembers the
// exact address string that was geocoded so an edited address re-geocodes.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS location_lat DOUBLE PRECISION`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS location_lng DOUBLE PRECISION`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS geocoded_at TIMESTAMPTZ`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS geocode_source TEXT`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS geocode_query TEXT`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS geocode_error TEXT`).catch(() => {});

// Phase 2 — ad copy + per-variant copy performance (migration 033).
// meta_creative_assets.body/title are last-writer-wins samples shared by
// every ad using an asset, so they can't be shown per ad. This is the real
// per-ad copy: every body/title/description variant (DCO asset_feed_spec)
// or the single static variant (object_story_spec).
pool.query(`CREATE TABLE IF NOT EXISTS meta_ad_copy (
  account_id                TEXT NOT NULL,
  ad_id                     TEXT NOT NULL,
  campaign_id               TEXT,
  adset_id                  TEXT,
  creative_id               TEXT,
  is_dco                    BOOLEAN NOT NULL DEFAULT false,
  bodies                    JSONB NOT NULL DEFAULT '[]',
  titles                    JSONB NOT NULL DEFAULT '[]',
  descriptions              JSONB NOT NULL DEFAULT '[]',
  link_urls                 JSONB NOT NULL DEFAULT '[]',
  cta_types                 TEXT[] NOT NULL DEFAULT '{}',
  primary_body_hash         TEXT,
  primary_title_hash        TEXT,
  primary_description_hash  TEXT,
  fetched_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, ad_id)
)`).catch(() => {});
pool.query(`CREATE INDEX IF NOT EXISTS idx_meta_ad_copy_body ON meta_ad_copy (primary_body_hash)`).catch(() => {});

// Global copy-text dictionary keyed by sha1 of the whitespace-normalized
// text, so the identical body reused across accounts/ads is one row.
pool.query(`CREATE TABLE IF NOT EXISTS meta_copy_texts (
  kind        TEXT NOT NULL,
  text_hash   TEXT NOT NULL,
  text        TEXT NOT NULL,
  first_seen  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (kind, text_hash)
)`).catch(() => {});

// Mirrors meta_asset_breakdown_daily for Meta's body_asset / title_asset /
// description_asset breakdowns (kind = 'body' | 'title' | 'description').
pool.query(`CREATE TABLE IF NOT EXISTS meta_copy_breakdown_daily (
  account_id     TEXT NOT NULL,
  kind           TEXT NOT NULL,
  text_hash      TEXT NOT NULL,
  ad_id          TEXT NOT NULL,
  date           DATE NOT NULL,
  spend          NUMERIC(12,2) NOT NULL DEFAULT 0,
  impressions    BIGINT NOT NULL DEFAULT 0,
  link_clicks    BIGINT NOT NULL DEFAULT 0,
  results        BIGINT NOT NULL DEFAULT 0,
  reach          BIGINT,
  campaign_name  TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (account_id, kind, text_hash, ad_id, date)
)`).catch(() => {});
pool.query(`CREATE INDEX IF NOT EXISTS idx_meta_copy_breakdown_range ON meta_copy_breakdown_daily (account_id, date)`).catch(() => {});
pool.query(`CREATE INDEX IF NOT EXISTS idx_meta_copy_breakdown_ad ON meta_copy_breakdown_daily (account_id, ad_id)`).catch(() => {});
pool.query(`ALTER TABLE agency_meta_sync_state ADD COLUMN IF NOT EXISTS copy_newest_synced TEXT`).catch(() => {});
pool.query(`ALTER TABLE agency_meta_sync_state ADD COLUMN IF NOT EXISTS copy_earliest_synced TEXT`).catch(() => {});
pool.query(`ALTER TABLE agency_meta_sync_state ADD COLUMN IF NOT EXISTS copy_backfill_complete BOOLEAN NOT NULL DEFAULT false`).catch(() => {});
pool.query(`CREATE INDEX IF NOT EXISTS idx_meta_asset_breakdown_daily_asset ON meta_asset_breakdown_daily (account_id, asset_key, date)`).catch(() => {});

// Booking calendar per client (migration 034): which GHL/MindBody calendar
// a location's bookings come from, mirrored from the marketing team's
// "Alloy booking calendars" sheet (lib/bookingCalendars.ts). Informational
// — bookings are still counted from GHL contact tags — shown as a pill next
// to Bookings on the marketer scorecard so the specialist knows the source.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS booking_calendar_name TEXT NOT NULL DEFAULT ''`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS booking_platform TEXT NOT NULL DEFAULT ''`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS booking_calendar_link TEXT NOT NULL DEFAULT ''`).catch(() => {});
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS booking_calendar_synced_at TIMESTAMPTZ`).catch(() => {});
// Calendars that count as bookings (migration 051, lib/bookingCalendarDetect.ts):
// GHL calendar IDs + where the pick came from (sheet / detected / manual /
// skipped). Alloy rows are backfilled from the tracker link once.
pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS booking_calendar_ids TEXT[] NOT NULL DEFAULT '{}'`)
  .then(() => pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS booking_calendar_source TEXT NOT NULL DEFAULT ''`))
  .then(() => pool.query(
    `UPDATE clients
        SET booking_calendar_ids = ARRAY[substring(booking_calendar_link from '/booking/([A-Za-z0-9]+)')],
            booking_calendar_source = 'sheet'
      WHERE booking_calendar_source = ''
        AND cardinality(booking_calendar_ids) = 0
        AND booking_calendar_link ~ '/booking/[A-Za-z0-9]+'`))
  // Slug links (".../widget/bookings/<slug>") resolve through the GHL cache.
  .then(() => pool.query(`UPDATE clients c
        SET booking_calendar_ids = ARRAY[g.calendar_id], booking_calendar_source = 'sheet'
       FROM ghl_calendars g
      WHERE c.booking_calendar_source = '' AND cardinality(c.booking_calendar_ids) = 0
        AND g.location_id = c.ghl_location_id AND g.missing_in_ghl_at IS NULL
        AND g.widget_slug <> '' AND g.widget_slug = substring(c.booking_calendar_link from '/bookings/([^/?#]+)')`))
  .catch(() => {});

// Marketing log (migration 052, lib/metaActivity.ts + lib/marketingLog.ts):
// every change people make in Meta (ad account activity log), per marketer.
// Staff-only; a change reaches a client only through an admin-approved row in
// meta_activity_client_view, and only when clients.show_marketing_changes is on.
(async () => {
  for (const sql of [
    `CREATE TABLE IF NOT EXISTS meta_activity_events (
      account_id TEXT NOT NULL, event_key TEXT NOT NULL, event_time TIMESTAMPTZ NOT NULL,
      event_type TEXT NOT NULL DEFAULT '', translated_event_type TEXT NOT NULL DEFAULT '',
      actor_id TEXT NOT NULL DEFAULT '', actor_name TEXT NOT NULL DEFAULT '', application_name TEXT NOT NULL DEFAULT '',
      object_type TEXT NOT NULL DEFAULT '', object_id TEXT NOT NULL DEFAULT '', object_name TEXT NOT NULL DEFAULT '',
      campaign_id TEXT, extra_data JSONB, first_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (account_id, event_key))`,
    // Meta's activity log calls ad sets "campaigns": adset_id is that id; the real
    // campaign (id + name) is resolved from meta_entities or a Meta lookup.
    `ALTER TABLE meta_activity_events ADD COLUMN IF NOT EXISTS adset_id TEXT`,
    `ALTER TABLE meta_activity_events ADD COLUMN IF NOT EXISTS campaign_name TEXT`,
    `CREATE INDEX IF NOT EXISTS idx_meta_activity_time ON meta_activity_events (event_time DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_meta_activity_account_time ON meta_activity_events (account_id, event_time DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_meta_activity_actor_time ON meta_activity_events (actor_id, event_time DESC)`,
    `CREATE TABLE IF NOT EXISTS meta_activity_state (
      account_id TEXT PRIMARY KEY, synced_until TIMESTAMPTZ, backfilled_from TIMESTAMPTZ,
      last_run_at TIMESTAMPTZ, last_error TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS marketer_meta_actors (
      actor_id TEXT PRIMARY KEY, actor_name TEXT NOT NULL DEFAULT '',
      user_id UUID REFERENCES users(id) ON DELETE SET NULL,
      kind TEXT NOT NULL DEFAULT 'person', set_by UUID, set_at TIMESTAMPTZ)`,
    // One row per (change, client) an admin decided on: approved (client_text shown
    // to the client) or kept internal. No row = not reviewed = never shown.
    `CREATE TABLE IF NOT EXISTS meta_activity_client_view (
      account_id TEXT NOT NULL, event_key TEXT NOT NULL, client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      decision TEXT NOT NULL, client_text TEXT NOT NULL DEFAULT '',
      decided_by UUID, decided_email TEXT NOT NULL DEFAULT '', decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (account_id, event_key, client_id))`,
    `CREATE INDEX IF NOT EXISTS idx_meta_activity_client_view_client ON meta_activity_client_view (client_id, decision)`,
    `ALTER TABLE clients ADD COLUMN IF NOT EXISTS show_marketing_changes BOOLEAN NOT NULL DEFAULT false`,
    // Migration 053 (lib/metaCreativeDiff.ts): "Ad updated" before → after. One
    // normalized snapshot per creative id (creatives never change once made) and
    // small thumbnails for their images / videos (Meta's URLs expire).
    `CREATE TABLE IF NOT EXISTS meta_creative_snapshots (
      creative_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, ok BOOLEAN NOT NULL,
      data JSONB NOT NULL, fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS meta_activity_asset_thumbs (
      account_id TEXT NOT NULL, asset_key TEXT NOT NULL, bytes BYTEA NOT NULL,
      content_type TEXT NOT NULL DEFAULT 'image/jpeg', fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (account_id, asset_key))`,
    // Migration 054 (lib/marketingQa.ts): QA — a marketer checks another's changes,
    // one client × author × ET day at a time; issues raised on single changes.
    // Possible-mistake tags hidden by staff ("not a mistake" / dealt with), per change and tag (migration 060).
    `CREATE TABLE IF NOT EXISTS meta_activity_flag_hidden (
      account_id TEXT NOT NULL, event_key TEXT NOT NULL, code TEXT NOT NULL,
      hidden_by UUID, hidden_email TEXT NOT NULL DEFAULT '', hidden_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (account_id, event_key, code))`,
    // Migration 064 (lib/qaReminder.ts): daily "QA checks not done yet" email.
    `CREATE TABLE IF NOT EXISTS qa_reminder_settings (
      id INT PRIMARY KEY CHECK (id = 1), enabled BOOLEAN NOT NULL DEFAULT false,
      send_time TEXT NOT NULL DEFAULT '16:00', weekdays_only BOOLEAN NOT NULL DEFAULT true,
      cc_emails TEXT[] NOT NULL DEFAULT '{}', last_run_et_date TEXT, last_run_at TIMESTAMPTZ,
      last_result TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    // Migration 065: who checks, and whose changes need no check (NULL = defaults in lib/marketingQa.ts).
    // Migration 066 (lib/marketingTargets.ts): notes, QA checks and issues per client or campaign and ET day.
    `CREATE TABLE IF NOT EXISTS marketing_log_notes (
      scope TEXT NOT NULL, day DATE NOT NULL, note TEXT NOT NULL,
      author_id UUID, author_email TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (scope, day))`,
    `CREATE TABLE IF NOT EXISTS marketing_qa_checks (
      client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE, author_key TEXT NOT NULL, qa_day DATE NOT NULL, campaign_id TEXT NOT NULL DEFAULT '',
      checked_by UUID, checked_email TEXT NOT NULL DEFAULT '', checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      checked_through TIMESTAMPTZ NOT NULL, comment TEXT NOT NULL DEFAULT '', PRIMARY KEY (client_id, author_key, qa_day, campaign_id))`,
    `CREATE TABLE IF NOT EXISTS marketing_qa_issues (
      client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE, author_key TEXT NOT NULL, qa_day DATE NOT NULL, campaign_id TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL, raised_by UUID, raised_email TEXT NOT NULL DEFAULT '', raised_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      fixed_by UUID, fixed_email TEXT, fixed_at TIMESTAMPTZ, fix_note TEXT NOT NULL DEFAULT '', PRIMARY KEY (client_id, author_key, qa_day, campaign_id))`,
    `ALTER TABLE qa_reminder_settings ADD COLUMN IF NOT EXISTS checker_ids UUID[], ADD COLUMN IF NOT EXISTS exempt_ids UUID[]`,
    // Migration 067: client_id may hold the scope id of a club with no client (LogRow.scopeId), so no reference to clients. 068: issue_cc.
    `ALTER TABLE marketing_qa_checks DROP CONSTRAINT IF EXISTS marketing_qa_checks_client_id_fkey`,
    `ALTER TABLE marketing_qa_issues DROP CONSTRAINT IF EXISTS marketing_qa_issues_client_id_fkey`,
    `ALTER TABLE qa_reminder_settings ADD COLUMN IF NOT EXISTS include_omega BOOLEAN NOT NULL DEFAULT true, ADD COLUMN IF NOT EXISTS include_unmatched BOOLEAN NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS issue_cc BOOLEAN NOT NULL DEFAULT false`,
  ]) await pool.query(sql).catch(() => {});
})();

// Migration 054: coach board "Reactivations & Reviews" section (lib/coach/scope.ts
// loadReactivationClubs). Filled by the marketing-sheet sync; client_id NULL =
// a reactivation/reviews client with no dashboard.
pool.query(`CREATE TABLE IF NOT EXISTS reactivation_clubs (
  name                 TEXT PRIMARY KEY,
  client_id            UUID REFERENCES clients(id) ON DELETE SET NULL,
  coach_name           TEXT NOT NULL DEFAULT '',
  build_status         TEXT NOT NULL DEFAULT '',
  offer                TEXT NOT NULL DEFAULT '',
  offer_details        TEXT NOT NULL DEFAULT '',
  reactivation_status  TEXT NOT NULL DEFAULT '',
  reviews_status       TEXT NOT NULL DEFAULT '',
  task                 TEXT NOT NULL DEFAULT '',
  launch_date          DATE,
  sort_order           INTEGER NOT NULL DEFAULT 0,
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`).then(() => pool.query(`ALTER TABLE reactivation_clubs ADD COLUMN IF NOT EXISTS owner_email TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS owner_phone TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS gym_email TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS gym_phone TEXT NOT NULL DEFAULT ''`)).catch(() => {});

// Migration 061: agency monday.com API token (Admin → Settings), read-only use by the Fulfillment sheet page,
// and the old per-page switches (no longer read: access is one list per login, lib/permissions.ts).
pool.query(`CREATE TABLE IF NOT EXISTS agency_monday_token (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  token_enc    TEXT,
  account_name TEXT NOT NULL DEFAULT '',
  user_name    TEXT NOT NULL DEFAULT '',
  updated_by   TEXT NOT NULL DEFAULT '',
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`).catch(() => {});
pool.query(`CREATE TABLE IF NOT EXISTS staff_features (
  key        TEXT PRIMARY KEY,
  enabled    BOOLEAN NOT NULL DEFAULT false,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`).catch(() => {});

// Phase 3 — alert dismissals (marketer UI).
pool.query(`CREATE TABLE IF NOT EXISTS marketer_alert_dismissals (
  alert_key     TEXT PRIMARY KEY,
  dismissed_by  UUID,
  dismissed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  snooze_until  TIMESTAMPTZ
)`).catch(() => {});

// Shared reports (migration 035): a standalone HTML report (e.g. the Omega
// Flash Sale review) served at /report/<token> to anyone holding the link.
// The token belongs to the report alone — unlike users.auto_login_token it
// never signs anyone in, so sharing it exposes that one page and nothing else.
pool.query(`CREATE TABLE IF NOT EXISTS shared_reports (
  id          SERIAL PRIMARY KEY,
  client_id   UUID REFERENCES clients(id) ON DELETE CASCADE,
  slug        TEXT NOT NULL,
  title       TEXT NOT NULL,
  html        TEXT NOT NULL,
  token       TEXT NOT NULL UNIQUE,
  revoked_at  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (client_id, slug)
)`).catch(() => {});

// GMN Marketing Report snapshots (migration 036): one row per client per month.
// payload is built offline by the monthly report scripts (same numbers as the
// client's slide deck — bookings come from a GHL calendar audit that is far too
// slow for page load) and published with portal/_publish_monthly_report.ts.
// Rows with published_at NULL are drafts and never shown.
pool.query(`CREATE TABLE IF NOT EXISTS client_monthly_reports (
  id            SERIAL PRIMARY KEY,
  client_id     UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  month         DATE NOT NULL,
  payload       JSONB NOT NULL,
  published_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (client_id, month)
)`).catch(() => {});

// GoHighLevel cache (migration 042, lib/ghlCache.ts): nightly copy of each
// connected location's contacts, tag history, calendars, appointments and form
// submissions, kept after access is lost. Run in order so every index lands
// after its table.
(async () => {
  for (const sql of [
    `CREATE TABLE IF NOT EXISTS ghl_contacts (
      location_id TEXT NOT NULL, contact_id TEXT NOT NULL, client_id UUID,
      first_name TEXT NOT NULL DEFAULT '', last_name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT '', contact_type TEXT NOT NULL DEFAULT '', tags TEXT[] NOT NULL DEFAULT '{}',
      date_added TIMESTAMPTZ, date_updated TIMESTAMPTZ, last_activity TIMESTAMPTZ, assigned_to TEXT NOT NULL DEFAULT '',
      attribution JSONB, last_attribution JSONB, custom_fields JSONB,
      first_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), missing_in_ghl_at TIMESTAMPTZ,
      PRIMARY KEY (location_id, contact_id))`,
    `CREATE INDEX IF NOT EXISTS idx_ghl_contacts_added ON ghl_contacts (location_id, date_added)`,
    `CREATE INDEX IF NOT EXISTS idx_ghl_contacts_client ON ghl_contacts (client_id)`,
    `CREATE TABLE IF NOT EXISTS ghl_contact_tags (
      location_id TEXT NOT NULL, contact_id TEXT NOT NULL, tag_key TEXT NOT NULL, tag TEXT NOT NULL,
      first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), removed_at TIMESTAMPTZ,
      PRIMARY KEY (location_id, contact_id, tag_key))`,
    `CREATE INDEX IF NOT EXISTS idx_ghl_contact_tags_tag ON ghl_contact_tags (location_id, tag_key)`,
    `CREATE TABLE IF NOT EXISTS ghl_calendars (
      location_id TEXT NOT NULL, calendar_id TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', widget_slug TEXT NOT NULL DEFAULT '',
      calendar_type TEXT NOT NULL DEFAULT '', is_active BOOLEAN,
      first_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), missing_in_ghl_at TIMESTAMPTZ,
      PRIMARY KEY (location_id, calendar_id))`,
    `CREATE TABLE IF NOT EXISTS ghl_appointments (
      location_id TEXT NOT NULL, event_id TEXT NOT NULL, calendar_id TEXT NOT NULL DEFAULT '', contact_id TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '', start_time TIMESTAMPTZ, end_time TIMESTAMPTZ,
      date_added TIMESTAMPTZ, date_updated TIMESTAMPTZ, assigned_user_id TEXT NOT NULL DEFAULT '', deleted BOOLEAN NOT NULL DEFAULT false,
      first_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), missing_in_ghl_at TIMESTAMPTZ,
      PRIMARY KEY (location_id, event_id))`,
    `CREATE INDEX IF NOT EXISTS idx_ghl_appointments_start ON ghl_appointments (location_id, start_time)`,
    `CREATE INDEX IF NOT EXISTS idx_ghl_appointments_contact ON ghl_appointments (location_id, contact_id)`,
    `CREATE TABLE IF NOT EXISTS ghl_form_submissions (
      location_id TEXT NOT NULL, submission_id TEXT NOT NULL, contact_id TEXT NOT NULL DEFAULT '', form_id TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ, event_data JSONB,
      first_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (location_id, submission_id))`,
    `CREATE INDEX IF NOT EXISTS idx_ghl_form_submissions_created ON ghl_form_submissions (location_id, created_at)`,
    `CREATE TABLE IF NOT EXISTS ghl_cache_state (
      location_id TEXT PRIMARY KEY, client_id UUID, client_name TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'idle',
      started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, contacts_synced_at TIMESTAMPTZ, contacts_count INT, calendars_synced_at TIMESTAMPTZ,
      appointments_backfilled_at TIMESTAMPTZ, appointments_synced_at TIMESTAMPTZ, forms_backfilled_at TIMESTAMPTZ, forms_synced_at TIMESTAMPTZ,
      last_success_at TIMESTAMPTZ, errors JSONB NOT NULL DEFAULT '{}')`,
  ]) await pool.query(sql).catch(() => {});
})();

// Outgoing email: SMTP settings, set/reset-password links, send log (migration 055,
// lib/mailer.ts, lib/passwordEmail.ts). In order so each index lands after its table.
(async () => {
  for (const sql of [
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS contact_email TEXT`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS cc_emails TEXT[] NOT NULL DEFAULT '{}'`, // migration 057
    `CREATE TABLE IF NOT EXISTS email_settings (
  id INT PRIMARY KEY CHECK (id = 1),
  enabled BOOLEAN NOT NULL DEFAULT false,
  host TEXT NOT NULL DEFAULT '', port INT NOT NULL DEFAULT 465,
  username TEXT NOT NULL DEFAULT '', password_enc TEXT NOT NULL DEFAULT '',
  from_name TEXT NOT NULL DEFAULT '', from_email TEXT NOT NULL DEFAULT '', reply_to TEXT NOT NULL DEFAULT '',
  blocked_domains TEXT NOT NULL DEFAULT 'gmn.com',
  updated_by TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS password_reset_tokens (
  token_hash TEXT PRIMARY KEY, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, pw_fp TEXT NOT NULL, by_staff BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ)`,
    `CREATE INDEX IF NOT EXISTS password_reset_tokens_user_idx ON password_reset_tokens (user_id, created_at DESC)`,
    `CREATE TABLE IF NOT EXISTS email_log (
  id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT NOW(), kind TEXT NOT NULL,
  to_email TEXT NOT NULL, login_email TEXT NOT NULL DEFAULT '', actor_email TEXT NOT NULL DEFAULT '',
  ok BOOLEAN NOT NULL, error TEXT NOT NULL DEFAULT '')`,
    `CREATE INDEX IF NOT EXISTS email_log_at_idx ON email_log (at DESC)`,
  ]) await pool.query(sql).catch(() => {});
})();

// Migration 062: coach notes on the weekly scorecard, one per club per Friday → Thursday week.
pool.query(`CREATE TABLE IF NOT EXISTS scorecard_notes (
  client_id   UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  week_since  DATE NOT NULL,
  note        TEXT NOT NULL,
  updated_by  TEXT NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (client_id, week_since)
)`)
  // Migration 069: "Lines to include" (after the table exists).
  .then(() => pool.query(`ALTER TABLE scorecard_notes ADD COLUMN IF NOT EXISTS skipped_lines TEXT[] NOT NULL DEFAULT '{}'`))
  .then(() => pool.query(`ALTER TABLE scorecard_notes ADD COLUMN IF NOT EXISTS doing TEXT NOT NULL DEFAULT ''`))
  .catch(() => {});

// Migration 072: weekly scorecard week + send settings (coach default, club override).
pool.query(`CREATE TABLE IF NOT EXISTS scorecard_schedule (
  scope       TEXT NOT NULL CHECK (scope IN ('coach', 'client')),
  key         TEXT NOT NULL,
  week_start  SMALLINT CHECK (week_start BETWEEN 0 AND 6),
  send_day    SMALLINT CHECK (send_day BETWEEN 0 AND 6),
  send_time   TEXT CHECK (send_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  updated_by  TEXT NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (scope, key)
)`).catch(() => {});

// Migration 073: seasonality phase 1 — one row per club per month (scorecard rules), internal only.
pool.query(`CREATE TABLE IF NOT EXISTS club_monthly_stats (
  client_id       UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  month           DATE NOT NULL,
  until_day       DATE NOT NULL,
  spend           NUMERIC(12,2) NOT NULL DEFAULT 0,
  meta_spend      NUMERIC(12,2),
  google_spend    NUMERIC(12,2),
  leads           INTEGER,
  meta_leads      INTEGER,
  google_leads    INTEGER,
  bookings_total  INTEGER,
  bookings_paid   INTEGER,
  sales           INTEGER,
  leads_source    TEXT NOT NULL DEFAULT '',
  complete        BOOLEAN NOT NULL DEFAULT false,
  warnings        TEXT[] NOT NULL DEFAULT '{}',
  computed_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (client_id, month)
)`).then(() => pool.query(`CREATE INDEX IF NOT EXISTS idx_club_monthly_stats_month ON club_monthly_stats (month)`))
  .then(() => pool.query(`CREATE TABLE IF NOT EXISTS club_monthly_run (
  id           SMALLINT PRIMARY KEY CHECK (id = 1),
  scope        TEXT NOT NULL DEFAULT '',
  started_at   TIMESTAMPTZ,
  finished_at  TIMESTAMPTZ,
  clubs        INTEGER NOT NULL DEFAULT 0,
  failed       INTEGER NOT NULL DEFAULT 0,
  started_by   TEXT NOT NULL DEFAULT ''
)`)).then(() => pool.query(`ALTER TABLE club_monthly_stats ADD COLUMN IF NOT EXISTS meta_results INTEGER`)).catch(() => {});

// Migration 065: coach board feature switches (superadmin-only, Admin → Settings).
pool.query(`CREATE TABLE IF NOT EXISTS coach_feature_flags (
  key         TEXT PRIMARY KEY,
  audience    TEXT NOT NULL,
  updated_by  TEXT NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`).catch(() => {});

// Tech logs (migration 070, lib/techLogs): history of what changed in each club's
// GHL sub-account. In order, so each index lands after its table.
(async () => {
  for (const sql of [
    `CREATE TABLE IF NOT EXISTS ghl_config_items (
  location_id TEXT NOT NULL, kind TEXT NOT NULL, item_id TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', data JSONB NOT NULL DEFAULT '{}',
  source_updated_at TIMESTAMPTZ, first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  misses INT NOT NULL DEFAULT 0, missing_at TIMESTAMPTZ,
  PRIMARY KEY (location_id, kind, item_id))`,
    `CREATE TABLE IF NOT EXISTS ghl_config_events (
  id BIGSERIAL PRIMARY KEY, location_id TEXT NOT NULL, client_id UUID, club TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL, item_id TEXT NOT NULL DEFAULT '',
  item_name TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, changes JSONB NOT NULL DEFAULT '[]', at TIMESTAMPTZ NOT NULL, exact BOOLEAN NOT NULL DEFAULT false,
  after_check TIMESTAMPTZ, by_id TEXT NOT NULL DEFAULT '', by_name TEXT NOT NULL DEFAULT '', saves INT, source TEXT NOT NULL DEFAULT 'check', note TEXT NOT NULL DEFAULT '',
  import_key TEXT, detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE INDEX IF NOT EXISTS idx_ghl_config_events_at ON ghl_config_events (at DESC, id DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_ghl_config_events_item ON ghl_config_events (location_id, kind, item_id, at DESC)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_ghl_config_events_import ON ghl_config_events (import_key) WHERE import_key IS NOT NULL`,
    `CREATE TABLE IF NOT EXISTS ghl_config_state (
  location_id TEXT PRIMARY KEY, client_id UUID, club TEXT NOT NULL DEFAULT '', kinds JSONB NOT NULL DEFAULT '{}', errors JSONB NOT NULL DEFAULT '{}',
  checked_at TIMESTAMPTZ)`,
    `CREATE TABLE IF NOT EXISTS ghl_config_alerts (
  id BIGSERIAL PRIMARY KEY, location_id TEXT NOT NULL, client_id UUID, club TEXT NOT NULL DEFAULT '', check_key TEXT NOT NULL, item_key TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'high', title TEXT NOT NULL, message TEXT NOT NULL, since_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'open', status_at TIMESTAMPTZ, owner_id UUID, note TEXT NOT NULL DEFAULT '', by_email TEXT NOT NULL DEFAULT '',
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), closed_at TIMESTAMPTZ)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_ghl_config_alerts_open ON ghl_config_alerts (location_id, item_key) WHERE closed_at IS NULL`,
    `CREATE TABLE IF NOT EXISTS ghl_config_alert_log (id BIGSERIAL PRIMARY KEY, alert_id BIGINT NOT NULL REFERENCES ghl_config_alerts(id) ON DELETE CASCADE, at TIMESTAMPTZ NOT NULL DEFAULT NOW(), by_email TEXT NOT NULL DEFAULT '', what TEXT NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS idx_ghl_config_alert_log ON ghl_config_alert_log (alert_id, at)`,
    `CREATE TABLE IF NOT EXISTS ghl_config_left (email TEXT PRIMARY KEY, by_email TEXT NOT NULL DEFAULT '', at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS ghl_config_qa (id INT PRIMARY KEY CHECK (id = 1), owner_id UUID, remind BOOLEAN NOT NULL DEFAULT false, remind_days INT NOT NULL DEFAULT 3, weekly BOOLEAN NOT NULL DEFAULT false, cc_emails TEXT[] NOT NULL DEFAULT '{}', last_remind_et TEXT, last_week_et TEXT, last_result TEXT NOT NULL DEFAULT '')`,
    `CREATE TABLE IF NOT EXISTS ghl_config_people (id TEXT PRIMARY KEY, name TEXT NOT NULL, seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS ghl_config_run (id INT PRIMARY KEY CHECK (id = 1), started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, running BOOLEAN NOT NULL DEFAULT false)`,
  ]) await pool.query(sql).catch(() => {});
})();

// Messaging logs (migration 071, lib/messageLogs): each club's texts, calls and
// emails with its leads. In order, so each index lands after its table.
(async () => {
  for (const sql of [
    `CREATE TABLE IF NOT EXISTS ghl_messages (
  message_id TEXT PRIMARY KEY, location_id TEXT NOT NULL, contact_id TEXT NOT NULL, conversation_id TEXT NOT NULL DEFAULT '', at TIMESTAMPTZ NOT NULL,
  channel TEXT NOT NULL, kind TEXT NOT NULL, user_id TEXT NOT NULL DEFAULT '', app TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '',
  seconds INT, peer TEXT NOT NULL DEFAULT '', preview TEXT NOT NULL DEFAULT '', closing BOOLEAN NOT NULL DEFAULT false)`,
    `CREATE INDEX IF NOT EXISTS idx_ghl_messages_at ON ghl_messages (at)`,
    `CREATE INDEX IF NOT EXISTS idx_ghl_messages_contact ON ghl_messages (location_id, contact_id, at)`,
    `CREATE TABLE IF NOT EXISTS ghl_message_state (
  location_id TEXT PRIMARY KEY, client_id UUID, club TEXT NOT NULL DEFAULT '', since TIMESTAMPTZ, synced_through TIMESTAMPTZ, checked_at TIMESTAMPTZ, error TEXT NOT NULL DEFAULT '')`,
    `CREATE TABLE IF NOT EXISTS ghl_message_done (
  location_id TEXT NOT NULL, contact_id TEXT NOT NULL, until_at TIMESTAMPTZ NOT NULL, by_email TEXT NOT NULL DEFAULT '', at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (location_id, contact_id))`,
    `CREATE TABLE IF NOT EXISTS ghl_message_contacts (
  location_id TEXT NOT NULL, contact_id TEXT NOT NULL, first_name TEXT NOT NULL DEFAULT '', last_name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', tags TEXT[] NOT NULL DEFAULT '{}',
  date_added TIMESTAMPTZ, attribution JSONB, last_attribution JSONB, checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (location_id, contact_id))`,
    `CREATE TABLE IF NOT EXISTS ghl_message_run (id INT PRIMARY KEY CHECK (id = 1), started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, running BOOLEAN NOT NULL DEFAULT false)`,
  ]) await pool.query(sql).catch(() => {});
})();

// Migration 075: per-person sign-in for the Claude connector (lib/mcp/oauth.ts).
(async () => {
  for (const sql of [
    `CREATE TABLE IF NOT EXISTS mcp_oauth_grants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  app TEXT NOT NULL, session_version INT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), revoked_at TIMESTAMPTZ)`,
    `CREATE TABLE IF NOT EXISTS mcp_oauth_tokens (
  token_hash TEXT PRIMARY KEY, grant_id UUID NOT NULL REFERENCES mcp_oauth_grants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('code', 'access', 'refresh')), redirect_uri TEXT, code_challenge TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ)`,
    `CREATE INDEX IF NOT EXISTS mcp_oauth_tokens_grant_idx ON mcp_oauth_tokens (grant_id)`,
  ]) await pool.query(sql).catch(err => console.error('[db] mcp oauth tables', err instanceof Error ? err.message : err));
})();

// Migration 076: who sees the Revenue page (lib/revenue/access.ts), and the
// check-offs on its call lists (lib/revenue/calls.ts).
pool.query(`CREATE TABLE IF NOT EXISTS revenue_access (
  user_id    UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  access     TEXT NOT NULL CHECK (access IN ('company', 'own')),
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`).catch(err => console.error('[db] revenue_access', err instanceof Error ? err.message : err));
pool.query(`CREATE TABLE IF NOT EXISTS revenue_calls (
  id         TEXT PRIMARY KEY,
  client     TEXT NOT NULL,
  reached_at TIMESTAMPTZ,
  talked_at  TIMESTAMPTZ,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`).catch(err => console.error('[db] revenue_calls', err instanceof Error ? err.message : err));

// Migration 077: lead counts per club and period for the GMN Fulfillment dashboard
// (lib/gmnFulfillment/savedLeads.ts), so the page doesn't wait for GHL.
pool.query(`CREATE TABLE IF NOT EXISTS fulfillment_leads (
  client_id  UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  since      DATE NOT NULL,
  until      DATE NOT NULL,
  settings   TEXT NOT NULL,
  counts     JSONB NOT NULL,
  counted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (client_id, since, until)
)`).catch(err => console.error('[db] fulfillment_leads', err instanceof Error ? err.message : err));
// Migration 078: admin Notifications (lib/notices).
pool.query(`CREATE TABLE IF NOT EXISTS client_notices (
  key TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', client_id UUID, href TEXT NOT NULL DEFAULT '', action TEXT NOT NULL DEFAULT '',
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), closed_at TIMESTAMPTZ, hidden_at TIMESTAMPTZ, hidden_by TEXT NOT NULL DEFAULT ''
)`).catch(err => console.error('[db] client_notices', err instanceof Error ? err.message : err));
pool.query(`CREATE TABLE IF NOT EXISTS client_notice_run (id INT PRIMARY KEY CHECK (id = 1), started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, running BOOLEAN NOT NULL DEFAULT false, problems TEXT[] NOT NULL DEFAULT '{}')`)
  .catch(err => console.error('[db] client_notice_run', err instanceof Error ? err.message : err));

export async function query<T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
): Promise<T[]> {
  const { rows } = await pool.query(sql, params);
  return rows as T[];
}
