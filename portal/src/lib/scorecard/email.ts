// The weekly scorecard as the owner would get it by email, laid out like the
// "Owner email (phone)" board of the scorecard canvas (light GMN brand), built
// from a Scorecard. Plain module, inline styles and tables only so it renders
// the same in Gmail/Outlook. Nothing is sent yet: the coach board previews it.
// Client-safe (no server imports): the scorecard modal re-renders it live
// while a coach types a note or ticks the lines to include.
import type { Scorecard } from './compute';
import { formatRangeLabel } from '@/lib/coach/dateRange';
import { isWeekLong } from './weeks';

const C = {
  text: '#1c1530', secondary: '#5f5a73', muted: '#6b6580', panel: '#f6f4f9', border: '#e6e1ee',
  good: '#0b6b2e', goodBg: '#e8f3ec', bad: '#b3261e', warn: '#9a4f00', warnBg: '#fdf1e3',
  brand: '#281838', bandText: '#cfc6e0', bandRule: '#4a3a5e', orange: '#E08010',
};
const esc = (s: string) => s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] as string));
const money = (n: number) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money0 = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
const int = (n: number) => n.toLocaleString('en-US');
const plural = (n: number, one: string, many = one + 's') => `${int(n)} ${n === 1 ? one : many}`;
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const shortDay = (d: string) => formatRangeLabel(d, d).replace(/, \d{4}$/, '');
const dayLabel = (d: string) => `${WEEKDAY[new Date(d + 'T00:00:00Z').getUTCDay()]} ${shortDay(d)}`;
const monthName = (label: string) => label.split(' ')[0];

/** The club name without the brand prefix, for the subject line. */
export function shortClubName(name: string): string {
  return name.replace(/^alloy personal training\s*[-–]?\s*/i, 'Alloy ').replace(/\s+/g, ' ').trim();
}

/** The signing coach: the first one listed on the club. */
export function signingCoach(coachNames: string): string {
  return (coachNames.split(',')[0] || '').trim();
}

export function scorecardSubject(s: Scorecard): string {
  const club = shortClubName(s.name);
  const parts: string[] = [];
  if (s.week.leads !== null) parts.push(plural(s.week.leads, 'lead'));
  // All intro calls, as the canvas subject line; the tile splits out ad leads.
  if (s.week.bookingsTotal !== null) parts.push(plural(s.week.bookingsTotal, 'intro call'));
  const lead = s.partial ? `Your week so far at ${club}` : isWeekLong(s.week) ? `Your week at ${club}` : `${club}, ${formatRangeLabel(s.week.since, s.week.until)}`;
  return `${lead}${parts.length ? ': ' + parts.join(', ') : ''}`;
}

// ── Lines a coach picks from ("Lines to include") ──────────────────────────

/** Words for the period: a 7-day week, or custom dates of another length. */
function periodWords(s: Scorecard): { now: string; before: string; prev: string } {
  if (s.partial) return { now: 'so far this week', before: 'the same days last week', prev: 'the same days last week' };
  return isWeekLong(s.week)
    ? { now: 'this week', before: 'last week', prev: 'the week before' }
    : { now: 'in these dates', before: 'the period before', prev: 'the same number of days before' };
}

export interface ScorecardLine { key: string; kind: 'good' | 'watch' | 'help'; text: string }

/** At most this many lines of each kind, strongest first (a coach can still untick any). */
const MAX_GOOD = 3, MAX_WATCH = 2, MAX_HELP = 1;
/** Below this many leads on either side, say the difference as a count, not a %. */
const SMALL = 10;

/**
 * Suggested "what went well" / "what to watch" / "how you can help" lines.
 * Keys are stable per kind of line (a coach's untick is stored by key).
 * Owner wording: never other clubs, the forecast, paused ads or lead names.
 */
