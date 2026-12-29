// Build dashboard (Admin): turns a monday.com club into a client here, and lists
// what monday says differently about clients that already exist. Reads monday
// only; the phone/email columns are contacts, never the login columns.
import { query } from '@/lib/db';
import { fetchGroupItems, type MondayItem } from '@/lib/monday';
import { mondayRules } from '@/lib/clientCheck';
import { MONDAY_COL, MONDAY_GROUP } from '@/lib/fulfillmentSheet/board';
import { matchClub, similarClubs } from '@/lib/fulfillmentSheet/rules';
import { matchesCampaignFilter } from '@/lib/meta';
import { DETAIL_KEYS, sameDetail, suggestFilter, suggestLogin, type DetailKey, type Details } from '@/lib/dashboardBuildRules';

const C = {
  build: MONDAY_COL.build, spend: MONDAY_COL.spend, launch: MONDAY_COL.launch, coach: MONDAY_COL.coach, budget: MONDAY_COL.budget,
  offer: MONDAY_COL.offer, offerText: MONDAY_COL.offerText, contact: 'client', address: 'gym_address', ownerEmail: 'email22', ownerPhone: 'phone6',
  gymEmail: 'email1', gymPhone: 'phone4', retainer: 'numbers_mkkykh6b', invoice: 'numbers_mkkycv6a', invoiceDate: 'date_1_mkky8zbp', account: 'color', afNumber: 'text_mkzbdnzr',
};
/** monday group → clients.marketing_type, as the marketing sheet names them. */
const TYPE: Record<string, string> = {
  [MONDAY_GROUP.pt]: 'PT Retainers', [MONDAY_GROUP.membership]: 'WEBSITE/MEMBERSHIP LEADS', [MONDAY_GROUP.ghlPps]: 'GHL PPS', [MONDAY_GROUP.google]: 'Google Ads',
};

export interface BuildClub {
  itemId: string; name: string; status: string; group: string; launch: string; upcoming: boolean; google: boolean;
  details: Details; login: string; accounts: string[]; filter: string;
  /** missingAccount: monday's ad account, when the switched-off dashboard doesn't have it. */
  inactive: { id: string; name: string; missingAccount: string } | null; similar: { id: string; name: string }[];
}
export interface DetailChange { key: DetailKey; here: string; monday: string }
export interface ClientChanges { id: string; name: string; active: boolean; changes: DetailChange[] }
export interface AccountOption { id: string; name: string; clients: number }
export interface BuildData { readAt: string; toBuild: BuildClub[]; updates: ClientChanges[]; accounts: AccountOption[]; googleAccounts: string[] }

const clean = (s: string | undefined) => { const t = (s || '').trim(); return /^(n\/?a|tbd|none|-)$/i.test(t) ? '' : t; };

/** monday writes an email cell as “address - label”, and the label is usually the address again. */
const emails = (s: string | undefined) => {
  const found = clean(s).match(/[^\s,;<>]+@[^\s,;<>]+\.[^\s,;<>]+/g) || [];
  return found.filter((e, i) => found.findIndex(x => x.toLowerCase() === e.toLowerCase()) === i).join(', ');
};

function detailsOf(i: MondayItem): Details {
  const offer = clean(i.v[C.offer]);
  return {
    marketing_type: TYPE[i.groupId] || i.groupTitle, offer, offer_details: /^unique offer/i.test(offer) ? clean(i.v[C.offerText]) : '',
    launch_date: clean(i.v[C.launch]).slice(0, 10), coach_name: clean(i.v[C.coach]), monthly_ad_budget: clean(i.v[C.budget]).replace(/,/g, ''),
    client_contact_name: clean(i.v[C.contact]), location_address: clean(i.v[C.address]),
    owner_email: emails(i.v[C.ownerEmail]), owner_phone: clean(i.v[C.ownerPhone]), gym_email: emails(i.v[C.gymEmail]), gym_phone: clean(i.v[C.gymPhone]),
    sheet_retainer: clean(i.v[C.retainer]).replace(/,/g, ''), next_invoice_amount: clean(i.v[C.invoice]).replace(/,/g, ''), next_invoice_date: clean(i.v[C.invoiceDate]).slice(0, 10),
  };
}

