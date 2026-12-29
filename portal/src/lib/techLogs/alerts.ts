// Tech log alerts, worked out after every check:
//   connection — a Facebook/Instagram connection GHL reports as off, expired,
//                missing permissions, or gone;
//   leads      — Meta counted leads on the last 3 full days (ET) and none
//                reached GHL (Piper Laine: 81 days before anyone noticed, while
//                GHL could still show the connection as fine).
// An alert closes itself once the problem is gone.
import { query } from '@/lib/db';
import { parseLeadsTags } from '@/lib/ghl';

const LEAD_DAYS = 3;
const MIN_META_LEADS = 3;

interface Open { location_id: string; client_id: string; club: string; kind: 'connection' | 'leads'; item_key: string; message: string }
const ACTIVE = `active AND NOT is_rollup AND COALESCE(ghl_token_enc, '') <> '' AND btrim(COALESCE(ghl_location_id, '')) <> ''`;

async function connectionProblems(): Promise<Open[]> {
  const rows = await query<{ location_id: string; client_id: string; club: string; item_id: string; name: string; data: Record<string, string | string[]>; missing_at: Date | null; leads_ok: boolean }>(
    `SELECT i.location_id, s.client_id, s.club, i.item_id, i.name, i.data, i.missing_at,
            EXISTS (SELECT 1 FROM ghl_form_submissions f WHERE f.location_id = i.location_id AND f.created_at > NOW() - INTERVAL '3 days') AS leads_ok
       FROM ghl_config_items i JOIN ghl_config_state s USING (location_id)
      WHERE i.kind = 'connection' AND i.data->>'_platform' IN ('facebook', 'instagram')
        AND EXISTS (SELECT 1 FROM clients c WHERE btrim(c.ghl_location_id) = i.location_id AND ${ACTIVE})`);
  const good = (r: typeof rows[number]) => !r.missing_at && r.data.Active === 'Yes' && r.data.Expired !== 'Yes';
  const out: Open[] = [];
  for (const r of rows) {
    const scopes = Array.isArray(r.data['Missing permissions']) ? r.data['Missing permissions'] : [];
    let why = '';
    if (r.missing_at) {
      // Replaced by another working one on the same platform: not a problem.
      if (!rows.some(o => o.location_id === r.location_id && o.data._platform === r.data._platform && good(o))) why = 'was removed from GHL and nothing replaced it';
    } else if (r.data.Expired === 'Yes') {
      const at = Date.parse(String(r.data._expires || ''));
      why = `expired${at < Date.now() ? ` on ${new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })}` : ''}. Reconnect it in GHL`;
    }
    else if (r.data.Active !== 'Yes') why = 'is turned off in GHL';
    else if (scopes.length) why = `is missing permissions (${scopes.join(', ')}). Reconnect it in GHL`;
    if (why) out.push({ location_id: r.location_id, client_id: r.client_id, club: r.club, kind: 'connection', item_key: `connection:${r.item_id}`, message: `${r.name} ${why}.${r.leads_ok ? ' Form leads are still reaching GHL.' : ''}` });
  }
  return out;
}

export async function leadProblems(): Promise<{ found: Open[]; unsure: string[] }> {
  const clubs = await query<{ id: string; name: string; loc: string; tag: string; meta: number; fresh: boolean }>(
    `WITH d AS (SELECT (NOW() AT TIME ZONE 'America/New_York')::date AS today)
     SELECT c.id, c.name, btrim(c.ghl_location_id) AS loc, c.ghl_leads_tag AS tag,
            COALESCE((SELECT SUM(m.results) FROM meta_daily_insights m
               JOIN marketer_campaign_client a ON a.account_id = m.account_id AND a.campaign_id = m.entity_id AND a.is_primary AND a.client_id = c.id
              WHERE m.level = 'campaign' AND m.date BETWEEN d.today - $1::int AND d.today - 1), 0)::int AS meta,
            COALESCE(g.contacts_synced_at >= d.today::timestamp AT TIME ZONE 'America/New_York' AND g.forms_synced_at >= d.today::timestamp AT TIME ZONE 'America/New_York', false) AS fresh
       FROM clients c CROSS JOIN d LEFT JOIN ghl_cache_state g ON g.location_id = btrim(c.ghl_location_id)
      WHERE ${ACTIVE.replace(/\b(active|is_rollup|ghl_token_enc|ghl_location_id)\b/g, 'c.$1')}`, [LEAD_DAYS]);
  const found: Open[] = [], unsure: string[] = [];
  for (const c of clubs) {
    // Today's copy of the club's GHL contacts isn't in yet: leave its alert as it is.
    if (!c.fresh) { unsure.push(c.loc); continue; }
    if (c.meta < MIN_META_LEADS) continue;
    const tags = parseLeadsTags(c.tag || '');
    // Contacts created with the club's lead tag, plus any form a returning contact filled in.
    const [{ n, last }] = await query<{ n: number; last: Date | null }>(
      `WITH d AS (SELECT ((NOW() AT TIME ZONE 'America/New_York')::date - $2::int)::timestamp AT TIME ZONE 'America/New_York' AS since),
       x AS (SELECT date_added AS at FROM ghl_contacts WHERE location_id = $1 AND (cardinality($3::text[]) = 0 OR EXISTS (SELECT 1 FROM unnest(tags) t WHERE lower(btrim(t)) = ANY($3::text[])))
             UNION ALL SELECT created_at FROM ghl_form_submissions WHERE location_id = $1)
       SELECT COUNT(*) FILTER (WHERE at >= d.since)::int AS n, MAX(at) AS last FROM x CROSS JOIN d`, [c.loc, LEAD_DAYS, tags]);
    if (n > 0) continue;
    const when = last ? `The last one in GHL came ${last.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })}.` : 'GHL has none on record.';
    found.push({ location_id: c.loc, client_id: c.id, club: c.name, kind: 'leads', item_key: 'leads', message: `Meta counted ${c.meta} leads in the last ${LEAD_DAYS} full days, but no leads reached GHL. ${when}` });
  }
  return { found, unsure };
}

export async function refreshAlerts(): Promise<void> {
  const [conn, leads] = [await connectionProblems(), await leadProblems()];
  const open = [...conn, ...leads.found];
  await query(
    `INSERT INTO ghl_config_alerts (location_id, client_id, club, kind, item_key, message)
     SELECT location_id, client_id, club, kind, item_key, message FROM jsonb_to_recordset($1::jsonb) AS x(location_id text, client_id uuid, club text, kind text, item_key text, message text)
     ON CONFLICT (location_id, item_key) WHERE closed_at IS NULL DO UPDATE SET message = EXCLUDED.message, club = EXCLUDED.club, client_id = EXCLUDED.client_id, updated_at = NOW()`, [JSON.stringify(open)]);
  await query(
    `UPDATE ghl_config_alerts SET closed_at = NOW() WHERE closed_at IS NULL AND NOT (location_id || '|' || item_key = ANY($1::text[])) AND NOT (kind = 'leads' AND location_id = ANY($2::text[]))`,
    [open.map(o => `${o.location_id}|${o.item_key}`), leads.unsure]);
}