export function suggestedLines(s: Scorecard): ScorecardLine[] {
  const good: ScorecardLine[] = [], watch: ScorecardLine[] = [], help: ScorecardLine[] = [];
  const add = (l: ScorecardLine) => (l.kind === 'good' ? good : l.kind === 'watch' ? watch : help).push(l);
  const pw = periodWords(s);
  const w = s.week, p = s.prev, ins = s.insight;
  const big = (pct: number | null) => pct !== null && Math.abs(pct) >= 10;
  const pctText = (pct: number) => `${Math.abs(Math.round(pct))}%`;

  // 1. Leads, and why they moved (spend vs cost per lead).
  let cplSaid = false;
  if (w.leads !== null && p.leads !== null && w.leads !== p.leads) {
    const diff = w.leads - p.leads, up = diff > 0;
    const small = Math.min(w.leads, p.leads) < SMALL;
    if (small ? Math.abs(diff) >= 3 : big(s.change.leads)) {
      const head = small
        ? `${plural(Math.abs(diff), up ? 'more lead' : 'fewer lead', up ? 'more leads' : 'fewer leads')} than ${pw.before} (${int(p.leads)} → ${int(w.leads)})`
        : `Leads ${up ? 'rose' : 'fell'} ${pctText(s.change.leads!)} from ${pw.before} (${int(p.leads)} → ${int(w.leads)})`;
      // Why: only on bigger numbers, where spend and cost per lead mean something.
      let why = '';
      if (!small && w.cpl !== null && p.cpl !== null) {
        const spendMoved = big(s.change.spend), cplMoved = big(s.change.cpl);
        const spentMore = (s.change.spend ?? 0) > 0, costMore = (s.change.cpl ?? 0) > 0;
        const cost = `(${money(p.cpl)} → ${money(w.cpl)})`;
        if (spendMoved && !cplMoved) why = (spentMore === up) ? `: we spent ${spentMore ? 'more' : 'less'} and each lead cost about the same (${money(w.cpl)})` : '';
        else if (cplMoved && !spendMoved) why = `: each lead cost ${costMore ? 'more' : 'less'} ${cost}`;
        else if (cplMoved && spendMoved) {
          // Helping each other ("spent more and each lead cost less"), or one beating the other ("even with less spend").
          if (spentMore === up && costMore !== up) why = `: we spent ${spentMore ? 'more' : 'less'} and each lead cost ${costMore ? 'more' : 'less'} ${cost}`;
          else if (costMore !== up) why = `: each lead cost ${costMore ? 'more' : 'less'} ${cost}, even with ${spentMore ? 'more' : 'less'} spend`;
          else why = `: we spent ${spentMore ? 'more' : 'less'}, though each lead cost ${costMore ? 'more' : 'less'} ${cost}`;
        }
        if (cplMoved) cplSaid = true;
      }
      add({ key: 'leads', kind: up ? 'good' : 'watch', text: `${head}${why}.` });
    }
  }
  // 2. Trends over four full weeks (oldest → newest).
  if (ins?.earlier.length === 2) {
    const weeks = [ins.earlier[1], ins.earlier[0], { cpl: p.cpl, leads: p.leads }, { cpl: w.cpl, leads: w.leads }];
    const enough = weeks.every(x => x.leads !== null && x.leads >= 5 && x.cpl !== null);
    if (enough) {
      const cpls = weeks.map(x => x.cpl!), leads = weeks.map(x => x.leads!);
      const falling = (a: number[]) => a.every((v, i) => i === 0 || v < a[i - 1]);
      const rising = (a: number[]) => a.every((v, i) => i === 0 || v > a[i - 1]);
      if (falling(cpls)) { cplSaid = true; add({ key: 'trend', kind: 'good', text: `Cost per lead has dropped 3 weeks in a row (${cpls.map(money).join(' → ')}).` }); }
      else if (rising(cpls)) { cplSaid = true; add({ key: 'trend', kind: 'watch', text: `Cost per lead has risen 3 weeks in a row (${cpls.map(money).join(' → ')}).` }); }
      else if (rising(leads)) add({ key: 'trend', kind: 'good', text: `Leads have grown 3 weeks in a row (${leads.map(int).join(' → ')}).` });
      else if (falling(leads)) add({ key: 'trend', kind: 'watch', text: `Leads have fallen 3 weeks in a row (${leads.map(int).join(' → ')}).` });
    }
  }

  // Cost per lead on its own, when the leads line didn't cover it.
  if (!cplSaid && w.cpl !== null && p.cpl !== null && w.leads !== null && p.leads !== null && Math.min(w.leads, p.leads) >= SMALL && big(s.change.cpl)) {
    const up = s.change.cpl! > 0;
    add({ key: 'cpl', kind: up ? 'watch' : 'good', text: `Cost per lead ${up ? 'rose' : 'dropped'} ${pctText(s.change.cpl!)} from ${pw.before} (${money(p.cpl)} → ${money(w.cpl)}).` });
  }

  // 3. Booking rate: ad leads who booked an intro call, vs the 3 weeks before.
  if (ins?.earlier.length === 2 && w.leads !== null && w.leads >= SMALL && w.bookingsPaid !== null) {
    const before = [{ leads: p.leads, paid: p.bookingsPaid }, ...ins.earlier.map(e => ({ leads: e.leads, paid: e.bookingsPaid }))];
    // Calls can come from earlier weeks' leads: skip new clubs (a week under 5 leads) and anything over 100%.
    if (before.every(b => b.leads !== null && b.paid !== null && b.leads >= 5) && w.bookingsPaid <= w.leads) {
      const bl = before.reduce((t, b) => t + b.leads!, 0), bp = before.reduce((t, b) => t + b.paid!, 0);
      if (bl >= 15) {
        const now = Math.round((w.bookingsPaid / w.leads) * 100), then = Math.round((bp / bl) * 100);
        if (Math.abs(now - then) >= 15 && then <= 100) {
          const up = now > then;
          add({ key: 'rate', kind: up ? 'good' : 'watch', text: `${int(w.bookingsPaid)} of your ${int(w.leads)} ad leads booked an intro call (${now}%), ${up ? 'up' : 'down'} from ${then}% over the 3 weeks before.` });
          if (!up) add({ key: 'rate_help', kind: 'help', text: 'Call new leads within 5 minutes of them coming in. Leads called quickly book far more often than leads called later in the day.' });
        }
      }
    }
  }

  // Intro calls from ad leads.
  if (w.bookingsPaid !== null && p.bookingsPaid !== null && w.bookingsPaid !== p.bookingsPaid) {
    const diff = w.bookingsPaid - p.bookingsPaid, up = diff > 0;
    const small = Math.min(w.bookingsPaid, p.bookingsPaid) < SMALL;
    if (small ? Math.abs(diff) >= 3 : big(s.change.bookingsPaid)) {
      add({ key: 'calls', kind: up ? 'good' : 'watch', text: small
        ? `${plural(Math.abs(diff), up ? 'more intro call' : 'fewer intro call', up ? 'more intro calls' : 'fewer intro calls')} from ad leads than ${pw.before} (${int(p.bookingsPaid)} → ${int(w.bookingsPaid)}).`
        : `Intro calls from ad leads ${up ? 'rose' : 'fell'} ${pctText(s.change.bookingsPaid!)} from ${pw.before} (${int(p.bookingsPaid)} → ${int(w.bookingsPaid)}).` });
    }
  }

  // 5. Starting Point Sessions (only clubs that record them).
  if (ins?.sps && ins.sps.week.total > 0) {
    const sp = ins.sps.week;
    const fromAds = sp.paid <= 0 ? '' : sp.paid === sp.total ? (sp.total === 1 ? ', from our ads' : ', all from our ads') : `, ${int(sp.paid)} of them from our ads`;
    add({ key: 'sps', kind: 'good', text: `${plural(sp.total, 'person', 'people')} booked a Starting Point Session ${pw.now}${fromAds}.` });
  }

  // 6. New members (tracker clubs).
  if (s.sales && s.sales.week > 0) add({ key: 'sales', kind: 'good', text: `${plural(s.sales.week, 'new member')} from your ads ${pw.now}.` });
  if (s.sales && s.sales.month > 0 && s.sales.monthCost !== null && ins?.salesLastMonth?.cost) {
    const m = monthName(s.sales.monthLabel), lm = monthName(ins.salesLastMonth.label), better = s.sales.monthCost <= ins.salesLastMonth.cost;
    add({ key: 'member_cost', kind: better ? 'good' : 'watch', text: `${plural(s.sales.month, 'new member')} so far in ${m} at ${money0(s.sales.monthCost)}${s.sales.month > 1 ? ' each' : ''} (ads + GMN fee), ${better ? 'better than' : 'up from'} ${lm}’s ${money0(ins.salesLastMonth.cost)}.` });
  }

  // 4. Best running ad.
  if (ins?.bestAd) {
    const a = ins.bestAd;
    add({ key: 'best_ad', kind: 'good', text: `Your best ad ${pw.now} was the ${a.type ? a.type + ' ' : ''}ad “${a.title}”: ${plural(a.leads, 'lead')}${a.cpl !== null ? ` at about ${money(a.cpl)} each` : ''}.` });
  }

  // 8. Month so far, in the month's last week.
  if (ins?.month && ins.month.cpl !== null) {
    const mo = ins.month, m = monthName(mo.label), cpl = ins.month.cpl;
    const last = mo.last && mo.last.cpl !== null ? `, compared with ${int(mo.last.leads)} at ${money(mo.last.cpl)} in ${monthName(mo.last.label)}` : '';
    const worse = !!(mo.last && mo.last.cpl !== null && cpl > mo.last.cpl * 1.1);
    add({ key: 'month', kind: worse ? 'watch' : 'good', text: `${m} so far: ${plural(mo.leads, 'lead')} at ${money(cpl)} each${last}.` });
  }

  // 7. Pacing.
  if (s.pacing?.pct !== null && s.pacing?.pct !== undefined) {
    const m = monthName(s.pacing.monthLabel);
    if (s.pacing.pct > 125) add({ key: 'pacing', kind: 'watch', text: `Spend is ahead of plan for ${m} (${Math.round(s.pacing.pct)}% of the budget due so far).` });
    else if (s.pacing.pct < 75) add({ key: 'pacing', kind: 'watch', text: `Spend is behind plan for ${m} (${Math.round(s.pacing.pct)}% of the budget due so far).` });
  }

  // Calls from people who weren't ad leads (a lower-priority note).
  if (w.bookingsPaid !== null && w.bookingsTotal !== null && w.bookingsTotal - w.bookingsPaid > 0 && w.bookingsTotal >= 4 && (w.bookingsTotal - w.bookingsPaid) / w.bookingsTotal >= 0.3) {
    add({ key: 'calls_other', kind: 'watch', text: `${int(w.bookingsTotal - w.bookingsPaid)} of the ${int(w.bookingsTotal)} people who booked an intro call were not ad leads.` });
  }

  return [...good.slice(0, MAX_GOOD), ...watch.slice(0, MAX_WATCH), ...help.slice(0, MAX_HELP)];
}

