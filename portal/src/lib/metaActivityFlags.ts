// Marketing log: "possible mistake" tags. Plain rules over what Meta records for
// each change (no guessing): a budget off by 10x, a change undone minutes later,
// a rename that drops a campaign off its client's dashboard, targeting outside
// the club's state, ad copy with a state code or a placeholder, a lost link, a
// campaign end date already past, account access changes. Each tag says why.
import { parseExtra } from './metaActivityFormat';
import type { CreativeSnapshot } from './metaCreativeDiff';

export type FlagLevel = 'high' | 'check';
export interface ChangeFlag {
  code: string; level: FlagLevel; text: string;
  /** Set when a later change on the same ad set / campaign put it right ("fixed Dec 28 by …"). */
  fixed?: string;
  /** Hidden by staff as not a mistake / dealt with (meta_activity_flag_hidden): who, for the collapsed line. */
  hidden?: string;
  /** Set when it was changed again later but the new value still looks off. */
  later?: string;
}

export interface FlagEvent {
  account_id: string; event_key: string; event_time: string; event_type: string;
  actor_id: string; actor_name: string; object_id: string; object_name: string;
  campaign_id: string | null; campaign_name: string | null; extra_data: unknown;
}

export interface FlagContext {
  /** Clients a campaign NAME matches on an account (campaign filters only, not saved mappings). */
  clientsForName(accountId: string, campaignName: string): { id: string; name: string }[];
  /** Stored creative snapshots by id (only those already fetched). */
  snapshots: Map<string, CreativeSnapshot>;
  /** Old / new creative ids of an update_ad_creative event. */
  creativeIds(extra: unknown): { oldId: string | null; newId: string | null };
  ruleActor: string;
}

const STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky',
  LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri',
  MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island',
  SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington',
  WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', DC: 'District of Columbia',
  AB: 'Alberta', BC: 'British Columbia', MB: 'Manitoba', NB: 'New Brunswick', NL: 'Newfoundland', NS: 'Nova Scotia', ON: 'Ontario',
  PE: 'Prince Edward Island', QC: 'Quebec', SK: 'Saskatchewan',
};
const ALL_STATE_NAMES = Object.values(STATES);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
const mins = (a: string, b: string) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) / 60_000;

/** Budget cents and period from a budget event side. */
function budget(v: unknown, side: 'old_value' | 'new_value'): { cents: number; period: string } | null {
  if (!isObj(v)) return null;
  const cents = num(v[side] ?? v.new_value ?? v.old_value);
  return cents == null ? null : { cents, period: String(v.additional_value ?? '') };
}

/** Location lines / gender / radius from a targets_spec list. */
function targeting(v: unknown): { locations: string[]; gender: string; radiusMi: number | null } {
  const out = { locations: [] as string[], gender: '', radiusMi: null as number | null };
  if (!Array.isArray(v)) return out;
  for (const item of v) {
    if (!isObj(item)) continue;
    const label = String(item.content ?? '').toLowerCase();
    const kids = Array.isArray(item.children) ? item.children.map(String) : [];
    if (label.startsWith('location')) out.locations.push(...kids);
    else if (label.startsWith('gender')) out.gender = kids.join(', ');
  }
  for (const l of out.locations) {
    const m = /\(\+?\s*(\d+(?:\.\d+)?)\s*(mi|km)\)/i.exec(l);
    if (m) { const mi = m[2].toLowerCase() === 'km' ? Number(m[1]) / 1.609 : Number(m[1]); out.radiusMi = Math.max(out.radiusMi ?? 0, mi); }
  }
  return out;
}

/** ", WI" / ", BC" at the end of a campaign name (the club's state or province). */
function stateOfCampaign(name: string | null): string | null {
  const m = /,\s*([A-Z]{2})\b(?!.*,\s*[A-Z]{2}\b)/.exec(name || '');
  return m && STATES[m[1]] ? m[1] : null;
}

const PLACEHOLDER = /\{\{|\}\}|\[(club|city|name|location|offer|price|date)[^\]]*\]|\bX{3,}\b|\bTBD\b|lorem ipsum|\bINSERT\b|<[a-z_ ]+>/i;
const STATE_SUFFIX = new RegExp(`,\\s*(${Object.keys(STATES).join('|')})\\b(?![a-z])`);
const COPY_SUFFIX = /(\s-\s|\s)copy(\s\d+)?\s*$/i;
const NON_LEAD_GOALS = /^(link clicks|impressions|reach|landing page views|post engagement|thruplay|video views|page likes)$/i;

const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };

const etDay = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' });
const median = (xs: number[]) => { const a = xs.slice().sort((p, q) => p - q); return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2; };

