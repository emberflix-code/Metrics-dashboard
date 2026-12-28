// The weekly scorecard as the owner would get it by email (design board A,
// light GMN brand), built from a Scorecard. Plain module, inline styles and
// tables only so it renders the same in Gmail/Outlook. Release 1 only
// previews it on the coach board; nothing is sent. Client-safe (no server
// imports): the scorecard modal re-renders it live while a coach types a note.
import type { Scorecard } from './compute';
import { formatRangeLabel } from '@/lib/coach/dateRange';

const C = {
  text: '#1c1530', secondary: '#5f5a73', muted: '#6b6580', panel: '#f6f4f9', border: '#e6e1ee',
  good: '#0b6b2e', bad: '#b3261e', warn: '#9a4f00', brand: '#281838', orange: '#E08010',
};
const esc = (s: string) => s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] as string));
const money = (n: number) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money0 = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
const int = (n: number) => n.toLocaleString('en-US');
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dayLabel = (d: string) => `${WEEKDAY[new Date(d + 'T00:00:00Z').getUTCDay()]} ${formatRangeLabel(d, d).replace(/, \d{4}$/, '')}`;

/** The club name without the brand prefix, for the subject line. */
export function shortClubName(name: string): string {
  return name.replace(/^alloy personal training\s*[-–]?\s*/i, 'Alloy ').replace(/\s+/g, ' ').trim();
}

/** "↑ 5.3%" / "↓ 37.5%" / "same", with whether up is good for this number. */
function changeText(pct: number | null, upIsGood: boolean | null): { text: string; color: string } {
  if (pct === null) return { text: 'no comparison', color: C.muted };
  if (pct === 0) return { text: 'same as last week', color: C.secondary };
  const up = pct > 0;
  return { text: `${up ? '↑' : '↓'} ${Math.abs(pct).toLocaleString('en-US', { maximumFractionDigits: 1 })}% vs last week`, color: upIsGood === null ? C.secondary : up === upIsGood ? C.good : C.bad };
}

export function scorecardSubject(s: Scorecard): string {
  const club = shortClubName(s.name);
  const parts: string[] = [];
  if (s.week.leads !== null) parts.push(`${int(s.week.leads)} lead${s.week.leads === 1 ? '' : 's'}`);
  if (s.week.bookingsPaid !== null) parts.push(`${int(s.week.bookingsPaid)} intro call${s.week.bookingsPaid === 1 ? '' : 's'}`);
  return `Your week at ${club}${parts.length ? ': ' + parts.join(', ') : ''}`;
}

/** Short, plain "went well" / "to watch" lines from the week-over-week changes (10% or more). */
export function highlights(s: Scorecard): { good: string[]; watch: string[] } {
  const good: string[] = [], watch: string[] = [];
  const line = (pct: number | null, upIsGood: boolean, upText: string, downText: string) => {
    if (pct === null || Math.abs(pct) < 10) return;
    const t = `${pct > 0 ? upText : downText} ${Math.abs(Math.round(pct))}% from last week`;
    ((pct > 0) === upIsGood ? good : watch).push(t);
  };
  line(s.change.leads, true, 'Leads rose', 'Leads fell');
  line(s.change.cpl, false, 'Cost per lead rose', 'Cost per lead dropped');
  line(s.change.bookingsPaid, true, 'Intro calls from ad leads rose', 'Intro calls from ad leads fell');
  if (s.sales && s.sales.week > 0) good.push(`${s.sales.week} new member${s.sales.week === 1 ? '' : 's'} from your ads this week`);
  if (s.pacing?.pct !== null && s.pacing?.pct !== undefined) {
    if (s.pacing.pct > 125) watch.push(`Spend is ahead of plan for ${s.pacing.monthLabel.split(' ')[0]} (${Math.round(s.pacing.pct)}% of the budget due so far)`);
    else if (s.pacing.pct < 75) watch.push(`Spend is behind plan for ${s.pacing.monthLabel.split(' ')[0]} (${Math.round(s.pacing.pct)}% of the budget due so far)`);
  }
  return { good, watch };
}

function tile(label: string, value: string, change: { text: string; color: string }): string {
  return `<td width="50%" valign="top" style="padding:6px;">
    <div style="background:${C.panel};border:1px solid ${C.border};border-radius:10px;padding:14px 14px 12px;">
      <div style="font-size:12px;color:${C.secondary};margin:0 0 6px;">${esc(label)}</div>
      <div style="font-size:24px;font-weight:700;color:${C.text};margin:0 0 4px;">${esc(value)}</div>
      <div style="font-size:12px;color:${change.color};">${esc(change.text)}</div>
    </div></td>`;
}

/** Coach note block under the greeting; '' when there is no note. */
function noteBlock(note: string | undefined, coachNames: string): string {
  const text = (note || '').trim();
  if (!text) return '';
  const first = (coachNames.split(',')[0] || '').trim().split(/\s+/)[0] || 'your coach';
  return `
    <div style="margin:0 0 14px;padding:12px 14px;background:#fff7ec;border-left:4px solid ${C.orange};border-radius:6px;">
      <div style="font-size:12px;font-weight:700;color:${C.warn};margin:0 0 6px;">A note from ${esc(first)}</div>
      <div style="font-size:14px;line-height:1.5;color:${C.text};">${esc(text).replace(/\n/g, '<br>')}</div>
    </div>`;
}