/** Kept for callers that want the old shape: included lines split by kind. */
export function highlights(s: Scorecard, skipped: string[] = []): { good: string[]; watch: string[] } {
  const lines = suggestedLines(s).filter(l => !skipped.includes(l.key));
  return { good: lines.filter(l => l.kind === 'good').map(l => l.text), watch: lines.filter(l => l.kind === 'watch').map(l => l.text) };
}

// ── Pieces ─────────────────────────────────────────────────────────────────

/** "↓ 0.8% vs $1,190.97", coloured when up or down is good or bad for this number. */
function changeLine(pct: number | null, before: string | null, upIsGood: boolean | null, sameAs = 'same as last week'): string {
  if (pct === null) return `<div style="font-size:12px;color:${C.muted};">no comparison</div>`;
  if (pct === 0) return `<div style="font-size:12px;color:${C.secondary};">${sameAs}</div>`;
  const up = pct > 0;
  const color = upIsGood === null ? C.secondary : up === upIsGood ? C.good : C.bad;
  const weight = upIsGood === null ? 400 : 600;
  return `<div style="font-size:12px;font-weight:${weight};color:${color};">${up ? '↑' : '↓'} ${Math.abs(pct).toLocaleString('en-US', { maximumFractionDigits: 1 })}%${before ? ` vs ${esc(before)}` : ''}</div>`;
}

