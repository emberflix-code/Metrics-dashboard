// Cost per lead worked out the way a reader checks it: from the spend and the
// leads as the coach board shows them. The board shows spend to the cent and
// leads whole (Meta) or to 2 decimals (Google: data-driven conversions are
// fractional, and Google cost comes in micros). Dividing the raw sums let a
// row disagree with its own figures (Seal Beach Dec 11-17: $141.95 and 9.01
// Google leads showed $15.76, not $15.75), and Math.round(x * 100) on a float
// rounds some exact half cents down ($138.64 / 16 = $8.665 showed $8.66).
// Whole cents over whole hundredths of a lead is exact, rounded half up.
// Pure, so the server metrics and the board's totals share it.
export function costPerLead(spend: number, leads: number): number | null {
  const cents = Math.round(spend * 100);
  const hundredths = Math.round(leads * 100);
  if (!Number.isFinite(cents) || !(hundredths > 0)) return null;
  return Math.round((cents * 100) / hundredths) / 100;
}