/**
 * Tags per event_key. `events` = every loaded event (minor ones too). `later` =
 * changes after the loaded range on the same objects, used only to tell
 * whether a tagged change was put right afterwards.
 */
export function flagChanges(events: FlagEvent[], ctx: FlagContext, later: FlagEvent[] = []): Map<string, ChangeFlag[]> {
  const flags = new Map<string, ChangeFlag[]>();
  const add = (e: FlagEvent, f: ChangeFlag) => { const a = flags.get(e.event_key) ?? []; if (!a.some(x => x.code === f.code)) a.push(f); flags.set(e.event_key, a); };

  // ── Undone soon after: B restores exactly what A replaced, on the same object.
  const byObject = new Map<string, FlagEvent[]>();
  for (const e of events) {
    if (!e.object_id || e.actor_name === ctx.ruleActor) continue;
    // Not on/off: people pause and turn things back on all the time (1,054 of 1,060 "undone" pairs in a 30-day test).
    if (!/(budget|_name|target_spec|targets_spec|duration|bid_strategy|optimization_goal)$/.test(e.event_type) || /scheduling/.test(e.event_type)) continue;
    const k = `${e.account_id}:${e.object_id}:${e.event_type}`;
    byObject.set(k, [...(byObject.get(k) ?? []), e]);
  }
  const sideKey = (e: FlagEvent, side: 'old_value' | 'new_value') => {
    const x = parseExtra(e.extra_data);
    if (/budget$/.test(e.event_type)) return String(budget(x[side], side)?.cents ?? '');
    return JSON.stringify(x[side] ?? null);
  };
  for (const list of Array.from(byObject.values())) {
    const asc = list.slice().sort((a, b) => a.event_time.localeCompare(b.event_time));
    for (let i = 0; i < asc.length - 1; i++) {
      const a = asc[i], b = asc[i + 1];
      const gap = mins(a.event_time, b.event_time);
      if (gap > 60) continue;
      const aOld = sideKey(a, 'old_value'), aNew = sideKey(a, 'new_value');
      if (aOld && aOld !== 'null' && aOld !== aNew && sideKey(b, 'old_value') === aNew && sideKey(b, 'new_value') === aOld) {
        const who = b.actor_id === a.actor_id ? 'by the same person' : `by ${b.actor_name}`;
        add(a, { code: 'undone', level: 'check', text: `Undone ${Math.max(1, Math.round(gap))} min later ${who} — was this a mistake?` });
        add(b, { code: 'reverts', level: 'check', text: `Puts back a change made ${Math.max(1, Math.round(gap))} min earlier` });
      }
    }
  }

  for (const e of events) {
    const x = parseExtra(e.extra_data);
    const t = e.event_type;

    // ── Budgets: 10x / 100x jumps look like a typo; ≥5x is worth a look.
    if (/budget$/.test(t) && !/scheduling/.test(t)) {
      const o = budget(x.old_value, 'old_value'), n = budget(x.new_value, 'new_value');
      if (o && n && o.cents > 0 && n.cents > 0) {
        const r = n.cents / o.cents;
        const tenfold = [10, 100, 0.1, 0.01].some(k => Math.abs(r - k) / k < 0.001);
        if (tenfold) add(e, { code: 'budget_zero', level: 'high', text: `${money(o.cents)} → ${money(n.cents)} is exactly ${r >= 1 ? `${Math.round(r)}×` : `1/${Math.round(1 / r)}`} — extra or missing zero?` });
        else if (r >= 5 || r <= 0.2) add(e, { code: 'budget_jump', level: 'check', text: `Budget ${r >= 1 ? `up ${r.toFixed(1)}×` : `cut to ${(r * 100).toFixed(0)}%`} in one step (${money(o.cents)} → ${money(n.cents)})` });
      }
      if (n && /day/i.test(n.period) && n.cents >= 50_000) add(e, { code: 'budget_high', level: 'check', text: `Daily budget ${money(n.cents)} is unusually high for a single location` });
    }

    // ── Renames.
    if (/_name$/.test(t)) {
      const oldName = String(x.old_value ?? ''), newName = String(x.new_value ?? '');
      if (COPY_SUFFIX.test(newName)) add(e, { code: 'name_copy', level: 'check', text: `New name still ends in “Copy”` });
      if (/\s{2,}|^\s|\s$/.test(newName) && !/\s{2,}|^\s|\s$/.test(oldName)) add(e, { code: 'name_spaces', level: 'check', text: 'New name has a double or stray space' });
      if (t === 'update_campaign_name' && oldName && newName) {
        const before = ctx.clientsForName(e.account_id, oldName), after = ctx.clientsForName(e.account_id, newName);
        const lost = before.filter(c => !after.some(a => a.id === c.id));
        if (lost.length) add(e, { code: 'rename_dashboard', level: 'high', text: `Rename takes this campaign off ${lost.map(c => c.name).join(', ')}’s dashboard (no longer matches the campaign filter)` });
      }
    }
    if (/^create_/.test(t) && COPY_SUFFIX.test(e.object_name)) add(e, { code: 'name_copy', level: 'check', text: 'Created with a name ending in “Copy” (duplicated and not renamed?)' });

    // ── Targeting.
    if (/targets?_spec$/.test(t)) {
      const o = targeting(x.old_value), n = targeting(x.new_value);
      const st = stateOfCampaign(e.campaign_name);
      if (st && n.locations.length) {
        const want = STATES[st];
        const named = n.locations.filter(l => ALL_STATE_NAMES.some(s => l.includes(s)));
        if (named.length && !n.locations.some(l => l.includes(want))) {
          add(e, { code: 'geo_state', level: 'high', text: `Targets ${named[0].replace(/^[^:]+:\s*/, '').slice(0, 60)} — campaign is for ${want}` });
        }
      }
      const adset = e.object_name.toLowerCase();
      if (n.gender) {
        if (/\bwomen\b/.test(adset) && /^male$/i.test(n.gender.trim())) add(e, { code: 'gender', level: 'high', text: 'Ad set is named “Women” but now targets Men' });
        if (/\bmen\b/.test(adset.replace(/\bwomen\b/g, '')) && !/\bwomen\b/.test(adset) && /^female$/i.test(n.gender.trim())) add(e, { code: 'gender', level: 'high', text: 'Ad set is named “Men” but now targets Women' });
      }
      if (n.radiusMi != null && o.radiusMi != null && o.radiusMi > 0 && n.radiusMi >= 25 && n.radiusMi >= o.radiusMi * 4) {
        add(e, { code: 'radius', level: 'check', text: `Radius ${Math.round(o.radiusMi)} → ${Math.round(n.radiusMi)} mi` });
      }
    }

    // ── End date already over when it was set, or before the start.
    if (/duration$/.test(t) && isObj(x.new_value)) {
      const stop = Date.parse(String(x.new_value.time_stop ?? '')), start = Date.parse(String(x.new_value.time_start ?? ''));
      if (Number.isFinite(stop) && Number.isFinite(start) && stop < start) add(e, { code: 'end_before_start', level: 'high', text: 'End date is before the start date' });
      else if (Number.isFinite(stop) && stop < new Date(e.event_time).getTime() - 24 * 3600_000) add(e, { code: 'end_past', level: 'high', text: `End date (${String(x.new_value.time_stop)}) had already passed — it stops right away` });
    }

    // ── Goal switched away from leads.
    if (/optimization_goal$/.test(t) && x.old_value != null && NON_LEAD_GOALS.test(String(x.new_value ?? ''))) {
      add(e, { code: 'goal', level: 'check', text: `Now optimizing for ${String(x.new_value)}, not leads` });
    }

    // ── Who can touch the account.
    if (/user_to_role|user_from_role/.test(t)) {
      add(e, { code: 'access', level: 'check', text: `Account access ${/add/.test(t) ? 'granted' : 'removed'}: ${String(x.user_name ?? 'unknown user')}${x.new_value ? ` (${String(x.new_value)})` : ''}` });
    }

    // ── Ad copy / link / media of the new creative (when its snapshot is stored).
    if (t === 'update_ad_creative') {
      const { oldId, newId } = ctx.creativeIds(e.extra_data);
      const before = oldId ? ctx.snapshots.get(oldId) : undefined, after = newId ? ctx.snapshots.get(newId) : undefined;
      if (after?.ok) {
        const copy = [...after.bodies, ...after.titles, ...after.descriptions];
        const ph = copy.find(s => PLACEHOLDER.test(s));
        if (ph) add(e, { code: 'placeholder', level: 'high', text: `Copy has placeholder text: “${(PLACEHOLDER.exec(ph)?.[0] ?? '').slice(0, 30)}”` });
        const newCopy = copy.filter(s => !before?.ok || ![...before.bodies, ...before.titles, ...before.descriptions].includes(s));
        const sc = newCopy.map(s => STATE_SUFFIX.exec(s)?.[0]).find(Boolean);
        if (sc) add(e, { code: 'state_code', level: 'check', text: `Copy includes “${sc.trim()}” (house rule: no state code in ad copy)` });
        if (!after.images.length && !after.videos.length) add(e, { code: 'no_media', level: 'high', text: 'New version has no image or video' });
        if (before?.ok) {
          if (before.links.length && !after.links.length) add(e, { code: 'link_lost', level: 'high', text: 'New version has no website link' });
          const bh = new Set(before.links.map(hostOf).filter(Boolean)), ah = after.links.map(hostOf).filter(Boolean);
          const moved = ah.filter(h => !bh.has(h));
          if (bh.size && moved.length) add(e, { code: 'link_domain', level: 'check', text: `Website link moved to ${moved[0]} (was ${Array.from(bh)[0]})` });
        }
      }
    }
  }
  // ── Odd one out in a bulk edit: same person, same minute, same campaign (its ad
  // sets), one value far from what the others got (46 mi while the rest got 6 mi).
  // Never across campaigns: different clubs legitimately get different budgets.
  const bulk = new Map<string, FlagEvent[]>();
  for (const e of events) {
    const radius = /targets?_spec$/.test(e.event_type), money_ = /budget$/.test(e.event_type) && !/scheduling/.test(e.event_type);
    if (!radius && !money_) continue;
    if (!e.campaign_id) continue;
    const k = `${e.account_id}|${e.campaign_id}|${e.actor_id}|${radius ? 'radius' : 'budget'}|${Math.floor(new Date(e.event_time).getTime() / 120_000)}`;
    bulk.set(k, [...(bulk.get(k) ?? []), e]);
  }
  for (const [k, group] of Array.from(bulk.entries())) {
    if (group.length < 3) continue;
    const isRadius = k.includes('|radius|');
    const val = (e: FlagEvent) => {
      const x = parseExtra(e.extra_data);
      return isRadius ? targeting(x.new_value).radiusMi : budget(x.new_value, 'new_value')?.cents ?? null;
    };
    for (const e of group) {
      const v = val(e);
      const others = group.filter(o => o !== e).map(val).filter((n): n is number => n != null && n > 0);
      if (v == null || v <= 0 || others.length < 2) continue;
      const m = median(others);
      // The others must agree with each other, so a deliberate spread isn't flagged.
      if (others.some(o => o > m * 1.5 || o < m / 1.5)) continue;
      if (v >= m * 4 || v <= m / 4) {
        const show = (n: number) => (isRadius ? `${Math.round(n)} mi` : money(n));
        add(e, { code: 'outlier', level: 'high', text: `${show(v)} while the other ${others.length} ${isRadius ? 'ad sets' : 'budgets'} in the same edit got ${show(m)} — typo?` });
      }
    }
  }

  // ── Put right later? Look at the next change of the same kind on the same object.
  const timeline = new Map<string, FlagEvent[]>();
  for (const e of events.concat(later)) {
    const k = `${e.account_id}:${e.object_id}:${e.event_type}`;
    const arr = timeline.get(k) ?? [];
    if (!arr.some(x => x.event_key === e.event_key)) arr.push(e);
    timeline.set(k, arr);
  }
  const byKey = new Map(events.map(e => [e.event_key, e]));
  for (const [key, list] of Array.from(flags.entries())) {
    const e = byKey.get(key);
    if (!e || !e.object_id) continue;
    const next = (timeline.get(`${e.account_id}:${e.object_id}:${e.event_type}`) ?? [])
      .filter(x => x.event_time > e.event_time).sort((a, b) => a.event_time.localeCompare(b.event_time))[0];
    if (!next) continue;
    const when = `${etDay(next.event_time)} by ${next.actor_name || 'someone'}`;
    const nx = parseExtra(next.extra_data), ex = parseExtra(e.extra_data);
    for (const f of list) {
      if (f.code === 'reverts' || f.code === 'undone' || f.code === 'access' || f.code === 'name_copy' && /^create_/.test(e.event_type)) continue;
      if (/targets?_spec$/.test(e.event_type) && (f.code === 'radius' || f.code === 'outlier')) {
        const now = targeting(nx.new_value).radiusMi, was = targeting(ex.old_value).radiusMi;
        if (now == null) continue;
        const ok = now < 25 || (was != null && now < was * 4);
        if (ok) f.fixed = `fixed ${when} (now ${Math.round(now)} mi)`; else f.later = `changed again ${when} (now ${Math.round(now)} mi)`;
      } else if (/budget$/.test(e.event_type)) {
        const now = budget(nx.new_value, 'new_value')?.cents, was = budget(ex.old_value, 'old_value')?.cents;
        if (now == null) continue;
        // "Fixed" only when it went back close to where it was before.
        const ok = was != null && was > 0 && now / was <= 1.5 && now / was >= 1 / 1.5;
        if (ok) f.fixed = `fixed ${when} (now ${money(now)})`; else f.later = `changed again ${when} (now ${money(now)})`;
      } else {
        f.later = `changed again ${when}`;
      }
    }
  }
  return flags;
}