function tile(label: string, value: string, change: string, extra = ''): string {
  return `<td width="50%" valign="top" style="padding:5px;">
    <div style="border:1px solid ${C.border};border-radius:12px;padding:12px;">
      <div style="font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:${C.secondary};margin:0 0 4px;">${esc(label)}</div>
      <div style="font-size:24px;font-weight:700;color:${C.text};margin:0 0 4px;">${esc(value)}</div>
      ${change}${extra}
    </div></td>`;
}

const ICON_OK = '✓', ICON_WARN = '!';
function chip(kind: 'good' | 'warn', text: string): string {
  const [fg, bg, icon] = kind === 'good' ? [C.good, C.goodBg, ICON_OK] : [C.warn, C.warnBg, ICON_WARN];
  return `<span style="display:inline-block;margin:0 6px 6px 0;padding:4px 10px;border-radius:999px;font-size:13px;font-weight:600;color:${fg};background:${bg};">${icon}&nbsp; ${esc(text)}</span>`;
}

/** One or two short status chips under the greeting. */
function statusChips(s: Scorecard): string {
  const chips: string[] = [];
  if (s.change.leads !== null) chips.push(s.change.leads >= -10 ? chip('good', 'Leads on track') : chip('warn', 'Fewer leads'));
  if (s.change.bookingsPaid !== null && Math.abs(s.change.bookingsPaid) >= 10) {
    chips.push(s.change.bookingsPaid > 0 ? chip('good', 'More calls from ad leads') : chip('warn', 'Fewer calls from ad leads'));
  }
  if (s.pacing?.pct !== null && s.pacing?.pct !== undefined) {
    if (s.pacing.pct >= 75 && s.pacing.pct <= 125) chips.push(chip('good', 'Budget on track'));
    else chips.push(chip('warn', s.pacing.pct > 125 ? 'Spend ahead of plan' : 'Spend behind plan'));
  }
  return chips.length ? `<div style="margin:0 0 6px;">${chips.join('')}</div>` : '';
}

