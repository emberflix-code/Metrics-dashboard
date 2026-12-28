// Plain-English lines for Meta ad account activity events (marketing log).
// Pure module (no db): used by the log API, the review flow and tests.
//
// Meta's activity log uses legacy object names: CAMPAIGN_GROUP = campaign,
// CAMPAIGN = ad set, ADGROUP = ad. Money is in the account currency's minor
// unit (USD cents). extra_data shapes seen live 2026-12-23 are handled below;
// anything else falls back to Meta's own translated_event_type.

export type ChangeCategory = 'budget' | 'status' | 'targeting' | 'creative' | 'build' | 'bidding' | 'name' | 'access' | 'audience' | 'other';

export const CATEGORY_LABEL: Record<ChangeCategory, string> = {
  budget: 'Budget', status: 'Status', targeting: 'Targeting', creative: 'Creative', build: 'New build',
  bidding: 'Bidding / goal', name: 'Name', access: 'Account access', audience: 'Audience', other: 'Other',
};

export interface ActivityEventLike {
  event_type: string;
  translated_event_type: string;
  object_type: string;
  object_name: string;
  extra_data: unknown;
}

export interface FormattedChange {
  category: ChangeCategory;
  level: string;
  /** Staff-facing line, with old → new values. */
  text: string;
  /** Status flips Meta makes as a side effect (pending/review), creation sub-steps: hidden unless "show minor". */
  minor: boolean;
  /** Suggested wording for a client (no internal names); the admin edits it before approving. */
  clientText: string;
}

const LEVEL: Record<string, string> = { CAMPAIGN_GROUP: 'Campaign', CAMPAIGN: 'Ad set', ADGROUP: 'Ad', ACCOUNT: 'Account' };
const BID: Record<string, string> = {
  LOWEST_COST_BID_STRATEGY: 'Highest volume',
  LOWEST_COST_WITHOUT_CAP: 'Highest volume',
  COST_CAP: 'Cost per result goal',
  LOWEST_COST_WITH_BID_CAP: 'Bid cap',
  LOWEST_COST_WITH_MIN_ROAS: 'ROAS goal',
};
const SYSTEM_STATUSES = /^(pending process|pending review|in process|processing)$/i;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (v == null ? '' : String(v));
const clip = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** extra_data arrives as a JSON string from Meta; stored as JSONB. Accept both. */
export function parseExtra(v: unknown): Obj {
  if (isObj(v)) return v;
  if (typeof v === 'string') { try { const p = JSON.parse(v); return isObj(p) ? p : {}; } catch { return {}; } }
  return {};
}

function money(minor: unknown, currency: unknown): string {
  const n = Number(minor);
  if (!Number.isFinite(n)) return '';
  const cur = str(currency) || 'USD';
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, maximumFractionDigits: n % 100 === 0 ? 0 : 2 }).format(n / 100);
  } catch { return `${(n / 100).toFixed(2)} ${cur}`; }
}

/** { type: 'payment_amount', currency, new_value|old_value, additional_value: 'Per day' } -> "$68/day". */
function budgetOf(v: unknown, side: 'old_value' | 'new_value'): { text: string; period: string; cents: number | null } | null {
  if (!isObj(v)) return null;
  const amount = v[side] ?? v.new_value ?? v.old_value;
  if (amount == null) return null;
  const period = str(v.additional_value);
  const suffix = /day/i.test(period) ? '/day' : /lifetime/i.test(period) ? ' lifetime' : '';
  return { text: `${money(amount, v.currency)}${suffix}`, period, cents: Number(amount) };
}

/** Targeting summary arrays: [{content: 'Age:', children: ['30 - 65+']}]. */
function targetingMap(v: unknown): Map<string, string> {
  const m = new Map<string, string>();
  if (!Array.isArray(v)) return m;
  for (const s of v) {
    if (!isObj(s)) continue;
    const k = str(s.content).replace(/:$/, '').trim();
    const children = Array.isArray(s.children) ? s.children.map(str).join('; ') : '';
    if (k) m.set(k, children);
  }
  return m;
}

/**
 * "old → new" for two long strings, cut to the part that differs (with a little
 * context), so "…Toledo (+4 mi) Ohio" vs "…Toledo (+46 mi) Ohio" shows the radius.
 */