interface ClientRow extends Details { id: string; name: string; active: boolean; ad_account_ids: string[]; google_ads_customer_ids: string[] }
const loadClients = () => query<ClientRow>(
  `SELECT id, name, active, COALESCE(ad_account_ids, '{}') AS ad_account_ids, COALESCE(google_ads_customer_ids, '{}') AS google_ads_customer_ids,
          marketing_type, offer, offer_details, COALESCE(to_char(launch_date, 'YYYY-MM-DD'), '') AS launch_date, coach_name,
          COALESCE(monthly_ad_budget::text, '') AS monthly_ad_budget, client_contact_name, location_address, owner_email, owner_phone, gym_email, gym_phone,
          COALESCE(sheet_retainer::text, '') AS sheet_retainer, COALESCE(next_invoice_amount::text, '') AS next_invoice_amount,
          COALESCE(to_char(next_invoice_date, 'YYYY-MM-DD'), '') AS next_invoice_date
     FROM clients WHERE NOT is_rollup ORDER BY name`);

export async function loadBuildData(token: string): Promise<BuildData> {
  const [items, clients, bms] = await Promise.all([
    fetchGroupItems(token, Object.values(MONDAY_GROUP), Object.values(C)), loadClients(),
    query<{ accounts_json: { id?: string; name?: string }[] | null }>(`SELECT accounts_json FROM agency_bm_connections`),
  ]);
  const { isGoogle, isOn, isUpcoming, isOmega } = mondayRules(items);
  const active = clients.filter(c => c.active), inactive = clients.filter(c => !c.active);
  // A club can be in a client group and in Google Ads: the client-group row holds its details.
  const rows = items.filter(i => isOn(i) || isUpcoming(i)).sort((a, b) => Number(isGoogle(a)) - Number(isGoogle(b)));

  // Ad accounts: the ones clients use, plus the ones monday names (“Canada AF (613451679363524)”). Meta's own name wins.
  const names = new Map<string, string>(), used = new Map<string, number>();
  for (const i of items) { const m = (i.v[C.account] || '').match(/^(.*?)\s*\((\d{8,})\)/); if (m) names.set(m[2], m[1]); }
  for (const b of bms) for (const a of b.accounts_json || []) if (a.id && a.name && (names.has(a.id) || clients.some(c => c.active && c.ad_account_ids.includes(a.id!)))) names.set(a.id, a.name);
  for (const c of active) for (const a of c.ad_account_ids) used.set(a, (used.get(a) || 0) + 1);
  const accounts = Array.from(new Set([...Array.from(used.keys()), ...Array.from(names.keys())]))
    .map(id => ({ id, name: names.get(id) || '', clients: used.get(id) || 0 })).sort((a, b) => b.clients - a.clients);
  // Alloy runs in two Business Managers, so a new Alloy club gets the same accounts the others have.
  const isAlloy = (n: string) => /^\s*alloy\b/i.test(n);
  const sets = new Map<string, number>();
  for (const c of active) if (isAlloy(c.name) && c.ad_account_ids.length) { const k = [...c.ad_account_ids].sort().join(','); sets.set(k, (sets.get(k) || 0) + 1); }
  const alloyAccounts = Array.from(sets.entries()).sort((a, b) => b[1] - a[1])[0]?.[0].split(',') || [];

  const toBuild: BuildClub[] = [], updates: ClientChanges[] = [], done = new Set<string>();
  for (const i of rows) {
    const here = matchClub(i.name, active);
    if (here) {
      if (done.has(here.id)) continue;
      done.add(here.id);
      const m = detailsOf(i);
      // Listed in more than one group (Membership and Google Ads), each row with its own budget,
      // retainer and type: it's only a change when no row has the value we have.
      const all = rows.filter(r => matchClub(r.name, [here])).map(detailsOf);
      const changes = DETAIL_KEYS.filter(k => m[k] && !all.some(a => sameDetail(k, here[k] || '', a[k]))).map(k => ({ key: k, here: here[k] || '', monday: m[k] }));
      if (changes.length) updates.push({ id: here.id, name: here.name, active: true, changes });
      continue;
    }
    if (isOmega(i)) continue;
    const twin = matchClub(i.name, toBuild);
    if (twin) { twin.google = twin.google || isGoogle(i); continue; }
    const off = matchClub(i.name, inactive);
    const own = (i.v[C.account] || '').match(/\((\d{8,})\)/)?.[1];
    toBuild.push({
      itemId: i.id, name: i.name, status: i.v[C.build] || '', group: i.groupTitle, launch: clean(i.v[C.launch]).slice(0, 10), upcoming: !isOn(i), google: isGoogle(i),
      details: detailsOf(i), login: suggestLogin(i.name), accounts: isGoogle(i) ? [] : isAlloy(i.name) ? alloyAccounts : own ? [own] : [],
      filter: isGoogle(i) ? '' : suggestFilter(i.name, clean(i.v[C.afNumber])),
      inactive: off && { id: off.id, name: off.name, missingAccount: own && !off.ad_account_ids.includes(own) ? `${names.get(own) || 'Ad account'} (${own})` : '' }, similar: similarClubs(i.name, active).map(c => ({ id: c.id, name: c.name })),
    });
  }
  // A club coming back: its dashboard exists, switched off. Its details may be old.
  for (const b of toBuild) {
    const old = b.inactive && inactive.find(c => c.id === b.inactive!.id);
    if (old) updates.push({ id: old.id, name: old.name, active: false, changes: DETAIL_KEYS.filter(k => b.details[k] && !sameDetail(k, old[k] || '', b.details[k])).map(k => ({ key: k, here: old[k] || '', monday: b.details[k] })) });
  }
  return {
    readAt: new Date().toISOString(),
    toBuild: toBuild.sort((a, b) => Number(a.upcoming) - Number(b.upcoming) || (a.launch || '9').localeCompare(b.launch || '9') || a.name.localeCompare(b.name)),
    updates: updates.sort((a, b) => a.name.localeCompare(b.name)), accounts,
    googleAccounts: Array.from(new Set(clients.flatMap(c => c.google_ads_customer_ids))),
  };
}

