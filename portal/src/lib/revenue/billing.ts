// What a club is billed and whether it paid, from the tracker tab of one month.
// Pure. The row color says it: green = paid, red = payment failed, yellow = not
// collected, no color = not marked yet.
import { matchName, nameWords } from './names';
import type { RowColor, TrackerRow } from './parse';

export type Paid = 'Paid' | 'Payment failed' | 'Not collected' | 'Not marked' | 'Not on tracker';
interface BillingRow { name: string; coach: string; words: string[]; amount: number; color: RowColor }
export interface BillingMonth { ym: string; rows: BillingRow[] }

export function billingMonth(ym: string, rows: TrackerRow[]): BillingMonth {
  return {
    ym, rows: rows.filter(r => r.section === 'clients' || r.section === 'upfront')
      .map(r => ({ name: r.name, coach: r.coach, words: nameWords(r.name), amount: r.amount || 0, color: r.color })),
  };
}

/** The tab of the month holding `day`; the newest one when that month has no tab yet. */
export const billingFor = (months: BillingMonth[], day: string): BillingMonth | null => months.find(m => m.ym === day.slice(0, 7)) ?? months[months.length - 1] ?? null;

/** A club listed more than once (or on both lists) is added up. */
export function billedTo(month: BillingMonth | null, club: string): { billable: number | null; paid: Paid; coach: string } {
  const rows = month ? matchName(club, month.rows) : [];
  if (!rows.length) return { billable: null, paid: 'Not on tracker', coach: '' };
  const has = (c: RowColor) => rows.some(r => r.color === c);
  return {
    billable: Math.round(rows.reduce((s, r) => s + r.amount, 0) * 100) / 100, coach: rows.find(r => r.coach)?.coach ?? '',
    paid: has('red') ? 'Payment failed' : has('yellow') ? 'Not collected' : rows.every(r => r.color === 'green') ? 'Paid' : 'Not marked',
  };
}