export function diffPair(o: string, n: string, room = 70): string {
  if (o.length <= room && n.length <= room) return `${o} → ${n}`;
  let pre = 0;
  while (pre < o.length && pre < n.length && o[pre] === n[pre]) pre++;
  let suf = 0;
  while (suf < o.length - pre && suf < n.length - pre && o[o.length - 1 - suf] === n[n.length - 1 - suf]) suf++;
  const ctx = 18;
  const start = Math.max(0, pre - ctx);
  const cut = (s: string) => {
    const end = Math.min(s.length, s.length - suf + ctx);
    const mid = s.slice(start, end);
    return `${start > 0 ? '…' : ''}${clip(mid, room)}${end < s.length ? '…' : ''}`;
  };
  return `${cut(o)} → ${cut(n)}`;
}

function targetingDiff(oldV: unknown, newV: unknown): { parts: string[]; keys: string[] } {
  const a = targetingMap(oldV), b = targetingMap(newV);
  const keys = Array.from(new Set(Array.from(a.keys()).concat(Array.from(b.keys()))));
  const parts: string[] = [];
  const changed: string[] = [];
  for (const k of keys) {
    const o = a.get(k) ?? '', n = b.get(k) ?? '';
    if (o === n) continue;
    changed.push(k);
    if (!o) parts.push(`${k} added: ${clip(n, 90)}`);
    else if (!n) parts.push(`${k} removed`);
    else parts.push(`${k}: ${diffPair(o, n)}`);
  }
  return { parts, keys: changed };
}