/** Budget bar with an orange mark where spend should be by the week's last day. Table cells only, so Outlook draws it. */
function budgetBar(spentPct: number, targetPct: number | null): string {
  const clamp = (n: number) => Math.max(0, Math.min(100, n));
  const fill = clamp(spentPct);
  const mark = targetPct === null ? null : clamp(targetPct);
  const cuts = Array.from(new Set([0, fill, ...(mark === null ? [] : [mark]), 100])).sort((a, b) => a - b);
  const cells: string[] = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const from = cuts[i], to = cuts[i + 1];
    const w = Math.round((to - from) * 10) / 10;
    if (w <= 0) continue;
    const bg = to <= fill ? C.brand : C.border;
    const markHere = mark !== null && from === mark && mark > 0;
    cells.push(`<td width="${w}%" style="height:10px;background:${bg};${markHere ? `border-left:3px solid ${C.orange};` : ''}font-size:0;line-height:0;">&nbsp;</td>`);
  }
  if (mark !== null && mark >= 100) cells[cells.length - 1] = cells[cells.length - 1].replace('font-size:0;', `border-right:3px solid ${C.orange};font-size:0;`);
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border-radius:999px;overflow:hidden;"><tr>${cells.join('')}</tr></table>`;
}

function section(inner: string, style = `border:1px solid ${C.border};`): string {
  return `<tr><td style="padding:0 16px 14px;"><div style="${style}border-radius:12px;padding:14px;">${inner}</div></td></tr>`;
}

export interface ScorecardEmailOptions {
  logoUrl: string;
  /** Coach note, shown under the greeting. */
  note?: string;
  /** Keys of suggested lines the coach left out. */
  skipped?: string[];
  /** Coach's "What we're doing" line. */
  doing?: string;
  /** Where "See your dashboard" goes; no button when missing. */
  dashboardUrl?: string;
}

