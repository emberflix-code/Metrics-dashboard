// Approximate location for visitor IPs on the admin Activity page. Each IP
// is looked up once at ipinfo.io (only the IP is sent; set IPINFO_TOKEN for a
// higher limit), then cached in ip_geo and refreshed after 30 days. Failed
// lookups are cached for a day so a bad IP isn't retried on every refresh.
import { query } from './db';

export interface IpGeo { city: string; region: string; country: string; org: string; hostname: string }

const MAX_LOOKUPS_PER_CALL = 8;
const LOOKUP_TIMEOUT_MS = 4000;

function isPublicIp(ip: string): boolean {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && !/^[0-9a-f:]+$/i.test(ip)) return false;
  if (/^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip)) return false;
  if (/^(::1$|f[cd]|fe80)/i.test(ip)) return false;
  return true;
}

async function lookup(ip: string): Promise<IpGeo | null> {
  const token = process.env.IPINFO_TOKEN;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LOOKUP_TIMEOUT_MS);
  try {
    const r = await fetch(`https://ipinfo.io/${encodeURIComponent(ip)}/json`, {
      headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      signal: ctrl.signal,
      cache: 'no-store',
    });
    if (!r.ok) return null;
    const j = await r.json() as Record<string, unknown>;
    const s = (k: string) => (typeof j[k] === 'string' ? (j[k] as string).slice(0, 120) : '');
    return { city: s('city'), region: s('region'), country: s('country'), org: s('org').replace(/^AS\d+\s+/, ''), hostname: s('hostname') };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Location for each IP (cached; looks up at most a few new ones per call). */
export async function geoForIps(ips: (string | null)[]): Promise<Record<string, IpGeo>> {
  const wanted = Array.from(new Set(ips.filter((ip): ip is string => !!ip && isPublicIp(ip))));
  if (wanted.length === 0) return {};
  const rows = await query<{ ip: string; ok: boolean; city: string; region: string; country: string; org: string; hostname: string; fresh: boolean }>(
    `SELECT ip, ok, city, region, country, org, hostname,
            (looked_up_at > NOW() - CASE WHEN ok THEN INTERVAL '30 days' ELSE INTERVAL '1 day' END) AS fresh
     FROM ip_geo WHERE ip = ANY($1)`, [wanted]
  ).catch(() => []);
  const out: Record<string, IpGeo> = {};
  const fresh = new Set<string>();
  for (const r of rows) {
    if (r.ok) out[r.ip] = { city: r.city, region: r.region, country: r.country, org: r.org, hostname: r.hostname };
    if (r.fresh) fresh.add(r.ip);
  }
  const todo = wanted.filter(ip => !fresh.has(ip)).slice(0, MAX_LOOKUPS_PER_CALL);
  await Promise.all(todo.map(async ip => {
    const g = await lookup(ip);
    if (g) out[ip] = g;
    await query(
      `INSERT INTO ip_geo (ip, ok, city, region, country, org, hostname, looked_up_at) VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
       ON CONFLICT (ip) DO UPDATE SET ok=EXCLUDED.ok, city=EXCLUDED.city, region=EXCLUDED.region, country=EXCLUDED.country,
         org=EXCLUDED.org, hostname=EXCLUDED.hostname, looked_up_at=NOW()`,
      [ip, !!g, g?.city ?? '', g?.region ?? '', g?.country ?? '', g?.org ?? '', g?.hostname ?? '']
    ).catch(() => {});
  }));
  return out;
}

/** "Athens, Alabama, US" */
export function placeLabel(g: IpGeo | undefined): string | null {
  if (!g) return null;
  const parts = [g.city, g.region, g.country].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

/** Cloud / data-center networks: usually a link-preview bot or a server, not a person. */
export function isDataCenter(g: IpGeo | undefined): boolean {
  if (!g) return false;
  return /amazon|google llc|microsoft|digitalocean|linode|akamai|ovh|hetzner|cloudflare|oracle|vultr|choopa|leaseweb|slack/i.test(`${g.org} ${g.hostname}`);
}