export function formatActivity(e: ActivityEventLike): FormattedChange {
  const x = parseExtra(e.extra_data);
  const level = LEVEL[e.object_type] ?? (e.object_type ? e.object_type.toLowerCase() : 'Account');
  const lvl = level.toLowerCase();
  const name = e.object_name ? `“${clip(e.object_name, 80)}”` : '';
  const t = e.event_type || '';
  const fallback = e.translated_event_type || t.replace(/_/g, ' ');
  const out = (category: ChangeCategory, text: string, clientText: string, minor = false): FormattedChange =>
    ({ category, level, text, clientText, minor });

  // Budgets
  if (/budget$/.test(t) && !/scheduling/.test(t)) {
    const o = budgetOf(x.old_value, 'old_value'), n = budgetOf(x.new_value, 'new_value');
    if (o && n) {
      const dir = n.cents != null && o.cents != null ? (n.cents > o.cents ? 'Raised' : n.cents < o.cents ? 'Lowered' : 'Set') : 'Changed';
      return out('budget', `${dir} ${lvl} budget ${o.text} → ${n.text}`, `${dir} the ${lvl} budget from ${o.text} to ${n.text}.`);
    }
    if (n) return out('budget', `Set ${lvl} budget to ${n.text}`, `Set the ${lvl} budget to ${n.text}.`);
    return out('budget', fallback, `Adjusted the ${lvl} budget.`);
  }
  if (/budget_scheduling/.test(t)) return out('budget', fallback, '', true);

  // Status
  if (/run_status/.test(t)) {
    const o = str(x.old_value), n = str(x.new_value);
    const afterReview = /after_review/.test(t) || x.type === 'run_status_to_set_after_review';
    const minor = afterReview || SYSTEM_STATUSES.test(o) || SYSTEM_STATUSES.test(n);
    const verb = /^active$/i.test(n) ? 'Turned on' : /^(inactive|paused)$/i.test(n) ? 'Paused' : /deleted/i.test(n) ? 'Deleted' : /archived/i.test(n) ? 'Archived' : 'Status changed';
    const text = `${verb} ${lvl}${o && n ? ` (${o} → ${n})` : ''}${afterReview ? ' — applies after ad review' : ''}`;
    const aLvl = /^[aeiou]/.test(lvl) ? `an ${lvl}` : `a ${lvl}`;
    const clientText = verb === 'Turned on' ? `Turned on ${aLvl}.` : verb === 'Paused' ? `Paused ${aLvl}.` : '';
    return out('status', text, clientText, minor);
  }

  // Targeting
  if (/target(s)?_spec$|targeting/.test(t)) {
    const d = targetingDiff(x.old_value, x.new_value);
    const text = d.parts.length ? `Targeting: ${d.parts.join(' · ')}` : fallback;
    const what = d.keys.filter(k => !/placements/i.test(k)).map(k => k.toLowerCase());
    return out('targeting', text, what.length ? `Updated the audience targeting (${what.join(', ')}).` : 'Updated the audience targeting.');
  }

  // Names
  if (/_name$/.test(t) || x.type === 'name') {
    return out('name', `Renamed ${lvl}: “${clip(str(x.old_value), 60)}” → “${clip(str(x.new_value), 60)}”`, '', false);
  }

  // New builds
  if (/^create_/.test(t)) {
    if (t === 'create_campaign_group') {
      const b = budgetOf(x.new_value, 'new_value');
      return out('build', `Created campaign${b ? ` (${b.text})` : ''}`, `Launched a new campaign${b ? ` with a ${b.text} budget` : ''}.`);
    }
    if (t === 'create_ad_set') return out('build', 'Created ad set', 'Added a new ad set.');
    if (t === 'create_ad') return out('build', 'Created ad', 'Added a new ad.');
    if (/audience/.test(t)) return out('audience', `Created audience${x.name ? ` “${clip(str(x.name), 60)}”` : ''}`, '');
    return out('build', fallback, '');
  }

  // Creative
  if (/creative/.test(t)) return out('creative', 'Changed the ad creative', 'Refreshed the ad creative.');
  if (/images?$|videos?$/.test(t)) return out('creative', fallback, '', false);

  // Bidding / optimisation goal
  if (/bid_strategy/.test(t)) {
    const o = BID[str(x.old_value)] ?? str(x.old_value), n = BID[str(x.new_value)] ?? str(x.new_value);
    return out('bidding', o ? `Bid strategy ${o} → ${n}` : `Bid strategy set to ${n}`, o ? `Changed the bid strategy to ${n}.` : '', !o);
  }
  if (/optimization_goal/.test(t)) {
    const o = str(x.old_value), n = str(x.new_value);
    return out('bidding', o ? `Performance goal ${o} → ${n}` : `Performance goal set to ${n}`, o ? `Changed the performance goal to ${n}.` : '', !o);
  }
  if (/bid/.test(t)) return out('bidding', fallback, '');

  // Account access
  if (/user_from_role|user_to_role|_role$/.test(t)) {
    return out('access', `${fallback}${x.user_name ? `: ${clip(str(x.user_name), 60)}` : ''}`, '');
  }
  if (/audience/.test(t)) return out('audience', fallback, '');

  return out('other', `${fallback}${name && level === 'Account' ? ` ${name}` : ''}`, '');
}

/**
 * Events stored at all. Meta's own events (delivery started, billing, auto
 * audiences) are dropped; anything a person or tool did is kept. Ad review
 * outcomes are kept even though Meta "makes" them, because marketers act on them.
 */
/** Shown as the "person" for changes made by an Ads Manager automated rule. */
export const RULE_ACTOR = 'Meta automated rule';

/**
 * An Ads Manager automated rule run. Meta logs these as actor "Meta" with a
 * real (non-zero) actor id; rules can only pause / turn on and change budgets.
 * Meta's own system events use actor id 0.
 */
export function isRuleEvent(e: { actor_name?: string; actor_id?: string | number; event_type?: string }): boolean {
  const t = e.event_type || '';
  return e.actor_name === 'Meta' && !!e.actor_id && String(e.actor_id) !== '0'
    && /(run_status|budget)$/.test(t) && !/after_review|scheduling/.test(t);
}

export function keepEvent(e: { actor_name?: string; actor_id?: string; application_name?: string; event_type?: string }): boolean {
  const byMeta = !e.actor_name || e.actor_name === 'Meta' || e.actor_id === '0';
  if (!byMeta || isRuleEvent(e)) return true;
  const t = e.event_type || '';
  // "…to_be_set_after_review" is a status side effect, not a review outcome.
  return /disapprov|reject/i.test(t) || (/review/i.test(t) && !/after_review/i.test(t));
}