export function scorecardEmailHtml(s: Scorecard, opts: ScorecardEmailOptions): string {
  const range = `${dayLabel(s.week.since)} – ${dayLabel(s.week.until)}`;
  const prevRange = formatRangeLabel(s.prev.since, s.prev.until).replace(/, \d{4}$/, '');
  const hi = s.ownerFirstName ? `Hi ${esc(s.ownerFirstName)},` : 'Hi,';
  const coach = signingCoach(s.coachName);
  const coachFirst = coach.split(/\s+/)[0] || '';
  const note = (opts.note || '').trim();
  const doing = (opts.doing || '').trim();
  const lines = suggestedLines(s).filter(l => !(opts.skipped || []).includes(l.key));
  const good = lines.filter(l => l.kind === 'good'), watch = lines.filter(l => l.kind === 'watch');
  const w = s.week, p = s.prev;
  const pw = periodWords(s);
  const nowTitle = s.partial ? 'This week so far' : isWeekLong(s.week) ? 'This week' : 'These dates';

  // ── Sales band ──
  const salesBand = s.sales ? `
  <tr><td style="padding:0 16px 14px;">
    <div style="background:${C.brand};border-radius:12px;padding:16px;color:#ffffff;">
      <div style="font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:${C.bandText};margin:0 0 10px;">Sales from your GMN ads</div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        <td width="50%" valign="top" style="padding:0 8px 0 0;">
          <div style="font-size:12px;color:${C.bandText};">${nowTitle}</div>
          <div style="font-size:28px;line-height:1.2;font-weight:700;">${int(s.sales.week)}</div>
          <div style="font-size:12px;font-weight:600;color:${C.bandText};">${s.sales.week === s.sales.prevWeek ? `same as ${pw.before}` : `${s.sales.week > s.sales.prevWeek ? '↑' : '↓'} ${int(Math.abs(s.sales.week - s.sales.prevWeek))} vs ${pw.before}`}</div>
        </td>
        <td width="50%" valign="top">
          <div style="font-size:12px;color:${C.bandText};">In total</div>
          <div style="font-size:28px;line-height:1.2;font-weight:700;">${int(s.sales.total)}</div>
          <div style="font-size:12px;color:${C.bandText};">Since ${s.launchDate ? 'launch on ' : ''}${esc(shortDay(s.sales.totalSince))}</div>
        </td>
      </tr></table>
      ${s.sales.revenue !== null && s.sales.valuePerSale !== null ? `
      <div style="border-top:1px solid ${C.bandRule};margin:12px 0 0;padding:12px 0 0;">
        <div style="font-size:12px;color:${C.bandText};">Estimated revenue added</div>
        <div style="font-size:28px;line-height:1.2;font-weight:700;">${money0(s.sales.revenue)}</div>
        <div style="font-size:12px;color:${C.bandText};">${plural(s.sales.total, 'sale')} at ${money0(s.sales.valuePerSale)} each, a running total</div>
      </div>` : ''}
    </div>
  </td></tr>` : '';

  // ── Greeting + coach note ──
  const greeting = `
  <tr><td style="padding:0 16px 14px;">
    <div style="background:${C.panel};border-radius:12px;padding:16px;">
      <p style="margin:0 0 8px;font-size:15px;line-height:1.6;color:${C.text};">${hi}</p>
      <p style="margin:0 0 8px;font-size:15px;line-height:1.6;color:${C.text};">${note ? esc(note).replace(/\n/g, '<br>') : `Here’s how your ads did from ${esc(range)}, compared with ${pw.prev}.`}</p>
      <p style="margin:0;font-size:13px;line-height:1.5;color:${C.secondary};">${coach ? `${esc(coach)}, your GMN coach` : 'Your GMN team'}</p>
    </div>
  </td></tr>`;

  // ── Tiles ──
  const tiles = [
    // Spend going up or down isn't good or bad on its own.
    tile('Ad spend', money(w.spend), changeLine(s.change.spend, money(p.spend), null, `same as ${pw.before}`)),
    tile('Leads', w.leads === null ? '—' : int(w.leads), changeLine(s.change.leads, p.leads === null ? null : int(p.leads), true, `same as ${pw.before}`)),
    tile('Cost per lead', w.cpl === null ? '—' : money(w.cpl), changeLine(s.change.cpl, p.cpl === null ? null : money(p.cpl), false, `same as ${pw.before}`)),
    w.bookingsPaid !== null
      ? tile('Calls from ad leads', int(w.bookingsPaid), changeLine(s.change.bookingsPaid, p.bookingsPaid === null ? null : int(p.bookingsPaid), true, `same as ${pw.before}`),
        w.bookingsTotal !== null ? `<div style="font-size:12px;color:${C.secondary};">${plural(w.bookingsTotal, 'intro call')} in all</div>` : '')
      : tile('Intro calls', '—', `<div style="font-size:12px;color:${C.muted};">not tracked for this club yet</div>`),
  ];

  // ── New members this month ──
  const nm = s.sales;
  const newMembers = nm && nm.month > 0 ? section(`
      <div style="font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:${C.secondary};margin:0 0 6px;">New members</div>
      <div style="font-size:20px;font-weight:700;color:${C.text};margin:0 0 6px;">${int(nm.month)} in ${esc(monthName(nm.monthLabel))}</div>
      ${nm.valuePerSale !== null ? `<div style="font-size:13px;line-height:1.5;color:${C.text};">Estimated value of ${esc(monthName(nm.monthLabel))}’s ${int(nm.month)}: <strong>${money0(nm.month * nm.valuePerSale)}</strong> at ${money0(nm.valuePerSale)} each</div>` : ''}
      ${nm.monthCost !== null ? `<div style="font-size:13px;line-height:1.5;color:${C.text};">Cost per new member in ${esc(monthName(nm.monthLabel))}: <strong>${money(nm.monthCost)}</strong> (ads + GMN fee)</div>` : ''}`) : '';

  // ── Month budget ──
  let budget = '';
  if (s.pacing && s.pacing.budget > 0) {
    const pc = s.pacing;
    const onTrack = pc.pct !== null && pc.pct >= 75 && pc.pct <= 125;
    const status = pc.pct === null ? '' : onTrack
      ? `<span style="font-size:13px;font-weight:600;color:${C.good};">✓ On track</span>`
      : `<span style="font-size:13px;font-weight:600;color:${C.warn};">! ${pc.pct > 125 ? 'Ahead of plan' : 'Behind plan'}</span>`;
    budget = section(`
      <div style="font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:${C.secondary};margin:0 0 8px;">${esc(monthName(pc.monthLabel))} ad budget</div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 8px;"><tr>
        <td style="font-size:15px;color:${C.text};"><strong>${money(pc.spent)}</strong> of ${money(pc.budget)} spent</td>
        <td align="right">${status}</td>
      </tr></table>
      ${budgetBar((pc.spent / pc.budget) * 100, pc.target === null ? null : (pc.target / pc.budget) * 100)}
      ${pc.target !== null ? `<div style="font-size:12px;line-height:1.5;color:${C.secondary};margin:8px 0 0;">Orange mark: where spend should be by ${esc(shortDay(w.until))} (${money(pc.target)})</div>` : ''}`);
  }

  // ── This week: went well / to watch / what we're doing ──
  const block = (title: string, color: string, icon: string, items: string[]) => items.length ? `
      <div style="margin:0 0 14px;">
        <div style="font-size:13px;font-weight:700;color:${color};margin:0 0 4px;">${icon}&nbsp; ${esc(title)}</div>
        ${items.map(t => `<p style="margin:0 0 4px;font-size:14px;line-height:1.5;color:${C.text};">${esc(t)}</p>`).join('')}
      </div>` : '';
  const weekLines = good.length || watch.length || doing ? `
  <tr><td style="padding:4px 16px 0;">
    <div style="font-size:16px;font-weight:700;color:${C.text};margin:0 0 12px;">${nowTitle}</div>
    ${block('What went well', C.good, '✓', good.map(l => l.text))}
    ${block('What to watch', C.warn, '!', watch.map(l => l.text))}
    ${block('What we’re doing', C.brand, '→', doing ? [doing] : [])}
  </td></tr>` : (s.change.leads !== null ? `
  <tr><td style="padding:4px 16px 14px;font-size:14px;line-height:1.5;color:${C.text};">A steady week: nothing moved by 10% or more.</td></tr>` : '');

  // ── How you can help (clubs with an intro calendar) ──
  const helpLines = lines.filter(l => l.kind === 'help');
  const help = w.bookingsTotal !== null ? section(`
      <div style="font-size:13px;font-weight:700;color:${C.text};margin:0 0 4px;">How you can help</div>
      ${helpLines.map(l => `<p style="margin:0 0 6px;font-size:14px;line-height:1.5;color:${C.text};">${esc(l.text)}</p>`).join('')}
      <p style="margin:0;font-size:14px;line-height:1.5;color:${C.text};">Mark each intro call as showed or no-show in GHL. Then we can show you how many people turn up.</p>`,
  `background:${C.panel};`) : '';

  const button = opts.dashboardUrl ? `
  <tr><td style="padding:4px 16px 16px;">
    <a href="${esc(opts.dashboardUrl)}" target="_blank" rel="noopener" style="display:block;text-align:center;padding:14px 12px;border-radius:10px;background:${C.brand};color:#ffffff;font-size:16px;font-weight:600;text-decoration:none;">See your dashboard</a>
    <div style="font-size:12px;line-height:1.5;text-align:center;color:${C.secondary};margin:8px 0 0;">Opens your GMN dashboard.</div>
  </td></tr>` : '';

  const sources: string[] = [
    w.googleLeads !== null ? 'Leads are new contacts from your GMN ads on Meta and Google' : 'Leads are new contacts from your GMN ads',
  ];
  if (w.bookingsTotal !== null) sources.push('intro calls come from your GHL intro calendar, each person once');
  if (s.sales) sources.push('sales from your sales tracker, which your team fills in, so the latest days can still change');
  const footer = `
  <tr><td style="padding:16px;border-top:1px solid ${C.border};font-size:12px;line-height:1.6;color:${C.muted};">
    <p style="margin:0 0 8px;">Weeks run Friday to Thursday. ${s.dataThrough ? `Ad numbers are complete through ${esc(dayLabel(s.dataThrough < w.until ? s.dataThrough : w.until))}. ` : ''}${esc(sources.join('; '))}.${s.sales ? ` A sale is a new member marked as coming from our ads; the total counts from ${s.launchDate ? 'your launch on ' : ''}${esc(shortDay(s.sales.totalSince))}.` : ''}${s.sales?.valuePerSale ? ` Revenue added and estimated value use ${money0(s.sales.valuePerSale)} per new member; they are not billing data.` : ''}</p>
    <p style="margin:0 0 8px;">Questions? Reply to this email to reach ${esc(coachFirst || 'your coach')}.</p>
    <p style="margin:0;">GMN · GymMembersNow</p>
  </td></tr>`;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(scorecardSubject(s))}</title></head>
