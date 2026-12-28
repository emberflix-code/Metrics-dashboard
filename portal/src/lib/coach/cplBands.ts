// Coach board cost-per-lead colours (user, 2026-12-29). Pure, shared by the
// board and anything that wants the same bands.
//   Alloy:      green under $40, yellow $40–$49.99, red $50 and up
//   Everyone:   green under $13, yellow $13–$19.99, red $20 and up
export type CplBand = 'green' | 'yellow' | 'red';

const isAlloy = (clientName: string) => /^\s*alloy\b/i.test(clientName);

export function cplLimits(clientName: string): { yellowFrom: number; redFrom: number } {
  return isAlloy(clientName) ? { yellowFrom: 40, redFrom: 50 } : { yellowFrom: 13, redFrom: 20 };
}

export function cplBand(clientName: string, cpl: number): CplBand {
  const { yellowFrom, redFrom } = cplLimits(clientName);
  return cpl >= redFrom ? 'red' : cpl >= yellowFrom ? 'yellow' : 'green';
}
