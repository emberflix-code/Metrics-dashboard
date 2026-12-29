// Imports a GHL Audit Logs export (Settings → Audit Logs → Export): the one
// place GHL says WHO changed something; its API doesn't offer these logs.
// Columns seen in a real export (Dec 2026): Document ID, Document Name, Module,
// Action, Modified By (Id), Modified By (Name), Modified Via, Date & Time, Details.
import { createHash } from 'crypto';
import { query } from '@/lib/db';
import { parseCsv } from '@/lib/sheets';
import type { Change, Kind } from './shared';
import { namePeople, savePeople } from './sync';

export interface ImportResult { imported: number; alreadyHad: number; skippedContacts: number; unreadable: number; named: number }
export class ImportError extends Error {}

// Contact, message and deal activity is most of an export and isn't a setting.
const NOT_SETTINGS = /contact|conversation|message|opportunit|appointment|task|note|invoice|payment|transaction|order/i;
const kindOf = (m: string): Kind | 'other' =>
  /workflow|automation/i.test(m) ? 'workflow' : /calendar/i.test(m) ? 'calendar' : /user|team|staff/i.test(m) ? 'user' : /funnel|website|page/i.test(m) ? 'funnel'
    : /pipeline/i.test(m) ? 'pipeline' : /custom.?field/i.test(m) ? 'custom_field' : /custom.?value/i.test(m) ? 'custom_value' : /survey/i.test(m) ? 'survey'
    : /form/i.test(m) ? 'form' : /tag/i.test(m) ? 'tag' : /integration|social|facebook/i.test(m) ? 'connection' : /location|setting|business/i.test(m) ? 'location' : 'other';
const words = (v: string) => { const t = v.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };
const HIDE = /key|token|secret|passw|credential/i;
const text = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)).slice(0, 300);

function details(raw: string): Change[] {
  if (!raw.trim()) return [];
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return [{ field: 'Details', after: raw.slice(0, 300) }]; }
  if (!j || typeof j !== 'object') return [{ field: 'Details', after: text(j) }];
  return Object.entries(j as Record<string, unknown>).slice(0, 30).map(([k, v]) =>
    HIDE.test(k) || HIDE.test(text(v)) ? { field: words(k), after: 'changed' } : Array.isArray(v) ? { field: words(k), added: v.slice(0, 40).map(text) } : { field: words(k), after: text(v) });
}

export async function importAuditCsv(csv: string, locationId: string): Promise<ImportResult> {
  const [club] = await query<{ client_id: string | null; club: string }>(`SELECT client_id, club FROM ghl_config_state WHERE location_id = $1`, [locationId]);
  if (!club) throw new ImportError('Pick the club this export came from.');
  const rows = parseCsv(csv.replace(/^\uFEFF/, ''));
  const head = (rows.shift() ?? []).map(h => h.trim().toLowerCase());
  const col = (...names: string[]) => head.findIndex(h => names.includes(h));
  const c = { id: col('document id'), name: col('document name'), module: col('module'), action: col('action'), byId: col('modified by (id)'), by: col('modified by (name)'), via: col('modified via'), at: col('date & time', 'date and time'), details: col('details') };
  if (c.module < 0 || c.action < 0 || c.at < 0) throw new ImportError('This isn’t a GHL Audit Logs export: it needs the Module, Action and Date & Time columns.');
  const users = new Map((await query<{ id: string; name: string }>(`SELECT id, name FROM ghl_config_people`)).map(u => [u.id, u.name]));

  const r: ImportResult = { imported: 0, alreadyHad: 0, skippedContacts: 0, unreadable: 0, named: 0 };
  const out = new Map<string, Record<string, unknown>>(), people = new Map<string, string>();
  for (const row of rows) {
    const g = (i: number) => (i < 0 ? '' : (row[i] ?? '').trim());
    if (!row.some(x => x.trim())) continue;
    if (g(c.byId) && g(c.by)) people.set(g(c.byId), g(c.by));
    const at = Date.parse(g(c.at));
    if (!g(c.module) || !Number.isFinite(at)) { r.unreadable++; continue; }
    if (NOT_SETTINGS.test(g(c.module)) && !/custom.?(field|value)|calendar/i.test(g(c.module))) { r.skippedContacts++; continue; }
    const key = createHash('sha256').update([locationId, ...row.map(x => x.trim())].join('\u0001')).digest('hex');
    if (out.has(key)) { r.alreadyHad++; continue; }
    const kind = kindOf(g(c.module));
    const who = g(c.by) || users.get(g(c.byId)) || '';
    out.set(key, { key, kind, item_id: g(c.id), item_name: (g(c.name) || words(g(c.module))).slice(0, 300), at: new Date(at).toISOString(), by_id: g(c.byId), by_name: who.slice(0, 200),
      note: [words(g(c.action)), kind === 'other' && words(g(c.module)), g(c.via) && `via ${g(c.via)}`].filter(Boolean).join(' · ').slice(0, 300), changes: details(g(c.details)) });
  }
  const all = Array.from(out.values());
  for (let i = 0; i < all.length; i += 1000) {
    const batch = all.slice(i, i + 1000);
    const added = await query(
      `INSERT INTO ghl_config_events (location_id, client_id, club, kind, item_id, item_name, action, changes, at, exact, by_id, by_name, source, note, import_key)
       SELECT $1, $2::uuid, $3, x.kind, x.item_id, x.item_name, 'imported', x.changes, x.at, true, x.by_id, x.by_name, 'csv', x.note, x.key
         FROM jsonb_to_recordset($4::jsonb) AS x(key text, kind text, item_id text, item_name text, at timestamptz, by_id text, by_name text, note text, changes jsonb)
       ON CONFLICT (import_key) WHERE import_key IS NOT NULL DO NOTHING RETURNING id`, [locationId, club.client_id, club.club, JSON.stringify(batch)]);
    r.imported += added.length; r.alreadyHad += batch.length - added.length;
  }
  await savePeople(people);
  await namePeople();
  // Name the person on changes we had already found ourselves (same item, within 5 minutes).
  r.named = (await query(
    `UPDATE ghl_config_events e SET by_name = m.by_name
       FROM (SELECT DISTINCT ON (d.id) d.id, i.by_name FROM ghl_config_events d JOIN ghl_config_events i
               ON i.location_id = d.location_id AND i.item_id = d.item_id AND i.source = 'csv' AND i.by_name <> '' AND ABS(EXTRACT(EPOCH FROM i.at - d.at)) <= 300
              WHERE d.location_id = $1 AND d.source = 'check' AND d.exact AND d.by_name = '' AND d.item_id <> ''
              ORDER BY d.id, ABS(EXTRACT(EPOCH FROM i.at - d.at))) m
      WHERE e.id = m.id RETURNING e.id`, [locationId])).length;
  return r;
}