<body style="margin:0;padding:0;background:#ffffff;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${C.text};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:16px 8px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;border:1px solid ${C.border};border-radius:12px;overflow:hidden;">
  <tr><td style="padding:20px 16px 0;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td><img src="${esc(opts.logoUrl)}" alt="GMN GymMembersNow" height="32" style="display:block;height:32px;border:0;"></td>
      <td align="right" style="font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:${C.secondary};">Weekly scorecard</td>
    </tr></table>
    <div style="height:3px;background:${C.orange};border-radius:2px;margin:14px 0 16px;font-size:0;line-height:0;">&nbsp;</div>
    <div style="font-size:22px;line-height:1.25;font-weight:700;color:${C.text};">${esc(s.name)}</div>
    <div style="font-size:13px;line-height:1.5;color:${C.secondary};margin:4px 0 16px;">${esc(range)} · compared with ${esc(prevRange)}</div>
  </td></tr>
  ${salesBand}
  ${greeting}
  <tr><td style="padding:0 16px 8px;">${statusChips(s)}</td></tr>
  <tr><td style="padding:0 11px 9px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${tiles[0]}${tiles[1]}</tr><tr>${tiles[2]}${tiles[3]}</tr></table>
  </td></tr>
  ${newMembers}
  ${budget}
  ${weekLines}
  ${help}
  ${button}
  ${footer}
</table></td></tr></table></body></html>`;
}
