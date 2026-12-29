// Tries a GHL token before it's saved: right location, right club, and every
// permission the dashboard reads with. Only reads GHL, saves nothing.
import { query } from '@/lib/db';
import { verifyGhlLocationAccess } from '@/lib/ghl';
import { namesLookRelated } from '@/lib/dashboardBuildRules';

const GHL = 'https://services.leadconnectorhq.com';
type Read = { status: number; json: Record<string, unknown> | null };
export interface GhlConnectionCheck {
  locationId: string; ghlName: string; ghlPlace: string;
  /** null = GHL didn't give a name to compare. */
  nameMatches: boolean | null;
  missing: string[]; unsure: string[]; others: { id: string; name: string; active: boolean }[];
}

export async function checkGhlConnection(client: { id: string; name: string }, token: string, loc: string): Promise<GhlConnectionCheck | { error: string }> {
  const access = await verifyGhlLocationAccess(token, loc);
  if (!access.ok) return { error: access.message };

  const read = async (path: string, version = '2021-07-28'): Promise<Read> => {
    try {
      const r = await fetch(`${GHL}${path}`, { headers: { Authorization: `Bearer ${token}`, Version: version, Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(20_000) });
      return { status: r.status, json: await r.json().catch(() => null) };
    } catch { return { status: 0, json: null }; }
  };
  const q = `locationId=${encodeURIComponent(loc)}`;
  const [place, calendars, forms, submissions, others] = await Promise.all([
    read(`/locations/${encodeURIComponent(loc)}`), read(`/calendars/?${q}`, '2021-04-15'), read(`/forms/?${q}&limit=1`), read(`/forms/submissions?${q}&limit=1`),
    query<{ id: string; name: string; active: boolean }>(`SELECT id, name, active FROM clients WHERE ghl_location_id = $1 AND id::text <> $2 AND NOT is_rollup ORDER BY active DESC, name`, [loc, client.id]),
  ]);
  const cal = (calendars.json?.calendars as { id: string }[] | undefined)?.[0]?.id;
  const now = Date.now();
  // Appointments can only be asked for by calendar, so a location with no calendars can't be tried.
  const events = cal ? await read(`/calendars/events?${q}&calendarId=${encodeURIComponent(cal)}&startTime=${now}&endTime=${now + 86_400_000}`, '2021-04-15') : null;

  const missing: string[] = [], unsure: string[] = [];
  const judge = (label: string, r: Read | null) => { if (!r || r.status === 0 || r.status === 429 || r.status >= 500) unsure.push(label); else if (r.status === 401 || r.status === 403) missing.push(label); else if (r.status >= 400) unsure.push(label); };
  judge('View Locations', place); judge('View Calendars', calendars);
  if (!missing.includes('View Calendars')) judge('View Calendar Events', events);
  judge('View Forms', forms.status >= 400 ? forms : submissions);
  const where = (place.json?.location || null) as { name?: string; city?: string; state?: string } | null;
  const ghlName = where?.name || '';
  return {
    locationId: loc, ghlName, ghlPlace: [where?.city, where?.state].filter(Boolean).join(', '),
    nameMatches: ghlName ? namesLookRelated(client.name, `${ghlName} ${where?.city || ''}`) : null, missing, unsure, others,
  };
}