export interface ClientSync { status: string; changes: DetailChange[]; /** Empty here and on monday. */ emptyBoth: DetailKey[] }
/** One client against its own monday row, whatever the row's status. null = monday has no row with this name. */
export async function loadClientSync(token: string, clientId: string): Promise<ClientSync | null> {
  const [items, clients] = await Promise.all([fetchGroupItems(token, Object.values(MONDAY_GROUP), Object.values(C)), loadClients()]);
  const here = clients.find(c => c.id === clientId);
  if (!here) return null;
  const { isGoogle, isOn, isUpcoming } = mondayRules(items);
  // Active rows first, then client groups before Google, as in the full list. Matched against every client, so two clubs with near names are never mixed up.
  const live = (i: MondayItem) => (isOn(i) || isUpcoming(i) ? 0 : 1);
  const rows = items.filter(i => matchClub(i.name, clients)?.id === clientId || (here.active && matchClub(i.name, clients.filter(c => c.active))?.id === clientId))
    .sort((a, b) => live(a) - live(b) || Number(isGoogle(a)) - Number(isGoogle(b)));
  if (!rows.length) return null;
  const m = detailsOf(rows[0]), all = rows.filter(r => live(r) === live(rows[0])).map(detailsOf);
  return {
    status: rows[0].v[C.build] || 'No build status',
    changes: DETAIL_KEYS.filter(k => m[k] && !all.some(a => sameDetail(k, here[k] || '', a[k]))).map(k => ({ key: k, here: here[k] || '', monday: m[k] })),
    emptyBoth: DETAIL_KEYS.filter(k => k !== 'offer_details' && !here[k] && all.every(a => !a[k])),
  };
}

/** Campaigns (from the last Meta sync) a filter would show, and other active clients already showing them. */
export async function previewCampaigns(accountIds: string[], filter: string): Promise<{ total: number; names: string[]; alsoOn: string[] }> {
  if (!accountIds.length || !filter.trim()) return { total: 0, names: [], alsoOn: [] };
  const [rows, others] = await Promise.all([
    query<{ account_id: string; name: string }>(`SELECT account_id, name FROM meta_entities WHERE level = 'campaign' AND account_id = ANY($1) ORDER BY updated_at DESC, entity_id DESC`, [accountIds]),
    query<{ name: string; campaign_filter: string; ad_account_ids: string[] }>(`SELECT name, campaign_filter, ad_account_ids FROM clients WHERE active AND NOT is_rollup AND campaign_filter <> '' AND ad_account_ids && $1`, [accountIds]),
  ]);
  const hits = rows.filter(r => matchesCampaignFilter(r.name, filter, r.account_id));
  const alsoOn = others.filter(o => hits.some(h => o.ad_account_ids.includes(h.account_id) && matchesCampaignFilter(h.name, o.campaign_filter, h.account_id))).map(o => o.name);
  const names = Array.from(new Set(hits.map(h => h.name)));
  return { total: names.length, names: names.slice(0, 6), alsoOn };
}