export function scorecardEmailHtml(s: Scorecard, opts: { logoUrl: string; note?: string }): string {
  const club = shortClubName(s.name);
  const range = `${dayLabel(s.week.since)} – ${dayLabel(s.week.until)}`;
  const hi = s.ownerFirstName ? `Hi ${esc(s.ownerFirstName)},` : 'Hi,';
  const coach = (s.coachName.split(',')[0] || 'your GMN coach').trim();
  const h = highlights(s);

  const tiles: string[] = [
    // Spend going up or down isn't good or bad on its own.
    tile('Ad spend', money(s.week.spend), changeText(s.change.spend, null)),
    tile('Leads', s.week.leads === null ? '—' : int(s.week.leads), changeText(s.change.leads, true)),
    tile('Cost per lead', s.week.cpl === null ? '—' : money(s.week.cpl), changeText(s.change.cpl, false)),
    s.week.bookingsPaid !== null
      ? tile('Intro calls from ad leads', int(s.week.bookingsPaid), changeText(s.change.bookingsPaid, true))
      : tile('Intro calls', '—', { text: 'not tracked for this club yet', color: C.muted }),
  ];

  const salesBand = s.sales ? `
    <tr><td style="background:${C.brand};padding:18px 24px;color:#ffffff;">
      <div style="font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#d9d2e6;margin:0 0 10px;">Sales from your GMN ads</div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        <td valign="top" style="padding-right:8px;"><div style="font-size:26px;font-weight:700;">${int(s.sales.week)}</div><div style="font-size:12px;color:#d9d2e6;">this week${s.sales.week !== s.sales.prevWeek ? ` (${s.sales.week > s.sales.prevWeek ? '↑' : '↓'} ${Math.abs(s.sales.week - s.sales.prevWeek)} vs last week)` : ''}</div></td>
        <td valign="top" style="padding-right:8px;"><div style="font-size:26px;font-weight:700;">${int(s.sales.total)}</div><div style="font-size:12px;color:#d9d2e6;">in total since ${esc(formatRangeLabel(s.sales.totalSince, s.sales.totalSince))}</div></td>
        ${s.sales.revenue !== null ? `<td valign="top"><div style="font-size:26px;font-weight:700;">${money0(s.sales.revenue)}</div><div style="font-size:12px;color:#d9d2e6;">estimated revenue added (${int(s.sales.total)} × ${money0(s.sales.valuePerSale!)})</div></td>` : ''}
      </tr></table>
    </td></tr>` : '';

  const pacing = s.pacing ? `
    <p style="margin:16px 0 0;font-size:14px;color:${C.text};">
      <strong>${esc(s.pacing.monthLabel.split(' ')[0])} so far:</strong> ${money(s.pacing.spent)} of your ${money(s.pacing.budget)} ad budget${s.pacing.pct !== null ? ` — ${Math.round(s.pacing.pct)}% of what was planned by ${esc(dayLabel(s.week.until))}` : ''}.
    </p>` : '';

  const list = (title: string, items: string[], color: string) => items.length ? `
    <p style="margin:18px 0 6px;font-size:14px;font-weight:700;color:${color};">${esc(title)}</p>
    <ul style="margin:0;padding-left:20px;font-size:14px;line-height:1.5;color:${C.text};">${items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>` : '';

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(scorecardSubject(s))}</title></head>
<body style="margin:0;padding:0;background:#ffffff;font-family:Arial,Helvetica,sans-serif;color:${C.text};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:16px 8px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;border:1px solid ${C.border};border-radius:12px;overflow:hidden;">
  <tr><td style="padding:20px 24px 12px;">
    <img src="${esc(opts.logoUrl)}" alt="GMN" height="28" style="display:block;height:28px;border:0;">
    <div style="margin:14px 0 0;font-size:20px;font-weight:700;color:${C.text};">${esc(club)}</div>
    <div style="font-size:13px;color:${C.secondary};">Weekly scorecard · ${esc(range)}</div>
  </td></tr>
  ${salesBand}
  <tr><td style="padding:18px 24px 4px;">
    <p style="margin:0 0 10px;font-size:14px;color:${C.text};">${hi}</p>
    ${noteBlock(opts.note, s.coachName)}
    <p style="margin:0 0 6px;font-size:14px;line-height:1.5;color:${C.text};">Here’s how your ads did from ${esc(range)}, compared with the week before.</p>
  </td></tr>
  <tr><td style="padding:4px 18px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${tiles[0]}${tiles[1]}</tr><tr>${tiles[2]}${tiles[3]}</tr></table>
  </td></tr>
  <tr><td style="padding:0 24px 20px;">
    ${pacing}
    ${list('What went well', h.good, C.good)}
    ${list('What we’re watching', h.watch, C.warn)}
    ${!h.good.length && !h.watch.length && s.change.leads !== null ? `<p style="margin:18px 0 0;font-size:14px;color:${C.text};">A steady week: nothing moved by 10% or more.</p>` : ''}
    <p style="margin:20px 0 0;font-size:14px;line-height:1.5;color:${C.text};">Reply to this email to reach ${esc(coach)}.</p>
  </td></tr>
  <tr><td style="padding:14px 24px;background:${C.panel};border-top:1px solid ${C.border};font-size:11px;line-height:1.5;color:${C.muted};">
    Numbers for ${esc(range)} (Friday to Thursday)${s.dataThrough ? `, ad data through ${esc(dayLabel(s.dataThrough))}` : ''}.
    Leads are new contacts from your GMN ads${s.week.googleLeads !== null ? ', Meta and Google' : ''}.${s.week.bookingsPaid !== null ? ' Intro calls are ad leads booked on your intro calendar, counted once per person per month.' : ''}
    ${s.sales ? `A sale is a new member marked as from our ads in your tracker${s.sales.valuePerSale !== null ? `, valued at ${money0(s.sales.valuePerSale)} each` : ''}.` : ''}
  </td></tr>
</table></td></tr></table></body></html>`;
}
